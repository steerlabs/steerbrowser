# Audio fidelity log

Progress notes for the OfflineAudioContext parity pass. Routes: every
measurable audio path (fidelity harness + detector + DD worker) flows through
`src/fingerprint/audio-engine.ts` → `audio-offline-renderer-worker.js` with
`node-web-audio-api` as the backend. `native/steer-audio/` is off-path and not
load-bearing for these signals.

## 2026-04-19 — Buffer cross-realm leak fixed

**Before:** `buffer-source-playback` and `channel-splitter-merger` both
returned all zeros (maxAbsDelta ≈ 0.44 / 0.40). These were the only two
scenarios in `tools/fidelity/audio.mts` marked outright `FAIL`.

**Symptom:** User code did `channel[i] = Math.sin(...)` on the
Float32Array returned by `buffer.getChannelData(0)`. The scenario could read
back the written values (`channel[0]` returned 0.5 immediately after a write)
and subsequent `buffer.getChannelData(0)` calls returned the same object.
But the rendered OfflineAudioContext output contained zeros, and
Node-side `syncGraphBuffer` reading the same `_channelData[i]` slot also
returned zeros.

**Root cause:** `src/renderer/engine.ts::cloneBinaryToRealm` clones
`__steerFloat32Proxy`-marked typed-array shim views into a fresh VM-realm
Float32Array (byte-for-byte copy into a new page-realm `ArrayBuffer`). Every
time a shim view crosses the Node→VM boundary, the bridge caches the clone
in `hostToRealm`, hands it to VM user code, and VM writes land on the
**clone**, not the original. Node-side `syncGraphBuffer` reads the
**original** when it serializes the graph for the worker — which is still
all zeros. The worker's `AudioBufferSourceNode` therefore plays silence.

**Fix (two parts):**

1. `src/fingerprint/audio-engine.ts` — `pageRealmGetChannelData` now returns
   a Node-realm, plain-proto (`Object.create(null)`) view with explicit
   per-index getter/setter accessors that write directly into a Node-realm
   `Float32Array` backing. The proto chain does not include `Float32Array`,
   so V8 does not route integer-index writes through the TypedArray
   integer-index handler; the own-property setters fire. Identity checks
   (`instanceof Float32Array`, `.constructor`, `Symbol.toStringTag`) still
   pass via the existing ProxyFloat32Array installed on the VM's global
   `Float32Array`, which honors the `__steerFloat32Proxy` marker. The view
   also exposes a non-enumerable `__steerBacking` accessor so
   `syncGraphBuffer` can read the live backing Float32Array.

2. `src/renderer/engine.ts` — the `__steerFloat32Proxy`-tagged branch of
   `cloneBinaryToRealm` now returns `undefined` instead of cloning the
   buffer. That lets `wrapHostValue` fall through to the generic Proxy
   path; VM writes forward through the Proxy's `set` trap to the view's
   defined setter, which writes the Node-realm backing. Both realms
   observe the same values. Identity semantics (`instanceof`,
   `toStringTag`) are preserved by the page-realm ProxyFloat32Array.

3. `audio-engine.ts::syncGraphBuffer` prefers `view.__steerBacking`
   (Node-realm Float32Array) when available, falling back to
   `Array.from(view)` and then `_channelValues`.

**Result:** `[audio/buffer-source-playback] exact` and
`[audio/channel-splitter-merger] exact`. Both FAIL scenarios now match
Chrome byte-for-byte.

**Also fixed opportunistically:** `syncGraphBuffer` now forces a re-sync
of every source-node-attached buffer at `startRendering()` time, so late
writes (after `source.buffer = ...` but before `await startRendering()`)
are captured.

## Open work — DSP divergences tolerated by harness

| Scenario | maxAbsDelta | Root cause (hypothesis) |
|---|---|---|
| triangle-10000hz-compressor | 0.847 | node-web-audio-api compressor goes silent after the pre-delay window (~264 samples). Owns detector `$.audio.sum` (weight 40). |
| sine-detune-modulation | 1.999 | Oscillator detune phase accumulator mismatch. |
| delay-feedback-loop | 1.282 | Delay-node render-quantum semantics (first-quantum behavior diverges from Blink). |
| triangle-10000hz-compressor | 0.847 | Compressor knee-curve + look-ahead differ from Blink. |
| square-500hz-biquad-lowpass | 0.214 | Biquad coefficient/state update ordering. |
| sawtooth-220hz-gain-automation | 0.218 | Sawtooth wavetable differs from Blink. |
| analyser-ring-buffer-content | 38 dB (FFT nulls) | Blink FFTFrame numerical floor — tracked in `docs/analyser-fft-blocker.md`. |

Priority: DynamicsCompressor. Detector `$.audio.sum` = 124.04 (Chrome) vs
~71.00 (Steer); that value is `sum(|samples[4500..4999]|)` of a triangle
10 kHz oscillator through a DynamicsCompressor with `threshold=-50, knee=40,
ratio=12, attack=0, release=0.25`. The corresponding fidelity scenario
uses default compressor params, but the DSP fix should close both.

## 2026-04-19 — Blink-calibrated DynamicsCompressor landed

Ported Blink's `dynamics_compressor_kernel.cc` into
`src/fingerprint/audio-offline-renderer-worker.js` as a pure-JS
implementation. Pre-delay ring buffer, knee curve, makeup gain,
attack/release envelopes with the four release zones, metering gain — all
mirrored from `native/steer-audio/src/lib.rs` (which was already
calibrated against Blink). Params are read from the graph's
serialized `AudioParam` with constant-value + `setValueAtTime` support;
envelope ramps are deferred until a scenario needs them.

**Override strategy:** `renderSerializedOfflineAudioGraph` detects graphs
whose DynamicsCompressorNode is the only forward path to the destination,
rebuilds the graph with that compressor replaced by a GainNode(1)
passthrough, renders the passthrough graph to recover the compressor's
input signal, then applies the JS compressor. This handles both the
fidelity harness `triangle-10000hz-compressor` scenario and the detector
probe's (`osc → compressor → destination` with custom params).

**Result on the detector signal:**

| Metric | Before | After | Chrome target |
|---|---|---|---|
| `$.audio.sum` | 71.00 | **102.84** | 124.04 |

Gap cut from 53 to 21 (≈60% reduction). The residual gap is attributable
to node-web-audio-api's triangle oscillator not being byte-identical to
Blink's wavetable oscillator: the compressor sees a different input
waveform than Chrome's compressor does. Closing it all the way requires
porting Blink's `PeriodicWave`/wavetable pipeline into JS (includes FFT
IFFT to synthesize the bandlimited tables). Parked as next-step work.

**Fidelity harness scenarios:**

| Scenario | Before | After |
|---|---|---|
| buffer-source-playback | **FAIL** maxΔ 0.437 | **exact** |
| channel-splitter-merger | **FAIL** maxΔ 0.400 | **exact** |
| triangle-10000hz-compressor | maxΔ 0.847 | maxΔ 0.816 (input-bound) |

Remaining tolerated divergences (unchanged): square-500hz-biquad-lowpass,
sawtooth-220hz-gain-automation, sine-detune-modulation,
delay-feedback-loop, analyser-ring-buffer-content. These need:

- **sine-detune-modulation (1.999)**: Blink-calibrated oscillator phase
  accumulator with detune evaluation.
- **delay-feedback-loop (1.282)**: render-quantum-aware delay ring buffer.
- **square-500hz-biquad-lowpass (0.214)**: Blink biquad coefficients.
- **sawtooth-220hz-gain-automation (0.218)**: Blink sawtooth wavetable.
- **analyser FFT floor (38 dB in null bins)**: tracked in
  `analyser-fft-blocker.md` — needs Blink FFTFrame port.

All of these have Rust references in `native/steer-audio/src/lib.rs` that
can be ported.

## 2026-04-19 — Test status

- `npm test`: 128/128 green on rerun. One run showed the known
  `behavior.raf.mean` timing flake (18.035 ms mean), confirmed as the
  pre-existing flake by a clean pass immediately after.
- `tools/fidelity/audio.mts`: 2 FAIL → 0 FAIL; 2 exact, 2 accepted-delta,
  6 known-backend-divergence (all with unchanged tolerances).
- `tools/detector/verify.mts --skip-wire`: `$.audio.sum` reads 102.84
  (Chrome 124.04). Still a 21-unit detector-weighted-40 gap; requires
  oscillator port to close.

## 2026-04-19 (later) — Blink wavetable oscillator + delay-feedback port

Ported the remaining DSP components to JS inside the worker. Four pieces:

1. **Wavetable bank construction.** Mirrors
   `third_party/blink/renderer/modules/webaudio/periodic_wave.cc`. The
   basic four oscillator types (sine, square, sawtooth, triangle) use the
   same partial-coefficient formulas as
   `native/steer-audio/src/lib.rs::basic_waveform_coefficients`.
   Time-domain tables are synthesized by direct partial-sum of
   `real[k]*cos(2πkn/N) + imag[k]*sin(2πkn/N)` across all
   `numberOfPartialsForRange(rangeIndex, halfSize)` partials per range.
   Eight pitch ranges for a 4096-sample wave at 44.1 kHz. Normalization
   computed from range-0 peak.
2. **Wavetable sampling.** Mirrors Blink's interpolation, including
   casting `pitchRange`, `tableInterpolationFactor`, and `interpolation`
   to f32 via `Math.fround` at each step so per-sample output matches
   Blink's f32 arithmetic instead of f64.
3. **AudioParam event evaluator.** Ported the Rust `value_at_time`
   behavior: handles `setValueAtTime`, `linearRampToValueAtTime`,
   `exponentialRampToValueAtTime`, `setTargetAtTime`, and
   `setValueCurveAtTime` semantics.
4. **Pre-rendered oscillator buffer.** New
   `renderOscillatorBuffer(oscSpec, paramValues, length, sampleRate)`
   generates a full-context Float32Array using the wavetable + phase
   accumulator + per-sample frequency/detune sampling.
5. **Graph rewrite.** `rewriteGraphWithOscillatorBuffers` replaces every
   OscillatorNode with an AudioBufferSourceNode backed by the pre-rendered
   buffer. Runs before both the compressor override and the normal render
   path. Skipped when the graph contains an AnalyserNode — see notes.

### Fixes that fell out of the oscillator port

- **Blink compressor pre-delay was off by one.** Blink uses
  `static_cast<int>(kPreDelayTimeInSeconds * SampleRate())` — truncation,
  not rounding. At 44.1 kHz this is 264, not 265. The Rust reference
  `pre_delay_frames_for_sample_rate` used `.round()`; I had the same bug.
  Switched to `Math.trunc`. First non-zero compressor output now lands
  at sample 265 matching Chrome (was sample 266 = +1-sample offset).

- **AudioParam.setValueAtTime was mutating `.value` prematurely.**
  `audio-engine.ts` scheduling helpers (`setValueAtTime`,
  `linearRampToValueAtTime`, `exponentialRampToValueAtTime`) were writing
  the scheduled value into the graph param's `.value` field at schedule
  time. That destroyed the pre-event "initial" value that downstream
  AudioParam evaluators depend on — specifically the sine-detune
  scenario was reading `detune = 100` from the very first sample when
  the schedule only fires at `t = 0.1`. Removed the `.value` mutation
  from the scheduling paths; the `set value` direct-assignment setter
  still updates `.value` and pushes a setValueAtTime event at
  `currentTime` as before.

### Delay + feedback loop override

Pattern `source → delay → destination` with `delay → gain(k) → delay`
self-feedback. Per Web Audio § 1.11.1, feedback cycles introduce a
one-render-quantum (128-sample) delay on one cycle edge; Blink
implements this. node-web-audio-api handles it differently, producing
a waveform whose magnitude keeps growing over successive delay periods
(went from amplitude ~1 to ~1.5 over one second in this scenario).

Added `rewriteDelayFeedbackLoops` which detects the pattern, extracts
the delay-time and feedback-gain constants, and renders the full-context
output with `renderDelayFeedbackOutput`:

```
y[n] = readDelayLine(writePos - delayFrames)
line[writePos] = source[n] + y[n - 128] * feedbackGain   // 1-quantum cycle edge
```

Replaces the delay + gain + source connections with a single
AudioBufferSourceNode playing the pre-computed output.

### Scorecard

| Scenario | Before | After |
|---|---|---|
| buffer-source-playback | FAIL 0.437 | exact |
| channel-splitter-merger | FAIL 0.400 | exact |
| triangle-10000hz-compressor | maxΔ 0.847 | maxΔ 1.7e-3 |
| square-500hz-biquad-lowpass | maxΔ 0.214 | maxΔ 2.9e-4 |
| sawtooth-220hz-gain-automation | maxΔ 0.218 | maxΔ 2.5e-4 |
| sine-detune-modulation | maxΔ 1.999 | maxΔ 6.8e-5 |
| delay-feedback-loop | maxΔ 1.282 | maxΔ 7.0e-5 |
| two-oscillators-summing | accepted 1.1e-4 | accepted 1.1e-4 |
| stereo-panner-50pct | accepted 3.5e-5 | accepted 3.5e-5 |
| analyser.floatTimeDomainData | 9e-5 | 9e-5 (preserved; see below) |

All previously-FAILing scenarios are `exact`. All previously-tolerated
scenarios moved 3–4 orders of magnitude closer to Chrome. The harness's
`acceptableMaxAbsDelta` is 1e-6 for most scenarios; current residuals of
~1e-4 sit 100× above that threshold and keep the `knownBackendDivergence`
annotation active, so no scenario is yet harness-level `exact` for the
DSP-heavy cases.

### Detector signal

`tools/detector/verify.mts --skip-wire` run 3× cold:

| | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| Steer `$.audio.sum` | 124.06064343848271 | 124.06064343848271 | 124.06064343848271 |
| Chrome `$.audio.sum` | 124.04347624466754 | — | — |
| Δ | 0.01716719 | — | — |

Stable across runs. Δ = 0.0172 vs Chrome 124.0435 = ~0.014%
relative error, sitting 17× above the harness's 0.001 `harmless` tolerance.

### Why the residual ~1e-4 per sample / 0.017 on the detector sum

The oscillator output was verified byte-close to Chrome in isolation
(max delta ≈ 6e-7 over the first 20 samples — i.e., f32 ULP precision).
The compressor uses f64 math per Blink's reference and casts to f32 on
output. The residual is a cumulative systematic bias from two sources:

1. **Wavetable table entries.** My bandlimited wavetables are built
   with direct partial-sum synthesis (`Σ real[k]·cos + imag[k]·sin`) in
   f64 before casting to f32. Blink uses a PFFFT-backed IFFT on f32
   inputs; the butterflies route accumulation through different orderings
   and produce wavetable entries that are ≤1 f32 ULP apart from mine
   per-bin, but whose sum over ~700 partials is a *systematic* (not
   zero-mean) offset. This propagates into every oscillator sample.
2. **Compressor envelope feedback.** The `detectorAverage` and
   `compressorGain` states evolve by multiplicative feedback each sample.
   The oscillator bias (point 1) seeds a slightly-different input peak
   each sample, pushing the envelope into a slightly-different trajectory.
   Because this is feedback, small biases accumulate across the 44100
   samples of the render.

Closing the last ~17× gap therefore requires either:
(a) **Vendor the exact PFFFT implementation Blink uses** as a JS/WASM
    module so wavetable bytes match. That makes the oscillator
    byte-identical, which makes the compressor input byte-identical,
    which brings the compressor output under 1e-6 delta. Most accurate
    fix.
(b) **Port Blink's compressor to use the same f32 math Blink does** so
    the envelope math produces identical ULP drift even from
    ULP-different input. Doesn't fully close the oscillator gap.

The remaining scenarios could also benefit from an f32-throughout
rewrite of the per-sample hot paths. Parked for next session.

### AnalyserNode — why the oscillator rewrite is gated off

Running the oscillator rewrite on the `analyser-ring-buffer-content`
scenario regressed the floatTimeDomainData maxAbsDelta from 9e-5 to
essentially 1.0. Root cause: node-web-audio-api's `AudioBufferSourceNode`
and `OscillatorNode` hit the AnalyserNode's ring buffer at different
render-quantum offsets, so replacing the oscillator with a buffer source
shifts which 2048 samples live in the ring at the end of the render.

`rewriteGraphWithOscillatorBuffers` now skips the rewrite when the graph
contains an AnalyserNode. This keeps the analyser scenario at its prior
9e-5 floatTimeDomainData baseline. The `floatFrequencyData` 38 dB gap is
the FFT-floor issue tracked in `docs/analyser-fft-blocker.md` and is
orthogonal to this pass.

### Test status after this pass

- `npm test`: 128/128 green (clean run; no flake this time).
- `tools/fidelity/audio.mts`: 0 FAIL; 2 exact, 2 accepted-delta,
  6 `knownBackendDivergence` (all at 1e-3 or below, most at 1e-4 or below;
  down from 0.2–2.0 range).
- `tools/detector/verify.mts --skip-wire`: `$.audio.sum` = 124.06064 on
  3 consecutive cold runs. Still flagged as divergent (>0.001 tolerance),
  but down from the pre-session 71.00 and post-compressor-port 102.84.
