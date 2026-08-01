#!/usr/bin/env node

import { resolve } from "node:path";
import {
  defaultManifestPath,
  encodeCorpusUrlPath,
  normalizeError,
  parseArgs,
  readJsonFile,
  resolveCorpusRoot,
  suiteLock,
  wptGeneratedPath,
} from "./lib/core.mjs";
import {
  reportSuite,
  runPageCase,
  startLocalServer,
  startSteer,
} from "./lib/runtime.mjs";
import { createWptHandler } from "./lib/wpt-server.mjs";
import { validateCorpus, validateManifest } from "./verify-manifests.mjs";

function selectedTests(manifest, args) {
  const areas = args.area ? new Set(String(args.area).split(",")) : null;
  const paths = args.test ? new Set(String(args.test).split(",")) : null;
  const tests = manifest.tests.filter((test) => (!areas || areas.has(test.area)) && (!paths || paths.has(test.path)));
  if (tests.length === 0) throw new Error("WPT filters selected no tests");
  if (paths) {
    for (const path of paths) {
      if (!tests.some((test) => test.path === path)) throw new Error(`unknown or area-filtered WPT test: ${path}`);
    }
  }
  return tests;
}

function capturedResults(test, capture) {
  const results = (capture.tests ?? []).map((subtest) => ({
    suite: "wpt",
    test: test.path,
    area: test.area,
    subtest: subtest.name,
    id: `${test.path}::${subtest.name}`,
    status: subtest.status,
    message: subtest.message || "",
  }));
  if (capture.harness?.status !== "PASS") {
    results.push({
      suite: "wpt",
      test: test.path,
      area: test.area,
      subtest: "<harness>",
      id: `${test.path}::<harness>`,
      status: capture.harness?.status ?? "ERROR",
      message: capture.harness?.message || "WPT harness failed",
    });
  } else if (results.length === 0) {
    results.push({
      suite: "wpt",
      test: test.path,
      area: test.area,
      subtest: "<harness>",
      id: `${test.path}::<harness>`,
      status: "ERROR",
      message: "WPT completed without producing a subtest",
    });
  }
  return results;
}

async function main() {
  const args = parseArgs(process.argv.slice(2), {
    allowed: [
      "manifest",
      "wpt-root",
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
  const lock = suiteLock("wpt");
  const manifest = readJsonFile(resolve(String(args.manifest ?? defaultManifestPath("wpt"))));
  const manifestErrors = validateManifest(manifest, { suites: { wpt: lock } });
  if (manifestErrors.length > 0) throw new Error(`invalid WPT manifest:\n${manifestErrors.join("\n")}`);
  const corpus = resolveCorpusRoot("wpt", args);
  const corpusErrors = validateCorpus(manifest, corpus.root);
  if (corpusErrors.length > 0) throw new Error(`invalid WPT corpus:\n${corpusErrors.join("\n")}`);
  const tests = selectedTests(manifest, args);
  const effectiveManifest = { ...manifest, tests };

  let localPort = null;
  let pageServer;
  let steer;
  const results = [];
  const durations = [];
  try {
    pageServer = await startLocalServer(createWptHandler(corpus.root, effectiveManifest, () => localPort));
    localPort = Number(new URL(pageServer.baseUrl).port);
    steer = await startSteer(args);
    for (const test of tests) {
      const started = performance.now();
      const route = test.kind === "html"
        ? `/${encodeCorpusUrlPath(test.path)}`
        : `/${encodeCorpusUrlPath(wptGeneratedPath(test))}`;
      try {
        const capture = await runPageCase({
          steerBaseUrl: steer.baseUrl,
          pageUrl: `${pageServer.baseUrl}${route}`,
          globalName: "__steerWptResult",
          timeoutMs: Number(test.timeoutMs ?? args.timeout ?? 12_000),
        });
        results.push(...capturedResults(test, capture));
      } catch (error) {
        const message = normalizeError(error);
        results.push({
          suite: "wpt",
          test: test.path,
          area: test.area,
          subtest: "<harness>",
          id: `${test.path}::<harness>`,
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
    suite: "wpt",
    revision: lock.revision,
    results,
    durations,
    args,
    selectedTests: new Set(tests.map((test) => test.path)),
  });
}

try {
  await main();
} catch (error) {
  process.stderr.write(`WPT conformance gate failed: ${normalizeError(error)}\n`);
  process.exitCode = 1;
}
