#!/usr/bin/env node

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONFORMANCE_ROOT,
  REPO_ROOT,
  assertSafeCorpusPath,
  containedRegularCorpusFile,
  defaultManifestPath,
  parseArgs,
  parseTest262Metadata,
  pathInside,
  readJsonFile,
  requiredCorpusFiles,
  resolveCorpusRoot,
  versionsLock,
  wptGeneratedPath,
} from "./lib/core.mjs";

const REQUIRED_AREAS = {
  wpt: ["timers", "dom", "events", "forms", "fetch", "history", "storage", "csp", "modules"],
  test262: ["promises", "classes", "modules", "errors"],
};
const FAILURE_STATUSES = new Set(["FAIL", "TIMEOUT", "ERROR"]);

function assert(condition, message, errors) {
  if (!condition) errors.push(message);
}

function isExactRevision(value) {
  return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}

export function validateVersions(lock) {
  const errors = [];
  assert(lock.schemaVersion === 1, "versions.json: schemaVersion must be 1", errors);
  for (const suite of ["wpt", "test262"]) {
    const entry = lock.suites?.[suite];
    assert(Boolean(entry), `versions.json: missing ${suite}`, errors);
    if (!entry) continue;
    assert(isExactRevision(entry.revision), `versions.json: ${suite}.revision must be a full lowercase git SHA`, errors);
    assert(
      typeof entry.repository === "string" && entry.repository.startsWith("https://github.com/"),
      `versions.json: ${suite}.repository must be an HTTPS GitHub URL`,
      errors,
    );
    assert(
      typeof entry.rawBase === "string" && entry.rawBase.startsWith("https://raw.githubusercontent.com/"),
      `versions.json: ${suite}.rawBase must use raw.githubusercontent.com`,
      errors,
    );
    assert(typeof entry.environmentRoot === "string", `versions.json: ${suite}.environmentRoot is required`, errors);
    assert(typeof entry.cacheRoot === "string", `versions.json: ${suite}.cacheRoot is required`, errors);
  }
  return errors;
}

export function validateManifest(manifest, lock) {
  const errors = [];
  const suite = manifest.suite;
  assert(["wpt", "test262"].includes(suite), `manifest: unsupported suite ${suite}`, errors);
  assert(manifest.schemaVersion === 1, `${suite} manifest: schemaVersion must be 1`, errors);
  assert(manifest.revision === lock.suites?.[suite]?.revision, `${suite} manifest: revision must match versions.json`, errors);
  assert(Array.isArray(manifest.tests) && manifest.tests.length > 0, `${suite} manifest: tests must be non-empty`, errors);
  assert(Array.isArray(manifest.requiredAreas), `${suite} manifest: requiredAreas must be an array`, errors);
  assert(
    new Set(manifest.requiredAreas ?? []).size === (manifest.requiredAreas ?? []).length,
    `${suite} manifest: requiredAreas contains duplicates`,
    errors,
  );

  const paths = new Set();
  const areas = new Set();
  const generatedWptPaths = new Set();
  const declaredResourcePaths = new Set();
  for (const test of manifest.tests ?? []) {
    try {
      assertSafeCorpusPath(test.path, `${suite} test.path`);
    } catch (error) {
      errors.push(error.message);
    }
    assert(!paths.has(test.path), `${suite} manifest: duplicate test ${test.path}`, errors);
    paths.add(test.path);
    if (typeof test.path === "string") declaredResourcePaths.add(test.path);
    assert(typeof test.area === "string" && test.area.length > 0, `${suite}:${test.path}: area is required`, errors);
    assert(manifest.requiredAreas?.includes(test.area), `${suite}:${test.path}: area is not declared in requiredAreas`, errors);
    areas.add(test.area);
    if (suite === "wpt") {
      assert(["html", "any", "window"].includes(test.kind), `${suite}:${test.path}: unsupported kind ${test.kind}`, errors);
      const expectedExtension = test.kind === "html" ? /\.html$/ : test.kind === "any" ? /\.any\.js$/ : /\.window\.js$/;
      assert(expectedExtension.test(test.path), `${suite}:${test.path}: kind and extension disagree`, errors);
      if (["any", "window"].includes(test.kind) && expectedExtension.test(test.path)) {
        try {
          const generated = wptGeneratedPath(test);
          assert(!generatedWptPaths.has(generated), `${suite} manifest: duplicate generated URL ${generated}`, errors);
          generatedWptPaths.add(generated);
        } catch (error) {
          errors.push(error.message);
        }
      }
    }
    for (const [field, values] of [["dependencies", test.dependencies], ["scripts", test.scripts], ["includes", test.includes]]) {
      if (values === undefined) continue;
      assert(Array.isArray(values), `${suite}:${test.path}: ${field} must be an array`, errors);
      const unique = new Set();
      for (const value of values ?? []) {
        try {
          const corpusValue = field === "includes" ? `harness/${value}` : value;
          assertSafeCorpusPath(corpusValue, `${suite}:${test.path}:${field}`);
        } catch (error) {
          errors.push(error.message);
        }
        assert(!unique.has(value), `${suite}:${test.path}: duplicate ${field} entry ${value}`, errors);
        unique.add(value);
        if (field !== "includes" && typeof value === "string") declaredResourcePaths.add(value);
      }
    }
  }

  if (suite === "wpt") {
    for (const generated of generatedWptPaths) {
      assert(
        !declaredResourcePaths.has(generated),
        `${suite} manifest: generated URL collides with declared corpus resource ${generated}`,
        errors,
      );
    }
  }

  for (const required of REQUIRED_AREAS[suite] ?? []) {
    assert(manifest.requiredAreas?.includes(required), `${suite} manifest: requiredAreas omits ${required}`, errors);
    assert(areas.has(required), `${suite} manifest: no test covers ${required}`, errors);
  }
  for (const declared of manifest.requiredAreas ?? []) {
    assert(areas.has(declared), `${suite} manifest: declared area ${declared} has no test`, errors);
  }
  return errors;
}

export function validateBaseline(baseline, manifests, now = new Date()) {
  const errors = [];
  const policy = baseline.policy ?? {};
  const entries = baseline.expectedFailures ?? [];
  const tests = new Map();
  for (const manifest of manifests) {
    for (const test of manifest.tests ?? []) tests.set(`${manifest.suite}:${test.path}`, test);
  }

  assert(baseline.schemaVersion === 1, "baseline: schemaVersion must be 1", errors);
  assert(Number.isInteger(policy.maxExpectedFailures), "baseline: maxExpectedFailures must be an integer", errors);
  assert(
    typeof policy.maxExpectedFailureRatio === "number" && policy.maxExpectedFailureRatio >= 0 && policy.maxExpectedFailureRatio <= 0.5,
    "baseline: maxExpectedFailureRatio must be between 0 and 0.5",
    errors,
  );
  assert(Number.isInteger(policy.maxExpectedFailuresPerArea), "baseline: maxExpectedFailuresPerArea must be an integer", errors);
  assert(Number.isInteger(policy.maxExpiryDays) && policy.maxExpiryDays <= 180, "baseline: maxExpiryDays must be <= 180", errors);
  assert(Array.isArray(entries), "baseline: expectedFailures must be an array", errors);
  assert(entries.length <= policy.maxExpectedFailures, "baseline: expected failure count exceeds policy", errors);

  const ids = new Set();
  const areaCounts = new Map();
  for (const entry of entries) {
    const prefix = `baseline:${entry.id ?? "<missing-id>"}`;
    assert(["wpt", "test262"].includes(entry.suite), `${prefix}: invalid suite`, errors);
    assert(typeof entry.test === "string", `${prefix}: test is required`, errors);
    assert(typeof entry.id === "string" && entry.id.length > 0, `${prefix}: id is required`, errors);
    assert(!/[?*\[\]{}]/.test(entry.id ?? ""), `${prefix}: glob-like IDs are forbidden`, errors);
    assert(!ids.has(entry.id), `${prefix}: duplicate id`, errors);
    ids.add(entry.id);
    const test = tests.get(`${entry.suite}:${entry.test}`);
    assert(Boolean(test), `${prefix}: test is not in the pinned smoke manifest`, errors);
    assert(test?.area === entry.area, `${prefix}: area does not match its manifest test`, errors);
    const expectedPrefix = entry.suite === "wpt" ? `${entry.test}::` : `${entry.test} [`;
    assert(entry.id?.startsWith(expectedPrefix), `${prefix}: id must identify an exact result under its test`, errors);
    assert(
      Array.isArray(entry.expected) && entry.expected.length === 1 && FAILURE_STATUSES.has(entry.expected[0]),
      `${prefix}: expected must contain exactly one of FAIL, TIMEOUT, or ERROR`,
      errors,
    );
    assert(typeof entry.reason === "string" && entry.reason.length >= 20, `${prefix}: reason must be specific`, errors);
    assert(
      typeof entry.tracking === "string" && (entry.tracking.startsWith("https://") || entry.tracking.startsWith("docs/")),
      `${prefix}: tracking must be an HTTPS issue or docs/ reference`,
      errors,
    );
    if (entry.tracking?.startsWith("docs/")) {
      const trackingFile = entry.tracking.split("#", 1)[0];
      assert(existsSync(join(REPO_ROOT, trackingFile)), `${prefix}: tracking document does not exist`, errors);
    }
    const exactDate = /^\d{4}-\d{2}-\d{2}$/.test(entry.expires ?? "");
    const expiry = new Date(`${entry.expires}T23:59:59Z`);
    const roundTrips = exactDate && !Number.isNaN(expiry.valueOf()) &&
      expiry.toISOString().slice(0, 10) === entry.expires;
    assert(roundTrips, `${prefix}: invalid expires date`, errors);
    if (roundTrips) {
      assert(expiry >= now, `${prefix}: expectation expired on ${entry.expires}`, errors);
      const maxExpiry = new Date(now.valueOf() + policy.maxExpiryDays * 86_400_000);
      assert(expiry <= maxExpiry, `${prefix}: expiry is farther than ${policy.maxExpiryDays} days`, errors);
    }
    const count = (areaCounts.get(entry.area) ?? 0) + 1;
    areaCounts.set(entry.area, count);
    assert(count <= policy.maxExpectedFailuresPerArea, `baseline: ${entry.area} exceeds per-area failure limit`, errors);
  }
  return errors;
}

export function validateCorpus(manifest, root) {
  const errors = [];
  const files = requiredCorpusFiles(manifest);
  const markerPath = join(root, ".steer-conformance-source.json");
  let marker = null;
  if (existsSync(markerPath)) {
    try {
      containedRegularCorpusFile(root, ".steer-conformance-source.json");
      marker = readJsonFile(markerPath);
    } catch (error) {
      errors.push(`${manifest.suite} corpus marker rejected: ${error.message}`);
    }
  }
  for (const corpusPath of files) {
    const candidate = pathInside(root, corpusPath);
    let file = null;
    assert(existsSync(candidate), `${manifest.suite} corpus missing required file ${corpusPath}`, errors);
    if (existsSync(candidate)) {
      try {
        file = containedRegularCorpusFile(root, corpusPath);
      } catch (error) {
        errors.push(`${manifest.suite} corpus rejected ${corpusPath}: ${error.message}`);
      }
    }
    if (file && marker) {
      const expected = marker.sha256?.[corpusPath];
      const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
      assert(typeof expected === "string", `${manifest.suite} marker has no integrity hash for ${corpusPath}`, errors);
      assert(actual === expected, `${manifest.suite} corpus integrity mismatch for ${corpusPath}`, errors);
    }
  }
  if (!marker) {
    try {
      execFileSync("git", ["-C", root, "ls-files", "--error-unmatch", "--", ...files], { stdio: "ignore" });
      execFileSync("git", ["-C", root, "diff", "--quiet", "HEAD", "--", ...files], { stdio: "ignore" });
    } catch {
      // An explicitly unverified tarball is allowed by the runner flag, but an
      // exact git checkout with a dirty/missing required file must fail here.
      try {
        execFileSync("git", ["-C", root, "rev-parse", "--git-dir"], { stdio: "ignore" });
        errors.push(`${manifest.suite} checkout has untracked, missing, staged, or modified required corpus files`);
      } catch {
        // Not a git checkout; resolveCorpusRoot already requires the explicit
        // --allow-unverified-corpus escape hatch before this function runs.
      }
    }
  }
  if (manifest.suite === "test262") {
    for (const test of manifest.tests) {
      const candidate = pathInside(root, test.path);
      if (!existsSync(candidate)) continue;
      let file;
      try {
        file = containedRegularCorpusFile(root, test.path);
      } catch {
        continue;
      }
      try {
        const metadata = parseTest262Metadata(readFileSync(file, "utf8"), test.path);
        const actual = [...metadata.includes].sort();
        const declared = [...(test.includes ?? [])].sort();
        assert(JSON.stringify(actual) === JSON.stringify(declared), `${test.path}: manifest includes do not match Test262 metadata`, errors);
      } catch (error) {
        errors.push(error.message);
      }
    }
  }
  return errors;
}

export function validateAll(options = {}) {
  const lock = options.lock ?? versionsLock();
  const manifests = options.manifests ?? [
    readJsonFile(defaultManifestPath("wpt")),
    readJsonFile(defaultManifestPath("test262")),
  ];
  const baseline = options.baseline ?? readJsonFile(resolve(CONFORMANCE_ROOT, "baseline.json"));
  const now = options.now ?? new Date();
  const errors = [
    ...validateVersions(lock),
    ...manifests.flatMap((manifest) => validateManifest(manifest, lock)),
    ...validateBaseline(baseline, manifests, now),
  ];
  if (options.corpusRoots) {
    for (const manifest of manifests) {
      errors.push(...validateCorpus(manifest, options.corpusRoots[manifest.suite]));
    }
  }
  return errors;
}

async function main() {
  const args = parseArgs(process.argv.slice(2), {
    allowed: [
      "check-corpus",
      "wpt-root",
      "test262-root",
      "root",
      "allow-unverified-corpus",
    ],
    booleans: ["check-corpus", "allow-unverified-corpus"],
  });
  const corpusRoots = {};
  if (args["check-corpus"]) {
    for (const suite of ["wpt", "test262"]) corpusRoots[suite] = resolveCorpusRoot(suite, args).root;
  }
  const errors = validateAll({ corpusRoots: args["check-corpus"] ? corpusRoots : null });
  if (errors.length > 0) {
    process.stderr.write(`conformance metadata verification failed (${errors.length}):\n`);
    for (const error of errors) process.stderr.write(`  - ${error}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    args["check-corpus"]
      ? "conformance manifests, baseline, pins, and local corpus files are valid\n"
      : "conformance manifests, baseline, and revision pins are valid (offline check)\n",
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
