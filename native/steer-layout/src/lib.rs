use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use steer_css::{
    build_author_rules_index, collect_author_rules, generated_content_for_pseudo_with_index,
    marker_text_for_element_with_index, resolve_computed_style_with_index,
    resolve_length_expression, AuthorRulesIndex, ComputedStyle, CssMediaType,
    LengthResolutionContext, StyleParseOptions, StyleRule,
};
use steer_dom::{is_volatile_framework_id, DocumentArena, NodeId};
use steer_font::{normal_line_height, text_advance, FontRequest, FontStyle};

const DEFAULT_VIEWPORT_WIDTH: i32 = 1024;
const DEFAULT_VIEWPORT_HEIGHT: i32 = 768;
pub const CHROME_HEIGHT: i32 = 68;
const PAGE_PADDING: i32 = 24;
const NODE_LIMIT: usize = 5_000;

const SKIPPED_TAGS: &[&str] = &[
    "script", "style", "meta", "link", "noscript", "template", "title",
];

const INLINE_TAGS: &[&str] = &[
    "a", "abbr", "b", "code", "em", "i", "kbd", "label", "mark", "small", "span", "strong", "sub",
    "sup", "time",
];

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Size {
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewport {
    pub width: i32,
    pub height: i32,
    pub device_scale_factor: i32,
    pub scroll_x: i32,
    pub scroll_y: i32,
}

impl Default for Viewport {
    fn default() -> Self {
        Self {
            width: DEFAULT_VIEWPORT_WIDTH,
            height: DEFAULT_VIEWPORT_HEIGHT,
            device_scale_factor: 1,
            scroll_x: 0,
            scroll_y: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NodeKind {
    Chrome,
    Page,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutNode {
    pub id: u32,
    pub kind: NodeKind,
    pub selector: String,
    pub tag_name: String,
    pub text: String,
    pub rect: LayoutRect,
    /// DOM-side `NodeId.0` for laid-out page elements. `None` for chrome
    /// nodes that don't map to a DOM element. Post-layout passes
    /// (per-element scroll adjustment, paint stacking) use this to look
    /// up the originating element without re-querying by selector.
    #[serde(default)]
    pub dom_node_id: Option<u32>,
    /// Legacy mixed "depth + action priority" ordering used for chrome
    /// stacking and actionability sort. Not the CSS stacking level.
    pub z_index: i32,
    /// CSS-spec stacking level: explicit `z-index` value when the element
    /// is positioned (position != static) and z-index is not `auto`,
    /// otherwise 0. Hit-testing (`elementFromPoint`, coordinate clicks)
    /// orders candidates by this so a positioned overlay with z-index:5
    /// wins over a non-positioned ancestor.
    #[serde(default)]
    pub stacking_z_index: i32,
    /// True iff this element clips its descendants for paint and
    /// hit-test — `overflow:hidden|scroll|auto|clip` in any axis.
    /// Hit-test walks each candidate's DOM ancestors and skips the
    /// candidate when any clipping ancestor's rect doesn't contain the
    /// click point. Without this, a 600 px spacer inside a 200 px
    /// `overflow:auto` host would extend past its parent and shadow
    /// elements rendered below it on the page.
    #[serde(default)]
    pub clips_descendants: bool,
    /// True iff this node is `position:fixed` or lives inside a fixed
    /// subtree — i.e. it is anchored to the viewport and must NOT be
    /// translated by document/window scroll. The JS `getBoundingClientRect`
    /// uses this to skip the `scrollState` subtraction (window scroll is
    /// tracked JS-side, not in `element_scroll_offsets`, so the layout's
    /// own fixed handling can't reach it).
    #[serde(default)]
    pub viewport_anchored: bool,
    pub actionable: bool,
    pub visible: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSnapshot {
    pub nodes: Vec<LayoutNode>,
    pub viewport: Viewport,
    pub content_size: Size,
    pub chrome_height: i32,
    /// Compact geometry index for every laid-out DOM element, including
    /// structural wrappers that are intentionally omitted from `nodes`
    /// because they have no paint, text, or action semantics. DOM geometry
    /// APIs need the real box for those wrappers (responsive canvases commonly
    /// size themselves from an otherwise-unpainted parent), while observations
    /// and paint should keep using the much smaller `nodes` collection.
    ///
    /// This is an internal acceleration/correctness index rather than part of
    /// the serialized observation wire format.
    #[serde(skip, default)]
    element_boxes: Vec<Option<LayoutRect>>,
}

impl LayoutSnapshot {
    /// Return the used border box for a DOM element in O(1).
    pub fn element_rect(&self, node: NodeId) -> Option<LayoutRect> {
        self.element_boxes.get(node.0 as usize).copied().flatten()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayoutOptions {
    pub viewport_width: i32,
    pub viewport_height: i32,
    pub device_scale_factor: i32,
    pub scroll_x: i32,
    pub scroll_y: i32,
    pub include_chrome: bool,
    pub max_nodes: usize,
    /// Per-element scroll offsets (scrollLeft, scrollTop) for any element
    /// that the JS runtime has scrolled. Layout produces "natural"
    /// rectangles first; a post-processing pass walks each laid-out
    /// node's DOM ancestor chain and subtracts the cumulative scroll
    /// of every scrollable ancestor, so getBoundingClientRect and
    /// elementFromPoint see viewport-relative positions even for
    /// descendants of `overflow:auto` containers. Map empty by default.
    pub element_scroll_offsets: BTreeMap<NodeId, (i32, i32)>,
}

impl Default for LayoutOptions {
    fn default() -> Self {
        Self {
            viewport_width: DEFAULT_VIEWPORT_WIDTH,
            viewport_height: DEFAULT_VIEWPORT_HEIGHT,
            device_scale_factor: 1,
            scroll_x: 0,
            scroll_y: 0,
            include_chrome: true,
            max_nodes: NODE_LIMIT,
            element_scroll_offsets: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Edges {
    top: i32,
    right: i32,
    bottom: i32,
    left: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct LayoutResult {
    height: i32,
    width: i32,
    content_height: i32,
    first_margin_top: Option<i32>,
    last_margin_bottom: Option<i32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ContainingBlock {
    element: Option<NodeId>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ScrollContainer {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FloatSide {
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ActiveFloat {
    side: FloatSide,
    x: i32,
    y: i32,
    width: i32,
    bottom: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FloatBand {
    x: i32,
    available_width: i32,
    max_bottom: i32,
}

#[derive(Debug, Clone)]
struct TableColumn {
    min: i32,
    max: i32,
    specified: Option<i32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TableSectionKind {
    Header,
    Body,
    Footer,
    Implicit,
}

#[derive(Debug, Clone)]
struct TableSection {
    element: Option<NodeId>,
    kind: TableSectionKind,
    row_indexes: Vec<usize>,
}

#[derive(Debug, Clone)]
struct TableRow {
    element: Option<NodeId>,
    local_index: usize,
    row_index: usize,
    cell_indexes: Vec<usize>,
    y: i32,
    height: i32,
}

#[derive(Debug, Clone)]
struct TableCell {
    element: NodeId,
    style: ComputedStyle,
    row_index: usize,
    col_index: usize,
    col_span: usize,
    row_span: usize,
    min_width: i32,
    max_width: i32,
    specified_width: Option<i32>,
    measured_height: i32,
    measured_content_height: i32,
}

/// Per-document caches that survive between layout snapshots. Built
/// once when DOM/author rules change, then reused for every subsequent
/// `create_layout_snapshot_with_cache` call until the engine clears
/// it. The cascade cache is the dominant per-element cost on
/// real pages (~100 µs/element × thousands of elements per layout); a
/// scroll change that didn't touch the DOM should not pay it twice.
#[derive(Default)]
pub struct LayoutCache {
    /// Cascaded `ComputedStyle` per `NodeId`. The values are
    /// `Arc`-backed so a cache hit is a refcount bump, not a deep
    /// `BTreeMap<String, String>` clone.
    styles: HashMap<NodeId, ComputedStyle>,
}

impl LayoutCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// Drop every cached style. Called by `EngineSession` whenever
    /// any input that feeds the cascade (DOM, author rules,
    /// viewport-influenced parse options) changes.
    pub fn clear(&mut self) {
        self.styles.clear();
    }

    /// Clear styles at a full-document replacement and release a pathological
    /// prior page's oversized hash table when the next page is much smaller.
    ///
    /// Ordinary DOM mutations use [`Self::clear`] and retain capacity to avoid
    /// allocator churn. Navigations use this stronger reset: capacity is kept
    /// for similarly sized pages, but a table above 16K slots and more than
    /// four times the new arena's node count is shrunk once. Node count is a
    /// conservative upper bound for element count, so retained capacity never
    /// undershoots a same-sized replacement document.
    pub fn reset_for_document(&mut self, next_node_count: usize) {
        self.styles.clear();
        if std::env::var_os("STEER_DISABLE_LAYOUT_CACHE_SHRINK").is_some() {
            return;
        }
        const RETAINED_CAPACITY_FLOOR: usize = 16 * 1024;
        const MAX_DOCUMENT_SIZE_SKEW: usize = 4;
        let reusable_capacity_ceiling = next_node_count
            .saturating_mul(MAX_DOCUMENT_SIZE_SKEW)
            .max(RETAINED_CAPACITY_FLOOR);
        if self.styles.capacity() > reusable_capacity_ceiling {
            self.styles.shrink_to(next_node_count);
        }
    }

    /// Remove one element's cascaded style while preserving unrelated entries.
    /// Hosts use this for mutations whose cascade impact is known to be
    /// subtree-local (for example an inline-style write when no author selector
    /// references the `style` attribute).
    pub fn remove(&mut self, element: NodeId) {
        self.styles.remove(&element);
    }

    /// Resolve one element through the same cascade memo used by layout.
    /// Browser hosts that expose `getComputedStyle` can therefore share one
    /// per-document cache with geometry instead of retaining a second dense
    /// style array for every resolved node.
    pub fn computed_style(
        &mut self,
        document: &DocumentArena,
        element: NodeId,
        author_rules: &[StyleRule],
        author_rules_index: &AuthorRulesIndex,
        options: StyleParseOptions,
    ) -> ComputedStyle {
        resolve_computed_style_with_index(
            document,
            element,
            author_rules,
            author_rules_index,
            &mut self.styles,
            options,
        )
    }
}

struct LayoutContext<'a> {
    document: &'a DocumentArena,
    author_rules: &'a [StyleRule],
    /// Buckets author_rules by their rightmost compound's most
    /// selective key (id/class/tag/universal). Without it,
    /// `computed_style_for` would iterate every rule for every
    /// element — quadratic on real pages (Wikipedia: 27 k nodes ×
    /// 265 rules = 7 M selector-match attempts, ~25 s wallclock).
    /// Borrowed from the caller so it is built once per *session*
    /// (kept across layout passes and shared with the JS
    /// `getComputedStyle` cascade) rather than rebuilt on every
    /// layout — the build is O(rules) and was the dominant cost of
    /// the first `getComputedStyle` on rule-heavy pages.
    author_rules_index: &'a AuthorRulesIndex,
    viewport: Viewport,
    chrome_height: i32,
    nodes: Vec<LayoutNode>,
    /// Dense NodeId-indexed geometry plus post-order insertion order. Keeping
    /// this separate from `nodes` lets us retain exact boxes for anonymous
    /// structural wrappers without paying for selector/text strings or
    /// exposing those wrappers in semantic observations.
    element_boxes: Vec<Option<LayoutRect>>,
    element_box_order: Vec<NodeId>,
    styles: &'a mut HashMap<NodeId, ComputedStyle>,
    containing_blocks: Vec<ContainingBlock>,
    scroll_containers: Vec<ScrollContainer>,
    /// Definite content height of the containing block for the element
    /// currently being laid out, or `None` when that height is
    /// indefinite (auto). Percentage `height`/`min-height`/`max-height`
    /// resolve against this; an indefinite containing block makes them
    /// compute to `auto` per CSS 2.1 §10.5 — without this, `height:100%`
    /// stretched every element to the viewport (Wikipedia's logo and
    /// dropdown checkboxes became 720 px tall, inflating the header to
    /// 822 px and shoving the article off-screen). The initial
    /// containing block (viewport) is definite, so the root starts as
    /// `Some(viewport.height)`.
    cb_height: Option<i32>,
    /// Definite main-axis size assigned to the next flex item by
    /// `layout_flex_children`, consumed once at the top of
    /// `layout_element_inner`. A flex item's used main size is the output
    /// of the flex resolution algorithm — it is definite regardless of
    /// the item's `display` or intrinsic size. Without this, inline-level
    /// and replaced flex items (`<input>`, `<textarea>`, `<img>`,
    /// `inline-block` boxes) ignored their flex-assigned width and
    /// collapsed to `intrinsic.min(available)` — e.g. a full-width search
    /// `<textarea>` (`width:100%`, the sole flex item) rendered 0 px wide.
    /// Taken (not borrowed) at entry so descendants never inherit it.
    flex_item_main_size: Option<i32>,
    root_font_size: i32,
    next_node_id: u32,
    max_nodes: usize,
    /// DOM ids of elements with `position: fixed`. A fixed element is
    /// anchored to the viewport (initial containing block), so neither
    /// document/window scroll nor any ancestor scroll-container offset
    /// moves it. `apply_element_scroll_offsets` consults this set to keep
    /// fixed elements (and their in-flow descendants) scroll-invariant —
    /// otherwise sticky headers, cookie banners, and floating action
    /// buttons would scroll off-screen in `getBoundingClientRect` /
    /// hit-testing once the page is scrolled.
    fixed_dom_ids: HashSet<NodeId>,
    max_x: i32,
    max_y: i32,
    /// Aggregate timers for layout perf profiling
    /// (printed via STEER_NATIVE_TRACE_LAYOUT). Counters are cheap
    /// (~ns) so they're always on; the eprintln only fires under
    /// the trace flag. `Cell` lets `&LayoutContext` callers (like
    /// `box_metrics`) update counters without forcing every helper
    /// to take `&mut LayoutContext`.
    /// Memoizes intrinsic width/height per (node, sizing input) for the
    /// duration of one layout pass. Intrinsic sizing recurses into a
    /// node's descendants, and the same descendant is otherwise
    /// re-measured once per ancestor that asks for its preferred size —
    /// O(n·depth) and the dominant cost on content-rich pages once the
    /// real stylesheet turns many wrappers into shrink-to-fit
    /// (inline-block / flex / table) boxes. The result is deterministic
    /// given the inputs (style and DOM are immutable during layout), so
    /// caching is exact, not heuristic.
    intrinsic_width_cache: HashMap<(NodeId, i32), i32>,
    intrinsic_height_cache: HashMap<(NodeId, i32, bool), i32>,
    /// Memoizes an element's painted text including `::marker` /
    /// `::before` / `::after` generated content. Each lookup otherwise
    /// re-resolves up to three pseudo-element styles (a full cascade +
    /// ComputedStyle build each), and the layout pass asks for an
    /// element's display text from several places (intrinsic width,
    /// intrinsic height, paint-node creation, visibility test) — so the
    /// pseudo cascade ran ~5× per element. The text is a pure function
    /// of the (immutable) DOM + computed style during a layout pass.
    display_text_cache: HashMap<NodeId, String>,
    style_cascade_us: u64,
    style_cascade_count: u64,
    style_cache_hits: u64,
    box_metrics_us: std::cell::Cell<u64>,
    box_metrics_count: std::cell::Cell<u64>,
    resolve_length_us: std::cell::Cell<u64>,
    resolve_length_count: std::cell::Cell<u64>,
    text_layout_us: std::cell::Cell<u64>,
    text_layout_count: std::cell::Cell<u64>,
    intrinsic_width_us: std::cell::Cell<u64>,
    intrinsic_width_count: std::cell::Cell<u64>,
    intrinsic_height_us: std::cell::Cell<u64>,
    intrinsic_height_count: std::cell::Cell<u64>,
    flow_children_us: std::cell::Cell<u64>,
    flow_children_count: std::cell::Cell<u64>,
    layout_element_count: u64,
    layout_element_self_us: u64,
    layout_children_us: u64,
    layout_children_count: u64,
}

impl<'a> LayoutContext<'a> {
    fn new(
        document: &'a DocumentArena,
        options: LayoutOptions,
        author_rules: &'a [StyleRule],
        author_rules_index: &'a AuthorRulesIndex,
        styles: &'a mut HashMap<NodeId, ComputedStyle>,
    ) -> Self {
        let viewport = Viewport {
            width: options.viewport_width.max(1),
            height: options.viewport_height.max(1),
            device_scale_factor: options.device_scale_factor.max(1),
            scroll_x: options.scroll_x.max(0),
            scroll_y: options.scroll_y.max(0),
        };
        let chrome_height = if options.include_chrome {
            CHROME_HEIGHT
        } else {
            0
        };

        Self {
            document,
            author_rules,
            author_rules_index,
            viewport,
            chrome_height,
            nodes: Vec::new(),
            element_boxes: vec![None; document.len()],
            element_box_order: Vec::new(),
            styles,
            containing_blocks: Vec::new(),
            scroll_containers: Vec::new(),
            cb_height: Some(viewport.height),
            flex_item_main_size: None,
            root_font_size: 16,
            next_node_id: 1,
            max_nodes: options.max_nodes.max(1),
            fixed_dom_ids: HashSet::new(),
            max_x: viewport.width,
            max_y: chrome_height,
            intrinsic_width_cache: HashMap::new(),
            intrinsic_height_cache: HashMap::new(),
            display_text_cache: HashMap::new(),
            style_cascade_us: 0,
            style_cascade_count: 0,
            style_cache_hits: 0,
            box_metrics_us: std::cell::Cell::new(0),
            box_metrics_count: std::cell::Cell::new(0),
            resolve_length_us: std::cell::Cell::new(0),
            resolve_length_count: std::cell::Cell::new(0),
            text_layout_us: std::cell::Cell::new(0),
            text_layout_count: std::cell::Cell::new(0),
            intrinsic_width_us: std::cell::Cell::new(0),
            intrinsic_width_count: std::cell::Cell::new(0),
            intrinsic_height_us: std::cell::Cell::new(0),
            intrinsic_height_count: std::cell::Cell::new(0),
            flow_children_us: std::cell::Cell::new(0),
            flow_children_count: std::cell::Cell::new(0),
            layout_element_count: 0,
            layout_element_self_us: 0,
            layout_children_us: 0,
            layout_children_count: 0,
        }
    }

    fn computed_style_for(&mut self, node: NodeId) -> ComputedStyle {
        if let Some(style) = self.styles.get(&node) {
            self.style_cache_hits += 1;
            return style.clone();
        }
        let started = std::time::Instant::now();
        let options = self.style_parse_options();
        let style = resolve_computed_style_with_index(
            self.document,
            node,
            self.author_rules,
            self.author_rules_index,
            self.styles,
            options,
        );
        self.style_cascade_us += started.elapsed().as_micros() as u64;
        self.style_cascade_count += 1;
        self.styles.insert(node, style.clone());
        style
    }

    fn next_id(&mut self) -> u32 {
        let id = self.next_node_id;
        self.next_node_id += 1;
        id
    }

    fn style_parse_options(&self) -> StyleParseOptions {
        StyleParseOptions {
            viewport_width: self.viewport.width as f32,
            viewport_height: self.viewport.height as f32,
            container_width: Some(self.viewport.width as f32),
            container_height: Some(self.viewport.height as f32),
            root_font_size: self.root_font_size.max(1) as f32,
            media_type: CssMediaType::Screen,
            ..StyleParseOptions::default()
        }
    }
}

pub fn create_layout_snapshot(
    document: &DocumentArena,
    url: &str,
    options: LayoutOptions,
) -> LayoutSnapshot {
    let author_rules = collect_author_rules(
        document,
        StyleParseOptions {
            viewport_width: options.viewport_width.max(1) as f32,
            viewport_height: options.viewport_height.max(1) as f32,
            ..StyleParseOptions::default()
        },
    );
    create_layout_snapshot_with_rules(document, url, options, &author_rules)
}

pub fn create_layout_snapshot_with_rules(
    document: &DocumentArena,
    url: &str,
    options: LayoutOptions,
    author_rules: &[StyleRule],
) -> LayoutSnapshot {
    let index = build_author_rules_index(author_rules);
    create_layout_snapshot_with_rules_and_index(document, url, options, author_rules, &index)
}

/// Like `create_layout_snapshot_with_rules` but reuses a caller-built
/// [`AuthorRulesIndex`]. Building the index is O(rules) and was the
/// dominant cost of the first `getComputedStyle` on rule-heavy pages
/// (~1 s on Wikipedia); a session that lays out repeatedly and also
/// answers `getComputedStyle` should build the index once and pass it
/// here every pass instead of rebuilding it inside each layout.
pub fn create_layout_snapshot_with_rules_and_index(
    document: &DocumentArena,
    url: &str,
    options: LayoutOptions,
    author_rules: &[StyleRule],
    author_rules_index: &AuthorRulesIndex,
) -> LayoutSnapshot {
    let mut cache = LayoutCache::new();
    create_layout_snapshot_with_cache_and_index(
        document,
        url,
        options,
        author_rules,
        author_rules_index,
        &mut cache,
    )
}

/// Like `create_layout_snapshot_with_rules` but reuses an external
/// `LayoutCache`. Engine sessions hold one cache across consecutive
/// layout calls so a scroll change (which doesn't touch the DOM or
/// author rules) doesn't pay for the full cascade twice. The cache
/// must be cleared by the caller whenever DOM, author rules, or
/// viewport-influenced parse options change.
pub fn create_layout_snapshot_with_cache(
    document: &DocumentArena,
    url: &str,
    options: LayoutOptions,
    author_rules: &[StyleRule],
    cache: &mut LayoutCache,
) -> LayoutSnapshot {
    let index = build_author_rules_index(author_rules);
    create_layout_snapshot_with_cache_and_index(document, url, options, author_rules, &index, cache)
}

/// Core layout entry point taking both a reusable `LayoutCache` (cascade
/// memo) and a prebuilt [`AuthorRulesIndex`]. All other entry points
/// funnel here; they differ only in whether they build the cache and/or
/// index for the caller.
pub fn create_layout_snapshot_with_cache_and_index(
    document: &DocumentArena,
    url: &str,
    mut options: LayoutOptions,
    author_rules: &[StyleRule],
    author_rules_index: &AuthorRulesIndex,
    cache: &mut LayoutCache,
) -> LayoutSnapshot {
    let trace = std::env::var_os("STEER_NATIVE_TRACE_LAYOUT").is_some();
    let t_total = if trace {
        Some(std::time::Instant::now())
    } else {
        None
    };
    // `LayoutContext` only needs the scalar options. Move the owned offset map
    // out for the post-layout geometry pass instead of deep-cloning every
    // scrolled element and then dropping the original with `options`.
    let element_scroll_offsets = std::mem::take(&mut options.element_scroll_offsets);
    let include_chrome = options.include_chrome;
    let t_ctx = if trace {
        Some(std::time::Instant::now())
    } else {
        None
    };
    let mut ctx = LayoutContext::new(
        document,
        options,
        author_rules,
        author_rules_index,
        &mut cache.styles,
    );
    if let Some(t) = t_ctx {
        eprintln!("[layout] ctx-new ms={}", t.elapsed().as_millis());
    }
    let t_root = if trace {
        Some(std::time::Instant::now())
    } else {
        None
    };
    ctx.root_font_size = resolve_root_font_size(&mut ctx);
    if let Some(t) = t_root {
        eprintln!("[layout] root-font-size ms={}", t.elapsed().as_millis());
    }
    ctx.scroll_containers.push(ScrollContainer {
        x: 0,
        y: ctx.chrome_height,
        width: ctx.viewport.width,
        height: (ctx.viewport.height - ctx.chrome_height).max(0),
    });

    if include_chrome {
        add_chrome_nodes(&mut ctx, url);
    }

    let t_walk = if trace {
        Some(std::time::Instant::now())
    } else {
        None
    };
    if let Some(body) = document.body().or_else(|| document.document_element()) {
        let body_style = ctx.computed_style_for(body);
        let font_size = font_size_of(&body_style, ctx.root_font_size);
        let body_margin = box_metrics(
            &ctx,
            &body_style,
            ctx.viewport.width,
            ctx.viewport.height,
            font_size,
            ctx.root_font_size,
            "margin",
        );
        // Resolve the body's own `width` (vw / % / px). Browsers honour an
        // explicit body width and the surrounding `margin: auto` then
        // centers the box. Pre-fix the body was unconditionally forced to
        // the full viewport width, so `width:60vw; margin:15vh auto` was
        // neither constrained nor centered (content pinned to x=0).
        let available = (ctx.viewport.width - body_margin.left - body_margin.right).max(1);
        let body_width = resolve_length(
            body_style.get("width"),
            ctx.viewport.width,
            ctx.viewport.height,
            font_size,
            ctx.root_font_size,
            ctx.root_font_size,
            length_policy("width", true),
        )
        .map(|w| w.clamp(1, available))
        .unwrap_or(available);
        let centered =
            auto_margin_offsets(&body_style, ctx.viewport.width, body_width, body_margin);
        let body_x = centered.left - ctx.viewport.scroll_x;
        let body_y = ctx.chrome_height + body_margin.top - ctx.viewport.scroll_y;
        let body_nodes_start = ctx.nodes.len();
        // Definite content height for the body's children to resolve their
        // `height:%` against. The body's containing block is the initial
        // containing block (the viewport), which is definite — so a body
        // with `height:100%`/`height:Npx` makes its children's percentage
        // heights definite, while the common `height:auto` body leaves them
        // indefinite (→ `auto`). Without this, `ctx.cb_height` stayed at the
        // initial `Some(viewport.height)` and every `height:100%` child
        // inflated to the full viewport.
        ctx.cb_height = resolve_block_size(
            body_style.get("height"),
            Some(ctx.viewport.height),
            ctx.viewport.height,
            font_size,
            ctx.root_font_size,
            ctx.root_font_size,
            length_policy("height", true),
        );
        let body_layout = layout_children(&mut ctx, body, body_x, body_y, body_width, 1, None);
        // Give the body its own layout box so `getBoundingClientRect(body)`,
        // `body.clientWidth`/`offsetWidth`, and `getComputedStyle(body).width`
        // report the real body box (e.g. `width:60vw` centered) rather than
        // falling back to the viewport. Pre-fix the body produced no layout
        // node, so any responsive script / chart that sizes off the body
        // element saw the full viewport width even when the body was
        // constrained. Inserted BEFORE its children so it paints behind them;
        // its background already matches the propagated canvas background, so
        // this adds a correct hit/measure box without changing what's drawn.
        let body_height = body_layout.height.max(0);
        if body_width > 0 && body_height > 0 {
            let body_rect = LayoutRect {
                x: body_x,
                y: body_y,
                width: body_width,
                height: body_height,
            };
            record_element_box(&mut ctx, body, body_rect);
            let body_node = make_node(&mut ctx, body, body_rect, 1, &body_style, "body");
            ctx.nodes.insert(body_nodes_start, body_node);
        }
    }
    if let Some(t) = t_walk {
        eprintln!(
            "[layout] body-walk ms={} nodes={} elems={} cascade-ms={} cascade-count={} box-ms={} box-count={} text-ms={} text-count={} resolve-len-ms={} resolve-len-count={} intrinsic-w-ms={} intrinsic-w-count={} intrinsic-h-ms={} intrinsic-h-count={} flow-children-ms={} flow-children-count={}",
            t.elapsed().as_millis(),
            ctx.nodes.len(),
            ctx.layout_element_count,
            ctx.style_cascade_us / 1000,
            ctx.style_cascade_count,
            ctx.box_metrics_us.get() / 1000,
            ctx.box_metrics_count.get(),
            ctx.text_layout_us.get() / 1000,
            ctx.text_layout_count.get(),
            ctx.resolve_length_us.get() / 1000,
            ctx.resolve_length_count.get(),
            ctx.intrinsic_width_us.get() / 1000,
            ctx.intrinsic_width_count.get(),
            ctx.intrinsic_height_us.get() / 1000,
            ctx.intrinsic_height_count.get(),
            ctx.flow_children_us.get() / 1000,
            ctx.flow_children_count.get(),
        );
    }

    let mut nodes = ctx.nodes;
    let mut element_boxes = ctx.element_boxes;
    if !element_scroll_offsets.is_empty() {
        apply_element_scroll_offsets(
            &mut nodes,
            document,
            &element_scroll_offsets,
            &ctx.fixed_dom_ids,
        );
        apply_element_box_scroll_offsets(
            &mut element_boxes,
            document,
            &element_scroll_offsets,
            &ctx.fixed_dom_ids,
        );
    }
    // Flag every node that is `position:fixed` or sits inside a fixed
    // subtree. Window/document scroll is applied JS-side (it never enters
    // `element_scroll_offsets`), so JS `getBoundingClientRect` consults this
    // flag to skip the scroll subtraction for viewport-anchored elements.
    if !ctx.fixed_dom_ids.is_empty() {
        let mut anchored_cache: HashMap<NodeId, bool> = HashMap::new();
        for node in nodes.iter_mut() {
            if let Some(dom_id) = node.dom_node_id {
                node.viewport_anchored = node_is_viewport_anchored(
                    document,
                    NodeId(dom_id),
                    &ctx.fixed_dom_ids,
                    &mut anchored_cache,
                );
            }
        }
    }

    if let Some(t) = t_total {
        eprintln!("[layout] total ms={}", t.elapsed().as_millis());
    }

    LayoutSnapshot {
        nodes,
        viewport: ctx.viewport,
        content_size: Size {
            width: ctx.viewport.width.max(ctx.max_x + ctx.viewport.scroll_x),
            height: ctx
                .viewport
                .height
                .max(ctx.max_y + ctx.viewport.scroll_y + PAGE_PADDING),
        },
        chrome_height: ctx.chrome_height,
        element_boxes,
    }
}

/// Apply per-element scroll offsets to laid-out nodes after the natural
/// layout pass. The natural layout treats every element as if its
/// scrollLeft/scrollTop were 0; this pass walks each laid-out node's
/// DOM ancestor chain and subtracts the cumulative scroll of every
/// scrollable ancestor so the resulting rect is what `getBoundingClientRect`
/// is expected to return — viewport-relative including the contribution
/// of every nested scroll container, not just the root document scroll.
fn apply_element_scroll_offsets(
    nodes: &mut [LayoutNode],
    document: &DocumentArena,
    offsets: &BTreeMap<NodeId, (i32, i32)>,
    fixed_dom_ids: &HashSet<NodeId>,
) {
    // Cache cumulative scroll per DOM node so a deeply nested subtree of
    // 100+ children doesn't repeatedly walk the same ancestor chain.
    let mut cache: HashMap<NodeId, (i32, i32)> = HashMap::with_capacity(nodes.len());
    for node in nodes.iter_mut() {
        let Some(dom_id) = node.dom_node_id else {
            continue;
        };
        let dom_node = NodeId(dom_id);
        let (dx, dy) =
            cumulative_ancestor_scroll(document, dom_node, offsets, fixed_dom_ids, &mut cache);
        if dx != 0 || dy != 0 {
            node.rect.x -= dx;
            node.rect.y -= dy;
        }
    }
}

fn apply_element_box_scroll_offsets(
    boxes: &mut [Option<LayoutRect>],
    document: &DocumentArena,
    offsets: &BTreeMap<NodeId, (i32, i32)>,
    fixed_dom_ids: &HashSet<NodeId>,
) {
    let mut cache: HashMap<NodeId, (i32, i32)> = HashMap::with_capacity(boxes.len());
    for (index, slot) in boxes.iter_mut().enumerate() {
        let Some(rect) = slot.as_mut() else {
            continue;
        };
        let node = NodeId(index as u32);
        let (dx, dy) =
            cumulative_ancestor_scroll(document, node, offsets, fixed_dom_ids, &mut cache);
        if dx != 0 || dy != 0 {
            rect.x -= dx;
            rect.y -= dy;
        }
    }
}

/// Cumulative scroll applied to `node` by its scroll-container ancestors.
///
/// A `position: fixed` element is anchored to the viewport, so it ignores
/// every ancestor scroll — including the document/window scroll. The fixed
/// boundary also decouples its in-flow descendants from scrollers *above*
/// the fixed element (those scrollers don't move the fixed subtree), while
/// still honoring scroll containers *between* the descendant and the fixed
/// ancestor. We therefore stop walking the moment we cross a fixed element.
fn cumulative_ancestor_scroll(
    document: &DocumentArena,
    node: NodeId,
    offsets: &BTreeMap<NodeId, (i32, i32)>,
    fixed_dom_ids: &HashSet<NodeId>,
    cache: &mut HashMap<NodeId, (i32, i32)>,
) -> (i32, i32) {
    if let Some(value) = cache.get(&node) {
        return *value;
    }
    // The node itself is fixed → no ancestor scroll moves it.
    if fixed_dom_ids.contains(&node) {
        cache.insert(node, (0, 0));
        return (0, 0);
    }
    let mut total_x = 0;
    let mut total_y = 0;
    let mut current = document.parent(node);
    while let Some(ancestor) = current {
        if let Some(value) = cache.get(&ancestor) {
            total_x += value.0;
            total_y += value.1;
            break;
        }
        if let Some((sx, sy)) = offsets.get(&ancestor) {
            total_x += *sx;
            total_y += *sy;
        }
        // A fixed ancestor anchors this subtree to the viewport: scrollers
        // at or above it (its own offset was already added if it scrolls
        // its children) must not translate us further.
        if fixed_dom_ids.contains(&ancestor) {
            break;
        }
        current = document.parent(ancestor);
    }
    cache.insert(node, (total_x, total_y));
    (total_x, total_y)
}

/// True iff `node` is `position:fixed` or any ancestor is — i.e. it is
/// anchored to the viewport. Memoized over the DOM ancestor chain so a
/// deep subtree of a fixed container resolves in amortized O(1).
fn node_is_viewport_anchored(
    document: &DocumentArena,
    node: NodeId,
    fixed_dom_ids: &HashSet<NodeId>,
    cache: &mut HashMap<NodeId, bool>,
) -> bool {
    if let Some(value) = cache.get(&node) {
        return *value;
    }
    let result = if fixed_dom_ids.contains(&node) {
        true
    } else {
        match document.parent(node) {
            Some(parent) => node_is_viewport_anchored(document, parent, fixed_dom_ids, cache),
            None => false,
        }
    };
    cache.insert(node, result);
    result
}

fn add_chrome_nodes(ctx: &mut LayoutContext<'_>, url: &str) {
    let toolbar_id = ctx.next_id();
    ctx.nodes.push(LayoutNode {
        id: toolbar_id,
        kind: NodeKind::Chrome,
        selector: "chrome.toolbar".to_string(),
        tag_name: "browser-toolbar".to_string(),
        text: String::new(),
        rect: LayoutRect {
            x: 0,
            y: 0,
            width: ctx.viewport.width,
            height: ctx.chrome_height,
        },
        z_index: 10_000,
        stacking_z_index: 10_000,
        clips_descendants: false,
        viewport_anchored: false,
        dom_node_id: None,
        actionable: false,
        visible: true,
    });

    for (selector, text, x) in [
        ("chrome.back", "<", 14),
        ("chrome.forward", ">", 50),
        ("chrome.reload", "R", 86),
    ] {
        let id = ctx.next_id();
        ctx.nodes.push(LayoutNode {
            id,
            kind: NodeKind::Chrome,
            selector: selector.to_string(),
            tag_name: "browser-button".to_string(),
            text: text.to_string(),
            rect: LayoutRect {
                x,
                y: 18,
                width: 28,
                height: 28,
            },
            z_index: 10_001,
            stacking_z_index: 10_001,
            clips_descendants: false,
            viewport_anchored: false,
            dom_node_id: None,
            actionable: true,
            visible: true,
        });
    }

    let id = ctx.next_id();
    ctx.nodes.push(LayoutNode {
        id,
        kind: NodeKind::Chrome,
        selector: "chrome.address".to_string(),
        tag_name: "address-bar".to_string(),
        text: url.to_string(),
        rect: LayoutRect {
            x: 128,
            y: 14,
            width: (ctx.viewport.width - 152).max(280),
            height: 36,
        },
        z_index: 10_001,
        stacking_z_index: 10_001,
        clips_descendants: false,
        viewport_anchored: false,
        dom_node_id: None,
        actionable: true,
        visible: true,
    });
}

fn resolve_root_font_size(ctx: &mut LayoutContext<'_>) -> i32 {
    let root = ctx
        .document
        .document_element()
        .or_else(|| ctx.document.body());
    match root {
        Some(node) => {
            let style = ctx.computed_style_for(node);
            resolve_length(
                style.get("font-size"),
                ctx.viewport.width,
                ctx.viewport.height,
                16,
                16,
                16,
                length_policy("font-size", false),
            )
            .unwrap_or(16)
        }
        None => 16,
    }
}

fn parent_font_size_for(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    _container_width: i32,
) -> i32 {
    ctx.document
        .parent(element)
        .filter(|parent| ctx.document.node(*parent).is_element())
        .map(|parent| {
            let style = ctx.computed_style_for(parent);
            font_size_of(&style, ctx.root_font_size)
        })
        .unwrap_or(ctx.root_font_size)
}

fn layout_children(
    ctx: &mut LayoutContext<'_>,
    parent: NodeId,
    x: i32,
    y: i32,
    width: i32,
    depth: i32,
    precomputed_children: Option<Vec<NodeId>>,
) -> LayoutResult {
    let started = std::time::Instant::now();
    ctx.layout_children_count += 1;
    let result = layout_children_inner(ctx, parent, x, y, width, depth, precomputed_children);
    ctx.layout_children_us += started.elapsed().as_micros() as u64;
    result
}

fn layout_children_inner(
    ctx: &mut LayoutContext<'_>,
    parent: NodeId,
    x: i32,
    y: i32,
    width: i32,
    depth: i32,
    precomputed_children: Option<Vec<NodeId>>,
) -> LayoutResult {
    let mut cursor_y = y;
    let mut line_x = x;
    let mut line_y = y;
    let mut line_height = 0;
    let mut in_inline_flow = false;
    let mut previous_block_margin_bottom: Option<i32> = None;
    let mut max_width = width.max(0);
    let mut content_height = 0;
    let mut first_margin_top = None;
    let mut last_margin_bottom = None;
    let mut max_float_bottom = y;
    let mut saw_non_collapsible_lead = !own_text(ctx.document, parent).is_empty();
    let mut active_floats = Vec::new();
    let children = precomputed_children.unwrap_or_else(|| flow_children(ctx, parent));

    if children.is_empty() {
        return empty_layout();
    }

    let flush_inline_flow = |cursor_y: &mut i32,
                             line_y: &mut i32,
                             line_height: &mut i32,
                             line_x: &mut i32,
                             in_inline_flow: &mut bool,
                             previous_block_margin_bottom: &mut Option<i32>,
                             last_margin_bottom: &mut Option<i32>,
                             saw_non_collapsible_lead: &mut bool,
                             content_height: &mut i32| {
        if !*in_inline_flow {
            return;
        }
        *cursor_y = (*cursor_y).max(*line_y + *line_height);
        *content_height = (*content_height).max(*cursor_y - y);
        *line_x = x;
        *line_y = *cursor_y;
        *line_height = 0;
        *in_inline_flow = false;
        *previous_block_margin_bottom = None;
        *last_margin_bottom = None;
        *saw_non_collapsible_lead = true;
    };

    for child in children {
        if ctx.nodes.len() >= ctx.max_nodes {
            break;
        }

        let Some(tag) = ctx.document.tag_name(child).map(str::to_string) else {
            continue;
        };
        if SKIPPED_TAGS.contains(&tag.as_str()) {
            continue;
        }
        let style = ctx.computed_style_for(child);
        let display = display_value(&style, &tag);
        let position = style.get("position").unwrap_or("static");
        let out_of_flow = display != "none" && matches!(position, "absolute" | "fixed");
        let float_side = float_side_of(&style, position);
        let floated = float_side.is_some() && display != "none";
        let inline_flow = is_inline_flow_display(&display) && !out_of_flow;

        if inline_flow && !floated {
            last_margin_bottom = None;
            saw_non_collapsible_lead = true;
            loop {
                prune_floats(&mut active_floats, line_y);
                let band = float_band_at(x, width, &active_floats, line_y);
                if !in_inline_flow {
                    line_x = band.x;
                    line_y = line_y.max(cursor_y);
                    in_inline_flow = true;
                }
                if line_x < band.x || line_x > band.x + band.available_width {
                    line_x = band.x;
                }
                let remaining_width = (band.available_width - (line_x - band.x).max(0)).max(0);
                if remaining_width <= 0 && band.max_bottom > line_y {
                    line_y = (line_y + line_height).max(band.max_bottom);
                    line_x = x;
                    line_height = 0;
                    in_inline_flow = false;
                    continue;
                }

                let start_nodes = ctx.nodes.len();
                let start_boxes = ctx.element_box_order.len();
                let start_max_x = ctx.max_x;
                let start_max_y = ctx.max_y;
                let result = layout_element(
                    ctx,
                    child,
                    line_x,
                    line_y,
                    remaining_width.max(band.available_width),
                    depth,
                );
                let line_right = band.x + band.available_width;
                if line_x + result.width > line_right
                    && (line_height > 0 || band.max_bottom > line_y)
                {
                    ctx.nodes.truncate(start_nodes);
                    truncate_element_boxes(ctx, start_boxes);
                    ctx.max_x = start_max_x;
                    ctx.max_y = start_max_y;
                    line_y = (line_y + line_height).max(band.max_bottom);
                    line_x = x;
                    line_height = 0;
                    in_inline_flow = false;
                    continue;
                }

                line_x += result.width;
                line_height = line_height.max(result.height);
                max_width = max_width.max(line_x - x);
                content_height = content_height
                    .max(line_y - y + line_height)
                    .max(max_float_bottom - y);
                cursor_y = cursor_y.max(line_y + line_height);
                previous_block_margin_bottom = None;
                break;
            }
            continue;
        }

        if let Some(side) = float_side {
            flush_inline_flow(
                &mut cursor_y,
                &mut line_y,
                &mut line_height,
                &mut line_x,
                &mut in_inline_flow,
                &mut previous_block_margin_bottom,
                &mut last_margin_bottom,
                &mut saw_non_collapsible_lead,
                &mut content_height,
            );

            let mut float_y = cleared_cursor_y(&active_floats, style.get("clear"), cursor_y);
            previous_block_margin_bottom = None;
            last_margin_bottom = None;
            saw_non_collapsible_lead = true;

            for _ in 0..(children_len_bound(ctx.document, parent) + 8) {
                prune_floats(&mut active_floats, float_y);
                let band = float_band_at(x, width, &active_floats, float_y);
                if band.available_width <= 0 && band.max_bottom > float_y {
                    float_y = band.max_bottom;
                    continue;
                }
                let start_nodes = ctx.nodes.len();
                let start_boxes = ctx.element_box_order.len();
                let start_max_x = ctx.max_x;
                let start_max_y = ctx.max_y;
                let result = layout_element(
                    ctx,
                    child,
                    band.x,
                    float_y,
                    band.available_width.max(1),
                    depth,
                );
                if result.width > band.available_width
                    && band.max_bottom > float_y
                    && !active_floats.is_empty()
                {
                    ctx.nodes.truncate(start_nodes);
                    truncate_element_boxes(ctx, start_boxes);
                    ctx.max_x = start_max_x;
                    ctx.max_y = start_max_y;
                    float_y = band.max_bottom;
                    continue;
                }
                let delta_x = if side == FloatSide::Right {
                    (band.available_width - result.width).max(0)
                } else {
                    0
                };
                if delta_x != 0 {
                    let end_nodes = ctx.nodes.len();
                    let end_boxes = ctx.element_box_order.len();
                    shift_nodes(ctx, start_nodes, end_nodes, delta_x, 0);
                    shift_element_boxes(ctx, start_boxes, end_boxes, delta_x, 0);
                }
                let placed_x = band.x + delta_x;
                let placed_bottom = float_y + result.height;
                active_floats.push(ActiveFloat {
                    side,
                    x: placed_x,
                    y: float_y,
                    width: result.width,
                    bottom: placed_bottom,
                });
                max_float_bottom = max_float_bottom.max(placed_bottom);
                max_width = max_width.max(placed_x - x + result.width);
                content_height = content_height.max(max_float_bottom - y);
                break;
            }
            continue;
        }

        if out_of_flow {
            flush_inline_flow(
                &mut cursor_y,
                &mut line_y,
                &mut line_height,
                &mut line_x,
                &mut in_inline_flow,
                &mut previous_block_margin_bottom,
                &mut last_margin_bottom,
                &mut saw_non_collapsible_lead,
                &mut content_height,
            );
            let result = layout_element(ctx, child, x, cursor_y, width, depth);
            max_width = max_width.max(result.width);
            content_height = content_height
                .max(result.content_height)
                .max(max_float_bottom - y);
            previous_block_margin_bottom = None;
            last_margin_bottom = None;
            saw_non_collapsible_lead = true;
            continue;
        }

        flush_inline_flow(
            &mut cursor_y,
            &mut line_y,
            &mut line_height,
            &mut line_x,
            &mut in_inline_flow,
            &mut previous_block_margin_bottom,
            &mut last_margin_bottom,
            &mut saw_non_collapsible_lead,
            &mut content_height,
        );

        let mut block_y = cleared_cursor_y(&active_floats, style.get("clear"), cursor_y);
        if block_y > cursor_y {
            previous_block_margin_bottom = None;
        }
        prune_floats(&mut active_floats, block_y);
        let margin_top_is_auto = style.get("margin-top").map(str::trim) == Some("auto");
        let margin_bottom_is_auto = style.get("margin-bottom").map(str::trim) == Some("auto");
        let margin_top = flow_margin_for_element(ctx, child, &style, width, "margin-top");
        // CSS 2.1 §8.3.1: only resolved (non-auto) margins participate in
        // margin collapse. We keep `auto` resolving to 0 for placement,
        // but skip it from the collapse computation so a `margin-top:auto`
        // child doesn't shorten the gap left by the previous sibling's
        // resolved `margin-bottom`. Symmetric for the propagated bottom.
        let collapse = if margin_top_is_auto {
            0
        } else {
            previous_block_margin_bottom
                .map(|previous| collapsed_margin_overlap(previous, margin_top))
                .unwrap_or(0)
        };
        block_y -= collapse;
        let mut band = float_band_at(x, width, &active_floats, block_y);
        while band.available_width <= 0 && band.max_bottom > block_y {
            block_y = band.max_bottom;
            band = float_band_at(x, width, &active_floats, block_y);
        }

        let result = layout_element(
            ctx,
            child,
            band.x,
            block_y,
            band.available_width.max(1),
            depth,
        );
        cursor_y = block_y + result.height;
        max_width = max_width.max(result.width);
        content_height = content_height
            .max(cursor_y - y)
            .max(result.content_height)
            .max(max_float_bottom - y);
        if !saw_non_collapsible_lead && first_margin_top.is_none() {
            // First child's margin-top bubbles up to the parent's
            // collapse-with-children pass. Auto contributes 0 so the
            // parent's own resolved margin doesn't get shortened by
            // an unresolved value masquerading as a real margin.
            first_margin_top = Some(if margin_top_is_auto { 0 } else { margin_top });
        }
        previous_block_margin_bottom = if margin_bottom_is_auto {
            None
        } else {
            Some(flow_margin_for_element(
                ctx,
                child,
                &style,
                width,
                "margin-bottom",
            ))
        };
        last_margin_bottom = previous_block_margin_bottom;
        saw_non_collapsible_lead = true;
    }

    flush_inline_flow(
        &mut cursor_y,
        &mut line_y,
        &mut line_height,
        &mut line_x,
        &mut in_inline_flow,
        &mut previous_block_margin_bottom,
        &mut last_margin_bottom,
        &mut saw_non_collapsible_lead,
        &mut content_height,
    );

    cursor_y = cursor_y.max(max_float_bottom);
    content_height = content_height.max(cursor_y - y);

    LayoutResult {
        height: (cursor_y - y).max(0),
        width: max_width.max(0),
        content_height,
        first_margin_top,
        last_margin_bottom,
    }
}

fn layout_element(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    x: i32,
    y: i32,
    width: i32,
    depth: i32,
) -> LayoutResult {
    let started = std::time::Instant::now();
    ctx.layout_element_count += 1;
    let result = layout_element_inner(ctx, element, x, y, width, depth);
    ctx.layout_element_self_us += started.elapsed().as_micros() as u64;
    result
}

fn layout_element_inner(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    x: i32,
    y: i32,
    width: i32,
    depth: i32,
) -> LayoutResult {
    // A flex item's used main size is definite (the flex algorithm's
    // output) and overrides the normal auto/intrinsic width path below.
    // Taken immediately so it applies only to THIS box, never its
    // descendants (which start their own layout with `None`).
    let flex_main_size = ctx.flex_item_main_size.take();
    let Some(tag) = ctx.document.tag_name(element).map(str::to_string) else {
        return empty_layout();
    };
    if SKIPPED_TAGS.contains(&tag.as_str()) {
        return empty_layout();
    }
    let style = ctx.computed_style_for(element);
    if is_removed_from_layout(ctx.document, element, &style) {
        return empty_layout();
    }
    if tag == "slot" {
        let slotted_children = flow_children(ctx, element);
        if !slotted_children.is_empty() {
            return layout_children(ctx, element, x, y, width, depth, Some(slotted_children));
        }
    }

    // Marker for the start of the subtree this layout call will push.
    // CSS `transform` is applied post-layout to every rect in this
    // range so hit-test reflects the visual position. Captured here
    // (before any descendant pushes) so the marker covers nested
    // children laid out by sub-calls plus the self-node pushed below.
    let subtree_start = ctx.nodes.len();
    let subtree_box_start = ctx.element_box_order.len();

    let display = display_value(&style, &tag);
    let font_size = font_size_of(&style, ctx.root_font_size);
    let parent_font_size = parent_font_size_for(ctx, element, width);
    let margin = box_metrics(
        ctx,
        &style,
        width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        "margin",
    );
    let padding = box_metrics(
        ctx,
        &style,
        width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        "padding",
    );
    let border = border_metrics(
        ctx,
        &style,
        width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
    );
    let position = style.get("position").unwrap_or("static");
    let out_of_flow = matches!(position, "absolute" | "fixed");
    if position == "fixed" {
        ctx.fixed_dom_ids.insert(element);
    }
    // Containing block height for resolving THIS element's percentage
    // block sizes. Fixed → the viewport (initial containing block).
    // Absolute → the nearest positioned ancestor's padding box (tracked
    // on `containing_blocks`), which is treated as definite. In-flow →
    // whatever the parent passed down via `cb_height` (definite only if
    // the parent had a resolved height).
    let self_cb_height = if position == "fixed" {
        Some(ctx.viewport.height)
    } else if position == "absolute" {
        ctx.containing_blocks
            .last()
            .map(|block| block.height)
            .or(Some(ctx.viewport.height))
    } else {
        ctx.cb_height
    };
    // Containing-block WIDTH for resolving THIS element's percentage
    // inline sizes. Mirrors the height rule: an out-of-flow box resolves
    // `width:%` against its containing block (fixed → viewport, absolute
    // → nearest positioned ancestor's padding box), not its DOM parent's
    // content width. In-flow boxes resolve against the parent content
    // width passed down as `width`.
    let self_cb_width = if position == "fixed" {
        ctx.viewport.width
    } else if position == "absolute" {
        current_containing_block(ctx, element)
            .map(|block| block.width)
            .unwrap_or(width)
    } else {
        width
    };
    // CSS `width`/`height` win; for replaced elements the HTML
    // presentational `width`/`height` attributes are treated as
    // definite sizes when CSS leaves the axis auto. Real browsers map
    // those attrs to presentational hints — without this, a src-less
    // `<img width=200 height=150>` (or CSS-sized lazy placeholder)
    // collapses to a 0×0 intrinsic box and never intersects the
    // viewport for IntersectionObserver.
    let explicit_width = resolve_length(
        style.get("width"),
        self_cb_width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("width", true),
    )
    .or_else(|| {
        if is_replaced_element(&tag) {
            parse_number(ctx.document.get_attribute(element, "width"))
        } else {
            None
        }
    });
    let explicit_height = resolve_block_size(
        style.get("height"),
        self_cb_height,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("height", true),
    )
    .or_else(|| {
        if is_replaced_element(&tag) {
            parse_number(ctx.document.get_attribute(element, "height"))
        } else {
            None
        }
    });
    let min_width = resolve_length(
        style.get("min-width"),
        self_cb_width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("min-width", true),
    )
    .unwrap_or(0);
    let max_width = resolve_length(
        style.get("max-width"),
        self_cb_width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("max-width", true),
    );
    let min_height = resolve_block_size(
        style.get("min-height"),
        self_cb_height,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("min-height", true),
    )
    .unwrap_or(0);
    let max_height = resolve_block_size(
        style.get("max-height"),
        self_cb_height,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("max-height", true),
    );

    let border_inline = border.left + border.right;
    let border_block = border.top + border.bottom;
    let padding_inline = padding.left + padding.right;
    let padding_block = padding.top + padding.bottom;
    let horizontal_extras = padding_inline + border_inline;
    let available_for_margin = (width - margin.left - margin.right).max(0);
    // For out-of-flow boxes the "available" inline space is the
    // containing block (positioned ancestor / viewport), not the DOM
    // parent's content width. In-flow boxes fill the parent content box.
    let fill_available = if out_of_flow {
        (self_cb_width - margin.left - margin.right).max(0)
    } else {
        available_for_margin
    };
    let is_inline_like = matches!(display.as_str(), "inline" | "inline-block" | "inline-flex");
    // `intrinsic_width` now computes a real content-based max-content (it
    // recurses into children), so only pay for it when the used width
    // actually depends on it: inline-level / replaced boxes, and
    // shrink-to-fit absolute boxes. A normal in-flow block fills its
    // container (`fill_available`) and never consults `intrinsic`, so skip
    // the subtree walk for it — this keeps block layout O(1) per element.
    let needs_intrinsic = is_inline_like || is_replaced_element(&tag) || out_of_flow;
    let intrinsic = if needs_intrinsic {
        intrinsic_width(ctx, element, &tag, available_for_margin, &style)
    } else {
        available_for_margin
    };
    // CSS absolute/fixed sizing — when both `left` and `right` (or one
    // axis with `auto` width) are set, the spec applies shrink-to-fit
    // for the missing dimension instead of letting the box stretch to
    // fill its containing block. Without this, a typical
    // `position:absolute; right: 16px` close button gets a width of
    // the entire parent and its hit-rect lands on the wrong side.
    // Insets may be percentages deferred from cascade — resolve against
    // the containing block, not `parse_px` (which drops `%`).
    let abs_left = resolve_length(
        style.get("left"),
        self_cb_width,
        self_cb_height.unwrap_or(ctx.viewport.height),
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("left", true),
    );
    let abs_right = resolve_length(
        style.get("right"),
        self_cb_width,
        self_cb_height.unwrap_or(ctx.viewport.height),
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("right", true),
    );
    let abs_top = resolve_length(
        style.get("top"),
        self_cb_width,
        self_cb_height.unwrap_or(ctx.viewport.height),
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("top", true),
    );
    let abs_bottom = resolve_length(
        style.get("bottom"),
        self_cb_width,
        self_cb_height.unwrap_or(ctx.viewport.height),
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("bottom", true),
    );
    let absolute_width_override = if out_of_flow {
        match (abs_left, abs_right, explicit_width) {
            // Both `left` and `right` set with auto width → fill the
            // gap between them. This is how a full-width app bar with
            // `left:0; right:0` gets its width.
            (Some(left), Some(right), None) => Some((fill_available - left - right).max(0)),
            // Right anchored with auto left and width — element should
            // shrink-to-fit its content (intrinsic width), then the
            // x position is computed from `right` against that.
            (None, Some(_), None) => Some(intrinsic.min(fill_available)),
            _ => None,
        }
    } else {
        None
    };
    let auto_width = if let Some(w) = absolute_width_override {
        w
    } else if flex_main_size.is_some() {
        // In-flow flex item: its used main size is the flex-resolved slot,
        // already passed down as `width`. Fill it (like a block) instead
        // of shrinking to intrinsic — this is what lets inline-block /
        // replaced flex items (search `<textarea>`s, `<input>`s, `<img>`)
        // stretch to their track rather than collapsing to content width.
        fill_available
    } else if is_inline_like || is_replaced_element(&tag) {
        intrinsic.min(available_for_margin)
    } else {
        fill_available
    };

    let mut rect_width = explicit_width.unwrap_or(auto_width);
    if style.get("box-sizing").unwrap_or("content-box") == "content-box" && explicit_width.is_some()
    {
        rect_width += horizontal_extras;
    }
    rect_width = clamp(rect_width, min_width, max_width.unwrap_or(i32::MAX));

    let auto_margin = auto_margin_offsets(&style, width, rect_width, margin);
    let mut rect_x = x + auto_margin.left;
    let mut rect_y = y + margin.top;
    if out_of_flow {
        let positioned = positioned_rect(
            ctx,
            element,
            &style,
            rect_width,
            explicit_height,
            x,
            y,
            width,
        );
        rect_x = positioned.x;
        rect_y = positioned.y;
    }

    let content_x = rect_x + border.left + padding.left;
    let content_y = rect_y + border.top + padding.top;
    let content_width = (rect_width - horizontal_extras).max(0);
    let flow_children_vec = if is_replaced_element(&tag) {
        Vec::new()
    } else {
        flow_children(ctx, element)
    };
    let is_container = !flow_children_vec.is_empty();
    let mut content_height =
        intrinsic_height(ctx, element, &tag, content_width, &style, is_container);
    let child_layout;

    // A scroll container (`overflow-x/y` ∈ auto|scroll|hidden|clip) clips or
    // scrolls its children. Their overflow must NOT inflate the document's
    // width/height the way visible overflow does — otherwise a horizontal
    // carousel (apnews `BSP-LISTCAROUSEL`, items cascading to x≈47k) or any
    // `overflow:hidden` wrapper drags `documentElement.scrollWidth` to tens of
    // thousands of px. Snapshot the running max before laying out children so
    // we can discard the clipped axes' contribution afterward.
    let clips_x = clips_overflow_x(&style);
    let clips_y = clips_overflow_y(&style);
    let max_x_before_children = ctx.max_x;
    let max_y_before_children = ctx.max_y;

    if is_container {
        let establishes_containing_block = position != "static" || tag == "body" || tag == "html";
        let pushes_scroll_container = is_scroll_container_style(&style);
        let scrollport_height = (explicit_height
            .unwrap_or(content_height + padding_block + border_block)
            - padding_block
            - border_block)
            .max(0);
        let child_start = ctx.nodes.len();
        let child_box_start = ctx.element_box_order.len();
        if establishes_containing_block {
            ctx.containing_blocks.push(ContainingBlock {
                element: Some(element),
                x: content_x,
                y: content_y,
                width: content_width,
                height: scrollport_height.max(content_height),
            });
        }
        if pushes_scroll_container {
            ctx.scroll_containers.push(ScrollContainer {
                x: content_x,
                y: content_y,
                width: content_width,
                height: scrollport_height,
            });
        }

        // Pass this element's definite content height down so children's
        // percentage block sizes resolve against it. Only a resolved CSS
        // `height` (px / definite %) makes the box definite; an
        // auto/content height stays indefinite (`None`) so descendant
        // `height:%` correctly computes to auto.
        let saved_cb_height = ctx.cb_height;
        ctx.cb_height = explicit_height.map(|_| scrollport_height);

        child_layout = if display.contains("flex") {
            layout_flex_children(
                ctx,
                element,
                content_x,
                content_y,
                content_width,
                depth + 1,
                &style,
                Some(flow_children_vec),
                explicit_height,
            )
        } else if display.contains("grid") {
            layout_grid_children(
                ctx,
                element,
                content_x,
                content_y,
                content_width,
                depth + 1,
                &style,
                Some(flow_children_vec),
            )
        } else if display.contains("table") && tag == "table" {
            layout_table_children(
                ctx,
                element,
                content_x,
                content_y,
                content_width,
                depth + 1,
                &style,
            )
        } else {
            layout_children(
                ctx,
                element,
                content_x,
                content_y,
                content_width,
                depth + 1,
                Some(flow_children_vec),
            )
        };

        ctx.cb_height = saved_cb_height;
        if pushes_scroll_container {
            ctx.scroll_containers.pop();
        }
        if establishes_containing_block {
            ctx.containing_blocks.pop();
        }

        let collapse_with_children =
            !creates_block_formatting_context(&tag, &display, &style, position)
                && display_text_with_generated(ctx, element, &tag, &style).is_empty();
        let collapse_top = if collapse_with_children && border.top == 0 && padding.top == 0 {
            child_layout.first_margin_top.unwrap_or(0).max(0)
        } else {
            0
        };
        let collapse_bottom = if collapse_with_children
            && explicit_height.is_none()
            && min_height == 0
            && border.bottom == 0
            && padding.bottom == 0
        {
            child_layout.last_margin_bottom.unwrap_or(0).max(0)
        } else {
            0
        };
        if collapse_top > 0 {
            let child_end = ctx.nodes.len();
            let child_box_end = ctx.element_box_order.len();
            if child_start < child_end {
                shift_nodes(ctx, child_start, child_end, 0, -collapse_top);
            }
            if child_box_start < child_box_end {
                shift_element_boxes(ctx, child_box_start, child_box_end, 0, -collapse_top);
            }
        }
        content_height =
            content_height.max((child_layout.height - collapse_top - collapse_bottom).max(0));
        if display.contains("table") && explicit_width.is_none() {
            rect_width = min_width.max(child_layout.width + horizontal_extras);
        }
    }

    // CSS `aspect-ratio` derives the missing dimension from the other.
    // We pull it before resolving the auto height so an
    // `aspect-ratio: 16/9` container with `width: 100%` produces a
    // height of 9/16 × content_width — the dominant responsive pattern
    // (video embeds, hero images, card grids). Explicit `height` still
    // wins. Default `box-sizing: content-box` means the ratio sizes the
    // content box, then padding/border are added; `border-box` sizes
    // the border box and we add nothing.
    let aspect_ratio = parse_aspect_ratio(style.get("aspect-ratio"));
    let aspect_height = aspect_ratio.and_then(|ratio| {
        // The dimension `aspect-ratio` relates depends on `box-sizing`:
        //   - `border-box` sizes the border box (rect_width); the
        //     derived height is also the border-box height.
        //   - `content-box` (default) sizes the content box; derive the
        //     content height, then add padding+border to get rect_height.
        let is_border_box = style.get("box-sizing").unwrap_or("content-box") == "border-box";
        let source_width = if is_border_box {
            rect_width
        } else {
            content_width
        };
        if source_width <= 0 {
            return None;
        }
        let derived = ((source_width as f32) * ratio.height / ratio.width).round() as i32;
        if derived <= 0 {
            return None;
        }
        Some(if is_border_box {
            derived
        } else {
            derived + padding_block + border_block
        })
    });
    let mut rect_height = match (explicit_height, aspect_height) {
        (Some(h), _) => h,
        (None, Some(h)) => h,
        (None, None) => content_height + padding_block + border_block,
    };
    if style.get("box-sizing").unwrap_or("content-box") == "content-box"
        && explicit_height.is_some()
    {
        rect_height += padding_block + border_block;
    }
    rect_height = clamp(rect_height, min_height, max_height.unwrap_or(i32::MAX));
    if rect_height <= 0 && display != "none" {
        rect_height = intrinsic_height(ctx, element, &tag, content_width, &style, false)
            + padding_block
            + border_block;
    }

    // Bottom-anchored absolute/fixed elements with auto height — the
    // `bottom` offset places the bottom border edge of the box, but
    // `positioned_rect` ran before content height was known so it
    // assumed height=0. Re-anchor `rect_y` against the now-final
    // height: y_top = base_y + base_height - bottom - rect_height.
    // Already-correct cases (top set, or explicit_height set, or no
    // bottom) skip this. Re-running `positioned_rect` would also
    // recompute x, but width didn't change so the result is identical.
    if out_of_flow && abs_top.is_none() && abs_bottom.is_some() && explicit_height.is_none() {
        let positioned = positioned_rect(
            ctx,
            element,
            &style,
            rect_width,
            Some(rect_height),
            x,
            y,
            width,
        );
        rect_y = positioned.y;
    }

    if position == "relative" {
        rect_x += resolve_length(
            style.get("left"),
            width,
            ctx.viewport.height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy("left", true),
        )
        .unwrap_or_else(|| {
            -resolve_length(
                style.get("right"),
                width,
                ctx.viewport.height,
                font_size,
                parent_font_size,
                ctx.root_font_size,
                length_policy("right", true),
            )
            .unwrap_or(0)
        });
        rect_y += resolve_length(
            style.get("top"),
            width,
            ctx.viewport.height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy("top", true),
        )
        .unwrap_or_else(|| {
            -resolve_length(
                style.get("bottom"),
                width,
                ctx.viewport.height,
                font_size,
                parent_font_size,
                ctx.root_font_size,
                length_policy("bottom", true),
            )
            .unwrap_or(0)
        });
    } else if position == "sticky" {
        let sticky_top = resolve_length(
            style.get("top"),
            width,
            ctx.viewport.height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy("top", true),
        );
        let sticky_left = resolve_length(
            style.get("left"),
            width,
            ctx.viewport.height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy("left", true),
        );
        let sticky_right = resolve_length(
            style.get("right"),
            width,
            ctx.viewport.height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy("right", true),
        );
        let sticky_bottom = resolve_length(
            style.get("bottom"),
            width,
            ctx.viewport.height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy("bottom", true),
        );
        let scroll = current_scroll_container(ctx);
        // Sticky: clamp the natural position into the scrollport with
        // the inset offsets honored. `top` defines how far below the
        // scrollport's top edge the element may rise; `bottom` defines
        // how far above its bottom edge it may sink. The two ends are
        // applied independently so an element may have just one or
        // both — when both fight, `top`/`left` win to mirror Blink.
        let scroll_top = scroll.map(|item| item.y).unwrap_or(ctx.chrome_height);
        let scroll_bottom = scroll
            .map(|item| item.y + item.height)
            .unwrap_or(ctx.chrome_height + ctx.viewport.height);
        let scroll_left = scroll.map(|item| item.x).unwrap_or(0);
        let scroll_right = scroll
            .map(|item| item.x + item.width)
            .unwrap_or(ctx.viewport.width);
        if let Some(bottom) = sticky_bottom {
            let max_y = scroll_bottom - rect_height - bottom;
            rect_y = rect_y.min(max_y);
        }
        if let Some(top) = sticky_top {
            let min_y = scroll_top + top;
            let max_y = (scroll_bottom - rect_height).max(min_y);
            rect_y = clamp(rect_y, min_y, max_y);
        } else if sticky_bottom.is_some() {
            let min_y = scroll_top;
            rect_y = rect_y.max(min_y);
        }
        if let Some(right) = sticky_right {
            let max_x = scroll_right - rect_width - right;
            rect_x = rect_x.min(max_x);
        }
        if let Some(left) = sticky_left {
            let min_x = scroll_left + left;
            let max_x = (scroll_right - rect_width).max(min_x);
            rect_x = clamp(rect_x, min_x, max_x);
        } else if sticky_right.is_some() {
            let min_x = scroll_left;
            rect_x = rect_x.max(min_x);
        }
    }

    let rect = LayoutRect {
        x: rect_x,
        y: rect_y,
        width: rect_width.max(0),
        height: rect_height.max(0),
    };

    record_element_box(ctx, element, rect);
    if should_create_node(ctx, element, &tag, rect, &style) {
        let node = make_node(ctx, element, rect, depth, &style, &tag);
        ctx.nodes.push(node);
    }

    ctx.max_y = ctx.max_y.max(rect.y + rect.height);
    ctx.max_x = ctx.max_x.max(rect.x + rect.width);

    // Discard clipped-axis overflow from the document extent. The container's
    // own border box still counts (a scroll container is itself visible); only
    // its children's out-of-box geometry is dropped. Hit-testing keeps the real
    // child rects (pushed above) so in-container scrolling still resolves.
    if is_container && clips_x {
        ctx.max_x = max_x_before_children.max(rect.x + rect.width);
    }
    if is_container && clips_y {
        ctx.max_y = max_y_before_children.max(rect.y + rect.height);
    }

    // Apply CSS `transform` after the entire subtree has been laid out
    // so the matrix shifts both this element and its descendants — the
    // way browsers paint a transformed subtree as a single visual unit.
    // Hit-test consumes `node.rect`, so the AABB of the transformed
    // corners makes coordinate clicks land on the visually-displayed
    // element instead of its untransformed flow position.
    if let Some(transform_value) = style.get("transform") {
        if let Some(matrix) =
            parse_transform(transform_value, rect.width as f32, rect.height as f32)
        {
            let (origin_x, origin_y) = parse_transform_origin(style.get("transform-origin"), rect);
            let end = ctx.nodes.len();
            apply_transform_to_subtree(
                &mut ctx.nodes[subtree_start..end],
                &matrix,
                origin_x,
                origin_y,
            );
            apply_transform_to_element_boxes(
                &mut ctx.element_boxes,
                &ctx.element_box_order[subtree_box_start..],
                &matrix,
                origin_x,
                origin_y,
            );
            for node in &ctx.nodes[subtree_start..end] {
                ctx.max_x = ctx.max_x.max(node.rect.x + node.rect.width);
                ctx.max_y = ctx.max_y.max(node.rect.y + node.rect.height);
            }
            for element in &ctx.element_box_order[subtree_box_start..] {
                if let Some(rect) = ctx.element_boxes.get(element.0 as usize).copied().flatten() {
                    ctx.max_x = ctx.max_x.max(rect.x + rect.width);
                    ctx.max_y = ctx.max_y.max(rect.y + rect.height);
                }
            }
        }
    }

    let flow_height = if out_of_flow {
        0
    } else {
        margin.top + rect.height + margin.bottom
    };
    LayoutResult {
        height: flow_height,
        width: margin.left + rect.width + margin.right,
        content_height: rect.height,
        first_margin_top: Some(margin.top.max(0)),
        last_margin_bottom: Some(margin.bottom.max(0)),
    }
}

#[allow(clippy::too_many_arguments)]
fn layout_flex_children(
    ctx: &mut LayoutContext<'_>,
    parent: NodeId,
    x: i32,
    y: i32,
    width: i32,
    depth: i32,
    style: &ComputedStyle,
    precomputed_children: Option<Vec<NodeId>>,
    // The container's definite content-box block size, already resolved by
    // the caller against the correct containing block (None when the height
    // is auto/indefinite). Used as the cross-axis extent for row flex so we
    // never re-resolve `height:%` against the viewport here.
    container_block_size: Option<i32>,
) -> LayoutResult {
    let all_children = precomputed_children.unwrap_or_else(|| flow_children(ctx, parent));
    if all_children.is_empty() {
        return empty_layout();
    }
    // Out-of-flow children (`position: absolute|fixed`) are NOT flex items
    // (CSS Flexbox §4.1). They must be excluded from line building and free-
    // space distribution, then laid out separately. Including them lets an
    // absolutely-positioned overlay that happens to carry `flex-grow`/`width`
    // (e.g. Google's autocomplete mirror `width:100%; flex:1`) consume the
    // line and collapse the real flex items — the search `<textarea>` shrank
    // to ~0px. They're laid out after the flex items, so they paint on top.
    let mut out_of_flow: Vec<NodeId> = Vec::new();
    let mut children: Vec<NodeId> = Vec::with_capacity(all_children.len());
    for child in all_children {
        if matches!(
            ctx.computed_style_for(child).get("position"),
            Some("absolute") | Some("fixed")
        ) {
            out_of_flow.push(child);
        } else {
            children.push(child);
        }
    }
    if children.is_empty() {
        for child in &out_of_flow {
            layout_element(ctx, *child, x, y, width, depth);
        }
        return empty_layout();
    }
    let gap = parse_px(style.get("column-gap"))
        .or_else(|| parse_px(style.get("gap")))
        .unwrap_or(0);
    let row_gap = parse_px(style.get("row-gap"))
        .or_else(|| parse_px(style.get("gap")))
        .unwrap_or(gap);
    let direction = style.get("flex-direction").unwrap_or("row");
    let is_column = direction.starts_with("column");
    let justify_content = style.get("justify-content").unwrap_or("normal");
    let align_items = style.get("align-items").unwrap_or("stretch");
    let align_content = style.get("align-content").unwrap_or("normal");
    let wrap = style.get("flex-wrap").unwrap_or("nowrap");

    if is_column {
        let mut cursor_y = y;
        let mut max_width = 0;
        for (index, child) in children.iter().copied().enumerate() {
            let result = layout_element(ctx, child, x, cursor_y, width, depth);
            cursor_y += result.height
                + if index + 1 == children.len() {
                    0
                } else {
                    row_gap
                };
            max_width = max_width.max(result.width);
        }
        for child in &out_of_flow {
            layout_element(ctx, *child, x, y, width, depth);
        }
        return LayoutResult {
            height: (cursor_y - y).max(0),
            width: max_width.max(0),
            content_height: (cursor_y - y).max(0),
            first_margin_top: None,
            last_margin_bottom: None,
        };
    }

    let mut item_styles = Vec::with_capacity(children.len());
    let mut bases = Vec::with_capacity(children.len());
    let mut grow = Vec::with_capacity(children.len());
    let mut shrink = Vec::with_capacity(children.len());

    for child in children.iter().copied() {
        let item_style = ctx.computed_style_for(child);
        let tag = ctx.document.tag_name(child).unwrap_or("div");
        let item_font = font_size_of(&item_style, ctx.root_font_size);
        // CSS Flexbox §9.2: resolve the flex base size.
        //  - `flex-basis: <length|%|calc>` → that value, resolved against
        //     the container's main content size (`width`).
        //  - `flex-basis: auto`            → the item's used `width` if
        //     definite, otherwise its max-content size.
        //  - `flex-basis: content`         → max-content size.
        // The old code only parsed bare `px` (`parse_px`), so a `%`, `em`,
        // `vw`, or `calc()` basis/width fell through to the intrinsic size
        // — collapsing percentage-sized flex items (e.g. a `width:100%`
        // search box) to ~0.
        let flex_basis = item_style.get("flex-basis").unwrap_or("auto");
        let basis = if flex_basis != "auto" && flex_basis != "content" {
            resolve_length(
                Some(flex_basis),
                width,
                ctx.viewport.height,
                item_font,
                item_font,
                ctx.root_font_size,
                length_policy("flex-basis", false),
            )
            .unwrap_or_else(|| intrinsic_width(ctx, child, tag, width, &item_style).min(width))
        } else if flex_basis == "auto" {
            resolve_length(
                item_style.get("width"),
                width,
                ctx.viewport.height,
                item_font,
                item_font,
                ctx.root_font_size,
                length_policy("width", true),
            )
            .unwrap_or_else(|| intrinsic_width(ctx, child, tag, width, &item_style).min(width))
        } else {
            intrinsic_width(ctx, child, tag, width, &item_style).min(width)
        };
        // `flex-grow`/`flex-shrink` are <number> and may be fractional
        // (e.g. `flex-grow: 0.5`). Parsing as i32 truncated those to 0,
        // silently dropping growth/shrink for fractional factors.
        let grow_value = item_style
            .get("flex-grow")
            .and_then(|value| value.parse::<f32>().ok())
            .unwrap_or(0.0)
            .max(0.0);
        let shrink_value = item_style
            .get("flex-shrink")
            .and_then(|value| value.parse::<f32>().ok())
            .unwrap_or(1.0)
            .max(0.0);
        item_styles.push(item_style);
        bases.push(basis.max(0));
        grow.push(grow_value);
        shrink.push(shrink_value);
    }

    let mut lines: Vec<Vec<usize>> = Vec::new();
    let mut current_line = Vec::new();
    let mut current_width = 0;
    for (index, base) in bases.iter().copied().enumerate() {
        let next_width = if current_line.is_empty() {
            base
        } else {
            current_width + gap + base
        };
        let should_wrap = wrap != "nowrap" && !current_line.is_empty() && next_width > width;
        if should_wrap {
            lines.push(current_line);
            current_line = vec![index];
            current_width = base;
        } else {
            current_line.push(index);
            current_width = next_width;
        }
    }
    if !current_line.is_empty() {
        lines.push(current_line);
    }

    let mut row_y = y;
    let mut max_line_width = 0;
    let mut line_infos: Vec<(usize, usize, usize, usize, i32, i32)> = Vec::new();

    for line in lines {
        let line_gap_width = gap * (line.len().saturating_sub(1) as i32);
        let line_base_width = line.iter().map(|index| bases[*index]).sum::<i32>() + line_gap_width;
        let line_free = width - line_base_width;
        let line_grow_total: f32 = line.iter().map(|index| grow[*index]).sum();
        let line_shrink_total: f32 = line
            .iter()
            .map(|index| shrink[*index] * bases[*index] as f32)
            .sum();
        let mut item_widths = Vec::with_capacity(line.len());
        for index in line.iter().copied() {
            let base = bases[index];
            let value = if line_free > 0 && line_grow_total > 0.0 {
                base + ((line_free as f32) * grow[index] / line_grow_total).round() as i32
            } else if line_free < 0 && line_shrink_total > 0.0 {
                (base
                    + ((line_free as f32) * (shrink[index] * base as f32) / line_shrink_total)
                        .round() as i32)
                    .max(0)
            } else {
                base
            };
            item_widths.push(value.max(0));
        }
        let line_width = item_widths.iter().sum::<i32>() + line_gap_width;
        let (offset, gap_delta) =
            justify_content_layout(justify_content, width, line_width, line.len());

        let mut cursor_x = x + offset;
        let mut row_height = 0;
        let mut spans = Vec::new();
        let line_node_start = ctx.nodes.len();
        let line_box_start = ctx.element_box_order.len();
        for (position, index) in line.iter().copied().enumerate() {
            let child = children[index];
            let child_style = &item_styles[index];
            let start = ctx.nodes.len();
            let box_start = ctx.element_box_order.len();
            // Hand the child its flex-resolved main size so inline-level /
            // replaced items honor it instead of shrinking to intrinsic.
            // Out-of-flow children are not flex items — they size against
            // their containing block, so leave their width path alone.
            let child_out_of_flow = matches!(
                child_style.get("position"),
                Some("absolute") | Some("fixed")
            );
            ctx.flex_item_main_size = if child_out_of_flow {
                None
            } else {
                Some(item_widths[position])
            };
            let result = layout_element(ctx, child, cursor_x, row_y, item_widths[position], depth);
            ctx.flex_item_main_size = None;
            let end = ctx.nodes.len();
            let box_end = ctx.element_box_order.len();
            let align = child_style
                .get("align-self")
                .filter(|value| *value != "auto")
                .unwrap_or(align_items);
            spans.push((
                start,
                end,
                box_start,
                box_end,
                align.to_string(),
                result.height,
            ));
            row_height = row_height.max(result.height);
            cursor_x += item_widths[position] + gap + gap_delta;
        }

        for (start, end, box_start, box_end, align, item_height) in spans {
            let offset_y = cross_axis_offset(&align, row_height, item_height);
            if offset_y > 0 {
                shift_nodes(ctx, start, end, 0, offset_y);
                shift_element_boxes(ctx, box_start, box_end, 0, offset_y);
            }
        }

        let top = row_y;
        row_y += row_height + row_gap;
        line_infos.push((
            line_node_start,
            ctx.nodes.len(),
            line_box_start,
            ctx.element_box_order.len(),
            top,
            row_height,
        ));
        max_line_width = max_line_width.max(line_width + offset);
    }

    let total_height = (row_y - y - row_gap).max(0);
    if wrap == "wrap-reverse" && line_infos.len() > 1 {
        for line in &mut line_infos {
            let offset_before = line.4 - y;
            let desired_top = y + total_height - offset_before - line.5;
            let delta_y = desired_top - line.4;
            if delta_y != 0 {
                shift_nodes(ctx, line.0, line.1, 0, delta_y);
                shift_element_boxes(ctx, line.2, line.3, 0, delta_y);
                line.4 = desired_top;
            }
        }
    }

    // The flex container's cross extent (height, for a row) is its definite
    // content-box block size when it has one, otherwise it shrink-wraps to
    // the content. We deliberately do NOT re-resolve `height:%` here: a
    // percentage against an indefinite containing block is `auto`, and the
    // caller already encoded that as `None`. Resolving it against the
    // viewport (the old behaviour) inflated auto-height flex boxes like
    // Wikipedia's logo (`height:100%` with an auto-height parent) to the
    // full window height.
    let available_cross = container_block_size.unwrap_or(total_height);
    let free_cross = (available_cross - total_height).max(0);
    if wrap != "nowrap" && line_infos.len() > 1 && free_cross > 0 {
        match align_content {
            "center" => {
                let delta = free_cross / 2;
                for line in &line_infos {
                    shift_nodes(ctx, line.0, line.1, 0, delta);
                    shift_element_boxes(ctx, line.2, line.3, 0, delta);
                }
            }
            "flex-end" | "end" => {
                for line in &line_infos {
                    shift_nodes(ctx, line.0, line.1, 0, free_cross);
                    shift_element_boxes(ctx, line.2, line.3, 0, free_cross);
                }
            }
            "space-between" if line_infos.len() > 1 => {
                for (index, line) in line_infos.iter().enumerate() {
                    let delta = (free_cross * index as i32) / (line_infos.len() - 1) as i32;
                    if delta != 0 {
                        shift_nodes(ctx, line.0, line.1, 0, delta);
                        shift_element_boxes(ctx, line.2, line.3, 0, delta);
                    }
                }
            }
            "stretch" | "normal" => {
                let extra_per_line = free_cross / line_infos.len() as i32;
                let mut cumulative = 0;
                for line in &line_infos {
                    if cumulative != 0 {
                        shift_nodes(ctx, line.0, line.1, 0, cumulative);
                        shift_element_boxes(ctx, line.2, line.3, 0, cumulative);
                    }
                    cumulative += extra_per_line;
                }
            }
            _ => {}
        }
    }

    for child in &out_of_flow {
        layout_element(ctx, *child, x, y, width, depth);
    }

    LayoutResult {
        height: total_height.max(available_cross),
        width: width.max(max_line_width),
        content_height: total_height.max(available_cross),
        first_margin_top: None,
        last_margin_bottom: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn layout_grid_children(
    ctx: &mut LayoutContext<'_>,
    parent: NodeId,
    x: i32,
    y: i32,
    width: i32,
    depth: i32,
    style: &ComputedStyle,
    precomputed_children: Option<Vec<NodeId>>,
) -> LayoutResult {
    let all_children = precomputed_children.unwrap_or_else(|| flow_children(ctx, parent));
    if all_children.is_empty() {
        return empty_layout();
    }
    // Out-of-flow children (`position: absolute|fixed`) are not grid items
    // (CSS Grid §9): exclude them from track placement/sizing and lay them
    // out separately, mirroring the flex container path.
    let mut out_of_flow: Vec<NodeId> = Vec::new();
    let mut children: Vec<NodeId> = Vec::with_capacity(all_children.len());
    for child in all_children {
        if matches!(
            ctx.computed_style_for(child).get("position"),
            Some("absolute") | Some("fixed")
        ) {
            out_of_flow.push(child);
        } else {
            children.push(child);
        }
    }
    if children.is_empty() {
        for child in &out_of_flow {
            layout_element(ctx, *child, x, y, width, depth);
        }
        return empty_layout();
    }

    let column_gap = parse_px(style.get("column-gap"))
        .or_else(|| parse_px(style.get("gap")))
        .unwrap_or(0);
    let row_gap = parse_px(style.get("row-gap"))
        .or_else(|| parse_px(style.get("gap")))
        .unwrap_or(column_gap);
    let template_areas = style
        .get("grid-template-areas")
        .and_then(parse_grid_template_areas);
    let mut specs = grid_track_specs(ctx, style, width, children.len(), column_gap);
    // When grid-template-areas fixes the column count, make the track
    // list agree so named placement lands in real tracks.
    if let Some(areas) = &template_areas {
        specs = fit_track_specs(specs, areas.columns);
    }
    let columns = specs.len().max(1);
    let placements = compute_grid_placements(ctx, &children, columns, template_areas.as_ref());
    // Size `min-content` / `max-content` tracks to the intrinsic width of the
    // items placed in them. Without this they collapse to 0 and their child
    // spills past the grid (Wikipedia's right `.vector-column-end` column).
    // Spanning items don't define a single track's size, so they're skipped.
    if specs.iter().any(|spec| spec.content_sized.is_some()) {
        let mut content_base = vec![0; specs.len()];
        for (index, placement) in placements.iter().enumerate() {
            if placement.column_span > 1 {
                continue;
            }
            if specs
                .get(placement.column)
                .is_some_and(|spec| spec.content_sized.is_some())
            {
                let measured = grid_item_outer_intrinsic(ctx, children[index], width);
                content_base[placement.column] = content_base[placement.column].max(measured);
            }
        }
        for (index, spec) in specs.iter_mut().enumerate() {
            if spec.content_sized.is_some() {
                spec.base = spec.base.max(content_base[index]);
            }
        }
    }
    let track_widths = distribute_grid_track_widths(&specs, width, column_gap);
    let column_offsets = grid_column_offsets(x, &track_widths, column_gap);
    let mut max_width = width;
    let row_count = placements
        .iter()
        .map(|placement| placement.row + placement.row_span)
        .max()
        .unwrap_or(1)
        .max(1);
    let mut row_heights = vec![0; row_count];

    for row in 0..row_count {
        let row_y = y + row_heights[..row].iter().sum::<i32>() + row_gap * row as i32;
        let row_items = placements
            .iter()
            .enumerate()
            .filter(|(_, placement)| placement.row == row)
            .map(|(index, placement)| (children[index], *placement))
            .collect::<Vec<_>>();
        let mut current_row_height = row_heights[row];
        for (child, placement) in row_items {
            if ctx.nodes.len() >= ctx.max_nodes {
                break;
            }
            let column = placement.column.min(columns.saturating_sub(1));
            let item_x = *column_offsets.get(column).unwrap_or(&x);
            let item_width =
                span_width(&track_widths, column, placement.column_span, column_gap).max(0);
            let result = layout_element(ctx, child, item_x, row_y, item_width, depth);
            let height_share =
                (result.height + placement.row_span as i32 - 1) / placement.row_span.max(1) as i32;
            for offset in 0..placement.row_span.max(1) {
                if let Some(row_height) = row_heights.get_mut(row + offset) {
                    *row_height = (*row_height).max(height_share);
                }
            }
            current_row_height = current_row_height.max(height_share);
            max_width = max_width.max(item_x - x + item_width);
        }
        row_heights[row] = row_heights[row].max(current_row_height);
    }

    let total_height =
        row_heights.iter().sum::<i32>() + row_gap * row_heights.len().saturating_sub(1) as i32;

    for child in &out_of_flow {
        layout_element(ctx, *child, x, y, width, depth);
    }

    LayoutResult {
        height: total_height,
        width: max_width,
        content_height: total_height,
        first_margin_top: None,
        last_margin_bottom: None,
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct GridAxisPlacement {
    start: Option<usize>,
    span: usize,
}

#[derive(Debug, Clone, Copy, Default)]
struct GridPlacement {
    row: usize,
    column: usize,
    row_span: usize,
    column_span: usize,
}

/// Parsed `grid-template-areas`: each named area mapped to the
/// rectangle of cells it spans. Lets a child placed with
/// `grid-area: <name>` land in the right tracks instead of
/// auto-flowing into the wrong column — the difference between
/// Wikipedia's article filling the content column and being squeezed
/// into a sliver beside the sidebar.
#[derive(Debug, Clone, Default)]
struct GridTemplateAreas {
    columns: usize,
    areas: std::collections::HashMap<String, GridPlacement>,
}

fn parse_grid_template_areas(value: &str) -> Option<GridTemplateAreas> {
    let value = value.trim();
    if value.is_empty() || value == "none" {
        return None;
    }
    // Each quoted string is a grid row; whitespace splits it into cell
    // tokens (`.` / `...` mean an empty cell).
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for character in value.chars() {
        match quote {
            Some(active) if character == active => {
                rows.push(
                    current
                        .split_whitespace()
                        .map(str::to_string)
                        .collect::<Vec<_>>(),
                );
                current.clear();
                quote = None;
            }
            Some(_) => current.push(character),
            None if character == '"' || character == '\'' => quote = Some(character),
            None => {}
        }
    }
    rows.retain(|row| !row.is_empty());
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    if rows.is_empty() || columns == 0 {
        return None;
    }
    let mut areas: std::collections::HashMap<String, GridPlacement> =
        std::collections::HashMap::new();
    for (row_index, row) in rows.iter().enumerate() {
        for (column_index, token) in row.iter().enumerate() {
            if token.chars().all(|character| character == '.') {
                continue;
            }
            areas
                .entry(token.clone())
                .and_modify(|placement| {
                    let row_end = (placement.row + placement.row_span).max(row_index + 1);
                    let column_end =
                        (placement.column + placement.column_span).max(column_index + 1);
                    placement.row = placement.row.min(row_index);
                    placement.column = placement.column.min(column_index);
                    placement.row_span = row_end - placement.row;
                    placement.column_span = column_end - placement.column;
                })
                .or_insert(GridPlacement {
                    row: row_index,
                    column: column_index,
                    row_span: 1,
                    column_span: 1,
                });
        }
    }
    Some(GridTemplateAreas { columns, areas })
}

/// The single named area a child targets via `grid-area` / `grid-row` /
/// `grid-column` (CSS lets any of them name an area). Returns the first
/// bare identifier found — enough to resolve template-area placement.
fn grid_item_area_name(style: &ComputedStyle) -> Option<String> {
    for property in ["grid-area", "grid-row", "grid-column"] {
        if let Some(value) = style.get(property) {
            let name = value.split('/').next().unwrap_or("").trim();
            if !name.is_empty()
                && name != "auto"
                && !name.starts_with("span")
                && name.parse::<i32>().is_err()
            {
                return Some(name.to_string());
            }
        }
    }
    None
}

fn compute_grid_placements(
    ctx: &mut LayoutContext<'_>,
    children: &[NodeId],
    columns: usize,
    template_areas: Option<&GridTemplateAreas>,
) -> Vec<GridPlacement> {
    let mut occupancy: Vec<Vec<bool>> = Vec::new();
    children
        .iter()
        .copied()
        .map(|child| {
            let style = ctx.computed_style_for(child);
            // Named-area placement takes priority: if the child names an
            // area defined by the container's grid-template-areas, drop
            // it straight into that rectangle.
            if let Some(areas) = template_areas {
                if let Some(name) = grid_item_area_name(&style) {
                    if let Some(placement) = areas.areas.get(&name) {
                        let placement = *placement;
                        mark_grid_occupied(&mut occupancy, placement, columns);
                        return placement;
                    }
                }
            }
            let column = parse_grid_axis_placement(
                grid_axis_value(
                    &style,
                    "grid-column",
                    "grid-column-start",
                    "grid-column-end",
                )
                .as_deref(),
            );
            let row = parse_grid_axis_placement(
                grid_axis_value(&style, "grid-row", "grid-row-start", "grid-row-end").as_deref(),
            );
            let placement = auto_place_grid_item(&mut occupancy, columns, row, column);
            mark_grid_occupied(&mut occupancy, placement, columns);
            placement
        })
        .collect()
}

fn grid_axis_value(
    style: &ComputedStyle,
    shorthand: &str,
    start_property: &str,
    end_property: &str,
) -> Option<String> {
    let shorthand_value = style.get(shorthand).unwrap_or("").trim();
    if !shorthand_value.is_empty() && shorthand_value != "auto" {
        return Some(shorthand_value.to_string());
    }
    let start = style.get(start_property).unwrap_or("auto").trim();
    let end = style.get(end_property).unwrap_or("auto").trim();
    if start == "auto" && end == "auto" {
        None
    } else {
        Some(format!("{start} / {end}"))
    }
}

fn parse_grid_axis_placement(value: Option<&str>) -> GridAxisPlacement {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return GridAxisPlacement {
            start: None,
            span: 1,
        };
    };
    let parts = value.split('/').map(str::trim).collect::<Vec<_>>();
    let mut placement = GridAxisPlacement {
        start: None,
        span: 1,
    };

    if let Some(first) = parts.first().copied() {
        if let Some(span) = parse_grid_span(first) {
            placement.span = span;
        } else {
            placement.start = parse_grid_line_index(first);
        }
    }

    if let Some(second) = parts.get(1).copied() {
        if let Some(span) = parse_grid_span(second) {
            placement.span = span;
        } else if let (Some(start), Some(end_line)) =
            (placement.start, parse_grid_line_number(second))
        {
            placement.span = end_line.saturating_sub(start + 1).max(1);
        }
    }

    placement
}

fn parse_grid_line_number(value: &str) -> Option<usize> {
    value
        .trim()
        .parse::<i32>()
        .ok()
        .filter(|value| *value > 0)
        .map(|value| value as usize)
}

fn parse_grid_line_index(value: &str) -> Option<usize> {
    parse_grid_line_number(value).map(|value| value - 1)
}

fn parse_grid_span(value: &str) -> Option<usize> {
    value
        .trim()
        .strip_prefix("span")
        .and_then(|value| value.trim().parse::<usize>().ok())
        .map(|value| value.max(1))
}

fn auto_place_grid_item(
    occupancy: &mut Vec<Vec<bool>>,
    columns: usize,
    row_hint: GridAxisPlacement,
    column_hint: GridAxisPlacement,
) -> GridPlacement {
    let row_span = row_hint.span.max(1);
    let column_span = column_hint.span.max(1).min(columns.max(1));

    if let (Some(row), Some(column)) = (row_hint.start, column_hint.start) {
        return GridPlacement {
            row,
            column: column.min(columns.saturating_sub(column_span)),
            row_span,
            column_span,
        };
    }

    let mut row = row_hint.start.unwrap_or(0);
    loop {
        ensure_grid_rows(occupancy, row + row_span, columns);
        let candidate_columns = if let Some(column) = column_hint.start {
            vec![column.min(columns.saturating_sub(column_span))]
        } else {
            (0..=columns.saturating_sub(column_span)).collect::<Vec<_>>()
        };
        for column in candidate_columns {
            if grid_slot_available(occupancy, row, column, row_span, column_span, columns) {
                return GridPlacement {
                    row,
                    column,
                    row_span,
                    column_span,
                };
            }
        }
        row += 1;
    }
}

fn ensure_grid_rows(occupancy: &mut Vec<Vec<bool>>, count: usize, columns: usize) {
    while occupancy.len() < count {
        occupancy.push(vec![false; columns.max(1)]);
    }
}

fn grid_slot_available(
    occupancy: &[Vec<bool>],
    row: usize,
    column: usize,
    row_span: usize,
    column_span: usize,
    columns: usize,
) -> bool {
    if column + column_span > columns.max(1) {
        return false;
    }
    for row_index in row..row + row_span {
        let Some(slots) = occupancy.get(row_index) else {
            return false;
        };
        if slots[column..column + column_span]
            .iter()
            .any(|occupied| *occupied)
        {
            return false;
        }
    }
    true
}

fn mark_grid_occupied(occupancy: &mut Vec<Vec<bool>>, placement: GridPlacement, columns: usize) {
    ensure_grid_rows(occupancy, placement.row + placement.row_span, columns);
    for row in placement.row..placement.row + placement.row_span {
        for column in placement.column..placement.column + placement.column_span {
            if let Some(slot) = occupancy
                .get_mut(row)
                .and_then(|slots| slots.get_mut(column))
            {
                *slot = true;
            }
        }
    }
}

fn layout_table_children(
    ctx: &mut LayoutContext<'_>,
    parent: NodeId,
    x: i32,
    y: i32,
    width: i32,
    depth: i32,
    style: &ComputedStyle,
) -> LayoutResult {
    let children = visible_children(ctx, parent);
    if children.is_empty() {
        return empty_layout();
    }

    let collapse = style.get("border-collapse").unwrap_or("separate") == "collapse";
    let spacing = if collapse {
        (0, 0)
    } else {
        parse_border_spacing(style.get("border-spacing"))
    };
    let captions = children
        .iter()
        .copied()
        .filter(|child| ctx.document.tag_name(*child) == Some("caption"))
        .collect::<Vec<_>>();

    let (sections, mut rows, mut cells) = normalize_table_sections(ctx, parent, width);
    assign_table_grid(&mut rows, &mut cells);
    let col_count = cells
        .iter()
        .map(|cell| cell.col_index + cell.col_span)
        .max()
        .unwrap_or(0);

    if col_count == 0 {
        let mut caption_y = y;
        let mut max_width = 0;
        for caption in captions {
            let result = layout_element(ctx, caption, x, caption_y, width, depth);
            caption_y += result.height;
            max_width = max_width.max(result.width);
        }
        let height = caption_y - y;
        return LayoutResult {
            height,
            width: max_width,
            content_height: height,
            first_margin_top: None,
            last_margin_bottom: None,
        };
    }

    let column_hints = collect_table_column_hints(ctx, parent, width);
    let mut columns = (0..col_count)
        .map(|index| TableColumn {
            min: 0,
            max: 0,
            specified: column_hints.get(index).copied().flatten(),
        })
        .collect::<Vec<_>>();

    for cell in &mut cells {
        let metrics = measure_table_cell_intrinsic(ctx, cell.element, &cell.style, width);
        cell.min_width = metrics.0;
        cell.max_width = metrics.1;
        let parent_font_size = parent_font_size_for(ctx, cell.element, width);
        cell.specified_width =
            table_specified_width(ctx, cell.element, &cell.style, width, parent_font_size);
        distribute_table_cell_width(&mut columns, cell, "min", spacing.0);
        distribute_table_cell_width(&mut columns, cell, "max", spacing.0);
        if cell.specified_width.is_some() {
            distribute_table_cell_width(&mut columns, cell, "specified", spacing.0);
        }
    }

    let table_width_is_explicit = style.get("width").unwrap_or("auto") != "auto";
    let column_widths =
        resolve_table_column_widths(&columns, width, spacing.0, table_width_is_explicit);
    let body_width = table_columns_width(&column_widths, spacing.0);

    for row in &mut rows {
        row.height = 0;
    }
    for cell in &mut cells {
        let cell_width = span_width(&column_widths, cell.col_index, cell.col_span, spacing.0);
        let (outer_height, content_height) =
            measure_table_cell_height(ctx, cell.element, &cell.style, cell_width, depth);
        cell.measured_height = outer_height;
        cell.measured_content_height = content_height;
        if cell.row_span <= 1 {
            rows[cell.row_index].height = rows[cell.row_index].height.max(cell.measured_height);
        }
    }
    for row in &mut rows {
        if row.height <= 0 && !row.cell_indexes.is_empty() {
            row.height = row
                .cell_indexes
                .iter()
                .filter_map(|index| cells.get(*index))
                .map(|cell| cell.measured_height)
                .max()
                .unwrap_or(0);
        }
    }
    distribute_row_span_heights(&mut rows, &cells, spacing.1);

    let mut cursor_y = y;
    let mut max_width = body_width;
    let top_captions = captions
        .iter()
        .copied()
        .filter(|caption| caption_side(ctx, *caption, body_width) != "bottom")
        .collect::<Vec<_>>();
    let bottom_captions = captions
        .iter()
        .copied()
        .filter(|caption| caption_side(ctx, *caption, body_width) == "bottom")
        .collect::<Vec<_>>();

    for caption in top_captions {
        let result = layout_element(ctx, caption, x, cursor_y, body_width, depth);
        cursor_y += result.height;
        max_width = max_width.max(result.width);
    }

    let body_y = cursor_y;
    let total_rows = rows.len();
    for (index, row) in rows.iter_mut().enumerate() {
        row.y = cursor_y;
        cursor_y += row.height
            + if index + 1 == total_rows {
                0
            } else {
                spacing.1
            };
    }

    let column_x = column_positions(x, &column_widths, spacing.0);
    for row in &rows {
        for cell_index in &row.cell_indexes {
            let Some(cell) = cells.get(*cell_index) else {
                continue;
            };
            let rect = LayoutRect {
                x: *column_x.get(cell.col_index).unwrap_or(&x),
                y: row.y,
                width: span_width(&column_widths, cell.col_index, cell.col_span, spacing.0),
                height: span_height(&rows, row.row_index, cell.row_span, spacing.1),
            };
            layout_table_cell(ctx, cell, rect, depth + 1);
        }
        if let Some(element) = row.element {
            let row_style = ctx.computed_style_for(element);
            add_layout_node(
                ctx,
                element,
                LayoutRect {
                    x,
                    y: row.y,
                    width: body_width,
                    height: row.height,
                },
                depth,
                &row_style,
            );
        }
    }

    for section in &sections {
        if section.row_indexes.is_empty() {
            continue;
        }
        let Some(element) = section.element else {
            continue;
        };
        let Some(first_row) = section
            .row_indexes
            .first()
            .and_then(|index| rows.get(*index))
        else {
            continue;
        };
        let Some(last_row) = section
            .row_indexes
            .last()
            .and_then(|index| rows.get(*index))
        else {
            continue;
        };
        let section_style = ctx.computed_style_for(element);
        let section_width = match section.kind {
            TableSectionKind::Header
            | TableSectionKind::Body
            | TableSectionKind::Footer
            | TableSectionKind::Implicit => body_width,
        };
        add_layout_node(
            ctx,
            element,
            LayoutRect {
                x,
                y: first_row.y,
                width: section_width,
                height: (last_row.y + last_row.height - first_row.y).max(0),
            },
            depth,
            &section_style,
        );
    }

    for caption in bottom_captions {
        let result = layout_element(ctx, caption, x, cursor_y, body_width, depth);
        cursor_y += result.height;
        max_width = max_width.max(result.width);
    }

    let height = (cursor_y - y).max(0);
    let body_height = rows
        .last()
        .map(|row| (row.y + row.height - body_y).max(0))
        .unwrap_or(0);
    LayoutResult {
        height,
        width: max_width,
        content_height: height.max(body_height),
        first_margin_top: None,
        last_margin_bottom: None,
    }
}

fn normalize_table_sections(
    ctx: &mut LayoutContext<'_>,
    parent: NodeId,
    width: i32,
) -> (Vec<TableSection>, Vec<TableRow>, Vec<TableCell>) {
    let children = visible_children(ctx, parent);
    let mut sections = Vec::<TableSection>::new();
    let mut rows = Vec::<TableRow>::new();
    let mut cells = Vec::<TableCell>::new();
    let mut implicit_section = None;

    let mut ensure_implicit = |sections: &mut Vec<TableSection>| -> usize {
        if let Some(index) = implicit_section {
            index
        } else {
            let index = sections.len();
            sections.push(TableSection {
                element: None,
                kind: TableSectionKind::Implicit,
                row_indexes: Vec::new(),
            });
            implicit_section = Some(index);
            index
        }
    };

    for child in children {
        match ctx.document.tag_name(child).unwrap_or("") {
            "caption" | "colgroup" | "col" => {}
            "thead" | "tbody" | "tfoot" => {
                let kind = match ctx.document.tag_name(child).unwrap_or("") {
                    "thead" => TableSectionKind::Header,
                    "tfoot" => TableSectionKind::Footer,
                    _ => TableSectionKind::Body,
                };
                let section_index = sections.len();
                sections.push(TableSection {
                    element: Some(child),
                    kind,
                    row_indexes: Vec::new(),
                });
                populate_table_section(
                    ctx,
                    child,
                    width,
                    section_index,
                    &mut sections,
                    &mut rows,
                    &mut cells,
                );
            }
            "tr" => {
                let section_index = ensure_implicit(&mut sections);
                let row_index = push_table_row(
                    ctx,
                    child,
                    width,
                    section_index,
                    &mut sections,
                    &mut rows,
                    &mut cells,
                );
                sections[section_index].row_indexes.push(row_index);
            }
            "td" | "th" => {
                let section_index = ensure_implicit(&mut sections);
                let row_index =
                    if let Some(index) = sections[section_index].row_indexes.last().copied() {
                        index
                    } else {
                        let row_index = rows.len();
                        rows.push(TableRow {
                            element: None,
                            local_index: 0,
                            row_index,
                            cell_indexes: Vec::new(),
                            y: 0,
                            height: 0,
                        });
                        sections[section_index].row_indexes.push(row_index);
                        row_index
                    };
                let cell_index = push_table_cell(ctx, child, width, row_index, &mut cells);
                rows[row_index].cell_indexes.push(cell_index);
            }
            _ => {}
        }
    }

    for section in &mut sections {
        for (local_index, row_index) in section.row_indexes.iter().copied().enumerate() {
            if let Some(row) = rows.get_mut(row_index) {
                row.local_index = local_index;
            }
        }
    }

    (sections, rows, cells)
}

fn populate_table_section(
    ctx: &mut LayoutContext<'_>,
    section_element: NodeId,
    width: i32,
    section_index: usize,
    sections: &mut [TableSection],
    rows: &mut Vec<TableRow>,
    cells: &mut Vec<TableCell>,
) {
    for child in visible_children(ctx, section_element) {
        match ctx.document.tag_name(child).unwrap_or("") {
            "tr" => {
                let row_index =
                    push_table_row(ctx, child, width, section_index, sections, rows, cells);
                sections[section_index].row_indexes.push(row_index);
            }
            "td" | "th" => {
                let row_index =
                    if let Some(index) = sections[section_index].row_indexes.last().copied() {
                        index
                    } else {
                        let row_index = rows.len();
                        rows.push(TableRow {
                            element: None,
                            local_index: 0,
                            row_index,
                            cell_indexes: Vec::new(),
                            y: 0,
                            height: 0,
                        });
                        sections[section_index].row_indexes.push(row_index);
                        row_index
                    };
                let cell_index = push_table_cell(ctx, child, width, row_index, cells);
                rows[row_index].cell_indexes.push(cell_index);
            }
            _ => {}
        }
    }
}

fn push_table_row(
    ctx: &mut LayoutContext<'_>,
    row_element: NodeId,
    width: i32,
    section_index: usize,
    sections: &mut [TableSection],
    rows: &mut Vec<TableRow>,
    cells: &mut Vec<TableCell>,
) -> usize {
    let row_index = rows.len();
    let mut row = TableRow {
        element: Some(row_element),
        local_index: sections[section_index].row_indexes.len(),
        row_index,
        cell_indexes: Vec::new(),
        y: 0,
        height: 0,
    };

    for child in visible_children(ctx, row_element) {
        match ctx.document.tag_name(child).unwrap_or("") {
            "td" | "th" => {
                let cell_index = push_table_cell(ctx, child, width, row_index, cells);
                row.cell_indexes.push(cell_index);
            }
            _ => {}
        }
    }

    rows.push(row);
    row_index
}

fn push_table_cell(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    _width: i32,
    row_index: usize,
    cells: &mut Vec<TableCell>,
) -> usize {
    let style = ctx.computed_style_for(element);
    let cell = TableCell {
        element,
        style,
        row_index,
        col_index: 0,
        col_span: parse_span(ctx.document.get_attribute(element, "colspan"), 1, false),
        row_span: parse_span(ctx.document.get_attribute(element, "rowspan"), 1, true),
        min_width: 0,
        max_width: 0,
        specified_width: None,
        measured_height: 0,
        measured_content_height: 0,
    };
    cells.push(cell);
    cells.len() - 1
}

fn assign_table_grid(rows: &mut [TableRow], cells: &mut [TableCell]) {
    let mut occupied: Vec<Vec<bool>> = Vec::new();
    let total_rows = rows.len();
    for (row_position, row) in rows.iter_mut().enumerate() {
        row.row_index = row_position;
        let mut column = 0usize;
        for cell_index in row.cell_indexes.clone() {
            while occupied
                .get(row_position)
                .and_then(|row_cells| row_cells.get(column))
                .copied()
                .unwrap_or(false)
            {
                column += 1;
            }
            let Some(cell) = cells.get_mut(cell_index) else {
                continue;
            };
            cell.row_index = row_position;
            cell.col_index = column;
            cell.col_span = cell.col_span.max(1);
            cell.row_span = if cell.row_span == 0 {
                (total_rows - row_position).max(1)
            } else {
                cell.row_span.max(1)
            };
            for row_offset in 0..cell.row_span {
                let target_row = row_position + row_offset;
                if occupied.len() <= target_row {
                    occupied.resize_with(target_row + 1, Vec::new);
                }
                let row_slots = &mut occupied[target_row];
                if row_slots.len() < column + cell.col_span {
                    row_slots.resize(column + cell.col_span, false);
                }
                for col_offset in 0..cell.col_span {
                    row_slots[column + col_offset] = true;
                }
            }
            column += cell.col_span;
        }
    }
}

fn collect_table_column_hints(
    ctx: &mut LayoutContext<'_>,
    parent: NodeId,
    width: i32,
) -> Vec<Option<i32>> {
    let mut hints = Vec::new();
    for child in visible_children(ctx, parent) {
        match ctx.document.tag_name(child).unwrap_or("") {
            "col" => append_column_hint(ctx, child, width, &mut hints),
            "colgroup" => {
                let cols = visible_children(ctx, child)
                    .into_iter()
                    .filter(|item| ctx.document.tag_name(*item) == Some("col"))
                    .collect::<Vec<_>>();
                if cols.is_empty() {
                    let span = parse_span(ctx.document.get_attribute(child, "span"), 1, false);
                    let style = ctx.computed_style_for(child);
                    let parent_font_size = parent_font_size_for(ctx, child, width);
                    let hint = table_specified_width(ctx, child, &style, width, parent_font_size);
                    for _ in 0..span {
                        hints.push(hint);
                    }
                } else {
                    for col in cols {
                        append_column_hint(ctx, col, width, &mut hints);
                    }
                }
            }
            _ => {}
        }
    }
    hints
}

fn append_column_hint(
    ctx: &mut LayoutContext<'_>,
    col: NodeId,
    width: i32,
    hints: &mut Vec<Option<i32>>,
) {
    let span = parse_span(ctx.document.get_attribute(col, "span"), 1, false);
    let style = ctx.computed_style_for(col);
    let parent_font_size = parent_font_size_for(ctx, col, width);
    let hint = table_specified_width(ctx, col, &style, width, parent_font_size);
    for _ in 0..span {
        hints.push(hint);
    }
}

fn distribute_table_cell_width(
    columns: &mut [TableColumn],
    cell: &TableCell,
    kind: &str,
    spacing: i32,
) {
    let span = cell.col_span.max(1);
    let start = cell.col_index;
    let end = (start + span).min(columns.len());
    if start >= end {
        return;
    }

    if kind == "specified" {
        let value =
            (cell.specified_width.unwrap_or(0) - spacing * (span.saturating_sub(1) as i32)).max(0);
        let share = value / (end - start) as i32;
        for column in &mut columns[start..end] {
            column.specified = Some(column.specified.unwrap_or(0).max(share));
        }
        return;
    }

    let value = match kind {
        "min" => cell.min_width,
        "max" => cell.max_width,
        _ => 0,
    }
    .saturating_sub(spacing * (span.saturating_sub(1) as i32))
    .max(0);

    if span == 1 {
        let column = &mut columns[start];
        if kind == "min" {
            column.min = column.min.max(value);
        } else {
            column.max = column.max.max(value).max(column.min);
        }
        return;
    }

    let current = columns[start..end]
        .iter()
        .map(|column| {
            if kind == "min" {
                column.min
            } else {
                column.max
            }
        })
        .sum::<i32>();
    if current >= value {
        return;
    }
    let add = (value - current) / (end - start) as i32;
    for column in &mut columns[start..end] {
        if kind == "min" {
            column.min += add;
        } else {
            column.max = (column.max + add).max(column.min);
        }
    }
}

fn resolve_table_column_widths(
    columns: &[TableColumn],
    available_width: i32,
    spacing: i32,
    explicit_table_width: bool,
) -> Vec<i32> {
    let total_spacing = spacing * (columns.len().saturating_sub(1) as i32);
    let min_total = columns
        .iter()
        .map(|column| column.min.max(column.specified.unwrap_or(0)))
        .sum::<i32>()
        + total_spacing;
    let max_total = columns
        .iter()
        .map(|column| {
            column
                .max
                .max(column.min)
                .max(column.specified.unwrap_or(0))
        })
        .sum::<i32>()
        + total_spacing;
    let target = if explicit_table_width {
        available_width.max(min_total)
    } else {
        min_total.max(available_width.min(max_total))
    };
    let target_columns_width = (target - total_spacing).max(0);
    let mut widths = columns
        .iter()
        .map(|column| column.min.max(column.specified.unwrap_or(0)))
        .collect::<Vec<_>>();
    let mut free = target_columns_width - widths.iter().sum::<i32>();

    if free > 0 {
        let auto_indexes = columns
            .iter()
            .enumerate()
            .filter_map(|(index, column)| {
                if column.specified.is_none() {
                    Some(index)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>();
        let grow_indexes = if auto_indexes.is_empty() {
            (0..columns.len()).collect::<Vec<_>>()
        } else {
            auto_indexes
        };
        let potentials = grow_indexes
            .iter()
            .map(|index| (columns[*index].max - widths[*index]).max(0))
            .collect::<Vec<_>>();
        let potential_total = potentials.iter().sum::<i32>();
        if potential_total > 0 {
            for (position, index) in grow_indexes.iter().copied().enumerate() {
                let add = (free * potentials[position]) / potential_total;
                widths[index] += add;
            }
            free = target_columns_width - widths.iter().sum::<i32>();
        }
        if free > 0 && !grow_indexes.is_empty() {
            let weight_total = grow_indexes
                .iter()
                .map(|index| 1.max(columns[*index].max).max(widths[*index]))
                .sum::<i32>();
            if weight_total > 0 {
                for index in grow_indexes {
                    widths[index] +=
                        (free * 1.max(columns[index].max).max(widths[index])) / weight_total;
                }
            }
        }
    }

    if free < 0 {
        let shrinkable = widths
            .iter()
            .enumerate()
            .map(|(index, value)| (*value - columns[index].min).max(0))
            .collect::<Vec<_>>();
        let shrink_total = shrinkable.iter().sum::<i32>();
        if shrink_total > 0 {
            let deficit = (-free).min(shrink_total);
            for index in 0..widths.len() {
                widths[index] -= (deficit * shrinkable[index]) / shrink_total;
                widths[index] = widths[index].max(columns[index].min);
            }
        }
    }

    widths.into_iter().map(|value| value.max(0)).collect()
}

fn measure_table_cell_intrinsic(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    style: &ComputedStyle,
    container_width: i32,
) -> (i32, i32) {
    let font_size = font_size_of(style, ctx.root_font_size);
    let parent_font_size = parent_font_size_for(ctx, element, container_width);
    let padding = box_metrics(
        ctx,
        style,
        container_width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        "padding",
    );
    let border = border_metrics(
        ctx,
        style,
        container_width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
    );
    let extras = padding.left + padding.right + border.left + border.right;
    let min = table_intrinsic_content_width(
        ctx,
        element,
        style,
        "min",
        container_width,
        parent_font_size,
    );
    let max = table_intrinsic_content_width(
        ctx,
        element,
        style,
        "max",
        container_width,
        parent_font_size,
    );
    let specified = table_definite_width(ctx, element, style, container_width, parent_font_size);
    (
        (min + extras).max(specified.unwrap_or(0)).max(0),
        (max + extras)
            .max(min + extras)
            .max(specified.unwrap_or(0))
            .max(0),
    )
}

fn table_intrinsic_content_width(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    style: &ComputedStyle,
    mode: &str,
    container_width: i32,
    parent_font_size: i32,
) -> i32 {
    let tag = ctx.document.tag_name(element).unwrap_or("div");
    let specified = table_definite_width(ctx, element, style, container_width, parent_font_size);
    if specified.is_some() && tag != "td" && tag != "th" {
        return specified.unwrap_or(0);
    }
    if is_replaced_element(tag) {
        return parse_number(ctx.document.get_attribute(element, "width"))
            .unwrap_or(if tag == "img" { 180 } else { 220 });
    }

    let font_size = font_size_of(style, ctx.root_font_size);
    let text = normalize_text(&rendered_text_content(ctx.document, element));
    let text_width = if text.is_empty() {
        0
    } else if mode == "max" || style.get("white-space") == Some("nowrap") {
        measure_text(&text, style, font_size)
    } else {
        text.split_whitespace()
            .map(|word| measure_text(word, style, font_size))
            .max()
            .unwrap_or(0)
    };

    let mut block_max = 0;
    let mut inline_sum = 0;
    for child in composed_element_children(ctx.document, element) {
        let child_tag = ctx.document.tag_name(child).unwrap_or("div").to_string();
        if SKIPPED_TAGS.contains(&child_tag.as_str()) {
            continue;
        }
        let child_style = ctx.computed_style_for(child);
        let child_font_size = font_size_of(&child_style, ctx.root_font_size);
        let child_padding = box_metrics(
            ctx,
            &child_style,
            container_width,
            ctx.viewport.height,
            child_font_size,
            font_size,
            "padding",
        );
        let child_border = border_metrics(
            ctx,
            &child_style,
            container_width,
            ctx.viewport.height,
            child_font_size,
            font_size,
        );
        let child_extras =
            child_padding.left + child_padding.right + child_border.left + child_border.right;
        let child_width = table_intrinsic_content_width(
            ctx,
            child,
            &child_style,
            mode,
            container_width,
            font_size,
        ) + child_extras;
        let display = display_value(&child_style, &child_tag);
        let is_inline = matches!(display.as_str(), "inline" | "inline-block" | "inline-flex");
        if is_inline && mode == "max" {
            // max-content keeps all inline siblings on one unbroken line.
            inline_sum += child_width;
        } else {
            // min-content of an inline formatting context is the widest single
            // child: inline content wraps between items at soft-wrap
            // opportunities (whitespace/inter-element), so the floor is the
            // largest unbreakable item, never the sum. Block children always
            // contribute their own width here regardless of mode.
            block_max = block_max.max(child_width);
        }
    }

    12.max(text_width).max(inline_sum).max(block_max)
}

/// Above this many element descendants, a table cell skips the layout-based
/// height measure (a full dry-run layout of the subtree) and uses the cheap
/// text estimate instead. Real cells with structured content (Hacker News
/// comments/titles) are well under this; the cap only catches pathological
/// wrappers around large nested tables (Wikipedia navboxes/infoboxes) whose
/// dry-run layout would otherwise compound across nesting levels.
const CELL_LAYOUT_MEASURE_NODE_CAP: usize = 200;

/// True iff `element` has at least `cap` element descendants. Early-exits at
/// `cap`, so this is O(min(subtree, cap)) — cheap, no layout or style work.
fn subtree_element_count_at_least(document: &DocumentArena, element: NodeId, cap: usize) -> bool {
    let mut count = 0usize;
    let mut stack = vec![element];
    while let Some(node) = stack.pop() {
        for child in document.children(node) {
            if document.tag_name(child).is_some() {
                count += 1;
                if count >= cap {
                    return true;
                }
                stack.push(child);
            }
        }
    }
    false
}

/// Measure the content height of a cell's subtree by actually laying its
/// children out at `content_width` and discarding the produced nodes
/// (a dry run). This is the only way to get the *true* height of a cell that
/// contains block/table structure — the text-only `intrinsic_height_direct`
/// estimate collapses nested tables and multi-block content to a few lines.
/// Crucially it returns the same height the real `layout_table_cell` pass will
/// produce (both go through `layout_children`), so rows never overlap.
fn measure_cell_children_height(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    content_width: i32,
    depth: i32,
) -> i32 {
    let saved_nodes = ctx.nodes.len();
    let saved_boxes = ctx.element_box_order.len();
    let saved_max_x = ctx.max_x;
    let saved_max_y = ctx.max_y;
    let result = layout_children(ctx, element, 0, 0, content_width, depth + 1, None);
    // Roll back everything the dry run committed. `layout_children` only
    // mutates `nodes`/`max_x`/`max_y` at this scope (containing-block and
    // scroll-container stacks are pushed and popped by `layout_element`, so
    // they're already balanced on return).
    ctx.nodes.truncate(saved_nodes);
    truncate_element_boxes(ctx, saved_boxes);
    ctx.max_x = saved_max_x;
    ctx.max_y = saved_max_y;
    result.height
}

fn measure_table_cell_height(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    style: &ComputedStyle,
    outer_width: i32,
    depth: i32,
) -> (i32, i32) {
    let font_size = font_size_of(style, ctx.root_font_size);
    let padding = box_metrics(
        ctx,
        style,
        outer_width,
        ctx.viewport.height,
        font_size,
        ctx.root_font_size,
        "padding",
    );
    let border = border_metrics(
        ctx,
        style,
        outer_width,
        ctx.viewport.height,
        font_size,
        ctx.root_font_size,
    );
    let content_width =
        (outer_width - padding.left - padding.right - border.left - border.right).max(0);
    let tag = ctx.document.tag_name(element).unwrap_or("td");
    // A cell with element children (block/table structure, or a nested table
    // like Hacker News uses) must be measured by really laying it out; the
    // text-only estimate would collapse it. Pure-text cells keep the cheap
    // text-line estimate, which matches how they paint.
    //
    // BUT the layout-based measure is a dry run of the cell's whole subtree, so
    // for a cell wrapping a large/nested table (Wikipedia infoboxes and
    // navboxes nest tables hundreds of cells deep) it compounds across levels
    // and the layout never finishes. Cells above a subtree-size threshold fall
    // back to the cheap text estimate — they may be sized slightly loosely, but
    // layout stays linear and the page renders.
    let content_height = if has_element_children(ctx.document, element) {
        if subtree_element_count_at_least(ctx.document, element, CELL_LAYOUT_MEASURE_NODE_CAP) {
            intrinsic_height_direct(ctx, element, tag, content_width, style, false)
        } else {
            measure_cell_children_height(ctx, element, content_width, depth).max(
                intrinsic_height_direct(ctx, element, tag, content_width, style, true),
            )
        }
    } else {
        intrinsic_height_direct(ctx, element, tag, content_width, style, false)
    };
    let explicit_height = resolve_length(
        style.get("height"),
        outer_width,
        ctx.viewport.height,
        font_size,
        ctx.root_font_size,
        ctx.root_font_size,
        length_policy("height", true),
    );
    let natural_outer_height =
        content_height + padding.top + padding.bottom + border.top + border.bottom;
    (
        natural_outer_height.max(explicit_height.unwrap_or(0)),
        content_height,
    )
}

fn distribute_row_span_heights(rows: &mut [TableRow], cells: &[TableCell], spacing: i32) {
    for cell in cells {
        if cell.row_span <= 1 {
            continue;
        }
        let start = cell.row_index;
        let end = (start + cell.row_span).min(rows.len());
        if start >= end {
            continue;
        }
        let current = rows[start..end].iter().map(|row| row.height).sum::<i32>()
            + spacing * (end - start).saturating_sub(1) as i32;
        if current >= cell.measured_height {
            continue;
        }
        let add = (cell.measured_height - current) / (end - start) as i32;
        for row in &mut rows[start..end] {
            row.height += add;
        }
    }
}

fn layout_table_cell(ctx: &mut LayoutContext<'_>, cell: &TableCell, rect: LayoutRect, depth: i32) {
    let style = &cell.style;
    let font_size = font_size_of(style, ctx.root_font_size);
    let parent_font_size = parent_font_size_for(ctx, cell.element, rect.width);
    let padding = box_metrics(
        ctx,
        style,
        rect.width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        "padding",
    );
    let border = border_metrics(
        ctx,
        style,
        rect.width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
    );
    let content_x = rect.x + border.left + padding.left;
    let content_width =
        (rect.width - padding.left - padding.right - border.left - border.right).max(0);
    let available_content_height =
        (rect.height - padding.top - padding.bottom - border.top - border.bottom).max(0);
    let align = style.get("vertical-align").unwrap_or("top");
    let offset = match align {
        "middle" => ((available_content_height - cell.measured_content_height) / 2).max(0),
        "bottom" => (available_content_height - cell.measured_content_height).max(0),
        _ => 0,
    };
    let content_y = rect.y + border.top + padding.top + offset;

    if has_element_children(ctx.document, cell.element) {
        layout_children(
            ctx,
            cell.element,
            content_x,
            content_y,
            content_width,
            depth + 1,
            None,
        );
    }
    add_layout_node(ctx, cell.element, rect, depth, style);
}

fn add_layout_node(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    rect: LayoutRect,
    depth: i32,
    style: &ComputedStyle,
) {
    let tag = ctx.document.tag_name(element).unwrap_or("div").to_string();
    record_element_box(ctx, element, rect);
    if should_create_node(ctx, element, &tag, rect, style) {
        let node = make_node(ctx, element, rect, depth, style, &tag);
        ctx.nodes.push(node);
    }
    ctx.max_y = ctx.max_y.max(rect.y + rect.height);
    ctx.max_x = ctx.max_x.max(rect.x + rect.width);
}

fn table_specified_width(
    ctx: &LayoutContext<'_>,
    element: NodeId,
    style: &ComputedStyle,
    container_width: i32,
    parent_font_size: i32,
) -> Option<i32> {
    parse_table_length(
        ctx.document.get_attribute(element, "width"),
        container_width,
        parent_font_size,
        ctx.root_font_size,
    )
    .or_else(|| {
        parse_table_length(
            style.get("width"),
            container_width,
            parent_font_size,
            ctx.root_font_size,
        )
    })
}

fn is_percentage_length(value: Option<&str>) -> bool {
    value.map(|v| v.trim().ends_with('%')).unwrap_or(false)
}

/// Like `table_specified_width` but ignores percentage widths. Intrinsic
/// (min/max-content) sizing must not be driven by a percentage: a
/// `width:100%` table contributes only its *content's* intrinsic width, and
/// the percentage is resolved against the real container later during layout.
/// Treating `width:100%` as a definite pixel width made every nested
/// `width:100%` table (e.g. Wikipedia cladograms) pin its column to the full
/// container width, so each nesting level re-inflated to the outer width and
/// cascaded off-screen instead of shrinking.
fn table_definite_width(
    ctx: &LayoutContext<'_>,
    element: NodeId,
    style: &ComputedStyle,
    container_width: i32,
    parent_font_size: i32,
) -> Option<i32> {
    let attr = ctx.document.get_attribute(element, "width");
    if !is_percentage_length(attr) {
        if let Some(width) =
            parse_table_length(attr, container_width, parent_font_size, ctx.root_font_size)
        {
            return Some(width);
        }
    }
    let css = style.get("width");
    if is_percentage_length(css) {
        return None;
    }
    parse_table_length(css, container_width, parent_font_size, ctx.root_font_size)
}

fn parse_table_length(
    value: Option<&str>,
    container_width: i32,
    font_size: i32,
    root_font_size: i32,
) -> Option<i32> {
    resolve_length(
        value,
        container_width,
        DEFAULT_VIEWPORT_HEIGHT,
        font_size,
        font_size,
        root_font_size,
        length_policy("width", true),
    )
}

fn caption_side(ctx: &mut LayoutContext<'_>, caption: NodeId, width: i32) -> String {
    let style = ctx.computed_style_for(caption);
    let _ = width;
    style
        .get("caption-side")
        .unwrap_or("top")
        .to_ascii_lowercase()
}

fn parse_span(value: Option<&str>, fallback: usize, allow_zero: bool) -> usize {
    let Some(value) = value else {
        return fallback;
    };
    let Ok(parsed) = value.parse::<usize>() else {
        return fallback;
    };
    if allow_zero && parsed == 0 {
        return 0;
    }
    parsed.clamp(1, 1_000)
}

fn table_columns_width(widths: &[i32], spacing: i32) -> i32 {
    widths.iter().sum::<i32>() + spacing * widths.len().saturating_sub(1) as i32
}

fn span_width(widths: &[i32], start: usize, span: usize, spacing: i32) -> i32 {
    let end = (start + span).min(widths.len());
    widths[start..end].iter().sum::<i32>() + spacing * end.saturating_sub(start + 1) as i32
}

fn span_height(rows: &[TableRow], start: usize, span: usize, spacing: i32) -> i32 {
    let end = (start + span).min(rows.len());
    rows[start..end].iter().map(|row| row.height).sum::<i32>()
        + spacing * end.saturating_sub(start + 1) as i32
}

fn column_positions(x: i32, widths: &[i32], spacing: i32) -> Vec<i32> {
    let mut cursor = x;
    let mut positions = Vec::with_capacity(widths.len());
    for width in widths {
        positions.push(cursor);
        cursor += *width + spacing;
    }
    positions
}

fn display_value(style: &ComputedStyle, tag: &str) -> String {
    style
        .get("display")
        .unwrap_or_else(|| default_display(tag))
        .to_string()
}

fn visible_children(ctx: &mut LayoutContext<'_>, parent: NodeId) -> Vec<NodeId> {
    composed_element_children(ctx.document, parent)
        .into_iter()
        .filter(|child| {
            let Some(tag) = ctx.document.tag_name(*child) else {
                return false;
            };
            if SKIPPED_TAGS.contains(&tag) {
                return false;
            }
            !is_removed_from_layout(ctx.document, *child, &ctx.computed_style_for(*child))
        })
        .collect()
}

fn flow_children(ctx: &mut LayoutContext<'_>, parent: NodeId) -> Vec<NodeId> {
    let started = std::time::Instant::now();
    let result = visible_children(ctx, parent);
    ctx.flow_children_us
        .set(ctx.flow_children_us.get() + started.elapsed().as_micros() as u64);
    ctx.flow_children_count
        .set(ctx.flow_children_count.get() + 1);
    result
}

fn composed_element_children(document: &DocumentArena, parent: NodeId) -> Vec<NodeId> {
    composed_children(document, parent)
        .into_iter()
        .filter(|child| document.node(*child).is_element())
        .collect()
}

fn composed_children(document: &DocumentArena, parent: NodeId) -> Vec<NodeId> {
    if is_slot_element(document, parent) {
        let assigned = assigned_nodes_for_slot(document, parent);
        if !assigned.is_empty() {
            return assigned;
        }
        return document.children(parent);
    }

    if let Some(shadow_root) = document.node(parent).shadow_root {
        return document.children(shadow_root);
    }

    document.children(parent)
}

fn is_slot_element(document: &DocumentArena, node: NodeId) -> bool {
    document.tag_name(node) == Some("slot")
}

fn slot_host(document: &DocumentArena, slot: NodeId) -> Option<NodeId> {
    let mut current = document.parent(slot);
    while let Some(node) = current {
        if let Some(host) = document.node(node).shadow_host {
            return Some(host);
        }
        current = document.parent(node);
    }
    None
}

fn slot_name(document: &DocumentArena, slot: NodeId) -> &str {
    document.get_attribute(slot, "name").unwrap_or("")
}

fn slottable_name(document: &DocumentArena, node: NodeId) -> Option<&str> {
    match &document.node(node).kind {
        steer_dom::NodeKind::Element { .. } => {
            Some(document.get_attribute(node, "slot").unwrap_or(""))
        }
        steer_dom::NodeKind::Text(_) => Some(""),
        _ => None,
    }
}

fn assigned_nodes_for_slot(document: &DocumentArena, slot: NodeId) -> Vec<NodeId> {
    let Some(host) = slot_host(document, slot) else {
        return Vec::new();
    };
    let name = slot_name(document, slot);
    document
        .children(host)
        .into_iter()
        .filter(|child| slottable_name(document, *child) == Some(name))
        .collect()
}

fn box_metrics(
    ctx: &LayoutContext<'_>,
    style: &ComputedStyle,
    container_width: i32,
    container_height: i32,
    font_size: i32,
    parent_font_size: i32,
    prefix: &str,
) -> Edges {
    let started = std::time::Instant::now();
    let allow_auto = prefix == "margin";
    // Static keys eliminate eight `format!()` allocations per call.
    // With ~9 999 box-metric calls per python.org-class layout, that's
    // ~80 000 strings the allocator no longer has to mint and free.
    let (top_key, right_key, bottom_key, left_key) = match prefix {
        "margin" => ("margin-top", "margin-right", "margin-bottom", "margin-left"),
        "padding" => (
            "padding-top",
            "padding-right",
            "padding-bottom",
            "padding-left",
        ),
        _ => unreachable!("box_metrics only supports margin/padding"),
    };
    let result = Edges {
        top: resolve_length(
            style.get(top_key),
            container_width,
            container_height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy(top_key, allow_auto),
        )
        .unwrap_or(0),
        right: resolve_length(
            style.get(right_key),
            container_width,
            container_height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy(right_key, allow_auto),
        )
        .unwrap_or(0),
        bottom: resolve_length(
            style.get(bottom_key),
            container_width,
            container_height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy(bottom_key, allow_auto),
        )
        .unwrap_or(0),
        left: resolve_length(
            style.get(left_key),
            container_width,
            container_height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy(left_key, allow_auto),
        )
        .unwrap_or(0),
    };
    ctx.box_metrics_us
        .set(ctx.box_metrics_us.get() + started.elapsed().as_micros() as u64);
    ctx.box_metrics_count.set(ctx.box_metrics_count.get() + 1);
    result
}

fn border_metrics(
    ctx: &LayoutContext<'_>,
    style: &ComputedStyle,
    container_width: i32,
    container_height: i32,
    font_size: i32,
    parent_font_size: i32,
) -> Edges {
    let border_side = |side: &str| -> i32 {
        let style_value = style
            .get(&format!("border-{side}-style"))
            .or_else(|| style.get("border-style"))
            .unwrap_or("none");
        if matches!(style_value, "none" | "hidden") {
            return 0;
        }
        resolve_length(
            style
                .get(&format!("border-{side}-width"))
                .or_else(|| style.get("border-width")),
            container_width,
            container_height,
            font_size,
            parent_font_size,
            ctx.root_font_size,
            length_policy(&format!("border-{side}-width"), false),
        )
        .unwrap_or(0)
    };

    Edges {
        top: border_side("top"),
        right: border_side("right"),
        bottom: border_side("bottom"),
        left: border_side("left"),
    }
}

fn auto_margin_offsets(
    style: &ComputedStyle,
    available_width: i32,
    rect_width: i32,
    margin: Edges,
) -> Edges {
    let left_auto = style.get("margin-left").unwrap_or("") == "auto";
    let right_auto = style.get("margin-right").unwrap_or("") == "auto";
    let free = (available_width - rect_width - margin.left - margin.right).max(0);
    let (left, right) = if left_auto && right_auto {
        (free / 2, free / 2)
    } else if left_auto {
        (free, margin.right)
    } else {
        (margin.left, if right_auto { free } else { margin.right })
    };
    Edges {
        left,
        right,
        top: margin.top,
        bottom: margin.bottom,
    }
}

#[allow(clippy::too_many_arguments)]
fn positioned_rect(
    ctx: &LayoutContext<'_>,
    element: NodeId,
    style: &ComputedStyle,
    width: i32,
    explicit_height: Option<i32>,
    parent_x: i32,
    parent_y: i32,
    parent_width: i32,
) -> LayoutRect {
    let containing_block = if style.get("position") == Some("fixed") {
        None
    } else {
        current_containing_block(ctx, element)
    };
    let base_x = if style.get("position") == Some("fixed") {
        0
    } else {
        containing_block.map(|item| item.x).unwrap_or(parent_x)
    };
    let base_y = if style.get("position") == Some("fixed") {
        ctx.chrome_height
    } else {
        containing_block.map(|item| item.y).unwrap_or(parent_y)
    };
    let base_width = if style.get("position") == Some("fixed") {
        ctx.viewport.width
    } else {
        containing_block
            .map(|item| item.width)
            .unwrap_or(parent_width)
    };
    let base_height = if style.get("position") == Some("fixed") {
        ctx.viewport.height
    } else {
        containing_block
            .map(|item| item.height)
            .unwrap_or(ctx.viewport.height)
    };
    let font_size = font_size_of(style, ctx.root_font_size);
    let parent_font_size = font_size;
    // Insets may still be percentages (deferred from cascade) — resolve
    // against the containing block, matching CSS 2.1 §10.1 / CSS Position.
    let left = resolve_length(
        style.get("left"),
        base_width,
        base_height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("left", true),
    );
    let right = resolve_length(
        style.get("right"),
        base_width,
        base_height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("right", true),
    );
    let top = resolve_length(
        style.get("top"),
        base_width,
        base_height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("top", true),
    );
    let bottom = resolve_length(
        style.get("bottom"),
        base_width,
        base_height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy("bottom", true),
    );

    LayoutRect {
        x: if let Some(left) = left {
            base_x + left
        } else if let Some(right) = right {
            base_x + base_width - right - width
        } else {
            base_x
        },
        y: if let Some(top) = top {
            base_y + top
        } else if let Some(bottom) = bottom {
            base_y + base_height - bottom - explicit_height.unwrap_or(0)
        } else {
            base_y
        },
        width,
        height: explicit_height.unwrap_or(0),
    }
}

fn current_containing_block(ctx: &LayoutContext<'_>, element: NodeId) -> Option<ContainingBlock> {
    ctx.containing_blocks.iter().rev().copied().find(|block| {
        block
            .element
            .map(|ancestor| contains_element(ctx.document, ancestor, element))
            .unwrap_or(true)
    })
}

fn current_scroll_container(ctx: &LayoutContext<'_>) -> Option<ScrollContainer> {
    ctx.scroll_containers.last().copied()
}

fn justify_content_layout(
    justify_content: &str,
    width: i32,
    line_width: i32,
    item_count: usize,
) -> (i32, i32) {
    let free = (width - line_width).max(0);
    match justify_content {
        "center" => (free / 2, 0),
        "flex-end" | "end" | "right" => (free, 0),
        "space-between" if item_count > 1 => (0, free / (item_count - 1) as i32),
        "space-around" if item_count > 0 => {
            (free / item_count as i32 / 2, free / item_count as i32)
        }
        "space-evenly" if item_count > 0 => (
            free / (item_count + 1) as i32,
            free / (item_count + 1) as i32,
        ),
        _ => (0, 0),
    }
}

fn cross_axis_offset(align: &str, row_height: i32, item_height: i32) -> i32 {
    let free = (row_height - item_height).max(0);
    match align {
        "center" => free / 2,
        "flex-end" | "end" => free,
        _ => 0,
    }
}

fn shift_nodes(ctx: &mut LayoutContext<'_>, start: usize, end: usize, dx: i32, dy: i32) {
    for node in ctx.nodes[start..end].iter_mut() {
        node.rect.x += dx;
        node.rect.y += dy;
        ctx.max_x = ctx.max_x.max(node.rect.x + node.rect.width);
        ctx.max_y = ctx.max_y.max(node.rect.y + node.rect.height);
    }
}

fn record_element_box(ctx: &mut LayoutContext<'_>, element: NodeId, rect: LayoutRect) {
    let index = element.0 as usize;
    if index >= ctx.element_boxes.len() {
        ctx.element_boxes.resize(index + 1, None);
    }
    ctx.element_boxes[index] = Some(rect);
    ctx.element_box_order.push(element);
}

fn truncate_element_boxes(ctx: &mut LayoutContext<'_>, order_len: usize) {
    for element in ctx.element_box_order.drain(order_len..) {
        if let Some(slot) = ctx.element_boxes.get_mut(element.0 as usize) {
            *slot = None;
        }
    }
}

fn shift_element_boxes(ctx: &mut LayoutContext<'_>, start: usize, end: usize, dx: i32, dy: i32) {
    for index in start..end {
        let element = ctx.element_box_order[index];
        if let Some(rect) = ctx
            .element_boxes
            .get_mut(element.0 as usize)
            .and_then(Option::as_mut)
        {
            rect.x += dx;
            rect.y += dy;
            ctx.max_x = ctx.max_x.max(rect.x + rect.width);
            ctx.max_y = ctx.max_y.max(rect.y + rect.height);
        }
    }
}

fn is_inline_flow_display(display: &str) -> bool {
    matches!(display, "inline" | "inline-block" | "inline-flex")
}

fn flow_margin_for_element(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    style: &ComputedStyle,
    container_width: i32,
    property: &str,
) -> i32 {
    let font_size = font_size_of(style, ctx.root_font_size);
    let parent_font_size = if let Some(parent) = ctx.document.parent(element) {
        if ctx.document.node(parent).is_element() {
            let parent_style = ctx.computed_style_for(parent);
            font_size_of(&parent_style, ctx.root_font_size)
        } else {
            ctx.root_font_size
        }
    } else {
        ctx.root_font_size
    };
    resolve_length(
        style.get(property),
        container_width,
        ctx.viewport.height,
        font_size,
        parent_font_size,
        ctx.root_font_size,
        length_policy(property, true),
    )
    .unwrap_or(0)
}

fn is_removed_from_layout(
    document: &DocumentArena,
    element: NodeId,
    style: &ComputedStyle,
) -> bool {
    if document.has_attribute(element, "hidden") {
        return true;
    }
    matches!(style.get("display"), Some("none"))
        || matches!(style.get("visibility"), Some("collapse"))
}

fn creates_block_formatting_context(
    tag: &str,
    display: &str,
    style: &ComputedStyle,
    position: &str,
) -> bool {
    if matches!(tag, "body" | "html") {
        return true;
    }
    if display.contains("flex") || display.contains("grid") || display.contains("table") {
        return true;
    }
    if matches!(display, "inline-block" | "flow-root") {
        return true;
    }
    if matches!(position, "absolute" | "fixed") {
        return true;
    }
    if float_side_of(style, position).is_some() {
        return true;
    }
    establishes_overflow_bfc(style)
}

fn clips_overflow_x(style: &ComputedStyle) -> bool {
    matches!(
        style
            .get("overflow-x")
            .or_else(|| style.get("overflow"))
            .unwrap_or("visible"),
        "auto" | "scroll" | "hidden" | "clip"
    )
}

fn clips_overflow_y(style: &ComputedStyle) -> bool {
    matches!(
        style
            .get("overflow-y")
            .or_else(|| style.get("overflow"))
            .unwrap_or("visible"),
        "auto" | "scroll" | "hidden" | "clip"
    )
}

fn is_scroll_container_style(style: &ComputedStyle) -> bool {
    clips_overflow_x(style) || clips_overflow_y(style)
}

fn establishes_overflow_bfc(style: &ComputedStyle) -> bool {
    is_scroll_container_style(style)
}

fn float_side_of(style: &ComputedStyle, position: &str) -> Option<FloatSide> {
    if matches!(position, "absolute" | "fixed") {
        return None;
    }
    match style.get("float").unwrap_or("none") {
        "left" => Some(FloatSide::Left),
        "right" => Some(FloatSide::Right),
        _ => None,
    }
}

fn prune_floats(active_floats: &mut Vec<ActiveFloat>, y: i32) {
    active_floats.retain(|item| item.bottom > y);
}

fn float_band_at(base_x: i32, width: i32, active_floats: &[ActiveFloat], y: i32) -> FloatBand {
    let mut left_offset = 0;
    let mut right_offset = 0;
    let mut max_bottom = y;
    for item in active_floats {
        if item.bottom <= y || item.y > y {
            continue;
        }
        max_bottom = max_bottom.max(item.bottom);
        match item.side {
            FloatSide::Left => left_offset = left_offset.max(item.x + item.width - base_x),
            FloatSide::Right => right_offset = right_offset.max(base_x + width - item.x),
        }
    }
    FloatBand {
        x: base_x + left_offset,
        available_width: (width - left_offset - right_offset).max(0),
        max_bottom,
    }
}

fn cleared_cursor_y(active_floats: &[ActiveFloat], clear: Option<&str>, y: i32) -> i32 {
    let value = clear.unwrap_or("none").to_ascii_lowercase();
    if value == "none" {
        return y;
    }
    let mut next = y;
    for item in active_floats {
        if item.bottom <= next {
            continue;
        }
        if value == "both"
            || (value == "left" && item.side == FloatSide::Left)
            || (value == "right" && item.side == FloatSide::Right)
        {
            next = next.max(item.bottom);
        }
    }
    next
}

fn collapsed_margin_size(margins: &[i32]) -> i32 {
    let positive = margins
        .iter()
        .copied()
        .filter(|value| *value > 0)
        .max()
        .unwrap_or(0);
    let negative = margins
        .iter()
        .copied()
        .filter(|value| *value < 0)
        .min()
        .unwrap_or(0);
    positive + negative
}

fn collapsed_margin_overlap(previous: i32, next: i32) -> i32 {
    previous + next - collapsed_margin_size(&[previous, next])
}

fn empty_layout() -> LayoutResult {
    LayoutResult {
        height: 0,
        width: 0,
        content_height: 0,
        first_margin_top: None,
        last_margin_bottom: None,
    }
}

#[derive(Debug, Clone, Copy)]
struct LengthResolvePolicy<'a> {
    property: &'a str,
    allow_auto: bool,
}

const fn length_policy(property: &str, allow_auto: bool) -> LengthResolvePolicy<'_> {
    LengthResolvePolicy {
        property,
        allow_auto,
    }
}

/// Resolve a block-axis size (`height` / `min-height` / `max-height`).
///
/// A bare percentage resolves against the containing block's *definite*
/// content height (`cb_definite_height`); when that height is indefinite
/// (`None`), the percentage computes to `auto` (returns `None`) per CSS
/// 2.1 §10.5 — the rule that stops `height:100%` from stretching a box
/// to the viewport when its parent has no set height. Every other unit
/// (`px`, `vh`, `em`, `rem`, `calc()`) is delegated to `resolve_length`
/// with the viewport as the `vh` basis, so viewport units keep working.
fn resolve_block_size(
    value: Option<&str>,
    cb_definite_height: Option<i32>,
    viewport_height: i32,
    font_size: i32,
    parent_font_size: i32,
    root_font_size: i32,
    policy: LengthResolvePolicy<'_>,
) -> Option<i32> {
    if let Some(trimmed) = value.map(str::trim).filter(|value| !value.is_empty()) {
        if let Some(percent) = trimmed
            .strip_suffix('%')
            .and_then(|number| number.trim().parse::<f32>().ok())
        {
            return cb_definite_height
                .map(|height| ((height as f32) * percent / 100.0).round() as i32);
        }
    }
    resolve_length(
        value,
        viewport_height,
        viewport_height,
        font_size,
        parent_font_size,
        root_font_size,
        policy,
    )
}

fn resolve_length(
    value: Option<&str>,
    container_width: i32,
    container_height: i32,
    font_size: i32,
    parent_font_size: i32,
    root_font_size: i32,
    policy: LengthResolvePolicy<'_>,
) -> Option<i32> {
    let value = value.map(str::trim)?;
    if value.is_empty() {
        return None;
    }
    match value {
        "auto" if policy.allow_auto => return None,
        "none" => return None,
        "thin" => return Some(1),
        "medium" => return Some(3),
        "thick" => return Some(5),
        _ => {}
    }
    if value == "0" {
        return Some(0);
    }

    // Almost every CSS value reaching this hot path is already
    // lowercase ("16px", "1.5rem", "100%"). Skipping the
    // `to_ascii_lowercase()` allocation in the common case is the
    // single biggest savings inside `resolve_length` — at ~30
    // resolve_length calls per element × 5 000 elements per layout,
    // each saved alloc is a 50–100 ns cliff per call.
    let needs_lowercase = value.bytes().any(|byte| byte.is_ascii_uppercase());
    let lower_buf;
    let lower: &str = if needs_lowercase {
        lower_buf = value.to_ascii_lowercase();
        lower_buf.as_str()
    } else {
        value
    };
    if lower.starts_with("calc(")
        || lower.starts_with("min(")
        || lower.starts_with("max(")
        || lower.starts_with("clamp(")
    {
        return resolve_length_expression(
            value,
            policy.property,
            LengthResolutionContext {
                viewport_width: container_width.max(1) as f32,
                viewport_height: container_height.max(1) as f32,
                container_width: container_width.max(1) as f32,
                container_height: container_height.max(1) as f32,
                font_size: font_size.max(1) as f32,
                parent_font_size: parent_font_size.max(1) as f32,
                root_font_size: root_font_size.max(1) as f32,
                percentage_base: None,
            },
        )
        .map(|value| value.round() as i32);
    }
    let base = if policy.property.contains("height") || matches!(policy.property, "top" | "bottom")
    {
        container_height.max(1)
    } else {
        container_width.max(1)
    };

    if let Some(raw) = lower.strip_suffix("px") {
        return raw
            .trim()
            .parse::<f32>()
            .ok()
            .map(|number| number.round() as i32);
    }
    if let Some(raw) = lower.strip_suffix('%') {
        return raw
            .trim()
            .parse::<f32>()
            .ok()
            .map(|number| ((base as f32) * number / 100.0).round() as i32);
    }
    if let Some(raw) = lower.strip_suffix("rem") {
        return raw
            .trim()
            .parse::<f32>()
            .ok()
            .map(|number| ((root_font_size as f32) * number).round() as i32);
    }
    if let Some(raw) = lower.strip_suffix("em") {
        return raw
            .trim()
            .parse::<f32>()
            .ok()
            .map(|number| ((parent_font_size as f32) * number).round() as i32);
    }
    if let Some(raw) = lower.strip_suffix("vw") {
        return raw
            .trim()
            .parse::<f32>()
            .ok()
            .map(|number| ((container_width as f32) * number / 100.0).round() as i32);
    }
    if let Some(raw) = lower.strip_suffix("vh") {
        return raw
            .trim()
            .parse::<f32>()
            .ok()
            .map(|number| ((container_height as f32) * number / 100.0).round() as i32);
    }
    lower.parse::<f32>().ok().map(|number| {
        let _ = font_size;
        number.round() as i32
    })
}

fn parse_px(value: Option<&str>) -> Option<i32> {
    value.and_then(|raw| {
        let text = raw.trim();
        if text == "0" {
            Some(0)
        } else {
            text.strip_suffix("px")
                .and_then(|value| value.trim().parse::<f32>().ok())
                .map(|number| number.round() as i32)
        }
    })
}

fn font_size_of(style: &ComputedStyle, root_font_size: i32) -> i32 {
    resolve_length(
        style.get("font-size"),
        DEFAULT_VIEWPORT_WIDTH,
        DEFAULT_VIEWPORT_HEIGHT,
        root_font_size,
        root_font_size,
        root_font_size,
        length_policy("font-size", false),
    )
    .unwrap_or(16)
}

fn line_height_of(style: &ComputedStyle, font_size: i32) -> i32 {
    match style.get("line-height").unwrap_or("normal") {
        "normal" => normal_line_height(font_request(style, font_size)).ceil() as i32,
        value => parse_px(Some(value)).unwrap_or(((font_size as f32) * 1.2).ceil() as i32),
    }
}

fn measure_text(text: &str, style: &ComputedStyle, font_size: i32) -> i32 {
    if text.is_empty() {
        return 0;
    }
    text_advance(font_request(style, font_size), text).ceil() as i32
}

fn text_layout_metrics_traced(
    ctx: Option<&LayoutContext<'_>>,
    text: &str,
    style: &ComputedStyle,
    font_size: i32,
    available_width: i32,
) -> (i32, i32) {
    let started = ctx.map(|_| std::time::Instant::now());
    let result = text_layout_metrics_inner(text, style, font_size, available_width);
    if let (Some(ctx), Some(started)) = (ctx, started) {
        ctx.text_layout_us
            .set(ctx.text_layout_us.get() + started.elapsed().as_micros() as u64);
        ctx.text_layout_count.set(ctx.text_layout_count.get() + 1);
    }
    result
}

fn text_layout_metrics_inner(
    text: &str,
    style: &ComputedStyle,
    font_size: i32,
    available_width: i32,
) -> (i32, i32) {
    if text.is_empty() {
        return (0, 0);
    }
    let white_space = style.get("white-space").unwrap_or("normal");
    let normalized = normalize_text_for_white_space(text, white_space);
    if normalized.is_empty() {
        return (0, 0);
    }

    if white_space == "pre" {
        let lines = normalized.lines().collect::<Vec<_>>();
        let width = lines
            .iter()
            .map(|line| measure_text(line, style, font_size))
            .max()
            .unwrap_or(0);
        return (width.max(0), lines.len().max(1) as i32);
    }

    if matches!(white_space, "pre-wrap" | "break-spaces") {
        let chars_per_line =
            ((available_width.max(1) as f32) / (font_size.max(1) as f32 * 0.55)).floor() as i32;
        let chars_per_line = chars_per_line.max(1);
        let lines = normalized.lines().collect::<Vec<_>>();
        let width = lines
            .iter()
            .map(|line| measure_text(line, style, font_size).min(available_width.max(0)))
            .max()
            .unwrap_or(0);
        let line_count = lines
            .iter()
            .map(|line| {
                ((line.chars().count() as i32).max(1) + chars_per_line - 1) / chars_per_line
            })
            .sum::<i32>()
            .max(1);
        return (width, line_count);
    }

    if white_space == "nowrap" {
        return (measure_text(&normalized, style, font_size), 1);
    }

    let chars_per_line = (((available_width.max(1) as f32) / (font_size.max(1) as f32 * 0.55))
        .floor() as i32)
        .max(12);
    let line_count =
        ((normalized.chars().count() as i32).max(1) + chars_per_line - 1) / chars_per_line;
    let width = measure_text(&normalized, style, font_size).min(available_width.max(0));
    (width, line_count.max(1))
}

fn font_request<'a>(style: &'a ComputedStyle, font_size: i32) -> FontRequest<'a> {
    FontRequest {
        families: style.get("font-family").unwrap_or("sans-serif"),
        size_px: font_size.max(1) as f32,
        weight: font_weight_of(style.get("font-weight")),
        style: FontStyle::from_css(style.get("font-style").unwrap_or("normal")),
        letter_spacing: spacing_px(style.get("letter-spacing")),
        word_spacing: spacing_px(style.get("word-spacing")),
    }
}

fn font_weight_of(value: Option<&str>) -> u16 {
    match value.unwrap_or("400").trim() {
        "normal" => 400,
        "bold" => 700,
        raw => raw.parse::<u16>().unwrap_or(400),
    }
}

fn spacing_px(value: Option<&str>) -> f32 {
    match value.unwrap_or("normal").trim() {
        "normal" => 0.0,
        raw => parse_px(Some(raw)).unwrap_or(0) as f32,
    }
}

fn make_node(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    rect: LayoutRect,
    depth: i32,
    style: &ComputedStyle,
    tag: &str,
) -> LayoutNode {
    let role = implicit_role(ctx.document, element);
    let actionable = is_actionable(ctx.document, element, tag, role.as_deref());
    LayoutNode {
        id: ctx.next_id(),
        kind: NodeKind::Page,
        selector: safe_selector(ctx.document, element).unwrap_or_default(),
        tag_name: tag.to_string(),
        text: display_text_with_generated(ctx, element, tag, style),
        rect,
        dom_node_id: Some(element.0),
        z_index: css_z_index(style.get("z-index"), depth, tag, role.as_deref()),
        stacking_z_index: stacking_z_index(style),
        clips_descendants: is_scroll_container_style(style),
        viewport_anchored: false,
        actionable,
        visible: !matches!(style.get("visibility"), Some("hidden" | "collapse")),
    }
}

/// CSS-spec stacking level for an element. Only positioned elements
/// (position != static) participate in z-index ordering; for static
/// elements we treat the level as 0 so they sit beneath any positioned
/// overlay regardless of DOM depth. The depth-and-priority `z_index`
/// field above is kept separate because chrome and actionability sort
/// still rely on it; mixing the two breaks `elementFromPoint` for
/// modal/dropdown overlays where a positioned z-index:5 button must
/// win over a non-positioned section ancestor.
fn stacking_z_index(style: &ComputedStyle) -> i32 {
    let position = style.get("position").unwrap_or("static");
    if position == "static" {
        return 0;
    }
    let raw = style.get("z-index").unwrap_or("auto").trim();
    if raw.is_empty() || raw.eq_ignore_ascii_case("auto") {
        return 0;
    }
    raw.parse::<i32>().ok().unwrap_or(0)
}

fn should_create_node(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    tag: &str,
    rect: LayoutRect,
    style: &ComputedStyle,
) -> bool {
    if rect.width <= 0 || rect.height <= 0 {
        return false;
    }
    if matches!(tag, "html" | "body") {
        return false;
    }
    if tag == "slot" && !composed_element_children(ctx.document, element).is_empty() {
        return false;
    }
    if is_actionable(
        ctx.document,
        element,
        tag,
        implicit_role(ctx.document, element).as_deref(),
    ) {
        return true;
    }
    if ctx.document.has_attribute(element, "id") {
        return true;
    }
    if !matches!(style.get("width"), None | Some("auto"))
        || !matches!(style.get("height"), None | Some("auto"))
    {
        return true;
    }
    if is_replaced_element(tag) || tag == "table" {
        return true;
    }
    if !display_text_with_generated(ctx, element, tag, style)
        .trim()
        .is_empty()
    {
        return true;
    }
    style.get("background-color").unwrap_or("rgba(0, 0, 0, 0)") != "rgba(0, 0, 0, 0)"
        || style.get("border-style").unwrap_or("none") != "none"
        || style.get("box-shadow").unwrap_or("none") != "none"
}

fn is_actionable(document: &DocumentArena, element: NodeId, tag: &str, role: Option<&str>) -> bool {
    if tag == "a" && document.get_attribute(element, "href").is_some() {
        return true;
    }
    if matches!(tag, "button" | "label" | "select" | "textarea") {
        return true;
    }
    if tag == "input" && document.get_attribute(element, "type") != Some("hidden") {
        return true;
    }
    if matches!(role, Some("button" | "link" | "textbox" | "combobox")) {
        return true;
    }
    document.has_attribute(element, "onclick")
}

/// CSS spec default for replaced elements (img / canvas / iframe / video)
/// when no other sizing source applies — `attr=width/height`, CSS
/// `width/height`, or intrinsic content. From CSS 2.1 §10.3.2 and the
/// HTML spec on iframe/canvas/video sizing.
const REPLACED_ELEMENT_DEFAULT_WIDTH: i32 = 300;
const REPLACED_ELEMENT_DEFAULT_HEIGHT: i32 = 150;

/// Default content width for a text `<input>` or `<textarea>` derived from
/// its `size`/`cols` attribute, in CSS px. Returns `None` for elements that
/// are not size-driven form controls (non-text inputs size by their own
/// content/label, which the generic shrink-to-fit path already handles).
///
/// Mirrors the browser UA rule: width ≈ characters × average glyph advance
/// (+ caret room for single-line inputs). We approximate the font's average
/// character advance with the advance of "0", which is close to most
/// proportional fonts' mean and gives a default text input ≈150px (vs the
/// ~12px the empty-content path produced before).
fn form_control_content_width(
    ctx: &LayoutContext<'_>,
    element: NodeId,
    tag: &str,
    style: &ComputedStyle,
    font_size: i32,
) -> Option<i32> {
    let parse_count = |value: Option<&str>| -> Option<i32> {
        value
            .and_then(|s| s.trim().parse::<i32>().ok())
            .filter(|n| *n > 0)
    };
    let (chars, single_line) = match tag {
        "textarea" => (
            parse_count(ctx.document.get_attribute(element, "cols")).unwrap_or(20),
            false,
        ),
        "input" => {
            let input_type = ctx
                .document
                .get_attribute(element, "type")
                .unwrap_or("text")
                .trim()
                .to_ascii_lowercase();
            let text_like = matches!(
                input_type.as_str(),
                "" | "text" | "search" | "tel" | "url" | "email" | "password" | "number"
            );
            if !text_like {
                return None;
            }
            (
                parse_count(ctx.document.get_attribute(element, "size")).unwrap_or(20),
                true,
            )
        }
        _ => return None,
    };
    let avg_advance = text_advance(font_request(style, font_size), "0");
    let content = (avg_advance * chars as f32).ceil() as i32 + if single_line { 1 } else { 0 };
    Some(content.max(0))
}

fn intrinsic_width(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    tag: &str,
    available_width: i32,
    style: &ComputedStyle,
) -> i32 {
    let key = (element, available_width);
    if let Some(&cached) = ctx.intrinsic_width_cache.get(&key) {
        return cached;
    }
    let started = std::time::Instant::now();
    let result = intrinsic_width_inner(ctx, element, tag, available_width, style);
    ctx.intrinsic_width_us
        .set(ctx.intrinsic_width_us.get() + started.elapsed().as_micros() as u64);
    ctx.intrinsic_width_count
        .set(ctx.intrinsic_width_count.get() + 1);
    ctx.intrinsic_width_cache.insert(key, result);
    result
}

fn intrinsic_width_inner(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    tag: &str,
    available_width: i32,
    style: &ComputedStyle,
) -> i32 {
    // A `display:none` element — or a metadata element that never generates a
    // box (`<style>`, `<script>`, `<title>`, …) — contributes nothing to any
    // intrinsic (max-content) measurement. Without this guard a hidden subtree
    // inflates its ancestor's max-content to the container width: Google's
    // search bar nests a `display:none` autocomplete mirror carrying a
    // full-width inline-block inside the icon group, so the group's auto basis
    // measured the full container width and starved the real flex:1 search
    // `<textarea>` (the only growable sibling) down to ~0px.
    if SKIPPED_TAGS.contains(&tag) || display_value(style, tag) == "none" {
        return 0;
    }
    if let Some(attr_width) = parse_number(ctx.document.get_attribute(element, "width")) {
        return attr_width;
    }
    if tag == "img" {
        // Prefer a definite CSS width when present. This engine never
        // decodes images, so a src-less / undecoded `<img>` with no
        // `width` attribute and no CSS width has no intrinsic size —
        // collapsing to alt text (or 0) instead of the 300×150 replaced
        // default avoids phantom boxes. But CSS/`width` attr must still
        // produce a real box so lazy-load IntersectionObservers fire.
        if let Some(explicit) = resolve_length(
            style.get("width"),
            available_width,
            ctx.viewport.height,
            font_size_of(style, ctx.root_font_size),
            font_size_of(style, ctx.root_font_size),
            ctx.root_font_size,
            length_policy("width", true),
        ) {
            return explicit.max(0);
        }
        let alt = ctx
            .document
            .get_attribute(element, "alt")
            .unwrap_or("")
            .trim()
            .to_string();
        if alt.is_empty() {
            return 0;
        }
        let font_size = font_size_of(style, ctx.root_font_size);
        let (text_width, _) =
            text_layout_metrics_traced(Some(ctx), &alt, style, font_size, available_width);
        return (text_width + 8).min(available_width.max(0));
    }
    if is_replaced_element(tag) {
        // Spec default for canvas/iframe/video without an explicit
        // width attribute and without a CSS `width` is 300 px (these are
        // genuinely sized containers, not missing content).
        return REPLACED_ELEMENT_DEFAULT_WIDTH;
    }
    let font_size = font_size_of(style, ctx.root_font_size);
    // Max-content width is always derived from CONTENT, never the available
    // width. Returning `available_width` for any element (the old block
    // fallback) is wrong for every shrink-to-fit context that consults this:
    // an empty/auto-sized flex item, inline-block, or absolute box would
    // claim the full container and tile a row off-screen (NPR's empty
    // `#…-donate-mount` li measured 935px; carousels cascaded past 2800px).
    //
    // `display_text` is this element's *own* direct text (never its
    // descendants' — that would double-paint). An inline wrapper whose text
    // lives in nested inline children (Hacker News'
    // `<span class="titleline"><a>…</a></span>`) measures empty here, so we
    // add the children's contribution: inline children share the line (sum),
    // block children stack (max). This mirrors the table column measurement.
    let is_inline_like = matches!(
        display_value(style, tag).as_str(),
        "inline" | "inline-block" | "inline-flex"
    );
    // A definite CSS `width` is the element's preferred size regardless of
    // content — a `width:140px` logo box is 140px even when empty. Percentages
    // are NOT definite here: they resolve against the parent, which is the very
    // shrink-to-fit context feeding this measurement, so treat them as auto.
    // min/max-width (also definite-only) clamp the result.
    let definite = |property: &str, value: Option<&str>| -> Option<i32> {
        if is_percentage_length(value) {
            return None;
        }
        resolve_length(
            value,
            available_width,
            ctx.viewport.height,
            font_size,
            ctx.root_font_size,
            ctx.root_font_size,
            length_policy(property, true),
        )
    };
    let min_w = definite("min-width", style.get("min-width")).unwrap_or(0);
    let max_w = definite("max-width", style.get("max-width"));
    let clamp_min_max = |value: i32| -> i32 {
        let v = value.max(min_w);
        max_w.map(|m| v.min(m)).unwrap_or(v)
    };
    if let Some(explicit) = definite("width", style.get("width")) {
        return clamp_min_max(explicit).max(0);
    }
    // Form controls derive their default width from the `size` (text input)
    // or `cols` (textarea) attribute times the font's average character
    // advance — the same UA sizing a real browser applies. Without this an
    // empty `<input>`/`<textarea>` shrink-wraps to the inline floor (~12px of
    // content) and renders as a tiny, visually-wrong box that also defeats
    // hit-testing and the agent's width-based visibility heuristics. Author
    // CSS `width` (handled above) and min/max-width (via clamp) still win.
    if let Some(control_width) = form_control_content_width(ctx, element, tag, style, font_size) {
        return clamp_min_max(control_width).max(0);
    }
    let display_text = display_text_with_generated(ctx, element, tag, style);
    let (text_width, _) =
        text_layout_metrics_traced(Some(ctx), &display_text, style, font_size, available_width);
    let mut inline_children = 0;
    let mut block_children = 0;
    for child in composed_element_children(ctx.document, element) {
        let child_style = ctx.computed_style_for(child);
        let child_tag = ctx.document.tag_name(child).unwrap_or("span").to_string();
        // Metadata elements (`<style>`, `<script>`, `<title>`, …) generate no
        // box (the box tree skips them via SKIPPED_TAGS). They must not be
        // measured here either: an inlined `<style>` would otherwise have its
        // CSS *source text* laid out as inline content, inflating the parent's
        // max-content to the width of that text — Google nests a `<style>` in
        // its search-bar flex rows, which made an icon wrapper's auto basis the
        // full container width and starved the real flex:1 search box.
        if SKIPPED_TAGS.contains(&child_tag.as_str())
            || display_value(&child_style, &child_tag) == "none"
        {
            continue;
        }
        let child_font_size = font_size_of(&child_style, ctx.root_font_size);
        let child_padding = box_metrics(
            ctx,
            &child_style,
            available_width,
            ctx.viewport.height,
            child_font_size,
            font_size,
            "padding",
        );
        let child_border = border_metrics(
            ctx,
            &child_style,
            available_width,
            ctx.viewport.height,
            child_font_size,
            font_size,
        );
        let child_extras =
            child_padding.left + child_padding.right + child_border.left + child_border.right;
        let child_width =
            intrinsic_width(ctx, child, &child_tag, available_width, &child_style) + child_extras;
        let child_display = display_value(&child_style, &child_tag);
        if matches!(
            child_display.as_str(),
            "inline" | "inline-block" | "inline-flex"
        ) {
            inline_children += child_width;
        } else {
            block_children = block_children.max(child_width);
        }
    }
    let content = (text_width + inline_children).max(block_children);
    if is_inline_like {
        // Inline boxes get a small floor + breathing room so a non-empty
        // inline wrapper never collapses below a usable width.
        clamp_min_max((content + 8).max(12)).min(available_width.max(12))
    } else {
        // Block boxes size exactly to content; an empty block is 0 wide.
        clamp_min_max(content).min(available_width.max(0))
    }
}

fn intrinsic_height(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    tag: &str,
    width: i32,
    style: &ComputedStyle,
    direct_text_only: bool,
) -> i32 {
    let key = (element, width, direct_text_only);
    if let Some(&cached) = ctx.intrinsic_height_cache.get(&key) {
        return cached;
    }
    let started = std::time::Instant::now();
    let result = intrinsic_height_direct(ctx, element, tag, width, style, direct_text_only);
    ctx.intrinsic_height_us
        .set(ctx.intrinsic_height_us.get() + started.elapsed().as_micros() as u64);
    ctx.intrinsic_height_count
        .set(ctx.intrinsic_height_count.get() + 1);
    ctx.intrinsic_height_cache.insert(key, result);
    result
}

fn intrinsic_height_direct(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    tag: &str,
    width: i32,
    style: &ComputedStyle,
    direct_text_only: bool,
) -> i32 {
    if let Some(attr_height) = parse_number(ctx.document.get_attribute(element, "height")) {
        return attr_height;
    }
    let font_size = font_size_of(style, ctx.root_font_size);
    let line_height = line_height_of(style, font_size);
    match tag {
        "input" | "select" | "button" => return (line_height + 10).max(22),
        "textarea" => {
            // Height follows the `rows` attribute (UA default 2), not a fixed
            // line count, plus padding/border room — matching a real browser.
            let rows = ctx
                .document
                .get_attribute(element, "rows")
                .and_then(|s| s.trim().parse::<i32>().ok())
                .filter(|n| *n > 0)
                .unwrap_or(2);
            return line_height * rows + 12;
        }
        // No decoded intrinsic size: a dimensionless `<img>` collapses
        // (or shows one line of alt text) instead of reserving the
        // 150px replaced-element default, which would inflate every
        // unsized image on the page. canvas/iframe/video keep the spec
        // 150px default since they are real sized containers. CSS /
        // presentational height is applied by the caller via
        // `explicit_height` before consulting this intrinsic.
        "img" => {
            if let Some(css_h) = resolve_block_size(
                style.get("height"),
                None,
                ctx.viewport.height,
                font_size,
                font_size,
                ctx.root_font_size,
                length_policy("height", true),
            ) {
                return css_h.max(0);
            }
            let has_alt = ctx
                .document
                .get_attribute(element, "alt")
                .map(|alt| !alt.trim().is_empty())
                .unwrap_or(false);
            return if has_alt { line_height } else { 0 };
        }
        "canvas" | "iframe" | "video" => return REPLACED_ELEMENT_DEFAULT_HEIGHT,
        _ => {}
    }

    let text = if direct_text_only {
        normalize_text_for_white_space(
            &own_text(ctx.document, element),
            style.get("white-space").unwrap_or("normal"),
        )
    } else {
        display_text_with_generated(ctx, element, tag, style)
    };
    if !text.is_empty() {
        let (_, lines) = text_layout_metrics_traced(Some(ctx), &text, style, font_size, width);
        return (lines.max(1) * line_height).min(480);
    }
    0
}

/// Build the column track specs for a grid container. When there's no
/// explicit `grid-template-columns`, the inferred columns become equal `1fr`
/// tracks (auto-flow), which distribute the row width evenly.
fn grid_track_specs(
    ctx: &LayoutContext<'_>,
    style: &ComputedStyle,
    width: i32,
    child_count: usize,
    gap: i32,
) -> Vec<GridTrackSpec> {
    let template = style.get("grid-template-columns").unwrap_or("").trim();
    let tokens = if template.is_empty() || template == "none" {
        Vec::new()
    } else {
        expand_grid_track_tokens(ctx, template, width, child_count, gap)
    };
    if tokens.is_empty() {
        let columns = infer_grid_columns(style, width, child_count).max(1);
        return (0..columns)
            .map(|_| GridTrackSpec {
                base: 0,
                fr: 1,
                max: None,
                growable: false,
                content_sized: None,
            })
            .collect();
    }
    tokens
        .iter()
        .map(|token| parse_grid_track_spec(ctx, token, width))
        .collect()
}

/// Resolve concrete pixel widths from track specs whose intrinsic bases are
/// already filled in. `fr` tracks split the leftover proportionally; with no
/// `fr` tracks the leftover goes to growable tracks (capped at their max).
fn distribute_grid_track_widths(specs: &[GridTrackSpec], width: i32, gap: i32) -> Vec<i32> {
    let total_gap = gap * specs.len().saturating_sub(1) as i32;
    let base_width = specs.iter().map(|spec| spec.base).sum::<i32>();
    let fr_total = specs.iter().map(|spec| spec.fr).sum::<i32>();
    let mut free = (width - total_gap - base_width).max(0);
    let mut sizes = specs.iter().map(|spec| spec.base).collect::<Vec<_>>();

    if fr_total > 0 {
        for (index, spec) in specs.iter().enumerate() {
            if spec.fr > 0 {
                sizes[index] = clamp(
                    spec.base + (free * spec.fr) / fr_total,
                    spec.base,
                    spec.max.unwrap_or(i32::MAX),
                );
            }
        }
    } else if free > 0 {
        // No flexible (`fr`) tracks: hand the leftover space to growable
        // tracks (`minmax(_, length)`, `fit-content`) evenly, respecting each
        // track's max, and re-share any capped remainder among the rest.
        loop {
            let recipients = (0..specs.len())
                .filter(|&index| {
                    specs[index].growable && specs[index].max.is_none_or(|max| sizes[index] < max)
                })
                .collect::<Vec<_>>();
            if recipients.is_empty() || free <= 0 {
                break;
            }
            let share = free / recipients.len() as i32;
            if share == 0 {
                for index in recipients {
                    if free <= 0 {
                        break;
                    }
                    let cap = specs[index].max.unwrap_or(i32::MAX);
                    if sizes[index] < cap {
                        sizes[index] += 1;
                        free -= 1;
                    }
                }
                break;
            }
            for index in recipients {
                let cap = specs[index].max.unwrap_or(i32::MAX);
                let add = share.min(cap - sizes[index]);
                sizes[index] += add;
                free -= add;
            }
        }
    }

    sizes
}

/// Outer intrinsic width (content + border + padding + margin) of a grid item,
/// used to size `min-content` / `max-content` tracks to their contents. We
/// approximate min-content with the same max-content measurement (capped at
/// the row width); tracks holding fixed-size panels — the common case — size
/// identically either way.
fn grid_item_outer_intrinsic(ctx: &mut LayoutContext<'_>, child: NodeId, available: i32) -> i32 {
    let style = ctx.computed_style_for(child);
    let tag = ctx.document.tag_name(child).unwrap_or("div").to_string();
    let font_size = font_size_of(&style, ctx.root_font_size);
    let content = intrinsic_width(ctx, child, &tag, available, &style);
    let padding = box_metrics(
        ctx,
        &style,
        available,
        ctx.viewport.height,
        font_size,
        font_size,
        "padding",
    );
    let border = border_metrics(
        ctx,
        &style,
        available,
        ctx.viewport.height,
        font_size,
        font_size,
    );
    let margin = box_metrics(
        ctx,
        &style,
        available,
        ctx.viewport.height,
        font_size,
        font_size,
        "margin",
    );
    (content
        + padding.left
        + padding.right
        + border.left
        + border.right
        + margin.left.max(0)
        + margin.right.max(0))
    .min(available.max(0))
}

fn expand_grid_track_tokens(
    ctx: &LayoutContext<'_>,
    template: &str,
    width: i32,
    child_count: usize,
    gap: i32,
) -> Vec<String> {
    let mut expanded = Vec::new();
    for part in split_css_space_separated(template) {
        let lower = part.to_ascii_lowercase();
        if !lower.starts_with("repeat(") || !lower.ends_with(')') {
            expanded.push(part);
            continue;
        }
        let inner = &part["repeat(".len()..part.len() - 1];
        let args = split_css_function_args(inner);
        if args.len() < 2 {
            expanded.push(part);
            continue;
        }
        let count_raw = args[0].trim().to_ascii_lowercase();
        let pattern = split_css_space_separated(args[1].trim());
        if pattern.is_empty() {
            continue;
        }
        let count = count_raw.parse::<usize>().ok().unwrap_or_else(|| {
            let first = parse_grid_track_spec(ctx, &pattern[0], width);
            let min_track = first.base.max(1);
            let fit_count = ((width + gap) / (min_track + gap).max(1)).max(1) as usize;
            if count_raw == "auto-fit" {
                fit_count.min(child_count.max(1)).max(1)
            } else {
                fit_count
            }
        });
        for _ in 0..count.max(1) {
            expanded.extend(pattern.iter().cloned());
        }
    }
    expanded
}

#[derive(Clone, Copy)]
struct GridTrackSpec {
    /// Minimum (base) size in px.
    base: i32,
    /// Flex factor in `fr` units.
    fr: i32,
    /// Upper bound in px, if any.
    max: Option<i32>,
    /// Whether the track should absorb leftover free space (up to `max`)
    /// when the row has no `fr` tracks. True for `minmax(_, <length>)` and
    /// `fit-content()`, which otherwise collapse to their min and squeeze
    /// the row — e.g. Wikipedia's `minmax(0, 59.25rem)` content column.
    growable: bool,
    /// Content-sized track: its base is the intrinsic width of the items
    /// placed in it, measured after grid placement. `Some(true)` =
    /// `min-content`, `Some(false)` = `max-content`. Without this a
    /// `min-content` / `max-content` track collapses to 0 and its child
    /// overflows the container — e.g. Wikipedia's right `min-content`
    /// column (`.vector-column-end`) spilling 196px past the page edge.
    content_sized: Option<bool>,
}

fn parse_grid_track_spec(ctx: &LayoutContext<'_>, token: &str, width: i32) -> GridTrackSpec {
    let spec = |base, fr, max, growable| GridTrackSpec {
        base,
        fr,
        max,
        growable,
        content_sized: None,
    };
    let content = |min_content| GridTrackSpec {
        base: 0,
        fr: 0,
        max: None,
        growable: false,
        content_sized: Some(min_content),
    };
    let value = token.trim();
    if value.is_empty() || value == "auto" {
        return spec(0, 1, None, false);
    }
    let lower = value.to_ascii_lowercase();
    if lower == "min-content" {
        return content(true);
    }
    if lower == "max-content" {
        return content(false);
    }
    if let Some(fr) = value
        .strip_suffix("fr")
        .and_then(|raw| raw.trim().parse::<i32>().ok())
    {
        return spec(0, fr.max(0), None, false);
    }
    if lower.starts_with("minmax(") && lower.ends_with(')') {
        let inner = &value["minmax(".len()..value.len() - 1];
        let args = split_css_function_args(inner);
        if args.len() >= 2 {
            let min_token = args[0].trim().to_ascii_lowercase();
            // A `min-content` / `max-content` lower bound is the track's
            // intrinsic floor; mark it so placement-time measurement fills it
            // in (`minmax(min-content, 1fr)` is a common responsive pattern).
            let content_floor = match min_token.as_str() {
                "min-content" => Some(true),
                "max-content" => Some(false),
                _ => None,
            };
            let min = resolve_grid_track_length(ctx, &args[0], width).unwrap_or(0);
            if let Some(fr) = args[1]
                .trim()
                .strip_suffix("fr")
                .and_then(|raw| raw.trim().parse::<i32>().ok())
            {
                return GridTrackSpec {
                    base: min,
                    fr: fr.max(0),
                    max: None,
                    growable: false,
                    content_sized: content_floor,
                };
            }
            // `minmax(min, <length|auto|content>)`: grows to fill the row up
            // to the resolved max (uncapped for auto / *-content keywords).
            return GridTrackSpec {
                base: min,
                fr: 0,
                max: resolve_grid_track_length(ctx, &args[1], width),
                growable: true,
                content_sized: content_floor,
            };
        }
    }
    if lower.starts_with("fit-content(") && lower.ends_with(')') {
        let inner = &value["fit-content(".len()..value.len() - 1];
        return spec(0, 0, resolve_grid_track_length(ctx, inner, width), true);
    }
    // A plain length / percentage is a fixed track.
    spec(
        resolve_grid_track_length(ctx, value, width).unwrap_or(0),
        0,
        None,
        false,
    )
}

fn resolve_grid_track_length(ctx: &LayoutContext<'_>, value: &str, width: i32) -> Option<i32> {
    resolve_length(
        Some(value.trim()),
        width,
        ctx.viewport.height,
        ctx.root_font_size,
        ctx.root_font_size,
        ctx.root_font_size,
        length_policy("width", true),
    )
}

/// Force a track-spec list to exactly `columns` entries. Real browsers derive
/// the column count from whichever of grid-template-columns /
/// grid-template-areas implies more tracks; when they disagree we honor the
/// area count and pad with flexible (`1fr`) tracks that absorb leftover space.
fn fit_track_specs(mut specs: Vec<GridTrackSpec>, columns: usize) -> Vec<GridTrackSpec> {
    let columns = columns.max(1);
    if specs.len() == columns {
        return specs;
    }
    if specs.len() > columns {
        specs.truncate(columns);
        return specs;
    }
    while specs.len() < columns {
        specs.push(GridTrackSpec {
            base: 0,
            fr: 1,
            max: None,
            growable: false,
            content_sized: None,
        });
    }
    specs
}

fn grid_column_offsets(x: i32, track_widths: &[i32], gap: i32) -> Vec<i32> {
    let mut cursor = x;
    let mut offsets = Vec::with_capacity(track_widths.len());
    for width in track_widths {
        offsets.push(cursor);
        cursor += *width + gap;
    }
    offsets
}

fn infer_grid_columns(style: &ComputedStyle, width: i32, child_count: usize) -> usize {
    let template = style.get("grid-template-columns").unwrap_or("");
    if let Some(repeat) = template
        .split("repeat(")
        .nth(1)
        .and_then(|rest| rest.split(',').next())
        .and_then(|value| value.trim().parse::<usize>().ok())
    {
        return repeat.min(child_count.max(1)).max(1);
    }
    let explicit = split_css_space_separated(template)
        .into_iter()
        .filter(|part| part != "/" && part != "none")
        .count();
    if explicit > 0 {
        return explicit.min(child_count.max(1)).max(1);
    }
    child_count.min(if width >= 900 { 3 } else { 2 }).max(1)
}

fn split_css_space_separated(value: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut depth = 0;
    for character in value.chars() {
        match character {
            '(' => {
                depth += 1;
                current.push(character);
            }
            ')' => {
                depth = (depth - 1).max(0);
                current.push(character);
            }
            c if c.is_whitespace() && depth == 0 => {
                if !current.trim().is_empty() {
                    tokens.push(current.trim().to_string());
                    current.clear();
                }
            }
            _ => current.push(character),
        }
    }
    if !current.trim().is_empty() {
        tokens.push(current.trim().to_string());
    }
    tokens
}

fn split_css_function_args(value: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut depth = 0;
    for character in value.chars() {
        match character {
            '(' => {
                depth += 1;
                current.push(character);
            }
            ')' => {
                depth = (depth - 1).max(0);
                current.push(character);
            }
            ',' if depth == 0 => {
                if !current.trim().is_empty() {
                    parts.push(current.trim().to_string());
                }
                current.clear();
            }
            _ => current.push(character),
        }
    }
    if !current.trim().is_empty() {
        parts.push(current.trim().to_string());
    }
    parts
}

fn default_display(tag: &str) -> &'static str {
    if INLINE_TAGS.contains(&tag) {
        "inline"
    } else {
        "block"
    }
}

fn is_replaced_element(tag: &str) -> bool {
    matches!(tag, "img" | "canvas" | "video" | "iframe")
}

fn has_element_children(document: &DocumentArena, element: NodeId) -> bool {
    composed_element_children(document, element)
        .into_iter()
        .any(|child| {
            document
                .tag_name(child)
                .is_some_and(|tag| !SKIPPED_TAGS.contains(&tag))
        })
}

/// Aggregate only the *rendered* text of a subtree, skipping never-rendered
/// elements (`SKIPPED_TAGS`: `<script>`, `<style>`, `<title>`, ...).
///
/// DOM `text_content` follows the spec and includes the raw text of
/// `<style>`/`<script>`. Feeding that to layout (intrinsic-width measurement,
/// paint fallback) treats embedded CSS/JS as visible text. Wikipedia inlines
/// TemplateStyles `<style>` blocks inside infobox cells, so a single 155-char
/// CSS rule (`#aaa;font-size:88%;...`) became one unbreakable "word", blowing a
/// table cell's min-content past 1400px and overflowing the entire document.
/// This mirrors the same `SKIPPED_TAGS` the box tree already excludes, so any
/// page with inline `<style>`/`<script>` is handled uniformly.
fn rendered_text_content(document: &DocumentArena, element: NodeId) -> String {
    let mut output = String::new();
    collect_rendered_text(document, element, &mut output);
    output
}

fn collect_rendered_text(document: &DocumentArena, node: NodeId, output: &mut String) {
    for child in document.children(node) {
        match &document.node(child).kind {
            steer_dom::NodeKind::Text(text) => output.push_str(text),
            steer_dom::NodeKind::Element { .. } => {
                if document
                    .tag_name(child)
                    .is_some_and(|tag| SKIPPED_TAGS.contains(&tag))
                {
                    continue;
                }
                collect_rendered_text(document, child, output);
            }
            _ => {}
        }
    }
}

fn contains_element(document: &DocumentArena, ancestor: NodeId, element: NodeId) -> bool {
    let mut current = Some(element);
    while let Some(node) = current {
        if node == ancestor {
            return true;
        }
        current = document.parent(node);
    }
    false
}

fn display_text(
    document: &DocumentArena,
    element: NodeId,
    tag: &str,
    style: &ComputedStyle,
) -> String {
    match tag {
        "input" => {
            let input_type = document.get_attribute(element, "type").unwrap_or("text");
            if input_type == "file" {
                "No file chosen".to_string()
            } else {
                document
                    .get_attribute(element, "value")
                    .or_else(|| document.get_attribute(element, "placeholder"))
                    .or_else(|| document.get_attribute(element, "name"))
                    .unwrap_or("")
                    .trim()
                    .to_string()
            }
        }
        "img" => document
            .get_attribute(element, "alt")
            .or_else(|| document.get_attribute(element, "src"))
            .unwrap_or("image")
            .trim()
            .to_string(),
        "video" => "video".to_string(),
        "canvas" => "canvas".to_string(),
        "iframe" => "iframe".to_string(),
        "slot" => {
            let assigned_text = assigned_nodes_for_slot(document, element)
                .into_iter()
                .filter_map(|node| match &document.node(node).kind {
                    steer_dom::NodeKind::Text(text) => Some(text.as_str()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("");
            let content = if assigned_text.is_empty() {
                own_text(document, element)
            } else {
                assigned_text
            };
            normalize_text_for_white_space(&content, style.get("white-space").unwrap_or("normal"))
        }
        _ => {
            if document.node(element).shadow_root.is_some() {
                return String::new();
            }
            let text = own_text(document, element);
            let content = if !text.is_empty() {
                text
            } else if has_element_child(document, element) {
                // Container with element children but no direct text node.
                // Each child element becomes its own layout node that paints
                // its own text in block flow, so this node must NOT also
                // paint the aggregated `text_content` of the whole subtree —
                // doing so drew the entire concatenated descendant text as
                // one blob over the correctly-positioned children (the h1/p
                // overlap + double-paint). True leaves (no element children)
                // still fall back to rendered text so wrappers whose only
                // text lives in a non-painted descendant still render.
                String::new()
            } else {
                rendered_text_content(document, element)
            };
            normalize_text_for_white_space(&content, style.get("white-space").unwrap_or("normal"))
        }
    }
}

fn display_text_with_generated(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    tag: &str,
    style: &ComputedStyle,
) -> String {
    if let Some(cached) = ctx.display_text_cache.get(&element) {
        return cached.clone();
    }
    let result = display_text_with_generated_uncached(ctx, element, tag, style);
    ctx.display_text_cache.insert(element, result.clone());
    result
}

fn display_text_with_generated_uncached(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    tag: &str,
    style: &ComputedStyle,
) -> String {
    let content = display_text(ctx.document, element, tag, style);
    let before = generated_text(ctx, element, "before");
    let after = generated_text(ctx, element, "after");
    let options = ctx.style_parse_options();
    let marker = marker_text_for_element_with_index(
        ctx.document,
        element,
        style,
        ctx.author_rules,
        ctx.author_rules_index,
        ctx.styles,
        options,
    );
    if marker.is_none() && before.is_none() && after.is_none() {
        return content;
    }
    let mut output = String::new();
    if let Some(text) = marker {
        output.push_str(&text);
    }
    if let Some(text) = before {
        output.push_str(&text);
    }
    output.push_str(&content);
    if let Some(text) = after {
        output.push_str(&text);
    }
    normalize_text_for_white_space(&output, style.get("white-space").unwrap_or("normal"))
}

fn generated_text(
    ctx: &mut LayoutContext<'_>,
    element: NodeId,
    pseudo_element: &str,
) -> Option<String> {
    let options = ctx.style_parse_options();
    generated_content_for_pseudo_with_index(
        ctx.document,
        element,
        pseudo_element,
        ctx.author_rules,
        ctx.author_rules_index,
        ctx.styles,
        options,
    )
}

fn own_text(document: &DocumentArena, element: NodeId) -> String {
    let mut parts = Vec::new();
    for child in document.children(element) {
        if let steer_dom::NodeKind::Text(text) = &document.node(child).kind {
            parts.push(text.clone());
        }
    }
    parts.join("")
}

/// True when `element` has at least one element-node child. Such an element
/// is a container whose children are laid out as their own paint nodes, so
/// it must not also paint the aggregated `text_content` of its subtree.
fn has_element_child(document: &DocumentArena, element: NodeId) -> bool {
    document.children(element).into_iter().any(|child| {
        matches!(
            document.node(child).kind,
            steer_dom::NodeKind::Element { .. }
        )
    })
}

fn implicit_role(document: &DocumentArena, element: NodeId) -> Option<String> {
    if let Some(role) = document.get_attribute(element, "role") {
        return Some(role.to_string());
    }
    let tag = document.tag_name(element).unwrap_or("");
    let input_type = document
        .get_attribute(element, "type")
        .unwrap_or("")
        .to_ascii_lowercase();
    match tag {
        "a" if document.get_attribute(element, "href").is_some() => Some("link".to_string()),
        "button" => Some("button".to_string()),
        "select" => Some("combobox".to_string()),
        "textarea" => Some("textbox".to_string()),
        "input" => match input_type.as_str() {
            "checkbox" => Some("checkbox".to_string()),
            "radio" => Some("radio".to_string()),
            "submit" | "button" => Some("button".to_string()),
            _ => Some("textbox".to_string()),
        },
        "form" => Some("form".to_string()),
        "nav" => Some("navigation".to_string()),
        "main" => Some("main".to_string()),
        _ => None,
    }
}

/// Build a selector an agent can re-use reliably. Two hard requirements:
///   1. Valid CSS — it must parse and select when fed back to `querySelector`.
///   2. Stable across re-renders — it must not embed volatile framework tokens.
///
/// React's `useId` (`:r0:`, `:R1sq8q6:`), Radix, and Headless UI emit
/// colon-bearing ids that are simultaneously invalid as a raw `#id` *and*
/// reassigned on every hydration/re-render, so a captured `#:R1sq8q6:` is
/// stale by the time an agent acts on it. Tailwind variant classes
/// (`md:flex`, `hover:bg-x`) likewise contain `:` and would silently parse as
/// a `:pseudo`. We therefore anchor on the nearest *stable* id and otherwise
/// emit a structural `tag:nth-of-type` chain, including only classes that are
/// clean identifiers. The `:nth-of-type` guard keeps the selector unique even
/// when every class is dropped.
/// Build the same agent-facing CSS path the layout snapshot stores on
/// each `LayoutNode.selector`. Exported so the JS `getBoundingClientRect`
/// / IntersectionObserver path can look nodes up by an identical key
/// (or, preferably, by `dom_node_id`). Diverging from this format made
/// id-less descendants of `#id` ancestors (e.g. lazy `<img>` placeholders)
/// miss their layout box and report a 0×0 rect at (0,0).
pub fn safe_selector(document: &DocumentArena, element: NodeId) -> Option<String> {
    if let Some(id) = document.get_attribute(element, "id") {
        if is_stable_css_ident(id) {
            return Some(format!("#{id}"));
        }
    }
    let mut parts = Vec::new();
    let mut current = Some(element);
    while let Some(node) = current {
        if node != element {
            if let Some(id) = document
                .get_attribute(node, "id")
                .filter(|id| is_stable_css_ident(id))
            {
                parts.push(format!("#{id}"));
                break;
            }
        }
        let tag = document.tag_name(node)?;
        let mut part = tag.to_string();
        if let Some(classes) = document.class_name(node).filter(|value| !value.is_empty()) {
            for class_name in classes
                .split_whitespace()
                .filter(|name| is_stable_css_ident(name))
                .take(2)
            {
                part.push('.');
                part.push_str(class_name);
            }
        }
        if let Some(parent) = document.parent(node) {
            let siblings = document
                .element_children(parent)
                .into_iter()
                .filter(|sibling| document.tag_name(*sibling) == Some(tag))
                .collect::<Vec<_>>();
            if siblings.len() > 1 {
                if let Some(index) = siblings.iter().position(|sibling| *sibling == node) {
                    part.push_str(&format!(":nth-of-type({})", index + 1));
                }
            }
        }
        parts.push(part);
        current = document
            .parent(node)
            .filter(|parent| document.node(*parent).is_element());
    }
    parts.reverse();
    Some(parts.join(" > "))
}

/// True when `value` is a CSS identifier that needs no escaping and is not an
/// obvious framework-generated token. Conservative on purpose: an ASCII
/// letter/underscore start followed by letters, digits, `-`, or `_`, and not a
/// volatile framework id. This rejects Tailwind variant classes (which carry
/// `:`) on syntax, and React `useId`/Radix ids — including the underscore form
/// `radix-_R_<hash>_…` that is otherwise syntactically clean — via the shared
/// [`is_volatile_framework_id`] rule, so neither leaks into an agent selector.
fn is_stable_css_ident(value: &str) -> bool {
    let mut chars = value.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() || first == '_' => {}
        _ => return false,
    }
    if is_volatile_framework_id(value) {
        return false;
    }
    value
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_')
}

fn css_z_index(value: Option<&str>, depth: i32, tag: &str, role: Option<&str>) -> i32 {
    value
        .and_then(|raw| raw.parse::<i32>().ok())
        .unwrap_or(depth * 10 + action_priority(tag, role))
}

fn action_priority(tag: &str, role: Option<&str>) -> i32 {
    match (tag, role.unwrap_or_default()) {
        ("input", _) | ("textarea", _) | (_, "textbox") => 5,
        ("a", _) | ("button", _) | ("label", _) | (_, "link") | (_, "button") => 4,
        _ => 0,
    }
}

fn parse_number(value: Option<&str>) -> Option<i32> {
    value
        .and_then(|raw| raw.parse::<f32>().ok())
        .map(|number| number.round() as i32)
        .filter(|value| *value > 0)
}

#[derive(Debug, Clone, Copy)]
struct AspectRatio {
    width: f32,
    height: f32,
}

/// Parse a CSS `aspect-ratio` value into a (width, height) ratio.
/// Accepts:
///   - `<ratio>`: `16 / 9` or `1.5` (single number = ratio against 1)
///   - `auto`: returns `None` (intrinsic ratio of replaced element —
///     we don't have intrinsic image dimensions, so this falls back
///     to the spec defaults handled in `intrinsic_*`)
///   - `auto && <ratio>` and `<ratio> && auto`: returns the explicit
///     ratio; `auto` is ignored when there's no intrinsic source.
///
/// Both components must be > 0; otherwise the value is invalid per
/// spec and returns `None`.
fn parse_aspect_ratio(value: Option<&str>) -> Option<AspectRatio> {
    let raw = value?.trim();
    if raw.is_empty() || raw.eq_ignore_ascii_case("auto") {
        return None;
    }
    let mut explicit_part: Option<&str> = None;
    for token in raw.split_whitespace() {
        if token.eq_ignore_ascii_case("auto") {
            continue;
        }
        explicit_part = Some(token);
        break;
    }
    let candidate = explicit_part?;
    // Reassemble in case the ratio used spaces around `/`. The CSS spec
    // tokens the value as `<number> / <number>` with optional spaces;
    // collapse whitespace before splitting on `/`.
    let cleaned: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    let cleaned = if cleaned.contains('/') {
        cleaned
    } else {
        candidate.to_string()
    };
    if let Some((lhs, rhs)) = cleaned.split_once('/') {
        let w = lhs.parse::<f32>().ok()?;
        let h = rhs.parse::<f32>().ok()?;
        if w > 0.0 && h > 0.0 {
            return Some(AspectRatio {
                width: w,
                height: h,
            });
        }
        return None;
    }
    let n = cleaned.parse::<f32>().ok()?;
    if n > 0.0 {
        Some(AspectRatio {
            width: n,
            height: 1.0,
        })
    } else {
        None
    }
}

/// 2D affine transform (CSS `transform` distilled to a 2x3 matrix).
/// `x' = a*x + c*y + e; y' = b*x + d*y + f` — same convention as the
/// CSS `matrix()` function. We only carry 2D because elements that
/// rely purely on `perspective` or `rotate3d` for hit-target placement
/// are exotic; flattening to 2D lets every translate/rotate/scale/skew
/// path share one composition rule and gives the correct AABB for the
/// 2D shadow that an agent actually clicks.
#[derive(Debug, Clone, Copy)]
struct AffineMatrix {
    a: f32,
    b: f32,
    c: f32,
    d: f32,
    e: f32,
    f: f32,
}

const TRANSFORM_EPSILON: f32 = 1e-4;

impl AffineMatrix {
    fn identity() -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            c: 0.0,
            d: 1.0,
            e: 0.0,
            f: 0.0,
        }
    }
    fn translate(dx: f32, dy: f32) -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            c: 0.0,
            d: 1.0,
            e: dx,
            f: dy,
        }
    }
    fn rotate(rad: f32) -> Self {
        let cos = rad.cos();
        let sin = rad.sin();
        Self {
            a: cos,
            b: sin,
            c: -sin,
            d: cos,
            e: 0.0,
            f: 0.0,
        }
    }
    fn scale(sx: f32, sy: f32) -> Self {
        Self {
            a: sx,
            b: 0.0,
            c: 0.0,
            d: sy,
            e: 0.0,
            f: 0.0,
        }
    }
    fn skew(rad_x: f32, rad_y: f32) -> Self {
        Self {
            a: 1.0,
            b: rad_y.tan(),
            c: rad_x.tan(),
            d: 1.0,
            e: 0.0,
            f: 0.0,
        }
    }
    fn is_identity(&self) -> bool {
        (self.a - 1.0).abs() < TRANSFORM_EPSILON
            && self.b.abs() < TRANSFORM_EPSILON
            && self.c.abs() < TRANSFORM_EPSILON
            && (self.d - 1.0).abs() < TRANSFORM_EPSILON
            && self.e.abs() < TRANSFORM_EPSILON
            && self.f.abs() < TRANSFORM_EPSILON
    }
    fn transform_point(&self, x: f32, y: f32) -> (f32, f32) {
        (
            self.a * x + self.c * y + self.e,
            self.b * x + self.d * y + self.f,
        )
    }
    /// Right-multiply: `self * other`. CSS composes left-to-right in
    /// declaration order, where the leftmost function is applied last
    /// (it sees the result of the rightmost). `combined.multiply(m)`
    /// produces `combined ∘ m`, so iterating the declaration in source
    /// order with `combined = combined.multiply(m)` matches the spec.
    fn multiply(self, other: Self) -> Self {
        Self {
            a: self.a * other.a + self.c * other.b,
            b: self.b * other.a + self.d * other.b,
            c: self.a * other.c + self.c * other.d,
            d: self.b * other.c + self.d * other.d,
            e: self.a * other.e + self.c * other.f + self.e,
            f: self.b * other.e + self.d * other.f + self.f,
        }
    }
}

/// Parse a CSS `transform` declaration into a single composed 2D
/// affine matrix. Returns `None` for `none`, empty, or values that
/// reduce to identity (so callers can short-circuit). Translate
/// percentages resolve against the element's own width/height — that
/// is how `translate(-50%, -50%)` centers a positioned element.
fn parse_transform(value: &str, rect_width: f32, rect_height: f32) -> Option<AffineMatrix> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("none") {
        return None;
    }
    let mut combined = AffineMatrix::identity();
    let mut produced_any = false;
    let bytes = trimmed.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let name_start = i;
        while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
            i += 1;
        }
        if i == name_start {
            return None;
        }
        let name = std::str::from_utf8(&bytes[name_start..i]).ok()?;
        if i >= bytes.len() || bytes[i] != b'(' {
            return None;
        }
        i += 1;
        let args_start = i;
        let mut depth = 1usize;
        while i < bytes.len() && depth > 0 {
            match bytes[i] {
                b'(' => depth += 1,
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                _ => {}
            }
            i += 1;
        }
        if depth != 0 {
            return None;
        }
        let args_str = std::str::from_utf8(&bytes[args_start..i]).ok()?;
        i += 1; // consume ')'
        let args: Vec<&str> = args_str
            .split(',')
            .map(|part| part.trim())
            .filter(|part| !part.is_empty())
            .collect();
        let func = compute_transform_function(name, &args, rect_width, rect_height)?;
        combined = combined.multiply(func);
        produced_any = true;
    }
    if !produced_any || combined.is_identity() {
        None
    } else {
        Some(combined)
    }
}

fn compute_transform_function(
    name: &str,
    args: &[&str],
    width: f32,
    height: f32,
) -> Option<AffineMatrix> {
    match name {
        "translate" => {
            let dx = parse_transform_length(args.first()?, width)?;
            let dy = if let Some(second) = args.get(1) {
                parse_transform_length(second, height)?
            } else {
                0.0
            };
            Some(AffineMatrix::translate(dx, dy))
        }
        "translateX" => Some(AffineMatrix::translate(
            parse_transform_length(args.first()?, width)?,
            0.0,
        )),
        "translateY" => Some(AffineMatrix::translate(
            0.0,
            parse_transform_length(args.first()?, height)?,
        )),
        // 3D translates collapse to their 2D shadow; the Z component
        // doesn't affect screen-space hit position for the orthographic
        // top-down view we render for screenshots.
        "translate3d" => {
            let dx = parse_transform_length(args.first()?, width)?;
            let dy = parse_transform_length(args.get(1)?, height)?;
            Some(AffineMatrix::translate(dx, dy))
        }
        "rotate" | "rotateZ" => Some(AffineMatrix::rotate(parse_angle(args.first()?)?)),
        "scale" => {
            let sx = parse_transform_number(args.first()?)?;
            let sy = if let Some(second) = args.get(1) {
                parse_transform_number(second)?
            } else {
                sx
            };
            Some(AffineMatrix::scale(sx, sy))
        }
        "scaleX" => Some(AffineMatrix::scale(
            parse_transform_number(args.first()?)?,
            1.0,
        )),
        "scaleY" => Some(AffineMatrix::scale(
            1.0,
            parse_transform_number(args.first()?)?,
        )),
        "skew" => {
            let rx = parse_angle(args.first()?)?;
            let ry = if let Some(second) = args.get(1) {
                parse_angle(second)?
            } else {
                0.0
            };
            Some(AffineMatrix::skew(rx, ry))
        }
        "skewX" => Some(AffineMatrix::skew(parse_angle(args.first()?)?, 0.0)),
        "skewY" => Some(AffineMatrix::skew(0.0, parse_angle(args.first()?)?)),
        "matrix" => {
            if args.len() < 6 {
                return None;
            }
            Some(AffineMatrix {
                a: parse_transform_number(args[0])?,
                b: parse_transform_number(args[1])?,
                c: parse_transform_number(args[2])?,
                d: parse_transform_number(args[3])?,
                e: parse_transform_number(args[4])?,
                f: parse_transform_number(args[5])?,
            })
        }
        // Unknown / unsupported (e.g. `perspective`, `matrix3d`) collapse
        // to identity rather than nuking the whole declaration. CSS
        // requires graceful degradation when a parser doesn't recognize
        // a function, and it lets older 2D-only renderings stay correct.
        _ => Some(AffineMatrix::identity()),
    }
}

fn parse_transform_length(s: &str, percent_basis: f32) -> Option<f32> {
    let s = s.trim();
    if s == "0" {
        return Some(0.0);
    }
    if let Some(rest) = s.strip_suffix("px") {
        return rest.trim().parse().ok();
    }
    if let Some(rest) = s.strip_suffix('%') {
        let percent: f32 = rest.trim().parse().ok()?;
        return Some(percent / 100.0 * percent_basis);
    }
    s.parse().ok()
}

fn parse_angle(s: &str) -> Option<f32> {
    let s = s.trim();
    if s == "0" {
        return Some(0.0);
    }
    if let Some(rest) = s.strip_suffix("deg") {
        let deg: f32 = rest.trim().parse().ok()?;
        return Some(deg.to_radians());
    }
    if let Some(rest) = s.strip_suffix("rad") {
        return rest.trim().parse().ok();
    }
    if let Some(rest) = s.strip_suffix("grad") {
        let grad: f32 = rest.trim().parse().ok()?;
        return Some(grad * std::f32::consts::PI / 200.0);
    }
    if let Some(rest) = s.strip_suffix("turn") {
        let turn: f32 = rest.trim().parse().ok()?;
        return Some(turn * 2.0 * std::f32::consts::PI);
    }
    None
}

fn parse_transform_number(s: &str) -> Option<f32> {
    s.trim().parse().ok()
}

/// Resolve `transform-origin` to absolute document coordinates.
/// CSS default is `50% 50%` (the rect's center). Keywords map to the
/// edges; lengths and percentages are added to the rect's top-left
/// corner. The Z component (3D) is ignored.
fn parse_transform_origin(value: Option<&str>, rect: LayoutRect) -> (f32, f32) {
    let cx = rect.x as f32 + rect.width as f32 / 2.0;
    let cy = rect.y as f32 + rect.height as f32 / 2.0;
    let Some(value) = value.map(str::trim).filter(|s| !s.is_empty()) else {
        return (cx, cy);
    };
    let parts: Vec<&str> = value.split_ascii_whitespace().collect();
    let resolve = |token: &str, basis: f32, base: f32| -> Option<f32> {
        match token {
            "left" | "top" => Some(base),
            "center" => Some(base + basis / 2.0),
            "right" | "bottom" => Some(base + basis),
            _ => parse_transform_length(token, basis).map(|v| base + v),
        }
    };
    let ox = parts
        .first()
        .and_then(|token| resolve(token, rect.width as f32, rect.x as f32))
        .unwrap_or(cx);
    let oy = parts
        .get(1)
        .and_then(|token| resolve(token, rect.height as f32, rect.y as f32))
        .unwrap_or(cy);
    (ox, oy)
}

/// Apply a 2D affine transform around `(origin_x, origin_y)` to every
/// rect in `nodes`, replacing each rect with the AABB of its four
/// transformed corners. Used post-layout to push transform-induced
/// position changes into hit-test space without disturbing flow.
fn apply_transform_to_subtree(
    nodes: &mut [LayoutNode],
    matrix: &AffineMatrix,
    origin_x: f32,
    origin_y: f32,
) {
    for node in nodes {
        node.rect = transformed_rect(node.rect, matrix, origin_x, origin_y);
    }
}

fn apply_transform_to_element_boxes(
    element_boxes: &mut [Option<LayoutRect>],
    elements: &[NodeId],
    matrix: &AffineMatrix,
    origin_x: f32,
    origin_y: f32,
) {
    for element in elements {
        if let Some(rect) = element_boxes
            .get_mut(element.0 as usize)
            .and_then(Option::as_mut)
        {
            *rect = transformed_rect(*rect, matrix, origin_x, origin_y);
        }
    }
}

fn transformed_rect(
    rect: LayoutRect,
    matrix: &AffineMatrix,
    origin_x: f32,
    origin_y: f32,
) -> LayoutRect {
    let nx = rect.x as f32;
    let ny = rect.y as f32;
    let nw = rect.width as f32;
    let nh = rect.height as f32;
    let corners = [(nx, ny), (nx + nw, ny), (nx + nw, ny + nh), (nx, ny + nh)];
    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    for (px, py) in corners {
        let (tx, ty) = matrix.transform_point(px - origin_x, py - origin_y);
        let final_x = tx + origin_x;
        let final_y = ty + origin_y;
        min_x = min_x.min(final_x);
        min_y = min_y.min(final_y);
        max_x = max_x.max(final_x);
        max_y = max_y.max(final_y);
    }
    LayoutRect {
        x: min_x.round() as i32,
        y: min_y.round() as i32,
        width: (max_x - min_x).round().max(0.0) as i32,
        height: (max_y - min_y).round().max(0.0) as i32,
    }
}

fn normalize_text(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn normalize_text_for_white_space(value: &str, white_space: &str) -> String {
    let raw = value.replace("\r\n", "\n").replace('\r', "\n");
    if raw.is_empty() {
        return String::new();
    }
    match white_space {
        "pre" | "pre-wrap" | "break-spaces" => raw.replace('\t', "    "),
        "pre-line" => raw
            .lines()
            .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string(),
        _ => normalize_text(&raw),
    }
}

fn parse_border_spacing(value: Option<&str>) -> (i32, i32) {
    let parts = value
        .unwrap_or("2px")
        .split_whitespace()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    let x = parse_px(parts.first().copied()).unwrap_or(2);
    let y = parse_px(parts.get(1).copied()).unwrap_or(x);
    (x, y)
}

fn clamp(value: i32, min: i32, max: i32) -> i32 {
    value.max(min).min(max)
}

fn children_len_bound(document: &DocumentArena, parent: NodeId) -> usize {
    composed_element_children(document, parent).len()
}

#[cfg(test)]
mod tests {
    use super::{create_layout_snapshot, LayoutCache, LayoutOptions, NodeKind};
    use steer_css::ComputedStyle;
    use steer_dom::{DocumentArena, ShadowRootMode};

    fn snapshot(html: &str) -> super::LayoutSnapshot {
        snapshot_with_options(html, LayoutOptions::default())
    }

    fn snapshot_with_options(html: &str, options: LayoutOptions) -> super::LayoutSnapshot {
        let document = DocumentArena::parse(html).expect("fixture should parse");
        create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                include_chrome: false,
                ..options
            },
        )
    }

    fn node<'a>(snapshot: &'a super::LayoutSnapshot, selector: &str) -> &'a super::LayoutNode {
        snapshot
            .nodes
            .iter()
            .find(|node| node.selector == selector)
            .unwrap_or_else(|| panic!("missing selector {selector}"))
    }

    #[test]
    fn document_reset_releases_pathologically_oversized_style_capacity() {
        let mut cache = LayoutCache::new();
        cache.styles.reserve(64 * 1024);
        for index in 0..32 * 1024 {
            cache
                .styles
                .insert(steer_dom::NodeId(index), ComputedStyle::default());
        }
        let prior_capacity = cache.styles.capacity();

        cache.reset_for_document(128);

        assert!(cache.styles.is_empty());
        assert!(cache.styles.capacity() < prior_capacity);
        assert!(cache.styles.capacity() <= 16 * 1024);
    }

    #[test]
    fn document_reset_reuses_capacity_for_a_similarly_sized_page() {
        let mut cache = LayoutCache::new();
        cache.styles.reserve(8 * 1024);
        let prior_capacity = cache.styles.capacity();

        cache.reset_for_document(8 * 1024);

        assert_eq!(cache.styles.capacity(), prior_capacity);
    }

    #[test]
    fn is_stable_css_ident_rejects_framework_generated_tokens() {
        // Stable, hand-authored identifiers.
        assert!(super::is_stable_css_ident("searchInput"));
        assert!(super::is_stable_css_ident("gh-ac"));
        assert!(super::is_stable_css_ident("__next"));
        assert!(super::is_stable_css_ident("id_q"));
        // Volatile / invalid: React useId, Radix, Headless UI, Tailwind variants.
        assert!(!super::is_stable_css_ident(":r0:"));
        assert!(!super::is_stable_css_ident(":R1sq8q6:"));
        assert!(!super::is_stable_css_ident("md:flex"));
        assert!(!super::is_stable_css_ident("hover:bg-black"));
        assert!(!super::is_stable_css_ident("1leading-digit"));
        assert!(!super::is_stable_css_ident(""));
    }

    #[test]
    fn selector_skips_volatile_ids_and_anchors_on_stable_ancestor() {
        // A React useId on the element and a Tailwind variant class would both
        // produce an invalid, render-volatile selector. The agent-facing
        // selector must drop them, stay valid CSS, and anchor on the nearest
        // stable ancestor id.
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <main id="root">
                <input id=":r0:" class="md:flex w-full"
                       style="display:block;width:120px;height:24px">
              </main>
            </body></html>
            "#,
        );
        let input = snapshot
            .nodes
            .iter()
            .find(|node| node.tag_name == "input")
            .expect("input should be laid out");
        assert!(
            !input.selector.contains(":r0:"),
            "volatile id leaked into selector: {}",
            input.selector
        );
        assert!(
            !input.selector.contains("md:flex"),
            "colon class leaked into selector: {}",
            input.selector
        );
        assert!(
            input.selector.contains("#root"),
            "expected anchor on stable ancestor id, got: {}",
            input.selector
        );
        assert!(
            input.selector.contains("input"),
            "expected structural tag, got: {}",
            input.selector
        );
    }

    #[test]
    fn lays_out_shadow_slots_with_assigned_and_fallback_content() {
        let mut document = DocumentArena::parse(
            r#"
            <html><body style="margin:0">
              <x-card id="host" style="display:block; width:220px">
                <span id="body" style="display:block; height:30px; background:rgb(0, 128, 0)">Body</span>
                <span id="label" slot="label" style="display:block; height:20px; background:rgb(255, 0, 0)">Label</span>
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
                <div id="shadow" style="display:block; padding:4px">
                  <slot name="label"></slot>
                  <slot></slot>
                  <slot name="missing"><span id="fallback" style="display:block; height:10px; background:rgb(0, 0, 255)">Fallback</span></slot>
                </div>
                "#,
            )
            .expect("shadow content should parse");

        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                include_chrome: false,
                viewport_width: 320,
                viewport_height: 200,
                ..LayoutOptions::default()
            },
        );

        let host_node = node(&snapshot, "#host");
        let label = node(&snapshot, "#label");
        let body = node(&snapshot, "#body");
        let fallback = node(&snapshot, "#fallback");

        assert_eq!(host_node.text, "");
        assert_eq!(label.text, "Label");
        assert_eq!(body.text, "Body");
        assert_eq!(fallback.text, "Fallback");
        assert!(label.rect.y < body.rect.y);
        assert!(body.rect.y < fallback.rect.y);
        assert_eq!(label.rect.x, 4);
        assert_eq!(body.rect.x, 4);
        assert_eq!(fallback.rect.x, 4);
    }

    #[test]
    fn applies_shadow_host_and_slotted_styles_during_layout() {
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
                  :host(.primary) { display:block; width:120px; height:60px; }
                  ::slotted(#projected) { display:block; width:80px; height:40px; }
                </style>
                <slot name="label"></slot>
                "#,
            )
            .expect("shadow content should parse");

        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                include_chrome: false,
                viewport_width: 320,
                viewport_height: 200,
                ..LayoutOptions::default()
            },
        );

        let host_node = node(&snapshot, "#host");
        let projected = node(&snapshot, "#projected");

        assert_eq!(host_node.rect.width, 120);
        assert_eq!(host_node.rect.height, 60);
        assert_eq!(projected.rect.width, 80);
        assert_eq!(projected.rect.height, 40);
    }

    #[test]
    fn includes_generated_before_and_after_content_in_layout_text() {
        let snapshot = snapshot(
            r#"
            <html>
              <head>
                <style>
                  #target { display:inline-block; font-size:16px; }
                  #target::before { content:"[" attr(data-prefix) "] "; }
                  #target::after { content:"!"; }
                </style>
              </head>
              <body style="margin:0">
                <span id="target" data-prefix="AI">Ready</span>
              </body>
            </html>
            "#,
        );

        let target = node(&snapshot, "#target");
        assert_eq!(target.text, "[AI] Ready!");
        assert!(target.rect.width > 70);
    }

    #[test]
    fn includes_visible_list_markers_in_layout_text() {
        let snapshot = snapshot(
            r#"
            <html>
              <head>
                <style>
                  body { margin:0; }
                  body { counter-reset: step 4; }
                  ul, ol { margin:0; }
                  #letters { list-style-type: upper-alpha; }
                  #custom::marker { content:counter(list-item, decimal-leading-zero) ": " attr(data-step) " "; }
                  #heading::before { counter-increment: step; content:"Step " counter(step) ": "; }
                  ol.outline { counter-reset: item; }
                  ol.outline li { list-style-type:none; }
                  ol.outline li::before { counter-increment:item; content:counters(item, ".") " "; }
                  ol.outline ol { counter-reset:item; }
                </style>
              </head>
              <body>
                <ul id="tasks"><li id="milk">Milk</li><li id="eggs">Eggs</li></ul>
                <ol id="steps" start="3"><li id="third">Third</li><li id="fourth">Fourth</li></ol>
                <ol id="letters"><li id="alpha">Alpha</li><li id="bravo">Bravo</li></ol>
                <ol><li id="custom" value="12" data-step="42">Custom</li></ol>
                <h2 id="heading">Install</h2>
                <ol class="outline">
                  <li id="outline-one">One
                    <ol>
                      <li id="outline-one-one">One one</li>
                      <li id="outline-one-two">One two</li>
                    </ol>
                  </li>
                  <li id="outline-two">Two</li>
                </ol>
              </body>
            </html>
            "#,
        );

        assert_eq!(node(&snapshot, "#milk").text, "• Milk");
        assert_eq!(node(&snapshot, "#eggs").text, "• Eggs");
        assert_eq!(node(&snapshot, "#third").text, "3. Third");
        assert_eq!(node(&snapshot, "#fourth").text, "4. Fourth");
        assert_eq!(node(&snapshot, "#alpha").text, "A. Alpha");
        assert_eq!(node(&snapshot, "#bravo").text, "B. Bravo");
        assert_eq!(node(&snapshot, "#custom").text, "12: 42 Custom");
        assert_eq!(node(&snapshot, "#heading").text, "Step 5: Install");
        assert_eq!(node(&snapshot, "#outline-one").text, "1 One");
        assert_eq!(node(&snapshot, "#outline-one-one").text, "1.1 One one");
        assert_eq!(node(&snapshot, "#outline-one-two").text, "1.2 One two");
        assert_eq!(node(&snapshot, "#outline-two").text, "2 Two");
    }

    #[test]
    fn stacks_block_children_top_to_bottom() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="one" style="height:40px"></div>
              <div id="two" style="height:40px"></div>
              <div id="three" style="height:40px"></div>
            </body></html>
            "#,
        );

        assert_eq!(node(&snapshot, "#one").rect.y, 0);
        assert_eq!(node(&snapshot, "#two").rect.y, 40);
        assert_eq!(node(&snapshot, "#three").rect.y, 80);
    }

    #[test]
    fn labels_are_actionable_layout_targets() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <label id="terms-label" for="terms" style="display:block;width:160px;height:32px">Accept terms</label>
              <input id="terms" type="checkbox">
            </body></html>
            "#,
        );

        assert!(node(&snapshot, "#terms-label").actionable);
        assert!(node(&snapshot, "#terms").actionable);
    }

    #[test]
    fn scroll_offsets_nodes_without_shrinking_content_size() {
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="tall" style="height:900px"></div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 320,
                viewport_height: 240,
                scroll_y: 300,
                ..LayoutOptions::default()
            },
        );

        assert_eq!(node(&snapshot, "#tall").rect.y, -300);
        assert_eq!(snapshot.content_size.width, 320);
        assert_eq!(snapshot.content_size.height, 924);
    }

    #[test]
    fn lays_out_flex_rows_side_by_side() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="row" style="display:flex;width:600px">
                <div id="a" style="flex:1;height:40px"></div>
                <div id="b" style="flex:1;height:40px"></div>
                <div id="c" style="flex:1;height:40px"></div>
              </div>
            </body></html>
            "#,
        );

        let a = node(&snapshot, "#a");
        let b = node(&snapshot, "#b");
        let c = node(&snapshot, "#c");
        assert_eq!(a.rect.y, 0);
        assert_eq!(b.rect.y, 0);
        assert_eq!(c.rect.y, 0);
        assert!(a.rect.x < b.rect.x);
        assert!(b.rect.x < c.rect.x);
    }

    #[test]
    fn aligns_table_cells_by_column() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <table id="table" style="width:600px;border-collapse:collapse">
                <tr>
                  <td id="r1c1">A</td>
                  <td id="r1c2">B</td>
                  <td id="r1c3">C</td>
                </tr>
                <tr>
                  <td id="r2c1">D</td>
                  <td id="r2c2">E</td>
                  <td id="r2c3">F</td>
                </tr>
              </table>
            </body></html>
            "#,
        );

        assert_eq!(
            node(&snapshot, "#r1c2").rect.x,
            node(&snapshot, "#r2c2").rect.x
        );
        assert_eq!(
            node(&snapshot, "#r1c3").rect.x,
            node(&snapshot, "#r2c3").rect.x
        );
    }

    #[test]
    fn wraps_inline_content_around_left_float() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0;width:320px">
              <div id="float" style="float:left;width:100px;height:80px"></div>
              <span id="text">This is enough text to sit beside the float on the first line.</span>
            </body></html>
            "#,
        );

        assert_eq!(node(&snapshot, "#float").rect.x, 0);
        assert!(node(&snapshot, "#text").rect.x >= 100);
    }

    #[test]
    fn collapses_adjacent_vertical_margins() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="one" style="height:40px;margin-bottom:30px"></div>
              <div id="two" style="height:40px;margin-top:20px"></div>
            </body></html>
            "#,
        );

        assert_eq!(node(&snapshot, "#one").rect.y, 0);
        assert_eq!(node(&snapshot, "#two").rect.y, 70);
    }

    #[test]
    fn emits_browser_chrome_nodes_when_requested() {
        let document =
            DocumentArena::parse("<html><body style=\"margin:0\"><div>hello</div></body></html>")
                .expect("fixture should parse");
        let snapshot =
            create_layout_snapshot(&document, "https://example.com", LayoutOptions::default());
        assert!(snapshot
            .nodes
            .iter()
            .any(|node| node.kind == NodeKind::Chrome));
        assert!(snapshot
            .nodes
            .iter()
            .any(|node| node.selector == "chrome.toolbar"));
        assert_eq!(snapshot.chrome_height, 68);
    }

    #[test]
    fn resolves_calc_lengths_inside_layout() {
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="calc" style="width:calc(100% - 40px);height:20px"></div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 800,
                ..LayoutOptions::default()
            },
        );

        assert_eq!(node(&snapshot, "#calc").rect.width, 760);
    }

    #[test]
    fn wraps_flex_items_onto_multiple_rows() {
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="row" style="display:flex;flex-wrap:wrap;width:200px">
                <div id="a" style="width:100px;height:40px"></div>
                <div id="b" style="width:100px;height:40px"></div>
                <div id="c" style="width:100px;height:40px"></div>
              </div>
            </body></html>
            "#,
            LayoutOptions::default(),
        );

        assert_eq!(node(&snapshot, "#a").rect.y, 0);
        assert_eq!(node(&snapshot, "#b").rect.y, 0);
        assert!(node(&snapshot, "#c").rect.y >= 40);
    }

    #[test]
    fn centers_wrapped_flex_lines_with_align_content() {
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="row" style="display:flex;flex-wrap:wrap;align-content:center;width:200px;height:200px">
                <div id="a" style="width:100px;height:40px"></div>
                <div id="b" style="width:100px;height:40px"></div>
                <div id="c" style="width:100px;height:40px"></div>
              </div>
            </body></html>
            "#,
            LayoutOptions::default(),
        );

        assert_eq!(node(&snapshot, "#a").rect.y, 60);
        assert_eq!(node(&snapshot, "#b").rect.y, 60);
        assert_eq!(node(&snapshot, "#c").rect.y, 100);
    }

    #[test]
    fn distributes_grid_fraction_tracks_by_ratio() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="grid" style="display:grid;width:600px;grid-template-columns:1fr 2fr">
                <div id="a" style="height:40px"></div>
                <div id="b" style="height:40px"></div>
              </div>
            </body></html>
            "#,
        );

        assert_eq!(node(&snapshot, "#a").rect.width, 200);
        assert_eq!(node(&snapshot, "#b").rect.width, 400);
        assert_eq!(node(&snapshot, "#b").rect.x, 200);
    }

    #[test]
    fn respects_explicit_grid_column_placement() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="grid" style="display:grid;width:600px;grid-template-columns:repeat(3, 1fr)">
                <div id="a" style="height:40px"></div>
                <div id="b" style="height:40px;grid-column:2 / 4"></div>
              </div>
            </body></html>
            "#,
        );

        assert_eq!(node(&snapshot, "#a").rect.x, 0);
        assert_eq!(node(&snapshot, "#b").rect.x, 200);
        assert_eq!(node(&snapshot, "#b").rect.width, 400);
    }

    #[test]
    fn fixed_sidebar_grid_gives_flex_column_the_remaining_width() {
        // `<fixed> minmax(0, 1fr)` — the Wikipedia page grid. The content
        // column must take the leftover width, not an even half.
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="grid" style="display:grid;width:1000px;grid-template-columns:200px minmax(0, 1fr)">
                <div id="side" style="height:40px"></div>
                <div id="content" style="height:40px"></div>
              </div>
            </body></html>
            "#,
        );

        assert_eq!(node(&snapshot, "#side").rect.width, 200);
        assert_eq!(node(&snapshot, "#content").rect.x, 200);
        assert_eq!(node(&snapshot, "#content").rect.width, 800);
    }

    #[test]
    fn minmax_length_track_absorbs_free_space_without_fr() {
        // `minmax(0, 600px) min-content` — main content column with no `fr`
        // track. The capped track grows to fill the row up to its max rather
        // than collapsing to its 0 min.
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="grid" style="display:grid;width:1000px;grid-template-columns:minmax(0, 600px) min-content">
                <div id="main" style="height:40px"></div>
              </div>
            </body></html>
            "#,
        );

        assert_eq!(node(&snapshot, "#main").rect.width, 600);
    }

    #[test]
    fn percent_height_flex_box_collapses_against_indefinite_parent() {
        // `height:100%` on a flex box whose parent has auto height must
        // shrink-wrap its content, not inflate to the viewport. This is the
        // Wikipedia logo bug: a 22px wordmark stretched the whole header to
        // the full window height.
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="bar" style="display:flex;align-items:center">
                <a id="logo" style="display:flex;height:100%">
                  <span id="mark" style="display:block;width:140px;height:22px"></span>
                </a>
              </div>
            </body></html>
            "#,
        );

        assert!(
            node(&snapshot, "#logo").rect.height <= 40,
            "logo height {} should track its 22px content, not the viewport",
            node(&snapshot, "#logo").rect.height
        );
    }

    #[test]
    fn filters_media_rules_outside_the_viewport_range() {
        let snapshot = snapshot_with_options(
            r#"
            <html>
              <head>
                <style>
                  #wide { display: none; }
                  @media (min-width: 1200px) {
                    #wide { display: block; width: 200px; height: 20px; }
                  }
                </style>
              </head>
              <body style="margin:0">
                <div id="wide">Wide only</div>
              </body>
            </html>
            "#,
            LayoutOptions {
                viewport_width: 800,
                ..LayoutOptions::default()
            },
        );

        assert!(snapshot.nodes.iter().all(|node| node.selector != "#wide"));
    }

    #[test]
    fn display_none_excludes_element_and_descendants_from_layout() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="hidden" style="display:none">
                <span id="inner">should not appear</span>
                <button id="inner-btn">no click</button>
              </div>
              <p id="visible">visible</p>
            </body></html>
            "#,
        );
        // Neither the hidden ancestor nor any descendant should produce
        // layout entries — agents must not be able to `elementFromPoint`
        // through to a descendant of `display:none`, and
        // `getBoundingClientRect` must report a zero rect.
        for selector in ["#hidden", "#inner", "#inner-btn"] {
            assert!(
                snapshot.nodes.iter().all(|node| node.selector != selector),
                "{selector} should be excluded from layout"
            );
        }
        assert!(snapshot
            .nodes
            .iter()
            .any(|node| node.selector == "#visible"));
    }

    #[test]
    fn visibility_hidden_keeps_layout_but_makes_node_invisible() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="cloak" style="visibility:hidden; height:40px">
                <span id="child">child</span>
              </div>
            </body></html>
            "#,
        );
        // visibility:hidden differs from display:none — the element is
        // still in the layout tree (so its rect contributes to flow) but
        // it must not be a hit-test candidate. Descendants inherit
        // visibility unless they override.
        let cloak = node(&snapshot, "#cloak");
        assert!(!cloak.visible, "visibility:hidden must not be hittable");
        let child = snapshot.nodes.iter().find(|node| node.selector == "#child");
        if let Some(child) = child {
            assert!(!child.visible, "child inherits visibility:hidden");
        }
    }

    #[test]
    fn aspect_ratio_derives_height_from_width() {
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="hero" style="width:640px; aspect-ratio: 16 / 9"></div>
              <div id="square" style="width:200px; aspect-ratio: 1 / 1"></div>
              <div id="single" style="width:300px; aspect-ratio: 2"></div>
              <div id="border-box" style="width:200px; aspect-ratio: 16/9; box-sizing:border-box; padding:10px"></div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 1024,
                viewport_height: 800,
                ..LayoutOptions::default()
            },
        );
        let hero = node(&snapshot, "#hero");
        assert_eq!(hero.rect.height, 360, "640 × 9/16 = 360");
        let square = node(&snapshot, "#square");
        assert_eq!(square.rect.height, 200, "1:1 should be square");
        let single = node(&snapshot, "#single");
        assert_eq!(single.rect.height, 150, "2:1 → 300/2 = 150");
        // border-box: 200×9/16 = 112.5 → round 113. Padding doesn't add.
        let border_box = node(&snapshot, "#border-box");
        assert_eq!(border_box.rect.height, 113);
    }

    #[test]
    fn replaced_elements_default_to_300x150_per_spec() {
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <iframe id="default-iframe" srcdoc="<p>x</p>"></iframe>
              <img id="default-img" alt="i">
              <canvas id="default-canvas"></canvas>
              <video id="default-video"></video>
              <iframe id="sized-iframe" srcdoc="<p>x</p>" width="500" height="200"></iframe>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 1024,
                viewport_height: 800,
                ..LayoutOptions::default()
            },
        );
        for selector in ["#default-iframe", "#default-canvas", "#default-video"] {
            let n = node(&snapshot, selector);
            assert_eq!(
                (n.rect.width, n.rect.height),
                (300, 150),
                "{selector} should default to 300x150 per CSS spec, got ({}, {})",
                n.rect.width,
                n.rect.height,
            );
        }
        // A dimensionless <img> is NOT a 300x150 box: the engine can't
        // decode it, so it collapses to its alt text (broken-image
        // behavior) instead of inflating layout.
        let img = node(&snapshot, "#default-img");
        assert!(
            img.rect.width < 100 && img.rect.height < 60,
            "dimensionless <img> should collapse to alt text, got ({}, {})",
            img.rect.width,
            img.rect.height,
        );
        let sized = node(&snapshot, "#sized-iframe");
        assert_eq!(
            (sized.rect.width, sized.rect.height),
            (500, 200),
            "explicit width/height attributes must override the spec default",
        );
    }

    #[test]
    fn anonymous_structural_parent_keeps_child_intrinsic_height_geometry() {
        let document = DocumentArena::parse(
            r#"
            <html><body style="margin:0">
              <div><canvas></canvas></div>
            </body></html>
            "#,
        )
        .expect("fixture should parse");
        let parent = document
            .query_selector(document.document(), "div")
            .expect("parent should exist");
        let canvas = document
            .query_selector(document.document(), "canvas")
            .expect("canvas should exist");
        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                include_chrome: false,
                viewport_width: 1024,
                viewport_height: 800,
                ..LayoutOptions::default()
            },
        );

        assert!(
            snapshot
                .nodes
                .iter()
                .all(|layout_node| layout_node.dom_node_id != Some(parent.0)),
            "unpainted wrapper should stay out of semantic/paint nodes"
        );
        assert_eq!(
            snapshot
                .element_rect(canvas)
                .map(|rect| (rect.width, rect.height)),
            Some((300, 150)),
        );
        assert_eq!(
            snapshot
                .element_rect(parent)
                .map(|rect| (rect.width, rect.height)),
            Some((1024, 150)),
            "anonymous parent geometry must contain its intrinsic canvas"
        );
    }

    #[test]
    fn src_less_img_with_css_size_keeps_flow_box() {
        // Lazy-load pattern: src-less placeholders sized via CSS must still
        // occupy their styled box at the real flow position so
        // IntersectionObserver can fire when scrolled into view.
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="spacer" style="height:2000px"></div>
              <div id="lazy-imgs">
                <img alt="one" style="display:block;width:200px;height:150px;margin:0 0 20px 0">
                <img alt="two" style="display:block;width:200px;height:150px;margin:0 0 20px 0">
              </div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 1024,
                viewport_height: 800,
                ..LayoutOptions::default()
            },
        );
        let imgs: Vec<_> = snapshot
            .nodes
            .iter()
            .filter(|n| n.tag_name == "img")
            .collect();
        assert_eq!(imgs.len(), 2, "both src-less imgs must emit layout boxes");
        for img in &imgs {
            assert_eq!(
                (img.rect.width, img.rect.height),
                (200, 150),
                "CSS-sized src-less img must keep styled box, got ({}, {}) selector={}",
                img.rect.width,
                img.rect.height,
                img.selector,
            );
            assert!(
                img.rect.y >= 2000,
                "img must sit below the spacer at its flow position, got y={}",
                img.rect.y,
            );
        }
        assert!(
            imgs[1].rect.y > imgs[0].rect.y,
            "second img must stack below the first",
        );
    }

    #[test]
    fn src_less_img_with_html_size_attrs_keeps_flow_box() {
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="spacer" style="height:500px"></div>
              <img id="ph" alt="ph" width="180" height="90">
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 1024,
                viewport_height: 800,
                ..LayoutOptions::default()
            },
        );
        let img = node(&snapshot, "#ph");
        assert_eq!((img.rect.width, img.rect.height), (180, 90));
        assert!(
            img.rect.y >= 500,
            "attr-sized img must keep flow y, got {}",
            img.rect.y
        );
    }

    #[test]
    fn hidden_attribute_excludes_element_from_layout() {
        let snapshot = snapshot(
            r#"
            <html><body style="margin:0">
              <div id="ghost" hidden><span id="ghost-child">x</span></div>
              <p id="seen">seen</p>
            </body></html>
            "#,
        );
        // The HTML `hidden` attribute is equivalent to `display:none`.
        for selector in ["#ghost", "#ghost-child"] {
            assert!(
                snapshot.nodes.iter().all(|node| node.selector != selector),
                "{selector} should be excluded from layout"
            );
        }
        assert!(snapshot.nodes.iter().any(|node| node.selector == "#seen"));
    }

    #[test]
    fn absolute_bottom_anchor_uses_final_height_for_y() {
        // `position:absolute; bottom:20px` with auto height should
        // place the bottom edge of the box 20px from the containing
        // block's bottom, regardless of how tall the box ends up.
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="container" style="position:relative; width:400px; height:400px">
                <div id="dock" style="position:absolute; left:0; bottom:20px; width:200px; padding:8px">
                  <p style="height:60px;margin:0">content</p>
                </div>
              </div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 1024,
                viewport_height: 800,
                ..LayoutOptions::default()
            },
        );
        let dock = node(&snapshot, "#dock");
        // Container starts at y=0 and is 400px tall. dock is
        // padding:8px + content 60px = 76px tall. Bottom edge must be
        // at y=380, so y_top = 304.
        assert_eq!(dock.rect.height, 76);
        assert_eq!(dock.rect.y, 400 - 20 - 76);
    }

    #[test]
    fn absolute_right_anchor_uses_intrinsic_width() {
        // A `position:absolute; right:16px` button must shrink to its
        // intrinsic width and anchor its right edge at the containing
        // block right - 16, instead of stretching to fill the parent.
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="container" style="position:relative; width:500px; height:200px">
                <button id="close" style="position:absolute; right:16px; top:8px">x</button>
              </div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 1024,
                viewport_height: 800,
                ..LayoutOptions::default()
            },
        );
        let close = node(&snapshot, "#close");
        // Right edge should be at 500 - 16 = 484; element should not
        // span the full container width.
        assert!(
            close.rect.width < 200,
            "close button should shrink to intrinsic width, got {}",
            close.rect.width
        );
        assert_eq!(close.rect.x + close.rect.width, 500 - 16);
    }

    #[test]
    fn sticky_right_clamps_into_scrollport() {
        // A sticky element with `right:8px` and a wider natural
        // position must shift left so its right edge sits inside the
        // scrollport.
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="dock" style="position:sticky; right:8px; width:80px; height:30px; margin-left:auto"></div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 400,
                viewport_height: 200,
                ..LayoutOptions::default()
            },
        );
        let dock = node(&snapshot, "#dock");
        // Without margin-left:auto interference, sticky right must
        // ensure rect_x + rect_width <= viewport_width - right.
        assert!(
            dock.rect.x + dock.rect.width <= 400 - 8,
            "sticky right should keep right edge within scrollport, got x={} width={}",
            dock.rect.x,
            dock.rect.width,
        );
    }

    #[test]
    fn sticky_bottom_clamps_into_scrollport() {
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="filler" style="height:1000px"></div>
              <div id="footer" style="position:sticky; bottom:0; height:40px"></div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 1024,
                viewport_height: 600,
                ..LayoutOptions::default()
            },
        );
        let footer = node(&snapshot, "#footer");
        // Natural y for #footer is 1000, but sticky bottom should hold
        // it inside the scrollport so y + height <= 600.
        assert!(
            footer.rect.y + footer.rect.height <= 600,
            "sticky bottom should clamp footer into scrollport, got y={} h={}",
            footer.rect.y,
            footer.rect.height,
        );
    }

    #[test]
    fn translate_shifts_hit_rect() {
        // `transform: translate(50px, 30px)` must shift the box's
        // hit-test rect by exactly that amount — that's what makes
        // a clicked drawer/menu reach the visually-displayed position.
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="box" style="width:100px; height:60px; transform: translate(50px, 30px)"></div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 800,
                viewport_height: 600,
                ..LayoutOptions::default()
            },
        );
        let b = node(&snapshot, "#box");
        assert_eq!(
            (b.rect.x, b.rect.y, b.rect.width, b.rect.height),
            (50, 30, 100, 60)
        );
    }

    #[test]
    fn translate_percent_resolves_against_self() {
        // `translate(-50%, -50%)` is the canonical centering pattern.
        // 100px box, top-left at (200, 100), translates by (-50, -30).
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="centered" style="position:absolute; left:200px; top:100px; width:100px; height:60px; transform: translate(-50%, -50%)"></div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 800,
                viewport_height: 600,
                ..LayoutOptions::default()
            },
        );
        let c = node(&snapshot, "#centered");
        assert_eq!((c.rect.x, c.rect.y), (200 - 50, 100 - 30));
    }

    #[test]
    fn transform_propagates_to_descendants() {
        // A transformed parent moves its children with it. A click at
        // the visually-displayed child position must reach the child.
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="parent" style="width:200px; height:100px; transform: translateX(40px)">
                <span id="child" style="display:inline-block; width:50px; height:20px"></span>
              </div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 800,
                viewport_height: 600,
                ..LayoutOptions::default()
            },
        );
        let parent = node(&snapshot, "#parent");
        let child = node(&snapshot, "#child");
        assert_eq!(parent.rect.x, 40);
        // Child should also have x >= 40 because the parent's transform
        // shifts the entire subtree.
        assert!(
            child.rect.x >= 40,
            "child should be moved with parent, got x={}",
            child.rect.x
        );
    }

    #[test]
    fn rotate_expands_aabb() {
        // A 100x40 box rotated 45° around its center has an AABB of
        // ~99x99 (sqrt(100^2+40^2) ≈ 107.7, but with the center fixed
        // at the original center). Verify width and height grew.
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="r" style="width:100px; height:40px; transform: rotate(45deg)"></div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 800,
                viewport_height: 600,
                ..LayoutOptions::default()
            },
        );
        let r = node(&snapshot, "#r");
        assert!(
            r.rect.width > 90 && r.rect.height > 90,
            "rotated AABB should expand both axes, got {}x{}",
            r.rect.width,
            r.rect.height,
        );
    }

    #[test]
    fn scale_grows_aabb_around_center() {
        // 100x40 box scaled by 2 has 200x80 size; default origin is
        // the center, so the box stays centered while the size doubles.
        let snapshot = snapshot_with_options(
            r#"
            <html><body style="margin:0">
              <div id="s" style="width:100px; height:40px; transform: scale(2)"></div>
            </body></html>
            "#,
            LayoutOptions {
                viewport_width: 800,
                viewport_height: 600,
                ..LayoutOptions::default()
            },
        );
        let s = node(&snapshot, "#s");
        assert_eq!((s.rect.width, s.rect.height), (200, 80));
        // Center (50, 20) preserved under default 50% 50% origin.
        assert_eq!(
            (s.rect.x + s.rect.width / 2, s.rect.y + s.rect.height / 2),
            (50, 20)
        );
    }
}
