# Analyser FFT Blocker

## Summary

`OfflineAudioContext` no longer delegates `AnalyserNode` frequency-bin output directly to `node-web-audio-api`.
The worker now:

1. Uses the backend analyser's `getFloatTimeDomainData()` / `getByteTimeDomainData()` snapshots for the final ring buffer.
2. Recomputes `getFloatFrequencyData()` / `getByteFrequencyData()` in JS using the Blink `RealtimeAnalyser.cpp` algorithm:
   - Blackman window with `x = i / n`
   - `magnitudeScale = 1 / fftSize`
   - smoothing against a zeroed magnitude buffer with `k = smoothingTimeConstant`
   - decibel conversion and byte quantization matching Blink's source

Primary source:
- `Source/modules/webaudio/RealtimeAnalyser.cpp` in Chromium Blink

## Current Residual

For `tools/fidelity/audio.mts` scenario `analyser-ring-buffer-content`:

- `floatTimeDomainData`
  - max delta: `0.0000910172238945961`
  - mean delta: `0.00005647618769444307`
- `floatFrequencyData`
  - dominant bins around the tone match Chrome almost exactly
  - example bins:
    - bin `20`: Chrome `-28.35962677001953`, Steer `-28.35962677001953`
    - bin `21`: Chrome `-28.948545455932617`, Steer `-28.94854164123535`
    - bin `19`: Chrome `-37.159732818603516`, Steer `-37.15974044799805`
  - residual max delta is in deep null / noise-floor bins:
    - bin `453`: Chrome `-191.84161376953125`, Steer `-229.9420166015625`
    - max delta: `38.10040283203125`

This is a major improvement over the original backend path, where the analyser FFT max delta was `51.99468994140625`, but it is still not at Chrome parity.

## What I Tried

1. Direct DFT from the rendered destination buffer.
   - Rejected: the rendered destination samples did not line up with the analyser's final ring-buffer snapshot, so `floatTimeDomainData` itself became wrong.

2. Direct DFT from the backend analyser's `floatTimeDomainData`.
   - Best semantic match so far.
   - Tone bins line up with Chrome very closely.
   - Remaining error is concentrated in extremely low-energy bins where the JS DFT is "too clean."

3. Float32-accumulation DFT.
   - Reduced the worst floor mismatch somewhat, but still left ~`26.69 dB` max error.

4. Hand-rolled radix-2 float32 FFT.
   - Worse than the direct DFT on this Chrome capture.

5. `kissfft-js` prototype.
   - Best experimental floor match so far, but still left ~`28.41 dB` max error in null bins.
   - Not shipped because it did not close the gap and would add an undeclared dependency.

6. Additive epsilon / pseudo-noise floor injection.
   - Helped some null bins but destabilized others.
   - Not general enough to ship.

7. Round 6 numerical variant sweep against the native analyser snapshot.
   - I brute-forced the obvious Blink-vs-worker variants on the same native `getFloatTimeDomainData()` input:
     - Blackman denominator `N` vs `N - 1`
     - `float32` vs `double` accumulation
     - exact trig vs recurrence stepping
     - smoothing applied vs omitted
     - several magnitude scale factors
   - Best result still bottomed out around:
     - max delta: `29.935714721679688 dB`
     - mean delta: `6.850999252870679 dB`
   - The best variant still missed the dominant scale by ~`6 dB` and left the deep floor far outside the Round 6 target.
   - This makes it very unlikely that the remaining gap is just one wrong Blackman/scaling constant in the JS path.

8. Native analyser baseline re-check.
   - Direct `node-web-audio-api` analyser output still measures:
     - max delta: `51.99468994140625 dB`
     - mean delta: `5.281723247841001 dB`
   - Our current hybrid path improved the worst-case bin from ~`51.99` to ~`38.10`, but did not close the floor enough to meet the `<= 0.1 dB` target.

## Diagnosis

The remaining mismatch appears to be the numerical floor of Blink's `FFTFrame` implementation rather than the analyser contract itself.

Evidence:

- The Blink windowing/scaling/smoothing algorithm is now mirrored.
- The meaningful frequency bins match Chrome nearly exactly.
- The residual is concentrated in bins where the mathematically "clean" FFT cancels harder than Blink's real implementation.

This strongly suggests the last gap is in the specific FFT implementation and precision behavior used by Blink (`FFTFrame` / platform backend), not in the surrounding Web Audio glue.

The Round 6 variant sweep strengthens that diagnosis: the remaining error does not collapse when changing the obvious windowing, scale, and accumulation choices on top of the native analyser ring-buffer snapshot. The gap is deeper than one JS-side formula mismatch.

## Expected Fix

The likely fix is **not** in `src/fingerprint/audio-engine.ts`.

It is most likely one of:

1. Port Blink's `FFTFrame` numeric path directly into a native or WebAssembly helper.
2. Bind a native FFT implementation that reproduces Blink's low-energy floor closely enough for analyser parity.
3. Reuse the exact Chromium FFT implementation if it can be isolated cleanly.

Likely touch points for the next pass:

- `src/fingerprint/audio-offline-renderer-worker.js`
- `src/fingerprint/audio-offline-renderer.ts`
- possibly a new native/WASM helper under `src/fingerprint/`

## Reproduction

Use:

```bash
npx tsx tools/fidelity/audio.mts
```

Then inspect scenario:

- `analyser-ring-buffer-content`

The current harness output should show:

- `buffer.channels[0]` close to Chrome
- `analyser.floatTimeDomainData` close to Chrome
- residual analyser divergence in the deep frequency-floor bins
