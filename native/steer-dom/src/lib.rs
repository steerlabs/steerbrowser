use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::rc::Rc;
use std::sync::RwLock;

use anyhow::{bail, Result};
use html5ever::{ns, parse_document, parse_fragment, tendril::TendrilSink, LocalName, QualName};
use markup5ever_rcdom::{Handle, NodeData, RcDom};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct NodeId(pub u32);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShadowRootMode {
    Open,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NodeKind {
    Document,
    DocumentFragment,
    Element { tag_name: String },
    Text(String),
    Comment(String),
    Attr { name: String, value: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attribute {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone)]
pub struct ArenaNode {
    pub kind: NodeKind,
    pub parent: Option<NodeId>,
    pub first_child: Option<NodeId>,
    pub last_child: Option<NodeId>,
    pub previous_sibling: Option<NodeId>,
    pub next_sibling: Option<NodeId>,
    pub attributes: Vec<Attribute>,
    pub shadow_root: Option<NodeId>,
    pub shadow_host: Option<NodeId>,
    pub shadow_mode: Option<ShadowRootMode>,
}

impl ArenaNode {
    fn new(kind: NodeKind) -> Self {
        Self {
            kind,
            parent: None,
            first_child: None,
            last_child: None,
            previous_sibling: None,
            next_sibling: None,
            attributes: Vec::new(),
            shadow_root: None,
            shadow_host: None,
            shadow_mode: None,
        }
    }

    pub fn tag_name(&self) -> Option<&str> {
        match &self.kind {
            NodeKind::Element { tag_name } => Some(tag_name.as_str()),
            _ => None,
        }
    }

    pub fn is_element(&self) -> bool {
        matches!(self.kind, NodeKind::Element { .. })
    }
}

#[derive(Debug)]
pub struct DocumentArena {
    nodes: Vec<ArenaNode>,
    document: NodeId,
    doctype: Option<String>,
    adopted_stylesheets: BTreeMap<NodeId, Vec<String>>,
    selector_indexes: RwLock<SelectorIndexes>,
    /// Monotonic counter bumped on every structural/attribute/text
    /// mutation. The engine controller compares this against the value it
    /// last synced so it can detect DOM changes made by background page
    /// JS (setTimeout/async hydration driven by the worker heartbeat) and
    /// re-sync its snapshot — without it, `resolve`/`waitFor`/`observe`
    /// match a stale tree and the click→waitFor→act loop never sees
    /// dynamically-rendered content.
    mutation_epoch: u64,
}

#[derive(Debug, Clone)]
struct SelectorIndexes {
    dirty: bool,
    by_id: BTreeMap<String, Vec<NodeId>>,
    by_class: BTreeMap<String, Vec<NodeId>>,
    by_tag: BTreeMap<String, Vec<NodeId>>,
    /// True when at least one element carries a `data-steer-*` forced
    /// pseudo-state attribute (set by the agent to simulate
    /// `:hover`/`:focus`/`:focus-within`/`:active`). On the overwhelming
    /// majority of pages no element has these, so `:focus-within` matching
    /// can skip the full-subtree walk (and its per-node `format!`) entirely.
    has_forced_pseudo_states: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SelectorSeed<'a> {
    Id(&'a str),
    Class(&'a str),
    Tag(&'a str),
}

impl SelectorIndexes {
    fn dirty() -> Self {
        Self {
            dirty: true,
            by_id: BTreeMap::new(),
            by_class: BTreeMap::new(),
            by_tag: BTreeMap::new(),
            has_forced_pseudo_states: false,
        }
    }

    fn build(nodes: &[ArenaNode]) -> Self {
        let mut indexes = Self {
            dirty: false,
            by_id: BTreeMap::new(),
            by_class: BTreeMap::new(),
            by_tag: BTreeMap::new(),
            has_forced_pseudo_states: false,
        };

        for (raw_id, node) in nodes.iter().enumerate() {
            if !node.is_element() {
                continue;
            }

            let node_id = NodeId(raw_id as u32);
            if let Some(tag_name) = node.tag_name() {
                indexes
                    .by_tag
                    .entry(tag_name.to_string())
                    .or_default()
                    .push(node_id);
            }

            for attribute in &node.attributes {
                match attribute.name.as_str() {
                    "id" if !attribute.value.is_empty() => {
                        indexes
                            .by_id
                            .entry(attribute.value.clone())
                            .or_default()
                            .push(node_id);
                    }
                    "class" => {
                        for class_name in attribute.value.split_whitespace() {
                            indexes
                                .by_class
                                .entry(class_name.to_string())
                                .or_default()
                                .push(node_id);
                        }
                    }
                    name if name.starts_with("data-steer-") => {
                        indexes.has_forced_pseudo_states = true;
                    }
                    _ => {}
                }
            }
        }

        indexes
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Combinator {
    Descendant,
    Child,
    Adjacent,
    Sibling,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SelectorPart {
    pub compound: CompoundSelector,
    pub combinator_to_next: Option<Combinator>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CompoundSelector {
    pub tag: Option<String>,
    pub id: Option<String>,
    pub classes: Vec<String>,
    pub attributes: Vec<AttributeSelector>,
    pub pseudos: Vec<PseudoSelector>,
    pub pseudo_element: Option<PseudoSelector>,
    pub universal: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttributeSelector {
    pub name: String,
    pub operator: Option<String>,
    pub value: Option<String>,
    pub insensitive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PseudoSelector {
    pub name: String,
    pub argument: Option<String>,
}

pub type Specificity = [u32; 3];

impl Clone for DocumentArena {
    fn clone(&self) -> Self {
        Self {
            nodes: self.nodes.clone(),
            document: self.document,
            doctype: self.doctype.clone(),
            adopted_stylesheets: self.adopted_stylesheets.clone(),
            selector_indexes: RwLock::new(SelectorIndexes::dirty()),
            mutation_epoch: self.mutation_epoch,
        }
    }
}

impl Default for DocumentArena {
    fn default() -> Self {
        Self {
            nodes: vec![ArenaNode::new(NodeKind::Document)],
            document: NodeId(0),
            doctype: None,
            adopted_stylesheets: BTreeMap::new(),
            selector_indexes: RwLock::new(SelectorIndexes::dirty()),
            mutation_epoch: 0,
        }
    }
}

impl DocumentArena {
    /// Current DOM mutation epoch. Bumped on every structural, attribute,
    /// or text mutation. Used by the engine to detect background page-JS
    /// DOM changes and re-sync its snapshot.
    pub fn mutation_epoch(&self) -> u64 {
        self.mutation_epoch
    }

    pub fn parse(html: &str) -> Result<Self> {
        let dom = parse_document(RcDom::default(), Default::default()).one(html.to_string());
        let mut arena = Self::default();
        arena.import_children(&dom.document, arena.document)?;
        Ok(arena)
    }

    pub fn parse_fragment(context_tag: &str, html: &str) -> Result<Self> {
        let context = QualName::new(None, ns!(html), LocalName::from(context_tag));
        let dom = parse_fragment(
            RcDom::default(),
            Default::default(),
            context,
            Vec::new(),
            false,
        )
        .one(html.to_string());
        let mut arena = Self::default();
        arena.import_children(&dom.document, arena.document)?;

        if let Some(html_element) = arena.document_element() {
            if arena.tag_name(html_element) == Some("html") {
                let fragment_parent = arena
                    .child_element_by_tag(html_element, "body")
                    .unwrap_or(html_element);
                let mut fragment = Self::default();
                for child in arena.children(fragment_parent) {
                    let imported = fragment.clone_subtree_from(&arena, child, true);
                    fragment.append_child(fragment.document, imported)?;
                }
                return Ok(fragment);
            }
        }

        Ok(arena)
    }

    pub fn document(&self) -> NodeId {
        self.document
    }

    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    pub fn doctype(&self) -> Option<&str> {
        self.doctype.as_deref()
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.len() <= 1
    }

    pub fn node(&self, id: NodeId) -> &ArenaNode {
        &self.nodes[id.0 as usize]
    }

    pub fn node_mut(&mut self, id: NodeId) -> &mut ArenaNode {
        &mut self.nodes[id.0 as usize]
    }

    pub fn document_element(&self) -> Option<NodeId> {
        self.element_children(self.document).into_iter().next()
    }

    pub fn head(&self) -> Option<NodeId> {
        self.child_element_by_tag(self.document_element()?, "head")
    }

    pub fn body(&self) -> Option<NodeId> {
        self.child_element_by_tag(self.document_element()?, "body")
    }

    pub fn create_node(&mut self, kind: NodeKind) -> NodeId {
        let is_element = matches!(kind, NodeKind::Element { .. });
        let id = NodeId(self.nodes.len() as u32);
        self.nodes.push(ArenaNode::new(kind));
        if is_element {
            self.mark_selector_indexes_dirty();
        }
        id
    }

    pub fn create_element(&mut self, tag_name: impl Into<String>) -> NodeId {
        self.create_node(NodeKind::Element {
            tag_name: tag_name.into().to_ascii_lowercase(),
        })
    }

    pub fn create_text(&mut self, value: impl Into<String>) -> NodeId {
        self.create_node(NodeKind::Text(value.into()))
    }

    pub fn create_comment(&mut self, value: impl Into<String>) -> NodeId {
        self.create_node(NodeKind::Comment(value.into()))
    }

    pub fn create_document_fragment(&mut self) -> NodeId {
        self.create_node(NodeKind::DocumentFragment)
    }

    pub fn attach_shadow(&mut self, host: NodeId, mode: ShadowRootMode) -> Result<NodeId> {
        if !self.node(host).is_element() {
            bail!("shadow roots may only be attached to elements");
        }
        if let Some(existing) = self.node(host).shadow_root {
            return Ok(existing);
        }

        let root = self.create_document_fragment();
        self.node_mut(root).shadow_host = Some(host);
        self.node_mut(root).shadow_mode = Some(mode);
        self.node_mut(host).shadow_root = Some(root);
        // Shadow attachment is a structural mutation — agent sync must see it.
        self.record_mutation();
        Ok(root)
    }

    pub fn shadow_root(&self, host: NodeId) -> Option<NodeId> {
        let node = self.node(host);
        let shadow_root = node.shadow_root?;
        match self.node(shadow_root).shadow_mode {
            Some(ShadowRootMode::Open) => Some(shadow_root),
            Some(ShadowRootMode::Closed) | None => None,
        }
    }

    pub fn set_adopted_stylesheets(
        &mut self,
        root: NodeId,
        stylesheets: Vec<String>,
    ) -> Result<()> {
        if !matches!(
            self.node(root).kind,
            NodeKind::Document | NodeKind::DocumentFragment
        ) {
            bail!("adopted stylesheets may only be set on document roots");
        }
        if stylesheets.is_empty() {
            self.adopted_stylesheets.remove(&root);
        } else {
            self.adopted_stylesheets.insert(root, stylesheets);
        }
        // Adopted stylesheets feed the author-rule cascade, so replacing
        // them is a document mutation for epoch-keyed caches even though
        // no tree node changed.
        self.record_mutation();
        Ok(())
    }

    pub fn adopted_stylesheets(&self, root: NodeId) -> Option<&[String]> {
        self.adopted_stylesheets.get(&root).map(Vec::as_slice)
    }

    pub fn adopted_stylesheet_roots(&self) -> Vec<NodeId> {
        self.adopted_stylesheets.keys().copied().collect()
    }

    pub fn append_child(&mut self, parent: NodeId, child: NodeId) -> Result<()> {
        self.insert_before(parent, child, None)
    }

    pub fn insert_before(
        &mut self,
        parent: NodeId,
        child: NodeId,
        reference_child: Option<NodeId>,
    ) -> Result<()> {
        self.ensure_can_insert(parent, child)?;
        self.record_mutation();

        if let Some(reference_child) = reference_child {
            if self.node(reference_child).parent != Some(parent) {
                bail!("reference child is not owned by the parent");
            }
            if child == reference_child {
                return Ok(());
            }
        }

        self.detach(child);

        let parent_index = parent.0 as usize;
        let child_index = child.0 as usize;
        self.nodes[child_index].parent = Some(parent);

        if let Some(reference_child) = reference_child {
            let reference_index = reference_child.0 as usize;
            let previous = self.nodes[reference_index].previous_sibling;
            self.nodes[child_index].previous_sibling = previous;
            self.nodes[child_index].next_sibling = Some(reference_child);
            self.nodes[reference_index].previous_sibling = Some(child);

            if let Some(previous) = previous {
                self.nodes[previous.0 as usize].next_sibling = Some(child);
            } else {
                self.nodes[parent_index].first_child = Some(child);
            }
        } else {
            let last_child = self.nodes[parent_index].last_child;
            self.nodes[child_index].previous_sibling = last_child;
            self.nodes[child_index].next_sibling = None;

            if let Some(last_child) = last_child {
                self.nodes[last_child.0 as usize].next_sibling = Some(child);
            } else {
                self.nodes[parent_index].first_child = Some(child);
            }

            self.nodes[parent_index].last_child = Some(child);
            return Ok(());
        }

        if self.nodes[parent_index].last_child.is_none() {
            self.nodes[parent_index].last_child = Some(child);
        }

        Ok(())
    }

    pub fn remove_child(&mut self, parent: NodeId, child: NodeId) -> Result<NodeId> {
        if self.node(child).parent != Some(parent) {
            bail!("child is not attached to the requested parent");
        }
        self.record_mutation();
        self.detach(child);
        Ok(child)
    }

    pub fn replace_child(
        &mut self,
        parent: NodeId,
        new_child: NodeId,
        old_child: NodeId,
    ) -> Result<NodeId> {
        if new_child == old_child {
            return Ok(old_child);
        }
        self.insert_before(parent, new_child, Some(old_child))?;
        self.remove_child(parent, old_child)
    }

    pub fn clone_node(&mut self, node: NodeId, deep: bool) -> NodeId {
        let kind = self.node(node).kind.clone();
        let attributes = self.node(node).attributes.clone();
        let children = if deep {
            self.children(node)
        } else {
            Vec::new()
        };

        let cloned = self.create_node(kind);
        self.node_mut(cloned).attributes = attributes;

        for child in children {
            let child_clone = self.clone_node(child, true);
            let _ = self.append_child(cloned, child_clone);
        }

        cloned
    }

    pub fn children(&self, parent: NodeId) -> Vec<NodeId> {
        let mut cursor = self.node(parent).first_child;
        let mut children = Vec::new();

        while let Some(child) = cursor {
            children.push(child);
            cursor = self.node(child).next_sibling;
        }

        children
    }

    pub fn element_children(&self, parent: NodeId) -> Vec<NodeId> {
        self.children(parent)
            .into_iter()
            .filter(|node| self.node(*node).is_element())
            .collect()
    }

    pub fn parent(&self, node: NodeId) -> Option<NodeId> {
        self.node(node).parent
    }

    pub fn get_element_by_id(&self, root: NodeId, id: &str) -> Option<NodeId> {
        self.ensure_selector_indexes();
        let candidates = self
            .selector_indexes
            .read()
            .expect("selector index lock poisoned")
            .by_id
            .get(id)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .collect::<BTreeSet<_>>();
        self.nodes_in_tree_order(root, false, candidates, false, false)
            .into_iter()
            .next()
    }

    pub fn query_selector(&self, root: NodeId, selector: &str) -> Option<NodeId> {
        self.query_selector_all(root, selector).into_iter().next()
    }

    pub fn query_selector_all(&self, root: NodeId, selector: &str) -> Vec<NodeId> {
        self.query_selector_all_with_options(root, selector, false, false)
    }

    /// Like `query_selector_all`, but also descends into OPEN shadow roots.
    /// Used by agent locators / interactables (Playwright-style piercing).
    /// Closed roots stay encapsulated. Standard script `querySelector` must
    /// keep using the non-piercing variant.
    pub fn query_selector_all_pierce_open_shadow(
        &self,
        root: NodeId,
        selector: &str,
    ) -> Vec<NodeId> {
        self.query_selector_all_with_options(root, selector, true, false)
    }

    /// Internal shadow-including traversal. Unlike the agent-facing piercing
    /// query this crosses closed roots as well; browser algorithms such as
    /// custom-element upgrade are required to see them even though page
    /// `querySelector` and agent locators must not.
    pub fn query_selector_all_pierce_all_shadow(
        &self,
        root: NodeId,
        selector: &str,
    ) -> Vec<NodeId> {
        self.query_selector_all_with_options(root, selector, true, true)
    }

    pub fn query_selector_pierce_open_shadow(
        &self,
        root: NodeId,
        selector: &str,
    ) -> Option<NodeId> {
        self.query_selector_all_pierce_open_shadow(root, selector)
            .into_iter()
            .next()
    }

    fn query_selector_all_with_options(
        &self,
        root: NodeId,
        selector: &str,
        pierce_open_shadow: bool,
        pierce_closed_shadow: bool,
    ) -> Vec<NodeId> {
        if selector.trim().is_empty() {
            return Vec::new();
        }

        let parsed = split_selector_list(selector)
            .into_iter()
            .map(|part| parse_selector_parts(&part))
            .filter(|parts| !parts.is_empty())
            .collect::<Vec<_>>();
        if parsed.is_empty() {
            return Vec::new();
        }

        let include_root = selector_mentions_scope(selector);
        let mut seeded_candidates = BTreeSet::new();
        let mut can_use_indexes = true;

        for parts in &parsed {
            match self.indexed_candidates_for_parts(parts) {
                Some(candidates) => {
                    seeded_candidates.extend(candidates);
                }
                None => {
                    can_use_indexes = false;
                    break;
                }
            }
        }

        let candidates = if can_use_indexes {
            self.nodes_in_tree_order(
                root,
                include_root,
                seeded_candidates,
                pierce_open_shadow,
                pierce_closed_shadow,
            )
        } else {
            self.traverse_elements(root, include_root, pierce_open_shadow, pierce_closed_shadow)
        };

        candidates
            .into_iter()
            .filter(|node| {
                // Indexed candidates can include closed-shadow nodes that are
                // not reachable via open-shadow piercing from `root`.
                if pierce_open_shadow
                    && !self.is_in_piercable_subtree(root, *node, pierce_closed_shadow)
                {
                    return false;
                }
                parsed
                    .iter()
                    .any(|parts| self.matches_complex_selector(*node, parts, root))
            })
            .collect()
    }

    pub fn matches_selector(&self, node: NodeId, selector: &str, scope_root: NodeId) -> bool {
        if !self.node(node).is_element() {
            return false;
        }

        parsed_selector_list(selector)
            .iter()
            .any(|parts| self.matches_complex_selector(node, parts, scope_root))
    }

    /// Like `matches_selector` but skips the per-call selector parsing.
    /// Callers (e.g. the CSS cascade) cache parsed selectors at rule
    /// creation time and pass them in here, which avoids ~3000 selector
    /// parses per layout build for a typical page.
    pub fn matches_selector_parts(
        &self,
        node: NodeId,
        parts: &[SelectorPart],
        scope_root: NodeId,
    ) -> bool {
        if !self.node(node).is_element() {
            return false;
        }
        self.matches_complex_selector(node, parts, scope_root)
    }

    pub fn matches_pseudo_element_selector(
        &self,
        node: NodeId,
        selector: &str,
        pseudo_element: &str,
        scope_root: NodeId,
    ) -> bool {
        if !self.node(node).is_element() {
            return false;
        }

        let expected = pseudo_element.trim_start_matches(':').to_ascii_lowercase();
        split_selector_list(selector).into_iter().any(|part| {
            let parts = parse_selector_parts(&part);
            self.matches_pseudo_element_selector_parts(node, &parts, &expected, scope_root)
        })
    }

    /// Parts-based variant of `matches_pseudo_element_selector`. Reuses
    /// the selector parts cached on `StyleRule::parsed_selectors` instead
    /// of re-parsing the selector string for every (element × pseudo
    /// rule) pair. Re-parsing here dominated layout time on pages with
    /// many `::before`/`::after`/`::marker` rules — Wikipedia resolves
    /// pseudo styles for ~25k elements, and the string parse
    /// (`split_selector_list` + `parse_selector_parts`) ran for each.
    ///
    /// `expected_pseudo` must already be lower-cased and stripped of any
    /// leading colons. `parts` is the full parsed selector with the
    /// trailing `::pseudo-element` still attached to the final compound
    /// (exactly as stored in `parsed_selectors`).
    pub fn matches_pseudo_element_selector_parts(
        &self,
        node: NodeId,
        parts: &[SelectorPart],
        expected_pseudo: &str,
        scope_root: NodeId,
    ) -> bool {
        if !self.node(node).is_element() {
            return false;
        }
        let Some(last) = parts.last() else {
            return false;
        };
        let Some(pseudo) = last.compound.pseudo_element.as_ref() else {
            return false;
        };
        if !pseudo.name.eq_ignore_ascii_case(expected_pseudo) {
            return false;
        }
        self.matches_complex_selector_inner(node, parts, scope_root, true)
    }

    pub fn closest(&self, start: NodeId, selector: &str) -> Option<NodeId> {
        let mut current = Some(start);
        while let Some(node) = current {
            if self.node(node).is_element() && self.matches_selector(node, selector, node) {
                return Some(node);
            }
            current = self.parent_element(node);
        }
        None
    }

    pub fn get_attribute(&self, node: NodeId, name: &str) -> Option<&str> {
        let normalized = normalize_attribute_name(name);
        self.node(node)
            .attributes
            .iter()
            .find(|attribute| attribute.name == normalized)
            .map(|attribute| attribute.value.as_str())
    }

    pub fn has_attribute(&self, node: NodeId, name: &str) -> bool {
        self.get_attribute(node, name).is_some()
    }

    pub fn set_attribute(
        &mut self,
        node: NodeId,
        name: impl Into<String>,
        value: impl Into<String>,
    ) -> Result<()> {
        if !self.node(node).is_element() {
            bail!("attributes may only be set on elements");
        }
        let name = normalize_attribute_name(&name.into());
        let value = value.into();
        if let Some(position) = self
            .node(node)
            .attributes
            .iter()
            .position(|attribute| attribute.name == name)
        {
            self.node_mut(node).attributes[position].value = value;
            self.mark_selector_indexes_dirty();
            return Ok(());
        }
        self.node_mut(node)
            .attributes
            .push(Attribute { name, value });
        self.mark_selector_indexes_dirty();
        Ok(())
    }

    pub fn remove_attribute(&mut self, node: NodeId, name: &str) -> Option<String> {
        let normalized = normalize_attribute_name(name);
        let position = self
            .node(node)
            .attributes
            .iter()
            .position(|attribute| attribute.name == normalized)?;
        let removed = self.node_mut(node).attributes.remove(position).value;
        self.mark_selector_indexes_dirty();
        Some(removed)
    }

    pub fn tag_name(&self, node: NodeId) -> Option<&str> {
        self.node(node).tag_name()
    }

    pub fn class_name(&self, node: NodeId) -> Option<&str> {
        self.get_attribute(node, "class")
    }

    pub fn class_list(&self, node: NodeId) -> Vec<&str> {
        self.class_name(node)
            .map(|value| value.split_whitespace().collect())
            .unwrap_or_default()
    }

    pub fn has_class(&self, node: NodeId, class_name: &str) -> bool {
        self.class_list(node)
            .into_iter()
            .any(|class| class == class_name)
    }

    pub fn add_class(&mut self, node: NodeId, class_name: &str) -> Result<()> {
        if self.has_class(node, class_name) {
            return Ok(());
        }
        let mut classes = self
            .class_list(node)
            .into_iter()
            .map(str::to_string)
            .collect::<Vec<_>>();
        classes.push(class_name.to_string());
        self.set_attribute(node, "class", classes.join(" "))
    }

    pub fn remove_class(&mut self, node: NodeId, class_name: &str) -> Result<()> {
        let classes = self
            .class_list(node)
            .into_iter()
            .filter(|class| *class != class_name)
            .collect::<Vec<_>>();
        if classes.is_empty() {
            self.remove_attribute(node, "class");
            return Ok(());
        }
        self.set_attribute(node, "class", classes.join(" "))
    }

    pub fn dataset(&self, node: NodeId) -> BTreeMap<String, String> {
        self.node(node)
            .attributes
            .iter()
            .filter(|attribute| attribute.name.starts_with("data-"))
            .map(|attribute| {
                (
                    data_attribute_to_dataset_key(&attribute.name),
                    attribute.value.clone(),
                )
            })
            .collect()
    }

    pub fn style_attribute(&self, node: NodeId) -> Option<&str> {
        self.get_attribute(node, "style")
    }

    pub fn text_content(&self, node: NodeId) -> String {
        match &self.node(node).kind {
            NodeKind::Text(value) | NodeKind::Comment(value) => value.clone(),
            NodeKind::Attr { value, .. } => value.clone(),
            NodeKind::Document | NodeKind::DocumentFragment | NodeKind::Element { .. } => {
                let mut output = String::new();
                self.collect_text_from_children(node, &mut output);
                output
            }
        }
    }

    pub fn set_text_content(&mut self, node: NodeId, value: &str) -> Result<()> {
        self.record_mutation();
        match &mut self.node_mut(node).kind {
            NodeKind::Text(text) | NodeKind::Comment(text) => {
                text.clear();
                text.push_str(value);
                Ok(())
            }
            NodeKind::Attr { value: current, .. } => {
                current.clear();
                current.push_str(value);
                Ok(())
            }
            NodeKind::Document | NodeKind::DocumentFragment | NodeKind::Element { .. } => {
                let children = self.children(node);
                for child in children {
                    self.detach(child);
                }
                if !value.is_empty() {
                    let text = self.create_text(value.to_string());
                    self.append_child(node, text)?;
                }
                Ok(())
            }
        }
    }

    pub fn inner_html(&self, node: NodeId) -> String {
        self.serialize_children(node)
    }

    pub fn outer_html(&self, node: NodeId) -> String {
        self.serialize_node(node)
    }

    /// Append `outer_html(node)` into `output` without an intermediate
    /// full-tree `String` allocation. Used by the engine's document
    /// projection so mega-doc serialization is a single buffer growth.
    pub fn append_outer_html(&self, node: NodeId, output: &mut String) {
        self.write_node(node, output);
    }

    /// Append `inner_html(node)` into `output` (children only).
    pub fn append_inner_html(&self, node: NodeId, output: &mut String) {
        self.write_children(node, output);
    }

    pub fn set_inner_html(&mut self, node: NodeId, html: &str) -> Result<()> {
        if !matches!(
            self.node(node).kind,
            NodeKind::Document | NodeKind::DocumentFragment | NodeKind::Element { .. }
        ) {
            bail!("innerHTML may only be set on document, fragment, or element nodes");
        }
        self.record_mutation();

        let context_tag = self.tag_name(node).unwrap_or("div").to_string();
        let fragment = Self::parse_fragment(&context_tag, html)?;
        let existing = self.children(node);
        for child in existing {
            self.detach(child);
        }

        let fragment_children = fragment.children(fragment.document());
        for child in fragment_children {
            let imported = self.clone_subtree_from(&fragment, child, true);
            self.append_child(node, imported)?;
        }
        Ok(())
    }

    pub fn set_outer_html(&mut self, node: NodeId, html: &str) -> Result<()> {
        let Some(parent) = self.node(node).parent else {
            bail!("outerHTML may not be set on detached root nodes");
        };
        let context_tag = self.tag_name(parent).unwrap_or("div").to_string();
        let fragment = Self::parse_fragment(&context_tag, html)?;
        for child in fragment.children(fragment.document()) {
            let imported = self.clone_subtree_from(&fragment, child, true);
            self.insert_before(parent, imported, Some(node))?;
        }
        self.remove_child(parent, node)?;
        Ok(())
    }

    pub fn calculate_specificity(selector: &str) -> Specificity {
        calculate_specificity(selector)
    }

    fn clone_subtree_from(&mut self, other: &Self, node: NodeId, deep: bool) -> NodeId {
        let source = other.node(node);
        let cloned = self.create_node(source.kind.clone());
        {
            let target = self.node_mut(cloned);
            target.attributes = source.attributes.clone();
        }

        if deep {
            for child in other.children(node) {
                let child_clone = self.clone_subtree_from(other, child, true);
                // Cloned trees are internally consistent, so this append cannot fail.
                let _ = self.append_child(cloned, child_clone);
            }
        }

        cloned
    }

    fn mark_selector_indexes_dirty(&mut self) {
        self.record_mutation();
        self.selector_indexes
            .get_mut()
            .expect("selector index lock poisoned")
            .dirty = true;
    }

    /// Bump the DOM mutation epoch. Called from every method that changes
    /// the document tree, attributes, or text so the engine can detect
    /// background mutations and re-sync. Over-counting (calling it more
    /// than once per logical mutation) is harmless — callers only compare
    /// the value for inequality against their last-synced epoch.
    #[inline]
    fn record_mutation(&mut self) {
        self.mutation_epoch = self.mutation_epoch.wrapping_add(1);
    }

    fn ensure_selector_indexes(&self) {
        if !self
            .selector_indexes
            .read()
            .expect("selector index lock poisoned")
            .dirty
        {
            return;
        }
        let rebuilt = SelectorIndexes::build(&self.nodes);
        let mut indexes = self
            .selector_indexes
            .write()
            .expect("selector index lock poisoned");
        if indexes.dirty {
            *indexes = rebuilt;
        }
    }

    /// Whether any element currently carries a `data-steer-*` forced
    /// pseudo-state attribute. Cached in the (lazily built, mutation-
    /// invalidated) selector index so the per-element `:focus`/`:hover`/
    /// `:focus-within`/`:active` checks can short-circuit instead of
    /// scanning subtrees and allocating attribute-name strings.
    fn any_forced_pseudo_states(&self) -> bool {
        self.ensure_selector_indexes();
        self.selector_indexes
            .read()
            .expect("selector index lock poisoned")
            .has_forced_pseudo_states
    }

    fn indexed_candidates_for_parts(&self, parts: &[SelectorPart]) -> Option<Vec<NodeId>> {
        let compound = &parts.last()?.compound;
        let seed = self.best_seed_for_compound(compound)?;
        self.ensure_selector_indexes();
        let indexes = self
            .selector_indexes
            .read()
            .expect("selector index lock poisoned");
        let candidates = match seed {
            SelectorSeed::Id(value) => indexes.by_id.get(value),
            SelectorSeed::Class(value) => indexes.by_class.get(value),
            SelectorSeed::Tag(value) => indexes.by_tag.get(value),
        };
        Some(candidates.cloned().unwrap_or_default())
    }

    fn best_seed_for_compound<'a>(
        &self,
        compound: &'a CompoundSelector,
    ) -> Option<SelectorSeed<'a>> {
        if let Some(id) = compound.id.as_deref() {
            return Some(SelectorSeed::Id(id));
        }
        // `[id="value"]` attribute selectors (emitted by `css_id_selector`
        // in steer-engine for ids that contain CSS-special characters
        // like dots — `id="2605.06665"` on arxiv) should still hit the
        // `by_id` index. Without this the engine would fall back to the
        // tag/class scan and pay an O(N) DOM walk for what is logically
        // an O(1) lookup.
        for attribute in &compound.attributes {
            if attribute.name == "id"
                && attribute.operator.as_deref() == Some("=")
                && !attribute.insensitive
            {
                if let Some(value) = attribute.value.as_deref() {
                    return Some(SelectorSeed::Id(value));
                }
            }
        }

        self.ensure_selector_indexes();
        let indexes = self
            .selector_indexes
            .read()
            .expect("selector index lock poisoned");
        let mut best: Option<(SelectorSeed<'a>, usize)> = None;

        for class_name in &compound.classes {
            let count = indexes
                .by_class
                .get(class_name.as_str())
                .map_or(0, Vec::len);
            if count == 0 {
                return Some(SelectorSeed::Class(class_name));
            }
            if best.is_none_or(|(_, best_count)| count < best_count) {
                best = Some((SelectorSeed::Class(class_name), count));
            }
        }

        if let Some(tag_name) = compound.tag.as_deref() {
            let count = indexes.by_tag.get(tag_name).map_or(0, Vec::len);
            if best.is_none_or(|(_, best_count)| count < best_count) {
                best = Some((SelectorSeed::Tag(tag_name), count));
            }
        }

        best.map(|(seed, _)| seed)
    }

    /// Return `nodes` in document order, restricted to `root`'s subtree.
    ///
    /// Document order is recovered with a single pre-order DFS over the
    /// subtree — the traversal order *is* document order — rather than
    /// computing a child-index path for every matched node and sorting.
    /// The old path-based approach called `selector_scope_path` per node,
    /// and that walks the ancestor chain calling `child_position`, which
    /// linearly scans siblings. On a wide/flat DOM (the WHATWG HTML spec
    /// has parents with tens of thousands of children) a universal or
    /// `a[href], button, …` match against ~67 k nodes degenerated to
    /// O(matches × depth × siblings) ≈ O(N²) and made a single `observe`
    /// take ~37 s. The DFS is O(subtree) and yields identical ordering
    /// (paths are unique, so the prior secondary node-id tiebreak never
    /// changed the result), and identical filtering (only element nodes
    /// inside `root`'s subtree are emitted; a non-element or non-descendant
    /// candidate is naturally skipped just as `selector_scope_path`
    /// returned `None` for it).
    fn nodes_in_tree_order(
        &self,
        root: NodeId,
        include_root: bool,
        nodes: BTreeSet<NodeId>,
        pierce_open_shadow: bool,
        pierce_closed_shadow: bool,
    ) -> Vec<NodeId> {
        if nodes.is_empty() {
            return Vec::new();
        }
        let total = nodes.len();
        let mut out = Vec::with_capacity(total);
        let mut stack: Vec<NodeId> = vec![root];
        while let Some(node) = stack.pop() {
            if (include_root || node != root)
                && nodes.contains(&node)
                && self.node(node).is_element()
            {
                out.push(node);
                if out.len() == total {
                    break;
                }
            }
            // Push children so the first child is popped first (pre-order):
            // walk last → first via sibling pointers, pushing each, with no
            // per-node allocation.
            let mut child = self.node(node).last_child;
            while let Some(current) = child {
                stack.push(current);
                child = self.node(current).previous_sibling;
            }
            // Agent pierce: also walk into OPEN shadow trees attached to
            // this host. Closed roots stay out of querySelector reach.
            if pierce_open_shadow {
                let shadow_root = if pierce_closed_shadow {
                    self.node(node).shadow_root
                } else {
                    self.shadow_root(node)
                };
                if let Some(shadow_root) = shadow_root {
                    let mut shadow_child = self.node(shadow_root).last_child;
                    while let Some(current) = shadow_child {
                        stack.push(current);
                        shadow_child = self.node(current).previous_sibling;
                    }
                }
            }
        }
        out
    }

    /// True when `node` is in `root`'s light tree or reachable by crossing
    /// only OPEN shadow boundaries from `root` (agent pierce semantics).
    fn is_in_piercable_subtree(
        &self,
        root: NodeId,
        node: NodeId,
        pierce_closed_shadow: bool,
    ) -> bool {
        let mut current = Some(node);
        while let Some(n) = current {
            if n == root {
                return true;
            }
            if let Some(parent) = self.parent(n) {
                current = Some(parent);
                continue;
            }
            // At a shadow root with no parent — cross to host only if OPEN.
            if let Some(host) = self.node(n).shadow_host {
                match self.node(n).shadow_mode {
                    Some(ShadowRootMode::Open) => {
                        current = Some(host);
                        continue;
                    }
                    Some(ShadowRootMode::Closed) if pierce_closed_shadow => {
                        current = Some(host);
                        continue;
                    }
                    Some(ShadowRootMode::Closed) | None => return false,
                }
            }
            return false;
        }
        false
    }

    fn import_children(&mut self, handle: &Handle, parent: NodeId) -> Result<()> {
        for child in handle.children.borrow().iter() {
            self.import_handle(child, parent)?;
        }
        Ok(())
    }

    fn import_handle(&mut self, handle: &Handle, parent: NodeId) -> Result<()> {
        match &handle.data {
            NodeData::Document => self.import_children(handle, parent)?,
            NodeData::Doctype { name, .. } => self.doctype = Some(name.to_string()),
            NodeData::Text { contents } => {
                let text = self.create_text(contents.borrow().to_string());
                self.append_child(parent, text)?;
            }
            NodeData::Comment { contents } => {
                let comment = self.create_comment(contents.to_string());
                self.append_child(parent, comment)?;
            }
            NodeData::Element {
                name,
                attrs,
                template_contents,
                ..
            } => {
                let node = self.create_element(name.local.to_string());
                {
                    let current = self.node_mut(node);
                    current.attributes = attrs
                        .borrow()
                        .iter()
                        .map(|attribute| Attribute {
                            name: normalize_attribute_name(attribute.name.local.as_ref()),
                            value: attribute.value.to_string(),
                        })
                        .collect();
                }
                self.append_child(parent, node)?;
                if name.local.as_ref().eq_ignore_ascii_case("template") {
                    if let Some(contents) = template_contents.borrow().as_ref() {
                        self.import_children(contents, node)?;
                    }
                } else {
                    self.import_children(handle, node)?;
                }
            }
            NodeData::ProcessingInstruction { .. } => {}
        }
        Ok(())
    }

    fn detach(&mut self, node: NodeId) {
        let index = node.0 as usize;
        let parent = self.nodes[index].parent;
        let previous = self.nodes[index].previous_sibling;
        let next = self.nodes[index].next_sibling;

        if let Some(parent) = parent {
            let parent_index = parent.0 as usize;
            if self.nodes[parent_index].first_child == Some(node) {
                self.nodes[parent_index].first_child = next;
            }
            if self.nodes[parent_index].last_child == Some(node) {
                self.nodes[parent_index].last_child = previous;
            }
        }

        if let Some(previous) = previous {
            self.nodes[previous.0 as usize].next_sibling = next;
        }
        if let Some(next) = next {
            self.nodes[next.0 as usize].previous_sibling = previous;
        }

        self.nodes[index].parent = None;
        self.nodes[index].previous_sibling = None;
        self.nodes[index].next_sibling = None;
    }

    fn ensure_can_insert(&self, parent: NodeId, child: NodeId) -> Result<()> {
        if parent == child {
            bail!("a node cannot be inserted into itself");
        }
        let parent_kind = &self.node(parent).kind;
        if matches!(
            parent_kind,
            NodeKind::Text(_) | NodeKind::Comment(_) | NodeKind::Attr { .. }
        ) {
            bail!("text, comment, and attr nodes cannot own children");
        }
        if self.is_ancestor(child, parent) {
            bail!("a node cannot be inserted into one of its descendants");
        }
        Ok(())
    }

    fn is_ancestor(&self, ancestor: NodeId, node: NodeId) -> bool {
        let mut current = self.parent(node);
        while let Some(parent) = current {
            if parent == ancestor {
                return true;
            }
            current = self.parent(parent);
        }
        false
    }

    fn child_element_by_tag(&self, parent: NodeId, tag_name: &str) -> Option<NodeId> {
        self.element_children(parent)
            .into_iter()
            .find(|child| self.tag_name(*child) == Some(tag_name))
    }

    fn traverse_elements(
        &self,
        root: NodeId,
        include_root: bool,
        pierce_open_shadow: bool,
        pierce_closed_shadow: bool,
    ) -> Vec<NodeId> {
        let mut stack = if include_root {
            vec![root]
        } else {
            let mut children = self.children(root);
            children.reverse();
            children
        };
        let mut output = Vec::new();

        while let Some(node) = stack.pop() {
            let children = self.children(node);
            for child in children.into_iter().rev() {
                stack.push(child);
            }
            if pierce_open_shadow {
                let shadow_root = if pierce_closed_shadow {
                    self.node(node).shadow_root
                } else {
                    self.shadow_root(node)
                };
                if let Some(shadow_root) = shadow_root {
                    for child in self.children(shadow_root).into_iter().rev() {
                        stack.push(child);
                    }
                }
            }

            if self.node(node).is_element() && (include_root || node != root) {
                output.push(node);
            }
        }

        output
    }

    fn matches_complex_selector(
        &self,
        node: NodeId,
        parts: &[SelectorPart],
        scope_root: NodeId,
    ) -> bool {
        self.matches_complex_selector_inner(node, parts, scope_root, false)
    }

    /// `allow_trailing_pseudo_element` permits the rightmost compound to
    /// carry a `::pseudo-element`; only the pseudo-element cascade sets
    /// it. Ancestor/sibling compounds are always matched without the
    /// pseudo allowance.
    fn matches_complex_selector_inner(
        &self,
        node: NodeId,
        parts: &[SelectorPart],
        scope_root: NodeId,
        allow_trailing_pseudo_element: bool,
    ) -> bool {
        if parts.is_empty()
            || !self.matches_compound_core(
                node,
                &parts[parts.len() - 1].compound,
                scope_root,
                allow_trailing_pseudo_element,
            )
        {
            return false;
        }

        let mut current = node;
        let mut index = parts.len() - 1;
        while index > 0 {
            let previous = &parts[index - 1];
            let combinator = previous
                .combinator_to_next
                .unwrap_or(Combinator::Descendant);
            let Some(next) = self.find_matching_related_element(
                current,
                &previous.compound,
                combinator,
                scope_root,
            ) else {
                return false;
            };
            current = next;
            index -= 1;
        }

        true
    }

    fn find_matching_related_element(
        &self,
        node: NodeId,
        compound: &CompoundSelector,
        combinator: Combinator,
        scope_root: NodeId,
    ) -> Option<NodeId> {
        match combinator {
            Combinator::Child => {
                let parent = self.parent_element(node)?;
                self.matches_compound(parent, compound, scope_root)
                    .then_some(parent)
            }
            Combinator::Adjacent => {
                let sibling = self.previous_element_sibling(node)?;
                self.matches_compound(sibling, compound, scope_root)
                    .then_some(sibling)
            }
            Combinator::Sibling => {
                let mut sibling = self.previous_element_sibling(node);
                while let Some(current) = sibling {
                    if self.matches_compound(current, compound, scope_root) {
                        return Some(current);
                    }
                    sibling = self.previous_element_sibling(current);
                }
                None
            }
            Combinator::Descendant => {
                let mut ancestor = self.parent_element(node);
                while let Some(current) = ancestor {
                    if self.matches_compound(current, compound, scope_root) {
                        return Some(current);
                    }
                    ancestor = self.parent_element(current);
                }
                None
            }
        }
    }

    fn matches_compound(
        &self,
        node: NodeId,
        compound: &CompoundSelector,
        scope_root: NodeId,
    ) -> bool {
        self.matches_compound_core(node, compound, scope_root, false)
    }

    /// Core compound matcher. `allow_pseudo_element` controls whether a
    /// trailing `::pseudo-element` (e.g. `::before`) disqualifies the
    /// match. Real elements never satisfy a pseudo-element selector, so
    /// the cascade passes `false`; the pseudo-element cascade
    /// (`matches_pseudo_element_selector_parts`) passes `true` for the
    /// final compound after it has confirmed the pseudo name.
    fn matches_compound_core(
        &self,
        node: NodeId,
        compound: &CompoundSelector,
        scope_root: NodeId,
        allow_pseudo_element: bool,
    ) -> bool {
        if !self.node(node).is_element() {
            return false;
        }

        if compound.pseudo_element.is_some() && !allow_pseudo_element {
            return false;
        }

        if let Some(tag) = &compound.tag {
            if self.tag_name(node) != Some(tag.as_str()) {
                return false;
            }
        }

        if let Some(id) = &compound.id {
            if self.get_attribute(node, "id") != Some(id.as_str()) {
                return false;
            }
        }

        if !compound
            .classes
            .iter()
            .all(|class_name| self.has_class(node, class_name))
        {
            return false;
        }

        if !compound
            .attributes
            .iter()
            .all(|attribute| self.matches_attribute(node, attribute))
        {
            return false;
        }

        compound
            .pseudos
            .iter()
            .all(|pseudo| self.matches_pseudo(node, pseudo, scope_root))
    }

    fn matches_attribute(&self, node: NodeId, attribute: &AttributeSelector) -> bool {
        let Some(actual_raw) = self.get_attribute(node, &attribute.name) else {
            return false;
        };

        let Some(operator) = attribute.operator.as_deref() else {
            return true;
        };

        let actual = if attribute.insensitive {
            actual_raw.to_ascii_lowercase()
        } else {
            actual_raw.to_string()
        };
        let expected = if attribute.insensitive {
            attribute
                .value
                .as_deref()
                .unwrap_or_default()
                .to_ascii_lowercase()
        } else {
            attribute.value.clone().unwrap_or_default()
        };

        match operator {
            "=" => actual == expected,
            "~=" => actual.split_whitespace().any(|part| part == expected),
            "|=" => actual == expected || actual.starts_with(&format!("{expected}-")),
            "^=" => actual.starts_with(&expected),
            "$=" => actual.ends_with(&expected),
            "*=" => actual.contains(&expected),
            _ => false,
        }
    }

    fn matches_pseudo(&self, node: NodeId, pseudo: &PseudoSelector, scope_root: NodeId) -> bool {
        let name = pseudo.name.to_ascii_lowercase();
        let argument = pseudo.argument.as_deref().unwrap_or_default();

        match name.as_str() {
            "root" => self.document_element() == Some(node),
            "scope" => node == scope_root,
            "first-child" => self.element_index(node) == 1,
            "last-child" => self
                .element_siblings(node)
                .last()
                .copied()
                .is_some_and(|last| last == node),
            "only-child" => self.element_siblings(node).len() == 1,
            "empty" => {
                self.element_children(node).is_empty() && self.text_content(node).trim().is_empty()
            }
            "first-of-type" => self.type_index(node) == 1,
            "last-of-type" => self
                .same_tag_siblings(node)
                .last()
                .copied()
                .is_some_and(|last| last == node),
            "nth-child" => matches_nth(self.element_index(node), argument),
            "nth-of-type" => matches_nth(self.type_index(node), argument),
            "not" => !self.matches_any_selector(node, argument, scope_root),
            "is" | "where" => self.matches_any_selector(node, argument, scope_root),
            "has" => self.matches_has(node, argument, scope_root),
            "focus" => self.has_forced_pseudo_state(node, "focus"),
            "focus-visible" => {
                self.has_forced_pseudo_state(node, "focus-visible")
                    || self.has_forced_pseudo_state(node, "focus")
            }
            "focus-within" => self.has_forced_focus_within(node),
            "hover" => self.has_forced_pseudo_state(node, "hover"),
            "active" => self.has_forced_pseudo_state(node, "active"),
            "checked" => self.has_attribute(node, "checked"),
            "disabled" => self.has_attribute(node, "disabled"),
            "enabled" => !self.has_attribute(node, "disabled"),
            "required" => self.has_attribute(node, "required"),
            "optional" => !self.has_attribute(node, "required"),
            "visited" | "link" => {
                self.tag_name(node) == Some("a") && self.has_attribute(node, "href")
            }
            _ => false,
        }
    }

    fn has_forced_pseudo_state(&self, node: NodeId, pseudo: &str) -> bool {
        // Forced pseudo-states are agent-injected and rare; skip the lookup
        // entirely when the document has none. The attribute name is matched
        // against a fixed set so we never allocate a `format!` string here
        // (this runs per element during selector matching).
        if !self.any_forced_pseudo_states() {
            return false;
        }
        let attribute = match pseudo {
            "focus" => "data-steer-focus",
            "focus-visible" => "data-steer-focus-visible",
            "focus-within" => "data-steer-focus-within",
            "hover" => "data-steer-hover",
            "active" => "data-steer-active",
            _ => return false,
        };
        self.get_attribute(node, attribute) == Some("true")
    }

    fn has_forced_focus_within(&self, node: NodeId) -> bool {
        // No forced states anywhere → no descendant can contribute one, so
        // skip the (otherwise O(subtree)) recursive walk.
        if !self.any_forced_pseudo_states() {
            return false;
        }
        self.has_forced_pseudo_state(node, "focus-within")
            || self.has_forced_pseudo_state(node, "focus")
            || self.has_forced_pseudo_state(node, "focus-visible")
            || self
                .children(node)
                .into_iter()
                .any(|child| self.node(child).is_element() && self.has_forced_focus_within(child))
    }

    fn matches_any_selector(&self, node: NodeId, selector: &str, scope_root: NodeId) -> bool {
        parsed_selector_list(selector)
            .iter()
            .any(|parts| self.matches_complex_selector(node, parts, scope_root))
    }

    fn matches_has(&self, node: NodeId, selector: &str, scope_root: NodeId) -> bool {
        for raw in split_selector_list(selector) {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(rest) = trimmed.strip_prefix('>') {
                if self
                    .element_children(node)
                    .into_iter()
                    .any(|child| self.matches_selector(child, rest.trim(), scope_root))
                {
                    return true;
                }
                continue;
            }
            if let Some(rest) = trimmed.strip_prefix('+') {
                if let Some(next) = self.next_element_sibling(node) {
                    if self.matches_selector(next, rest.trim(), scope_root) {
                        return true;
                    }
                }
                continue;
            }
            if let Some(rest) = trimmed.strip_prefix('~') {
                let mut sibling = self.next_element_sibling(node);
                while let Some(current) = sibling {
                    if self.matches_selector(current, rest.trim(), scope_root) {
                        return true;
                    }
                    sibling = self.next_element_sibling(current);
                }
                continue;
            }

            if self
                .descendant_elements(node, 10_000)
                .into_iter()
                .any(|descendant| self.matches_selector(descendant, trimmed, scope_root))
            {
                return true;
            }
        }
        false
    }

    fn element_index(&self, node: NodeId) -> usize {
        self.element_siblings(node)
            .iter()
            .position(|candidate| *candidate == node)
            .map_or(0, |index| index + 1)
    }

    fn type_index(&self, node: NodeId) -> usize {
        self.same_tag_siblings(node)
            .iter()
            .position(|candidate| *candidate == node)
            .map_or(0, |index| index + 1)
    }

    fn element_siblings(&self, node: NodeId) -> Vec<NodeId> {
        self.parent(node)
            .map(|parent| self.element_children(parent))
            .unwrap_or_default()
    }

    fn same_tag_siblings(&self, node: NodeId) -> Vec<NodeId> {
        let tag_name = self.tag_name(node);
        self.element_siblings(node)
            .into_iter()
            .filter(|candidate| self.tag_name(*candidate) == tag_name)
            .collect()
    }

    fn descendant_elements(&self, root: NodeId, limit: usize) -> Vec<NodeId> {
        let mut output = Vec::new();
        let mut stack = self.children(root);
        stack.reverse();

        while let Some(node) = stack.pop() {
            let children = self.children(node);
            for child in children.into_iter().rev() {
                stack.push(child);
            }

            if self.node(node).is_element() {
                output.push(node);
                if output.len() >= limit {
                    break;
                }
            }
        }

        output
    }

    fn parent_element(&self, node: NodeId) -> Option<NodeId> {
        let parent = self.parent(node)?;
        self.node(parent).is_element().then_some(parent)
    }

    fn previous_element_sibling(&self, node: NodeId) -> Option<NodeId> {
        let mut previous = self.node(node).previous_sibling;
        while let Some(current) = previous {
            if self.node(current).is_element() {
                return Some(current);
            }
            previous = self.node(current).previous_sibling;
        }
        None
    }

    fn next_element_sibling(&self, node: NodeId) -> Option<NodeId> {
        let mut next = self.node(node).next_sibling;
        while let Some(current) = next {
            if self.node(current).is_element() {
                return Some(current);
            }
            next = self.node(current).next_sibling;
        }
        None
    }

    fn collect_text_from_children(&self, node: NodeId, output: &mut String) {
        for child in self.children(node) {
            match &self.node(child).kind {
                NodeKind::Text(text) | NodeKind::Attr { value: text, .. } => output.push_str(text),
                NodeKind::Comment(_) => {}
                NodeKind::Document | NodeKind::DocumentFragment | NodeKind::Element { .. } => {
                    self.collect_text_from_children(child, output);
                }
            }
        }
    }

    fn serialize_children(&self, node: NodeId) -> String {
        let mut output = String::new();
        self.write_children(node, &mut output);
        output
    }

    fn serialize_node(&self, node: NodeId) -> String {
        let mut output = String::new();
        self.write_node(node, &mut output);
        output
    }

    /// Sibling-pointer walk that appends into `output` without allocating
    /// a per-child `String` or a join `Vec` — critical for mega-documents
    /// (WHATWG HTML spec is ~15 MB / 700k+ nodes).
    fn write_children(&self, node: NodeId, output: &mut String) {
        let mut cursor = self.node(node).first_child;
        while let Some(child) = cursor {
            self.write_node(child, output);
            cursor = self.node(child).next_sibling;
        }
    }

    /// HTML5 serialization rules: descendants of `<script>`, `<style>`,
    /// `<noscript>`, etc. are raw-text/escapable-raw-text elements whose
    /// text children must round-trip verbatim. Escaping `>` to `&gt;`
    /// inside a JS arrow function body (`a => b`) silently corrupts
    /// inline modules, which is exactly what Reddit's SSR'd bootstrap
    /// triggers when serialization passes through `outer_html`.
    fn write_raw_text_children(&self, node: NodeId, output: &mut String) {
        let mut cursor = self.node(node).first_child;
        while let Some(child) = cursor {
            if let NodeKind::Text(text) = &self.node(child).kind {
                output.push_str(text);
            } else {
                self.write_node(child, output);
            }
            cursor = self.node(child).next_sibling;
        }
    }

    fn write_node(&self, node: NodeId, output: &mut String) {
        match &self.node(node).kind {
            NodeKind::Document => {
                if let Some(doctype) = &self.doctype {
                    output.push_str("<!DOCTYPE ");
                    output.push_str(doctype);
                    output.push('>');
                }
                self.write_children(node, output);
            }
            NodeKind::DocumentFragment => self.write_children(node, output),
            NodeKind::Element { tag_name } => {
                output.push('<');
                output.push_str(tag_name);
                for attribute in &self.node(node).attributes {
                    output.push(' ');
                    output.push_str(&attribute.name);
                    output.push_str("=\"");
                    push_escaped_attribute(output, &attribute.value);
                    output.push('"');
                }
                output.push('>');
                if is_void_element(tag_name) {
                    return;
                }
                if is_raw_text_element(tag_name) {
                    self.write_raw_text_children(node, output);
                } else {
                    self.write_children(node, output);
                }
                output.push_str("</");
                output.push_str(tag_name);
                output.push('>');
            }
            NodeKind::Text(text) => push_escaped_text(output, text),
            NodeKind::Comment(comment) => {
                output.push_str("<!--");
                output.push_str(comment);
                output.push_str("-->");
            }
            NodeKind::Attr { name, value } => {
                output.push_str(name);
                output.push_str("=\"");
                push_escaped_attribute(output, value);
                output.push('"');
            }
        }
    }
}

pub fn calculate_specificity(selector: &str) -> Specificity {
    let mut specificity = [0, 0, 0];
    let chars = selector.chars().collect::<Vec<_>>();
    let mut paren_depth = 0usize;
    let mut bracket_depth = 0usize;
    let mut quote = None;
    let mut index = 0usize;

    while index < chars.len() {
        let character = chars[index];
        let previous = index
            .checked_sub(1)
            .and_then(|position| chars.get(position))
            .copied();

        if let Some(quote_char) = quote {
            if character == quote_char && previous != Some('\\') {
                quote = None;
            }
            index += 1;
            continue;
        }

        match character {
            '"' | '\'' => {
                quote = Some(character);
            }
            '[' => {
                if paren_depth == 0 {
                    specificity[1] += 1;
                }
                bracket_depth += 1;
            }
            ']' => {
                bracket_depth = bracket_depth.saturating_sub(1);
            }
            '(' if bracket_depth == 0 => {
                paren_depth += 1;
            }
            ')' if bracket_depth == 0 => {
                paren_depth = paren_depth.saturating_sub(1);
            }
            '#' if paren_depth == 0 && bracket_depth == 0 => {
                specificity[0] += 1;
                index = read_ident(&chars, index + 1).saturating_sub(1);
            }
            '.' if paren_depth == 0 && bracket_depth == 0 => {
                specificity[1] += 1;
                index = read_ident(&chars, index + 1).saturating_sub(1);
            }
            ':' if paren_depth == 0 && bracket_depth == 0 => {
                let is_pseudo_element = chars.get(index + 1) == Some(&':');
                let name_start = index + if is_pseudo_element { 2 } else { 1 };
                let name_end = read_ident(&chars, name_start);
                let name = chars[name_start..name_end]
                    .iter()
                    .collect::<String>()
                    .to_ascii_lowercase();
                let mut argument = None;
                index = name_end;
                if chars.get(index) == Some(&'(') {
                    if let Some(end) = find_closing(&chars, index, '(', ')') {
                        argument = Some(chars[index + 1..end].iter().collect::<String>());
                        index = end;
                    }
                }

                if is_pseudo_element {
                    specificity[2] += 1;
                } else if name == "where" {
                    // Intentionally zero specificity.
                } else if matches!(name.as_str(), "is" | "not" | "has") {
                    if let Some(argument) = argument {
                        specificity =
                            add_specificity(specificity, calculate_specificity(&argument));
                    }
                } else {
                    specificity[1] += 1;
                }
                index = index.saturating_sub(1);
            }
            _ if paren_depth == 0
                && bracket_depth == 0
                && is_ident_start(character)
                && (index == 0
                    || matches!(chars[index - 1], ' ' | '>' | '+' | '~' | ',' | '(')) =>
            {
                let end = read_ident(&chars, index);
                let ident = chars[index..end].iter().collect::<String>();
                if ident != "*" {
                    specificity[2] += 1;
                }
                index = end.saturating_sub(1);
            }
            _ => {}
        }

        index += 1;
    }

    specificity
}

pub fn split_selector_list(selector_text: &str) -> Vec<String> {
    split_top_level(selector_text, ',')
        .into_iter()
        .map(|selector| selector.trim().to_string())
        .filter(|selector| !selector.is_empty())
        .collect()
}

thread_local! {
    /// Caches the parsed form of a selector-list string (each comma group
    /// parsed into `SelectorPart`s). Selector matching re-evaluates the same
    /// strings constantly — every `:is()`/`:where()`/`:not()` argument is
    /// re-parsed per element, and `matches_selector` (querySelector, closest,
    /// the cascade's scoped paths) re-parses its argument per call. Parsing
    /// is pure in the input string, so memoizing it turns the repeated
    /// `split_selector_list` + `parse_selector_parts` work (a top hot spot on
    /// `:where()`-heavy pages like MDN) into a single hash lookup.
    static SELECTOR_LIST_CACHE: RefCell<HashMap<String, Rc<Vec<Vec<SelectorPart>>>>> =
        RefCell::new(HashMap::new());
}

/// Parsed selector list for `selector`, memoized per thread. The returned
/// `Rc` shares one parse across all callers for the lifetime of the cache.
fn parsed_selector_list(selector: &str) -> Rc<Vec<Vec<SelectorPart>>> {
    SELECTOR_LIST_CACHE.with(|cache| {
        if let Some(hit) = cache.borrow().get(selector) {
            return Rc::clone(hit);
        }
        let parsed: Vec<Vec<SelectorPart>> = split_selector_list(selector)
            .into_iter()
            .map(|group| parse_selector_parts(&group))
            .collect();
        let parsed = Rc::new(parsed);
        let mut map = cache.borrow_mut();
        // Selector strings are bounded by stylesheet size in practice; the
        // guard just stops a pathological generated-selector page from
        // growing the cache without bound across a long-lived session.
        if map.len() >= 50_000 {
            map.clear();
        }
        map.insert(selector.to_string(), Rc::clone(&parsed));
        parsed
    })
}

pub fn parse_selector_parts(selector: &str) -> Vec<SelectorPart> {
    let chars = selector.chars().collect::<Vec<_>>();
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut paren_depth = 0usize;
    let mut bracket_depth = 0usize;
    let mut quote = None;
    let mut index = 0usize;

    while index < chars.len() {
        let character = chars[index];
        let previous = index
            .checked_sub(1)
            .and_then(|position| chars.get(position))
            .copied();

        if let Some(quote_char) = quote {
            current.push(character);
            if character == quote_char && previous != Some('\\') {
                quote = None;
            }
            index += 1;
            continue;
        }

        match character {
            '"' | '\'' => {
                quote = Some(character);
                current.push(character);
                index += 1;
                continue;
            }
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            '[' => bracket_depth += 1,
            ']' => bracket_depth = bracket_depth.saturating_sub(1),
            '>' | '+' | '~' if paren_depth == 0 && bracket_depth == 0 => {
                push_part(
                    &mut parts,
                    &current,
                    Some(match character {
                        '>' => Combinator::Child,
                        '+' => Combinator::Adjacent,
                        '~' => Combinator::Sibling,
                        _ => unreachable!(),
                    }),
                );
                current.clear();
                index += 1;
                continue;
            }
            _ if character.is_whitespace() && paren_depth == 0 && bracket_depth == 0 => {
                let next_index = skip_whitespace(&chars, index);
                let next = chars.get(next_index).copied();
                if !current.trim().is_empty()
                    && next.is_some_and(|value| !matches!(value, '>' | '+' | '~' | ','))
                {
                    push_part(&mut parts, &current, Some(Combinator::Descendant));
                    current.clear();
                }
                index = next_index;
                continue;
            }
            _ => {}
        }

        current.push(character);
        index += 1;
    }

    push_part(&mut parts, &current, None);
    parts
}

/// Validate a selector for `querySelector` / `querySelectorAll`.
///
/// Real browsers throw `DOMException` / `SyntaxError` for selectors that
/// the CSS parser rejects — including non-standard jQuery/Sizzle
/// pseudo-classes like `:last`, `:eq`, `:visible`, `:has-text`. Libraries
/// such as jQuery catch that error and fall back to their own engine; if
/// we silently return an empty NodeList, that fallback never runs
/// (jScroll's `$("a:last")` is the motivating case).
///
/// Stylesheet matching continues to ignore unknown pseudos (invalid
/// selectors in author CSS are dropped, not fatal) — only the DOM query
/// APIs go through this check.
pub fn validate_query_selector(selector: &str) -> Result<(), String> {
    let trimmed = selector.trim();
    if trimmed.is_empty() {
        return Err("The provided selector is empty.".to_string());
    }
    for group in split_selector_list(trimmed) {
        let group = group.trim();
        if group.is_empty() {
            continue;
        }
        let parts = parse_selector_parts(group);
        if parts.is_empty() {
            return Err(format!("'{selector}' is not a valid selector."));
        }
        for part in &parts {
            validate_query_compound(&part.compound, selector)?;
        }
    }
    Ok(())
}

fn validate_query_compound(compound: &CompoundSelector, selector: &str) -> Result<(), String> {
    for pseudo in &compound.pseudos {
        let name = pseudo.name.to_ascii_lowercase();
        if !is_supported_query_pseudo_class(&name) {
            return Err(format!("'{selector}' is not a valid selector."));
        }
        if matches!(name.as_str(), "is" | "not" | "where" | "has") {
            if let Some(argument) = pseudo.argument.as_deref() {
                // `:has(:not(...))` etc. — recurse so nested jQuery
                // pseudos still throw instead of silently failing.
                let nested = argument.trim();
                if !nested.is_empty() {
                    validate_query_selector(nested)?;
                }
            }
        }
    }
    if let Some(pseudo_element) = &compound.pseudo_element {
        let name = pseudo_element.name.to_ascii_lowercase();
        if !is_supported_query_pseudo_element(&name) {
            return Err(format!("'{selector}' is not a valid selector."));
        }
    }
    Ok(())
}

/// CSS pseudo-classes the querySelector parser accepts. Intentionally a
/// whitelist: anything outside (jQuery `:last` / `:eq` / `:visible` /
/// `:has-text` / `:even` / `:odd` / …) must throw, matching Chrome.
fn is_supported_query_pseudo_class(name: &str) -> bool {
    matches!(
        name,
        // Tree-structural
        "root"
            | "empty"
            | "first-child"
            | "last-child"
            | "only-child"
            | "first-of-type"
            | "last-of-type"
            | "only-of-type"
            | "nth-child"
            | "nth-last-child"
            | "nth-of-type"
            | "nth-last-of-type"
            // Logical / relative
            | "not"
            | "is"
            | "where"
            | "has"
            | "scope"
            // Link / location
            | "link"
            | "visited"
            | "any-link"
            | "local-link"
            | "target"
            | "target-within"
            // User action
            | "hover"
            | "active"
            | "focus"
            | "focus-visible"
            | "focus-within"
            // Form / input
            | "enabled"
            | "disabled"
            | "read-only"
            | "read-write"
            | "placeholder-shown"
            | "default"
            | "checked"
            | "indeterminate"
            | "valid"
            | "invalid"
            | "user-valid"
            | "user-invalid"
            | "in-range"
            | "out-of-range"
            | "required"
            | "optional"
            | "blank"
            | "autofill"
            // Linguistic / direction
            | "lang"
            | "dir"
            // Fullscreen / modal / media
            | "fullscreen"
            | "modal"
            | "picture-in-picture"
            | "playing"
            | "paused"
            | "seeking"
            | "buffering"
            | "stalled"
            | "muted"
            | "volume-locked"
            // Popover / details / dialog
            | "open"
            | "popover-open"
            // Shadow DOM
            | "host"
            | "host-context"
            // Defined custom elements
            | "defined"
            // Time-dimensional (WebVTT)
            | "current"
            | "past"
            | "future"
    )
}

fn is_supported_query_pseudo_element(name: &str) -> bool {
    matches!(
        name,
        "before"
            | "after"
            | "marker"
            | "selection"
            | "first-line"
            | "first-letter"
            | "backdrop"
            | "placeholder"
            | "file-selector-button"
            | "cue"
            | "part"
            | "slotted"
    )
}

pub fn parse_compound(input: &str) -> CompoundSelector {
    let chars = input.chars().collect::<Vec<_>>();
    let mut compound = CompoundSelector::default();
    let mut index = 0usize;

    while index < chars.len() {
        match chars[index] {
            '*' => {
                compound.universal = true;
                index += 1;
            }
            '#' => {
                let end = read_ident(&chars, index + 1);
                compound.id = Some(unescape_css_ident(
                    &chars[index + 1..end].iter().collect::<String>(),
                ));
                index = end;
            }
            '.' => {
                let end = read_ident(&chars, index + 1);
                compound.classes.push(unescape_css_ident(
                    &chars[index + 1..end].iter().collect::<String>(),
                ));
                index = end;
            }
            '[' => {
                let Some(end) = find_closing(&chars, index, '[', ']') else {
                    break;
                };
                compound.attributes.push(parse_attribute(
                    &chars[index + 1..end].iter().collect::<String>(),
                ));
                index = end + 1;
            }
            ':' => {
                let is_pseudo_element = chars.get(index + 1) == Some(&':');
                let name_start = index + if is_pseudo_element { 2 } else { 1 };
                let name_end = read_ident(&chars, name_start);
                let name = chars[name_start..name_end].iter().collect::<String>();
                index = name_end;
                let mut argument = None;
                if chars.get(index) == Some(&'(') {
                    let Some(end) = find_closing(&chars, index, '(', ')') else {
                        break;
                    };
                    argument = Some(
                        chars[index + 1..end]
                            .iter()
                            .collect::<String>()
                            .trim()
                            .to_string(),
                    );
                    index = end + 1;
                }
                if is_pseudo_element {
                    compound.pseudo_element = Some(PseudoSelector { name, argument });
                } else {
                    compound.pseudos.push(PseudoSelector { name, argument });
                }
            }
            character if is_ident_start(character) => {
                let end = read_ident(&chars, index);
                let raw = chars[index..end].iter().collect::<String>();
                let tag_name = raw
                    .rsplit('|')
                    .next()
                    .unwrap_or(raw.as_str())
                    .to_ascii_lowercase();
                compound.tag = Some(unescape_css_ident(&tag_name));
                index = end;
            }
            _ => index += 1,
        }
    }

    compound
}

pub fn parse_attribute(input: &str) -> AttributeSelector {
    let trimmed = input.trim();
    let (without_flag, insensitive) = strip_trailing_attribute_flag(trimmed);
    let chars = without_flag.chars().collect::<Vec<_>>();
    let mut quote = None;
    let mut operator_index = None;
    let mut operator = None;
    let operators = ["~=", "|=", "^=", "$=", "*=", "="];
    let mut index = 0usize;

    while index < chars.len() {
        let character = chars[index];
        let previous = index
            .checked_sub(1)
            .and_then(|position| chars.get(position))
            .copied();
        if let Some(quote_char) = quote {
            if character == quote_char && previous != Some('\\') {
                quote = None;
            }
            index += 1;
            continue;
        }
        if matches!(character, '"' | '\'') {
            quote = Some(character);
            index += 1;
            continue;
        }

        let remainder = chars[index..].iter().collect::<String>();
        if let Some(found) = operators
            .iter()
            .find(|token| remainder.starts_with(**token))
        {
            operator_index = Some(index);
            operator = Some((*found).to_string());
            break;
        }
        index += 1;
    }

    let Some(operator_index) = operator_index else {
        return AttributeSelector {
            name: normalize_attribute_name(trimmed),
            operator: None,
            value: None,
            insensitive,
        };
    };

    let operator = operator.unwrap_or_default();
    let name = chars[..operator_index]
        .iter()
        .collect::<String>()
        .trim()
        .to_string();
    let value_start = operator_index + operator.len();
    let raw_value = chars[value_start..].iter().collect::<String>();

    AttributeSelector {
        name: normalize_attribute_name(&name),
        operator: Some(operator),
        value: Some(strip_quotes(raw_value.trim())),
        insensitive,
    }
}

pub fn matches_nth(index: usize, expression: &str) -> bool {
    if index == 0 {
        return false;
    }
    let text = expression
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect::<String>();

    if text == "odd" {
        return !index.is_multiple_of(2);
    }
    if text == "even" {
        return index.is_multiple_of(2);
    }
    if let Ok(value) = text.parse::<isize>() {
        return value == index as isize;
    }

    let Some(n_position) = text.find('n') else {
        return false;
    };
    let (a_text, rest) = text.split_at(n_position);
    let b_text = &rest[1..];
    let a = match a_text {
        "" | "+" => 1,
        "-" => -1,
        _ => match a_text.parse::<isize>() {
            Ok(value) => value,
            Err(_) => return false,
        },
    };
    let b = if b_text.is_empty() {
        0
    } else {
        match b_text.parse::<isize>() {
            Ok(value) => value,
            Err(_) => return false,
        }
    };

    if a == 0 {
        return index as isize == b;
    }

    let difference = index as isize - b;
    difference / a >= 0 && difference % a == 0
}

fn push_part(parts: &mut Vec<SelectorPart>, text: &str, combinator: Option<Combinator>) {
    let compound_text = text.trim();
    if compound_text.is_empty() {
        if let Some(combinator) = combinator {
            if let Some(last) = parts.last_mut() {
                last.combinator_to_next = Some(combinator);
            }
        }
        return;
    }

    parts.push(SelectorPart {
        compound: parse_compound(compound_text),
        combinator_to_next: combinator,
    });
}

fn split_top_level(input: &str, delimiter: char) -> Vec<String> {
    let chars = input.chars().collect::<Vec<_>>();
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut paren_depth = 0usize;
    let mut bracket_depth = 0usize;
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
            '[' => {
                bracket_depth += 1;
                current.push(character);
            }
            ']' => {
                bracket_depth = bracket_depth.saturating_sub(1);
                current.push(character);
            }
            _ if character == delimiter && paren_depth == 0 && bracket_depth == 0 => {
                parts.push(current);
                current = String::new();
            }
            _ => current.push(character),
        }
    }

    parts.push(current);
    parts
}

fn selector_mentions_scope(selector: &str) -> bool {
    selector.contains(":scope")
}

fn strip_trailing_attribute_flag(input: &str) -> (&str, bool) {
    let trimmed = input.trim_end();
    let Some(last) = trimmed.chars().last() else {
        return ("", false);
    };
    if !matches!(last, 'i' | 'I') {
        return (trimmed, false);
    }

    let without_last = &trimmed[..trimmed.len() - last.len_utf8()];
    if without_last.chars().last().is_some_and(char::is_whitespace) {
        (without_last.trim_end(), true)
    } else {
        (trimmed, false)
    }
}

fn read_ident(chars: &[char], start: usize) -> usize {
    let mut index = start;
    while index < chars.len() && is_ident_char(chars[index]) {
        index += 1;
    }
    index
}

fn is_ident_start(character: char) -> bool {
    character.is_ascii_alphabetic()
        || matches!(character, '_' | '-' | '\\')
        || !character.is_ascii()
}

fn is_ident_char(character: char) -> bool {
    is_ident_start(character) || character.is_ascii_digit() || character == '|'
}

fn skip_whitespace(chars: &[char], start: usize) -> usize {
    let mut index = start;
    while chars
        .get(index)
        .is_some_and(|character| character.is_whitespace())
    {
        index += 1;
    }
    index
}

fn find_closing(chars: &[char], open_index: usize, open: char, close: char) -> Option<usize> {
    let mut depth = 0usize;
    let mut quote = None;

    for index in open_index..chars.len() {
        let character = chars[index];
        let previous = index
            .checked_sub(1)
            .and_then(|position| chars.get(position))
            .copied();

        if let Some(quote_char) = quote {
            if character == quote_char && previous != Some('\\') {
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

fn strip_quotes(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        return trimmed[1..trimmed.len() - 1].to_string();
    }
    trimmed.to_string()
}

fn unescape_css_ident(value: &str) -> String {
    let mut output = String::new();
    let mut chars = value.chars();
    while let Some(character) = chars.next() {
        if character == '\\' {
            if let Some(next) = chars.next() {
                output.push(next);
            }
        } else {
            output.push(character);
        }
    }
    output
}

/// True when an element `id` is a framework-generated token that is reassigned
/// on every render, making it unsafe to embed in a selector an agent will reuse
/// (the captured selector goes stale before the agent acts).
///
/// This is the single source of truth shared by every selector generator
/// (layout snapshots and the engine's interactable/link/form extraction) so
/// the rule stays consistent across the codebase. Recognized forms:
///   - React `useId` classic / Radix / Headless UI: colon-delimited, e.g.
///     `:r0:`, `:R1sq8q6:`, `radix-:r3:`, `headlessui-menu-button-:r0:`.
///   - React 19 `useId` default: guillemet-delimited, e.g. `«r0»`.
///   - Radix v2 / React with an underscore prefix: an `_R_<hash>_` or
///     `_r_<hash>_` segment, e.g. `radix-_R_ib5tj9abqpfivb_-content-features`.
///
/// Stable, hand-authored or semantic ids (arXiv's `2605.06665`, `searchInput`,
/// `nav_main-2`) never carry these markers. A false positive is non-fatal: the
/// caller falls back to a structural `:nth-child` chain, which is still valid.
pub fn is_volatile_framework_id(id: &str) -> bool {
    if id.contains(':') || id.contains('«') || id.contains('»') {
        return true;
    }
    // Detect an `_[rR]_<alnum>` segment (the underscore React/Radix form).
    // Requiring the trailing alphanumeric keeps ordinary words such as
    // `_react_root_` (where `_r` is followed by `e`) from matching.
    let bytes = id.as_bytes();
    for window in bytes.windows(4) {
        if window[0] == b'_'
            && (window[1] == b'R' || window[1] == b'r')
            && window[2] == b'_'
            && window[3].is_ascii_alphanumeric()
        {
            return true;
        }
    }
    false
}

fn normalize_attribute_name(name: &str) -> String {
    name.trim().to_ascii_lowercase()
}

fn data_attribute_to_dataset_key(name: &str) -> String {
    let mut output = String::new();
    let mut uppercase_next = false;
    for character in name.trim_start_matches("data-").chars() {
        if character == '-' {
            uppercase_next = true;
            continue;
        }
        if uppercase_next {
            output.extend(character.to_uppercase());
            uppercase_next = false;
        } else {
            output.push(character);
        }
    }
    output
}

fn add_specificity(left: Specificity, right: Specificity) -> Specificity {
    [left[0] + right[0], left[1] + right[1], left[2] + right[2]]
}

/// Single-pass HTML text escaping into `output` (no intermediate `String`s).
fn push_escaped_text(output: &mut String, value: &str) {
    for ch in value.chars() {
        match ch {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            _ => output.push(ch),
        }
    }
}

/// Single-pass attribute escaping (`&`, `<`, `>`, `"`) into `output`.
fn push_escaped_attribute(output: &mut String, value: &str) {
    for ch in value.chars() {
        match ch {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' => output.push_str("&quot;"),
            _ => output.push(ch),
        }
    }
}

fn is_void_element(tag_name: &str) -> bool {
    matches!(
        tag_name,
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

/// Elements whose text descendants are serialized verbatim per the
/// HTML5 spec. Includes both raw-text (`<script>`, `<style>`) and
/// escapable-raw-text (`<textarea>`, `<title>`) — we treat them all
/// uniformly here because the parser already decoded entities on the
/// way in, so re-encoding on the way out would double-escape.
fn is_raw_text_element(tag_name: &str) -> bool {
    matches!(
        tag_name,
        "script" | "style" | "noscript" | "noframes" | "textarea" | "title" | "xmp" | "iframe"
    )
}

#[cfg(test)]
mod tests {
    use super::{
        calculate_specificity, is_volatile_framework_id, selector_mentions_scope,
        validate_query_selector, DocumentArena, NodeId, NodeKind, ShadowRootMode,
    };

    #[test]
    fn volatile_framework_id_detection() {
        // React useId (classic), Radix, Headless UI — colon-delimited.
        assert!(is_volatile_framework_id(":r0:"));
        assert!(is_volatile_framework_id(":R1sq8q6:"));
        assert!(is_volatile_framework_id("radix-:r3:"));
        assert!(is_volatile_framework_id("headlessui-menu-button-:r5:"));
        // React 19 default delimiters.
        assert!(is_volatile_framework_id("«r0»"));
        // Radix v2 / underscore-prefixed useId.
        assert!(is_volatile_framework_id(
            "radix-_R_ib5tj9abqpfivb_-content-features"
        ));
        assert!(is_volatile_framework_id("_r_1a2b_"));
        // Stable, hand-authored, or semantic ids must be preserved.
        assert!(!is_volatile_framework_id("searchInput"));
        assert!(!is_volatile_framework_id("gh-ac"));
        assert!(!is_volatile_framework_id("__next"));
        assert!(!is_volatile_framework_id("2605.06665"));
        assert!(!is_volatile_framework_id("nav_main-2"));
        assert!(!is_volatile_framework_id("_react_root_"));
    }

    #[test]
    fn script_text_content_with_raw_chars_keeps_raw_chars() {
        let html = r#"<html><body><script>const x = () => a && b;</script></body></html>"#;
        let arena = DocumentArena::parse(html).unwrap();
        let body = arena.body().unwrap();
        let script = arena.children(body)[0];
        let text = arena.text_content(script);
        assert_eq!(text, "const x = () => a && b;");
    }

    #[test]
    fn script_inside_html_with_entities_is_a_chrome_bug_too() {
        // Per HTML spec, <script> content is parsed as raw text — entities
        // are NOT decoded. So this test documents that Chrome behaves the
        // same way and the script body would be a syntax error if executed.
        let html = "<html><body><script>const x = () =&gt; b;</script></body></html>";
        let arena = DocumentArena::parse(html).unwrap();
        let body = arena.body().unwrap();
        let script = arena.children(body)[0];
        let text = arena.text_content(script);
        assert_eq!(text, "const x = () =&gt; b;");
    }

    #[test]
    fn outer_html_does_not_escape_script_or_style_text_content() {
        // Per the HTML5 serialization spec, the descendant text of script
        // and style elements is emitted RAW (no entity escaping). When we
        // pass a parsed page back through innerHTML or outerHTML, the
        // round-trip must not corrupt JavaScript like `a => b` into
        // `a =&gt; b`. Reddit's SSR'd module bodies hit this exactly.
        let html = r#"<html><body><script>const x = () => a && b;</script></body></html>"#;
        let arena = DocumentArena::parse(html).unwrap();
        let body = arena.body().unwrap();
        let script = arena.children(body)[0];
        let serialized = arena.outer_html(script);
        assert_eq!(serialized, "<script>const x = () => a && b;</script>");
    }

    #[test]
    fn parses_html_and_supports_query_selectors() {
        let arena = DocumentArena::parse(
            r#"<!doctype html>
            <html>
              <head><title>Example</title></head>
              <body>
                <main id="app" class="shell app-shell" data-user-id="42">
                  <section class="hero">
                    <p class="copy">First</p>
                    <p class="copy selected" data-state="ready">Second</p>
                    <a href="/docs" rel="next">Docs</a>
                  </section>
                  <ul>
                    <li>One</li>
                    <li>Two</li>
                    <li>Three</li>
                  </ul>
                </main>
              </body>
            </html>"#,
        )
        .unwrap();

        let html = arena.document_element().unwrap();
        let body = arena.body().unwrap();
        let app = arena.query_selector(html, "#app").unwrap();
        let second = arena.query_selector(html, ".selected").unwrap();

        assert_eq!(arena.tag_name(html), Some("html"));
        assert_eq!(arena.tag_name(body), Some("body"));
        assert_eq!(arena.text_content(second), "Second");
        assert_eq!(arena.get_attribute(second, "data-state"), Some("ready"));
        assert_eq!(arena.class_list(app), vec!["shell", "app-shell"]);
        assert_eq!(arena.dataset(app).get("userId"), Some(&"42".to_string()));
        assert_eq!(arena.query_selector_all(html, ".copy").len(), 2);
        assert_eq!(
            arena.query_selector_all(html, "ul > li:nth-child(2)").len(),
            1
        );
        assert_eq!(
            arena.query_selector_all(html, "section.hero a[href]").len(),
            1
        );
        assert_eq!(arena.query_selector_all(html, "p.selected + a").len(), 1);
        assert_eq!(arena.query_selector_all(html, "main:has(a[href])").len(), 1);
        assert_eq!(
            arena.query_selector_all(app, ":scope > section.hero").len(),
            1
        );
        assert!(
            arena.query_selector(html, ".hero::before").is_none(),
            "pseudo-element selectors should not match real elements"
        );
        assert!(arena.matches_pseudo_element_selector(app, "#app::before", "before", html));
        assert!(!arena.matches_pseudo_element_selector(app, "#app::after", "before", html));
    }

    #[test]
    fn serializes_inner_outer_html_and_text_content() {
        let arena = DocumentArena::parse(
            r#"<div id="host" class="card" style="display:flex"><span>One</span><!-- ignore --><span>Two</span></div>"#,
        )
        .unwrap();
        let host = arena.query_selector(arena.document(), "#host").unwrap();

        assert_eq!(arena.style_attribute(host), Some("display:flex"));
        assert_eq!(
            arena.inner_html(host),
            "<span>One</span><!-- ignore --><span>Two</span>"
        );
        assert_eq!(
            arena.outer_html(host),
            "<div id=\"host\" class=\"card\" style=\"display:flex\"><span>One</span><!-- ignore --><span>Two</span></div>"
        );
        assert_eq!(arena.text_content(host), "OneTwo");
    }

    #[test]
    fn supports_mutations_cloning_and_inner_html_replacement() {
        let mut arena =
            DocumentArena::parse("<div id=\"root\"><p>One</p><p>Three</p></div>").unwrap();
        let root = arena.query_selector(arena.document(), "#root").unwrap();
        let second = arena.create_element("p");
        let second_text = arena.create_text("Two");
        arena.append_child(second, second_text).unwrap();
        let third = arena.query_selector(root, "p:last-child").unwrap();
        arena.insert_before(root, second, Some(third)).unwrap();

        let clone = arena.clone_node(second, true);
        arena.append_child(root, clone).unwrap();
        arena.set_attribute(clone, "data-clone", "true").unwrap();
        arena.remove_child(root, third).unwrap();
        arena
            .set_inner_html(clone, "<strong>Two clone</strong>")
            .unwrap();

        assert_eq!(arena.query_selector_all(root, "p").len(), 3);
        assert_eq!(
            arena.outer_html(root),
            "<div id=\"root\"><p>One</p><p>Two</p><p data-clone=\"true\"><strong>Two clone</strong></p></div>"
        );

        let first = arena.query_selector(root, "p:first-child").unwrap();
        arena
            .set_outer_html(
                first,
                "<span id=\"first\">One replaced</span><em>Extra</em>",
            )
            .unwrap();
        assert_eq!(
            arena.outer_html(root),
            "<div id=\"root\"><span id=\"first\">One replaced</span><em>Extra</em><p>Two</p><p data-clone=\"true\"><strong>Two clone</strong></p></div>"
        );
    }

    #[test]
    fn indexed_selectors_track_attribute_mutations_and_tree_order() {
        let mut arena = DocumentArena::parse(
            r#"<div id="root">
                <section id="dup" class="card old"></section>
                <aside><section id="dup" class="card fresh"></section></aside>
              </div>"#,
        )
        .unwrap();
        let root = arena.query_selector(arena.document(), "#root").unwrap();
        let first = arena.query_selector(root, ".old").unwrap();
        let second = arena.query_selector(root, ".fresh").unwrap();

        assert_eq!(arena.query_selector(root, "#dup"), Some(first));
        assert_eq!(
            arena.query_selector_all(root, "section.card"),
            vec![first, second]
        );

        arena.remove_attribute(first, "id");
        arena.set_attribute(first, "class", "card").unwrap();
        arena
            .set_attribute(second, "class", "card promoted")
            .unwrap();

        assert_eq!(arena.query_selector(root, "#dup"), Some(second));
        assert_eq!(arena.query_selector_all(root, ".old"), Vec::<NodeId>::new());
        assert_eq!(arena.query_selector_all(root, ".promoted"), vec![second]);
    }

    #[test]
    fn indexed_selectors_respect_detached_and_shadow_scopes() {
        let mut arena = DocumentArena::parse(
            r#"<div id="root"><section id="kept"></section><section id="removed"><b class="inside"></b></section></div>"#,
        )
        .unwrap();
        let root = arena.query_selector(arena.document(), "#root").unwrap();
        let removed = arena.query_selector(root, "#removed").unwrap();
        arena.remove_child(root, removed).unwrap();

        assert!(arena.query_selector(arena.document(), ".inside").is_none());
        assert_eq!(
            arena.query_selector_all(removed, ".inside").len(),
            1,
            "detached subtrees remain queryable from their own root"
        );

        let host = arena.create_element("article");
        arena.append_child(root, host).unwrap();
        let shadow_root = arena.attach_shadow(host, ShadowRootMode::Open).unwrap();
        arena
            .set_inner_html(shadow_root, "<span class=\"inside-shadow\"></span>")
            .unwrap();

        assert!(arena
            .query_selector(arena.document(), ".inside-shadow")
            .is_none());
        assert_eq!(
            arena
                .query_selector_all(shadow_root, ".inside-shadow")
                .len(),
            1
        );
    }

    #[test]
    fn indexed_selectors_match_full_tree_walk_for_seeded_selectors() {
        let mut arena = DocumentArena::parse(
            r#"<main id="root">
                <article id="a" class="card selected" data-kind="primary">
                  <h2 class="title">A</h2>
                  <a class="cta" href="/a">Go</a>
                </article>
                <article id="b" class="card" data-kind="secondary">
                  <h2 class="title muted">B</h2>
                </article>
                <section class="card selected">
                  <span class="title">C</span>
                </section>
              </main>"#,
        )
        .unwrap();
        let root = arena.query_selector(arena.document(), "#root").unwrap();
        let selected = arena.query_selector(root, "article.selected").unwrap();
        let extra = arena.create_element("aside");
        arena.set_attribute(extra, "id", "extra").unwrap();
        arena
            .set_attribute(extra, "class", "card selected")
            .unwrap();
        arena.append_child(root, extra).unwrap();
        arena
            .set_attribute(selected, "class", "card selected promoted")
            .unwrap();

        for selector in [
            "#a",
            ".selected",
            "article.card",
            ".card .title",
            "article.selected > .title",
            "article, section.selected, #extra",
            ".promoted:has(.cta)",
            "main > .card:nth-child(4)",
            ".selected:not(section)",
        ] {
            let indexed = arena.query_selector_all(root, selector);
            let full_walk = arena
                .traverse_elements(root, selector_mentions_scope(selector), false, false)
                .into_iter()
                .filter(|node| arena.matches_selector(*node, selector, root))
                .collect::<Vec<_>>();
            assert_eq!(indexed, full_walk, "selector {selector}");
        }
    }

    #[test]
    fn keeps_shadow_roots_scoped_to_the_host() {
        let mut arena =
            DocumentArena::parse("<div id=\"host\"><span id=\"light\">Light</span></div>").unwrap();
        let host = arena.query_selector(arena.document(), "#host").unwrap();
        let shadow_root = arena.attach_shadow(host, ShadowRootMode::Open).unwrap();
        arena
            .set_inner_html(shadow_root, "<button id=\"inside\">Shadow</button>")
            .unwrap();

        assert!(arena.query_selector(arena.document(), "#inside").is_none());
        assert!(arena.query_selector(shadow_root, "#inside").is_some());
        assert_eq!(arena.shadow_root(host), Some(shadow_root));
        // Agent pierce finds open-shadow content; closed stays hidden.
        assert!(arena
            .query_selector_pierce_open_shadow(arena.document(), "#inside")
            .is_some());
        let closed = arena
            .attach_shadow(
                arena.query_selector(arena.document(), "#light").unwrap(),
                ShadowRootMode::Closed,
            )
            .unwrap();
        arena
            .set_inner_html(closed, "<button id=\"closed-btn\">X</button>")
            .unwrap();
        assert!(arena
            .query_selector_pierce_open_shadow(arena.document(), "#closed-btn")
            .is_none());
    }

    #[test]
    fn calculates_specificity_for_realistic_selectors() {
        assert_eq!(
            calculate_specificity("#app .item[data-kind='x']"),
            [1, 2, 0]
        );
        assert_eq!(calculate_specificity(":where(main > .item)"), [0, 0, 0]);
        assert_eq!(calculate_specificity("article:has(> .cta)"), [0, 1, 1]);
    }

    #[test]
    fn appends_children_in_order() {
        let mut arena = DocumentArena::default();
        let html = arena.create_node(NodeKind::Element {
            tag_name: "html".to_string(),
        });
        let body = arena.create_node(NodeKind::Element {
            tag_name: "body".to_string(),
        });

        arena.append_child(arena.document(), html).unwrap();
        arena.append_child(html, body).unwrap();

        assert_eq!(arena.children(arena.document()), vec![html]);
        assert_eq!(arena.children(html), vec![body]);
    }

    #[test]
    fn validate_query_selector_rejects_jquery_pseudos() {
        // Non-standard jQuery/Sizzle pseudos must fail validation so
        // querySelectorAll can throw — matching Chrome, which lets
        // Sizzle catch the error and fall back.
        for selector in [
            "a:last",
            "a:first",
            "li:eq(2)",
            "div:visible",
            "div:hidden",
            "li:even",
            "li:odd",
            "a:has-text('more')",
            "input:text",
            "button:selected",
        ] {
            assert!(
                validate_query_selector(selector).is_err(),
                "expected {selector:?} to be rejected"
            );
        }
    }

    #[test]
    fn validate_query_selector_accepts_standard_css() {
        for selector in [
            "a",
            "a:last-child",
            "a:first-child",
            "li:nth-child(2n+1)",
            "li:nth-child(odd)",
            "div:not(.x)",
            "main:has(a[href])",
            "a:hover",
            "input:checked",
            ".hero::before",
            ":scope > section",
        ] {
            assert!(
                validate_query_selector(selector).is_ok(),
                "expected {selector:?} to be accepted"
            );
        }
    }
}
