//! Rendered-DOM → readable Markdown.
//!
//! The agent-facing `fetch`/`read` surface needs page *content*, not a
//! flattened `innerText` dump. Real `innerText` (what `observation.markdown`
//! used to be) has three problems for an LLM: it buries the article under
//! the site's nav/menu/footer chrome, it drops all structure (headings,
//! links, lists, code), and it concatenates adjacent blocks into jammed
//! tokens ("Watch LiveZelensky sacks…").
//!
//! This module walks the live DOM arena and emits Markdown that keeps the
//! structure an agent reasons over — headings, links, lists, fenced code,
//! blockquotes, tables — while dropping non-content chrome (script/style,
//! nav/footer/aside, hidden nodes). It prefers a `<main>`/`<article>`
//! content root when the page exposes one, so the first characters an
//! agent reads are the actual content, not the menu bar.
//!
//! Performance contract: the walk must stay linear in the number of nodes
//! it actually visits and allocation-free per node. Huge static documents
//! (the WHATWG HTML spec is ~721k DOM nodes) previously took ~20s here
//! because the walk allocated per node (`children()` vectors, lowercased
//! tag strings) and, worse, the nav-list / table paths issued
//! `query_selector_all` per `<li>`/`<tr>` — each of which clones the
//! document-wide tag index into a fresh BTreeSet. Everything below walks
//! sibling pointers directly and counts words in a streaming pass instead.
//! Output is also bounded: the serializer stops at [`MAX_MARKDOWN_BYTES`]
//! and appends a truncation marker.
//!
//! Recall contract: dropping chrome must never drop the page's *content*.
//! Word counts are CJK-aware (a space-less Japanese headline is many
//! words, not one), the semantic landmark leads the output but the rest
//! of `<body>` still renders after it (python.org keeps news/events in
//! sibling sections of its narrow landmark), author-declared
//! `<nav>`/`<aside>` regions keep their lists (docs sidebars/indexes),
//! and when nav-list pruning would leave the output near-empty the
//! document is re-rendered with the pruning disabled.

use steer_dom::{DocumentArena, NodeId, NodeKind};

/// Guard against pathological DOM depth so a deeply-nested page can't blow
/// the stack during the recursive walk.
const MAX_DEPTH: usize = 400;

/// Upper bound on the markdown produced for one document. Large enough
/// that real articles render in full and that spec-sized documents (the
/// WHATWG HTML spec is ~4.5 MB of text) keep the bulk of their content —
/// the old 512 KB cap dropped most of that spec. Still bounded so a
/// pathological dump can't dominate the observation payload or the
/// serializer's runtime. The walk stops descending once the budget is
/// reached, so cost is proportional to *emitted* content, not document
/// size.
const MAX_MARKDOWN_BYTES: usize = 2 * 1024 * 1024;

/// Marker appended when the serializer stopped at the byte budget.
const TRUNCATION_MARKER: &str =
    "[Content truncated: the page continues beyond this markdown size limit.]";

/// Iterate a node's children without materializing a `Vec` (the arena
/// stores sibling pointers; the old `children()` calls allocated one
/// vector per visited node).
fn child_ids<'a>(doc: &'a DocumentArena, node: NodeId) -> impl Iterator<Item = NodeId> + 'a {
    std::iter::successors(doc.node(node).first_child, move |current| {
        doc.node(*current).next_sibling
    })
}

/// Collapse all whitespace runs to a single space and trim — for turning a
/// node's raw `text_content` into a one-line label.
fn collapse_ws(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Convert the document's main content to Markdown. Output is capped at
/// [`MAX_MARKDOWN_BYTES`]; when the cap is hit the walk stops early and a
/// truncation marker is appended.
pub fn document_to_markdown(doc: &DocumentArena) -> String {
    let body = doc.body().unwrap_or_else(|| doc.document());
    let lead = content_lead(doc);
    let (mut result, mut truncated) = render_pass(doc, lead, body, true);
    // The nav-list heuristic prunes menu chrome at the margins of real
    // content. On pages whose content IS a wall of links (a docs index
    // like nodejs.org/en/docs), it instead swallows nearly everything.
    // When the first pass kept only a sliver of the page's readable
    // words, re-render keeping nav-like lists: recall beats tidiness.
    if !truncated {
        let emitted = str_word_count(&result);
        let probe_cap = emitted.saturating_mul(4).saturating_add(1);
        let body_words = subtree_visible_words(doc, body, Some(probe_cap));
        if emitted.saturating_mul(4) < body_words {
            (result, truncated) = render_pass(doc, lead, body, false);
        }
    }
    if truncated {
        if !result.is_empty() {
            result.push_str("\n\n");
        }
        result.push_str(TRUNCATION_MARKER);
    }
    result
}

/// One full serialization of the document. The landmark in `lead` (when
/// present) renders first so the primary content tops the output — then
/// the rest of `<body>` renders with the landmark subtree excluded, so
/// sibling content is never lost. Scoping output to the landmark alone
/// dropped real sections on pages whose landmark passes every quality
/// gate but still holds only part of the content: python.org keeps
/// "Latest News" / "Upcoming Events" / "Success Stories" in siblings of
/// its landmark, CNN/The Verge keep secondary feeds outside `<main>`.
/// `drop_nav_lists` controls whether [`is_navigation_list`] matches are
/// dropped or rendered.
fn render_pass(
    doc: &DocumentArena,
    lead: Option<NodeId>,
    body: NodeId,
    drop_nav_lists: bool,
) -> (String, bool) {
    let mut writer = Writer::with_budget(MAX_MARKDOWN_BYTES);
    writer.drop_nav_lists = drop_nav_lists;
    if let Some(lead) = lead {
        render(doc, lead, &mut writer, 0);
        writer.exclude = Some(lead);
    }
    render(doc, body, &mut writer, 0);
    let truncated = writer.truncated;
    (writer.finish(), truncated)
}

/// Pick the landmark whose subtree is the page's primary content and
/// should lead the output: the first trustworthy `<main>` / `<article>` /
/// `role=main`. `None` when the page exposes no usable landmark (the
/// output is then just the `<body>` walk).
fn content_lead(doc: &DocumentArena) -> Option<NodeId> {
    let document = doc.document();
    let candidates = [
        find_first_element(doc, document, |doc, node| {
            doc.tag_name(node) == Some("main")
        }),
        find_first_element(doc, document, |doc, node| {
            doc.tag_name(node) == Some("article")
        }),
        find_first_element(doc, document, |doc, node| {
            doc.get_attribute(node, "role") == Some("main")
        }),
    ];
    candidates.into_iter().flatten().find(|&candidate| {
        // Only trust the landmark if it actually holds prose; some
        // shells ship an empty `<main>` and render into it later.
        // Also reject "Loading…" placeholder mains that SPAs (Spotify,
        // Twitch) leave in place while the real UI lives in nav/aside —
        // preferring those stubs hid the hydrated app chrome from
        // markdown even after settle completed.
        subtree_has_min_words(doc, candidate, 25)
            && !subtree_looks_like_loading_shell(doc, candidate)
    })
}

fn subtree_looks_like_loading_shell(doc: &DocumentArena, node: NodeId) -> bool {
    let mut text = String::new();
    let mut collected = 0usize;
    subtree_collect_text(doc, node, &mut text, &mut collected, 64);
    let lower = text.to_ascii_lowercase();
    let trimmed = lower.trim();
    trimmed.is_empty()
        || trimmed == "loading"
        || trimmed == "loading..."
        || (trimmed.starts_with("loading")
            && trimmed.chars().filter(|c| c.is_alphanumeric()).count() < 24)
}

/// Collect up to `limit` NON-WHITESPACE characters of a subtree's visible
/// text (whitespace runs collapse to single spaces). Counting whitespace
/// toward the limit made pretty-printed pages — whose landmarks start
/// with dozens of indentation-only text nodes (github.com, aws.amazon.com)
/// — fill the probe window with blanks and get misclassified as empty
/// loading shells, discarding the real `<main>`.
fn subtree_collect_text(
    doc: &DocumentArena,
    node: NodeId,
    out: &mut String,
    collected: &mut usize,
    limit: usize,
) {
    for child in child_ids(doc, node) {
        if *collected >= limit {
            return;
        }
        match &doc.node(child).kind {
            NodeKind::Text(value) => {
                for ch in value.chars() {
                    if *collected >= limit {
                        return;
                    }
                    if ch.is_whitespace() {
                        if !out.is_empty() && !out.ends_with(' ') {
                            out.push(' ');
                        }
                    } else {
                        out.push(ch);
                        *collected += 1;
                    }
                }
            }
            NodeKind::Element { tag_name } => {
                if is_skipped_tag(tag_name) || is_hidden(doc, child) {
                    continue;
                }
                subtree_collect_text(doc, child, out, collected, limit);
            }
            _ => {}
        }
    }
}

/// First element in document order matching `predicate` — the manual
/// equivalent of `query_selector` for the three content-root probes,
/// without the selector machinery's per-call candidate-set allocation.
fn find_first_element(
    doc: &DocumentArena,
    root: NodeId,
    predicate: fn(&DocumentArena, NodeId) -> bool,
) -> Option<NodeId> {
    let mut stack: Vec<NodeId> = Vec::with_capacity(64);
    let mut child = doc.node(root).last_child;
    while let Some(current) = child {
        stack.push(current);
        child = doc.node(current).previous_sibling;
    }
    while let Some(node) = stack.pop() {
        if doc.node(node).is_element() && predicate(doc, node) {
            return Some(node);
        }
        let mut child = doc.node(node).last_child;
        while let Some(current) = child {
            stack.push(current);
            child = doc.node(current).previous_sibling;
        }
    }
    None
}

/// Whether `ch` belongs to a CJK script that does not separate words with
/// whitespace. Word counts treat each such codepoint as its own word:
/// a space-less Japanese headline is ~15 "words", not 1. The old
/// whitespace-only counting made every CJK headline list look like a
/// one-word-per-item menu and dropped e.g. Yahoo! Japan's entire news
/// feed as navigation.
fn is_cjk(ch: char) -> bool {
    matches!(
        u32::from(ch),
        0x1100..=0x11FF     // Hangul Jamo
        | 0x2E80..=0x2FDF   // CJK / Kangxi radicals
        | 0x3040..=0x30FF   // Hiragana + Katakana
        | 0x3130..=0x318F   // Hangul Compatibility Jamo
        | 0x31F0..=0x31FF   // Katakana Phonetic Extensions
        | 0x3400..=0x4DBF   // CJK Extension A
        | 0x4E00..=0x9FFF   // CJK Unified Ideographs
        | 0xA960..=0xA97F   // Hangul Jamo Extended-A
        | 0xAC00..=0xD7FF   // Hangul Syllables + Jamo Extended-B
        | 0xF900..=0xFAFF   // CJK Compatibility Ideographs
        | 0xFF66..=0xFF9F   // Halfwidth Katakana
        | 0x20000..=0x2FA1F // CJK Extensions B..F + Compatibility Supplement
    )
}

/// Streaming, script-aware word counter over one text run. Whitespace
/// separates words; every CJK codepoint counts as a word on its own.
/// Returns early once `stop_at` is reached.
fn count_text_words(text: &str, words: &mut usize, in_word: &mut bool, stop_at: Option<usize>) {
    for ch in text.chars() {
        if ch.is_whitespace() {
            *in_word = false;
        } else if is_cjk(ch) {
            *words += 1;
            *in_word = false;
        } else if !*in_word {
            *words += 1;
            *in_word = true;
        }
        if stop_at.is_some_and(|limit| *words >= limit) {
            return;
        }
    }
}

/// Word count of an already-rendered string (used to compare a pass's
/// output against the root's visible words).
fn str_word_count(text: &str) -> usize {
    let mut words = 0usize;
    let mut in_word = false;
    count_text_words(text, &mut words, &mut in_word, None);
    words
}

/// Streaming word-threshold check that replaces
/// `text_content(node).split_whitespace().count()`: counts word boundaries
/// over the subtree's text nodes and stops as soon as `min_words` is reached,
/// instead of allocating the entire subtree text (which is multiple megabytes
/// on spec-sized documents).
fn subtree_has_min_words(doc: &DocumentArena, node: NodeId, min_words: usize) -> bool {
    subtree_visible_words(doc, node, Some(min_words)) >= min_words
}

/// Words of *readable* text under `node`: skips script/style/etc and
/// hidden subtrees so a landmark stuffed with inline scripts or hidden
/// widgets doesn't masquerade as content, and counts CJK text by
/// codepoint. Stops early once `stop_at` is reached, so probes are
/// bounded on spec-sized documents.
fn subtree_visible_words(doc: &DocumentArena, node: NodeId, stop_at: Option<usize>) -> usize {
    let mut words = 0usize;
    let mut in_word = false;
    subtree_visible_words_walk(doc, node, &mut words, &mut in_word, stop_at);
    words
}

fn subtree_visible_words_walk(
    doc: &DocumentArena,
    node: NodeId,
    words: &mut usize,
    in_word: &mut bool,
    stop_at: Option<usize>,
) {
    for child in child_ids(doc, node) {
        if stop_at.is_some_and(|limit| *words >= limit) {
            return;
        }
        match &doc.node(child).kind {
            NodeKind::Text(value) => {
                count_text_words(value, words, in_word, stop_at);
            }
            NodeKind::Element { tag_name } => {
                if is_skipped_tag(tag_name) || is_hidden(doc, child) {
                    continue;
                }
                subtree_visible_words_walk(doc, child, words, in_word, stop_at);
            }
            _ => {}
        }
    }
}

/// Tags that never contribute readable content.
///
/// Note: `nav` / `aside` / `footer` / `button` are intentionally NOT
/// skipped. App shells (Spotify, YouTube, Twitch, X) render their
/// primary agent-visible UI inside those landmarks — skipping them
/// left browse/markdown as a near-empty "Loading" stub while the
/// hydrated DOM and `extraction.text` already held thousands of
/// characters. News/docs sites get denser markdown as a result; that
/// is preferable to silently dropping the only readable surface on
/// CSR apps.
fn is_skipped_tag(tag: &str) -> bool {
    matches!(
        tag,
        "script"
            | "style"
            | "noscript"
            | "template"
            | "head"
            | "svg"
            | "canvas"
            | "iframe"
            | "object"
            | "embed"
            | "audio"
            | "video"
            | "source"
            | "track"
            | "map"
            | "area"
            | "input"
            | "select"
            | "textarea"
            | "dialog"
            | "menu"
    )
}

/// ARIA landmark roles that mark pure widget chrome rather than
/// readable page content. Navigation / banner / complementary are
/// NOT treated as hidden: on SPA app shells those landmarks *are*
/// the content surface the agent needs (Spotify sidebar, YouTube
/// guide, Twitch top nav).
fn is_chrome_role(role: &str) -> bool {
    matches!(role.trim(), "menu" | "menubar")
}

fn is_hidden(doc: &DocumentArena, node: NodeId) -> bool {
    if doc.get_attribute(node, "hidden").is_some() {
        return true;
    }
    if doc
        .get_attribute(node, "aria-hidden")
        .is_some_and(|value| value.eq_ignore_ascii_case("true"))
    {
        return true;
    }
    if let Some(role) = doc.get_attribute(node, "role") {
        if is_chrome_role(role) {
            return true;
        }
    }
    // Cheap inline-style display:none / visibility:hidden check. Computed
    // style would be more precise but this catches the common explicit case
    // without a layout pass.
    if let Some(style) = doc.get_attribute(node, "style") {
        if style_hides(style) {
            return true;
        }
    }
    false
}

/// `display:none` / `visibility:hidden` detection over the raw inline style
/// string without allocating a compacted lowercase copy per node.
fn style_hides(style: &str) -> bool {
    style_contains_compact(style, "display:none")
        || style_contains_compact(style, "visibility:hidden")
}

/// Whether `style`, with all whitespace removed and ASCII-lowercased,
/// contains `needle` (which must already be compact lowercase).
fn style_contains_compact(style: &str, needle: &str) -> bool {
    let needle = needle.as_bytes();
    let mut matched = 0usize;
    for ch in style.chars() {
        if ch.is_whitespace() {
            continue;
        }
        let lower = ch.to_ascii_lowercase();
        let expected = needle[matched] as char;
        if lower == expected {
            matched += 1;
            if matched == needle.len() {
                return true;
            }
        } else {
            // Classic single-step fallback: restart the needle, but allow
            // the current char to begin a new match.
            matched = if lower == needle[0] as char { 1 } else { 0 };
            if matched == needle.len() {
                return true;
            }
        }
    }
    false
}

fn heading_level(tag: &str) -> Option<usize> {
    match tag {
        "h1" => Some(1),
        "h2" => Some(2),
        "h3" => Some(3),
        "h4" => Some(4),
        "h5" => Some(5),
        "h6" => Some(6),
        _ => None,
    }
}

fn is_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "address"
            | "article"
            | "blockquote"
            | "details"
            | "div"
            | "dd"
            | "dl"
            | "dt"
            | "fieldset"
            | "figcaption"
            | "figure"
            | "footer"
            | "form"
            | "header"
            | "hr"
            | "main"
            | "p"
            | "section"
            | "summary"
            | "table"
            | "ul"
            | "ol"
            | "li"
            | "pre"
    ) || heading_level(tag).is_some()
}

struct Writer {
    out: String,
    /// The inline text accumulated for the current paragraph, flushed as a
    /// block when a block boundary is crossed.
    para: String,
    /// Byte budget across `out` + `para`. Once exceeded the walk stops
    /// descending and `truncated` records that content was dropped.
    budget: usize,
    truncated: bool,
    /// Whether [`is_navigation_list`] matches are dropped. Disabled on the
    /// recovery pass when dropping them would leave the page near-empty.
    drop_nav_lists: bool,
    /// Subtree to skip during the walk: the landmark that already rendered
    /// as the lead, so the follow-up `<body>` pass doesn't emit it twice.
    exclude: Option<NodeId>,
}

impl Default for Writer {
    fn default() -> Self {
        Self::with_budget(MAX_MARKDOWN_BYTES)
    }
}

impl Writer {
    fn with_budget(budget: usize) -> Self {
        Self {
            out: String::new(),
            para: String::new(),
            budget,
            truncated: false,
            drop_nav_lists: true,
            exclude: None,
        }
    }

    /// Writer for a nested subtree (list item, table cell, quote):
    /// inherits this writer's rendering flags with an explicit budget so
    /// the nested content can't balloon past the document budget before
    /// it is folded back in.
    fn nested(&self, budget: usize) -> Self {
        let mut writer = Self::with_budget(budget);
        writer.drop_nav_lists = self.drop_nav_lists;
        writer.exclude = self.exclude;
        writer
    }

    /// Budget left for nested writers (list items, table cells, quotes),
    /// so a nested subtree can't balloon past the document budget before
    /// its content is folded back into this writer.
    fn remaining_budget(&self) -> usize {
        self.budget.saturating_sub(self.out.len() + self.para.len())
    }

    /// True once the output has reached the byte budget. Sets `truncated`
    /// because callers only consult this when there is more content they
    /// would otherwise emit.
    fn exhausted(&mut self) -> bool {
        if self.truncated {
            return true;
        }
        if self.out.len() + self.para.len() >= self.budget {
            self.truncated = true;
            return true;
        }
        false
    }

    fn absorb_truncation(&mut self, inner: &Writer) {
        self.truncated |= inner.truncated;
    }

    /// Append inline text with HTML whitespace collapsing so adjacent
    /// inline nodes don't jam together and runs of spaces/newlines become
    /// a single space.
    fn push_text(&mut self, text: &str) {
        if self.truncated {
            return;
        }
        let para_budget = self.budget.saturating_sub(self.out.len());
        let mut last_was_space = self.para.ends_with(' ') || self.para.is_empty();
        for ch in text.chars() {
            if self.para.len() >= para_budget {
                self.truncated = true;
                return;
            }
            if ch.is_whitespace() {
                if !last_was_space {
                    self.para.push(' ');
                    last_was_space = true;
                }
            } else {
                self.para.push(ch);
                last_was_space = false;
            }
        }
    }

    /// Append already-formatted inline markup (link/emphasis/code spans)
    /// verbatim, without whitespace collapsing.
    fn push_markup(&mut self, markup: &str) {
        if self.truncated {
            return;
        }
        self.para.push_str(markup);
    }

    /// Emit the current paragraph as its own block, separated by a blank
    /// line from whatever preceded it. Trims in place instead of
    /// allocating a `trim().to_string()` copy per paragraph.
    fn flush_paragraph(&mut self) {
        let end = self.para.trim_end().len();
        let start = self.para.len() - self.para.trim_start().len();
        if end > start {
            self.ensure_blank_line();
            self.out.push_str(&self.para[start..end]);
            self.out.push('\n');
        }
        self.para.clear();
    }

    /// Emit a pre-built block (heading, list item, code fence, …) that is
    /// not subject to paragraph accumulation. Flushes any pending inline
    /// text first.
    fn push_block(&mut self, block: &str) {
        self.flush_paragraph();
        let block = block.trim_matches('\n');
        if block.is_empty() {
            return;
        }
        self.ensure_blank_line();
        self.out.push_str(block);
        self.out.push('\n');
    }

    fn ensure_blank_line(&mut self) {
        if self.out.is_empty() {
            return;
        }
        if !self.out.ends_with('\n') {
            self.out.push('\n');
        }
        if !self.out.ends_with("\n\n") {
            self.out.push('\n');
        }
    }

    fn finish(mut self) -> String {
        self.flush_paragraph();
        // Collapse any run of 3+ newlines down to the paragraph break.
        let mut result = String::with_capacity(self.out.len());
        let mut newline_run = 0usize;
        for ch in self.out.chars() {
            if ch == '\n' {
                newline_run += 1;
                if newline_run <= 2 {
                    result.push(ch);
                }
            } else {
                newline_run = 0;
                result.push(ch);
            }
        }
        result.trim().to_string()
    }
}

/// Recursively collect raw text of a subtree preserving whitespace, used
/// for `<pre>` where indentation and newlines are significant. Skips
/// non-content descendants (e.g. a "Copy" `<button>` inside a code block).
/// Output is capped at `limit` bytes so a monster code block can't blow
/// past the document budget.
fn raw_text(doc: &DocumentArena, node: NodeId, out: &mut String, depth: usize, limit: usize) {
    if depth > MAX_DEPTH || out.len() >= limit {
        return;
    }
    match &doc.node(node).kind {
        NodeKind::Text(value) => out.push_str(value),
        NodeKind::Element { tag_name } => {
            if is_skipped_tag(tag_name) {
                return;
            }
            for child in child_ids(doc, node) {
                if out.len() >= limit {
                    return;
                }
                raw_text(doc, child, out, depth + 1, limit);
            }
        }
        _ => {}
    }
}

/// Collect the inline Markdown of a subtree into the writer's paragraph
/// buffer (text with links, emphasis, and inline code). Nested block
/// elements encountered inline are rendered as blocks via [`render`].
fn render_inline(doc: &DocumentArena, node: NodeId, writer: &mut Writer, depth: usize) {
    if depth > MAX_DEPTH || writer.exhausted() || writer.exclude == Some(node) {
        return;
    }
    match &doc.node(node).kind {
        NodeKind::Text(value) => writer.push_text(value),
        NodeKind::Element { tag_name } => {
            // Arena tags are stored lowercase (`create_element` lowers them
            // on entry), so no per-node lowercase allocation is needed.
            let tag = tag_name.as_str();
            if is_skipped_tag(tag) || is_hidden(doc, node) {
                return;
            }
            if is_block_tag(tag) {
                render(doc, node, writer, depth + 1);
                return;
            }
            match tag {
                "a" => {
                    let href = doc.get_attribute(node, "href").unwrap_or("").trim();
                    let linkable =
                        !(href.is_empty() || href.starts_with("javascript:") || href == "#");
                    let mut inner = writer.nested(writer.remaining_budget());
                    for child in child_ids(doc, node) {
                        render_inline(doc, child, &mut inner, depth + 1);
                    }
                    writer.absorb_truncation(&inner);
                    let inline_text = inner.para.trim();
                    if !inline_text.is_empty() {
                        // Ordinary inline link inside a line of prose.
                        if linkable {
                            writer.push_markup(&format!("[{inline_text}]({href})"));
                        } else {
                            writer.push_text(inline_text);
                        }
                    } else {
                        // The anchor wraps block content — the card/tile
                        // pattern where a whole headline (often an <h2>/<h3>
                        // or nested <div>s) lives inside one <a>. `inner.para`
                        // is empty because those children rendered as blocks,
                        // so relying on it dropped the entire card (BBC/news
                        // homepages rendered as empty section headers). Fall
                        // back to the anchor's full text and emit it as its
                        // own block so consecutive cards don't jam together.
                        let label = collapse_ws(&doc.text_content(node));
                        if label.is_empty() {
                            return;
                        }
                        if linkable {
                            writer.push_block(&format!("[{label}]({href})"));
                        } else {
                            writer.push_block(&label);
                        }
                    }
                }
                "strong" | "b" => emphasis(doc, node, writer, "**", depth),
                "em" | "i" => emphasis(doc, node, writer, "*", depth),
                "code" => {
                    let mut inner = String::new();
                    raw_text(
                        doc,
                        node,
                        &mut inner,
                        depth + 1,
                        writer.remaining_budget().max(64),
                    );
                    let inner = inner.trim();
                    if !inner.is_empty() {
                        writer.push_markup(&format!("`{inner}`"));
                    }
                }
                "br" => {
                    writer.push_markup("  \n");
                }
                "img" => {
                    let alt = doc.get_attribute(node, "alt").unwrap_or("").trim();
                    if !alt.is_empty() {
                        writer.push_text(&format!(" {alt} "));
                    }
                }
                _ => {
                    for child in child_ids(doc, node) {
                        if writer.exhausted() {
                            return;
                        }
                        render_inline(doc, child, writer, depth + 1);
                    }
                }
            }
        }
        _ => {}
    }
}

fn emphasis(doc: &DocumentArena, node: NodeId, writer: &mut Writer, marker: &str, depth: usize) {
    let mut inner = writer.nested(writer.remaining_budget());
    for child in child_ids(doc, node) {
        render_inline(doc, child, &mut inner, depth + 1);
    }
    writer.absorb_truncation(&inner);
    let text = inner.para.trim();
    if !text.is_empty() {
        writer.push_markup(&format!("{marker}{text}{marker}"));
    }
}

/// Render a node as block-level Markdown.
fn render(doc: &DocumentArena, node: NodeId, writer: &mut Writer, depth: usize) {
    if depth > MAX_DEPTH || writer.exhausted() || writer.exclude == Some(node) {
        return;
    }
    match &doc.node(node).kind {
        NodeKind::Text(value) => writer.push_text(value),
        NodeKind::Document | NodeKind::DocumentFragment => {
            for child in child_ids(doc, node) {
                if writer.exhausted() {
                    return;
                }
                render(doc, child, writer, depth + 1);
            }
        }
        NodeKind::Element { tag_name } => {
            let tag = tag_name.as_str();
            if is_skipped_tag(tag) || is_hidden(doc, node) {
                return;
            }
            if let Some(level) = heading_level(tag) {
                let mut inner = writer.nested(writer.remaining_budget());
                for child in child_ids(doc, node) {
                    render_inline(doc, child, &mut inner, depth + 1);
                }
                writer.absorb_truncation(&inner);
                // `finish()` folds in block children too: marketing heroes
                // wrap heading text in `<div>`s inside the `<h1>` (aws),
                // which render as blocks and were dropped when only the
                // inline paragraph buffer was consulted.
                let text = collapse_ws(&inner.finish());
                if !text.is_empty() {
                    writer.push_block(&format!("{} {text}", "#".repeat(level)));
                }
                return;
            }
            match tag {
                "p" | "div" | "section" | "article" | "main" | "header" | "figure"
                | "figcaption" | "address" | "details" | "summary" | "fieldset" | "form" => {
                    writer.flush_paragraph();
                    for child in child_ids(doc, node) {
                        if writer.exhausted() {
                            return;
                        }
                        render_inline(doc, child, writer, depth + 1);
                    }
                    writer.flush_paragraph();
                }
                "br" => writer.flush_paragraph(),
                "hr" => writer.push_block("---"),
                "pre" => {
                    let mut code = String::new();
                    let limit = writer.remaining_budget().max(64);
                    raw_text(doc, node, &mut code, depth + 1, limit);
                    if code.len() >= limit {
                        writer.truncated = true;
                    }
                    let code = code.trim_matches('\n');
                    if !code.trim().is_empty() {
                        writer.push_block(&format!("```\n{code}\n```"));
                    }
                }
                "blockquote" => {
                    let mut inner = writer.nested(writer.remaining_budget());
                    for child in child_ids(doc, node) {
                        render(doc, child, &mut inner, depth + 1);
                    }
                    writer.absorb_truncation(&inner);
                    let quoted = inner
                        .finish()
                        .lines()
                        .map(|line| format!("> {line}"))
                        .collect::<Vec<_>>()
                        .join("\n");
                    writer.push_block(&quoted);
                }
                "ul" | "ol" => render_list(doc, node, writer, tag, depth),
                "table" => render_table(doc, node, writer, depth),
                "li" | "dd" | "dt" | "dl" => {
                    // Bare list-ish nodes reached outside a list wrapper.
                    for child in child_ids(doc, node) {
                        if writer.exhausted() {
                            return;
                        }
                        render(doc, child, writer, depth + 1);
                    }
                }
                _ => {
                    // Generic inline-ish element: accumulate its content in
                    // the current paragraph.
                    render_inline(doc, node, writer, depth + 1);
                }
            }
        }
        _ => {}
    }
}

/// Word counts for one list item: total words in the subtree text and the
/// words that sit under `<a>` descendants. One streaming pass over the
/// subtree replaces the old `text_content(item)` + `query_selector_all(
/// item, "a")` + per-anchor `text_content` combination, which allocated
/// subtree strings per item and — far worse — cloned the document-wide
/// anchor index into a fresh candidate set for every single `<li>`.
/// Word-boundary state carries across node boundaries exactly like the
/// old concatenated `text_content` did; the per-anchor counter resets at
/// each anchor to match the old per-anchor `text_content` counts.
fn count_item_words(doc: &DocumentArena, item: NodeId) -> (usize, usize) {
    let mut total = 0usize;
    let mut anchor = 0usize;
    let mut total_in_word = false;
    let mut anchor_in_word = false;
    count_item_words_walk(
        doc,
        item,
        false,
        &mut total,
        &mut anchor,
        &mut total_in_word,
        &mut anchor_in_word,
    );
    (total, anchor)
}

#[allow(clippy::too_many_arguments)]
fn count_item_words_walk(
    doc: &DocumentArena,
    node: NodeId,
    in_anchor: bool,
    total: &mut usize,
    anchor: &mut usize,
    total_in_word: &mut bool,
    anchor_in_word: &mut bool,
) {
    for child in child_ids(doc, node) {
        match &doc.node(child).kind {
            NodeKind::Text(value) => {
                for ch in value.chars() {
                    if ch.is_whitespace() {
                        *total_in_word = false;
                        *anchor_in_word = false;
                    } else if is_cjk(ch) {
                        // Space-less scripts: each codepoint is a word so
                        // a Japanese headline doesn't count as one short
                        // menu label (see `is_cjk`).
                        *total += 1;
                        *total_in_word = false;
                        if in_anchor {
                            *anchor += 1;
                            *anchor_in_word = false;
                        }
                    } else {
                        if !*total_in_word {
                            *total += 1;
                            *total_in_word = true;
                        }
                        if in_anchor && !*anchor_in_word {
                            *anchor += 1;
                            *anchor_in_word = true;
                        }
                    }
                }
            }
            NodeKind::Element { tag_name } => {
                let entering_anchor = !in_anchor && tag_name == "a";
                if entering_anchor {
                    // Each anchor's words are counted from a fresh state,
                    // mirroring the old per-anchor `text_content` counts.
                    *anchor_in_word = false;
                }
                count_item_words_walk(
                    doc,
                    child,
                    in_anchor || entering_anchor,
                    total,
                    anchor,
                    total_in_word,
                    anchor_in_word,
                );
            }
            _ => {}
        }
    }
}

/// A `<ul>`/`<ol>` that is really site navigation — the item text is
/// almost entirely link anchors (menus, language switchers, footers, tag
/// clouds). Wikipedia's ~300-entry interlanguage list is the canonical
/// case. Dropping these keeps the article prose at the top of the output
/// instead of buried under a wall of links, without hardcoding site
/// structure. A real content list (few links, or links wrapped in
/// sentences) has low anchor-word density and survives.
fn is_navigation_list(doc: &DocumentArena, node: NodeId) -> bool {
    let mut items = 0usize;
    let mut link_like = 0usize;
    let mut label_words: Vec<usize> = Vec::new();
    for child in child_ids(doc, node) {
        if doc.node(child).tag_name() != Some("li") {
            continue;
        }
        items += 1;
        let (total_words, anchor_words) = count_item_words(doc, child);
        label_words.push(total_words);
        if total_words == 0 {
            link_like += 1;
            continue;
        }
        if anchor_words as f32 / total_words as f32 >= 0.8 {
            link_like += 1;
        }
    }
    // A handful of links is never the "wall of links" this filter exists
    // to prune (Wikipedia's ~300-entry language list); short link rows are
    // routinely real content — product-card groups on marketing pages
    // (aws.amazon.com) are 7–9 links with 2–3 word labels. Only lists of
    // 10+ items are candidates for dropping.
    if items < 10 {
        return false;
    }
    let link_ratio = link_like as f32 / items as f32;
    // Menus, language switchers, and tag clouds are lists of SHORT labels
    // (1–3 words: "Home", "Español", "Sports"). Headline/story lists are
    // also lists of links, but each label is a full sentence. Requiring a
    // short median label keeps the nav filter from eating news homepages
    // and result lists — the BBC/HN regression class.
    label_words.sort_unstable();
    let median = label_words.get(label_words.len() / 2).copied().unwrap_or(0);
    link_ratio >= 0.75 && median <= 3
}

/// Whether `node` sits inside a region the page author explicitly marked
/// as navigation-adjacent chrome (`<nav>`, `role=navigation`, `<aside>`).
/// Lists there are deliberate structure — a docs sidebar or index — and
/// the module already commits to rendering those landmarks (see
/// `is_skipped_tag`). Applying the statistical nav-list filter on top of
/// them gutted docs sites: tailwindcss/nextjs sidebars and the node.js
/// docs index are exactly lists of short links inside `<nav>`. The
/// heuristic is only meant to catch UNMARKED menus (Wikipedia's
/// interlanguage wall, footer link farms in plain `<div>`s).
fn in_declared_navigation(doc: &DocumentArena, node: NodeId) -> bool {
    let mut current = Some(node);
    while let Some(id) = current {
        if let NodeKind::Element { tag_name } = &doc.node(id).kind {
            if matches!(tag_name.as_str(), "nav" | "aside") {
                return true;
            }
            if doc
                .get_attribute(id, "role")
                .is_some_and(|role| role.trim().eq_ignore_ascii_case("navigation"))
            {
                return true;
            }
        }
        current = doc.node(id).parent;
    }
    false
}

fn render_list(
    doc: &DocumentArena,
    node: NodeId,
    writer: &mut Writer,
    list_tag: &str,
    depth: usize,
) {
    if writer.drop_nav_lists && !in_declared_navigation(doc, node) && is_navigation_list(doc, node)
    {
        return;
    }
    writer.flush_paragraph();
    let ordered = list_tag == "ol";
    let mut index = 1usize;
    for child in child_ids(doc, node) {
        if writer.exhausted() {
            return;
        }
        let NodeKind::Element { tag_name } = &doc.node(child).kind else {
            continue;
        };
        if is_hidden(doc, child) {
            continue;
        }
        if tag_name != "li" {
            // Card grids and pickers (aws.amazon.com's region list) wrap
            // their real items in `<div>`s directly under the `<ul>`;
            // rendering only `<li>` children silently dropped all of it.
            render(doc, child, writer, depth + 1);
            continue;
        }
        let mut inner = writer.nested(writer.remaining_budget());
        for grandchild in child_ids(doc, child) {
            render_inline(doc, grandchild, &mut inner, depth + 1);
        }
        writer.absorb_truncation(&inner);
        let text = inner.para.trim();
        let nested = inner.out.trim();
        let marker = if ordered {
            format!("{index}. ")
        } else {
            "- ".to_string()
        };
        if !text.is_empty() {
            writer.push_block(&format!("{marker}{text}"));
        }
        if !nested.is_empty() {
            let indented = nested
                .lines()
                .map(|line| format!("  {line}"))
                .collect::<Vec<_>>()
                .join("\n");
            writer.push_block(&indented);
        }
        index += 1;
    }
}

/// Pre-order collection of descendant elements matching one of `tags`,
/// replacing the `query_selector_all` calls that cloned the document-wide
/// tag index per table/row. Order matches selector results (document
/// order, root excluded).
fn collect_descendants_with_tags(
    doc: &DocumentArena,
    root: NodeId,
    tags: &[&str],
    out: &mut Vec<NodeId>,
    depth: usize,
) {
    if depth > MAX_DEPTH {
        return;
    }
    for child in child_ids(doc, root) {
        if let NodeKind::Element { tag_name } = &doc.node(child).kind {
            if tags.iter().any(|tag| tag_name == tag) {
                out.push(child);
            }
        }
        collect_descendants_with_tags(doc, child, tags, out, depth + 1);
    }
}

fn render_table(doc: &DocumentArena, node: NodeId, writer: &mut Writer, depth: usize) {
    writer.flush_paragraph();
    let mut rows = Vec::new();
    collect_descendants_with_tags(doc, node, &["tr"], &mut rows, 0);
    if rows.is_empty() {
        return;
    }
    let budget = writer.remaining_budget();
    let mut used = 0usize;
    let mut lines = Vec::new();
    let mut header_done = false;
    let mut cells = Vec::new();
    for row in rows {
        if used >= budget {
            writer.truncated = true;
            break;
        }
        cells.clear();
        collect_descendants_with_tags(doc, row, &["th", "td"], &mut cells, 0);
        if cells.is_empty() {
            continue;
        }
        let rendered: Vec<String> = cells
            .iter()
            .map(|cell| {
                let mut inner = writer.nested(budget.saturating_sub(used));
                for child in child_ids(doc, *cell) {
                    render_inline(doc, child, &mut inner, depth + 1);
                }
                writer.absorb_truncation(&inner);
                // Fold block children into the cell text as well: data
                // tables wrap cell content in `<div>`s (github's file
                // table), which rendered as blocks and vanished when only
                // the inline paragraph buffer was consulted.
                collapse_ws(&inner.finish()).replace('|', "\\|")
            })
            .collect();
        let line = format!("| {} |", rendered.join(" | "));
        used += line.len() + 1;
        lines.push(line);
        if !header_done {
            let divider: Vec<&str> = rendered.iter().map(|_| "---").collect();
            let divider_line = format!("| {} |", divider.join(" | "));
            used += divider_line.len() + 1;
            lines.push(divider_line);
            header_done = true;
        }
    }
    if !lines.is_empty() {
        writer.push_block(&lines.join("\n"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn markdown_for(html: &str) -> String {
        let doc = DocumentArena::parse(html).unwrap();
        document_to_markdown(&doc)
    }

    #[test]
    fn renders_headings_paragraphs_links_and_lists() {
        let markdown = markdown_for(
            r#"<html><body><main>
                <h1>Title</h1>
                <p>Intro with a <a href="/docs">docs link</a> and <strong>bold</strong> text.</p>
                <ul><li>First item with several words</li><li>Second item with several words</li></ul>
                <pre>let x = 1;</pre>
            </main></body></html>"#,
        );
        assert!(markdown.starts_with("# Title"), "markdown: {markdown}");
        assert!(
            markdown.contains("[docs link](/docs)"),
            "markdown: {markdown}"
        );
        assert!(markdown.contains("**bold**"), "markdown: {markdown}");
        assert!(
            markdown.contains("- First item with several words"),
            "markdown: {markdown}"
        );
        assert!(
            markdown.contains("```\nlet x = 1;\n```"),
            "markdown: {markdown}"
        );
        assert!(!markdown.contains(TRUNCATION_MARKER));
    }

    #[test]
    fn drops_navigation_lists_but_keeps_content_lists() {
        let nav_items: String = (0..12)
            .map(|i| format!("<li><a href=\"/{i}\">Item {i}</a></li>"))
            .collect();
        let markdown = markdown_for(&format!(
            r#"<html><body><main>
                <p>Article prose comes first here with plenty of words to count as content.</p>
                <ul>{nav_items}</ul>
                <ul><li>This content item is a full sentence with many words in it.</li>
                    <li>Another full sentence line that survives the nav filter easily.</li></ul>
            </main></body></html>"#
        ));
        assert!(
            !markdown.contains("[Item 3](/3)"),
            "nav list should be dropped: {markdown}"
        );
        assert!(
            markdown.contains("- This content item is a full sentence"),
            "content list should survive: {markdown}"
        );
    }

    #[test]
    fn renders_tables_with_header_divider() {
        let markdown = markdown_for(
            "<html><body><main><p>Some intro prose with more than twenty five words so the main landmark is trusted as the content root of this page for the test.</p><table><tr><th>Name</th><th>Value</th></tr><tr><td>A</td><td>1</td></tr></table></main></body></html>",
        );
        assert!(
            markdown.contains("| Name | Value |"),
            "markdown: {markdown}"
        );
        assert!(markdown.contains("| --- | --- |"), "markdown: {markdown}");
        assert!(markdown.contains("| A | 1 |"), "markdown: {markdown}");
    }

    #[test]
    fn caps_output_and_appends_truncation_marker() {
        let mut body = String::from("<html><body><main>");
        // ~2600 paragraphs x ~1 KB each = ~2.6 MB of prose, over the cap.
        let para = "word ".repeat(200);
        for _ in 0..2600 {
            body.push_str(&format!("<p>{para}</p>"));
        }
        body.push_str("</main></body></html>");
        let markdown = markdown_for(&body);
        assert!(
            markdown.len() <= MAX_MARKDOWN_BYTES + TRUNCATION_MARKER.len() + 16,
            "output should be capped, got {} bytes",
            markdown.len()
        );
        assert!(
            markdown.ends_with(TRUNCATION_MARKER),
            "marker expected at end"
        );
    }

    #[test]
    fn keeps_cjk_headline_lists() {
        // Eight space-less Japanese headlines, every item a bare link —
        // whitespace word counting saw median 1 word and dropped the whole
        // feed as navigation (the yahoo.co.jp failure).
        let items: String = [
            "米がイランへ大規模攻撃検討と報道",
            "陸自情報部隊が私的な情報も収集か",
            "露の最新鋭機スホイ57が墜落した",
            "首都圏で記録的な猛暑日が続く見込",
            "新型半導体の国内量産計画が前倒し",
            "プロ野球で移籍市場が過熱している",
            "円相場が乱高下し輸出企業に打撃も",
            "夏の花火大会が全国で再開へ向かう",
        ]
        .iter()
        .enumerate()
        .map(|(i, headline)| format!("<li><a href=\"/news/{i}\">{headline}</a></li>"))
        .collect();
        let markdown = markdown_for(&format!(
            "<html><body><main><h1>ニュース</h1><ul>{items}</ul></main></body></html>"
        ));
        assert!(
            markdown.contains("米がイランへ大規模攻撃検討と報道"),
            "CJK headline list must survive: {markdown}"
        );
    }

    #[test]
    fn keeps_lists_inside_declared_navigation() {
        let nav_items: String = (0..12)
            .map(|i| format!("<li><a href=\"/docs/{i}\">topic-{i}</a></li>"))
            .collect();
        let markdown = markdown_for(&format!(
            r#"<html><body><main>
                <p>Long article prose with easily enough words that the main landmark is
                   trusted as the content root and dominates the emitted output for sure.</p>
                <p>More prose so the recovery pass is not triggered by the sidebar link
                   volume on this synthetic docs page layout example text.</p>
                <nav><ul>{nav_items}</ul></nav>
            </main></body></html>"#
        ));
        assert!(
            markdown.contains("[topic-3](/docs/3)"),
            "author-declared nav keeps its lists (docs sidebars): {markdown}"
        );
    }

    #[test]
    fn keeps_dominant_link_list_when_page_is_mostly_links() {
        // A docs *index* page: one heading plus a wall of short links in a
        // plain <ul> (no <nav> ancestor). Dropping it as navigation left
        // 188 chars of a whole page (nodejs.org/en/docs); the recovery
        // pass must keep it.
        let items: String = (0..40)
            .map(|i| format!("<li><a href=\"/api/{i}.html\">Module {i}</a></li>"))
            .collect();
        let markdown = markdown_for(&format!(
            "<html><body><main><h2>Index</h2><ul>{items}</ul></main></body></html>"
        ));
        assert!(
            markdown.contains("[Module 17](/api/17.html)"),
            "dominant link list is the content and must survive: {markdown}"
        );
    }

    #[test]
    fn renders_non_li_children_of_lists() {
        let markdown = markdown_for(
            r#"<html><body><main>
                <p>Intro prose with enough words to anchor the landmark as the content
                   root for this synthetic list wrapper regression test page.</p>
                <ul>
                    <div><button><span>US East (Ohio)</span></button></div>
                    <div><button><span>US West (Oregon)</span></button></div>
                    <li>A plain item with several words of text</li>
                </ul>
            </main></body></html>"#,
        );
        assert!(
            markdown.contains("US East (Ohio)"),
            "div-wrapped list entries must render: {markdown}"
        );
        assert!(
            markdown.contains("- A plain item with several words of text"),
            "li items still render as bullets: {markdown}"
        );
    }

    #[test]
    fn broadens_root_when_landmark_holds_a_sliver_of_the_page() {
        // github.com/<repo> shape: a README-only <article> next to sibling
        // sections (file list, About) holding far more text. The article
        // leads the output but the sibling content must render after it.
        let sibling = "<p>".to_string()
            + &"sibling content words repeated here to outweigh the readme text. ".repeat(20)
            + "</p>";
        let markdown = markdown_for(&format!(
            r#"<html><body>
                <article><h1>Readme</h1><p>Short readme body with just enough words to
                    pass the twenty five word landmark minimum gate for this test.</p></article>
                <section><h2>Files</h2>{sibling}</section>
            </body></html>"#
        ));
        assert!(
            markdown.starts_with("# Readme"),
            "article leads the output: {markdown}"
        );
        assert!(
            markdown.contains("## Files"),
            "sibling sections outside the landmark must be kept: {markdown}"
        );
    }

    #[test]
    fn keeps_sibling_sections_outside_a_healthy_landmark() {
        // python.org shape: the landmark passes every quality gate, but
        // real content sections (Latest News, Upcoming Events) are its
        // SIBLINGS. They must render after the landmark instead of being
        // scoped out, and must not render twice.
        let markdown = markdown_for(
            r#"<html><body>
                <div role="main">
                    <h2>Get Started</h2>
                    <p>Whether you're new to programming or an experienced developer,
                       it's easy to learn and use this language on any platform today.</p>
                </div>
                <section>
                    <h2>Latest News</h2>
                    <ul><li>A release announcement with several words of detail</li>
                        <li>Another news item also with several words in it</li></ul>
                </section>
            </body></html>"#,
        );
        assert!(
            markdown.starts_with("## Get Started"),
            "landmark leads: {markdown}"
        );
        assert!(
            markdown.contains("## Latest News"),
            "sibling content sections must be kept: {markdown}"
        );
        assert_eq!(
            markdown.matches("Get Started").count(),
            1,
            "lead subtree must not render twice: {markdown}"
        );
    }

    #[test]
    fn whitespace_padded_landmark_is_not_a_loading_shell() {
        // Pretty-printed pages start <main> with dozens of indentation-only
        // text nodes; the probe must look past them instead of classifying
        // the landmark as an empty loading shell (github/aws failure).
        let padding = "\n        ".repeat(30);
        let markdown = markdown_for(&format!(
            r#"<html><body>
                <header><p>chrome banner text</p></header>
                <main>{padding}<div>{padding}<h1>Real content</h1>
                    <p>Enough words of real page prose here that the landmark passes the
                       minimum word gate and dominates the visible body text easily,
                       with extra filler words for good measure and margin.</p>
                </div></main>
            </body></html>"#
        ));
        assert!(
            markdown.starts_with("# Real content"),
            "main must lead the output: {markdown}"
        );
        let content_pos = markdown.find("Real content").unwrap();
        let chrome_pos = markdown
            .find("chrome banner text")
            .expect("body chrome still renders, after the landmark");
        assert!(
            chrome_pos > content_pos,
            "landmark content must precede body chrome: {markdown}"
        );
    }

    #[test]
    fn loading_shell_landmark_still_rejected() {
        let markdown = markdown_for(
            r#"<html><body>
                <main>   Loading...   </main>
                <div><p>App shell chrome with plenty of words to render as the fallback
                    body content for this single page application example.</p></div>
            </body></html>"#,
        );
        assert!(
            markdown.contains("App shell chrome"),
            "loading stub must not hide the body: {markdown}"
        );
    }

    #[test]
    fn small_documents_are_not_truncated() {
        let markdown = markdown_for("<html><body><p>Just a small page.</p></body></html>");
        assert_eq!(markdown, "Just a small page.");
    }

    #[test]
    fn inline_style_hiding_matches_whitespace_and_case_variants() {
        assert!(style_contains_compact("display:none", "display:none"));
        assert!(style_contains_compact("display : NONE ;", "display:none"));
        assert!(style_contains_compact(
            "color:red; display:\n none",
            "display:none"
        ));
        assert!(style_contains_compact("ddisplay:none", "display:none"));
        assert!(!style_contains_compact("display:block", "display:none"));
        assert!(!style_contains_compact("", "display:none"));
        assert!(style_contains_compact(
            "position:absolute;visibility: Hidden",
            "visibility:hidden"
        ));
        let markdown = markdown_for(
            r#"<html><body>
                <p>Visible paragraph stays.</p>
                <p style="display: none">Hidden paragraph goes away.</p>
                <p style="VISIBILITY:HIDDEN">Also hidden.</p>
            </body></html>"#,
        );
        assert!(markdown.contains("Visible paragraph stays."));
        assert!(!markdown.contains("Hidden paragraph"));
        assert!(!markdown.contains("Also hidden"));
    }
}
