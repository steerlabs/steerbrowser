# Fidelity Task-2 Log

## Baseline

- Date: 2026-04-17
- Primary oracle: `npx tsx tools/detector/replay-dd-worker.mts --oracle=real-chrome-147`
- Steer task-2 hash: `9b3faacc9fe2661a82e7bc741d1a63d6e89c2d7918150a7bbf0d8bcf1280ee68`
- Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- Fixed harness baseline: `exact=3 nearExact=0 off=7 missing=0`
- Random seed=1 baseline: pending rerun summary

## Fixed-Seed Task-2 Sequence

The pinned worker seed `d3replay-0000-0000-0000-000000000000` currently expands to this draw order once the radial-gradient color-stop RNG is counted correctly:

1. `iteration=0 taskIndex=7 kind=bezier`
2. `iteration=1 taskIndex=6 kind=bezier`
3. `iteration=2 taskIndex=5 kind=bezier`
4. `iteration=3 taskIndex=4 kind=arc`
5. `iteration=4 taskIndex=3 kind=arc`
6. `iteration=5 taskIndex=2 kind=bezier`
7. `iteration=6 taskIndex=1 kind=emojiText`
8. `iteration=7 taskIndex=0 kind=text`

Notes:

- The fixed seed does not exercise `quadraticCurveTo` inside the eight task-2 canvases.
- Every iteration still carries a radial gradient fill and a shadow blur/color.

## Isolation Harness Runs

Native backend harnesses after forcing `STEER_CANVAS_2D_BACKEND=native` inside the primitive runner:

- `primitive-radial-gradient.mts`
  - exact match
  - hash: `b84691dd9613dae78e41ed511bf7294dc09426cfe9e68cb7cbabe6336fe1cfde`
- `primitive-shadow-blur.mts`
  - first native run: `differingBytes=43108`, `differingPixels=12248`, first mismatch `(102,71)` Chrome=`0,0,0,0` Steer=`0,255,255,1`
  - after switching blur to transparent-border sampling plus Skia blur filter fallback path: `differingBytes=27304`, `differingPixels=8256`, first mismatch `(96,77)` Chrome=`0,0,0,1` Steer=`0,0,0,0`
- `primitive-bezier-stroke.mts`
  - full scene after shadow blur change: `differingBytes=41861`, `differingPixels=12495`
  - no-shadow split: `differingBytes=1025`, `differingPixels=337`, first mismatch `(41,13)` Chrome=`0,0,0,255` Steer=`45,45,7,255`
- `primitive-fallback-font.mts`
  - full scene after shadow blur change: `differingBytes=16925`, `differingPixels=5841`
  - no-shadow split: `differingBytes=4995`, `differingPixels=1839`, first mismatch `(144,0)` Chrome=`0,0,0,0` Steer=`0,230,128,175`
- `primitive-quadratic-stroke.mts`
  - harness exists, but the fixed eight-iteration task-2 seed never emits a quadratic segment
  - this remains diagnostic only unless the primary oracle path changes

Backend note:

- The first version of these harnesses accidentally exercised Steer’s default backend. The runner now pins the native backend explicitly.
- The earlier software-backend measurements should be ignored for ranking purposes.

## Auto Backend After Skia-Native Bridge

The primitive harnesses now render Steer directly through the canvas backend modules instead of `renderPage`, which keeps the diagnostics available even when Detector-lane runtime changes are unstable. The Chrome side is still the real headed Chrome 147 oracle.

After teaching the Skia backend to preserve gradient/pattern metadata and to mirror task-2 drawing ops through the native renderer, the default `auto` backend now matches the improved native primitive numbers:

- `primitive-radial-gradient.mts --backend=auto`
  - exact match
  - hash: `b84691dd9613dae78e41ed511bf7294dc09426cfe9e68cb7cbabe6336fe1cfde`
- `primitive-shadow-blur.mts --backend=auto`
  - `differingBytes=27304`, `differingPixels=8256`, first mismatch `(96,77)` Chrome=`0,0,0,1` Steer=`0,0,0,0`
- `primitive-bezier-stroke.mts --backend=auto`
  - full scene: `differingBytes=41861`, `differingPixels=12495`
  - no-shadow split: `differingBytes=1025`, `differingPixels=337`, first mismatch `(41,13)` Chrome=`0,0,0,255` Steer=`45,45,7,255`
- `primitive-fallback-font.mts --backend=auto`
  - full scene: `differingBytes=16925`, `differingPixels=5841`
  - no-shadow split: `differingBytes=4995`, `differingPixels=1839`, first mismatch `(144,0)` Chrome=`0,0,0,0` Steer=`0,230,128,175`

Diagnostic sweeps run after the bridge:

- Shadow sigma sweep on `primitive-shadow-blur.mts --backend=auto`
  - `STEER_SHADOW_SIGMA_SCALE=0.6` -> `32304` differing bytes
  - `STEER_SHADOW_SIGMA_SCALE=0.8` -> `33036` differing bytes
  - `STEER_SHADOW_SIGMA_SCALE=1.0` -> `27304` differing bytes
  - `STEER_SHADOW_SIGMA_SCALE=1.2` -> `31632` differing bytes
  - `STEER_SHADOW_SIGMA_SCALE=1.05` -> `28952` differing bytes
  - Best current value remains the default `1.0`
- Bezier no-shadow stroke MSAA sweep on `primitive-bezier-stroke.mts --backend=auto --disable-shadow`
  - default (`4` samples) -> `1025` differing bytes
  - `STEER_CANVAS_DISABLE_STROKE_PATH_MSAA=1` -> `1498`
  - `STEER_CANVAS_STROKE_PATH_MSAA_SAMPLES=2` -> `1047`
  - `STEER_CANVAS_STROKE_PATH_MSAA_SAMPLES=8` -> `1386`
  - `STEER_CANVAS_STROKE_PATH_MSAA_SAMPLES=16` -> `1498`
  - Default path remains best
- Fake-font full-scene sigma sweep on `primitive-fallback-font.mts --backend=auto`
  - `STEER_SHADOW_SIGMA_SCALE=0.9` -> `15563` differing bytes
  - default `1.0` -> `16925` differing bytes
  - `STEER_SHADOW_SIGMA_SCALE=1.1` -> `18336` differing bytes
  - Smaller sigma helps text shadow a bit, but the same change significantly regresses bezier shadows

Font fallback check:

- Real Chrome 147 `measureText("U")` with `200px aafakefontaa` is much closer to `Times New Roman` than `Helvetica`/`Arial` on this machine.
- Steer’s metric fallback already lands on the same broad serif family shape, so the remaining fake-font delta is not explained by a gross family-selection mismatch alone.

## Primary Oracle Movement

- After the Skia-native bridge work, the primary replay hash moved away from the old baseline.
- Two consecutive cold runs of `npx tsx tools/detector/replay-dd-worker.mts --oracle=real-chrome-147` now produce:
  - Steer task-2 hash: `1fb95cce69e1289d6ed9f4662497de8084d872765c4fb7eefaba53a02db29ef7`
  - Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- This confirms the default replay path is now consuming the renderer changes, even though parity is still incomplete.

## 2026-04-17 Continued Iteration

Renderer changes kept:

- Fixed two missing native shadow branches in `fill_path`/`stroke_path` so the primary Skia path now paints path shadows before the main draw instead of only doing so in fallback branches.
  - `primitive-bezier-stroke.mts --backend=auto` improved from `41861` to `26514` differing bytes.
  - Primary oracle hash moved from `1fb95cce69e1289d6ed9f4662497de8084d872765c4fb7eefaba53a02db29ef7` to `29e77c4cb3e4e77813662f6fed96763c2d430236027e04bb039c29f7d2cd9fc1`.
- Added a `steer-font`-backed text pixmap path for unresolved explicit family fallbacks, but only for non-complex text.
  - Regular fake-font text:
    - no shadow + no gradient: `1778` -> `844` differing bytes
    - no shadow: `4995` -> `2080`
    - full shadowed scene: `16925` -> `12685`
  - Complex emoji text is now explicitly kept on Skia paragraph shaping even when the requested family is unresolved.
    - `emojiText` no-shadow ad hoc measurement dropped from `10964` differing bytes to `4`
    - `emojiText` full shadowed ad hoc measurement dropped from `85264` to `37977`, then to `22998` after forcing complex text shadows onto the direct paragraph shadow path instead of the pixmap shadow path
- Primary oracle hash moved again after the fallback + emoji work:
  - `29e77c4cb3e4e77813662f6fed96763c2d430236027e04bb039c29f7d2cd9fc1`
  - `fc3b74aac8435062146320b13f4573fc08575faaa5ca06a7a2acffaccf9b58cb`
  - `76b869ffecdb8237a9095eb79d24f1106568573f0bd50d36caa35a228fbe90f8`
  - `27cc6556114038118f2c66802b0d3837223313fba06f53f08cfe09528ef818b4` (current)

Additional diagnostics from this round:

- Arc task-2 iteration ad hoc isolation:
  - full scene differs by only `558` bytes / `161` pixels, so arcs are not the dominant remaining blocker for the fixed seed.
- Bezier task-2 iteration `5` (`shadowBlur=43`) is currently the largest remaining path blocker:
  - full scene: `71041` differing bytes / `30915` pixels
  - no shadow: `1425`
  - no shadow + no gradient: `111`
  - This indicates the large-blur shadow amplifies a relatively small underlying raster delta.
- Bezier task-2 iteration `0` (`shadowBlur=13`) remains smaller than iteration `5`:
  - full scene: `26514`
  - no shadow + no gradient: `235`

Rejected experiments from this round:

- Replaced `fillRect`/`strokeRect` shadows with direct native shadow-filter rendering.
  - Result: `primitive-shadow-blur` regressed from `27304` to `28477` differing bytes.
  - Primary oracle hash did not move.
  - Reverted.
- Forced pixmap-derived path shadows via `drop_shadow_only` on a full-canvas mask.
  - Result: `primitive-bezier-stroke` worsened to `36300` differing bytes.
  - Primary oracle hash worsened to `55767c92f1c913b17467f67f6eb44e50620035577809a245d8517e37a303353c`.
  - Reverted.
- Forced grouped source-over text shadow composition.
  - Result: `emojiText` full scene regressed from `22998` to `40590` differing bytes.
  - Not kept.

## 2026-04-17 Later Iteration

Additional renderer experiments attempted and reverted:

- Rasterized fill-path shadow through a standalone path pixmap plus `drop_shadow_only`.
  - Hot target: bezier iteration `5` fill shadow.
  - Result after rebuild:
    - fill-only shadowed scene regressed from `60610` to `71525` differing bytes
    - full bezier iteration `5` regressed from `71041` to `77980`
  - Reverted.
- Replaced filled-path shadows with a blur-mask-paint draw behind the fill.
  - Result after rebuild:
    - fill-only shadowed scene regressed from `60610` to `89864` differing bytes
  - Reverted.
- Grouped the filled-path shadow + fill into a shared raster pixmap and composited the group once.
  - Result after rebuild:
    - fill-only shadowed scene regressed from `60610` to `86088` differing bytes
  - Reverted.

Controlled tuning check on the stable direct shadow path:

- Added temporary/default source-over shadow env hooks for offset/alpha/sigma sweeps:
  - `STEER_DEFAULT_SHADOW_OFFSET_X_DELTA`
  - `STEER_DEFAULT_SHADOW_OFFSET_Y_DELTA`
  - `STEER_DEFAULT_SHADOW_ALPHA_SCALE`
  - `STEER_DEFAULT_SHADOW_SIGMA_SCALE`
- Swept `x ∈ {0,2,4,6}`, `y ∈ {0,-2,-4}`, `alpha ∈ {1,0.97,0.95}`, `sigma ∈ {1,0.97,0.95,0.9}` against the fixed-seed bezier iteration `5` fill-only scene while reusing a single Chrome capture.
- Best result in the sweep was the unmodified baseline:
  - `x=0, y=0, alpha=1, sigma=1` -> `60610` differing bytes / `15857` alpha-byte mismatches
- Every tested perturbation worsened the fill-shadow diff, so no tuned values were kept.

Stable state re-confirmed after reverting the three failed shadow-path experiments:

- Primary oracle cold run:
  - Steer task-2 hash: `27cc6556114038118f2c66802b0d3837223313fba06f53f08cfe09528ef818b4`
  - Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- The working tree now includes only the no-op source-over tuning hooks plus the earlier kept renderer improvements; the regressing shadow-path experiments above were backed out.

## 2026-04-17 Rebuild + Prefix Probe

- Rebuilt the actual debug native addon that `src/fingerprint/native-render.ts` loads by default:
  - `cd native && cargo build -p steer-render`
- This mattered: several same-turn measurements had been taken against a stale `native/target/debug/libsteer_render.dylib` before the rebuild.

Validated kept renderer change after rebuild:

- `stroke_path` now enables manual unpremultiplied readback for shadowed draws, matching the existing shadowed `fill_path`, `fill_text`, and `stroke_fill_path` behavior.
- Isolated effect on the fixed-seed hot bezier iteration `5`:
  - `primitive-bezier-stroke.mts --backend=auto --iteration=5 --disable-gradient --stroke-only`
    - before rebuild of that change: effectively stayed at the old shadow-stroke lane
    - after rebuild: `38099 -> 18356` differing bytes
- This is a real renderer improvement, but it does not move the primary oracle because task-2’s draw program still lands on the same combined shadowed path pixels after `stroke(); fill();`.

Current rebuilt primitive baselines:

- `primitive-bezier-stroke.mts --backend=auto --iteration=5 --disable-gradient`
  - `31919` differing bytes
- `primitive-bezier-stroke.mts --backend=auto --iteration=5 --disable-gradient --stroke-only`
  - `18356` differing bytes
- `primitive-bezier-stroke.mts --backend=auto --iteration=5 --disable-gradient --fill-only`
  - `20122` differing bytes
- `primitive-bezier-stroke.mts --backend=auto --iteration=5 --disable-gradient --stroke-only --disable-shadow`
  - `0` differing bytes
- `primitive-bezier-stroke.mts --backend=auto --iteration=5 --disable-gradient --fill-only --disable-shadow`
  - `39` differing bytes
- `primitive-fallback-font.mts --backend=auto`
  - `10892` differing bytes
- `primitive-fallback-font.mts --backend=auto --disable-shadow`
  - `2080` differing bytes

What these rebuilt isolations show:

- Stroke rasterization itself is exact once shadow is removed (`stroke-only --disable-shadow = 0`).
- Fill rasterization is very close without shadow (`fill-only --disable-shadow = 39`).
- The remaining bezier gap is therefore overwhelmingly the shadowed path behavior, not the underlying path tessellation.

Rebuilt per-prefix task-2 probe against real Chrome 147:

- Count `1` (bezier): `22241` differing bytes / `9288` differing pixels
- Count `2` (bezier): `34516` differing bytes / `14187` differing pixels
- Count `3` (bezier): `44388` differing bytes / `19886` differing pixels
- Count `4` (arc): `44982` differing bytes / `20054` differing pixels
- Count `5` (arc): `45058` differing bytes / `20036` differing pixels
- Count `6` (bezier): `89681` differing bytes / `36331` differing pixels
- Count `7` (emojiText): `120619` differing bytes / `42339` differing pixels
- Count `8` (text): `129385` differing bytes / `44610` differing pixels

Conclusions from the prefix probe:

- The primary task-2 divergence starts immediately on the very first shadowed bezier.
- The two arc iterations contribute very little incremental damage.
- The later large-blur bezier at prefix `6` is the single biggest jump in the fixed-seed sequence.
- The emoji-text and regular fake-font text iterations still add meaningful divergence on top, but they are not the initial source of the mismatch.

Failed same-turn experiments that were rebuilt, measured, and then backed out:

- Grouped source-image shadow composition for `stroke_fill_path`.
  - No default improvement; opt-in path did not beat the rebuilt baseline.
- Grouped source-image shadow composition for `stroke_path`.
  - Regressed badly (`89406` differing bytes in the hot stroke-only scene).
- Mask-filter stroke shadow variants (`normal`, `solid`, `outer`).
  - All were worse than the rebuilt default:
    - `normal`: `27288`
    - `solid`: `27604`
    - `outer`: `27428`
- JS-side env gate to disable stroke/fill fusion.
  - Confirmed via native debug log that separate `stroke_path` + `fill_path` dispatches occurred.
  - Pixel output stayed identical to the fused path for the hot bezier scene, so fusion is not the current blocker.

Stable primary state after rebuild and after backing out the failed experiments:

- Primary oracle cold run:
  - Steer task-2 hash: `a81402213000d36e91df9358582cba9cbd42471f6fc7e1385ddf0fea783badb1`
  - Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

## Change Log

### 2026-04-17

- Added task-2 primitive replay harnesses backed by the real Chrome 147 oracle and Steer.
- Added deterministic task-2 sequence extraction so every primitive run targets the actual fixed-seed draw program before renderer changes begin.
- Corrected the harnesses to force the native backend instead of Steer’s default auto backend.
- Reduced the native shadow-blur primitive from `43108` differing bytes to `27304` by replacing edge-clamped blur sampling with transparent borders and routing blur through Skia first.
- Reduced the native bezier full-scene primitive from `58541` differing bytes to `41861`.
- Reduced the native fallback-font full-scene primitive from `20828` differing bytes to `16925`.
- Added a Skia-native bridge so the default `auto` backend mirrors the task-2 draw ops through the native renderer instead of keeping Skia authoritative for those pixels.
- Added gradient/pattern metadata reconstruction in the Skia wrapper so native-mirrored fills do not silently collapse to black.
- Switched the primitive harness Steer side to direct backend execution, which avoids Detector-lane runtime instability while preserving renderer-level diffs.
- Primary oracle moved from `9b3faacc9fe2661a82e7bc741d1a63d6e89c2d7918150a7bbf0d8bcf1280ee68` to `1fb95cce69e1289d6ed9f4662497de8084d872765c4fb7eefaba53a02db29ef7`, but still does not match Chrome.

## 2026-04-17 Path Shadow Regrouping

Kept renderer changes:

- Added a GPU-fill-path MSAA snapshot branch for no-shadow generic fills.
  - `primitive-bezier-stroke.mts --backend=auto --iteration=5 --disable-shadow --disable-gradient`
    improved from `111` differing bytes to `108`.
- Added a grouped `source-over` shadow+fill save-layer path for generic filled paths when the outer composite is still `source-over`.
  - `primitive-bezier-stroke.mts --backend=auto --iteration=5`
    improved from `71041` differing bytes to `69733`.
- Added thread-compatibility recovery for `NativeCanvas` GPU resources:
  - canvases now rebuild their Metal surface/context from the synchronized pixmap when they migrate to a different thread before reuse.
  - This did not by itself unlock the shadow-path MSAA experiment, but it is kept because the canvas store can legally move across threads under the addon mutex.

Rejected / gated experiments:

- Shadowed generic path GPU-MSAA offscreen layers.
  - Direct primitive improvement:
    - best at `STEER_CANVAS_SHADOW_PATH_MSAA_SAMPLES=4`
    - `primitive-bezier-stroke.mts --backend=auto --iteration=5`: `71041 -> 69457`
  - Real replay result:
    - default-on branch aborts `replay-dd-worker.mts --oracle=real-chrome-147` with process exit `133`
  - Resolution:
    - left the implementation behind an opt-in flag only:
      - `STEER_CANVAS_ENABLE_SHADOW_PATH_MSAA=1`
    - default path stays off so the primary oracle remains stable.
- Misapplied grouped-stroke save-layer inserts landed in repeated oval/arc closures during editing.
  - Those edits were backed out immediately before final verification.

Primary oracle movement after the kept grouped fill-path shadow change:

- Cold run 1:
  - Steer task-2 hash: `bf9e33380806507c8c3b16a6bd982ce2942aa9487e9ece68a84283857f52cc73`
  - Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- Cold run 2:
  - Steer task-2 hash: `bf9e33380806507c8c3b16a6bd982ce2942aa9487e9ece68a84283857f52cc73`
  - Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- Cold run 3:
  - Steer task-2 hash: `bf9e33380806507c8c3b16a6bd982ce2942aa9487e9ece68a84283857f52cc73`
  - Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

Stable state at end of this pass:

- Primary oracle is improved but still not matched:
  - Steer: `bf9e33380806507c8c3b16a6bd982ce2942aa9487e9ece68a84283857f52cc73`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- Largest still-measured curve hotspot remains shadowed bezier iteration `5`:
  - full scene: `69733`
  - no shadow + no gradient: `108`

## 2026-04-18 Iteration Ranking And Emoji Shadow Fix

Kept changes:

- Added a real task-2 arc isolate:
  - `tools/fidelity/pixels/primitive-arc-stroke.mts`
  - `primitive-dd-shared.mts` now supports `arc-stroke`, and `fallback-font` now accepts `emojiText` iterations as intended.
- Kept a renderer change in `fill_text`:
  - grouped shadow text is now disabled for paragraph-layout text runs.
  - this specifically moves the `emojiText` task-2 iteration off the grouped pixmap-shadow path and onto direct shadowed Skia text.

Measured impact of the kept text change:

- `primitive-fallback-font.mts --iteration=6`
  - before: `40209` differing bytes
  - after: `22987` differing bytes
- `primitive-fallback-font.mts --iteration=6 --disable-shadow`
  - `4` differing bytes
- `primitive-fallback-font.mts --iteration=7`
  - unchanged baseline: `10892` differing bytes
- Primary oracle with the existing best bezier env still enabled:
  - command:
    - `STEER_CANVAS_ENABLE_STROKE_FILL_PATH_MSAA=1 STEER_CANVAS_STROKE_FILL_PATH_MSAA_SAMPLES=4 npx tsx tools/detector/replay-dd-worker.mts --oracle=real-chrome-147`
  - Steer: `8e9be9789eba350019434fc3c11fb49c2d2d3ca6289ed4c9d2e831055f58d6af`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

Current fixed-seed iteration ranking under the current best settings:

- Bezier iteration `5`: `30171` differing bytes
- Bezier iteration `0`: `20425` differing bytes
- Emoji text iteration `6`: `22987` differing bytes
- Plain text iteration `7`: `10892` differing bytes
- Bezier iteration `1`: `13519` differing bytes
- Bezier iteration `2`: `7535` differing bytes
- Arc iteration `4`: `1618` differing bytes
- Arc iteration `3`: `642` differing bytes

Important diagnostic conclusions from this pass:

- The seed is not arc-dominated; both arc iterations are comparatively close.
- `emojiText` is almost exact without shadow (`4` differing bytes), so its remaining gap is overwhelmingly in the shadow path rather than glyph shaping.
- Plain text still has a smaller no-shadow gap:
  - `--disable-shadow`: `2080`
  - `--disable-shadow --disable-gradient`: `844`
  - so iteration `7` still has both fallback/gradient and shadow contributions.
- The seeded bezier failures remain shadow-pattern failures:
  - iteration `0` first mismatch: Chrome has `0,255,255,1`, Steer has black alpha
  - iteration `1` first mismatch: Chrome has `255,0,255,1`, Steer has transparent/black
  - iteration `5` first mismatch: Chrome has `255,255,0,1`, Steer has transparent/black

Rejected experiments from this pass:

- Disabling stroke/fill fusion:
  - primary regressed to `e31d6e0cdf4d5b0b26076276dae5f4beb841fbf21ea723ccec95fd583c7d095b`
- Disabling manual shadow readback:
  - primary regressed to `3809e418b2427590d37f7edc2243f31df3b7996647a120dc748db394f024ef29`
- Global fill shadow mask-filter disable:
  - improved standalone fill-only shadow, but regressed the real replay to `a81402213000d36e91df9358582cba9cbd42471f6fc7e1385ddf0fea783badb1`
- Separate stroke/fill MSAA layers inside `stroke_fill_path`:
  - full bezier regressed to `33100`
  - primary regressed to `2c298c91b011cc1f3e4efc2ec9462c5d9fc86d519b0139896f452f0665d48e6c`
- Fill-only or stroke-only shadow mask-image variants inside `stroke_fill_path`:
  - both regressed the fixed-seed bezier hotspot
- Paragraph-layout direct fill + pixmap shadow hybrid:
  - `emojiText` regressed from `22987` back up to `37624`
- Forcing filter-based fill shadows inside `stroke_fill_path`:
  - seeded bezier iteration `5` regressed to `59278`

## 2026-04-18 Paragraph Text Shadow Mask Filter

Kept renderer change:

- `build_shadow_text_paint()` now defaults zero-offset `source-over` text shadows onto the mask-filter path, matching the already-kept fill-path preference for that shadow shape.
- This only affects text shadow paints; path shadows stay on the previous split paths.

Measured impact of the kept text-shadow change:

- `primitive-fallback-font.mts --iteration=6 --replay-prefix`
  - before: `22987` differing bytes
  - after: `7012` differing bytes
- `primitive-fallback-font.mts --iteration=6 --replay-prefix --disable-shadow`
  - remains `4` differing bytes
- `primitive-fallback-font.mts --iteration=7 --replay-prefix`
  - unchanged: `10892` differing bytes

Primary oracle movement after the kept paragraph-text shadow change:

- Cold run 1:
  - Steer task-2 hash: `ff75cabbeb8a3bd2e72fe19bbf7be96e42686a84f5559554272d59ac04343968`
  - Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- Cold run 2:
  - Steer task-2 hash: `ff75cabbeb8a3bd2e72fe19bbf7be96e42686a84f5559554272d59ac04343968`
  - Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- Cold run 3:
  - Steer task-2 hash: `ff75cabbeb8a3bd2e72fe19bbf7be96e42686a84f5559554272d59ac04343968`
  - Chrome 147 task-2 hash: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

Additional diagnostic splits captured in this pass:

- Worst fixed-seed bezier iteration `5` under the current best replay env:
  - full scene: `30171`
  - stroke only: `18356`
  - stroke only + no shadow: `0`
  - fill only: `23155`
  - fill only + no shadow: `1211`
- Interpretation:
  - curve geometry is effectively closed without shadow
  - the remaining bezier gap is overwhelmingly shadow behavior on both the stroke and fill halves

Rejected / reverted experiments from this pass:

- Opaque white shadow-mask sources for fused path shadow-image snapshots:
  - full bezier iteration `5` regressed to `85938`
  - reverted
- Image-based compositing for fused stroke/fill MSAA layers:
  - no measurable change on full bezier iteration `5` (`30171` both before and after)
  - reverted as a no-op
- Rendering fused path shadows outside the MSAA layer:
  - full bezier iteration `5` regressed to `34354`
  - reverted
- Reordering fused path rendering to draw both shadows before both foreground paints:
  - full bezier iteration `5` regressed to `30466`
  - reverted
- Enabling mask-filter shadows globally for all zero-offset source-over primitives:
  - `emojiText` improved to `7012`, but full bezier iteration `5` regressed to `37772`
  - kept only as the narrower text-only renderer change above
- Small default shadow tuning sweeps against full bezier iteration `5`:
  - `STEER_DEFAULT_SHADOW_ALPHA_SCALE=1.02`: no change (`30171`)
  - `STEER_DEFAULT_SHADOW_ALPHA_SCALE=0.98`: regressed to `53731`
  - `STEER_DEFAULT_SHADOW_SIGMA_SCALE=1.02`: regressed to `49749`
  - `STEER_DEFAULT_SHADOW_SIGMA_SCALE=0.98`: regressed to `54209`
- Raising fused stroke/fill MSAA samples:
  - `samples=8`: `35592`
  - `samples=16`: `37655`
  - current best remains `samples=4`
- Disabling steer-font raster for plain fallback text:
  - iteration `7` no-shadow/no-gradient regressed from `844` to `1778`
  - full iteration `7` regressed from `10892` to `15165`

Stable state at end of this pass:

- Current verified best primary hash:
  - Steer: `ff75cabbeb8a3bd2e72fe19bbf7be96e42686a84f5559554272d59ac04343968`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- Largest remaining fixed-seed hot spots are now:
  - Bezier iteration `5`: `30171`
  - Bezier iteration `0`: `20425`
  - Bezier iteration `1`: `13519`
  - Plain text iteration `7`: `10892`
  - Emoji text iteration `6`: `7012`

## 2026-04-18 Shadow Artifact Pass

Ground truth re-checks on the current kept tree:

- `primitive-bezier-stroke.mts --iteration=5 --replay-prefix`
  - unchanged baseline: `30171`
- `primitive-bezier-stroke.mts --iteration=5 --replay-prefix --stroke-only`
  - `18356`
- `primitive-bezier-stroke.mts --iteration=5 --replay-prefix --fill-only`
  - `23155`
- `primitive-shadow-blur.mts --iteration=5`
  - `5964`

Kept correctness fix:

- `draw_stroke_fill_path_layer()` now paints the stroke/fill foreground even when the shadow-image branch is active.
- This fixes a real renderer bug in the device-space shadow-image path.
- It does not move the current default task-2 replay because the best active path is still the direct shadow-paint branch, not the shadow-image branch.

Artifact analysis from the worst bezier isolate:

- Bounding box of differing pixels:
  - `x=36..250`
  - `y=2..299`
- Alpha sign counts:
  - missing alpha pixels: `4501`
  - extra alpha pixels: `3178`
  - `sumAbsAlphaDelta`: `7743`
- Same-alpha RGB-only differing pixels: `5698`
- Alpha-differing pixels: `7679`
- Representative fringe mismatch:
  - Chrome: `255,255,0,1`
  - Steer: `0,0,0,1` or `0,0,0,0`
- Interpretation:
  - a large part of the remaining miss is not gross geometry drift
  - Chrome and Steer often agree on extremely low alpha while disagreeing on whether premultiplied color survives at that alpha

Simplified shadow-only oracle:

- `primitive-shadow-blur.mts --iteration=5`
  - baseline: `5964`
  - first mismatch: Chrome `0,0,0,1` vs Steer `0,0,0,0`
- Interpretation:
  - there is a base shadow-fringe mismatch even on a simple filled rect with shadow
  - the bezier path adds extra complexity, but the problem is not exclusively in curve tessellation

Rejected / reverted experiments from this pass:

- Blink legacy `shadowBlur -> sigma` mapping (`0.288675 * blur + 0.5`) as the default:
  - worst bezier `5`: `30171 -> 100070`
  - plain text iteration `7`: `10892 -> 12594`
  - reverted
- Grouping fused stroke/fill shadow+foreground draws with `saveLayer` inside `draw_stroke_fill_path_layer()`:
  - worst bezier `5`: `30171 -> 33169`
  - reverted
- Shadow-image path retest after fixing the missing-foreground bug:
  - stroke + fill shadow images: `71479`
  - stroke-only shadow image: `44592`
  - fill-only shadow image: `65660`
  - all rejected
- Separate stroke/fill MSAA layers:
  - worst bezier `5`: `33100`
  - rejected
- `STEER_CANVAS_SHADOW_WIDE_CROP=1`:
  - no change (`30171`)
- `STEER_CANVAS_SHADOW_FILTER_CHAIN=1`:
  - no change (`30171`)
- `STEER_CANVAS_FORCE_CPU_SHADOW_BLUR=1`:
  - no change (`30171`)
- `STEER_CANVAS_DISABLE_MANUAL_SHADOW_READBACK=1`:
  - regressed to `46461`
- Temporary MSAA image-composite / direct-image-snapshot / manual-readback-from-pixmap branches:
  - no measurable change on the worst bezier
  - reverted
- Shadow-blur sigma nudges:
  - `STEER_SHADOW_SIGMA_SCALE=1.02`: `5964 -> 51520`
  - `STEER_SHADOW_SIGMA_SCALE=0.98`: `5964 -> 52036`
  - rejected

What this pass sharpened:

- The current best path is still the fused MSAA stroke/fill branch with direct shadow paints.
- Fill shadow and stroke shadow both contribute materially, but in different ways:
  - stroke-only shadow is dominated by extra low alpha
  - fill-only shadow is dominated by extra low-alpha colored fringe
- The next credible root target is the low-alpha premultiplied color retention behavior of the active shadow paint paths, not curve control-point geometry.

## 2026-04-18 Shadow Composition Deep Pass

Primary-hash correction carried forward from the round brief:

- The `ff75cabb...` hash recorded above is stale.
- The current verified primary replay hash before this pass is:
  - Steer: `bf1828d10a7c5c97eba9e53d1ea1497293dae364986d43cfecf836d4f4d5f69e`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- I did not rerun the primary oracle in this pass because the default live path remained unchanged throughout; the default fixed-seed isolates were re-verified instead.

Default-path re-checks after all rebuilds:

- `primitive-shadow-blur.mts --iteration=5`
  - unchanged baseline: `5964`
- `STEER_CANVAS_ENABLE_STROKE_FILL_PATH_MSAA=1 STEER_CANVAS_STROKE_FILL_PATH_MSAA_SAMPLES=4 primitive-bezier-stroke.mts --iteration=5`
  - unchanged baseline: `30171`

New measurements from this pass:

- `primitive-bezier-stroke.mts --iteration=5 --fill-only --disable-shadow`
  - baseline recheck: `1211`
- `STEER_CANVAS_DISABLE_CUSTOM_RADIAL_GRADIENT=1 ... --fill-only --disable-shadow`
  - tiny improvement to `1207`
  - not relevant to the active shadowed task-2 path because the custom radial image path is only taken when `fill_shadow` is absent

Rejected / diagnostic-only experiments from this pass:

- `STEER_CANVAS_ENABLE_FILL_SHADOW_MASK_IMAGE=1 STEER_CANVAS_DISABLE_SHADOW_MASK_MSAA=1`
  - full bezier iteration `5`: `69376`
- `STEER_CANVAS_FORCE_FILTER_FILL_SHADOW=1`
  - simplified shadow oracle: `5964 -> 48736`
- `STEER_CANVAS_FORCE_RASTER_SURFACES=1`
  - simplified shadow oracle: `5964 -> 74896`
- `STEER_CANVAS_STROKE_FILL_PATH_MSAA_SAMPLES=0`
  - full bezier iteration `5`: `71352`
- `STEER_CANVAS_STROKE_FILL_PATH_MSAA_SAMPLES=1`
  - full bezier iteration `5`: `34992`
- `STEER_CANVAS_ENABLE_FUSED_SHADOW_PAINT_SAVE_LAYER=1`
  - full bezier iteration `5`: `32957`
- `STEER_CANVAS_DISABLE_SINGLE_RECT_FILL_PATH_OPT=1`
  - simplified shadow oracle: no change (`5964`)
- `STEER_CANVAS_DISABLE_SINGLE_RECT_FILL_PATH_OPT=1 STEER_CANVAS_DISABLE_PATH_RECT_PRIMITIVE=1`
  - simplified shadow oracle: no change (`5964`)
- `STEER_CANVAS_DISABLE_SHADOW_PAINT_SAVE_LAYER=1`
  - simplified shadow oracle: no change (`5964`)
- `STEER_CANVAS_DISABLE_SINGLE_RECT_FILL_PATH_OPT=1 STEER_CANVAS_ENABLE_DEVICE_SPACE_FILL_PATH_GROUP=1 STEER_CANVAS_FORCE_CPU_SHADOW_BLUR=1`
  - simplified shadow oracle: `31204`

Vendor-side Skia gating experiments after forced `skia-bindings` rebuilds:

- `STEER_CANVAS_DISABLE_SKIA_BLURRED_RRECT_FAST_PATH=1`
  - simplified shadow oracle: no change (`5964`)
- `STEER_CANVAS_DISABLE_SKIA_MASKFILTER_RECT_NINEPATCH=1`
  - simplified shadow oracle: no change (`5964`)
- `STEER_CANVAS_DISABLE_SKIA_MASKFILTER_IMAGEFILTER=1`
  - simplified shadow oracle: no change (`5964`)

What this pass ruled out:

- The stubborn rect-shadow delta is not explained by:
  - our outer single-rect fast path
  - Skia's blurred-rrect fast path
  - Skia's mask-filter rect nine-patch path
  - Skia's mask-filter-to-image-filter conversion path
  - fused-layer sample count accidentally being `0`/`1` instead of `4`
- The current best path remains a local optimum among the renderer-layer and vendor-gated branches tested so far.
- The unresolved delta now looks increasingly like a lower-level Ganesh mask-filter blur / low-alpha coverage retention difference that is not bypassed by the obvious call-pattern switches above.

## 2026-04-18 Direct Rect Blur Trace Pass

Primary and guardrail reruns on the kept default state:

- Primary replay:
  - Steer: `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
  - unchanged
- `canvas-2d-match.mts`
  - `10/10 EXACT`
- `npm test`
  - `128/128` passed

What I instrumented and verified after forced clean `skia-bindings` rebuilds:

- `render_canvas_skia_operation()` is not falling back for the worst shadow isolate.
  - Log: `gpuContext=true syncOk=true resultSome=true`
- The worst fill-shadow path does enter Ganesh `DrawShapeWithMaskFilter`.
- The active default branch is not the generic mask-texture blur path.
  - The live log is:
    - `entry draw-shape-with-mask-filter ...`
    - `draw-shape-with-mask-filter enter styleApplies=0 simpleFill=1 inverse=0`
    - `direct-filter-mask enter ...`
    - `direct-filter-mask exit reason=direct-rect-or-circle canBeRect=1 canBeCircle=0`
- So the remaining fill-shadow miss lives on the specialized direct Ganesh blur path, not in `GaussianBlur()` on the default route.

What the forced-generic path does:

- `STEER_CANVAS_DISABLE_DIRECT_FILTER_MASK=1`
  - simplified shadow oracle: `5964 -> 54682`
  - logs show the fallback route is:
    - `branch=hw`
    - `can-filter-mask bounds=108x108 sigma=21.5`
    - `filter-mask ... srcDims=256x256`
    - `GaussianBlur()` downsample path
    - rescaled to `47x47`
    - then `two-pass` blur with `sigma=3.947266`, `radius=12`
  - rejected

Other focused experiments from this pass:

- `STEER_CANVAS_FORCE_FILTER_FILL_SHADOW=1`
  - simplified shadow oracle: `5964 -> 48736`
  - rejected
- `STEER_CANVAS_FORCE_RASTER_SURFACES=1`
  - simplified shadow oracle: `5964 -> 74896`
  - rejected
- `STEER_CANVAS_DISABLE_SHADOW_PAINT_SAVE_LAYER=1`
  - simplified shadow oracle: unchanged at `5964`
- `STEER_CANVAS_SHADOW_WHITE_MASK_SOURCE=1`
  - simplified shadow oracle: unchanged at `5964`
- `STEER_CANVAS_MAIN_SURFACE_SAMPLES=4`
  - simplified shadow oracle: unchanged at `5964`
- forced clean rebuild with `OPT_LEVEL=3`
  - simplified shadow oracle: unchanged at `5964`

Temporary default-path probes that were tested and then backed back out because they did not move the oracle:

- enabling antialiasing on `build_shadow_mask_filter_paint()`
  - changed the trace from `aa=0` to `aa=1`
  - simplified shadow oracle stayed `5964`
  - reverted

What this pass established:

- The primary DD replay is still pinned at `a381725...`.
- The worst task-2 shadow primitive is still pinned at `5964`.
- The current live fill-shadow path is the direct Ganesh rect/circle specialization.
- The generic GPU mask blur path is materially worse, so simply forcing “more generic” is not the answer.
- The next credible root target is the specialized direct rect blur path itself, or the specific way our canvas calling pattern causes the fill shadow to enter that specialization instead of the geometry-specific path Chrome takes.

## 2026-04-18 Official Build + Blink Route + Rect LUT Pass

Step 1: `is_official_build=true`

- Flipped `native/steer-render/vendor/skia-bindings/build_support/skia/config.rs` to `is_official_build=true`
- Forced clean rebuild: `cargo clean -p skia-bindings && FORCE_SKIA_BUILD=1 cargo build -p steer-render`
- Measurements:
  - `primitive-shadow-blur --iteration=5`: unchanged at `5964`
  - `primitive-bezier-stroke --iteration=5` with fused MSAA `4`: unchanged at `30171`
  - primary replay: unchanged at `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a`
- Result: no movement on any required oracle; reverted the GN arg change

Step 2: Chrome 147 Blink shadow route

- Read Chrome 147’s canvas 2D recorder path from the tag archive:
  - `third_party/blink/renderer/modules/canvas/canvas2d/canvas_2d_recorder_context.cc`
  - `third_party/blink/renderer/modules/canvas/canvas2d/canvas_2d_recorder_context.h`
  - `third_party/blink/renderer/modules/canvas/canvas2d/canvas_rendering_context_2d_state.cc`
- Important findings from the Chrome 147 source:
  - source-over shadows on `kNoImage` draws use `saveLayer()` with `ShadowAndForegroundImageFilter()`
  - the two-pass `ShadowOnlyImageFilter()` path is used for the composited/non-opaque-image case
  - Blink marks patterns as `kNonOpaqueImage`; gradient/path fills like the task-2 radial-gradient fill stay on `kNoImage`
- I tried two Rust-side call-pattern matches in `native/steer-js/src/canvas.rs`:
  - shadow-only layer filter with foreground drawn into the layer: `5964 -> 48736`, fused bezier `30171 -> 65861`
  - combined shadow+foreground layer filter on the grouped path: `5964 -> 48736`, fused bezier `30171 -> 66298`
- Result: both were hard regressions and were reverted; baseline restored to `5964` / `30171`

Step 3: specialized direct rect blur instrumentation

- Instrumented `native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrBlurUtils.cpp`
- Live direct-rect blur inputs for the failing simplified shadow scene:
  - `srcRect=[96,96,204,204]`
  - `sigma=21.5`
  - `sixSigma=129`
  - `inset=[160.5,160.5,139.5,139.5]`
  - `isFast=0`
  - `srcProxyRect=[31.5,31.5,268.5,268.5]`
- This isolates the failing path to the non-fast analytic rect blur variant in `MakeRectBlur()`

Targeted vendor-side experiments on that path:

- Proxy rect AA probe:
  - changed `direct_filter_mask()` proxy `drawRect(..., GrAA::kNo, ...)` to `GrAA::kYes`
  - result: no change, isolate stayed `5964`
  - reverted
- Rect shader precision probe:
  - promoted the `RectBlur` runtime-effect math from `half` to `float`
  - result: no change, isolate stayed `5964`
  - reverted
- Integral LUT width probe in `src/gpu/BlurUtils.cpp`:
  - changed `ComputeIntegralTableWidth()` from `2 * ceil(6σ)` to `4 * ceil(6σ)`
  - result: isolate regressed `5964 -> 20176`
  - reverted
- Integral LUT quantization probe in `src/gpu/BlurUtils.cpp`:
  - changed `CreateIntegralTable()` from `round(255 * integral)` to `ceil(255 * integral)`
  - result: isolate regressed `5964 -> 49280`
  - first mismatch flipped sign to Chrome `0,0,0,0` vs Steer `0,0,0,1`, so the shadow became too bright
  - reverted

What this pass establishes concretely:

- `is_official_build=true` is not the missing Chrome delta for task-2
- the obvious Blink-style layer-filter rewrites do not improve our renderer; they make the scene materially worse
- the remaining live simplified-shadow miss is downstream of the specialized direct rect blur’s analytic LUT path
- changing proxy AA or the surface-level `RectBlur` shader scalar precision does not move the isolate
- changing the integral LUT generation does move the isolate dramatically, which pins the remaining divergence to the A8 integral-table / analytic rect-blur stage rather than to proxy rasterization

Final kept state after reverting all regressions from this pass:

- `primitive-shadow-blur --iteration=5`: `5964`
- `primitive-bezier-stroke --iteration=5` with fused MSAA `4`: `30171`
- primary replay last verified on the kept default path: `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a`

## 2026-04-18 O2 + Surface Audit + Rect-Blur Shader Capture + Metal Math Pass

Step 1: Chrome release `-O2` policy

- Updated `native/steer-render/vendor/skia-bindings/build_support/skia/config.rs` so non-debug Skia always compiles with `-O2` instead of inheriting Cargo debug `-O0`
- Verified regenerated `native/target/debug/build/skia-bindings-*/out/skia/args.gn` showed `extra_cflags = [ "-O2", "--target=aarch64-apple-darwin" ]`
- Forced clean rebuild and remeasured:
  - `primitive-shadow-blur --iteration=5`: unchanged at `5964`
  - fused `primitive-bezier-stroke --iteration=5`: unchanged at `30171`
  - primary replay: unchanged at `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a`
- Kept the `-O2` alignment because it matches Chrome 147’s release Skia policy, even though it did not move the current oracles by itself

Step 2: Chrome worker surface audit

- Read Chrome 147 worker canvas sources:
  - `third_party/blink/renderer/modules/canvas/canvas2d/offscreen_canvas_rendering_context_2d.cc`
  - `third_party/blink/renderer/modules/canvas/canvas2d/base_rendering_context_2d.{h,cc}`
  - `third_party/blink/renderer/platform/graphics/canvas_2d_color_params.{h,cc}`
  - `third_party/blink/renderer/platform/graphics/canvas_resource_provider.cc`
  - `skia/ext/legacy_display_globals.cc`
  - `components/viz/common/resources/shared_image_format.cc`
- Confirmed the Chrome worker path for accelerated 8-bit canvas is:
  - alpha type: premul
  - color space: sRGB
  - pixel geometry: `Unknown` when alpha is present
  - `N32Format()` defaults to `BGRA_8888`, but accelerated non-WebGPU canvas forces `RGBA_8888`
- Diagnostic probes:
  - `STEER_CANVAS_MAIN_SURFACE_SAMPLES=1`: no change (`5964`, `30171`)
  - `STEER_CANVAS_IMAGE_COLOR_TYPE=bgra8888`: hard regression `5964 -> 64808`
  - `STEER_CANVAS_SURFACE_ORIGIN=bottom-left`: no change (`5964`)
- Conclusion: the obvious worker surface fields are already aligned closely enough; BGRA is wrong for the live accelerated path and DMSAA-style sample count `1` is not the missing delta

Step 3: rect-blur SkSL / MSL capture

- Instrumented:
  - `native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrBlurUtils.cpp`
  - `native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/mtl/GrMtlUtil.mm`
  - `native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/mtl/GrMtlPipelineStateBuilder.mm`
- Captured live simplified-shadow shader inputs in `/tmp/steer-gpu-blur.log`:
  - `rect-integral cache=0 width=512 dims=512x1 sampler={wrap=clamp,filter=linear,mipmap=none} matrixScale=(3.968992,1.000000)`
  - `rect-blur srcRect=[96,96,204,204] sigma=21.5 sixSigma=129 inset=[160.5,160.5,139.5,139.5] isFast=0`
- Captured `/tmp/steer-rect-blur.sksl` and `/tmp/steer-rect-blur.msl`
- Important detail from the compiled MSL:
  - the rect-blur fragment is sampling the integral LUT through the generated helper `sample(..., bias(-0.475))`
  - the fragment remains on the non-fast analytic rect branch and multiplies `xCoverage * yCoverage` in half precision

Step 4: Metal math-mode probe

- Added a diagnostic Metal compile-mode probe in `GrMtlUtil.mm`
- Results on the simplified shadow isolate:
  - default/fast: `5964`
  - `STEER_CANVAS_MTL_MATH_MODE=fast`: `5964`
  - `STEER_CANVAS_MTL_MATH_MODE=safe`: `2441`
  - `STEER_CANVAS_MTL_MATH_MODE=rect-safe`: `2441`
- Results on the fused bezier isolate:
  - `STEER_CANVAS_MTL_MATH_MODE=safe` with fused MSAA `4`: unchanged at `30171`
- Results on the primary replay:
  - `STEER_CANVAS_MTL_MATH_MODE=safe`: `587f8d7d81f6565ad1c7fc53a084082a302ece51eaa8ba163439a0e44ec2e76b`
  - `STEER_CANVAS_MTL_MATH_MODE=rect-safe`: same `587f8d7d81f6565ad1c7fc53a084082a302ece51eaa8ba163439a0e44ec2e76b`
  - `STEER_CANVAS_MTL_MATH_MODE=safe` + fused path MSAA `4`: lateral hash `ae4d320feabaea6df4e195c6b8245b3334d35f24be903e2fcd9f137dd8183607`
- Guardrails on the scoped `rect-safe` mode:
  - `canvas-2d-match.mts`: `10/10 EXACT`
  - `npm test`: `128/128`
- Interpretation:
  - the meaningful parity gain is tied specifically to the analytic rect-blur fragment’s Metal compile mode, not to a blanket slowdown of all Metal shaders

Step 5: default rect-safe attempt and replay/backend mismatch

- Changed the default Metal compile path so analytic rect-blur fragments use safe math even without env overrides
- Direct native simplified-shadow isolate moved as expected on the default path:
  - `primitive-shadow-blur --iteration=5`: `5964 -> 2441`
- But the default primary replay stayed pinned at:
  - `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a`
- This means the default DD replay path is still not consuming the improved native rect-blur path in the same way as the direct native isolate, even though the renderer-level change is live

Step 6: auto backend worker routing attempt

- Updated `src/fingerprint/canvas-backend.ts` so `auto` prefers the native backend for `OffscreenCanvasRenderingContext2D`
- Default primary replay after that change: still `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a`
- Conclusion:
  - the remaining blocker is now the replay/backend integration path, not the direct native rect-blur implementation itself
  - the direct native renderer improved materially and passes its fixed guardrails
  - but the DD replay’s default `auto` path is still not surfacing that improvement into the task-2 hash

## 2026-04-18 Native Replay Trace + Default Fused MSAA Pass

First correction from this pass:

- The previous “replay/backend integration path” conclusion was wrong.
- A targeted DD worker replay with `STEER_CANVAS_DEBUG=1` showed the live task-2 worker is already creating native 2D OffscreenCanvas contexts under the default `auto` path:
  - 300×300 task-2 canvas: `returnedNative2d=true`
  - 1×1 auxiliary canvas: `returnedNative2d=true`
  - WebGL probe canvas: native 2D false, as expected
- The replay-side native debug counters also confirmed the hot task-2 sequence is running through the native addon:
  - `nativeDispatchStrokeFillPath=6`
  - `nativeDispatchFillText=5`
  - `getImageData=11`
- The primary replay remained the same on that traced baseline:
  - Steer: `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

What the fused-path trace showed:

- The seeded geometry canvases are not on a generic fill/shadow path; they are on native `strokeFillPath`.
- For the default live worker route:
  - stroke shadows build through the image-filter path
  - fill shadows build through the zero-offset source-over mask-filter path
  - the worker was still taking the non-MSAA `stroke_fill_path` route by default even though the best earlier renderer measurements were on the fused MSAA route

Kept renderer change:

- Made the fused GPU `stroke_fill_path` MSAA path the default for source-over shadowed geometry on macOS Metal unless explicitly disabled with `STEER_CANVAS_DISABLE_STROKE_FILL_PATH_MSAA=1`.
- This is a renderer calling-pattern change only; no replay special-casing or site branching.

Primary oracle after that change:

- Three consecutive cold runs now reproduce:
  - Steer: `3f9ac5326326ee993ce1b3e77ce2c80af15d0b0736234420fedff6f962f05914`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- This is a real movement from the old default `a381725...`, but parity is still not closed.

Guardrails and wider validation after the hash move:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `npm test`: `128/128` passed
- `tools/probe-sites.mts`: completed and rewrote `docs/site-probe-results.md`
  - notable live outcomes stayed in the expected general shape:
    - Yelp: `403` DataDome on Steer
    - Home Depot: Akamai wall
    - Amazon: AWS WAF `202`
    - Walmart / Zillow / Ticketmaster / Etsy / Reddit / LinkedIn / Airbnb / Instagram / X / Google: reached and interacted as recorded in the site-probe report
- `tools/debug/oracle-yelp-capture.mts --force` captured the real Chrome 147 Yelp baseline successfully:
  - status `200`
  - title `TOP 10 BEST Pizza in San Francisco, CA - Updated 2026 - Yelp`
  - response html length `1288330`

Current hot-iteration state on the new default:

- `primitive-shadow-blur --iteration=5 --backend=native`
  - still improved at `2441`
- `primitive-bezier-stroke --iteration=5 --backend=native`
  - still `30171`
- `primitive-fallback-font --iteration=6 --backend=native`
  - `7012`
- `primitive-fallback-font --iteration=7 --backend=native`
  - `10892`

Refined bezier split under the new default:

- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`
  - `18356`
- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only --disable-shadow`
  - exact (`0`)
- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`
  - `23155`
- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only --disable-shadow`
  - `1211`
- Interpretation:
  - the remaining bezier miss is still entirely shadow behavior
  - fill shadow is currently the larger single contributor and fails with extra low-alpha colored fringe
  - stroke shadow is smaller but still large and fails with extra low-alpha alpha-only fringe

Diagnostic-only experiments from this pass:

- `STEER_CANVAS_MTL_MATH_MODE=safe` on the split halves:
  - stroke-only shadow: no change (`18356`)
  - fill-only shadow: no change (`23155`)
- Selective “render only this shadow outside the fused MSAA layer” switches:
  - `STEER_CANVAS_RENDER_FILL_SHADOW_OUTSIDE_MSAA=1`: no change on fill-only (`23155`)
  - `STEER_CANVAS_RENDER_STROKE_SHADOW_OUTSIDE_MSAA=1`: no change on stroke-only (`18356`)
- These are currently diagnostic only and not required for the kept default path.

Current best root-cause map after this pass:

- The DD replay is already on native OffscreenCanvas; backend selection is not the remaining blocker.
- The kept default now uses the best known fused GPU `stroke_fill_path` calling pattern.
- The remaining miss is concentrated inside that fused path:
  - stroke shadow: image-filter route
  - fill shadow: mask-filter route
- The next root work should target those two shadow routes directly rather than replay/backend plumbing.

## 2026-04-18 Split Shadow Looper-Mimic Pass

Baseline carried into this pass:

- primary replay last verified on the kept default path:
  - Steer: `3f9ac5326326ee993ce1b3e77ce2c80af15d0b0736234420fedff6f962f05914`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- split isolates:
  - bezier `#5` fill-only + shadow: `23155`
  - bezier `#5` stroke-only + shadow: `18356`
  - bezier `#5` full scene: `30171`
  - rect-shadow primitive `#5`: `2441`

Chrome 147 route audit for ordinary path fill/stroke:

- Re-read Chrome 147 sources:
  - `/tmp/chrome147-src/canvas_rendering_context_2d_state.cc`
  - `/tmp/chrome147-src/canvas_2d_recorder_context.h`
  - `/tmp/chrome147-src/canvas_2d_recorder_context.cc`
- Important structural finding:
  - ordinary path fill/stroke without patterns is passed as `kNoImage`, not `kNonOpaqueImage`
  - `ShouldUseDropShadowPaintFilter()` only returns true for `kNonOpaqueImage`
  - so Chrome’s normal task-2 fill/stroke path uses `ShadowAndForegroundDrawLooper()` / `ShadowOnlyDrawLooper()`, not `DropShadowPaintFilter`
- The looper is constructed with:
  - `AddShadow(..., kShadowIgnoresTransforms, kShadowRespectsAlpha)`
  - `AddUnmodifiedContent()` for the combined path

Worker draw-program check:

- Re-read `/tmp/dd-workers/worker-00.js`
- The task-2 worker for this seed does not apply any canvas transform before the hot bezier draw
- That rules out `kShadowIgnoresTransforms` as the reason this specific seed still diverges

Rust-side looper-mimic experiments:

- Added off-by-default fused-path experiment gates in `native/steer-js/src/canvas.rs`:
  - `STEER_CANVAS_ENABLE_FUSED_FILL_COMBINED_DROP_SHADOW`
  - `STEER_CANVAS_ENABLE_FUSED_STROKE_COMBINED_DROP_SHADOW`
  - `STEER_CANVAS_ENABLE_FUSED_FILL_SHADOW_FILTER_LAYER`
  - `STEER_CANVAS_ENABLE_FUSED_STROKE_SHADOW_FILTER_LAYER`
- These were measured sequentially against the split isolates only. Because no split isolate improved, I did not rerun the primary oracle.

Measurements:

- `STEER_CANVAS_ENABLE_FUSED_FILL_COMBINED_DROP_SHADOW=1`
  - `primitive-bezier-stroke --iteration=5 --fill-only`
  - unchanged at `23155`
- `STEER_CANVAS_ENABLE_FUSED_STROKE_COMBINED_DROP_SHADOW=1`
  - `primitive-bezier-stroke --iteration=5 --stroke-only`
  - unchanged at `18356`
- `STEER_CANVAS_ENABLE_FUSED_FILL_SHADOW_FILTER_LAYER=1`
  - `primitive-bezier-stroke --iteration=5 --fill-only`
  - unchanged at `23155`
- `STEER_CANVAS_ENABLE_FUSED_STROKE_SHADOW_FILTER_LAYER=1`
  - `primitive-bezier-stroke --iteration=5 --stroke-only`
  - unchanged at `18356`

What this pass establishes:

- The remaining split misses are not fixed by the closest Rust-side approximations to Blink’s looper semantics:
  - single-draw `drop_shadow` combined paint
  - per-half `saveLayer(imageFilter=drop_shadow)` followed by one foreground draw
- That means the remaining divergence is below the current Rust call-pattern layer for both halves
- The next concrete vendor functions are:
  - fill shadow: `src/core/SkBlurMaskFilterImpl.cpp::filterMask()` at lines `136-140`, which forwards into `SkBlurMask::BoxBlur()`
  - stroke shadow: `src/core/SkImageFilter.cpp::filterImage()` at lines `231-257`, executing the drop-shadow graph built in `src/effects/imagefilters/SkDropShadowImageFilter.cpp::make_drop_shadow_graph()` at lines `35-65`, with blur evaluation in `src/effects/imagefilters/SkBlurImageFilter.cpp::onFilterImage()` at lines `155-185`

Current kept state after this pass:

- no default-path behavior change
- no primary rerun because neither split isolate improved
- no guardrail reruns in this pass because the default path stayed unchanged

## 2026-04-18 Intermediate Buffer Localization Pass

This pass did Track 1 for real on the remaining split halves. I added env-gated vendor dumps on the
live GPU paths and used headed pinned Chrome 147 via `tools/detector/oracle-chrome.mts` to build
Chrome-side intermediate-equivalent A8 references from the exact task-2 bezier `iteration=5`
spec.

Important correction from the start of this pass:

- the live fill-only shadow path is **not** the CPU
  `src/core/SkBlurMaskFilterImpl.cpp::filterMask()` path on this seed
- the actual live fill shadow path is
  [GrBlurUtils.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrBlurUtils.cpp:1504)
  `filter_mask()` on the Ganesh GPU route

Chrome-side reference method used in this pass:

- launched the pinned headed Chrome 147 oracle through CDP
- `xcrun xctrace` / Metal frame capture was not available on this host, so I could not dump
  Chrome’s internal Skia buffers directly
- instead I synthesized Chrome intermediate-equivalent A8 masks in-page from the same draw spec:
  - input masks: source-only render of the same geometry
  - blur outputs: source-only A8 + normal shadowed render, then solve the source-over alpha
    equation to recover the blurred alpha where the source is not fully opaque
- when I refer to “Chrome input/output” below, that is this headed-Chrome reconstruction unless
  explicitly marked as Steer vendor dump output

### Target A — fill shadow mask-filter path

Steer-side live path:

- [GrBlurUtils.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrBlurUtils.cpp:1504)
  `filter_mask()`
- live logs on the hot isolate:
  - `can-filter-mask bounds=158x250 sigma=21.500000 preferCpu=0 forceGpu=0 clip=[0,0,300,300] mask=[-21,-31,265,347]`
  - `filter-mask sigma=21.500000 blurStyle=0 maskRect=[-21,-31,265,347] srcDims=512x512`
  - then downsampled `GaussianBlur()` to `67x84` with the usual two-pass sigma `~3.98`

Steer dumps:

- input: `/tmp/steer-fill-mask-iter5-input.pam`
  - dims `286x378`
  - bbox `x=98..221`, `y=64..313`
  - nonzero pixels `12676`, alpha sum `3179784`
- output: `/tmp/steer-fill-mask-iter5-output.pam`
  - dims `286x378`
  - bbox `x=38..269`, `y=22..361`
  - nonzero pixels `53943`, alpha sum `3177165`

Chrome comparison:

- Chrome input mask, rendered in the same `286x378` local frame with translation `(21,31)`,
  matched the Steer input dump **byte-for-byte**
  - diff count `0`
  - exact input rasterization match
- Chrome recovered blur output vs Steer output:
  - all pixels: `26733` differing A8 bytes, sum `1093686`, max delta `226`
  - but that overcounts the fully-occluded interior where the blur is hidden behind opaque source
- restricting the compare to the zero-source fringe (`srcAlpha == 0`) gives the useful result:
  - `14206` differing A8 pixels
  - absolute delta sum `14671`
  - max delta `2`
  - first divergence at internal `(128,17)`, which maps back to canvas `(107,-14)`
  - there Chrome has `alpha=1`, Steer has `alpha=0`
- sign breakdown on that zero-source fringe:
  - Steer under Chrome by `1` on `6543` pixels
  - Steer under Chrome by `2` on `22` pixels
  - Steer over Chrome by `1` on `7198` pixels
  - Steer over Chrome by `2` on `443` pixels
  - no zero-source pixel differed by more than `2`

What Track 1 establishes for the fill half:

- the fill shadow divergence starts **after** rasterization
- the path input A8 is exact
- the miss is in the GPU blur stage itself, on the low-alpha fringe, not in path rasterization
- the next patch site is the blur stack rooted at:
  - [GrBlurUtils.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrBlurUtils.cpp:1504)
    `filter_mask()`
  - [SkImageFilterTypes.cpp](native/steer-render/vendor/skia-bindings/skia/src/core/SkImageFilterTypes.cpp:2109)
    `FilterResult::Builder::blur()`
  - [GrBlurUtils.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrBlurUtils.cpp:2123)
    `convolve_gaussian_2d()`

Concrete next patch proposal for Target A:

- compare / force the same low-res blur specialization Chrome uses for the A8 mask-filter path at
  the point `filter_mask()` calls `GaussianBlur()` with `sigma=21.5`, `tileMode=kClamp`,
  `srcDims=512x512`, and `maskRect=[-21,-31,265,347]`
- the verification coordinate to watch first is the zero-source fringe row at canvas `y=-14`
  (internal `y=17`), starting around canvas `x=107`

### Target B — stroke shadow image-filter path

Steer-side live path:

- [SkBlurImageFilter.cpp](native/steer-render/vendor/skia-bindings/skia/src/effects/imagefilters/SkBlurImageFilter.cpp:258)
  `SkBlurImageFilter::onFilterImage()`
- child blur input dump:
  - `/tmp/steer-stroke-blur-iter5-input.pam`
  - meta `origin=[1,1] layerBounds=[1,1,169,261] subset=[1,1,169,261]`
  - dims `168x260`
  - bbox `x=38..162`, `y=4..255`
  - nonzero pixels `623`, alpha sum `79891`
- blur output dump:
  - `/tmp/steer-stroke-blur-iter5-output.pam`
  - meta `origin=[-38,-28] layerBounds=[-38,-28,236,274] subset=[1,1,275,303]`
  - dims `274x302`
  - bbox `x=37..229`, `y=3..301`
  - nonzero pixels `29410`, alpha sum `76004`

Chrome comparison on the stroke input:

- a direct `300x300` Chrome source-only stroke render had bbox `x=76..201`, `y=32..283`
- the best Steer/Chrome input alignment is a crop origin of `(38,28)` from that `300x300` source
  render
- rendering Chrome directly in the matched `168x260` local frame confirmed the same result
- against Steer’s dumped `168x260` input A8:
  - `615` differing pixels
  - absolute delta sum `15838`
  - max delta `79`
  - first mismatch at internal `(82,4)` / canvas `(120,32)`
  - there Chrome has `64`, Steer has `80`
- the hot mismatches cluster right around the bezier end point `(121,33)`:
  - examples:
    - canvas `(120,33)`: Chrome `255`, Steer `207`
    - canvas `(118,35)`: Chrome `0`, Steer `33`
    - canvas `(119,35)`: Chrome `255`, Steer `201`
    - canvas `(120,35)`: Chrome `0`, Steer `50`

This is the key localization for Target B:

- the stroke shadow divergence starts **before** blur
- the shadow-source rasterization already disagrees with Chrome on the input A8 mask
- because stroke-only without shadow is still exact, this is shadow-specific rasterization/setup,
  not a generic stroke bug

Secondary stroke output comparison:

- a Chrome recovered blur output rendered in the local `274x302` image frame (no extra
  translation) compared to Steer’s dumped blur output at:
  - `4557` differing A8 pixels
  - absolute delta sum `31663`
  - max delta `253`
  - first mismatch `(113,2)`: Chrome `1`, Steer `0`
- this is secondary evidence only; the decisive split is the already-divergent input mask above

### Negative lower-level probe — filtered-layer padding

I tested whether the stroke source miss was just the 1px save-layer padding used for filtered
layers.

Implementation:

- added env-gated vendor probe
  - `STEER_CANVAS_DISABLE_FILTER_LAYER_PADDING=1`
  - in
    [SkCanvas.cpp](native/steer-render/vendor/skia-bindings/skia/src/core/SkCanvas.cpp:952)
    `internalSaveLayer()`

What changed internally:

- stroke input meta moved from
  - `origin=[1,1] layerBounds=[1,1,169,261] subset=[1,1,169,261]`
  - to `origin=[0,0] layerBounds=[0,0,168,260] subset=[0,0,168,260]`
- but the source A8 mismatch did **not** go away:
  - input diff `615 -> 617`

Behavioral matrix for the padding-off experiment:

- fill-only + shadow: `23155 -> 23155`
- stroke-only + shadow: `18356 -> 18158`
- full bezier scene: `30171 -> 30171`
- `primitive-shadow-blur --iteration=5`: `2441 -> 2441`
- primary replay hash:
  - baseline Steer: `3f9ac5326326ee993ce1b3e77ce2c80af15d0b0736234420fedff6f962f05914`
  - padding-off Steer: `3f9ac5326326ee993ce1b3e77ce2c80af15d0b0736234420fedff6f962f05914`
  - Chrome stayed `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

Conclusion:

- filtered-layer padding is **not** the stroke root cause
- the tiny `18356 -> 18158` stroke-only improvement is not enough to matter and does not move the
  primary hash
- this env gate is diagnostic only and is not a keep candidate

### Renderer-branch localization for the stroke source draw

To answer why the shadow-source stroke rasterization differs even though plain stroke is exact, I
added an env-gated path-renderer log in
[GrDrawingManager.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrDrawingManager.cpp:1025)
and compared the exact no-shadow stroke against the shadowed stroke.

Results:

- shadowed stroke path (`--stroke-only`) logged:
  - `renderer=AAHairline drawType=0 aaType=1 simpleFill=0 hairline=0 strokeStyle=2 strokeWidth=1.000000 convex=0 clip=[1,1,169,261] bounds=[43,33,201,283]`
  - then a second `AAHairline` draw with clip `[0,0,300,300]`
- exact no-shadow stroke (`--stroke-only --disable-shadow`) produced **no**
  `getPathRenderer()` log line at all

This matters because the only earlier renderer-selection branch in
[SurfaceDrawContext.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/SurfaceDrawContext.cpp:1784)
before `getPathRenderer()` is the stroke tessellation fast-path at lines `1819-1824`.

Concrete conclusion for the stroke half:

- the exact no-shadow stroke is not taking the same renderer branch as the shadow-source stroke
- the shadow-source stroke is falling through to `AAHairline`
- the next real patch site for Target B is the branch logic in
  [SurfaceDrawContext.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/SurfaceDrawContext.cpp:1819)
  `drawShapeUsingPathRenderer()`, or the state that makes the shadow-source draw ineligible for the
  exact no-shadow branch

Current best next patch proposals after this pass:

- Target A fill shadow:
  - patch the blur stage, not rasterization
  - start in `GrBlurUtils::filter_mask()` / `FilterResult::Builder::blur()`
  - verify against the exact zero-source fringe row at canvas `y=-14`
- Target B stroke shadow:
  - patch the shadow-source rasterization branch, not the blur
  - make the image-filter child stroke draw hit the same tessellation/direct route as the exact
    no-shadow stroke, or match the AA/clip inputs that decide that branch
  - verify first around canvas `(120,32)` through `(121,40)` near the bezier endpoint

## 2026-04-18 Implementation Follow-up

Stable kept baseline at the start and end of this follow-up:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `primitive-bezier-stroke.mts --iteration=5 --backend=native --fill-only`: `20882`
- `primitive-bezier-stroke.mts --iteration=5 --backend=native --stroke-only`: `18305`
- `primitive-bezier-stroke.mts --iteration=5 --backend=native`: `28093`
- `primitive-shadow-blur.mts --iteration=5 --backend=native`: `2441`

Build note:

- `cargo build --manifest-path native/Cargo.toml` still fails in unrelated `steer-cli` N-API
  linkage on this host
- `cargo build --manifest-path native/Cargo.toml -p steer-render` succeeds and was used for all
  renderer measurements in this follow-up

Important routing correction from this follow-up:

- the fused full-scene hot bezier path is not currently reproducing the old standalone
  `AAHairline` behavior
- with:
  - `STEER_CANVAS_TRACE_STROKE_FILL_PATH=1`
  - `STEER_LOG_STROKE_RENDER_DECISIONS=1`
  - `primitive-bezier-stroke.mts --iteration=5 --backend=native`
- the fused `stroke_fill_path` traced:
  - `strokeShadowPaint=true`
  - `fillShadowPaint=true`
  - `sampleCount=4`
- and the vendor renderer log showed two stroke draws both taking:
  - `renderer=Tessellation`
  - `aaType=2`
  - `numSamples=4`
- implication:
  - the older `AAHairline` localization still describes the standalone shadowed `stroke_path`
    isolate (`18305`)
  - it does **not** describe the current fused full-scene default path (`28093`)

Experiments attempted and reverted:

1. Standalone stroke snapshot foreground reroute

- patch:
  - in `native/steer-js/src/canvas.rs`, the `stroke_shadow_snapshot` branch drew the vector stroke
    as the foreground instead of replaying the resolved snapshot image
- rationale:
  - preserve the already-exact no-shadow stroke geometry while keeping the shadow on the offscreen
    snapshot
- measurement:
  - previous best env route:
    - `STEER_CANVAS_ENABLE_STROKE_PATH_SHADOW_SNAPSHOT=1`
    - `STEER_CANVAS_PREFER_GPU_LAYER_SNAPSHOT=1`
    - `STEER_CANVAS_SHADOW_SNAPSHOT_DIRECT_IMAGE_FILTER=1`
  - standalone stroke-only regressed:
    - `11361 -> 12319`
- conclusion:
  - the exact no-shadow standalone stroke already depends on the resolved snapshot/composite path;
    replacing that foreground with a live vector redraw made the shadow route worse
  - reverted

2. Shadowed single-rect fill AA probe

- temporary env:
  - `STEER_CANVAS_ENABLE_AA_SHADOWED_RECT_FILL_PATH=1`
- change:
  - let the shadow source rect paint skip `build_skia_fill_rect_paint()` and use the generic paint
    constructor instead
- measurement:
  - `primitive-shadow-blur.mts --iteration=5 --backend=native`: `2441 -> 2441`
- conclusion:
  - the remaining rect-shadow fringe is not controlled by the Rust-side rect paint AA flag
  - reverted

3. Shadowed single-rect fill snapshot route

- temporary envs:
  - `STEER_CANVAS_ENABLE_FILL_RECT_SHADOW_SNAPSHOT=1`
  - `STEER_CANVAS_PREFER_GPU_LAYER_SNAPSHOT=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_DIRECT_IMAGE_FILTER=1`
- change:
  - snapshot the rect source first, then apply `draw_shadow_filter_snapshot()` to that image and
    draw the rect foreground normally
- measurement:
  - `primitive-shadow-blur.mts --iteration=5 --backend=native`: `2441 -> 49004`
- conclusion:
  - this structural rect snapshot route is not Chrome-like for the hot rect oracle
  - reverted

Takeaways after the reverted probes:

- the only kept default-path improvement remains the earlier `GrBlurUtils.cpp` exact-size +
  1px-padded GPU mask surface change
- the fused full-scene bezier default is now better understood:
  - stroke shadow in the fused scene is already on a tessellated 4x MSAA path
  - the dominant remaining live miss is still the low-alpha blur/composite fringe
- the standalone stroke target is still materially helped by the source-snapshot route, but only
  the original snapshot-as-foreground version:
  - baseline stroke-only: `18305`
  - best existing env route remains `11361`

## 2026-04-19 Continuation

No new default-path keep landed in this continuation. The live default baseline remains:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`: `20882`
- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`: `11361`
- `primitive-bezier-stroke --iteration=5 --backend=native`: `28093`
- `primitive-shadow-blur --iteration=5 --backend=native`: `2441`

Build note remained the same:

- `cargo build --manifest-path native/Cargo.toml -p steer-render` succeeds and was used for all
  probes below
- `cargo build --manifest-path native/Cargo.toml` still fails in unrelated `steer-cli` N-API
  linkage on this host

Chrome-mimic Ganesh context option probe:

- patched `native/steer-js/src/canvas.rs` to pass
  `ContextOptions { reduce_ops_task_splitting = Enable::No }` into both Metal Ganesh context
  constructors, matching Chromium GPU init
- result: complete no-op
  - fill-only: `20882 -> 20882`
  - rect shadow: `2441 -> 2441`
  - stroke-only: `11361 -> 11361`
  - full bezier: `28093 -> 28093`
- reverted

Additional blur / filter env probes that were flat:

- fill mask-filter / rect-shadow side:
  - `STEER_CANVAS_USE_PADDED_FILTER_MASK_OUTPUT=1`
  - `STEER_CANVAS_USE_DECAL_FILTER_MASK_BLUR=1`
  - `STEER_CANVAS_USE_PADDED_BLUR_UPSCALE=1`
  - `STEER_CANVAS_FORCE_STRICT_SHADER_BLUR=1`
  - `STEER_CANVAS_FORCE_GPU_MASK_BLUR=1`
  - `STEER_CANVAS_FORCE_RGBA_FILTER_MASK_BLUR=1`
  - all left fill-only at `20882`
- stroke image-filter side:
  - `STEER_CANVAS_USE_EXACT_GANESH_FILTER_DEVICE=1`
  - `STEER_CANVAS_DISABLE_FILTERRESULT_BLUR_SAMPLE_OUTSET=1`
  - `STEER_CANVAS_DISABLE_FILTERRESULT_BLUR_PIXEL_OUTSET=1`
  - `STEER_CANVAS_DOUBLE_INSET_FILTERRESULT_BLUR=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_ALPHA8_IMAGE=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_SHADER_SOURCE_FILTER=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_SHADER_SOURCE_FILTER=1 STEER_CANVAS_SHADOW_FILTER_PREZERO_RGB=1`
  - `STEER_CANVAS_SHADOW_FILTER_CHAIN=1`
  - `STEER_CANVAS_FORCE_CPU_SHADOW_BLUR=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_FORCE_LAYER_FILTER=1 STEER_CANVAS_SHADOW_SNAPSHOT_SOURCE_BOUNDS=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_FORCE_LAYER_FILTER=1 STEER_CANVAS_SHADOW_SNAPSHOT_FILTER_BOUNDS=1`
  - all left stroke-only at `11361`

Regressions from this continuation:

- `STEER_CANVAS_SHADOW_SNAPSHOT_DIRECT_DRAW=1`
  - stroke-only: `11361 -> 23260`
- `STEER_CANVAS_SHADOW_SNAPSHOT_SHIFT_NEG1=1`
  - stroke-only: `11361 -> 15249`
- `STEER_CANVAS_ENABLE_FILL_PATH_SHADOW_SNAPSHOT=1 STEER_CANVAS_SHADOW_SNAPSHOT_FORCE_LAYER_FILTER=1 STEER_CANVAS_SHADOW_SNAPSHOT_SOURCE_BOUNDS=1`
  - fill-only: `20882 -> 55118`

Important re-localization for the current best standalone stroke route:

- the earlier `AAHairline` input-mask diagnosis does **not** describe the live `11361` snapshot
  route anymore
- using the existing `/tmp/steer-stroke-best-*.pam` dump and the earlier Chrome reference PAMs:
  - Steer source snapshot input is `300x392`
  - Chrome source input reference is `300x300`
  - cropping Steer at offset `(28,38)` matches Chrome input **byte-for-byte**
- this means the current best standalone stroke route no longer has a source-rasterization miss
  after alignment; the remaining error is downstream of the snapshot input

Current best standalone stroke output A8 comparison:

- comparing `/tmp/steer-stroke-best-output.pam` against
  `/tmp/chrome-stroke-mask-iter5-output-300.pam`
- best alignment is Steer crop offset `(1,1)`
- at that alignment:
  - `1544` differing A8 pixels
  - absolute delta sum `2393`
  - max delta `5`
  - first mismatch at `(113,2)`, Chrome `1`, Steer `0`
- interpretation:
  - the live standalone stroke miss is now blur/composite/output-frame dominated
  - simple translation is not the fix, because forcing the replay by `(-1,-1)` regressed the real
    RGBA oracle to `15249`

Current practical read after this continuation:

- fill remains the dominant live miss and is still blur-stage only
- standalone stroke has been narrowed further than before:
  - the current best route's input mask already matches after alignment
  - the remaining error is in the shadow snapshot blur/composite stage, not the source draw
- no default-path change improved the primary oracle in this continuation, so nothing new was kept

## 2026-04-19 Continuation 2

Default-path baseline remained unchanged throughout this continuation:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`: `20882`
- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`: `11361`
- `primitive-bezier-stroke --iteration=5 --backend=native`: `28093`
- `primitive-shadow-blur --iteration=5 --backend=native`: `2441`

Build status:

- clean `cargo clean -p skia-bindings && cargo build --manifest-path native/Cargo.toml -p steer-render`
  succeeded after the vendor env-gate additions below

Stroke-side structural probes:

- `STEER_CANVAS_ENABLE_DEVICE_SPACE_STROKE_PATH_GROUP=1 STEER_CANVAS_PADDED_DEVICE_SPACE_GROUP=1`
  - stroke-only: `11361 -> 30395`
  - rejected
- `STEER_CANVAS_SHADOW_SNAPSHOT_SHIFT=1,1`
  - stroke-only: `11361 -> 15285`
  - rejected
- `STEER_CANVAS_SHADOW_SNAPSHOT_CPU_IMAGE_BLUR=1`
  - stroke-only: `11361 -> 11818`
  - rejected

Shader-blur max-sigma sweep:

- added env-gated vendor probe `STEER_CANVAS_SHADER_BLUR_MAX_SIGMA` in
  `src/core/SkBlurEngine.{h,cpp}` with safe clamp `[4, 9]`
- all tested values regressed the live stroke isolate:
  - `5`: `30122`
  - `6`: `19081`
  - `7`: `17234`
  - `8`: `18163`
  - `9`: `16390`
- conclusion: relaxing the shader blur downsample cap is the wrong direction for the live route

Filter-backend probes in `Device::createImageFilteringBackend()`:

- `STEER_CANVAS_FILTER_BACKEND_RGBA_F16=1`
  - stroke-only: `11361 -> 26231`
  - rejected
- `STEER_CANVAS_FILTER_BACKEND_DYNAMIC_MSAA=1`
  - stroke-only: `11361 -> 11452`
  - regressed
- no-op backend-prop probes on stroke-only:
  - `STEER_CANVAS_FILTER_BACKEND_PRESERVE_TRANSPARENT_DRAWS=1`
  - `STEER_CANVAS_FILTER_BACKEND_CLEAR_PROPS=1`
  - `STEER_CANVAS_FILTER_BACKEND_UNKNOWN_PIXEL_GEOMETRY=1`
  - all stayed `11361`

Metal/runtime-blur probes:

- `STEER_CANVAS_FORCE_RUNTIME_BLUR_SAFE_MATH=1`
  - stroke-only: `11361 -> 11361`
  - fill-only: `20882 -> 20882`
  - no-op

Ganesh blur routing probes:

- `STEER_CANVAS_FORCE_BLUR_HW_TILE=0`
  - stroke-only: `11361`
  - fill-only: `20882`
- `STEER_CANVAS_FORCE_BLUR_HW_TILE=1`
  - stroke-only: `11361`
  - fill-only: `20882`
- conclusion: hardware-tiling override does not move either remaining half

Builder/downsample probes:

- added env-gated rescale probes:
  - `STEER_CANVAS_BLUR_RESCALE_LINEAR_GAMMA`
  - `STEER_CANVAS_BLUR_RESCALE_MODE=linear|repeated-cubic`
  - `STEER_CANVAS_FILTERRESULT_RESCALE_ABOUT_ORIGIN`
- no-op on stroke-only:
  - linear gamma
  - linear mode
  - repeated cubic
  - linear gamma + linear mode
  - linear gamma + repeated cubic
  - rescale about origin
  - all stayed `11361`
- same full no-op set on fill-only:
  - all stayed `20882`
- practical conclusion:
  - the live stroke snapshot path is not taking the `GrBlurUtils.cpp` downsample branch I patched
  - these builder/downsample metadata knobs did not move the live fill mask-filter replay either

Fill-side path re-check:

- reran the live fill-only trace with fresh logs
- current fill default is still on the mask-filter route:
  - `/tmp/steer-gpu-device.log` logged
    `drawPath maskFilter bounds=[43.000,33.000,201.000,283.000] style=0 aa=1 samples=1`
- current fill input mask still matches Chrome exactly:
  - `/tmp/steer-fill-mask-current-input.pam` vs `/tmp/chrome-fill-mask-iter5-input.pam`
  - diff count `0`
- the previously localized zero-source fringe miss remains the useful comparison:
  - first useful divergence remains at canvas `(107,-14)` from the earlier recovered-output compare
- raw full-output PAM compares are still much larger and not the useful metric:
  - Steer output vs Chrome output: `26182` differing A8 bytes, sum `2085436`
  - Steer output vs Chrome recovered output: `26028` differing A8 bytes, sum `1092136`

Fill-side structural probe:

- `STEER_CANVAS_ENABLE_FILL_PATH_SHADOW_SNAPSHOT=1`
  - fill-only: `20882 -> 55118`
  - rejected

Current read after this continuation:

- no new default-path keep landed
- stroke remains best on the existing `11361` snapshot route; every new blur/backend probe above
  was flat or worse
- fill remains on the live mask-filter route with exact input rasterization and a blur-stage
  zero-source fringe miss; none of the new builder/backend probes moved it

## 2026-04-19 Continuation 3

I turned the promising alpha-mask blur rescale idea into a real scoped experiment instead of a
global source edit.

Code changes for the experiment:

- added a thread-local bridge in `vendor/skia-bindings/src/gpu.cpp`
  - `C_SteerGetPreferAlphaMaskBlurRescaleCeil()`
  - `C_SteerSetPreferAlphaMaskBlurRescaleCeil(bool)`
- taught `GrBlurUtils.cpp` to honor that thread-local for alpha-mask clamp blurs
- wrapped geometry shadow draws in `canvas.rs` so mask-filter geometry shadows could opt into that
  blur policy without changing text shadow draws

First important result, after a clean `skia-bindings` rebuild:

- `canvas-2d-match.mts`: still `10/10 EXACT`
- fill-only hot isolate:
  - `20882 -> 18741`
- stroke-only:
  - stayed `11361`
- full bezier:
  - `28093 -> 26617`
- replay-prefix iteration `5`:
  - `59615 -> 57761`
- replay-prefix iteration `6` (`emojiText`):
  - `81695 -> 82695`
- replay-prefix iteration `7` full fixed-seed scene:
  - `92299 -> 92923`

That means the blur rescale idea is real, but still not the exact Chrome behavior:

- it improves the path-heavy prefix
- it still loses on the actual full replay once later text/emoji overlays are added

I checked whether that suffix regression was coming from a text-path leak. It was not:

- standalone `primitive-fallback-font --iteration=6 --backend=native`
  - scoped-on: `7012`
  - scoped-off: `7012`

So the later replay regression comes from changed earlier path pixels interacting with later
overlays, not from the text shadow path itself changing.

I also did a more exact spatial compare between the prefix images:

- under the exact standalone emoji mask, the prefix-`5` on/off variants differ only slightly
  - `on_better=79`
  - `off_better=93`
  - `equal=5707`
- this is another sign that the scoped blur rescale change is a background/path blur tradeoff, not
  a direct text-shadow leak

Important build-system correction from this continuation:

- vendored Skia C++ edits were **not** reliably making it into the live binary on a plain
  incremental `cargo build -p steer-render`
- I only noticed this after the new `GrBlurUtils.cpp` log format did not appear at runtime
- for any vendor C++ measurement in this lane, the reliable workflow is still:
  - `cargo clean -p skia-bindings && cargo build --manifest-path native/Cargo.toml -p steer-render`

After correcting that, I added another env-gated diagnostic:

- `STEER_CANVAS_BLUR_RESCALE_CEIL_MIN_SIGMA`
  - minimum `inputSigma` required before the thread-local alpha-mask ceil path is allowed

Clean-build threshold probes:

- `STEER_CANVAS_ENABLE_ALPHA_MASK_BLUR_RESCALE_CEIL_SCOPE=1`
  - same as the scoped experiment above (`18741 / 26617 / 57761 / 92923`)
- `... MIN_SIGMA=100`
  - fill-only reverted to baseline `20882`
  - `/tmp/steer-gpu-blur.log` confirmed:
    - `roundUp=0`
    - `preferRoundUp=0`
    - `minSigma=100.000000`
- `... MIN_SIGMA=10`
  - replay-prefix iteration `4`: `38166` (same as scoped-off baseline)
  - replay-prefix iteration `5`: `65523` (worse than both scoped-on `57761` and scoped-off
    `59615`)
- `... MIN_SIGMA=7`
  - replay-prefix iteration `4`: `39217` (worse than both)

Current read after this continuation:

- the alpha-mask blur ceil path is useful as a localization tool, not a final fix
- it proves the fill miss is sensitive to downsample/support selection in `GrBlurUtils.cpp`
- but neither:
  - fully scoped-on (`92923` full replay), nor
  - thresholded variants (`65523` at prefix-`5`, `39217` at prefix-`4`)
  are safe default-path wins

Because of that, I reverted the scoped thread-local blur policy back behind an explicit env gate in
`canvas.rs`:

- `STEER_CANVAS_ENABLE_ALPHA_MASK_BLUR_RESCALE_CEIL_SCOPE=1`

Default branch reverified after rebuild:

- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`: `20882`
- replay-prefix iteration `7` full fixed-seed scene: `92299`

No default-path keep landed from this continuation. The branch is back on the previous safe
baseline, with new env-gated diagnostics retained for future passes.

## 2026-04-19 Continuation 4

This continuation finally turned the strongest env-only wins into real default-path keeps, but I
only did it after replacing the misleading hash-only read with a worker-level pixel diff harness.

New diagnostic harness:

- added `tools/detector/replay-dd-worker-canvas.mts`
- same real DD worker source, but instrumented to emit the actual worker canvas after each of the
  eight `getImageData()` checkpoints
- this matters because raw `replay-dd-worker.mts` hash inequality is binary, not directional; two
  different non-target hashes do **not** tell us which branch is closer to Chrome

Worker-canvas baseline on the live pre-keep branch:

- checkpoint diffs, Steer vs real Chrome 147:
  - iter `0`: `20094`
  - iter `1`: `29734`
  - iter `2`: `35720`
  - iter `3`: `36366`
  - iter `4`: `37108`
  - iter `5`: `56463`
  - iter `6`: `80969`
  - iter `7`: `93177`
- first mismatch on the early geometric checkpoints was the old zero-source fringe:
  - iter `0..5`: canvas `(34,0)`, Chrome `(0,255,255,1)`, Steer `(0,0,0,1)` or `(0,0,0,0)`
- raw worker hash on that branch:
  - Steer `4a8935340638e65cea1a5029ad3e3822a0ed7765ba5588709edb2c32c88622b3`
  - Chrome `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

Using the new worker-canvas harness, I re-ran the strongest env routes:

- fill scoped make-with-filter only:
  - iter `7`: `93177 -> 71425`
- fill scoped make-with-filter + stroke snapshot combo:
  - iter `7`: `93177 -> 68382`
  - same improvement pattern held on every checkpoint:
    - iter `0`: `20094 -> 13378`
    - iter `1`: `29734 -> 23496`
    - iter `2`: `35720 -> 30030`
    - iter `3`: `36366 -> 30665`
    - iter `4`: `37108 -> 31858`
    - iter `5`: `56463 -> 42524`
    - iter `6`: `80969 -> 54241`
    - iter `7`: `93177 -> 68382`

That resolved the earlier contradiction:

- the env routes were genuinely improving the real worker canvas
- the previous “worse” conclusion came from treating raw hash inequality as a directional metric

Default-path keeps from this continuation:

1. Fill shadows:
   - promoted the scoped `filter_mask()->MakeWithFilter` route into the default path for shadowed
     fill geometry in `canvas.rs`
   - generic path fills and fused `stroke_fill_path` fills now enter the make-with-filter blur lane
     by default
2. Stroke shadows in fused path rendering:
   - promoted stroke shadow mask-image snapshots to default
   - tight stroke snapshot bounds are now default
   - stroke shadow snapshots now prefer the alpha8 blur-only make-with-filter lane by default
3. Standalone `stroke_path`:
   - the stroke shadow snapshot branch now also prefers the alpha8 blur-only make-with-filter lane
     by default

Current default branch after those keeps:

- `cargo build --manifest-path native/Cargo.toml -p steer-render`: green
- `canvas-2d-match.mts`: `10/10 EXACT`
- `npm test`: `128/128`
- hot isolates:
  - `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`:
    - `11361 -> 3397`
  - `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`:
    - `17868 -> 5445`
  - `primitive-bezier-stroke --iteration=5 --backend=native`:
    - `25501 -> 10878`
  - `primitive-shadow-blur --iteration=5 --backend=native`:
    - stayed `2441`
- worker replay:
  - `replay-dd-worker.mts --oracle=real-chrome-147`
  - Steer hash now `de8edbc07df7e0d7541567fa1fd264b0eca5edb138338e98a0e8c6926f97e0fb`
  - Chrome target unchanged `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

What I tried after landing the keeps:

- `STEER_CANVAS_SHADOW_SNAPSHOT_MAKE_WITH_FILTER_CLIP_OUTSET=1`
  - stroke-only stayed `3397`
  - no-op
- promoted `outSubset.left/top` directly into filtered-image destination placement
  - stroke-only regressed `3397 -> 8408`
  - reverted
- `STEER_CANVAS_SHADOW_SNAPSHOT_ALPHA8_CLAMP=1`
  - stroke-only stayed `3397`
  - no-op
- `STEER_CANVAS_SHADOW_SNAPSHOT_FILTERED_IMAGE_LOGICAL_SUBSET=1`
  - stroke-only regressed `3397 -> 99062`
  - kept only as an env-gated diagnostic, not a default change
- extended the fill make-with-filter scope into the rect/oval fast paths
  - `primitive-shadow-blur --iteration=5 --backend=native`: still `2441`
  - `fill-only`: still `5445`
  - practical read: the rect-shadow reference is not blocked on the same fast-path hole I expected

Current practical read after this continuation:

- the branch is on a much stronger default baseline now
- the real worker canvas is materially closer to Chrome than before this pass
- the remaining work is now concentrated in two precise places:
  - fill: `GrBlurUtils.cpp` filter-mask make-with-filter routing / presentation
  - stroke: `draw_shadow_filter_snapshot()` blur/composite framing on the alpha8 snapshot lane

## 2026-04-19 Continuation 5

No new default-path keep landed in this continuation. The live default baseline is still:

- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`: `3397`
- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`: `5445`
- `primitive-bezier-stroke --iteration=5 --backend=native`: `10878`
- `primitive-shadow-blur --iteration=5 --backend=native`: `2441`

What I re-localized on the current kept branch:

- current stroke snapshot route, fresh dumps:
  - source meta:
    - `alpha8-blur-only source=168x260 origin=(38, 28) clip=[-66,-66,234,326] subset=[1,1,301,393] offset=[-66,-66] filtered=512x512`
  - builder blur trace:
    - `sigma=(21.5,21.5)`
    - `tileMode=3` entering the builder rescale
    - `lowResImage=32x50`
    - `pixelOutsetApplied=1`
    - runtime blur path: shader `two-pass`
- current fill mask-filter route, fresh dumps:
  - output meta:
    - `input subset=[1,1,287,379] deviceBounds=[-21,-31,265,347]`
    - `output subset=[1,1,287,379] offset=[1,1] target=[1,1,287,379] filteredImage=512x512 output=286x378`
  - builder blur trace:
    - `sigma=(21.5,21.5)`
    - `tileMode=0`
    - `lowResImage=56x74`
    - `pixelOutsetApplied=0`
    - runtime blur path: shader `two-pass`

Important new residual split from direct RGBA compares:

- current fill-only full-scene diff is not alpha-only anymore:
  - `sameAlphaRgbDiff=1416`
  - `alphaOnlyDiff=0`
  - `bothDiff=1171`
  - first same-alpha RGB-only mismatch:
    - canvas `(161,76)`
    - Chrome `(127,153,0,30)`
    - Steer `(128,153,0,30)`
  - first alpha+RGB mismatch is still the hot fringe:
    - canvas `(186,46)`
    - Chrome `(255,255,0,1)`
    - Steer `(0,0,0,0)`
- current stroke-only full-scene diff breakdown:
  - `sameAlphaRgbDiff=173`
  - `alphaOnlyDiff=84`
  - `bothDiff=989`
  - first same-alpha RGB-only mismatch:
    - canvas `(119,34)`
    - Chrome `(2,2,0,129)`
    - Steer `(0,0,0,129)`

That changes the practical read for Target A:

- the current fill miss is no longer just “A8 blur output too weak”
- the final `5445` isolate still contains a meaningful low-alpha color/premul tail on top of the
  zero-source fringe miss
- the direct `MakeWithFilter` surface presentation step is **not** the source of that tail on the
  current branch:
  - I added an env-gated subset-image presentation path in `GrBlurUtils.cpp`
  - `STEER_CANVAS_FILTER_MASK_MAKE_WITH_FILTER_SUBSET_IMAGE=1`
  - result:
    - fill-only stayed `5445`
    - `primitive-shadow-blur --iteration=5` stayed `2441`
  - the dumped fill output A8 was byte-identical to the default-path output

What I tried and ruled out in this continuation:

- fill-side presentation probe:
  - `STEER_CANVAS_FILTER_MASK_MAKE_WITH_FILTER_SUBSET_IMAGE=1`
  - no-op on fill and rect shadow
- builder blur “final inset” probe:
  - `STEER_CANVAS_DISABLE_FILTERRESULT_BLUR_FINAL_INSET=1`
  - no-op on fill, stroke, and rect shadow
- builder overscaling probe:
  - `STEER_CANVAS_DISABLE_FILTERRESULT_BLUR_OVERSCALING=1`
  - no-op on fill-only
- alpha-mask ceil off-switch:
  - `STEER_CANVAS_DISABLE_ALPHA_MASK_BLUR_RESCALE_CEIL=1`
  - no-op on current fill-only
- builder rescale output ceil probe:
  - `STEER_CANVAS_FILTERRESULT_RESCALE_CEIL_OUTPUT_AXES=xy`
  - no-op on current fill-only
- forced builder pixel-outset lane:
  - new env-gated vendor probe
    - `STEER_CANVAS_FORCE_FILTERRESULT_BLUR_PIXEL_OUTSET=1`
  - catastrophic fill regression:
    - `5445 -> 70823`
- stroke framing probe:
  - new env-gated `STEER_CANVAS_SHADOW_SNAPSHOT_BLUR_PAD_DELTA=0`
  - no-op on stroke-only (`3397`)
- fill mask-filter tint/color probes:
  - `STEER_CANVAS_SHADOW_MASK_FILTER_COLOR_SPACE_NONE=1`
    - no-op on fill-only
  - `STEER_CANVAS_SHADOW_WHITE_MASK_SOURCE=1`
    - fill-only `5445 -> 64743`
  - new env-gated `STEER_CANVAS_SHADOW_MASK_FILTER_SOLID_COLOR=1`
    - same regression as white-mask route:
      - `5445 -> 64743`
- stroke image-filter tint/color probe:
  - `STEER_CANVAS_SHADOW_FILTER_COLOR_SPACE_SRGB=1`
  - no-op on stroke-only

One extra baseline sanity check:

- fill-only without shadow is still `1211`
- that remaining no-shadow fill miss is almost entirely tiny RGB-only drift with full alpha:
  - `655` differing pixels
  - mostly `1`-byte channel deltas
  - first mismatch:
    - canvas `(141,99)`
    - Chrome `(152,152,52,255)`
    - Steer `(152,152,51,255)`

Current read after this continuation:

- fill and stroke still do not match Chrome exactly
- the strongest new localization is that current fill is **not** blocked on the `MakeWithFilter`
  presentation copy anymore; it is blocked upstream by:
  - the zero-source fringe alpha miss, and
  - a same-alpha RGB/premul tail on low-alpha colored pixels
- stroke remains in the snapshot blur/composite lane, but the simple clip-pad and color-space
  probes above did not move it

## 2026-04-19 Continuation 5

This continuation narrowed both remaining hot halves onto the same A8 blur builder path and ruled
out another round of surface-presentation and tint theories.

Kept default branch at start and end of continuation:

- stroke-only: `3397`
- fill-only: `5445`
- full bezier: `10878`
- rect shadow: `2441`

### Fill-side relocalization

I first separated the shadow-specific fill residual from the older no-shadow fill drift:

- shadowed fill same-alpha RGB mismatches: `1416`
- no-shadow fill mismatches of any kind: `655`
- overlap of shadow same-alpha RGB with no-shadow same-alpha RGB: `609`
- shadow-specific same-alpha RGB pixels: `807`
- shadowed fill alpha+RGB pixels overlapping no-shadow mismatches: `3`
- shadow-specific alpha+RGB pixels: `1168`

That proves the current fill miss is still genuinely shadow-specific and not just inherited from the
baseline no-shadow fill drift.

I then compared the current fill A8 intermediate directly against the Chrome-side captured masks:

- current fill input mask still matches Chrome exactly
  - `/tmp/steer-fill-directsubset-input.pam` vs `/tmp/chrome-fill-mask-iter5-input.pam`
  - diff count `0`
- current fill blur output on the useful zero-source fringe is now:
  - `2011` differing A8 pixels
  - absolute delta sum `2011`
  - max delta `1`
  - first mismatch at internal `(128,17)`, mapping back to canvas `(108,-13)`
  - sign breakdown:
    - Steer under Chrome by `1` on `1909` pixels
    - Steer over Chrome by `1` on `102` pixels

That is the strongest live fill result so far: the current default branch has reduced the old
`14206`-pixel zero-source fill miss down to `2011`, but the remaining delta is still entirely in
the blur output itself.

One very important negative result:

- I added `STEER_CANVAS_FILTER_MASK_MAKE_WITH_FILTER_RETURN_SUBSET_VIEW=1` in
  `GrBlurUtils.cpp` to bypass the intermediate surface presentation entirely and return the
  `MakeWithFilter()` subset GPU view directly when dimensions already matched the target.
- Result:
  - fill-only stayed `5445`
  - the dumped pre-presentation subset image still compared to Chrome recovered output at:
    - full compare: `14492` differing A8 bytes, sum `1082071`
    - zero-source fringe compare: the same `2011` differing pixels / sum `2011`

That exonerates the current `MakeWithFilter()` surface-presentation copy on the live branch. The
fill miss is upstream of that copy, inside the shared builder/runtime blur path.

### Stroke-side relocalization

I rechecked the current stroke snapshot intermediates against the Chrome capture:

- current stroke input mask is exact again
  - `/tmp/current-stroke-default-input.pam` vs
    `/tmp/chrome-stroke-mask-iter5-input-internal.pam`
  - diff count `0`
- current stroke blur output vs Chrome local output:
  - `/tmp/current-stroke-default-output.pam` vs
    `/tmp/chrome-stroke-mask-iter5-output-local0.pam`
  - `3048` differing A8 bytes
  - sum `30146`
  - max delta `253`
  - first mismatch `(113,2)`: Steer `0`, Chrome `1`
- restricting stroke to the zero-source fringe (`srcAlpha == 0`) gives:
  - `1887` differing A8 pixels
  - absolute delta sum `13676`
  - max delta `253`
  - first mismatch `(157,3)`: Steer `0`, Chrome `1`
  - sign breakdown:
    - Steer under Chrome by `1` on `1221` pixels
    - Steer under Chrome by more than `2` on `79` pixels
    - Steer over Chrome by `1` on `587` pixels

This is a key update from the older write-up: on the current default branch, stroke is no longer
best described as “snapshot framing/composite.” The source input mask is exact, and the live miss
is also inside the blur output.

The current stroke builder trace for the hot path is:

- `sampleBounds=[-130,-130,298,390]`
- `outputBounds=[-65,-65,233,325]`
- `lowResImage=32x50`
- `tileMode=3` entering builder rescale
- `pixelOutsetApplied=1`
- `imageDims=34x52`
- shader branch still `two-pass`

Compared to fill:

- fill uses `tileMode=0` and `pixelOutsetApplied=0`
- stroke uses `tileMode=3 -> 0` with `pixelOutsetApplied=1`

So both hot halves now localize to the same `SkImageFilterTypes.cpp` A8 blur builder/runtime
shader, but through two different sub-branches of that builder.

### Probes ruled out in this continuation

Canvas-side / tint / composite probes:

- `STEER_CANVAS_SHADOW_COLOR_FILTER_COLOR_SPACE_SRGB=1`
  - no-op on stroke-only (`3397`)
  - no-op on rect shadow (`2441`)
- `STEER_CANVAS_SHADOW_SNAPSHOT_TINTED_RGBA_IMAGE=1`
  - catastrophic stroke regression: `3397 -> 60677`

Fill-side builder / presentation / rescale probes:

- `STEER_CANVAS_FILTERRESULT_BLUR_SAMPLE_BOUNDS_OUTSET=1`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_FILTERRESULT_BLUR_OUTPUT_OUTSET=1`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_FILTERRESULT_RESCALE_DST_PIXEL_OUTSET=1`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_FILTERRESULT_RESCALE_FINAL_STEP_OUTSET_AXES=xy`
  - regressed fill-only `5445 -> 37820`
- `STEER_CANVAS_FILTER_MASK_MAKE_WITH_FILTER_TRIM_PAD=1`
  - regressed fill-only `5445 -> 37231`
- `STEER_CANVAS_DISABLE_PAD_GPU_MASK_SURFACE=1`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_DISABLE_EXACT_GPU_MASK_SURFACE=1`
  - regressed fill-only `5445 -> 15348`
- `STEER_CANVAS_USE_EXACT_GAUSSIAN_BLUR_FIT=1`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_BLUR_RESCALE_MODE=linear`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_BLUR_RESCALE_MODE=repeated-cubic`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_BLUR_RESCALE_LINEAR_GAMMA=1`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_FILTERRESULT_RESCALE_ABOUT_ORIGIN=1`
  - regressed fill-only `5445 -> 18746`
- `STEER_CANVAS_BLUR_RESCALE_CEIL_AXES=xy`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_BLUR_RESCALE_CEIL_AXES=y`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_BLUR_RESCALE_CEIL_AXES=xy STEER_CANVAS_CLAMP_ALPHA_MASK_ROUNDUP_SIGMA=1`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_BLUR_RESCALE_CEIL_AXES=y STEER_CANVAS_CLAMP_ALPHA_MASK_ROUNDUP_SIGMA=1`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_RUNTIME_BLUR_FLOAT_OUTPUT=1`
  - no-op on fill-only (`5445`)
- `STEER_CANVAS_USE_SRCOVER_FOR_FILTERS=1`
  - no-op on fill-only (`5445`)

Stroke-side builder probes:

- `STEER_CANVAS_DISABLE_FILTERRESULT_BLUR_PIXEL_OUTSET=1`
  - no-op on stroke-only (`3397`)
- `STEER_CANVAS_DISABLE_FILTERRESULT_BLUR_SAMPLE_OUTSET=1`
  - no-op on stroke-only (`3397`)
- `STEER_CANVAS_DISABLE_FILTERRESULT_BLUR_FINAL_INSET=1`
  - no-op on stroke-only (`3397`)
- `STEER_CANVAS_DOUBLE_PIXEL_OUTSET_FILTERRESULT_BLUR=1`
  - catastrophic stroke regression: `3397 -> 89406`

Current read after this continuation:

- both hot halves are now localised to the shared A8 blur builder/runtime blur path in
  `SkImageFilterTypes.cpp`
- fill is no longer presentation-copy-bound
- stroke is no longer source-rasterization-bound on the current branch
- the remaining work should target the exact builder/runtime blur stage that feeds these A8 images,
  not the later tint/composite code

## Pass 10 - kept default blur-only runtime MSL float sampler rewrite

Kept change:

- promoted the runtime-blur MSL rewrite in
  `native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/mtl/GrMtlPipelineStateBuilder.mm`
  to the default path
- the rewrite now always applies to fragment MSL containing `offsetsAndKernel`, unless explicitly
  disabled with `STEER_CANVAS_RUNTIME_BLUR_MSL_FLOAT_SAMPLER=0`
- default rewrite details:
  - `texture2d<half>` -> `texture2d<float>` for the runtime blur shader only
  - `sample()/sampleLod()/sampleGrad()` wrappers -> `float4`
  - `_textureColor` alpha temps -> `float4`
  - border-color `mix(...)` sites in worker blur variants are widened to valid `float4` mixes so
    the DD worker path still compiles

Why this keep landed:

- it is the first lower-level change that moved the kept default branch in the right direction
  without breaking guardrails
- it improves the hot fill residual on the default path while leaving stroke and rect-shadow flat
  rather than regressing
- it also nudged the DD worker canvas checkpoint in the right direction

Default-path measurements after the keep:

- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`
  - `5445 -> 5155`
- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`
  - unchanged at `3397`
- `primitive-bezier-stroke --iteration=5 --backend=native`
  - `10878 -> 10797`
- `primitive-shadow-blur --iteration=5 --backend=native`
  - unchanged at `2441`
- `canvas-2d-match.mts`
  - stayed `10/10 EXACT`
- `npm test`
  - stayed `128/128`
- DD worker canvas checkpoint diff
  - old kept baseline: `68382`
  - new kept baseline: `68241`
- primary oracle hash
  - old kept baseline: `de8edbc07df7e0d7541567fa1fd264b0eca5edb138338e98a0e8c6926f97e0fb`
  - new kept baseline: `f9ae75cd7ab4afe2be69de744d449ebd79922a6aa2918352f4e4eeb2ebe5faac`
  - Chrome target remains `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

Direct runtime-blur MSL confirmation for the kept path:

- dumped `1d` blur MSL now shows the default shader rewritten to:
  - `struct sampler2D { texture2d<float> tex; ... }`
  - `float4 sample(...)`
  - `float4 _33_textureColor = float4(0.0, 0.0, 0.0, sample(...).x);`
- the final blur output still returns to the normal half/attachment path; only the sampler/child
  side is widened by default

Lower-level probes ruled out during this pass:

- runtime blur float output rewrite in the same blur-only MSL path
  - `STEER_CANVAS_RUNTIME_BLUR_MSL_FLOAT_OUTPUT=1`
  - no additional movement beyond the float-sampler keep
  - fill-only stayed `5155`
- blur-only sharpen-bias removal
  - `STEER_CANVAS_RUNTIME_BLUR_MSL_DISABLE_BIAS=1`
  - no-op on fill-only (`5445`)
  - `DISABLE_BIAS + FLOAT_SAMPLER` stayed at the same `5155`
- blur-only higher-precision intermediate targets in `GrBlurUtils.cpp`
  - `STEER_CANVAS_RUNTIME_BLUR_ALPHA_F16_SURFACE=1`
    - no-op on fill-only (`5445`)
  - `STEER_CANVAS_RUNTIME_BLUR_ALPHA_16_SURFACE=1`
    - no-op on fill-only (`5445`)
  - `ALPHA_F16_SURFACE + FLOAT_SAMPLER`
    - same as float-sampler keep (`5155`)
  - `ALPHA_16_SURFACE + FLOAT_SAMPLER`
    - same as float-sampler keep (`5155`)

Current read after this pass:

- the remaining fill gap still lives in the runtime blur path, but the first successful keep came
  from widening the blur shader's sampler/child side rather than from presentation, tint,
  save-layer shape, or blur-surface allocation
- stroke and rect-shadow are still blocked elsewhere or need a different blur sub-variant; this
  keep did not move them
- the default branch is materially better than the previous kept baseline and remains fully green on
  guardrails, but the task-2 hash is still not exact

## 2026-04-19 Pass 11 — Backend Divergence Discovery

Baseline carried into this pass, re-verified at start and end:

- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`: `5155`
- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`: `3397`
- `primitive-bezier-stroke --iteration=5 --backend=native`: `10797`
- `primitive-shadow-blur --iteration=5 --backend=native`: `2441`
- `canvas-2d-match.mts`: `10/10 EXACT`
- primary oracle hash: `f9ae75cd7ab4afe2be69de744d449ebd79922a6aa2918352f4e4eeb2ebe5faac`
- Chrome target: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

This pass produced no default-path keep but uncovered the architectural reason the remaining
gap is not closing despite repeated Ganesh-layer precision tweaks.

### Step 1 — Pristine SkSL blur shader revert

- Reverted `SkKnownRuntimeEffects.cpp` blur shader to Chrome 147 pristine `half4` (the uncommitted
  tree state had widened it to `float4` kernel + accumulator + sample cast)
- Also switched `GrMtlPipelineStateBuilder.mm` MSL rewrite default to off
- Measured after `cargo clean -p skia-bindings && cargo build -p steer-render`
- fill-only: `5155 -> 5822`
- Result: pristine Chrome SkSL is **worse** than our widened shader. Reverted the revert.

### Step 2 — Disable MakeWithFilter wrapper to force Chrome's native path

- `STEER_CANVAS_DISABLE_FILTER_MASK_MAKE_WITH_FILTER_SCOPE=1`
- Now fill's `filter_mask` goes directly to `GaussianBlur → convolve_gaussian_1d → blur shader`
  which is what Chrome's canvas code calls
- fill-only: `5155 -> 17775`
- Result: the "closer to Chrome" direction is to KEEP the MakeWithFilter wrapper, not remove it.

### Step 3 — Metal surface color type probes

- `STEER_CANVAS_FILTER_IMAGE_BACKEND_A16_FLOAT=1`: stroke-only `3397 -> 91665`, first mismatch
  sign flipped from `Chrome=1,Steer=0` to `Chrome=0,Steer=1`
- `STEER_CANVAS_USE_PADDED_BLUR_UPSCALE=1`: fill-only unchanged at `5155` on the current path;
  unchanged at `17775` with the direct-GaussianBlur path also
- No-op.

### Step 4 — Chrome source code audit

Read these Chrome 147 files at the pinned tag:

- `gpu/config/gpu_finch_features.cc` — shows `BASE_FEATURE(kSkiaGraphite, ...)` is
  `FEATURE_ENABLED_BY_DEFAULT` on `BUILDFLAG(IS_APPLE)`
- `third_party/blink/renderer/modules/canvas/canvas2d/canvas_rendering_context_2d_state.cc` —
  `kNoImage` ordinary path fill/stroke with shadow routes through `ShadowAndForegroundDrawLooper`
  which sets `SkMaskFilter::MakeBlur(kNormal_SkBlurStyle, blur_sigma, !(flags & kPostTransformFlag))`
- `third_party/blink/renderer/platform/graphics/draw_looper_builder.cc` — `kShadowIgnoresTransforms`
  maps to `cc::DrawLooper::kPostTransformFlag`, so `respectCTM=false` (our code already matches this)
- `cc/paint/draw_looper.cc` — `DrawLooper::Layer::Apply` sets the same `SkBlurMaskFilter` +
  `SkColorFilters::Blend(color, sRGB, SrcIn)` paint that we already build
- `skia/config/SkUserConfig.h` — defines `SK_USE_PADDED_BLUR_UPSCALE`,
  `SK_AVOID_SLOW_RASTER_PIPELINE_BLURS`, `SK_LEGACY_INITWITHPREV_LAYER_SIZING`, etc.
- `src/gpu/graphite/Device.h` — `useDrawCoverageMaskForMaskFilters() = true`
- `src/gpu/ganesh/Device.h` — defaults `useDrawCoverageMaskForMaskFilters() = false`

### The backend divergence

`SkCanvas::aboutToDraw` / `SkCanvas::internalSaveLayer` branch on
`useDrawCoverageMaskForMaskFilters()`:

- **Graphite path (Chrome on macOS)**: `useDrawCoverageMaskForMaskFilters = true`. Mask filters are
  auto-wrapped into an `SkBlurImageFilter`, evaluated via `FilterResult::Builder::blur →
  algorithm->blur`, then drawn via `dst->drawCoverageMask`. This is the SkImageFilter-based blur
  path.
- **Ganesh path (our Steer backend)**: `useDrawCoverageMaskForMaskFilters = false`. Mask filters
  stay on the paint and go through `drawPath → DrawShapeWithMaskFilter → filter_mask →
  GaussianBlur → convolve_gaussian_1d/2d`. This is the direct blur path.

Our current MakeWithFilter wrapper in `GrBlurUtils.cpp filter_mask` forcibly reroutes Ganesh onto
the `SkBlurImageFilter → Builder::blur` path, which is what Graphite does. That is why the
wrapper beats the native Ganesh path (5155 vs 17775 bytes) — it's imitating Graphite's shape.

Remaining `5155/3397/2441` bytes are the backend-implementation differences between Ganesh's
MSL shader compile + raster pipeline vs Graphite's Dawn-compiled WGSL shader + precompile paths.
Those are not tweakable from the Skia call-pattern layer; they live in the backend-compiled
shader + execution.

### Why pristine SkSL doesn't match Chrome

Chrome's Graphite uses the same pristine `SkKnownRuntimeEffects.cpp` SkSL blur shader, but the
SkSL compilation chain for Graphite is `SkSL → WGSL → MSL` via Dawn, not the direct `SkSL → MSL`
we use for Ganesh. The compiled MSL is not identical even though the SkSL source is. Our
uncommitted `float4` widening happens to land closer to Dawn's compiled output than pristine
`half4` SkSL → direct MSL does.

### Direct empirical verification

Extended `tools/detector/oracle-chrome.mts` with a `STEER_DETECTOR_ORACLE_EXTRA_ARGS` env so the
oracle Chrome can be launched with extra flags. Then compared:

1. One-off `/tmp/chrome-graphite-compare.mts` renders a simple bezier-shadow scene with:
   - default Chrome (Graphite on) vs `--disable-features=SkiaGraphite` (Ganesh)
   - result: `16620` differing bytes across a 300x300 RGBA8 canvas
   - first mismatch at `(206,55)`: Graphite `(0,0,0,0)`, Ganesh `(255,255,0,1)`
   - confirms Chrome on this macOS does use Graphite by default and its output measurably differs
     from Ganesh

2. Current kept `primitive-bezier-stroke --iteration=5 --fill-only` with oracle forced to Ganesh:
   - Steer (current kept state) vs Ganesh-Chrome: `30852` bytes
   - Steer (current kept state) vs Graphite-Chrome (default): `5155` bytes
   - Steer is ~6x closer to Graphite than to Ganesh's own output — confirming that the
     MakeWithFilter wrapper + SkSL float4 + MSL rewrite combination is already imitating Graphite

3. Steer with scope-disabled MakeWithFilter (direct `GaussianBlur` path) vs Ganesh-Chrome:
   - `29065` bytes
   - Our modified SkSL/MSL produces output that is *further from Ganesh* than the kept MakeWithFilter
     path even when the code path itself is nominally Ganesh-direct — because our runtime-blur
     shader modifications systematically shift output toward Graphite's style

### Implications

The remaining `5155` bytes are specifically the Graphite-vs-Ganesh backend divergence that our
shader-widening imitation does not fully reproduce. This is now an empirically validated
architectural finding, not speculation — the oracle genuinely uses a different GPU backend than
what Steer can easily produce.

However, "validated backend divergence" does *not* equal "gap is unclosable without switching to
Graphite". The current approach has converged at 5155 bytes because it exhausted the lever set it
was chasing (precision widening + routing imitation). Further work is still meaningful in these
directions that this pass did *not* investigate:

1. Capture the Metal Performance Shaders / Metal API commands Graphite issues for the same
   iter-5 draw via Metal capture and reproduce those commands from our Ganesh path. This is the
   only way to know exactly where the pixel divergence comes from.
2. Diff `SkBlurMaskFilterImpl.cpp` and the per-backend `SkImage_Ganesh` / `SkImage_Graphite`
   implementations against pristine, looking for backend-specific behavior we could add to Ganesh.
3. Investigate H3 (Metal sampler state mismatch between blur write and blur read) with real
   instrumentation, not just env-gated assumptions — I skipped this in the current pass.
4. Add Chrome's `SkUserConfig.h` defines as real compile-time flags in our Skia build
   (`SK_USE_PADDED_BLUR_UPSCALE`, `SK_AVOID_SLOW_RASTER_PIPELINE_BLURS`, etc.). Env-gated
   versions of `SK_USE_PADDED_BLUR_UPSCALE` are no-op on the current path, but compile-time defines
   might unlock other interactions.
5. The dramatic resort: route Steer's native canvas through Graphite/Dawn on macOS. Largest scope
   but the only guaranteed path to byte identity since the oracle literally uses Graphite.

Baseline unchanged. Nothing new was kept from this pass. The architectural finding is now
experimentally validated, but the "therefore unclosable" conclusion is *not* proven and was too
strong — the gap is narrower than the natural Graphite-Ganesh gap, so more Ganesh-side work
remains meaningful.
