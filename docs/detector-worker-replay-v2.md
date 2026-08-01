# DataDome Worker Replay — Round D4 Phase 5

Date: 2026-04-17.
Replay tool: `tools/detector/replay-dd-worker.mts`.
Source under test: `/tmp/dd-workers/worker-00.js` (5,427 bytes; captured
verbatim in D2 from a live DataDome v1.29.2 interstitial; byte-identical
to the D3 input).

## What changed vs D3 (docs/detector-worker-replay.md)

- **Oracle is now headed, real Chrome 147** pinned at
  `.opensteer/chrome-147-oracle/Google Chrome.app`
  (see docs/detector-oracle.md).
- **Steer is running Chrome 147 identity** after the Phase 3 bump: all
  profiles ship reduced UA `Chrome/147.0.0.0`, canonical brand list
  `"Google Chrome";v="147", "Not.A/Brand";v="8", "Chromium";v="147"`,
  and `uaFullVersion: "147.0.7727.56"`.

## Invariants held constant

- Same worker source (`/tmp/dd-workers/worker-00.js`, 5427 bytes).
- Same pinned RNG seed: `"d3replay-0000-0000-0000-000000000000"`
  → `self.name` → `a[1] = r = 6` on both engines.
- Same task-2 draw programme (8 iterations, radial gradient + shadow
  + stroke + fallback-font text).
- Worker harness constructs the blob URL on an `https://` origin so
  `OffscreenCanvas` / `crypto.subtle` / `WEBGL_debug_renderer_info`
  secure-context gates pass equally.

## Raw captures

- Steer  → `/tmp/dd-workers/replay-steer.json`
- Chrome → `/tmp/dd-workers/replay-chrome.json` (now tagged with
  `"_oracle": "real-chrome-147"`)

## Tag-0 — navigator / webgl fingerprint

| field | Steer (mac M3 profile) | real Chrome 147 (host M5 Max) | assessment |
|---|---|---|---|
| `ua` | `…Chrome/147.0.0.0 Safari/537.36` | `…Chrome/147.0.0.0 Safari/537.36` | **match** (both reduced; D3 had Steer `147.0.7682.54` full-form, fixed this round) |
| `hc` | 10 | 18 | profile-local chip inventory — M3 vs M5 Max — both valid Chrome outputs |
| `pf` | `MacIntel` | `MacIntel` | match |
| `mob` | `false` | `false` | match |
| `lgs` | `["en-US","en"]` | `["en-US","en"]` | **match** — real Chrome 147 ships two-locale out of the box. This closes the D3 open question: the single-locale `["en-US"]` in the D3 oracle output was a CfT-headless artifact, not real Chrome behaviour. Steer's D3 two-locale profile was correct; validated against real Chrome now. |
| `onL` | `true` | `true` | match |
| `glvd` | `"Google Inc. (Apple)"` | `"Google Inc. (Apple)"` | match |
| `glrd` | `"ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)"` | `"ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Max, Unspecified Version)"` | profile-local chip string; format matches Chrome 147 exactly |

**Net tag-0 result**: Steer's UA + reduced-version behaviour + language
list + WebGL parameter format all match real Chrome 147 byte-for-byte.
Chip-level differences (hc, glrd) are per-profile inventory, not
format bugs.

## Tag-1 — canvas-text hash (+ UNST check)

| engine | hash | UNST emitted? |
|---|---|---|
| Steer  | `05f08ac0a46b2c0956bdb23adab25f77e8de379cf44d44121ae922210f96b2bf` | no |
| real Chrome 147 | `05f08ac0a46b2c0956bdb23adab25f77e8de379cf44d44121ae922210f96b2bf` | no |

**MATCH byte-for-byte.** This is the critical D4 result:

- The D3 round established that Steer's task-1 canvas-text hash matches
  CfT-146-headless byte-for-byte (Lead 1 ✅).
- Round D4 extends that: the same hash *also* matches real Chrome 147
  headed. That is, the task-1 canvas + font path is **stable across
  both 146-vs-147 Chrome generations AND across headed-vs-headless
  execution modes**. Steer's rasterization of Times New Roman + Arial
  for the task-1 pattern is already real-Chrome-identical.
- The stability invariant (`UNST` branch) still does not fire on
  either side.

## Tag-2 — pixel-hash (8× OffscreenCanvas 300×300 + SHA-256)

| engine | a[0] | a[1] (RNG seed r) | hash | duration (ms) |
|---|---|---|---|---|
| Steer  | 7 | 6 | `9b3faacc9fe2661a82e7bc741d1a63d6e89c2d7918150a7bbf0d8bcf1280ee68` | 297.2 |
| real Chrome 147 | 7 | 6 | `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3` | 99.9 |

- `a[0]=7` hard-coded by the worker → match.
- `a[1]=r=6` on both engines → `self.name` propagation still correct on
  both (Lead 2 ✅, re-verified against new oracle).
- **Hash differs — same delta as D3.** Real Chrome 147 produces
  `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`,
  **exactly matching the D3 CfT-146-headless hash**. That is, Chrome's
  task-2 rasterizer output is **stable across the 146→147 bump and
  across headed-vs-headless** — the bits that diverge are entirely
  Steer-side (native/steer-render + native/steer-font) and the delta
  is unchanged by the oracle migration.

  Steer's hash `9b3faacc...` is likewise identical to its D3 output →
  no regression introduced by Phase 3/4.

- **Duration is still a non-signal.** Headed real Chrome on a warm
  JIT completes the work in ~100ms; cold it ran ~2.2s in the Phase 2
  smoke. Steer's ~300ms fits within Chrome's observed range. DataDome
  cannot plausibly classify on this field.

## What this means for the Fidelity hand-off

The D3 hand-off note to Fidelity (`docs/detector-blocked-by-fidelity.md`
§D3) still stands unchanged: task-2 divergence localizes to the three
draw primitives that appear in task-2 but not task-1 — shadow
compositing, bezier/quadratic stroke rasterization, and `fillText` with
the nonexistent `"aafakefontaa"` fallback family. The migration to
real Chrome 147 rules out the possibility that the delta was a CfT vs
real-Chrome artifact.

Relatedly: since task-2's real-Chrome-147 hash matches task-2's
CfT-146-headless hash byte-for-byte, Fidelity can continue to bisect
against the CfT-146 output as a **local convenience** oracle — the
bits are identical to what real Chrome 147 ships. When tag-2 hashes
converge, they will converge against real Chrome 147 too.

## Regression check

Re-run this probe after any Fidelity commit that touches
`native/steer-render`, `native/steer-font`, `src/fingerprint/canvas.ts`,
or `src/fingerprint/skia-canvas2d.ts`:

```
tsx tools/detector/replay-dd-worker.mts --oracle=real-chrome-147
```

When both tag-2 hashes converge to
`2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`,
the DD v1.29.2 worker is cross-engine byte-identical. The 14-code
`4732xx` ir cluster on Yelp should collapse at that point; log each
closure under D5.N in `docs/detector-ir-log.md`.

## No new blocked-by-fidelity items

The oracle swap did not surface any new Fidelity-lane deltas beyond
what D3 already hands off. Canvas real-font path remains ✅;
canvas fallback-font + shadow + bezier stroke path remains ⚠️ open.

No new entry appended to `docs/detector-blocked-by-fidelity.md` in this
phase.
