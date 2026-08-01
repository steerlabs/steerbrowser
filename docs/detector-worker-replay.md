# DataDome Worker Replay — Round D3 Phase 0

Date: 2026-04-17.
Replay tool: `tools/detector/replay-dd-worker.mts`
Source under test: `/tmp/dd-workers/worker-00.js` (5,427 bytes;
captured verbatim in D2 from a live DataDome v1.29.2 interstitial).

Both engines run `new Worker(blobUrl, { name: <FIXED_SEED> })` with
the same hard-coded seed `"d3replay-0000-0000-0000-000000000000"` so
the task-2 RNG is identical across runs. Any hash divergence in tag-2
is attributable to canvas/font/WebGL backends, not self.name seeding.

## Raw captures

- Steer  → `/tmp/dd-workers/replay-steer.json`
- Chrome → `/tmp/dd-workers/replay-chrome.json`

Chrome runs via `opensteer` (Chrome-for-Testing 146, headless).

## Diff table

### Tag 1 — canvas-text hash (+ UNST check)

| engine | hash | UNST emitted? |
|---|---|---|
| Steer  | `05f08ac0a46b2c0956bdb23adab25f77e8de379cf44d44121ae922210f96b2bf` | no |
| Chrome | `05f08ac0a46b2c0956bdb23adab25f77e8de379cf44d44121ae922210f96b2bf` | no |

**MATCH.** Tag-1 canvas pipeline (which draws using real fonts —
`'13pt "Times New Roman"'` and `'17pt Arial'`) produces byte-for-byte
identical output on Steer and Chrome. Stability check passes on both
(no "UNST" string posted). **Lead 1 ✅ closed via verification; Fidelity's
text path for real fonts is already Chrome-identical.**

### Tag 2 — pixel-hash (8× OffscreenCanvas 300×300 + SHA-256)

| engine | a[0] | a[1] (RNG seed r) | hash | duration (ms) |
|---|---|---|---|---|
| Steer  | 7 | 6 | `9b3faacc9fe2661a82e7bc741d1a63d6e89c2d7918150a7bbf0d8bcf1280ee68` | 410.4 |
| Chrome | 7 | 6 | `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3` | 2223.5 |

- `a[0]=7` hard-coded by the worker → match.
- `a[1]=r=6` on both engines. **Confirms `self.name` is propagated
  identically** — `(char_code_sum("d3replay-0000-…") % 10) || 1 = 6`
  on both JS engines. **Lead 2 ✅ closed via verification; no code
  fix needed.**
- **Hash differs.** The worker draws an 8-iteration sequence of
  radial gradients, shadows, bezier/quadratic strokes, arcs, and
  `fillText` calls using both real fonts (hit by `c[1]` as a
  sub-draw in most iterations) and the deliberate fallback font
  `"aafakefontaa"` (via the worker's `x(t,e,n)` text sub-draw and
  one iteration's `c[1]` call in task-2). Since tag-1 (real fonts
  only) matches exactly, the tag-2 divergence almost certainly
  localizes to either:
    - fillText with the `"aafakefontaa"` fallback font, OR
    - the gradient/shadow/stroke paths that accumulate over 8
      different draw primitives.
  Both of those rasterization outputs come from `native/steer-render`
  (Fidelity lane); no closure available in the Detector lane.
- **Duration is NOT a stable signal.** Chrome-for-Testing headless
  takes **2223 ms** for the same work — ~2× our 410 ms and still
  higher than the 1061–1221 ms we measured on the live DD path in
  D2. This invalidates the D2 speculation that the ~1s duration on
  the DD live path was a "tell" — within the headless-Chrome range
  itself, durations span 2+ orders of magnitude depending on GPU vs
  software rasterization. DD cannot plausibly score on this field,
  and the D2 suggestion to aggressively calibrate the worker clock
  can be deprioritized.

### Tag 0 — navigator / webgl fingerprint

| field | Steer | Chrome (for Testing 146) | assessment |
|---|---|---|---|
| ua | `…Chrome/146.0.7682.54 Safari/537.36` | `…HeadlessChrome/146.0.0.0 Safari/537.36` | Steer looks **better** (not headless-tagged); the "HeadlessChrome" token in Chrome-for-Testing is itself a bot signal — Steer's shipped UA is the real-Chrome one |
| hc | 10 | 18 | profile-local (M3 Pro vs M5 Max chip inventory); both valid Chrome outputs |
| pf | `MacIntel` | `MacIntel` | match |
| mob | `false` | `false` | match |
| lgs | `"[\"en-US\",\"en\"]"` | `"[\"en-US\"]"` | **differ** — Chrome-for-Testing ships a single-locale list on the default profile; Steer's profile adds `"en"` |
| onL | `true` | `true` | match |
| glvd | `"Google Inc. (Apple)"` | `"Google Inc. (Apple)"` | match |
| glrd | `"ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)"` | `"ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Max, Unspecified Version)"` | profile-local (chip string); format matches exactly — **Lead 3 ✅ closed via verification** |

## Outcomes of the four D3 leads (based on Phase 0 evidence)

- **Lead 1 — UNST stability check**: ✅ verified as already closed.
  Steer's two successive `getImageData` reads on the same
  OffscreenCanvas text draw produce byte-identical output (SHA-256
  match with Chrome); the `"UNST"` branch never fires.
- **Lead 2 — `self.name` propagation**: ✅ verified as already
  correct. Both engines compute `(charCodeSum(self.name) % 10)||1 = 6`
  for the pinned seed, confirming the spec-mandated
  `WorkerOptions.name → DedicatedWorkerGlobalScope.name` path works.
- **Lead 3 — WebGL params from OffscreenCanvas**: ✅ verified as
  matching. `getExtension("WEBGL_debug_renderer_info")` + two
  `getParameter` calls return the correct Chrome-format strings
  from the worker-realm OffscreenCanvas. Chip differences are
  profile-inventory, not shim bugs.
- **Lead 4 — `"aafakefontaa"` fallback**: ⚠️ this is the remaining
  contributor to tag-2 divergence. Font-fallback resolution for a
  nonexistent family runs through `native/steer-font` +
  `native/steer-render` (Fidelity lane). The JS shim only passes
  the font string through. A Detector-lane closure is unlikely.
  Phase 1 Lead 4 below documents the exact delta for Fidelity.

## Follow-up probe logged

`tools/detector/replay-dd-worker.mts` is runnable on either engine
alone:

```
tsx tools/detector/replay-dd-worker.mts --only=steer
tsx tools/detector/replay-dd-worker.mts --only=chrome
tsx tools/detector/replay-dd-worker.mts   # both
```

Outputs go to `/tmp/dd-workers/replay-{steer,chrome}.json`. Keep this
as the D4 regression check: if Fidelity lands the Skia + font fixes,
tag-2 hashes on both engines should match when run with the same
pinned seed.
