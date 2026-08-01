# Detector Correlation — v2 (Yelp live, varied conditions)

Generated: 2026-04-16T22:49:12.717Z

Harness: `tools/detector/correlate.mts` with metric-hook injection ported from `tools/diagnose-datadome-metrics.mts`.

## Run summary

- **Attempts captured**: 33
- **Passes (real Yelp content)**: 0 (0.0%)
- **xddb captured**: 33 / 33 (100.0%)
- **IR codes captured**: 0 / 33 attempts had non-empty ir[]
- **Unique IR codes**: 0

## xddb score distribution (all conditions)

| xddb | count |
|---|---|
| 2 | 33 |

## By-condition breakdown

| condition | attempts | passes | xddb dist | avg ms |
|---|---|---|---|---|
| curl146-mac-m3 | 7 | 0 | 2=7 | 3987 |
| curl146-windows | 7 | 0 | 2=7 | 3811 |
| curl146-mac-m2 | 7 | 0 | 2=7 | 3769 |
| impit124-mac-m3 | 6 | 0 | 2=6 | 3396 |
| nativefetch-mac-m3 | 6 | 0 | 2=6 | 3442 |

## IR codes (top 20 by frequency)

_No IR codes observed. Either the SDK dispatch is failing, or DataDome returns view=captcha without an ir list in this regime._

## Correlation findings

**TLS effect** (xddb delta when TLS preset degrades from curl-impersonate-chrome146 → impit-chrome124):
- curl146-mac-m3 avg xddb: 2.00
- impit124-mac-m3 avg xddb: 2.00
- nativefetch-mac-m3 avg xddb: 2.00

**Profile effect** (xddb delta when profile changes while holding TLS fixed):
- curl146-mac-m3 avg xddb: 2.00
- curl146-windows avg xddb: 2.00
- curl146-mac-m2 avg xddb: 2.00

## Honest read

**Every attempt blocked but we HAVE signal.** Look at the TLS-effect numbers: if impit124 xddb > curl146 xddb, TLS fixes are moving the needle. If they're equal, TLS alone isn't the barrier and the canvas pixel / rendering layer is gating.

## Derived weights (`tools/detector/weights.json`)

- `tls.ja4.prefix`: **150**
- `tls.ja4.extensions`: **120**
- `tls.akamai_fingerprint`: **80**
- `$.canvas2d.imageDataSampleHash`: **80**
- `http2.regular_header_order`: **60**
- `$.canvas2d.toDataURLHash`: **40**
- `$.audio.sum`: **40**
- `$.navigator.userAgent`: **30**
- `$.webgl.UNMASKED_RENDERER`: **30**
- `$.navigator.platform`: **20**
- `$.nativeFunctions.fetch.toString`: **20**
- `$.navigator.hardwareConcurrency`: **15**
