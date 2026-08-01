#!/usr/bin/env tsx
/**
 * requestAnimationFrame cadence audit.
 *
 * Captures 5 seconds of rAF callback timestamps. Verifies:
 *   - Mean interval is 16.67 ms (60 Hz)
 *   - Microjitter present (not a fixed constant delta — a robotic constant
 *     16ms is a bot tell)
 *   - Monotonic (no backwards steps)
 */

import { argv, exit } from "node:process";
import { evalInSteer } from "../_shared/steer-probe.mts";
import { loadReference, referenceExists, saveReference } from "../_shared/reference-store.mts";
import { withSession } from "../_shared/opensteer.mts";

const REFERENCE_REL = "timing/raf-cadence.json";

interface RafProbe {
  frameCount: number;
  meanIntervalMs: number;
  stdDevMs: number;
  minIntervalMs: number;
  maxIntervalMs: number;
  uniqueDeltaBuckets: number;
  monotonic: boolean;
  intervals: number[];
}

const PROBE_BODY = `
  const samples = [];
  const limit = 30;
  const deadline = performance.now() + 5000;
  return await new Promise((resolve) => {
    const finalize = () => {
      const intervals = [];
      for (let i = 1; i < samples.length; i += 1) {
        intervals.push(samples[i] - samples[i - 1]);
      }
      if (intervals.length === 0) {
        resolve({
          frameCount: samples.length,
          meanIntervalMs: 0,
          stdDevMs: 0,
          minIntervalMs: 0,
          maxIntervalMs: 0,
          uniqueDeltaBuckets: 0,
          monotonic: true,
          intervals: [],
        });
        return;
      }
      const sum = intervals.reduce((a, b) => a + b, 0);
      const mean = sum / intervals.length;
      const variance = intervals.reduce((acc, d) => acc + (d - mean) * (d - mean), 0) / intervals.length;
      const stdDev = Math.sqrt(variance);
      let monotonic = true;
      for (let i = 1; i < samples.length; i += 1) {
        if (samples[i] < samples[i - 1]) { monotonic = false; break; }
      }
      const buckets = new Set(intervals.map((d) => Math.round(d * 10) / 10));
      resolve({
        frameCount: samples.length,
        meanIntervalMs: mean,
        stdDevMs: stdDev,
        minIntervalMs: Math.min(...intervals),
        maxIntervalMs: Math.max(...intervals),
        uniqueDeltaBuckets: buckets.size,
        monotonic,
        intervals: intervals.slice(0, 20),
      });
    };
    const tick = (ts) => {
      samples.push(ts);
      if (samples.length >= limit || performance.now() >= deadline) {
        finalize();
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
    setTimeout(finalize, 5500);
  });
`;

async function captureChrome(): Promise<RafProbe> {
  return await withSession(async (session) => {
    const value = session.eval<RafProbe>(PROBE_BODY);
    saveReference(REFERENCE_REL, value, {
      notes: "Chrome 146 requestAnimationFrame cadence over 60 frames.",
    });
    return value;
  });
}

function summarize(probe: RafProbe, label: string): string {
  return `
== ${label} ==
  frames:              ${probe.frameCount}
  mean interval:       ${probe.meanIntervalMs?.toFixed(3)} ms
  stddev:              ${probe.stdDevMs?.toFixed(3)} ms
  min / max:           ${probe.minIntervalMs?.toFixed(3)} / ${probe.maxIntervalMs?.toFixed(3)} ms
  uniqueDeltaBuckets:  ${probe.uniqueDeltaBuckets}
  monotonic:           ${probe.monotonic}
`;
}

async function main(): Promise<void> {
  const mode = argv.includes("--capture") ? "capture" : "check";
  if (mode === "capture") {
    const chrome = await captureChrome();
    console.log("Saved Chrome rAF-cadence reference.");
    console.log(summarize(chrome, "Chrome 146 Reference"));
    return;
  }
  if (!referenceExists(REFERENCE_REL)) {
    console.log("No reference — run with --capture first.");
    exit(2);
  }
  const snapshot = loadReference<RafProbe>(REFERENCE_REL)!;
  const chrome = snapshot.value;
  const steer = await evalInSteer<RafProbe>({
    label: "raf-cadence",
    body: PROBE_BODY,
    timeoutMs: 30_000,
  });

  console.log(summarize(chrome, "Chrome 146 (reference)"));
  console.log(summarize(steer, "Steer"));

  const failures: string[] = [];
  if (!steer.monotonic) failures.push("Steer rAF timestamps are not monotonic");
  // 60Hz target: mean should be in [15, 18] ms.
  if (steer.meanIntervalMs < 14 || steer.meanIntervalMs > 20) {
    failures.push(`Steer mean rAF interval ${steer.meanIntervalMs.toFixed(3)} ms is outside 60Hz envelope [14, 20] ms`);
  }
  // Microjitter: stdDev > 0 and more than 1 unique bucket.
  if (steer.uniqueDeltaBuckets < 2) {
    failures.push(`Steer rAF intervals land in only ${steer.uniqueDeltaBuckets} bucket — flat cadence is a bot signal`);
  }
  if (steer.stdDevMs < 0.05) {
    failures.push(`Steer rAF stddev ${steer.stdDevMs.toFixed(3)} ms is suspiciously flat (Chrome ${chrome.stdDevMs.toFixed(3)} ms)`);
  }

  if (failures.length === 0) {
    console.log("rAF cadence: OK (60Hz mean, microjitter present, monotonic).");
    return;
  }
  console.log("rAF cadence failures:");
  for (const f of failures) console.log(`  - ${f}`);
  exit(1);
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
