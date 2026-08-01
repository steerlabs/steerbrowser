use std::cell::RefCell;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::sync::{Mutex, OnceLock};

use rustybuzz::{GlyphInfo, GlyphPosition, UnicodeBuffer};
use serde::{Deserialize, Serialize};
use swash::{
    scale::{
        image::{Content, Image},
        Render, ScaleContext, Source, StrikeWith,
    },
    zeno::{Format, Vector},
    Attributes, FontDataRef, FontRef, GlyphId, StringId, Style as SwashStyle,
};

const FONT_SOURCES: &[Source] = &[
    Source::ColorOutline(0),
    Source::ColorBitmap(StrikeWith::BestFit),
    Source::Outline,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FontStyle {
    Normal,
    Italic,
    Oblique,
}

impl FontStyle {
    pub fn from_css(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "italic" => Self::Italic,
            "oblique" => Self::Oblique,
            _ => Self::Normal,
        }
    }

    fn is_italic(self) -> bool {
        matches!(self, Self::Italic | Self::Oblique)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct FontRequest<'a> {
    pub families: &'a str,
    pub size_px: f32,
    pub weight: u16,
    pub style: FontStyle,
    pub letter_spacing: f32,
    pub word_spacing: f32,
}

impl<'a> FontRequest<'a> {
    pub fn new(families: &'a str, size_px: f32) -> Self {
        Self {
            families,
            size_px,
            weight: 400,
            style: FontStyle::Normal,
            letter_spacing: 0.0,
            word_spacing: 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontLineMetrics {
    pub ascent: f32,
    pub descent: f32,
    pub leading: f32,
    pub line_height: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextMeasurement {
    pub family: String,
    pub width: f32,
    pub actual_bounding_box_left: f32,
    pub actual_bounding_box_right: f32,
    pub actual_bounding_box_ascent: f32,
    pub actual_bounding_box_descent: f32,
    pub font_bounding_box_ascent: f32,
    pub font_bounding_box_descent: f32,
    pub em_height_ascent: f32,
    pub em_height_descent: f32,
    pub line_height: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PositionedGlyph {
    face: ResolvedFaceSource,
    pub glyph_id: u16,
    pub x: f32,
    pub x_advance: f32,
    pub y_offset: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GlyphImageKind {
    Alpha,
    Color,
}

#[derive(Debug, Clone)]
pub struct GlyphMask {
    pub left: i32,
    pub top: i32,
    pub width: u32,
    pub height: u32,
    pub kind: GlyphImageKind,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
struct GlyphVisualBounds {
    left: f32,
    right: f32,
    ascent: f32,
    descent: f32,
}

#[derive(Debug, Clone)]
pub struct ShapedText {
    family: &'static str,
    size_px: f32,
    glyphs: Vec<PositionedGlyph>,
    width: f32,
    line_metrics: FontLineMetrics,
}

impl ShapedText {
    pub fn family(&self) -> &'static str {
        self.family
    }

    pub fn glyphs(&self) -> &[PositionedGlyph] {
        &self.glyphs
    }

    pub fn width(&self) -> f32 {
        self.width
    }

    pub fn line_metrics(&self) -> FontLineMetrics {
        self.line_metrics
    }

    pub fn rasterize_glyph(&self, index: usize) -> Option<GlyphMask> {
        let glyph = *self.glyphs.get(index)?;
        rasterize_mask(
            glyph.face,
            self.size_px,
            glyph.glyph_id,
            glyph.x.fract(),
            (-glyph.y_offset).fract(),
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum EmbeddedFaceId {
    SansRegular,
    SansBold,
    SansItalic,
    SansBoldItalic,
    SerifRegular,
    SerifBold,
    SerifItalic,
    SerifBoldItalic,
    MonoRegular,
    MonoBold,
    MonoItalic,
    MonoBoldItalic,
    RobotoRegular,
    RobotoBold,
}

impl EmbeddedFaceId {
    fn family_name(self) -> &'static str {
        match self {
            Self::SansRegular | Self::SansBold | Self::SansItalic | Self::SansBoldItalic => {
                "Liberation Sans"
            }
            Self::SerifRegular | Self::SerifBold | Self::SerifItalic | Self::SerifBoldItalic => {
                "Liberation Serif"
            }
            Self::MonoRegular | Self::MonoBold | Self::MonoItalic | Self::MonoBoldItalic => {
                "Liberation Mono"
            }
            Self::RobotoRegular | Self::RobotoBold => "Roboto",
        }
    }

    fn bytes(self) -> &'static [u8] {
        match self {
            Self::SansRegular => include_bytes!("../../assets/fonts/LiberationSans-Regular.ttf"),
            Self::SansBold => include_bytes!("../../assets/fonts/LiberationSans-Bold.ttf"),
            Self::SansItalic => include_bytes!("../../assets/fonts/LiberationSans-Italic.ttf"),
            Self::SansBoldItalic => {
                include_bytes!("../../assets/fonts/LiberationSans-BoldItalic.ttf")
            }
            Self::SerifRegular => include_bytes!("../../assets/fonts/LiberationSerif-Regular.ttf"),
            Self::SerifBold => include_bytes!("../../assets/fonts/LiberationSerif-Bold.ttf"),
            Self::SerifItalic => include_bytes!("../../assets/fonts/LiberationSerif-Italic.ttf"),
            Self::SerifBoldItalic => {
                include_bytes!("../../assets/fonts/LiberationSerif-BoldItalic.ttf")
            }
            Self::MonoRegular => include_bytes!("../../assets/fonts/LiberationMono-Regular.ttf"),
            Self::MonoBold => include_bytes!("../../assets/fonts/LiberationMono-Bold.ttf"),
            Self::MonoItalic => include_bytes!("../../assets/fonts/LiberationMono-Italic.ttf"),
            Self::MonoBoldItalic => {
                include_bytes!("../../assets/fonts/LiberationMono-BoldItalic.ttf")
            }
            Self::RobotoRegular => include_bytes!("../../assets/fonts/Roboto-Regular.ttf"),
            Self::RobotoBold => include_bytes!("../../assets/fonts/Roboto-Bold.ttf"),
        }
    }

    fn swash_font(self) -> FontRef<'static> {
        FontRef::from_index(self.bytes(), 0).expect("embedded font must decode")
    }

    fn rustybuzz_face(self, size_px: f32) -> rustybuzz::Face<'static> {
        cached_rustybuzz_face(self.bytes(), 0, size_px)
    }
}

#[derive(Debug, Clone, Copy)]
struct SystemFontAsset {
    family_name: &'static str,
    bytes: &'static [u8],
    index: usize,
}

// Identity is the interned font's stable pointer + length + face index, NOT
// its byte contents. System font bytes are loaded once into a process-wide
// `&'static` intern cache, so the same face always has the same pointer.
//
// The derived `Hash`/`Eq` walked the whole `bytes: &[u8]` slice — hashing a
// multi-megabyte font file on EVERY lookup. `GLYPH_MASK_CACHE` is keyed by
// this type and probed once per drawn glyph, so a full-page screenshot of a
// text-heavy page using a system font spent ~26 s hashing font files
// (≈150 µs/glyph × ~180 k glyphs) instead of ~ms. Pointer identity makes the
// key O(1) and keeps the cache hit rate at ~100 %.
impl PartialEq for SystemFontAsset {
    fn eq(&self, other: &Self) -> bool {
        std::ptr::eq(self.bytes.as_ptr(), other.bytes.as_ptr())
            && self.bytes.len() == other.bytes.len()
            && self.index == other.index
    }
}

impl Eq for SystemFontAsset {}

impl std::hash::Hash for SystemFontAsset {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        (self.bytes.as_ptr() as usize).hash(state);
        self.bytes.len().hash(state);
        self.index.hash(state);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum ResolvedFaceSource {
    Embedded(EmbeddedFaceId),
    System(SystemFontAsset),
}

impl ResolvedFaceSource {
    fn family_name(self) -> &'static str {
        match self {
            Self::Embedded(id) => id.family_name(),
            Self::System(asset) => asset.family_name,
        }
    }

    fn swash_font(self) -> FontRef<'static> {
        match self {
            Self::Embedded(id) => id.swash_font(),
            Self::System(asset) => {
                FontRef::from_index(asset.bytes, asset.index).expect("system font must decode")
            }
        }
    }

    fn rustybuzz_face(self, size_px: f32) -> rustybuzz::Face<'static> {
        match self {
            Self::Embedded(id) => id.rustybuzz_face(size_px),
            Self::System(asset) => cached_rustybuzz_face(asset.bytes, asset.index as u32, size_px),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SystemFontQuery {
    family: String,
    bold: bool,
    italic: bool,
}

type SystemFontByteCache = Mutex<HashMap<&'static str, Option<&'static [u8]>>>;

thread_local! {
    /// Per-thread cache of parsed `rustybuzz::Face`s, keyed by
    /// (font-bytes pointer, face index, size bits). `rustybuzz::Face::from_slice`
    /// re-parses the entire font table directory on every call, and the
    /// rasterizer shapes text per word — so a content-heavy page re-parsed the
    /// same font thousands of times (a Wikipedia article spent ~17 s of its
    /// render here). The parsed face borrows only `'static` font bytes, so it
    /// can be cached and cheaply cloned (the clone copies table offset
    /// references, it does not re-parse).
    static RUSTYBUZZ_FACE_CACHE: std::cell::RefCell<
        HashMap<(usize, u32, u32), rustybuzz::Face<'static>>,
    > = std::cell::RefCell::new(HashMap::new());
}

fn cached_rustybuzz_face(
    bytes: &'static [u8],
    index: u32,
    size_px: f32,
) -> rustybuzz::Face<'static> {
    let key = (bytes.as_ptr() as usize, index, size_px.to_bits());
    RUSTYBUZZ_FACE_CACHE.with(|cache| {
        if let Some(face) = cache.borrow().get(&key) {
            return face.clone();
        }
        let mut face = rustybuzz::Face::from_slice(bytes, index).expect("font must decode");
        face.set_points_per_em(Some(size_px));
        let ppem = size_px.max(1.0).round().clamp(1.0, u16::MAX as f32) as u16;
        face.set_pixels_per_em(Some((ppem, ppem)));
        cache.borrow_mut().insert(key, face.clone());
        face
    })
}

thread_local! {
    /// Reused swash scaler context. swash documents that `ScaleContext`
    /// should be reused across glyphs (it caches per-font outline state);
    /// allocating a fresh one per glyph defeated that cache.
    static SCALE_CONTEXT: std::cell::RefCell<ScaleContext> =
        std::cell::RefCell::new(ScaleContext::new());
}

static SYSTEM_FONT_BYTES: OnceLock<SystemFontByteCache> = OnceLock::new();
static SYSTEM_FONT_MATCHES: OnceLock<Mutex<HashMap<SystemFontQuery, Option<SystemFontAsset>>>> =
    OnceLock::new();

pub fn line_metrics(request: FontRequest<'_>) -> FontLineMetrics {
    resolved_face(request).line_metrics(request.size_px)
}

pub fn normal_line_height(request: FontRequest<'_>) -> f32 {
    line_metrics(request).line_height
}

thread_local! {
    /// Memoizes `text_advance` (advance width) keyed by font request +
    /// text. `shape_text` runs full HarfBuzz shaping plus per-cluster
    /// fallback-face resolution, but layout measures the SAME (text,
    /// font) over and over: intrinsic width, intrinsic height, and line
    /// breaking each re-measure every run, the intrinsic-width recursion
    /// re-asks for the same child at many `available_width` values (the
    /// advance itself is available-width-independent), and identical UI
    /// strings (nav labels, table cells, repeated words) recur across
    /// elements. Faces are immutable for the process, so the advance is a
    /// pure function of the request + text and safe to cache across
    /// layout passes. This collapses ~1 s of repeated shaping on large
    /// articles (Wikipedia) into one shape per unique (text, font).
    static ADVANCE_CACHE: RefCell<HashMap<u64, f32>> = RefCell::new(HashMap::new());
}

/// Entry cap for [`ADVANCE_CACHE`]. Cleared wholesale on overflow — a
/// blunt bound that keeps a long agent session browsing many huge pages
/// from growing the cache without limit, while staying large enough that
/// a single page's unique runs all fit (Wikipedia measures ~5 k unique
/// runs per layout).
const ADVANCE_CACHE_CAP: usize = 1 << 17;

fn advance_cache_key(request: &FontRequest<'_>, text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    request.families.hash(&mut hasher);
    request.size_px.to_bits().hash(&mut hasher);
    request.weight.hash(&mut hasher);
    (request.style as u8).hash(&mut hasher);
    request.letter_spacing.to_bits().hash(&mut hasher);
    request.word_spacing.to_bits().hash(&mut hasher);
    text.hash(&mut hasher);
    hasher.finish()
}

pub fn text_advance(request: FontRequest<'_>, text: &str) -> f32 {
    if text.is_empty() {
        return 0.0;
    }
    let key = advance_cache_key(&request, text);
    if let Some(width) = ADVANCE_CACHE.with(|cache| cache.borrow().get(&key).copied()) {
        return width;
    }
    let width = shape_text(request, text).width();
    ADVANCE_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.len() >= ADVANCE_CACHE_CAP {
            cache.clear();
        }
        cache.insert(key, width);
    });
    width
}

/// Exact cache key for a shaping request. Unlike [`ADVANCE_CACHE`] (which
/// keys on a 64-bit hash and tolerates the astronomically-rare collision
/// because the payload is just a width), the shape cache returns actual
/// positioned glyphs — a key collision would render the *wrong text*. So
/// the key stores the request fields and text verbatim.
#[derive(Clone, PartialEq, Eq, Hash)]
struct ShapeKey {
    families: String,
    size_bits: u32,
    weight: u16,
    style: u8,
    letter_bits: u32,
    word_bits: u32,
    text: String,
}

thread_local! {
    /// Memoizes full shaping (`ShapedText`) keyed by request + text.
    /// Rendering re-shapes every word it draws, and content pages repeat
    /// the same words thousands of times (a 250-paragraph lorem page is
    /// ~31 k word draws but only ~hundreds of unique words). HarfBuzz
    /// shaping is ~0.5–1 ms per word including fallback-face resolution,
    /// so without this a full-page screenshot of a long page spent ~26 s
    /// re-shaping. `ShapedText` clones cheaply (one `Vec<PositionedGlyph>`),
    /// faces are immutable for the process, and the draw loop snaps glyph
    /// placement to integer pixels — so a cached shape is reused verbatim.
    static SHAPE_CACHE: RefCell<HashMap<ShapeKey, ShapedText>> = RefCell::new(HashMap::new());
}

/// Entry cap for [`SHAPE_CACHE`]. A page draws a bounded set of unique
/// (word, font) pairs; this only guards a long session paging through
/// many distinct documents. Cleared wholesale on overflow.
const SHAPE_CACHE_CAP: usize = 1 << 16;

fn shape_key(request: &FontRequest<'_>, text: &str) -> ShapeKey {
    ShapeKey {
        families: request.families.to_string(),
        size_bits: request.size_px.to_bits(),
        weight: request.weight,
        style: request.style as u8,
        letter_bits: request.letter_spacing.to_bits(),
        word_bits: request.word_spacing.to_bits(),
        text: text.to_string(),
    }
}

pub fn shape_text(request: FontRequest<'_>, text: &str) -> ShapedText {
    let key = shape_key(&request, text);
    if let Some(cached) = SHAPE_CACHE.with(|cache| cache.borrow().get(&key).cloned()) {
        return cached;
    }
    let shaped = shape_text_uncached(request, text);
    SHAPE_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.len() >= SHAPE_CACHE_CAP {
            cache.clear();
        }
        cache.insert(key, shaped.clone());
    });
    shaped
}

fn shape_text_uncached(request: FontRequest<'_>, text: &str) -> ShapedText {
    let resolved = resolved_face(request);
    let line_metrics = resolved.line_metrics(request.size_px);
    let mut buffer = UnicodeBuffer::new();
    buffer.push_str(text);
    buffer.guess_segment_properties();
    let effective_size_px = effective_font_size_px(resolved.face, request.size_px);
    let face = resolved.face.rustybuzz_face(effective_size_px);
    let font_scale = effective_size_px / (face.units_per_em().max(1) as f32);
    let shaped = rustybuzz::shape(&face, &[], buffer);
    let infos = shaped.glyph_infos();
    let positions = shaped.glyph_positions();
    let cluster_ranges = cluster_ranges(text, infos);
    let groups = cluster_groups(infos, positions);
    let mut glyphs = Vec::with_capacity(infos.len());
    let mut pen_x = 0.0f32;

    for (index, group) in groups.iter().enumerate() {
        let slice = cluster_ranges
            .get(&group.cluster)
            .and_then(|(start, end)| text.get(*start..*end))
            .unwrap_or("");
        let fallback_face = group_requires_fallback(resolved.face, group, slice)
            .then(|| resolve_fallback_face_for_cluster(request, resolved.face, slice))
            .flatten();

        if let Some(face) = fallback_face {
            let advance = shape_cluster_with_face(face, request.size_px, slice, pen_x, &mut glyphs);
            if advance > 0.0 || !slice.is_empty() {
                pen_x += advance;
            } else {
                append_cluster_glyphs(resolved.face, group, font_scale, pen_x, &mut glyphs);
                pen_x += cluster_advance(group, font_scale);
            }
        } else {
            append_cluster_glyphs(resolved.face, group, font_scale, pen_x, &mut glyphs);
            pen_x += cluster_advance(group, font_scale);
        }

        if slice.chars().any(is_word_separator) {
            pen_x += request.word_spacing;
        }
        if index + 1 < groups.len() {
            pen_x += request.letter_spacing;
        }
    }

    ShapedText {
        family: resolved.face.family_name(),
        size_px: request.size_px.max(1.0),
        glyphs,
        width: pen_x.max(0.0),
        line_metrics,
    }
}

pub fn measure_text(request: FontRequest<'_>, text: &str) -> TextMeasurement {
    let shaped = shape_text(request, text);
    let mut min_left = 0.0f32;
    let mut max_right = 0.0f32;
    let mut max_ascent = 0.0f32;
    let mut max_descent = 0.0f32;

    for index in 0..shaped.glyphs().len() {
        let Some(bounds) = glyph_visual_bounds(&shaped, index) else {
            continue;
        };
        min_left = min_left.min(bounds.left);
        max_right = max_right.max(bounds.right);
        max_ascent = max_ascent.max(bounds.ascent);
        max_descent = max_descent.max(bounds.descent);
    }

    let line_metrics = shaped.line_metrics();
    TextMeasurement {
        family: shaped.family().to_string(),
        width: round_metric(shaped.width()),
        actual_bounding_box_left: round_metric(-min_left),
        actual_bounding_box_right: round_metric(max_right),
        actual_bounding_box_ascent: round_metric(max_ascent.max(0.0)),
        actual_bounding_box_descent: round_metric(max_descent.max(0.0)),
        font_bounding_box_ascent: round_metric(line_metrics.ascent),
        font_bounding_box_descent: round_metric(line_metrics.descent),
        em_height_ascent: round_metric(line_metrics.ascent),
        em_height_descent: round_metric(line_metrics.descent),
        line_height: round_metric(line_metrics.line_height),
    }
}

fn glyph_visual_bounds(shaped: &ShapedText, index: usize) -> Option<GlyphVisualBounds> {
    let glyph = *shaped.glyphs().get(index)?;
    font_bbox_visual_bounds(glyph, shaped.size_px).or_else(|| raster_visual_bounds(shaped, index))
}

fn font_bbox_visual_bounds(glyph: PositionedGlyph, size_px: f32) -> Option<GlyphVisualBounds> {
    let effective_size_px = effective_font_size_px(glyph.face, size_px);
    let face = glyph.face.rustybuzz_face(effective_size_px);
    let font_scale = effective_size_px / (face.units_per_em().max(1) as f32);
    let bounds = face.glyph_bounding_box(rustybuzz::ttf_parser::GlyphId(glyph.glyph_id))?;

    let baseline_y = glyph.y_offset;
    Some(GlyphVisualBounds {
        left: glyph.x + f32::from(bounds.x_min) * font_scale,
        right: glyph.x + f32::from(bounds.x_max) * font_scale,
        ascent: (f32::from(bounds.y_max) * font_scale + baseline_y).max(0.0),
        descent: (-(f32::from(bounds.y_min) * font_scale + baseline_y)).max(0.0),
    })
}

fn raster_visual_bounds(shaped: &ShapedText, index: usize) -> Option<GlyphVisualBounds> {
    let glyph = *shaped.glyphs().get(index)?;
    let mask = shaped.rasterize_glyph(index)?;
    let glyph_left = glyph.x.floor() + mask.left as f32;
    let glyph_top = -glyph.y_offset.floor() - mask.top as f32;
    let glyph_right = glyph_left + mask.width as f32;
    let glyph_bottom = glyph_top + mask.height as f32;
    Some(GlyphVisualBounds {
        left: glyph_left,
        right: glyph_right,
        ascent: (-glyph_top).max(0.0),
        descent: glyph_bottom.max(0.0),
    })
}

type GlyphMaskCacheKey = (ResolvedFaceSource, u32, u16, u8);
type GlyphMaskCache = HashMap<GlyphMaskCacheKey, Option<GlyphMask>>;

thread_local! {
    /// Caches rasterized glyph masks per (face, size, glyph_id, subpixel
    /// bucket). The same letters recur thousands of times on a content page,
    /// and rendering a mask allocates a scaler, builds a `Render`, and
    /// rasterizes the outline every time — the dominant paint expense (≈17 s
    /// on a large Wikipedia article). Misses (blank glyphs like spaces) are
    /// cached as `None` so they are not re-rendered either. The subpixel x
    /// bucket is part of the key: fidelity needs the glyph rasterized at its
    /// fractional pen position, so the same glyph is cached once per bucket.
    static GLYPH_MASK_CACHE: RefCell<GlyphMaskCache> = RefCell::new(HashMap::new());
}

/// Entry cap for [`GLYPH_MASK_CACHE`]. A page draws from a small set of
/// faces/sizes, so the realistic ceiling is (glyphs in a few fonts) ×
/// (a handful of sizes) × (`SUBPIXEL_X_POSITIONS` buckets); this bound only
/// guards a long session that paints many distinct fonts. Cleared wholesale
/// on overflow. Sized to keep the hit rate high now that each glyph is cached
/// per sub-pixel bucket rather than once.
const GLYPH_MASK_CACHE_CAP: usize = 1 << 17;

/// Number of horizontal subpixel rasterization positions. Chrome's canvas
/// `fillText` on Apple silicon draws each glyph at (essentially) its exact
/// fractional device-space x, so its anti-aliased edge coverage tracks the
/// true sub-pixel pen position. We approximate that continuum by rasterizing
/// the outline shifted to one of `SUBPIXEL_X_POSITIONS` fractional offsets and
/// caching per bucket. Coarse quantization (4) left glyphs on long runs — where
/// fractional advances accumulate — up to 1/8 px off Chrome; sweeping the
/// Arial/Helvetica/Times references, 32 positions (1/32 px) tracks Chrome's
/// placement far more closely (the 31-glyph Times scene alone drops ~750 bytes)
/// while staying well inside the glyph-mask cache budget. Overridable via
/// `STEER_TEXT_SUBPIXEL` for tuning.
const SUBPIXEL_X_POSITIONS: u8 = 32;

#[inline]
fn quantize_subpixel(offset: f32, positions: u8) -> u8 {
    let positions = positions.max(1) as f32;
    // Fold into [0, 1) then snap to the nearest 1/positions bucket.
    let frac = offset - offset.floor();
    let bucket = (frac * positions).round() as i32;
    (bucket.rem_euclid(positions as i32)) as u8
}

fn subpixel_positions() -> u8 {
    static V: OnceLock<u8> = OnceLock::new();
    *V.get_or_init(|| {
        std::env::var("STEER_TEXT_SUBPIXEL")
            .ok()
            .and_then(|v| v.parse::<u8>().ok())
            .filter(|v| *v >= 1)
            .unwrap_or(SUBPIXEL_X_POSITIONS)
    })
}

fn rasterize_mask(
    face: ResolvedFaceSource,
    size_px: f32,
    glyph_id: u16,
    offset_x: f32,
    _offset_y: f32,
) -> Option<GlyphMask> {
    let positions = subpixel_positions();
    let subpixel_bucket = quantize_subpixel(offset_x, positions);
    let key = (face, size_px.to_bits(), glyph_id, subpixel_bucket);
    if let Some(cached) = GLYPH_MASK_CACHE.with(|cache| cache.borrow().get(&key).cloned()) {
        return cached;
    }
    let font = face.swash_font();
    let effective_size_px = effective_font_size_px(face, size_px);
    let subpixel_offset = subpixel_bucket as f32 / positions as f32;
    let mask = SCALE_CONTEXT.with(|ctx| {
        let mut ctx = ctx.borrow_mut();
        // Unhinted outlines: macOS CoreText (the rasterizer Chrome's canvas
        // ultimately draws through) leaves glyph outlines unhinted, so hinting
        // would snap stems off Chrome's sub-pixel edges.
        let mut scaler = ctx
            .builder(font)
            .size(effective_size_px)
            .hint(false)
            .build();
        let mut render = Render::new(FONT_SOURCES);
        render.format(Format::Alpha);
        render.offset(Vector::new(subpixel_offset, 0.0));
        let image = render.render(&mut scaler, glyph_id as GlyphId)?;
        image_to_mask(image)
    });
    GLYPH_MASK_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.len() >= GLYPH_MASK_CACHE_CAP {
            cache.clear();
        }
        cache.insert(key, mask.clone());
    });
    mask
}

/// Coverage-gamma LUT for grayscale glyph masks.
///
/// swash rasterizes outline coverage linearly (area coverage → alpha). Chrome
/// on macOS runs canvas `fillText` through Skia, which applies CoreText-style
/// gamma-corrected text blending: the coverage is pushed through a gamma table
/// (Skia's `SkMaskGamma`, driven by the platform text gamma ≈ 2.2 on Apple
/// devices) before compositing, which makes anti-aliased edges render heavier
/// than a linear coverage ramp. Boosting our linear coverage by `alpha^(1/γ)`
/// moves the edge alpha ramp toward the reference and cuts per-pixel error
/// magnitude on every grayscale text scene. Color glyphs (emoji) are bitmap
/// sources and are left untouched.
///
/// γ was chosen by sweeping the three reference text captures
/// (Arial 14 / Helvetica 24 / Times 18): it minimizes the differing-byte
/// count against the Chrome-146 references (the fidelity/hash metric), and
/// sits inside the CoreText/Skia device-gamma family (≈2.2 with contrast).
/// Re-swept alongside the finer sub-pixel placement (`SUBPIXEL_X_POSITIONS`);
/// with 1/32-px placement the coverage ramp lands best at 2.2 rather than 2.0.
const TEXT_COVERAGE_GAMMA: f32 = 2.2;

static COVERAGE_GAMMA_LUT: OnceLock<[u8; 256]> = OnceLock::new();

fn coverage_gamma_lut() -> &'static [u8; 256] {
    COVERAGE_GAMMA_LUT.get_or_init(|| {
        let gamma = std::env::var("STEER_TEXT_COVERAGE_GAMMA")
            .ok()
            .and_then(|value| value.parse::<f32>().ok())
            .filter(|value| *value > 0.0)
            .unwrap_or(TEXT_COVERAGE_GAMMA);
        let inv = 1.0 / gamma;
        let mut lut = [0u8; 256];
        for (index, slot) in lut.iter_mut().enumerate() {
            let linear = index as f32 / 255.0;
            let corrected = linear.powf(inv);
            *slot = (corrected * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
        }
        lut
    })
}

fn image_to_mask(image: Image) -> Option<GlyphMask> {
    if image.data.is_empty() || image.placement.width == 0 || image.placement.height == 0 {
        return None;
    }
    let kind = match image.content {
        Content::Color => GlyphImageKind::Color,
        _ => GlyphImageKind::Alpha,
    };
    let mut data = image.data;
    if matches!(kind, GlyphImageKind::Alpha) {
        let lut = coverage_gamma_lut();
        for byte in data.iter_mut() {
            *byte = lut[*byte as usize];
        }
    }
    Some(GlyphMask {
        left: image.placement.left,
        top: image.placement.top,
        width: image.placement.width,
        height: image.placement.height,
        kind,
        data,
    })
}

fn append_cluster_glyphs(
    face: ResolvedFaceSource,
    group: &GlyphCluster,
    font_scale: f32,
    pen_x: f32,
    glyphs: &mut Vec<PositionedGlyph>,
) {
    for (info, position) in group.glyphs.iter().copied() {
        glyphs.push(PositionedGlyph {
            face,
            glyph_id: info.glyph_id as u16,
            x: pen_x + from_harfbuzz_units(position.x_offset, font_scale),
            x_advance: from_harfbuzz_units(position.x_advance, font_scale),
            y_offset: from_harfbuzz_units(position.y_offset, font_scale),
        });
    }
}

fn cluster_advance(group: &GlyphCluster, font_scale: f32) -> f32 {
    group
        .glyphs
        .iter()
        .map(|(_, position)| from_harfbuzz_units(position.x_advance, font_scale))
        .sum::<f32>()
}

fn shape_cluster_with_face(
    face_source: ResolvedFaceSource,
    size_px: f32,
    text: &str,
    pen_x: f32,
    glyphs: &mut Vec<PositionedGlyph>,
) -> f32 {
    if text.is_empty() {
        return 0.0;
    }
    let mut buffer = UnicodeBuffer::new();
    buffer.push_str(text);
    buffer.guess_segment_properties();
    let effective_size_px = effective_font_size_px(face_source, size_px);
    let face = face_source.rustybuzz_face(effective_size_px);
    let font_scale = effective_size_px / (face.units_per_em().max(1) as f32);
    let shaped = rustybuzz::shape(&face, &[], buffer);
    let mut advance = 0.0f32;
    for (info, position) in shaped
        .glyph_infos()
        .iter()
        .copied()
        .zip(shaped.glyph_positions().iter().copied())
    {
        let x_advance = from_harfbuzz_units(position.x_advance, font_scale);
        glyphs.push(PositionedGlyph {
            face: face_source,
            glyph_id: info.glyph_id as u16,
            x: pen_x + from_harfbuzz_units(position.x_offset, font_scale),
            x_advance,
            y_offset: from_harfbuzz_units(position.y_offset, font_scale),
        });
        advance += x_advance;
    }
    advance
}

fn cluster_ranges(text: &str, infos: &[GlyphInfo]) -> HashMap<u32, (usize, usize)> {
    let mut starts = infos
        .iter()
        .map(|info| info.cluster as usize)
        .filter(|cluster| *cluster <= text.len())
        .collect::<Vec<_>>();
    starts.push(text.len());
    starts.sort_unstable();
    starts.dedup();

    let mut ranges = HashMap::new();
    for pair in starts.windows(2) {
        let start = pair[0];
        let end = pair[1];
        if start <= end && text.is_char_boundary(start) && text.is_char_boundary(end) {
            ranges.insert(start as u32, (start, end));
        }
    }
    ranges
}

fn cluster_groups(infos: &[GlyphInfo], positions: &[GlyphPosition]) -> Vec<GlyphCluster> {
    let mut groups = Vec::new();
    for (info, position) in infos.iter().copied().zip(positions.iter().copied()) {
        if groups
            .last()
            .is_some_and(|group: &GlyphCluster| group.cluster == info.cluster)
        {
            groups
                .last_mut()
                .expect("last cluster should exist")
                .glyphs
                .push((info, position));
        } else {
            groups.push(GlyphCluster::new(info.cluster));
            groups
                .last_mut()
                .expect("new cluster should exist")
                .glyphs
                .push((info, position));
        }
    }
    groups
}

#[derive(Debug)]
struct GlyphCluster {
    cluster: u32,
    glyphs: Vec<(GlyphInfo, GlyphPosition)>,
}

impl GlyphCluster {
    fn new(cluster: u32) -> Self {
        Self {
            cluster,
            glyphs: Vec::new(),
        }
    }
}

fn is_word_separator(character: char) -> bool {
    matches!(character, ' ' | '\t' | '\n' | '\r' | '\u{00a0}')
}

fn from_harfbuzz_units(value: i32, scale: f32) -> f32 {
    value as f32 * scale
}

fn round_metric(value: f32) -> f32 {
    (value * 10_000.0).round() / 10_000.0
}

fn effective_font_size_px(face: ResolvedFaceSource, size_px: f32) -> f32 {
    let safe_size = size_px.max(1.0);
    if face.family_name() == "Apple Color Emoji" {
        safe_size.round().max(1.0)
    } else {
        safe_size
    }
}

fn group_requires_fallback(
    primary_face: ResolvedFaceSource,
    group: &GlyphCluster,
    text: &str,
) -> bool {
    if text.is_empty() {
        return false;
    }
    if cluster_prefers_emoji_face(text) && primary_face.family_name() != "Apple Color Emoji" {
        return true;
    }
    group.glyphs.iter().all(|(info, _)| info.glyph_id == 0)
        || !face_supports_text(primary_face, text)
}

fn face_supports_text(face: ResolvedFaceSource, text: &str) -> bool {
    let charmap = face.swash_font().charmap();
    text.chars()
        .all(|character| is_non_mapping_character(character) || charmap.map(character) != 0)
}

fn is_non_mapping_character(character: char) -> bool {
    character.is_whitespace()
        || matches!(
            character,
            '\u{200c}' | '\u{200d}' | '\u{fe0e}' | '\u{fe0f}' | '\u{2060}'
        )
}

fn resolve_fallback_face_for_cluster(
    request: FontRequest<'_>,
    primary_face: ResolvedFaceSource,
    text: &str,
) -> Option<ResolvedFaceSource> {
    let bold = request.weight >= 600;
    let italic = request.style.is_italic();
    let family_kind = effective_family_kind(request.families);
    let mut candidates = Vec::new();

    if cluster_prefers_emoji_face(text) {
        if let Some(face) = resolve_system_face_by_query("apple color emoji", 400, false, false) {
            candidates.push(ResolvedFaceSource::System(face));
        }
    }

    for family in request
        .families
        .split(',')
        .map(normalize_font_family)
        .filter(|family| !family.is_empty())
    {
        if let Some(face) =
            resolve_system_face_by_query(family.as_str(), request.weight, bold, italic)
        {
            candidates.push(ResolvedFaceSource::System(face));
        }
    }

    if let Some(face) = resolve_system_face_by_query(
        default_system_family_for_request(request.families, family_kind),
        request.weight,
        bold,
        italic,
    ) {
        candidates.push(ResolvedFaceSource::System(face));
    }

    if let Some(face) = resolve_system_face_by_query("apple color emoji", 400, false, false) {
        candidates.push(ResolvedFaceSource::System(face));
    }

    candidates.push(default_embedded_face_for_kind(family_kind, bold, italic));

    candidates
        .into_iter()
        .find(|candidate| *candidate != primary_face && face_supports_text(*candidate, text))
}

fn cluster_prefers_emoji_face(text: &str) -> bool {
    text.chars().any(is_emoji_like_character)
}

fn is_emoji_like_character(character: char) -> bool {
    matches!(
        character as u32,
        0x1f000..=0x1faff | 0x2600..=0x27bf
    ) || matches!(character, '\u{200d}' | '\u{fe0f}')
}

#[derive(Debug, Clone, Copy)]
struct ResolvedFace {
    face: ResolvedFaceSource,
}

impl ResolvedFace {
    fn line_metrics(self, size_px: f32) -> FontLineMetrics {
        let effective_size_px = effective_font_size_px(self.face, size_px);
        let metrics = self.face.swash_font().metrics(&[]).scale(effective_size_px);
        let line_height =
            (metrics.ascent + metrics.descent + metrics.leading).max(effective_size_px);
        FontLineMetrics {
            ascent: round_metric(metrics.ascent.max(0.0)),
            descent: round_metric(metrics.descent.max(0.0)),
            leading: round_metric(metrics.leading.max(0.0)),
            line_height: round_metric(line_height.ceil()),
        }
    }
}

fn resolved_face(request: FontRequest<'_>) -> ResolvedFace {
    let family_kind = effective_family_kind(request.families);
    let bold = request.weight >= 600;
    let italic = request.style.is_italic();
    if let Some(face) = resolve_system_face(request) {
        return ResolvedFace { face };
    }
    if let Some(face) = resolve_system_face_by_query(
        default_system_family_for_request(request.families, family_kind),
        request.weight,
        bold,
        italic,
    ) {
        return ResolvedFace {
            face: ResolvedFaceSource::System(face),
        };
    }
    let face = default_embedded_face_for_kind(family_kind, bold, italic);
    ResolvedFace { face }
}

fn default_system_family_for_kind(kind: FamilyKind) -> &'static str {
    match kind {
        FamilyKind::Sans => "helvetica",
        FamilyKind::Serif => "times new roman",
        FamilyKind::Mono => "courier new",
    }
}

fn default_system_family_for_request(families: &str, kind: FamilyKind) -> &'static str {
    if prefers_standard_fallback_families(families) {
        "times new roman"
    } else {
        default_system_family_for_kind(kind)
    }
}

fn default_embedded_face_for_kind(
    kind: FamilyKind,
    bold: bool,
    italic: bool,
) -> ResolvedFaceSource {
    match (kind, bold, italic) {
        (FamilyKind::Sans, false, false) => {
            ResolvedFaceSource::Embedded(EmbeddedFaceId::SansRegular)
        }
        (FamilyKind::Sans, true, false) => ResolvedFaceSource::Embedded(EmbeddedFaceId::SansBold),
        (FamilyKind::Sans, false, true) => ResolvedFaceSource::Embedded(EmbeddedFaceId::SansItalic),
        (FamilyKind::Sans, true, true) => {
            ResolvedFaceSource::Embedded(EmbeddedFaceId::SansBoldItalic)
        }
        (FamilyKind::Serif, false, false) => {
            ResolvedFaceSource::Embedded(EmbeddedFaceId::SerifRegular)
        }
        (FamilyKind::Serif, true, false) => ResolvedFaceSource::Embedded(EmbeddedFaceId::SerifBold),
        (FamilyKind::Serif, false, true) => {
            ResolvedFaceSource::Embedded(EmbeddedFaceId::SerifItalic)
        }
        (FamilyKind::Serif, true, true) => {
            ResolvedFaceSource::Embedded(EmbeddedFaceId::SerifBoldItalic)
        }
        (FamilyKind::Mono, false, false) => {
            ResolvedFaceSource::Embedded(EmbeddedFaceId::MonoRegular)
        }
        (FamilyKind::Mono, true, false) => ResolvedFaceSource::Embedded(EmbeddedFaceId::MonoBold),
        (FamilyKind::Mono, false, true) => ResolvedFaceSource::Embedded(EmbeddedFaceId::MonoItalic),
        (FamilyKind::Mono, true, true) => {
            ResolvedFaceSource::Embedded(EmbeddedFaceId::MonoBoldItalic)
        }
    }
}

fn resolve_system_face(request: FontRequest<'_>) -> Option<ResolvedFaceSource> {
    let bold = request.weight >= 600;
    let italic = request.style.is_italic();
    for family in request
        .families
        .split(',')
        .map(normalize_font_family)
        .filter(|family| !family.is_empty())
    {
        if let Some(face) = resolve_embedded_named_face(family.as_str(), request.weight, italic) {
            return Some(face);
        }
        if let Some(face) =
            resolve_system_face_by_query(family.as_str(), request.weight, bold, italic)
        {
            return Some(ResolvedFaceSource::System(face));
        }
    }
    None
}

fn resolve_embedded_named_face(
    family: &str,
    requested_weight: u16,
    italic: bool,
) -> Option<ResolvedFaceSource> {
    let bold = requested_weight >= 600;
    match family {
        "liberation sans" => Some(default_embedded_face_for_kind(
            FamilyKind::Sans,
            bold,
            italic,
        )),
        "liberation serif" => Some(default_embedded_face_for_kind(
            FamilyKind::Serif,
            bold,
            italic,
        )),
        "liberation mono" => Some(default_embedded_face_for_kind(
            FamilyKind::Mono,
            bold,
            italic,
        )),
        "roboto" => Some(ResolvedFaceSource::Embedded(if bold {
            EmbeddedFaceId::RobotoBold
        } else {
            EmbeddedFaceId::RobotoRegular
        })),
        "roboto-bold" => Some(ResolvedFaceSource::Embedded(EmbeddedFaceId::RobotoBold)),
        _ => None,
    }
}

fn resolve_system_face_by_query(
    family: &str,
    requested_weight: u16,
    bold: bool,
    italic: bool,
) -> Option<SystemFontAsset> {
    let query = SystemFontQuery {
        family: family.to_string(),
        bold,
        italic,
    };
    let cache = SYSTEM_FONT_MATCHES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(cached) = guard.get(&query) {
            return *cached;
        }
    }

    let resolved = scan_system_font_candidates(family, requested_weight, italic);

    if let Ok(mut guard) = cache.lock() {
        guard.insert(query, resolved);
    }
    resolved
}

fn scan_system_font_candidates(
    family: &str,
    requested_weight: u16,
    italic: bool,
) -> Option<SystemFontAsset> {
    let mut best: Option<(i32, SystemFontAsset)> = None;
    for path in candidate_system_font_paths(family) {
        let Some(bytes) = load_system_font_bytes(path) else {
            continue;
        };
        let Some(font_data) = FontDataRef::new(bytes) else {
            continue;
        };
        for (index, font) in font_data.fonts().enumerate() {
            if !system_font_matches_family(font, family) {
                continue;
            }
            let score = score_system_font(font.attributes(), requested_weight, italic);
            let asset = SystemFontAsset {
                family_name: canonical_system_family_name(family),
                bytes,
                index,
            };
            if best
                .as_ref()
                .is_none_or(|(best_score, _)| score < *best_score)
            {
                best = Some((score, asset));
            }
        }
    }
    best.map(|(_, asset)| asset)
}

fn load_system_font_bytes(path: &'static str) -> Option<&'static [u8]> {
    let cache = SYSTEM_FONT_BYTES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(cached) = guard.get(path) {
            return *cached;
        }
    }

    // Memory-map instead of `fs::read`: system font collections are big
    // (Apple Color Emoji.ttc alone is ~192 MB) and the previous heap copy
    // was leaked for the life of the process, permanently inflating every
    // RSS/footprint measurement by the size of whichever collections the
    // page's font stacks touched. A shared file-backed mapping is
    // page-cache backed and CLEAN: the kernel can evict it under pressure
    // and it never counts against the process's dirty footprint. Leaking
    // the mapping keeps the same `&'static` contract the shaping code
    // expects (fonts are immutable for the process lifetime).
    let bytes = fs::File::open(path)
        .ok()
        .and_then(|file| {
            // Safety: system font files under /System/Library/Fonts are
            // read-only and not truncated while the OS is running; the
            // mapping is never mutated by us (shared, read-only).
            unsafe { memmap2::Mmap::map(&file) }.ok()
        })
        .map(|mmap| {
            let leaked: &'static memmap2::Mmap = Box::leak(Box::new(mmap));
            leaked.as_ref()
        });

    if let Ok(mut guard) = cache.lock() {
        guard.insert(path, bytes);
    }
    bytes
}

fn system_font_matches_family(font: FontRef<'_>, family: &str) -> bool {
    if matches!(family, "sans-serif" | "serif" | "monospace" | "system-ui") {
        return true;
    }
    let strings = font.localized_strings();
    let aliases = family_aliases(family);
    [
        StringId::TypographicFamily,
        StringId::WwsFamily,
        StringId::Family,
    ]
    .iter()
    .filter_map(|id| strings.find_by_id(*id, None))
    .map(|string| normalize_font_family(&string.chars().collect::<String>()))
    .any(|name| aliases.iter().any(|alias| *alias == name))
}

fn score_system_font(attributes: Attributes, requested_weight: u16, italic: bool) -> i32 {
    let actual_weight = attributes.weight().0 as i32;
    let weight_delta = (actual_weight - requested_weight as i32).abs();
    let actual_italic = matches!(
        attributes.style(),
        SwashStyle::Italic | SwashStyle::Oblique(_)
    );
    let style_penalty = if actual_italic == italic { 0 } else { 1000 };
    style_penalty + weight_delta
}

fn canonical_system_family_name(family: &str) -> &'static str {
    match family {
        "arial" => "Arial",
        "verdana" => "Verdana",
        "roboto" | "roboto-bold" => "Roboto",
        "times" | "times new roman" => "Times New Roman",
        "courier" | "courier new" | "monospace" => "Courier New",
        "helvetica" | "helvetica neue" | "sans-serif" | "system-ui" => "Helvetica",
        "georgia" => "Georgia",
        "tahoma" => "Tahoma",
        "trebuchet ms" => "Trebuchet MS",
        "apple color emoji" => "Apple Color Emoji",
        _ => "Arial",
    }
}

fn family_aliases(family: &str) -> &'static [&'static str] {
    match family {
        "roboto" | "roboto-bold" => &["roboto", "roboto-bold"],
        "times" | "times new roman" => &["times", "times new roman"],
        "courier" | "courier new" | "monospace" => &["courier", "courier new"],
        "helvetica" | "helvetica neue" | "sans-serif" | "system-ui" => {
            &["helvetica", "helvetica neue", "arial"]
        }
        "arial" => &["arial"],
        "verdana" => &["verdana"],
        "georgia" => &["georgia"],
        "tahoma" => &["tahoma"],
        "trebuchet ms" => &["trebuchet ms"],
        "apple color emoji" => &["apple color emoji"],
        _ => &[],
    }
}

fn candidate_system_font_paths(family: &str) -> &'static [&'static str] {
    match family {
        "arial" => &[
            "/System/Library/Fonts/Supplemental/Arial.ttf",
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
            "/System/Library/Fonts/Supplemental/Arial Italic.ttf",
            "/System/Library/Fonts/Supplemental/Arial Bold Italic.ttf",
            "/System/Library/Fonts/ArialHB.ttc",
        ],
        "verdana" => &[
            "/System/Library/Fonts/Supplemental/Verdana.ttf",
            "/System/Library/Fonts/Supplemental/Verdana Bold.ttf",
            "/System/Library/Fonts/Supplemental/Verdana Italic.ttf",
            "/System/Library/Fonts/Supplemental/Verdana Bold Italic.ttf",
        ],
        "times" | "times new roman" => &[
            "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
            "/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf",
            "/System/Library/Fonts/Supplemental/Times New Roman Italic.ttf",
            "/System/Library/Fonts/Supplemental/Times New Roman Bold Italic.ttf",
            "/System/Library/Fonts/Times.ttc",
        ],
        "courier" | "courier new" | "monospace" => &[
            "/System/Library/Fonts/Supplemental/Courier New.ttf",
            "/System/Library/Fonts/Supplemental/Courier New Bold.ttf",
            "/System/Library/Fonts/Supplemental/Courier New Italic.ttf",
            "/System/Library/Fonts/Supplemental/Courier New Bold Italic.ttf",
            "/System/Library/Fonts/Courier.ttc",
        ],
        "helvetica" | "helvetica neue" | "sans-serif" | "system-ui" => &[
            "/System/Library/Fonts/Helvetica.ttc",
            "/System/Library/Fonts/HelveticaNeue.ttc",
            "/System/Library/Fonts/Supplemental/Arial.ttf",
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
            "/System/Library/Fonts/Supplemental/Arial Italic.ttf",
            "/System/Library/Fonts/Supplemental/Arial Bold Italic.ttf",
        ],
        "georgia" => &[
            "/System/Library/Fonts/Supplemental/Georgia.ttf",
            "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
            "/System/Library/Fonts/Supplemental/Georgia Italic.ttf",
            "/System/Library/Fonts/Supplemental/Georgia Bold Italic.ttf",
        ],
        "tahoma" => &[
            "/System/Library/Fonts/Supplemental/Tahoma.ttf",
            "/System/Library/Fonts/Supplemental/Tahoma Bold.ttf",
        ],
        "trebuchet ms" => &[
            "/System/Library/Fonts/Supplemental/Trebuchet MS.ttf",
            "/System/Library/Fonts/Supplemental/Trebuchet MS Bold.ttf",
            "/System/Library/Fonts/Supplemental/Trebuchet MS Italic.ttf",
            "/System/Library/Fonts/Supplemental/Trebuchet MS Bold Italic.ttf",
        ],
        "apple color emoji" => &["/System/Library/Fonts/Apple Color Emoji.ttc"],
        _ => &[],
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FamilyKind {
    Sans,
    Serif,
    Mono,
}

fn resolve_family_kind(families: &str) -> FamilyKind {
    let normalized = families
        .split(',')
        .map(normalize_font_family)
        .filter(|family| !family.is_empty())
        .collect::<Vec<_>>();
    for family in normalized {
        if matches!(
            family.as_str(),
            "liberation mono" | "courier new" | "courier" | "menlo" | "consolas" | "monospace"
        ) {
            return FamilyKind::Mono;
        }
        if matches!(
            family.as_str(),
            "liberation serif" | "times new roman" | "times" | "georgia" | "serif"
        ) {
            return FamilyKind::Serif;
        }
        if matches!(
            family.as_str(),
            "liberation sans"
                | "arial"
                | "helvetica"
                | "verdana"
                | "tahoma"
                | "segoe ui"
                | "roboto"
                | "system-ui"
                | "sans-serif"
        ) {
            return FamilyKind::Sans;
        }
    }
    FamilyKind::Sans
}

fn effective_family_kind(families: &str) -> FamilyKind {
    if prefers_standard_fallback_families(families) {
        FamilyKind::Serif
    } else {
        resolve_family_kind(families)
    }
}

pub fn prefers_standard_fallback_families(families: &str) -> bool {
    let normalized = families
        .split(',')
        .map(normalize_font_family)
        .filter(|family| !family.is_empty())
        .collect::<Vec<_>>();
    !normalized.is_empty()
        && normalized
            .iter()
            .all(|family| !is_recognized_font_family(family.as_str()))
}

fn is_recognized_font_family(family: &str) -> bool {
    matches!(
        family,
        "liberation mono"
            | "courier new"
            | "courier"
            | "menlo"
            | "consolas"
            | "monospace"
            | "liberation serif"
            | "times new roman"
            | "times"
            | "georgia"
            | "serif"
            | "liberation sans"
            | "arial"
            | "helvetica"
            | "helvetica neue"
            | "verdana"
            | "tahoma"
            | "trebuchet ms"
            | "segoe ui"
            | "roboto"
            | "roboto-bold"
            | "system-ui"
            | "sans-serif"
            | "apple color emoji"
    )
}

fn normalize_font_family(value: &str) -> String {
    value
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::{
        coverage_gamma_lut, line_metrics, measure_text, quantize_subpixel, shape_text, FontRequest,
        FontStyle, SUBPIXEL_X_POSITIONS,
    };

    #[test]
    fn quantize_subpixel_snaps_into_expected_buckets() {
        assert_eq!(quantize_subpixel(0.0, 4), 0);
        assert_eq!(quantize_subpixel(0.24, 4), 1);
        assert_eq!(quantize_subpixel(0.5, 4), 2);
        assert_eq!(quantize_subpixel(0.74, 4), 3);
        // Wraps back to bucket 0 at the next integer boundary.
        assert_eq!(quantize_subpixel(0.99, 4), 0);
        // Fractional part is taken modulo 1, so integer offsets fold to 0.
        assert_eq!(quantize_subpixel(3.0, 4), 0);
        assert_eq!(quantize_subpixel(-0.5, 4), 2);
        // Buckets are always within range.
        for step in 0..100 {
            let bucket = quantize_subpixel(step as f32 * 0.017, SUBPIXEL_X_POSITIONS);
            assert!(bucket < SUBPIXEL_X_POSITIONS);
        }
    }

    #[test]
    fn coverage_gamma_lut_is_monotonic_and_boosts_midtones() {
        let lut = coverage_gamma_lut();
        assert_eq!(lut[0], 0);
        assert_eq!(lut[255], 255);
        // Monotonically non-decreasing.
        for window in lut.windows(2) {
            assert!(window[1] >= window[0]);
        }
        // With γ > 1 the corrected coverage is >= linear at every midtone
        // (edges render heavier, matching CoreText/Skia text blending).
        for (index, &value) in lut.iter().enumerate() {
            assert!(
                value >= index as u8,
                "coverage gamma should not darken coverage at {index}: got {value}"
            );
        }
        // The boost is real at the midpoint.
        assert!(
            lut[128] > 140,
            "midtone coverage should be boosted, got {}",
            lut[128]
        );
    }

    #[test]
    fn shapes_ligatures_with_real_advances() {
        let request = FontRequest {
            families: "Arial, sans-serif",
            size_px: 16.0,
            weight: 400,
            style: FontStyle::Normal,
            letter_spacing: 0.0,
            word_spacing: 0.0,
        };
        let shaped = shape_text(request, "office fi");
        assert!(!shaped.glyphs().is_empty());
        assert!(shaped.width() > 0.0);
    }

    #[test]
    fn derives_line_height_from_font_metrics() {
        let request = FontRequest::new("Georgia, serif", 20.0);
        let metrics = line_metrics(request);
        assert!(metrics.ascent > 0.0);
        assert!(metrics.descent > 0.0);
        assert!(metrics.line_height >= metrics.ascent + metrics.descent);
        assert_ne!(
            metrics.line_height, 24.0,
            "line-height should not be the old fixed 1.2 multiplier"
        );
    }

    #[test]
    fn reports_non_zero_text_bounds() {
        let request = FontRequest {
            families: "Liberation Sans, Arial, sans-serif",
            size_px: 16.0,
            weight: 700,
            style: FontStyle::Italic,
            letter_spacing: 0.5,
            word_spacing: 1.0,
        };
        let metrics = measure_text(request, "Revenue Q4");
        assert!(metrics.width > 0.0);
        assert!(metrics.actual_bounding_box_ascent > 0.0);
        assert!(metrics.actual_bounding_box_right > 0.0);
    }

    #[test]
    fn stays_close_to_chrome_for_embedded_font_metrics() {
        let baseline: ChromeBaseline =
            serde_json::from_str(include_str!("../tests/data/chrome_liberation_metrics.json"))
                .expect("baseline JSON should decode");

        for case in baseline.cases {
            let actual = measure_text(
                FontRequest {
                    families: case.families.as_str(),
                    size_px: case.size_px,
                    weight: case.weight,
                    style: case.style,
                    letter_spacing: case.letter_spacing,
                    word_spacing: case.word_spacing,
                },
                case.text.as_str(),
            );

            assert_close(actual.width, case.metrics.width, 0.75, &case.name, "width");
            assert_close(
                actual.actual_bounding_box_left,
                case.metrics.actual_bounding_box_left,
                1.5,
                &case.name,
                "actualBoundingBoxLeft",
            );
            assert_close(
                actual.actual_bounding_box_right,
                case.metrics.actual_bounding_box_right,
                1.5,
                &case.name,
                "actualBoundingBoxRight",
            );
            assert_close(
                actual.actual_bounding_box_ascent,
                case.metrics.actual_bounding_box_ascent,
                1.5,
                &case.name,
                "actualBoundingBoxAscent",
            );
            assert_close(
                actual.actual_bounding_box_descent,
                case.metrics.actual_bounding_box_descent,
                1.5,
                &case.name,
                "actualBoundingBoxDescent",
            );
            assert_close(
                actual.font_bounding_box_ascent,
                case.metrics.font_bounding_box_ascent,
                1.0,
                &case.name,
                "fontBoundingBoxAscent",
            );
            assert_close(
                actual.font_bounding_box_descent,
                case.metrics.font_bounding_box_descent,
                1.0,
                &case.name,
                "fontBoundingBoxDescent",
            );
        }
    }

    #[test]
    fn resolves_embedded_roboto_faces() {
        let regular = measure_text(FontRequest::new("Roboto, sans-serif", 16.0), "captcha");
        let bold = measure_text(
            FontRequest {
                families: "Roboto, sans-serif",
                size_px: 16.0,
                weight: 700,
                style: FontStyle::Normal,
                letter_spacing: 0.0,
                word_spacing: 0.0,
            },
            "captcha",
        );
        assert_eq!(regular.family, "Roboto");
        assert_eq!(bold.family, "Roboto");
        assert!(regular.width > 0.0);
        assert!(bold.width > 0.0);
        assert!((bold.width - regular.width).abs() > f32::EPSILON);
    }

    #[test]
    fn unresolved_explicit_family_uses_standard_fallback() {
        let metrics = measure_text(FontRequest::new("aafakefontaa", 32.0), "captcha");
        assert!(
            matches!(
                metrics.family.as_str(),
                "Times New Roman" | "Liberation Serif"
            ),
            "unexpected standard fallback family: {}",
            metrics.family
        );
    }

    fn assert_close(actual: f32, expected: f32, tolerance: f32, case: &str, field: &str) {
        let delta = (actual - expected).abs();
        assert!(
            delta <= tolerance,
            "{case} {field} drifted by {delta:.2}px (actual {actual:.2}, expected {expected:.2}, tolerance {tolerance:.2})"
        );
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ChromeBaseline {
        cases: Vec<ChromeCase>,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ChromeCase {
        name: String,
        families: String,
        size_px: f32,
        weight: u16,
        style: FontStyle,
        letter_spacing: f32,
        word_spacing: f32,
        text: String,
        metrics: ChromeMetrics,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ChromeMetrics {
        width: f32,
        actual_bounding_box_left: f32,
        actual_bounding_box_right: f32,
        actual_bounding_box_ascent: f32,
        actual_bounding_box_descent: f32,
        font_bounding_box_ascent: f32,
        font_bounding_box_descent: f32,
    }
}
