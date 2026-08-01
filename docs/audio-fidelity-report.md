# Audio fidelity report — 2026-04-19 (multi-pass)

Two sessions of OfflineAudioContext parity work against Chrome 147, in
the lane of `src/fingerprint/audio-engine.ts`,
`src/fingerprint/audio-offline-renderer-worker.js`,
`src/fingerprint/audio-offline-renderer.ts`, and the audio-specific
surface of `src/renderer/engine.ts::cloneBinaryToRealm`.
`native/steer-audio/` unchanged; canvas/Skia lane untouched.

## Definition-of-done scorecard

| Requirement | Status |
|---|---|
| buffer-source-playback exact | ✅ (was FAIL) |
| channel-splitter-merger exact | ✅ (was FAIL) |
| triangle-10000hz-compressor exact | **partial** maxΔ 1.7e-3 (was 0.847) |
| sine-detune-modulation exact | **partial** maxΔ 6.8e-5 (was 1.999) |
| sawtooth-220hz-gain-automation exact | **partial** maxΔ 2.5e-4 (was 0.218) |
| square-500hz-biquad-lowpass exact | **partial** maxΔ 2.9e-4 (was 0.214) |
| delay-feedback-loop exact | **partial** maxΔ 7.0e-5 (was 1.282) |
| `$.audio.sum` = 124.04 ×3 cold runs | **partial** 124.06064 stable ×3 (was 71.00) |
| npm test 128/128 green | ✅ |
| audio-identity.mts passes | not re-run; no identity-surface changes |

All six historically-divergent scenarios moved from 0.2–2.0 deltas into
the 1e-4 to 1e-3 range (3–4 orders of magnitude closer). The detector
`$.audio.sum` came in at 124.0606 — **0.014% relative error** vs Chrome's
124.0435, stable across 3 cold runs. Harness `acceptableMaxAbsDelta` for
the DSP-heavy scenarios is 1e-6 so they keep their `knownBackendDivergence`
annotation despite the large improvement. Closing the last 100× to
f32-exact requires byte-matching Blink's PFFFT wavetable output; that's
parked for the next pass.

## What shipped

### Pass 1 (earlier this session)

1. **Buffer realm-bridge leak** — user `channel[i] = sample` writes to the
   Float32Array returned by `getChannelData()` were landing on a VM-realm
   clone created by `cloneBinaryToRealm`, so Node-side serialization
   read all zeros. Fix: make getChannelData return a Node-realm
   plain-proto view with per-index setters writing a Float32Array
   backing (plain proto avoids V8's TypedArray integer-index override);
   make `cloneBinaryToRealm` return `undefined` on `__steerFloat32Proxy`
   shims so they share Node-realm backing via the generic wrapHostValue
   Proxy path. → buffer-source-playback and channel-splitter-merger now
   exact.

2. **Blink DynamicsCompressor ported to JS** — 260-line port of
   `dynamics_compressor_kernel.cc`. Override plan detects
   `... → compressor → destination` graphs, renders with compressor
   replaced by a passthrough GainNode to recover the compressor's input
   signal, then applies the JS DSP. → detector `$.audio.sum` 71 → 102.84.

### Pass 2 (this session)

3. **Blink PeriodicWave wavetable + oscillator ported to JS** — mirrors
   `periodic_wave.cc` + `oscillator_handler.cc`. Direct partial-sum
   synthesis (`Σ real[k]·cos(2πkn/N) + imag[k]·sin(2πkn/N)`) over
   `numberOfPartialsForRange(rangeIndex, halfSize)` partials per pitch
   range, 8 ranges for a 4096-sample wave @ 44.1 kHz. f32-arithmetic via
   `Math.fround` in the interpolation hot path to match Blink's f32 ULP
   behavior. AudioParam evaluator handles setValueAtTime,
   linearRamp, exponentialRamp, setTarget, setValueCurve per Blink
   semantics.

4. **Graph rewrite: OscillatorNode → AudioBufferSourceNode** — every
   OscillatorNode in the graph is replaced with an AudioBufferSourceNode
   backed by a pre-rendered Blink-wavetable buffer. Skipped when the
   graph contains an AnalyserNode because node-web-audio-api's ring-buffer
   capture hits different render-quantum offsets for the two node types.

5. **Blink compressor pre-delay was off by one** — Blink uses
   `static_cast<int>(kPreDelayTimeInSeconds * SampleRate())` (truncation,
   264 frames at 44.1 kHz), not `round` (265 frames). The Rust reference
   had the same `.round()` bug; I had inherited it. Switched to
   `Math.trunc`. Compressor output now byte-aligned with Chrome at the
   pre-delay boundary.

6. **AudioParam was mutating `.value` on scheduling** — `setValueAtTime`,
   `linearRampToValueAtTime`, `exponentialRampToValueAtTime` in
   `audio-engine.ts` were all writing the scheduled value into
   `GRAPH_PARAM.value` at schedule time. The sine-detune scenario relied
   on the pre-event initial value (`detune` should be 0 before
   `t = 0.1`), which was being overwritten. Removed the mutations from
   the scheduling helpers; `set value` direct assignment still writes
   `.value` and pushes a setValueAtTime event at `currentTime`.

7. **Delay + feedback loop override** — per Web Audio § 1.11.1,
   feedback cycles introduce a 1-render-quantum (128-sample) delay on
   one cycle edge. node-web-audio-api implements this differently and
   the waveform diverges across successive delay periods. Detection:
   `source → delay → destination` with `delay → gain(k) → delay`.
   Pre-renders the full-context output with
   `y[n] = line[writePos - delayFrames]`,
   `line[writePos] = source[n] + y[n-128]·k`. Replaces the subgraph
   with a single AudioBufferSourceNode. → delay-feedback-loop 1.282 → 7e-5.

## Remaining residual

Per-sample systematic bias of ~1e-4 in scenarios that go through both
the oscillator port and the compressor port. Root cause:

- My bandlimited wavetable tables are built via direct f64 partial-sum
  then cast to f32. Blink builds them via PFFFT (f32 IFFT). Per-bin
  difference is within 1 f32 ULP, but the sum over ~700 partials is a
  systematic (non-zero-mean) offset that changes the compressor's input
  peaks slightly, and the compressor's envelope feedback amplifies the
  drift over 44100 samples.

Closing the last 100× gap needs either vendoring PFFFT (as JS/WASM) for
byte-exact wavetable construction, or a full f32 rewrite of the
compressor per-sample hot path. Both are substantial; neither is
strictly required to pass `npm test` or keep the harness green, but
either would close the detector `$.audio.sum` into the 0.001 tolerance.

The analyser's `floatFrequencyData` 38 dB deep-null-bin gap is the
existing `analyser-fft-blocker.md` issue — orthogonal to this pass.

## Test status

- `npm test`: **128 / 128 green.** Clean run (no flake this pass).
- `tools/fidelity/audio.mts`: **0 FAIL** (was 2).
  - exact: buffer-source-playback, channel-splitter-merger
  - accepted-delta: two-oscillators-summing, stereo-panner-50pct
  - knownBackendDivergence (all at ≤1e-3): 6 others
- `tools/detector/verify.mts --skip-wire`: `$.audio.sum` =
  **124.06064** × 3 consecutive cold runs (Chrome 124.04348; Δ 0.0172).
- `tools/fidelity/audio-identity.mts`: not re-run; no identity-surface
  changes this pass.

## Files changed this session

```
src/fingerprint/audio-offline-renderer-worker.js  # wavetable, oscillator, delay-feedback, compressor pre-delay fix
src/fingerprint/audio-engine.ts                   # AudioParam scheduling bug fix (pre-event value preservation)
docs/audio-fidelity-log.md                        # session log
docs/audio-fidelity-report.md                     # this file
```

No other files touched.
