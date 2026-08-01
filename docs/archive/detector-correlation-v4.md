# Detector Correlation — v4 (Round 5 late-pass resolution)

Generated: 2026-04-16 very late pass. Supersedes v3's ambiguity. A live trace of the full interstitial flow on `yelp.com/search?find_desc=pizza&find_loc=San+Francisco` resolves the xddb 1 vs 2 mystery: **there are two separate detector scores, and we see both**.

## The two-score model (confirmed from live wire)

DataDome scores a request in two layers, at different stages of the pipeline:

### Layer 1 — server-side pre-JS ("header xddb")

- Set on the **response headers** of the blocked 403 page (`x-dd-b`).
- Based entirely on pre-JS signals: TLS ClientHello, HTTP/2 SETTINGS, headers, IP reputation, path.
- **Current state: xddb=1** (8/8 attempts after R5 JA4 fix, was **xddb=2** before R5 TLS work).

### Layer 2 — SDK/fingerprint ("JS xddb")

- Returned in the **body of the POST** the interstitial SDK sends to `https://geo.captcha-delivery.com/interstitial/`.
- Based on the full JS-layer fingerprint the SDK collects: canvas hashes, audio hashes, webgl, timing, plugin list, DOM probes, etc.
- **Current state: xddb=2**, with the list of failing detectors carried in `ir=…` (see below).

The two scores are combined downstream to pick the `view` the site shows: `"none"` (pass-through), `"captcha"` (visual challenge), or an outright block. When Layer 2 returns xddb=2 the site stays on captcha regardless of Layer 1.

## Live capture (2026-04-16, from `tools/test-dd-trace.mts`)

### Request

```
GET https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco
```

### Layer 1 (response header) — xddb=1

```
HTTP/1.1 403
x-dd-b: 1
content-type: text/html;charset=utf-8
set-cookie: datadome=…
```

This is the **pre-JS** bucket and is as low as it can go without dropping captcha entirely. The R4 correlate harness that observed uniform xddb=2 *was* reading this header — and confirms the R5 TLS fix (JA4 0xca34 + chrome_146 ext order + WINDOW_UPDATE) moved it from 2→1.

### Interstitial fetch — 200 OK

Our solver constructs the interstitial URL from the challenge `dd={…}` config and GETs it directly (bypassing the captcha-delivery iframe that our engine doesn't run). Returns 503 KB of HTML + SDK. This succeeds.

### Layer 2 (SDK POST response) — xddb=2 with ir=…

After `PageRuntime.load()` and 2 render cycles, the SDK executes inside our engine and POSTs its collected fingerprint to `https://geo.captcha-delivery.com/interstitial/`. DataDome responds with:

```json
{
  "cookie": "datadome=gW_KHZsz5Y…",
  "view": "captcha",
  "xddb": "2",
  "url": "https://geo.captcha-delivery.com/captcha/?...&t=bv&s=46977&ir=473256,473288,473259,473258,473253,79037,473284,473254,473273,473301,473332,473265,473261,473260,473263&dm=dc_ir&b=0"
}
```

Fifteen `ir` codes fired: **473256, 473288, 473259, 473258, 473253, 79037, 473284, 473254, 473273, 473301, 473332, 473265, 473261, 473260, 473263**.

These are the live JS-layer detectors we're currently failing. `t=bv` means the server has downgraded this into a **browser-verification** flow — it wants a visual captcha solution (dm=dc_ir, b=0) on top of our fingerprint. The solver currently returns null because `view="captcha"` is treated as "did not pass" — which it is.

## Implications

1. **The R5 TLS work is validated on the wire.** Header-xddb is 1 across all captured attempts. There is nothing more we can extract from the TLS/H2/headers layer without getting into IP reputation territory.
2. **The correlate.mts "xddb=2 uniformly" observation is not a harness bug nor an IP throttle.** It was reading Layer 1 when Layer 1 was still 2, pre-R5. After R5 the same harness would now read xddb=1.
3. **The real gating signal is Layer 2, and we now see it cleanly: 15 discrete JS-layer detectors.** Reducing this list is the path to `view:"none"` and status 200.
4. **The solver's return path is correct** — view:"captcha" means DD wants a visual solve. Our solver shouldn't pretend it passed. The right move is either (a) flip each ir code by fixing the JS surface it's probing, or (b) render & auto-solve the visual captcha (out of scope for Detector Agent; would require a captcha-solving integration).

## What each ir-code bucket probably is (heuristic from DataDome's open-source obfuscator history)

Without DataDome's internal mapping we can't be 100% sure what each code means. From prior code archaeology (older 79xxx codes are known; new 473xxx are post-2024 obfuscated replacements) the probable buckets are:

- **Canvas pixel hash / toDataURL / getImageData** — our Skia/native bridge still doesn't pixel-match Chrome on macOS exactly.
- **Audio context / OscillatorNode buffer hash** — Fidelity Agent's SteerFloat32Array wrapping (realm-bridge incompatible) almost certainly fires at least one code here.
- **WebGL readPixels / UNMASKED_RENDERER** — profile-driven but depends on GPU-specific output byte-exact.
- **Plugin list / navigator.plugins constructor authenticity** — recently re-tightened by DD.
- **Performance API timing envelopes / rAF cadence** — if our clock calibration is off even by microseconds, detectable.
- **Function.prototype.toString hash of instrumented prototypes** — any override whose `.toString()` doesn't match `function X() { [native code] }` exactly.
- **Worker env probing** — if the Worker global surface differs from page's.

Confirming which code maps to which requires a separate experiment: flip one variable at a time, re-capture the POST response, diff the ir list. That's a Fidelity-Agent-owned investigation.

## Next session for this thread

1. Publish the full ir-list as the ground-truth regression test. Any signal change (canvas sharper, audio fix, etc.) should reduce the list. Target: **zero ir codes → view:"none" → xddb=0 → 200 OK**.
2. Coordinate with Fidelity Agent: their audio/canvas/webgl work should each reduce the ir list. Our role is to keep the wire layer locked at xddb=1 and to maintain the diagnostic harness that prints the live ir list.
3. The visual-captcha path (view=captcha → render captcha page → solve) is not Detector Agent's lane. If the user wants to bypass via solver, that's a separate integration.

## Tooling

- `tools/test-dd-trace.mts` — new harness that walks the full flow: initial 403 → interstitial GET → PageRuntime load/render → extract POST response body → verify second navigation. Prints both xddb layers and the ir list. This is now the primary fidelity oracle for the JS layer.
- `tools/test-yelp-xddb.mts` — 8-attempt sweep that captures the **header xddb** distribution. Current: {"1": 8}. Use this to confirm Layer 1 regressions.
- `tools/detector/correlate.mts` — reads header xddb only. Useful for Layer 1 correlation; does not observe Layer 2.
