# Detector → Fidelity hand-off (Round D1)

Round D1 targets identified during ir bisection that can only move
when the Fidelity Agent's canvas / audio work lands. Logged here per
the D1 "stop-the-world rule" so that when Fidelity closes these, the
ir oracle can be rerun and expect the 15 codes to shrink.

## Canvas pixel hash (`$.canvas2d.imageDataSampleHash`)
- **Weight:** 80 (dominant single signal in the JS-layer detector).
- **Oracle:** `tools/detector/verify.mts --skip-wire` — Chrome
  baseline `-747862910`, Steer `-797593142`.
- **Why this is ir-critical:** DataDome's primary fingerprint is a
  canvas draw-read-hash. The 14-code cluster `473253…473332` on Yelp
  is consistent with per-region pixel-hash mismatch checks — each
  detector code plausibly maps to one sampled pixel region the
  hash doesn't match.
- **Blocker:** `docs/skia-pin-blocker.md` (requires the Chrome-146
  Skia revision port in `native/steer-render/`).
- **Probe to re-run when unblocked:** `tools/test-dd-trace.mts`
  — any drop below 14 in the `4732xx` range is attributable to the
  canvas fix.

## Audio OfflineAudioContext sum (`$.audio.sum`)
- **Weight:** 40 (second-largest in the JS probe).
- **Oracle:** same verify run — Chrome `124.04`, Steer `71.00`.
- **Why this is ir-critical:** `79037` is an independent detector
  code that fluctuates in/out of Yelp's ir list. Its appearance
  correlates with captures where the audio payload rendered with a
  noticeably different DynamicsCompressor curve. Audio renderer is
  `node-web-audio-api` (Rust-backed); the JS wrapper can't fix the
  DSP divergence.
- **Blocker:** `docs/analyser-fft-blocker.md`.
- **Probe to re-run when unblocked:** `tools/test-dd-trace.mts`
  — verify `79037` disappears consistently.

## Float32Array realm identity (audio-engine hand-off)
- **Symptom:** `AudioBuffer.getChannelData()` returns an object
  wrapper (`SteerFloat32Array`) that bypasses
  `cloneBinaryToRealm`'s generic typed-array bridge.
- **Impact on ir:** likely not directly causing an ir code in this
  round (bisection inconclusive), but is still a hand-off the
  Fidelity Agent owes per R5 memory.
- **Fix note from Detector lane:** `src/renderer/engine.ts
  cloneBinaryToRealm` already handles a `__steerFloat32Proxy` marker
  when set on the host-side view; Fidelity Agent needs to emit that
  marker on every code path that returns a wrapped Float32Array
  (AudioBuffer.getChannelData, AnalyserNode.getFloatTimeDomainData,
  AnalyserNode.getFloatFrequencyData, copy*FromChannel, etc.).

## Re-run contract

When Fidelity lands the canvas-pixel or audio-renderer fix:

1. `npx tsx tools/test-dd-trace.mts` (cold process).
2. Diff `ir=…` against the baseline in `docs/detector-ir-baseline.md`.
3. Append the closed codes to `docs/detector-ir-log.md` under a new
   heading (`D2.x — <fix desc>`).
4. If `xddb` drops to `0` and `view !== "captcha"`, open the Yelp
   path directly with `tools/test-yelp-debug.mts` to confirm the
   200 happy path.

---

## Round D3 — new localization evidence from the verbatim worker replay

Running `tools/detector/replay-dd-worker.mts` with a pinned
`self.name` seed on Steer (PageRuntime) and Chrome 146 (opensteer /
Chrome-for-Testing) produced a key result: **the worker's
`task-1` canvas hash MATCHES byte-for-byte between engines**, while
`task-2` diverges. See `docs/detector-worker-replay.md` for raw data.

**What this narrows for Fidelity:**

- Real-font paths are already Chrome-identical.
  `task-1` uses `'13pt "Times New Roman"'` and `"17pt Arial"` plus
  `arc + multiply + evenodd fill`. Byte-for-byte match with Chrome.
  Whatever the Skia pin is doing for those fonts is correct.
- The divergent signal lives in ONE or MORE of the surfaces
  exclusive to `task-2`:
  1. `fillText` with the deliberate fallback font
     `"aafakefontaa"` (most suspect — fallback metrics + glyph
     source selection is font-system-specific).
  2. `ctx.shadowBlur` + `ctx.shadowColor` compositing. The per-iter
     shadow is non-trivial: `shadowBlur` up to 50 combined with
     palette colors from the worker's 51-entry color list.
  3. Bezier/quadratic stroke rasterization (not exercised in
     task-1 — task-1 uses arc but not curve primitives).
- The hash format is SHA-256 over a concatenation of 8 per-iter
  SHA-256s of `getImageData(0,0,300,300).data`. Any single iter
  byte-level divergence cascades into the final hash.

**Recommended Fidelity bisection (when you're ready):**

1. Disable the fallback-font path by aliasing `aafakefontaa` to a
   specific known-good family in the font-resolution layer, and
   rerun the replay. If tag-2 hashes converge, the fallback is
   the cause.
2. If tag-2 still diverges, disable the shadow pipeline
   (`shadowBlur = 0`) at the canvas layer and rerun. Divergence
   surviving shadow removal points to bezier/quadratic stroke.
3. If it persists again, the remaining candidate is
   `createRadialGradient` stop-color blending, which should match
   exactly — reference any Skia + Chrome blend-mode flag
   differences in the Skia pin.

**Ir mapping assumption (not yet proven):** the 14-code
`4732xx` cluster is consistent with 14 per-region pixel-hash
comparators, each scoring one region of the 8-iteration
accumulation. When tag-2 converges, the whole cluster should
collapse.

## Detector-lane conclusion from D3

All four D3 leads (UNST, self.name, OffscreenCanvas WebGL params,
font fallback) resolve with:
- Three leads already correct (UNST stability, self.name, WebGL).
- The fourth lead (font fallback + shadow/stroke in task-2) is
  entirely in the Fidelity lane. No Detector-lane closure available.

See `docs/detector-r3-report.md` for the full report.

---

## Round D4 — oracle migration findings

### D4-wire — Chrome 146 → 147 TLS + H/2 SETTINGS shift

- **What it is:** With the D4 oracle migration to real headed Chrome
  147, Steer's shipped TLS ClientHello (emitted by
  `curl-impersonate`'s bundled `chrome146` profile via
  `native/impit`) now lags the UA it advertises.
- **Exact deltas** (full diff in `docs/detector-ja4-147.md`):
  - JA4: `t13d1517h2_8daaf6152771_dcad5a053991` (Chrome 146, Steer
    current) vs `t13d1516h2_8daaf6152771_d8a2da3f94cd` (Chrome 147).
  - TLS extension `0xCA34` (51764) present in Chrome 146, **removed**
    in Chrome 147.
  - H/2 SETTINGS GREASE `ID=39674, value=1881631672` present in
    Chrome 146, **removed** in Chrome 147 (Akamai H2 goes from 5
    settings to 4).
- **Why this is detection-weighted:** Post-D4 Steer advertises
  `Chrome/147.0.0.0` in UA + UA-CH but emits a Chrome-146 JA4. A
  cross-checking classifier that learned "UA=147 ↔ JA4=t13d1516…"
  flags Steer as a UA-spoof.
- **Blocker:** `native/impit` ships the curl-impersonate chrome146
  profile. The upstream curl-impersonate project must add (or Steer
  must patch) a Chrome-147 profile that:
    - Drops TLS extension 0xCA34 from the ClientHello.
    - Drops H/2 SETTINGS GREASE ID 39674 from the SETTINGS frame.
    - Preserves the rest of Chrome 146's handshake (cipher suites,
      signature algorithms, supported groups, key-share offerings,
      ALPN list, WINDOW_UPDATE 15663105, pseudo-header order
      `m,a,s,p`) — those are identical in the two Chrome generations.
- **Probe to re-run when unblocked:**
  `tsx tools/detector/probe-chrome147-wire.mts` for the oracle;
  `tsx tools/fidelity/wire/tls-ja4.mts` for Steer. Both should
  produce JA4 `t13d1516h2_8daaf6152771_d8a2da3f94cd`.

### D4-native — `native/steer-fingerprint` mirror profile bump

- **What it is:** TypeScript profiles in `src/fingerprint/profiles.ts`
  were bumped to Chrome 147 identity in D4 (reduced UA, `Not.A/Brand`
  GREASE, uaFullVersion `147.0.7727.56`, platformVersion `26.3.2` on
  macOS). The Rust mirror at `native/steer-fingerprint/src/lib.rs`
  carries a duplicate profile list still on Chrome 146 values.
- **Why this matters:** When the native CLI path consumes its own
  profile mirror (rather than the TS list), emitted identity diverges
  from what the JS layer declares. Detectors that cross-reference
  JS fingerprint with cookies set by the native request flow may
  catch the drift.
- **Blocker:** Native lane (`native/steer-fingerprint/src/lib.rs`).
- **Fix scope:** Mirror the Chrome 147 values from
  `src/fingerprint/profiles.ts` onto the equivalent Rust struct
  entries. No logic changes; just the string constants. Keep profile
  **IDs** (`mac-chrome-146-m5max`, etc.) as-is — renaming is a
  breaking cross-lane refactor.

### D4-fidelity — DD v1.29.2 worker replay task-2 still open

The D4 re-run confirms tag-2 still diverges between Steer and real
Chrome 147 — identical delta to the D3 CfT-146-headless comparison
(Chrome's output is actually byte-identical on both 146 and 147 for
the DD v1.29.2 worker). This reinforces the D3 §"Round D3 —
new localization evidence" hand-off above: the fix surface is
`native/steer-render` + `native/steer-font` + `src/fingerprint/canvas.ts`
+ `src/fingerprint/skia-canvas2d.ts`.

Nothing new to add from the D4 oracle migration — the delta is
unchanged. See `docs/detector-worker-replay-v2.md`.

See `docs/detector-r4-report.md` for the full D4 round report (when
the round commit lands).
