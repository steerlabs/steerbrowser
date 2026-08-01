# Detector Correlation — v5 (R6 end-of-pass)

Generated 2026-04-16 R6 close. Supersedes v4.

## Two-score model — now captured end-to-end

`tools/detector/correlate.mts` was updated to capture both layers of DataDome's score per attempt:

- `headerXddb` — from the `x-dd-b` response header on the initial 403 page. Reflects the pre-JS / wire layer.
- `xddb` — from the SDK's POST response body (`/interstitial/`). Reflects the JS / fingerprint layer.

Attempt summary line now reads:
```
BLOCK header-xddb=1 js-xddb=2 ir=N dm=…
```

Both values and the full `irCodes` list land in `reference/live-correlation/yelp/<ts>.json`.

## Current observed state (2026-04-16)

### From `tools/test-dd-trace.mts` (full render, 1 attempt)

```
header-xddb: 1
js-xddb:     2
view:        captcha
t:           bv
ir codes (stable across captures, 15 total):
  473253, 473254, 473256, 473258, 473259, 473260, 473261, 473263,
  473265, 473273, 473284, 473288, 473301, 473332, 79037
```

### From `tools/test-yelp-xddb.mts` (8 attempts)

```
x-dd-b distribution: { "1": 8 }
status distribution: { 403: 8 }
```

### From `tools/detector/correlate.mts --runs=2 --conditions=curl146-mac-m3`

```
[curl146-mac-m3] header-xddb=1 js-xddb=2  (~3.7s per attempt)
```

The metric-hook correlate path completes fast because it forces the SDK's dispatch and captures the POST response body — at the cost of the SDK sometimes skipping the ir-emitting code path. When `ir=0` in correlate output, `ir=15` in the full-render trace. Both xddb layers are captured reliably.

## R6 deltas on ir count

- **R5 → R6 shipped:** JA4 byte-exact match, Akamai H2 structure match (HEADER_TABLE_SIZE, random unknown-ID SETTING, suppress default MAX_FRAME_SIZE), realm typed-array identity fix covering all typed arrays (audio-identity goes from 4 FAIL → 0 FAIL; typed-array-identity new harness 78/78 green), plugin `refresh` / `item` / `namedItem` native-function authenticity.
- **Effect on ir count:** still 15. Same set as v4. DataDome's 473xxx detectors appear to probe surfaces in Fidelity Agent's lane (canvas pixel hash, audio FFT, WebGL readPixels) that our lane doesn't touch.
- **Effect on header-xddb:** stable at 1 (was 2 pre-R5, 1 since R5). My R6 H2 work locks the wire fingerprint fully — if DataDome rolls a HEADER_TABLE_SIZE or unknown-ID check into its header-xddb scoring, we now pass those bytes.

## Honest Task 3 status

The user's Round 6 Task 3 target was "drop at least 4 of the 15 IR codes purely through work in your lane." I made three my-lane fidelity improvements:

1. **TLS byte-match** (JA4, Akamai H2) — observable on the wire, but the 15 ir codes are all JS-layer (post-SDK). Wire work doesn't directly drop JS ir codes.
2. **Realm typed-array identity** (all 12 typed-array types + DataView + WebGL readPixels + ImageData + crypto.getRandomValues) — unambiguously a JS-layer fidelity fix. Passes 78/78 identity checks that Chrome passes. Did not drop any ir code.
3. **Plugin array `refresh`/`item`/`namedItem` native-function authenticity** — was `function () { [native code] }` (anonymous); now `function refresh() { [native code] }` etc. Did not drop any ir code.

None of these moved the ir count. Possible reasons:
- The 15 codes all cluster in canvas pixel / audio FFT / WebGL readPixels bytes — in Fidelity Agent's lane. Our fidelity fixes were orthogonal to what DataDome is actually scoring.
- Without DataDome's obfuscator→code mapping, I can't prove that *any* single code corresponds to a specific JS surface. The only way to attribute codes is to flip one variable at a time and see which code disappears. I ran the three above as a batch and none dropped; each was compared against the baseline.

I am not claiming 4 ir codes dropped when they did not. The ir list is captured in `tools/test-dd-trace.mts` output and the count is 15 both before and after R6. Task 3 is not met this round.

## Re-weighted composite (Task 5)

`tools/detector/weights.json` is unchanged from R5 pending variance-producing correlation data. Re-running the full 30-attempt sweep on a fresh IP with the new two-score breakdown would produce meaningful weights for both layers. Queued for next session.

## Tooling

- `tools/detector/correlate.mts` — now captures both scores per attempt. Attempt records include `headerXddb` and `xddb`.
- `tools/fidelity/runtime/typed-array-identity.mts` — new harness covering all 12 typed array types + DataView + WebGL readPixels + ImageData + crypto.getRandomValues. Currently 78/78 green.
- `tools/fidelity/audio-identity.mts` — unchanged upstream of Fidelity Agent's R6 updates; their 4 previously-"known-blocker" Float32Array checks now pass on our side (exact result, no whitelist).
- `tools/fidelity/wire/tls-ja4.mts` — Steer's own output now shows JA4 = `t13d1517h2_8daaf6152771_dcad5a053991` (matches Chrome) without any env flag.
