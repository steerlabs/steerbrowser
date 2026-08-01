# DataDome Worker Reads — Round D2 Phase 2

Date: 2026-04-17.
Probe: `tools/detector/probe-dd-worker-reads.mts`
Flags: `STEER_DEBUG_WORKER_READS=1` (enables
`workerReadDebugState` in `src/renderer/engine.ts` ≈ lines 191–248)
and optionally `STEER_DEBUG_WORKER_SRC=1` for worker postMessage
capture.

## Confirmed worker-realm reads (2 renders → 2 worker instances)

```
  4 × WorkerNavigator.userAgent          → Mozilla/5.0 (Macintosh; …) Chrome/146.0.7682.54 Safari/537.36
  4 × WorkerNavigator.userAgentData      → {"brands":[Chromium/146, Google Chrome/146, Not?A_Brand/99],"mobile":false,"platform":"macOS"}
  2 × WorkerNavigator.userAgentData.mobile → false
  2 × WorkerNavigator.hardwareConcurrency → 10
  2 × WorkerNavigator.platform           → MacIntel
  2 × WorkerNavigator.languages          → ["en-US","en"]
  2 × WorkerNavigator.onLine             → true
```

All reads are allowed by the current `createWorkerNavigator` allowlist.
No read returns `undefined` and no property has an error path. The
`userAgentData` proxy wrap captured the `.mobile` sub-read used by the
DataDome `t.mob = navigator.userAgentData?navigator.userAgentData.mobile:"NA"`
expression — Steer returns `false`, matching Chrome 146 (not the
`"NA"` fallback).

## Worker → page postMessage payloads (authoritative: these are what
DD receives, modulo envelope encryption)

```
[1, "05f08ac0a46b2c0956bdb23adab25f77e8de379cf44d44121ae922210f96b2bf"]
[2, [7, 7, "5a835cf1f1ab9f1762ca36c36b087447a40afb596c8976caeeee798fff5bfe52", 1061.7]]
[0, {
  "ua":"…Chrome/146.0.7682.54 Safari/537.36",
  "hc":10,
  "pf":"MacIntel",
  "mob":false,
  "lgs":"[\"en-US\",\"en\"]",
  "onL":true,
  "glvd":"Google Inc. (Apple)",
  "glrd":"ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)"
}]
```

- Task tag `1` (canvas-text hash): deterministic across the 2 worker
  runs captured — `"05f08ac0…"` identical. No "UNST" marker emitted.
- Task tag `2` (pixel-hash): `[7, 7, sha256, duration_ms]`.
  - `a[0]=7` hardcoded
  - `a[1]=r` = `(self.name_char_sum % 10) || 1`. `r=7` is reproducible
    for the DD-picked name format.
  - duration `1061.7 ms` — **this is an order-of-magnitude slower
    than real Chrome**. Real Chrome on M-series Mac completes 8× 300×300
    OffscreenCanvas + SHA-256 in ~30–120 ms. See "Follow-ups" below.
- Task tag `0` (navigator/webgl fingerprint):
  - `ua` / `pf` / `mob` / `onL` match Chrome exactly.
  - `hc` = **10**; Chrome-146 macOS baseline reference captured earlier
    says 18 on an M5 Max; profile `mac-chrome-146-m3-retina` pins to
    10 (M3 Pro, 10 cores). Plausible for Chrome on an M3 Pro.
  - `lgs` = `"[\"en-US\",\"en\"]"`; Chrome baseline captured earlier
    says `["en-US"]` only. This is a 1-element vs 2-element array
    difference. Both are valid Chrome outputs depending on OS
    settings, but the Yelp `dm=cd` oracle may prefer the 1-element
    form. **Candidate for a D2.x fix.**
  - `glvd` = `"Google Inc. (Apple)"` — matches Chrome's format exactly
    (vendor-specific parenthesized vendor string).
  - `glrd` = `"ANGLE (Apple, ANGLE Metal Renderer: Apple M3,
    Unspecified Version)"` — matches Chrome's ANGLE format. Chip name
    ("M3") differs per profile; should match the UA's implied chip.

## Divergences vs Chrome 146 (`reference/chrome-146-macos/detector/chrome-146-baseline.json`)

| Field | Chrome | Steer (worker) | Verdict |
|---|---|---|---|
| navigator.userAgent | `…HeadlessChrome/146.0.0.0…` | `…Chrome/146.0.7682.54…` | Steer **better** (non-headless label) |
| navigator.hardwareConcurrency | 18 | 10 | profile-local; both plausible |
| navigator.platform | MacIntel | MacIntel | match |
| navigator.userAgentData.mobile | false | false | match |
| navigator.languages | `["en-US"]` | `["en-US","en"]` | **differ** |
| navigator.onLine | true | true | match |
| webgl UNMASKED_VENDOR | `Google Inc. (Apple)` | `Google Inc. (Apple)` | match |
| webgl UNMASKED_RENDERER | ANGLE M5 Max | ANGLE M3 | profile-local; both plausible |

## Actionable items (D2 Phase 3 candidates)

1. **`navigator.languages` mismatch.** The D1 profile ships a 2-
   element `["en-US","en"]` list; the Chrome 146 headless reference
   and the typical Chrome default on a fresh macOS install is a
   1-element `["en-US"]` list. Align via profile. **Low-risk;
   test oracle before/after.**

2. **Pixel-hash task-2 duration (1061.7 ms).** The reported duration
   is ~20× real Chrome. If DD scores anomalously slow fingerprint
   durations, this is a tell. Two options: a) if `performance.now()`
   in the worker is real wall time, calibrate the digest-timing
   correction in `workerCrypto.subtle.digest` so the accumulated
   delta lands in the 30–120ms window; b) if the backend canvas IS
   that slow, this is a Fidelity-lane blocker.

3. **Worker-realm `webgl` probe via OffscreenCanvas.** The SDK uses
   `new OffscreenCanvas(1,1).getContext("webgl")` and then reads
   `WEBGL_debug_renderer_info`. Verified today via postMessage that
   our worker returns Chrome-format strings. No fix needed unless
   a divergence surfaces against a fresh Chrome capture.

4. **`.mobile` sub-read preserved.** Our `userAgentData` is a live
   page-realm object; when accessed across the VM boundary via the
   Proxy, `.mobile` returned `false` correctly. No shim needed.

## Next

- Phase 3: apply `languages` fix; re-run oracle; record ir diff under
  `D2.1 — navigator.languages` in `docs/detector-ir-log.md`.
- Measure `task-2 duration` before claiming any timing fix; only
  intervene if the measured value exceeds the tolerance window DD
  plausibly enforces (empirically: a single fake-slow run's ir set
  should be the control).
