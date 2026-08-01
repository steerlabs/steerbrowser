#![allow(dead_code, clippy::too_many_arguments, clippy::wrong_self_convention)]

use std::collections::HashMap;
use std::io::Cursor;

use anyhow::{anyhow, Result};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine as _;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::{ColorType, ImageEncoder};
use serde::{Deserialize, Serialize};
use steer_canvas2d::{
    f32_to_f16_to_f32, Canvas2D as CpuCanvas2D, Color as CpuCanvasColor,
    CompositeOperation as CpuCompositeOperation, FillRule as CpuCanvasFillRule,
    FlattenOptions as CpuCanvasFlattenOptions, Path as CpuCanvasPath, Point as CpuCanvasPoint,
};
use steer_font::{
    measure_text, shape_text, FontRequest, FontStyle, GlyphImageKind, TextMeasurement,
};

// ---------------------------------------------------------------------------
// Pixmap — a minimal RGBA8 container exported for `steer-render` consumers.
//
// After the Skia nuke, `native/steer-render/src/lib.rs` no longer shares
// `canvas.rs` via `#[path]`, but this file still re-exports `Pixmap` in case
// external crates reach for it. Everything the renderer needs is here.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct Pixmap {
    width: u32,
    height: u32,
    data: Vec<u8>,
}

impl Pixmap {
    pub fn new(width: u32, height: u32) -> Option<Self> {
        let width = width.max(1);
        let height = height.max(1);
        let len = (width as usize)
            .checked_mul(height as usize)?
            .checked_mul(4)?;
        Some(Self {
            width,
            height,
            data: vec![0; len],
        })
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn data(&self) -> &[u8] {
        &self.data
    }

    pub fn data_mut(&mut self) -> &mut [u8] {
        &mut self.data
    }
}

// ---------------------------------------------------------------------------
// Op-boundary types. These are the serde-facing structs that the N-API
// (`steer-render/src/node_addon.rs`) and deno_core op2 bindings
// (`steer-js/src/lib.rs`) deserialize into.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasTransform {
    pub a: f32,
    pub b: f32,
    pub c: f32,
    pub d: f32,
    pub e: f32,
    pub f: f32,
}

impl Default for CanvasTransform {
    fn default() -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            c: 0.0,
            d: 1.0,
            e: 0.0,
            f: 0.0,
        }
    }
}

impl CanvasTransform {
    fn is_identity(self) -> bool {
        const EPSILON: f32 = 1e-6;
        (self.a - 1.0).abs() <= EPSILON
            && self.b.abs() <= EPSILON
            && self.c.abs() <= EPSILON
            && (self.d - 1.0).abs() <= EPSILON
            && self.e.abs() <= EPSILON
            && self.f.abs() <= EPSILON
    }

    fn apply(self, point: CpuCanvasPoint) -> CpuCanvasPoint {
        CpuCanvasPoint::new(
            self.a * point.x + self.c * point.y + self.e,
            self.b * point.x + self.d * point.y + self.f,
        )
    }

    fn maximum_scale(self) -> f32 {
        (self.a.hypot(self.b)).max(self.c.hypot(self.d)).max(1.0)
    }

    fn inverse(self) -> Option<Self> {
        let determinant = self.a * self.d - self.b * self.c;
        if !determinant.is_finite() || determinant.abs() <= f32::EPSILON {
            return None;
        }
        let inverse_determinant = determinant.recip();
        Some(Self {
            a: self.d * inverse_determinant,
            b: -self.b * inverse_determinant,
            c: -self.c * inverse_determinant,
            d: self.a * inverse_determinant,
            e: (self.c * self.f - self.d * self.e) * inverse_determinant,
            f: (self.b * self.e - self.a * self.f) * inverse_determinant,
        })
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CanvasPaintSpec {
    Color {
        value: String,
    },
    LinearGradient {
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        stops: Vec<CanvasGradientStop>,
    },
    RadialGradient {
        x0: f32,
        y0: f32,
        r0: f32,
        x1: f32,
        y1: f32,
        r1: f32,
        stops: Vec<CanvasGradientStop>,
    },
    Pattern {
        source: CanvasImageSource,
        repetition: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasGradientStop {
    pub offset: f32,
    pub color: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CanvasPathCommand {
    MoveTo {
        x: f32,
        y: f32,
    },
    LineTo {
        x: f32,
        y: f32,
    },
    #[serde(rename_all = "camelCase")]
    Arc {
        x: f32,
        y: f32,
        radius: f32,
        start_angle: f32,
        end_angle: f32,
        anticlockwise: bool,
    },
    BezierCurveTo {
        cp1x: f32,
        cp1y: f32,
        cp2x: f32,
        cp2y: f32,
        x: f32,
        y: f32,
    },
    QuadraticCurveTo {
        cpx: f32,
        cpy: f32,
        x: f32,
        y: f32,
    },
    #[serde(rename_all = "camelCase")]
    Ellipse {
        x: f32,
        y: f32,
        radius_x: f32,
        radius_y: f32,
        rotation: f32,
        start_angle: f32,
        end_angle: f32,
        anticlockwise: bool,
    },
    Rect {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
    },
    ClosePath,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasImageData {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CanvasCompositeOperation {
    #[default]
    SourceOver,
    SourceIn,
    SourceOut,
    SourceAtop,
    DestinationOver,
    DestinationIn,
    DestinationOut,
    DestinationAtop,
    Lighter,
    Screen,
    Overlay,
    Darken,
    Lighten,
    ColorDodge,
    ColorBurn,
    HardLight,
    SoftLight,
    Difference,
    Exclusion,
    Hue,
    Saturation,
    Color,
    Luminosity,
    Multiply,
    Copy,
    Xor,
}

#[derive(Debug, Clone, Copy, Default)]
pub enum CanvasFillRuleMode {
    #[default]
    NonZero,
    EvenOdd,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CanvasImageSource {
    Canvas {
        #[serde(rename = "nodeId")]
        node_id: u32,
    },
    DataUrl {
        src: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasImageMetadata {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasPoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasClipPolygon {
    pub points: Vec<CanvasPoint>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasShadowSpec {
    pub color: String,
    pub blur: f32,
    pub offset_x: f32,
    pub offset_y: f32,
}

#[derive(Debug, Clone)]
pub struct CanvasTextStyle {
    pub families: String,
    pub size_px: f32,
    pub weight: u16,
    pub style: FontStyle,
    pub horizontal_scale: f32,
    pub letter_spacing: f32,
    pub word_spacing: f32,
    pub text_align: String,
    pub text_baseline: String,
}

// ---------------------------------------------------------------------------
// Text measurement. Pure-Rust via steer-font.
// ---------------------------------------------------------------------------

pub fn measure_canvas_text(style: &CanvasTextStyle, text: &str) -> TextMeasurement {
    let request = FontRequest {
        families: style.families.as_str(),
        size_px: style.size_px,
        weight: style.weight,
        style: style.style,
        letter_spacing: style.letter_spacing,
        word_spacing: style.word_spacing,
    };
    measure_text(request, text)
}

// ---------------------------------------------------------------------------
// CanvasStore — per-node Canvas2D storage, all rasterization routed through
// `steer_canvas2d`. Solid-color fill_rect/clear_rect/fill_path are wired to
// the pure-Rust rasterizer; everything else is a safe no-op until the
// Canvas-2D rebuild grows coverage to match.
// ---------------------------------------------------------------------------

#[derive(Default)]
pub struct CanvasStore {
    canvases: HashMap<u32, CpuCanvas2D>,
    /// Per-profile pixel noise seed.
    ///
    /// `toDataURL()` walks the rasterized RGBA buffer and toggles
    /// the LSB of a deterministic subset of bytes derived from this
    /// seed before encoding. Same seed → same perturbation → same
    /// hash within a profile. Different seeds → different
    /// perturbation → different hashes across profiles. The
    /// perturbation is small enough (single LSB per ~32 bytes) that
    /// the visual result is indistinguishable from real Chrome's
    /// GPU-driven sub-pixel variance.
    ///
    /// `0` means "don't perturb" (used by the engine's own
    /// fixture/test paths that need bit-exact rasterization).
    canvas_noise_seed: u64,
}

impl CanvasStore {
    pub fn set_noise_seed(&mut self, seed: u64) {
        self.canvas_noise_seed = seed;
    }
    fn ensure_canvas(&mut self, node_id: u32, width: u32, height: u32) -> &mut CpuCanvas2D {
        let width = width.max(1);
        let height = height.max(1);
        let needs_rebuild = self
            .canvases
            .get(&node_id)
            .map(|canvas| canvas.pixels().width() != width || canvas.pixels().height() != height)
            .unwrap_or(true);
        if needs_rebuild {
            let canvas =
                CpuCanvas2D::new(width, height).expect("canvas pixel buffer dimensions must fit");
            self.canvases.insert(node_id, canvas);
        }
        self.canvases
            .get_mut(&node_id)
            .expect("canvas inserted above")
    }

    pub fn clear_rect(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        x: f32,
        y: f32,
        rect_width: f32,
        rect_height: f32,
        clip_polygons: &[CanvasClipPolygon],
        transform: CanvasTransform,
    ) {
        let (x, y, rect_width, rect_height) = normalize_canvas_rect(x, y, rect_width, rect_height);
        if rect_width <= 0.0 || rect_height <= 0.0 {
            return;
        }
        if transform.is_identity() && clip_polygons.is_empty() {
            let canvas = self.ensure_canvas(node_id, width, height);
            canvas.clear_rect(x, y, rect_width, rect_height);
            return;
        }

        let mut rect_path = CpuCanvasPath::new();
        rect_path.rect(x, y, rect_width, rect_height);
        let rect_path = transform_canvas_path(rect_path, transform);
        let clip_polys = collect_clip_polygons(clip_polygons);
        let clear_color = CpuCanvasColor::from_unpremultiplied_rgba8(0, 0, 0, 255);
        let canvas = self.ensure_canvas(node_id, width, height);
        canvas.fill_path_msaa4_with_shader(
            &rect_path,
            CpuCanvasFillRule::NonZero,
            &|sample_x, sample_y| {
                if clip_contains(&clip_polys, sample_x, sample_y) {
                    clear_color
                } else {
                    CpuCanvasColor::TRANSPARENT
                }
            },
            CpuCanvasFlattenOptions::default(),
            CpuCompositeOperation::DestinationOut,
        );
    }

    #[allow(clippy::too_many_arguments)]
    pub fn fill_rect(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        x: f32,
        y: f32,
        rect_width: f32,
        rect_height: f32,
        paint_spec: &CanvasPaintSpec,
        opacity: f32,
        clip_polygons: &[CanvasClipPolygon],
        composite: CanvasCompositeOperation,
        transform: CanvasTransform,
    ) {
        let (x, y, rect_width, rect_height) = normalize_canvas_rect(x, y, rect_width, rect_height);
        if rect_width <= 0.0 || rect_height <= 0.0 {
            return;
        }
        if !transform.is_identity() {
            let rect_path = [CanvasPathCommand::Rect {
                x,
                y,
                width: rect_width,
                height: rect_height,
            }];
            self.fill_path(
                node_id,
                width,
                height,
                &rect_path,
                CanvasFillRuleMode::NonZero,
                paint_spec,
                opacity,
                None,
                clip_polygons,
                composite,
                transform,
            );
            return;
        }
        let composite_cpu = to_cpu_composite(composite);
        let resolved_shader = self.resolve_paint_shader(paint_spec, opacity);
        let canvas = self.ensure_canvas(node_id, width, height);
        if clip_polygons.is_empty() {
            if let Some(color) = solid_color_from_paint(paint_spec, opacity) {
                if matches!(composite_cpu, CpuCompositeOperation::SourceOver) {
                    canvas.fill_rect_solid(x, y, rect_width, rect_height, color);
                    return;
                }
                canvas.fill_rect_with_shader(
                    x,
                    y,
                    rect_width,
                    rect_height,
                    &|_sx, _sy| color,
                    composite_cpu,
                );
                return;
            }
            if let Some(shader) = resolved_shader {
                fill_rect_shaded(
                    canvas,
                    x,
                    y,
                    rect_width,
                    rect_height,
                    &shader,
                    composite_cpu,
                );
            }
            return;
        }
        let clip_polys = collect_clip_polygons(clip_polygons);
        if let Some(color) = solid_color_from_paint(paint_spec, opacity) {
            canvas.fill_rect_with_shader(
                x,
                y,
                rect_width,
                rect_height,
                &|sx, sy| {
                    if clip_contains(&clip_polys, sx, sy) {
                        color
                    } else {
                        CpuCanvasColor::TRANSPARENT
                    }
                },
                composite_cpu,
            );
            return;
        }
        if let Some(shader) = resolved_shader {
            canvas.fill_rect_with_shader(
                x,
                y,
                rect_width,
                rect_height,
                &|sx, sy| {
                    if clip_contains(&clip_polys, sx, sy) {
                        shader.sample(sx, sy)
                    } else {
                        CpuCanvasColor::TRANSPARENT
                    }
                },
                composite_cpu,
            );
        }
    }

    fn resolve_paint_shader(
        &self,
        paint_spec: &CanvasPaintSpec,
        opacity: f32,
    ) -> Option<PaintShader> {
        match paint_spec {
            CanvasPaintSpec::Pattern { source, repetition } => {
                let pixels = self.load_image_source_pixels(source)?;
                PaintShader::from_pattern(pixels, repetition.as_str(), opacity)
            }
            _ => PaintShader::from_spec(paint_spec, opacity),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn stroke_rect(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        x: f32,
        y: f32,
        rect_width: f32,
        rect_height: f32,
        paint_spec: &CanvasPaintSpec,
        line_width: f32,
        line_dash: &[f32],
        line_dash_offset: f32,
        opacity: f32,
        shadow_spec: Option<&CanvasShadowSpec>,
        clip_polygons: &[CanvasClipPolygon],
        composite: CanvasCompositeOperation,
        transform: CanvasTransform,
    ) {
        let rect_path = vec![
            CanvasPathCommand::MoveTo { x, y },
            CanvasPathCommand::LineTo {
                x: x + rect_width,
                y,
            },
            CanvasPathCommand::LineTo {
                x: x + rect_width,
                y: y + rect_height,
            },
            CanvasPathCommand::LineTo {
                x,
                y: y + rect_height,
            },
            CanvasPathCommand::ClosePath,
        ];
        self.stroke_path(
            node_id,
            width,
            height,
            &rect_path,
            paint_spec,
            line_width,
            line_dash,
            line_dash_offset,
            opacity,
            shadow_spec,
            clip_polygons,
            composite,
            transform,
        );
    }

    #[allow(clippy::too_many_arguments)]
    pub fn fill_path(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        commands: &[CanvasPathCommand],
        fill_rule: CanvasFillRuleMode,
        paint_spec: &CanvasPaintSpec,
        opacity: f32,
        shadow_spec: Option<&CanvasShadowSpec>,
        clip_polygons: &[CanvasClipPolygon],
        composite: CanvasCompositeOperation,
        transform: CanvasTransform,
    ) {
        let path = transform_canvas_path(build_canvas_path(commands), transform);
        let inverse_transform = if transform.is_identity() {
            None
        } else {
            transform.inverse()
        };
        let fill_rule_cpu = to_canvas_fill_rule(fill_rule);
        let composite_cpu = to_cpu_composite(composite);
        let resolved_shader = self.resolve_paint_shader(paint_spec, opacity);
        let canvas = self.ensure_canvas(node_id, width, height);
        let clip_polys = collect_clip_polygons(clip_polygons);

        // Shadow runs BEFORE the primitive. The shadow rasterizer draws the
        // path's alpha mask in the shadow color, blurs it, and blits onto the
        // real canvas; the subsequent primitive fill overwrites the shape
        // itself via source-over, leaving only the shadow blur visible around
        // the edges. This mirrors Chrome / Skia's shadow pipeline.
        if let Some(shadow) = shadow_spec {
            if shadow_is_visible(shadow) {
                paint_path_shadow(canvas, &path, fill_rule_cpu, opacity, shadow, composite_cpu);
            }
        }
        if clip_polys.is_empty() {
            if let Some(color) = solid_color_from_paint(paint_spec, opacity) {
                if transform.is_identity() {
                    if let Some((center, radius)) = detect_full_circle_path(commands) {
                        if let Ok(mut scratch) =
                            CpuCanvas2D::new(canvas.pixels().width(), canvas.pixels().height())
                        {
                            if scratch.fill_full_circle_solid_exact(center, radius, color) {
                                canvas.blit_rgba_premultiplied(
                                    0,
                                    0,
                                    scratch.pixels().data(),
                                    scratch.pixels().width(),
                                    scratch.pixels().height(),
                                    composite_cpu,
                                );
                                return;
                            }
                        }
                    }
                }
                canvas.fill_path_solid_msaa4_with_composite(
                    &path,
                    fill_rule_cpu,
                    color,
                    CpuCanvasFlattenOptions::default(),
                    composite_cpu,
                );
                return;
            }
            if let Some(shader) = resolved_shader {
                fill_path_shaded_transformed(
                    canvas,
                    &path,
                    fill_rule_cpu,
                    &shader,
                    composite_cpu,
                    inverse_transform,
                );
            }
            return;
        }
        if let Some(color) = solid_color_from_paint(paint_spec, opacity) {
            canvas.fill_path_msaa4_with_shader(
                &path,
                fill_rule_cpu,
                &|sx, sy| {
                    if clip_contains(&clip_polys, sx, sy) {
                        color
                    } else {
                        CpuCanvasColor::TRANSPARENT
                    }
                },
                CpuCanvasFlattenOptions::default(),
                composite_cpu,
            );
            return;
        }
        if let Some(shader) = resolved_shader {
            canvas.fill_path_msaa4_with_shader(
                &path,
                fill_rule_cpu,
                &|sx, sy| {
                    if clip_contains(&clip_polys, sx, sy) {
                        sample_transformed_shader(&shader, inverse_transform, sx, sy)
                    } else {
                        CpuCanvasColor::TRANSPARENT
                    }
                },
                CpuCanvasFlattenOptions::default(),
                composite_cpu,
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn stroke_path(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        commands: &[CanvasPathCommand],
        paint_spec: &CanvasPaintSpec,
        line_width: f32,
        line_dash: &[f32],
        line_dash_offset: f32,
        opacity: f32,
        shadow_spec: Option<&CanvasShadowSpec>,
        clip_polygons: &[CanvasClipPolygon],
        composite: CanvasCompositeOperation,
        transform: CanvasTransform,
    ) {
        if line_width <= 0.0 {
            self.ensure_canvas(node_id, width, height);
            return;
        }
        let path = build_canvas_path(commands);
        let flattened = path.flatten(CpuCanvasFlattenOptions::default());
        let dashed = dash_flattened_path(&flattened, line_dash, line_dash_offset);
        let stroke_path = transform_canvas_path(build_stroke_path(&dashed, line_width), transform);
        if stroke_path.commands().is_empty() {
            self.ensure_canvas(node_id, width, height);
            return;
        }
        let resolved_shader = self.resolve_paint_shader(paint_spec, opacity);
        let canvas = self.ensure_canvas(node_id, width, height);
        let composite_cpu = to_cpu_composite(composite);
        let clip_polys = collect_clip_polygons(clip_polygons);
        let inverse_transform = if transform.is_identity() {
            None
        } else {
            transform.inverse()
        };

        // Shadow for strokes uses the EXPANDED stroke geometry (the solid
        // region the stroke covers), not the original path. That's how Chrome
        // emits shadow for ctx.stroke(): the shadow sits around the stroke
        // band, not the curve's centerline.
        if let Some(shadow) = shadow_spec {
            if shadow_is_visible(shadow) {
                paint_path_shadow(
                    canvas,
                    &stroke_path,
                    CpuCanvasFillRule::NonZero,
                    opacity,
                    shadow,
                    composite_cpu,
                );
            }
        }
        if let Some(color) = solid_color_from_paint(paint_spec, opacity) {
            if !clip_polys.is_empty() {
                canvas.fill_path_msaa4_with_shader(
                    &stroke_path,
                    CpuCanvasFillRule::NonZero,
                    &|sx, sy| {
                        if clip_contains(&clip_polys, sx, sy) {
                            color
                        } else {
                            CpuCanvasColor::TRANSPARENT
                        }
                    },
                    CpuCanvasFlattenOptions::default(),
                    composite_cpu,
                );
                return;
            }
            canvas.fill_path_solid_msaa4_with_composite(
                &stroke_path,
                CpuCanvasFillRule::NonZero,
                color,
                CpuCanvasFlattenOptions::default(),
                composite_cpu,
            );
            return;
        }
        if let Some(shader) = resolved_shader {
            if clip_polys.is_empty() {
                fill_path_shaded_transformed(
                    canvas,
                    &stroke_path,
                    CpuCanvasFillRule::NonZero,
                    &shader,
                    composite_cpu,
                    inverse_transform,
                );
            } else {
                canvas.fill_path_msaa4_with_shader(
                    &stroke_path,
                    CpuCanvasFillRule::NonZero,
                    &|sx, sy| {
                        if clip_contains(&clip_polys, sx, sy) {
                            sample_transformed_shader(&shader, inverse_transform, sx, sy)
                        } else {
                            CpuCanvasColor::TRANSPARENT
                        }
                    },
                    CpuCanvasFlattenOptions::default(),
                    composite_cpu,
                );
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn stroke_fill_path(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        stroke_commands: &[CanvasPathCommand],
        stroke_paint_spec: &CanvasPaintSpec,
        line_width: f32,
        stroke_opacity: f32,
        stroke_shadow_spec: Option<&CanvasShadowSpec>,
        fill_rule: CanvasFillRuleMode,
        fill_paint_spec: &CanvasPaintSpec,
        fill_opacity: f32,
        fill_shadow_spec: Option<&CanvasShadowSpec>,
        clip_polygons: &[CanvasClipPolygon],
        composite: CanvasCompositeOperation,
        transform: CanvasTransform,
    ) {
        self.stroke_path(
            node_id,
            width,
            height,
            stroke_commands,
            stroke_paint_spec,
            line_width,
            &[],
            0.0,
            stroke_opacity,
            stroke_shadow_spec,
            clip_polygons,
            composite,
            transform,
        );
        self.fill_path(
            node_id,
            width,
            height,
            stroke_commands,
            fill_rule,
            fill_paint_spec,
            fill_opacity,
            fill_shadow_spec,
            clip_polygons,
            composite,
            transform,
        );
    }

    #[allow(clippy::too_many_arguments)]
    pub fn fill_text(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        text: &str,
        x: f32,
        y: f32,
        style: &CanvasTextStyle,
        paint_spec: &CanvasPaintSpec,
        opacity: f32,
        shadow_spec: Option<&CanvasShadowSpec>,
        clip_polygons: &[CanvasClipPolygon],
        composite: CanvasCompositeOperation,
        transform: CanvasTransform,
    ) {
        if text.is_empty() {
            self.ensure_canvas(node_id, width, height);
            return;
        }
        let Some(color) = solid_color_from_paint(paint_spec, opacity) else {
            self.ensure_canvas(node_id, width, height);
            return;
        };

        let canvas = self.ensure_canvas(node_id, width, height);
        let clip_polys = collect_clip_polygons(clip_polygons);
        let composite_cpu = to_cpu_composite(composite);

        if let Some(shadow) = shadow_spec {
            if shadow_is_visible(shadow) && transform.is_identity() && clip_polys.is_empty() {
                paint_text_shadow(canvas, text, x, y, style, opacity, shadow, composite_cpu);
            }
        }

        if transform.is_identity() && clip_polys.is_empty() {
            paint_text_solid(canvas, text, x, y, style, color, composite_cpu);
        } else {
            paint_text_solid_transformed(
                canvas,
                text,
                x,
                y,
                style,
                color,
                composite_cpu,
                transform,
                &clip_polys,
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn draw_image(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        source: &CanvasImageSource,
        sx: u32,
        sy: u32,
        sw: u32,
        sh: u32,
        dx: f32,
        dy: f32,
        dw: u32,
        dh: u32,
        opacity: f32,
        clip_polygons: &[CanvasClipPolygon],
        composite: CanvasCompositeOperation,
        transform: CanvasTransform,
    ) {
        self.ensure_canvas(node_id, width, height);
        if dw == 0 || dh == 0 {
            return;
        }
        let Some(source_pixels) = self.load_image_source_pixels(source) else {
            return;
        };
        if source_pixels.width == 0 || source_pixels.height == 0 {
            return;
        }
        let clamped_sx = sx.min(source_pixels.width);
        let clamped_sy = sy.min(source_pixels.height);
        let source_sw = if sw == 0 {
            source_pixels.width - clamped_sx
        } else {
            sw.min(source_pixels.width - clamped_sx)
        };
        let source_sh = if sh == 0 {
            source_pixels.height - clamped_sy
        } else {
            sh.min(source_pixels.height - clamped_sy)
        };
        if source_sw == 0 || source_sh == 0 {
            return;
        }
        let clamped_sw = source_sw;
        let clamped_sh = source_sh;
        let mut scaled = scale_premultiplied_region(
            &source_pixels.data,
            source_pixels.width,
            source_pixels.height,
            clamped_sx,
            clamped_sy,
            clamped_sw,
            clamped_sh,
            dw,
            dh,
        );
        if opacity < 1.0 {
            apply_premultiplied_opacity(&mut scaled, opacity);
        }
        let canvas = self
            .canvases
            .get_mut(&node_id)
            .expect("canvas ensured above");
        let composite_cpu = to_cpu_composite(composite);
        let clip_polys = collect_clip_polygons(clip_polygons);
        if transform.is_identity() && clip_polys.is_empty() {
            canvas.blit_rgba_premultiplied(
                dx.round() as i32,
                dy.round() as i32,
                &scaled,
                dw,
                dh,
                composite_cpu,
            );
        } else {
            blit_premultiplied_affine(
                canvas,
                &scaled,
                dw,
                dh,
                dx,
                dy,
                transform,
                &clip_polys,
                composite_cpu,
                true,
            );
        }
    }

    fn load_image_source_pixels(&self, source: &CanvasImageSource) -> Option<LoadedImagePixels> {
        match source {
            CanvasImageSource::DataUrl { src } => load_data_image_pixels(src.as_str()),
            CanvasImageSource::Canvas { node_id } => {
                let canvas = self.canvases.get(node_id)?;
                Some(LoadedImagePixels {
                    width: canvas.pixels().width(),
                    height: canvas.pixels().height(),
                    data: canvas.pixels().data().to_vec(),
                })
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn put_image_data(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        image_width: u32,
        image_height: u32,
        image_data: &[u8],
        dx: i32,
        dy: i32,
        dirty_x: i32,
        dirty_y: i32,
        dirty_width: i32,
        dirty_height: i32,
    ) {
        let canvas = self.ensure_canvas(node_id, width, height);
        let canvas_width = canvas.pixels().width();
        let canvas_height = canvas.pixels().height();
        let start_x = dirty_x.max(0).min(image_width as i32);
        let start_y = dirty_y.max(0).min(image_height as i32);
        let end_x = (start_x + dirty_width.max(0)).min(image_width as i32);
        let end_y = (start_y + dirty_height.max(0)).min(image_height as i32);
        let dest = canvas.pixels_mut().data_mut();
        for source_y in start_y..end_y {
            for source_x in start_x..end_x {
                let dest_x = dx + source_x;
                let dest_y = dy + source_y;
                if dest_x < 0
                    || dest_y < 0
                    || dest_x >= canvas_width as i32
                    || dest_y >= canvas_height as i32
                {
                    continue;
                }
                let source_offset =
                    ((source_y as u32 * image_width + source_x as u32) * 4) as usize;
                let dest_offset = ((dest_y as u32 * canvas_width + dest_x as u32) * 4) as usize;
                let alpha = image_data.get(source_offset + 3).copied().unwrap_or(0);
                dest[dest_offset] =
                    premultiply_channel(image_data.get(source_offset).copied().unwrap_or(0), alpha);
                dest[dest_offset + 1] = premultiply_channel(
                    image_data.get(source_offset + 1).copied().unwrap_or(0),
                    alpha,
                );
                dest[dest_offset + 2] = premultiply_channel(
                    image_data.get(source_offset + 2).copied().unwrap_or(0),
                    alpha,
                );
                dest[dest_offset + 3] = alpha;
            }
        }
    }

    pub fn write_rgba_pixels(&mut self, node_id: u32, width: u32, height: u32, data: &[u8]) {
        let canvas = self.ensure_canvas(node_id, width, height);
        let canvas_width = canvas.pixels().width() as usize;
        let canvas_height = canvas.pixels().height() as usize;
        let expected_len = canvas_width * canvas_height * 4;
        let dest = canvas.pixels_mut().data_mut();
        for byte in dest.iter_mut() {
            *byte = 0;
        }
        let copy_len = data.len().min(expected_len);
        let pixel_count = copy_len / 4;
        for pixel_index in 0..pixel_count {
            let src_offset = pixel_index * 4;
            let dest_offset = pixel_index * 4;
            let alpha = data[src_offset + 3];
            dest[dest_offset] = premultiply_channel(data[src_offset], alpha);
            dest[dest_offset + 1] = premultiply_channel(data[src_offset + 1], alpha);
            dest[dest_offset + 2] = premultiply_channel(data[src_offset + 2], alpha);
            dest[dest_offset + 3] = alpha;
        }
    }

    pub fn blur_canvas(&mut self, node_id: u32, width: u32, height: u32, _radius: f32) {
        self.ensure_canvas(node_id, width, height);
    }

    pub fn get_image_data(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        x: i32,
        y: i32,
        image_width: u32,
        image_height: u32,
    ) -> CanvasImageData {
        let canvas = self.ensure_canvas(node_id, width, height);
        let image_data = canvas.get_image_data(x, y, image_width, image_height);
        CanvasImageData {
            width: image_data.width,
            height: image_data.height,
            data: image_data.data,
        }
    }

    pub fn to_data_url(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        mime_type: &str,
        quality: Option<f32>,
    ) -> Result<String> {
        let canvas = self.ensure_canvas(node_id, width, height);
        let canvas_width = canvas.pixels().width();
        let canvas_height = canvas.pixels().height();
        let mut image_data = canvas.get_image_data(0, 0, canvas_width, canvas_height);
        // Apply per-profile LSB noise. Real Chrome's canvas pixels
        // already differ from one machine to the next due to GPU /
        // OS / driver / font-cache variation; in a 100% CPU-rendered
        // engine those sources don't exist, so without noise every
        // profile in the fleet produces an identical canvas hash and
        // anti-bot vendors cluster them as one device. The noise is:
        //   * deterministic from `canvas_noise_seed` (set when the
        //     fingerprint profile is installed) → same profile + same
        //     content = same hash (looks like a returning user)
        //   * sparse (touches ~1 byte per 32, only the LSB) → visual
        //     output unchanged to the human eye
        //   * skips fully-transparent (alpha=0) bytes → a blank
        //     canvas still hashes the same as before, matching real
        //     Chrome's "transparent canvas hashes to the same value"
        //     baseline that some detection libraries hardcode.
        if self.canvas_noise_seed != 0 && !image_data.data.is_empty() {
            apply_canvas_noise(&mut image_data.data, self.canvas_noise_seed);
        }
        let lowered = mime_type.trim().to_ascii_lowercase();
        if lowered == "image/jpeg" || lowered == "image/jpg" {
            let quality = (quality.unwrap_or(0.92) * 100.0).round().clamp(1.0, 100.0) as u8;
            let mut rgb = Vec::with_capacity((canvas_width * canvas_height * 3) as usize);
            for pixel in image_data.data.chunks_exact(4) {
                rgb.push(pixel[0]);
                rgb.push(pixel[1]);
                rgb.push(pixel[2]);
            }
            let mut bytes = Vec::new();
            JpegEncoder::new_with_quality(&mut bytes, quality)
                .write_image(&rgb, canvas_width, canvas_height, ColorType::Rgb8.into())
                .map_err(|error| anyhow!("failed to encode canvas JPEG: {error}"))?;
            return Ok(format!(
                "data:image/jpeg;base64,{}",
                BASE64_STANDARD.encode(bytes)
            ));
        }

        let mut bytes = Vec::new();
        PngEncoder::new(&mut bytes)
            .write_image(
                &image_data.data,
                canvas_width,
                canvas_height,
                ColorType::Rgba8.into(),
            )
            .map_err(|error| anyhow!("failed to encode canvas PNG: {error}"))?;
        Ok(format!(
            "data:image/png;base64,{}",
            BASE64_STANDARD.encode(bytes)
        ))
    }

    pub fn probe_image(&self, source: &str) -> Option<CanvasImageMetadata> {
        decode_data_image_metadata(source)
            .map(|(width, height)| CanvasImageMetadata { width, height })
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Toggle the low bit of selected RGBA bytes using a profile-derived
/// PRNG. The number of perturbed bytes scales with image size; small
/// canvases (a typical 1×1 transparent probe) get 0 perturbations and
/// pass through unchanged. The PRNG is splitmix64 — fast, fits in 16
/// lines, and is deterministic from the seed.
fn apply_canvas_noise(buf: &mut [u8], seed: u64) {
    // Stride is chosen so an icon-sized canvas (32×32 RGBA = 4096
    // bytes) gets ~128 perturbations, a sannysoft-style fingerprint
    // canvas (232×60 RGBA = 55 680 bytes) gets ~1740, and a 1×1
    // canvas (4 bytes) gets 0. Each touched byte is the alpha or one
    // color channel of one pixel; we skip the byte when the pixel's
    // alpha is 0 (fully transparent) so blank canvases keep the
    // canonical "transparent → 0-hash" property.
    const STRIDE: usize = 32;
    let mut state: u64 = seed | 1; // splitmix64 produces 0 if state==0
    for byte_idx in (0..buf.len()).step_by(STRIDE) {
        state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z = z ^ (z >> 31);
        // Pick a sub-index inside the STRIDE window; clamp to the
        // pixel that owns this byte's alpha channel so we never
        // emit noise on a fully-transparent pixel.
        let local = (z as usize) & (STRIDE - 1);
        let idx = byte_idx + local;
        if idx >= buf.len() {
            break;
        }
        let pixel_start = (idx / 4) * 4;
        if pixel_start + 3 >= buf.len() {
            break;
        }
        let alpha = buf[pixel_start + 3];
        if alpha == 0 {
            continue;
        }
        // Toggle the low bit. Real GPU output already has sub-pixel
        // variance at this level so anti-bot libraries don't reject
        // a hash that varies in the LSB plane.
        buf[idx] ^= 1;
    }
}

fn to_canvas_fill_rule(rule: CanvasFillRuleMode) -> CpuCanvasFillRule {
    match rule {
        CanvasFillRuleMode::NonZero => CpuCanvasFillRule::NonZero,
        CanvasFillRuleMode::EvenOdd => CpuCanvasFillRule::EvenOdd,
    }
}

fn to_cpu_composite(value: CanvasCompositeOperation) -> CpuCompositeOperation {
    match value {
        CanvasCompositeOperation::SourceOver => CpuCompositeOperation::SourceOver,
        CanvasCompositeOperation::Multiply => CpuCompositeOperation::Multiply,
        CanvasCompositeOperation::Screen => CpuCompositeOperation::Screen,
        CanvasCompositeOperation::Lighter => CpuCompositeOperation::Lighter,
        CanvasCompositeOperation::DestinationOut => CpuCompositeOperation::DestinationOut,
        CanvasCompositeOperation::DestinationIn => CpuCompositeOperation::DestinationIn,
        CanvasCompositeOperation::DestinationOver => CpuCompositeOperation::DestinationOver,
        CanvasCompositeOperation::DestinationAtop => CpuCompositeOperation::DestinationAtop,
        CanvasCompositeOperation::SourceIn => CpuCompositeOperation::SourceIn,
        CanvasCompositeOperation::SourceOut => CpuCompositeOperation::SourceOut,
        CanvasCompositeOperation::SourceAtop => CpuCompositeOperation::SourceAtop,
        CanvasCompositeOperation::Copy => CpuCompositeOperation::Copy,
        CanvasCompositeOperation::Xor => CpuCompositeOperation::Xor,
        CanvasCompositeOperation::Darken => CpuCompositeOperation::Darken,
        CanvasCompositeOperation::Lighten => CpuCompositeOperation::Lighten,
        CanvasCompositeOperation::Difference => CpuCompositeOperation::Difference,
        CanvasCompositeOperation::Exclusion => CpuCompositeOperation::Exclusion,
        // Blend-equivalent modes not yet implemented fall back to source-over.
        _ => CpuCompositeOperation::SourceOver,
    }
}

fn shadow_is_visible(shadow: &CanvasShadowSpec) -> bool {
    let [_, _, _, alpha] = parse_color(shadow.color.as_str());
    alpha != 0 && (shadow.blur > 0.0 || shadow.offset_x != 0.0 || shadow.offset_y != 0.0)
}

fn font_request_from_style<'a>(style: &'a CanvasTextStyle) -> FontRequest<'a> {
    FontRequest {
        families: style.families.as_str(),
        size_px: style.size_px,
        weight: style.weight,
        style: style.style,
        letter_spacing: style.letter_spacing,
        word_spacing: style.word_spacing,
    }
}

fn text_align_anchor(width: f32, align: &str) -> f32 {
    match align {
        "center" => -width * 0.5,
        "end" | "right" => -width,
        _ => 0.0,
    }
}

fn text_baseline_offset(style: &CanvasTextStyle) -> f32 {
    let metrics = steer_font::line_metrics(font_request_from_style(style));
    match style.text_baseline.as_str() {
        "top" | "hanging" => metrics.ascent,
        "middle" => (metrics.ascent - metrics.descent) * 0.5,
        "bottom" | "ideographic" => -metrics.descent,
        _ => 0.0,
    }
}

fn paint_text_solid(
    canvas: &mut CpuCanvas2D,
    text: &str,
    x: f32,
    y: f32,
    style: &CanvasTextStyle,
    color: CpuCanvasColor,
    _composite: CpuCompositeOperation,
) {
    let shaped = shape_text(font_request_from_style(style), text);
    let anchor_x = x + text_align_anchor(
        shaped.width() * style.horizontal_scale.max(0.0),
        style.text_align.as_str(),
    );
    let baseline_y = y + text_baseline_offset(style);
    let scale = style.horizontal_scale.max(0.0);
    for (index, glyph) in shaped.glyphs().iter().enumerate() {
        let Some(mask) = shaped.rasterize_glyph(index) else {
            continue;
        };
        let pen_x = anchor_x + glyph.x * scale;
        let pen_y = baseline_y - glyph.y_offset;
        let dst_x = pen_x.floor() as i32 + mask.left;
        let dst_y = pen_y.floor() as i32 - mask.top;
        match mask.kind {
            GlyphImageKind::Alpha => {
                canvas.blit_a8_mask_solid(dst_x, dst_y, &mask.data, mask.width, mask.height, color);
            }
            GlyphImageKind::Color => {
                canvas.blit_rgba_premultiplied(
                    dst_x,
                    dst_y,
                    &mask.data,
                    mask.width,
                    mask.height,
                    CpuCompositeOperation::SourceOver,
                );
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_text_solid_transformed(
    canvas: &mut CpuCanvas2D,
    text: &str,
    x: f32,
    y: f32,
    style: &CanvasTextStyle,
    color: CpuCanvasColor,
    composite: CpuCompositeOperation,
    transform: CanvasTransform,
    clip_polygons: &[Vec<(f32, f32)>],
) {
    let shaped = shape_text(font_request_from_style(style), text);
    let anchor_x = x + text_align_anchor(
        shaped.width() * style.horizontal_scale.max(0.0),
        style.text_align.as_str(),
    );
    let baseline_y = y + text_baseline_offset(style);
    let horizontal_scale = style.horizontal_scale.max(0.0);
    let solid = color.to_premultiplied_rgba8();

    for (index, glyph) in shaped.glyphs().iter().enumerate() {
        let Some(mask) = shaped.rasterize_glyph(index) else {
            continue;
        };
        if mask.width == 0 || mask.height == 0 {
            continue;
        }
        let pen_x = anchor_x + glyph.x * horizontal_scale;
        let pen_y = baseline_y - glyph.y_offset;
        let dst_x = pen_x.floor() + mask.left as f32;
        let dst_y = pen_y.floor() - mask.top as f32;
        let pixels = match mask.kind {
            GlyphImageKind::Alpha => {
                let mut pixels = vec![0; mask.data.len().saturating_mul(4)];
                for (source_alpha, pixel) in
                    mask.data.iter().copied().zip(pixels.chunks_exact_mut(4))
                {
                    pixel[0] = scale_u8_alpha(solid[0], source_alpha);
                    pixel[1] = scale_u8_alpha(solid[1], source_alpha);
                    pixel[2] = scale_u8_alpha(solid[2], source_alpha);
                    pixel[3] = scale_u8_alpha(solid[3], source_alpha);
                }
                pixels
            }
            GlyphImageKind::Color => mask.data,
        };
        blit_premultiplied_affine(
            canvas,
            &pixels,
            mask.width,
            mask.height,
            dst_x,
            dst_y,
            transform,
            clip_polygons,
            composite,
            false,
        );
    }
}

/// Canvas 2D shadows are rendered by:
///   1. Drawing the primitive's alpha mask into a scratch canvas using the
///      shadow color (with its own alpha) as the paint.
///   2. Gaussian-blurring the mask with sigma = shadowBlur/2.
///   3. Blitting the blurred scratch onto the target canvas, offset by
///      (shadow.offset_x, shadow.offset_y), under the caller's composite.
///
/// Real Chrome emits the shadow BEFORE the primitive; this matches because the
/// caller draws the primitive after the shadow returns, and `source-over`
/// composites the primitive over the shadow pixels.
///
/// Pre-Pass-17 only `paint_text_shadow` existed. `fill_path`, `stroke_path`,
/// `fill_rect`, and `stroke_rect` took a `_shadow_spec` parameter and ignored
/// it — shadow was silently dropped for every non-text primitive. The minimal
/// probe at tools/fidelity/pixels/probe-shadow-bugs.mts isolated this; see
/// docs/canvas-rebuild-log.md Pass 17 for the trace.
fn paint_path_shadow(
    canvas: &mut CpuCanvas2D,
    path: &CpuCanvasPath,
    fill_rule: CpuCanvasFillRule,
    opacity: f32,
    shadow: &CanvasShadowSpec,
    composite: CpuCompositeOperation,
) {
    let [sr, sg, sb, sa] = parse_color(shadow.color.as_str());
    if sa == 0 {
        return;
    }
    let canvas_width = canvas.pixels().width();
    let canvas_height = canvas.pixels().height();
    if canvas_width == 0 || canvas_height == 0 {
        return;
    }
    let shadow_color = CpuCanvasColor::from_unpremultiplied_rgba8(sr, sg, sb, sa)
        .with_alpha_scale(opacity.clamp(0.0, 1.0));

    // Fast path: blur == 0 and no offset means a single-pass solid draw
    // of the primitive in shadow color at the shadow offset, onto the real
    // canvas. No scratch needed.
    if shadow.blur <= 0.0 && shadow.offset_x == 0.0 && shadow.offset_y == 0.0 {
        canvas.fill_path_solid_msaa4_with_composite(
            path,
            fill_rule,
            shadow_color,
            CpuCanvasFlattenOptions::default(),
            composite,
        );
        return;
    }

    let mut scratch = match CpuCanvas2D::new(canvas_width, canvas_height) {
        Ok(c) => c,
        Err(_) => return,
    };

    // Render the path in the shadow color at the shadow offset. The scratch
    // starts transparent; we use source-over so multiple overlapping segments
    // accumulate coverage correctly.
    //
    // For the non-offset case (offset.x = 0, offset.y = 0), we could skip the
    // translation and blit with an offset later — but doing the translate up
    // front keeps the blur centered on the offset geometry, which matches
    // Chrome's behavior when a single shadow applies both blur and offset.
    let offset_path = translate_canvas_path(path, shadow.offset_x, shadow.offset_y);
    scratch.fill_path_solid_msaa4_with_composite(
        &offset_path,
        fill_rule,
        shadow_color,
        CpuCanvasFlattenOptions::default(),
        CpuCompositeOperation::SourceOver,
    );

    if shadow.blur > 0.0 {
        let sigma = (shadow.blur * 0.5).max(0.0);
        if sigma > 0.0 {
            blur_canvas_premultiplied(&mut scratch, sigma);
        }
    }

    let data = scratch.pixels().data().to_vec();
    canvas.blit_rgba_premultiplied(0, 0, &data, canvas_width, canvas_height, composite);
}

/// Translate every point in a path by `(dx, dy)`. Used by shadow rendering so
/// the scratch-canvas version of the path is drawn at the shadow offset,
/// which keeps any downstream blur centered on the offset geometry.
fn translate_canvas_path(path: &CpuCanvasPath, dx: f32, dy: f32) -> CpuCanvasPath {
    if dx == 0.0 && dy == 0.0 {
        return path.clone();
    }
    let mut translated = CpuCanvasPath::new();
    for command in path.commands() {
        match *command {
            steer_canvas2d::PathCommand::MoveTo(p) => {
                translated.move_to(CpuCanvasPoint::new(p.x + dx, p.y + dy));
            }
            steer_canvas2d::PathCommand::LineTo(p) => {
                translated.line_to(CpuCanvasPoint::new(p.x + dx, p.y + dy));
            }
            steer_canvas2d::PathCommand::QuadraticTo { control, end } => {
                translated.quadratic_to(
                    CpuCanvasPoint::new(control.x + dx, control.y + dy),
                    CpuCanvasPoint::new(end.x + dx, end.y + dy),
                );
            }
            steer_canvas2d::PathCommand::CubicTo {
                control1,
                control2,
                end,
            } => {
                translated.cubic_to(
                    CpuCanvasPoint::new(control1.x + dx, control1.y + dy),
                    CpuCanvasPoint::new(control2.x + dx, control2.y + dy),
                    CpuCanvasPoint::new(end.x + dx, end.y + dy),
                );
            }
            steer_canvas2d::PathCommand::Arc {
                center,
                radius,
                start_angle,
                end_angle,
                anticlockwise,
            } => {
                translated.arc(
                    CpuCanvasPoint::new(center.x + dx, center.y + dy),
                    radius,
                    start_angle,
                    end_angle,
                    anticlockwise,
                );
            }
            steer_canvas2d::PathCommand::Ellipse {
                center,
                radius_x,
                radius_y,
                rotation,
                start_angle,
                end_angle,
                anticlockwise,
            } => {
                translated.ellipse(
                    CpuCanvasPoint::new(center.x + dx, center.y + dy),
                    radius_x,
                    radius_y,
                    rotation,
                    start_angle,
                    end_angle,
                    anticlockwise,
                );
            }
            steer_canvas2d::PathCommand::Rect {
                x,
                y,
                width,
                height,
            } => {
                translated.rect(x + dx, y + dy, width, height);
            }
            steer_canvas2d::PathCommand::ClosePath => translated.close_path(),
        }
    }
    translated
}

fn paint_text_shadow(
    canvas: &mut CpuCanvas2D,
    text: &str,
    x: f32,
    y: f32,
    style: &CanvasTextStyle,
    opacity: f32,
    shadow: &CanvasShadowSpec,
    composite: CpuCompositeOperation,
) {
    let [sr, sg, sb, sa] = parse_color(shadow.color.as_str());
    if sa == 0 {
        return;
    }
    let shadow_color = CpuCanvasColor::from_unpremultiplied_rgba8(sr, sg, sb, sa)
        .with_alpha_scale(opacity.clamp(0.0, 1.0));

    if shadow.blur <= 0.0 {
        paint_text_solid(
            canvas,
            text,
            x + shadow.offset_x,
            y + shadow.offset_y,
            style,
            shadow_color,
            composite,
        );
        return;
    }

    let canvas_width = canvas.pixels().width();
    let canvas_height = canvas.pixels().height();
    if canvas_width == 0 || canvas_height == 0 {
        return;
    }

    let mut shadow_canvas = match CpuCanvas2D::new(canvas_width, canvas_height) {
        Ok(c) => c,
        Err(_) => return,
    };
    paint_text_solid(
        &mut shadow_canvas,
        text,
        x + shadow.offset_x,
        y + shadow.offset_y,
        style,
        shadow_color,
        CpuCompositeOperation::SourceOver,
    );

    let sigma = (shadow.blur * 0.5).max(0.0);
    if sigma > 0.0 {
        blur_canvas_premultiplied(&mut shadow_canvas, sigma);
    }

    let data = shadow_canvas.pixels().data().to_vec();
    canvas.blit_rgba_premultiplied(0, 0, &data, canvas_width, canvas_height, composite);
}

fn blur_canvas_premultiplied(canvas: &mut CpuCanvas2D, sigma: f32) {
    let width = canvas.pixels().width();
    let height = canvas.pixels().height();
    if width == 0 || height == 0 || sigma <= 0.0 {
        return;
    }
    let pixel_count = (width as usize) * (height as usize);
    let src = canvas.pixels().data().to_vec();
    let mut channel_r = vec![0u8; pixel_count];
    let mut channel_g = vec![0u8; pixel_count];
    let mut channel_b = vec![0u8; pixel_count];
    let mut channel_a = vec![0u8; pixel_count];
    for i in 0..pixel_count {
        let o = i * 4;
        channel_r[i] = src[o];
        channel_g[i] = src[o + 1];
        channel_b[i] = src[o + 2];
        channel_a[i] = src[o + 3];
    }
    let blurred_r =
        steer_canvas2d::gaussian_blur_a8(&channel_r, width as usize, height as usize, sigma);
    let blurred_g =
        steer_canvas2d::gaussian_blur_a8(&channel_g, width as usize, height as usize, sigma);
    let blurred_b =
        steer_canvas2d::gaussian_blur_a8(&channel_b, width as usize, height as usize, sigma);
    let blurred_a =
        steer_canvas2d::gaussian_blur_a8(&channel_a, width as usize, height as usize, sigma);
    let dst = canvas.pixels_mut().data_mut();
    for i in 0..pixel_count {
        let o = i * 4;
        dst[o] = blurred_r[i];
        dst[o + 1] = blurred_g[i];
        dst[o + 2] = blurred_b[i];
        dst[o + 3] = blurred_a[i];
    }
}

fn build_canvas_path(commands: &[CanvasPathCommand]) -> CpuCanvasPath {
    let mut path = CpuCanvasPath::new();
    for command in commands {
        match *command {
            CanvasPathCommand::MoveTo { x, y } => path.move_to(CpuCanvasPoint::new(x, y)),
            CanvasPathCommand::LineTo { x, y } => path.line_to(CpuCanvasPoint::new(x, y)),
            CanvasPathCommand::Arc {
                x,
                y,
                radius,
                start_angle,
                end_angle,
                anticlockwise,
            } => path.arc(
                CpuCanvasPoint::new(x, y),
                radius,
                start_angle,
                end_angle,
                anticlockwise,
            ),
            CanvasPathCommand::BezierCurveTo {
                cp1x,
                cp1y,
                cp2x,
                cp2y,
                x,
                y,
            } => path.cubic_to(
                CpuCanvasPoint::new(cp1x, cp1y),
                CpuCanvasPoint::new(cp2x, cp2y),
                CpuCanvasPoint::new(x, y),
            ),
            CanvasPathCommand::QuadraticCurveTo { cpx, cpy, x, y } => {
                path.quadratic_to(CpuCanvasPoint::new(cpx, cpy), CpuCanvasPoint::new(x, y))
            }
            CanvasPathCommand::Ellipse {
                x,
                y,
                radius_x,
                radius_y,
                rotation,
                start_angle,
                end_angle,
                anticlockwise,
            } => path.ellipse(
                CpuCanvasPoint::new(x, y),
                radius_x,
                radius_y,
                rotation,
                start_angle,
                end_angle,
                anticlockwise,
            ),
            CanvasPathCommand::Rect {
                x,
                y,
                width,
                height,
            } => path.rect(x, y, width, height),
            CanvasPathCommand::ClosePath => path.close_path(),
        }
    }
    path
}

fn normalize_canvas_rect(x: f32, y: f32, width: f32, height: f32) -> (f32, f32, f32, f32) {
    let normalized_x = if width < 0.0 { x + width } else { x };
    let normalized_y = if height < 0.0 { y + height } else { y };
    (normalized_x, normalized_y, width.abs(), height.abs())
}

/// Apply the Canvas current transformation matrix to a path before handing it
/// to the CPU rasterizer. Curves are flattened in user space and their sample
/// points are then transformed, which preserves arbitrary affine transforms
/// (including non-uniform scale, skew, reflection, and rotation) without
/// reducing them to an axis-aligned approximation.
///
/// The identity path remains allocation-free at call sites that already use
/// their original path. For transformed curves, tighten the user-space
/// tolerance by the largest CTM scale so the resulting device-space error
/// stays bounded by the rasterizer's normal tolerance.
fn transform_canvas_path(path: CpuCanvasPath, transform: CanvasTransform) -> CpuCanvasPath {
    if transform.is_identity() {
        return path;
    }

    let mut flatten_options = CpuCanvasFlattenOptions::default();
    flatten_options.curve_tolerance /= transform.maximum_scale();
    let flattened = path.flatten(flatten_options);
    let mut transformed = CpuCanvasPath::new();
    for subpath in flattened.subpaths {
        let Some((&first, remaining)) = subpath.points.split_first() else {
            continue;
        };
        transformed.move_to(transform.apply(first));
        for point in remaining {
            transformed.line_to(transform.apply(*point));
        }
        if subpath.closed {
            transformed.close_path();
        }
    }
    transformed
}

fn solid_color_from_paint(paint: &CanvasPaintSpec, opacity: f32) -> Option<CpuCanvasColor> {
    let CanvasPaintSpec::Color { value } = paint else {
        return None;
    };
    let [r, g, b, a] = parse_color(value);
    Some(
        CpuCanvasColor::from_unpremultiplied_rgba8(r, g, b, a)
            .with_alpha_scale(opacity.clamp(0.0, 1.0)),
    )
}

#[derive(Debug, Clone)]
struct GradientStopUnit {
    offset: f32,
    rgba: [f32; 4],
}

enum PaintShader {
    Linear {
        x0: f32,
        y0: f32,
        dx: f32,
        dy: f32,
        len_sq: f32,
        stops: Vec<GradientStopUnit>,
        opacity: f32,
    },
    Radial {
        x0: f32,
        y0: f32,
        r0: f32,
        x1: f32,
        y1: f32,
        r1: f32,
        stops: Vec<GradientStopUnit>,
        opacity: f32,
    },
    Pattern {
        pixels: Vec<u8>,
        width: u32,
        height: u32,
        repeat_x: bool,
        repeat_y: bool,
        opacity: f32,
    },
}

impl PaintShader {
    fn from_spec(spec: &CanvasPaintSpec, opacity: f32) -> Option<Self> {
        match spec {
            CanvasPaintSpec::LinearGradient {
                x0,
                y0,
                x1,
                y1,
                stops,
            } => {
                let stops = normalize_stops(stops)?;
                let dx = x1 - x0;
                let dy = y1 - y0;
                let len_sq = dx * dx + dy * dy;
                Some(Self::Linear {
                    x0: *x0,
                    y0: *y0,
                    dx,
                    dy,
                    len_sq,
                    stops,
                    opacity: opacity.clamp(0.0, 1.0),
                })
            }
            CanvasPaintSpec::RadialGradient {
                x0,
                y0,
                r0,
                x1,
                y1,
                r1,
                stops,
            } => {
                let stops = normalize_stops(stops)?;
                Some(Self::Radial {
                    x0: *x0,
                    y0: *y0,
                    r0: *r0,
                    x1: *x1,
                    y1: *y1,
                    r1: *r1,
                    stops,
                    opacity: opacity.clamp(0.0, 1.0),
                })
            }
            _ => None,
        }
    }

    fn from_pattern(pixels: LoadedImagePixels, repetition: &str, opacity: f32) -> Option<Self> {
        if pixels.width == 0 || pixels.height == 0 || pixels.data.is_empty() {
            return None;
        }
        let (repeat_x, repeat_y) = match repetition.trim() {
            "repeat" | "" => (true, true),
            "repeat-x" => (true, false),
            "repeat-y" => (false, true),
            "no-repeat" => (false, false),
            _ => (true, true),
        };
        Some(Self::Pattern {
            pixels: pixels.data,
            width: pixels.width,
            height: pixels.height,
            repeat_x,
            repeat_y,
            opacity: opacity.clamp(0.0, 1.0),
        })
    }

    /// Emit a premultiplied RGBA sample with Graphite-faithful fp16 precision.
    /// Returns `None` for paints that aren't routed through the fp16 pipeline
    /// (e.g. patterns — those stay on the opaque u8 path).
    fn sample_fp16_premul(&self, x: f32, y: f32) -> Option<[f32; 4]> {
        match self {
            Self::Linear {
                x0,
                y0,
                dx,
                dy,
                len_sq,
                stops,
                opacity,
            } => {
                if *len_sq <= f32::EPSILON {
                    return Some(graphite_colorize_fp16(
                        stops.last().map(|s| s.rgba).unwrap_or([0.0; 4]),
                        stops.last().map(|s| s.rgba).unwrap_or([0.0; 4]),
                        0.0,
                        *opacity,
                    ));
                }
                let t = ((x - x0) * dx + (y - y0) * dy) / len_sq;
                let (a, b, local) = pick_gradient_segment(stops, t);
                Some(graphite_colorize_fp16(a, b, local, *opacity))
            }
            Self::Radial {
                x0,
                y0,
                r0,
                x1,
                y1,
                r1,
                stops,
                opacity,
            } => {
                let Some(t) = solve_radial_gradient_t(*x0, *y0, *r0, *x1, *y1, *r1, x, y) else {
                    return Some([0.0, 0.0, 0.0, 0.0]);
                };
                let (a, b, local) = pick_gradient_segment(stops, t);
                Some(graphite_colorize_fp16(a, b, local, *opacity))
            }
            Self::Pattern { .. } => None,
        }
    }

    fn sample(&self, x: f32, y: f32) -> CpuCanvasColor {
        match self {
            Self::Linear {
                x0,
                y0,
                dx,
                dy,
                len_sq,
                stops,
                opacity,
            } => {
                if *len_sq <= f32::EPSILON {
                    return color_from_unit_rgba(stops.last().map(|s| s.rgba).unwrap_or([0.0; 4]))
                        .with_alpha_scale(*opacity);
                }
                let t = ((x - x0) * dx + (y - y0) * dy) / len_sq;
                let color = sample_gradient(stops, t);
                color_from_unit_rgba(color).with_alpha_scale(*opacity)
            }
            Self::Radial {
                x0,
                y0,
                r0,
                x1,
                y1,
                r1,
                stops,
                opacity,
            } => {
                let Some(t) = solve_radial_gradient_t(*x0, *y0, *r0, *x1, *y1, *r1, x, y) else {
                    return CpuCanvasColor::TRANSPARENT;
                };
                let color = sample_gradient(stops, t);
                color_from_unit_rgba(color).with_alpha_scale(*opacity)
            }
            Self::Pattern {
                pixels,
                width,
                height,
                repeat_x,
                repeat_y,
                opacity,
            } => {
                let w = *width as f32;
                let h = *height as f32;
                let sample_x = if *repeat_x {
                    let modded = x.rem_euclid(w);
                    modded.clamp(0.0, w - 1.0)
                } else if x < 0.0 || x >= w {
                    return CpuCanvasColor::TRANSPARENT;
                } else {
                    x
                };
                let sample_y = if *repeat_y {
                    let modded = y.rem_euclid(h);
                    modded.clamp(0.0, h - 1.0)
                } else if y < 0.0 || y >= h {
                    return CpuCanvasColor::TRANSPARENT;
                } else {
                    y
                };
                let ix = sample_x.floor() as u32;
                let iy = sample_y.floor() as u32;
                let ix = ix.min(*width - 1);
                let iy = iy.min(*height - 1);
                let offset = ((iy * *width + ix) * 4) as usize;
                if offset + 4 > pixels.len() {
                    return CpuCanvasColor::TRANSPARENT;
                }
                let alpha = pixels[offset + 3];
                if alpha == 0 {
                    return CpuCanvasColor::TRANSPARENT;
                }
                let a_scale = 1.0 / alpha as f32;
                CpuCanvasColor::new(
                    pixels[offset] as f32 * a_scale,
                    pixels[offset + 1] as f32 * a_scale,
                    pixels[offset + 2] as f32 * a_scale,
                    alpha as f32 / 255.0,
                )
                .with_alpha_scale(*opacity)
            }
        }
    }
}

fn normalize_stops(input: &[CanvasGradientStop]) -> Option<Vec<GradientStopUnit>> {
    if input.is_empty() {
        return None;
    }
    let mut stops: Vec<GradientStopUnit> = input
        .iter()
        .map(|stop| {
            let [r, g, b, a] = parse_color(stop.color.as_str());
            GradientStopUnit {
                offset: stop.offset.clamp(0.0, 1.0),
                rgba: [
                    r as f32 / 255.0,
                    g as f32 / 255.0,
                    b as f32 / 255.0,
                    a as f32 / 255.0,
                ],
            }
        })
        .collect();
    stops.sort_by(|left, right| left.offset.total_cmp(&right.offset));
    Some(stops)
}

fn sample_gradient(stops: &[GradientStopUnit], t: f32) -> [f32; 4] {
    if stops.is_empty() {
        return [0.0, 0.0, 0.0, 0.0];
    }
    let t_clamped = t.clamp(0.0, 1.0);
    if t <= stops[0].offset {
        return stops[0].rgba;
    }
    let last_offset = stops.last().expect("stops non-empty").offset;
    if t >= last_offset {
        return stops.last().expect("stops non-empty").rgba;
    }
    for window in stops.windows(2) {
        let [left, right] = [&window[0], &window[1]];
        if t_clamped >= left.offset && t_clamped <= right.offset {
            let span = (right.offset - left.offset).max(f32::EPSILON);
            let local = (t_clamped - left.offset) / span;
            return [
                left.rgba[0] + (right.rgba[0] - left.rgba[0]) * local,
                left.rgba[1] + (right.rgba[1] - left.rgba[1]) * local,
                left.rgba[2] + (right.rgba[2] - left.rgba[2]) * local,
                left.rgba[3] + (right.rgba[3] - left.rgba[3]) * local,
            ];
        }
    }
    stops.last().expect("stops non-empty").rgba
}

fn color_from_unit_rgba(rgba: [f32; 4]) -> CpuCanvasColor {
    CpuCanvasColor::new(rgba[0], rgba[1], rgba[2], rgba[3])
}

/// Pick the `(stop_a, stop_b, local_t)` triple that `$colorize_grad_4` in
/// Graphite's SkSL runs its `mix` against for a given gradient-space `t`.
/// `local_t` is the `(t.x - offset_a) / (offset_b - offset_a)` weight
/// the shader passes into `mix`.
fn pick_gradient_segment(stops: &[GradientStopUnit], t: f32) -> ([f32; 4], [f32; 4], f32) {
    if stops.is_empty() {
        return ([0.0; 4], [0.0; 4], 0.0);
    }
    if t <= stops[0].offset {
        return (stops[0].rgba, stops[0].rgba, 0.0);
    }
    let last = stops.last().expect("non-empty");
    if t >= last.offset {
        return (last.rgba, last.rgba, 1.0);
    }
    for window in stops.windows(2) {
        let left = &window[0];
        let right = &window[1];
        if t >= left.offset && t <= right.offset {
            let span = (right.offset - left.offset).max(f32::EPSILON);
            let local = (t - left.offset) / span;
            return (left.rgba, right.rgba, local);
        }
    }
    (last.rgba, last.rgba, 1.0)
}

/// Compute a single channel of Graphite's
/// `half4 color = half4(mix(colorsParam[a], colorsParam[b], local));`
/// step, where stop colors are UNPREMULTIPLIED float4s and `local` is the
/// fp32 weight that Graphite passes into `mix`.  The result is cast to fp16
/// before the final premultiply + BGRA8Unorm quantization.
///
/// Source: `src/sksl/generated/sksl_graphite_frag.unoptimized.sksl`, the
/// `half4(mix(colorsParam[0], colorsParam[1], (t.x-offsetsParam.x)/...))`
/// branch inside `$colorize_grad_4`.
fn graphite_colorize_fp16(
    stop_a: [f32; 4],
    stop_b: [f32; 4],
    local: f32,
    opacity: f32,
) -> [f32; 4] {
    let clamped_local = local.clamp(0.0, 1.0);
    // mix in float32 (Graphite runs `mix(float4, float4, float)` in f32),
    // then cast the 4-wide result to fp16 precision.
    let mix_f32 = [
        stop_a[0] + (stop_b[0] - stop_a[0]) * clamped_local,
        stop_a[1] + (stop_b[1] - stop_a[1]) * clamped_local,
        stop_a[2] + (stop_b[2] - stop_a[2]) * clamped_local,
        stop_a[3] + (stop_b[3] - stop_a[3]) * clamped_local,
    ];
    let mix_fp16 = [
        f32_to_f16_to_f32(mix_f32[0]),
        f32_to_f16_to_f32(mix_f32[1]),
        f32_to_f16_to_f32(mix_f32[2]),
        f32_to_f16_to_f32(mix_f32[3]),
    ];
    // Apply opacity in fp16 (Graphite's paint pipeline runs subsequent
    // modulations in half4 until the final store).
    let opacity_fp16 = f32_to_f16_to_f32(opacity.clamp(0.0, 1.0));
    let a_after_opacity = f32_to_f16_to_f32(mix_fp16[3] * opacity_fp16);
    // Premultiply in fp16, matching Graphite's color-space-xform-premul
    // block ordering.
    let r = f32_to_f16_to_f32(mix_fp16[0] * a_after_opacity);
    let g = f32_to_f16_to_f32(mix_fp16[1] * a_after_opacity);
    let b = f32_to_f16_to_f32(mix_fp16[2] * a_after_opacity);
    [r, g, b, a_after_opacity]
}

fn solve_radial_gradient_t(
    x0: f32,
    y0: f32,
    r0: f32,
    x1: f32,
    y1: f32,
    r1: f32,
    px: f32,
    py: f32,
) -> Option<f32> {
    let dx_c = x1 - x0;
    let dy_c = y1 - y0;
    let dr = r1 - r0;

    // Concentric case: replicate Skia Graphite's `sk_conical_grad_*_shader` +
    // `$conical_grad_layout` pipeline exactly. Graphite bakes the whole
    // "t for gradient interval [r0, r1]" transform into a single matrix and
    // a radius offset:
    //   graphite_gradient_matrix = Translate(-c1) · Scale(1 / (r1 - r0))
    //   pos                      = matrix · input
    //   dRadius_shader           = sign(r0)   # +1 here, r0 > 0
    //   radius0_shader           = r0 / (r1 - r0)
    //   t                        = length(pos) * dRadius_shader - radius0_shader
    // See src/gpu/graphite/KeyHelpers.cpp `get_gradient_matrix` (conical kRadial
    // branch) and src/sksl/generated/sksl_graphite_frag.unoptimized.sksl
    // `$conical_grad_layout`.
    if dx_c.abs() <= f32::EPSILON && dy_c.abs() <= f32::EPSILON {
        if dr.abs() <= f32::EPSILON {
            return None;
        }
        let dr_mag = dr.abs();
        if dr_mag <= f32::EPSILON {
            return None;
        }
        let inv_dr = 1.0f32 / dr_mag;
        let local_x = (px - x1) * inv_dr;
        let local_y = (py - y1) * inv_dr;
        let len = (local_x * local_x + local_y * local_y).sqrt();
        let d_radius_sign = if r0 >= 0.0 { 1.0f32 } else { -1.0f32 };
        let radius0_scaled = r0 / dr_mag;
        let t_final = len * d_radius_sign - radius0_scaled;
        return Some(t_final);
    }

    let cx = px - x0;
    let cy = py - y0;
    let a = dx_c * dx_c + dy_c * dy_c - dr * dr;
    let b = -2.0 * (cx * dx_c + cy * dy_c + r0 * dr);
    let c = cx * cx + cy * cy - r0 * r0;
    if a.abs() <= f32::EPSILON {
        if b.abs() <= f32::EPSILON {
            return None;
        }
        return Some(-c / b);
    }
    let discriminant = b * b - 4.0 * a * c;
    if discriminant < 0.0 {
        return None;
    }
    let sqrt_disc = discriminant.sqrt();
    let two_a = 2.0 * a;
    let mut best: Option<f32> = None;
    for candidate in [(-b + sqrt_disc) / two_a, (-b - sqrt_disc) / two_a] {
        if !candidate.is_finite() {
            continue;
        }
        let radius = r0 + candidate * dr;
        if radius < 0.0 {
            continue;
        }
        best = Some(match best {
            Some(current) => current.max(candidate),
            None => candidate,
        });
    }
    best
}

fn fill_rect_shaded(
    canvas: &mut CpuCanvas2D,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    shader: &PaintShader,
    composite: CpuCompositeOperation,
) {
    canvas.fill_rect_with_shader(
        x,
        y,
        width,
        height,
        &|sample_x, sample_y| shader.sample(sample_x, sample_y),
        composite,
    );
}

fn sample_transformed_shader(
    shader: &PaintShader,
    inverse_transform: Option<CanvasTransform>,
    x: f32,
    y: f32,
) -> CpuCanvasColor {
    let point = inverse_transform
        .map(|inverse| inverse.apply(CpuCanvasPoint::new(x, y)))
        .unwrap_or_else(|| CpuCanvasPoint::new(x, y));
    shader.sample(point.x, point.y)
}

fn fill_path_shaded_transformed(
    canvas: &mut CpuCanvas2D,
    path: &CpuCanvasPath,
    fill_rule: CpuCanvasFillRule,
    shader: &PaintShader,
    composite: CpuCompositeOperation,
    inverse_transform: Option<CanvasTransform>,
) {
    if let Some(inverse) = inverse_transform {
        canvas.fill_path_msaa4_with_shader(
            path,
            fill_rule,
            &|sample_x, sample_y| {
                let point = inverse.apply(CpuCanvasPoint::new(sample_x, sample_y));
                shader.sample(point.x, point.y)
            },
            CpuCanvasFlattenOptions::default(),
            composite,
        );
    } else {
        canvas.fill_path_msaa4_with_shader(
            path,
            fill_rule,
            &|sample_x, sample_y| shader.sample(sample_x, sample_y),
            CpuCanvasFlattenOptions::default(),
            composite,
        );
    }
}

fn premultiply_channel(value: u8, alpha: u8) -> u8 {
    ((value as u32 * alpha as u32 + 127) / 255) as u8
}

fn parse_color(value: &str) -> [u8; 4] {
    let raw = value.trim().to_ascii_lowercase();
    match raw.as_str() {
        "" | "transparent" => [0, 0, 0, 0],
        "black" => [0, 0, 0, 255],
        "white" => [255, 255, 255, 255],
        "red" => [255, 0, 0, 255],
        "green" => [0, 128, 0, 255],
        "blue" => [0, 0, 255, 255],
        "gray" | "grey" => [128, 128, 128, 255],
        _ if raw.starts_with('#') => parse_hex_color(&raw),
        _ if raw.starts_with("rgba(") => parse_rgba_color(&raw),
        _ if raw.starts_with("rgb(") => parse_rgb_color(&raw),
        _ => [0, 0, 0, 255],
    }
}

fn parse_hex_color(value: &str) -> [u8; 4] {
    let hex = value.trim_start_matches('#');
    match hex.len() {
        3 => {
            let r = u8::from_str_radix(&hex[0..1].repeat(2), 16).unwrap_or(0);
            let g = u8::from_str_radix(&hex[1..2].repeat(2), 16).unwrap_or(0);
            let b = u8::from_str_radix(&hex[2..3].repeat(2), 16).unwrap_or(0);
            [r, g, b, 255]
        }
        6 => {
            let r = u8::from_str_radix(&hex[0..2], 16).unwrap_or(0);
            let g = u8::from_str_radix(&hex[2..4], 16).unwrap_or(0);
            let b = u8::from_str_radix(&hex[4..6], 16).unwrap_or(0);
            [r, g, b, 255]
        }
        8 => {
            let r = u8::from_str_radix(&hex[0..2], 16).unwrap_or(0);
            let g = u8::from_str_radix(&hex[2..4], 16).unwrap_or(0);
            let b = u8::from_str_radix(&hex[4..6], 16).unwrap_or(0);
            let a = u8::from_str_radix(&hex[6..8], 16).unwrap_or(255);
            [r, g, b, a]
        }
        _ => [0, 0, 0, 255],
    }
}

fn parse_rgb_color(value: &str) -> [u8; 4] {
    let inner = value
        .trim()
        .trim_start_matches("rgb(")
        .trim_end_matches(')');
    let channels: Vec<u8> = inner
        .split(',')
        .map(|part| part.trim().parse::<u8>().unwrap_or(0))
        .collect();
    if channels.len() != 3 {
        return [0, 0, 0, 255];
    }
    [channels[0], channels[1], channels[2], 255]
}

fn parse_rgba_color(value: &str) -> [u8; 4] {
    let inner = value
        .trim()
        .trim_start_matches("rgba(")
        .trim_end_matches(')');
    let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
    if parts.len() != 4 {
        return [0, 0, 0, 255];
    }
    let alpha = parts[3]
        .parse::<f32>()
        .map(|value| (value.clamp(0.0, 1.0) * 255.0).round() as u8)
        .unwrap_or(255);
    [
        parts[0].parse::<u8>().unwrap_or(0),
        parts[1].parse::<u8>().unwrap_or(0),
        parts[2].parse::<u8>().unwrap_or(0),
        alpha,
    ]
}

pub fn decode_data_image_metadata_public(source: &str) -> Option<(u32, u32)> {
    decode_data_image_metadata(source)
}

fn decode_data_image_metadata(source: &str) -> Option<(u32, u32)> {
    if !source.starts_with("data:image/") {
        return None;
    }
    let (meta, payload) = source.split_once(',')?;
    let bytes = if meta.ends_with(";base64") {
        BASE64_STANDARD.decode(payload).ok()?
    } else {
        payload.as_bytes().to_vec()
    };
    decode_bytes_image_metadata(&bytes, Some(meta))
}

/// Decode just the *dimensions* of an image from raw bytes. Tries the
/// `image` crate's `into_dimensions()` first (only reads enough header
/// bytes to determine the size — far cheaper than full decode for
/// large JPEGs/PNGs) and falls back to a full decode when the header
/// path fails. SVG is handled separately because the `image` crate
/// doesn't ship a vector decoder. Returns `None` when the bytes
/// aren't a recognisable image and no SVG dimensions were declared.
pub fn decode_bytes_image_metadata(bytes: &[u8], mime_hint: Option<&str>) -> Option<(u32, u32)> {
    if let Ok(reader) = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format() {
        if let Ok(dims) = reader.into_dimensions() {
            return Some(dims);
        }
    }
    if let Ok(reader) = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format() {
        if let Ok(image) = reader.decode() {
            return Some((image.width(), image.height()));
        }
    }
    let looks_svg = mime_hint.is_some_and(|m| m.to_ascii_lowercase().contains("svg"))
        || std::str::from_utf8(bytes)
            .ok()
            .map(|text| {
                text.trim_start().starts_with("<svg") || text.trim_start().starts_with("<?xml")
            })
            .unwrap_or(false);
    if looks_svg {
        if let Ok(text) = std::str::from_utf8(bytes) {
            return decode_svg_dimensions(text);
        }
    }
    None
}

fn decode_svg_dimensions(text: &str) -> Option<(u32, u32)> {
    // SVG's `width` / `height` attributes appear on the first `<svg`
    // element. Either explicit pixel/unitless values or, when missing,
    // the viewBox's third and fourth tokens give the intrinsic size.
    let lower = text.to_ascii_lowercase();
    let svg_start = lower.find("<svg")?;
    let after_svg = &text[svg_start..];
    let svg_close = after_svg.find('>').unwrap_or(after_svg.len());
    let head = &after_svg[..svg_close];

    fn find_attr(head: &str, name: &str) -> Option<String> {
        let lower = head.to_ascii_lowercase();
        let needle = format!("{name}=");
        let idx = lower.find(needle.as_str())?;
        let rest = &head[idx + needle.len()..];
        let mut chars = rest.chars();
        let first = chars.next()?;
        if first == '"' || first == '\'' {
            let quote = first;
            let end = rest[1..].find(quote)?;
            Some(rest[1..1 + end].to_string())
        } else {
            let end = rest
                .find(|c: char| c.is_whitespace() || c == '/' || c == '>')
                .unwrap_or(rest.len());
            Some(rest[..end].to_string())
        }
    }

    fn parse_pixel_dim(value: &str) -> Option<u32> {
        let trimmed = value.trim();
        let numeric = trimmed
            .trim_end_matches(char::is_alphabetic)
            .trim_end_matches('%')
            .trim();
        numeric.parse::<f64>().ok().map(|v| v.round() as i64 as u32)
    }

    let width = find_attr(head, "width").and_then(|v| parse_pixel_dim(&v));
    let height = find_attr(head, "height").and_then(|v| parse_pixel_dim(&v));
    if let (Some(w), Some(h)) = (width, height) {
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    let view_box = find_attr(head, "viewBox")?;
    let mut tokens = view_box.split_whitespace();
    let _ = tokens.next();
    let _ = tokens.next();
    let w = tokens.next()?.parse::<f64>().ok()?.round() as i64 as u32;
    let h = tokens.next()?.parse::<f64>().ok()?.round() as i64 as u32;
    if w > 0 && h > 0 {
        Some((w, h))
    } else {
        None
    }
}

struct LoadedImagePixels {
    width: u32,
    height: u32,
    data: Vec<u8>,
}

fn load_data_image_pixels(source: &str) -> Option<LoadedImagePixels> {
    if !source.starts_with("data:image/") {
        return None;
    }
    let (meta, payload) = source.split_once(',')?;
    let bytes = if meta.ends_with(";base64") {
        BASE64_STANDARD.decode(payload).ok()?
    } else {
        payload.as_bytes().to_vec()
    };
    let image = image::ImageReader::new(Cursor::new(bytes.as_slice()))
        .with_guessed_format()
        .ok()?
        .decode()
        .ok()?;
    let rgba = image.to_rgba8();
    let width = rgba.width();
    let height = rgba.height();
    let raw = rgba.into_raw();
    let mut premul = Vec::with_capacity(raw.len());
    for pixel in raw.chunks_exact(4) {
        let alpha = pixel[3];
        premul.push(premultiply_channel(pixel[0], alpha));
        premul.push(premultiply_channel(pixel[1], alpha));
        premul.push(premultiply_channel(pixel[2], alpha));
        premul.push(alpha);
    }
    Some(LoadedImagePixels {
        width,
        height,
        data: premul,
    })
}

fn scale_premultiplied_region(
    src: &[u8],
    src_width: u32,
    src_height: u32,
    sx: u32,
    sy: u32,
    sw: u32,
    sh: u32,
    dw: u32,
    dh: u32,
) -> Vec<u8> {
    let mut dst = vec![0u8; (dw as usize) * (dh as usize) * 4];
    if src.is_empty() || src_width == 0 || src_height == 0 || dw == 0 || dh == 0 {
        return dst;
    }
    let sx = sx as f64;
    let sy = sy as f64;
    let sw = sw as f64;
    let sh = sh as f64;
    for row in 0..dh {
        for column in 0..dw {
            let u = (column as f64 + 0.5) / dw as f64;
            let v = (row as f64 + 0.5) / dh as f64;
            let src_x = sx + u * sw - 0.5;
            let src_y = sy + v * sh - 0.5;
            let src_x_clamped = src_x.clamp(0.0, src_width as f64 - 1.0);
            let src_y_clamped = src_y.clamp(0.0, src_height as f64 - 1.0);
            let x0 = src_x_clamped.floor() as u32;
            let y0 = src_y_clamped.floor() as u32;
            let x1 = (x0 + 1).min(src_width - 1);
            let y1 = (y0 + 1).min(src_height - 1);
            let fx_u32 = ((src_x_clamped - x0 as f64) * 256.0 + 0.5) as u32;
            let fy_u32 = ((src_y_clamped - y0 as f64) * 256.0 + 0.5) as u32;
            let fx_u32 = fx_u32.min(256);
            let fy_u32 = fy_u32.min(256);
            let wx0 = 256 - fx_u32;
            let wy0 = 256 - fy_u32;
            let w00 = wx0 * wy0;
            let w10 = fx_u32 * wy0;
            let w01 = wx0 * fy_u32;
            let w11 = fx_u32 * fy_u32;
            let dst_offset = ((row as usize) * (dw as usize) + column as usize) * 4;
            for channel in 0..4 {
                let p00 = src[((y0 * src_width + x0) * 4 + channel as u32) as usize] as u32;
                let p10 = src[((y0 * src_width + x1) * 4 + channel as u32) as usize] as u32;
                let p01 = src[((y1 * src_width + x0) * 4 + channel as u32) as usize] as u32;
                let p11 = src[((y1 * src_width + x1) * 4 + channel as u32) as usize] as u32;
                let value = (p00 * w00 + p10 * w10 + p01 * w01 + p11 * w11 + 0x8000) >> 16;
                dst[dst_offset + channel] = value.min(255) as u8;
            }
        }
    }
    dst
}

fn scale_u8_alpha(value: u8, alpha: u8) -> u8 {
    ((value as u32 * alpha as u32 + 127) / 255) as u8
}

#[allow(clippy::too_many_arguments)]
fn blit_premultiplied_affine(
    canvas: &mut CpuCanvas2D,
    source: &[u8],
    source_width: u32,
    source_height: u32,
    destination_x: f32,
    destination_y: f32,
    transform: CanvasTransform,
    clip_polygons: &[Vec<(f32, f32)>],
    composite: CpuCompositeOperation,
    transparent_source_is_geometry: bool,
) {
    let Some(expected_len) = (source_width as usize)
        .checked_mul(source_height as usize)
        .and_then(|pixels| pixels.checked_mul(4))
    else {
        return;
    };
    if source_width == 0 || source_height == 0 || source.len() < expected_len {
        return;
    }
    let Some(inverse) = transform.inverse() else {
        return;
    };

    let corners = [
        transform.apply(CpuCanvasPoint::new(destination_x, destination_y)),
        transform.apply(CpuCanvasPoint::new(
            destination_x + source_width as f32,
            destination_y,
        )),
        transform.apply(CpuCanvasPoint::new(
            destination_x,
            destination_y + source_height as f32,
        )),
        transform.apply(CpuCanvasPoint::new(
            destination_x + source_width as f32,
            destination_y + source_height as f32,
        )),
    ];
    if corners
        .iter()
        .any(|point| !point.x.is_finite() || !point.y.is_finite())
    {
        return;
    }

    let canvas_width = canvas.pixels().width().min(i32::MAX as u32) as i32;
    let canvas_height = canvas.pixels().height().min(i32::MAX as u32) as i32;
    let min_x = corners
        .iter()
        .map(|point| point.x)
        .fold(f32::INFINITY, f32::min)
        .floor()
        .max(0.0)
        .min(canvas_width as f32) as i32;
    let min_y = corners
        .iter()
        .map(|point| point.y)
        .fold(f32::INFINITY, f32::min)
        .floor()
        .max(0.0)
        .min(canvas_height as f32) as i32;
    let max_x = corners
        .iter()
        .map(|point| point.x)
        .fold(f32::NEG_INFINITY, f32::max)
        .ceil()
        .max(0.0)
        .min(canvas_width as f32) as i32;
    let max_y = corners
        .iter()
        .map(|point| point.y)
        .fold(f32::NEG_INFINITY, f32::max)
        .ceil()
        .max(0.0)
        .min(canvas_height as f32) as i32;
    if min_x >= max_x || min_y >= max_y {
        return;
    }

    let output_width = (max_x - min_x) as u32;
    let output_height = (max_y - min_y) as u32;
    let Some(output_pixel_count) = (output_width as usize).checked_mul(output_height as usize)
    else {
        return;
    };
    let Some(output_byte_count) = output_pixel_count.checked_mul(4) else {
        return;
    };
    let mut output = vec![0; output_byte_count];
    let mut valid = vec![false; output_pixel_count];
    for output_y in 0..output_height {
        let device_y = min_y as f32 + output_y as f32 + 0.5;
        for output_x in 0..output_width {
            let device_x = min_x as f32 + output_x as f32 + 0.5;
            if !clip_contains(clip_polygons, device_x, device_y) {
                continue;
            }
            let user_point = inverse.apply(CpuCanvasPoint::new(device_x, device_y));
            let local_x = user_point.x - destination_x;
            let local_y = user_point.y - destination_y;
            if local_x < 0.0
                || local_y < 0.0
                || local_x >= source_width as f32
                || local_y >= source_height as f32
            {
                continue;
            }

            let sample_x = (local_x - 0.5).clamp(0.0, source_width.saturating_sub(1) as f32);
            let sample_y = (local_y - 0.5).clamp(0.0, source_height.saturating_sub(1) as f32);
            let x0 = sample_x.floor() as u32;
            let y0 = sample_y.floor() as u32;
            let x1 = (x0 + 1).min(source_width - 1);
            let y1 = (y0 + 1).min(source_height - 1);
            let fraction_x = sample_x - x0 as f32;
            let fraction_y = sample_y - y0 as f32;
            let weights = [
                (1.0 - fraction_x) * (1.0 - fraction_y),
                fraction_x * (1.0 - fraction_y),
                (1.0 - fraction_x) * fraction_y,
                fraction_x * fraction_y,
            ];
            let source_offsets = [
                ((y0 * source_width + x0) * 4) as usize,
                ((y0 * source_width + x1) * 4) as usize,
                ((y1 * source_width + x0) * 4) as usize,
                ((y1 * source_width + x1) * 4) as usize,
            ];
            let output_offset =
                ((output_y as usize * output_width as usize) + output_x as usize) * 4;
            for channel in 0..4 {
                let value = source_offsets
                    .iter()
                    .zip(weights)
                    .map(|(offset, weight)| source[*offset + channel] as f32 * weight)
                    .sum::<f32>();
                output[output_offset + channel] = value.round().clamp(0.0, 255.0) as u8;
            }
            valid[output_offset / 4] =
                transparent_source_is_geometry || output[output_offset + 3] != 0;
        }
    }

    if matches!(composite, CpuCompositeOperation::SourceOver) {
        canvas.blit_rgba_premultiplied(
            min_x,
            min_y,
            &output,
            output_width,
            output_height,
            composite,
        );
        return;
    }

    // Transparent samples are not a no-op for modes such as `copy`,
    // `source-in`, and `source-out`. Submit only covered/clip-valid spans so
    // pixels outside the transformed image geometry remain untouched.
    for row in 0..output_height as usize {
        let row_start = row * output_width as usize;
        let mut column = 0;
        while column < output_width as usize {
            while column < output_width as usize && !valid[row_start + column] {
                column += 1;
            }
            let span_start = column;
            while column < output_width as usize && valid[row_start + column] {
                column += 1;
            }
            if span_start == column {
                continue;
            }
            let byte_start = (row_start + span_start) * 4;
            let byte_end = (row_start + column) * 4;
            canvas.blit_rgba_premultiplied(
                min_x + span_start as i32,
                min_y + row as i32,
                &output[byte_start..byte_end],
                (column - span_start) as u32,
                1,
                composite,
            );
        }
    }
}

fn collect_clip_polygons(clip_polygons: &[CanvasClipPolygon]) -> Vec<Vec<(f32, f32)>> {
    clip_polygons
        .iter()
        .filter_map(|polygon| {
            if polygon.points.len() < 3 {
                return None;
            }
            Some(
                polygon
                    .points
                    .iter()
                    .map(|point| (point.x, point.y))
                    .collect::<Vec<_>>(),
            )
        })
        .collect()
}

fn clip_contains(polygons: &[Vec<(f32, f32)>], x: f32, y: f32) -> bool {
    if polygons.is_empty() {
        return true;
    }
    polygons
        .iter()
        .any(|polygon| point_in_polygon(polygon, x, y))
}

fn point_in_polygon(polygon: &[(f32, f32)], x: f32, y: f32) -> bool {
    let mut inside = false;
    let n = polygon.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = polygon[i];
        let (xj, yj) = polygon[j];
        if ((yi > y) != (yj > y))
            && (x < (xj - xi) * (y - yi) / (yj - yi + f32::EPSILON.copysign(yj - yi)) + xi)
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn detect_full_circle_path(commands: &[CanvasPathCommand]) -> Option<(CpuCanvasPoint, f32)> {
    let mut arc: Option<(CpuCanvasPoint, f32)> = None;
    for command in commands {
        match command {
            CanvasPathCommand::Arc {
                x,
                y,
                radius,
                start_angle,
                end_angle,
                anticlockwise,
            } => {
                if arc.is_some() {
                    return None;
                }
                let span = (*end_angle - *start_angle).abs();
                let full_turn = std::f32::consts::PI * 2.0;
                if (span - full_turn).abs() > 1e-4 && span < full_turn {
                    return None;
                }
                if *anticlockwise {
                    // Canvas allows full sweep in either direction; both yield the same disk.
                }
                if *radius <= 0.0 {
                    return None;
                }
                arc = Some((CpuCanvasPoint::new(*x, *y), *radius));
            }
            CanvasPathCommand::MoveTo { .. } => {}
            CanvasPathCommand::ClosePath => {}
            _ => return None,
        }
    }
    arc
}

fn miter_offset(nx0: f32, ny0: f32, nx1: f32, ny1: f32) -> (f32, f32) {
    let dot = nx0 * nx1 + ny0 * ny1;
    if dot <= -0.999 {
        // Nearly reversed directions — fall back to the trailing normal.
        return (nx1, ny1);
    }
    let denom = 1.0 + dot;
    if denom <= 1e-6 {
        return (nx1, ny1);
    }
    let scale = 1.0 / denom;
    let mx = (nx0 + nx1) * scale;
    let my = (ny0 + ny1) * scale;
    let length_sq = mx * mx + my * my;
    // Canvas miter limit default is 10 — meaning the miter length ratio
    // 1 / sin(θ/2) may not exceed 10. `mx, my` here are scaled to the miter
    // point per the (n0 + n1) / (1 + n0·n1) identity, so |miter| = 1/cos(θ/2)
    // ≤ 10 is the clamp. When exceeded, switch to a bevel join: the average
    // unit normal. This matches Chrome's default join behavior.
    let miter_limit_sq = 10.0 * 10.0;
    if length_sq > miter_limit_sq {
        let sum_x = nx0 + nx1;
        let sum_y = ny0 + ny1;
        let length = (sum_x * sum_x + sum_y * sum_y).sqrt().max(1e-6);
        (sum_x / length, sum_y / length)
    } else {
        (mx, my)
    }
}

fn dash_flattened_path(
    flattened: &steer_canvas2d::FlattenedPath,
    line_dash: &[f32],
    line_dash_offset: f32,
) -> steer_canvas2d::FlattenedPath {
    if line_dash.is_empty()
        || line_dash
            .iter()
            .any(|value| !value.is_finite() || *value < 0.0)
    {
        return flattened.clone();
    }

    let mut pattern = line_dash.to_vec();
    if pattern.len() % 2 == 1 {
        pattern.extend_from_within(..);
    }
    let pattern_length: f32 = pattern.iter().sum();
    if !pattern_length.is_finite() || pattern_length <= f32::EPSILON {
        return flattened.clone();
    }
    // With zero-length gaps, the pattern is visually solid. Retaining the
    // original closed subpaths also preserves joins at their closure.
    if pattern
        .iter()
        .skip(1)
        .step_by(2)
        .all(|value| *value <= f32::EPSILON)
    {
        return flattened.clone();
    }

    let initial_phase = if line_dash_offset.is_finite() {
        line_dash_offset.rem_euclid(pattern_length)
    } else {
        0.0
    };
    let mut output = steer_canvas2d::FlattenedPath::default();
    for subpath in &flattened.subpaths {
        if subpath.points.len() < 2 {
            continue;
        }

        let mut pattern_index = 0usize;
        let mut phase = initial_phase;
        while phase > f32::EPSILON {
            let length = pattern[pattern_index];
            if length <= f32::EPSILON {
                pattern_index = (pattern_index + 1) % pattern.len();
                continue;
            }
            if phase < length {
                break;
            }
            phase -= length;
            pattern_index = (pattern_index + 1) % pattern.len();
        }
        let mut pattern_remaining = (pattern[pattern_index] - phase).max(0.0);
        let mut current_run: Vec<CpuCanvasPoint> = Vec::new();
        let mut runs: Vec<steer_canvas2d::FlattenedSubpath> = Vec::new();

        let segment_count = subpath.points.len() - 1 + subpath.closed as usize;
        for segment_index in 0..segment_count {
            let start = subpath.points[segment_index];
            let end = subpath.points[(segment_index + 1) % subpath.points.len()];
            let dx = end.x - start.x;
            let dy = end.y - start.y;
            let segment_length = dx.hypot(dy);
            if segment_length <= f32::EPSILON {
                continue;
            }

            let mut consumed = 0.0f32;
            while consumed < segment_length - f32::EPSILON {
                // Skip zero-length entries without consuming geometry.
                let mut advances = 0usize;
                while pattern_remaining <= f32::EPSILON && advances <= pattern.len() {
                    pattern_index = (pattern_index + 1) % pattern.len();
                    pattern_remaining = pattern[pattern_index];
                    advances += 1;
                }
                if advances > pattern.len() {
                    break;
                }

                let draws = pattern_index.is_multiple_of(2);
                if !draws && current_run.len() >= 2 {
                    runs.push(steer_canvas2d::FlattenedSubpath {
                        points: std::mem::take(&mut current_run),
                        closed: false,
                    });
                }

                let step = pattern_remaining.min(segment_length - consumed);
                if step <= f32::EPSILON {
                    pattern_remaining = 0.0;
                    continue;
                }
                let start_t = consumed / segment_length;
                let end_t = (consumed + step) / segment_length;
                let piece_start =
                    CpuCanvasPoint::new(start.x + dx * start_t, start.y + dy * start_t);
                let piece_end = CpuCanvasPoint::new(start.x + dx * end_t, start.y + dy * end_t);
                if draws {
                    if current_run.is_empty() {
                        current_run.push(piece_start);
                    }
                    current_run.push(piece_end);
                }
                consumed += step;
                pattern_remaining -= step;
            }
        }

        if current_run.len() >= 2 {
            runs.push(steer_canvas2d::FlattenedSubpath {
                points: current_run,
                closed: false,
            });
        }

        if subpath.closed && !runs.is_empty() {
            let closure = subpath.points[0];
            let first_starts_at_closure = runs[0].points.first().is_some_and(|point| {
                (point.x - closure.x).abs() <= 1e-4 && (point.y - closure.y).abs() <= 1e-4
            });
            let last_ends_at_closure = runs.last().is_some_and(|run| {
                run.points.last().is_some_and(|point| {
                    (point.x - closure.x).abs() <= 1e-4 && (point.y - closure.y).abs() <= 1e-4
                })
            });
            if first_starts_at_closure && last_ends_at_closure {
                if runs.len() == 1 {
                    let run = &mut runs[0];
                    run.points.pop();
                    run.closed = run.points.len() >= 2;
                } else {
                    let last = runs.pop().expect("closed dash has a final run");
                    let first = runs.remove(0);
                    let mut joined = last.points;
                    joined.extend(first.points.into_iter().skip(1));
                    runs.insert(
                        0,
                        steer_canvas2d::FlattenedSubpath {
                            points: joined,
                            closed: false,
                        },
                    );
                }
            }
        }
        output.subpaths.extend(runs);
    }
    output
}

fn build_stroke_path(flattened: &steer_canvas2d::FlattenedPath, line_width: f32) -> CpuCanvasPath {
    let mut path = CpuCanvasPath::new();
    if line_width <= 0.0 {
        return path;
    }
    let half_width = line_width * 0.5;
    for subpath in &flattened.subpaths {
        if subpath.points.len() < 2 {
            continue;
        }
        let points = &subpath.points;
        let segment_count = points.len() - 1 + subpath.closed as usize;
        let seg_normals: Vec<(f32, f32)> = (0..segment_count)
            .map(|index| {
                let p0 = points[index];
                let p1 = points[(index + 1) % points.len()];
                let dx = p1.x - p0.x;
                let dy = p1.y - p0.y;
                let len = (dx * dx + dy * dy).sqrt();
                if len <= 1e-6 {
                    (0.0, 0.0)
                } else {
                    (-dy / len, dx / len)
                }
            })
            .collect();

        let point_normal = |index: usize| -> (f32, f32) {
            if subpath.closed {
                let prev_index = (index + segment_count - 1) % segment_count;
                let next_index = index % segment_count;
                let (nx0, ny0) = seg_normals[prev_index];
                let (nx1, ny1) = seg_normals[next_index];
                miter_offset(nx0, ny0, nx1, ny1)
            } else if index == 0 {
                seg_normals[0]
            } else if index == segment_count {
                seg_normals[segment_count - 1]
            } else {
                let (nx0, ny0) = seg_normals[index - 1];
                let (nx1, ny1) = seg_normals[index];
                miter_offset(nx0, ny0, nx1, ny1)
            }
        };

        let end_index = points.len();

        let mut lefts = Vec::with_capacity(end_index);
        let mut rights = Vec::with_capacity(end_index);
        for (index, point) in points.iter().copied().enumerate().take(end_index) {
            let (nx, ny) = point_normal(index);
            lefts.push(CpuCanvasPoint::new(
                point.x + nx * half_width,
                point.y + ny * half_width,
            ));
            rights.push(CpuCanvasPoint::new(
                point.x - nx * half_width,
                point.y - ny * half_width,
            ));
        }

        if lefts.is_empty() {
            continue;
        }

        path.move_to(lefts[0]);
        for &point in lefts.iter().skip(1) {
            path.line_to(point);
        }
        for &point in rights.iter().rev() {
            path.line_to(point);
        }
        path.close_path();
    }
    path
}

fn apply_premultiplied_opacity(pixels: &mut [u8], opacity: f32) {
    if opacity >= 1.0 {
        return;
    }
    let scale = (opacity.clamp(0.0, 1.0) * 255.0 + 0.5) as u32;
    for pixel in pixels.chunks_exact_mut(4) {
        pixel[0] = ((pixel[0] as u32 * scale + 127) / 255) as u8;
        pixel[1] = ((pixel[1] as u32 * scale + 127) / 255) as u8;
        pixel[2] = ((pixel[2] as u32 * scale + 127) / 255) as u8;
        pixel[3] = ((pixel[3] as u32 * scale + 127) / 255) as u8;
    }
}
