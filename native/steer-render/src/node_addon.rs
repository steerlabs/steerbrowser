use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard};

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine as _;
use napi::{Error, Result};
use napi_derive::napi;
use once_cell::sync::Lazy;
use serde::Serialize;

use crate::canvas::{
    measure_canvas_text, CanvasClipPolygon, CanvasCompositeOperation, CanvasFillRuleMode,
    CanvasImageData, CanvasImageMetadata, CanvasImageSource, CanvasPaintSpec, CanvasPathCommand,
    CanvasShadowSpec, CanvasStore, CanvasTextStyle, CanvasTransform,
};
use crate::webgl::{WebGlReadPixelsResult, WebGlStore};
use steer_font::{measure_text, FontRequest, FontStyle, TextMeasurement};

#[derive(Default)]
struct NativeRenderState {
    canvas_store: CanvasStore,
    canvas_debug: CanvasDebugState,
    webgl_store: WebGlStore,
}

#[derive(Clone)]
struct ParsedTextState {
    families: String,
    size_px: f32,
    weight: u16,
    style: FontStyle,
    letter_spacing: f32,
    word_spacing: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CanvasMeasureResponse {
    #[serde(flatten)]
    metrics: TextMeasurement,
    hanging_baseline: f32,
    alphabetic_baseline: f32,
    ideographic_baseline: f32,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct CanvasDebugState {
    counts: BTreeMap<String, u64>,
    by_node: BTreeMap<u32, BTreeMap<String, u64>>,
}

static NATIVE_RENDER_STATE: Lazy<Mutex<NativeRenderState>> =
    Lazy::new(|| Mutex::new(NativeRenderState::default()));

fn canvas_debug_enabled() -> bool {
    std::env::var_os("STEER_CANVAS_DEBUG").is_some()
}

fn record_canvas_debug(state: &mut NativeRenderState, node_id: u32, operation: &str) {
    if !canvas_debug_enabled() {
        return;
    }
    *state
        .canvas_debug
        .counts
        .entry(operation.to_string())
        .or_default() += 1;
    *state
        .canvas_debug
        .by_node
        .entry(node_id)
        .or_default()
        .entry(operation.to_string())
        .or_default() += 1;
}

fn render_error(message: impl Into<String>) -> Error {
    Error::from_reason(message.into())
}

fn lock_state() -> Result<MutexGuard<'static, NativeRenderState>> {
    NATIVE_RENDER_STATE
        .lock()
        .map_err(|_| render_error("native render state is unavailable"))
}

fn serialize_json<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value).map_err(|error| render_error(error.to_string()))
}

fn decode_b64(value: &str) -> Result<Vec<u8>> {
    BASE64_STANDARD
        .decode(value)
        .map_err(|error| render_error(format!("invalid base64 payload: {error}")))
}

fn parse_json<T>(value: &str) -> Result<T>
where
    T: serde::de::DeserializeOwned,
{
    serde_json::from_str(value).map_err(|error| render_error(error.to_string()))
}

fn parse_json_or_default<T>(value: &str) -> Result<T>
where
    T: serde::de::DeserializeOwned + Default,
{
    if value.trim().is_empty() {
        return Ok(T::default());
    }
    parse_json(value)
}

fn parse_composite_operation(value: &str) -> CanvasCompositeOperation {
    match value.trim() {
        "source-in" => CanvasCompositeOperation::SourceIn,
        "source-out" => CanvasCompositeOperation::SourceOut,
        "source-atop" => CanvasCompositeOperation::SourceAtop,
        "destination-over" => CanvasCompositeOperation::DestinationOver,
        "destination-in" => CanvasCompositeOperation::DestinationIn,
        "destination-out" => CanvasCompositeOperation::DestinationOut,
        "destination-atop" => CanvasCompositeOperation::DestinationAtop,
        "lighter" => CanvasCompositeOperation::Lighter,
        "screen" => CanvasCompositeOperation::Screen,
        "overlay" => CanvasCompositeOperation::Overlay,
        "darken" => CanvasCompositeOperation::Darken,
        "lighten" => CanvasCompositeOperation::Lighten,
        "color-dodge" => CanvasCompositeOperation::ColorDodge,
        "color-burn" => CanvasCompositeOperation::ColorBurn,
        "hard-light" => CanvasCompositeOperation::HardLight,
        "soft-light" => CanvasCompositeOperation::SoftLight,
        "difference" => CanvasCompositeOperation::Difference,
        "exclusion" => CanvasCompositeOperation::Exclusion,
        "hue" => CanvasCompositeOperation::Hue,
        "saturation" => CanvasCompositeOperation::Saturation,
        "color" => CanvasCompositeOperation::Color,
        "luminosity" => CanvasCompositeOperation::Luminosity,
        "multiply" => CanvasCompositeOperation::Multiply,
        "copy" => CanvasCompositeOperation::Copy,
        "xor" => CanvasCompositeOperation::Xor,
        _ => CanvasCompositeOperation::SourceOver,
    }
}

fn parse_fill_rule(value: &str) -> CanvasFillRuleMode {
    match value.trim() {
        "evenodd" => CanvasFillRuleMode::EvenOdd,
        _ => CanvasFillRuleMode::NonZero,
    }
}

fn trailing_font_family(value: &str, size_token_end: usize) -> String {
    let mut tail = value[size_token_end..].trim_start();
    if let Some(rest) = tail.strip_prefix('/') {
        tail = rest.trim_start();
        if let Some(space_index) = tail
            .char_indices()
            .find_map(|(index, ch)| ch.is_whitespace().then_some(index))
        {
            tail = tail[space_index..].trim_start();
        } else {
            tail = "";
        }
    }
    if tail.is_empty() {
        "sans-serif".to_string()
    } else {
        tail.to_string()
    }
}

fn parse_spacing(value: &str) -> Option<f32> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("normal") {
        return Some(0.0);
    }
    if let Some(px) = trimmed.strip_suffix("px") {
        return px.trim().parse::<f32>().ok();
    }
    trimmed.parse::<f32>().ok()
}

fn split_css_whitespace_tokens(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote = None;
    for character in input.chars() {
        match character {
            '\'' | '"' if quote == Some(character) => {
                current.push(character);
                quote = None;
            }
            '\'' | '"' if quote.is_none() => {
                current.push(character);
                quote = Some(character);
            }
            _ if character.is_whitespace() && quote.is_none() => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            _ => current.push(character),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn looks_like_canvas_font_size_token(value: &str) -> bool {
    let normalized = value.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }
    ["px", "pt", "pc", "in", "cm", "mm", "q", "em", "rem", "%"]
        .iter()
        .any(|unit| normalized.ends_with(unit))
}

fn resolve_canvas_font_size_px(value: &str) -> Option<f32> {
    let normalized = value.trim().to_ascii_lowercase();
    if let Some(number) = normalized.strip_suffix("px") {
        return number.trim().parse::<f32>().ok();
    }
    if let Some(number) = normalized.strip_suffix("pt") {
        return number
            .trim()
            .parse::<f32>()
            .ok()
            .map(|value| value * 96.0 / 72.0);
    }
    if let Some(number) = normalized.strip_suffix("pc") {
        return number.trim().parse::<f32>().ok().map(|value| value * 16.0);
    }
    if let Some(number) = normalized.strip_suffix("in") {
        return number.trim().parse::<f32>().ok().map(|value| value * 96.0);
    }
    if let Some(number) = normalized.strip_suffix("cm") {
        return number
            .trim()
            .parse::<f32>()
            .ok()
            .map(|value| value * 96.0 / 2.54);
    }
    if let Some(number) = normalized.strip_suffix("mm") {
        return number
            .trim()
            .parse::<f32>()
            .ok()
            .map(|value| value * 96.0 / 25.4);
    }
    if let Some(number) = normalized.strip_suffix("q") {
        return number
            .trim()
            .parse::<f32>()
            .ok()
            .map(|value| value * 96.0 / 101.6);
    }
    if let Some(number) = normalized.strip_suffix("rem") {
        return number.trim().parse::<f32>().ok().map(|value| value * 16.0);
    }
    if let Some(number) = normalized.strip_suffix("em") {
        return number.trim().parse::<f32>().ok().map(|value| value * 16.0);
    }
    if let Some(number) = normalized.strip_suffix('%') {
        return number
            .trim()
            .parse::<f32>()
            .ok()
            .map(|value| value * 16.0 / 100.0);
    }
    None
}

fn parse_canvas_text_state(
    font: &str,
    letter_spacing: &str,
    word_spacing: &str,
) -> Option<ParsedTextState> {
    let font = font.trim();
    if font.is_empty() {
        return None;
    }
    let tokens = split_css_whitespace_tokens(font);
    let size_index = tokens.iter().position(|token| {
        let size_token = token.split('/').next().unwrap_or(token.as_str()).trim();
        looks_like_canvas_font_size_token(size_token)
            && resolve_canvas_font_size_px(size_token).is_some()
    })?;
    let size_token = tokens.get(size_index)?.split('/').next()?.trim();
    let size_px = resolve_canvas_font_size_px(size_token)?;
    if !size_px.is_finite() || size_px <= 0.0 {
        return None;
    }

    let prefix = tokens[..size_index].join(" ").to_ascii_lowercase();
    let mut weight = 400u16;
    let mut style = FontStyle::Normal;
    for token in prefix.split_whitespace() {
        match token {
            "italic" => style = FontStyle::Italic,
            "oblique" => style = FontStyle::Oblique,
            "bold" | "bolder" => weight = 700,
            "lighter" => weight = 300,
            "100" => weight = 100,
            "200" => weight = 200,
            "300" => weight = 300,
            "400" => weight = 400,
            "500" => weight = 500,
            "600" => weight = 600,
            "700" => weight = 700,
            "800" => weight = 800,
            "900" => weight = 900,
            _ => {}
        }
    }

    let families = tokens.get(size_index + 1..)?.join(" ").trim().to_string();
    if families.is_empty() {
        return None;
    }

    Some(ParsedTextState {
        families,
        size_px,
        weight,
        style,
        letter_spacing: parse_spacing(letter_spacing)?,
        word_spacing: parse_spacing(word_spacing)?,
    })
}

fn build_canvas_text_style(
    font: &str,
    letter_spacing: &str,
    word_spacing: &str,
    text_align: &str,
    text_baseline: &str,
) -> Result<CanvasTextStyle> {
    let parsed = parse_canvas_text_state(font, letter_spacing, word_spacing)
        .ok_or_else(|| render_error("invalid canvas text state"))?;
    Ok(CanvasTextStyle {
        families: parsed.families,
        size_px: parsed.size_px,
        weight: parsed.weight,
        style: parsed.style,
        horizontal_scale: 1.0,
        letter_spacing: parsed.letter_spacing,
        word_spacing: parsed.word_spacing,
        text_align: text_align.to_string(),
        text_baseline: text_baseline.to_string(),
    })
}

fn apply_canvas_max_width(style: &mut CanvasTextStyle, text: &str, max_width: f64) {
    if !max_width.is_finite() || max_width <= 0.0 || text.is_empty() {
        return;
    }

    let request = FontRequest {
        families: style.families.as_str(),
        size_px: style.size_px,
        weight: style.weight,
        style: style.style,
        letter_spacing: style.letter_spacing,
        word_spacing: style.word_spacing,
    };
    let measured = measure_text(request, text);
    if measured.width <= 0.0 || measured.width as f64 <= max_width {
        return;
    }

    let scale = (max_width as f32 / measured.width).clamp(0.01, 1.0);
    style.horizontal_scale = scale;
}

fn canvas_measure_response(metrics: TextMeasurement) -> CanvasMeasureResponse {
    CanvasMeasureResponse {
        hanging_baseline: metrics.actual_bounding_box_ascent * 0.8,
        alphabetic_baseline: 0.0,
        ideographic_baseline: metrics.actual_bounding_box_descent,
        metrics,
    }
}

#[napi(js_name = "native_render_available")]
pub fn native_render_available() -> bool {
    true
}

#[napi(js_name = "op_canvas_validate_text_state")]
pub fn op_canvas_validate_text_state(
    _node_id: u32,
    font: String,
    letter_spacing: String,
    word_spacing: String,
) -> bool {
    parse_canvas_text_state(
        font.as_str(),
        letter_spacing.as_str(),
        word_spacing.as_str(),
    )
    .is_some()
}

#[napi(js_name = "op_canvas_measure_text_json")]
pub fn op_canvas_measure_text_json(
    _node_id: u32,
    font: String,
    letter_spacing: String,
    word_spacing: String,
    text: String,
) -> Result<String> {
    if canvas_debug_enabled() {
        let mut state = lock_state()?;
        record_canvas_debug(&mut state, 0, "measureText");
    }
    let parsed = parse_canvas_text_state(
        font.as_str(),
        letter_spacing.as_str(),
        word_spacing.as_str(),
    )
    .ok_or_else(|| render_error("invalid canvas text state"))?;
    let request = FontRequest {
        families: parsed.families.as_str(),
        size_px: parsed.size_px,
        weight: parsed.weight,
        style: parsed.style,
        letter_spacing: parsed.letter_spacing,
        word_spacing: parsed.word_spacing,
    };
    let mut style = build_canvas_text_style(
        font.as_str(),
        letter_spacing.as_str(),
        word_spacing.as_str(),
        "start",
        "alphabetic",
    )?;
    style.horizontal_scale = 1.0;
    let metrics = if text.chars().any(|character| {
        matches!(character, '\u{200d}' | '\u{fe0e}' | '\u{fe0f}') || (character as u32) > 0x7f
    }) {
        measure_canvas_text(&style, text.as_str())
    } else {
        measure_text(request, text.as_str())
    };
    serialize_json(&canvas_measure_response(metrics))
}

#[napi(js_name = "op_canvas_fill_rect_json")]
pub fn op_canvas_fill_rect_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    paint_json: String,
    opacity: f64,
    clip_json: String,
    composite_operation: String,
    transform_json: String,
) -> Result<()> {
    let paint_spec: CanvasPaintSpec = parse_json(paint_json.as_str())?;
    let clip_polygons: Vec<CanvasClipPolygon> = parse_json_or_default(clip_json.as_str())?;
    let transform: CanvasTransform = parse_json_or_default(transform_json.as_str())?;
    let composite = parse_composite_operation(composite_operation.as_str());
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "fillRect");
    state.canvas_store.fill_rect(
        node_id,
        canvas_width,
        canvas_height,
        x as f32,
        y as f32,
        width as f32,
        height as f32,
        &paint_spec,
        opacity as f32,
        clip_polygons.as_slice(),
        composite,
        transform,
    );
    Ok(())
}

#[napi(js_name = "op_canvas_clear_rect_json")]
pub fn op_canvas_clear_rect_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    clip_json: String,
    transform_json: String,
) -> Result<()> {
    let clip_polygons: Vec<CanvasClipPolygon> = parse_json_or_default(clip_json.as_str())?;
    let transform: CanvasTransform = parse_json_or_default(transform_json.as_str())?;
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "clearRect");
    state.canvas_store.clear_rect(
        node_id,
        canvas_width,
        canvas_height,
        x as f32,
        y as f32,
        width as f32,
        height as f32,
        clip_polygons.as_slice(),
        transform,
    );
    Ok(())
}

#[napi(js_name = "op_canvas_fill_path_json")]
pub fn op_canvas_fill_path_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    path_json: String,
    fill_rule: String,
    paint_json: String,
    opacity: f64,
    clip_json: String,
    composite_operation: String,
    transform_json: String,
    shadow_json: String,
) -> Result<()> {
    let path: Vec<CanvasPathCommand> = parse_json_or_default(path_json.as_str())?;
    let paint_spec: CanvasPaintSpec = parse_json(paint_json.as_str())?;
    let clip_polygons: Vec<CanvasClipPolygon> = parse_json_or_default(clip_json.as_str())?;
    let transform: CanvasTransform = parse_json_or_default(transform_json.as_str())?;
    let shadow_spec: CanvasShadowSpec = parse_json_or_default(shadow_json.as_str())?;
    let composite = parse_composite_operation(composite_operation.as_str());
    let fill_rule = parse_fill_rule(fill_rule.as_str());
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "fillPath");
    state.canvas_store.fill_path(
        node_id,
        canvas_width,
        canvas_height,
        path.as_slice(),
        fill_rule,
        &paint_spec,
        opacity as f32,
        Some(&shadow_spec),
        clip_polygons.as_slice(),
        composite,
        transform,
    );
    Ok(())
}

#[napi(js_name = "op_canvas_stroke_rect_json")]
#[allow(clippy::too_many_arguments)]
pub fn op_canvas_stroke_rect_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    paint_json: String,
    line_width: f64,
    line_dash_json: String,
    line_dash_offset: f64,
    opacity: f64,
    clip_json: String,
    composite_operation: String,
    transform_json: String,
    shadow_json: String,
) -> Result<()> {
    let paint_spec: CanvasPaintSpec = parse_json(paint_json.as_str())?;
    let line_dash: Vec<f32> = parse_json_or_default(line_dash_json.as_str())?;
    let clip_polygons: Vec<CanvasClipPolygon> = parse_json_or_default(clip_json.as_str())?;
    let transform: CanvasTransform = parse_json_or_default(transform_json.as_str())?;
    let shadow_spec: CanvasShadowSpec = parse_json_or_default(shadow_json.as_str())?;
    let composite = parse_composite_operation(composite_operation.as_str());
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "strokeRect");
    state.canvas_store.stroke_rect(
        node_id,
        canvas_width,
        canvas_height,
        x as f32,
        y as f32,
        width as f32,
        height as f32,
        &paint_spec,
        line_width as f32,
        line_dash.as_slice(),
        line_dash_offset as f32,
        opacity as f32,
        Some(&shadow_spec),
        clip_polygons.as_slice(),
        composite,
        transform,
    );
    Ok(())
}

#[napi(js_name = "op_canvas_stroke_path_json")]
pub fn op_canvas_stroke_path_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    path_json: String,
    paint_json: String,
    line_width: f64,
    line_dash_json: String,
    line_dash_offset: f64,
    opacity: f64,
    clip_json: String,
    composite_operation: String,
    transform_json: String,
    shadow_json: String,
) -> Result<()> {
    let path: Vec<CanvasPathCommand> = parse_json_or_default(path_json.as_str())?;
    let paint_spec: CanvasPaintSpec = parse_json(paint_json.as_str())?;
    let line_dash: Vec<f32> = parse_json_or_default(line_dash_json.as_str())?;
    let clip_polygons: Vec<CanvasClipPolygon> = parse_json_or_default(clip_json.as_str())?;
    let transform: CanvasTransform = parse_json_or_default(transform_json.as_str())?;
    let shadow_spec: CanvasShadowSpec = parse_json_or_default(shadow_json.as_str())?;
    let composite = parse_composite_operation(composite_operation.as_str());
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "strokePath");
    state.canvas_store.stroke_path(
        node_id,
        canvas_width,
        canvas_height,
        path.as_slice(),
        &paint_spec,
        line_width as f32,
        line_dash.as_slice(),
        line_dash_offset as f32,
        opacity as f32,
        Some(&shadow_spec),
        clip_polygons.as_slice(),
        composite,
        transform,
    );
    Ok(())
}

#[napi(js_name = "op_canvas_stroke_fill_path_json")]
#[allow(clippy::too_many_arguments)]
pub fn op_canvas_stroke_fill_path_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    stroke_path_json: String,
    stroke_paint_json: String,
    line_width: f64,
    stroke_opacity: f64,
    stroke_shadow_json: String,
    fill_path_json: String,
    fill_rule: String,
    fill_paint_json: String,
    fill_opacity: f64,
    fill_shadow_json: String,
    clip_json: String,
    composite_operation: String,
    transform_json: String,
) -> Result<()> {
    let stroke_path: Vec<CanvasPathCommand> = parse_json_or_default(stroke_path_json.as_str())?;
    let stroke_paint_spec: CanvasPaintSpec = parse_json(stroke_paint_json.as_str())?;
    let stroke_shadow_spec: CanvasShadowSpec = parse_json_or_default(stroke_shadow_json.as_str())?;
    let fill_path: Vec<CanvasPathCommand> = parse_json_or_default(fill_path_json.as_str())?;
    let fill_paint_spec: CanvasPaintSpec = parse_json(fill_paint_json.as_str())?;
    let fill_shadow_spec: CanvasShadowSpec = parse_json_or_default(fill_shadow_json.as_str())?;
    let clip_polygons: Vec<CanvasClipPolygon> = parse_json_or_default(clip_json.as_str())?;
    let transform: CanvasTransform = parse_json_or_default(transform_json.as_str())?;
    let composite = parse_composite_operation(composite_operation.as_str());
    let fill_rule = parse_fill_rule(fill_rule.as_str());
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "strokeFillPath");
    state.canvas_store.stroke_fill_path(
        node_id,
        canvas_width,
        canvas_height,
        stroke_path.as_slice(),
        &stroke_paint_spec,
        line_width as f32,
        stroke_opacity as f32,
        Some(&stroke_shadow_spec),
        fill_rule,
        &fill_paint_spec,
        fill_opacity as f32,
        Some(&fill_shadow_spec),
        clip_polygons.as_slice(),
        composite,
        transform,
    );
    Ok(())
}

#[napi(js_name = "op_canvas_fill_text_json")]
pub fn op_canvas_fill_text_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    text: String,
    x: f64,
    y: f64,
    font: String,
    letter_spacing: String,
    word_spacing: String,
    text_align: String,
    text_baseline: String,
    max_width: f64,
    paint_json: String,
    opacity: f64,
    shadow_color: String,
    shadow_blur: f64,
    shadow_offset_x: f64,
    shadow_offset_y: f64,
    clip_json: String,
    composite_operation: String,
    transform_json: String,
) -> Result<()> {
    if text.is_empty() || (max_width.is_finite() && max_width <= 0.0) {
        return Ok(());
    }

    let mut text_style = build_canvas_text_style(
        font.as_str(),
        letter_spacing.as_str(),
        word_spacing.as_str(),
        text_align.as_str(),
        text_baseline.as_str(),
    )?;
    apply_canvas_max_width(&mut text_style, text.as_str(), max_width);
    let paint_spec: CanvasPaintSpec = parse_json(paint_json.as_str())?;
    let shadow_spec = CanvasShadowSpec {
        color: shadow_color,
        blur: shadow_blur as f32,
        offset_x: shadow_offset_x as f32,
        offset_y: shadow_offset_y as f32,
    };
    let clip_polygons: Vec<CanvasClipPolygon> = parse_json_or_default(clip_json.as_str())?;
    let transform: CanvasTransform = parse_json_or_default(transform_json.as_str())?;
    let composite = parse_composite_operation(composite_operation.as_str());
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "fillText");
    state.canvas_store.fill_text(
        node_id,
        canvas_width,
        canvas_height,
        text.as_str(),
        x as f32,
        y as f32,
        &text_style,
        &paint_spec,
        opacity as f32,
        Some(&shadow_spec),
        clip_polygons.as_slice(),
        composite,
        transform,
    );
    Ok(())
}

#[napi(js_name = "op_canvas_draw_image_source_json")]
pub fn op_canvas_draw_image_source_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    source_json: String,
    sx: u32,
    sy: u32,
    sw: u32,
    sh: u32,
    dx: f64,
    dy: f64,
    dw: u32,
    dh: u32,
    opacity: f64,
    clip_json: String,
    composite_operation: String,
    transform_json: String,
) -> Result<()> {
    let source: CanvasImageSource = parse_json(source_json.as_str())?;
    let clip_polygons: Vec<CanvasClipPolygon> = parse_json_or_default(clip_json.as_str())?;
    let transform: CanvasTransform = parse_json_or_default(transform_json.as_str())?;
    let composite = parse_composite_operation(composite_operation.as_str());
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "drawImage");
    state.canvas_store.draw_image(
        node_id,
        canvas_width,
        canvas_height,
        &source,
        sx,
        sy,
        sw,
        sh,
        dx as f32,
        dy as f32,
        dw,
        dh,
        opacity as f32,
        clip_polygons.as_slice(),
        composite,
        transform,
    );
    Ok(())
}

#[napi(js_name = "op_canvas_get_image_data_json")]
pub fn op_canvas_get_image_data_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> Result<String> {
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "getImageData");
    serialize_json(&state.canvas_store.get_image_data(
        node_id,
        canvas_width,
        canvas_height,
        x,
        y,
        width,
        height,
    ))
}

#[napi(js_name = "op_canvas_debug_reset")]
pub fn op_canvas_debug_reset() -> Result<()> {
    let mut state = lock_state()?;
    state.canvas_debug = CanvasDebugState::default();
    Ok(())
}

#[napi(js_name = "op_canvas_debug_snapshot_json")]
pub fn op_canvas_debug_snapshot_json() -> Result<String> {
    let state = lock_state()?;
    serialize_json(&state.canvas_debug)
}

#[napi(js_name = "op_canvas_reset")]
pub fn op_canvas_reset() -> Result<()> {
    let mut state = lock_state()?;
    state.canvas_store = CanvasStore::default();
    state.canvas_debug = CanvasDebugState::default();
    state.webgl_store = WebGlStore::default();
    Ok(())
}

#[napi(js_name = "op_canvas_put_image_data_json")]
pub fn op_canvas_put_image_data_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    image_data_json: String,
    dx: i32,
    dy: i32,
    dirty_x: i32,
    dirty_y: i32,
    dirty_width: i32,
    dirty_height: i32,
) -> Result<()> {
    let image_data: CanvasImageData = parse_json(image_data_json.as_str())?;
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "putImageData");
    state.canvas_store.put_image_data(
        node_id,
        canvas_width,
        canvas_height,
        &image_data,
        dx,
        dy,
        dirty_x,
        dirty_y,
        dirty_width,
        dirty_height,
    );
    Ok(())
}

#[napi(js_name = "op_canvas_blur_json")]
pub fn op_canvas_blur_json(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    radius: f64,
) -> Result<()> {
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "blurCanvas");
    state
        .canvas_store
        .blur_canvas(node_id, canvas_width, canvas_height, radius as f32);
    Ok(())
}

#[napi(js_name = "op_canvas_probe_image_json")]
pub fn op_canvas_probe_image_json(source: String) -> Result<String> {
    let state = lock_state()?;
    let metadata = state
        .canvas_store
        .probe_image(source.as_str())
        .unwrap_or(CanvasImageMetadata {
            width: 0,
            height: 0,
        });
    serialize_json(&metadata)
}

#[napi(js_name = "op_canvas_to_data_url")]
pub fn op_canvas_to_data_url(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    mime_type: String,
    quality: f64,
) -> Result<String> {
    let mut state = lock_state()?;
    record_canvas_debug(&mut state, node_id, "toDataURL");
    let quality = if quality.is_nan() {
        None
    } else {
        Some(quality as f32)
    };
    state
        .canvas_store
        .to_data_url(
            node_id,
            canvas_width,
            canvas_height,
            mime_type.as_str(),
            quality,
        )
        .map_err(|error| render_error(error.to_string()))
}

#[napi(js_name = "op_webgl_create")]
pub fn op_webgl_create(
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    webgl2: bool,
) -> Result<u32> {
    let mut state = lock_state()?;
    let NativeRenderState {
        canvas_store,
        webgl_store,
        ..
    } = &mut *state;
    Ok(webgl_store.create_context(node_id, canvas_width, canvas_height, webgl2, canvas_store))
}

#[napi(js_name = "op_webgl_create_buffer")]
pub fn op_webgl_create_buffer(ctx_id: u32, buffer_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.create_buffer(ctx_id, buffer_id);
    Ok(())
}

#[napi(js_name = "op_webgl_delete_buffer")]
pub fn op_webgl_delete_buffer(ctx_id: u32, buffer_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.delete_buffer(ctx_id, buffer_id);
    Ok(())
}

#[napi(js_name = "op_webgl_bind_buffer")]
pub fn op_webgl_bind_buffer(ctx_id: u32, target: u32, buffer_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.bind_buffer(ctx_id, target, buffer_id);
    Ok(())
}

#[napi(js_name = "op_webgl_buffer_data_b64")]
pub fn op_webgl_buffer_data_b64(
    ctx_id: u32,
    target: u32,
    usage: u32,
    has_data: bool,
    size: u32,
    data_b64: String,
) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.buffer_data(
        ctx_id,
        target,
        usage,
        if has_data {
            Some(decode_b64(data_b64.as_str())?)
        } else {
            None
        },
        (!has_data).then_some(size),
    );
    Ok(())
}

#[napi(js_name = "op_webgl_buffer_sub_data_b64")]
pub fn op_webgl_buffer_sub_data_b64(
    ctx_id: u32,
    target: u32,
    offset: u32,
    data_b64: String,
) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .buffer_sub_data(ctx_id, target, offset, decode_b64(data_b64.as_str())?);
    Ok(())
}

#[napi(js_name = "op_webgl_create_shader")]
pub fn op_webgl_create_shader(ctx_id: u32, shader_id: u32, shader_type: u32) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .create_shader(ctx_id, shader_id, shader_type);
    Ok(())
}

#[napi(js_name = "op_webgl_delete_shader")]
pub fn op_webgl_delete_shader(ctx_id: u32, shader_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.delete_shader(ctx_id, shader_id);
    Ok(())
}

#[napi(js_name = "op_webgl_shader_source")]
pub fn op_webgl_shader_source(ctx_id: u32, shader_id: u32, source: String) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.shader_source(ctx_id, shader_id, source);
    Ok(())
}

#[napi(js_name = "op_webgl_compile_shader")]
pub fn op_webgl_compile_shader(ctx_id: u32, shader_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.compile_shader(ctx_id, shader_id);
    Ok(())
}

#[napi(js_name = "op_webgl_get_shader_parameter")]
pub fn op_webgl_get_shader_parameter(ctx_id: u32, shader_id: u32, pname: u32) -> Result<i32> {
    let mut state = lock_state()?;
    Ok(state
        .webgl_store
        .get_shader_parameter(ctx_id, shader_id, pname))
}

#[napi(js_name = "op_webgl_get_shader_info_log")]
pub fn op_webgl_get_shader_info_log(ctx_id: u32, shader_id: u32) -> Result<String> {
    let mut state = lock_state()?;
    Ok(state.webgl_store.get_shader_info_log(ctx_id, shader_id))
}

#[napi(js_name = "op_webgl_create_program")]
pub fn op_webgl_create_program(ctx_id: u32, program_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.create_program(ctx_id, program_id);
    Ok(())
}

#[napi(js_name = "op_webgl_delete_program")]
pub fn op_webgl_delete_program(ctx_id: u32, program_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.delete_program(ctx_id, program_id);
    Ok(())
}

#[napi(js_name = "op_webgl_attach_shader")]
pub fn op_webgl_attach_shader(ctx_id: u32, program_id: u32, shader_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .attach_shader(ctx_id, program_id, shader_id);
    Ok(())
}

#[napi(js_name = "op_webgl_detach_shader")]
pub fn op_webgl_detach_shader(ctx_id: u32, program_id: u32, shader_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .detach_shader(ctx_id, program_id, shader_id);
    Ok(())
}

#[napi(js_name = "op_webgl_link_program")]
pub fn op_webgl_link_program(ctx_id: u32, program_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.link_program(ctx_id, program_id);
    Ok(())
}

#[napi(js_name = "op_webgl_get_program_parameter")]
pub fn op_webgl_get_program_parameter(ctx_id: u32, program_id: u32, pname: u32) -> Result<i32> {
    let mut state = lock_state()?;
    Ok(state
        .webgl_store
        .get_program_parameter(ctx_id, program_id, pname))
}

#[napi(js_name = "op_webgl_get_program_info_log")]
pub fn op_webgl_get_program_info_log(ctx_id: u32, program_id: u32) -> Result<String> {
    let mut state = lock_state()?;
    Ok(state.webgl_store.get_program_info_log(ctx_id, program_id))
}

#[napi(js_name = "op_webgl_use_program")]
pub fn op_webgl_use_program(ctx_id: u32, program_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.use_program(ctx_id, program_id);
    Ok(())
}

#[napi(js_name = "op_webgl_get_attrib_location")]
pub fn op_webgl_get_attrib_location(ctx_id: u32, program_id: u32, name: String) -> Result<i32> {
    let mut state = lock_state()?;
    Ok(state
        .webgl_store
        .get_attrib_location(ctx_id, program_id, name.as_str()))
}

#[napi(js_name = "op_webgl_uniform_float_json")]
pub fn op_webgl_uniform_float_json(
    ctx_id: u32,
    program_id: u32,
    name: String,
    values_json: String,
) -> Result<()> {
    let values: Vec<f32> = parse_json_or_default(values_json.as_str())?;
    let mut state = lock_state()?;
    state
        .webgl_store
        .set_uniform_float(ctx_id, program_id, name.as_str(), values);
    Ok(())
}

#[napi(js_name = "op_webgl_uniform_int_json")]
pub fn op_webgl_uniform_int_json(
    ctx_id: u32,
    program_id: u32,
    name: String,
    values_json: String,
) -> Result<()> {
    let values: Vec<i32> = parse_json_or_default(values_json.as_str())?;
    let mut state = lock_state()?;
    state
        .webgl_store
        .set_uniform_int(ctx_id, program_id, name.as_str(), values);
    Ok(())
}

#[napi(js_name = "op_webgl_create_texture")]
pub fn op_webgl_create_texture(ctx_id: u32, texture_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.create_texture(ctx_id, texture_id);
    Ok(())
}

#[napi(js_name = "op_webgl_delete_texture")]
pub fn op_webgl_delete_texture(ctx_id: u32, texture_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.delete_texture(ctx_id, texture_id);
    Ok(())
}

#[napi(js_name = "op_webgl_active_texture")]
pub fn op_webgl_active_texture(ctx_id: u32, unit: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.active_texture(ctx_id, unit);
    Ok(())
}

#[napi(js_name = "op_webgl_bind_texture")]
pub fn op_webgl_bind_texture(ctx_id: u32, target: u32, texture_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.bind_texture(ctx_id, target, texture_id);
    Ok(())
}

#[napi(js_name = "op_webgl_tex_parameteri")]
pub fn op_webgl_tex_parameteri(ctx_id: u32, target: u32, pname: u32, value: i32) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .tex_parameteri(ctx_id, target, pname, value);
    Ok(())
}

#[napi(js_name = "op_webgl_pixel_storei")]
pub fn op_webgl_pixel_storei(ctx_id: u32, pname: u32, value: i32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.pixel_storei(ctx_id, pname, value);
    Ok(())
}

#[napi(js_name = "op_webgl_tex_image_2d_b64")]
pub fn op_webgl_tex_image_2d_b64(
    ctx_id: u32,
    target: u32,
    internal_format: u32,
    width: u32,
    height: u32,
    data_b64: String,
) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.tex_image_2d(
        ctx_id,
        target,
        internal_format,
        width,
        height,
        decode_b64(data_b64.as_str())?,
    );
    Ok(())
}

#[napi(js_name = "op_webgl_tex_sub_image_2d_b64")]
pub fn op_webgl_tex_sub_image_2d_b64(
    ctx_id: u32,
    target: u32,
    xoffset: u32,
    yoffset: u32,
    width: u32,
    height: u32,
    data_b64: String,
) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.tex_sub_image_2d(
        ctx_id,
        target,
        xoffset,
        yoffset,
        width,
        height,
        decode_b64(data_b64.as_str())?,
    );
    Ok(())
}

#[napi(js_name = "op_webgl_generate_mipmap")]
pub fn op_webgl_generate_mipmap(ctx_id: u32, target: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.generate_mipmap(ctx_id, target);
    Ok(())
}

#[napi(js_name = "op_webgl_create_vertex_array")]
pub fn op_webgl_create_vertex_array(ctx_id: u32, vao_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.create_vertex_array(ctx_id, vao_id);
    Ok(())
}

#[napi(js_name = "op_webgl_delete_vertex_array")]
pub fn op_webgl_delete_vertex_array(ctx_id: u32, vao_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.delete_vertex_array(ctx_id, vao_id);
    Ok(())
}

#[napi(js_name = "op_webgl_bind_vertex_array")]
pub fn op_webgl_bind_vertex_array(ctx_id: u32, vao_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.bind_vertex_array(ctx_id, vao_id);
    Ok(())
}

#[napi(js_name = "op_webgl_vertex_attrib_pointer")]
pub fn op_webgl_vertex_attrib_pointer(
    ctx_id: u32,
    index: u32,
    size: i32,
    data_type: u32,
    normalized: bool,
    stride: i32,
    offset: i32,
) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .vertex_attrib_pointer(ctx_id, index, size, data_type, normalized, stride, offset);
    Ok(())
}

#[napi(js_name = "op_webgl_set_vertex_attrib_enabled")]
pub fn op_webgl_set_vertex_attrib_enabled(ctx_id: u32, index: u32, enabled: bool) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .set_vertex_attrib_enabled(ctx_id, index, enabled);
    Ok(())
}

#[napi(js_name = "op_webgl_set_vertex_attrib_value_json")]
pub fn op_webgl_set_vertex_attrib_value_json(
    ctx_id: u32,
    index: u32,
    value_json: String,
) -> Result<()> {
    let values: Vec<f32> = parse_json_or_default(value_json.as_str())?;
    let mut value = [0.0f32, 0.0, 0.0, 1.0];
    for (slot, entry) in values.into_iter().take(4).enumerate() {
        value[slot] = entry;
    }
    let mut state = lock_state()?;
    state
        .webgl_store
        .set_vertex_attrib_value(ctx_id, index, value);
    Ok(())
}

#[napi(js_name = "op_webgl_blend_func")]
pub fn op_webgl_blend_func(ctx_id: u32, src: u32, dst: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.blend_func(ctx_id, src, dst);
    Ok(())
}

#[napi(js_name = "op_webgl_blend_func_separate")]
pub fn op_webgl_blend_func_separate(
    ctx_id: u32,
    src_rgb: u32,
    dst_rgb: u32,
    src_alpha: u32,
    dst_alpha: u32,
) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .blend_func_separate(ctx_id, src_rgb, dst_rgb, src_alpha, dst_alpha);
    Ok(())
}

#[napi(js_name = "op_webgl_blend_equation")]
pub fn op_webgl_blend_equation(ctx_id: u32, mode: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.blend_equation(ctx_id, mode);
    Ok(())
}

#[napi(js_name = "op_webgl_blend_equation_separate")]
pub fn op_webgl_blend_equation_separate(ctx_id: u32, rgb: u32, alpha: u32) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .blend_equation_separate(ctx_id, rgb, alpha);
    Ok(())
}

#[napi(js_name = "op_webgl_create_framebuffer")]
pub fn op_webgl_create_framebuffer(ctx_id: u32, framebuffer_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.create_framebuffer(ctx_id, framebuffer_id);
    Ok(())
}

#[napi(js_name = "op_webgl_bind_framebuffer")]
pub fn op_webgl_bind_framebuffer(ctx_id: u32, target: u32, framebuffer_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .bind_framebuffer(ctx_id, target, framebuffer_id);
    Ok(())
}

#[napi(js_name = "op_webgl_framebuffer_texture_2d")]
pub fn op_webgl_framebuffer_texture_2d(
    ctx_id: u32,
    target: u32,
    attachment: u32,
    textarget: u32,
    texture_id: u32,
) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .framebuffer_texture_2d(ctx_id, target, attachment, textarget, texture_id);
    Ok(())
}

#[napi(js_name = "op_webgl_check_framebuffer_status")]
pub fn op_webgl_check_framebuffer_status(ctx_id: u32, target: u32) -> Result<u32> {
    let mut state = lock_state()?;
    Ok(state.webgl_store.check_framebuffer_status(ctx_id, target))
}

#[napi(js_name = "op_webgl_create_renderbuffer")]
pub fn op_webgl_create_renderbuffer(ctx_id: u32, renderbuffer_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .create_renderbuffer(ctx_id, renderbuffer_id);
    Ok(())
}

#[napi(js_name = "op_webgl_bind_renderbuffer")]
pub fn op_webgl_bind_renderbuffer(ctx_id: u32, target: u32, renderbuffer_id: u32) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .bind_renderbuffer(ctx_id, target, renderbuffer_id);
    Ok(())
}

#[napi(js_name = "op_webgl_renderbuffer_storage")]
pub fn op_webgl_renderbuffer_storage(
    ctx_id: u32,
    target: u32,
    internal_format: u32,
    width: u32,
    height: u32,
) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .renderbuffer_storage(ctx_id, target, internal_format, width, height);
    Ok(())
}

#[napi(js_name = "op_webgl_clear_color")]
pub fn op_webgl_clear_color(ctx_id: u32, r: f64, g: f64, b: f64, a: f64) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .clear_color(ctx_id, r as f32, g as f32, b as f32, a as f32);
    Ok(())
}

#[napi(js_name = "op_webgl_clear_depth")]
pub fn op_webgl_clear_depth(ctx_id: u32, value: f64) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.clear_depth(ctx_id, value as f32);
    Ok(())
}

#[napi(js_name = "op_webgl_clear_stencil")]
pub fn op_webgl_clear_stencil(ctx_id: u32, value: i32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.clear_stencil(ctx_id, value);
    Ok(())
}

#[napi(js_name = "op_webgl_stencil_func")]
pub fn op_webgl_stencil_func(ctx_id: u32, func: u32, reference: i32, mask: u32) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .stencil_func(ctx_id, func, reference, mask);
    Ok(())
}

#[napi(js_name = "op_webgl_stencil_func_separate")]
pub fn op_webgl_stencil_func_separate(
    ctx_id: u32,
    face: u32,
    func: u32,
    reference: i32,
    mask: u32,
) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .stencil_func_separate(ctx_id, face, func, reference, mask);
    Ok(())
}

#[napi(js_name = "op_webgl_stencil_mask")]
pub fn op_webgl_stencil_mask(ctx_id: u32, mask: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.stencil_mask(ctx_id, mask);
    Ok(())
}

#[napi(js_name = "op_webgl_stencil_mask_separate")]
pub fn op_webgl_stencil_mask_separate(ctx_id: u32, face: u32, mask: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.stencil_mask_separate(ctx_id, face, mask);
    Ok(())
}

#[napi(js_name = "op_webgl_stencil_op")]
pub fn op_webgl_stencil_op(ctx_id: u32, fail: u32, depth_fail: u32, pass: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.stencil_op(ctx_id, fail, depth_fail, pass);
    Ok(())
}

#[napi(js_name = "op_webgl_stencil_op_separate")]
pub fn op_webgl_stencil_op_separate(
    ctx_id: u32,
    face: u32,
    fail: u32,
    depth_fail: u32,
    pass: u32,
) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .stencil_op_separate(ctx_id, face, fail, depth_fail, pass);
    Ok(())
}

#[napi(js_name = "op_webgl_viewport")]
pub fn op_webgl_viewport(ctx_id: u32, x: i32, y: i32, width: i32, height: i32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.viewport(ctx_id, x, y, width, height);
    Ok(())
}

#[napi(js_name = "op_webgl_scissor")]
pub fn op_webgl_scissor(ctx_id: u32, x: i32, y: i32, width: i32, height: i32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.scissor(ctx_id, x, y, width, height);
    Ok(())
}

#[napi(js_name = "op_webgl_color_mask")]
pub fn op_webgl_color_mask(
    ctx_id: u32,
    red: bool,
    green: bool,
    blue: bool,
    alpha: bool,
) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .color_mask(ctx_id, red, green, blue, alpha);
    Ok(())
}

#[napi(js_name = "op_webgl_depth_mask")]
pub fn op_webgl_depth_mask(ctx_id: u32, enabled: bool) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.depth_mask(ctx_id, enabled);
    Ok(())
}

#[napi(js_name = "op_webgl_depth_func")]
pub fn op_webgl_depth_func(ctx_id: u32, value: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.depth_func(ctx_id, value);
    Ok(())
}

#[napi(js_name = "op_webgl_cull_face_mode")]
pub fn op_webgl_cull_face_mode(ctx_id: u32, value: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.cull_face_mode(ctx_id, value);
    Ok(())
}

#[napi(js_name = "op_webgl_front_face")]
pub fn op_webgl_front_face(ctx_id: u32, value: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.front_face(ctx_id, value);
    Ok(())
}

#[napi(js_name = "op_webgl_line_width")]
pub fn op_webgl_line_width(ctx_id: u32, value: f64) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.line_width(ctx_id, value as f32);
    Ok(())
}

#[napi(js_name = "op_webgl_polygon_offset")]
pub fn op_webgl_polygon_offset(ctx_id: u32, factor: f64, units: f64) -> Result<()> {
    let mut state = lock_state()?;
    state
        .webgl_store
        .polygon_offset(ctx_id, factor as f32, units as f32);
    Ok(())
}

#[napi(js_name = "op_webgl_enable")]
pub fn op_webgl_enable(ctx_id: u32, capability: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.set_capability(ctx_id, capability, true);
    Ok(())
}

#[napi(js_name = "op_webgl_disable")]
pub fn op_webgl_disable(ctx_id: u32, capability: u32) -> Result<()> {
    let mut state = lock_state()?;
    state.webgl_store.set_capability(ctx_id, capability, false);
    Ok(())
}

#[napi(js_name = "op_webgl_clear")]
pub fn op_webgl_clear(
    ctx_id: u32,
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    mask: u32,
    present: bool,
) -> Result<()> {
    let mut state = lock_state()?;
    let NativeRenderState {
        canvas_store,
        webgl_store,
        ..
    } = &mut *state;
    webgl_store.clear(
        ctx_id,
        node_id,
        canvas_width,
        canvas_height,
        mask,
        canvas_store,
        present,
    );
    Ok(())
}

#[napi(js_name = "op_webgl_draw_arrays")]
pub fn op_webgl_draw_arrays(
    ctx_id: u32,
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    mode: u32,
    first: i32,
    count: i32,
) -> Result<()> {
    let mut state = lock_state()?;
    let NativeRenderState {
        canvas_store,
        webgl_store,
        ..
    } = &mut *state;
    webgl_store.draw_arrays(
        ctx_id,
        node_id,
        canvas_width,
        canvas_height,
        mode,
        first,
        count,
        canvas_store,
    );
    Ok(())
}

#[napi(js_name = "op_webgl_draw_elements")]
pub fn op_webgl_draw_elements(
    ctx_id: u32,
    node_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    mode: u32,
    count: i32,
    index_type: u32,
    offset: i32,
) -> Result<()> {
    let mut state = lock_state()?;
    let NativeRenderState {
        canvas_store,
        webgl_store,
        ..
    } = &mut *state;
    webgl_store.draw_elements(
        ctx_id,
        node_id,
        canvas_width,
        canvas_height,
        mode,
        count,
        index_type,
        offset,
        canvas_store,
    );
    Ok(())
}

#[napi(js_name = "op_webgl_read_pixels_json")]
pub fn op_webgl_read_pixels_json(
    ctx_id: u32,
    canvas_width: u32,
    canvas_height: u32,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> Result<String> {
    let mut state = lock_state()?;
    let result: WebGlReadPixelsResult =
        state
            .webgl_store
            .read_pixels(ctx_id, canvas_width, canvas_height, x, y, width, height);
    serialize_json(&result)
}

#[napi(js_name = "op_webgl_get_error")]
pub fn op_webgl_get_error(ctx_id: u32) -> Result<u32> {
    let mut state = lock_state()?;
    Ok(state.webgl_store.get_error(ctx_id))
}

// --- WebAudio offline rendering ---------------------------------------------
//
// Routes JS-side OfflineAudioContext rendering through the deterministic
// pure-Rust DSP pipeline in `steer-audio` (rustfft + symphonia decoder). The
// graph is described as a JSON `AudioGraphSpec` (see `steer-audio/src/lib.rs`)
// and the result is returned as a JSON `AudioRenderResult` containing
// destination channels plus per-analyser snapshots. Analyser float buffers
// are what plv2 task 2 reads for audio fingerprinting; producing them in
// Rust keeps the output deterministic across host hardware.

#[napi(js_name = "op_audio_render_graph_json")]
pub fn op_audio_render_graph_json(spec_json: String) -> Result<String> {
    let spec: steer_audio::AudioGraphSpec = serde_json::from_str(&spec_json)
        .map_err(|e| render_error(format!("audio graph spec parse failed: {e}")))?;
    let result = steer_audio::render_graph(spec)
        .map_err(|e| render_error(format!("audio graph render failed: {e}")))?;
    serialize_json(&result)
}

#[napi(js_name = "op_audio_decode_data")]
pub fn op_audio_decode_data(
    bytes: napi::bindgen_prelude::Buffer,
    sample_rate: u32,
) -> Result<String> {
    let buffer = steer_audio::decode_audio_data(bytes.as_ref(), sample_rate)
        .map_err(|e| render_error(format!("audio decode failed: {e}")))?;
    serialize_json(&buffer)
}
