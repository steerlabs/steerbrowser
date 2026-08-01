use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};
use steer_css::{
    build_author_rules_index, generated_content_for_pseudo_with_index,
    marker_text_for_element_with_index, resolve_computed_style_with_index,
    resolve_pseudo_computed_style_with_index, AuthorRulesIndex, ComputedStyle, StyleParseOptions,
    StyleRule,
};
use steer_dom::{DocumentArena, NodeId};
use steer_font::{normal_line_height, FontRequest, FontStyle};
use steer_layout::{LayoutRect, LayoutSnapshot, NodeKind};

const INLINE_TAGS: &[&str] = &[
    "a", "abbr", "b", "code", "em", "i", "kbd", "label", "mark", "small", "span", "strong", "sub",
    "sup", "time",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PaintOrderGroup {
    NegativeZIndex,
    BlockFlow,
    Floats,
    Inline,
    PositiveZIndex,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintBorderSide {
    pub width: i32,
    pub style: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintBorder {
    pub top: PaintBorderSide,
    pub right: PaintBorderSide,
    pub bottom: PaintBorderSide,
    pub left: PaintBorderSide,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintRadius {
    pub top_left: i32,
    pub top_right: i32,
    pub bottom_right: i32,
    pub bottom_left: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintStyle {
    pub display: String,
    pub visibility: String,
    pub opacity: f32,
    pub position: String,
    pub z_index: String,
    pub float: String,
    pub overflow_x: String,
    pub overflow_y: String,
    pub background_color: String,
    pub box_shadow: String,
    pub color: String,
    pub font_family: String,
    pub font_size: i32,
    pub font_weight: String,
    pub font_style: String,
    pub letter_spacing: f32,
    pub word_spacing: f32,
    pub line_height: i32,
    pub text_align: String,
    pub text_decoration_line: String,
    pub appearance: String,
    pub border: PaintBorder,
    pub border_radius: PaintRadius,
    pub transform: String,
    pub filter: String,
    pub isolation: String,
    pub will_change: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintTextRun {
    pub text: String,
    pub style: PaintStyle,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pseudo_element: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintNode {
    pub id: u32,
    pub kind: NodeKind,
    pub selector: String,
    pub tag_name: String,
    pub text: String,
    pub rect: LayoutRect,
    pub z_index: i32,
    pub actionable: bool,
    pub visible: bool,
    pub paint_order: usize,
    pub group: PaintOrderGroup,
    pub creates_stacking_context: bool,
    pub stacking_level: i32,
    pub style: PaintStyle,
    #[serde(default)]
    pub text_runs: Vec<PaintTextRun>,
    #[serde(default)]
    pub attributes: BTreeMap<String, String>,
    #[serde(default)]
    pub children: Vec<PaintNode>,
}

#[derive(Debug, Clone)]
struct PaintEntry {
    id: u32,
    layout_index: usize,
    parent_layout_index: Option<usize>,
    kind: NodeKind,
    selector: String,
    tag_name: String,
    text: String,
    rect: LayoutRect,
    z_index: i32,
    actionable: bool,
    visible: bool,
    group: PaintOrderGroup,
    creates_stacking_context: bool,
    stacking_level: i32,
    style: PaintStyle,
    text_runs: Vec<PaintTextRun>,
    attributes: BTreeMap<String, String>,
}

pub fn default_paint_order() -> [PaintOrderGroup; 5] {
    [
        PaintOrderGroup::NegativeZIndex,
        PaintOrderGroup::BlockFlow,
        PaintOrderGroup::Floats,
        PaintOrderGroup::Inline,
        PaintOrderGroup::PositiveZIndex,
    ]
}

pub fn create_paint_tree(
    document: &DocumentArena,
    snapshot: &LayoutSnapshot,
    author_rules: &[StyleRule],
) -> Vec<PaintNode> {
    create_paint_tree_clipped(document, snapshot, author_rules, None)
}

/// True iff two rects overlap with positive area. A zero-area rect never
/// intersects (it paints nothing regardless).
fn rect_intersects(a: LayoutRect, b: LayoutRect) -> bool {
    a.width > 0
        && a.height > 0
        && b.width > 0
        && b.height > 0
        && a.x < b.x + b.width
        && a.x + a.width > b.x
        && a.y < b.y + b.height
        && a.y + a.height > b.y
}

/// Build the paint tree, optionally culling everything outside a `visible`
/// band (the render surface rect, in the same scroll-adjusted coordinate
/// space as the layout rects).
///
/// Why this exists: a tall page (e.g. a 59 000 px Wikipedia article) has
/// thousands of layout nodes, but a viewport screenshot only shows ~720 px of
/// them. The dominant render cost is per-node *style resolution* + *text
/// shaping* in this function (~200 µs/node, measured) — so resolving all 5 000
/// nodes to paint the ~60 visible ones is ~30× wasted work, which is exactly
/// why the engine used to bail to a 1×1 placeholder above a DOM-size budget.
///
/// Culling is provably pixel-identical to the unculled tree: the rasterizer
/// already clips every node to the surface, so a node whose *entire subtree*
/// lies off-surface contributes zero pixels. We compute the keep-set by
/// marking every node whose own rect intersects the band and propagating
/// `keep` up the parent chain — so a kept node always has kept ancestors
/// (style inheritance and clip/stacking context stay intact), and a culled
/// node is guaranteed to have an all-off-surface subtree. Culled nodes still
/// get a placeholder entry (preserving every layout index and the tree
/// topology) but skip the two expensive calls.
pub fn create_paint_tree_clipped(
    document: &DocumentArena,
    snapshot: &LayoutSnapshot,
    author_rules: &[StyleRule],
    visible: Option<LayoutRect>,
) -> Vec<PaintNode> {
    // Map each layout node back to its DOM element directly via the
    // `dom_node_id` the layout pass already stamped on it. The old path
    // rebuilt a selector→element lookup by computing a unique CSS path
    // (`safe_selector`) for EVERY element in the document — an
    // O(nodes × depth × siblings) walk that dominated the whole render
    // (≈17.5 s on a large Wikipedia article, vs ~90 ms to actually
    // rasterize). The element id is already known, so no selector
    // round-trip is needed.
    let mut element_to_layout_index = HashMap::new();
    for (index, node) in snapshot.nodes.iter().enumerate() {
        if node.kind != NodeKind::Page {
            continue;
        }
        if let Some(dom_id) = node.dom_node_id {
            element_to_layout_index
                .entry(NodeId(dom_id))
                .or_insert(index);
        }
    }

    // Parent layout index per node — needed for the entries below and for
    // propagating the viewport keep-set up the tree. Cheap: one DOM
    // ancestor walk per node.
    let parent_index: Vec<Option<usize>> = snapshot
        .nodes
        .iter()
        .map(|node| {
            (node.kind == NodeKind::Page)
                .then(|| node.dom_node_id.map(NodeId))
                .flatten()
                .and_then(|element_id| {
                    nearest_layout_parent(document, element_id, &element_to_layout_index)
                })
        })
        .collect();

    // Viewport cull-set. None when no band is supplied (full unculled tree).
    let keep: Option<Vec<bool>> = visible.map(|band| {
        let mut keep = vec![false; snapshot.nodes.len()];
        for (index, node) in snapshot.nodes.iter().enumerate() {
            if !rect_intersects(node.rect, band) {
                continue;
            }
            // Mark this on-band node and every ancestor as kept.
            let mut cursor = Some(index);
            while let Some(idx) = cursor {
                if keep[idx] {
                    break;
                }
                keep[idx] = true;
                cursor = parent_index[idx];
            }
        }
        keep
    });

    // Build the selector index once and resolve every node's style through
    // it. The previous un-indexed path was Θ(dom × rules) — it scanned every
    // author rule for every element — which is why the engine bailed to a
    // 1×1 placeholder above a low DOM/rule budget. The index makes painting
    // roughly Θ(dom × matching-rules), so real pages render instead of
    // returning a blank placeholder.
    let author_index = build_author_rules_index(author_rules);
    let paint_style_options = StyleParseOptions::default();
    let mut style_cache = HashMap::new();
    let mut entries = Vec::with_capacity(snapshot.nodes.len());
    for (layout_index, node) in snapshot.nodes.iter().enumerate() {
        // Off-surface subtree: skip the expensive style + text work. The
        // node still gets a placeholder entry so indices and tree topology
        // are unchanged; it paints nothing because the rasterizer clips it.
        let culled = keep.as_ref().is_some_and(|keep| !keep[layout_index]);
        let element = if node.kind == NodeKind::Page && !culled {
            node.dom_node_id.map(NodeId)
        } else {
            None
        };
        let computed = element.map(|element_id| {
            resolve_computed_style_with_index(
                document,
                element_id,
                author_rules,
                &author_index,
                &mut style_cache,
                paint_style_options,
            )
        });
        let style = match node.kind {
            NodeKind::Chrome => chrome_style(node.selector.as_str()),
            NodeKind::Page => computed
                .as_ref()
                .map(|computed| style_from_computed(computed, &node.tag_name))
                .unwrap_or_else(|| chrome_style("chrome.missing")),
        };
        let text_runs = element
            .zip(computed.as_ref())
            .map(|(element_id, computed)| {
                generated_text_runs_for(
                    document,
                    element_id,
                    node.text.as_str(),
                    &style,
                    computed,
                    author_rules,
                    &author_index,
                    &mut style_cache,
                    &node.tag_name,
                )
            })
            .unwrap_or_default();
        let stacking_level = parse_z_index(style.z_index.as_str()).unwrap_or(0);
        let creates_stacking_context = creates_stacking_context(&style, stacking_level);
        let parent_layout_index = parent_index[layout_index];
        let attributes = element
            .map(|element_id| attributes_for(document, element_id))
            .unwrap_or_default();
        let group = paint_group_for(node.tag_name.as_str(), &style, stacking_level);

        entries.push(PaintEntry {
            id: node.id,
            layout_index,
            parent_layout_index,
            kind: node.kind,
            selector: node.selector.clone(),
            tag_name: node.tag_name.clone(),
            text: node.text.clone(),
            rect: node.rect,
            z_index: node.z_index,
            actionable: node.actionable,
            // Off-band (culled) nodes paint nothing: the keep-set already
            // marked every ancestor of an on-band node as kept, so a culled
            // node has no kept descendants and its whole subtree can be
            // skipped by the rasterizer. Without this, `paint_node_contents`
            // still shapes + rasterizes glyphs for every off-screen node and
            // discards them via per-pixel clipping — turning a viewport
            // capture of a tall page into O(total nodes) instead of
            // O(on-screen nodes) work (≈11 s vs ≈10 ms on a 21 000 px page).
            visible: node.visible && !culled,
            group,
            creates_stacking_context,
            stacking_level,
            style,
            text_runs,
            attributes,
        });
    }

    let parent_lookup = entries
        .iter()
        .enumerate()
        .map(|(index, entry)| (index, entry.parent_layout_index))
        .collect::<HashMap<usize, Option<usize>>>();
    let owner_by_index = entries
        .iter()
        .enumerate()
        .map(|(index, _)| (index, stacking_owner(index, &entries, &parent_lookup)))
        .collect::<HashMap<usize, Option<usize>>>();

    let mut ordinary_by_owner: HashMap<Option<usize>, Vec<usize>> = HashMap::new();
    let mut contexts_by_owner: HashMap<Option<usize>, Vec<usize>> = HashMap::new();
    let mut chrome = Vec::new();

    for (index, entry) in entries.iter().enumerate() {
        if entry.kind == NodeKind::Chrome {
            chrome.push(index);
            continue;
        }

        let owner = owner_by_index.get(&index).copied().unwrap_or(None);
        if entry.creates_stacking_context {
            contexts_by_owner.entry(owner).or_default().push(index);
        } else {
            ordinary_by_owner.entry(owner).or_default().push(index);
        }
    }

    chrome.sort_by_key(|index| (entries[*index].z_index, entries[*index].layout_index));

    let mut ordered = flatten_context(None, &entries, &ordinary_by_owner, &contexts_by_owner);
    ordered.extend(chrome);

    let mut child_indexes: HashMap<Option<usize>, Vec<usize>> = HashMap::new();
    for index in ordered {
        let parent = parent_lookup.get(&index).copied().unwrap_or(None);
        child_indexes.entry(parent).or_default().push(index);
    }

    let mut paint_order = 0usize;
    build_nodes(None, &entries, &child_indexes, &mut paint_order)
}

pub fn flatten_paint_tree(nodes: &[PaintNode]) -> Vec<PaintNode> {
    let mut flattened = Vec::new();
    flatten_into(nodes, &mut flattened);
    flattened
}

fn flatten_into(nodes: &[PaintNode], output: &mut Vec<PaintNode>) {
    for node in nodes {
        output.push(node.clone());
        flatten_into(&node.children, output);
    }
}

/// Shift every node's rect vertically by `dy` (in place, recursively). Used to
/// move a paint tree built in document coordinates into surface-local
/// coordinates when rendering a vertical window/tile of a tall page. Text run
/// positions derive from the node rect, so translating the rect is sufficient.
pub fn translate_paint_tree(nodes: &mut [PaintNode], dy: i32) {
    for node in nodes {
        node.rect.y += dy;
        translate_paint_tree(&mut node.children, dy);
    }
}

fn build_nodes(
    parent: Option<usize>,
    entries: &[PaintEntry],
    child_indexes: &HashMap<Option<usize>, Vec<usize>>,
    paint_order: &mut usize,
) -> Vec<PaintNode> {
    child_indexes
        .get(&parent)
        .into_iter()
        .flat_map(|indexes| indexes.iter())
        .map(|index| {
            let entry = &entries[*index];
            let current_order = *paint_order;
            *paint_order += 1;
            PaintNode {
                id: entry.id,
                kind: entry.kind,
                selector: entry.selector.clone(),
                tag_name: entry.tag_name.clone(),
                text: entry.text.clone(),
                rect: entry.rect,
                z_index: entry.z_index,
                actionable: entry.actionable,
                visible: entry.visible,
                paint_order: current_order,
                group: entry.group,
                creates_stacking_context: entry.creates_stacking_context,
                stacking_level: entry.stacking_level,
                style: entry.style.clone(),
                text_runs: entry.text_runs.clone(),
                attributes: entry.attributes.clone(),
                children: build_nodes(Some(*index), entries, child_indexes, paint_order),
            }
        })
        .collect()
}

fn flatten_context(
    owner: Option<usize>,
    entries: &[PaintEntry],
    ordinary_by_owner: &HashMap<Option<usize>, Vec<usize>>,
    contexts_by_owner: &HashMap<Option<usize>, Vec<usize>>,
) -> Vec<usize> {
    let mut ordered = Vec::new();
    if let Some(owner_index) = owner {
        ordered.push(owner_index);
    }

    let ordinary = ordinary_by_owner
        .get(&owner)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .sorted_by(|left, right| compare_ordinary(entries, *left, *right));
    let mut contexts = contexts_by_owner.get(&owner).cloned().unwrap_or_default();
    contexts.sort_by(|left, right| compare_context(entries, *left, *right));

    let negative = contexts
        .iter()
        .copied()
        .filter(|index| entries[*index].stacking_level < 0)
        .collect::<Vec<_>>();
    let zero = contexts
        .iter()
        .copied()
        .filter(|index| entries[*index].stacking_level == 0)
        .collect::<Vec<_>>();
    let positive = contexts
        .iter()
        .copied()
        .filter(|index| entries[*index].stacking_level > 0)
        .collect::<Vec<_>>();

    for context in negative {
        ordered.extend(flatten_context(
            Some(context),
            entries,
            ordinary_by_owner,
            contexts_by_owner,
        ));
    }
    ordered.extend(ordinary);
    for context in zero {
        ordered.extend(flatten_context(
            Some(context),
            entries,
            ordinary_by_owner,
            contexts_by_owner,
        ));
    }
    for context in positive {
        ordered.extend(flatten_context(
            Some(context),
            entries,
            ordinary_by_owner,
            contexts_by_owner,
        ));
    }
    ordered
}

fn compare_ordinary(entries: &[PaintEntry], left: usize, right: usize) -> std::cmp::Ordering {
    group_weight(entries[left].group)
        .cmp(&group_weight(entries[right].group))
        .then(entries[left].layout_index.cmp(&entries[right].layout_index))
}

fn compare_context(entries: &[PaintEntry], left: usize, right: usize) -> std::cmp::Ordering {
    entries[left]
        .stacking_level
        .cmp(&entries[right].stacking_level)
        .then(entries[left].layout_index.cmp(&entries[right].layout_index))
}

fn group_weight(group: PaintOrderGroup) -> usize {
    match group {
        PaintOrderGroup::NegativeZIndex => 0,
        PaintOrderGroup::BlockFlow => 1,
        PaintOrderGroup::Floats => 2,
        PaintOrderGroup::Inline => 3,
        PaintOrderGroup::PositiveZIndex => 4,
    }
}

fn nearest_layout_parent(
    document: &DocumentArena,
    element: NodeId,
    element_to_layout_index: &HashMap<NodeId, usize>,
) -> Option<usize> {
    let mut current = document.parent(element);
    while let Some(parent) = current {
        if let Some(layout_index) = element_to_layout_index.get(&parent) {
            return Some(*layout_index);
        }
        if let Some(host) = document.node(parent).shadow_host {
            if let Some(layout_index) = element_to_layout_index.get(&host) {
                return Some(*layout_index);
            }
            current = document.parent(host);
            continue;
        }
        current = document.parent(parent);
    }
    None
}

fn stacking_owner(
    index: usize,
    entries: &[PaintEntry],
    parent_lookup: &HashMap<usize, Option<usize>>,
) -> Option<usize> {
    let mut current = parent_lookup.get(&index).copied().unwrap_or(None);
    while let Some(parent) = current {
        if entries[parent].creates_stacking_context {
            return Some(parent);
        }
        current = parent_lookup.get(&parent).copied().unwrap_or(None);
    }
    None
}

fn attributes_for(document: &DocumentArena, element: NodeId) -> BTreeMap<String, String> {
    document
        .node(element)
        .attributes
        .iter()
        .map(|attribute| (attribute.name.clone(), attribute.value.clone()))
        .collect()
}

fn style_from_computed(computed: &ComputedStyle, tag_name: &str) -> PaintStyle {
    let color = computed.get("color").unwrap_or("rgb(0, 0, 0)").to_string();
    let font_size = parse_length_px(computed.get("font-size"))
        .unwrap_or(16)
        .max(8);
    PaintStyle {
        display: computed
            .get("display")
            .unwrap_or_else(|| default_display(tag_name))
            .to_string(),
        visibility: computed.get("visibility").unwrap_or("visible").to_string(),
        opacity: parse_opacity(computed.get("opacity")),
        position: computed.get("position").unwrap_or("static").to_string(),
        z_index: computed.get("z-index").unwrap_or("auto").to_string(),
        float: computed.get("float").unwrap_or("none").to_string(),
        overflow_x: computed
            .get("overflow-x")
            .or_else(|| computed.get("overflow"))
            .unwrap_or("visible")
            .to_string(),
        overflow_y: computed
            .get("overflow-y")
            .or_else(|| computed.get("overflow"))
            .unwrap_or("visible")
            .to_string(),
        background_color: computed
            .get("background-color")
            .unwrap_or("rgba(0, 0, 0, 0)")
            .to_string(),
        box_shadow: computed.get("box-shadow").unwrap_or("none").to_string(),
        color: color.clone(),
        font_family: computed
            .get("font-family")
            .unwrap_or("Geneva, sans-serif")
            .to_string(),
        font_size,
        font_weight: computed.get("font-weight").unwrap_or("400").to_string(),
        font_style: computed.get("font-style").unwrap_or("normal").to_string(),
        letter_spacing: parse_spacing_px(computed.get("letter-spacing")),
        word_spacing: parse_spacing_px(computed.get("word-spacing")),
        line_height: parse_line_height(computed, font_size),
        text_align: computed.get("text-align").unwrap_or("start").to_string(),
        text_decoration_line: computed
            .get("text-decoration-line")
            .unwrap_or("none")
            .to_string(),
        appearance: computed.get("appearance").unwrap_or("auto").to_string(),
        border: PaintBorder {
            top: border_side(computed, "top", &color),
            right: border_side(computed, "right", &color),
            bottom: border_side(computed, "bottom", &color),
            left: border_side(computed, "left", &color),
        },
        border_radius: border_radius(computed),
        transform: computed.get("transform").unwrap_or("none").to_string(),
        filter: computed.get("filter").unwrap_or("none").to_string(),
        isolation: computed.get("isolation").unwrap_or("auto").to_string(),
        will_change: computed.get("will-change").unwrap_or("auto").to_string(),
    }
}

#[allow(clippy::too_many_arguments)]
fn generated_text_runs_for(
    document: &DocumentArena,
    element: NodeId,
    text: &str,
    element_style: &PaintStyle,
    computed_style: &ComputedStyle,
    author_rules: &[StyleRule],
    index: &AuthorRulesIndex,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    tag_name: &str,
) -> Vec<PaintTextRun> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    let options = StyleParseOptions::default();
    // Resolve marker / ::before / ::after through the selector index. The
    // un-indexed variants scanned every author rule for every text node —
    // an O(text-nodes × rules) cost that, on a large article, dominated the
    // entire render (≈17.5 s in `create_paint_tree`).
    let marker = marker_text_for_element_with_index(
        document,
        element,
        computed_style,
        author_rules,
        index,
        cache,
        options,
    );
    let before = generated_content_for_pseudo_with_index(
        document,
        element,
        "before",
        author_rules,
        index,
        cache,
        options,
    );
    let after = generated_content_for_pseudo_with_index(
        document,
        element,
        "after",
        author_rules,
        index,
        cache,
        options,
    );
    if marker.is_none() && before.is_none() && after.is_none() {
        return Vec::new();
    }

    let mut remaining = text.to_string();
    let mut runs = Vec::new();
    if let Some(marker) = marker.as_ref().filter(|value| !value.is_empty()) {
        if let Some(next) = remaining.strip_prefix(marker) {
            runs.push(PaintTextRun {
                text: marker.clone(),
                style: pseudo_paint_style_for(
                    document,
                    element,
                    "marker",
                    author_rules,
                    index,
                    cache,
                    tag_name,
                )
                .unwrap_or_else(|| element_style.clone()),
                pseudo_element: Some("marker".to_string()),
            });
            remaining = next.to_string();
        }
    }
    if let Some(before) = before.as_ref().filter(|value| !value.is_empty()) {
        if let Some(next) = remaining.strip_prefix(before) {
            runs.push(PaintTextRun {
                text: before.clone(),
                style: pseudo_paint_style_for(
                    document,
                    element,
                    "before",
                    author_rules,
                    index,
                    cache,
                    tag_name,
                )
                .unwrap_or_else(|| element_style.clone()),
                pseudo_element: Some("before".to_string()),
            });
            remaining = next.to_string();
        }
    }
    let trailing_after = after
        .as_ref()
        .filter(|value| !value.is_empty())
        .and_then(|after| {
            remaining
                .strip_suffix(after)
                .map(|main| (after.clone(), main.to_string()))
        });
    if let Some((after, main)) = trailing_after {
        remaining = main;
        if !remaining.trim().is_empty() {
            runs.push(PaintTextRun {
                text: remaining.clone(),
                style: element_style.clone(),
                pseudo_element: None,
            });
        }
        runs.push(PaintTextRun {
            text: after,
            style: pseudo_paint_style_for(
                document,
                element,
                "after",
                author_rules,
                index,
                cache,
                tag_name,
            )
            .unwrap_or_else(|| element_style.clone()),
            pseudo_element: Some("after".to_string()),
        });
    } else if !remaining.trim().is_empty() {
        runs.push(PaintTextRun {
            text: remaining,
            style: element_style.clone(),
            pseudo_element: None,
        });
    }

    let reconstructed = runs.iter().map(|run| run.text.as_str()).collect::<String>();
    if reconstructed == text {
        runs
    } else {
        Vec::new()
    }
}

#[allow(clippy::too_many_arguments)]
fn pseudo_paint_style_for(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    author_rules: &[StyleRule],
    index: &AuthorRulesIndex,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    tag_name: &str,
) -> Option<PaintStyle> {
    resolve_pseudo_computed_style_with_index(
        document,
        element,
        pseudo_element,
        author_rules,
        index,
        cache,
        StyleParseOptions::default(),
    )
    .map(|style| style_from_computed(&style, tag_name))
}

fn chrome_style(selector: &str) -> PaintStyle {
    let (background, color, border_color) = match selector {
        "chrome.toolbar" => (
            "rgb(232, 236, 242)",
            "rgb(24, 32, 49)",
            "rgb(197, 205, 216)",
        ),
        "chrome.address" => (
            "rgb(255, 255, 255)",
            "rgb(39, 49, 68)",
            "rgb(183, 193, 207)",
        ),
        _ => (
            "rgb(244, 247, 252)",
            "rgb(24, 32, 49)",
            "rgb(189, 198, 211)",
        ),
    };
    PaintStyle {
        display: "block".to_string(),
        visibility: "visible".to_string(),
        opacity: 1.0,
        position: "fixed".to_string(),
        z_index: "10000".to_string(),
        float: "none".to_string(),
        overflow_x: "visible".to_string(),
        overflow_y: "visible".to_string(),
        background_color: background.to_string(),
        box_shadow: "none".to_string(),
        color: color.to_string(),
        font_family: "Geneva, sans-serif".to_string(),
        font_size: if selector == "chrome.address" { 16 } else { 18 },
        font_weight: if selector == "chrome.toolbar" {
            "600"
        } else {
            "500"
        }
        .to_string(),
        font_style: "normal".to_string(),
        letter_spacing: 0.0,
        word_spacing: 0.0,
        line_height: if selector == "chrome.address" { 20 } else { 22 },
        text_align: "center".to_string(),
        text_decoration_line: "none".to_string(),
        appearance: "auto".to_string(),
        border: PaintBorder {
            top: PaintBorderSide {
                width: if selector == "chrome.toolbar" { 0 } else { 1 },
                style: "solid".to_string(),
                color: border_color.to_string(),
            },
            right: PaintBorderSide {
                width: if selector == "chrome.toolbar" { 0 } else { 1 },
                style: "solid".to_string(),
                color: border_color.to_string(),
            },
            bottom: PaintBorderSide {
                width: 1,
                style: "solid".to_string(),
                color: border_color.to_string(),
            },
            left: PaintBorderSide {
                width: if selector == "chrome.toolbar" { 0 } else { 1 },
                style: "solid".to_string(),
                color: border_color.to_string(),
            },
        },
        border_radius: PaintRadius {
            top_left: if selector == "chrome.address" { 10 } else { 6 },
            top_right: if selector == "chrome.address" { 10 } else { 6 },
            bottom_right: if selector == "chrome.address" { 10 } else { 6 },
            bottom_left: if selector == "chrome.address" { 10 } else { 6 },
        },
        transform: "none".to_string(),
        filter: "none".to_string(),
        isolation: "auto".to_string(),
        will_change: "auto".to_string(),
    }
}

fn paint_group_for(tag_name: &str, style: &PaintStyle, stacking_level: i32) -> PaintOrderGroup {
    if creates_stacking_context(style, stacking_level) && stacking_level < 0 {
        return PaintOrderGroup::NegativeZIndex;
    }
    if style.float != "none" {
        return PaintOrderGroup::Floats;
    }
    if style.position != "static" {
        return PaintOrderGroup::PositiveZIndex;
    }
    if style.display.starts_with("inline") || INLINE_TAGS.contains(&tag_name) {
        return PaintOrderGroup::Inline;
    }
    PaintOrderGroup::BlockFlow
}

fn creates_stacking_context(style: &PaintStyle, stacking_level: i32) -> bool {
    (style.position != "static" && style.z_index != "auto")
        || stacking_level != 0
        || style.opacity < 0.999
        || style.transform != "none"
        || style.filter != "none"
        || style.isolation == "isolate"
        || style.will_change.contains("transform")
        || style.will_change.contains("opacity")
        || style.will_change.contains("filter")
}

fn border_side(computed: &ComputedStyle, side: &str, fallback_color: &str) -> PaintBorderSide {
    PaintBorderSide {
        width: parse_border_width(computed.get(&format!("border-{side}-width"))).unwrap_or(0),
        style: computed
            .get(&format!("border-{side}-style"))
            .unwrap_or("none")
            .to_string(),
        color: computed
            .get(&format!("border-{side}-color"))
            .unwrap_or(fallback_color)
            .to_string(),
    }
}

fn border_radius(computed: &ComputedStyle) -> PaintRadius {
    let top_left = parse_length_px(computed.get("border-top-left-radius"));
    let top_right = parse_length_px(computed.get("border-top-right-radius"));
    let bottom_right = parse_length_px(computed.get("border-bottom-right-radius"));
    let bottom_left = parse_length_px(computed.get("border-bottom-left-radius"));
    if top_left.is_some() || top_right.is_some() || bottom_right.is_some() || bottom_left.is_some()
    {
        return PaintRadius {
            top_left: top_left.unwrap_or(0),
            top_right: top_right.unwrap_or(0),
            bottom_right: bottom_right.unwrap_or(0),
            bottom_left: bottom_left.unwrap_or(0),
        };
    }

    let value = computed.get("border-radius").unwrap_or("0");
    let values = value
        .split_whitespace()
        .filter_map(|part| parse_length_px(Some(part)))
        .collect::<Vec<_>>();
    match values.as_slice() {
        [all] => PaintRadius {
            top_left: *all,
            top_right: *all,
            bottom_right: *all,
            bottom_left: *all,
        },
        [top_left, top_right] => PaintRadius {
            top_left: *top_left,
            top_right: *top_right,
            bottom_right: *top_left,
            bottom_left: *top_right,
        },
        [top_left, top_right, bottom_right] => PaintRadius {
            top_left: *top_left,
            top_right: *top_right,
            bottom_right: *bottom_right,
            bottom_left: *top_right,
        },
        [top_left, top_right, bottom_right, bottom_left] => PaintRadius {
            top_left: *top_left,
            top_right: *top_right,
            bottom_right: *bottom_right,
            bottom_left: *bottom_left,
        },
        _ => PaintRadius {
            top_left: 0,
            top_right: 0,
            bottom_right: 0,
            bottom_left: 0,
        },
    }
}

fn default_display(tag_name: &str) -> &'static str {
    if INLINE_TAGS.contains(&tag_name) {
        "inline"
    } else {
        "block"
    }
}

fn parse_opacity(value: Option<&str>) -> f32 {
    value
        .and_then(|raw| raw.parse::<f32>().ok())
        .map(|opacity| opacity.clamp(0.0, 1.0))
        .unwrap_or(1.0)
}

fn parse_z_index(value: &str) -> Option<i32> {
    value.trim().parse::<i32>().ok()
}

fn parse_line_height(computed: &ComputedStyle, font_size: i32) -> i32 {
    match computed.get("line-height").unwrap_or("normal").trim() {
        "normal" => normal_line_height(FontRequest {
            families: computed.get("font-family").unwrap_or("sans-serif"),
            size_px: font_size.max(1) as f32,
            weight: font_weight_of(computed.get("font-weight")),
            style: FontStyle::from_css(computed.get("font-style").unwrap_or("normal")),
            letter_spacing: 0.0,
            word_spacing: 0.0,
        })
        .round() as i32,
        raw => parse_length_px(Some(raw)).unwrap_or_else(|| {
            raw.parse::<f32>()
                .map(|multiplier| ((font_size as f32) * multiplier).round() as i32)
                .unwrap_or(((font_size as f32) * 1.2).round() as i32)
        }),
    }
}

fn font_weight_of(value: Option<&str>) -> u16 {
    match value.unwrap_or("400").trim() {
        "normal" => 400,
        "bold" => 700,
        raw => raw.parse::<u16>().unwrap_or(400),
    }
}

fn parse_spacing_px(value: Option<&str>) -> f32 {
    match value.unwrap_or("normal").trim() {
        "normal" => 0.0,
        raw => parse_length_px(Some(raw)).unwrap_or(0) as f32,
    }
}

fn parse_border_width(value: Option<&str>) -> Option<i32> {
    match value?.trim() {
        "thin" => Some(1),
        "medium" => Some(3),
        "thick" => Some(5),
        other => parse_length_px(Some(other)),
    }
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

trait SortedBy: Iterator + Sized {
    fn sorted_by<F>(self, mut compare: F) -> Vec<Self::Item>
    where
        F: FnMut(&Self::Item, &Self::Item) -> std::cmp::Ordering,
    {
        let mut items = self.collect::<Vec<_>>();
        items.sort_by(|left, right| compare(left, right));
        items
    }
}

impl<T: Iterator> SortedBy for T {}

#[cfg(test)]
mod tests {
    use steer_css::{collect_author_rules, StyleParseOptions};
    use steer_dom::DocumentArena;
    use steer_layout::{create_layout_snapshot, LayoutOptions};

    use super::{create_paint_tree, default_paint_order, flatten_paint_tree, PaintOrderGroup};

    fn snapshot(
        html: &str,
    ) -> (
        DocumentArena,
        steer_layout::LayoutSnapshot,
        Vec<steer_css::StyleRule>,
    ) {
        let document = DocumentArena::parse(html).expect("fixture HTML should parse");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let snapshot = create_layout_snapshot(
            &document,
            "https://example.com",
            LayoutOptions {
                include_chrome: false,
                viewport_width: 800,
                viewport_height: 600,
                ..LayoutOptions::default()
            },
        );
        (document, snapshot, rules)
    }

    #[test]
    fn preserves_css_appendix_e_group_order() {
        assert_eq!(default_paint_order()[0], PaintOrderGroup::NegativeZIndex);
        assert_eq!(default_paint_order()[4], PaintOrderGroup::PositiveZIndex);
    }

    #[test]
    fn groups_block_float_inline_and_positioned_nodes_in_paint_order() {
        let (document, snapshot, rules) = snapshot(
            r#"
            <html>
              <body style="margin:0">
                <div id="neg" style="position:relative; z-index:-2; width:90px; height:20px; background:red">neg</div>
                <div id="block" style="width:90px; height:20px; background:blue">block</div>
                <div id="float" style="float:left; width:90px; height:20px; background:green">float</div>
                <span id="inline" style="display:inline; background:yellow">inline</span>
                <div id="pos" style="position:absolute; left:0; top:120px; width:90px; height:20px; background:black">pos</div>
              </body>
            </html>
            "#,
        );

        let flattened = flatten_paint_tree(&create_paint_tree(&document, &snapshot, &rules));
        let selectors = flattened
            .iter()
            .map(|node| node.selector.as_str())
            .collect::<Vec<_>>();

        assert!(
            selectors
                .iter()
                .position(|selector| *selector == "#neg")
                .unwrap()
                < selectors
                    .iter()
                    .position(|selector| *selector == "#block")
                    .unwrap()
        );
        assert!(
            selectors
                .iter()
                .position(|selector| *selector == "#block")
                .unwrap()
                < selectors
                    .iter()
                    .position(|selector| *selector == "#float")
                    .unwrap()
        );
        assert!(
            selectors
                .iter()
                .position(|selector| *selector == "#float")
                .unwrap()
                < selectors
                    .iter()
                    .position(|selector| *selector == "#inline")
                    .unwrap()
        );
        assert!(
            selectors
                .iter()
                .position(|selector| *selector == "#inline")
                .unwrap()
                < selectors
                    .iter()
                    .position(|selector| *selector == "#pos")
                    .unwrap()
        );
    }

    #[test]
    fn marks_stacking_contexts_from_positioning_and_opacity() {
        let (document, snapshot, rules) = snapshot(
            r#"
            <html>
              <body style="margin:0">
                <div id="opacity" style="width:120px; height:40px; opacity:0.7; background:rgb(255, 0, 0)">opacity</div>
                <div id="positioned" style="position:relative; z-index:5; width:120px; height:40px; background:rgb(0, 0, 255)">positioned</div>
              </body>
            </html>
            "#,
        );

        let flattened = flatten_paint_tree(&create_paint_tree(&document, &snapshot, &rules));
        let opacity = flattened
            .iter()
            .find(|node| node.selector == "#opacity")
            .expect("opacity node should exist");
        let positioned = flattened
            .iter()
            .find(|node| node.selector == "#positioned")
            .expect("positioned node should exist");

        assert!(opacity.creates_stacking_context);
        assert_eq!(opacity.group, PaintOrderGroup::BlockFlow);
        assert!(positioned.creates_stacking_context);
        assert_eq!(positioned.group, PaintOrderGroup::PositiveZIndex);
        assert_eq!(positioned.stacking_level, 5);
    }
}
