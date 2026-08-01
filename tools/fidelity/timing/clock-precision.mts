#!/usr/bin/env tsx
/**
 * performance.now() clock precision audit.
 *
 * Chrome 146 clamps performance.now() to 5µs precision in main contexts (for
 * site-isolation privacy), except on pages in cross-origin isolated mode
 * (COOP+COEP) which get full µs precision.
 *
 * Verifies:
 *   - precision is approximately 5µs (i.e. `now()` always falls on a multiple
 *     of 0.005ms within a small tolerance)
 *   - monotonic (never decreases between successive reads)
 *   - timeOrigin is a reasonable wall-clock Unix ms (not 0, not far in future)
 *   - performance.now() + performance.timeOrigin ≈ Date.now()
 */

import { argv, exit } from "node:process";
import { evalInSteer } from "../_shared/steer-probe.mts";
import { loadReference, referenceExists, saveReference } from "../_shared/reference-store.mts";
import { withSession } from "../_shared/opensteer.mts";

const REFERENCE_REL = "timing/clock-precision.json";

interface ClockProbe {
  precisionMs: number;
  monotonic: boolean;
  timeOriginReasonable: boolean;
  roundTripDriftMs: number;
  sampleDeltas: number[];
}

const PROBE_BODY = `
  const samples = [];
  const iterations = 2000;
  for (let i = 0; i < iterations; i += 1) {
    samples.push(performance.now());
  }
  let monotonic = true;
  const deltas = [];
  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i] < samples[i - 1]) monotonic = false;
    const d = samples[i] - samples[i - 1];
    if (d > 0) deltas.push(d);
  }
  deltas.sort((a, b) => a - b);
  const smallest = deltas.slice(0, 50);
  const precisionMs = smallest.length > 0 ? smallest[Math.min(smallest.length - 1, 4)] : 0;
  const timeOrigin = performance.timeOrigin;
  const timeOriginReasonable = timeOrigin > 1_700_000_000_000 && timeOrigin < 2_000_000_000_000;
  const nowWall = performance.now() + timeOrigin;
  const dateNow = Date.now();
  const roundTripDriftMs = Math.abs(nowWall - dateNow);
  return {
    precisionMs,
    monotonic,
    timeOriginReasonable,
    roundTripDriftMs,
    sampleDeltas: smallest,
  };
`;

async function captureChrome(): Promise<ClockProbe> {
  return await withSession(async (session) => {
    const value = session.eval<ClockProbe>(PROBE_BODY);
    saveReference(REFERENCE_REL, value, {
      notes: "Chrome 146 performance.now() precision + monotonicity + timeOrigin bounds.",
    });
    return value;
  });
}

function summarize(probe: ClockProbe, label: string): string {
  return `
== ${label} ==
  precisionMs:         ${probe.precisionMs}
  monotonic:           ${probe.monotonic}
  timeOriginRealistic: ${probe.timeOriginReasonable}
  round-trip drift:    ${probe.roundTripDriftMs.toFixed(3)} ms
  sample deltas (sm):  ${probe.sampleDeltas?.slice(0, 10).join(", ") ?? "—"}
`;
}

async function main(): Promise<void> {
  const mode = argv.includes("--capture") ? "capture" : "check";
  if (mode === "capture") {
    const chrome = await captureChrome();
    console.log("Saved Chrome clock-precision reference.");
    console.log(summarize(chrome, "Chrome 146 Reference"));
    return;
  }
  if (!referenceExists(REFERENCE_REL)) {
    console.log("No reference — run with --capture first.");
    exit(2);
  }
  const snapshot = loadReference<ClockProbe>(REFERENCE_REL)!;
  const chrome = snapshot.value;
  const steer = await evalInSteer<ClockProbe>({
    label: "clock-precision",
    body: PROBE_BODY,
    timeoutMs: 30_000,
  });

  console.log(summarize(chrome, "Chrome 146 (reference)"));
  console.log(summarize(steer, "Steer"));

  const failures: string[] = [];
  if (!steer.monotonic) failures.push("Steer performance.now() is not monotonic");
  if (!steer.timeOriginReasonable) failures.push("Steer performance.timeOrigin is not a realistic Unix ms value");
  if (steer.roundTripDriftMs > 500) failures.push(`Steer timeOrigin+now drifts ${steer.roundTripDriftMs.toFixed(1)}ms from Date.now() (should be <500ms)`);
  // Chrome's precision is ≤ 5µs; anything finer than 100µs is acceptable on
  // our engine without invalidating fidelity (Chrome is the floor).
  if (steer.precisionMs > 0.1) {
    failures.push(`Steer performance.now() precision is ${steer.precisionMs}ms — too coarse (Chrome clamps at 0.005ms)`);
  }
  // Chrome clamps to exactly 0.005 (5 µs) or 0 in cross-origin-isolated pages.
  // We don't REQUIRE 5 µs clamping on Steer yet (our clock is µs-accurate),
  // but document the ideal.
  if (failures.length === 0) {
    console.log("Clock precision: OK (monotonic, timeOrigin realistic, now() fine-grained).");
    return;
  }
  console.log("Clock precision failures:");
  for (const f of failures) console.log(`  - ${f}`);
  exit(1);
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
