#!/usr/bin/env tsx
/**
 * Run the detector probe in our engine and diff against the Chrome 146
 * baseline captured by capture-chrome.mts.
 *
 * Emits a categorized report: (a) matches, (b) divergent but harmless,
 * (c) divergent and flagged as detectable.
 */

import { argv, exit } from "node:process";
import { evalInSteer } from "../fidelity/_shared/steer-probe.mts";
import { loadReference, referenceExists, saveReference } from "../fidelity/_shared/reference-store.mts";
import { PROBE_SCRIPT } from "./probe.js";
import { wireProbeReport, type WireDivergence } from "./wire-probes.mts";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEIGHTS_PATH = join(__dirname, "weights.json");

const BASELINE_REL = "detector/chrome-146-baseline.json";

interface Divergence {
  path: string;
  chrome: unknown;
  steer: unknown;
  weight: number;
}

// Signals ordered by detection weight (higher = more flagging).
const SIGNAL_WEIGHTS: Array<{ match: RegExp; weight: number; note?: string }> = [
  { match: /^\$\.navigator\.userAgent$/, weight: 50 },
  { match: /^\$\.navigator\.webdriver/, weight: 100 },
  { match: /^\$\.navigator\.plugins\.length/, weight: 40 },
  { match: /^\$\.navigator\.languages/, weight: 30 },
  { match: /^\$\.navigator\.hardwareConcurrency$/, weight: 30 },
  { match: /^\$\.navigator\.deviceMemory$/, weight: 20 },
  { match: /^\$\.navigator\.pdfViewerEnabled$/, weight: 20 },
  { match: /^\$\.navigator\.userAgentData\./, weight: 30 },
  { match: /^\$\.window\.devicePixelRatio$/, weight: 15 },
  { match: /^\$\.screen\./, weight: 10 },
  { match: /^\$\.webgl\.UNMASKED_VENDOR$/, weight: 50 },
  { match: /^\$\.webgl\.UNMASKED_RENDERER$/, weight: 50 },
  { match: /^\$\.webgl\.VENDOR$/, weight: 30 },
  { match: /^\$\.webgl\.extensions\[/, weight: 15 },
  { match: /^\$\.canvas2d\.pixelsAt\./, weight: 80 },
  { match: /^\$\.canvas2d\.imageDataSampleHash$/, weight: 80 },
  { match: /^\$\.audio\.sum$/, weight: 40 },
  { match: /^\$\.fonts\./, weight: 20 },
  { match: /^\$\.nativeFunctions\..*\.toString$/, weight: 40 },
  { match: /^\$\.nativeFunctions\..*\.length$/, weight: 25 },
  { match: /^\$\.nativeFunctions\..*\.hasPrototype$/, weight: 30 },
  { match: /^\$\.nativeFunctions\..*\.ownKeys/, weight: 25 },
  { match: /^\$\.classToString\./, weight: 30 },
  { match: /^\$\.prototypeChain\.canvas_instanceof_/, weight: 40 },
  { match: /^\$\.prototypeChain\.canvas_constructor_eq_class$/, weight: 20 },
  { match: /^\$\.prototypeChain\.canvas_proto_eq_HTMLCanvasElement_prototype$/, weight: 25 },
  { match: /^\$\.prototypeChain\.toString_tag$/, weight: 35 },
  { match: /^\$\.worker\.nav\.hasWebDriver$/, weight: 80 },
  { match: /^\$\.worker\.nav\.hasUserAgentData$/, weight: 15 },
  { match: /^\$\.worker\.nav\.hasLocks$/, weight: 10 },
  { match: /^\$\.worker\.nav\.hasStorage$/, weight: 10 },
  { match: /^\$\.chrome\.hasApp$/, weight: 10 },
  { match: /^\$\.chrome\.hasRuntime$/, weight: 30 },
  { match: /^\$\.chrome\.runtimeKeys/, weight: 20 },
  { match: /^\$\.errorStack\.matchesChromeFormat$/, weight: 15 },
  { match: /^\$\.intl\./, weight: 10 },
  { match: /^\$\.permissions\./, weight: 15 },
];

function weightFor(path: string): number {
  for (const rule of SIGNAL_WEIGHTS) {
    if (rule.match.test(path)) return rule.weight;
  }
  // Default: timings and other noisy fields contribute 1; unknown structural
  // divergences contribute 5.
  if (path.startsWith("$.timing") || path.includes("timing") || path === "$.totalMs") return 0;
  if (path.startsWith("$.canvas2d.urlPrefix")) return 60;
  if (path.startsWith("$.canvas2d.toDataURLHash")) return 40;
  return 5;
}

function isHarmlessNumericDelta(path: string, chrome: unknown, steer: unknown): boolean {
  // Screen/inner sizes within a few pixels, timings within 10x, permissions
  // strings differing by the tail — these are fine on headless-vs-ours.
  if (path.startsWith("$.window.inner") || path.startsWith("$.window.outer")) return true;
  if (path.startsWith("$.window.scroll")) return true;
  if (path.startsWith("$.window.screenX") || path.startsWith("$.window.screenY")) return true;
  if (path.startsWith("$.screen.avail")) return true;
  if (path.startsWith("$.timing") || path === "$.totalMs") return true;
  if (path.startsWith("$.timingSamples")) return true;
  if (path === "$.audio.sum" && typeof chrome === "number" && typeof steer === "number") {
    return Math.abs(chrome - steer) < 0.001;
  }
  return false;
}

function diff(expected: unknown, actual: unknown, path = "$"): Divergence[] {
  if (Object.is(expected, actual)) return [];
  if (expected === null || actual === null) {
    return [{ path, chrome: expected, steer: actual, weight: weightFor(path) }];
  }
  if (typeof expected !== typeof actual) {
    return [{ path, chrome: expected, steer: actual, weight: weightFor(path) }];
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      return [{ path, chrome: expected, steer: actual, weight: weightFor(path) }];
    }
    const results: Divergence[] = [];
    const n = Math.max(expected.length, actual.length);
    if (expected.length !== actual.length) {
      results.push({ path: `${path}.length`, chrome: expected.length, steer: actual.length, weight: weightFor(`${path}.length`) });
    }
    for (let i = 0; i < n; i += 1) {
      results.push(...diff(expected[i], actual[i], `${path}[${i}]`));
    }
    return results;
  }
  if (typeof expected === "object") {
    const e = expected as Record<string, unknown>;
    const a = actual as Record<string, unknown>;
    const results: Divergence[] = [];
    const keys = new Set([...Object.keys(e), ...Object.keys(a)]);
    for (const k of [...keys].sort()) {
      results.push(...diff(e[k], a[k], `${path}.${k}`));
    }
    return results;
  }
  return [{ path, chrome: expected, steer: actual, weight: weightFor(path) }];
}

async function main(): Promise<void> {
  if (!referenceExists(BASELINE_REL)) {
    console.log("No baseline — run `npx tsx tools/detector/capture-chrome.mts` first.");
    exit(2);
  }

  const baseline = loadReference<any>(BASELINE_REL)!;
  const chrome = baseline.value;
  const steer = await evalInSteer<any>({
    label: "detector-probe",
    body: `return await ${PROBE_SCRIPT};`,
    timeoutMs: 60_000,
  });
  if (steer == null || typeof steer !== "object") {
    console.log(`Steer probe returned: ${JSON.stringify(steer).slice(0, 500)}`);
    exit(3);
  }
  saveReference("detector/steer-latest.json", steer, {
    notes: "Latest Steer detector probe output.",
  });

  const all = diff(chrome, steer);
  // Apply dynamic weights from tools/detector/weights.json (produced by
  // tools/detector/correlate.mts after live-site correlation analysis).
  const dynamicWeights = loadDynamicWeights();
  for (const d of all) {
    if (dynamicWeights.has(d.path)) d.weight = dynamicWeights.get(d.path)!;
  }
  const harmful = all.filter((d) => d.weight > 0 && !isHarmlessNumericDelta(d.path, d.chrome, d.steer));
  const harmless = all.filter((d) => d.weight > 0 && isHarmlessNumericDelta(d.path, d.chrome, d.steer));
  const zero = all.filter((d) => d.weight === 0);

  harmful.sort((a, b) => b.weight - a.weight);

  const jsScore = harmful.reduce((a, b) => a + b.weight, 0);

  // Pre-JS layer (TLS / HTTP-2 / header-shape). Probed only when --skip-wire
  // is NOT passed. Produces its own weighted divergences that are combined
  // into the composite score.
  let wireScore = 0;
  let wireDivs: WireDivergence[] = [];
  if (!argv.includes("--skip-wire")) {
    try {
      const wire = await wireProbeReport();
      wireDivs = wire.divergences;
      wireScore = wire.score;
    } catch (err) {
      console.log("wire-probe error:", String((err as Error).message ?? err));
    }
  }

  const totalScore = jsScore + wireScore;

  console.log(`Detector divergences:`);
  console.log(`  JS-layer harmful:    ${harmful.length}  (weight ${jsScore})`);
  console.log(`  JS-layer harmless:   ${harmless.length}`);
  console.log(`  JS-layer zero:       ${zero.length}`);
  console.log(`  Wire-layer diverge:  ${wireDivs.length} (weight ${wireScore})`);
  console.log(`  COMPOSITE SCORE:     ${totalScore}`);
  console.log();

  if (wireDivs.length > 0) {
    console.log(`Wire-layer divergences (pre-JS signals fire before any JS — weighted HIGH):`);
    for (const d of wireDivs.sort((a, b) => b.weight - a.weight)) {
      console.log(`  [${String(d.weight).padStart(3)}] ${d.layer}.${d.path}${d.note ? ` — ${d.note}` : ""}`);
      console.log(`         Chrome: ${String(d.chrome).slice(0, 180)}`);
      console.log(`         Steer:  ${String(d.steer).slice(0, 180)}`);
    }
    console.log();
  }

  const showAll = argv.includes("--all");
  const top = showAll ? harmful : harmful.slice(0, 50);
  console.log(`Top ${top.length} JS-layer detectable divergences (by weight):`);
  for (const d of top) {
    console.log(`  [${String(d.weight).padStart(3)}] ${d.path}`);
    const c = stringify(d.chrome);
    const s = stringify(d.steer);
    console.log(`         Chrome: ${c.slice(0, 160)}`);
    console.log(`         Steer:  ${s.slice(0, 160)}`);
  }
  saveReference("detector/composite-latest.json", {
    jsScore,
    wireScore,
    totalScore,
    wireDivergences: wireDivs,
    topJsDivergences: harmful.slice(0, 30),
  }, {
    notes: "Composite detector score (JS + pre-JS layers) and top divergences.",
  });
  if (totalScore > 0) exit(1);
}

function loadDynamicWeights(): Map<string, number> {
  const m = new Map<string, number>();
  if (!existsSync(WEIGHTS_PATH)) return m;
  try {
    const obj = JSON.parse(readFileSync(WEIGHTS_PATH, "utf8")) as Record<string, number>;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "number" && Number.isFinite(v)) m.set(k, v);
    }
  } catch { /* ok */ }
  return m;
}

function stringify(v: unknown): string {
  if (v === undefined) return "undefined";
  try { return JSON.stringify(v) ?? "undefined"; } catch { return String(v); }
}

main().catch((e) => { console.error(e); exit(2); });
