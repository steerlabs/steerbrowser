# DataDome SDK Collection Site — Round D2 Phase 1

Date: 2026-04-17.
Probe: `tools/detector/probe-dd-worker-source.mts`
Flag: `STEER_DEBUG_WORKER_SRC=1` (enables `recordWorkerDebug` in
`src/renderer/engine.ts` without enabling the canvas-debug path that
Fidelity Agent owns).

## TL;DR

**Hypothesis 1 confirmed.** The DataDome v1.29.2 interstitial SDK
fingerprints inside a Web Worker that it spawns from a blob URL. The
page-realm Navigator/Screen/Performance prototypes are not traversed
by the collector (D1 access-log probe captured 0 reads), which is why
no JS-surface work in D1 moved the ir list.

## Worker construct observed

```
workerConstruct
  name:     "f9ead064-82b5-abda-96a8-9ba8f4005e67"  (UUID per run)
  resource: blob:https://geo.captcha-delivery.com/<uuid>
```

Exactly one worker is created per interstitial load. Source is 5,427
bytes. Full source dumped to `/tmp/dd-workers/worker-00.js`.

## What the worker reads

Decoded from the dumped source. These are the authoritative inputs to
the server-scored ir list.

**Navigator surface (function `e`):**
- `navigator.userAgent`         → sent as `ua`
- `navigator.hardwareConcurrency` → sent as `hc`
- `navigator.platform`          → sent as `pf`
- `navigator.userAgentData?.mobile` → sent as `mob` (falls back to
  `"NA"` when `userAgentData` is undefined; Chrome 146 sets it to
  `false` on desktop)
- `JSON.stringify(navigator.languages)` → sent as `lgs`
- `navigator.onLine`            → sent as `onL`

**WebGL in worker realm (function `e`, continued):**
- `new OffscreenCanvas(1,1).getContext("webgl")`
- UA branch: if Firefox >91, reads `gl.VENDOR` / `gl.RENDERER`
  directly; **otherwise** (Chrome path) reads the
  `WEBGL_debug_renderer_info` extension and calls
  `gl.getParameter(UNMASKED_VENDOR_WEBGL)` / `UNMASKED_RENDERER_WEBGL`.
- Sent as `glvd` / `glrd`.

**Timing:**
- `performance.now()` start/end bracketing the pixel work →
  duration reported in the pixel-hash payload (task tag `2`, slot 3).
- `self.name` (the UUID the page passed to `new Worker(url, {name})`)
  is used as the numeric seed for the pixel RNG (`charCodeAt` sum
  modulo 10). Identical self.name ⇒ identical draw sequence, so the
  ONLY variance across runs should come from the canvas backend's
  pixel output, font metrics, or shadow/composite behavior.

**Canvas pixel-hash pipeline (task tag `2`):**
- `new OffscreenCanvas(300,300)` → `getContext("2d")`.
- 8 iterations (indices `i=0..7`) of:
  - `createRadialGradient(...)` with pseudo-random stops from a
    51-color palette
  - `shadowBlur` up to 50, `shadowColor` from palette
  - One of 4 draw primitives (arc stroke / bezier stroke / quadratic
    stroke / fillText with random ASCII using
    `"aafakefontaa"`), plus a forced `fillText("\u25B6\uFE0F"+r)` at
    iteration index 6.
  - `getImageData(0, 0, 300, 300)` on each iteration
  - `crypto.subtle.digest("SHA-256", imageData.data)` → per-iter hash.
- Concatenate 8 hashes, SHA-256 again → final pixel hash.

**Canvas text/gradient hash (task tag `1`):**
- Separate `new OffscreenCanvas(380,55)` / then resized to `(131,115)`.
- Two `getImageData` reads after identical text draws, used to
  synthesize an "UNST" (unstable) marker if the reads disagree.
- XOR first ImageData against a 3rd gradient-composite read, hashed.

**Transport:**
- Each task wraps `self.postMessage([taskTag, result])` via a shared
  helper `t(fn, tag)`.
- The page-side Worker `onmessage` hands these into the DD environment
  payload (where they are encrypted alongside other DOM/timing
  signals and POSTed back to the `/interstitial/` server as
  `e`/`env`/`userEnv`/`payload`).

## Implications for ir

The ir codes `473253…473332` form a contiguous run. That pattern is
consistent with the server scoring 15 per-region pixel comparisons
over the 300×300 canvas (or 8 iterations × 2 comparators, plus a few
navigator-derived tells). The single `79037` fluctuator correlates
with the "UNST" unstable marker being emitted inconsistently.

**Detector lane (this round's potential closures):**
- `navigator.hardwareConcurrency`, `platform`, `userAgent`,
  `languages`, `onLine`, `userAgentData.mobile` in the WORKER realm
  (page-realm values are already pinned; worker realm uses
  `createWorkerNavigator` which historically shares fewer properties).
- `self.name` handling (must be preserved exactly as Chrome does).
- `WEBGL_debug_renderer_info` extension presence + unmasked
  vendor/renderer strings under the WORKER's OffscreenCanvas
  (different WebGL context-creation path from the page).
- `crypto.subtle.digest` on SHA-256 — must return deterministic
  SHA-256 (if the digest path differs or returns a different length
  ArrayBuffer, every pixel-hash iteration diverges).

**Fidelity lane (off-limits per hand-off):**
- The actual pixel bytes that `getImageData` yields from the
  radial-gradient / shadow / bezier / fillText chain are in
  `docs/detector-blocked-by-fidelity.md`; no amount of Detector-lane
  work fixes those.

## Next

- Phase 2 — instrument `createWorkerNavigator` in
  `src/renderer/engine.ts` with an env-flagged read logger, capture
  every field the SDK touches in the worker realm, and compare against
  Chrome 146. Write `docs/detector-worker-reads.md`.
- Phase 3 — close divergences one at a time with ir ledger entries in
  `docs/detector-ir-log.md` under `D2.N` headings.
