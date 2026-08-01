// Benchmark runner.
//
// For each task, every engine renders the page while we sample its process
// tree's peak RSS and CPU. Chromium's matched outerHTML-text render is the
// ground truth; steer and get are scored for content accuracy against it.
// Engine order is seeded-randomized per iteration, and accuracy uses every
// valid repeated render rather than whichever page happened to run last.
//
// Usage:
//   node run.mjs [--tasks a,b,c] [--iterations 3] [--out results/run.json]
//                [--chrome /path/to/Chrome] [--only steer,chromium,get]
//                [--seed 1337]
//
// IMPORTANT: run on a quiet machine. Background load (other agents, builds)
// invalidates the memory/CPU/latency numbers.

import { writeFileSync, mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { TASKS } from "./tasks.mjs";
import {
  curlEngine,
  getEngine,
  chromiumEngine,
  steerEngine,
  lightpandaEngine,
} from "./engines.mjs";
import {
  startAsyncSampler,
  accuracy,
  factRecall,
  median,
  percentile,
  round,
} from "./metrics.mjs";

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const ITER = Number(arg("iterations", "3"));
const OUT = arg("out", "results/run.json");
const CHROME = arg("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
const ONLY = arg("only", "curl,chromium,steer,lightpanda").split(",").map((s) => s.trim());
const TASK_FILTER = arg("tasks", "");
const SEED = Number(arg("seed", "1337"));
const tasks = TASK_FILTER ? TASKS.filter((t) => TASK_FILTER.split(",").includes(t.id)) : TASKS;

if (!Number.isSafeInteger(ITER) || ITER < 1) throw new Error("--iterations must be a positive integer");
if (!Number.isSafeInteger(SEED)) throw new Error("--seed must be an integer");

const engineOrder = ["chromium", "curl", "get", "steer", "lightpanda"].filter((n) => ONLY.includes(n));
const engineFactories = {
  curl: () => curlEngine(),
  get: () => getEngine(),
  chromium: () => chromiumEngine(CHROME),
  steer: () => steerEngine(8830),
  lightpanda: () => lightpandaEngine(9223),
};

async function timedRun(engine, task) {
  // Root discovery and the initial async `ps` snapshot happen before t0.
  // Sampling uses a child process and does not synchronously pause the client
  // event loop while HTTP/CDP messages are in flight.
  const roots = engine.rootPids();
  const stop = roots.length ? await startAsyncSampler(roots, 200) : null;
  const t0 = performance.now();
  let res;
  try {
    res = await engine.run(task);
  } catch (error) {
    res = { text: "", ok: false, error: String(error?.message || error) };
  }
  const latencyMs = performance.now() - t0;
  const sample = stop
    ? await stop()
    : { peakRssMb: null, endRssMb: null, cpuSec: null, procCount: null };
  return { ...res, latencyMs, ...sample };
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(values, random) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

const mean = (values) => {
  const finite = values.filter(Number.isFinite);
  return finite.length ? finite.reduce((sum, value) => sum + value, 0) / finite.length : null;
};

function summarizeAccuracy(samples) {
  if (!samples.length) {
    return {
      jaccard: null,
      recall: null,
      precision: null,
      f1: null,
      lenRatio: null,
      tokenWeightedRecall: null,
      tokenWeightedPrecision: null,
      tokenWeightedF1: null,
      groundTruthUnique: 0,
      candidateUnique: 0,
      intersectionUnique: 0,
      samples: 0,
      note: "no valid ground-truth render",
    };
  }
  const groundTruthUnique = samples.reduce((sum, value) => sum + value.groundTruthUnique, 0);
  const candidateUnique = samples.reduce((sum, value) => sum + value.candidateUnique, 0);
  const intersectionUnique = samples.reduce((sum, value) => sum + value.intersectionUnique, 0);
  const tokenWeightedRecall = groundTruthUnique ? intersectionUnique / groundTruthUnique : null;
  const tokenWeightedPrecision = candidateUnique ? intersectionUnique / candidateUnique : null;
  const tokenWeightedF1 = tokenWeightedPrecision !== null
    && tokenWeightedRecall !== null
    && tokenWeightedPrecision + tokenWeightedRecall > 0
    ? (2 * tokenWeightedPrecision * tokenWeightedRecall) / (tokenWeightedPrecision + tokenWeightedRecall)
    : 0;
  return {
    jaccard: round(mean(samples.map((value) => value.jaccard))),
    recall: round(mean(samples.map((value) => value.recall))),
    precision: round(mean(samples.map((value) => value.precision))),
    f1: round(mean(samples.map((value) => value.f1))),
    lenRatio: round(mean(samples.map((value) => value.lenRatio))),
    tokenWeightedRecall: round(tokenWeightedRecall),
    tokenWeightedPrecision: round(tokenWeightedPrecision),
    tokenWeightedF1: round(tokenWeightedF1),
    groundTruthUnique,
    candidateUnique,
    intersectionUnique,
    samples: samples.length,
  };
}

async function main() {
  console.error(`[bench] ${tasks.length} tasks x engines [${engineOrder.join(", ")}], ${ITER} timed iters each, order seed=${SEED}`);
  if (!engineOrder.includes("chromium")) {
    console.error("[bench] warning: Chromium omitted; accuracy fields will be null");
  }
  const engines = {};
  const random = seededRandom(SEED);
  const results = [];
  try {
    for (const name of engineOrder) {
      engines[name] = engineFactories[name]();
      console.error(`[bench] setup ${name}...`);
      await engines[name].setup();
    }

    for (const task of tasks) {
      console.error(`\n[bench] === ${task.id} (${task.category}) ${task.url}`);
      const runsByEngine = Object.fromEntries(engineOrder.map((name) => [name, []]));

      // One untimed warmup per engine, in randomized order.
      for (const name of shuffled(engineOrder, random)) {
        try { await engines[name].run(task); } catch {}
        await sleep(150);
      }

      for (let i = 0; i < ITER; i++) {
        const order = shuffled(engineOrder, random);
        console.error(`[bench]   iteration ${i + 1}/${ITER}: ${order.join(" → ")}`);
        for (const name of order) {
          runsByEngine[name].push(await timedRun(engines[name], task));
          await sleep(150);
        }
      }

      const groundTruthRuns = runsByEngine.chromium || [];
      const perEngine = {};
      for (const name of engineOrder) {
        const runs = runsByEngine[name];
        const last = runs[runs.length - 1];
        const accuracySamples = [];
        const humanVisibleSamples = [];
        for (let i = 0; i < runs.length; i++) {
          const groundTruth = groundTruthRuns[i];
          if (!groundTruth?.ok || !(groundTruth.text || "").trim()) continue;
          accuracySamples.push(accuracy(runs[i].text || "", groundTruth.text));
          if ((groundTruth.visibleText || "").trim()) {
            // Chromium's innerText is the human-visible reference. Candidate
            // engines contribute their DOM text, so this is a recall/coverage
            // diagnostic only: hidden candidate DOM can inflate it. Matched
            // precision/F1 live in `accuracy` above.
            const candidate = name === "chromium"
              ? runs[i].visibleText || ""
              : runs[i].text || "";
            humanVisibleSamples.push(accuracy(candidate, groundTruth.visibleText));
          }
        }
        const successful = runs.filter((run) => run.ok).length;
        const factSamples = runs.map((run) => factRecall(run.text, task.facts)).filter(Number.isFinite);
        const rssSamples = runs.map((run) => run.peakRssMb).filter(Number.isFinite);
        const cpuSamples = runs.map((run) => run.cpuSec).filter(Number.isFinite);
        const procSamples = runs.map((run) => run.procCount).filter(Number.isFinite);
        const rec = {
          latencyMsMedian: round(median(runs.map((run) => run.latencyMs)), 1),
          latencyMsP50: round(percentile(runs.map((run) => run.latencyMs), 0.5), 1),
          latencyMsP95: round(percentile(runs.map((run) => run.latencyMs), 0.95), 1),
          latencyMsMin: round(Math.min(...runs.map((run) => run.latencyMs)), 1),
          peakRssMb: rssSamples.length ? round(Math.max(...rssSamples), 1) : null,
          cpuSec: cpuSamples.length ? round(median(cpuSamples), 3) : null,
          procCount: procSamples.length ? Math.max(...procSamples) : null,
          ok: successful === runs.length,
          successRate: round(successful / runs.length),
          status: last.status ?? null,
          challenge: runs.find((run) => run.challenge)?.challenge ?? null,
          error: runs.find((run) => run.error)?.error ?? null,
          textLen: round(median(runs.map((run) => (run.text || "").length)), 0),
          surface: last.surface ?? null,
          accuracy: summarizeAccuracy(accuracySamples),
          humanVisibleCoverage: summarizeAccuracy(humanVisibleSamples),
          factRecall: factSamples.length ? round(mean(factSamples)) : null,
          factSamples: factSamples.length,
        };
        if (name === "chromium" && rec.accuracy.samples) rec.accuracy.self = true;
        if (name === "chromium" && rec.humanVisibleCoverage.samples) rec.humanVisibleCoverage.self = true;
        perEngine[name] = rec;
        console.error(`[bench]   ${name}: p50/p95=${rec.latencyMsP50}/${rec.latencyMsP95}ms  rss=${rec.peakRssMb}MB  cpu=${rec.cpuSec}s  len=${rec.textLen}  DOM/human-visible recall=${rec.accuracy.recall ?? "—"}/${rec.humanVisibleCoverage.recall ?? "—"}  success=${round(rec.successRate * 100, 1)}%${rec.challenge ? " challenge=" + rec.challenge : ""}`);
      }

      const validGroundTruth = groundTruthRuns.filter((run) => run.ok && (run.text || "").trim());
      const validVisibleGroundTruth = groundTruthRuns.filter((run) => run.ok && (run.visibleText || "").trim());
      results.push({
        id: task.id,
        category: task.category,
        url: task.url,
        groundTruthLen: round(median(validGroundTruth.map((run) => run.text.length)), 0) ?? 0,
        groundTruthSamples: validGroundTruth.length,
        humanVisibleGroundTruthLen: round(median(validVisibleGroundTruth.map((run) => run.visibleText.length)), 0) ?? 0,
        humanVisibleGroundTruthSamples: validVisibleGroundTruth.length,
        engines: perEngine,
      });
    }
  } finally {
    for (const name of engineOrder) await engines[name]?.teardown().catch(() => {});
  }

  mkdirSync(new URL("results/", import.meta.url), { recursive: true });
  const payload = {
    meta: {
      when: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      iterations: ITER,
      orderSeed: SEED,
      order: "seeded-randomized per task iteration",
      accuracySamples: "all paired iterations with a successful, non-empty Chromium render",
      scoredSurface: "outerHTML converted to text for every engine",
      humanVisibleCoverage: "candidate DOM text recall against Chromium body.innerText; recall-only diagnostic because hidden candidate DOM can inflate it",
      browserSettleMs: 1200,
      readiness: "all clients request DOMContentLoaded + 1200ms; Steer /browse additionally performs adaptive agent hydration settling",
      engines: engineOrder,
      chrome: CHROME,
      taskCount: tasks.length,
    },
    results,
  };
  writeFileSync(new URL(OUT, import.meta.url), JSON.stringify(payload, null, 2));
  console.error(`\n[bench] wrote ${OUT}`);
}

main().catch((e) => { console.error("[bench] FATAL", e); process.exit(1); });
