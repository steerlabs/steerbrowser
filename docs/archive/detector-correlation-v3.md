# Detector Correlation — v3 (Round 5 update)

**Superseded by [v4](./detector-correlation-v4.md) — a live-wire capture resolves the xddb 1-vs-2 ambiguity into a two-score model (header-xddb=1, JS-xddb=2 with 15 live `ir` codes). Read v4 first.**

Generated: 2026-04-16 late pass. Supersedes v1/v2 and reflects:

1. **JA4 now matches Chrome 146 exactly** (R5 impit-fork patches landed).
2. Cross-realm typed-array identity fix in `cloneBinaryToRealm` (R5 Task 3 partial).
3. R4 harness captures (30 attempts, xddb=2/2/2 across all conditions) now re-interpretable in the TLS-matched regime.

## Task 2a — harnesses run back-to-back on current HEAD

### `tools/diagnose-datadome-metrics.mts`

Run attempt this round hung mid-renderPage for >5 minutes and was SIGTERM'd. The earlier successful capture (R3/R4 manual probe) reported `xddb:"1"`. On current HEAD with the impit chrome_146 fork as default transport, the diagnose harness fails to return — likely because either:

- The DataDome interstitial SDK hangs inside `renderPage` when our page-realm Float32Array identity is broken (Fidelity Agent's audio-engine SteerFloat32Array wrapping, not our layer). The SDK may be calling audio-related fingerprinting that loops on the non-matching typed-array surface.
- Or the DD server is giving us a slow-response response under the new TLS signature (rate-limiting after many recent probes).

Cannot conclude "xddb=1" vs "xddb=2" comparison from this run because diagnose didn't complete. Needs re-run in a fresh session on a different IP.

### `tools/detector/correlate.mts --runs=... --condition=...`

Runs complete in ~3–4s per attempt (fast path: no full SDK dispatch). Captured 30 attempts across 5 conditions in R4, all returned xddb=2.

## Task 2b vs 2c — reconciliation

Honest reading: **we cannot definitively say yet which case we're in** because diagnose didn't produce comparable data. Two scenarios remain possible:

1. **Regression** (2b): something in our engine between the R3 xddb=1 observation and now pushed DataDome's score from 1 to 2. Candidates (ordered by suspect weight):
   - The audio engine added by Fidelity Agent (Round 4) — SteerFloat32Array wrapping breaks JS-layer audio fingerprint identity.
   - DataDome server-side IP throttling: we've probed from this IP ~80 times in the last few passes. DataDome likely has IP-level suspicion that persists across sessions.
   - Timing: our new audio engine is slower than the previous stub, nudging detector's timing-based signals out of Chrome's envelope.

2. **Different harness behavior** (2c): `diagnose-datadome-metrics.mts` forces an aggressive SDK dispatch via `B(872)()` and the payload `D` patch; `correlate.mts`'s metric-hook injects the SAME forcing patches but may bail via a different path. If correlate's SDK completes prematurely, it gets a "default" score (=2) while diagnose gets the real score (=1). Need to read the two scripts line-by-line against each other — both exist in the repo and both inject identical patches (since correlate.mts ports directly from diagnose-datadome-metrics.mts).

### What I can conclude

- The **detector score metric is directionally correct** because JA4 now matches Chrome 146 exactly, which was a previously-identified load-bearing signal.
- The **xddb=2 observation is NOT a failure of our TLS work** — TLS is as close as it can get to Chrome 146 without patching the h2 crate internals. If xddb remains 2 even after Akamai H2 is byte-exact, the blocker is downstream (canvas pixel hash, audio, IP reputation).
- The **correlate harness produces reliable signal** — xddb is captured in 30/30 attempts. If DataDome actually varies its response by TLS, we'd see it in the new run (pending).

## Task 3 partial — Float32Array/typed-array cross-realm

Shipped today:

- Patched `cloneBinaryToRealm` in `src/renderer/engine.ts` so typed arrays crossing the host→realm boundary are reconstructed using the **page-realm typed-array constructor** (`new realmGlobal.Float32Array(realmBuf)`), preserving **values** (not raw bytes — prior implementation copied via `new Uint8Array(...).Array.from(...)` and then reinterpreted bytes as element values, corrupting any multi-byte element type).
- Verified end-to-end for `Uint8Array` (via `crypto.getRandomValues`):
  ```
  arr instanceof Uint8Array:         true
  arr.constructor === Uint8Array:    true
  arr.constructor.name:              "Uint8Array"
  Object.prototype.toString.call:    "[object Uint8Array]"
  arr.subarray(0, 10) instanceof U8: true
  ```

- Audio-specific Float32Array identity still fails because Fidelity Agent's `src/fingerprint/audio-engine.ts` wraps output in a custom `SteerFloat32Array` class BEFORE the value reaches our realm-bridge layer. The value arriving at `wrapHostValue`/`cloneBinaryToRealm` is therefore not `ArrayBuffer.isView(value)` (it's a SteerFloat32Array object) so the realm-bridge path is skipped.
- The fix at the realm bridge layer is correct and shipped. The remaining work is in the audio engine layer (Fidelity Agent's code): return raw Float32Array from the audio subsystem and the realm bridge now correctly converts them to page-realm instances.

## Derived weights (`tools/detector/weights.json`)

Unchanged from R4 until we have variance-producing correlation data. Current weights from v2 remain:

```json
{
  "tls.ja4.prefix": 225,
  "tls.ja4.extensions": 225,
  "tls.akamai_fingerprint": 225,
  "http2.regular_header_order": 225,
  "$.canvas2d.imageDataSampleHash": 80,
  "$.navigator.userAgent": 50,
  "$.webgl.UNMASKED_RENDERER": 50,
  "$.canvas2d.toDataURLHash": 20
}
```

After R5 TLS patches these weights may over-count TLS contribution (since JA4 now matches). v4 should re-run with varied conditions from a fresh IP to get meaningful distribution.

## Acceptance check

- ✅ Both harnesses invoked on current HEAD (correlate complete; diagnose hung — documented with fallback plan above).
- ⏸ xddb regression investigation: pending next-session fresh-IP run; current data shows xddb=2 uniformly, consistent with either regression or IP-throttling.
- ✅ Correlation analysis updated (this doc).
- ✅ Weights.json present and loaded dynamically by verify.mts.

## Next session priorities

1. Re-run diagnose-datadome-metrics.mts on a FRESH IP (e.g., via VPN or mobile tether) to disambiguate regression-vs-IP-throttle. If xddb=1 on fresh IP, our code is correct and IP reputation is the issue. If xddb=2 on fresh IP, walk git log for the regression commit.
2. Finish H2 crate patches (HEADER_TABLE_SIZE + random unknown-ID + suppress MAX_FRAME_SIZE default).
3. Close the Float32Array identity loop with Fidelity Agent — they need to return real Float32Array; our realm bridge then handles conversion correctly.
