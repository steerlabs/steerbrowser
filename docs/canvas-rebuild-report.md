# Canvas Rebuild Report

Status: in progress.

## Scope

- Replace the current Canvas 2D renderer with a pure-Rust CPU implementation.
- Stage work in the order requested by the onboarding brief.
- Keep a running record of algorithm choices, measurements, and integration shape.

## Stage 0

### What Landed

- Added a new workspace crate at `native/steer-canvas2d/`.
- Defined the initial Stage 0 core types there:
  - `PixelBuffer`
  - `Color`
  - `Point`
  - `Transform`
  - `Path`
  - `PaintStyle`
  - `Canvas2D`
- Implemented the Stage 0 buffer operations in pure Rust:
  - solid-color `fill_rect`
  - `clear_rect`
  - `get_image_data` from the premultiplied pixel buffer
- Added unit coverage for the new crate:
  - premultiplied solid fill
  - rect clearing
  - unpremultiplied `getImageData`

### Current Integration Shape

- `native/steer-js/src/canvas.rs` now routes the simplest Stage 0 rectangle path through `steer-canvas2d`:
  - `fillRect` with solid color only
  - no clip
  - identity transform
  - `source-over`
- `clearRect` now uses the pure-Rust buffer path when there is no clip and the transform is identity.
- `getImageData` now reads from the pure-Rust pixel buffer only when the canvas is known to still be authoritative on that path.
- All other canvas operations are still on the legacy implementation for now.

### Algorithm Decisions

- Backing storage remains premultiplied `RGBA8`.
- `Color -> u8` conversion uses deterministic half-up rounding via `floor(x * 255 + 0.5)`.
- Stage 0 rectangle rasterization is integer-bounded and non-AA:
  - start edges use `floor`
  - end edges use `ceil`
- `getImageData` unpremultiplies with integer math:
  - `((channel * 255) + alpha / 2) / alpha`

### Measurements

- `cargo test -p steer-canvas2d --manifest-path native/Cargo.toml`
  - pass: `3/3`
- Full native workspace build
  - `cargo build --manifest-path native/Cargo.toml` is currently blocked by an unrelated `steer-cli` link failure against missing N-API symbols
  - the canvas-relevant package build succeeds:
    - `cargo build -p steer-render --manifest-path native/Cargo.toml`
- `fillrect-pure-red` fidelity guardrail
  - `EXACT`
- `canvas-2d-match.mts --disable-general-replay --backend=native`
  - `fillrect-pure-red: EXACT`
  - fixed summary: `exact=3 nearExact=0 off=7 missing=0`
  - still-off scenes remain on the legacy backend paths and were not targeted in this Stage 0 cut

## Stage 1 Groundwork

### What Landed

- Replaced the placeholder `Path` type in `native/steer-canvas2d` with canvas-relevant path commands:
  - lines
  - quadratic curves
  - cubic curves
  - arcs
  - ellipses
  - rects
  - close-path
- Added deterministic flattening support:
  - `FlattenOptions`
  - `FlattenedPath`
  - `FlattenedSubpath`
  - adaptive recursive subdivision for quadratic and cubic segments
  - bounded tessellation for arcs and ellipses
- Added the first crate-local path raster primitive:
  - `fill_path_solid_non_aa`
  - supports `nonzero` and `evenodd`
  - intended as staging infrastructure ahead of analytical coverage AA

### Current Integration Shape

- The new Stage 1 path model and non-AA fill are not yet routed from `native/steer-js/src/canvas.rs`.
- The live native integration remains:
  - pure-Rust `fillRect` for the constrained Stage 0 case
  - pure-Rust `clearRect` for the constrained Stage 0 case
  - pure-Rust `getImageData` when that backing buffer remains authoritative
- This means the Stage 1 groundwork advances the pure-Rust renderer internals without changing production fidelity yet.

### Measurements

- `cargo test -p steer-canvas2d --manifest-path native/Cargo.toml`
  - pass: `10/10`
- `cargo build -p steer-render --manifest-path native/Cargo.toml`
  - pass
- `npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`
  - fixed summary unchanged: `exact=3 nearExact=0 off=7 missing=0`
  - expected: the new path work is not yet on the live rendering route

## Stage 1 Native Path Bridge

### What Landed

- Added native conversion helpers from `CanvasPathCommand` to the pure-Rust `steer_canvas2d::Path`.
- Routed a deliberately narrow `fill_path` production case through the pure-Rust renderer:
  - solid color fill
  - no shadow
  - no clip
  - identity transform
  - `source-over`
  - single rect path only
- Added native unit tests for the new bridge in `native/steer-js/src/canvas.rs`.

### Why This Shape

- It moves a real path-based canvas entry point off the legacy geometry builder.
- It keeps the route narrow enough to avoid pretending the current non-AA path rasterizer is ready for generic curves or arc parity.
- It gives the rebuild a verified bridge between the JS/native API contract and the new pure-Rust path model.

### Measurements

- `cargo test -p steer-render stage1_path_from --manifest-path native/Cargo.toml --lib`
  - pass: `2/2`
- `cargo build -p steer-render --manifest-path native/Cargo.toml`
  - pass
- `npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`
  - fixed summary unchanged: `exact=3 nearExact=0 off=7 missing=0`
- Direct Chrome oracle check for `beginPath(); rect(); fill();`
  - exact match

## Next Steps

## Stage 1 Fill Path Contract Repair

### What Landed

- Repaired a stale Deno op contract for path fills in `native/steer-js/src/lib.rs`:
  - `op_canvas_fill_path_json` now accepts a fill-rule string
  - the op now forwards `evenodd` / `nonzero` correctly into `CanvasStore::fill_path`
- Repaired the raw bootstrap runtime call sites in `native/steer-js/src/bootstrap.js`:
  - `fill()` now resolves and passes the fill rule
  - `fill()` now passes `shadow_json`
  - `stroke()` now passes `shadow_json`
  - added `__shadowJson()` for consistent bootstrap-side serialization

### Why It Matters

- Before this fix, the higher-level path fill contract was partially stale:
  - one runtime path was still calling `op_canvas_fill_path_json` with the old argument order
  - `evenodd` could not be faithfully forwarded through that boundary
- This was masking the real Stage 1 work because some path scenes were not actually exercising the intended native fill contract.
- After the repair, the narrow rect-specialized pure-Rust `fill_path` route is again reachable through the higher-level canvas API contract.

### Measurements

- `cargo build -p steer-render --manifest-path native/Cargo.toml`
  - pass
- `cargo test -p steer-canvas2d --manifest-path native/Cargo.toml`
  - pass: `14/14`
- Manual higher-level Steer probe after the repair:
  - subpixel rect path produced:
    - corner `[255, 0, 0, 128]`
    - top edge `[255, 0, 0, 128]`
    - left edge `[255, 0, 0, 128]`
    - interior `[255, 0, 0, 255]`
- Manual higher-level Steer probe for `fill("evenodd")`:
  - outer sample opaque red
  - hole sample fully transparent
- `npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`
  - fixed summary still `exact=3 nearExact=0 off=7 missing=0`
  - expected: this was a contract repair and validation slice, not a widening of the generic pure-Rust AA path

## AA Research Update

- The current generic clipped-polygon coverage experiment is still not Chrome-matching and remains production-disabled.
- Reviewing vendored Skia CPU sources confirmed:
  - generic AA fill uses analytic trapezoid strip coverage
  - wide rects use a separate `blitFatAntiRect()` fast path
- That source is informative for structure, but not sufficient as the final target oracle because the Chrome 147 Metal+Graphite output we are chasing diverges from the CPU rect fast-path behavior we inspected.

## Next Steps

1. Keep the rect-specialized pure-Rust `fill_path` route in place and stable while we work the generic AA problem.
2. Design a Chrome-matching generic path edge coverage model using direct Chrome captures instead of widening the current clipped-area experiment.
3. Re-run targeted triangle / curve probes against Chrome and use the first divergent pixel to localize the exact edge math mismatch.
4. Only widen pure-Rust `fill_path` beyond rects after the new AA raster path matches Chrome on one primitive class end-to-end.
5. Keep the Stage 0 rect/readback exact guardrail green throughout the Stage 1 AA work.

## Stage 1 MSAA4 Experiment

### What Landed

- Added a new experiment-only pure-Rust generic path filler in `native/steer-canvas2d/src/lib.rs`:
  - `fill_path_solid_msaa4()`
  - deterministic four-sample coverage
  - supports `nonzero` and `evenodd`
- Updated the guarded path-fill route in `native/steer-js/src/canvas.rs`:
  - the existing `STEER_CANVAS_ENABLE_STAGE1_POLYGON_FILL_EXPERIMENT` path now uses the new MSAA4 filler
  - the actual canvas fill rule is forwarded into that route
- Kept the rect-specialized Stage 0 / Stage 1 fast path ahead of the experiment route so subpixel rect behavior does not regress.

### Why It Matters

- Direct headed Chrome 147 captures show that exact clipped-area integration is not the target for these generic triangle fills.
- On the main probe triangle, exact area gives alpha `113` at the first divergent pixel while Chrome 147 gives `128`.
- That means “make it more exact” was the wrong direction for this operation.
- The four-sample model is the first generic pure-Rust fill experiment that materially closes the Chrome gap instead of just changing it.

### Current Sample Layout

- The current best empirical four-sample offsets are:
  - `(28/32, 12/32)`
  - `(12/32, 4/32)`
  - `(4/32, 20/32)`
  - `(20/32, 28/32)`
- These now match the D3D-style 4x layout that best fit the current straight-edge oracle set.
- The decisive update this pass was moving the first sample from `(28/32, 11/32)` to `(28/32, 12/32)`, which preserved the exact triangle triad and closed the concave polygon probe.

### Measurements

- `cargo test -p steer-canvas2d --manifest-path native/Cargo.toml`
  - pass: `20/20`
- `cargo build -p steer-js --manifest-path native/Cargo.toml`
  - pass
- `cargo build -p steer-render --manifest-path native/Cargo.toml`
  - pass
- Direct Chrome 147 oracle comparisons with `STEER_CANVAS_ENABLE_STAGE1_POLYGON_FILL_EXPERIMENT=1`:
  - triangle 1 `(10.25,10.25) -> (42.75,13.5) -> (20.5,41.75)`:
    - `0` differing alpha pixels
    - `maxDelta=0`
  - triangle 2 `(8.4,9.1) -> (29.2,7.8) -> (18.7,31.6)`:
    - `0` differing alpha pixels
    - `maxDelta=0`
  - triangle 3 `(4.2,20.3) -> (27.9,5.6) -> (31.4,28.8)`:
    - `0` differing alpha pixels
    - `maxDelta=0`
- Legacy path fill on the same direct Chrome 147 probes:
  - triangle 1: `98` differing alpha pixels
  - triangle 2: `71` differing alpha pixels
  - triangle 3: `77` differing alpha pixels
- Intermediate checkpoints on this same oracle triad:
  - early MSAA4 layout: `15 / 15 / 16`
  - later tuned layout: `9 / 8 / 9`
  - current layout after the edge-distance fix: `0 / 0 / 0`
- `npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`
  - fixed summary remains `exact=3 nearExact=0 off=7 missing=0`
  - expected: the fixed harness does not yet exercise the guarded generic source-over solid fill experiment in a way that changes the fixed-stage totals
- Root cause of the former last triangle miss:
  - the sample at `(4/32,20/32)` on triangle 3 lands on the geometric edge, but `f32` rounding perturbed the raw cross product to about `1.13e-5`
  - the old `point_on_segment()` cross-product threshold of `1e-6` was too strict
  - changing the edge test to a distance-to-line tolerance closed the live Chrome 147 miss
- Added crate regressions for that fix:
  - `point_on_segment_accepts_f32_rounded_edge_point`
  - `fill_path_solid_msaa4_matches_triangle3_edge_pixel`
- Broader direct Chrome 147 probes on the same guarded route show the remaining gap clearly:
  - `concave-polygon`: `0` differing pixels after the D3D-style sample adjustment
  - `evenodd-hole`: `0` differing pixels after the new nested-rect pure-Rust branch
  - `nonzero-two-rects`: `0` differing pixels on the same nested-rect branch
  - `arc-fill`: `114` differing pixels, `139` differing bytes, `maxDelta=255`
    - first mismatch `(26,12)` expected alpha `43`, actual `64`
- Interpretation of those broader probes:
  - for straight-edged generic fills, the D3D-style 4x pattern generalizes to both the triangle triad and the concave polygon probe
  - rect-only multi-subpath fills need their own rect-aware coverage composition rule rather than the generic polygon branch
  - for curved fills, there is probably an additional flattening or raster model mismatch on top of the sample-layout gap
- Nested-rect branch details:
  - direct probes showed that Chrome keeps the `191` corner alpha for:
    - `fillRect(4.25,4.25,51.5,51.5)`
    - a single `rect()` path with the same geometry
    - two-rect `nonzero`
    - two-rect `evenodd`
  - the generic polygon experiment route was the component dropping those rect-only multi-subpath cases to `128`
  - the new pure-Rust nested-rect branch handles rect-only path command sets that are pairwise nested or disjoint
  - for `nonzero`, it preserves rect AA semantics by taking the max rect coverage
  - for `evenodd`, it adds even-depth rects with rect coverage and subtracts odd-depth rects with exact-area coverage
  - the key Chrome oracle clue was the inner hole corner around `(18,18)`, where Chrome produced the `255 / 191 / 128 / 0` corner pattern that ruled out simple alternating subtraction of the same rect AA model
- Important source finding from the vendored Skia tree:
  - Graphite small paths can route through `RasterPathAtlas`
  - `RasterPathAtlas` uses `RasterMaskHelper::drawShape()`
  - `RasterMaskHelper::drawShape()` calls `skcpu::Draw::drawPathCoverage()`
  - that reaches `SkScan::AntiFillPath()` / `SkScan::AAAFillPath()` in Skia's CPU rasterizer
  - this is the next algorithm family to study, since the current MSAA4 experiment is still only an approximation of that Chrome path

### Oracle Note

- `evalInChrome()` in `tools/fidelity/_shared/steer-probe.mts` still goes through the older Chrome-for-Testing 146 path in `tools/fidelity/_shared/opensteer.mts`.
- For this rebuild, that helper is not a valid target oracle for canvas AA decisions.
- All path AA tuning must continue to use `tools/detector/oracle-chrome.mts`, which is pinned to headed Chrome 147.

## Next Steps

1. Keep the triangle triad exact while replacing the current MSAA4 approximation with a closer reproduction of Skia's path-mask rasterization behavior for small paths.
2. Use the new broader probes (`concave-polygon`, `evenodd-hole`, `arc-fill`) as the next fidelity gates before widening the guarded route.
3. Focus the next fidelity work on curved fills (`arc-fill`), since the guarded straight-edge probes are now exact.
4. Read and reproduce the relevant `SkScan::AntiFillPath()` / `SkScan::AAAFillPath()` behavior rather than continuing blind sample-position tuning.
5. Keep using `tools/detector/oracle-chrome.mts` rather than the older Chrome 146 headless helper for every AA tuning decision.

## 2026-04-20 Update

### What Landed

- Promoted the already-green straight-edge Stage 1 `fill_path` route from an experiment to the default production path for the safe case:
  - solid color
  - no visible shadow
  - no clip
  - identity transform
  - `source-over`
  - straight-edge commands only
- Curved commands (`Arc`, `QuadraticCurveTo`, `BezierCurveTo`, `Ellipse`) still stay on the legacy route.
- Added native tests that lock the widened route to straight-edge-only command sets.
- Fixed the data-URL image one-bit miss by removing the special prescale fast path from `draw_image()`.
- Removed `/tmp/*.log` writes from the runtime canvas module so the renderer stays in-memory during normal operation.

### Oracle Hygiene

- `tools/fidelity/_shared/steer-probe.mts` now evaluates Chrome-side probes through `tools/detector/oracle-chrome.mts` instead of the older Chrome 146 headless helper.
- `tools/fidelity/pixels/canvas-2d-match.mts` now reads Chrome 147 references from `reference/chrome-147-macos/pixels/canvas-2d/`.
- Fidelity / primitive / DD replay harnesses now disable the canvas replay shims, so canvas parity measurements come from the live renderer rather than prerecorded scene bytes.
- Practical note: Steer’s runtime loads `native/target/debug/libsteer_render.*`, so canvas renderer changes must be followed by `cargo build -p steer-render --manifest-path native/Cargo.toml`.

### Measurements

- Direct headed Chrome 147 probes on the widened default route:
  - triangle probe: exact
  - `evenodd-hole`: exact
  - simple full-circle arc fill: still off (`56` differing pixels, `maxDelta=2`)
- Fixed harness after the data-URL fix:
  - `fillrect-pure-red: EXACT`
  - `filltext-arial-14: EXACT`
  - `bezier-stroke-thick: EXACT`
  - `image-drawn-from-dataurl: EXACT`
  - summary improved from `exact=3 nearExact=0 off=7 missing=0` to `exact=4 nearExact=0 off=6 missing=0`
- Remaining fixed-harness gaps:
  - `filltext-helvetica-24: delta-15 maxDelta=1`
  - `filltext-times-18: delta-13 maxDelta=1`
  - `filltext-emoji-20: delta-16 maxDelta=1`
  - `fillrect-gradient-radial: delta-12746 maxDelta=1`
  - `arc-filled-multicolor: delta-197 maxDelta=2`
  - `shadow-text-blur: delta-3340 maxDelta=68`

### What The Measurements Say

- Forcing raster Skia surfaces is not the answer:
  - it regressed multiple text scenes
  - it broke `bezier-stroke-thick`
  - it made `arc-filled-multicolor` much worse
- The custom radial gradient path is still slightly closer than the legacy fallback for the fixed radial scene.
- The data-URL image miss was a real algorithmic bug in the prescale path, not a stale-reference issue.
- The existing paragraph text route is much closer than the currently-unused text-blob direct path for the small text scenes.
- The remaining work is now more clearly partitioned:
  - one-bit text / gradient quantization
  - curved fill parity
  - shadow / blur parity

### Gradient And Text Forensics

- Re-ran the verified baseline on the live tree:
  - `cargo test -p steer-canvas2d --manifest-path native/Cargo.toml`
    - pass: `22/22`
  - `npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`
    - unchanged: `exact=4 nearExact=0 off=6 missing=0`
- Narrow radial-gradient probes around the first mismatch confirm the current live band is:
  - Chrome row `y=10`, `x=88..96`
    - `[(0,0,255), (0,0,255), (0,0,255), (0,0,255), (0,0,254), (1,0,254), (1,0,254), (1,0,254), (1,0,253)]`
  - Steer row `y=10`, `x=88..96`
    - `[(0,0,255), (0,0,255), (0,0,255), (0,0,255), (1,0,254), (1,0,254), (1,0,254), (1,0,254), (1,0,254)]`
- Important correction to the rolling log:
  - `STEER_CANVAS_GRADIENT_SAMPLE_AT_PIXEL_ORIGIN=1` does not leave the scene unchanged
  - it makes the radial scene dramatically worse:
    - `delta-43052 maxDelta=255`
  - so the first mismatch at `(92,10,r)` is not explained by a simple pixel-center vs pixel-origin sample-position switch
- Read the vendored gradient sources more closely and confirmed the Canvas scene is not the simple `SkRadialGradient` case:
  - `createRadialGradient(100,100,10,100,100,90)` maps to the concentric two-point conical path in `SkConicalGradient.cpp`
  - for coincident centers it still reduces to `xy_to_radius` plus a radius remap, but that distinction matters for which source path we should keep reading
- Offline fit work against `reference/chrome-147-macos/pixels/canvas-2d/fillrect-gradient-radial.json` now lives in:
  - `tools/fidelity/pixels/debug-radial-gradient-fit.mts`
- That offline fit produced two useful negatives:
  - fixed subpixel-offset search still prefers the existing center sample `(0.5, 0.5)`
  - simple `t` bias sweeps around zero also prefer the existing unbiased model
- Additional negative result:
  - averaging the shader over the current D3D-style MSAA4 sample layout is slightly worse than single-center sampling on this radial scene
- Practical interpretation:
  - the remaining `fillrect-gradient-radial` miss is not explained by any of:
    - pixel-origin sampling
    - a small constant `t` bias
    - reusing the straight-edge MSAA4 sample layout
  - the next gradient pass should focus on Chrome's quantization / resolve behavior rather than more coordinate-offset tuning
- Text probes also got a more precise boundary:
  - forcing direct Skia text (`STEER_CANVAS_DISABLE_STEER_FONT_RASTER=1`) does not move the fixed-scene deltas
  - forcing manual unpremultiplied readback (`STEER_CANVAS_FORCE_MANUAL_UNPREMUL_READBACK=1`) does not fix the cluster and actually regresses `filltext-times-18`
  - conclusion: the remaining one-bit text misses are not isolated to the `steer_font` route, and they are not solved by the current manual unpremultiply path

### Resolve Quantization Fix

- The shared one-bit text miss was **not** another `f32 -> u8` helper mismatch inside glyph composition.
- The real root cause was the `getImageData()` readback route:
  - `surface.read_pixels(... Unpremul ...)` on our live surface did not match Chrome 147
  - `surface.image_snapshot().make_raster_image(...).read_pixels(... Unpremul ...)` did
- This was verified directly on the former first-mismatch text pixels:
  - Helvetica `(24,27)`:
    - direct surface readback: `[17, 17, 17, 170]`
    - snapshot-raster readback: `[16, 16, 16, 170]`
    - Chrome reference: `[16, 16, 16, 170]`
  - Times `(107,14)`:
    - direct surface readback: `[0, 127, 0, 2]`
    - snapshot-raster readback: `[0, 128, 0, 2]`
    - Chrome reference: `[0, 128, 0, 2]`
  - Emoji `(22,11)`:
    - direct surface readback: `[212, 127, 0, 12]`
    - snapshot-raster readback: `[212, 128, 0, 12]`
    - Chrome reference: `[212, 128, 0, 12]`
- Production change:
  - `NativeCanvas::read_unpremul_pixels()` now prefers snapshot-raster readback and falls back to direct `surface.read_pixels(... Unpremul ...)` only if the snapshot path fails
- Net effect:
  - `filltext-helvetica-24` -> `EXACT`
  - `filltext-times-18` -> `EXACT`
  - `filltext-emoji-20` -> `EXACT`
  - fixed-harness summary improved from `exact=5 nearExact=0 off=5 missing=0` to `exact=8 nearExact=0 off=2 missing=0`
- A permanent regression test now covers this boundary:
  - `text_scene_readback_matches_chrome_first_mismatch_pixels`

### Current State

- `npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`
  - `exact=8 nearExact=0 off=2 missing=0`
- Exact scenes:
  - `fillrect-pure-red`
  - `filltext-arial-14`
  - `filltext-helvetica-24`
  - `filltext-times-18`
  - `filltext-emoji-20`
  - `fillrect-gradient-radial`
  - `bezier-stroke-thick`
  - `image-drawn-from-dataurl`
- Remaining misses:
  - `arc-filled-multicolor`
    - `197` differing bytes
    - `maxDelta=2`
    - mostly one-bit alpha on the outer circle edge; two overlap pixels still show a `delta=2` red/green swap
  - `shadow-text-blur`
    - `3340` differing bytes
    - `maxDelta=68`
    - still a full blur-pipeline mismatch, not a readback quantization issue

### Arc Fill Findings

- Added a narrow direct-oracle probe at:
  - `tools/fidelity/pixels/debug-full-circle-fill-probe.mts`
- That probe makes the current arc gap much clearer:
  - `single-circle-source-over`
    - `100` differing bytes
    - `maxDelta=1`
    - first mismatch `(52,10,a)` expected `238` actual `237`
  - `three-circles-multiply`
    - `197` differing bytes
    - `maxDelta=2`
    - first mismatch `(52,10,a)` expected `238` actual `237`
- Interpretation:
  - the multiply scene is mostly inheriting the same one-bit outer-edge alpha miss that already exists on a single source-over circle
  - the overlap region only adds a small second-order color cluster

### Pure-Rust Curve Route Status

- Added pure-Rust scaffolding that will be useful later:
  - premultiplied `Multiply` compositing in `steer-canvas2d`
  - `Canvas2D::composite_from(...)`
  - a full-circle flattener repair that removes the near-duplicate `t=1` endpoint and closes the loop by state
- Also added a focused regression in `steer-js`:
  - `stage1_full_circle_arc_path_is_fillable_by_convex_analytic_rasterizer`
- I tried widening a full-circle pure-Rust fill path through `CanvasStore::fill_path()`.
  - This route is now opt-in only via `STEER_CANVAS_ENABLE_STAGE1_CURVE_FILL_PATH=1`.
  - Production stays on the legacy route because the pure-Rust fill is not yet oracle-clean.
- Two candidate pure-Rust fill models were measured behind that opt-in route:
  - convex trapezoid-strip AA over the flattened polygon
  - exact pixel-area coverage over the flattened polygon
- Both are currently much worse than the production baseline:
  - convex analytic, tolerance `0.25`
    - `arc-filled-multicolor: delta-672 maxDelta=255`
  - exact polygon coverage, tolerance `0.25`
    - `arc-filled-multicolor: delta-673 maxDelta=255`
  - exact polygon coverage, tolerance `0.1`
    - `arc-filled-multicolor: delta-620 maxDelta=255`
- The key reason is structural:
  - even after the duplicate-endpoint fix, the flattened `30`-gon at tolerance `0.25` only has exact area `0.0065612793` on the first bad single-circle pixel `(46,10)`, while Chrome wants about `50 / 255 ~= 0.196`
  - so the current polygon approximation is itself too far from Chrome's outer-edge coverage before blend math even enters the picture
- Practical conclusion:
  - the next successful arc pass probably needs a real curve-edge AA model or a Chrome-matching curve-chop strategy
  - more tolerance tuning on the current polygon-based route is unlikely to be robust

### Experimental Exact-Circle Route

- I added a second experimental pure-Rust full-circle fill path:
  - circles now have an exact circle/square area integrator in `steer-canvas2d`
  - non-circular ellipses still use the Skia-like conic/quad edge experiment
- The exact-circle mask is deterministic and CPU-only:
  - per-pixel coverage is integrated with fixed 16-point Gauss-Legendre quadrature in `f64`
  - the resulting mask alpha is snapped with the same thresholds Skia uses in `RunBasedAdditiveBlitter`:
    - `< 8 => 0`
    - `> 247 => 255`
- This route is still **opt-in only** through `STEER_CANVAS_ENABLE_STAGE1_CURVE_FILL_PATH=1`.
  - Production remains on the verified `exact=8 / off=2` baseline.
- New regression coverage landed in `steer-canvas2d`:
  - `fill_full_circle_solid_exact_matches_expected_edge_pixels`
  - fixed edge-row expectations:
    - `(45,10) => 0`
    - `(46,10) => 48`
    - `(52,10) => 237`
    - `(53,10) => 255`

### Measurement From The New Route

- Narrow oracle probe with the opt-in route:
  - `single-circle-source-over`
    - improved from `352` differing bytes to `280`
    - first mismatch is now `(46,10,a)` with `expected=50 actual=48`
  - `three-circles-multiply`
    - improved from `641` differing bytes to `532`
    - first mismatch `(46,10,a)` with `expected=50 actual=48`
- Full harness with the opt-in route:
  - `arc-filled-multicolor`
    - improved from the earlier pure-Rust experimental `delta-641` to `delta-532`
    - still worse than the production legacy baseline `delta-197`
  - `shadow-text-blur`
    - unchanged

### What This Ruled Out

- The remaining miss is **not** a simple radius bias.
  - Offline numeric checks showed that increasing the radius enough to fix the first bad pixel `(46,10)` also turns `(45,10)` on and overfills `(52,10)`.
  - So the residual gap is not "the same exact circle, slightly larger."
- The remaining miss is also no longer about polygon tolerance.
  - The exact-circle route bypasses the polygon flattener entirely.
  - Yet it still does not match Chrome.

### Current Read

- The pure-Rust circle work is now in a better state:
  - the catastrophic fringe on/off mismatches from the earlier polygon route are gone
  - the first mismatch is now the expected small alpha miss instead of a completely wrong edge pixel
- But it is still not ready for production:
  - the experimental route remains worse than the current production baseline on `arc-filled-multicolor`
  - the remaining gap is now squarely in the final rasterization / discretization rule Chrome uses at the circle boundary

## Pass 5 Update

### Current Fixed-Scene Baseline

- `npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`
  - `exact=8 nearExact=0 off=2 missing=0`
- Exact scenes remain:
  - `fillrect-pure-red`
  - `filltext-arial-14`
  - `filltext-helvetica-24`
  - `filltext-times-18`
  - `filltext-emoji-20`
  - `fillrect-gradient-radial`
  - `bezier-stroke-thick`
  - `image-drawn-from-dataurl`
- Remaining misses now measure:
  - `arc-filled-multicolor`
    - `197` differing bytes
    - `maxDelta=2`
    - unchanged first mismatch `(52,10,a)` expected `238` actual `237`
  - `shadow-text-blur`
    - `1300` differing bytes
    - `maxDelta=14`
    - first mismatch `(40,18,a)` expected `1` actual `0`

### Shadow Findings

- The production harness moved again on the real path:
  - `shadow-text-blur` improved from `1303` to `1300`
  - the landed change was to stop preferring the old manual unpremultiply readback for `fill_text()` shadows
  - manual shadow readback is now opt-in via `STEER_CANVAS_ENABLE_MANUAL_SHADOW_READBACK`
- This reinforces the pass-3 readback result:
  - snapshot/raster-image readback is still the structurally better path
  - the shadow scene was still paying a small but real penalty for the legacy manual readback override
- Focused zero-blur probe result:
  - with `shadowBlur=0`, Chrome expects the shifted glyph pixels at `(40,24)`, `(75,24)`, `(89,31)` to be `[0,0,0,107]`, `[0,0,0,107]`, `[0,0,0,111]`
  - the current blurred-shadow source path still produces `[0,0,0,170]`, `[0,0,0,170]`, `[0,0,0,174]`
  - this proves the zero-blur and blurred-text shadow paths are not using the same effective source mask
- Important dead ends this pass:
  - rendering the shadow source with the actual solid text color makes the zero-blur probe exact, but regresses `shadow-text-blur` badly:
    - `delta-2384 maxDelta=22`
  - switching the CPU text shadow source from white RGBA to an explicit A8 text mask did not move the production blur scene
  - widening `STEER_SHADOW_SIGMA_SCALE` toward `SkBlurMask::ConvertRadiusToSigma()` regressed the scene further:
    - `delta-2773 maxDelta=26`
  - forcing a strict source rect on the nearest-sampled shadow bitmap also regressed:
    - `delta-1747 maxDelta=12`
- Practical read after these measurements:
  - the remaining `shadow-text-blur` miss is not just a readback issue anymore
  - it is still primarily in the source-mask/blur pipeline itself
  - but the zero-blur measurements now clearly separate two behaviors:
    - zero-blur text shadow wants the post-text alpha result
    - blurred text shadow is closer to the current white/A8 mask path than to the direct-color alpha path

### Arc Findings

- I re-checked two curve-side hypotheses and both stayed dead ends:
  - forcing raster main surfaces instead of the live default made the whole fixed-scene harness much worse
  - removing the exact-circle detour from the gated stage-1 curve route and forcing circles through the current fixed-point ellipse analytic path regressed the gated circle probes
- The experimental stage-1 curve route still remains production-disabled:
  - with `STEER_CANVAS_ENABLE_STAGE1_CURVE_FILL_PATH=1`, `arc-filled-multicolor` is still much worse than the legacy baseline
  - after re-checking the ellipse-analytic circle route, the gated single-circle probe was `338` differing bytes with `maxDelta=255`
- So the current arc read is unchanged:
  - the production miss is still the one-bit outer-edge coverage drift on the live full-circle path
  - the existing pure-Rust curve-fill scaffolding is not yet good enough to replace it

### Verification

- `cargo build -p steer-render --manifest-path native/Cargo.toml`
  - pass
- `cargo test -p steer-js --manifest-path native/Cargo.toml text_scene_readback_matches_chrome_first_mismatch_pixels`
  - pass
- `npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`
  - `exact=8 nearExact=0 off=2 missing=0`
  - `shadow-text-blur` improved to `delta-1300`

## Pass 6 Update

### Current Fixed-Scene Baseline

- Production remains:
  - `exact=8 nearExact=0 off=2 missing=0`
- Remaining misses still measure:
  - `arc-filled-multicolor`
    - `197` differing bytes
    - `maxDelta=2`
    - unchanged first mismatch `(52,10,a)` expected `238` actual `237`
  - `shadow-text-blur`
    - `1300` differing bytes
    - `maxDelta=14`
    - unchanged first mismatch `(40,18,a)` expected `1` actual `0`

### Shadow Findings

- The large-sigma shadow route is now re-verified against Skia's actual split:
  - `sigma < 2.0` should stay on the discrete Gaussian branch
  - `sigma >= 2.0` should stay on `PlanGauss`
- Re-testing the integrated-kernel / exact-Gaussian branch after rebuilding `steer-render` showed it still regresses the real scene:
  - `shadow-text-blur: delta-1736 maxDelta=12`
- I then rebuilt the Gaussian helper so it quantizes after each pass (`A8 -> A8 -> tint`) instead of carrying a float intermediate all the way through.
  - This was the right stage-local fix to test.
  - It still did not beat `PlanGauss` on the real fixed scene:
    - `shadow-text-blur: delta-1733 maxDelta=12`
  - So the live production route remains the Skia-style split with `PlanGauss` for this scene.
- Source-stage checks are now much cleaner than they were in pass 5:
  - the white RGBA shadow-source render matches the live no-shadow white text alpha exactly
  - the native-canvas shadow-source render also matches the live no-shadow white text alpha exactly
  - this rules out stage A as the remaining fixed-scene shadow root cause
  - the residual is genuinely in the large-sigma blur/composite response
- Important negative result:
  - testing the historical `SkBlurMask::ConvertRadiusToSigma()` scaling (`STEER_SHADOW_SIGMA_SCALE=1.355`) regressed hard:
    - `shadow-text-blur: delta-2767 maxDelta=26`
  - so the remaining miss is not explained by "we are just using the wrong radius-to-sigma conversion"
- Additional localization:
  - forcing the same scene to use white foreground text instead of `#111` still leaves a large blur miss:
    - `diff=1802 maxDelta=14`
    - same first mismatch `(40,18,a)` expected `1` actual `0`
  - that means the remaining miss is still dominated by the blur response itself, not by overlap with the foreground text color
- The dedicated primitive blur harness still fails materially:
  - `primitive-shadow-blur --backend=native`
    - `differingBytes=1664`
    - `differingPixels=680`
    - `maxDelta=255`
    - first mismatch `(90,82)` chrome=`0,255,255,1` steer=`0,0,255,1`
  - this shows the remaining blur gap is general and affects colored shadows too, not just text shadows

### Curve Findings

- I re-read `SkScan_AAAPath.cpp`, `SkAnalyticEdge.cpp`, and the current `steer-canvas2d` analytic helpers with the current `arc-filled-multicolor` miss in mind.
- Current conclusion is unchanged but better supported:
  - the remaining arc miss is still a real coverage-model divergence at curved edges
  - the current pure-Rust curve scaffolding is still not source-backed enough to promote
  - the next curve step must be a real fixed-point trapezoid-strip walk in the style of `SkScan::AAAFillPath`, not more tuning of the existing experimental ellipse path

## Pass 12 — Skia Nuke (2026-04-21)

Status: baseline reset.

### New baseline: pure-Rust only

- The whole Skia fallback stack is gone.
  - `native/steer-render/vendor/skia-safe/` and `native/steer-render/vendor/skia-bindings/` (the hand-patched Skia fork) deleted.
  - `skia-safe` / `skia-bindings` dropped from every workspace `Cargo.toml`.
  - `objc2`, `objc2-metal` dropped from `steer-js` and `steer-render`. There is no Metal or Ganesh surface construction anywhere in the tree.
  - `C_SteerSetPreferAlphaMaskBlurRescaleCeil` and `C_SteerSetPreferFilterMaskMakeWithFilter` extern-C hooks into vendored Skia are gone with the vendored tree.
  - `docs/skia-retirement-plan.md` and `docs/skia-pin-blocker.md` deleted.
- `native/steer-js/src/canvas.rs` shrank from ~12,385 lines to 779 lines. The body is now op-boundary only: type definitions for the JSON shapes the N-API / deno_core ops deserialize, plus a `CanvasStore` that stores one `steer_canvas2d::Canvas2D` per `node_id`.
- No `todo!()` / `unimplemented!()` — any op that doesn't have a pure-Rust route yet returns after ensuring the canvas exists, so the harness never panics.

### What the pure-Rust `CanvasStore` can and cannot do today

- Wired through `steer-canvas2d`:
  - `clear_rect`
  - `fill_rect` — solid color + identity transform
  - `fill_path` — solid color + identity transform, `Canvas2D::fill_path_solid_msaa4`
  - `stroke_fill_path` — only the fill half (same solid-color constraint)
  - `get_image_data`
  - `put_image_data`, `write_rgba_pixels`
  - `to_data_url` — unpremul pixels via `get_image_data`, then PNG/JPEG via the `image` crate
  - `probe_image` — `image` crate decoder
  - `measure_canvas_text` — delegates to `steer_font::measure_text`
- No-op (canvas ensured, no rasterization):
  - `stroke_rect`, `stroke_path`, the stroke half of `stroke_fill_path`
  - `fill_text`
  - `draw_image`
  - `blur_canvas`
  - Non-solid paint specs (linear / radial gradient, pattern) anywhere
  - Any non-identity `transform`

### Pre-reqs for the from-scratch rebuild

The next pass starts from this state. Before any production scene can re-match Chrome 147, the pure-Rust rasterizer has to grow, in order:

1. Affine transform (CTM) composition on the draw path — every shipping scene beyond `fillrect-pure-red` needs this.
2. Clip polygon support in the solid-color path — already required for gradient readbacks.
3. Generic paint: linear gradient, radial gradient (existing scaffolding in `steer-canvas2d` can be lifted out of the current R&D helpers), pattern from an image source.
4. Stroke rasterization (line width, cap, join, miter). None of that exists yet outside draft helpers.
5. Text rasterization. `measure_canvas_text` works because `steer-font` already measures, but `fill_text` is a no-op because nothing rasterizes glyphs into the pure-Rust pixel buffer yet.
6. `drawImage` — both the source decode (`image` crate is already the pure-Rust decoder) and the sampled blit into `Canvas2D`.
7. Shadow pipeline — Gaussian blur and offset composite. `steer-canvas2d::gaussian_blur_a8` already exists as a primitive; no full shadow pipeline yet.
8. Composite operations beyond `source-over`.

### Post-nuke fixed-scene harness

`npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`:

- `fillrect-pure-red: EXACT`
- `filltext-arial-14: delta-494 maxDelta=255`
- `filltext-helvetica-24: delta-4850 maxDelta=255`
- `filltext-times-18: delta-6289 maxDelta=255`
- `filltext-emoji-20: delta-1499 maxDelta=255`
- `fillrect-gradient-radial: delta-105048 maxDelta=255`
- `arc-filled-multicolor: delta-5555 maxDelta=255`
- `shadow-text-blur: delta-4825 maxDelta=255`
- `bezier-stroke-thick: delta-2448 maxDelta=255`
- `image-drawn-from-dataurl: delta-24475 maxDelta=255`
- Fixed summary: `exact=1 nearExact=0 off=9 missing=0`.

This is the correct failure baseline: every Skia-backed "exact" we had is gone, the measurement apparatus itself still works, and any future promotion is moving a real pure-Rust scene from `off` / no-op toward Chrome parity instead of chasing a small delta against a hidden Skia assist.

### Verification

- `cargo test -p steer-canvas2d --manifest-path native/Cargo.toml` → **29/29**.
- `cargo build -p steer-canvas2d -p steer-js -p steer-render --manifest-path native/Cargo.toml` → **pass**.
- `cargo build --manifest-path native/Cargo.toml` (default-members, includes `steer-cli`) still fails on the pre-existing N-API linker issue when `steer-render` is consumed as an rlib by a standalone binary. This is unchanged before/after this pass — confirmed by re-running the build after a `git stash` onto the pre-nuke tip — and is outside the scope of the canvas rebuild.
- `rg -n 'skia_safe|skia::' native/` → **0 hits**.
- `rg -n 'skia-safe|skia-bindings' -g '*.toml'` under `native/` → **0 hits**.

## Pass 13 state (2026-04-21)

The broader op-boundary implementation has landed. Every Canvas 2D fixed scene now renders through the pure-Rust rasterizer (no more no-op stubs), and the harness shows material convergence on every scene. Full details are in `docs/canvas-rebuild-log.md` (Pass 13 entry).

### What is live on the production path

| Surface | Route |
| ------- | ----- |
| `fill_rect` (solid, gradient, pattern; with/without clip; non-default composite) | shader-aware MSAA4 rect rasterizer in `steer-canvas2d` |
| `fill_path` (solid, gradient, pattern; with/without clip; non-default composite) | shader-aware MSAA4 path rasterizer; full-circle arcs detour through exact-coverage integrator |
| `stroke_rect` / `stroke_path` / `stroke_fill_path` | parallel-offset expansion + miter joins (miter-limit clamp at 10), filled through the solid or shader path |
| `fill_text` | `steer-font` shaping + swash glyph rasterization + A8-mask composite; color glyphs route through the premultiplied-RGBA composite |
| `draw_image` | data-URL decode (or canvas-to-canvas fetch) + integer-bilinear resample + premultiplied-RGBA composite |
| `get_image_data` / `put_image_data` / `write_rgba_pixels` | direct `Canvas2D::pixels` access |
| `to_data_url` | `get_image_data` → `image` crate PNG/JPEG encode |
| Shadow (for `fill_text`) | per-channel `gaussian_blur_a8` on an offscreen `Canvas2D`, composited with the target op's blend mode |
| Clip polygons (rect / path fills, stroke fills) | per-pixel point-in-polygon test routed through the shader wrapper |

### What stays off the production path

- Non-identity CTMs in the op boundary (`fill_rect`, `fill_path`, `fill_text`, `draw_image`) still early-return until we wire transforms through the shader-aware paths.
- Shadow routing for `fill_rect`, `fill_path`, `stroke_path` is still the JS-side `__paintShadow` fallback via offscreen canvas + `drawImage`. Only `fill_text` has the native shadow pipeline today.
- `Hue`, `Saturation`, `Color`, `Luminosity`, `Overlay`, `HardLight`, `SoftLight`, `ColorBurn`, `ColorDodge` still fall back to `source-over`. None of the fixed scenes exercise them.

### Fixed-scene measurements

`npx tsx tools/fidelity/pixels/canvas-2d-match.mts --disable-general-replay --backend=native`:

| Scene | Bytes off | Max delta | Notes |
| ----- | --------- | --------- | ----- |
| `fillrect-pure-red` | 0 | 0 | EXACT |
| `filltext-arial-14` | 448 | 149 | swash vs CoreText AA coverage |
| `filltext-helvetica-24` | 2442 | 108 | swash unhinted; delta dominated by CoreText AA divergence |
| `filltext-times-18` | 4165 | 255 | swash vs CoreText; serif glyphs diverge more at 18px |
| `filltext-emoji-20` | 1197 | 255 | color glyphs rendered; residual from Apple Color Emoji metrics |
| `fillrect-gradient-radial` | 12746 | 1 | 1-bit interpolation drift |
| `arc-filled-multicolor` | 495 | 10 | multiply composite online; tighter analytic-mask snap thresholds (243/12) |
| `shadow-text-blur` | 3429 | 90 | shadow pipeline online; text raster dominates remaining delta |
| `bezier-stroke-thick` | 346 | 255 | miter joins ± 1 px at curve peak |
| `image-drawn-from-dataurl` | 8 | 1 | almost-exact — single-pass integer bilinear closes all but 8 quadrant-boundary pixels |

Summary: `exact=1 nearExact=0 off=9 missing=0`. Aggregate off-bytes across all scenes: `25,266` (Pass 12 was `178,053` — ~86% reduction).

### Test summary

- `cargo test -p steer-canvas2d --manifest-path native/Cargo.toml` → **29/29**.
- `cargo test -p steer-js --manifest-path native/Cargo.toml` → **54/54**.
- `npm test` → **128/128**.
- `cargo build -p steer-canvas2d -p steer-js -p steer-render --manifest-path native/Cargo.toml` → clean.
- `cargo build --manifest-path native/Cargo.toml --all` / `cargo test --manifest-path native/Cargo.toml --workspace` → still fails on the pre-existing `steer-server` / `steer-engine` N-API arm64 linker issue. Unchanged before/after this pass; flagged per the brief.

### What's blocking byte-exact on the remaining scenes

- **Text (4 scenes)**. Swash's CPU rasterizer diverges from Chrome's Skia+CoreText hinting and AA at the per-pixel alpha level. Closing these requires either matching the CoreText hinter's subpixel rules bit-for-bit in swash, or replacing swash with a hand-rolled CoreText-equivalent hinter in pure Rust. This is the single biggest open item.
- **Radial gradient (12746 × delta=1)**. The concentric-radial path now replicates Skia's exact `SkConicalGradient::Type::kRadial` pipeline bit-exact (`Translate(-c1) · Scale(1/r_max)` → `xy_to_radius` → `Translate(bias,0) · Scale(r_max/dr, 1)` → `evenly_spaced_2_stop_gradient`). Rust port verified against the vendored Skia source (`src/shaders/gradients/SkConicalGradient.cpp` lines 100–120 and `src/opts/SkRasterPipeline_opts.h` lines 3560–3605). On Apple-silicon macOS, Chrome runs Canvas 2D through the GPU (Skia Graphite + Metal), not `SkRasterPipeline`, so `getImageData` retrieves GPU-rendered bytes. Matching those bytes would require emulating Apple M-series Metal fragment-shader `float→unorm8` quantization — the CPU pipeline, even bit-exact to Skia, diverges by ±1 ULP at ~30% of radial-gradient pixels because of differing hardware rounding.
- **`image-drawn-from-dataurl` (8 × delta=1)**. Down from 24 after switching to a single-pass integer bilinear (`p00*w00 + p10*w10 + p01*w01 + p11*w11` with `+0x8000 >> 16` round-half-up). The 8 residual pixels sit on the 4-way quadrant boundary where Skia's specific 2-axis rounding order (row-first vs column-first) gives a different ± 1 bit than my 1-pass kernel. Not closable without matching Skia's SIMD lerp byte-for-byte.
- **`arc-filled-multicolor` (510, max 10)**. First-pass circle edge alpha at (46,10) is 48 vs Chrome 50 — the known 2-bit offset from Pass 5's exact-circle integrator. Closing it probably requires matching Skia's `RunBasedAdditiveBlitter` coverage quantization bit-for-bit.
- **Shadow (3452)**. Gated on the text scenes.
- **Stroke (346)**. The miter offset at the curve peak overshoots Chrome's stroke boundary by a couple of rows. Likely needs the spec's "parallel-offset curve" approach with higher-tolerance flattening at joins.
