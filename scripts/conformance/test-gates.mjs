#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CONFORMANCE_ROOT,
  MARKER_FILE,
  assertSafeCorpusWritePath,
  evaluateBaseline,
  parseArgs,
  parseTest262Metadata,
  readJsonFile,
  requiredCorpusFiles,
  verifyCorpusRevision,
  versionsLock,
  wptGeneratedPath,
} from "./lib/core.mjs";
import { validateAll, validateBaseline, validateCorpus, validateManifest, validateVersions } from "./verify-manifests.mjs";
import { test262Variants } from "./run-test262.mjs";
import {
  TEST262_NEGATIVE_PHASE_GLOBAL,
  createTest262Handler,
  instrumentClassicNegativeSource,
  instrumentModuleNegativeSource,
} from "./lib/test262-server.mjs";
import { createWptHandler } from "./lib/wpt-server.mjs";
import { startLocalServer } from "./lib/runtime.mjs";

const lock = versionsLock();
const manifests = [
  readJsonFile(join(CONFORMANCE_ROOT, "wpt-smoke.json")),
  readJsonFile(join(CONFORMANCE_ROOT, "test262-smoke.json")),
];
const baseline = readJsonFile(join(CONFORMANCE_ROOT, "baseline.json"));
const clock = new Date("2026-07-31T12:00:00Z");

function includesError(errors, fragment) {
  assert(errors.some((error) => error.includes(fragment)), `expected an error containing ${JSON.stringify(fragment)}; got ${errors.join(" | ")}`);
}

assert.deepEqual(validateAll({ lock, manifests, baseline, now: clock }), []);

{
  const moving = structuredClone(lock);
  moving.suites.wpt.revision = "master";
  includesError(validateVersions(moving), "full lowercase git SHA");
}

{
  const missingArea = structuredClone(manifests[0]);
  missingArea.tests = missingArea.tests.filter((test) => test.area !== "history");
  includesError(validateManifest(missingArea, lock), "no test covers history");
}

{
  const traversal = structuredClone(manifests[0]);
  traversal.tests[0].path = "../outside.html";
  includesError(validateManifest(traversal, lock), "safe corpus-relative POSIX path");
}

{
  const wildcard = structuredClone(baseline);
  wildcard.expectedFailures[0].id = "webstorage/*";
  includesError(validateBaseline(wildcard, manifests, clock), "glob-like IDs are forbidden");
}

{
  const expired = structuredClone(baseline);
  expired.expectedFailures[0].expires = "2026-07-01";
  includesError(validateBaseline(expired, manifests, clock), "expectation expired");
}

{
  const impossible = structuredClone(baseline);
  impossible.expectedFailures[0].expires = "2026-09-31";
  includesError(validateBaseline(impossible, manifests, clock), "invalid expires date");
}

{
  const broad = structuredClone(baseline);
  broad.policy.maxExpectedFailures = 1;
  includesError(validateBaseline(broad, manifests, clock), "count exceeds policy");
}

{
  const metadata = parseTest262Metadata(`/*---
flags:
  - async
  - onlyStrict
includes: [assertRelativeDateMs.js, propertyHelper.js]
negative:
  phase: runtime
  type: TypeError
---*/
$DONE();`, "fixture.js");
  assert.deepEqual(metadata.flags, ["async", "onlyStrict"]);
  assert.deepEqual(metadata.includes, ["assertRelativeDateMs.js", "propertyHelper.js"]);
  assert.deepEqual(metadata.negative, { phase: "runtime", type: "TypeError" });
}

{
  globalThis[TEST262_NEGATIVE_PHASE_GLOBAL] = "parse";
  assert.throws(
    () => (0, eval)(instrumentClassicNegativeSource('"use strict";\nfunction (', "sloppy")),
    SyntaxError,
  );
  assert.equal(globalThis[TEST262_NEGATIVE_PHASE_GLOBAL], "parse");

  globalThis[TEST262_NEGATIVE_PHASE_GLOBAL] = "parse";
  assert.throws(
    () => (0, eval)(instrumentClassicNegativeSource('"use strict";\nthrow new TypeError("runtime");', "sloppy")),
    TypeError,
  );
  assert.equal(globalThis[TEST262_NEGATIVE_PHASE_GLOBAL], "runtime");

  globalThis[TEST262_NEGATIVE_PHASE_GLOBAL] = "parse";
  assert.throws(
    () => (0, eval)(instrumentClassicNegativeSource('"use strict";\nsteerUndeclaredPhaseFixture = 1;', "sloppy")),
    ReferenceError,
  );
  assert.equal(globalThis[TEST262_NEGATIVE_PHASE_GLOBAL], "runtime", "marker must follow and preserve the Directive Prologue");

  const moduleSource = instrumentModuleNegativeSource('"custom directive";\nthrow new Error("module runtime");');
  assert(moduleSource.indexOf('"custom directive";') < moduleSource.indexOf(TEST262_NEGATIVE_PHASE_GLOBAL));
  assert(moduleSource.indexOf(TEST262_NEGATIVE_PHASE_GLOBAL) < moduleSource.indexOf("throw new Error"));
  delete globalThis[TEST262_NEGATIVE_PHASE_GLOBAL];
}

{
  assert.deepEqual(test262Variants({ flags: [], negative: null }, "ordinary.js"), ["sloppy", "strict"]);
  assert.deepEqual(test262Variants({ flags: ["module"], negative: null }, "module.js"), ["module"]);
  assert.deepEqual(test262Variants({ flags: ["onlyStrict"], negative: null }, "strict.js"), ["strict"]);
  assert.throws(
    () => test262Variants({ flags: ["raw"], negative: null }, "raw.js"),
    /raw Test262 tests are not supported/,
  );
  assert.throws(
    () => test262Variants({ flags: ["CanBlockIsTrue"], negative: null }, "agent.js"),
    /unsupported Test262 flags/,
  );
  assert.throws(
    () => test262Variants({ flags: ["async"], negative: { phase: "runtime", type: "TypeError" } }, "async-negative.js"),
    /async negative tests.*rejected/,
  );
  assert.throws(
    () => test262Variants({ flags: ["module"], negative: { phase: "resolution", type: "SyntaxError" } }, "resolution-negative.js"),
    /unsupported negative phase resolution/,
  );
}

{
  const parsed = parseArgs(["--offline=true", "--refresh=false"], {
    allowed: ["offline", "refresh"],
    booleans: ["offline", "refresh"],
  });
  assert.equal(parsed.offline, true);
  assert.equal(parsed.refresh, false);
  assert.throws(
    () => parseArgs(["--offlien"], { allowed: ["offline"], booleans: ["offline"] }),
    /unknown option --offlien/,
  );
  assert.throws(
    () => parseArgs(["--offline=maybe"], { allowed: ["offline"], booleans: ["offline"] }),
    /must be either true or false/,
  );
}

{
  assert.equal(
    wptGeneratedPath({ path: "fetch/example.any.js", kind: "any" }),
    "fetch/example.any.html",
  );
  assert.equal(
    wptGeneratedPath({ path: "storage/example.window.js", kind: "window" }),
    "storage/example.window.html",
  );
  const collision = structuredClone(manifests[0]);
  collision.tests[0].dependencies.push("html/webappapis/timers/negative-settimeout.any.html");
  includesError(validateManifest(collision, lock), "generated URL collides");
}

{
  const exactBaseline = {
    policy: { maxExpectedFailureRatio: 0.5 },
    expectedFailures: [{ id: "test.js [strict]", expected: ["FAIL"] }],
  };
  const expected = evaluateBaseline([{ suite: "test262", id: "test.js [strict]", status: "FAIL" }], exactBaseline);
  assert.equal(expected.ok, false, "a one-of-one expected failure must still violate the 50% policy");
  assert.equal(expected.expected.length, 1);
  const stale = evaluateBaseline([{ suite: "test262", id: "test.js [strict]", status: "PASS" }], exactBaseline);
  assert.equal(stale.xpass.length, 1, "stale expected failures must fail closed");
  const unexpected = evaluateBaseline([{ suite: "test262", id: "other.js [strict]", status: "ERROR" }], exactBaseline);
  assert.equal(unexpected.unexpected.length, 1);
  assert.equal(unexpected.notRun.length, 1);
}

{
  const wptFiles = requiredCorpusFiles(manifests[0]);
  assert(wptFiles.includes("resources/testharness.js"));
  assert(wptFiles.includes("content-security-policy/script-src/support/inline-script-should-be-blocked.js"));
  const test262Files = requiredCorpusFiles(manifests[1]);
  assert(test262Files.includes("harness/propertyHelper.js"));
  assert(test262Files.includes("test/language/module-code/eval-rqstd-order-9_FIXTURE.js"));
}

{
  const root = mkdtempSync(join(tmpdir(), "steer-conformance-marker-"));
  try {
    writeFileSync(join(root, MARKER_FILE), JSON.stringify({ suite: "wpt", revision: lock.suites.wpt.revision }));
    assert.equal(verifyCorpusRevision(root, "wpt").verified, true);
    writeFileSync(join(root, MARKER_FILE), JSON.stringify({ suite: "wpt", revision: "0".repeat(40) }));
    assert.throws(() => verifyCorpusRevision(root, "wpt"), /revision mismatch/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

{
  const root = mkdtempSync(join(tmpdir(), "steer-conformance-integrity-"));
  const outside = join(mkdtempSync(join(tmpdir(), "steer-conformance-outside-")), "outside.html");
  const manifest = {
    suite: "wpt",
    tests: [{ path: "dom/example.html", area: "dom", kind: "html", dependencies: [] }],
  };
  try {
    const hashes = {};
    for (const corpusPath of requiredCorpusFiles(manifest)) {
      const file = join(root, corpusPath);
      mkdirSync(dirname(file), { recursive: true });
      const contents = `fixture:${corpusPath}`;
      writeFileSync(file, contents);
      hashes[corpusPath] = createHash("sha256").update(contents).digest("hex");
    }
    writeFileSync(join(root, MARKER_FILE), JSON.stringify({ suite: "wpt", revision: lock.suites.wpt.revision, sha256: hashes }));
    assert.deepEqual(validateCorpus(manifest, root), []);
    writeFileSync(join(root, "dom/example.html"), "tampered");
    includesError(validateCorpus(manifest, root), "integrity mismatch");
    unlinkSync(join(root, "dom/example.html"));
    writeFileSync(outside, "outside");
    symlinkSync(outside, join(root, "dom/example.html"));
    includesError(validateCorpus(manifest, root), "symbolic link");
    assert.throws(
      () => assertSafeCorpusWritePath(root, "dom/example.html"),
      /symbolic link/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dirname(outside), { recursive: true, force: true });
  }
}

{
  const root = mkdtempSync(join(tmpdir(), "steer-conformance-wpt-server-"));
  try {
    mkdirSync(join(root, "dom"), { recursive: true });
    writeFileSync(join(root, "dom/example.html"), "<!doctype html><title>declared</title>");
    writeFileSync(join(root, "dom/example.html.headers"), "X-Undeclared: must-not-load\n");
    writeFileSync(join(root, "secret.txt"), "secret");
    const manifest = {
      suite: "wpt",
      tests: [{ path: "dom/example.html", area: "dom", kind: "html", dependencies: [] }],
    };
    let port = null;
    const server = await startLocalServer(createWptHandler(root, manifest, () => port));
    port = Number(new URL(server.baseUrl).port);
    try {
      const declared = await fetch(`${server.baseUrl}/dom/example.html`);
      assert.equal(declared.status, 200);
      assert.equal(declared.headers.get("x-undeclared"), null, "undeclared .headers sidecars must not affect results");
      assert.equal((await fetch(`${server.baseUrl}/secret.txt`)).status, 404);
    } finally {
      await server.close();
    }

    const explicitHeaders = structuredClone(manifest);
    explicitHeaders.tests[0].dependencies.push("dom/example.html.headers");
    const explicitServer = await startLocalServer(createWptHandler(root, explicitHeaders, () => port));
    port = Number(new URL(explicitServer.baseUrl).port);
    try {
      const declared = await fetch(`${explicitServer.baseUrl}/dom/example.html`);
      assert.equal(declared.headers.get("x-undeclared"), "must-not-load");
    } finally {
      await explicitServer.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

{
  const root = mkdtempSync(join(tmpdir(), "steer-conformance-wpt-generated-"));
  try {
    mkdirSync(join(root, "fetch"), { recursive: true });
    writeFileSync(join(root, "fetch/example.any.js"), "test(() => {}, 'generated');");
    const manifest = {
      suite: "wpt",
      tests: [{ path: "fetch/example.any.js", area: "fetch", kind: "any", dependencies: [] }],
    };
    let port = null;
    const server = await startLocalServer(createWptHandler(root, manifest, () => port));
    port = Number(new URL(server.baseUrl).port);
    try {
      const generated = await fetch(`${server.baseUrl}/fetch/example.any.html`);
      assert.equal(generated.status, 200);
      assert.match(await generated.text(), /src="\/fetch\/example\.any\.js"/);
      assert.equal((await fetch(`${server.baseUrl}/_steer/wpt-wrapper.html?test=fetch%2Fexample.any.js`)).status, 404);
    } finally {
      await server.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

{
  const root = mkdtempSync(join(tmpdir(), "steer-conformance-test262-server-"));
  try {
    mkdirSync(join(root, "test/language"), { recursive: true });
    const path = "test/language/runtime-negative.js";
    const source = "throw new TypeError('runtime');";
    writeFileSync(join(root, path), source);
    writeFileSync(join(root, "secret.js"), "globalThis.leaked = true;");
    const testCase = {
      id: `${path} [module]`,
      entry: { path, area: "errors", includes: [], dependencies: [] },
      metadata: { flags: ["module"], includes: [], negative: { phase: "runtime", type: "TypeError" } },
      source,
      variant: "module",
    };
    const server = await startLocalServer(createTest262Handler(root, [testCase]));
    try {
      assert.equal((await fetch(`${server.baseUrl}/secret.js`)).status, 404);
      const instrumented = await fetch(
        `${server.baseUrl}/${path}?__steer_test262_case=${encodeURIComponent(testCase.id)}`,
      );
      assert.equal(instrumented.status, 200);
      assert.match(await instrumented.text(), new RegExp(TEST262_NEGATIVE_PHASE_GLOBAL));
    } finally {
      await server.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

process.stdout.write("conformance gate verifier tests passed\n");
