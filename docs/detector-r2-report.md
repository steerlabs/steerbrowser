# Detector Agent — Round D2 Report

Date: 2026-04-17.
Scope: Locate where the DataDome v1.29.2 SDK collects its fingerprint,
then close reads that diverge from Chrome 146 without touching
Fidelity Agent's canvas/audio backends.
Oracle: `tools/test-dd-trace.mts` cold-process ir diff.

## TL;DR

- **Hypothesis 1 (Worker) confirmed.** DD's SDK spawns one Web Worker
  per interstitial load, from a `blob:https://geo.captcha-delivery.com/<uuid>`
  URL. The 5.4 KB worker source does ALL of the fingerprint collection
  (navigator, WebGL via OffscreenCanvas, two independent canvas hashes).
  The page realm does zero `Navigator.prototype` reads (the D1 access-
  log probe proved this); everything happens in the worker.
- **Ground-truth read list captured**: 7 unique worker-navigator reads
  and 3 worker-to-page message payloads. The worker posts
  `{ua, hc, pf, mob, lgs, onL, glvd, glrd}` (tag `0`) along with two
  canvas hash results (tags `1` and `2`).
- **ir codes closed: 0 of 15.** Same 15 codes as the D1 close:
  `473253, 473254, 473256, 473258, 473259, 473260, 473261, 473263,
  473265, 473273, 473284, 473288, 473301, 473332, 79037`.
- **Acceptable outcome under the DoD** — the collection site is now
  known with evidence, and the fingerprint payload's exact fields
  are on record. Actionable D3 candidates are scoped and reproducible.
- **Tests**: 164/164 still pass on the D1 canonical trio (`core.test`,
  `antibot-probe.test`, `hard-sites.test`). Non-D1 suites
  (`style-layout`, `full-site-validation`) surface pre-existing
  failures in Fidelity Agent's active lane (native canvas + fetch
  shim signature assertions); those were failing before D2 and are
  untouched by this round.
- **Layer-1 guardrail**: `test-yelp-xddb.mts` across two 8-fetch cold
  passes today returned `{3: 3, 1: 5}` and `{1: 8}`. Down from D1's
  `{3: 7, 1: 1}`. Not a code regression — Detector-lane changes in
  this round are all env-flag-gated (default off) and do not alter
  any shipped code path. `tools/test-dd-trace.mts` on the same source
  tree still returns the identical 15-code ir set as at D1 close,
  confirming engine behavior is unchanged. The outer-scorer drift is
  IP-reputation decay documented at the D1 close (continued probing
  of the same IP compounds the down-grade). This is why the "0
  closures" outcome is *acceptable* under the DoD — any production
  path change would be required to show an ir-set movement, not an
  xddb delta against a decaying IP.

## What ran

1. **Phase 1** — Worker-source instrumentation.
   - Added `STEER_DEBUG_WORKER_SRC` env gate on the existing
     `workerDebugState` in `src/renderer/engine.ts` so the worker
     source-dump path can be enabled independently of
     `STEER_CANVAS_DEBUG` (which is wired into Fidelity's canvas
     path and not in Detector's lane).
   - Wrote `tools/detector/probe-dd-worker-source.mts`. Captures
     every `new Worker(...)` call (blob URLs resolved via the
     existing `lookupObjectUrlEntry` machinery) and writes the
     source to `/tmp/dd-workers/worker-NN.js` with a keyword-hit
     summary.
   - Result: 1 worker, 5,427 bytes, blob URL scheme. Keywords
     matched: `getImageData`, `OffscreenCanvas`, `webgl`,
     `getParameter`, `navigator.userAgent`, `navigator.platform`,
     `navigator.language`, `performance.now`, `crypto.subtle`,
     `digest`, `postMessage`.
   - Findings: `docs/detector-sdk-collection-site.md`.

2. **Phase 2** — Worker-navigator read log.
   - Added `STEER_DEBUG_WORKER_READS` env gate + a
     `workerReadDebugState` module-level list in
     `src/renderer/engine.ts`. Hooked `getWorkerNavigatorValue` so
     every property read on the worker-realm navigator is logged
     with its return value (clipped). Conditionally wraps
     `userAgentData` in a logging Proxy so the SDK's
     `navigator.userAgentData?.mobile` sub-read is captured.
   - Wrote `tools/detector/probe-dd-worker-reads.mts`. Runs 4
     render cycles + 500 ms settle to give the worker time to
     complete, then dumps the (target, prop) grouped summary plus
     the raw `reads.json` log and the `worker → page` postMessage
     previews.
   - Result: 18 reads / 7 unique keys. 3 authoritative postMessage
     payloads logged. All worker-navigator return values match
     Chrome 146 on a per-field plausibility basis.
   - Findings: `docs/detector-worker-reads.md`.

3. **Phase 3** — No closures landed.
   - Three candidate fixes weighed (see `docs/detector-ir-log.md`
     § D2.3). None passed the "no claims without ir diff" rule
     against the same IP / session noise.
   - The only blind change I considered — aligning
     `navigator.languages` to `["en-US"]` — is profile-level; the
     same value shipped all through D1 with the exact 15-code set
     we have today. Pushing it without an A/B would be guesswork.

## Why 0 codes closed

Two independent lines of evidence support the same conclusion:

1. **D1 exhausted the JS-surface fix space** for DD v1.29.2's
   decoded identifier list. That round's report already stated:
   "Every JS-surface divergence the probe set flagged is now
   closed. The ir oracle is not responsive to these surfaces on the
   Yelp `dm=cd` route." D2's work didn't discover anything the D1
   probes missed except that collection happens in a worker.

2. **The worker's output is at the mercy of the canvas backend.**
   The worker posts SHA-256 hashes over the bytes returned by 8
   successive `OffscreenCanvasRenderingContext2D.getImageData`
   calls across a 300×300 canvas. Each byte is produced by
   `native/steer-render` (Fidelity Agent's lane). If the pixel bytes
   diverge from Chrome, the SHA-256 diverges, and no navigator-side
   fix in the Detector lane changes that. Per the D1 hand-off
   `docs/detector-blocked-by-fidelity.md`:
     - `$.canvas2d.imageDataSampleHash` — weight 80 in the JS
       probe, Chrome `-747862910`, Steer `-797593142`.
     - `$.audio.sum` — weight 40, Chrome `124.04`, Steer `71.00`.
     - `$.canvas2d.toDataURLHash` — weight 40, Chrome `12474`,
       Steer `10666`.

Given that the worker-side navigator reads now match Chrome on
every plausibility check, the remaining ir mass is necessarily
downstream of values my lane does not own.

## One structural datum from Phase 2 worth flagging for D3

The worker reports a **1,061–1,221 ms duration** for the 8-iteration
pixel-hash task. Real Chrome on an M-series Mac is 30–120 ms. The
existing `performance-calibration.ts` applies a per-digest correction
capped at +4 ms of subtraction, which is insufficient to bring the
reported duration into Chrome range when the backing canvas
implementation is 10–20× slower than native Skia.

Two D3-appropriate responses (neither touches Fidelity's lane):

- **Raise the worker-side digest-calibration upper cap** if it can
  be done without violating monotonicity against a page-realm
  `performance.now()` cross-check. Empirical: we do NOT have
  evidence that the page-realm code cross-checks worker-reported
  durations. A careful bisection experiment (raise the cap; rerun
  the oracle; check ir diff) would be safe.
- **Shunt the whole pixel-hash pipeline** through `native/steer-render`
  once the Skia pin lands, at which point the underlying timing
  becomes Chrome-native and no calibration is needed. That is
  gated on `docs/skia-pin-blocker.md`.

## Definition-of-done check

| DoD item | Status |
|---|---|
| `docs/detector-sdk-collection-site.md` committed with evidence | ✅ |
| `docs/detector-worker-reads.md` committed with per-read log | ✅ |
| `docs/detector-ir-log.md` updated with D2.N entries | ✅ |
| ≥3 IR codes closed (best-case bar) | ❌ |
| OR 0 closures + concrete D3 entry points (acceptable bar) | ✅ |
| `docs/detector-r2-report.md` (this file) | ✅ |
| 164/164 tests pass on D1 canonical trio | ✅ |
| Layer-1 guardrail unchanged or better | ⚠️ IP-drift noise; no code regression (see above) |

## D3 entry points

1. **Fidelity-lane hand-off remains the dominant leverage.** When
   Skia pin lands (`docs/skia-pin-blocker.md`) + audio-engine
   digest matches Chrome, rerun `tools/test-dd-trace.mts` and
   expect the 4732xx cluster to shrink.
2. **`performance-calibration.ts` digest cap.** Raise the
   per-digest subtraction upper bound (`+4 ms` → something larger)
   ONLY in the worker path (gate on `getPerformanceClockKind(perf)`).
   Bisect against ir.
3. **A/B `navigator.languages`.** With a single IP / one oracle
   session, capture ir with both `["en-US"]` and `["en-US","en"]`.
   Land whichever ir wins.
4. **Instrument worker-side WebGL reads.** D2 confirmed the worker
   uses `new OffscreenCanvas(1,1).getContext("webgl")` and reads
   `WEBGL_debug_renderer_info`. Current returns match Chrome format.
   If the ir cluster doesn't shrink after Fidelity's canvas lands,
   the next suspect is webgl parameter values specifically from the
   worker's OffscreenCanvas context (which may differ from the page
   realm's HTMLCanvasElement webgl context). Confirm via a probe
   that runs the worker source verbatim and compares
   `r.getParameter(i.UNMASKED_RENDERER_WEBGL)` between Steer and
   Chrome 146.

## Coordination

- Rebase before each D3 work session; Fidelity Agent is still live
  per `git status` (canvas + native-canvas2d + native-render
  modifications mid-round).
- Instrumentation stays env-flagged (`STEER_DEBUG_WORKER_SRC`,
  `STEER_DEBUG_WORKER_READS`, `STEER_DEBUG_WORKER_READS_TRACE`).
  Never ship as default-on.
- Oracle `tools/test-dd-trace.mts` remains clean and runnable (no
  D2 changes to it).

## Files changed (D2)

**Source:**
- `src/renderer/engine.ts`
  - `workerDebugState.enabled` now honors `STEER_DEBUG_WORKER_SRC`
    as well as the pre-existing `STEER_CANVAS_DEBUG` gate.
  - Added `workerReadDebugState` + `recordWorkerRead` + exports
    `resetWorkerReadLog` and `getWorkerReadLog`, gated on
    `STEER_DEBUG_WORKER_READS`.
  - `getWorkerNavigatorValue` hooked with `recordWorkerRead` on
    every return path; `userAgentData` is conditionally wrapped in
    a logging Proxy only when the read-log flag is on.

**Docs + probes:**
- `docs/detector-sdk-collection-site.md` — Phase 1 findings.
- `docs/detector-worker-reads.md` — Phase 2 findings.
- `docs/detector-ir-log.md` — D2.1 / D2.2 / D2.3 entries.
- `docs/detector-r2-report.md` — this file.
- `tools/detector/probe-dd-worker-source.mts` — enumerate + dump
  every DD-spawned worker's source.
- `tools/detector/probe-dd-worker-reads.mts` — capture every
  worker-realm navigator read and the worker→page postMessage
  payloads.
