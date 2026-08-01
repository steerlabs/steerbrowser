use std::io::Cursor;
use std::io::Write;

use anyhow::{Context, Result};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine as _;
use png::{BitDepth, ColorType, Encoder};
use steer_font::{shape_text, text_advance, FontRequest, FontStyle, GlyphImageKind};
use steer_layout::{LayoutRect, LayoutSnapshot, NodeKind};
use steer_paint::{PaintNode, PaintTextRun};

#[path = "../../steer-js/src/canvas.rs"]
mod canvas;
#[path = "../../steer-js/src/webgl.rs"]
mod webgl;

#[cfg(feature = "node-addon")]
mod node_addon;

use canvas::Pixmap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncodedImage {
    pub mime_type: String,
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RenderOptions {
    pub scale: f32,
    pub background: [u8; 4],
    pub surface_width: Option<u32>,
    pub surface_height: Option<u32>,
    pub vision_deficiency: RenderVisionDeficiency,
    pub disabled_image_types: RenderDisabledImageTypes,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum RenderVisionDeficiency {
    #[default]
    None,
    BlurredVision,
    ReducedContrast,
    Achromatopsia,
    Deuteranopia,
    Protanopia,
    Tritanopia,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RenderDisabledImageTypes {
    pub avif: bool,
    pub webp: bool,
}

impl Default for RenderOptions {
    fn default() -> Self {
        Self {
            scale: 1.0,
            background: [255, 255, 255, 255],
            surface_width: None,
            surface_height: None,
            vision_deficiency: RenderVisionDeficiency::None,
            disabled_image_types: RenderDisabledImageTypes::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderResult {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
pub struct RenderSurface {
    pub width: u32,
    pub height: u32,
    pixmap: Pixmap,
}

impl RenderSurface {
    pub fn new(width: u32, height: u32) -> Self {
        Self {
            width,
            height,
            pixmap: Pixmap::new(width.max(1), height.max(1))
                .expect("pixmap dimensions must be non-zero"),
        }
    }

    pub fn fill_solid(&mut self, rgba: [u8; 4]) {
        for chunk in self.pixmap.data_mut().chunks_exact_mut(4) {
            chunk.copy_from_slice(&rgba);
        }
    }

    pub fn fill_rect(&mut self, rect: LayoutRect, rgba: [u8; 4]) {
        self.fill_rect_clipped(rect, rgba, None, 1.0);
    }

    pub fn fill_rect_clipped(
        &mut self,
        rect: LayoutRect,
        rgba: [u8; 4],
        clip: Option<LayoutRect>,
        alpha_scale: f32,
    ) {
        let clipped = clip_rect(rect, self.width, self.height);
        let clipped = intersect_rect_optional(clipped, clip);
        if clipped.width <= 0 || clipped.height <= 0 || rgba[3] == 0 || alpha_scale <= 0.0 {
            return;
        }

        let data = self.pixmap.data_mut();
        for y in clipped.y..(clipped.y + clipped.height) {
            for x in clipped.x..(clipped.x + clipped.width) {
                blend_pixel(data, self.width, x, y, rgba, 255, clip, alpha_scale);
            }
        }
    }

    pub fn fill_rounded_rect(
        &mut self,
        rect: LayoutRect,
        rgba: [u8; 4],
        radius: &steer_paint::PaintRadius,
        clip: Option<LayoutRect>,
        alpha_scale: f32,
    ) {
        let clipped = intersect_rect_optional(clip_rect(rect, self.width, self.height), clip);
        if clipped.width <= 0 || clipped.height <= 0 || rgba[3] == 0 || alpha_scale <= 0.0 {
            return;
        }

        let data = self.pixmap.data_mut();
        for y in clipped.y..(clipped.y + clipped.height) {
            for x in clipped.x..(clipped.x + clipped.width) {
                if !point_in_rounded_rect(x, y, rect, radius) {
                    continue;
                }
                blend_pixel(data, self.width, x, y, rgba, 255, clip, alpha_scale);
            }
        }
    }

    pub fn fill_rect_masked_by_rounded_rect(
        &mut self,
        rect: LayoutRect,
        rgba: [u8; 4],
        mask_rect: LayoutRect,
        mask_radius: &steer_paint::PaintRadius,
        clip: Option<LayoutRect>,
        alpha_scale: f32,
    ) {
        let clipped = intersect_rect_optional(clip_rect(rect, self.width, self.height), clip);
        if clipped.width <= 0 || clipped.height <= 0 || rgba[3] == 0 || alpha_scale <= 0.0 {
            return;
        }

        let data = self.pixmap.data_mut();
        for y in clipped.y..(clipped.y + clipped.height) {
            for x in clipped.x..(clipped.x + clipped.width) {
                if !point_in_rounded_rect(x, y, mask_rect, mask_radius) {
                    continue;
                }
                blend_pixel(data, self.width, x, y, rgba, 255, clip, alpha_scale);
            }
        }
    }

    pub fn stroke_border(
        &mut self,
        rect: LayoutRect,
        border: &steer_paint::PaintBorder,
        radius: &steer_paint::PaintRadius,
        clip: Option<LayoutRect>,
    ) {
        paint_border_side(
            self,
            border.top.width,
            &border.top.style,
            rect,
            radius,
            clip,
            Side::Top,
            parse_color(border.top.color.as_str()),
        );
        paint_border_side(
            self,
            border.right.width,
            &border.right.style,
            rect,
            radius,
            clip,
            Side::Right,
            parse_color(border.right.color.as_str()),
        );
        paint_border_side(
            self,
            border.bottom.width,
            &border.bottom.style,
            rect,
            radius,
            clip,
            Side::Bottom,
            parse_color(border.bottom.color.as_str()),
        );
        paint_border_side(
            self,
            border.left.width,
            &border.left.style,
            rect,
            radius,
            clip,
            Side::Left,
            parse_color(border.left.color.as_str()),
        );
    }

    #[allow(clippy::too_many_arguments)]
    pub fn draw_text_block(
        &mut self,
        rect: LayoutRect,
        text: &str,
        color: [u8; 4],
        font_family: &str,
        font_size: i32,
        font_weight: &str,
        font_style: &str,
        letter_spacing: f32,
        word_spacing: f32,
        line_height: i32,
        clip: Option<LayoutRect>,
        alpha_scale: f32,
    ) {
        if text.trim().is_empty() || rect.width <= 2 || rect.height <= 2 || color[3] == 0 {
            return;
        }

        let request = FontRequest {
            families: font_family,
            size_px: font_size.max(1) as f32,
            weight: parse_font_weight(font_weight),
            style: FontStyle::from_css(font_style),
            letter_spacing,
            word_spacing,
        };
        let padding_x = 8;
        let padding_y = ((rect.height - font_size).max(0) / 2).min(8);
        let mut pen_x = rect.x + padding_x;
        let mut baseline_y = rect.y + padding_y + font_size;
        let max_x = rect.x + rect.width - padding_x;
        let max_y = rect.y + rect.height - padding_y;
        let space_advance = text_advance(request, " ").ceil() as i32;

        for word in text.split_whitespace() {
            let shaped = shape_text(request, word);
            let word_width = shaped.width().ceil() as i32;
            if pen_x > rect.x + padding_x && pen_x + word_width > max_x {
                pen_x = rect.x + padding_x;
                baseline_y += line_height.max(font_size + 2);
            }
            if baseline_y > max_y {
                break;
            }

            for (index, glyph) in shaped.glyphs().iter().enumerate() {
                let Some(mask) = shaped.rasterize_glyph(index) else {
                    continue;
                };
                let glyph_x = pen_x + glyph.x.floor() as i32 + mask.left;
                let glyph_y = baseline_y - glyph.y_offset.floor() as i32 - mask.top;
                match mask.kind {
                    GlyphImageKind::Alpha => self.draw_bitmap(
                        glyph_x,
                        glyph_y,
                        mask.width as usize,
                        mask.height as usize,
                        &mask.data,
                        color,
                        clip,
                        alpha_scale,
                    ),
                    GlyphImageKind::Color => self.draw_rgba_bitmap(
                        glyph_x,
                        glyph_y,
                        mask.width as usize,
                        mask.height as usize,
                        &mask.data,
                        clip,
                        alpha_scale,
                    ),
                }
            }

            pen_x += word_width + space_advance;
        }
    }

    pub fn draw_text_runs_block(
        &mut self,
        rect: LayoutRect,
        runs: &[PaintTextRun],
        clip: Option<LayoutRect>,
        alpha_scale: f32,
    ) {
        if runs.is_empty() || rect.width <= 2 || rect.height <= 2 {
            return;
        }
        let padding_x = 8;
        let first_font_size = runs
            .iter()
            .find(|run| !run.text.trim().is_empty())
            .map(|run| run.style.font_size.max(10))
            .unwrap_or(16);
        let padding_y = ((rect.height - first_font_size).max(0) / 2).min(8);
        let mut pen_x = rect.x + padding_x;
        let mut baseline_y = rect.y + padding_y + first_font_size;
        let max_x = rect.x + rect.width - padding_x;
        let max_y = rect.y + rect.height - padding_y;

        for run in runs {
            let color = parse_color(run.style.color.as_str());
            if run.text.trim().is_empty() {
                continue;
            }
            let font_size = run.style.font_size.max(10);
            let request = FontRequest {
                families: run.style.font_family.as_str(),
                size_px: font_size.max(1) as f32,
                weight: parse_font_weight(run.style.font_weight.as_str()),
                style: FontStyle::from_css(run.style.font_style.as_str()),
                letter_spacing: run.style.letter_spacing,
                word_spacing: run.style.word_spacing,
            };
            let line_height = run.style.line_height.max(font_size + 2);
            let space_advance = text_advance(request, " ").ceil() as i32;
            for word in run.text.split_whitespace() {
                let shaped = shape_text(request, word);
                let word_width = shaped.width().ceil() as i32;
                if pen_x > rect.x + padding_x && pen_x + word_width > max_x {
                    pen_x = rect.x + padding_x;
                    baseline_y += line_height;
                }
                if baseline_y > max_y {
                    return;
                }
                let decoration_rect = LayoutRect {
                    x: pen_x - 2,
                    y: baseline_y - font_size,
                    width: word_width + 4,
                    height: line_height.max(font_size),
                };
                if run.pseudo_element.is_some() {
                    self.paint_text_run_decoration(decoration_rect, &run.style, clip, alpha_scale);
                }
                if color[3] == 0 {
                    pen_x += word_width + space_advance;
                    continue;
                }
                for (index, glyph) in shaped.glyphs().iter().enumerate() {
                    let Some(mask) = shaped.rasterize_glyph(index) else {
                        continue;
                    };
                    let glyph_x = pen_x + glyph.x.floor() as i32 + mask.left;
                    let glyph_y = baseline_y - glyph.y_offset.floor() as i32 - mask.top;
                    match mask.kind {
                        GlyphImageKind::Alpha => self.draw_bitmap(
                            glyph_x,
                            glyph_y,
                            mask.width as usize,
                            mask.height as usize,
                            &mask.data,
                            color,
                            clip,
                            alpha_scale,
                        ),
                        GlyphImageKind::Color => self.draw_rgba_bitmap(
                            glyph_x,
                            glyph_y,
                            mask.width as usize,
                            mask.height as usize,
                            &mask.data,
                            clip,
                            alpha_scale,
                        ),
                    }
                }
                pen_x += word_width + space_advance;
            }
        }
    }

    fn paint_text_run_decoration(
        &mut self,
        rect: LayoutRect,
        style: &steer_paint::PaintStyle,
        clip: Option<LayoutRect>,
        alpha_scale: f32,
    ) {
        if rect.width <= 0 || rect.height <= 0 {
            return;
        }
        let background = parse_color(style.background_color.as_str());
        if background[3] > 0 {
            if has_radius(&style.border_radius) {
                self.fill_rounded_rect(rect, background, &style.border_radius, clip, alpha_scale);
            } else {
                self.fill_rect_clipped(rect, background, clip, alpha_scale);
            }
        }
        self.stroke_border(rect, &style.border, &style.border_radius, clip);
    }

    pub fn encode_png(&self) -> Result<EncodedImage> {
        let mut bytes = Vec::new();
        let mut encoder = Encoder::new(&mut bytes, self.width, self.height);
        encoder.set_color(ColorType::Rgba);
        encoder.set_depth(BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .context("failed to create PNG encoder header")?;
        writer
            .write_image_data(self.pixmap.data())
            .context("failed to encode RGBA image data as PNG")?;
        drop(writer);
        Ok(EncodedImage {
            mime_type: "image/png".to_string(),
            bytes,
            width: self.width,
            height: self.height,
        })
    }

    pub fn rgba(&self) -> &[u8] {
        self.pixmap.data()
    }

    pub fn composite_surface(
        &mut self,
        other: &RenderSurface,
        alpha_scale: f32,
        clip: Option<LayoutRect>,
    ) {
        if alpha_scale <= 0.0 {
            return;
        }
        let bounds = intersect_rect_optional(
            LayoutRect {
                x: 0,
                y: 0,
                width: self.width as i32,
                height: self.height as i32,
            },
            clip,
        );
        let src = other.pixmap.data();
        let dst = self.pixmap.data_mut();
        for y in bounds.y..(bounds.y + bounds.height) {
            for x in bounds.x..(bounds.x + bounds.width) {
                let offset = ((y as usize) * self.width as usize + x as usize) * 4;
                if offset + 3 >= src.len() {
                    continue;
                }
                let color = [
                    src[offset],
                    src[offset + 1],
                    src[offset + 2],
                    src[offset + 3],
                ];
                if color[3] == 0 {
                    continue;
                }
                blend_pixel(dst, self.width, x, y, color, 255, clip, alpha_scale);
            }
        }
    }

    pub fn draw_rgba_image(
        &mut self,
        rect: LayoutRect,
        pixels: &[u8],
        source_width: u32,
        source_height: u32,
        clip: Option<LayoutRect>,
        alpha_scale: f32,
    ) {
        let clipped = intersect_rect_optional(clip_rect(rect, self.width, self.height), clip);
        if clipped.width <= 0
            || clipped.height <= 0
            || source_width == 0
            || source_height == 0
            || alpha_scale <= 0.0
        {
            return;
        }

        let data = self.pixmap.data_mut();
        for y in clipped.y..(clipped.y + clipped.height) {
            let src_y = (((y - rect.y) as f32 / rect.height.max(1) as f32) * source_height as f32)
                .floor()
                .clamp(0.0, (source_height - 1) as f32) as u32;
            for x in clipped.x..(clipped.x + clipped.width) {
                let src_x = (((x - rect.x) as f32 / rect.width.max(1) as f32) * source_width as f32)
                    .floor()
                    .clamp(0.0, (source_width - 1) as f32) as u32;
                let offset = ((src_y * source_width + src_x) * 4) as usize;
                if offset + 3 >= pixels.len() {
                    continue;
                }
                let rgba = [
                    pixels[offset],
                    pixels[offset + 1],
                    pixels[offset + 2],
                    pixels[offset + 3],
                ];
                blend_pixel(data, self.width, x, y, rgba, 255, clip, alpha_scale);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_bitmap(
        &mut self,
        x: i32,
        y: i32,
        width: usize,
        height: usize,
        bitmap: &[u8],
        color: [u8; 4],
        clip: Option<LayoutRect>,
        alpha_scale: f32,
    ) {
        let data = self.pixmap.data_mut();
        for row in 0..height {
            for column in 0..width {
                let coverage = bitmap[row * width + column];
                if coverage == 0 {
                    continue;
                }
                blend_pixel(
                    data,
                    self.width,
                    x + column as i32,
                    y + row as i32,
                    color,
                    coverage,
                    clip,
                    alpha_scale,
                );
            }
        }
    }

    // Raster hot path keeps bitmap placement fields split to avoid transient structs per glyph.
    #[allow(clippy::too_many_arguments)]
    fn draw_rgba_bitmap(
        &mut self,
        x: i32,
        y: i32,
        width: usize,
        height: usize,
        bitmap: &[u8],
        clip: Option<LayoutRect>,
        alpha_scale: f32,
    ) {
        let data = self.pixmap.data_mut();
        for row in 0..height {
            for column in 0..width {
                let offset = (row * width + column) * 4;
                let rgba = [
                    bitmap.get(offset).copied().unwrap_or(0),
                    bitmap.get(offset + 1).copied().unwrap_or(0),
                    bitmap.get(offset + 2).copied().unwrap_or(0),
                    bitmap.get(offset + 3).copied().unwrap_or(0),
                ];
                if rgba[3] == 0 {
                    continue;
                }
                blend_pixel(
                    data,
                    self.width,
                    x + column as i32,
                    y + row as i32,
                    rgba,
                    255,
                    clip,
                    alpha_scale,
                );
            }
        }
    }

    fn apply_vision_deficiency(&mut self, deficiency: RenderVisionDeficiency) {
        match deficiency {
            RenderVisionDeficiency::None => {}
            RenderVisionDeficiency::BlurredVision => self.apply_box_blur(),
            RenderVisionDeficiency::ReducedContrast => {
                for pixel in self.pixmap.data_mut().chunks_exact_mut(4) {
                    for channel in &mut pixel[..3] {
                        *channel = (128.0 + ((*channel as f32) - 128.0) * 0.6).round() as u8;
                    }
                }
            }
            RenderVisionDeficiency::Achromatopsia => {
                for pixel in self.pixmap.data_mut().chunks_exact_mut(4) {
                    let luminance = luminance(pixel[0], pixel[1], pixel[2]);
                    pixel[0] = luminance;
                    pixel[1] = luminance;
                    pixel[2] = luminance;
                }
            }
            RenderVisionDeficiency::Deuteranopia => self.apply_color_matrix([
                [0.625, 0.375, 0.0],
                [0.700, 0.300, 0.0],
                [0.0, 0.300, 0.700],
            ]),
            RenderVisionDeficiency::Protanopia => self.apply_color_matrix([
                [0.567, 0.433, 0.0],
                [0.558, 0.442, 0.0],
                [0.0, 0.242, 0.758],
            ]),
            RenderVisionDeficiency::Tritanopia => self.apply_color_matrix([
                [0.950, 0.050, 0.0],
                [0.0, 0.433, 0.567],
                [0.0, 0.475, 0.525],
            ]),
        }
    }

    fn apply_color_matrix(&mut self, matrix: [[f32; 3]; 3]) {
        for pixel in self.pixmap.data_mut().chunks_exact_mut(4) {
            let red = pixel[0] as f32;
            let green = pixel[1] as f32;
            let blue = pixel[2] as f32;
            pixel[0] = clamp_color(red * matrix[0][0] + green * matrix[0][1] + blue * matrix[0][2]);
            pixel[1] = clamp_color(red * matrix[1][0] + green * matrix[1][1] + blue * matrix[1][2]);
            pixel[2] = clamp_color(red * matrix[2][0] + green * matrix[2][1] + blue * matrix[2][2]);
        }
    }

    fn apply_box_blur(&mut self) {
        let source = self.pixmap.data().to_vec();
        let width = self.width as i32;
        let height = self.height as i32;
        let target = self.pixmap.data_mut();
        for y in 0..height {
            for x in 0..width {
                let mut totals = [0u32; 4];
                let mut count = 0u32;
                for sample_y in (y - 1).max(0)..=(y + 1).min(height - 1) {
                    for sample_x in (x - 1).max(0)..=(x + 1).min(width - 1) {
                        let offset = ((sample_y * width + sample_x) * 4) as usize;
                        totals[0] += source[offset] as u32;
                        totals[1] += source[offset + 1] as u32;
                        totals[2] += source[offset + 2] as u32;
                        totals[3] += source[offset + 3] as u32;
                        count += 1;
                    }
                }
                let offset = ((y * width + x) * 4) as usize;
                target[offset] = (totals[0] / count) as u8;
                target[offset + 1] = (totals[1] / count) as u8;
                target[offset + 2] = (totals[2] / count) as u8;
                target[offset + 3] = (totals[3] / count) as u8;
            }
        }
    }
}

/// Paint a tree into a fresh surface and return it (no PNG encode). Infallible
/// — the only fallible step in a render is PNG encoding, which callers do
/// separately. The paint tree's rects are taken as-is, so a caller rendering a
/// vertical window of a tall page translates the tree to surface-local
/// coordinates first (see `steer_paint::translate_paint_tree`).
pub fn rasterize_surface(
    snapshot: &LayoutSnapshot,
    paint_tree: &[PaintNode],
    options: RenderOptions,
) -> RenderSurface {
    let mut surface = RenderSurface::new(
        options
            .surface_width
            .unwrap_or(snapshot.viewport.width.max(1) as u32)
            .max(1),
        options
            .surface_height
            .unwrap_or(snapshot.viewport.height.max(1) as u32)
            .max(1),
    );
    surface.fill_solid(options.background);

    for node in paint_tree {
        paint_node_recursive(&mut surface, node, None, options.disabled_image_types);
    }
    surface.apply_vision_deficiency(options.vision_deficiency);
    surface
}

pub fn rasterize(
    snapshot: &LayoutSnapshot,
    paint_tree: &[PaintNode],
    options: RenderOptions,
) -> Result<RenderResult> {
    let surface = rasterize_surface(snapshot, paint_tree, options);
    let encoded = surface.encode_png()?;
    Ok(RenderResult {
        png: encoded.bytes,
        width: encoded.width,
        height: encoded.height,
    })
}

/// Encode an image of `width × total_height` by producing it in vertical tiles
/// and streaming each tile's rows straight into the PNG. `produce_tile(origin_y,
/// tile_height)` must return a `width × tile_height` surface holding document
/// rows `[origin_y, origin_y + tile_height)` in surface-local coordinates.
///
/// This is how full-page captures of very tall pages stay memory-bounded: only
/// one tile pixmap is alive at a time (plus the PNG compressor), so a 60 000 px
/// page never materializes a single ~580 MB pixmap. Tiles cover the full height
/// with no gap and no overlap, so there is no truncation.
pub fn rasterize_tiled(
    width: u32,
    total_height: u32,
    tile_height: u32,
    mut produce_tile: impl FnMut(u32, u32) -> RenderSurface,
) -> Result<RenderResult> {
    let width = width.max(1);
    let total_height = total_height.max(1);
    let tile_height = tile_height.max(1);

    let mut bytes = Vec::new();
    {
        let mut encoder = Encoder::new(&mut bytes, width, total_height);
        encoder.set_color(ColorType::Rgba);
        encoder.set_depth(BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .context("failed to create tiled PNG encoder header")?;
        let mut stream = writer
            .stream_writer()
            .context("failed to open tiled PNG stream writer")?;

        let mut origin_y = 0u32;
        while origin_y < total_height {
            let this_tile = tile_height.min(total_height - origin_y);
            let surface = produce_tile(origin_y, this_tile);
            // The surface must match the expected tile geometry exactly, or the
            // PNG row stream desynchronizes. Guard it.
            let rows = surface.rgba();
            let expected = (width as usize) * (this_tile as usize) * 4;
            if surface.width != width || surface.height != this_tile || rows.len() != expected {
                anyhow::bail!(
                    "tiled render produced a {}x{} tile ({} bytes), expected {}x{} ({} bytes)",
                    surface.width,
                    surface.height,
                    rows.len(),
                    width,
                    this_tile,
                    expected
                );
            }
            stream
                .write_all(rows)
                .context("failed to stream PNG tile rows")?;
            origin_y += this_tile;
        }
        stream
            .finish()
            .context("failed to finish tiled PNG stream")?;
    }

    Ok(RenderResult {
        png: bytes,
        width,
        height: total_height,
    })
}

fn paint_node_recursive(
    surface: &mut RenderSurface,
    node: &PaintNode,
    clip: Option<LayoutRect>,
    disabled_image_types: RenderDisabledImageTypes,
) {
    if !node.visible {
        return;
    }
    let has_box = node.rect.width > 0 && node.rect.height > 0;

    let child_clip = if has_box && clips_overflow(node) {
        Some(intersect_rect_optional(node.rect, clip))
    } else {
        clip
    };

    if node.style.opacity < 0.999 {
        let mut layer = RenderSurface::new(surface.width, surface.height);
        layer.fill_solid([0, 0, 0, 0]);
        if has_box {
            paint_node_contents(&mut layer, node, clip, disabled_image_types);
        }
        for child in &node.children {
            paint_node_recursive(&mut layer, child, child_clip, disabled_image_types);
        }
        surface.composite_surface(&layer, node.style.opacity, clip);
        return;
    }

    if has_box {
        paint_node_contents(surface, node, clip, disabled_image_types);
    }
    for child in &node.children {
        paint_node_recursive(surface, child, child_clip, disabled_image_types);
    }
}

fn paint_node_contents(
    surface: &mut RenderSurface,
    node: &PaintNode,
    clip: Option<LayoutRect>,
    disabled_image_types: RenderDisabledImageTypes,
) {
    let mut background = parse_color(node.style.background_color.as_str());
    if node.kind == NodeKind::Chrome && node.selector == "chrome.toolbar" && background[3] == 0 {
        background = [232, 236, 242, 255];
    }
    if is_form_control(node) && background[3] == 0 {
        background = default_control_background(node);
    }

    for shadow in parse_box_shadows(node.style.box_shadow.as_str()) {
        draw_box_shadow(surface, node.rect, &node.style.border_radius, &shadow, clip);
    }

    if background[3] > 0 && has_radius(&node.style.border_radius) {
        surface.fill_rounded_rect(node.rect, background, &node.style.border_radius, clip, 1.0);
    } else if background[3] > 0 {
        surface.fill_rect_clipped(node.rect, background, clip, 1.0);
    }

    match node.tag_name.as_str() {
        "input" if node.attributes.get("type").map(String::as_str) == Some("checkbox") => {
            render_checkbox(surface, node, clip);
        }
        "input" if node.attributes.get("type").map(String::as_str) == Some("radio") => {
            render_radio(surface, node, clip);
        }
        "select" => render_select(surface, node, clip),
        "img" | "canvas" => render_image(surface, node, clip, disabled_image_types),
        _ => {}
    }

    surface.stroke_border(
        node.rect,
        &node.style.border,
        &node.style.border_radius,
        clip,
    );

    let text_color = parse_color(node.style.color.as_str());
    let generic_text_paint = !matches!(node.tag_name.as_str(), "img" | "canvas");
    if generic_text_paint && !node.text.trim().is_empty() {
        let text_rect = text_rect_for(node);
        if node.text_runs.is_empty() {
            surface.draw_text_block(
                text_rect,
                node.text.as_str(),
                text_color,
                node.style.font_family.as_str(),
                node.style.font_size.max(10),
                node.style.font_weight.as_str(),
                node.style.font_style.as_str(),
                node.style.letter_spacing,
                node.style.word_spacing,
                node.style.line_height.max(node.style.font_size + 2),
                clip,
                1.0,
            );
        } else {
            surface.draw_text_runs_block(text_rect, node.text_runs.as_slice(), clip, 1.0);
        }
    }
}

fn render_checkbox(surface: &mut RenderSurface, node: &PaintNode, clip: Option<LayoutRect>) {
    let size = (node.rect.height - 8).clamp(12, 18);
    let square = LayoutRect {
        x: node.rect.x + 4,
        y: node.rect.y + (node.rect.height - size) / 2,
        width: size,
        height: size,
    };
    surface.fill_rect_clipped(square, [255, 255, 255, 255], clip, 1.0);
    surface.stroke_border(
        square,
        &simple_border([118, 118, 118, 255], 1),
        &zero_radius(),
        clip,
    );
    if node.attributes.contains_key("checked")
        || node.attributes.get("aria-checked").map(String::as_str) == Some("true")
    {
        let mark = LayoutRect {
            x: square.x + 3,
            y: square.y + 3,
            width: square.width - 6,
            height: square.height - 6,
        };
        surface.fill_rect_clipped(mark, [26, 115, 232, 255], clip, 1.0);
    }
}

fn render_radio(surface: &mut RenderSurface, node: &PaintNode, clip: Option<LayoutRect>) {
    let size = (node.rect.height - 8).clamp(12, 18);
    let circle = LayoutRect {
        x: node.rect.x + 4,
        y: node.rect.y + (node.rect.height - size) / 2,
        width: size,
        height: size,
    };
    surface.fill_rounded_rect(
        circle,
        [255, 255, 255, 255],
        &uniform_radius(size / 2),
        clip,
        1.0,
    );
    surface.stroke_border(
        circle,
        &simple_border([118, 118, 118, 255], 1),
        &uniform_radius(size / 2),
        clip,
    );
    if node.attributes.contains_key("checked")
        || node.attributes.get("aria-checked").map(String::as_str) == Some("true")
    {
        let dot = LayoutRect {
            x: circle.x + 4,
            y: circle.y + 4,
            width: circle.width - 8,
            height: circle.height - 8,
        };
        surface.fill_rounded_rect(
            dot,
            [26, 115, 232, 255],
            &uniform_radius((dot.width / 2).max(1)),
            clip,
            1.0,
        );
    }
}

fn render_select(surface: &mut RenderSurface, node: &PaintNode, clip: Option<LayoutRect>) {
    let arrow = LayoutRect {
        x: node.rect.x + node.rect.width - 18,
        y: node.rect.y + node.rect.height / 2 - 2,
        width: 8,
        height: 4,
    };
    surface.fill_rect_clipped(arrow, [80, 89, 104, 255], clip, 1.0);
}

fn render_image(
    surface: &mut RenderSurface,
    node: &PaintNode,
    clip: Option<LayoutRect>,
    disabled_image_types: RenderDisabledImageTypes,
) {
    let src = node
        .attributes
        .get(if node.tag_name == "canvas" {
            "data-steer-canvas-data-url"
        } else {
            "src"
        })
        .map(String::as_str)
        .unwrap_or_default();
    let alt =
        node.attributes
            .get("alt")
            .map(String::as_str)
            .unwrap_or(if node.tag_name == "canvas" {
                "canvas"
            } else {
                "image"
            });
    if let Some((pixels, width, height)) = decode_data_image(src, disabled_image_types) {
        surface.draw_rgba_image(node.rect, &pixels, width, height, clip, 1.0);
        return;
    }

    let placeholder = [236, 239, 244, 255];
    if has_radius(&node.style.border_radius) {
        surface.fill_rounded_rect(node.rect, placeholder, &node.style.border_radius, clip, 1.0);
    } else {
        surface.fill_rect_clipped(node.rect, placeholder, clip, 1.0);
    }
    let text_rect = LayoutRect {
        x: node.rect.x + 6,
        y: node.rect.y + 6,
        width: (node.rect.width - 12).max(0),
        height: (node.rect.height - 12).max(0),
    };
    surface.draw_text_block(
        text_rect,
        alt,
        [91, 99, 116, 255],
        "Liberation Sans, sans-serif",
        12,
        "400",
        "normal",
        0.0,
        0.0,
        14,
        clip,
        1.0,
    );
}

fn decode_data_image(
    src: &str,
    disabled_image_types: RenderDisabledImageTypes,
) -> Option<(Vec<u8>, u32, u32)> {
    if !src.starts_with("data:image/") {
        return None;
    }
    let (meta, payload) = src.split_once(',')?;
    if data_image_type_is_disabled(meta, disabled_image_types) {
        return None;
    }
    let bytes = if meta.ends_with(";base64") {
        BASE64_STANDARD.decode(payload).ok()?
    } else {
        payload.as_bytes().to_vec()
    };
    if meta.starts_with("data:image/png") {
        let decoder = png::Decoder::new(Cursor::new(bytes.as_slice()));
        let mut reader = decoder.read_info().ok()?;
        let mut buffer = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buffer).ok()?;
        return Some((
            buffer[..info.buffer_size()].to_vec(),
            info.width,
            info.height,
        ));
    }
    let image = image::load_from_memory(&bytes).ok()?.to_rgba8();
    let (width, height) = image.dimensions();
    Some((image.into_raw(), width, height))
}

fn data_image_type_is_disabled(meta: &str, disabled_image_types: RenderDisabledImageTypes) -> bool {
    let mime = meta
        .trim_start_matches("data:")
        .split(';')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    (disabled_image_types.webp && mime == "image/webp")
        || (disabled_image_types.avif && mime == "image/avif")
}

fn clips_overflow(node: &PaintNode) -> bool {
    matches!(
        node.style.overflow_x.as_str(),
        "hidden" | "scroll" | "auto" | "clip"
    ) || matches!(
        node.style.overflow_y.as_str(),
        "hidden" | "scroll" | "auto" | "clip"
    )
}

fn has_radius(radius: &steer_paint::PaintRadius) -> bool {
    radius.top_left > 0 || radius.top_right > 0 || radius.bottom_right > 0 || radius.bottom_left > 0
}

fn zero_radius() -> steer_paint::PaintRadius {
    steer_paint::PaintRadius {
        top_left: 0,
        top_right: 0,
        bottom_right: 0,
        bottom_left: 0,
    }
}

fn uniform_radius(value: i32) -> steer_paint::PaintRadius {
    steer_paint::PaintRadius {
        top_left: value,
        top_right: value,
        bottom_right: value,
        bottom_left: value,
    }
}

fn expanded_radius(radius: &steer_paint::PaintRadius, delta: i32) -> steer_paint::PaintRadius {
    steer_paint::PaintRadius {
        top_left: (radius.top_left + delta).max(0),
        top_right: (radius.top_right + delta).max(0),
        bottom_right: (radius.bottom_right + delta).max(0),
        bottom_left: (radius.bottom_left + delta).max(0),
    }
}

#[derive(Debug, Clone, Copy)]
enum Side {
    Top,
    Right,
    Bottom,
    Left,
}

#[allow(clippy::too_many_arguments)]
fn paint_border_side(
    surface: &mut RenderSurface,
    width: i32,
    style: &str,
    rect: LayoutRect,
    radius: &steer_paint::PaintRadius,
    clip: Option<LayoutRect>,
    side: Side,
    color: [u8; 4],
) {
    if width <= 0 || style == "none" || color[3] == 0 {
        return;
    }

    match style {
        "double" => {
            let segment = (width / 3).max(1);
            paint_border_side(surface, segment, "solid", rect, radius, clip, side, color);
            let inner = inset_border_rect(rect, width - segment, side, segment);
            surface.fill_rect_masked_by_rounded_rect(inner, color, rect, radius, clip, 1.0);
        }
        "dashed" => paint_segmented_border(
            surface,
            rect,
            radius,
            clip,
            side,
            color,
            width,
            (width * 3).max(6),
            (width * 2).max(4),
        ),
        "dotted" => paint_segmented_border(
            surface,
            rect,
            radius,
            clip,
            side,
            color,
            width,
            width.max(1),
            width.max(1),
        ),
        _ => paint_segmented_border(surface, rect, radius, clip, side, color, width, i32::MAX, 0),
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_segmented_border(
    surface: &mut RenderSurface,
    rect: LayoutRect,
    radius: &steer_paint::PaintRadius,
    clip: Option<LayoutRect>,
    side: Side,
    color: [u8; 4],
    width: i32,
    dash: i32,
    gap: i32,
) {
    match side {
        Side::Top | Side::Bottom => {
            let y = if matches!(side, Side::Top) {
                rect.y
            } else {
                rect.y + rect.height - width
            };
            let mut x = rect.x;
            let end = rect.x + rect.width;
            while x < end {
                let segment_width = if dash == i32::MAX {
                    end - x
                } else {
                    dash.min(end - x).max(0)
                };
                let segment = LayoutRect {
                    x,
                    y,
                    width: segment_width,
                    height: width.min(rect.height),
                };
                surface.fill_rect_masked_by_rounded_rect(segment, color, rect, radius, clip, 1.0);
                if dash == i32::MAX {
                    break;
                }
                x += dash + gap;
            }
        }
        Side::Left | Side::Right => {
            let x = if matches!(side, Side::Left) {
                rect.x
            } else {
                rect.x + rect.width - width
            };
            let mut y = rect.y;
            let end = rect.y + rect.height;
            while y < end {
                let segment_height = if dash == i32::MAX {
                    end - y
                } else {
                    dash.min(end - y).max(0)
                };
                let segment = LayoutRect {
                    x,
                    y,
                    width: width.min(rect.width),
                    height: segment_height,
                };
                surface.fill_rect_masked_by_rounded_rect(segment, color, rect, radius, clip, 1.0);
                if dash == i32::MAX {
                    break;
                }
                y += dash + gap;
            }
        }
    }
}

fn inset_border_rect(rect: LayoutRect, inset: i32, side: Side, width: i32) -> LayoutRect {
    match side {
        Side::Top => LayoutRect {
            x: rect.x + inset,
            y: rect.y + inset,
            width: (rect.width - inset * 2).max(0),
            height: width,
        },
        Side::Right => LayoutRect {
            x: rect.x + rect.width - inset - width,
            y: rect.y + inset,
            width,
            height: (rect.height - inset * 2).max(0),
        },
        Side::Bottom => LayoutRect {
            x: rect.x + inset,
            y: rect.y + rect.height - inset - width,
            width: (rect.width - inset * 2).max(0),
            height: width,
        },
        Side::Left => LayoutRect {
            x: rect.x + inset,
            y: rect.y + inset,
            width,
            height: (rect.height - inset * 2).max(0),
        },
    }
}

#[derive(Debug, Clone)]
struct BoxShadow {
    inset: bool,
    offset_x: i32,
    offset_y: i32,
    blur: i32,
    spread: i32,
    color: [u8; 4],
}

fn draw_box_shadow(
    surface: &mut RenderSurface,
    rect: LayoutRect,
    radius: &steer_paint::PaintRadius,
    shadow: &BoxShadow,
    clip: Option<LayoutRect>,
) {
    if shadow.inset || shadow.color[3] == 0 {
        return;
    }

    let base_rect = expand_rect(
        LayoutRect {
            x: rect.x + shadow.offset_x,
            y: rect.y + shadow.offset_y,
            width: rect.width,
            height: rect.height,
        },
        shadow.spread.max(0),
    );
    let base_radius = expanded_radius(radius, shadow.spread.max(0));
    surface.fill_rounded_rect(base_rect, shadow.color, &base_radius, clip, 0.55);

    let blur_steps = (shadow.blur / 4).clamp(0, 6);
    for step in 1..=blur_steps {
        let expanded = expand_rect(base_rect, step * 2);
        let alpha = 0.35 / (step as f32 + 1.0);
        surface.fill_rounded_rect(
            expanded,
            shadow.color,
            &expanded_radius(&base_radius, step * 2),
            clip,
            alpha,
        );
    }
}

fn parse_box_shadows(value: &str) -> Vec<BoxShadow> {
    if value.trim().is_empty() || value.trim() == "none" {
        return Vec::new();
    }

    split_commas_outside_parens(value)
        .into_iter()
        .filter_map(|entry| parse_single_box_shadow(entry.trim()))
        .collect()
}

fn parse_single_box_shadow(value: &str) -> Option<BoxShadow> {
    if value.is_empty() {
        return None;
    }
    let mut inset = false;
    let mut color = [0, 0, 0, 96];
    let mut lengths = Vec::new();
    for token in split_whitespace_outside_parens(value) {
        if token == "inset" {
            inset = true;
            continue;
        }
        if token.starts_with("rgb")
            || token.starts_with('#')
            || matches!(
                token,
                "black" | "white" | "gray" | "grey" | "red" | "green" | "blue"
            )
        {
            color = parse_color(token);
            continue;
        }
        lengths.push(parse_shadow_length(token));
    }
    if lengths.len() < 2 {
        return None;
    }
    Some(BoxShadow {
        inset,
        offset_x: lengths[0],
        offset_y: lengths[1],
        blur: *lengths.get(2).unwrap_or(&0),
        spread: *lengths.get(3).unwrap_or(&0),
        color,
    })
}

fn parse_shadow_length(value: &str) -> i32 {
    parse_length_px(Some(value)).unwrap_or(0)
}

fn split_commas_outside_parens(value: &str) -> Vec<String> {
    let mut depth = 0;
    let mut current = String::new();
    let mut parts = Vec::new();
    for ch in value.chars() {
        match ch {
            '(' => {
                depth += 1;
                current.push(ch);
            }
            ')' => {
                depth = (depth - 1).max(0);
                current.push(ch);
            }
            ',' if depth == 0 => {
                parts.push(current.trim().to_string());
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    if !current.trim().is_empty() {
        parts.push(current.trim().to_string());
    }
    parts
}

fn split_whitespace_outside_parens(value: &str) -> Vec<&str> {
    let mut depth = 0;
    let mut start = None;
    let mut parts = Vec::new();
    for (index, ch) in value.char_indices() {
        match ch {
            '(' => {
                depth += 1;
                start.get_or_insert(index);
            }
            ')' => depth = (depth - 1).max(0),
            _ => {}
        }
        if ch.is_whitespace() && depth == 0 {
            if let Some(begin) = start.take() {
                parts.push(value[begin..index].trim());
            }
        } else if start.is_none() {
            start = Some(index);
        }
    }
    if let Some(begin) = start {
        parts.push(value[begin..].trim());
    }
    parts
}

fn expand_rect(rect: LayoutRect, amount: i32) -> LayoutRect {
    LayoutRect {
        x: rect.x - amount,
        y: rect.y - amount,
        width: rect.width + amount * 2,
        height: rect.height + amount * 2,
    }
}

fn text_rect_for(node: &PaintNode) -> LayoutRect {
    match node.selector.as_str() {
        "chrome.back" | "chrome.forward" | "chrome.reload" => LayoutRect {
            x: node.rect.x,
            y: node.rect.y + 2,
            width: node.rect.width,
            height: node.rect.height,
        },
        _ if is_form_control(node) => LayoutRect {
            x: node.rect.x + 8,
            y: node.rect.y,
            width: (node.rect.width - 16).max(0),
            height: node.rect.height,
        },
        _ => node.rect,
    }
}

fn is_form_control(node: &PaintNode) -> bool {
    matches!(
        node.tag_name.as_str(),
        "button" | "input" | "select" | "textarea"
    )
}

fn default_control_background(node: &PaintNode) -> [u8; 4] {
    match node.tag_name.as_str() {
        "button" => [243, 243, 243, 255],
        _ => [255, 255, 255, 255],
    }
}

fn simple_border(color: [u8; 4], width: i32) -> steer_paint::PaintBorder {
    let side = steer_paint::PaintBorderSide {
        width,
        style: "solid".to_string(),
        color: rgba_to_css(color),
    };
    steer_paint::PaintBorder {
        top: side.clone(),
        right: side.clone(),
        bottom: side.clone(),
        left: side,
    }
}

fn rgba_to_css(color: [u8; 4]) -> String {
    if color[3] == 255 {
        format!("rgb({}, {}, {})", color[0], color[1], color[2])
    } else {
        format!(
            "rgba({}, {}, {}, {:.3})",
            color[0],
            color[1],
            color[2],
            (color[3] as f32) / 255.0
        )
    }
}

fn parse_font_weight(value: &str) -> u16 {
    match value.trim() {
        "normal" => 400,
        "bold" => 700,
        raw => raw.parse::<u16>().unwrap_or(400),
    }
}

fn clip_rect(rect: LayoutRect, width: u32, height: u32) -> LayoutRect {
    let min_x = rect.x.clamp(0, width as i32);
    let min_y = rect.y.clamp(0, height as i32);
    let max_x = (rect.x + rect.width).clamp(0, width as i32);
    let max_y = (rect.y + rect.height).clamp(0, height as i32);
    LayoutRect {
        x: min_x,
        y: min_y,
        width: (max_x - min_x).max(0),
        height: (max_y - min_y).max(0),
    }
}

fn intersect_rect_optional(rect: LayoutRect, clip: Option<LayoutRect>) -> LayoutRect {
    if let Some(clip) = clip {
        let min_x = rect.x.max(clip.x);
        let min_y = rect.y.max(clip.y);
        let max_x = (rect.x + rect.width).min(clip.x + clip.width);
        let max_y = (rect.y + rect.height).min(clip.y + clip.height);
        LayoutRect {
            x: min_x,
            y: min_y,
            width: (max_x - min_x).max(0),
            height: (max_y - min_y).max(0),
        }
    } else {
        rect
    }
}

fn point_in_rounded_rect(
    x: i32,
    y: i32,
    rect: LayoutRect,
    radius: &steer_paint::PaintRadius,
) -> bool {
    let px = x as f32 + 0.5;
    let py = y as f32 + 0.5;
    let left = rect.x as f32;
    let top = rect.y as f32;
    let right = (rect.x + rect.width) as f32;
    let bottom = (rect.y + rect.height) as f32;
    if px < left || py < top || px >= right || py >= bottom {
        return false;
    }

    let max_radius = (rect.width.min(rect.height) / 2).max(0) as f32;
    let top_left = radius.top_left.clamp(0, max_radius as i32) as f32;
    let top_right = radius.top_right.clamp(0, max_radius as i32) as f32;
    let bottom_right = radius.bottom_right.clamp(0, max_radius as i32) as f32;
    let bottom_left = radius.bottom_left.clamp(0, max_radius as i32) as f32;

    if top_left > 0.0 && px < left + top_left && py < top + top_left {
        let dx = px - (left + top_left);
        let dy = py - (top + top_left);
        return dx * dx + dy * dy <= top_left * top_left;
    }
    if top_right > 0.0 && px > right - top_right && py < top + top_right {
        let dx = px - (right - top_right);
        let dy = py - (top + top_right);
        return dx * dx + dy * dy <= top_right * top_right;
    }
    if bottom_right > 0.0 && px > right - bottom_right && py > bottom - bottom_right {
        let dx = px - (right - bottom_right);
        let dy = py - (bottom - bottom_right);
        return dx * dx + dy * dy <= bottom_right * bottom_right;
    }
    if bottom_left > 0.0 && px < left + bottom_left && py > bottom - bottom_left {
        let dx = px - (left + bottom_left);
        let dy = py - (bottom - bottom_left);
        return dx * dx + dy * dy <= bottom_left * bottom_left;
    }
    true
}

fn luminance(red: u8, green: u8, blue: u8) -> u8 {
    clamp_color((red as f32) * 0.2126 + (green as f32) * 0.7152 + (blue as f32) * 0.0722)
}

fn clamp_color(value: f32) -> u8 {
    value.round().clamp(0.0, 255.0) as u8
}

#[allow(clippy::too_many_arguments)]
fn blend_pixel(
    data: &mut [u8],
    width: u32,
    x: i32,
    y: i32,
    color: [u8; 4],
    coverage: u8,
    clip: Option<LayoutRect>,
    alpha_scale: f32,
) {
    if x < 0 || y < 0 || x >= width as i32 {
        return;
    }
    if let Some(clip) = clip {
        if x < clip.x || y < clip.y || x >= clip.x + clip.width || y >= clip.y + clip.height {
            return;
        }
    }
    let offset = ((y as usize) * width as usize + x as usize) * 4;
    if offset + 3 >= data.len() {
        return;
    }

    let src_alpha = (((color[3] as f32) * (coverage as f32) / 255.0) * alpha_scale)
        .round()
        .clamp(0.0, 255.0) as u8;
    if src_alpha == 0 {
        return;
    }

    let inv = 255u16 - src_alpha as u16;
    let dst_alpha = data[offset + 3] as u16;
    let out_alpha = src_alpha as u16 + (dst_alpha * inv + 127) / 255;

    for channel in 0..3 {
        let src = color[channel] as u16;
        let dst = data[offset + channel] as u16;
        data[offset + channel] = ((src * src_alpha as u16 + dst * inv + 127) / 255) as u8;
    }
    data[offset + 3] = out_alpha.min(255) as u8;
}

/// Parse a CSS color string into RGBA bytes. Exposed so the engine can
/// resolve the propagated root/body background for the viewport canvas.
pub fn parse_color(value: &str) -> [u8; 4] {
    let raw = value.trim().to_lowercase();
    match raw.as_str() {
        "" | "transparent" | "rgba(0, 0, 0, 0)" | "rgba(0,0,0,0)" => [0, 0, 0, 0],
        "white" => [255, 255, 255, 255],
        "black" => [0, 0, 0, 255],
        "red" => [255, 0, 0, 255],
        "green" => [0, 128, 0, 255],
        "blue" => [0, 0, 255, 255],
        "gray" | "grey" => [128, 128, 128, 255],
        _ if raw.starts_with('#') => parse_hex_color(raw.as_str()),
        _ if raw.starts_with("rgb(") => parse_rgb_color(raw.as_str()),
        _ if raw.starts_with("rgba(") => parse_rgba_color(raw.as_str()),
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
    let channels = inner
        .split(',')
        .map(|part| part.trim().parse::<u8>().unwrap_or(0))
        .collect::<Vec<_>>();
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
    let parts = inner.split(',').map(str::trim).collect::<Vec<_>>();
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

fn parse_length_px(value: Option<&str>) -> Option<i32> {
    let raw = value?.trim();
    if raw.is_empty() {
        return None;
    }
    if let Some(stripped) = raw.strip_suffix("px") {
        return stripped
            .trim()
            .parse::<f32>()
            .ok()
            .map(|value| value.round() as i32);
    }
    raw.parse::<f32>().ok().map(|value| value.round() as i32)
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use base64::Engine as _;
    use png::{BitDepth, ColorType, Decoder, Encoder};
    use steer_css::{collect_author_rules, StyleParseOptions};
    use steer_dom::{DocumentArena, ShadowRootMode};
    use steer_layout::{create_layout_snapshot, LayoutOptions};
    use steer_paint::create_paint_tree;

    use super::{
        rasterize, rasterize_surface, rasterize_tiled, RenderDisabledImageTypes, RenderOptions,
        BASE64_STANDARD,
    };

    fn render_fixture_with_options(html: &str, options: RenderOptions) -> super::RenderResult {
        let document = DocumentArena::parse(html).expect("fixture HTML should parse");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                viewport_width: 1280,
                viewport_height: 720,
                include_chrome: true,
                ..LayoutOptions::default()
            },
        );
        let paint = create_paint_tree(&document, &snapshot, &rules);
        rasterize(&snapshot, &paint, options).expect("render should succeed")
    }

    fn render_fixture(html: &str) -> super::RenderResult {
        render_fixture_with_options(html, RenderOptions::default())
    }

    fn render_document(document: &DocumentArena, options: RenderOptions) -> super::RenderResult {
        let rules = collect_author_rules(document, StyleParseOptions::default());
        let snapshot = create_layout_snapshot(
            document,
            "https://example.com",
            LayoutOptions {
                viewport_width: 320,
                viewport_height: 200,
                include_chrome: false,
                ..LayoutOptions::default()
            },
        );
        let paint = create_paint_tree(document, &snapshot, &rules);
        rasterize(&snapshot, &paint, options).expect("render should succeed")
    }

    /// Viewport culling must never change a single pixel: a node whose entire
    /// subtree is off the render surface contributes nothing (the rasterizer
    /// already clips it), so skipping its style/text resolution has to produce
    /// byte-identical output. This renders a document far taller than the
    /// viewport both ways and asserts the PNGs match exactly.
    #[test]
    fn viewport_culling_is_pixel_identical_to_full_paint_tree() {
        use steer_layout::LayoutRect;
        use steer_paint::create_paint_tree_clipped;

        // 80 distinct 200px bands (16 000px tall) — only ~4 fit the viewport,
        // so the vast majority of nodes are off-surface and get culled.
        let mut html = String::from("<html><body style=\"margin:0\">");
        for i in 0..80 {
            let (r, g, b) = ((i * 3) % 256, (i * 7) % 256, (i * 11) % 256);
            html.push_str(&format!(
                "<div style=\"height:200px;background:rgb({r},{g},{b})\">row {i} \
                 <span style=\"color:rgb(255,255,255)\">text {i}</span></div>"
            ));
        }
        html.push_str("</body></html>");

        let document = DocumentArena::parse(&html).expect("fixture parses");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let options = RenderOptions {
            surface_width: Some(1280),
            surface_height: Some(720),
            ..RenderOptions::default()
        };

        for scroll_y in [0, 6000, 14000] {
            let snapshot = create_layout_snapshot(
                &document,
                "https://example.com",
                LayoutOptions {
                    viewport_width: 1280,
                    viewport_height: 720,
                    include_chrome: false,
                    scroll_y,
                    ..LayoutOptions::default()
                },
            );
            let full = rasterize(
                &snapshot,
                &create_paint_tree(&document, &snapshot, &rules),
                options,
            )
            .expect("full render");
            let band = LayoutRect {
                x: 0,
                y: 0,
                width: 1280,
                height: 720,
            };
            let culled = rasterize(
                &snapshot,
                &create_paint_tree_clipped(&document, &snapshot, &rules, Some(band)),
                options,
            )
            .expect("culled render");
            assert_eq!(
                full.png, culled.png,
                "viewport-culled render must be byte-identical to the full paint tree (scroll_y={scroll_y})"
            );
            // Sanity: the render is non-trivial (contains painted rows, not a
            // blank surface) so the equality above is meaningful.
            let (w, _h, pixels) = decode_png(&full.png);
            let top = pixel_at(&pixels, w, 20, 20);
            assert!(
                top != [255, 255, 255, 255],
                "expected painted content at the top of the viewport (scroll_y={scroll_y})"
            );
        }
    }

    /// Tiled full-page rendering must produce exactly the same image as a
    /// single full-height render: tiles have to cover the full height with no
    /// gap, no overlap, and no vertical offset error at the seams. This renders
    /// a tall page both ways and asserts the decoded pixels are identical.
    #[test]
    fn tiled_render_is_pixel_identical_to_single_full_render() {
        use steer_layout::LayoutRect;
        use steer_paint::{create_paint_tree_clipped, translate_paint_tree};

        let mut html = String::from("<html><body style=\"margin:0\">");
        for i in 0..60 {
            let (r, g, b) = ((i * 5) % 256, (i * 9) % 256, (i * 13) % 256);
            html.push_str(&format!(
                "<div style=\"height:200px;background:rgb({r},{g},{b})\">row {i} \
                 <span style=\"color:rgb(255,255,255)\">text {i}</span></div>"
            ));
        }
        html.push_str("</body></html>");

        let document = DocumentArena::parse(&html).expect("fixture parses");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                viewport_width: 1280,
                viewport_height: 720,
                include_chrome: false,
                ..LayoutOptions::default()
            },
        );
        let width = snapshot.content_size.width.max(1) as u32;
        let full_height = snapshot.content_size.height.max(1) as u32;
        assert!(full_height > 2000, "fixture should be tall");
        let base = RenderOptions {
            surface_width: Some(width),
            surface_height: Some(full_height),
            ..RenderOptions::default()
        };

        // Single full-height render.
        let single = rasterize(
            &snapshot,
            &create_paint_tree_clipped(
                &document,
                &snapshot,
                &rules,
                Some(LayoutRect {
                    x: 0,
                    y: 0,
                    width: width as i32,
                    height: full_height as i32,
                }),
            ),
            base,
        )
        .expect("single render");

        // Tiled render with an intentionally small tile so several seams exist.
        let tile_height = 1500u32;
        assert!(full_height / tile_height >= 3, "want multiple tiles");
        let tiled = rasterize_tiled(width, full_height, tile_height, |origin_y, tile_h| {
            let band = LayoutRect {
                x: 0,
                y: origin_y as i32,
                width: width as i32,
                height: tile_h as i32,
            };
            let mut paint = create_paint_tree_clipped(&document, &snapshot, &rules, Some(band));
            translate_paint_tree(&mut paint, -(origin_y as i32));
            let mut opts = base;
            opts.surface_width = Some(width);
            opts.surface_height = Some(tile_h);
            rasterize_surface(&snapshot, &paint, opts)
        })
        .expect("tiled render");

        let (sw, sh, single_px) = decode_png(&single.png);
        let (tw, th, tiled_px) = decode_png(&tiled.png);
        assert_eq!((sw, sh), (tw, th), "dimensions must match");
        assert_eq!(
            single_px, tiled_px,
            "tiled render must be pixel-identical to the single full render"
        );
    }

    fn decode_png(bytes: &[u8]) -> (u32, u32, Vec<u8>) {
        let decoder = Decoder::new(Cursor::new(bytes));
        let mut reader = decoder.read_info().expect("PNG header should decode");
        let mut buffer = vec![0; reader.output_buffer_size()];
        let info = reader
            .next_frame(&mut buffer)
            .expect("PNG pixel data should decode");
        (
            info.width,
            info.height,
            buffer[..info.buffer_size()].to_vec(),
        )
    }

    fn pixel_at(bytes: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
        let offset = ((y * width + x) * 4) as usize;
        [
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]
    }

    fn paint_tree_contains_text(nodes: &[steer_paint::PaintNode], text: &str) -> bool {
        nodes.iter().any(|node| {
            node.text == text || paint_tree_contains_text(node.children.as_slice(), text)
        })
    }

    fn find_paint_text_node<'a>(
        nodes: &'a [steer_paint::PaintNode],
        text: &str,
    ) -> Option<&'a steer_paint::PaintNode> {
        nodes.iter().find_map(|node| {
            if node.text == text {
                Some(node)
            } else {
                find_paint_text_node(node.children.as_slice(), text)
            }
        })
    }

    fn find_paint_node_by_selector<'a>(
        nodes: &'a [steer_paint::PaintNode],
        selector: &str,
    ) -> Option<&'a steer_paint::PaintNode> {
        nodes.iter().find_map(|node| {
            if node.selector == selector {
                Some(node)
            } else {
                find_paint_node_by_selector(node.children.as_slice(), selector)
            }
        })
    }

    fn paint_tree_path_to_text(nodes: &[steer_paint::PaintNode], text: &str) -> Option<String> {
        for node in nodes {
            let label = format!(
                "{}:{}:{:?}:visible={}",
                node.tag_name, node.selector, node.rect, node.visible
            );
            if node.text == text {
                return Some(label);
            }
            if let Some(child_path) = paint_tree_path_to_text(node.children.as_slice(), text) {
                return Some(format!("{label} -> {child_path}"));
            }
        }
        None
    }

    #[test]
    fn emits_png_with_expected_dimensions_and_non_blank_pixels() {
        let rendered = render_fixture(
            r#"
            <html>
              <body style="margin:0">
                <div id="hero" style="width:1280px; height:652px; background:red; color:white; font-size:24px">
                  Native renderer
                </div>
              </body>
            </html>
            "#,
        );

        assert_eq!(&rendered.png[..8], &[137, 80, 78, 71, 13, 10, 26, 10]);

        let (width, height, pixels) = decode_png(&rendered.png);
        assert_eq!((width, height), (1280, 720));

        let center = pixel_at(&pixels, width, 640, 360);
        assert!(
            center[0] > 200,
            "expected red channel to be dominant at the center"
        );
        assert!(
            center[1] < 80 && center[2] < 80,
            "expected center pixel to remain red"
        );

        let chrome = pixel_at(&pixels, width, 24, 24);
        assert_ne!(
            chrome,
            [255, 255, 255, 255],
            "expected browser chrome to paint in the top band"
        );
    }

    #[test]
    fn renders_assigned_light_dom_through_shadow_slots() {
        let mut document = DocumentArena::parse(
            r#"
            <html><body style="margin:0">
              <x-card id="host" style="display:block; width:120px">
                <span id="projected" slot="label" style="display:block; width:80px; height:40px; background:rgb(255, 0, 0)">Label</span>
              </x-card>
            </body></html>
            "#,
        )
        .expect("fixture should parse");
        let host = document
            .query_selector(document.document(), "#host")
            .expect("host");
        let shadow_root = document
            .attach_shadow(host, ShadowRootMode::Open)
            .expect("shadow root should attach");
        document
            .set_inner_html(
                shadow_root,
                r#"<slot name="label"><span id="fallback" style="display:block; width:80px; height:40px; background:rgb(0, 0, 255)">Fallback</span></slot>"#,
            )
            .expect("shadow content should parse");

        let rendered = render_document(
            &document,
            RenderOptions {
                surface_width: Some(160),
                surface_height: Some(100),
                ..RenderOptions::default()
            },
        );
        let (width, _height, pixels) = decode_png(&rendered.png);
        let projected = pixel_at(&pixels, width, 10, 10);

        assert!(
            projected[0] > 200 && projected[1] < 80 && projected[2] < 80,
            "expected assigned light-DOM content to render red through the slot, got {projected:?}"
        );
    }

    #[test]
    fn renders_shadow_host_and_slotted_styles_from_shadow_stylesheets() {
        let mut document = DocumentArena::parse(
            r#"
            <html><body style="margin:0">
              <x-card id="host" class="primary">
                <span id="projected" slot="label">Label</span>
              </x-card>
            </body></html>
            "#,
        )
        .expect("fixture should parse");
        let host = document
            .query_selector(document.document(), "#host")
            .expect("host");
        let shadow_root = document
            .attach_shadow(host, ShadowRootMode::Open)
            .expect("shadow root should attach");
        document
            .set_inner_html(
                shadow_root,
                r#"
                <style>
                  :host(.primary) { display:block; width:120px; height:60px; background:rgb(0, 0, 255); }
                  ::slotted(#projected) { display:block; width:80px; height:40px; background:rgb(255, 0, 0); }
                </style>
                <slot name="label"></slot>
                "#,
            )
            .expect("shadow content should parse");

        let rendered = render_document(
            &document,
            RenderOptions {
                surface_width: Some(160),
                surface_height: Some(100),
                ..RenderOptions::default()
            },
        );
        let (width, _height, pixels) = decode_png(&rendered.png);
        let projected = pixel_at(&pixels, width, 10, 10);
        let host_background = pixel_at(&pixels, width, 100, 10);

        assert!(
            projected[0] > 200 && projected[1] < 80 && projected[2] < 80,
            "expected slotted content to render red from ::slotted, got {projected:?}"
        );
        assert!(
            host_background[2] > 200 && host_background[0] < 80 && host_background[1] < 80,
            "expected host background to render blue from :host, got {host_background:?}"
        );
    }

    #[test]
    fn renders_generated_before_content_text() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  body { margin:0; background:white; }
                  #target { display:inline-block; width:60px; height:60px; font-size:36px; color:rgb(0, 0, 0); }
                  #target::before { content:"X"; }
                </style>
              </head>
              <body><span id="target"></span></body>
            </html>
            "#,
        )
        .expect("fixture should parse");
        let rendered = render_document(
            &document,
            RenderOptions {
                surface_width: Some(120),
                surface_height: Some(80),
                ..RenderOptions::default()
            },
        );
        let (width, _height, pixels) = decode_png(&rendered.png);
        let mut dark_pixels = 0usize;
        for x in 0..60 {
            for y in 0..60 {
                let pixel = pixel_at(&pixels, width, x, y);
                if pixel[0] < 120 && pixel[1] < 120 && pixel[2] < 120 {
                    dark_pixels += 1;
                }
            }
        }

        assert!(
            dark_pixels > 8,
            "expected generated ::before text to paint dark pixels, counted {dark_pixels}"
        );
    }

    #[test]
    fn renders_generated_pseudo_text_with_own_color() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  body { margin:0; background:white; }
                  #target { display:inline-block; width:150px; height:60px; font-size:36px; color:rgb(0, 0, 0); }
                  #target::before { content:"X "; color:rgb(255, 0, 0); }
                </style>
              </head>
              <body><span id="target">Go</span></body>
            </html>
            "#,
        )
        .expect("fixture should parse");
        let rendered = render_document(
            &document,
            RenderOptions {
                surface_width: Some(180),
                surface_height: Some(80),
                ..RenderOptions::default()
            },
        );
        let (width, _height, pixels) = decode_png(&rendered.png);
        let mut red_pixels = 0usize;
        let mut black_pixels = 0usize;
        for x in 0..150 {
            for y in 0..60 {
                let pixel = pixel_at(&pixels, width, x, y);
                if pixel[0] > 150 && pixel[1] < 100 && pixel[2] < 100 {
                    red_pixels += 1;
                }
                if x > 40 && pixel[0] < 100 && pixel[1] < 100 && pixel[2] < 100 {
                    black_pixels += 1;
                }
            }
        }

        assert!(
            red_pixels > 8,
            "expected ::before text to paint red pixels, counted {red_pixels}"
        );
        assert!(
            black_pixels > 8,
            "expected element text to keep black pixels, counted {black_pixels}"
        );
    }

    #[test]
    fn renders_generated_pseudo_background_and_border() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  body { margin:0; background:white; }
                  #target {
                    display:inline-block;
                    width:180px;
                    height:64px;
                    font-size:32px;
                    color:rgb(0, 0, 0);
                    border:4px solid rgb(0, 128, 0);
                  }
                  #target::before {
                    content:"NEW";
                    color:rgb(255, 255, 255);
                    background:rgb(0, 0, 255);
                    border:2px solid rgb(255, 0, 0);
                  }
                </style>
              </head>
              <body><span id="target"> Go</span></body>
            </html>
            "#,
        )
        .expect("fixture should parse");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                viewport_width: 320,
                viewport_height: 200,
                include_chrome: false,
                ..LayoutOptions::default()
            },
        );
        let paint = create_paint_tree(&document, &snapshot, &rules);
        let target_paint =
            find_paint_node_by_selector(&paint, "#target").expect("target paint node");
        assert!(
            target_paint.text_runs.iter().any(|run| {
                run.text == "NEW"
                    && run.style.background_color == "rgb(0, 0, 255)"
                    && run.style.border.top.width == 2
                    && run.pseudo_element.as_deref() == Some("before")
            }),
            "expected generated text run to carry pseudo background and border, got {:?}",
            target_paint.text_runs
        );
        assert!(
            target_paint
                .text_runs
                .iter()
                .any(|run| run.text == "Go" && run.pseudo_element.is_none()),
            "expected normal element text run to remain distinct from generated content, got {:?}",
            target_paint.text_runs
        );

        let rendered = rasterize(
            &snapshot,
            &paint,
            RenderOptions {
                surface_width: Some(220),
                surface_height: Some(90),
                ..RenderOptions::default()
            },
        )
        .expect("render should succeed");
        let (width, _height, pixels) = decode_png(&rendered.png);
        let mut blue_background_pixels = 0usize;
        let mut red_border_pixels = 0usize;
        let mut black_text_pixels = 0usize;
        let mut stray_element_border_pixels = 0usize;
        for x in 0..180 {
            for y in 0..64 {
                let pixel = pixel_at(&pixels, width, x, y);
                if x < 90 && pixel[2] > 150 && pixel[0] < 100 && pixel[1] < 100 {
                    blue_background_pixels += 1;
                }
                if x < 90 && pixel[0] > 150 && pixel[1] < 100 && pixel[2] < 100 {
                    red_border_pixels += 1;
                }
                if x > 80 && pixel[0] < 100 && pixel[1] < 100 && pixel[2] < 100 {
                    black_text_pixels += 1;
                }
                if (90..170).contains(&x)
                    && (10..54).contains(&y)
                    && pixel[1] > 100
                    && pixel[0] < 80
                    && pixel[2] < 80
                {
                    stray_element_border_pixels += 1;
                }
            }
        }

        assert!(
            blue_background_pixels > 150,
            "expected generated ::before background to paint blue pixels, counted {blue_background_pixels}"
        );
        assert!(
            red_border_pixels > 20,
            "expected generated ::before border to paint red pixels, counted {red_border_pixels}"
        );
        assert!(
            black_text_pixels > 8,
            "expected element text after generated content to stay black, counted {black_text_pixels}"
        );
        assert_eq!(
            stray_element_border_pixels, 0,
            "normal text runs should not paint the element border as an inline decoration"
        );
    }

    #[test]
    fn renders_marker_text_with_own_color() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  body { margin:0; background:white; color:rgb(0, 0, 0); }
                  ol { margin:0; padding-left:40px; font-size:32px; }
                  li { height:48px; }
                  #target::marker { content:counter(list-item) ". "; color:rgb(255, 0, 0); }
                </style>
              </head>
              <body><ol><li id="target">Milk</li></ol></body>
            </html>
            "#,
        )
        .expect("fixture should parse");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                viewport_width: 320,
                viewport_height: 200,
                include_chrome: false,
                ..LayoutOptions::default()
            },
        );
        let target = snapshot
            .nodes
            .iter()
            .find(|node| node.selector == "#target")
            .expect("target layout node");
        assert_eq!(target.text, "1. Milk");

        let paint = create_paint_tree(&document, &snapshot, &rules);
        let target_paint = find_paint_text_node(&paint, "1. Milk").expect("target paint node");
        assert!(
            target_paint
                .text_runs
                .iter()
                .any(|run| run.text == "1. " && run.style.color == "rgb(255, 0, 0)"),
            "expected marker text run to keep its red pseudo-element color, got {:?}",
            target_paint.text_runs
        );

        let rendered = rasterize(
            &snapshot,
            &paint,
            RenderOptions {
                surface_width: Some(180),
                surface_height: Some(90),
                ..RenderOptions::default()
            },
        )
        .expect("render should succeed");
        let (width, _height, pixels) = decode_png(&rendered.png);
        let mut red_marker_pixels = 0usize;
        let mut black_text_pixels = 0usize;
        let marker_min_x = target.rect.x.max(0) as u32;
        let marker_max_x = (target.rect.x + 48).max(0) as u32;
        let text_min_x = (target.rect.x + 48).max(0) as u32;
        let text_max_x = (target.rect.x + target.rect.width).max(0) as u32;
        let min_y = target.rect.y.max(0) as u32;
        let max_y = (target.rect.y + target.rect.height).max(0) as u32;
        for x in 0..180 {
            for y in 0..90 {
                if !(min_y..max_y).contains(&y) {
                    continue;
                }
                let pixel = pixel_at(&pixels, width, x, y);
                if (marker_min_x..marker_max_x).contains(&x)
                    && pixel[0] > 150
                    && pixel[1] < 100
                    && pixel[2] < 100
                {
                    red_marker_pixels += 1;
                }
                if (text_min_x..text_max_x).contains(&x)
                    && pixel[0] < 100
                    && pixel[1] < 100
                    && pixel[2] < 100
                {
                    black_text_pixels += 1;
                }
            }
        }

        assert!(
            red_marker_pixels > 6,
            "expected marker glyphs to paint red pixels, counted {red_marker_pixels}, layout rect {:?}",
            target.rect
        );
        assert!(
            black_text_pixels > 8,
            "expected list item text to stay black, counted {black_text_pixels}, layout rect {:?}",
            target.rect
        );
    }

    #[test]
    fn renders_list_item_markers() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  body { margin:0; background:white; color:rgb(0, 0, 0); }
                  ol { margin:0; padding-left:40px; font-size:24px; }
                  li { height:36px; }
                </style>
              </head>
              <body><ol><li id="target">Milk</li></ol></body>
            </html>
            "#,
        )
        .expect("fixture should parse");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                viewport_width: 320,
                viewport_height: 200,
                include_chrome: false,
                ..LayoutOptions::default()
            },
        );
        let target = snapshot
            .nodes
            .iter()
            .find(|node| node.selector == "#target")
            .expect("target layout node");
        assert_eq!(target.text, "1. Milk");
        assert!(
            target.rect.width > 0 && target.rect.height > 0,
            "target should have a visible rect, got {:?}",
            target.rect
        );
        let target_rect = target.rect;
        let paint = create_paint_tree(&document, &snapshot, &rules);
        assert!(
            paint_tree_contains_text(&paint, "1. Milk"),
            "expected paint tree to carry list marker text"
        );
        let target_paint = find_paint_text_node(&paint, "1. Milk").expect("target paint node");
        let paint_path = paint_tree_path_to_text(&paint, "1. Milk").unwrap_or_default();
        let rendered = rasterize(
            &snapshot,
            &paint,
            RenderOptions {
                surface_width: Some(180),
                surface_height: Some(80),
                ..RenderOptions::default()
            },
        )
        .expect("render should succeed");
        let (width, _height, pixels) = decode_png(&rendered.png);
        let mut bounds: Option<(u32, u32, u32, u32)> = None;
        let mut marker_pixels = 0usize;
        for x in 0..180 {
            for y in 0..80 {
                let pixel = pixel_at(&pixels, width, x, y);
                if pixel[0] < 120 && pixel[1] < 120 && pixel[2] < 120 {
                    bounds = Some(match bounds {
                        Some((min_x, min_y, max_x, max_y)) => {
                            (min_x.min(x), min_y.min(y), max_x.max(x), max_y.max(y))
                        }
                        None => (x, y, x, y),
                    });
                    let marker_min_x = target_rect.x.max(0) as u32;
                    let marker_max_x = (target_rect.x + 45).max(0) as u32;
                    let marker_min_y = target_rect.y.max(0) as u32;
                    let marker_max_y = (target_rect.y + target_rect.height).max(0) as u32;
                    if (marker_min_x..marker_max_x).contains(&x)
                        && (marker_min_y..marker_max_y).contains(&y)
                    {
                        marker_pixels += 1;
                    }
                }
            }
        }

        assert!(
            marker_pixels > 4,
            "expected list marker to paint before item text, counted {marker_pixels}, dark bounds {bounds:?}, layout rect {:?}, paint rect {:?}, color {}, path {}",
            target_rect,
            target_paint.rect,
            target_paint.style.color,
            paint_path
        );
    }

    #[test]
    fn preserves_rounded_corners_for_background_fill() {
        let rendered = render_fixture(
            r#"
            <html>
              <body style="margin:0; background:white">
                <div style="margin:100px 0 0 100px; width:80px; height:80px; background:red; border-radius:16px"></div>
              </body>
            </html>
            "#,
        );
        let (width, _height, pixels) = decode_png(&rendered.png);
        let corner = pixel_at(&pixels, width, 101, 169);
        let center = pixel_at(&pixels, width, 140, 208);
        assert_eq!(
            corner,
            [255, 255, 255, 255],
            "expected the rounded corner to show the page background"
        );
        assert!(
            center[0] > 200 && center[1] < 80 && center[2] < 80,
            "expected the element center to remain red"
        );
    }

    #[test]
    fn composites_node_opacity_through_an_offscreen_layer() {
        let rendered = render_fixture_with_options(
            r#"
            <html>
              <body style="margin:0; background:transparent">
                <div style="margin:100px 0 0 100px; width:80px; height:80px; background:red; opacity:0.5"></div>
              </body>
            </html>
            "#,
            RenderOptions {
                scale: 1.0,
                background: [0, 0, 0, 0],
                ..RenderOptions::default()
            },
        );
        let (width, _height, pixels) = decode_png(&rendered.png);
        let pixel = pixel_at(&pixels, width, 140, 208);
        assert!(
            pixel[0] > 120,
            "expected opacity compositing to keep the red channel visible"
        );
        assert!(
            (110..=145).contains(&pixel[3]),
            "expected subtree opacity to reduce alpha to roughly half, got {}",
            pixel[3]
        );
    }

    #[test]
    fn paints_box_shadow_outside_the_element_bounds() {
        let rendered = render_fixture(
            r#"
            <html>
              <body style="margin:0; background:white">
                <div style="margin:100px 0 0 100px; width:80px; height:80px; background:red; box-shadow:16px 12px 0 0 rgba(0, 0, 0, 0.5)"></div>
              </body>
            </html>
            "#,
        );
        let (width, _height, pixels) = decode_png(&rendered.png);
        let shadow = pixel_at(&pixels, width, 192, 220);
        assert!(
            shadow[3] > 0,
            "expected shadow pixels to be painted outside the element"
        );
        assert!(
            shadow[0] < 255 || shadow[1] < 255 || shadow[2] < 255,
            "expected the shadow pixel to differ from the white page background"
        );
    }

    #[test]
    fn clips_children_when_overflow_is_hidden() {
        let rendered = render_fixture(
            r#"
            <html>
              <body style="margin:0; background:white">
                <div style="margin:100px 0 0 100px; width:60px; height:60px; overflow:hidden; background:white">
                  <div style="width:120px; height:120px; background:red"></div>
                </div>
              </body>
            </html>
            "#,
        );
        let (width, _height, pixels) = decode_png(&rendered.png);
        let inside = pixel_at(&pixels, width, 120, 188);
        let outside = pixel_at(&pixels, width, 175, 188);
        assert!(
            inside[0] > 200 && inside[1] < 80 && inside[2] < 80,
            "expected the child to render inside the clipping parent"
        );
        assert_eq!(
            outside,
            [255, 255, 255, 255],
            "expected overflow clipping to prevent child paint outside the parent"
        );
    }

    #[test]
    fn renders_img_data_uris_into_the_output_surface() {
        let mut png_bytes = Vec::new();
        let mut encoder = Encoder::new(&mut png_bytes, 1, 1);
        encoder.set_color(ColorType::Rgba);
        encoder.set_depth(BitDepth::Eight);
        let mut writer = encoder.write_header().expect("PNG header should encode");
        writer
            .write_image_data(&[255, 255, 255, 255])
            .expect("PNG pixel should encode");
        drop(writer);
        let data_uri = format!(
            "data:image/png;base64,{}",
            BASE64_STANDARD.encode(png_bytes)
        );
        let html = format!(
            r#"
        <html>
          <body style="margin:0; background:black">
            <img
              alt="pixel"
              src="{data_uri}"
              style="margin:100px 0 0 100px; width:20px; height:20px"
            >
          </body>
        </html>
        "#
        );
        let document = DocumentArena::parse(&html).expect("fixture HTML should parse");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                viewport_width: 1280,
                viewport_height: 720,
                include_chrome: true,
                ..LayoutOptions::default()
            },
        );
        let paint = create_paint_tree(&document, &snapshot, &rules);
        let flattened = steer_paint::flatten_paint_tree(&paint);
        let image = flattened
            .iter()
            .find(|node| node.tag_name == "img")
            .expect("paint tree should include the image node");
        assert!(
            image
                .attributes
                .get("src")
                .is_some_and(|src| src.starts_with("data:image/png;base64,")),
            "expected the image src to survive paint-tree projection"
        );
        assert!(
            super::decode_data_image(
                image.attributes.get("src").expect("image src should exist"),
                RenderDisabledImageTypes::default(),
            )
            .is_some(),
            "expected the renderer data URI decoder to accept the inline PNG"
        );
        let rendered =
            rasterize(&snapshot, &paint, RenderOptions::default()).expect("render should succeed");
        let (width, _height, pixels) = decode_png(&rendered.png);
        let pixel = pixel_at(&pixels, width, 110, 178);
        assert_eq!(
            pixel,
            [255, 255, 255, 255],
            "expected the data URI image pixel to render instead of the black page background"
        );
    }

    #[test]
    fn renders_webp_data_uris_and_respects_disabled_image_types() {
        let data_uri =
            "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
        let html = format!(
            r#"
        <html>
          <body style="margin:0; background:black">
            <img alt="" src="{data_uri}" style="margin:100px 0 0 100px; width:20px; height:20px">
          </body>
        </html>
        "#
        );
        let enabled = render_fixture_with_options(&html, RenderOptions::default());
        let (width, _height, pixels) = decode_png(&enabled.png);
        let enabled_pixel = pixel_at(&pixels, width, 110, 178);
        assert!(
            enabled_pixel[0] > 80 && enabled_pixel[0] < 180,
            "expected the WebP data URI pixel to decode, got {enabled_pixel:?}"
        );

        let disabled = render_fixture_with_options(
            &html,
            RenderOptions {
                disabled_image_types: RenderDisabledImageTypes {
                    webp: true,
                    ..RenderDisabledImageTypes::default()
                },
                ..RenderOptions::default()
            },
        );
        let (width, _height, pixels) = decode_png(&disabled.png);
        let disabled_pixel = pixel_at(&pixels, width, 110, 178);
        assert!(
            disabled_pixel[0] > 220 && disabled_pixel[0] < 245 && disabled_pixel[1] > 220,
            "expected disabled WebP to fall back to the image placeholder, got {disabled_pixel:?}"
        );
    }

    #[test]
    fn renders_canvas_data_uris_into_the_output_surface() {
        let mut png_bytes = Vec::new();
        let mut encoder = Encoder::new(&mut png_bytes, 1, 1);
        encoder.set_color(ColorType::Rgba);
        encoder.set_depth(BitDepth::Eight);
        let mut writer = encoder.write_header().expect("PNG header should encode");
        writer
            .write_image_data(&[255, 0, 0, 255])
            .expect("PNG pixel should encode");
        drop(writer);
        let data_uri = format!(
            "data:image/png;base64,{}",
            BASE64_STANDARD.encode(png_bytes)
        );
        let html = format!(
            r#"
        <html>
          <body style="margin:0; background:white">
            <canvas
              data-steer-canvas-data-url="{data_uri}"
              style="margin:100px 0 0 100px; width:20px; height:20px"
              width="20"
              height="20"
            ></canvas>
          </body>
        </html>
        "#
        );
        let document = DocumentArena::parse(&html).expect("fixture HTML should parse");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                viewport_width: 1280,
                viewport_height: 720,
                include_chrome: true,
                ..LayoutOptions::default()
            },
        );
        let paint = create_paint_tree(&document, &snapshot, &rules);
        let flattened = steer_paint::flatten_paint_tree(&paint);
        let canvas = flattened
            .iter()
            .find(|node| node.tag_name == "canvas")
            .expect("paint tree should include the canvas node");
        assert!(
            canvas
                .attributes
                .get("data-steer-canvas-data-url")
                .is_some_and(|src| src.starts_with("data:image/png;base64,")),
            "expected the synced canvas data URL to survive paint-tree projection"
        );
        let rendered =
            rasterize(&snapshot, &paint, RenderOptions::default()).expect("render should succeed");
        let (width, _height, pixels) = decode_png(&rendered.png);
        let pixel = pixel_at(&pixels, width, 110, 178);
        assert_eq!(
            pixel,
            [255, 0, 0, 255],
            "expected the canvas data URI pixel to render into the output surface"
        );
    }
}
