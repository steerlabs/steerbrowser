pub mod captcha;

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum RuntimeMode {
    #[default]
    EdgeEmulated,
    Native,
    Oracle,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityDescriptor {
    pub status: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub selector: String,
    pub href: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Form {
    pub selector: String,
    pub action: String,
    pub method: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Interactable {
    pub selector: Option<String>,
    pub tag_name: String,
    pub role: Option<String>,
    pub text: String,
    pub action: String,
    /// Resolved href for anchor elements. Surfaced here so an agent
    /// scanning `interactables` can dispatch via `{type:"click",href:...}`
    /// without a separate `extraction.links` lookup. `None` for non-anchor
    /// elements and for anchors whose href can't be resolved against the
    /// page base URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PageExtraction {
    pub title: String,
    pub text: String,
    pub html: String,
    #[serde(default)]
    pub links: Vec<Link>,
    #[serde(default)]
    pub forms: Vec<Form>,
    #[serde(default)]
    pub meta: BTreeMap<String, String>,
    #[serde(default)]
    pub interactables: Vec<Interactable>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkEntry {
    pub url: String,
    pub method: String,
    pub status: u16,
    /// The response body came from the browser-context HTTP cache, so no
    /// response bytes were transferred for this request.
    #[serde(default, skip_serializing_if = "is_false")]
    pub from_http_cache: bool,
    /// Encoded response entity bytes transferred on the wire. Kept out of
    /// the compact observation JSON, but retained in the protocol projection
    /// so CDP can expose browser-compatible encodedDataLength values even
    /// after response bodies have been discarded.
    #[serde(skip)]
    pub encoded_data_length: usize,
    /// Final response application protocol retained for CDP projection.
    #[serde(skip)]
    pub protocol: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_type: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub request_headers: BTreeMap<String, Vec<String>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub response_headers: BTreeMap<String, Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(default)]
    pub base64_encoded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_post_data: Option<String>,
    /// Exact request entity bytes retained for protocol consumers. This is
    /// intentionally excluded from the public JSON observation shape:
    /// `request_post_data` remains the compact, backwards-compatible text
    /// projection while CDP's `postDataEntries[].bytes` can stay lossless.
    #[serde(skip)]
    pub request_post_data_bytes: Option<Arc<[u8]>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_text: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub redirects: Vec<NetworkRedirect>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRedirect {
    pub url: String,
    pub method: String,
    pub status: u16,
    /// Encoded entity bytes attributed to this redirect hop.
    #[serde(skip)]
    pub encoded_data_length: usize,
    /// Actual application protocol negotiated for this redirect hop.
    #[serde(skip)]
    pub protocol: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub request_headers: BTreeMap<String, Vec<String>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub response_headers: BTreeMap<String, Vec<String>>,
    /// Exact entity bytes sent on this redirect hop. Kept out of the compact
    /// observation JSON while allowing CDP to populate postDataEntries
    /// without copying bodies into every redirect record.
    #[serde(skip)]
    pub request_post_data_bytes: Option<Arc<[u8]>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkLog {
    #[serde(default)]
    pub entries: Vec<NetworkEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebSocketEntry {
    pub request_id: String,
    pub event_type: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub request_headers: BTreeMap<String, Vec<String>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub response_headers: BTreeMap<String, Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opcode: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebSocketLog {
    #[serde(default)]
    pub entries: Vec<WebSocketEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VisualCapture {
    pub width: u32,
    pub height: u32,
    pub scale: f32,
    pub format: String,
}

impl Default for VisualCapture {
    fn default() -> Self {
        Self {
            width: 1280,
            height: 720,
            scale: 1.0,
            format: "svg".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HitTarget {
    pub selector: Option<String>,
    pub tag_name: String,
    pub role: Option<String>,
    pub text: String,
    pub action: String,
    pub rect: Rect,
    pub visible: bool,
    pub actionable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VisualSnapshot {
    pub snapshot_id: String,
    pub capture: VisualCapture,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub svg: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub png: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub png_byte_length: Option<usize>,
    #[serde(default)]
    pub hit_targets: Vec<HitTarget>,
}

/// Summary of how page-level script loading concluded for an observation.
/// Lets AI agents reason about whether they're seeing a fully-hydrated page
/// or one where async/deferred scripts were still in flight when the engine
/// returned, so they can choose to wait + re-observe before acting.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScriptSkipDetail {
    /// Bounded diagnostic URL or inline-script pseudo URL.
    pub url: String,
    /// Stable engine reason such as `oversized-low-value` or `fetch-error`.
    pub reason: String,
    /// Script source byte length when known.
    pub bytes: usize,
    /// Discovery phase: `blocking`, `deferred`, `async`, or `unknown`.
    pub phase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScriptLoadSummary {
    /// Total `<script>` tags present on the page.
    pub total: usize,
    /// Inline + blocking external scripts that ran to completion before the
    /// engine reached `interactive`.
    pub executed: usize,
    /// Scripts the engine intentionally did not execute after discovering them
    /// (budget exhausted, oversized source, unavailable runtime, or fetch
    /// failure). Kept separate from `blocked` so agents can distinguish policy
    /// refusal from engine-side scheduling limits.
    pub skipped: usize,
    /// Scripts that were attempted but threw or failed inside V8. Details live
    /// in runtime diagnostics `scriptErrors`; this count is kept in the cheap
    /// script-load summary so agents do not mistake a thrown entry chunk for a
    /// settled page.
    #[serde(default)]
    pub failed: usize,
    /// Subset of `failed` whose URL matched a known low-value pattern
    /// (analytics, ads, tracking, error-reporting). Real-world hub pages
    /// (Amazon, Walmart, news sites) routinely ship 2–3 tracking script
    /// failures while the entire functional page renders fine. Pre-fix
    /// any failure escalated `hydration.status` to "script-errors" with
    /// recommendedAction="inspect-script-load", which spooked
    /// well-behaved agents into bailing on perfectly usable pages.
    /// Counting low-value failures separately lets the hydration
    /// summary distinguish "essential script failed → page may be
    /// unusable" from "tracking pixel failed → ignore."
    #[serde(default)]
    pub failed_low_value: usize,
    /// Async/deferred scripts whose fetches are still in flight; the engine
    /// keeps them alive in the background and a follow-up call to
    /// `page.processPendingScripts` (or any subsequent observe loop) can
    /// drain ones that have since completed.
    pub pending: usize,
    /// Scripts blocked by CSP (or otherwise refused) — surfaced so agents can
    /// see whether content was withheld by policy.
    pub blocked: usize,
    /// ES module loads (dynamic `import()` and `<script
    /// type="module">`) that failed for any reason: CSP denial,
    /// fetch error, non-2xx response, unsupported scheme. Folded
    /// into `agentNext.hydration.failed` so agents stop seeing
    /// `settled` while a SPA's module graph silently broke.
    #[serde(default)]
    pub module_loads_failed: usize,
    /// Bounded details for the first skipped scripts. This is intentionally
    /// diagnostic metadata, not script source, so observations stay compact.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skipped_details: Vec<ScriptSkipDetail>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageObservation {
    pub url: Option<String>,
    pub title: String,
    #[serde(default)]
    pub history: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extraction: Option<PageExtraction>,
    #[serde(default)]
    pub interactables: Vec<Interactable>,
    pub accessibility: String,
    pub markdown: String,
    #[serde(default)]
    pub capabilities: BTreeMap<String, CapabilityDescriptor>,
    pub runtime_mode: RuntimeMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visual: Option<VisualSnapshot>,
    #[serde(default)]
    pub script_load: ScriptLoadSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JsonRpcRequest {
    #[serde(default)]
    pub jsonrpc: Option<String>,
    #[serde(default)]
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JsonRpcErrorObject {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    pub id: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcErrorObject>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SabpDescribe {
    pub protocol: String,
    pub version: String,
    pub capabilities: BTreeMap<String, CapabilityDescriptor>,
    pub methods: Vec<String>,
}

pub fn sabp_methods() -> Vec<String> {
    [
        "session.create",
        "session.list",
        "session.get",
        "session.close",
        "page.navigate",
        "page.reload",
        "page.retry",
        "page.recover",
        "page.observe",
        "page.agentState",
        "page.agentNext",
        "page.challengeHandoff",
        "page.extract",
        "page.visual",
        "page.waitFor",
        "computer.screenshot",
        "computer.act",
        "computer.observe",
        "computer.trace",
        "computer.reset",
        "page.resolve",
        "page.act",
        "page.actBatch",
        "page.processPendingScripts",
        "runtime.evaluate",
        "runtime.diagnostics",
        "network.getLog",
        "network.setExtraHTTPHeaders",
        "storage.getCookies",
        "storage.setCookies",
        "dialog.list",
        "dialog.setHandler",
        "clipboard.read",
        "clipboard.write",
        "page.windowOpens",
        "oracle.available",
        "oracle.screenshot",
        "oracle.evaluate",
    ]
    .into_iter()
    .map(str::to_string)
    .collect()
}

pub fn default_capabilities() -> BTreeMap<String, CapabilityDescriptor> {
    let mut capabilities = BTreeMap::new();
    capabilities.insert(
        "runtime".to_string(),
        CapabilityDescriptor {
            status: "native".to_string(),
            description:
                "Rust-native browser runtime with SABP-compatible navigation, extraction, JavaScript, and visual rendering."
                    .to_string(),
            notes: vec![
                "HTML parsing, CSS cascade, layout, paint, PNG rasterization, persistent V8 execution, and SABP server routing are active."
                    .to_string(),
                "Network requests use the native TLS/HTTP client with Chrome-leaning headers, cookie jar support, and HTTP/2 window tuning."
                    .to_string(),
            ],
        },
    );
    capabilities
}

pub fn describe_payload() -> SabpDescribe {
    SabpDescribe {
        protocol: "SABP".to_string(),
        version: "0.1.0".to_string(),
        capabilities: default_capabilities(),
        methods: sabp_methods(),
    }
}

pub fn empty_extraction(url: Option<&str>) -> PageExtraction {
    PageExtraction {
        html: url
            .map(|value| {
                format!(
                    "<!doctype html><html><head><title></title></head><body data-url=\"{value}\"></body></html>"
                )
            })
            .unwrap_or_default(),
        ..PageExtraction::default()
    }
}

#[cfg(test)]
mod tests {
    use super::{describe_payload, sabp_methods, RuntimeMode};

    #[test]
    fn sabp_catalog_contains_navigation_and_pending_script_drain() {
        let methods = sabp_methods();
        assert!(methods.iter().any(|method| method == "page.navigate"));
        assert!(methods.iter().any(|method| method == "page.retry"));
        assert!(methods.iter().any(|method| method == "page.recover"));
        assert!(methods.iter().any(|method| method == "page.agentState"));
        assert!(methods.iter().any(|method| method == "page.agentNext"));
        assert!(methods
            .iter()
            .any(|method| method == "page.challengeHandoff"));
        assert!(methods.iter().any(|method| method == "page.actBatch"));
        assert!(methods
            .iter()
            .any(|method| method == "page.processPendingScripts"));
        assert!(methods.iter().any(|method| method == "page.waitFor"));
        assert!(methods.iter().any(|method| method == "runtime.diagnostics"));
        assert!(methods.iter().any(|method| method == "dialog.list"));
        assert!(methods.iter().any(|method| method == "dialog.setHandler"));
        assert!(methods.iter().any(|method| method == "clipboard.read"));
        assert!(methods.iter().any(|method| method == "clipboard.write"));
        assert!(methods.iter().any(|method| method == "page.windowOpens"));
    }

    #[test]
    fn describe_payload_defaults_to_native_runtime_capability() {
        let describe = describe_payload();
        assert_eq!(describe.protocol, "SABP");
        assert!(describe.capabilities.contains_key("runtime"));
    }

    #[test]
    fn runtime_mode_serializes_kebab_case() {
        let mode = serde_json::to_string(&RuntimeMode::EdgeEmulated).unwrap();
        assert_eq!(mode, "\"edge-emulated\"");
    }
}
