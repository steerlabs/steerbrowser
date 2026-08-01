import { mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

import {
  startNativeServer,
  createSession,
  performActions,
  closeSession,
  type NativeServerHandle,
} from "./lib/native-runner.mts";
import { runReference, probeToReferenceInput } from "./lib/reference-runner.mts";
import { compareProbe } from "./lib/compare.mts";
import { collectNativeProbe } from "./lib/probe-runner.mts";
import { printTestResult, printSummary, writeJsonReport } from "./lib/reporter.mts";
import type { TestCase, TestResult, ProbeResult } from "./lib/types.mts";

import { loadCases } from "./cases/index.mts";
import { startFixturesServer } from "./cases/_fixtures.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const NATIVE_BINARY = process.env.STEER_NATIVE_BINARY
  ? resolve(process.env.STEER_NATIVE_BINARY)
  : resolve(REPO_ROOT, "native", "target", "debug", "steer");
const RESULTS_DIR = resolve(HERE, "results");
const NATIVE_PORT_BASE = Number(process.env.STEER_PROBE_PORT ?? 18800);

function pickCases(all: TestCase[]): TestCase[] {
  const filter = process.env.PROBE_FILTER;
  const catFilter = process.env.PROBE_CATEGORY;
  let cases = all;
  if (filter) {
    const want = new Set(filter.split(",").map((s) => s.trim()));
    cases = cases.filter(
      (c) => want.has(c.name) || Array.from(want).some((w) => c.name.startsWith(w)),
    );
  }
  if (catFilter) {
    const wantedCats = new Set(catFilter.split(",").map((s) => s.trim()));
    cases = cases.filter((c) => wantedCats.has(c.category));
  }
  return cases;
}

async function runNativeProbes(
  testCase: TestCase,
  handle: NativeServerHandle,
): Promise<{ probes: Record<string, { value: unknown; ms: number }>; durationMs: number }> {
  const started = Date.now();
  const session = await createSession(handle.baseUrl, testCase.url);

  if (testCase.postNavigateWaitMs) await sleep(testCase.postNavigateWaitMs);

  try {
    await performActions(session, testCase.setup ?? []);
  } catch (err) {
    console.error(`  [native setup] batch failed:`, (err as Error).message);
  }

  if (testCase.postSetupWaitMs) await sleep(testCase.postSetupWaitMs);

  const repeats = testCase.perfRepeats ?? 1;
  const probes: Record<string, { value: unknown; ms: number; dist?: number[] }> = {};

  for (const [name, probe] of Object.entries(testCase.probes)) {
    if (repeats === 1) {
      probes[name] = await collectNativeProbe(session, probe);
    } else {
      const dist: number[] = [];
      let last: { value: unknown; ms: number } = { value: undefined, ms: 0 };
      for (let i = 0; i < repeats; i++) {
        last = await collectNativeProbe(session, probe);
        dist.push(last.ms);
      }
      probes[name] = { value: last.value, ms: dist[Math.floor(dist.length / 2)], dist };
    }
  }

  try {
    await closeSession(session);
  } catch {
    /* ignore */
  }

  return { probes, durationMs: Date.now() - started };
}

async function runWithTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return await Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms),
    ),
  ]);
}

async function ensureFreshHandle(
  current: NativeServerHandle | null,
  port: number,
): Promise<NativeServerHandle> {
  if (current) {
    try {
      await current.stop();
    } catch {
      /* ignore */
    }
  }
  return await startNativeServer(port, NATIVE_BINARY);
}

async function runOne(
  testCase: TestCase,
  handle: NativeServerHandle,
): Promise<TestResult> {
  console.log(
    `\n→ [${testCase.category}] ${testCase.name} ${testCase.url}` +
      (testCase.isolation === "fresh" ? " (fresh server)" : ""),
  );

  const result: TestResult = {
    name: testCase.name,
    url: testCase.url,
    category: testCase.category,
    probes: [],
    passed: false,
    refDurationMs: 0,
    nativeDurationMs: 0,
  };

  const timeoutMs = testCase.timeoutMs ?? 90_000;

  let nativeOut: { probes: Record<string, { value: unknown; ms: number; dist?: number[] }>; durationMs: number } | null = null;
  try {
    nativeOut = await runWithTimeout(
      runNativeProbes(testCase, handle),
      timeoutMs,
      `native test ${testCase.name}`,
    );
    result.nativeDurationMs = nativeOut.durationMs;
  } catch (err) {
    result.nativeError = (err as Error).message;
  }

  let referenceOut: { probes: Record<string, unknown>; durationMs: number } | null = null;
  if (!testCase.skipReference) {
    try {
      const refProbes: Record<string, ReturnType<typeof probeToReferenceInput>> = {};
      let needsNetwork = false;
      for (const [name, probe] of Object.entries(testCase.probes)) {
        refProbes[name] = probeToReferenceInput(probe);
        if (probe.source === "cookies" || probe.source === "network") needsNetwork = true;
      }
      const ref = await runReference({
        url: testCase.url,
        postNavigateWaitMs: testCase.postNavigateWaitMs ?? 0,
        setup: testCase.setup ?? [],
        postSetupWaitMs: testCase.postSetupWaitMs ?? 0,
        probes: refProbes,
        enableNetwork: needsNetwork,
      });
      referenceOut = { probes: ref.probes, durationMs: ref.durationMs };
      result.refDurationMs = ref.durationMs;
    } catch (err) {
      result.refError = (err as Error).message;
    }
  } else {
    referenceOut = { probes: {}, durationMs: 0 };
  }

  if (!nativeOut || !referenceOut) {
    result.probes = Object.entries(testCase.probes).map<ProbeResult>(([name, probe]) => ({
      name,
      description: probe.description,
      comparator: probe.comparator,
      source: probe.source ?? "evaluate",
      reference: referenceOut?.probes?.[name],
      native: nativeOut?.probes?.[name]?.value,
      passed: false,
      knownFailure: probe.knownFailure,
      detail: result.refError ?? result.nativeError,
    }));
    return result;
  }

  for (const [name, probe] of Object.entries(testCase.probes)) {
    const native = nativeOut.probes[name];
    const ref = referenceOut.probes[name];
    const cmp = compareProbe(name, probe, ref, native?.value);
    cmp.nativeMs = native?.ms;
    if (native?.dist) cmp.nativeDistMs = native.dist;

    // For skipReference tests (e.g. perf), native success is the pass criterion.
    if (testCase.skipReference && !cmp.passed) {
      const nv = native?.value;
      const isErr = nv != null && typeof nv === "object" && "__error" in (nv as Record<string, unknown>);
      const ok = !isErr && nv !== undefined && nv !== null;
      cmp.passed = ok;
      cmp.detail = ok ? "native-only: ok" : `native-only: error/empty (${JSON.stringify(nv)})`;
    }

    result.probes.push(cmp);
  }
  // Pass = no real failures (known failures are tolerated).
  result.passed = result.probes.every((p) => p.passed || Boolean(p.knownFailure));
  return result;
}

async function main(): Promise<void> {
  mkdirSync(RESULTS_DIR, { recursive: true });

  console.log(`Native binary: ${NATIVE_BINARY}`);
  console.log(`Native port:   ${NATIVE_PORT_BASE}`);
  console.log(`Reference:     opensteer (daemon)\n`);

  const fixtures = await startFixturesServer();
  console.log(`Fixtures HTTP server @ ${fixtures.baseUrl}`);

  const cases = pickCases(loadCases({ fixtures }));
  if (cases.length === 0) {
    console.log("No test cases match filter.");
    process.exit(0);
  }

  const byCat = new Map<string, number>();
  for (const c of cases) byCat.set(c.category, (byCat.get(c.category) ?? 0) + 1);
  console.log(`Running ${cases.length} test case(s):`);
  for (const [cat, n] of byCat) console.log(`  • ${cat}: ${n}`);

  console.log("\nStarting native server…");
  let handle: NativeServerHandle | null = await startNativeServer(NATIVE_PORT_BASE, NATIVE_BINARY);
  console.log(`Native ready @ ${handle.baseUrl}`);

  const results: TestResult[] = [];
  try {
    for (const testCase of cases) {
      if (testCase.isolation === "fresh") {
        console.log(`  ↻ restarting native server for ${testCase.name}`);
        handle = await ensureFreshHandle(handle, NATIVE_PORT_BASE);
      }
      const result = await runOne(testCase, handle);
      results.push(result);
      printTestResult(result);
    }
  } finally {
    console.log("\nStopping native server…");
    if (handle) await handle.stop();
    await fixtures.stop();
  }

  printSummary(results);
  const reportPath = writeJsonReport(results, RESULTS_DIR);
  console.log(`\nFull JSON report: ${reportPath}`);

  const failed = results.filter((r) => !r.passed).length;
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(2);
});
