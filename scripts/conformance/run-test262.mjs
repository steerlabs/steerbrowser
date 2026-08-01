#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultManifestPath,
  normalizeError,
  parseArgs,
  parseTest262Metadata,
  pathInside,
  readJsonFile,
  resolveCorpusRoot,
  suiteLock,
} from "./lib/core.mjs";
import {
  reportSuite,
  runPageCase,
  startLocalServer,
  startSteer,
} from "./lib/runtime.mjs";
import { createTest262Handler } from "./lib/test262-server.mjs";
import { validateCorpus, validateManifest } from "./verify-manifests.mjs";

function selectedEntries(manifest, args) {
  const areas = args.area ? new Set(String(args.area).split(",")) : null;
  const paths = args.test ? new Set(String(args.test).split(",")) : null;
  const entries = manifest.tests.filter((test) => (!areas || areas.has(test.area)) && (!paths || paths.has(test.path)));
  if (entries.length === 0) throw new Error("Test262 filters selected no tests");
  if (paths) {
    for (const path of paths) {
      if (!entries.some((test) => test.path === path)) throw new Error(`unknown or area-filtered Test262 test: ${path}`);
    }
  }
  return entries;
}

export function test262Variants(metadata, path) {
  const supportedFlags = new Set(["async", "module", "onlyStrict", "noStrict", "raw"]);
  const unsupported = metadata.flags.filter((flag) => !supportedFlags.has(flag));
  if (unsupported.length > 0) {
    throw new Error(`${path}: unsupported Test262 flags: ${unsupported.join(", ")}`);
  }
  if (metadata.flags.includes("raw")) throw new Error(`${path}: raw Test262 tests are not supported by the browser harness`);
  if (metadata.flags.includes("onlyStrict") && metadata.flags.includes("noStrict")) {
    throw new Error(`${path}: contradictory onlyStrict and noStrict flags`);
  }
  if (metadata.negative) {
    if (!["parse", "runtime"].includes(metadata.negative.phase)) {
      throw new Error(`${path}: unsupported negative phase ${metadata.negative.phase}`);
    }
    if (!metadata.negative.type) throw new Error(`${path}: negative metadata must declare an error type`);
    if (metadata.flags.includes("async")) {
      throw new Error(`${path}: async negative tests require a dedicated completion adapter and are rejected`);
    }
  }
  if (metadata.flags.includes("module")) return ["module"];
  if (metadata.flags.includes("onlyStrict")) return ["strict"];
  if (metadata.flags.includes("noStrict")) return ["sloppy"];
  return ["sloppy", "strict"];
}

function buildCases(entries, root) {
  return entries.flatMap((entry) => {
    const source = readFileSync(pathInside(root, entry.path), "utf8");
    const metadata = parseTest262Metadata(source, entry.path);
    return test262Variants(metadata, entry.path).map((variant) => ({
      id: `${entry.path} [${variant}]`,
      entry,
      metadata,
      source,
      variant,
    }));
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2), {
    allowed: [
      "manifest",
      "test262-root",
      "root",
      "allow-unverified-corpus",
      "area",
      "test",
      "timeout",
      "binary",
      "base-url",
      "baseline",
      "output",
      "json",
    ],
    booleans: ["allow-unverified-corpus", "json"],
  });
  const lock = suiteLock("test262");
  const manifest = readJsonFile(resolve(String(args.manifest ?? defaultManifestPath("test262"))));
  const manifestErrors = validateManifest(manifest, { suites: { test262: lock } });
  if (manifestErrors.length > 0) throw new Error(`invalid Test262 manifest:\n${manifestErrors.join("\n")}`);
  const corpus = resolveCorpusRoot("test262", args);
  const corpusErrors = validateCorpus(manifest, corpus.root);
  if (corpusErrors.length > 0) throw new Error(`invalid Test262 corpus:\n${corpusErrors.join("\n")}`);
  const entries = selectedEntries(manifest, args);
  const testCases = buildCases(entries, corpus.root);

  let pageServer;
  let steer;
  const results = [];
  const durations = [];
  try {
    pageServer = await startLocalServer(createTest262Handler(corpus.root, testCases));
    steer = await startSteer(args);
    for (const testCase of testCases) {
      const started = performance.now();
      try {
        const capture = await runPageCase({
          steerBaseUrl: steer.baseUrl,
          pageUrl: `${pageServer.baseUrl}/_steer/test262.html?case=${encodeURIComponent(testCase.id)}`,
          globalName: "__steerTest262Result",
          timeoutMs: Number(testCase.entry.timeoutMs ?? args.timeout ?? 8000),
        });
        results.push({
          suite: "test262",
          test: testCase.entry.path,
          area: testCase.entry.area,
          variant: testCase.variant,
          id: testCase.id,
          status: capture.status ?? "ERROR",
          message: capture.message ?? "",
        });
      } catch (error) {
        const message = normalizeError(error);
        results.push({
          suite: "test262",
          test: testCase.entry.path,
          area: testCase.entry.area,
          variant: testCase.variant,
          id: testCase.id,
          status: /timed out/i.test(message) ? "TIMEOUT" : "ERROR",
          message,
        });
      }
      durations.push(performance.now() - started);
    }
  } finally {
    await steer?.close().catch(() => {});
    await pageServer?.close().catch(() => {});
  }

  await reportSuite({
    suite: "test262",
    revision: lock.revision,
    results,
    durations,
    args,
    selectedTests: new Set(entries.map((entry) => entry.path)),
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`Test262 conformance gate failed: ${normalizeError(error)}\n`);
    process.exitCode = 1;
  }
}
