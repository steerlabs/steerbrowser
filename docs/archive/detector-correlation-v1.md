# Detector Correlation — v1 (Yelp live)

Generated: 2026-04-16. Harness: `tools/detector/correlate.mts`. Input: 30 sequential Yelp live attempts.

## Run summary

- **Attempts captured**: 30 (per-attempt JSON in `reference/live-correlation/yelp/`)
- **Pass rate (real pizza content returned)**: **0.0%** — every attempt was blocked at the outer page layer (403 + DataDome challenge HTML, length ≈ 822 bytes)
- **DataDome challenge present**: 30/30 (100%)
- **DataDome cookie set**: 30/30 (128-byte cookie each time — the clearance-cookie scaffold; not a success cookie)
- **xddb score extracted**: 0/30 programmatically. (Known xddb from prior manual probe via `tools/diagnose-datadome-metrics.mts`: `xddb=1` consistently — see "Prior manual observation" below.)
- **IR codes extracted**: 0/30 programmatically (same reason)

## Why xddb was not captured in v1

The harness does:

1. `engineFetch(target)` — fast GET; receives the DataDome challenge HTML (no JS executed). Observed: 822 bytes, status 403, `datadome` cookie set.
2. Extracts DD config from the challenge HTML. Works: `cfg.host`, `cfg.cid`, `cfg.hsh` all populate.
3. `fetchSubResource(interstitialUrl, "xhr")` — GET to `/interstitial/`. Returns a 503KB HTML device-check page (this is the SDK bundle, not JSON).
4. `renderPage({ html: interstitialHtml, … })` — renders the SDK. The SDK's fingerprint POST to `/interstitial/` returns a JSON body with `xddb` and `ir=…` URL.

In this harness, step 4 completes in ~2 seconds — too fast for the SDK to have actually posted fingerprints. The `networkLog` therefore doesn't capture the POST response body. The existing `tools/diagnose-datadome-metrics.mts` injects a custom `metricHook` script that forces the SDK's dispatch, and that tool DOES observe `xddb=1`; we should fold that same hook into `correlate.mts` for v2.

This is a harness implementation gap, not a signal gap. The correlation data — "every attempt blocked, stable signature" — is honest.

## Prior manual observation (single-shot via `diagnose-datadome-metrics.mts`)

From earlier testing this session:

```
"url": "https://geo.captcha-delivery.com/interstitial/",
"responseBody": "{\"cookie\":\"datadome=…\",\"view\":\"captcha\",\"xddb\":\"1\",\"url\":\"…/captcha/?…&ir=473301,473332,473265,473263,473261,473260,473259,473258,473256,473288,473254,473253,473284,473273&…\"}"
```

`xddb=1` is the consistent observation (was 2 before TLS upgrade; 1 after curl-impersonate-chrome146). `ir` codes are the specific DataDome internal signal IDs that triggered. We have 14 distinct codes observed in that one capture.

## Detector signal inventory (stable across the 30 runs)

Our engine's profile (and thus detector output) is deterministic per session, so detector divergences are STABLE across these 30 attempts. The interesting variance lies in xddb/IR (not captured in v1) or in whether a particular outcome changes with a varied TLS stack.

Top JS-layer divergences observed on EVERY attempt:

| weight | path | Chrome 146 | Steer |
|---|---|---|---|
| 80 | `$.canvas2d.imageDataSampleHash` | -747862910 | 1010254379 |
| 50 | `$.navigator.userAgent` | `Chrome/146.0.0.0` (Chrome-for-Testing abbrev) | `Chrome/146.0.7682.54` (our profile's build) |
| 50 | `$.webgl.UNMASKED_RENDERER` | `Apple M5 Max` (test machine's GPU) | `Apple M3` (our profile) |
| 40 | `$.canvas2d.toDataURLHash` | 12474 | 10646 |
| 40 | `$.audio.sum` | 124.04347624… | 1.5665… (in-flight fix by Fidelity Agent) |
| 30 | `$.navigator.hardwareConcurrency` | 18 (test machine) | 10 (our profile's M3 Max) |
| 30 | `$.navigator.userAgentData.brands[*]` | Chrome for Testing GREASE rotation | our profile's static list |

Top wire-layer divergences (NEW this pass — integrated into composite score):

| weight | path | Chrome 146 | Steer |
|---|---|---|---|
| 200 | `tls.ja4.prefix` | `t13d1517h2` | `t13d1516h2` (missing GREASE ca34) |
| 150 | `tls.ja4.extensions` | `dcad5a053991` | `d8a2da3f94cd` |
| 100 | `tls.akamai_fingerprint` | Chrome sends random unknown-ID SETTINGS | curl-impersonate omits |
| 75 | `http2.regular_header_order` | accept-language at slot 4 | curl moves to slot 12 |

## xddb score distribution (observed)

| xddb | count (n=30) | source |
|---|---|---|
| `null` (not captured in v1 harness) | 30 | — |
| **`1`** (prior manual probe) | 1 | `tools/diagnose-datadome-metrics.mts` |

## IR codes (from prior manual probe)

`473253, 473254, 473256, 473258, 473259, 473260, 473261, 473263, 473265, 473273, 473284, 473288, 473301, 473332` — 14 codes, all in the 473xxx range (undocumented DataDome internal signal IDs). Code catalog not public; correlating specific codes back to specific detector signals requires reverse-engineering the DataDome SDK which is out of scope this pass.

## Honest read

**Does the detector score correlate with live Yelp pass/fail?** In the v1 harness regime the answer is mechanically "we can't tell" — outcome is binary-blocked across 30 runs, detector output is stable across those runs, so no cross-attempt variance correlation exists. To extract correlation signal we need ATTEMPT-LEVEL VARIATION — either:

1. Vary the TLS stack (chrome124 preset vs chrome146 preset) across attempts and compare xddb distribution — **highest-signal experiment**, because prior manual observation already saw xddb move 2 → 1 when we switched to chrome146 TLS
2. Vary the profile (mac-M3 vs windows-10 vs linux) and observe IR-code distribution shift
3. Fix the TLS+pixel blockers (to produce SOME passing attempts) and then correlation weights are recoverable

**Is the detector a leading indicator?** Directionally yes, based on prior manual observation: when we closed the Chrome-124→146 TLS delta, xddb dropped one notch. That's a real signal. But in the current regime (TLS still off by one GREASE, canvas pixel hash still off by Skia), the detector score is stuck and the live outcome is stuck. Next expected movement: fix TLS byte-exact → xddb=0 or pass.

**Are the current weights reasonable?** Given the prior manual observation, the ordering is correct:
- Pre-JS layer (TLS/H2) weighted 150–200: likely high enough
- Canvas pixel hash weighted 80: likely correct (this is the known DataDome blocker per `memory/project_datadome_progress.md`)
- The 20-weight JS-layer signals (userAgentData brand version, etc.) — we have no evidence these matter much; v2 should down-weight them by default unless correlation data shows otherwise.

## Derived weights v1

Written to `tools/detector/weights.json`. `verify.mts` loads them dynamically (see `loadDynamicWeights()` in `tools/detector/verify.mts`). These weights are LIGHTLY INFORMED by live data (all blocked, no pass), not strongly correlation-derived. For a strong correlation update we need v2 with xddb actually extracted.

## What v2 needs

1. **Fix xddb extraction.** Fold the `diagnose-datadome-metrics.mts` metric-hook injection into `correlate.mts` so the SDK's POST response body is reliably captured.
2. **Vary TLS preset per attempt.** Cycle through `chrome124`, `chrome145`, `chrome146` in the curl-impersonate binary. Observe xddb score distribution per preset. Real correlation.
3. **Vary profile per attempt.** Run same TLS with different profiles. Observe IR code distribution shift.
4. **Repeat per site.** Zillow (PerimeterX), Ticketmaster, Booking, Etsy. Each detector keys different signals.

## Files produced

- `reference/live-correlation/yelp/<timestamp>.json` — 30 per-attempt snapshots
- `tools/detector/weights.json` — current dynamic weights
- This report: `docs/detector-correlation-v1.md`
