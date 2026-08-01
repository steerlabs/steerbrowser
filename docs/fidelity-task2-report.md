# Fidelity Task-2 Report

Status: in progress.

## Scope

- Primary pass criterion: Steer task-2 hash must match Chrome 147 hash `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`.
- Renderer lane only; no Detector-lane edits.

## Current Understanding

- The fixed seed exercises four bezier iterations, two arc iterations, one emoji-text iteration, and one regular fake-font text iteration.
- The fixed seed does not exercise quadratic strokes in the primary oracle, so quadratic parity remains diagnostic unless later evidence shows an indirect dependency.
- New primitive harnesses now exist to compare Steer vs real Chrome 147 on isolated scenes and to dump PAM artifacts plus JSON diff reports under `/tmp/steer-fidelity-task2`.
- The Steer side of those harnesses now runs directly against the canvas backend modules, which keeps renderer diagnostics available even when PageRuntime/Detector-lane runtime changes are unstable.
- The Skia backend now preserves gradient/pattern metadata and mirrors task-2 draw ops through the native renderer, so the default `auto` backend has converged to the improved native primitive numbers.
- Radial gradients are exact. Arc parity for the fixed seed is comparatively close (`558` differing bytes on an ad hoc isolated arc iteration), so the dominant remaining blockers are the large-blur bezier shadows and the two text-shadow iterations.
- Regular fake-font text is materially better:
  - no shadow: `2080` differing bytes
  - full shadowed scene: `12685`
- Emoji text was a hidden major blocker until this round:
  - no shadow: `4` differing bytes
  - full shadowed scene: `22998`
- The worst remaining fixed-seed path case is bezier iteration `5` (`shadowBlur=43`):
  - no shadow + no gradient: `111` differing bytes
  - no shadow: `1425`
  - full shadowed scene: `71041`
- Three deeper fill-shadow renderer experiments were tried against that bezier hot path and all regressed after rebuild:
  - raster shadow pixmap + direct fill: `71525`
  - blur-mask shadow paint: `89864`
  - grouped raster shadow+fill pixmap: `86088`
- A controlled source-over shadow tuning sweep across offset/alpha/sigma also failed to beat the current baseline; the untuned renderer remained best for the fixed-seed fill-shadow scene.
- The primary replay hash has moved materially and continues to move with renderer-only changes:
  - Steer: `27cc6556114038118f2c66802b0d3837223313fba06f53f08cfe09528ef818b4`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

## Next Steps

1. Focus on the large-blur bezier shadow path, especially iteration `5`, because its shadow amplification dominates the remaining curve delta while the underlying no-shadow raster is already close.
2. Keep iterating on text shadow behavior for the two text iterations without regressing the large gains already made on unresolved-family fallback and complex emoji shaping.
3. Continue using the isolated primitive harnesses plus ad hoc fixed-seed iteration probes as the driver, since they are now clearly identifying the real hot iterations behind the primary hash.
4. Re-run the primary oracle after each renderer change and keep the progress ledger current until the task-2 hash reaches Chrome exactly.

## 2026-04-17 Update

- The stable primary replay hash is now:
  - Steer: `bf9e33380806507c8c3b16a6bd982ce2942aa9487e9ece68a84283857f52cc73`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- That new hash reproduced on three consecutive cold primary runs.

Renderer work that moved the primary oracle:

- Generic filled paths now use a no-shadow GPU MSAA snapshot branch.
  - fixed-seed bezier iteration `5` no-shadow/no-gradient improved `111 -> 108`.
- Generic filled paths now group shadow+fill inside a `source-over` save-layer when the outer composite is still `source-over`.
  - fixed-seed bezier iteration `5` full scene improved `71041 -> 69733`.
  - this is the renderer change that moved the primary hash from `27cc6556114038118f2c66802b0d3837223313fba06f53f08cfe09528ef818b4` to `bf9e33380806507c8c3b16a6bd982ce2942aa9487e9ece68a84283857f52cc73`.
- `NativeCanvas` now rebuilds its Metal surface/context from the synchronized pixmap when a canvas migrates to a different thread before reuse.
  - kept as a renderer safety fix because canvas state is shared behind a global mutex and can move across threads.

Experiments not kept as the default path:

- Shadowed generic path GPU-MSAA offscreen layers.
  - direct primitive improvement: fixed-seed bezier iteration `5` full scene `71041 -> 69457`
  - real replay behavior: process exits `133`
  - left behind as opt-in only:
    - `STEER_CANVAS_ENABLE_SHADOW_PATH_MSAA=1`
- A later grouped-stroke save-layer attempt was backed out after it landed in repeated oval/arc closures during editing.

Remaining focus:

- The task is still not done; the target hash has not been reached.
- The shadowed bezier path remains the best remaining path signal:
  - full scene: `69733`
  - no-shadow/no-gradient: `108`

## 2026-04-18 Update

- The current verified best primary replay hash is now:
  - Steer: `8e9be9789eba350019434fc3c11fb49c2d2d3ca6289ed4c9d2e831055f58d6af`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- That result was produced with the existing bezier env:
  - `STEER_CANVAS_ENABLE_STROKE_FILL_PATH_MSAA=1`
  - `STEER_CANVAS_STROKE_FILL_PATH_MSAA_SAMPLES=4`

What actually moved the replay in this pass:

- Added a real `arc-stroke` isolation harness so the fixed seed could be ranked honestly.
- Fixed the `fallback-font` harness selector so it accepts `emojiText` iterations.
- Kept one renderer change in `fill_text`:
  - grouped shadow text is now disabled for paragraph-layout text runs.
  - this moved the fixed-seed emoji iteration from the grouped pixmap-shadow path to direct shadowed Skia text.

Measured impact of the kept text change:

- Emoji text iteration `6`:
  - full scene: `40209 -> 22987`
  - no shadow: `4`
- Plain text iteration `7`:
  - full scene: `10892`
  - no shadow: `2080`
  - no shadow + no gradient: `844`

Current fixed-seed ranking:

- Bezier iteration `5`: `30171`
- Emoji text iteration `6`: `22987`
- Bezier iteration `0`: `20425`
- Bezier iteration `1`: `13519`
- Plain text iteration `7`: `10892`
- Bezier iteration `2`: `7535`
- Arc iteration `4`: `1618`
- Arc iteration `3`: `642`

Conclusions from this pass:

- The seed is still dominated by shadow behavior, but not only by bezier paths.
- `emojiText` is almost exact without shadow, so its remaining miss is overwhelmingly in the text shadow path rather than fallback shaping.
- The arc iterations are comparatively close and are not the main blocker.
- The worst remaining bezier iterations still fail with the same pattern:
  - Chrome has 1-alpha colored shadow pixels at the fringe
  - Steer often has black or transparent pixels there instead
  - this keeps pointing at low-alpha shadow retention rather than core path geometry.

## 2026-04-18 Current Pass

- Current verified best primary replay hash:
  - Steer: `ff75cabbeb8a3bd2e72fe19bbf7be96e42686a84f5559554272d59ac04343968`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- The restored kept state was re-verified after backing out the failed follow-up experiments, and the same primary hash reproduced again.

Kept renderer work:

- Zero-offset `source-over` text shadows now default to the mask-filter path.
- That change is specifically valuable for paragraph-layout text, where the old direct shadow-paint path was the dominant error.

Measured effect:

- Fixed-seed `emojiText` iteration `6`:
  - full scene: `22987 -> 7012`
  - no shadow remains `4`
- Fixed-seed plain text iteration `7`:
  - unchanged at `10892`

What the diagnostics say now:

- The kept text fix is real and it moves the primary oracle materially.
- The remaining dominant blocker is still shadowed bezier rendering.
- On the worst bezier iteration `5`:
  - stroke only + no shadow is exact (`0`)
  - fill only + no shadow is already small (`1211`)
  - full shadowed scene is still `30171`
- That leaves shadow generation/composition, not curve geometry, as the unresolved path root cause.

Ruled-out paths from this pass:

- White opaque shadow-mask sources for fused path snapshots
- Image-based MSAA layer compositing
- Rendering fused shadows outside the MSAA layer
- Reordering fused shadow/foreground draw order
- Global mask-filter shadow enablement
- Small default alpha/sigma shadow sweeps
- Higher fused MSAA sample counts
- Disabling steer-font raster for plain fallback text

Next focus:

- Keep the paragraph-text mask-filter fix.
- Continue on the fused bezier shadow path, especially the interaction between the stroke and fill shadow halves inside the current best `stroke_fill_path` MSAA branch.

## 2026-04-18 Shadow Artifact Pass

This pass did not move the primary oracle. The active task-2 path is still the same kept state as before, with worst fixed-seed bezier iteration `5` at `30171` differing bytes and the verified primary hash still `ff75cabbeb8a3bd2e72fe19bbf7be96e42686a84f5559554272d59ac04343968`.

One real correctness fix was kept in the renderer: `draw_stroke_fill_path_layer()` now paints the stroke/fill foreground even when the device-space shadow-image branch is selected. That bug was real, but the default best replay does not currently exercise that branch, so the primary hash did not move.

The main value from this pass is sharper evidence about the remaining blocker:

- The worst bezier isolate is not just an alpha-coverage miss.
- Out of `13377` differing pixels on iteration `5`, `5698` already have matching alpha and differ only in RGB.
- The representative fringe mismatch is Chrome `255,255,0,1` versus Steer `0,0,0,1` or `0,0,0,0`.
- That means Chrome often preserves a one-step premultiplied color contribution at alpha `1` where Steer loses it.

The simpler `primitive-shadow-blur.mts --iteration=5` oracle confirms the problem exists below bezier geometry:

- Current diff: `5964`
- First mismatch: Chrome `0,0,0,1`, Steer `0,0,0,0`

That makes the next root target clearer:

- not control-point math
- not broad sigma tuning
- not a simple crop-rect problem
- but the low-alpha premultiplied color retention / composition behavior of the active shadow paint paths

Ruled out in this pass:

- Blink legacy `shadowBlur -> sigma` default mapping
- save-layer grouping inside fused MSAA stroke/fill path drawing
- shadow-image path for stroke, fill, or both
- separate stroke/fill MSAA layers
- wide crop rects
- alternate shadow filter-chain construction
- CPU shadow blur fallback
- disabling manual shadow readback
- tiny global sigma nudges on the simplified shadow oracle

## 2026-04-18 Deep Follow-up

Hash correction:

- The `ff75cabb...` primary hash cited in earlier sections is stale.
- Per the verified replay state carried into this pass, the current primary hash before new work is:
  - Steer: `bf1828d10a7c5c97eba9e53d1ea1497293dae364986d43cfecf836d4f4d5f69e`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- I did not rerun the primary oracle in this follow-up because every successful rebuild preserved the same default isolate baselines (`5964` for `primitive-shadow-blur`, `30171` for fixed-seed bezier iteration `5`).

What I tested in this follow-up:

- Fused shadow-image / shadow-mask-MSAA-off variants
- Forced image-filter fill shadows on the simplified rect-shadow oracle
- Raster surfaces and raster fused layers
- Fused shadow-paint save-layer variants
- Disabling the single-rect `fill_path` optimization and forcing rects into explicit line segments
- Device-space fill-group shadow composition with CPU blur
- Vendor-side Skia gates, each after a forced `skia-bindings` rebuild:
  - disable blurred-rrect fast path
  - disable mask-filter rect nine-patch
  - disable mask-filter-to-image-filter conversion

What moved:

- None of the above improved the default live path.
- The default best isolates remained:
  - `primitive-shadow-blur.mts --iteration=5`: `5964`
  - `primitive-bezier-stroke.mts --iteration=5` with fused MSAA samples `4`: `30171`

What this means now:

- The remaining shadow miss is not being driven by the obvious Rust-side rect/path call forks.
- It also did not respond to disabling the obvious Skia rect-specialization branches.
- The next likely root is deeper in the active Ganesh mask-filter blur / low-alpha coverage path itself, or in a still-unidentified Chrome-vs-Steer difference below the current renderer calling layer.

If the next pass still cannot move the default `5964` rect-shadow oracle, the most concrete next step is a targeted vendored Skia investigation around the active Ganesh mask-filter blur path rather than additional Rust-side call-pattern rearrangements.

## 2026-04-18 Direct Rect Blur Trace Pass

This pass kept the overall task-2 state where it started:

- Primary replay is still `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a`
- Chrome 147 target is still `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- `primitive-shadow-blur --iteration=5` is still `5964`

The important new result is architectural, not numerical. After forced clean `skia-bindings` rebuilds and live vendor-side tracing, the worst fill-shadow path is now concretely identified:

- the draw stays on the GPU-backed canvas
- it enters Ganesh `DrawShapeWithMaskFilter`
- it does **not** take the generic `GaussianBlur()` mask-texture route on the default path
- instead it takes `direct_filter_mask()` and exits via the specialized direct rect/circle blur branch with `canBeRect=1`

That changes the root-cause map for the remaining gap. The default miss is no longer best described as “generic Ganesh mask-filter blur” in the abstract. The active miss is in the specialized direct Ganesh blur path that Steer is entering for the fill shadow.

The control experiments around that branch were decisive:

- Disabling the direct specialization (`STEER_CANVAS_DISABLE_DIRECT_FILTER_MASK=1`) makes the isolate much worse: `5964 -> 54682`
- Forcing image-filter fill shadows is also much worse: `5964 -> 48736`
- Forcing raster surfaces is much worse: `5964 -> 74896`
- Disabling the shadow save-layer wrapper does not move the isolate
- White-mask-source and main-surface sample-count probes also do not move the isolate
- A forced clean rebuild with `OPT_LEVEL=3` still leaves the isolate at `5964`

Guardrails stayed green in this pass:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `npm test`: `128/128`

What remains true after this pass:

- The default live path is a local optimum relative to the obvious generic fallbacks.
- The next root target is the specialized direct rect blur path itself, or the specific calling-pattern difference that causes Steer to enter that path for this fill shadow while Chrome evidently lands on a more faithful geometry-aware route.

## 2026-04-18 Official Build + Blink Route + Rect LUT Pass

This pass closed the two skipped validations and tightened the remaining root cause.

What was proven:

- Flipping vendored Skia to `is_official_build=true` was a real clean rebuild and a real no-op:
  - `primitive-shadow-blur --iteration=5`: stayed `5964`
  - fused `primitive-bezier-stroke --iteration=5`: stayed `30171`
  - primary replay: stayed `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a`
- Chrome 147’s canvas 2D recorder code for this class of source-over shadows uses the save-layer/image-filter path, not our current mask-filter direct draw shape:
  - `canvas_2d_recorder_context.cc/.h`
  - `canvas_rendering_context_2d_state.cc`
- I attempted the two closest Rust-side structural matches to that Blink path and both were materially worse:
  - shadow-only layer-filter variant: `5964 -> 48736`
  - combined shadow+foreground layer-filter variant: `5964 -> 48736`
  - fused bezier variants regressed into the mid-`65k` range
  - both were reverted

What the direct-rect instrumentation showed:

- The failing simplified shadow scene is on the non-fast analytic rect blur path in `MakeRectBlur()`
- Live inputs are:
  - `srcRect=[96,96,204,204]`
  - `sigma=21.5`
  - `sixSigma=129`
  - `srcProxyRect=[31.5,31.5,268.5,268.5]`
  - `isFast=0`
- That means the remaining delta is not in generic `GaussianBlur()` on the kept default path; it is in the specialized analytic rect-blur branch

What was ruled out inside that branch:

- Proxy rect AA: forcing `GrAA::kYes` on the proxy `drawRect()` was a no-op
- Surface-level rect-shader precision: promoting the `RectBlur` runtime-effect math from `half` to `float` was a no-op

What did move the isolate:

- The integral LUT generation in `src/gpu/BlurUtils.cpp`
- Increasing `ComputeIntegralTableWidth()` from `2 * ceil(6σ)` to `4 * ceil(6σ)` regressed `5964 -> 20176`
- Biasing `CreateIntegralTable()` upward with `ceil(255 * integral)` regressed `5964 -> 49280` and flipped the first mismatch sign so Steer became brighter than Chrome
- Both were reverted

Current best conclusion:

- The remaining simplified-shadow divergence is in the A8 integral-table / analytic rect-blur stage used by `MakeRectBlur()`
- It is not in the outer Rust calling layer anymore in any obvious way, and it is not explained by proxy AA or the surface-level runtime-effect scalar precision
- The next real root fix, if we keep pursuing the vendor layer, is to patch the analytic rect-blur LUT path itself rather than re-running saveLayer or blend-mode rearrangements

## 2026-04-18 Native Replay Correction + Default Fused MSAA

The most important correction from this pass is that the DD replay was already on native OffscreenCanvas. A traced replay with `STEER_CANVAS_DEBUG=1` showed the live worker creating native 300×300 and 1×1 OffscreenCanvas 2D contexts under the default `auto` backend, and the native-addon counters confirmed the seeded task-2 sequence is executing through native `strokeFillPath`, `fillText`, and `getImageData`. The earlier theory that the rect-blur improvement was being lost in “backend integration” was wrong.

That trace exposed the actual live renderer split:

- the six geometry canvases go through native `strokeFillPath`
- stroke shadows are built on the image-filter route
- fill shadows are built on the zero-offset source-over mask-filter route
- before this pass, the worker was still taking the non-MSAA fused path by default

The kept renderer change is to make the fused GPU `stroke_fill_path` MSAA path the default for source-over shadowed geometry on macOS Metal, unless explicitly disabled. This is a renderer calling-pattern fix, not a detector/replay branch. It moved the stable primary replay hash from `a381725ba0696fc10fdab9fc523afdddd9a98506f06d67193de73b8ae641b29a` to `3f9ac5326326ee993ce1b3e77ce2c80af15d0b0736234420fedff6f962f05914` on three consecutive cold runs. Chrome 147 remains `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`, so the round is still not closed.

Guardrails stayed green after this move:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `npm test`: `128/128`
- `tools/probe-sites.mts`: completed and refreshed `docs/site-probe-results.md`
- `tools/debug/oracle-yelp-capture.mts --force`: successfully captured the real Chrome Yelp baseline (`200`, usable SERP HTML)

The new hot-path split is now sharper than before:

- worst bezier `5` full scene: `30171`
- stroke-only shadow: `18356`
- stroke-only without shadow: exact
- fill-only shadow: `23155`
- fill-only without shadow: `1211`
- emoji text iteration `6`: `7012`
- plain text iteration `7`: `10892`

That means the remaining work is not replay plumbing anymore. The root is inside the two shadow halves of the fused geometry path:

- fill shadow is the larger contributor and manifests as extra low-alpha colored fringe
- stroke shadow is smaller but still large and manifests as extra low-alpha alpha-only fringe

Two targeted follow-up validations were negative:

- `STEER_CANVAS_MTL_MATH_MODE=safe` does not move either the split stroke-only or split fill-only bezier shadow cases
- selectively rendering only the fill shadow or only the stroke shadow outside the fused MSAA layer does not move their respective split isolates

Current best next step:

- keep the new default fused GPU `stroke_fill_path` MSAA path
- stop treating backend selection as a blocker
- target the two live shadow routes directly:
  - fill mask-filter shadow behavior inside the fused path
  - stroke image-filter shadow behavior inside the fused path

## 2026-04-18 Split Shadow Looper-Mimic Pass

This pass tightened the structural picture even though it did not move the oracles. Chrome 147’s ordinary path fill/stroke route does not use `DropShadowPaintFilter` for task-2-style draws. In the recorder path, ordinary bezier fill/stroke without patterns is tagged `kNoImage`, so it stays on `ShadowAndForegroundDrawLooper()` / `ShadowOnlyDrawLooper()` rather than the `kNonOpaqueImage` image-filter route. The looper is built with `AddShadow(..., kShadowIgnoresTransforms, kShadowRespectsAlpha)` and `AddUnmodifiedContent()`.

I then tested the closest Rust-side approximations to that looper shape inside the fused MSAA `stroke_fill_path`, behind temporary env gates only. None moved the split isolates:

- fused fill combined `drop_shadow`: `23155 -> 23155`
- fused stroke combined `drop_shadow`: `18356 -> 18356`
- fused fill `saveLayer(imageFilter=drop_shadow)` then one draw: `23155 -> 23155`
- fused stroke `saveLayer(imageFilter=drop_shadow)` then one draw: `18356 -> 18356`

I also re-read `/tmp/dd-workers/worker-00.js` and confirmed the hot task-2 bezier seed does not apply a canvas transform before the failing draw, so Blink’s `kShadowIgnoresTransforms` is not the missing piece for this seed.

The practical result is that the next divergence is below the Rust calling pattern for both split halves. The concrete next-lower mutation points are:

- fill shadow: [SkBlurMaskFilterImpl.cpp](native/steer-render/vendor/skia-bindings/skia/src/core/SkBlurMaskFilterImpl.cpp:136), `SkBlurMaskFilterImpl::filterMask()` forwarding into `SkBlurMask::BoxBlur()`
- stroke shadow: [SkImageFilter.cpp](native/steer-render/vendor/skia-bindings/skia/src/core/SkImageFilter.cpp:231), executing the drop-shadow graph created in [SkDropShadowImageFilter.cpp](native/steer-render/vendor/skia-bindings/skia/src/effects/imagefilters/SkDropShadowImageFilter.cpp:35) with blur evaluation in [SkBlurImageFilter.cpp](native/steer-render/vendor/skia-bindings/skia/src/effects/imagefilters/SkBlurImageFilter.cpp:155)

I did not rerun the primary oracle, `canvas-2d-match`, or `npm test` in this pass because no split isolate improved and no default-path behavior was kept.

## 2026-04-18 Intermediate Buffer Localization Pass

This pass did the required intermediate-buffer localization on the two remaining split halves. The
key correction is that the live fill-only shadow path on the hot bezier seed is not the CPU
`SkBlurMaskFilterImpl::filterMask()` path; it is the Ganesh GPU
[GrBlurUtils.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrBlurUtils.cpp:1504)
`filter_mask()` path. I added env-gated dumps for the live Steer buffers and used headed pinned
Chrome 147 through `tools/detector/oracle-chrome.mts` to build Chrome-side intermediate-equivalent
A8 references from the exact `iteration=5` task-2 spec. `xctrace` was not available on this host,
so the Chrome references are in-page reconstructions rather than Metal-captured Skia internals.

What localized cleanly:

- Target A fill shadow:
  - Steer input A8 dump vs headed-Chrome input A8 reconstruction matched **byte-for-byte**
  - the divergence starts only after blur
  - on the zero-source fringe, Chrome recovered blur alpha vs Steer blur alpha differed in
    `14206` pixels, but every delta was only `1` or `2`
  - first useful divergence was internal `(128,17)`, which maps back to canvas `(107,-14)`,
    where Chrome had `alpha=1` and Steer had `alpha=0`
- Target B stroke shadow:
  - the shadow-source input A8 mask already diverges before blur
  - after exact crop alignment, Chrome source A8 vs Steer source A8 differed in `615` pixels,
    sum `15838`, max delta `79`
  - first mismatch was internal `(82,4)` / canvas `(120,32)` near the bezier endpoint `(121,33)`

One lower-level probe was ruled out concretely:

- env-gated `STEER_CANVAS_DISABLE_FILTER_LAYER_PADDING=1` moved the stroke-only isolate only
  slightly (`18356 -> 18158`) and left:
  - fill-only at `23155`
  - full bezier at `30171`
  - `primitive-shadow-blur` at `2441`
  - primary hash unchanged at `3f9ac5326326ee993ce1b3e77ce2c80af15d0b0736234420fedff6f962f05914`
- that probe also changed the saved-layer bounds exactly as expected, but the stroke source A8
  mismatch stayed `615 -> 617`, so filtered-layer padding is not the stroke root cause

The concrete next patch sites are now narrower:

- Target A fill shadow: patch the blur stage rooted at
  [GrBlurUtils.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrBlurUtils.cpp:1504)
  `filter_mask()`, then
  [SkImageFilterTypes.cpp](native/steer-render/vendor/skia-bindings/skia/src/core/SkImageFilterTypes.cpp:2109)
  `FilterResult::Builder::blur()`, and finally the Ganesh blur specialization in
  [GrBlurUtils.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrBlurUtils.cpp:2123)
  `convolve_gaussian_2d()`
- Target B stroke shadow: patch the shadow-source rasterization branch selection in
  [SurfaceDrawContext.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/SurfaceDrawContext.cpp:1819)
  `drawShapeUsingPathRenderer()`

Why that stroke patch site is now concrete:

- the shadow-source stroke logged `AAHairline` out of
  [GrDrawingManager.cpp](native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/GrDrawingManager.cpp:1025)
  `getPathRenderer()`
- the exact no-shadow stroke never hit `getPathRenderer()` at all
- the only earlier renderer branch in `drawShapeUsingPathRenderer()` is the tessellation fast-path
  at lines `1819-1824`, so the shadow-source stroke is not taking the same renderer branch as the
  exact no-shadow stroke

Net result:

- no default-path change was kept from this pass
- the primary hash is still
  - Steer: `3f9ac5326326ee993ce1b3e77ce2c80af15d0b0736234420fedff6f962f05914`
  - Chrome: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
- but the remaining work is now concretely split:
  - fill miss: blur-stage low-alpha fringe in the Ganesh mask-filter blur
  - stroke miss: pre-blur shadow-source rasterization branch/state mismatch

## 2026-04-18 Implementation Follow-up

No new default-path keep landed in this follow-up, so the live baseline is unchanged:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`: `20882`
- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`: `18305`
- `primitive-bezier-stroke --iteration=5 --backend=native`: `28093`
- `primitive-shadow-blur --iteration=5 --backend=native`: `2441`

One diagnosis from the earlier pass needs refinement:

- the old `AAHairline` localization still describes the standalone shadowed `stroke_path`
  isolate
- but the current fused full-scene default path is already taking tessellated 4x MSAA stroke draws
  inside `stroke_fill_path`
- with `STEER_CANVAS_TRACE_STROKE_FILL_PATH=1` and `STEER_LOG_STROKE_RENDER_DECISIONS=1`, the hot
  full-scene bezier traced `strokeShadowPaint=true`, `fillShadowPaint=true`, `sampleCount=4`, and
  the vendor log showed two stroke draws both selecting `renderer=Tessellation`

What I tried and ruled out in this follow-up:

- standalone stroke shadow snapshot with a live vector foreground redraw
  - best prior env route regressed `11361 -> 12319`
  - reverted
- shadowed single-rect fill with a generic-AA shadow source paint
  - rect shadow oracle stayed `2441`
  - reverted
- shadowed single-rect fill via source snapshot + filtered image replay
  - rect shadow oracle regressed `2441 -> 49004`
  - reverted

Current practical read:

- fused full-scene stroke shadow is no longer the biggest mechanical mismatch; it is already on a
  better renderer branch than the standalone stroke isolate
- the dominant remaining live miss is still the low-alpha blur/composite fringe
- the standalone stroke isolate is still materially improved by the original source-snapshot route,
  but its remaining error also now looks blur/composite-dominated rather than pure path
  rasterization

Build note:

- `cargo build --manifest-path native/Cargo.toml` currently fails in unrelated `steer-cli` N-API
  linkage on this host
- `cargo build --manifest-path native/Cargo.toml -p steer-render` succeeds and was used for the
  renderer probes above

## 2026-04-19 Continuation 5

No new default-path keep landed here. The live default branch remains:

- stroke-only: `3397`
- fill-only: `5445`
- full bezier: `10878`
- rect shadow: `2441`

The most important new result is that the current fill residual is **not** in the final
`MakeWithFilter` presentation copy anymore.

I added a vendor probe that replaces the `drawImageRect(outSubset -> dst)` presentation in
`GrBlurUtils.cpp` with a real subset image + `drawImage()` path:

- env:
  - `STEER_CANVAS_FILTER_MASK_MAKE_WITH_FILTER_SUBSET_IMAGE=1`
- result:
  - fill-only stayed `5445`
  - `primitive-shadow-blur --iteration=5` stayed `2441`
- the dumped fill output A8 became byte-identical to the default-path output

So the current fill miss lives upstream of that copy, not in the final presentation step.

A second important refinement is that fill is no longer “just an alpha fringe bug” on the current
branch. Direct RGBA compares on the kept `5445` isolate now split into:

- `1416` pixels with matching alpha and RGB-only drift
- `1171` pixels with both alpha and RGB drift
- the first same-alpha RGB-only mismatch is:
  - canvas `(161,76)`
  - Chrome `(127,153,0,30)`
  - Steer `(128,153,0,30)`

Stroke is narrower, but still shows a smaller version of the same pattern:

- `173` same-alpha RGB-only pixels
- `84` alpha-only pixels
- `989` pixels with both alpha and RGB drift

That means the live fill residual now has two pieces:

1. The old zero-source fringe miss is still real.
2. There is also a low-alpha color/premul tail that survives even when alpha already matches.

What I ruled out in this continuation:

- builder blur “final inset” off: no-op
- builder overscaling off: no-op
- alpha-mask ceil off: no-op
- `FILTERRESULT_RESCALE_CEIL_OUTPUT_AXES=xy`: no-op
- forced builder pixel outset:
  - catastrophic regression `5445 -> 70823`
- stroke snapshot blur pad delta `0`: no-op on `3397`
- fill mask-filter color/tint probes:
  - color-space `None`: no-op
  - white-mask source: `5445 -> 64743`
  - direct solid-color mask-filter source: same `64743` regression
- stroke image-filter color-space `sRGB`: no-op

One extra sanity check matters for planning:

- fill-only without shadow is still `1211`
- that residual is almost entirely tiny RGB-only drift with full alpha

Current read:

- fill is no longer blocked on the `MakeWithFilter` copy/presentation step
- the next real fill fix has to land deeper, where the low-alpha blurred result is colorized or
  premultiplied before final composite
- stroke still sits in the snapshot blur/composite lane, but the simple framing and color-space
  probes above did not move it

## 2026-04-19 Continuation

No new default-path keep landed in this continuation. The live default baseline is still:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`: `20882`
- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`: `11361`
- `primitive-bezier-stroke --iteration=5 --backend=native`: `28093`
- `primitive-shadow-blur --iteration=5 --backend=native`: `2441`

One promising new narrowing did land for the standalone stroke isolate. The current best
`11361` route is no longer failing at the source mask. Using the existing Steer/Chrome PAM dumps:

- `/tmp/steer-stroke-best-input.pam` is `300x392`
- `/tmp/chrome-stroke-mask-iter5-input-300.pam` is `300x300`
- cropping the Steer input by `(28,38)` matches Chrome’s stroke source **byte-for-byte**

That means the live standalone stroke miss has moved downstream. The shadow-source rasterization
problem from the earlier `AAHairline` diagnosis is not what is left on the current best route.

The current best standalone stroke blur output is already close in A8:

- `/tmp/steer-stroke-best-output.pam` vs `/tmp/chrome-stroke-mask-iter5-output-300.pam`
- best alignment is Steer crop `(1,1)`
- at that alignment:
  - `1544` differing pixels
  - absolute alpha delta sum `2393`
  - max delta `5`
  - first mismatch `(113,2)`: Chrome `1`, Steer `0`

This is the key new practical read:

- fill is still a blur-stage mask-filter miss
- standalone stroke is now also blur/composite-dominated on the current best route, not
  source-rasterization-dominated

What I tried and ruled out in this continuation:

- Chrome-style Ganesh context init:
  - `reduce_ops_task_splitting = No`
  - complete no-op on `20882 / 2441 / 11361 / 28093`
- blur / filter env probes that stayed flat:
  - `STEER_CANVAS_USE_PADDED_FILTER_MASK_OUTPUT=1`
  - `STEER_CANVAS_USE_DECAL_FILTER_MASK_BLUR=1`
  - `STEER_CANVAS_USE_PADDED_BLUR_UPSCALE=1`
  - `STEER_CANVAS_FORCE_STRICT_SHADER_BLUR=1`
  - `STEER_CANVAS_FORCE_GPU_MASK_BLUR=1`
  - `STEER_CANVAS_FORCE_RGBA_FILTER_MASK_BLUR=1`
  - `STEER_CANVAS_USE_EXACT_GANESH_FILTER_DEVICE=1`
  - `STEER_CANVAS_DISABLE_FILTERRESULT_BLUR_SAMPLE_OUTSET=1`
  - `STEER_CANVAS_DISABLE_FILTERRESULT_BLUR_PIXEL_OUTSET=1`
  - `STEER_CANVAS_DOUBLE_INSET_FILTERRESULT_BLUR=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_ALPHA8_IMAGE=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_SHADER_SOURCE_FILTER=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_SHADER_SOURCE_FILTER=1 STEER_CANVAS_SHADOW_FILTER_PREZERO_RGB=1`
  - `STEER_CANVAS_SHADOW_FILTER_CHAIN=1`
  - `STEER_CANVAS_FORCE_CPU_SHADOW_BLUR=1`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_FORCE_LAYER_FILTER=1` with either source-bounds or
    filtered-bounds save-layer clipping
- explicit regressions:
  - `STEER_CANVAS_SHADOW_SNAPSHOT_DIRECT_DRAW=1`: stroke-only `11361 -> 23260`
  - `STEER_CANVAS_SHADOW_SNAPSHOT_SHIFT_NEG1=1`: stroke-only `11361 -> 15249`
  - `STEER_CANVAS_ENABLE_FILL_PATH_SHADOW_SNAPSHOT=1` plus forced layer filter:
    fill-only `20882 -> 55118`

Net result:

- no default-path change improved the primary oracle in this continuation
- but the standalone stroke target is narrower than before:
  - source mask already matches after alignment
  - remaining miss is in blur/composite/output framing

## 2026-04-19 Continuation 2

No new default-path keep landed here either. The live default baseline stayed:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `primitive-bezier-stroke --iteration=5 --backend=native --fill-only`: `20882`
- `primitive-bezier-stroke --iteration=5 --backend=native --stroke-only`: `11361`
- `primitive-bezier-stroke --iteration=5 --backend=native`: `28093`
- `primitive-shadow-blur --iteration=5 --backend=native`: `2441`

What I tried:

- stroke-side structural probes:
  - padded device-space group: `11361 -> 30395`
  - snapshot shift `(+1,+1)`: `11361 -> 15285`
  - snapshot CPU blur: `11361 -> 11818`
- shader blur max-sigma env sweep in `SkBlurEngine`:
  - `5 -> 30122`
  - `6 -> 19081`
  - `7 -> 17234`
  - `8 -> 18163`
  - `9 -> 16390`
  - all worse than baseline
- image-filter backend probes:
  - `STEER_CANVAS_FILTER_BACKEND_RGBA_F16=1`: `11361 -> 26231`
  - `STEER_CANVAS_FILTER_BACKEND_DYNAMIC_MSAA=1`: `11361 -> 11452`
  - `PRESERVE_TRANSPARENT_DRAWS`, `CLEAR_PROPS`, `UNKNOWN_PIXEL_GEOMETRY`: all no-op
- runtime / Ganesh blur routing probes:
  - `STEER_CANVAS_FORCE_RUNTIME_BLUR_SAFE_MATH=1`: no-op on stroke and fill
  - `STEER_CANVAS_FORCE_BLUR_HW_TILE=0|1`: no-op on stroke and fill
- builder/downsample env probes:
  - linear gamma
  - linear mode
  - repeated cubic
  - linear gamma + linear mode
  - linear gamma + repeated cubic
  - rescale about origin
  - all no-op on both stroke-only and fill-only
- fill-side structural probe:
  - `STEER_CANVAS_ENABLE_FILL_PATH_SHADOW_SNAPSHOT=1`: `20882 -> 55118`

What this continuation clarified:

- stroke is still best on the existing `11361` snapshot route; every additional blur/backend
  probe above was flat or worse
- fill is still on the live mask-filter route:
  - fresh trace again logged `drawPath maskFilter`
  - current fill input PAM still matches Chrome byte-for-byte
  - the useful miss is still the zero-source blur fringe, not path rasterization
- the remaining gaps are not moving under the remaining outer Ganesh/backend knobs; the next real
  change will have to be deeper than the builder metadata and backend-surface properties that were
  exercised here

## 2026-04-19 Continuation 3

I promoted the alpha-mask blur rescale idea into a real scoped experiment:

- thread-local bridge added in vendored `skia-bindings`
- `GrBlurUtils.cpp` taught to honor that thread-local for alpha-mask clamp blurs
- geometry shadow draws in `canvas.rs` wrapped so mask-filter geometry shadows could opt in without
  changing text shadow draws

This was the key measurement after a clean vendor rebuild:

- fill-only: `20882 -> 18741`
- stroke-only: unchanged `11361`
- full bezier: `28093 -> 26617`
- replay-prefix iteration `5`: `59615 -> 57761`
- replay-prefix iteration `6`: `81695 -> 82695`
- replay-prefix iteration `7` full fixed-seed scene: `92299 -> 92923`

So the idea is real, but it is still not exact Chrome behavior. It helps the path-heavy prefix and
still loses the actual full replay once the later text/emoji overlays are added.

I verified that this suffix regression is **not** a text-path leak:

- standalone `primitive-fallback-font --iteration=6` stayed `7012` with the scoped path blur
  policy on or off

That means the regression comes from changed earlier path pixels interacting with later overlays,
not from the text shadow path itself switching behavior.

I then added another env-gated diagnostic:

- `STEER_CANVAS_BLUR_RESCALE_CEIL_MIN_SIGMA`

After a required clean `skia-bindings` rebuild, the threshold probes clarified the shape further:

- `MIN_SIGMA=100`
  - hot fill reverted to baseline `20882`
  - runtime log confirmed `roundUp=0 preferRoundUp=0`
- `MIN_SIGMA=10`
  - replay-prefix iteration `4`: `38166` (same as scoped-off baseline)
  - replay-prefix iteration `5`: `65523` (worse than both scoped-on `57761` and scoped-off
    `59615`)
- `MIN_SIGMA=7`
  - replay-prefix iteration `4`: `39217` (worse than both)

Net result:

- the alpha-mask downsample/ceil path is a useful localization aid, not a final fix
- it proves the fill miss is sensitive to downsample/kernel-support selection in
  `GrBlurUtils.cpp`
- but neither the fully scoped-on version nor the thresholded variants produce a safe default-path
  win

Because the full replay stayed worse, I reverted the scoped thread-local behavior behind an explicit
env gate:

- `STEER_CANVAS_ENABLE_ALPHA_MASK_BLUR_RESCALE_CEIL_SCOPE=1`

The default branch is back on the previous safe baseline:

- fill-only: `20882`
- stroke-only: `11361`
- full bezier: `28093`
- rect shadow: `2441`
- replay-prefix iteration `7` full fixed-seed scene: `92299`

The branch did not get a new default-path keep from this continuation. The useful output is the
new env-gated diagnostics and the stronger conclusion that the fill miss really is in
`GrBlurUtils.cpp` downsample/support selection, but the exact patch still has to be more precise
than “round up the rescaled alpha-mask blur.”

## 2026-04-19 Continuation 4

This continuation produced the first real default-path keeps in this lane.

The main procedural fix was adding a worker-level pixel-diff harness:

- `tools/detector/replay-dd-worker-canvas.mts`
- it runs the real DD worker source and captures the actual canvas pixels after each of the eight
  `getImageData()` checkpoints
- that replaced the old hash-only read, which could tell me “different” but not “closer”

What the new harness proved:

- pre-keep branch final worker-canvas diff: `93177`
- fill scoped make-with-filter only: `71425`
- fill + stroke combo: `68382`
- the improvement held on every checkpoint, not just the final frame

That was enough evidence to promote the combo onto the default path.

Default-path keeps:

- fill shadows:
  - shadowed fill geometry now defaults to the scoped `filter_mask()->MakeWithFilter` route
- fused stroke/fill path shadows:
  - stroke shadow mask-image snapshots are now default
  - tight stroke snapshot bounds are now default
  - those stroke snapshots now prefer the alpha8 blur-only make-with-filter lane
- standalone `stroke_path`:
  - its snapshot branch now also prefers the alpha8 blur-only make-with-filter lane

Current kept default branch:

- `canvas-2d-match.mts`: `10/10 EXACT`
- `npm test`: `128/128`
- hot isolates:
  - stroke-only: `3397`
  - fill-only: `5445`
  - full bezier: `10878`
  - rect shadow: `2441`
- live worker:
  - Steer hash: `de8edbc07df7e0d7541567fa1fd264b0eca5edb138338e98a0e8c6926f97e0fb`
  - Chrome target: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`
  - final worker-canvas diff: `68382`

What I tried and rejected after landing the keeps:

- `SHADOW_SNAPSHOT_MAKE_WITH_FILTER_CLIP_OUTSET=1`
  - no-op on the current stroke route
- adding `outSubset.left/top` directly to filtered-image destination placement
  - regressed stroke-only `3397 -> 8408`
  - reverted
- forcing `Clamp` tile mode in the alpha8 snapshot blur
  - no-op on stroke-only
- treating `outSubset` as logical destination metadata while drawing the full filtered image
  - catastrophic regression `3397 -> 99062`
  - kept only as an env-gated diagnostic
- extending the fill make-with-filter scope into the rect/oval fast paths
  - did not move `primitive-shadow-blur`

Current read:

- the branch is materially better and the strongest shadow wins are finally on by default
- the remaining residuals are no longer broad renderer-selection misses
- what is left is narrower:
  - fill is still in the `GrBlurUtils.cpp` mask-filter blur presentation path
  - stroke is still in `draw_shadow_filter_snapshot()` on the alpha8 snapshot lane

## 2026-04-19 Continuation 5

This continuation tightened the remaining diagnosis further, even though it did not produce a new
default-path keep.

Live branch status stayed:

- stroke-only: `3397`
- fill-only: `5445`
- full bezier: `10878`
- rect shadow: `2441`

What changed conceptually:

- fill is no longer best described as “blur alpha plus an independent tint tail”
- stroke is no longer best described as “snapshot framing/composite”
- on the current kept branch, **both** hot halves now localize to the shared A8
  `SkImageFilterTypes.cpp` blur-builder/runtime-shader path

Concrete localization:

- fill shadow-specific residuals:
  - `807` same-alpha RGB pixels are shadow-specific
  - `1168` alpha+RGB pixels are shadow-specific
- but the decisive fill comparison is still the zero-source A8 fringe:
  - current fill input mask still matches Chrome exactly
  - current fill blur output vs Chrome recovered output on the zero-source fringe is now
    `2011` differing A8 pixels, all by exactly `1` alpha
  - first mismatch remains at internal `(128,17)`, mapping to canvas `(108,-13)`
- stroke current branch:
  - current stroke input mask now matches Chrome exactly again
  - current stroke blur output vs Chrome local output differs by `3048` A8 bytes overall
  - restricting to the zero-source fringe gives `1887` differing A8 pixels

That means the live branch has converged onto a common remaining problem:

- fill residual: A8 blur output mismatch after exact input rasterization
- stroke residual: A8 blur output mismatch after exact input rasterization

The current builder traces show the two live branches entering the same blur system through
different sub-branches:

- fill:
  - `lowResImage=56x74`
  - `tileMode=0`
  - `pixelOutsetApplied=0`
- stroke:
  - `lowResImage=32x50`
  - `tileMode=3` entering rescale, then clamp with `pixelOutsetApplied=1`

Important negative results from this continuation:

- bypassing the fill `MakeWithFilter()` surface presentation entirely with the new
  `STEER_CANVAS_FILTER_MASK_MAKE_WITH_FILTER_RETURN_SUBSET_VIEW=1` path did **not** change
  fill-only; that exonerates the presentation copy on the live branch
- late color/tint probes were dead ends:
  - `STEER_CANVAS_SHADOW_COLOR_FILTER_COLOR_SPACE_SRGB=1` was a no-op
  - `STEER_CANVAS_SHADOW_SNAPSHOT_TINTED_RGBA_IMAGE=1` catastrophically regressed stroke
- additional builder probes were either flat or obvious regressions:
  - flat:
    - `FILTERRESULT_BLUR_SAMPLE_BOUNDS_OUTSET=1`
    - `FILTERRESULT_BLUR_OUTPUT_OUTSET=1`
    - `FILTERRESULT_RESCALE_DST_PIXEL_OUTSET=1`
    - `USE_EXACT_GAUSSIAN_BLUR_FIT=1`
    - `BLUR_RESCALE_MODE=linear`
    - `BLUR_RESCALE_MODE=repeated-cubic`
    - `BLUR_RESCALE_LINEAR_GAMMA=1`
    - `RUNTIME_BLUR_FLOAT_OUTPUT=1`
    - `USE_SRCOVER_FOR_FILTERS=1`
    - stroke-side `DISABLE_FILTERRESULT_BLUR_PIXEL_OUTSET=1`
    - stroke-side `DISABLE_FILTERRESULT_BLUR_SAMPLE_OUTSET=1`
    - stroke-side `DISABLE_FILTERRESULT_BLUR_FINAL_INSET=1`
  - regressions:
    - `FILTERRESULT_RESCALE_FINAL_STEP_OUTSET_AXES=xy`
    - `FILTER_MASK_MAKE_WITH_FILTER_TRIM_PAD=1`
    - `DISABLE_EXACT_GPU_MASK_SURFACE=1`
    - `FILTERRESULT_RESCALE_ABOUT_ORIGIN=1`
    - stroke-side `DOUBLE_PIXEL_OUTSET_FILTERRESULT_BLUR=1`

Current read after this continuation:

- the remaining exactness gap is no longer pointing at separate fill/stroke “upper-level” canvas
  codepaths
- the next real fix should land lower, in the shared A8 blur builder/runtime blur path that feeds
  both current residuals

## Pass 10 summary

This pass produced the first kept default-path improvement from the lower-level blur work.

Kept change:

- the runtime-blur Metal shader is now widened by default, but only for MSL containing
  `offsetsAndKernel`
- implementation lives in
  `native/steer-render/vendor/skia-bindings/skia/src/gpu/ganesh/mtl/GrMtlPipelineStateBuilder.mm`
- default behavior:
  - runtime blur sampler textures are rewritten from `texture2d<half>` to `texture2d<float>`
  - runtime blur sample wrappers return `float4`
  - runtime blur `_textureColor` temps stay in `float4`
  - worker-path border-color blur variants get the needed `float4` mix rewrites so the broader DD
    worker path still compiles
- env escape hatch remains:
  - `STEER_CANVAS_RUNTIME_BLUR_MSL_FLOAT_SAMPLER=0` disables the keep for comparison

New kept default measurements:

- fill-only: `5155` (`5445 -> 5155`)
- stroke-only: `3397` (unchanged)
- full bezier: `10797` (`10878 -> 10797`)
- rect shadow: `2441` (unchanged)
- `canvas-2d-match.mts`: `10/10 EXACT`
- `npm test`: `128/128`
- DD worker canvas checkpoint: `68241` (`68382 -> 68241`)
- primary oracle hash:
  - Steer: `f9ae75cd7ab4afe2be69de744d449ebd79922a6aa2918352f4e4eeb2ebe5faac`
  - Chrome target: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`

What this ruled out:

- blur-only float output rewrite on top of the sampler rewrite
  - no further gain
- blur-only sharpen-bias removal
  - no gain
- blur-only `Alpha_F16` or `Alpha_16` intermediate surfaces
  - no gain

Best current read:

- fill really is still blocked inside the runtime blur path, and its first real improvement came
  from widening the blur shader's sampler side
- stroke and rect shadow were not helped by this keep, so they still need a different blur
  sub-branch fix
- the branch is now on a better default baseline than the prior `de8edbc...` / `10878` state, but
  parity is still not closed

## 2026-04-19 Pass 11 — Backend Divergence Discovery

No new default-path keep. This pass produced an architectural finding that reshapes what
"close the task-2 hash gap" means in this lane.

Baseline carried in: `stroke-only=3397 fill-only=5155 full=10797 rect=2441 canvas-2d-match=10/10`.
Baseline is unchanged at end of pass; the SkSL float4 shader widening and MSL float-sampler rewrite
are both preserved.

What the pass tested and ruled out:

- Reverting `SkKnownRuntimeEffects.cpp` SkSL blur shader to Chrome 147 pristine `half4`
  (uncommitted tree change had widened it to `float4`):
  - fill-only regressed `5155 -> 5822` after clean skia-bindings rebuild
  - confirms the widened `float4` shader is closer to Chrome's oracle output than the pristine
    `half4` source, which was the opposite of the "match Chrome exactly" theory
- Disabling the `STEER_CANVAS_DISABLE_FILTER_MASK_MAKE_WITH_FILTER_SCOPE=1` gate (forcing fill
  through Chrome's native `filter_mask → GaussianBlur`):
  - fill-only catastrophically regressed `5155 -> 17775`
  - confirms our `MakeWithFilter → Builder::blur` wrapper is closer to Chrome's oracle than the
    direct `filter_mask → GaussianBlur` that Chrome's own code would appear to use
- `STEER_CANVAS_USE_PADDED_BLUR_UPSCALE=1` (Chrome builds with `SK_USE_PADDED_BLUR_UPSCALE`
  defined; ours does not):
  - no-op on the current fill path because MakeWithFilter bypasses the GaussianBlur reexpand step
    where padding matters
  - still no-op (`17775 -> 17775`) when combined with direct GaussianBlur path
- Promoting the filter intermediate color type to `kA16_float` via
  `STEER_CANVAS_FILTER_IMAGE_BACKEND_A16_FLOAT=1`:
  - stroke-only regressed `3397 -> 91665` and flipped the sign of the first fringe mismatch
  - rules out "Chrome uses A16 precision" as an explanation

The architectural root cause — Chrome 147 canvas on macOS uses Graphite, not Ganesh:

- `gpu/config/gpu_finch_features.cc` at the 147.0.7727.56 tag shows `kSkiaGraphite` is
  `base::FEATURE_ENABLED_BY_DEFAULT` on `BUILDFLAG(IS_APPLE)`
- Chrome's `SkUserConfig.h` defines `SK_USE_PADDED_BLUR_UPSCALE`, `SK_AVOID_SLOW_RASTER_PIPELINE_BLURS`,
  `SK_LEGACY_INITWITHPREV_LAYER_SIZING`, and several other Chrome-only flags that our vendored build
  does not
- Graphite's `Device::useDrawCoverageMaskForMaskFilters() = true`, which in
  `SkCanvas::aboutToDraw` routes mask filters through an auto-layer that converts
  `SkBlurMaskFilter` to `SkBlurImageFilter` and evaluates via `FilterResult::Builder::blur()` ->
  `algorithm->blur()` before calling `drawCoverageMask`
- Ganesh's `Device::useDrawCoverageMaskForMaskFilters()` defaults to `false`, keeping mask filters
  on the paint and routing through `DrawShapeWithMaskFilter → filter_mask → GaussianBlur` directly

Consequence for this lane:

- The oracle we're scoring against is Graphite's canvas blur output
- Our two closest paths (MakeWithFilter wrapper on Ganesh, and the alpha8 make-with-filter lane for
  stroke shadows) both force Ganesh onto the same `FilterResult::Builder::blur → algorithm->blur`
  path that Graphite takes, which is why they beat the direct `GaussianBlur` path
- Remaining `5155/3397/2441` bytes are the Ganesh-backend-specific parts of that path (shader
  compile / raster pipeline / MSL translation differences vs Graphite/Dawn)
- Even reverting to Chrome's exact pristine SkSL and disabling the MSL rewrite does not close the
  gap, because Graphite's Metal shader compilation path goes through Dawn (WGSL) rather than direct
  SkSL→MSL

Empirical validation of the backend theory:

- Launched pinned Chrome 147 twice — default (Graphite) vs `--disable-features=SkiaGraphite`
  (Ganesh) — on the same simple bezier-shadow scene. Output diff: `16620` bytes across a 300x300
  RGBA canvas. First mismatch pixel had `(0,0,0,0)` on Graphite and `(255,255,0,1)` on Ganesh,
  confirming Graphite is genuinely dropping low-alpha fringe pixels that Ganesh retains on this
  hardware.
- Current Steer kept state vs Ganesh-Chrome on the primitive fill-only isolate: `30852` bytes.
- Current Steer kept state vs Graphite-Chrome (default): `5155` bytes. Steer is already ~6x
  closer to Graphite than to Ganesh's own output, confirming the MakeWithFilter + SkSL float4 +
  MSL rewrite combination is effectively imitating Graphite.

Remaining direction-honest reading:

- The `5155/3397/2441` residuals are *specifically* the Graphite-vs-Ganesh backend divergence
  that our shader-widening imitation has not yet reproduced. This is now empirically validated,
  not speculated.
- However, "gap is unclosable without switching to Graphite" is *not* proven. The current
  approach has converged at `5155` because its lever set is exhausted, but the gap itself is
  narrower than the natural Graphite-Ganesh gap (16620 on a similar scene), so Ganesh-side work
  further narrowing the gap is still meaningful.
- Next-pass leverage points (none investigated in this pass):
  1. Metal capture on Graphite-Chrome and on Steer to directly compare the issued GPU commands.
  2. Diff `SkBlurMaskFilterImpl.cpp` and the backend-specific `SkImage_*` implementations against
     pristine for Graphite-like tweaks we could add to Ganesh.
  3. Investigate H3 (Metal sampler state mismatch between blur write and blur read) — skipped in
     this pass because the Graphite discovery short-circuited it.
  4. Add Chrome's `SkUserConfig.h` defines (`SK_USE_PADDED_BLUR_UPSCALE`,
     `SK_AVOID_SLOW_RASTER_PIPELINE_BLURS`, `SK_LEGACY_INITWITHPREV_LAYER_SIZING`, etc.) as real
     compile-time flags, not just env-gated runtime checks. The current env-gate version of
     `SK_USE_PADDED_BLUR_UPSCALE` is no-op on the hot path, but a compile-time define may unlock
     interactions that are invisible to the env-gated version.
  5. Switch Steer's native canvas to Graphite/Dawn on macOS. Largest scope. Only guaranteed path
     to byte identity, since the oracle truly uses Graphite.

Baseline preserved at end of pass:

- stroke-only: `3397`
- fill-only: `5155`
- full bezier: `10797`
- rect shadow: `2441`
- `canvas-2d-match.mts`: `10/10 EXACT`
- primary oracle hash: `f9ae75cd7ab4afe2be69de744d449ebd79922a6aa2918352f4e4eeb2ebe5faac`
- Chrome target: `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3` (unchanged)
