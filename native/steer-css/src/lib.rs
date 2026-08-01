use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Mutex, OnceLock};

use rayon::prelude::*;
use steer_dom::{
    calculate_specificity, parse_selector_parts, DocumentArena, NodeId, SelectorPart, Specificity,
};

const INSPECTOR_STYLE_SHEET_ID_ATTRIBUTE: &str = "data-steer-inspector-stylesheet-id";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CascadeOrigin {
    UserAgent,
    Author,
    Inline,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StyleDeclaration {
    pub property: String,
    pub value: String,
    pub important: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StyleRule {
    pub selectors: Vec<String>,
    /// Pre-parsed compound selector chain for each entry in `selectors`.
    /// Populated by `parse_stylesheet`. Avoids re-parsing on every
    /// (rule × node) cascade lookup, which dominated layout time
    /// (~700 ms on a fixture with 140 nodes × 21 rules).
    pub parsed_selectors: Vec<Vec<SelectorPart>>,
    /// Pre-computed specificity for each entry in `selectors`.
    pub selector_specificities: Vec<Specificity>,
    pub declarations: Vec<StyleDeclaration>,
    pub source_order: usize,
    pub origin: CascadeOrigin,
    pub style_sheet_id: Option<String>,
    pub style_sheet_rule_index: usize,
    pub container_queries: Vec<StyleContainerQuery>,
    pub scopes: Vec<StyleScope>,
    pub shadow_root: Option<NodeId>,
    pub shadow_host: Option<NodeId>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StyleContainerQuery {
    pub name: Option<String>,
    pub condition: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StyleScope {
    pub root_selector: Option<String>,
    pub limit_selector: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingImport {
    pub href: String,
    pub media: String,
    pub supports: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Stylesheet {
    pub rules: Vec<StyleRule>,
    pub pending_imports: Vec<PendingImport>,
}

/// CSS-resolved property bag. Held behind an `Arc` so a layout-time
/// cache hit (`HashMap<NodeId, ComputedStyle>::get(&node)?.clone()`)
/// becomes a refcount bump rather than a deep `BTreeMap<String, String>`
/// clone. With ~150 properties × tens of thousands of cache hits per
/// layout pass, the deep clone was the dominant per-node cost; the Arc
/// is copy-on-write so any path that calls `set` while another reader
/// holds a clone gets the deep copy lazily, exactly once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComputedStyle {
    /// Standard (non-custom) properties stored POSITIONALLY: one slot per
    /// entry in `known_properties()`, indexed via `property_slot()`. A
    /// `None` slot means "not set" (so `ComputedStyle::default()` is an
    /// empty fragment, as `parse_inline_style` requires); a `Some` slot
    /// holds the value. Initial values are `Cow::Borrowed` static strings,
    /// so building a base style (`base_initial_style`) and cloning it are
    /// allocation-free — the Arc makes a clone a refcount bump, and the
    /// slice's `Cow`s only allocate for the handful of slots whose computed
    /// value is a genuinely dynamic string. This replaces the old
    /// `BTreeMap<String, String>`, whose ~150 owned String KEYS + tree
    /// nodes were re-allocated for every one of a page's tens of thousands
    /// of elements — the dominant cost of full-document style resolution.
    slots: std::sync::Arc<[Option<std::borrow::Cow<'static, str>>]>,
    /// Standard properties OUTSIDE the known set (vendor-prefixed oddities,
    /// arbitrary author declarations). Rare, so a shared COW map keeps the
    /// common all-known case off the heap.
    extra: std::sync::Arc<BTreeMap<String, String>>,
    /// Custom properties (`--*`) live in their own Arc-shared map.
    /// They inherit wholesale and are redefined by only a handful of
    /// elements, so a child inherits its parent's set by bumping the
    /// Arc refcount instead of copying every entry. Pages that declare
    /// hundreds of `:root` custom properties (Wikipedia's Vector skin)
    /// would otherwise copy that whole set into all ~25k elements'
    /// maps, turning every style build into hundreds of `BTreeMap`
    /// inserts + string comparisons. Copy-on-write (`Arc::make_mut`)
    /// means only elements that actually declare a `--var` pay to
    /// clone the map.
    custom_properties: std::sync::Arc<BTreeMap<String, String>>,
}

/// Maps a known property name to its positional slot index. Built once.
fn property_slot(name: &str) -> Option<usize> {
    use std::collections::HashMap;
    use std::sync::OnceLock;
    static INDEX: OnceLock<HashMap<&'static str, usize>> = OnceLock::new();
    let index = INDEX.get_or_init(|| {
        known_properties()
            .iter()
            .enumerate()
            .map(|(slot, name)| (*name, slot))
            .collect()
    });
    index.get(name).copied()
}

/// Shared, all-`None` slot slice — the empty-fragment default. Cloning it
/// is a refcount bump.
fn empty_slots() -> std::sync::Arc<[Option<std::borrow::Cow<'static, str>>]> {
    use std::sync::OnceLock;
    static EMPTY: OnceLock<std::sync::Arc<[Option<std::borrow::Cow<'static, str>>]>> =
        OnceLock::new();
    EMPTY
        .get_or_init(|| {
            std::iter::repeat_with(|| None)
                .take(known_properties().len())
                .collect()
        })
        .clone()
}

/// Shared slot slice pre-filled with every property's initial value as a
/// borrowed static string — the zero-allocation base for `base_initial_style`.
fn initial_slots() -> std::sync::Arc<[Option<std::borrow::Cow<'static, str>>]> {
    use std::borrow::Cow;
    use std::sync::OnceLock;
    static INITIAL: OnceLock<std::sync::Arc<[Option<Cow<'static, str>>]>> = OnceLock::new();
    INITIAL
        .get_or_init(|| {
            known_properties()
                .iter()
                .map(|name| Some(Cow::Borrowed(initial_value(name))))
                .collect()
        })
        .clone()
}

impl Default for ComputedStyle {
    fn default() -> Self {
        Self {
            slots: empty_slots(),
            extra: std::sync::Arc::new(BTreeMap::new()),
            custom_properties: std::sync::Arc::new(BTreeMap::new()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CssMediaType {
    Screen,
    Print,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StyleParseOptions {
    pub viewport_width: f32,
    pub viewport_height: f32,
    pub container_width: Option<f32>,
    pub container_height: Option<f32>,
    pub root_font_size: f32,
    pub media_type: CssMediaType,
    pub safe_area_insets: CssSafeAreaInsets,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct CssSafeAreaInsets {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
    pub top_max: f32,
    pub right_max: f32,
    pub bottom_max: f32,
    pub left_max: f32,
}

#[derive(Debug, Clone)]
struct CascadeEntry {
    value: String,
    important: bool,
    specificity: Specificity,
    source_order: usize,
    origin_weight: usize,
}

impl Default for StyleParseOptions {
    fn default() -> Self {
        Self {
            viewport_width: 1024.0,
            viewport_height: 768.0,
            container_width: None,
            container_height: None,
            root_font_size: 16.0,
            media_type: CssMediaType::Screen,
            safe_area_insets: CssSafeAreaInsets::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LengthResolutionContext {
    pub viewport_width: f32,
    pub viewport_height: f32,
    pub container_width: f32,
    pub container_height: f32,
    pub font_size: f32,
    pub parent_font_size: f32,
    pub root_font_size: f32,
    pub percentage_base: Option<f32>,
}

impl Default for LengthResolutionContext {
    fn default() -> Self {
        Self {
            viewport_width: 1024.0,
            viewport_height: 768.0,
            container_width: 1024.0,
            container_height: 768.0,
            font_size: 16.0,
            parent_font_size: 16.0,
            root_font_size: 16.0,
            percentage_base: None,
        }
    }
}

impl ComputedStyle {
    pub fn get(&self, property: &str) -> Option<&str> {
        // Custom properties route to their own map.
        if property.starts_with("--") {
            if let Some(value) = self.custom_properties.get(property) {
                return Some(value.as_str());
            }
            return self
                .custom_properties
                .get(&normalize_property_name(property))
                .map(String::as_str);
        }
        // Known standard property: positional slot lookup, allocation-free.
        // The vast majority of lookups (cascade-applied properties, var()
        // resolution, layout queries) pass an already-normalized name, so a
        // direct hit avoids `normalize_property_name`'s String allocations;
        // only a miss pays for normalization.
        if let Some(slot) = property_slot(property) {
            return self.slots[slot].as_deref();
        }
        // Properties outside the known set live in `extra`.
        if let Some(value) = self.extra.get(property) {
            return Some(value.as_str());
        }
        let normalized = normalize_property_name(property);
        if let Some(slot) = property_slot(&normalized) {
            return self.slots[slot].as_deref();
        }
        self.extra.get(&normalized).map(String::as_str)
    }

    pub fn set(&mut self, property: impl Into<String>, value: impl Into<String>) {
        let property = property.into();
        // Known standard property: store positionally and drop the key. The
        // slot slice only deep-clones (`Arc::make_mut`) when another reader
        // holds a clone; a fresh element resolving its own style keeps the
        // unique-owner branch and mutates in place.
        if let Some(slot) = property_slot(&property) {
            std::sync::Arc::make_mut(&mut self.slots)[slot] =
                Some(std::borrow::Cow::Owned(value.into()));
            return;
        }
        if property.starts_with("--") {
            std::sync::Arc::make_mut(&mut self.custom_properties).insert(property, value.into());
            return;
        }
        // Non-normalized known name (e.g. mixed case from inline styles).
        let normalized = normalize_property_name(&property);
        if let Some(slot) = property_slot(&normalized) {
            std::sync::Arc::make_mut(&mut self.slots)[slot] =
                Some(std::borrow::Cow::Owned(value.into()));
            return;
        }
        std::sync::Arc::make_mut(&mut self.extra).insert(property, value.into());
    }

    /// Iterates every property, standard and custom. Callers that
    /// serialise the full computed style (`getComputedStyle`) rely on
    /// seeing both.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.iter_standard().chain(
            self.custom_properties
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_str())),
        )
    }

    /// Iterates only the standard properties (skips `--*`). The cascade
    /// uses this when copying inherited standard properties, because
    /// custom properties are inherited far more cheaply by sharing the
    /// Arc (`inherit_custom_properties_from`).
    pub fn iter_standard(&self) -> impl Iterator<Item = (&str, &str)> {
        let names = known_properties();
        self.slots
            .iter()
            .enumerate()
            .filter_map(move |(slot, value)| value.as_deref().map(|v| (names[slot], v)))
            .chain(self.extra.iter().map(|(k, v)| (k.as_str(), v.as_str())))
    }

    /// Shares `parent`'s custom-property map by reference (an Arc
    /// refcount bump). The child only deep-clones if it later declares
    /// its own `--var` via `set`.
    pub fn inherit_custom_properties_from(&mut self, parent: &ComputedStyle) {
        self.custom_properties = std::sync::Arc::clone(&parent.custom_properties);
    }

    pub fn into_inner(self) -> BTreeMap<String, String> {
        // Materialise the full property set (standard slots + extra +
        // custom) into the flat map `getComputedStyle` serialises.
        let names = known_properties();
        let mut map: BTreeMap<String, String> = self
            .slots
            .iter()
            .enumerate()
            .filter_map(|(slot, value)| {
                value
                    .as_deref()
                    .map(|v| (names[slot].to_string(), v.to_string()))
            })
            .collect();
        for (key, value) in self.extra.iter() {
            map.insert(key.clone(), value.clone());
        }
        if !self.custom_properties.is_empty() {
            map.extend(
                self.custom_properties
                    .iter()
                    .map(|(key, value)| (key.clone(), value.clone())),
            );
        }
        map
    }
}

pub fn parse_inline_style(input: &str) -> ComputedStyle {
    let mut style = ComputedStyle::default();
    for declaration in expand_declaration_list(&parse_declarations(input)) {
        style.set(declaration.property, declaration.value);
    }
    style
}

pub fn expand_declarations(declarations: &[StyleDeclaration]) -> Vec<StyleDeclaration> {
    expand_declaration_list(declarations)
}

pub fn parse_declarations(block: &str) -> Vec<StyleDeclaration> {
    split_top_level(block, ";")
        .into_iter()
        .filter_map(|part| {
            let index = index_of_top_level(&part, ":", 0)?;
            let property = normalize_property_name(part[..index].trim());
            let mut value = part[index + 1..].trim().to_string();
            if property.is_empty() || value.is_empty() {
                return None;
            }
            let important = strip_important(&mut value);
            if value.is_empty() {
                return None;
            }
            Some(StyleDeclaration {
                property,
                value,
                important,
            })
        })
        .collect()
}

/// Fingerprint of `StyleParseOptions` for stylesheet parse caching.
/// Media/viewport options change which `@media`/`@import` branches survive.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct StyleParseCacheOptions {
    viewport_width_bits: u32,
    viewport_height_bits: u32,
    container_width_bits: u32,
    container_height_bits: u32,
    root_font_size_bits: u32,
    media_type: u8,
    safe_area_bits: [u32; 8],
}

impl StyleParseCacheOptions {
    fn from_options(options: StyleParseOptions) -> Self {
        Self {
            viewport_width_bits: options.viewport_width.to_bits(),
            viewport_height_bits: options.viewport_height.to_bits(),
            container_width_bits: options.container_width.unwrap_or(f32::NAN).to_bits(),
            container_height_bits: options.container_height.unwrap_or(f32::NAN).to_bits(),
            root_font_size_bits: options.root_font_size.to_bits(),
            media_type: match options.media_type {
                CssMediaType::Screen => 0,
                CssMediaType::Print => 1,
            },
            safe_area_bits: [
                options.safe_area_insets.top.to_bits(),
                options.safe_area_insets.right.to_bits(),
                options.safe_area_insets.bottom.to_bits(),
                options.safe_area_insets.left.to_bits(),
                options.safe_area_insets.top_max.to_bits(),
                options.safe_area_insets.right_max.to_bits(),
                options.safe_area_insets.bottom_max.to_bits(),
                options.safe_area_insets.left_max.to_bits(),
            ],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct StylesheetCacheKey {
    content_hash: u64,
    content_len: u32,
    options: StyleParseCacheOptions,
}

fn hash_css_source(css: &str) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    css.hash(&mut hasher);
    hasher.finish()
}

struct StylesheetCacheEntry {
    key: StylesheetCacheKey,
    stylesheet: Arc<Stylesheet>,
    retained_bytes: usize,
}

fn stylesheet_parse_cache() -> &'static Mutex<VecDeque<StylesheetCacheEntry>> {
    static CACHE: OnceLock<Mutex<VecDeque<StylesheetCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(VecDeque::with_capacity(STYLESHEET_PARSE_CACHE_CAPACITY)))
}

// Count alone is not a memory bound: one commercial stylesheet can compile
// into thousands of selector/declaration objects and retain tens of MiB.
// Caching it also requires a deep clone so the caller can consume its owned
// rules. Bound both each parsed sheet and the recursively measured aggregate.
// Oversize sheets take the zero-copy miss path: parse once, return the owned
// result, retain nothing. This changes parse reuse only, never CSS behavior.
const STYLESHEET_PARSE_CACHE_CAPACITY: usize = 16;
const STYLESHEET_PARSE_CACHE_MAX_ENTRY_BYTES: usize = 8 * 1024 * 1024;
const STYLESHEET_PARSE_CACHE_MAX_TOTAL_BYTES: usize = 32 * 1024 * 1024;

fn option_string_retained_bytes(value: &Option<String>) -> usize {
    value.as_ref().map(String::capacity).unwrap_or_default()
}

fn selector_part_retained_bytes(part: &SelectorPart) -> usize {
    let compound = &part.compound;
    let mut bytes = option_string_retained_bytes(&compound.tag)
        .saturating_add(option_string_retained_bytes(&compound.id))
        .saturating_add(
            compound
                .classes
                .capacity()
                .saturating_mul(std::mem::size_of::<String>()),
        )
        .saturating_add(compound.classes.iter().map(String::capacity).sum::<usize>())
        .saturating_add(
            compound
                .attributes
                .capacity()
                .saturating_mul(std::mem::size_of::<steer_dom::AttributeSelector>()),
        )
        .saturating_add(
            compound
                .pseudos
                .capacity()
                .saturating_mul(std::mem::size_of::<steer_dom::PseudoSelector>()),
        );
    for attribute in &compound.attributes {
        bytes = bytes
            .saturating_add(attribute.name.capacity())
            .saturating_add(option_string_retained_bytes(&attribute.operator))
            .saturating_add(option_string_retained_bytes(&attribute.value));
    }
    for pseudo in &compound.pseudos {
        bytes = bytes
            .saturating_add(pseudo.name.capacity())
            .saturating_add(option_string_retained_bytes(&pseudo.argument));
    }
    if let Some(pseudo) = &compound.pseudo_element {
        bytes = bytes
            .saturating_add(pseudo.name.capacity())
            .saturating_add(option_string_retained_bytes(&pseudo.argument));
    }
    bytes
}

/// Owned heap capacity that retaining a parsed stylesheet keeps live. This is
/// an allocation weight (allocator slab metadata is intentionally excluded),
/// not an RSS estimate.
fn stylesheet_retained_bytes(stylesheet: &Stylesheet) -> usize {
    let mut bytes = std::mem::size_of::<Stylesheet>()
        .saturating_add(
            stylesheet
                .rules
                .capacity()
                .saturating_mul(std::mem::size_of::<StyleRule>()),
        )
        .saturating_add(
            stylesheet
                .pending_imports
                .capacity()
                .saturating_mul(std::mem::size_of::<PendingImport>()),
        );
    for rule in &stylesheet.rules {
        bytes = bytes
            .saturating_add(
                rule.selectors
                    .capacity()
                    .saturating_mul(std::mem::size_of::<String>()),
            )
            .saturating_add(rule.selectors.iter().map(String::capacity).sum::<usize>())
            .saturating_add(
                rule.parsed_selectors
                    .capacity()
                    .saturating_mul(std::mem::size_of::<Vec<SelectorPart>>()),
            )
            .saturating_add(
                rule.selector_specificities
                    .capacity()
                    .saturating_mul(std::mem::size_of::<Specificity>()),
            )
            .saturating_add(
                rule.declarations
                    .capacity()
                    .saturating_mul(std::mem::size_of::<StyleDeclaration>()),
            )
            .saturating_add(option_string_retained_bytes(&rule.style_sheet_id))
            .saturating_add(
                rule.container_queries
                    .capacity()
                    .saturating_mul(std::mem::size_of::<StyleContainerQuery>()),
            )
            .saturating_add(
                rule.scopes
                    .capacity()
                    .saturating_mul(std::mem::size_of::<StyleScope>()),
            );
        for selector in &rule.parsed_selectors {
            bytes = bytes.saturating_add(
                selector
                    .capacity()
                    .saturating_mul(std::mem::size_of::<SelectorPart>()),
            );
            bytes = bytes.saturating_add(
                selector
                    .iter()
                    .map(selector_part_retained_bytes)
                    .sum::<usize>(),
            );
        }
        for declaration in &rule.declarations {
            bytes = bytes
                .saturating_add(declaration.property.capacity())
                .saturating_add(declaration.value.capacity());
        }
        for query in &rule.container_queries {
            bytes = bytes
                .saturating_add(option_string_retained_bytes(&query.name))
                .saturating_add(query.condition.capacity());
        }
        for scope in &rule.scopes {
            bytes = bytes
                .saturating_add(option_string_retained_bytes(&scope.root_selector))
                .saturating_add(option_string_retained_bytes(&scope.limit_selector));
        }
    }
    for import in &stylesheet.pending_imports {
        bytes = bytes
            .saturating_add(import.href.capacity())
            .saturating_add(import.media.capacity())
            .saturating_add(option_string_retained_bytes(&import.supports));
    }
    bytes
}

/// Drop every retained parsed stylesheet and return the backing
/// allocation. The cache exists to dedupe re-parses of the SAME sheet
/// while a navigation is in flight (and across navigations within one
/// site); between unrelated page loads it is pure retention — 16
/// slots × a multi-MB parsed sheet was the largest single block of
/// live cross-page memory a one-shot `/browse` daemon held after
/// teardown. Server teardown paths call this alongside the allocator
/// purge; in-flight users are unaffected (entries are `Arc`-shared,
/// clones held by live sessions stay valid) and the next parse simply
/// re-primes the cache.
pub fn clear_stylesheet_parse_cache() {
    if let Ok(mut cache) = stylesheet_parse_cache().lock() {
        cache.clear();
        cache.shrink_to_fit();
    }
}

fn parse_stylesheet_uncached(css: &str, options: StyleParseOptions) -> Stylesheet {
    let mut source_order = 0usize;
    let mut pending_imports = Vec::new();
    let mut context = RuleParseContext {
        options,
        source_order: &mut source_order,
        origin: CascadeOrigin::Author,
        pending_imports: &mut pending_imports,
        imports_only: false,
    };
    let rules = parse_rules(&strip_comments(css), &mut context, &[], &[]);
    Stylesheet {
        rules,
        pending_imports,
    }
}

fn cache_parsed_stylesheet(key: StylesheetCacheKey, parsed: &Stylesheet) -> bool {
    let retained_bytes = stylesheet_retained_bytes(parsed);
    if retained_bytes > STYLESHEET_PARSE_CACHE_MAX_ENTRY_BYTES {
        return false;
    }
    let shared = Arc::new(parsed.clone());
    let Ok(mut cache) = stylesheet_parse_cache().lock() else {
        return false;
    };
    cache.retain(|entry| entry.key != key);
    let mut total_retained_bytes = cache
        .iter()
        .map(|entry| entry.retained_bytes)
        .sum::<usize>();
    while cache.len() >= STYLESHEET_PARSE_CACHE_CAPACITY
        || total_retained_bytes.saturating_add(retained_bytes)
            > STYLESHEET_PARSE_CACHE_MAX_TOTAL_BYTES
    {
        let Some(evicted) = cache.pop_front() else {
            break;
        };
        total_retained_bytes = total_retained_bytes.saturating_sub(evicted.retained_bytes);
    }
    cache.push_back(StylesheetCacheEntry {
        key,
        stylesheet: shared,
        retained_bytes,
    });
    true
}

pub fn parse_stylesheet(css: &str, options: StyleParseOptions) -> Stylesheet {
    let key = StylesheetCacheKey {
        content_hash: hash_css_source(css),
        content_len: css.len() as u32,
        options: StyleParseCacheOptions::from_options(options),
    };
    if let Ok(cache) = stylesheet_parse_cache().lock() {
        if let Some(entry) = cache.iter().rev().find(|entry| entry.key == key) {
            return Stylesheet::clone(&entry.stylesheet);
        }
    }

    let parsed = parse_stylesheet_uncached(css, options);
    let _ = cache_parsed_stylesheet(key, &parsed);
    parsed
}

/// Collect `@import` targets without compiling selectors/declarations.
///
/// `inline_stylesheet_source` only needs pending imports; the previous path
/// ran a full `parse_stylesheet` and discarded every compiled rule. On CNN's
/// ~2 MB inline bundle that wasted ~4 s of CPU for zero imports.
pub fn collect_pending_imports(css: &str, options: StyleParseOptions) -> Vec<PendingImport> {
    let mut source_order = 0usize;
    let mut pending_imports = Vec::new();
    let mut context = RuleParseContext {
        options,
        source_order: &mut source_order,
        origin: CascadeOrigin::Author,
        pending_imports: &mut pending_imports,
        imports_only: true,
    };
    let _rules = parse_rules(&strip_comments(css), &mut context, &[], &[]);
    pending_imports
}

/// Per-`<style>` byte cap for the author-rule scan. News and SaaS docs
/// (Guardian = 1 MB inline CSS, MDN = 600 KB) historically made rule
/// collection a multi-second wedge — but only because downstream style
/// resolution scanned every rule per element (O(elements × rules)).
/// With `AuthorRulesIndex` driving layout, the snapshot builder, and
/// anchor resolution, matching is now O(elements × candidate-rules), so
/// the dominant remaining cost of a big stylesheet is the one-time
/// linear parse. We keep a generous cap purely as a sanity bound against
/// pathological multi-MB inline blobs; real sites (Wikipedia article CSS,
/// Guardian, MDN) now load in full so their layout renders correctly.
const DEFAULT_MAX_AUTHOR_STYLESHEET_BYTES: usize = 4 * 1024 * 1024;

/// Per-`<style>` byte cap. Tunable via `STEER_MAX_CSS_BYTES` so we can
/// measure the cost curve of large stylesheets without rebuilding.
fn max_author_stylesheet_bytes() -> usize {
    use std::sync::OnceLock;
    static CAP: OnceLock<usize> = OnceLock::new();
    *CAP.get_or_init(|| {
        std::env::var("STEER_MAX_CSS_BYTES")
            .ok()
            .and_then(|raw| raw.trim().parse::<usize>().ok())
            .filter(|value| *value > 0)
            .unwrap_or(DEFAULT_MAX_AUTHOR_STYLESHEET_BYTES)
    })
}

/// Truncate `css` to at most `MAX_AUTHOR_STYLESHEET_BYTES` without ever
/// splitting a UTF-8 code point (`String::truncate` panics on a non-char
/// boundary) and without feeding the parser a half-written trailing rule.
/// We cut back to the last complete rule boundary (`}`) at or before the
/// cap so the parser only ever sees whole rules.
fn truncate_author_stylesheet(css: &mut String) {
    let cap = max_author_stylesheet_bytes();
    if css.len() <= cap {
        return;
    }
    let mut cut = cap;
    while cut > 0 && !css.is_char_boundary(cut) {
        cut -= 1;
    }
    if let Some(brace) = css[..cut].rfind('}') {
        cut = brace + 1;
    }
    css.truncate(cut);
}

/// Stable fingerprint of every document-side input `collect_author_rules`
/// reads: connected `<style>` elements (shadow scope, inspector stylesheet
/// id, CSS text — in the same document order the collector walks them) plus
/// connected adopted stylesheets. Two documents with equal fingerprints
/// yield identical `collect_author_rules` output for the same
/// `StyleParseOptions`, so callers can memoize the (much more expensive)
/// parse. Scope/root `NodeId`s are hashed on purpose: rules carry
/// `shadow_root`/`shadow_host` node ids, so a re-snapshot whose shadow
/// hosts moved must miss the cache even when the CSS text is unchanged.
/// Returns (hash, total CSS bytes) — callers should compare both to guard
/// against 64-bit hash collisions.
pub fn author_style_fingerprint(document: &DocumentArena) -> (u64, u64) {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    let mut total_bytes = 0u64;
    for style in connected_style_elements(document) {
        1u8.hash(&mut hasher);
        style_scope_for_node(document, style)
            .map(|scope| (scope.shadow_root, scope.shadow_host))
            .hash(&mut hasher);
        document
            .get_attribute(style, INSPECTOR_STYLE_SHEET_ID_ATTRIBUTE)
            .hash(&mut hasher);
        let css = document.text_content(style);
        total_bytes += css.len() as u64;
        css.hash(&mut hasher);
    }
    for root in connected_adopted_stylesheet_roots(document) {
        2u8.hash(&mut hasher);
        root.hash(&mut hasher);
        style_scope_for_node(document, root)
            .map(|scope| (scope.shadow_root, scope.shadow_host))
            .hash(&mut hasher);
        if let Some(stylesheets) = document.adopted_stylesheets(root) {
            stylesheets.len().hash(&mut hasher);
            for css in stylesheets {
                total_bytes += css.len() as u64;
                css.hash(&mut hasher);
            }
        }
    }
    (hasher.finish(), total_bytes)
}

pub fn collect_author_rules(
    document: &DocumentArena,
    options: StyleParseOptions,
) -> Vec<StyleRule> {
    #[derive(Clone)]
    struct SheetParseJob {
        css: String,
        scope: Option<ShadowStyleScope>,
        style_sheet_id: Option<String>,
        /// Adopted stylesheets do not rewrite `style_sheet_rule_index`.
        rewrite_sheet_rule_index: bool,
    }

    let mut jobs = Vec::new();
    for style in connected_style_elements(document) {
        let scope = style_scope_for_node(document, style);
        let style_sheet_id = document
            .get_attribute(style, INSPECTOR_STYLE_SHEET_ID_ATTRIBUTE)
            .map(str::to_string);
        let mut css = document.text_content(style);
        truncate_author_stylesheet(&mut css);
        jobs.push(SheetParseJob {
            css,
            scope,
            style_sheet_id,
            rewrite_sheet_rule_index: true,
        });
    }
    for root in connected_adopted_stylesheet_roots(document) {
        let scope = style_scope_for_node(document, root);
        let Some(stylesheets) = document.adopted_stylesheets(root) else {
            continue;
        };
        for css in stylesheets {
            jobs.push(SheetParseJob {
                css: css.to_string(),
                scope,
                style_sheet_id: None,
                rewrite_sheet_rule_index: false,
            });
        }
    }

    let style_count = jobs.len();

    // Parse each sheet independently (CPU-bound, no shared DOM) then assign
    // source_order sequentially so cascade order stays identical to the
    // previous single-threaded walk.
    let parsed_sheets: Vec<Stylesheet> = if style_count <= 1 {
        jobs.iter()
            .map(|job| parse_stylesheet(&job.css, options))
            .collect()
    } else {
        jobs.par_iter()
            .map(|job| parse_stylesheet(&job.css, options))
            .collect()
    };

    let mut all_rules = Vec::new();
    let mut source_order = 0usize;
    for (job, stylesheet) in jobs.into_iter().zip(parsed_sheets) {
        for mut rule in stylesheet.rules {
            if job.rewrite_sheet_rule_index {
                rule.style_sheet_rule_index = rule.source_order;
            }
            rule.source_order += source_order;
            if job.rewrite_sheet_rule_index {
                rule.style_sheet_id.clone_from(&job.style_sheet_id);
            }
            if let Some(scope) = job.scope {
                rule.shadow_root = Some(scope.shadow_root);
                rule.shadow_host = Some(scope.shadow_host);
            }
            all_rules.push(rule);
        }
        source_order = all_rules
            .last()
            .map(|rule| rule.source_order + 1)
            .unwrap_or(source_order);
    }

    all_rules
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ShadowStyleScope {
    shadow_root: NodeId,
    shadow_host: NodeId,
}

/// Bucketed view over `author_rules` for the cascade hot path.
///
/// `resolve_computed_style_internal` previously iterated every author
/// rule for every element — O(rules × elements). On a 27 k-node
/// Wikipedia article with 265 rules that's ~7 M selector-match
/// attempts. The index buckets each rule by the rightmost compound
/// selector's most selective key (id > class > tag > universal); when
/// resolving an element, we only walk the buckets whose key the
/// element actually carries. Rules whose rightmost compound delegates
/// matching (`:is`, `:where`, `:has`, `:not`, `:matches`, `:slotted`,
/// `:host*`) and rules with `@scope` / shadow-root context land in the
/// universal bucket so the existing match logic still gets a chance to
/// run them.
/// Buckets a set of rule indices by the rightmost compound's most
/// selective key (id/class/tag/universal) so an element only matches
/// the rules its own tag/id/classes touch. Shared by the element
/// cascade and each pseudo-element kind.
#[derive(Debug, Clone, Default)]
struct RuleBucket {
    by_id: BTreeMap<String, BTreeSet<usize>>,
    by_class: BTreeMap<String, BTreeSet<usize>>,
    by_tag: BTreeMap<String, BTreeSet<usize>>,
    by_attr: BTreeMap<String, BTreeSet<usize>>,
    universal: BTreeSet<usize>,
}

impl RuleBucket {
    fn add(&mut self, parts: &[SelectorPart], rule_index: usize, scoped_or_shadow: bool) {
        if scoped_or_shadow {
            self.universal.insert(rule_index);
            return;
        }
        match selector_bucket_key(parts) {
            SelectorBucketKey::Id(id) => {
                self.by_id.entry(id).or_default().insert(rule_index);
            }
            SelectorBucketKey::Class(class) => {
                self.by_class.entry(class).or_default().insert(rule_index);
            }
            SelectorBucketKey::Tag(tag) => {
                self.by_tag.entry(tag).or_default().insert(rule_index);
            }
            SelectorBucketKey::Attr(name) => {
                self.by_attr.entry(name).or_default().insert(rule_index);
            }
            SelectorBucketKey::Universal => {
                self.universal.insert(rule_index);
            }
        }
    }

    fn len(&self) -> usize {
        self.by_id.values().map(BTreeSet::len).sum::<usize>()
            + self.by_class.values().map(BTreeSet::len).sum::<usize>()
            + self.by_tag.values().map(BTreeSet::len).sum::<usize>()
            + self.by_attr.values().map(BTreeSet::len).sum::<usize>()
            + self.universal.len()
    }

    /// Append candidate rule indices for `element` into `out` (not
    /// cleared by this method). The universal bucket is appended by
    /// reference — never cloned — so a large catch-all set (modern CSS
    /// leans on `:where()`/`:is()`/attribute selectors) costs an index
    /// copy, not a per-element `BTreeSet` allocation. The caller sorts
    /// and dedups, so cascade order (ascending source order == rule
    /// index) is preserved and rules appearing under multiple keys are
    /// applied once.
    fn collect_candidates(&self, document: &DocumentArena, element: NodeId, out: &mut Vec<usize>) {
        out.extend(self.universal.iter().copied());
        if let Some(tag) = document.tag_name(element) {
            if let Some(rules) = self.by_tag.get(&tag.to_ascii_lowercase()) {
                out.extend(rules.iter().copied());
            }
        }
        if let Some(id) = document.get_attribute(element, "id") {
            if !id.is_empty() {
                if let Some(rules) = self.by_id.get(id) {
                    out.extend(rules.iter().copied());
                }
            }
        }
        if let Some(class_attr) = document.get_attribute(element, "class") {
            for class in class_attr.split_whitespace() {
                if let Some(rules) = self.by_class.get(class) {
                    out.extend(rules.iter().copied());
                }
            }
        }
        if !self.by_attr.is_empty() {
            for attribute in &document.node(element).attributes {
                if let Some(rules) = self.by_attr.get(&attribute.name.to_ascii_lowercase()) {
                    out.extend(rules.iter().copied());
                }
            }
        }
    }

    fn candidates(&self, document: &DocumentArena, element: NodeId) -> Vec<usize> {
        let mut out = Vec::new();
        self.collect_candidates(document, element, &mut out);
        out.sort_unstable();
        out.dedup();
        out
    }
}

#[derive(Debug, Clone, Default)]
pub struct AuthorRulesIndex {
    elements: RuleBucket,
    /// Attribute names referenced anywhere in an author selector or an
    /// `attr(...)` declaration value, including selector-list pseudo arguments
    /// such as `:has([open])`. Attribute writes that are neither intrinsic
    /// layout inputs nor present here cannot change the cascade/generated
    /// content, so runtimes may preserve computed-style/layout caches.
    attribute_dependencies: BTreeSet<String>,
    /// A selector exceeded the bounded recursive dependency walk. Matching
    /// remains fully supported by the selector engine; this flag only makes
    /// cache invalidation conservative for arbitrary attribute writes.
    depends_on_any_attribute: bool,
    /// Pseudo-element rules grouped by pseudo name (`before`, `after`,
    /// `marker`), each bucketed by the host compound's id/class/tag so
    /// resolving `::before` for an element only visits the pseudo rules
    /// whose host selector could match it. Without the inner bucketing
    /// every element re-checked every `::before` rule (O(N·R_pseudo));
    /// with it the pseudo cascade narrows to a handful of candidates per
    /// element, mirroring the element cascade.
    pseudo_by_kind: BTreeMap<String, RuleBucket>,
}

impl AuthorRulesIndex {
    pub fn rule_count(&self) -> usize {
        self.elements.len()
    }

    pub fn depends_on_attribute(&self, name: &str) -> bool {
        self.depends_on_any_attribute
            || self
                .attribute_dependencies
                .contains(&name.to_ascii_lowercase())
    }

    /// Candidate pseudo rule indices for `element`'s `pseudo_name`, or
    /// `None` when no rule in the stylesheet targets that pseudo kind
    /// (the common case — lets the cascade short-circuit before any
    /// per-element work).
    fn pseudo_candidates(
        &self,
        pseudo_name: &str,
        document: &DocumentArena,
        element: NodeId,
    ) -> Option<Vec<usize>> {
        self.pseudo_by_kind
            .get(pseudo_name)
            .map(|bucket| bucket.candidates(document, element))
    }

    fn has_pseudo_kind(&self, pseudo_name: &str) -> bool {
        self.pseudo_by_kind.contains_key(pseudo_name)
    }
}

pub fn build_author_rules_index(author_rules: &[StyleRule]) -> AuthorRulesIndex {
    let mut index = AuthorRulesIndex::default();
    for (rule_index, rule) in author_rules.iter().enumerate() {
        for declaration in &rule.declarations {
            collect_value_attribute_dependencies(
                &declaration.value,
                &mut index.attribute_dependencies,
            );
        }
        for scope in &rule.scopes {
            for selector in scope
                .root_selector
                .iter()
                .chain(scope.limit_selector.iter())
                .flat_map(|selector| split_selector_list(selector))
            {
                let parts = parse_selector_parts(&selector);
                index.depends_on_any_attribute |=
                    collect_attribute_dependencies(&parts, &mut index.attribute_dependencies, 0);
            }
        }
        let scoped_or_shadow = !rule.scopes.is_empty() || rule.shadow_root.is_some();
        let selector_count = rule.parsed_selectors.len().max(rule.selectors.len());
        for selector_index in 0..selector_count {
            let parts = rule
                .parsed_selectors
                .get(selector_index)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            index.depends_on_any_attribute |=
                collect_attribute_dependencies(parts, &mut index.attribute_dependencies, 0);
            // A rule that ends in `::before` / `::after` / `::marker`
            // should *only* land in the pseudo bucket. The element
            // cascade index would otherwise pick the rule up by tag
            // and try to match it as a regular selector against the
            // host element, which would fail (the `pseudo_element`
            // field rejects the match) but at the cost of the same
            // O(R) walk we're trying to skip.
            //
            // `::slotted(...)`, `::host`, and `::host-context(...)`
            // sit in `pseudo_element` too but are evaluated as part
            // of the regular *element* cascade for matched slotted /
            // host nodes, so they keep their place in the regular
            // bucket assignment below — the element cascade has
            // dedicated branches for them.
            if let Some(pseudo) = parts
                .last()
                .and_then(|part| part.compound.pseudo_element.as_ref())
            {
                if is_supported_pseudo_element(&pseudo.name.to_ascii_lowercase()) {
                    let kind = pseudo.name.to_ascii_lowercase();
                    index.pseudo_by_kind.entry(kind).or_default().add(
                        parts,
                        rule_index,
                        scoped_or_shadow,
                    );
                    continue;
                }
            }
            index.elements.add(parts, rule_index, scoped_or_shadow);
        }
    }
    index
}

fn collect_value_attribute_dependencies(value: &str, dependencies: &mut BTreeSet<String>) {
    let chars = value.chars().collect::<Vec<_>>();
    let mut index = 0usize;
    while index < chars.len() {
        if matches!(chars[index], '"' | '\'') {
            index = read_css_string(&chars, index).1;
            continue;
        }
        if chars[index..]
            .iter()
            .take(5)
            .collect::<String>()
            .eq_ignore_ascii_case("attr(")
        {
            let open = index + 4;
            if let Some(end) = find_closing_char(&chars, open, '(', ')') {
                let argument = chars[index + 5..end].iter().collect::<String>();
                let descriptor = split_top_level(&argument, ",")
                    .into_iter()
                    .next()
                    .unwrap_or_default();
                if let Some(name) = descriptor.split_whitespace().next() {
                    let name = name.trim();
                    if !name.is_empty() {
                        dependencies.insert(name.to_ascii_lowercase());
                    }
                }
                index = end + 1;
                continue;
            }
        }
        index += 1;
    }
}

/// Whether a declaration/custom-property value consumes `name` through
/// `attr(...)`. Runtimes use this for inline styles, which are intentionally
/// not part of the shared author-rule index.
pub fn css_value_depends_on_attribute(value: &str, name: &str) -> bool {
    if !value
        .as_bytes()
        .windows(5)
        .any(|window| window.eq_ignore_ascii_case(b"attr("))
    {
        return false;
    }
    let mut dependencies = BTreeSet::new();
    collect_value_attribute_dependencies(value, &mut dependencies);
    dependencies.contains(&name.to_ascii_lowercase())
}

fn collect_attribute_dependencies(
    parts: &[SelectorPart],
    dependencies: &mut BTreeSet<String>,
    depth: usize,
) -> bool {
    // CSS selector pseudos can nest recursively. The parser already bounds the
    // source by stylesheet size; this small recursion guard only protects
    // adversarial `:not(:not(...))` input. At the guard, tell the caller to
    // invalidate for every attribute rather than silently missing a legal
    // deeper dependency.
    if depth >= 16 {
        return true;
    }
    let mut depends_on_any_attribute = false;
    for part in parts {
        for attribute in &part.compound.attributes {
            dependencies.insert(attribute.name.to_ascii_lowercase());
        }
        for pseudo in part
            .compound
            .pseudos
            .iter()
            .chain(part.compound.pseudo_element.iter())
        {
            let Some(argument) = pseudo.argument.as_deref() else {
                continue;
            };
            // Numeric/text pseudos parse to no attribute selectors, while
            // :is/:where/:not/:has/:host*/:slotted arguments do. Parsing every
            // argument keeps this conservative and avoids maintaining a second
            // pseudo-name allowlist.
            let nested = parse_selector_parts(argument);
            depends_on_any_attribute |=
                collect_attribute_dependencies(&nested, dependencies, depth + 1);
        }
    }
    depends_on_any_attribute
}

#[derive(Debug, Clone)]
enum SelectorBucketKey {
    Id(String),
    Class(String),
    Tag(String),
    Attr(String),
    Universal,
}

fn selector_bucket_key(parts: &[SelectorPart]) -> SelectorBucketKey {
    let Some(rightmost) = parts.last() else {
        return SelectorBucketKey::Universal;
    };
    let compound = &rightmost.compound;
    // Prefer a concrete id/class/tag key even when the rightmost compound
    // also carries a delegating pseudo (`:is`/`:where`/`:not`/`:has`). Such a
    // key is still a hard requirement for the element (e.g. `a:where(...)`
    // can only match an `<a>`, `.foo:not(...)` only an element with `.foo`),
    // so bucketing by it stays sound while keeping these rules out of the
    // catch-all `universal` set. Modern stylesheets (MDN, most design
    // systems) lean heavily on `:where()`/`:is()` for low specificity; left
    // in `universal` they were matched against every element, making the
    // cascade O(elements × universal) — multi-second on large pages.
    if let Some(id) = &compound.id {
        return SelectorBucketKey::Id(id.clone());
    }
    if let Some(class) = compound.classes.first() {
        return SelectorBucketKey::Class(class.clone());
    }
    if let Some(tag) = &compound.tag {
        return SelectorBucketKey::Tag(tag.to_ascii_lowercase());
    }
    // No tag/class/id key, but an attribute selector (`[type=...]`,
    // `[data-state]`, `[aria-*]`) is a hard requirement: the element must
    // carry that attribute for the rule to match. Bucketing by attribute
    // name keeps these out of the catch-all `universal` set — modern
    // design systems (Stripe, AP, Radix-style UIs) ship hundreds of
    // attribute-keyed rules that otherwise get tested against every
    // element, making the cascade O(elements × universal).
    if let Some(attribute) = compound.attributes.first() {
        return SelectorBucketKey::Attr(attribute.name.to_ascii_lowercase());
    }
    // No concrete key in the rightmost compound (`:where(...)` alone,
    // bare `*`, pseudo-class-only): it can match across tags/classes, so
    // it must stay in the universal bucket and be tested against every
    // element.
    SelectorBucketKey::Universal
}

fn collect_candidate_rule_indices(
    document: &DocumentArena,
    element: NodeId,
    index: &AuthorRulesIndex,
) -> Vec<usize> {
    index.elements.candidates(document, element)
}

pub fn resolve_computed_style(
    document: &DocumentArena,
    element: NodeId,
    author_rules: &[StyleRule],
) -> ComputedStyle {
    let mut cache = HashMap::new();
    resolve_computed_style_with_cache_and_options(
        document,
        element,
        author_rules,
        &mut cache,
        StyleParseOptions::default(),
    )
}

pub fn resolve_computed_style_with_cache(
    document: &DocumentArena,
    element: NodeId,
    author_rules: &[StyleRule],
    cache: &mut HashMap<NodeId, ComputedStyle>,
) -> ComputedStyle {
    resolve_computed_style_with_cache_and_options(
        document,
        element,
        author_rules,
        cache,
        StyleParseOptions::default(),
    )
}

pub fn resolve_computed_style_with_cache_and_options(
    document: &DocumentArena,
    element: NodeId,
    author_rules: &[StyleRule],
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> ComputedStyle {
    resolve_computed_style_internal(document, element, author_rules, None, cache, options)
}

pub fn resolve_computed_style_with_index(
    document: &DocumentArena,
    element: NodeId,
    author_rules: &[StyleRule],
    index: &AuthorRulesIndex,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> ComputedStyle {
    resolve_computed_style_internal(document, element, author_rules, Some(index), cache, options)
}

pub fn resolve_computed_style_from_document(
    document: &DocumentArena,
    element: NodeId,
    options: StyleParseOptions,
) -> ComputedStyle {
    let rules = collect_author_rules(document, options);
    let mut cache = HashMap::new();
    resolve_computed_style_with_cache_and_options(document, element, &rules, &mut cache, options)
}

fn resolve_computed_style_internal(
    document: &DocumentArena,
    element: NodeId,
    author_rules: &[StyleRule],
    index: Option<&AuthorRulesIndex>,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> ComputedStyle {
    if let Some(cached) = cache.get(&element) {
        return cached.clone();
    }

    let Some(tag_name) = document.tag_name(element) else {
        return base_initial_style();
    };

    let parent_style = inherited_style_parent(document, element).map(|parent| {
        resolve_computed_style_internal(document, parent, author_rules, index, cache, options)
    });

    let mut style = default_style_for_tag(tag_name);
    if let Some(parent) = &parent_style {
        // Inherited custom properties: share the parent's map by
        // reference (Arc bump) rather than copying each `--var`.
        style.inherit_custom_properties_from(parent);
        // Copy only the ~30 inherited standard properties from the parent,
        // and only when the parent's value differs from the initial the tag
        // template already holds — so an element under a default-styled
        // ancestor performs zero inheritance allocations. (The old code
        // iterated all ~150 parent properties and re-set every inherited one
        // unconditionally.)
        for property in inherited_properties() {
            if let Some(parent_value) = parent.get(property) {
                if style.get(property) != Some(parent_value) {
                    style.set(*property, parent_value.to_string());
                }
            }
        }
    }

    let mut entries = BTreeMap::<String, CascadeEntry>::new();
    let candidate_rule_indices: Option<Vec<usize>> =
        index.map(|index| collect_candidate_rule_indices(document, element, index));
    let candidate_iter: Box<dyn Iterator<Item = usize>> =
        if let Some(indices) = candidate_rule_indices {
            Box::new(indices.into_iter())
        } else {
            Box::new(0..author_rules.len())
        };
    for rule_index in candidate_iter {
        let Some(rule) = author_rules.get(rule_index) else {
            continue;
        };
        if !container_queries_match(document, element, rule, author_rules, cache, options) {
            continue;
        }
        let mut best_specificity = None;
        for (index, selector) in rule.selectors.iter().enumerate() {
            let parts = rule
                .parsed_selectors
                .get(index)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            if matches_scoped_style_selector(document, element, rule, selector, parts) {
                let specificity = rule
                    .selector_specificities
                    .get(index)
                    .copied()
                    .unwrap_or_else(|| calculate_specificity(selector));
                best_specificity = Some(match best_specificity {
                    Some(existing) if compare_specificity(existing, specificity) >= 0 => existing,
                    _ => specificity,
                });
            }
        }

        let Some(specificity) = best_specificity else {
            continue;
        };

        for declaration in expand_declaration_list(&rule.declarations) {
            apply_entry(
                &mut entries,
                declaration.property.clone(),
                CascadeEntry {
                    value: declaration.value.clone(),
                    important: declaration.important,
                    specificity,
                    source_order: rule.source_order,
                    origin_weight: 1,
                },
            );
        }
    }

    if let Some(inline_style) = document.style_attribute(element) {
        for declaration in expand_declaration_list(&parse_declarations(inline_style)) {
            apply_entry(
                &mut entries,
                declaration.property.clone(),
                CascadeEntry {
                    value: declaration.value.clone(),
                    important: declaration.important,
                    specificity: [1, 0, 0],
                    source_order: usize::MAX / 2,
                    origin_weight: 2,
                },
            );
        }
    }

    let mut raw_values = BTreeMap::<String, String>::new();
    for (property, entry) in entries {
        raw_values.insert(property, entry.value);
    }

    // Eagerly resolve this element's own custom properties against the
    // inherited (already-resolved) ones, storing fully-substituted
    // values. The standard-property pass below then resolves a
    // `var(--x)` reference with a single lookup + substitution instead
    // of re-expanding the whole `--x` → `--y` → … chain for every
    // property on every element — the difference between linear and
    // multi-second style resolution on custom-property-heavy pages.
    for (property, value) in raw_values
        .iter()
        .filter(|(property, _)| property.starts_with("--"))
    {
        let resolved = resolve_variables(value, &style, parent_style.as_ref(), 0);
        style.set(property.clone(), resolved);
    }

    // Resolve and apply only the DECLARED standard properties. Inherited
    // values were copied from the parent above, and every other property
    // already holds its initial value from the tag template, so the old
    // full `known_properties()` sweep — which re-set ~120 properties per
    // element to values they already held — was pure waste. `var()` and
    // `inherit`/`initial` keywords are resolved here against the
    // already-resolved custom properties and the parent; none of these
    // depend on the order standard properties are visited in, so iterating
    // the declared set directly is equivalent.
    for (property, value) in &raw_values {
        if property.starts_with("--") {
            continue;
        }
        let resolved = resolve_property_value(property, value, &style, parent_style.as_ref(), 0);
        style.set(property.clone(), resolved);
    }

    normalize_computed_values(&mut style, parent_style.as_ref(), options);

    cache.insert(element, style.clone());
    style
}

pub fn matching_selectors_for_rule(
    document: &DocumentArena,
    element: NodeId,
    rule: &StyleRule,
    author_rules: &[StyleRule],
    options: StyleParseOptions,
) -> Vec<usize> {
    let mut cache = HashMap::new();
    if !container_queries_match(document, element, rule, author_rules, &mut cache, options) {
        return Vec::new();
    }
    rule.selectors
        .iter()
        .enumerate()
        .filter_map(|(index, selector)| {
            let parts = rule
                .parsed_selectors
                .get(index)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            matches_scoped_style_selector(document, element, rule, selector, parts).then_some(index)
        })
        .collect()
}

pub fn matching_pseudo_selectors_for_rule(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    rule: &StyleRule,
    author_rules: &[StyleRule],
    options: StyleParseOptions,
) -> Vec<usize> {
    let pseudo_element = pseudo_element.trim_start_matches(':').to_ascii_lowercase();
    if !is_supported_pseudo_element(&pseudo_element) {
        return Vec::new();
    }
    let mut cache = HashMap::new();
    if !container_queries_match(document, element, rule, author_rules, &mut cache, options) {
        return Vec::new();
    }
    rule.selectors
        .iter()
        .enumerate()
        .filter_map(|(index, selector)| {
            let parts = rule
                .parsed_selectors
                .get(index)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            matches_scoped_pseudo_selector(
                document,
                element,
                &pseudo_element,
                rule,
                selector,
                parts,
            )
            .then_some(index)
        })
        .collect()
}

pub fn resolve_pseudo_computed_style_with_options(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    author_rules: &[StyleRule],
    options: StyleParseOptions,
) -> Option<ComputedStyle> {
    let mut cache = HashMap::new();
    resolve_pseudo_computed_style_with_cache_and_options(
        document,
        element,
        pseudo_element,
        author_rules,
        &mut cache,
        options,
    )
}

/// Like `resolve_pseudo_computed_style_with_options` but reuses a caller-provided
/// computed-style cache. The layout pass passes its `LayoutContext.styles` here
/// so that resolving `::before`/`::after`/`::marker` for every list item doesn't
/// re-walk the full ancestor chain with an empty cache.
pub fn resolve_pseudo_computed_style_with_cache_and_options(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    author_rules: &[StyleRule],
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> Option<ComputedStyle> {
    resolve_pseudo_computed_style_internal(
        document,
        element,
        pseudo_element,
        author_rules,
        None,
        cache,
        options,
    )
}

/// Indexed variant: when an `AuthorRulesIndex` is supplied and the index
/// has no rules registered for `pseudo_element` (the typical case for
/// most elements on most pages), the cascade short-circuits with `None`
/// before the per-property resolution loop. Layout's per-element
/// `::before`/`::after`/`::marker` lookup drops from O(rules) to O(1)
/// for elements that no rule targets, which on real pages is almost
/// every element.
pub fn resolve_pseudo_computed_style_with_index(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    author_rules: &[StyleRule],
    index: &AuthorRulesIndex,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> Option<ComputedStyle> {
    resolve_pseudo_computed_style_internal(
        document,
        element,
        pseudo_element,
        author_rules,
        Some(index),
        cache,
        options,
    )
}

fn resolve_pseudo_computed_style_internal(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    author_rules: &[StyleRule],
    index: Option<&AuthorRulesIndex>,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> Option<ComputedStyle> {
    if !document.node(element).is_element() {
        return None;
    }

    let pseudo_element = pseudo_element.trim_start_matches(':').to_ascii_lowercase();
    if !is_supported_pseudo_element(&pseudo_element) {
        return None;
    }

    // Indexed fast path: if the stylesheet contains no rule that targets
    // this pseudo kind, no cascade can produce a non-default style. The
    // marker fallback (`list-style-type` based bullet/numbering) lives
    // in `marker_text_for_element_with_cache` and runs even when this
    // returns None, so dropping out here doesn't lose any behaviour.
    if let Some(index) = index {
        if !index.has_pseudo_kind(&pseudo_element) {
            return None;
        }
    }

    // Resolve the host element's own computed style through the SAME
    // indexed path the element cascade uses. Passing `None` here forced a
    // full O(R) scan over every author rule on each cache miss — and
    // because this runs for `::before`/`::after`/`::marker` on every
    // element, a stylesheet with a few thousand rules turned a layout pass
    // into multiple seconds of redundant cascading (economist.com: 8.3s).
    // The host style is normally already cached from the element cascade,
    // but on a miss the index keeps this O(candidates) instead of O(R).
    let parent_style =
        resolve_computed_style_internal(document, element, author_rules, index, cache, options);
    if pseudo_element == "marker" && parent_style.get("display") != Some("list-item") {
        return None;
    }

    let candidate_iter: Box<dyn Iterator<Item = usize>> =
        match index.and_then(|index| index.pseudo_candidates(&pseudo_element, document, element)) {
            Some(indices) => Box::new(indices.into_iter()),
            None => Box::new(0..author_rules.len()),
        };

    let mut entries = BTreeMap::<String, CascadeEntry>::new();
    for rule_index in candidate_iter {
        let Some(rule) = author_rules.get(rule_index) else {
            continue;
        };
        let mut best_specificity = None;
        for (selector_index, selector) in rule.selectors.iter().enumerate() {
            let parts = rule
                .parsed_selectors
                .get(selector_index)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            if matches_scoped_pseudo_selector(
                document,
                element,
                &pseudo_element,
                rule,
                selector,
                parts,
            ) {
                let specificity = rule
                    .selector_specificities
                    .get(selector_index)
                    .copied()
                    .unwrap_or_else(|| calculate_specificity(selector));
                best_specificity = Some(match best_specificity {
                    Some(existing) if compare_specificity(existing, specificity) >= 0 => existing,
                    _ => specificity,
                });
            }
        }

        let Some(specificity) = best_specificity else {
            continue;
        };

        for declaration in expand_declaration_list(&rule.declarations) {
            apply_entry(
                &mut entries,
                declaration.property.clone(),
                CascadeEntry {
                    value: declaration.value.clone(),
                    important: declaration.important,
                    specificity,
                    source_order: rule.source_order,
                    origin_weight: 1,
                },
            );
        }
    }

    // No author rule produced any declaration for this pseudo on this
    // element. Fall out with `None` so callers that only care about
    // generated content (`generated_content_for_pseudo_*`, which checks
    // `content` after the cascade) skip the property-resolution loop
    // and the `style` allocation entirely.
    if entries.is_empty() {
        return None;
    }

    let mut style = base_initial_style();
    style.inherit_custom_properties_from(&parent_style);
    for property in inherited_properties() {
        if let Some(parent_value) = parent_style.get(property) {
            if style.get(property) != Some(parent_value) {
                style.set(*property, parent_value.to_string());
            }
        }
    }

    let mut raw_values = BTreeMap::<String, String>::new();
    for (property, entry) in entries {
        raw_values.insert(property, entry.value);
    }

    for (property, value) in raw_values
        .iter()
        .filter(|(property, _)| property.starts_with("--"))
    {
        let resolved = resolve_variables(value, &style, Some(&parent_style), 0);
        style.set(property.clone(), resolved);
    }

    // Resolve only the declared standard properties; inherited values and
    // initials are already in place (see `resolve_computed_style_internal`).
    for (property, value) in &raw_values {
        if property.starts_with("--") {
            continue;
        }
        let resolved = resolve_property_value(property, value, &style, Some(&parent_style), 0);
        style.set(property.clone(), resolved);
    }

    normalize_computed_values(&mut style, Some(&parent_style), options);
    Some(style)
}

fn is_supported_pseudo_element(pseudo_element: &str) -> bool {
    matches!(pseudo_element, "before" | "after" | "marker")
}

pub fn generated_content_for_pseudo(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    author_rules: &[StyleRule],
    options: StyleParseOptions,
) -> Option<String> {
    let mut cache = HashMap::new();
    generated_content_for_pseudo_with_cache(
        document,
        element,
        pseudo_element,
        author_rules,
        &mut cache,
        options,
    )
}

/// Cache-aware variant for layout. The layout pass calls this for every
/// element to resolve `::before`/`::after`/`::marker` text; passing in
/// `LayoutContext.styles` reuses the ancestor cascade across pseudos and
/// across elements, which is the difference between O(N·D) and O(N+D)
/// resolutions per layout build.
pub fn generated_content_for_pseudo_with_cache(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    author_rules: &[StyleRule],
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> Option<String> {
    let style = resolve_pseudo_computed_style_with_cache_and_options(
        document,
        element,
        pseudo_element,
        author_rules,
        cache,
        options,
    )?;
    if style.get("display") == Some("none") {
        return None;
    }
    content_text(
        document,
        element,
        style.get("content")?,
        author_rules,
        None,
        cache,
        options,
        Some(&style),
    )
}

/// Indexed variant. Skips the cascade entirely when the index has no
/// rules registered for the pseudo kind — the common case for the
/// thousands of elements on a real page that no `::before`/`::after`
/// rule targets.
pub fn generated_content_for_pseudo_with_index(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    author_rules: &[StyleRule],
    index: &AuthorRulesIndex,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> Option<String> {
    let style = resolve_pseudo_computed_style_with_index(
        document,
        element,
        pseudo_element,
        author_rules,
        index,
        cache,
        options,
    )?;
    if style.get("display") == Some("none") {
        return None;
    }
    content_text(
        document,
        element,
        style.get("content")?,
        author_rules,
        Some(index),
        cache,
        options,
        Some(&style),
    )
}

pub fn marker_text_for_element(
    document: &DocumentArena,
    element: NodeId,
    style: &ComputedStyle,
    author_rules: &[StyleRule],
    options: StyleParseOptions,
) -> Option<String> {
    let mut cache = HashMap::new();
    marker_text_for_element_with_cache(document, element, style, author_rules, &mut cache, options)
}

pub fn marker_text_for_element_with_cache(
    document: &DocumentArena,
    element: NodeId,
    style: &ComputedStyle,
    author_rules: &[StyleRule],
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> Option<String> {
    marker_text_for_element_internal(document, element, style, author_rules, None, cache, options)
}

/// Indexed variant: skips the `::marker` pseudo cascade when the index
/// has no `::marker` rules registered, falling straight through to the
/// `list-style-type` default. Saves a full cascade per list item on
/// pages that don't customise list bullets.
pub fn marker_text_for_element_with_index(
    document: &DocumentArena,
    element: NodeId,
    style: &ComputedStyle,
    author_rules: &[StyleRule],
    index: &AuthorRulesIndex,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> Option<String> {
    marker_text_for_element_internal(
        document,
        element,
        style,
        author_rules,
        Some(index),
        cache,
        options,
    )
}

fn marker_text_for_element_internal(
    document: &DocumentArena,
    element: NodeId,
    style: &ComputedStyle,
    author_rules: &[StyleRule],
    index: Option<&AuthorRulesIndex>,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> Option<String> {
    if !document.node(element).is_element() || style.get("display") != Some("list-item") {
        return None;
    }

    let marker_style = resolve_pseudo_computed_style_internal(
        document,
        element,
        "marker",
        author_rules,
        index,
        cache,
        options,
    );
    if let Some(marker_style) = marker_style {
        match marker_style.get("content").unwrap_or("normal").trim() {
            "normal" => {}
            "none" | "" => return None,
            content => {
                return content_text(
                    document,
                    element,
                    content,
                    author_rules,
                    index,
                    cache,
                    options,
                    Some(&marker_style),
                )
            }
        }
    }

    let list_style_type = style
        .get("list-style-type")
        .unwrap_or("disc")
        .trim()
        .to_ascii_lowercase();
    if list_style_type == "none" {
        return None;
    }

    if is_ordered_list_style(&list_style_type) || parent_tag(document, element) == Some("ol") {
        return Some(format_ordered_list_marker(
            list_item_ordinal(document, element),
            &list_style_type,
        ));
    }

    Some(format_unordered_list_marker(&list_style_type).to_string())
}

fn parent_tag(document: &DocumentArena, element: NodeId) -> Option<&str> {
    document
        .parent(element)
        .and_then(|parent| document.tag_name(parent))
}

fn list_item_ordinal(document: &DocumentArena, element: NodeId) -> i32 {
    if let Some(value) = document
        .get_attribute(element, "value")
        .and_then(|value| value.trim().parse::<i32>().ok())
    {
        return value;
    }

    let Some(parent) = document.parent(element) else {
        return 1;
    };
    let items = document
        .element_children(parent)
        .into_iter()
        .filter(|child| document.tag_name(*child) == Some("li"))
        .collect::<Vec<_>>();
    let index = items
        .iter()
        .position(|child| *child == element)
        .map(|index| index as i32 + 1)
        .unwrap_or(1);

    if document.tag_name(parent) != Some("ol") {
        return index;
    }

    let reversed = document.has_attribute(parent, "reversed");
    let start = document
        .get_attribute(parent, "start")
        .and_then(|value| value.trim().parse::<i32>().ok())
        .unwrap_or_else(|| {
            if reversed {
                items.len().max(1) as i32
            } else {
                1
            }
        });
    if reversed {
        start - index + 1
    } else {
        start + index - 1
    }
}

fn is_ordered_list_style(value: &str) -> bool {
    matches!(
        value,
        "decimal"
            | "decimal-leading-zero"
            | "lower-alpha"
            | "upper-alpha"
            | "lower-latin"
            | "upper-latin"
            | "lower-roman"
            | "upper-roman"
    )
}

fn format_unordered_list_marker(value: &str) -> &'static str {
    match value {
        "circle" => "◦ ",
        "square" => "▪ ",
        _ => "• ",
    }
}

fn format_ordered_list_marker(value: i32, list_style_type: &str) -> String {
    format!("{}. ", format_counter_value(value, list_style_type))
}

fn format_counter_value(value: i32, counter_style: &str) -> String {
    match counter_style.trim().to_ascii_lowercase().as_str() {
        "decimal-leading-zero" => format!("{value:02}"),
        "lower-alpha" | "lower-latin" => alphabetic_marker(value, false),
        "upper-alpha" | "upper-latin" => alphabetic_marker(value, true),
        "lower-roman" => roman_marker(value, false),
        "upper-roman" => roman_marker(value, true),
        _ => value.to_string(),
    }
}

fn alphabetic_marker(value: i32, uppercase: bool) -> String {
    if value <= 0 {
        return value.to_string();
    }
    let mut number = value;
    let mut letters = Vec::new();
    while number > 0 {
        number -= 1;
        let base = if uppercase { b'A' } else { b'a' };
        letters.push((base + (number % 26) as u8) as char);
        number /= 26;
    }
    letters.iter().rev().collect()
}

fn roman_marker(value: i32, uppercase: bool) -> String {
    if !(1..=3999).contains(&value) {
        return value.to_string();
    }
    let mut number = value;
    let table = [
        (1000, "m"),
        (900, "cm"),
        (500, "d"),
        (400, "cd"),
        (100, "c"),
        (90, "xc"),
        (50, "l"),
        (40, "xl"),
        (10, "x"),
        (9, "ix"),
        (5, "v"),
        (4, "iv"),
        (1, "i"),
    ];
    let mut output = String::new();
    for (amount, glyph) in table {
        while number >= amount {
            output.push_str(glyph);
            number -= amount;
        }
    }
    if uppercase {
        output.to_ascii_uppercase()
    } else {
        output
    }
}

fn connected_style_elements(document: &DocumentArena) -> Vec<NodeId> {
    let mut styles = Vec::new();
    for raw in 0..document.len() {
        let node = NodeId(raw as u32);
        if document.tag_name(node) != Some("style") {
            continue;
        }
        if style_is_connected(document, node) {
            styles.push(node);
        }
    }
    styles
}

fn style_is_connected(document: &DocumentArena, style: NodeId) -> bool {
    root_is_connected(document, tree_root(document, style))
}

fn root_is_connected(document: &DocumentArena, root: NodeId) -> bool {
    if root == document.document() {
        return true;
    }
    document
        .node(root)
        .shadow_host
        .is_some_and(|host| tree_root(document, host) == document.document())
}

fn connected_adopted_stylesheet_roots(document: &DocumentArena) -> Vec<NodeId> {
    document
        .adopted_stylesheet_roots()
        .into_iter()
        .filter(|root| root_is_connected(document, *root))
        .collect()
}

fn style_scope_for_node(document: &DocumentArena, node: NodeId) -> Option<ShadowStyleScope> {
    let root = tree_root(document, node);
    document
        .node(root)
        .shadow_host
        .map(|shadow_host| ShadowStyleScope {
            shadow_root: root,
            shadow_host,
        })
}

fn inherited_style_parent(document: &DocumentArena, element: NodeId) -> Option<NodeId> {
    let parent = document.parent(element)?;
    if document.node(parent).is_element() {
        return Some(parent);
    }
    document.node(parent).shadow_host
}

fn container_queries_match(
    document: &DocumentArena,
    element: NodeId,
    rule: &StyleRule,
    author_rules: &[StyleRule],
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
) -> bool {
    if rule.container_queries.is_empty() {
        return true;
    }

    let mut search_from = element;
    for query in rule.container_queries.iter().rev() {
        let mut current = document.parent(search_from);
        let mut matched = None;
        while let Some(candidate) = current {
            current = document.parent(candidate);
            if !document.node(candidate).is_element() {
                continue;
            }
            let style = resolve_computed_style_internal(
                document,
                candidate,
                author_rules,
                None,
                cache,
                options,
            );
            if style_container_query_matches(&style, query, options) {
                matched = Some(candidate);
                break;
            }
        }
        let Some(container) = matched else {
            return false;
        };
        search_from = container;
    }

    true
}

fn style_scope_roots_for_element(
    document: &DocumentArena,
    element: NodeId,
    rule: &StyleRule,
) -> Vec<NodeId> {
    if rule.scopes.is_empty() {
        return Vec::new();
    }

    let origin_root = rule.shadow_root.unwrap_or_else(|| document.document());
    if tree_root(document, element) != origin_root {
        return Vec::new();
    }

    let mut roots = vec![origin_root];
    for scope in &rule.scopes {
        let mut nested_roots = Vec::new();
        for root in roots {
            for candidate in scope_root_candidates(document, element, root, scope) {
                if !scope_limit_excludes_element(
                    document,
                    element,
                    candidate,
                    scope.limit_selector.as_deref(),
                ) {
                    nested_roots.push(candidate);
                }
            }
        }
        if nested_roots.is_empty() {
            return Vec::new();
        }
        nested_roots.sort_by_key(|root| root.0);
        nested_roots.dedup();
        roots = nested_roots;
    }

    roots
}

fn scope_root_candidates(
    document: &DocumentArena,
    element: NodeId,
    enclosing_root: NodeId,
    scope: &StyleScope,
) -> Vec<NodeId> {
    let Some(selector) = scope.root_selector.as_deref() else {
        return vec![enclosing_root];
    };

    let mut candidates = Vec::new();
    let mut current = Some(element);
    while let Some(candidate) = current {
        if !is_descendant_or_self(document, candidate, enclosing_root) {
            break;
        }
        if document.node(candidate).is_element()
            && document.matches_selector(candidate, selector, enclosing_root)
        {
            candidates.push(candidate);
        }
        if candidate == enclosing_root {
            break;
        }
        current = document.parent(candidate);
    }
    candidates
}

fn scope_limit_excludes_element(
    document: &DocumentArena,
    element: NodeId,
    scope_root: NodeId,
    limit_selector: Option<&str>,
) -> bool {
    let Some(limit_selector) = limit_selector else {
        return false;
    };

    let mut current = Some(element);
    while let Some(candidate) = current {
        if !is_descendant_or_self(document, candidate, scope_root) {
            break;
        }
        if document.node(candidate).is_element()
            && document.matches_selector(candidate, limit_selector, scope_root)
        {
            return true;
        }
        if candidate == scope_root {
            break;
        }
        current = document.parent(candidate);
    }
    false
}

fn is_descendant_or_self(document: &DocumentArena, node: NodeId, ancestor: NodeId) -> bool {
    let mut current = Some(node);
    while let Some(candidate) = current {
        if candidate == ancestor {
            return true;
        }
        current = document.parent(candidate);
    }
    false
}

fn style_container_query_matches(
    style: &ComputedStyle,
    query: &StyleContainerQuery,
    options: StyleParseOptions,
) -> bool {
    if query
        .name
        .as_deref()
        .is_some_and(|name| !container_name_matches(style.get("container-name"), name))
    {
        return false;
    }

    let condition = query.condition.trim();
    let container_width = style
        .get("width")
        .and_then(css_px_value)
        .unwrap_or_else(|| options.container_width.unwrap_or(options.viewport_width));
    let container_height = style
        .get("height")
        .and_then(css_px_value)
        .unwrap_or_else(|| options.container_height.unwrap_or(options.viewport_height));
    if !container_type_matches(style.get("container-type").unwrap_or("normal"), condition) {
        return false;
    }
    evaluate_container_condition(condition, container_width, container_height)
}

fn container_name_matches(value: Option<&str>, requested_name: &str) -> bool {
    let requested_name = requested_name.trim();
    !requested_name.is_empty()
        && value
            .unwrap_or("none")
            .split_ascii_whitespace()
            .any(|name| name == requested_name)
}

fn container_type_matches(container_type: &str, condition: &str) -> bool {
    let condition = condition.to_ascii_lowercase();
    let needs_inline = condition.contains("width") || condition.contains("inline-size");
    let needs_block = condition.contains("height") || condition.contains("block-size");
    if !needs_inline && !needs_block {
        return true;
    }
    let tokens = container_type.split_ascii_whitespace().collect::<Vec<_>>();
    if tokens.contains(&"size") {
        return true;
    }
    needs_inline && !needs_block && tokens.contains(&"inline-size")
}

fn evaluate_container_condition(condition: &str, width: f32, height: f32) -> bool {
    let mut text = condition.trim().to_ascii_lowercase();
    if text.is_empty() {
        return true;
    }
    if text.starts_with("style(") || text.contains(" style(") {
        return true;
    }
    text = text
        .replace("inline-size", "width")
        .replace("block-size", "height");
    split_top_level(&text, " and ").into_iter().all(|part| {
        let part = trim_outer_parens(part.trim());
        if part.is_empty() {
            return true;
        }
        if let Some(rest) = part.strip_prefix("min-width:") {
            return parse_media_value(rest).is_none_or(|value| width >= value);
        }
        if let Some(rest) = part.strip_prefix("max-width:") {
            return parse_media_value(rest).is_none_or(|value| width <= value);
        }
        if let Some(rest) = part.strip_prefix("min-height:") {
            return parse_media_value(rest).is_none_or(|value| height >= value);
        }
        if let Some(rest) = part.strip_prefix("max-height:") {
            return parse_media_value(rest).is_none_or(|value| height <= value);
        }
        evaluate_container_comparison(part, width, height).unwrap_or(true)
    })
}

fn evaluate_container_comparison(condition: &str, width: f32, height: f32) -> Option<bool> {
    for operator in [">=", "<=", ">", "<", "="] {
        let Some(operator_index) = condition.find(operator) else {
            continue;
        };
        let left = condition[..operator_index].trim();
        let right = condition[operator_index + operator.len()..].trim();
        let left_dimension = container_dimension_value(left, width, height);
        let right_dimension = container_dimension_value(right, width, height);
        let left_value = left_dimension.or_else(|| parse_media_value(left));
        let right_value = right_dimension.or_else(|| parse_media_value(right));
        let (Some(left_value), Some(right_value)) = (left_value, right_value) else {
            return None;
        };
        return Some(match operator {
            ">=" => left_value >= right_value,
            "<=" => left_value <= right_value,
            ">" => left_value > right_value,
            "<" => left_value < right_value,
            "=" => (left_value - right_value).abs() < f32::EPSILON,
            _ => true,
        });
    }
    None
}

fn container_dimension_value(value: &str, width: f32, height: f32) -> Option<f32> {
    match value.trim() {
        "width" => Some(width),
        "height" => Some(height),
        _ => None,
    }
}

fn css_px_value(value: &str) -> Option<f32> {
    value
        .trim()
        .strip_suffix("px")
        .unwrap_or(value.trim())
        .parse::<f32>()
        .ok()
}

fn matches_scoped_style_selector(
    document: &DocumentArena,
    element: NodeId,
    rule: &StyleRule,
    selector: &str,
    parts: &[SelectorPart],
) -> bool {
    if !rule.scopes.is_empty() {
        let trimmed = selector.trim();
        return !trimmed.is_empty()
            && style_scope_roots_for_element(document, element, rule)
                .into_iter()
                .any(|scope_root| {
                    if parts.is_empty() {
                        document.matches_selector(element, trimmed, scope_root)
                    } else {
                        document.matches_selector_parts(element, parts, scope_root)
                    }
                });
    }

    let Some(shadow_root) = rule.shadow_root else {
        if parts.is_empty() {
            return tree_root(document, element) == document.document()
                && document.matches_selector(element, selector, document.document());
        }
        return tree_root(document, element) == document.document()
            && document.matches_selector_parts(element, parts, document.document());
    };
    let Some(shadow_host) = rule.shadow_host else {
        return false;
    };
    let trimmed = selector.trim();
    if trimmed.is_empty() {
        return false;
    }
    if let Some(slotted) = parse_slotted_selector(trimmed) {
        return matches_slotted_selector(document, element, shadow_root, slotted);
    }
    if let Some(host) = parse_host_selector(trimmed) {
        return matches_host_selector(document, element, shadow_root, shadow_host, host);
    }

    if parts.is_empty() {
        tree_root(document, element) == shadow_root
            && document.matches_selector(element, trimmed, shadow_root)
    } else {
        tree_root(document, element) == shadow_root
            && document.matches_selector_parts(element, parts, shadow_root)
    }
}

fn matches_scoped_pseudo_selector(
    document: &DocumentArena,
    element: NodeId,
    pseudo_element: &str,
    rule: &StyleRule,
    selector: &str,
    parts: &[SelectorPart],
) -> bool {
    // Prefer the pre-parsed selector parts (cached on the rule) so the
    // pseudo cascade doesn't re-parse the selector string for every
    // (element × rule). `pseudo_element` arrives already lower-cased and
    // colon-stripped from the callers. `parts` retains its trailing
    // `::pseudo-element`, which the parts matcher verifies. Empty parts
    // (selectors that failed to pre-parse) fall back to the string path.
    let matches_here = |scope_root: NodeId| -> bool {
        if parts.is_empty() {
            document.matches_pseudo_element_selector(element, selector, pseudo_element, scope_root)
        } else {
            document.matches_pseudo_element_selector_parts(
                element,
                parts,
                pseudo_element,
                scope_root,
            )
        }
    };
    let Some(shadow_root) = rule.shadow_root else {
        if !rule.scopes.is_empty() {
            return style_scope_roots_for_element(document, element, rule)
                .into_iter()
                .any(matches_here);
        }
        return tree_root(document, element) == document.document()
            && matches_here(document.document());
    };
    let Some(shadow_host) = rule.shadow_host else {
        return false;
    };
    let selector = selector.trim();
    if selector.is_empty() {
        return false;
    }
    if let Some(host) = parse_host_selector(selector) {
        return matches_host_pseudo_selector(document, element, shadow_host, host, pseudo_element);
    }

    tree_root(document, element) == shadow_root && matches_here(shadow_root)
}

fn tree_root(document: &DocumentArena, node: NodeId) -> NodeId {
    let mut current = node;
    while let Some(parent) = document.parent(current) {
        current = parent;
    }
    current
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct HostSelector<'a> {
    argument: Option<&'a str>,
    remainder: &'a str,
}

fn parse_host_selector(selector: &str) -> Option<HostSelector<'_>> {
    let selector = selector.trim_start();
    let remainder = selector.strip_prefix(":host")?;
    if !remainder.starts_with('(') {
        return Some(HostSelector {
            argument: None,
            remainder,
        });
    }
    let close = find_matching_delimiter(remainder, 0, '(', ')')?;
    Some(HostSelector {
        argument: Some(remainder[1..close].trim()),
        remainder: &remainder[close + 1..],
    })
}

fn matches_host_selector(
    document: &DocumentArena,
    element: NodeId,
    shadow_root: NodeId,
    shadow_host: NodeId,
    host: HostSelector<'_>,
) -> bool {
    if let Some(argument) = host.argument {
        if !argument.is_empty()
            && !document.matches_selector(shadow_host, argument, document.document())
        {
            return false;
        }
    }

    let remainder = host.remainder;
    if remainder.trim().is_empty() {
        return element == shadow_host;
    }

    if tree_root(document, element) != shadow_root {
        return false;
    }

    let trimmed = remainder.trim_start();
    if let Some(rest) = trimmed.strip_prefix('>') {
        return document.parent(element) == Some(shadow_root)
            && document.matches_selector(element, rest.trim(), shadow_root);
    }
    if remainder
        .chars()
        .next()
        .is_some_and(|character| character.is_whitespace())
    {
        return document.matches_selector(element, trimmed, shadow_root);
    }
    false
}

fn matches_host_pseudo_selector(
    document: &DocumentArena,
    element: NodeId,
    shadow_host: NodeId,
    host: HostSelector<'_>,
    pseudo_element: &str,
) -> bool {
    if element != shadow_host {
        return false;
    }
    if let Some(argument) = host.argument {
        if !argument.is_empty()
            && !document.matches_selector(shadow_host, argument, document.document())
        {
            return false;
        }
    }
    host.remainder.trim() == format!("::{pseudo_element}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SlottedSelector<'a> {
    slot_selector: Option<&'a str>,
    argument: &'a str,
}

fn parse_slotted_selector(selector: &str) -> Option<SlottedSelector<'_>> {
    let marker = "::slotted(";
    let marker_start = selector.find(marker)?;
    let argument_start = marker_start + marker.len() - 1;
    let close = find_matching_delimiter(selector, argument_start, '(', ')')?;
    if !selector[close + 1..].trim().is_empty() {
        return None;
    }
    let slot_selector = selector[..marker_start].trim();
    Some(SlottedSelector {
        slot_selector: (!slot_selector.is_empty()).then_some(slot_selector),
        argument: selector[argument_start + 1..close].trim(),
    })
}

fn matches_slotted_selector(
    document: &DocumentArena,
    element: NodeId,
    shadow_root: NodeId,
    slotted: SlottedSelector<'_>,
) -> bool {
    if !document.node(element).is_element() || slotted.argument.is_empty() {
        return false;
    }
    let Some(slot) = assigned_slot_for_element(document, element, shadow_root) else {
        return false;
    };
    if let Some(slot_selector) = slotted.slot_selector {
        if !document.matches_selector(slot, slot_selector, shadow_root) {
            return false;
        }
    }
    document.matches_selector(element, slotted.argument, document.document())
}

fn assigned_slot_for_element(
    document: &DocumentArena,
    element: NodeId,
    shadow_root: NodeId,
) -> Option<NodeId> {
    let host = document.node(shadow_root).shadow_host?;
    if document.parent(element) != Some(host) {
        return None;
    }
    let slottable_name = document.get_attribute(element, "slot").unwrap_or("");
    document
        .query_selector_all(shadow_root, "slot")
        .into_iter()
        .find(|slot| document.get_attribute(*slot, "name").unwrap_or("") == slottable_name)
}

#[allow(clippy::too_many_arguments)]
fn content_text(
    document: &DocumentArena,
    element: NodeId,
    content: &str,
    author_rules: &[StyleRule],
    rules_index: Option<&AuthorRulesIndex>,
    style_cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
    pseudo_style: Option<&ComputedStyle>,
) -> Option<String> {
    let trimmed = content.trim();
    if trimmed.is_empty() || matches!(trimmed, "normal" | "none") {
        return None;
    }

    let mut output = String::new();
    let chars = trimmed.chars().collect::<Vec<_>>();
    let mut index = 0usize;
    while index < chars.len() {
        while chars
            .get(index)
            .is_some_and(|character| character.is_whitespace())
        {
            index += 1;
        }
        let Some(character) = chars.get(index).copied() else {
            break;
        };
        if matches!(character, '"' | '\'') {
            let (value, next) = read_css_string(&chars, index);
            output.push_str(&value);
            index = next;
            continue;
        }
        let rest = chars[index..].iter().collect::<String>();
        let lower_rest = rest.to_ascii_lowercase();
        if lower_rest.starts_with("attr(") {
            if let Some(end) = find_closing_char(&chars, index + 4, '(', ')') {
                let argument = chars[index + 5..end].iter().collect::<String>();
                output.push_str(&attr_function_text(document, element, &argument));
                index = end + 1;
                continue;
            }
        }
        if lower_rest.starts_with("counter(") {
            if let Some(end) = find_closing_char(&chars, index + 7, '(', ')') {
                let argument = chars[index + 8..end].iter().collect::<String>();
                output.push_str(&counter_function_text(
                    document,
                    element,
                    &argument,
                    author_rules,
                    rules_index,
                    style_cache,
                    options,
                    pseudo_style,
                ));
                index = end + 1;
                continue;
            }
        }
        if lower_rest.starts_with("counters(") {
            if let Some(end) = find_closing_char(&chars, index + 8, '(', ')') {
                let argument = chars[index + 9..end].iter().collect::<String>();
                output.push_str(&counters_function_text(
                    document,
                    element,
                    &argument,
                    author_rules,
                    rules_index,
                    style_cache,
                    options,
                    pseudo_style,
                ));
                index = end + 1;
                continue;
            }
        }
        if lower_rest.starts_with("open-quote") {
            output.push('"');
            index += "open-quote".len();
            continue;
        }
        if lower_rest.starts_with("close-quote") {
            output.push('"');
            index += "close-quote".len();
            continue;
        }
        if lower_rest.starts_with("no-open-quote") {
            index += "no-open-quote".len();
            continue;
        }
        if lower_rest.starts_with("no-close-quote") {
            index += "no-close-quote".len();
            continue;
        }
        break;
    }

    (!output.is_empty()).then_some(output)
}

fn attr_function_text(document: &DocumentArena, element: NodeId, argument: &str) -> String {
    let args = split_top_level(argument, ",");
    let descriptor = args.first().map(|value| value.trim()).unwrap_or_default();
    let name = descriptor
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .trim();
    if let Some(value) = document.get_attribute(element, name) {
        return value.to_string();
    }
    args.get(1)
        .map(|fallback| attr_fallback_text(fallback))
        .unwrap_or_default()
}

fn attr_fallback_text(fallback: &str) -> String {
    css_string_or_raw(fallback)
}

fn css_string_or_raw(value: &str) -> String {
    let trimmed = value.trim();
    let chars = trimmed.chars().collect::<Vec<_>>();
    if chars
        .first()
        .is_some_and(|character| matches!(character, '"' | '\''))
    {
        return read_css_string(&chars, 0).0;
    }
    trimmed.to_string()
}

#[allow(clippy::too_many_arguments)]
fn counter_function_text(
    document: &DocumentArena,
    element: NodeId,
    argument: &str,
    author_rules: &[StyleRule],
    rules_index: Option<&AuthorRulesIndex>,
    style_cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
    pseudo_style: Option<&ComputedStyle>,
) -> String {
    let args = split_top_level(argument, ",");
    let counter_name = args.first().map(|value| value.trim()).unwrap_or_default();
    let counter_style = args.get(1).map(|value| value.trim()).unwrap_or("decimal");
    let value = counter_value_for(
        document,
        element,
        counter_name,
        author_rules,
        rules_index,
        style_cache,
        options,
        pseudo_style,
    );
    format_counter_value(value, counter_style)
}

#[allow(clippy::too_many_arguments)]
fn counters_function_text(
    document: &DocumentArena,
    element: NodeId,
    argument: &str,
    author_rules: &[StyleRule],
    rules_index: Option<&AuthorRulesIndex>,
    style_cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
    pseudo_style: Option<&ComputedStyle>,
) -> String {
    let args = split_top_level(argument, ",");
    let counter_name = args.first().map(|value| value.trim()).unwrap_or_default();
    let separator = args
        .get(1)
        .map(|value| css_string_or_raw(value))
        .unwrap_or_default();
    let counter_style = args.get(2).map(|value| value.trim()).unwrap_or("decimal");
    let values = counter_values_for(
        document,
        element,
        counter_name,
        author_rules,
        rules_index,
        style_cache,
        options,
        pseudo_style,
    );
    if values.is_empty() {
        return "0".to_string();
    }
    values
        .into_iter()
        .map(|value| format_counter_value(value, counter_style))
        .collect::<Vec<_>>()
        .join(&separator)
}

#[allow(clippy::too_many_arguments)]
fn counter_value_for(
    document: &DocumentArena,
    element: NodeId,
    counter_name: &str,
    author_rules: &[StyleRule],
    rules_index: Option<&AuthorRulesIndex>,
    style_cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
    pseudo_style: Option<&ComputedStyle>,
) -> i32 {
    if counter_name.eq_ignore_ascii_case("list-item") {
        return list_item_ordinal(document, element);
    }
    counter_values_for(
        document,
        element,
        counter_name,
        author_rules,
        rules_index,
        style_cache,
        options,
        pseudo_style,
    )
    .last()
    .copied()
    .unwrap_or(0)
}

#[allow(clippy::too_many_arguments)]
fn counter_values_for(
    document: &DocumentArena,
    element: NodeId,
    counter_name: &str,
    author_rules: &[StyleRule],
    rules_index: Option<&AuthorRulesIndex>,
    style_cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
    pseudo_style: Option<&ComputedStyle>,
) -> Vec<i32> {
    if counter_name.eq_ignore_ascii_case("list-item") {
        return vec![list_item_ordinal(document, element)];
    }
    let mut values = HashMap::<String, Vec<i32>>::new();
    let normalized_name = counter_name.trim().to_ascii_lowercase();
    visit_counter_nodes_until(
        document,
        document.document(),
        element,
        author_rules,
        rules_index,
        options,
        pseudo_style,
        style_cache,
        &mut values,
    );
    values.get(&normalized_name).cloned().unwrap_or_default()
}

#[allow(clippy::too_many_arguments)]
fn visit_counter_nodes_until(
    document: &DocumentArena,
    current: NodeId,
    target: NodeId,
    author_rules: &[StyleRule],
    rules_index: Option<&AuthorRulesIndex>,
    options: StyleParseOptions,
    pseudo_style: Option<&ComputedStyle>,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    values: &mut HashMap<String, Vec<i32>>,
) -> bool {
    let mut pushed_scopes = Vec::new();
    if document.node(current).is_element() {
        let style = resolve_computed_style_internal(
            document,
            current,
            author_rules,
            rules_index,
            cache,
            options,
        );
        pushed_scopes.extend(apply_counter_declarations(values, &style));
        if current == target {
            if let Some(style) = pseudo_style {
                apply_counter_declarations(values, style);
            }
            return true;
        }
        apply_pseudo_counter_declarations(
            document,
            current,
            values,
            author_rules,
            rules_index,
            cache,
            options,
            ["marker", "before"],
        );
    }

    for child in document.children(current) {
        if visit_counter_nodes_until(
            document,
            child,
            target,
            author_rules,
            rules_index,
            options,
            pseudo_style,
            cache,
            values,
        ) {
            return true;
        }
    }
    if document.node(current).is_element() && current != target {
        apply_pseudo_counter_declarations(
            document,
            current,
            values,
            author_rules,
            rules_index,
            cache,
            options,
            ["after"],
        );
    }
    pop_counter_scopes(values, pushed_scopes);
    false
}

#[derive(Debug, Clone, Copy)]
enum CounterOperation {
    Reset,
    Set,
    Increment,
}

fn apply_counter_declaration(
    values: &mut HashMap<String, Vec<i32>>,
    declaration: Option<&str>,
    operation: CounterOperation,
) -> Vec<String> {
    let Some(declaration) = declaration.map(str::trim) else {
        return Vec::new();
    };
    if declaration.is_empty() || declaration == "none" {
        return Vec::new();
    }
    let mut pushed = Vec::new();
    for (name, amount) in parse_counter_operations(declaration, operation) {
        let entry = values.entry(name.clone()).or_default();
        match operation {
            CounterOperation::Reset => {
                entry.push(amount);
                pushed.push(name);
            }
            CounterOperation::Set => {
                if let Some(current) = entry.last_mut() {
                    *current = amount;
                } else {
                    entry.push(amount);
                    pushed.push(name);
                }
            }
            CounterOperation::Increment => {
                if entry.is_empty() {
                    entry.push(0);
                }
                if let Some(current) = entry.last_mut() {
                    *current += amount;
                }
            }
        }
    }
    pushed
}

fn apply_counter_declarations(
    values: &mut HashMap<String, Vec<i32>>,
    style: &ComputedStyle,
) -> Vec<String> {
    let mut pushed = Vec::new();
    pushed.extend(apply_counter_declaration(
        values,
        style.get("counter-reset"),
        CounterOperation::Reset,
    ));
    pushed.extend(apply_counter_declaration(
        values,
        style.get("counter-set"),
        CounterOperation::Set,
    ));
    apply_counter_declaration(
        values,
        style.get("counter-increment"),
        CounterOperation::Increment,
    );
    pushed
}

#[allow(clippy::too_many_arguments)]
fn apply_pseudo_counter_declarations<const N: usize>(
    document: &DocumentArena,
    element: NodeId,
    values: &mut HashMap<String, Vec<i32>>,
    author_rules: &[StyleRule],
    rules_index: Option<&AuthorRulesIndex>,
    cache: &mut HashMap<NodeId, ComputedStyle>,
    options: StyleParseOptions,
    pseudo_elements: [&str; N],
) {
    for pseudo_element in pseudo_elements {
        let Some(style) = resolve_pseudo_computed_style_internal(
            document,
            element,
            pseudo_element,
            author_rules,
            rules_index,
            cache,
            options,
        ) else {
            continue;
        };
        if !pseudo_counter_style_is_active(&style) {
            continue;
        }
        apply_counter_declarations(values, &style);
    }
}

fn pseudo_counter_style_is_active(style: &ComputedStyle) -> bool {
    if style.get("display") == Some("none") {
        return false;
    }
    let content = style.get("content").unwrap_or("normal").trim();
    !matches!(content, "" | "normal" | "none")
        || counter_declaration_is_active(style.get("counter-reset"))
        || counter_declaration_is_active(style.get("counter-set"))
        || counter_declaration_is_active(style.get("counter-increment"))
}

fn counter_declaration_is_active(value: Option<&str>) -> bool {
    value
        .map(str::trim)
        .is_some_and(|value| !value.is_empty() && value != "none")
}

fn pop_counter_scopes(values: &mut HashMap<String, Vec<i32>>, pushed_scopes: Vec<String>) {
    for name in pushed_scopes.into_iter().rev() {
        if let Some(stack) = values.get_mut(&name) {
            stack.pop();
            if stack.is_empty() {
                values.remove(&name);
            }
        }
    }
}

fn parse_counter_operations(declaration: &str, operation: CounterOperation) -> Vec<(String, i32)> {
    let tokens = split_whitespace_preserve_functions(declaration);
    let mut operations = Vec::new();
    let mut index = 0usize;
    while index < tokens.len() {
        let name = tokens[index].trim();
        if name.is_empty() || name == "none" {
            index += 1;
            continue;
        }
        if name.starts_with("reversed(") {
            index += 1;
            continue;
        }
        let default_amount = match operation {
            CounterOperation::Reset | CounterOperation::Set => 0,
            CounterOperation::Increment => 1,
        };
        let amount = tokens
            .get(index + 1)
            .and_then(|value| value.trim().parse::<i32>().ok())
            .unwrap_or(default_amount);
        operations.push((name.to_ascii_lowercase(), amount));
        index += if tokens
            .get(index + 1)
            .is_some_and(|value| value.trim().parse::<i32>().is_ok())
        {
            2
        } else {
            1
        };
    }
    operations
}

fn find_closing_char(chars: &[char], open_index: usize, open: char, close: char) -> Option<usize> {
    let mut depth = 0usize;
    let mut quote = None;
    let mut escaped = false;
    for (index, character) in chars.iter().copied().enumerate().skip(open_index) {
        if let Some(quote_char) = quote {
            if escaped {
                escaped = false;
                continue;
            }
            if character == '\\' {
                escaped = true;
                continue;
            }
            if character == quote_char {
                quote = None;
            }
            continue;
        }
        if matches!(character, '"' | '\'') {
            quote = Some(character);
            continue;
        }
        if character == open {
            depth += 1;
        } else if character == close {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return Some(index);
            }
        }
    }
    None
}

fn read_css_string(chars: &[char], start: usize) -> (String, usize) {
    let quote = chars[start];
    let mut output = String::new();
    let mut index = start + 1;
    let mut escaped = false;
    while index < chars.len() {
        let character = chars[index];
        if escaped {
            output.push(character);
            escaped = false;
            index += 1;
            continue;
        }
        if character == '\\' {
            escaped = true;
            index += 1;
            continue;
        }
        if character == quote {
            return (output, index + 1);
        }
        output.push(character);
        index += 1;
    }
    (output, index)
}

struct RuleParseContext<'a> {
    options: StyleParseOptions,
    source_order: &'a mut usize,
    origin: CascadeOrigin,
    pending_imports: &'a mut Vec<PendingImport>,
    imports_only: bool,
}

fn parse_rules(
    css: &str,
    context: &mut RuleParseContext<'_>,
    container_queries: &[StyleContainerQuery],
    scopes: &[StyleScope],
) -> Vec<StyleRule> {
    let mut rules = Vec::new();
    let mut index = 0usize;

    while index < css.len() {
        index = skip_whitespace(css, index);
        if index >= css.len() {
            break;
        }

        if css[index..].starts_with('@') {
            let name_end = read_identifier(css, index + 1);
            let at_name = css[index + 1..name_end].to_ascii_lowercase();
            let prelude_start = skip_whitespace(css, name_end);
            let brace = index_of_top_level(css, "{", prelude_start);
            let semicolon = index_of_top_level(css, ";", prelude_start);
            if let Some(semicolon) = semicolon
                .filter(|semicolon| brace.is_none() || *semicolon < brace.unwrap_or(usize::MAX))
            {
                if at_name == "import" {
                    let prelude = css[prelude_start..semicolon].trim();
                    if let Some(import) = parse_import_prelude(prelude).filter(|import| {
                        (import.media.is_empty()
                            || evaluate_media_query(&import.media, context.options))
                            && import
                                .supports
                                .as_deref()
                                .is_none_or(evaluate_supports_condition)
                    }) {
                        context.pending_imports.push(import);
                    }
                }
                index = semicolon + 1;
                continue;
            }
            let Some(brace) = brace else {
                break;
            };
            let prelude = css[prelude_start..brace].trim();
            let Some(end) = find_matching_brace(css, brace) else {
                break;
            };
            let body = &css[brace + 1..end];

            // `@keyframes`, `@font-face`, `@property`, and other decorative
            // at-rules never affect agent visibility/extraction — skip their
            // bodies without descending. `@media print` is already rejected by
            // `evaluate_media_query` when media_type is Screen.
            let should_inline_nested_rules = match at_name.as_str() {
                "media" => evaluate_media_query(prelude, context.options),
                "supports" => evaluate_supports_condition(prelude),
                _ => false,
            };
            if should_inline_nested_rules {
                rules.extend(parse_rules(body, context, container_queries, scopes));
            } else if at_name == "container" {
                if let Some(query) = parse_container_query(prelude) {
                    let mut nested_container_queries = container_queries.to_vec();
                    nested_container_queries.push(query);
                    rules.extend(parse_rules(
                        body,
                        context,
                        &nested_container_queries,
                        scopes,
                    ));
                }
            } else if at_name == "scope" {
                if let Some(scope) = parse_scope_prelude(prelude) {
                    let mut nested_scopes = scopes.to_vec();
                    nested_scopes.push(scope);
                    rules.extend(parse_rules(
                        body,
                        context,
                        container_queries,
                        &nested_scopes,
                    ));
                }
            }
            index = end + 1;
            continue;
        }

        let Some(brace) = index_of_top_level(css, "{", index) else {
            break;
        };
        let Some(end) = find_matching_brace(css, brace) else {
            break;
        };
        if context.imports_only {
            // `@import` must precede style rules (CSS 2.1 / Cascading 4).
            // Once we hit a style rule in this block, further imports are
            // invalid — stop without walking the rest of a multi-MB bundle.
            break;
        }
        let selector_text = css[index..brace].trim();
        let selectors = split_selector_list(selector_text);
        let declarations = parse_declarations(&css[brace + 1..end]);
        if !selectors.is_empty() && !declarations.is_empty() {
            let parsed_selectors = selectors
                .iter()
                .map(|selector| parse_selector_parts(selector))
                .collect::<Vec<_>>();
            let selector_specificities = selectors
                .iter()
                .map(|selector| calculate_specificity(selector))
                .collect::<Vec<_>>();
            rules.push(StyleRule {
                selectors,
                parsed_selectors,
                selector_specificities,
                declarations,
                source_order: *context.source_order,
                origin: context.origin,
                style_sheet_id: None,
                style_sheet_rule_index: *context.source_order,
                container_queries: container_queries.to_vec(),
                scopes: scopes.to_vec(),
                shadow_root: None,
                shadow_host: None,
            });
            *context.source_order += 1;
        }
        index = end + 1;
    }

    rules
}

fn parse_container_query(prelude: &str) -> Option<StyleContainerQuery> {
    let mut text = prelude.trim();
    if text.is_empty() {
        return None;
    }
    let mut name = None;
    if !text.starts_with('(') && !text.to_ascii_lowercase().starts_with("style(") {
        let name_end = text
            .find(|character: char| character.is_whitespace() || character == '(')
            .unwrap_or(text.len());
        let candidate = text[..name_end].trim();
        if !candidate.is_empty() && !matches!(candidate, "not" | "and" | "or") {
            name = Some(candidate.to_string());
            text = text[name_end..].trim();
        }
    }
    if text.is_empty() {
        return None;
    }
    Some(StyleContainerQuery {
        name,
        condition: text.to_string(),
    })
}

fn parse_scope_prelude(prelude: &str) -> Option<StyleScope> {
    let text = prelude.trim();
    if text.is_empty() {
        return Some(StyleScope {
            root_selector: None,
            limit_selector: None,
        });
    }

    let (root_text, limit_text) = if starts_with_scope_to(text) {
        ("", text["to".len()..].trim())
    } else if let Some(to_index) = scope_to_index(text) {
        (&text[..to_index], text[to_index + "to".len()..].trim())
    } else {
        (text, "")
    };

    let root_selector = normalize_scope_selector(root_text);
    let limit_selector = if limit_text.is_empty() {
        None
    } else {
        Some(normalize_scope_selector(limit_text)?)
    };
    Some(StyleScope {
        root_selector,
        limit_selector,
    })
}

fn starts_with_scope_to(text: &str) -> bool {
    text.get(..2)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("to"))
        && text[2..].chars().next().is_some_and(char::is_whitespace)
}

fn scope_to_index(text: &str) -> Option<usize> {
    let mut paren_depth = 0usize;
    let mut bracket_depth = 0usize;
    let mut quote = None;
    let mut escaped = false;

    for (index, character) in text.char_indices() {
        if let Some(quote_character) = quote {
            if escaped {
                escaped = false;
            } else if character == '\\' {
                escaped = true;
            } else if character == quote_character {
                quote = None;
            }
            continue;
        }

        match character {
            '"' | '\'' => quote = Some(character),
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            '[' => bracket_depth += 1,
            ']' => bracket_depth = bracket_depth.saturating_sub(1),
            't' | 'T' if paren_depth == 0 && bracket_depth == 0 => {
                let rest = &text[index..];
                if rest
                    .get(..2)
                    .is_some_and(|prefix| prefix.eq_ignore_ascii_case("to"))
                    && index > 0
                    && text[..index]
                        .chars()
                        .next_back()
                        .is_some_and(char::is_whitespace)
                    && text[index + 2..]
                        .chars()
                        .next()
                        .is_some_and(char::is_whitespace)
                {
                    return Some(index);
                }
            }
            _ => {}
        }
    }
    None
}

fn normalize_scope_selector(text: &str) -> Option<String> {
    let selector = trim_outer_parens(text.trim()).trim();
    (!selector.is_empty()).then(|| selector.to_string())
}

fn split_selector_list(selector_text: &str) -> Vec<String> {
    split_top_level(selector_text, ",")
        .into_iter()
        .map(|selector| selector.trim().to_string())
        .filter(|selector| !selector.is_empty())
        .collect()
}

fn strip_comments(css: &str) -> String {
    if !css.as_bytes().windows(2).any(|window| window == b"/*") {
        return css.to_string();
    }
    let mut output = String::with_capacity(css.len());
    let mut index = 0usize;
    while index < css.len() {
        let rest = &css[index..];
        if let Some(comment_at) = rest.find("/*") {
            output.push_str(&rest[..comment_at]);
            let after_open = comment_at + 2;
            if let Some(end) = rest[after_open..].find("*/") {
                index += after_open + end + 2;
            } else {
                break;
            }
        } else {
            output.push_str(rest);
            break;
        }
    }
    output
}

fn apply_entry(
    entries: &mut BTreeMap<String, CascadeEntry>,
    property: String,
    incoming: CascadeEntry,
) {
    match entries.get(&property) {
        Some(existing) if compare_entry(existing, &incoming) > 0 => {}
        _ => {
            entries.insert(property, incoming);
        }
    }
}

fn cascade_priority(entry: &CascadeEntry) -> u8 {
    if entry.origin_weight == 0 {
        return if entry.important { 6 } else { 1 };
    }
    if entry.important {
        4
    } else {
        3
    }
}

fn compare_entry(left: &CascadeEntry, right: &CascadeEntry) -> i32 {
    let left_priority = cascade_priority(left);
    let right_priority = cascade_priority(right);
    if left_priority != right_priority {
        return left_priority.cmp(&right_priority) as i32;
    }
    let specificity = compare_specificity(left.specificity, right.specificity);
    if specificity != 0 {
        return specificity;
    }
    left.source_order.cmp(&right.source_order) as i32
}

fn compare_specificity(left: Specificity, right: Specificity) -> i32 {
    left[0]
        .cmp(&right[0])
        .then(left[1].cmp(&right[1]))
        .then(left[2].cmp(&right[2])) as i32
}

fn expand_declaration_list(declarations: &[StyleDeclaration]) -> Vec<StyleDeclaration> {
    declarations
        .iter()
        .flat_map(expand_declaration)
        .collect::<Vec<_>>()
}

fn expand_declaration(declaration: &StyleDeclaration) -> Vec<StyleDeclaration> {
    let property = normalize_property_name(&declaration.property);
    if property.starts_with("--") {
        return vec![declaration.clone()];
    }

    let make = |property: &str, value: String| StyleDeclaration {
        property: property.to_string(),
        value,
        important: declaration.important,
    };
    let value = declaration.value.trim().to_string();

    match property.as_str() {
        "margin" | "padding" => {
            let [top, right, bottom, left] = expand_box_values(&value);
            vec![
                make(&property, value.clone()),
                make(&format!("{property}-top"), top),
                make(&format!("{property}-right"), right),
                make(&format!("{property}-bottom"), bottom),
                make(&format!("{property}-left"), left),
            ]
        }
        "inset" => {
            let [top, right, bottom, left] = expand_box_values(&value);
            vec![
                make("top", top),
                make("right", right),
                make("bottom", bottom),
                make("left", left),
            ]
        }
        "overflow" => vec![
            make("overflow", value.clone()),
            make("overflow-x", value.clone()),
            make("overflow-y", value),
        ],
        "gap" => {
            let parts = split_whitespace_preserve_functions(&value);
            let row_gap = parts
                .first()
                .cloned()
                .unwrap_or_else(|| "normal".to_string());
            let column_gap = parts.get(1).cloned().unwrap_or_else(|| row_gap.clone());
            vec![
                make("gap", value.clone()),
                make("row-gap", row_gap),
                make("column-gap", column_gap),
            ]
        }
        "border" | "border-width" | "border-style" | "border-color" => {
            if property != "border" {
                let suffix = property.trim_start_matches("border-");
                return vec![
                    make(&property, value.clone()),
                    make(&format!("border-top-{suffix}"), value.clone()),
                    make(&format!("border-right-{suffix}"), value.clone()),
                    make(&format!("border-bottom-{suffix}"), value.clone()),
                    make(&format!("border-left-{suffix}"), value),
                ];
            }
            let border = parse_border(&value);
            vec![
                make("border", value.clone()),
                make("border-width", border.width.clone()),
                make("border-style", border.style.clone()),
                make("border-color", border.color.clone()),
                make("border-top-width", border.width.clone()),
                make("border-right-width", border.width.clone()),
                make("border-bottom-width", border.width.clone()),
                make("border-left-width", border.width.clone()),
                make("border-top-style", border.style.clone()),
                make("border-right-style", border.style.clone()),
                make("border-bottom-style", border.style.clone()),
                make("border-left-style", border.style.clone()),
                make("border-top-color", border.color.clone()),
                make("border-right-color", border.color.clone()),
                make("border-bottom-color", border.color.clone()),
                make("border-left-color", border.color),
            ]
        }
        "border-radius" => {
            let [top_left, top_right, bottom_right, bottom_left] =
                expand_box_values(value.split('/').next().unwrap_or(value.as_str()));
            vec![
                make("border-radius", value.clone()),
                make("border-top-left-radius", top_left),
                make("border-top-right-radius", top_right),
                make("border-bottom-right-radius", bottom_right),
                make("border-bottom-left-radius", bottom_left),
            ]
        }
        "outline" => {
            let outline = parse_outline(&value);
            vec![
                make("outline", value.clone()),
                make("outline-width", outline.width),
                make("outline-style", outline.style),
                make("outline-color", outline.color),
            ]
        }
        "background" => {
            let mut result = vec![make("background", value.clone())];
            if let Some(color) = first_color_token(&value) {
                result.push(make("background-color", color));
            }
            result
        }
        "transition" => {
            let transition = parse_transition_list(&value);
            vec![
                make("transition", value.clone()),
                make("transition-property", transition.property),
                make("transition-duration", transition.duration),
                make("transition-timing-function", transition.timing_function),
                make("transition-delay", transition.delay),
            ]
        }
        "animation" => {
            let animation = parse_animation_list(&value);
            vec![
                make("animation", value.clone()),
                make("animation-name", animation.name),
                make("animation-duration", animation.duration),
                make("animation-timing-function", animation.timing_function),
                make("animation-delay", animation.delay),
            ]
        }
        "list-style" => {
            let list_style = parse_list_style(&value);
            vec![
                make("list-style", value.clone()),
                make("list-style-type", list_style.list_style_type),
            ]
        }
        "columns" => {
            let columns = parse_columns(&value);
            vec![
                make("columns", value.clone()),
                make("column-count", columns.count),
                make("column-width", columns.width),
            ]
        }
        "container" => {
            let parts = split_top_level(&value, "/");
            let name = parts
                .first()
                .map(|part| part.trim())
                .filter(|part| !part.is_empty())
                .unwrap_or("none");
            let container_type = parts
                .get(1)
                .map(|part| part.trim())
                .filter(|part| !part.is_empty())
                .unwrap_or("normal");
            vec![
                make("container", value.clone()),
                make("container-name", name.to_string()),
                make("container-type", container_type.to_string()),
            ]
        }
        "flex" => {
            // CSS Flexbox §7.1: `flex: none | [ <'flex-grow'> <'flex-shrink'>?
            // || <'flex-basis'> ]`. Numbers fill grow then shrink; a width
            // (length/%/auto/content/min-content/…) is the basis. The old code
            // blindly mapped parts[0]→grow, so a single non-numeric value like
            // `flex: 100%` produced the invalid `flex-grow: 100%` (then every
            // numeric grow parse failed and the item collapsed — Google's
            // search `<textarea>` rendered 1 px wide). When basis is omitted in
            // the shorthand it resets to 0% (NOT auto), per spec.
            let v = value.trim();
            let make4 = |grow: &str, shrink: &str, basis: &str| {
                vec![
                    make("flex", value.clone()),
                    make("flex-grow", grow.to_string()),
                    make("flex-shrink", shrink.to_string()),
                    make("flex-basis", basis.to_string()),
                ]
            };
            match v {
                "none" => return make4("0", "0", "auto"),
                "auto" => return make4("1", "1", "auto"),
                "initial" => return make4("0", "1", "auto"),
                _ => {}
            }
            let parts = split_whitespace_preserve_functions(&value);
            let mut nums: Vec<String> = Vec::new();
            let mut basis: Option<String> = None;
            for part in &parts {
                if is_numeric(part.as_str()) {
                    nums.push(part.clone());
                } else if basis.is_none() {
                    basis = Some(part.clone());
                }
            }
            let grow = nums.first().cloned().unwrap_or_else(|| "1".to_string());
            let shrink = nums.get(1).cloned().unwrap_or_else(|| "1".to_string());
            let basis = basis.unwrap_or_else(|| "0%".to_string());
            make4(&grow, &shrink, &basis)
        }
        "flex-flow" => {
            let parts = split_whitespace_preserve_functions(&value);
            vec![
                make("flex-flow", value.clone()),
                make(
                    "flex-direction",
                    parts.first().cloned().unwrap_or_else(|| "row".to_string()),
                ),
                make(
                    "flex-wrap",
                    parts
                        .get(1)
                        .cloned()
                        .unwrap_or_else(|| "nowrap".to_string()),
                ),
            ]
        }
        "grid-template" | "grid" => {
            // Expand the `grid-template` (and the `grid` superset) shorthand
            // into the longhands the layout engine reads. Without this a
            // declaration like
            //   grid-template: <rows> / 12.25rem minmax(0, 1fr)
            // leaves `grid-template-columns` at its `none` initial value, so
            // the grid falls back to an even split and squeezes the content
            // column (the Wikipedia "sidebar only / content sliver" bug).
            let mut result = vec![make(&property, value.clone())];
            for longhand in expand_grid_template(&value) {
                result.push(make(longhand.0, longhand.1));
            }
            result
        }
        _ => vec![make(&property, value)],
    }
}

fn resolve_property_value(
    property: &str,
    value: &str,
    current_style: &ComputedStyle,
    parent_style: Option<&ComputedStyle>,
    depth: usize,
) -> String {
    if depth > 8 {
        return value.to_string();
    }

    match value.trim() {
        "inherit" => parent_style
            .and_then(|parent| parent.get(property))
            .unwrap_or_else(|| initial_value(property))
            .to_string(),
        "initial" => initial_value(property).to_string(),
        "unset" => {
            if is_inherited_property(property) {
                parent_style
                    .and_then(|parent| parent.get(property))
                    .unwrap_or_else(|| initial_value(property))
                    .to_string()
            } else {
                initial_value(property).to_string()
            }
        }
        raw => resolve_variables(raw, current_style, parent_style, depth),
    }
}

fn resolve_variables(
    value: &str,
    current_style: &ComputedStyle,
    parent_style: Option<&ComputedStyle>,
    depth: usize,
) -> String {
    // Fast path: the vast majority of declared values contain no
    // `var()` (and after eager custom-property resolution, even the
    // values we substitute in are var-free). Skipping the scan/replace
    // loop here is what keeps style resolution linear on pages that
    // declare hundreds of `:root` custom properties — every standard
    // property would otherwise re-enter the loop per (element ×
    // property).
    if depth > 8 || !value.contains("var(") {
        return value.to_string();
    }

    let mut output = value.to_string();

    while let Some(start) = output.find("var(") {
        let Some(end) = find_matching_delimiter(&output, start + 3, '(', ')') else {
            break;
        };
        let inner = output[start + 4..end].trim();
        let parts = split_top_level(inner, ",");
        let name = parts.first().map(|part| part.trim()).unwrap_or_default();
        let fallback = parts.get(1).map(|part| part.trim()).unwrap_or("");

        let replacement = current_style
            .get(name)
            .or_else(|| parent_style.and_then(|parent| parent.get(name)))
            .map(|resolved| resolve_variables(resolved, current_style, parent_style, depth + 1))
            .unwrap_or_else(|| {
                if fallback.is_empty() {
                    String::new()
                } else {
                    resolve_variables(fallback, current_style, parent_style, depth + 1)
                }
            });

        output.replace_range(start..=end, &replacement);
    }

    output
}

fn normalize_computed_values(
    style: &mut ComputedStyle,
    parent_style: Option<&ComputedStyle>,
    options: StyleParseOptions,
) {
    let parent_font_size =
        parse_absolute_px(parent_style.and_then(|style| style.get("font-size"))).unwrap_or(16.0);
    let root_font_size = options.root_font_size.max(1.0);
    let font_size = normalize_font_size_value(
        style.get("font-size").unwrap_or("16px"),
        parent_font_size,
        root_font_size,
        options,
    );
    style.set("font-size", font_size.clone());
    let font_size = parse_absolute_px(Some(font_size.as_str())).unwrap_or(16.0);

    // Only a fixed handful of properties need post-cascade normalization
    // (length resolution, line-height, opacity). Touch exactly those: the
    // old pass collected every property name into a `Vec<String>` and
    // re-`set` each one — ~150 wasted allocations + slot writes per element,
    // since the overwhelming majority were re-set to their own value.
    for property in known_properties() {
        let property = *property;
        let needs_normalization =
            property == "opacity" || (is_length_property(property) && property != "font-size");
        if !needs_normalization {
            continue;
        }
        let Some(raw_value) = style.get(property) else {
            continue;
        };
        let normalized = if property == "line-height" {
            normalize_line_height_value(
                raw_value,
                font_size,
                parent_font_size,
                root_font_size,
                options,
            )
        } else if property == "opacity" {
            normalize_number(raw_value, 0.0, 1.0, "1")
        } else {
            normalize_length_value(
                raw_value,
                font_size,
                parent_font_size,
                root_font_size,
                property,
                options,
                true,
            )
        };
        // `raw_value`'s borrow of `style` ends at this comparison (NLL), so
        // the subsequent `set` is free to mutate. Skip the write entirely
        // when normalization was a no-op (the common case: "8px" → "8px").
        if normalized != raw_value {
            style.set(property, normalized);
        }
    }

    let outline = format!(
        "{} {} {}",
        style.get("outline-color").unwrap_or("rgb(0, 0, 0)"),
        style.get("outline-style").unwrap_or("none"),
        style.get("outline-width").unwrap_or("0px")
    );
    style.set("outline".to_string(), outline);
}

fn normalize_font_size_value(
    value: &str,
    parent_font_size: f32,
    root_font_size: f32,
    options: StyleParseOptions,
) -> String {
    let text = value.trim().to_ascii_lowercase();
    let keyword = match text.as_str() {
        "xx-small" => Some(parent_font_size * 0.6),
        "x-small" => Some(parent_font_size * 0.75),
        "small" => Some(parent_font_size * 0.89),
        "medium" => Some(parent_font_size),
        "large" => Some(parent_font_size * 1.125),
        "x-large" => Some(parent_font_size * 1.5),
        "xx-large" => Some(parent_font_size * 2.0),
        "smaller" => Some(parent_font_size * 0.83),
        "larger" => Some(parent_font_size * 1.2),
        _ => None,
    };
    if let Some(value) = keyword {
        return to_px(value);
    }
    normalize_length_value(
        value,
        parent_font_size,
        parent_font_size,
        root_font_size,
        "font-size",
        options,
        false,
    )
}

fn normalize_line_height_value(
    value: &str,
    font_size: f32,
    parent_font_size: f32,
    root_font_size: f32,
    options: StyleParseOptions,
) -> String {
    let text = value.trim().to_ascii_lowercase();
    if text.is_empty() || text == "normal" {
        return "normal".to_string();
    }
    if let Ok(number) = text.parse::<f32>() {
        return to_px(number * font_size);
    }
    normalize_length_value(
        value,
        font_size,
        parent_font_size,
        root_font_size,
        "line-height",
        options,
        false,
    )
}

fn normalize_length_value(
    value: &str,
    font_size: f32,
    parent_font_size: f32,
    root_font_size: f32,
    property: &str,
    options: StyleParseOptions,
    allow_auto: bool,
) -> String {
    let text = replace_css_env_functions(value.trim(), options).to_ascii_lowercase();
    if text.is_empty() {
        return "0px".to_string();
    }
    if allow_auto && matches!(text.as_str(), "auto" | "none" | "normal") {
        return text;
    }
    if text == "0" {
        return "0px".to_string();
    }
    // Preserve containing-block-relative percentages for the layout
    // engine. The cascade cannot know the containing block, so resolving
    // `width:100%` (etc.) here would bake in the viewport width; layout
    // resolves it against the true container. `calc()` containing a `%`
    // is preserved for the same reason (layout's resolve_length handles
    // calc with a percentage base).
    if text.contains('%') && percentage_resolved_in_layout(property) {
        return text;
    }
    resolve_length_expression(
        &text,
        property,
        LengthResolutionContext {
            viewport_width: options.viewport_width.max(1.0),
            viewport_height: options.viewport_height.max(1.0),
            container_width: options
                .container_width
                .unwrap_or(options.viewport_width)
                .max(1.0),
            container_height: options
                .container_height
                .unwrap_or(options.viewport_height)
                .max(1.0),
            font_size,
            parent_font_size,
            root_font_size,
            percentage_base: None,
        },
    )
    .map(to_px)
    .unwrap_or_else(|| value.to_string())
}

fn replace_css_env_functions(value: &str, options: StyleParseOptions) -> String {
    let mut output = String::new();
    let mut remaining = value;
    while let Some(start) = remaining.find("env(") {
        output.push_str(&remaining[..start]);
        let after_start = &remaining[start + "env(".len()..];
        let Some(end) = find_matching_simple_paren(after_start) else {
            output.push_str(&remaining[start..]);
            return output;
        };
        let body = after_start[..end].trim();
        let (name, fallback) = body
            .split_once(',')
            .map(|(name, fallback)| (name.trim(), Some(fallback.trim())))
            .unwrap_or((body, None));
        if let Some(value) = css_environment_variable_value(name, options.safe_area_insets) {
            output.push_str(&value);
        } else if let Some(fallback) = fallback {
            output.push_str(fallback);
        } else {
            output.push_str("env(");
            output.push_str(body);
            output.push(')');
        }
        remaining = &after_start[end + 1..];
    }
    output.push_str(remaining);
    output
}

fn css_environment_variable_value(name: &str, safe_area: CssSafeAreaInsets) -> Option<String> {
    let value = match name {
        "safe-area-inset-top" => safe_area.top,
        "safe-area-inset-right" => safe_area.right,
        "safe-area-inset-bottom" => safe_area.bottom,
        "safe-area-inset-left" => safe_area.left,
        "safe-area-max-inset-top" => safe_area.top_max,
        "safe-area-max-inset-right" => safe_area.right_max,
        "safe-area-max-inset-bottom" => safe_area.bottom_max,
        "safe-area-max-inset-left" => safe_area.left_max,
        "keyboard-inset-top"
        | "keyboard-inset-right"
        | "keyboard-inset-bottom"
        | "keyboard-inset-left"
        | "keyboard-inset-width"
        | "keyboard-inset-height"
        | "titlebar-area-x"
        | "titlebar-area-y"
        | "titlebar-area-width"
        | "titlebar-area-height" => 0.0,
        _ => return None,
    };
    Some(to_px(value.max(0.0)))
}

fn find_matching_simple_paren(value: &str) -> Option<usize> {
    let mut depth = 0usize;
    for (index, character) in value.char_indices() {
        match character {
            '(' => depth += 1,
            ')' if depth == 0 => return Some(index),
            ')' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    None
}

fn normalize_number(value: &str, min: f32, max: f32, fallback: &str) -> String {
    value
        .trim()
        .parse::<f32>()
        .ok()
        .map(|value| value.clamp(min, max).to_string())
        .unwrap_or_else(|| fallback.to_string())
}

fn normalize_property_name(property: &str) -> String {
    if property.starts_with("--") {
        return property.trim().to_string();
    }

    let mut output = String::new();
    for character in property.trim().chars() {
        if character.is_ascii_uppercase() {
            output.push('-');
            output.push(character.to_ascii_lowercase());
        } else {
            output.push(character);
        }
    }
    output
        .replace("webkit-", "-webkit-")
        .replace("moz-", "-moz-")
        .replace("ms-", "-ms-")
        .to_ascii_lowercase()
}

fn known_properties() -> &'static [&'static str] {
    &[
        "display",
        "visibility",
        "opacity",
        "position",
        "top",
        "right",
        "bottom",
        "left",
        "z-index",
        "float",
        "clear",
        "overflow",
        "overflow-x",
        "overflow-y",
        "width",
        "height",
        "min-width",
        "min-height",
        "max-width",
        "max-height",
        "box-sizing",
        "margin",
        "margin-top",
        "margin-right",
        "margin-bottom",
        "margin-left",
        "padding",
        "padding-top",
        "padding-right",
        "padding-bottom",
        "padding-left",
        "border",
        "border-width",
        "border-style",
        "border-color",
        "border-top-width",
        "border-right-width",
        "border-bottom-width",
        "border-left-width",
        "border-top-style",
        "border-right-style",
        "border-bottom-style",
        "border-left-style",
        "border-top-color",
        "border-right-color",
        "border-bottom-color",
        "border-left-color",
        "border-radius",
        "border-top-left-radius",
        "border-top-right-radius",
        "border-bottom-right-radius",
        "border-bottom-left-radius",
        "font",
        "font-family",
        "font-size",
        "font-style",
        "font-weight",
        "font-variant",
        "line-height",
        "color",
        "background",
        "background-color",
        "background-image",
        "background-position",
        "background-repeat",
        "background-size",
        "text-align",
        "text-decoration",
        "text-decoration-line",
        "text-decoration-color",
        "text-shadow",
        "text-transform",
        "text-overflow",
        "text-indent",
        "white-space",
        "word-break",
        "word-spacing",
        "word-wrap",
        "overflow-wrap",
        "letter-spacing",
        "vertical-align",
        "list-style",
        "list-style-type",
        "list-style-position",
        "table-layout",
        "border-collapse",
        "border-spacing",
        "caption-side",
        "cursor",
        "pointer-events",
        "user-select",
        "outline",
        "outline-style",
        "outline-width",
        "outline-color",
        "transform",
        "transform-origin",
        "transition",
        "transition-property",
        "transition-duration",
        "transition-timing-function",
        "transition-delay",
        "animation",
        "animation-name",
        "animation-duration",
        "animation-timing-function",
        "animation-delay",
        "animation-iteration-count",
        "animation-direction",
        "animation-fill-mode",
        "animation-play-state",
        "filter",
        "backdrop-filter",
        "clip-path",
        "box-shadow",
        "content",
        "counter-reset",
        "counter-increment",
        "counter-set",
        "container",
        "container-name",
        "container-type",
        "object-fit",
        "object-position",
        "aspect-ratio",
        "writing-mode",
        "direction",
        "isolation",
        "will-change",
        "contain",
        "flex",
        "flex-grow",
        "flex-shrink",
        "flex-basis",
        "flex-direction",
        "flex-wrap",
        "justify-content",
        "align-items",
        "align-content",
        "align-self",
        "order",
        "gap",
        "row-gap",
        "column-gap",
        "grid-template-columns",
        "grid-template-rows",
        "grid-auto-flow",
        "grid-auto-columns",
        "grid-auto-rows",
        "grid-column",
        "grid-row",
        "columns",
        "column-count",
        "column-width",
        "appearance",
        "-webkit-appearance",
    ]
}

fn inherited_properties() -> &'static [&'static str] {
    &[
        "border-collapse",
        "border-spacing",
        "caption-side",
        "color",
        "cursor",
        "direction",
        "font-family",
        "font-size",
        "font-style",
        "font-variant",
        "font-weight",
        "letter-spacing",
        "line-height",
        "list-style-position",
        "list-style-type",
        "text-indent",
        "text-align",
        "text-decoration-color",
        "text-transform",
        "visibility",
        "white-space",
        "word-break",
        "word-spacing",
    ]
}

fn is_inherited_property(property: &str) -> bool {
    inherited_properties().contains(&property)
}

fn initial_value(property: &str) -> &'static str {
    match property {
        "display" => "inline",
        "visibility" => "visible",
        "opacity" => "1",
        "position" => "static",
        "top" | "right" | "bottom" | "left" => "auto",
        "z-index" => "auto",
        "float" | "clear" => "none",
        "overflow" | "overflow-x" | "overflow-y" => "visible",
        "width" | "height" => "auto",
        "min-width" | "min-height" => "0px",
        "max-width" | "max-height" => "none",
        "box-sizing" => "content-box",
        "margin" | "margin-top" | "margin-right" | "margin-bottom" | "margin-left" => "0px",
        "padding" | "padding-top" | "padding-right" | "padding-bottom" | "padding-left" => "0px",
        "border" => "0px none rgb(0, 0, 0)",
        "border-width"
        | "border-top-width"
        | "border-right-width"
        | "border-bottom-width"
        | "border-left-width" => "0px",
        "border-style"
        | "border-top-style"
        | "border-right-style"
        | "border-bottom-style"
        | "border-left-style" => "none",
        "border-color"
        | "border-top-color"
        | "border-right-color"
        | "border-bottom-color"
        | "border-left-color"
        | "color"
        | "text-decoration-color"
        | "outline-color" => "rgb(0, 0, 0)",
        "border-radius"
        | "border-top-left-radius"
        | "border-top-right-radius"
        | "border-bottom-right-radius"
        | "border-bottom-left-radius" => "0px",
        "font" => "",
        "font-family" => "Arial, sans-serif",
        "font-size" => "16px",
        "font-style" => "normal",
        "font-weight" => "400",
        "font-variant" => "normal",
        "line-height" => "normal",
        "background" | "background-color" => "rgba(0, 0, 0, 0)",
        "background-image" => "none",
        "background-position" => "0% 0%",
        "background-repeat" => "repeat",
        "background-size" => "auto",
        "text-align" => "start",
        "text-decoration" => "none solid rgb(0, 0, 0)",
        "text-decoration-line" => "none",
        "text-shadow" => "none",
        "text-transform" => "none",
        "text-overflow" => "clip",
        "text-indent" => "0px",
        "white-space" => "normal",
        "word-break" => "normal",
        "word-spacing" => "0px",
        "word-wrap" | "overflow-wrap" => "normal",
        "letter-spacing" => "normal",
        "vertical-align" => "baseline",
        "list-style" => "disc outside none",
        "list-style-type" => "disc",
        "list-style-position" => "outside",
        "table-layout" => "auto",
        "border-collapse" => "separate",
        "border-spacing" => "2px",
        "caption-side" => "top",
        "cursor" => "auto",
        "pointer-events" => "auto",
        "user-select" => "auto",
        "outline" => "rgb(0, 0, 0) none 0px",
        "outline-style" => "none",
        "outline-width" => "0px",
        "transform" => "none",
        "transform-origin" => "50% 50%",
        "transition" => "all 0s ease 0s",
        "transition-property" => "all",
        "transition-duration" => "0s",
        "transition-timing-function" => "ease",
        "transition-delay" => "0s",
        "animation" => "none 0s ease 0s 1 normal none running",
        "animation-name" => "none",
        "animation-duration" => "0s",
        "animation-timing-function" => "ease",
        "animation-delay" => "0s",
        "animation-iteration-count" => "1",
        "animation-direction" => "normal",
        "animation-fill-mode" => "none",
        "animation-play-state" => "running",
        "filter" | "backdrop-filter" | "clip-path" | "box-shadow" => "none",
        "content" => "normal",
        "counter-reset" | "counter-increment" | "counter-set" => "none",
        "container" => "none / normal",
        "container-name" => "none",
        "container-type" => "normal",
        "object-fit" => "fill",
        "object-position" => "50% 50%",
        "aspect-ratio" => "auto",
        "writing-mode" => "horizontal-tb",
        "direction" => "ltr",
        "isolation" => "auto",
        "will-change" => "auto",
        "contain" => "none",
        "flex" => "0 1 auto",
        "flex-grow" => "0",
        "flex-shrink" => "1",
        "flex-basis" => "auto",
        "flex-direction" => "row",
        "flex-wrap" => "nowrap",
        "justify-content" | "align-items" | "align-content" => "normal",
        "align-self" => "auto",
        "order" => "0",
        "gap" | "row-gap" | "column-gap" => "normal",
        "grid-template-columns" | "grid-template-rows" => "none",
        "grid-auto-flow" => "row",
        "grid-auto-columns" | "grid-auto-rows" | "grid-column" | "grid-row" => "auto",
        "columns" | "column-count" | "column-width" => "auto",
        "appearance" | "-webkit-appearance" => "none",
        _ => "",
    }
}

fn base_initial_style() -> ComputedStyle {
    // Every slot pre-filled with its initial value as a BORROWED static
    // string — cloning the shared template is a refcount bump with zero
    // string allocations, versus the old ~150 `BTreeMap` inserts (each a
    // key + value heap allocation) this ran for every element on the page.
    ComputedStyle {
        slots: initial_slots(),
        extra: std::sync::Arc::new(BTreeMap::new()),
        custom_properties: std::sync::Arc::new(BTreeMap::new()),
    }
}

fn default_style_for_tag(tag_name: &str) -> ComputedStyle {
    let mut style = base_initial_style();
    style.set(
        "display".to_string(),
        default_display_for_tag(tag_name).to_string(),
    );

    match tag_name {
        "body" => {
            for property in [
                "margin",
                "margin-top",
                "margin-right",
                "margin-bottom",
                "margin-left",
            ] {
                style.set(property.to_string(), "8px".to_string());
            }
        }
        "p" => {
            style.set("margin-top".to_string(), "16px".to_string());
            style.set("margin-bottom".to_string(), "16px".to_string());
        }
        "strong" | "b" => {
            style.set("font-weight".to_string(), "700".to_string());
        }
        "em" | "i" => {
            style.set("font-style".to_string(), "italic".to_string());
        }
        "a" => {
            style.set("color".to_string(), "rgb(0, 0, 238)".to_string());
            style.set(
                "text-decoration".to_string(),
                "underline solid rgb(0, 0, 238)".to_string(),
            );
            style.set("text-decoration-line".to_string(), "underline".to_string());
            style.set(
                "text-decoration-color".to_string(),
                "rgb(0, 0, 238)".to_string(),
            );
        }
        "ul" | "ol" => {
            style.set("margin-top".to_string(), "16px".to_string());
            style.set("margin-bottom".to_string(), "16px".to_string());
            style.set("padding-left".to_string(), "40px".to_string());
            style.set("padding".to_string(), "0px 0px 0px 40px".to_string());
            style.set(
                "list-style-type".to_string(),
                if tag_name == "ol" { "decimal" } else { "disc" }.to_string(),
            );
        }
        "table" => {
            style.set("display".to_string(), "table".to_string());
        }
        "caption" => {
            style.set("display".to_string(), "table-caption".to_string());
            style.set("text-align".to_string(), "center".to_string());
        }
        "tr" => {
            style.set("display".to_string(), "table-row".to_string());
        }
        "td" | "th" => {
            style.set("display".to_string(), "table-cell".to_string());
            style.set("vertical-align".to_string(), "inherit".to_string());
            if tag_name == "th" {
                style.set("font-weight".to_string(), "700".to_string());
                style.set("text-align".to_string(), "center".to_string());
            }
        }
        "button" | "input" | "select" => {
            style.set("display".to_string(), "inline-block".to_string());
            style.set("font-size".to_string(), "13.3333px".to_string());
            style.set("box-sizing".to_string(), "border-box".to_string());
            style.set(
                "border".to_string(),
                "2px inset rgb(118, 118, 118)".to_string(),
            );
            style.set("border-width".to_string(), "2px".to_string());
            style.set("border-style".to_string(), "inset".to_string());
            style.set("padding".to_string(), "1px 2px".to_string());
            style.set("padding-top".to_string(), "1px".to_string());
            style.set("padding-right".to_string(), "2px".to_string());
            style.set("padding-bottom".to_string(), "1px".to_string());
            style.set("padding-left".to_string(), "2px".to_string());
            style.set("background".to_string(), "rgb(255, 255, 255)".to_string());
            style.set(
                "background-color".to_string(),
                "rgb(255, 255, 255)".to_string(),
            );
        }
        "textarea" => {
            style.set("display".to_string(), "inline-block".to_string());
            style.set("box-sizing".to_string(), "border-box".to_string());
            style.set("padding".to_string(), "2px".to_string());
            style.set("padding-top".to_string(), "2px".to_string());
            style.set("padding-right".to_string(), "2px".to_string());
            style.set("padding-bottom".to_string(), "2px".to_string());
            style.set("padding-left".to_string(), "2px".to_string());
            style.set("background".to_string(), "rgb(255, 255, 255)".to_string());
            style.set(
                "background-color".to_string(),
                "rgb(255, 255, 255)".to_string(),
            );
            style.set("white-space".to_string(), "pre-wrap".to_string());
        }
        _ => {}
    }

    style
}

fn default_display_for_tag(tag_name: &str) -> &'static str {
    match tag_name {
        "html" | "body" | "div" | "section" | "article" | "main" | "header" | "footer" | "nav"
        | "aside" | "form" | "fieldset" | "legend" | "p" | "h1" | "h2" | "h3" | "h4" | "h5"
        | "h6" | "ul" | "ol" | "pre" | "blockquote" => "block",
        "table" => "table",
        "caption" => "table-caption",
        "thead" => "table-header-group",
        "tbody" => "table-row-group",
        "tfoot" => "table-footer-group",
        "tr" => "table-row",
        "td" | "th" => "table-cell",
        "li" => "list-item",
        "button" | "input" | "select" | "textarea" => "inline-block",
        _ => "inline",
    }
}

fn evaluate_media_query(query: &str, options: StyleParseOptions) -> bool {
    split_top_level(query, ",").into_iter().any(|raw| {
        let mut text = raw.trim().to_ascii_lowercase();
        if text.is_empty() || text == "all" {
            return true;
        }
        let negated = text.starts_with("not ");
        if negated {
            text = text["not ".len()..].trim().to_string();
        }
        text = text
            .strip_prefix("only ")
            .unwrap_or(&text)
            .trim()
            .to_string();

        let mut media_matches = true;
        for media in ["screen", "print", "all"] {
            if text == media || text.starts_with(&format!("{media} and")) {
                media_matches = match media {
                    "screen" => options.media_type == CssMediaType::Screen,
                    "print" => options.media_type == CssMediaType::Print,
                    _ => true,
                };
                text = text
                    .strip_prefix(media)
                    .unwrap_or(&text)
                    .trim_start()
                    .strip_prefix("and")
                    .unwrap_or(text.as_str())
                    .trim()
                    .to_string();
                break;
            }
        }
        if negated {
            media_matches = !media_matches;
        }
        if !media_matches {
            return false;
        }
        if text.is_empty() {
            return true;
        }

        let normalized = text
            .replace("only ", "")
            .replace("screen and", "")
            .replace("print and", "")
            .replace("all and", "");
        let conditions = normalized
            .split(" and ")
            .map(str::trim)
            .filter(|condition| !condition.is_empty())
            .collect::<Vec<_>>();

        if conditions.is_empty() {
            return true;
        }

        conditions.into_iter().all(|condition| {
            let condition = trim_outer_parens(condition);
            if condition == "orientation: landscape" {
                return options.viewport_width >= options.viewport_height;
            }
            if condition == "orientation: portrait" {
                return options.viewport_height > options.viewport_width;
            }

            if let Some(rest) = condition.strip_prefix("min-width:") {
                return parse_media_value(rest).is_none_or(|value| options.viewport_width >= value);
            }
            if let Some(rest) = condition.strip_prefix("max-width:") {
                return parse_media_value(rest).is_none_or(|value| options.viewport_width <= value);
            }
            if let Some(rest) = condition.strip_prefix("min-height:") {
                return parse_media_value(rest)
                    .is_none_or(|value| options.viewport_height >= value);
            }
            if let Some(rest) = condition.strip_prefix("max-height:") {
                return parse_media_value(rest)
                    .is_none_or(|value| options.viewport_height <= value);
            }

            true
        })
    })
}

fn evaluate_supports_condition(condition: &str) -> bool {
    let text = trim_outer_parens(condition).to_ascii_lowercase();
    !text.contains("selector(")
}

pub fn media_query_matches(query: &str, options: StyleParseOptions) -> bool {
    evaluate_media_query(query, options)
}

fn parse_import_prelude(prelude: &str) -> Option<PendingImport> {
    let text = prelude.trim();
    let (href, mut rest) = parse_import_href(text)?;

    let lowered = rest.to_ascii_lowercase();
    if lowered.starts_with("layer(") {
        let open = rest.find('(')?;
        let close = find_matching_delimiter(rest.as_str(), open, '(', ')')?;
        rest = rest[close + 1..].trim().to_string();
    } else if lowered.starts_with("layer") {
        rest = rest["layer".len()..].trim().to_string();
    }

    let mut supports = None;
    if rest.to_ascii_lowercase().starts_with("supports") {
        let open = rest.find('(')?;
        let close = find_matching_delimiter(rest.as_str(), open, '(', ')')?;
        supports = Some(rest[open..=close].trim().to_string());
        rest = rest[close + 1..].trim().to_string();
    }

    Some(PendingImport {
        href,
        media: rest,
        supports,
    })
}

fn parse_import_href(text: &str) -> Option<(String, String)> {
    let text = text.trim();
    let lowered = text.to_ascii_lowercase();
    if lowered.starts_with("url(") {
        let close = find_matching_delimiter(text, text.find('(')?, '(', ')')?;
        let inner = text[text.find('(')? + 1..close].trim();
        let href = inner.trim_matches(|character| matches!(character, '"' | '\''));
        return Some((href.to_string(), text[close + 1..].trim().to_string()));
    }

    let quote = text
        .chars()
        .next()
        .filter(|character| matches!(character, '"' | '\''))?;
    let end = text[1..].find(quote)? + 1;
    Some((text[1..end].to_string(), text[end + 1..].trim().to_string()))
}

fn expand_box_values(value: &str) -> [String; 4] {
    let values = split_whitespace_preserve_functions(value);
    match values.as_slice() {
        [] => [String::new(), String::new(), String::new(), String::new()],
        [one] => [one.clone(), one.clone(), one.clone(), one.clone()],
        [vertical, horizontal] => [
            vertical.clone(),
            horizontal.clone(),
            vertical.clone(),
            horizontal.clone(),
        ],
        [top, horizontal, bottom] => [
            top.clone(),
            horizontal.clone(),
            bottom.clone(),
            horizontal.clone(),
        ],
        [top, right, bottom, left, ..] => {
            [top.clone(), right.clone(), bottom.clone(), left.clone()]
        }
    }
}

struct ParsedBorder {
    width: String,
    style: String,
    color: String,
}

struct ParsedOutline {
    width: String,
    style: String,
    color: String,
}

struct ParsedListStyle {
    list_style_type: String,
}

struct ParsedColumns {
    count: String,
    width: String,
}

struct ParsedTransition {
    property: String,
    duration: String,
    timing_function: String,
    delay: String,
}

struct ParsedAnimation {
    name: String,
    duration: String,
    timing_function: String,
    delay: String,
}

fn parse_transition_list(value: &str) -> ParsedTransition {
    let transitions = split_top_level(value, ",");
    let parsed = transitions
        .iter()
        .map(|entry| parse_transition(entry))
        .collect::<Vec<_>>();
    ParsedTransition {
        property: join_non_empty(parsed.iter().map(|entry| entry.property.as_str()), "all"),
        duration: join_non_empty(parsed.iter().map(|entry| entry.duration.as_str()), "0s"),
        timing_function: join_non_empty(
            parsed.iter().map(|entry| entry.timing_function.as_str()),
            "ease",
        ),
        delay: join_non_empty(parsed.iter().map(|entry| entry.delay.as_str()), "0s"),
    }
}

fn parse_transition(value: &str) -> ParsedTransition {
    let mut property = "all".to_string();
    let mut duration = "0s".to_string();
    let mut timing_function = "ease".to_string();
    let mut delay = "0s".to_string();
    let mut saw_duration = false;

    for token in split_whitespace_preserve_functions(value) {
        if is_css_time(&token) {
            if saw_duration {
                delay = token;
            } else {
                duration = token;
                saw_duration = true;
            }
        } else if is_timing_function(&token) {
            timing_function = token;
        } else if token.eq_ignore_ascii_case("none") {
            property = "none".to_string();
        } else {
            property = token;
        }
    }

    ParsedTransition {
        property,
        duration,
        timing_function,
        delay,
    }
}

fn parse_animation_list(value: &str) -> ParsedAnimation {
    let animations = split_top_level(value, ",");
    let parsed = animations
        .iter()
        .map(|entry| parse_animation(entry))
        .collect::<Vec<_>>();
    ParsedAnimation {
        name: join_non_empty(parsed.iter().map(|entry| entry.name.as_str()), "none"),
        duration: join_non_empty(parsed.iter().map(|entry| entry.duration.as_str()), "0s"),
        timing_function: join_non_empty(
            parsed.iter().map(|entry| entry.timing_function.as_str()),
            "ease",
        ),
        delay: join_non_empty(parsed.iter().map(|entry| entry.delay.as_str()), "0s"),
    }
}

fn parse_animation(value: &str) -> ParsedAnimation {
    let mut name = "none".to_string();
    let mut duration = "0s".to_string();
    let mut timing_function = "ease".to_string();
    let mut delay = "0s".to_string();
    let mut saw_duration = false;

    for token in split_whitespace_preserve_functions(value) {
        if is_css_time(&token) {
            if saw_duration {
                delay = token;
            } else {
                duration = token;
                saw_duration = true;
            }
        } else if is_timing_function(&token) {
            timing_function = token;
        } else if !is_animation_control_keyword(&token) {
            name = token;
        }
    }

    ParsedAnimation {
        name,
        duration,
        timing_function,
        delay,
    }
}

fn join_non_empty<'a>(values: impl Iterator<Item = &'a str>, fallback: &str) -> String {
    let joined = values
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    if joined.is_empty() {
        fallback.to_string()
    } else {
        joined
    }
}

fn is_css_time(token: &str) -> bool {
    let lower = token.trim().to_ascii_lowercase();
    let number = lower.strip_suffix("ms").or_else(|| lower.strip_suffix('s'));
    number.is_some_and(|value| value.parse::<f32>().is_ok())
}

fn is_timing_function(token: &str) -> bool {
    let lower = token.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "ease" | "linear" | "ease-in" | "ease-out" | "ease-in-out" | "step-start" | "step-end"
    ) || lower.starts_with("cubic-bezier(")
        || lower.starts_with("steps(")
        || lower.starts_with("linear(")
}

fn is_animation_control_keyword(token: &str) -> bool {
    matches!(
        token.trim().to_ascii_lowercase().as_str(),
        "none"
            | "infinite"
            | "normal"
            | "reverse"
            | "alternate"
            | "alternate-reverse"
            | "forwards"
            | "backwards"
            | "both"
            | "running"
            | "paused"
    ) || token.parse::<f32>().is_ok()
}

fn parse_border(value: &str) -> ParsedBorder {
    let mut width = "0px".to_string();
    let mut style = "none".to_string();
    let mut color = "rgb(0, 0, 0)".to_string();

    for token in split_whitespace_preserve_functions(value) {
        if is_border_style(&token) {
            style = token;
        } else if looks_like_length(&token) {
            width = token;
        } else {
            color = token;
        }
    }

    ParsedBorder {
        width,
        style,
        color,
    }
}

fn parse_outline(value: &str) -> ParsedOutline {
    let mut width = "0px".to_string();
    let mut style = "none".to_string();
    let mut color = "rgb(0, 0, 0)".to_string();

    for token in split_whitespace_preserve_functions(value) {
        if is_border_style(&token) {
            style = token;
        } else if looks_like_length(&token) {
            width = token;
        } else {
            color = token;
        }
    }

    ParsedOutline {
        width,
        style,
        color,
    }
}

fn parse_list_style(value: &str) -> ParsedListStyle {
    let mut list_style_type = "disc".to_string();
    for token in split_whitespace_preserve_functions(value) {
        if !matches!(token.as_str(), "inside" | "outside" | "none") {
            list_style_type = token;
        }
    }
    ParsedListStyle { list_style_type }
}

fn parse_columns(value: &str) -> ParsedColumns {
    let mut count = "auto".to_string();
    let mut width = "auto".to_string();
    for token in split_whitespace_preserve_functions(value) {
        if token.parse::<u32>().is_ok() {
            count = token;
        } else if looks_like_length(&token) || token.starts_with("calc(") {
            width = token;
        }
    }
    ParsedColumns { count, width }
}

fn first_color_token(value: &str) -> Option<String> {
    split_whitespace_preserve_functions(value)
        .into_iter()
        .find(|token| looks_like_color(token))
}

fn looks_like_color(token: &str) -> bool {
    token.starts_with('#')
        || token.starts_with("rgb(")
        || token.starts_with("rgba(")
        || matches!(
            token,
            "red" | "green" | "blue" | "black" | "white" | "transparent" | "currentcolor"
        )
}

fn looks_like_length(token: &str) -> bool {
    token == "0"
        || token.ends_with("px")
        || token.ends_with("em")
        || token.ends_with("rem")
        || token.ends_with('%')
        || matches!(token, "thin" | "medium" | "thick")
}

fn is_border_style(token: &str) -> bool {
    matches!(
        token,
        "none" | "solid" | "dashed" | "dotted" | "double" | "inset" | "outset" | "groove"
    )
}

fn is_numeric(value: &str) -> bool {
    value.parse::<f32>().is_ok()
}

fn strip_important(value: &mut String) -> bool {
    let lowered = value.to_ascii_lowercase();
    if lowered.ends_with("!important") {
        let length = value.len() - "!important".len();
        *value = value[..length].trim_end().to_string();
        return true;
    }
    false
}

fn split_whitespace_preserve_functions(input: &str) -> Vec<String> {
    let chars = input.chars().collect::<Vec<_>>();
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut paren_depth = 0usize;
    let mut quote = None;

    for (index, character) in chars.iter().copied().enumerate() {
        let previous = index
            .checked_sub(1)
            .and_then(|position| chars.get(position))
            .copied();

        if let Some(quote_char) = quote {
            current.push(character);
            if character == quote_char && previous != Some('\\') {
                quote = None;
            }
            continue;
        }

        match character {
            '"' | '\'' => {
                quote = Some(character);
                current.push(character);
            }
            '(' => {
                paren_depth += 1;
                current.push(character);
            }
            ')' => {
                paren_depth = paren_depth.saturating_sub(1);
                current.push(character);
            }
            _ if character.is_whitespace() && paren_depth == 0 => {
                if !current.trim().is_empty() {
                    parts.push(current.trim().to_string());
                    current.clear();
                }
            }
            _ => current.push(character),
        }
    }

    if !current.trim().is_empty() {
        parts.push(current.trim().to_string());
    }

    parts
}

fn skip_whitespace(input: &str, start: usize) -> usize {
    let mut index = start;
    while index < input.len() && input.as_bytes()[index].is_ascii_whitespace() {
        index += 1;
    }
    index
}

fn read_identifier(input: &str, start: usize) -> usize {
    let mut index = start;
    while index < input.len() {
        let byte = input.as_bytes()[index];
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_') {
            index += 1;
        } else {
            break;
        }
    }
    index
}

fn find_matching_brace(input: &str, open_index: usize) -> Option<usize> {
    find_matching_delimiter(input, open_index, '{', '}')
}

fn find_matching_delimiter(
    input: &str,
    open_index: usize,
    open: char,
    close: char,
) -> Option<usize> {
    // Start at `open_index` — the previous `char_indices()` walk skipped
    // ahead from byte 0 on every call, making stylesheet parsing O(n²) in
    // source length × rule count (CNN's ~2 MB / 6k-rule bundle spent ~4 s
    // just finding braces).
    if open_index >= input.len() {
        return None;
    }
    let mut depth = 0usize;
    let mut quote = None;
    let mut escaped = false;

    for (relative, character) in input[open_index..].char_indices() {
        let index = open_index + relative;

        if let Some(quote_char) = quote {
            if escaped {
                escaped = false;
                continue;
            }
            if character == '\\' {
                escaped = true;
                continue;
            }
            if character == quote_char {
                quote = None;
            }
            continue;
        }

        match character {
            '"' | '\'' => quote = Some(character),
            _ if character == open => depth += 1,
            _ if character == close => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(index);
                }
            }
            _ => {}
        }
    }

    None
}

/// Expand a `grid-template` / `grid` shorthand into the
/// `grid-template-rows` / `grid-template-columns` / `grid-template-areas`
/// longhands the layout engine consumes.
///
/// Handles the two template forms:
///   1. `<rows> / <columns>`                    (no area strings)
///   2. `[name]? "row areas" <size>? ... / <columns>`  (with area strings)
///
/// Area strings (quoted) accumulate into `grid-template-areas`; the bare
/// track tokens on the rows side become `grid-template-rows`; the tokens
/// after the top-level `/` become `grid-template-columns`. We only emit a
/// longhand when we actually parsed a value so a separately-declared
/// longhand (e.g. a standalone `grid-template-areas`) is not clobbered with
/// `none`.
fn expand_grid_template(value: &str) -> Vec<(&'static str, String)> {
    let value = value.trim();
    if value.is_empty() {
        return Vec::new();
    }
    if value.eq_ignore_ascii_case("none") {
        return vec![
            ("grid-template-rows", "none".to_string()),
            ("grid-template-columns", "none".to_string()),
            ("grid-template-areas", "none".to_string()),
        ];
    }
    // The `grid` shorthand can lead with auto-flow forms (e.g.
    // `auto-flow 1fr / 100px`). Those configure implicit tracks we don't
    // model distinctly; fall back to treating the remainder as a template
    // and skip the keyword so the slash split still finds the columns.
    let normalized = value.trim();
    let sides = split_top_level(normalized, "/");
    let rows_side = sides.first().map(|side| side.trim()).unwrap_or("");
    let columns_side = sides.get(1).map(|side| side.trim());

    let mut areas: Vec<String> = Vec::new();
    let mut row_tracks: Vec<String> = Vec::new();
    for token in split_whitespace_preserve_functions(rows_side) {
        let trimmed = token.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('"') || trimmed.starts_with('\'') {
            areas.push(trimmed.to_string());
        } else if trimmed.starts_with('[') {
            // Line-name definitions don't affect track sizing here.
            continue;
        } else if !trimmed.eq_ignore_ascii_case("auto-flow")
            && !trimmed.eq_ignore_ascii_case("dense")
        {
            row_tracks.push(trimmed.to_string());
        }
    }

    let mut longhands = Vec::new();
    if !areas.is_empty() {
        longhands.push(("grid-template-areas", areas.join(" ")));
    }
    if !row_tracks.is_empty() {
        longhands.push(("grid-template-rows", row_tracks.join(" ")));
    }
    if let Some(columns) = columns_side.filter(|columns| !columns.is_empty()) {
        longhands.push(("grid-template-columns", columns.to_string()));
    }
    longhands
}

fn split_top_level(input: &str, delimiter: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut paren_depth = 0usize;
    let mut bracket_depth = 0usize;
    let mut quote = None;
    let mut index = 0usize;
    let mut start = 0usize;
    let mut escaped = false;

    while index < input.len() {
        let rest = &input[index..];
        let Some(character) = rest.chars().next() else {
            break;
        };
        let character_len = character.len_utf8();

        if let Some(quote_char) = quote {
            if escaped {
                escaped = false;
                index += character_len;
                continue;
            }
            if character == '\\' {
                escaped = true;
                index += character_len;
                continue;
            }
            if character == quote_char {
                quote = None;
            }
            index += character_len;
            continue;
        }

        match character {
            '"' | '\'' => {
                quote = Some(character);
                index += character_len;
                continue;
            }
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            '[' => bracket_depth += 1,
            ']' => bracket_depth = bracket_depth.saturating_sub(1),
            _ => {}
        }

        if paren_depth == 0 && bracket_depth == 0 && rest.starts_with(delimiter) {
            parts.push(input[start..index].to_string());
            index += delimiter.len();
            start = index;
            continue;
        }

        index += character_len;
    }

    parts.push(input[start..].to_string());
    parts
}

fn index_of_top_level(input: &str, needle: &str, start: usize) -> Option<usize> {
    let mut paren_depth = 0usize;
    let mut bracket_depth = 0usize;
    let mut quote = None;
    let mut index = start;
    let mut escaped = false;

    while index < input.len() {
        let rest = &input[index..];
        let Some(character) = rest.chars().next() else {
            break;
        };
        let character_len = character.len_utf8();

        if let Some(quote_char) = quote {
            if escaped {
                escaped = false;
                index += character_len;
                continue;
            }
            if character == '\\' {
                escaped = true;
                index += character_len;
                continue;
            }
            if character == quote_char {
                quote = None;
            }
            index += character_len;
            continue;
        }

        match character {
            '"' | '\'' => quote = Some(character),
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            '[' => bracket_depth += 1,
            ']' => bracket_depth = bracket_depth.saturating_sub(1),
            _ => {}
        }

        if paren_depth == 0 && bracket_depth == 0 && rest.starts_with(needle) {
            return Some(index);
        }

        index += character_len;
    }

    None
}

fn trim_outer_parens(value: &str) -> &str {
    let mut text = value.trim();
    while text.starts_with('(') && text.ends_with(')') {
        let Some(end) = find_matching_delimiter(text, 0, '(', ')') else {
            break;
        };
        if end != text.len() - 1 {
            break;
        }
        text = text[1..text.len() - 1].trim();
    }
    text
}

fn parse_media_value(value: &str) -> Option<f32> {
    let text = value.trim().to_ascii_lowercase();
    let mut number = String::new();
    for character in text.chars() {
        if character.is_ascii_digit() || matches!(character, '.' | '-') {
            number.push(character);
        } else if !number.is_empty() {
            break;
        }
    }
    let value = number.parse::<f32>().ok()?;
    if text.contains("em") || text.contains("rem") {
        return Some(value * 16.0);
    }
    Some(value)
}

pub fn strip_import_rules(css: &str) -> String {
    // Fast path: pages almost never use `@import` in fetched bundles. Avoid
    // rebuilding multi-megabyte strings (and breaking parse-cache keys via
    // trim) when there is nothing to strip.
    let has_import = css
        .as_bytes()
        .windows(7)
        .any(|window| window.eq_ignore_ascii_case(b"@import"));
    if !has_import {
        return css.to_string();
    }
    let mut output = String::with_capacity(css.len());
    let mut index = 0usize;
    while index < css.len() {
        let next = skip_whitespace(css, index);
        if css[next..].starts_with("@import") {
            if let Some(semicolon) = index_of_top_level(css, ";", next) {
                index = semicolon + 1;
                continue;
            }
        }
        let Some(character) = css[index..].chars().next() else {
            break;
        };
        output.push(character);
        index += character.len_utf8();
    }
    output.trim().to_string()
}

pub fn resolve_length_expression(
    input: &str,
    property: &str,
    environment: LengthResolutionContext,
) -> Option<f32> {
    let mut resolver = LengthExpressionResolver::new(input, property, environment);
    let value = resolver.parse_expression()?;
    resolver.skip_whitespace();
    (resolver.index >= resolver.input.len()).then_some(value)
}

struct LengthExpressionResolver<'a> {
    input: &'a str,
    property: &'a str,
    environment: LengthResolutionContext,
    index: usize,
}

impl<'a> LengthExpressionResolver<'a> {
    fn new(input: &'a str, property: &'a str, environment: LengthResolutionContext) -> Self {
        Self {
            input,
            property,
            environment,
            index: 0,
        }
    }

    fn parse_expression(&mut self) -> Option<f32> {
        let mut value = self.parse_term()?;
        loop {
            self.skip_whitespace();
            let Some(operator) = self.peek() else {
                break;
            };
            if !matches!(operator, '+' | '-') {
                break;
            }
            self.index += operator.len_utf8();
            let rhs = self.parse_term()?;
            value = if operator == '+' {
                value + rhs
            } else {
                value - rhs
            };
        }
        Some(value)
    }

    fn parse_term(&mut self) -> Option<f32> {
        let mut value = self.parse_factor()?;
        loop {
            self.skip_whitespace();
            let Some(operator) = self.peek() else {
                break;
            };
            if !matches!(operator, '*' | '/') {
                break;
            }
            self.index += operator.len_utf8();
            let rhs = self.parse_factor()?;
            value = if operator == '*' {
                value * rhs
            } else {
                value / rhs
            };
        }
        Some(value)
    }

    fn parse_factor(&mut self) -> Option<f32> {
        self.skip_whitespace();
        let character = self.peek()?;
        if matches!(character, '+' | '-') {
            self.index += character.len_utf8();
            let value = self.parse_factor()?;
            return Some(if character == '-' { -value } else { value });
        }
        if character == '(' {
            self.index += 1;
            let value = self.parse_expression()?;
            self.skip_whitespace();
            (self.peek()? == ')').then(|| {
                self.index += 1;
                value
            })
        } else if let Some(identifier) = self.read_identifier() {
            self.skip_whitespace();
            if self.peek()? != '(' {
                return None;
            }
            let open = self.index;
            self.index += 1;
            let close = find_matching_delimiter(self.input, open, '(', ')')?;
            let body = self.input[self.index..close].trim();
            self.index = close + 1;
            self.parse_function(&identifier, body)
        } else {
            self.parse_length_token()
        }
    }

    fn parse_function(&self, name: &str, body: &str) -> Option<f32> {
        if name == "calc" {
            return resolve_length_expression(body, self.property, self.environment);
        }
        let values = split_length_args(body)
            .into_iter()
            .map(|part| resolve_length_expression(&part, self.property, self.environment))
            .collect::<Option<Vec<_>>>()?;
        match name {
            "min" => values.into_iter().reduce(f32::min),
            "max" => values.into_iter().reduce(f32::max),
            "clamp" if values.len() == 3 => Some(values[1].clamp(values[0], values[2])),
            _ => None,
        }
    }

    fn parse_length_token(&mut self) -> Option<f32> {
        let start = self.index;
        while let Some(character) = self.peek() {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '%' | '-') {
                self.index += character.len_utf8();
            } else {
                break;
            }
        }
        resolve_single_length_token(
            self.input[start..self.index].trim(),
            self.property,
            self.environment,
        )
    }

    fn read_identifier(&mut self) -> Option<String> {
        let start = self.index;
        while let Some(character) = self.peek() {
            if character.is_ascii_alphabetic() || matches!(character, '-') {
                self.index += character.len_utf8();
            } else {
                break;
            }
        }
        (self.index > start).then(|| self.input[start..self.index].to_ascii_lowercase())
    }

    fn skip_whitespace(&mut self) {
        while self
            .peek()
            .is_some_and(|character| character.is_ascii_whitespace())
        {
            self.index += 1;
        }
    }

    fn peek(&self) -> Option<char> {
        self.input[self.index..].chars().next()
    }
}

fn resolve_single_length_token(
    token: &str,
    property: &str,
    environment: LengthResolutionContext,
) -> Option<f32> {
    if token.is_empty() {
        return None;
    }
    let lower = token.trim().to_ascii_lowercase();
    match lower.as_str() {
        "thin" => return Some(1.0),
        "medium" => return Some(3.0),
        "thick" => return Some(5.0),
        _ => {}
    }
    let split_at = lower
        .find(|character: char| !(character.is_ascii_digit() || matches!(character, '.' | '-')))
        .unwrap_or(lower.len());
    let number = lower[..split_at].parse::<f32>().ok()?;
    let unit = &lower[split_at..];
    let percentage_base = environment
        .percentage_base
        .unwrap_or_else(|| percentage_base_for_property(property, environment));
    match unit {
        "" | "px" => Some(number),
        "rem" => Some(number * environment.root_font_size),
        "em" => Some(number * environment.font_size),
        "pt" => Some(number * 96.0 / 72.0),
        "%" => Some(percentage_base * number / 100.0),
        "vw" => Some(environment.viewport_width * number / 100.0),
        "vh" => Some(environment.viewport_height * number / 100.0),
        "vmin" => {
            Some(environment.viewport_width.min(environment.viewport_height) * number / 100.0)
        }
        "vmax" => {
            Some(environment.viewport_width.max(environment.viewport_height) * number / 100.0)
        }
        _ => None,
    }
}

fn percentage_base_for_property(property: &str, environment: LengthResolutionContext) -> f32 {
    match property {
        "font-size" => environment.parent_font_size,
        "line-height" => environment.font_size,
        "height" | "min-height" | "max-height" | "top" | "bottom" | "row-gap" => {
            environment.container_height
        }
        _ => environment.container_width,
    }
}

fn split_length_args(input: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut start = 0usize;
    let mut depth = 0usize;
    for (index, character) in input.char_indices() {
        match character {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                parts.push(input[start..index].trim().to_string());
                start = index + 1;
            }
            _ => {}
        }
    }
    parts.push(input[start..].trim().to_string());
    parts.into_iter().filter(|part| !part.is_empty()).collect()
}

/// Properties whose `%` resolves against the *containing block* (not the
/// font or viewport) AND that the layout engine resolves itself via
/// `resolve_length` / `resolve_block_size`. The cascade has no containing
/// block, so it must NOT bake these percentages into px — doing so against
/// the viewport produces e.g. `width:100%` → `1280px` regardless of the
/// real parent, which is exactly what collapses/inflates real layouts.
/// Insets (`top`/`left`/…) and `gap` are intentionally excluded: the layout
/// engine reads those via `parse_px` (px-only), so preserving a `%` there
/// would silently drop the value. `flex-basis` IS included — the flex layout
/// resolves it via `resolve_length` (percentage-aware) against the flex
/// container, so baking `%` to viewport px at cascade time was wrong (it made
/// `flex: 100%` items size against the window, not their track — collapsing
/// Google's search `<textarea>` to ~1px inside its 688px row).
fn percentage_resolved_in_layout(property: &str) -> bool {
    matches!(
        property,
        "width"
            | "height"
            | "min-width"
            | "max-width"
            | "min-height"
            | "max-height"
            | "flex-basis"
            | "margin-top"
            | "margin-right"
            | "margin-bottom"
            | "margin-left"
            | "padding-top"
            | "padding-right"
            | "padding-bottom"
            | "padding-left"
            // Absolute/fixed insets resolve against the containing block
            // (nearest positioned ancestor's padding box), not the viewport.
            // Baking `left:20%` to viewport px at cascade time misplaced
            // slider thumbs / drop markers inside `position:relative`
            // tracks (dual-handle range, custom sliders).
            | "top"
            | "right"
            | "bottom"
            | "left"
    )
}

fn is_length_property(property: &str) -> bool {
    matches!(
        property,
        "border-radius"
            | "border-top-left-radius"
            | "border-top-right-radius"
            | "border-bottom-right-radius"
            | "border-bottom-left-radius"
            | "border-top-width"
            | "border-right-width"
            | "border-bottom-width"
            | "border-left-width"
            | "bottom"
            | "column-gap"
            | "column-width"
            | "flex-basis"
            | "font-size"
            | "gap"
            | "height"
            | "left"
            | "letter-spacing"
            | "line-height"
            | "margin-top"
            | "margin-right"
            | "margin-bottom"
            | "margin-left"
            | "max-height"
            | "max-width"
            | "min-height"
            | "min-width"
            | "outline-width"
            | "padding-top"
            | "padding-right"
            | "padding-bottom"
            | "padding-left"
            | "right"
            | "row-gap"
            | "text-indent"
            | "top"
            | "width"
            | "word-spacing"
    )
}

fn parse_absolute_px(value: Option<&str>) -> Option<f32> {
    let text = value?.trim().to_ascii_lowercase();
    let property = "width";
    resolve_length_expression(&text, property, LengthResolutionContext::default())
}

fn to_px(value: f32) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    if (rounded.fract()).abs() < f32::EPSILON {
        format!("{}px", rounded as i32)
    } else {
        let mut text = rounded.to_string();
        if text.contains('.') {
            while text.ends_with('0') {
                text.pop();
            }
            if text.ends_with('.') {
                text.pop();
            }
        }
        format!("{text}px")
    }
}

#[cfg(test)]
mod tests {
    use steer_dom::{DocumentArena, ShadowRootMode};

    use super::{
        build_author_rules_index, cache_parsed_stylesheet, clear_stylesheet_parse_cache,
        collect_author_rules, collect_pending_imports, compare_entry, parse_declarations,
        parse_inline_style, parse_stylesheet, resolve_computed_style_from_document,
        resolve_computed_style_with_cache, resolve_computed_style_with_index,
        resolve_length_expression, strip_import_rules, stylesheet_parse_cache, CascadeEntry,
        CascadeOrigin, CssMediaType, LengthResolutionContext, StyleParseCacheOptions,
        StyleParseOptions, StyleRule, Stylesheet, StylesheetCacheKey,
        STYLESHEET_PARSE_CACHE_MAX_ENTRY_BYTES,
    };

    // Synthesises a Wikipedia-scale document — a `:root` with hundreds of
    // chained custom properties plus thousands of nested elements that
    // reference them — and times full-document style resolution. Run with:
    //   cargo test -p steer-css --release -- --ignored --nocapture bench_var
    #[test]
    #[ignore]
    fn bench_var_heavy_full_document_resolution() {
        let env = |k: &str, d: usize| {
            std::env::var(k)
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(d)
        };
        let root_vars = env("BENCH_VARS", 400);
        let elements = env("BENCH_ELEMENTS", 8_000);
        let use_vars = env("BENCH_USE_VARS", 1) != 0;
        let extra_rules = env("BENCH_RULES", 0);

        let mut css = String::from(":root{");
        for i in 0..root_vars {
            // Chain every var onto the previous one so resolution must walk
            // a real dependency graph, not a flat lookup.
            if i == 0 {
                css.push_str("--c0:#3366cc;");
            } else {
                css.push_str(&format!("--c{i}:var(--c{});", i - 1));
            }
        }
        css.push_str("--gap:8px;--pad:4px;}");
        // Emulate a real skin's rule volume (Wikipedia Vector ships
        // thousands of class rules in one <style>). Each element also gets
        // a `k{i % extra_rules}` class so matching actually fires.
        for i in 0..extra_rules {
            css.push_str(&format!(
                ".k{i}{{padding-left:{}px;color:#{:06x};}}",
                i % 32,
                (i * 2654435) & 0xffffff
            ));
        }
        if use_vars {
            css.push_str(
                ".cell{color:var(--c399);background:var(--c200);\
                 padding:var(--pad);margin:var(--gap);border:1px solid var(--c100);}\
                 .row{display:flex;gap:var(--gap);}\
                 .box{width:calc(100% - var(--gap));font-size:14px;}",
            );
        } else {
            css.push_str(
                ".cell{color:#3366cc;background:#999;\
                 padding:4px;margin:8px;border:1px solid #ccc;}\
                 .row{display:flex;gap:8px;}\
                 .box{width:90%;font-size:14px;}",
            );
        }

        let mut body = String::new();
        for i in 0..elements {
            let extra_class = if extra_rules > 0 {
                format!(" k{}", i % extra_rules)
            } else {
                String::new()
            };
            body.push_str(&format!(
                "<div class=\"row\"><div class=\"cell box{extra_class}\" id=\"n{i}\">item {i}</div></div>"
            ));
        }

        let html = format!("<html><head><style>{css}</style></head><body>{body}</body></html>");
        let bytes = html.len();

        let t_parse = std::time::Instant::now();
        let document = DocumentArena::parse(&html).unwrap();
        let parse_ms = t_parse.elapsed().as_secs_f64() * 1000.0;

        let t_rules = std::time::Instant::now();
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let rules_ms = t_rules.elapsed().as_secs_f64() * 1000.0;

        let all = document.query_selector_all(document.document(), "*");
        // Mirror the layout path: build the author-rules index once and
        // resolve every element through it (`resolve_computed_style_with_index`).
        // Set BENCH_NO_INDEX=1 to measure the unindexed worst case instead.
        let no_index = env("BENCH_NO_INDEX", 0) != 0;
        let index = build_author_rules_index(&rules);
        let t_resolve = std::time::Instant::now();
        let mut cache = std::collections::HashMap::new();
        let mut nonempty = 0usize;
        for node in &all {
            let style = if no_index {
                resolve_computed_style_with_cache(&document, *node, &rules, &mut cache)
            } else {
                resolve_computed_style_with_index(
                    &document,
                    *node,
                    &rules,
                    &index,
                    &mut cache,
                    StyleParseOptions::default(),
                )
            };
            if style.get("color") == Some("#3366cc") {
                nonempty += 1;
            }
        }
        let resolve_ms = t_resolve.elapsed().as_secs_f64() * 1000.0;

        eprintln!(
            "[bench] html={}KB rules={} elements={} | parse={:.1}ms collect_rules={:.1}ms resolve_all={:.1}ms ({:.3}ms/el) resolved_color_ok={}",
            bytes / 1024,
            rules.len(),
            all.len(),
            parse_ms,
            rules_ms,
            resolve_ms,
            resolve_ms / all.len().max(1) as f64,
            nonempty,
        );
    }

    #[test]
    fn parses_inline_declarations() {
        let style = parse_inline_style("display: flex; gap: 8px; color: red;");
        assert_eq!(style.get("display"), Some("flex"));
        assert_eq!(style.get("gap"), Some("8px"));
        assert_eq!(style.get("color"), Some("red"));
    }

    #[test]
    fn parses_stylesheets_and_media_blocks() {
        let stylesheet = parse_stylesheet(
            "@media screen and (min-width: 600px) { .card { color: blue; } } .card { margin: 4px 8px; }",
            StyleParseOptions {
                viewport_width: 800.0,
                viewport_height: 600.0,
                ..StyleParseOptions::default()
            },
        );

        assert_eq!(stylesheet.rules.len(), 2);
        assert_eq!(stylesheet.rules[0].selectors, vec![".card"]);
        assert_eq!(stylesheet.rules[1].selectors, vec![".card"]);
    }

    #[test]
    fn filters_media_rules_when_viewport_does_not_match() {
        let stylesheet = parse_stylesheet(
            "@media screen and (min-width: 1200px) { .card { color: blue; } } .card { margin: 4px 8px; }",
            StyleParseOptions {
                viewport_width: 800.0,
                viewport_height: 600.0,
                ..StyleParseOptions::default()
            },
        );

        assert_eq!(stylesheet.rules.len(), 1);
        assert_eq!(stylesheet.rules[0].selectors, vec![".card"]);
    }

    #[test]
    fn print_media_rules_follow_the_selected_media_type() {
        let screen = parse_stylesheet(
            "@media print { .sheet { color: black; } } @media screen { .sheet { color: blue; } }",
            StyleParseOptions::default(),
        );
        assert_eq!(screen.rules.len(), 1);
        assert_eq!(screen.rules[0].declarations[0].value, "blue");

        let print = parse_stylesheet(
            "@media print { .sheet { color: black; } } @media screen { .sheet { color: blue; } }",
            StyleParseOptions {
                media_type: CssMediaType::Print,
                ..StyleParseOptions::default()
            },
        );
        assert_eq!(print.rules.len(), 1);
        assert_eq!(print.rules[0].declarations[0].value, "black");
    }

    #[test]
    fn parses_stylesheets_with_unicode_selectors_without_panicking() {
        let stylesheet = parse_stylesheet(
            ".hero::before { content: '·'; } #\u{200b} .card { color: black; }",
            StyleParseOptions::default(),
        );

        assert_eq!(stylesheet.rules.len(), 2);
    }

    #[test]
    fn resolves_cascade_specificity_and_inheritance() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  div { color: red; font-size: 20px; }
                  p { color: green; margin: 1px 2px; }
                  #target { color: blue; }
                </style>
              </head>
              <body>
                <div><p id="target">Hello</p></div>
              </body>
            </html>
            "#,
        )
        .unwrap();

        let target = document
            .query_selector(document.document(), "#target")
            .unwrap();
        let style =
            resolve_computed_style_from_document(&document, target, StyleParseOptions::default());

        assert_eq!(style.get("color"), Some("blue"));
        assert_eq!(style.get("font-size"), Some("20px"));
        assert_eq!(style.get("margin-top"), Some("1px"));
        assert_eq!(style.get("margin-right"), Some("2px"));
    }

    #[test]
    fn resolves_custom_properties_and_inline_overrides() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  :root { --accent: rgb(255, 0, 0); }
                  .card { color: var(--accent); padding: 4px 8px; }
                </style>
              </head>
              <body>
                <div class="card" style="color: green; --accent: blue;"></div>
              </body>
            </html>
            "#,
        )
        .unwrap();

        let card = document
            .query_selector(document.document(), ".card")
            .unwrap();
        let style =
            resolve_computed_style_from_document(&document, card, StyleParseOptions::default());

        assert_eq!(style.get("color"), Some("green"));
        assert_eq!(style.get("--accent"), Some("blue"));
        assert_eq!(style.get("padding-left"), Some("8px"));
        assert_eq!(style.get("padding-top"), Some("4px"));
    }

    #[test]
    fn resolves_calc_min_max_clamp_and_nested_lengths() {
        let env = LengthResolutionContext {
            viewport_width: 1280.0,
            viewport_height: 720.0,
            container_width: 800.0,
            container_height: 600.0,
            font_size: 16.0,
            parent_font_size: 16.0,
            root_font_size: 16.0,
            percentage_base: None,
        };

        assert_eq!(
            resolve_length_expression("calc(100% - 40px)", "width", env),
            Some(760.0)
        );
        assert_eq!(
            resolve_length_expression("min(300px, 50%)", "width", env),
            Some(300.0)
        );
        assert_eq!(
            resolve_length_expression("max(100px, 20%)", "width", env),
            Some(160.0)
        );
        assert_eq!(
            resolve_length_expression("clamp(100px, 50%, 600px)", "width", env),
            Some(400.0)
        );
        assert_eq!(
            resolve_length_expression("calc(calc(10px + 5%) - 2em)", "width", env),
            Some(18.0)
        );
    }

    #[test]
    fn normalizes_calc_border_radius_and_new_known_properties() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  .card {
                    width: calc(100% - 40px);
                    border-radius: 8px;
                    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
                    filter: blur(2px);
                    opacity: 0.5;
                    transition: height 120ms ease-out 20ms;
                    animation: dropdown 250ms ease-in 40ms;
                  }
                </style>
              </head>
              <body>
                <div class="card">Hello</div>
              </body>
            </html>
            "#,
        )
        .unwrap();

        let card = document
            .query_selector(document.document(), ".card")
            .unwrap();
        let style = resolve_computed_style_from_document(
            &document,
            card,
            StyleParseOptions {
                viewport_width: 800.0,
                viewport_height: 600.0,
                container_width: Some(800.0),
                container_height: Some(600.0),
                root_font_size: 16.0,
                media_type: CssMediaType::Screen,
                ..StyleParseOptions::default()
            },
        );

        // A `%`-bearing width (even inside calc) is preserved for the
        // layout engine rather than baked to px against the viewport: the
        // cascade has no containing block, so resolving it here would pin
        // every `width:calc(100% - 40px)` to the viewport width regardless
        // of the real parent. Layout resolves it against the true container.
        assert_eq!(style.get("width"), Some("calc(100% - 40px)"));
        assert_eq!(style.get("border-top-left-radius"), Some("8px"));
        assert_eq!(style.get("border-bottom-right-radius"), Some("8px"));
        assert_eq!(
            style.get("box-shadow"),
            Some("0 2px 8px rgba(0, 0, 0, 0.25)")
        );
        assert_eq!(style.get("filter"), Some("blur(2px)"));
        assert_eq!(style.get("opacity"), Some("0.5"));
        assert_eq!(style.get("transition-property"), Some("height"));
        assert_eq!(style.get("transition-duration"), Some("120ms"));
        assert_eq!(style.get("transition-timing-function"), Some("ease-out"));
        assert_eq!(style.get("transition-delay"), Some("20ms"));
        assert_eq!(style.get("animation-name"), Some("dropdown"));
        assert_eq!(style.get("animation-duration"), Some("250ms"));
        assert_eq!(style.get("animation-timing-function"), Some("ease-in"));
        assert_eq!(style.get("animation-delay"), Some("40ms"));
    }

    #[test]
    fn expands_grid_template_shorthand_into_longhands() {
        // The `grid-template` shorthand must feed `grid-template-columns`
        // (and rows / areas) so the layout engine sizes tracks correctly.
        // This is the Wikipedia Vector page grid: a fixed sidebar plus a
        // flexible content column. Without expansion the content column
        // collapses to an even split and the article renders as a sliver.
        let document = DocumentArena::parse(
            r#"
            <html><head><style>
              .page {
                display: grid;
                grid-template-areas: 'columnStart pageContent';
                grid-template: min-content 1fr / 12.25rem minmax(0, 1fr);
              }
            </style></head><body><div class="page"></div></body></html>
            "#,
        )
        .unwrap();

        let page = document
            .query_selector(document.document(), ".page")
            .unwrap();
        let style = resolve_computed_style_from_document(
            &document,
            page,
            StyleParseOptions {
                viewport_width: 1280.0,
                viewport_height: 720.0,
                root_font_size: 16.0,
                media_type: CssMediaType::Screen,
                ..StyleParseOptions::default()
            },
        );

        assert_eq!(
            style.get("grid-template-columns"),
            Some("12.25rem minmax(0, 1fr)")
        );
        assert_eq!(style.get("grid-template-rows"), Some("min-content 1fr"));
        // A standalone `grid-template-areas` declaration is not clobbered by
        // the slash form of `grid-template` (which carries no area strings).
        assert_eq!(
            style.get("grid-template-areas"),
            Some("'columnStart pageContent'")
        );
    }

    #[test]
    fn records_pending_imports_and_strips_them_for_engine_inlining() {
        let stylesheet = parse_stylesheet(
            "@import url(\"/theme.css\") screen; .card { color: blue; }",
            StyleParseOptions::default(),
        );

        assert_eq!(stylesheet.pending_imports.len(), 1);
        assert_eq!(stylesheet.pending_imports[0].href, "/theme.css");
        assert_eq!(stylesheet.pending_imports[0].media, "screen");
        assert_eq!(
            strip_import_rules("@import url(\"/theme.css\") screen; .card { color: blue; }"),
            ".card { color: blue; }"
        );

        let imports = collect_pending_imports(
            "@import url(\"/theme.css\") screen; .card { color: blue; }",
            StyleParseOptions::default(),
        );
        assert_eq!(imports.len(), 1);
        assert_eq!(imports[0].href, "/theme.css");
        assert_eq!(imports[0].media, "screen");

        // No-import sheets must keep an identical source string so the
        // parse cache key stays stable across strip → collect.
        let plain = ".card { color: blue; }\n.hero { display: block; }";
        assert_eq!(strip_import_rules(plain), plain);
        assert!(collect_pending_imports(plain, StyleParseOptions::default()).is_empty());
    }

    #[test]
    fn parse_cache_returns_identical_rules_for_repeated_sources() {
        let css = ".a { color: red; } .b { display: none; }";
        let first = parse_stylesheet(css, StyleParseOptions::default());
        let second = parse_stylesheet(css, StyleParseOptions::default());
        assert_eq!(first, second);
        assert_eq!(first.rules.len(), 2);
    }

    #[test]
    fn parse_cache_does_not_retain_an_oversize_compiled_stylesheet() {
        clear_stylesheet_parse_cache();
        let stylesheet = Stylesheet {
            rules: vec![StyleRule {
                selectors: vec!["x".repeat(STYLESHEET_PARSE_CACHE_MAX_ENTRY_BYTES + 1)],
                parsed_selectors: Vec::new(),
                selector_specificities: Vec::new(),
                declarations: Vec::new(),
                source_order: 0,
                origin: CascadeOrigin::Author,
                style_sheet_id: None,
                style_sheet_rule_index: 0,
                container_queries: Vec::new(),
                scopes: Vec::new(),
                shadow_root: None,
                shadow_host: None,
            }],
            pending_imports: Vec::new(),
        };
        let key = StylesheetCacheKey {
            content_hash: 1,
            content_len: 1,
            options: StyleParseCacheOptions::from_options(StyleParseOptions::default()),
        };

        assert!(!cache_parsed_stylesheet(key, &stylesheet));
        assert!(
            stylesheet_parse_cache()
                .lock()
                .unwrap()
                .iter()
                .all(|entry| entry.key != key),
            "oversize sheets must still parse but must not be duplicated into the cache"
        );
    }

    #[test]
    fn author_rule_index_tracks_direct_and_nested_attribute_dependencies() {
        let stylesheet = parse_stylesheet(
            r#"
              .card[data-state=open] { color: red; }
              section:has([aria-busy=true]) .item { opacity: .5; }
              #label::before {
                content: "literal attr(not-a-dependency)" ATTR(data-label string, "fallback");
                --marker: attr(data-marker);
              }
              @scope ([data-scope]) to ([data-scope-limit]) {
                .scoped { color: blue; }
              }
            "#,
            StyleParseOptions::default(),
        );
        let index = build_author_rules_index(&stylesheet.rules);

        assert!(index.depends_on_attribute("data-state"));
        assert!(index.depends_on_attribute("ARIA-BUSY"));
        assert!(index.depends_on_attribute("data-label"));
        assert!(index.depends_on_attribute("DATA-MARKER"));
        assert!(index.depends_on_attribute("data-scope"));
        assert!(index.depends_on_attribute("DATA-SCOPE-LIMIT"));
        assert!(!index.depends_on_attribute("not-a-dependency"));
        assert!(!index.depends_on_attribute("tabindex"));
    }

    #[test]
    fn deep_selector_dependency_guard_falls_back_to_all_attributes() {
        let selector = format!(".item{}[data-deep]{}", ":not(".repeat(17), ")".repeat(17));
        let stylesheet = parse_stylesheet(
            &format!("{selector} {{ color: red; }}"),
            StyleParseOptions::default(),
        );
        let index = build_author_rules_index(&stylesheet.rules);

        assert!(index.depends_on_attribute("data-deep"));
        assert!(
            index.depends_on_attribute("otherwise-unrelated"),
            "bounded recursive analysis must invalidate conservatively"
        );
    }

    #[test]
    fn collects_author_rules_from_style_elements() {
        let document = DocumentArena::parse(
            "<style>.a { color: red; }</style><style>.b { color: blue; }</style>",
        )
        .unwrap();
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        assert_eq!(rules.len(), 2);
        assert_eq!(rules[0].selectors, vec![".a"]);
        assert_eq!(rules[1].selectors, vec![".b"]);
    }

    #[test]
    fn scopes_shadow_styles_to_host_internals_and_slotted_nodes() {
        let mut document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  #shadow-only { margin-left: 19px; }
                </style>
              </head>
              <body>
                <x-card id="host" class="primary">
                  <span id="projected" slot="label">Projected</span>
                </x-card>
                <div id="outside" class="global"></div>
              </body>
            </html>
            "#,
        )
        .unwrap();
        let host = document
            .query_selector(document.document(), "#host")
            .expect("host");
        let shadow_root = document
            .attach_shadow(host, ShadowRootMode::Open)
            .expect("shadow root");
        document
            .set_inner_html(
                shadow_root,
                r#"
                <style>
                  :host { display: block; width: 100px; font-size: 22px; }
                  :host(.primary) { background-color: rgb(4, 5, 6); }
                  #shadow-only { color: rgb(7, 8, 9); }
                  .global { color: rgb(1, 2, 3); }
                  ::slotted(#projected) { display: block; background-color: rgb(9, 8, 7); }
                </style>
                <span id="shadow-only" class="global">Inside</span>
                <slot name="label"></slot>
                "#,
            )
            .unwrap();

        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let host_style =
            resolve_computed_style_from_document(&document, host, StyleParseOptions::default());
        assert_eq!(host_style.get("display"), Some("block"));
        assert_eq!(host_style.get("width"), Some("100px"));
        assert_eq!(host_style.get("background-color"), Some("rgb(4, 5, 6)"));

        let shadow_only = document
            .query_selector(shadow_root, "#shadow-only")
            .expect("shadow node");
        let mut cache = std::collections::HashMap::new();
        let shadow_style = super::resolve_computed_style_with_cache_and_options(
            &document,
            shadow_only,
            &rules,
            &mut cache,
            StyleParseOptions::default(),
        );
        assert_eq!(shadow_style.get("color"), Some("rgb(7, 8, 9)"));
        assert_eq!(shadow_style.get("font-size"), Some("22px"));
        assert_eq!(shadow_style.get("margin-left"), Some("0px"));

        let projected = document
            .query_selector(document.document(), "#projected")
            .expect("projected node");
        let projected_style = super::resolve_computed_style_with_cache_and_options(
            &document,
            projected,
            &rules,
            &mut cache,
            StyleParseOptions::default(),
        );
        assert_eq!(projected_style.get("display"), Some("block"));
        assert_eq!(
            projected_style.get("background-color"),
            Some("rgb(9, 8, 7)")
        );

        let outside = document
            .query_selector(document.document(), "#outside")
            .expect("outside node");
        let outside_style = super::resolve_computed_style_with_cache_and_options(
            &document,
            outside,
            &rules,
            &mut cache,
            StyleParseOptions::default(),
        );
        assert_eq!(outside_style.get("color"), Some("rgb(0, 0, 0)"));
    }

    #[test]
    fn pseudo_element_rules_do_not_style_real_elements() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  #target::before { display: none; color: rgb(255, 0, 0); margin-left: 17px; }
                  #target { display: block; color: rgb(0, 128, 0); }
                </style>
              </head>
              <body><div id="target"></div></body>
            </html>
            "#,
        )
        .unwrap();
        let target = document
            .query_selector(document.document(), "#target")
            .expect("target");

        let style =
            resolve_computed_style_from_document(&document, target, StyleParseOptions::default());

        assert_eq!(style.get("display"), Some("block"));
        assert_eq!(style.get("color"), Some("rgb(0, 128, 0)"));
        assert_eq!(style.get("margin-left"), Some("0px"));

        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let pseudo = super::resolve_pseudo_computed_style_with_options(
            &document,
            target,
            "before",
            &rules,
            StyleParseOptions::default(),
        )
        .expect("pseudo style");
        assert_eq!(pseudo.get("display"), Some("none"));
        assert_eq!(pseudo.get("color"), Some("rgb(255, 0, 0)"));
    }

    #[test]
    fn resolves_generated_content_text_for_pseudo_elements() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  #target::before { content: "Hello " attr(data-label); }
                  #target::after { content: "!"; }
                  #fallback::before { content: open-quote attr(data-label string, "guest") close-quote " ready"; }
                  #noop::before { content: "A" no-open-quote attr(data-missing, fallback) no-close-quote "B"; }
                </style>
              </head>
              <body>
                <div id="target" data-label="agent"></div>
                <div id="fallback"></div>
                <div id="noop"></div>
              </body>
            </html>
            "#,
        )
        .unwrap();
        let target = document
            .query_selector(document.document(), "#target")
            .expect("target");
        let fallback = document
            .query_selector(document.document(), "#fallback")
            .expect("fallback");
        let noop = document
            .query_selector(document.document(), "#noop")
            .expect("noop");
        let rules = collect_author_rules(&document, StyleParseOptions::default());

        assert_eq!(
            super::generated_content_for_pseudo(
                &document,
                target,
                "before",
                &rules,
                StyleParseOptions::default(),
            )
            .as_deref(),
            Some("Hello agent")
        );
        assert_eq!(
            super::generated_content_for_pseudo(
                &document,
                target,
                "after",
                &rules,
                StyleParseOptions::default(),
            )
            .as_deref(),
            Some("!")
        );
        assert_eq!(
            super::generated_content_for_pseudo(
                &document,
                fallback,
                "before",
                &rules,
                StyleParseOptions::default(),
            )
            .as_deref(),
            Some("\"guest\" ready")
        );
        assert_eq!(
            super::generated_content_for_pseudo(
                &document,
                noop,
                "before",
                &rules,
                StyleParseOptions::default(),
            )
            .as_deref(),
            Some("AfallbackB")
        );
    }

    #[test]
    fn resolves_marker_pseudo_style_and_marker_text() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  body { counter-reset: step 4; }
                  #target::marker { content: counter(list-item, upper-roman) ". " attr(data-step) ": "; color: rgb(9, 8, 7); }
                  #plain { list-style-type: upper-alpha; }
                  h2::before { counter-increment: step; content: "Step " counter(step) ": "; }
                </style>
              </head>
              <body>
                <ol start="3">
                  <li id="target" data-step="A">Custom</li>
                  <li id="plain">Plain</li>
                </ol>
                <h2 id="heading">Install</h2>
              </body>
            </html>
            "#,
        )
        .unwrap();
        let target = document
            .query_selector(document.document(), "#target")
            .expect("target");
        let plain = document
            .query_selector(document.document(), "#plain")
            .expect("plain");
        let heading = document
            .query_selector(document.document(), "#heading")
            .expect("heading");
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let target_style =
            resolve_computed_style_from_document(&document, target, StyleParseOptions::default());
        let marker = super::resolve_pseudo_computed_style_with_options(
            &document,
            target,
            "::marker",
            &rules,
            StyleParseOptions::default(),
        )
        .expect("marker style");

        assert_eq!(
            marker.get("content"),
            Some("counter(list-item, upper-roman) \". \" attr(data-step) \": \"")
        );
        assert_eq!(marker.get("color"), Some("rgb(9, 8, 7)"));
        assert_eq!(
            super::marker_text_for_element(
                &document,
                target,
                &target_style,
                &rules,
                StyleParseOptions::default(),
            )
            .as_deref(),
            Some("III. A: ")
        );

        let plain_style =
            resolve_computed_style_from_document(&document, plain, StyleParseOptions::default());
        assert_eq!(
            super::marker_text_for_element(
                &document,
                plain,
                &plain_style,
                &rules,
                StyleParseOptions::default(),
            )
            .as_deref(),
            Some("D. ")
        );
        assert_eq!(
            super::generated_content_for_pseudo(
                &document,
                heading,
                "before",
                &rules,
                StyleParseOptions::default(),
            )
            .as_deref(),
            Some("Step 5: ")
        );
    }

    #[test]
    fn resolves_nested_counters_and_previous_pseudo_increments() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  body { counter-reset: step; }
                  h2::before { counter-increment: step; content: counter(step) ". "; }
                  ol.outline { counter-reset: item; }
                  ol.outline li::before { counter-increment: item; content: counters(item, ".") " "; }
                  ol.outline ol { counter-reset: item; }
                </style>
              </head>
              <body>
                <h2 id="first">First</h2>
                <h2 id="second">Second</h2>
                <ol class="outline">
                  <li id="one">One
                    <ol>
                      <li id="one-one">One one</li>
                      <li id="one-two">One two</li>
                    </ol>
                  </li>
                  <li id="two">Two</li>
                </ol>
              </body>
            </html>
            "#,
        )
        .unwrap();
        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let node = |selector: &str| {
            document
                .query_selector(document.document(), selector)
                .unwrap_or_else(|| panic!("missing {selector}"))
        };

        for (selector, expected) in [
            ("#first", "1. "),
            ("#second", "2. "),
            ("#one", "1 "),
            ("#one-one", "1.1 "),
            ("#one-two", "1.2 "),
            ("#two", "2 "),
        ] {
            assert_eq!(
                super::generated_content_for_pseudo(
                    &document,
                    node(selector),
                    "before",
                    &rules,
                    StyleParseOptions::default(),
                )
                .as_deref(),
                Some(expected),
                "generated counter text for {selector}"
            );
        }
    }

    #[test]
    fn collects_adopted_stylesheets_for_document_and_shadow_roots() {
        let mut document = DocumentArena::parse(
            r#"
            <html>
              <body>
                <div id="target"></div>
                <x-panel id="host" class="ready"></x-panel>
              </body>
            </html>
            "#,
        )
        .unwrap();
        let host = document
            .query_selector(document.document(), "#host")
            .expect("host");
        let shadow_root = document
            .attach_shadow(host, ShadowRootMode::Open)
            .expect("shadow root");
        document
            .set_inner_html(shadow_root, r#"<span id="inside">Inside</span>"#)
            .unwrap();
        document
            .set_adopted_stylesheets(
                document.document(),
                vec!["#target { color: rgb(1, 2, 3); } #inside { margin-left: 99px; }".to_string()],
            )
            .unwrap();
        document
            .set_adopted_stylesheets(
                shadow_root,
                vec![
                    ":host(.ready) { display: block; } #inside { color: rgb(4, 5, 6); }"
                        .to_string(),
                ],
            )
            .unwrap();

        let rules = collect_author_rules(&document, StyleParseOptions::default());
        let mut cache = std::collections::HashMap::new();
        let target = document
            .query_selector(document.document(), "#target")
            .expect("target");
        let target_style = super::resolve_computed_style_with_cache_and_options(
            &document,
            target,
            &rules,
            &mut cache,
            StyleParseOptions::default(),
        );
        assert_eq!(target_style.get("color"), Some("rgb(1, 2, 3)"));

        let host_style = super::resolve_computed_style_with_cache_and_options(
            &document,
            host,
            &rules,
            &mut cache,
            StyleParseOptions::default(),
        );
        assert_eq!(host_style.get("display"), Some("block"));

        let inside = document
            .query_selector(shadow_root, "#inside")
            .expect("inside");
        let inside_style = super::resolve_computed_style_with_cache_and_options(
            &document,
            inside,
            &rules,
            &mut cache,
            StyleParseOptions::default(),
        );
        assert_eq!(inside_style.get("color"), Some("rgb(4, 5, 6)"));
        assert_eq!(inside_style.get("margin-left"), Some("0px"));
    }

    #[test]
    fn container_queries_match_qualifying_ancestor_containers() {
        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  .card { color: rgb(1, 1, 1); }
                  #wide { container: cards / inline-size; width: 700px; }
                  #small { container: cards / inline-size; width: 300px; }
                  #tall-wrap { container-type: size; height: 500px; }
                  @container cards (min-width: 600px) {
                    .card { color: rgb(2, 3, 4); }
                  }
                  @container (height > 400px) {
                    .tall { margin-left: 11px; }
                  }
                </style>
              </head>
              <body>
                <section id="wide"><div id="wide-card" class="card">Wide</div></section>
                <section id="small"><div id="small-card" class="card">Small</div></section>
                <section id="plain"><div id="plain-card" class="card">Plain</div></section>
                <section id="tall-wrap"><div id="tall-child" class="tall">Tall</div></section>
              </body>
            </html>
            "#,
        )
        .unwrap();
        let node = |selector: &str| {
            document
                .query_selector(document.document(), selector)
                .unwrap_or_else(|| panic!("missing {selector}"))
        };
        let style = |selector: &str| {
            resolve_computed_style_from_document(
                &document,
                node(selector),
                StyleParseOptions::default(),
            )
        };

        assert_eq!(style("#wide-card").get("color"), Some("rgb(2, 3, 4)"));
        assert_eq!(style("#small-card").get("color"), Some("rgb(1, 1, 1)"));
        assert_eq!(style("#plain-card").get("color"), Some("rgb(1, 1, 1)"));
        assert_eq!(style("#tall-child").get("margin-left"), Some("11px"));
    }

    #[test]
    fn scope_at_rules_constrain_rules_to_roots_and_limits() {
        let stylesheet = parse_stylesheet(
            "@scope (.article) to (.stop) { .title { padding-left: 13px; } }",
            StyleParseOptions::default(),
        );
        assert_eq!(stylesheet.rules.len(), 1);
        assert_eq!(
            stylesheet.rules[0].scopes[0].root_selector.as_deref(),
            Some(".article")
        );
        assert_eq!(
            stylesheet.rules[0].scopes[0].limit_selector.as_deref(),
            Some(".stop")
        );

        let document = DocumentArena::parse(
            r#"
            <html>
              <head>
                <style>
                  .title { color: rgb(1, 1, 1); }
                  @scope (.article) {
                    :scope { margin-left: 11px; }
                    .title { color: rgb(2, 3, 4); }
                  }
                  @scope (.article) to (.stop) {
                    .title { padding-left: 13px; }
                  }
                </style>
              </head>
              <body>
                <section id="article" class="article">
                  <h2 id="scoped" class="title">Scoped</h2>
                  <div class="stop"><h2 id="limited" class="title">Limited</h2></div>
                </section>
                <h2 id="outside" class="title">Outside</h2>
              </body>
            </html>
            "#,
        )
        .unwrap();
        let node = |selector: &str| {
            document
                .query_selector(document.document(), selector)
                .unwrap_or_else(|| panic!("missing {selector}"))
        };
        let style = |selector: &str| {
            resolve_computed_style_from_document(
                &document,
                node(selector),
                StyleParseOptions::default(),
            )
        };

        assert_eq!(style("#article").get("margin-left"), Some("11px"));
        assert_eq!(style("#scoped").get("color"), Some("rgb(2, 3, 4)"));
        assert_eq!(style("#scoped").get("padding-left"), Some("13px"));
        assert_eq!(style("#limited").get("color"), Some("rgb(2, 3, 4)"));
        assert_eq!(style("#limited").get("padding-left"), Some("0px"));
        assert_eq!(style("#outside").get("color"), Some("rgb(1, 1, 1)"));
    }

    #[test]
    fn parses_declarations_with_important_flag() {
        let declarations = parse_declarations("color: red !important; padding: 4px 8px;");
        assert_eq!(declarations.len(), 2);
        assert!(declarations[0].important);
        assert_eq!(declarations[1].value, "4px 8px");
    }

    #[test]
    fn compares_cascade_priority_across_origin_and_importance() {
        let author_normal = CascadeEntry {
            value: "red".to_string(),
            important: false,
            specificity: [9, 9, 9],
            source_order: 20,
            origin_weight: 1,
        };
        let author_important = CascadeEntry {
            value: "blue".to_string(),
            important: true,
            specificity: [0, 0, 1],
            source_order: 1,
            origin_weight: 1,
        };
        let ua_normal = CascadeEntry {
            value: "green".to_string(),
            important: false,
            specificity: [9, 9, 9],
            source_order: 30,
            origin_weight: 0,
        };
        let ua_important = CascadeEntry {
            value: "black".to_string(),
            important: true,
            specificity: [0, 0, 0],
            source_order: 0,
            origin_weight: 0,
        };

        assert!(compare_entry(&author_important, &author_normal) > 0);
        assert!(compare_entry(&author_normal, &ua_normal) > 0);
        assert!(compare_entry(&ua_important, &author_important) > 0);
    }
}
