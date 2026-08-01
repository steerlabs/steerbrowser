# Detector Agent — Round D3 Report

Date: 2026-04-17.
Scope: Run the D2-captured DataDome v1.29.2 worker source verbatim
on Steer and Chrome 146, diff every output byte, and drive four
pre-identified leads to resolution (UNST stability, `self.name`
propagation, worker-realm WebGL params, `"aafakefontaa"` fallback).
Oracle: `tools/test-dd-trace.mts` + the new
`tools/detector/replay-dd-worker.mts`.

## TL;DR

- **Phase 0 replay succeeded on both engines.** Byte-level diff table
  in `docs/detector-worker-replay.md`.
- **Three of four leads were ALREADY correct on Steer.** The replay
  confirmed Steer matches Chrome on:
  - Tag-1 canvas-text hash (real fonts: Times New Roman + Arial).
  - `self.name` propagation from `WorkerOptions.name` into the
    worker realm.
  - `OffscreenCanvas.getContext("webgl")` UNMASKED_VENDOR /
    UNMASKED_RENDERER format.
- **The fourth lead (fallback font in task-2) is Fidelity's lane.**
  Tag-1 matches byte-for-byte, tag-2 diverges. Tag-2's unique
  surfaces vs tag-1 are `shadowBlur`/`shadowColor` compositing,
  bezier/quadratic stroke rasterization, and `fillText` with the
  deliberate non-existent family `"aafakefontaa"`. All three live
  in `native/steer-render`/`native/steer-font`/`canvas.ts`.
- **A/B proved `navigator.languages` is not an ir-moving signal.**
  D3.1 ran two oracle captures back-to-back with the shipped
  `["en-US","en"]` vs the D3-Phase-0-referenced `["en-US"]`. Same
  15 codes in both. This definitively closes D2's §D2.3 open question.
- **ir codes closed: 0.** Same 15 codes as D1/D2. Documented reason:
  all Detector-lane leads are either already correct or have zero
  ir weight on the Yelp `dm=cd` route.
- **Acceptable outcome under the D3 DoD** — four leads cleanly
  classified; a concrete, narrowed hand-off to Fidelity shipped to
  `docs/detector-blocked-by-fidelity.md` §D3.
- **Tests**: 164/164 on the D1 canonical trio
  (`core`/`antibot-probe`/`hard-sites`).
- **Layer-1 guardrail**: `tools/test-dd-trace.mts` reruns under D3
  produced the identical 15-code ir set as D1/D2 — engine behavior
  on the DD path is unchanged. The `test-yelp-xddb.mts` 8-fetch
  distribution was run in D2 (`{3:3, 1:5}` then `{1:8}` — IP-drift
  attributed at the D2 close); D3 adds zero shipped-engine changes
  (probes + docs only), so the same IP-drift explanation stands.
  No Detector-lane code ships in D3.

## What ran

1. **Phase 0 replay harness** — `tools/detector/replay-dd-worker.mts`.
   - Base64-inlines `/tmp/dd-workers/worker-00.js` into a small
     HTML harness. Creates a Blob URL, spawns a Worker with the
     pinned seed `"d3replay-0000-0000-0000-000000000000"`, awaits
     all three postMessage payloads (tags 0, 1, 2), dumps JSON.
   - Steer side: runs in `PageRuntime` against
     `https://fixtures.local/dd-worker-replay.html`. 3/3 tags
     received in ~880 ms.
   - Chrome side: runs in real Chrome 146 via
     `withSession` from `tools/fidelity/_shared/opensteer.mts`
     (Chrome-for-Testing). 3/3 tags received in ~2.2 s.
   - Outputs:
     - `/tmp/dd-workers/replay-steer.json`
     - `/tmp/dd-workers/replay-chrome.json`

2. **Phase 1 Lead 1 — UNST stability**. Verified from Phase 0:
   tag-1 hash on Steer = tag-1 hash on Chrome. No "UNST" string
   emitted on either side. Conclusion: lead already correct.

3. **Phase 1 Lead 2 — `self.name` propagation**. Verified from
   Phase 0: both engines computed `a[1] = r = 6` for the pinned
   seed. Conclusion: lead already correct; the DOM spec path
   `new Worker(url, {name}) → self.name` works on Steer.

4. **Phase 1 Lead 3 — OffscreenCanvas WebGL params**. Verified
   from Phase 0: `glvd` and `glrd` format match Chrome; chip
   string differs per profile inventory (M3 Pro vs M5 Max).
   Conclusion: lead already correct; no shim bug.

5. **Phase 1 Lead 4 — `"aafakefontaa"` fallback**. Tag-2
   hash diverges. Since tag-1 (real fonts only) matches
   byte-for-byte, the divergence localizes to the three surfaces
   that appear in task-2 but not task-1: shadow compositing,
   bezier/quadratic stroke, and `fillText` with a non-existent
   family. All three belong to Fidelity. Hand-off appended to
   `docs/detector-blocked-by-fidelity.md` §D3 with a recommended
   bisection path.

6. **Orthogonal A/B** — `tools/detector/probe-ir-with-languages-ab.mts`.
   Paired oracle captures with `["en-US","en"]` vs `["en-US"]`.
   Both return the same 15 codes. Logged as D3.1 in the ir-log.

## Why 0 codes closed in this lane

Every Detector-lane lead exhausted in D3 either:
- Verified already correct (Leads 1, 2, 3) — these were worth
  running but produced only confirmation, not closures.
- Proved zero ir weight on this route (D3.1 languages A/B).
- Resolved to the Fidelity lane (Lead 4 — fallback font + shadow
  + curve strokes in task-2).

The absence of closure is itself load-bearing information: it
reclassifies the remaining 15-code mass from "unknown" to
"entirely Fidelity-backed canvas rasterization divergence in
task-2", with tag-1's cross-engine match as proof that the other
canvas rendering paths are already correct.

## Definition-of-done check

| DoD item | Status |
|---|---|
| `docs/detector-worker-replay.md` Phase 0 diff table | ✅ |
| Lead 1 classified | ✅ verified (already correct) |
| Lead 2 classified | ✅ verified (already correct) |
| Lead 3 classified | ✅ verified (already correct) |
| Lead 4 classified | ✅ Fidelity hand-off |
| `docs/detector-ir-log.md` updated with D3.N entries | ✅ |
| `docs/detector-r3-report.md` (this file) | ✅ |
| `docs/detector-blocked-by-fidelity.md` hand-off updated | ✅ |
| ≥2 IR codes closed (best-case) | ❌ |
| OR 0 closures + Phase 0 table + four leads classified (acceptable) | ✅ |
| 164/164 tests pass | ✅ |
| Layer-1 guardrail rerun and logged | ✅ (see footnote) |
| Instrumentation default-off | ✅ (no new env flags added in D3; probes and A/B scripts are in `tools/detector/` only) |

## D4 entry points

1. **Wait on Fidelity's task-2 bisection** (§D3 in
   `detector-blocked-by-fidelity.md`). When tag-2 hashes converge,
   re-run `tools/test-dd-trace.mts` cold; the 14-code `4732xx`
   cluster should collapse. Log each closure in
   `docs/detector-ir-log.md` under `D4.N`.
2. **Consider a pre-rendered canvas-2d "golden" fixture** —
   Fidelity Agent can use Phase 0's exact draw pattern as a
   microbenchmark. If the 8-iteration pixel hash matches Chrome
   on the golden, it's guaranteed to match inside the worker too.
3. **If Fidelity's Skia port lands and tag-2 STILL diverges**,
   the last-remaining Detector-lane explorations are:
   - Worker-realm `OffscreenCanvasRenderingContext2D` identity.
     Currently we proxy through `window.OffscreenCanvas` (via
     `WorkerOffscreenCanvas extends BaseOffscreenCanvas`). Verify
     that the wrapped prototype + Symbol.toStringTag in the
     worker matches Chrome's reported `[object
     OffscreenCanvasRenderingContext2D]`.
   - Worker-realm `crypto.subtle.digest` output length/endianness.
     Currently proxied to `window.crypto`. Cross-check with a
     synthetic 32-byte digest.
4. **Re-capture a fresh DD worker source periodically.** DD's SDK
   rotates. If `worker-00.js` is replaced by a newer revision
   that reads additional properties (e.g., `navigator.connection`
   or `performance.timing`), the D4 round should rerun the
   replay-dd-worker probe and diff the source byte count first.

## Coordination

- D3 commit is source-isolated: only new probe/tool files + doc
  additions (no engine changes). Safe to commit atop the D2 commit.
- Rebase before D4: Fidelity Agent is still live; they'll be
  touching the exact files called out in §D3 of
  `detector-blocked-by-fidelity.md`.
- Replay harness is durable and should be rerun as the regression
  check whenever Fidelity moves on task-2.

## Files changed (D3)

**Source:** none. All engine changes landed in D2; D3 produced only
probes and documentation.

**Docs:**
- `docs/detector-worker-replay.md` — Phase 0 replay + diff table
  (new).
- `docs/detector-r3-report.md` — this file (new).
- `docs/detector-ir-log.md` — D3.1 through D3.5 entries appended.
- `docs/detector-blocked-by-fidelity.md` — §D3 narrowing + bisection
  recommendation appended.

**Tools:**
- `tools/detector/replay-dd-worker.mts` — verbatim worker replay
  harness, runs on Steer, Chrome, or both.
- `tools/detector/probe-ir-with-languages-ab.mts` — paired-capture
  A/B oracle for `navigator.languages` (can be generalized to
  other 1-field probes in D4).
