//! ES module loader for the steer V8 runtime.
//!
//! `deno_core` ships a `NoopModuleLoader` by default, which silently
//! fails every `import()` and every `<script type="module">`. That
//! left modern SSR shells (SvelteKit, Next.js app-router, Astro)
//! refusing to hydrate inside the engine — `crates.io`, `vercel.com`,
//! and any site that ships its entrypoint as `<script type="module"
//! src="…/start-…js">` would parse the HTML, refuse the import, and
//! leave the page as a static skeleton.
//!
//! [`SteerModuleLoader`] plugs into `RuntimeOptions::module_loader`
//! and routes module fetches back through the engine's HTTP client
//! (the existing `JsFetchCallback` / `op_fetch` path), so module
//! requests get the same Chrome-shaped TLS + h2 + cookie jar the rest
//! of the page sees. Resolved sources are cached for the life of the
//! isolate so a deep import graph isn't re-fetched on every dynamic
//! `import()`.
//!
//! # CSP
//!
//! Module loading is gated by Content-Security-Policy `script-src` /
//! `script-src-elem` / `default-src` per CSP3 §6.4.2. Inline modules
//! also support `'sha256-…'` / `'sha384-…'` / `'sha512-…'` matching;
//! external modules check the resolved URL against allowed origins.
//! When the policy denies a module the loader returns
//! `ModuleLoaderError` and the import rejects with a TypeError, which
//! is exactly how Chromium surfaces it.
//!
//! # Settle-loop integration
//!
//! Each in-flight load increments `pending_load_count`; the engine's
//! settle loop reads this count alongside JS-land's
//! `__steerPendingResourceLoadCount` to decide whether the page has
//! quiesced. Without this hook, `import()`-driven hydration would
//! complete *after* the engine declared the page settled, leaving
//! agents with a half-mounted DOM.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;

use anyhow::Result;
use deno_core::error::ModuleLoaderError;
use deno_core::{
    ModuleLoadOptions, ModuleLoadReferrer, ModuleLoadResponse, ModuleLoader, ModuleSource,
    ModuleSourceCode, ModuleSpecifier, ModuleType, ResolutionKind,
};
use deno_error::JsErrorBox;
use futures::future::{BoxFuture, Shared};
use futures::FutureExt;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sha2::{Digest as Sha2Digest, Sha256, Sha384, Sha512};

use crate::{JsFetchRequest, JsFetchResponse};

type FetchFn = Arc<dyn Fn(JsFetchRequest) -> Result<JsFetchResponse> + Send + Sync>;
type SharedFetchFuture =
    Shared<BoxFuture<'static, std::result::Result<Arc<RemoteModuleFetch>, String>>>;

/// Maximum number of resolved module sources cached in memory. Past
/// this limit the oldest entries are evicted in insertion order.
/// Sized to fit a fully-hydrated SPA module graph (Next.js / Vercel
/// dashboards routinely ship ~150 chunks); SvelteKit shells are an
/// order of magnitude smaller.
const MODULE_CACHE_CAPACITY: usize = 512;

/// Per-load CSP digest source — module bytes hashed before they're
/// returned to V8, so we can match `'sha256-…'` / `'sha384-…'` /
/// `'sha512-…'` per CSP3 §6.4.2.3.1.
#[derive(Debug, Clone, Copy)]
pub enum CspDigestKind {
    Sha256,
    Sha384,
    Sha512,
}

#[derive(Debug, Clone, Default)]
pub struct CspModulePolicy {
    pub script_src: Vec<String>,
    pub script_src_elem: Vec<String>,
    pub default_src: Vec<String>,
    pub allowed_hashes: Vec<(CspDigestKind, String)>,
    pub page_origin: Option<String>,
    pub enforced: bool,
}

impl CspModulePolicy {
    fn is_open(&self) -> bool {
        if !self.enforced {
            return true;
        }
        self.script_src.is_empty()
            && self.script_src_elem.is_empty()
            && self.default_src.is_empty()
            && self.allowed_hashes.is_empty()
    }

    fn allows_external(&self, url: &str) -> bool {
        if self.is_open() {
            return true;
        }
        let directive = if !self.script_src_elem.is_empty() {
            &self.script_src_elem
        } else if !self.script_src.is_empty() {
            &self.script_src
        } else {
            &self.default_src
        };
        if directive.is_empty() {
            return true;
        }
        if directive.iter().any(|src| src == "*") {
            return true;
        }
        // CSP3 'strict-dynamic': if a script-src lists `'strict-dynamic'`,
        // the URL allowlist is intentionally ignored for any script that
        // was loaded via DOM API or `import(…)` — those scripts inherit
        // trust from whatever nonce/hash-trusted script issued the load.
        // The module loader's `load()` is *by definition* a dynamic load
        // (V8 host-import callback), so an external module reaching this
        // point already satisfies strict-dynamic's "loaded by a trusted
        // script" precondition. Pre-fix, Reddit (and any modern site that
        // ships `script-src 'self' 'strict-dynamic' 'nonce-…'`) had every
        // dynamic module rejected — `redditstatic.com/shreddit/*.js`,
        // Twitter's runtime chunks, GitHub's PJAX router, anything code-
        // split. Real Chrome's CSP enforcement applies the same
        // pass-through here.
        // [W3C CSP3 §6.5.2 "strict-dynamic" — script source list parsing]
        if directive
            .iter()
            .any(|src| src.eq_ignore_ascii_case("'strict-dynamic'"))
        {
            return true;
        }
        for source in directive {
            let lower = source.to_ascii_lowercase();
            if lower == "'self'" {
                if let Some(origin) = self.page_origin.as_deref() {
                    if url_matches_origin(url, origin) {
                        return true;
                    }
                }
                continue;
            }
            if lower == "'none'" {
                return false;
            }
            if lower.starts_with("https:") || lower.starts_with("http:") {
                if url.starts_with(source) || url_matches_source(url, source) {
                    return true;
                }
                continue;
            }
            // CSP3 scheme-only sources like `https:` (no `//`) — the
            // host allowlist boils down to "any URL of that scheme."
            // Without this branch, sites that ship `script-src https:`
            // (common in CSPs report-only or "default permissive but
            // no http/data:") would have every module reject.
            if lower == "https:" {
                if url.starts_with("https://") {
                    return true;
                }
                continue;
            }
            if lower == "http:" {
                if url.starts_with("http://") {
                    return true;
                }
                continue;
            }
            if url_matches_source(url, source) {
                return true;
            }
        }
        false
    }

    fn allows_inline_with_hash(&self, source: &[u8]) -> bool {
        if self.is_open() {
            return true;
        }
        if self.allowed_hashes.is_empty() {
            return false;
        }
        for (kind, expected) in &self.allowed_hashes {
            let actual = match kind {
                CspDigestKind::Sha256 => base64_standard(&Sha256::digest(source)),
                CspDigestKind::Sha384 => base64_standard(&Sha384::digest(source)),
                CspDigestKind::Sha512 => base64_standard(&Sha512::digest(source)),
            };
            if normalise_b64(&actual) == normalise_b64(expected) {
                return true;
            }
        }
        false
    }
}

fn base64_standard(bytes: &[u8]) -> String {
    use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
    use base64::Engine as _;
    BASE64_STANDARD.encode(bytes)
}

fn normalise_b64(value: &str) -> String {
    let trimmed = value.trim_end_matches('=');
    trimmed.replace('-', "+").replace('_', "/")
}

fn url_matches_origin(url: &str, origin: &str) -> bool {
    let parsed = match Url::parse(url) {
        Ok(u) => u,
        Err(_) => return false,
    };
    let origin_parsed = match Url::parse(origin) {
        Ok(u) => u,
        Err(_) => return false,
    };
    parsed.scheme() == origin_parsed.scheme()
        && parsed.host_str() == origin_parsed.host_str()
        && parsed.port_or_known_default() == origin_parsed.port_or_known_default()
}

fn url_matches_source(url: &str, source: &str) -> bool {
    let parsed = match Url::parse(url) {
        Ok(u) => u,
        Err(_) => return false,
    };
    let host = match parsed.host_str() {
        Some(h) => h,
        None => return false,
    };
    if let Some(stripped) = source.strip_prefix("*.") {
        return host == stripped || host.ends_with(&format!(".{stripped}"));
    }
    let normalized = source
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/');
    host == normalized
}

/// Inferred MIME → ES `ModuleType` mapping. `application/json` is the
/// only first-class non-JS module type ES2025 supports without import
/// attributes. WebAssembly is treated as JS-equivalent for now (V8
/// surfaces it through `WebAssembly.compileStreaming`), which the
/// loader will not be asked to source — the few sites that ship raw
/// `.wasm` modules go through `fetch()` instead.
fn module_type_from_content_type(content_type: &str) -> ModuleType {
    let lower = content_type.to_ascii_lowercase();
    if lower.starts_with("application/json")
        || lower.starts_with("text/json")
        || lower == "application/manifest+json"
    {
        ModuleType::Json
    } else {
        ModuleType::JavaScript
    }
}

/// True if `content_type` is a JavaScript MIME type per the HTML spec
/// `#javascript-mime-type-essence-match` definition. Per HTML §"Fetch
/// a single module script", a module load MUST be aborted with a
/// network error if the response's MIME type isn't a JavaScript or
/// JSON MIME type. Pre-fix, when a dynamic `import(url)` resolved to
/// the page HTML (Reddit subreddit URLs, DuckDuckGo SERP URLs), our
/// loader handed the HTML body to V8 as a module, which threw
/// `SyntaxError: Unexpected token '<'` at line 2 of the page itself.
/// The agent then saw a script-error that wasn't a real script
/// failure — it was a contract mismatch the loader should have
/// caught up front.
fn is_javascript_mime_type(content_type: &str) -> bool {
    let lower = content_type.to_ascii_lowercase();
    let essence = lower.split(';').next().unwrap_or("").trim();
    matches!(
        essence,
        "text/javascript"
            | "application/javascript"
            | "application/x-javascript"
            | "application/ecmascript"
            | "text/ecmascript"
            | "text/javascript1.0"
            | "text/javascript1.1"
            | "text/javascript1.2"
            | "text/javascript1.3"
            | "text/javascript1.4"
            | "text/javascript1.5"
            | "text/jscript"
            | "text/livescript"
            | "text/x-ecmascript"
            | "text/x-javascript"
    )
}

fn is_json_mime_type(content_type: &str) -> bool {
    let lower = content_type.to_ascii_lowercase();
    let essence = lower.split(';').next().unwrap_or("").trim();
    essence == "application/json"
        || essence == "text/json"
        || essence == "application/manifest+json"
        || essence.ends_with("+json")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleLoadDiagnostic {
    pub url: String,
    pub kind: String,
    pub bytes: usize,
    pub from_cache: bool,
    pub status_code: Option<u16>,
    pub denied_reason: Option<String>,
}

struct CacheEntry {
    code: Arc<[u8]>,
    module_type: ModuleType,
}

/// Immutable network result shared by every concurrent importer. Keeping the
/// source bytes behind an `Arc` is important: `futures::Shared` clones its
/// output for each waiter, and cloning a `Vec<u8>` would otherwise multiply
/// the peak memory cost of large application chunks.
struct RemoteModuleFetch {
    ok: bool,
    status: u16,
    headers: BTreeMap<String, Vec<String>>,
    body: Arc<[u8]>,
}

/// Fetch credentials mode inherited by every request in one module graph.
/// HTML module scripts default to `same-origin`; an explicit
/// `crossorigin="use-credentials"` selects `include` for the root and all of
/// its static/dynamic dependencies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModuleCredentialsMode {
    SameOrigin,
    Include,
}

impl ModuleCredentialsMode {
    fn as_fetch_value(self) -> &'static str {
        match self {
            Self::SameOrigin => "same-origin",
            Self::Include => "include",
        }
    }
}

/// Keeps the engine's cross-thread pending-module count correct even when a
/// navigation timeout drops an in-flight async loader future. The underlying
/// blocking HTTP task may finish later, but it no longer owns live runtime
/// work once deno_core has cancelled its module load.
struct PendingModuleLoadGuard {
    count: Arc<AtomicUsize>,
}

impl PendingModuleLoadGuard {
    fn begin(count: Arc<AtomicUsize>) -> Self {
        count.fetch_add(1, Ordering::Relaxed);
        Self { count }
    }
}

impl Drop for PendingModuleLoadGuard {
    fn drop(&mut self) {
        self.count.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Fetches modules over HTTP via the engine's existing fetch path,
/// caches the result, and enforces CSP per request.
pub struct SteerModuleLoader {
    fetch: FetchFn,
    cache: Rc<RefCell<HashMap<String, CacheEntry>>>,
    cache_order: Rc<RefCell<Vec<String>>>,
    /// Canonical in-flight source fetches keyed by absolute module URL.
    ///
    /// deno_core can ask the loader for the same shared dependency from
    /// several concurrent dynamic-import graphs before the completed-source
    /// cache is populated. A browser performs one module fetch for that URL
    /// and shares the result. Without this map, large Vite/React graphs issued
    /// many identical HTTP/2 streams, wasting bandwidth and occasionally
    /// provoking CDN GOAWAY(PROTOCOL_ERROR) responses.
    in_flight_fetches: Rc<RefCell<HashMap<String, SharedFetchFuture>>>,
    pending_load_count: Arc<AtomicUsize>,
    /// Monotonic counter: incremented on every `load()` invocation,
    /// never decremented. The engine snapshots this around each
    /// page-script execution to decide whether the script triggered
    /// any module-loader activity (and so whether the runtime is
    /// "agent-relevant" and warrants a settle pass). The async pending
    /// count accurately covers remote HTTP, but there is still a
    /// resolve→load scheduling gap before that future exists. This
    /// monotonic counter preserves the durable "modules were touched"
    /// activity signal across that gap and across cache hits.
    total_loads_started: Arc<AtomicU64>,
    /// Monotonic counter of `resolve()` calls. V8 invokes
    /// `host_import_module_dynamically_callback` the *instant* the
    /// page script hits `import(…)` and deno_core routes that through
    /// our `resolve()` synchronously — long before it gets around
    /// to calling `load()` on the next event-loop tick. The counter
    /// is an *activity signal only*: any positive delta against a
    /// prior snapshot means V8 either initiated a new dyn import or
    /// walked into a static-import edge it hadn't seen, which is
    /// enough to tell the engine "the module pipeline is still doing
    /// work, keep pumping". It must NOT be used as a "pending count":
    /// one cache-hit module can fire `resolve()` many times (every
    /// importer edge calls it) while `load()` is dispatched once for
    /// the unique specifier, so subtracting the two diverges over the
    /// life of the page. The correct "is the event loop idle"
    /// predicate is deno_core's own `run_event_loop()` returning
    /// `Poll::Ready(Ok(()))`, which the engine already drives every
    /// settle iteration.
    total_resolves_started: Arc<AtomicU64>,
    /// Monotonic counter of module-load failures. Increments when a
    /// load is denied by CSP, the fetch returns non-2xx, or the
    /// underlying network call errors. Surfaced via `denied_count()`
    /// so the engine can populate `hydration.failed` and stop
    /// reporting `settled` while modules are silently broken.
    total_loads_failed: Arc<AtomicU64>,
    csp: RefCell<CspModulePolicy>,
    diagnostics: Rc<RefCell<Vec<ModuleLoadDiagnostic>>>,
    /// Synthetic prefetched sources keyed by their synthetic
    /// specifier. The engine populates this for inline `<script
    /// type="module">` blocks before triggering evaluation; the
    /// loader hands the source straight to V8 without an HTTP fetch.
    inline_sources: RefCell<HashMap<String, (Vec<u8>, ModuleType)>>,
    /// Fallback base URL used when V8 invokes `resolve()` with a
    /// non-URL referrer (the `<steer-agent-await-begin>` /
    /// `<steer-eval>` synthetic scripts that wrap agent-supplied
    /// expressions). Without a base, `import("/_app/start.js")`
    /// from an agent evaluate throws "relative URL without a
    /// base"; with the base set to the page's current URL, the
    /// agent can probe dynamic imports against the live page
    /// origin. The engine writes this whenever it ingests a new
    /// document.
    page_url: RefCell<Option<Url>>,
    /// Credentials inheritance by canonical module URL. The root entry is
    /// seeded by the HTML script element; every dependency copies the mode
    /// from its referrer before its fetch begins.
    module_credentials: RefCell<HashMap<String, ModuleCredentialsMode>>,
}

impl SteerModuleLoader {
    pub fn new(fetch: FetchFn, pending_load_count: Arc<AtomicUsize>) -> Rc<Self> {
        Rc::new(Self {
            fetch,
            cache: Rc::new(RefCell::new(HashMap::with_capacity(MODULE_CACHE_CAPACITY))),
            cache_order: Rc::new(RefCell::new(Vec::with_capacity(MODULE_CACHE_CAPACITY))),
            in_flight_fetches: Rc::new(RefCell::new(HashMap::new())),
            pending_load_count,
            total_loads_started: Arc::new(AtomicU64::new(0)),
            total_resolves_started: Arc::new(AtomicU64::new(0)),
            total_loads_failed: Arc::new(AtomicU64::new(0)),
            csp: RefCell::new(CspModulePolicy::default()),
            diagnostics: Rc::new(RefCell::new(Vec::new())),
            inline_sources: RefCell::new(HashMap::new()),
            page_url: RefCell::new(None),
            module_credentials: RefCell::new(HashMap::new()),
        })
    }

    /// Update the fallback base URL used when V8 hands us a
    /// non-URL referrer (agent-evaluate synthetic scripts). Called
    /// by the engine after each navigation so agent `import(…)`
    /// probes resolve against the live page origin.
    pub fn set_page_url(&self, url: Option<&str>) {
        *self.page_url.borrow_mut() = url.and_then(|raw| Url::parse(raw).ok());
    }

    pub fn set_entry_credentials(&self, url: &str, mode: ModuleCredentialsMode) {
        self.module_credentials
            .borrow_mut()
            .insert(url.to_string(), mode);
    }

    pub fn set_csp(&self, policy: CspModulePolicy) {
        *self.csp.borrow_mut() = policy;
    }

    pub fn register_inline_source(&self, specifier: &str, source: &str) {
        self.inline_sources.borrow_mut().insert(
            specifier.to_string(),
            (source.as_bytes().to_vec(), ModuleType::JavaScript),
        );
    }

    /// Pre-fill the external module cache with bytes the engine has
    /// already fetched (e.g. async/preload `<script type="module" src>`
    /// whose body the engine collected through its own fetch path
    /// before the loader was asked for it). The CSP gate runs at the
    /// `<script>` tag level on the way in, so a cache pre-fill is
    /// trusted; the loader's URL-based `allows_external` check only
    /// fires on a cache miss.
    pub fn cache_external_module(&self, url: &str, body: Vec<u8>, content_type: Option<&str>) {
        let module_type = content_type
            .map(module_type_from_content_type)
            .unwrap_or(ModuleType::JavaScript);
        self.cache_put(url.to_string(), body, module_type);
    }

    pub fn pending_load_count(&self) -> usize {
        self.pending_load_count.load(Ordering::Relaxed)
    }

    /// Monotonic count of every `load()` invocation (inline + data +
    /// remote + denied). Snapshot before / after a page-script to
    /// detect whether the script triggered any module-loader work.
    pub fn total_loads_started(&self) -> u64 {
        self.total_loads_started.load(Ordering::Relaxed)
    }

    /// Monotonic count of every `resolve()` invocation. Captures the
    /// V8 host-import callback fire moment — synchronously, inside
    /// the page script that called `import(…)` — before deno_core
    /// schedules the actual `load()`. The engine compares this
    /// against `total_loads_started + total_loads_failed` to decide
    /// whether the dyn-import pipeline is genuinely idle or just
    /// between resolve and load.
    pub fn total_resolves_started(&self) -> u64 {
        self.total_resolves_started.load(Ordering::Relaxed)
    }

    /// Monotonic count of `load()` invocations that ended in a
    /// failure (CSP denial, fetch error, non-2xx response, unsupported
    /// scheme). Feeds `hydration.failed` so agents stop seeing
    /// `settled` when modules silently broke.
    pub fn total_loads_failed(&self) -> u64 {
        self.total_loads_failed.load(Ordering::Relaxed)
    }

    pub fn drain_diagnostics(&self) -> Vec<ModuleLoadDiagnostic> {
        std::mem::take(&mut *self.diagnostics.borrow_mut())
    }

    /// Non-destructive view over the loader's current diagnostic
    /// buffer. Used by the engine to surface module-load failures
    /// into `runtime.diagnostics.scriptErrors` without losing the
    /// records for the next agent call.
    pub fn snapshot_diagnostics(&self) -> Vec<ModuleLoadDiagnostic> {
        self.diagnostics
            .borrow()
            .iter()
            .map(|entry| ModuleLoadDiagnostic {
                url: entry.url.clone(),
                kind: entry.kind.clone(),
                bytes: entry.bytes,
                from_cache: entry.from_cache,
                status_code: entry.status_code,
                denied_reason: entry.denied_reason.clone(),
            })
            .collect()
    }

    pub fn clear_cache(&self) {
        self.cache.borrow_mut().clear();
        self.cache_order.borrow_mut().clear();
        self.in_flight_fetches.borrow_mut().clear();
        self.inline_sources.borrow_mut().clear();
        self.module_credentials.borrow_mut().clear();
        self.diagnostics.borrow_mut().clear();
        // Counters are intentionally NOT reset: navigation resets the
        // runtime entirely, which drops the loader; resets here would
        // hide cross-navigation module activity from the engine.
    }

    fn load_inline(&self, specifier: &ModuleSpecifier) -> Option<ModuleSource> {
        let url = specifier.to_string();
        let source = self.inline_sources.borrow().get(&url).cloned()?;
        self.total_loads_started.fetch_add(1, Ordering::Relaxed);
        let policy = self.csp.borrow();
        if !policy.allows_inline_with_hash(&source.0) {
            self.total_loads_failed.fetch_add(1, Ordering::Relaxed);
            self.diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                url: url.clone(),
                kind: "inline".to_string(),
                bytes: source.0.len(),
                from_cache: true,
                status_code: None,
                denied_reason: Some(
                    "Refused to evaluate inline module (no matching script-src hash)".to_string(),
                ),
            });
            return None;
        }
        self.diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
            url,
            kind: "inline".to_string(),
            bytes: source.0.len(),
            from_cache: true,
            status_code: None,
            denied_reason: None,
        });
        Some(ModuleSource::new(
            source.1,
            ModuleSourceCode::Bytes(source.0.into_boxed_slice().into()),
            specifier,
            None,
        ))
    }

    fn load_data_url(&self, specifier: &ModuleSpecifier) -> Option<ModuleSource> {
        let url = specifier.as_str();
        if !url.starts_with("data:") {
            return None;
        }
        let payload = url.strip_prefix("data:")?;
        let comma = payload.find(',')?;
        let (header, body) = payload.split_at(comma);
        let body = &body[1..];
        let mime;
        let is_base64;
        if let Some(stripped) = header.strip_suffix(";base64") {
            mime = stripped.to_string();
            is_base64 = true;
        } else {
            mime = header.to_string();
            is_base64 = false;
        }
        let bytes = if is_base64 {
            use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
            use base64::Engine as _;
            BASE64_STANDARD.decode(body).ok()?
        } else {
            percent_decode(body).into_bytes()
        };
        let module_type = module_type_from_content_type(&mime);
        self.total_loads_started.fetch_add(1, Ordering::Relaxed);
        Some(ModuleSource::new(
            module_type,
            ModuleSourceCode::Bytes(bytes.into_boxed_slice().into()),
            specifier,
            None,
        ))
    }

    fn cache_get(&self, url: &str) -> Option<(Arc<[u8]>, ModuleType)> {
        let cache = self.cache.borrow();
        let entry = cache.get(url)?;
        Some((Arc::clone(&entry.code), entry.module_type.clone()))
    }

    fn cache_put(&self, url: String, code: Vec<u8>, module_type: ModuleType) {
        let mut cache = self.cache.borrow_mut();
        let mut order = self.cache_order.borrow_mut();
        if cache.len() >= MODULE_CACHE_CAPACITY && !cache.contains_key(&url) {
            if let Some(oldest) = order.first().cloned() {
                cache.remove(&oldest);
                order.remove(0);
            }
        }
        if !cache.contains_key(&url) {
            order.push(url.clone());
        }
        cache.insert(
            url,
            CacheEntry {
                code: code.into(),
                module_type,
            },
        );
    }

    fn load_remote(
        &self,
        specifier: &ModuleSpecifier,
        request_referrer: Option<String>,
        request_origin: Option<String>,
        credentials_mode: ModuleCredentialsMode,
    ) -> ModuleLoadResponse {
        let url = specifier.to_string();
        self.total_loads_started.fetch_add(1, Ordering::Relaxed);

        if let Some((bytes, module_type)) = self.cache_get(&url) {
            self.diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                url: url.clone(),
                kind: "external".to_string(),
                bytes: bytes.len(),
                from_cache: true,
                status_code: None,
                denied_reason: None,
            });
            return ModuleLoadResponse::Sync(Ok(ModuleSource::new(
                module_type,
                ModuleSourceCode::Bytes(bytes.into()),
                specifier,
                None,
            )));
        }

        let policy = self.csp.borrow();
        if !policy.allows_external(&url) {
            let denied =
                format!("Refused to load module {url}: blocked by Content-Security-Policy");
            self.total_loads_failed.fetch_add(1, Ordering::Relaxed);
            self.diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                url: url.clone(),
                kind: "external".to_string(),
                bytes: 0,
                from_cache: false,
                status_code: None,
                denied_reason: Some(denied.clone()),
            });
            return ModuleLoadResponse::Sync(Err(JsErrorBox::generic(denied)));
        }
        drop(policy);

        // ModuleLoader::load is called while deno_core is polling the V8
        // worker's current-thread event loop. Calling the engine's blocking
        // HTTP callback here used to block that poll for the full network
        // timeout. Consequently neither tokio's 10 ms event-loop quantum nor
        // V8's off-thread terminator could yield the worker: both require the
        // Rust poll to return. Chromium treats module fetch as asynchronous
        // browser work, so do the same—only the blocking callback runs on the
        // blocking pool; source validation/cache publication resumes on the
        // isolate's local executor.
        //
        // Share that blocking fetch across every concurrent request for the
        // same canonical URL. The completed-source cache cannot do this by
        // itself because it is populated only after the HTTP future resolves.
        let shared_fetch = {
            let mut in_flight = self.in_flight_fetches.borrow_mut();
            if let Some(existing) = in_flight.get(&url) {
                existing.clone()
            } else {
                let request = JsFetchRequest {
                    url: url.clone(),
                    method: "GET".to_string(),
                    headers: Default::default(),
                    body: None,
                    mode: Some("cors".to_string()),
                    redirect: Some("follow".to_string()),
                    credentials: Some(credentials_mode.as_fetch_value().to_string()),
                    cache: Some("default".to_string()),
                    // Module requests use the importing module as their
                    // referrer (or the page for a top-level module). Besides
                    // the Referer header, the engine uses this origin for CORS,
                    // same-origin credentials, and cache partitioning.
                    referrer: request_referrer,
                    origin: request_origin,
                    resource_type: Some("module".to_string()),
                };
                let fetch = Arc::clone(&self.fetch);
                let fetch_url = url.clone();
                let future = async move {
                    let response = tokio::task::spawn_blocking(move || fetch(request))
                        .await
                        .map_err(|join_error| {
                            format!("Module fetch task failed for {fetch_url}: {join_error}")
                        })?
                        .map_err(|error| format!("Module fetch failed for {fetch_url}: {error}"))?;
                    Ok(Arc::new(RemoteModuleFetch {
                        ok: response.ok,
                        status: response.status,
                        headers: response.headers,
                        body: response.body.into(),
                    }))
                }
                .boxed()
                .shared();
                in_flight.insert(url.clone(), future.clone());
                future
            }
        };
        let pending_guard = PendingModuleLoadGuard::begin(Arc::clone(&self.pending_load_count));
        let total_loads_failed = Arc::clone(&self.total_loads_failed);
        let cache = Rc::clone(&self.cache);
        let cache_order = Rc::clone(&self.cache_order);
        let in_flight_fetches = Rc::clone(&self.in_flight_fetches);
        let diagnostics = Rc::clone(&self.diagnostics);
        let specifier = specifier.clone();

        let future = async move {
            let _pending_guard = pending_guard;
            let in_flight_token = shared_fetch.clone();
            let fetch_result = shared_fetch.await;
            // No `.await` separates removal from cache publication below, so
            // a new caller on this local executor sees either this in-flight
            // future or the completed cache entry, never a gap between them.
            let mut in_flight = in_flight_fetches.borrow_mut();
            if in_flight
                .get(&url)
                .is_some_and(|current| current.ptr_eq(&in_flight_token))
            {
                in_flight.remove(&url);
            }
            drop(in_flight);
            let response = fetch_result.map_err(|message| {
                total_loads_failed.fetch_add(1, Ordering::Relaxed);
                diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                    url: url.clone(),
                    kind: "external".to_string(),
                    bytes: 0,
                    from_cache: false,
                    status_code: None,
                    denied_reason: Some(message.clone()),
                });
                JsErrorBox::generic(message)
            })?;

            if !response.ok {
                let message = format!("Module fetch returned {} for {url}", response.status);
                total_loads_failed.fetch_add(1, Ordering::Relaxed);
                diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                    url: url.clone(),
                    kind: "external".to_string(),
                    bytes: 0,
                    from_cache: false,
                    status_code: Some(response.status),
                    denied_reason: Some(message.clone()),
                });
                return Err(JsErrorBox::generic(message));
            }
            let content_type = response
                .headers
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case("content-type"))
                .and_then(|(_, values)| values.first().cloned());

            let Some(content_type) = content_type else {
                let message =
                    format!("Refused to evaluate module {url}: missing JavaScript MIME type");
                total_loads_failed.fetch_add(1, Ordering::Relaxed);
                diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                    url: url.clone(),
                    kind: "external".to_string(),
                    bytes: response.body.len(),
                    from_cache: false,
                    status_code: Some(response.status),
                    denied_reason: Some(message.clone()),
                });
                return Err(JsErrorBox::generic(message));
            };

            // HTML spec "Fetch a single module script" step 12: abort with
            // a network error if the response's MIME type isn't a
            // JavaScript or JSON MIME type.
            if !is_javascript_mime_type(&content_type) && !is_json_mime_type(&content_type) {
                let message = format!(
                    "Refused to evaluate module {url}: not a JavaScript MIME type (got '{content_type}')"
                );
                total_loads_failed.fetch_add(1, Ordering::Relaxed);
                diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                    url: url.clone(),
                    kind: "external".to_string(),
                    bytes: response.body.len(),
                    from_cache: false,
                    status_code: Some(response.status),
                    denied_reason: Some(message.clone()),
                });
                return Err(JsErrorBox::generic(message));
            }

            let module_type = module_type_from_content_type(&content_type);
            let body = Arc::clone(&response.body);
            {
                let mut cache = cache.borrow_mut();
                let mut order = cache_order.borrow_mut();
                if cache.len() >= MODULE_CACHE_CAPACITY && !cache.contains_key(&url) {
                    if let Some(oldest) = order.first().cloned() {
                        cache.remove(&oldest);
                        order.remove(0);
                    }
                }
                if !cache.contains_key(&url) {
                    order.push(url.clone());
                }
                cache.insert(
                    url.clone(),
                    CacheEntry {
                        code: Arc::clone(&body),
                        module_type: module_type.clone(),
                    },
                );
            }
            diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                url,
                kind: "external".to_string(),
                bytes: body.len(),
                from_cache: false,
                status_code: Some(response.status),
                denied_reason: None,
            });
            Ok(ModuleSource::new(
                module_type,
                ModuleSourceCode::Bytes(body.into()),
                &specifier,
                None,
            ))
        }
        .boxed_local();

        ModuleLoadResponse::Async(future)
    }
}

impl ModuleLoader for SteerModuleLoader {
    fn resolve(
        &self,
        specifier: &str,
        referrer: &str,
        kind: ResolutionKind,
    ) -> Result<ModuleSpecifier, ModuleLoaderError> {
        // V8 calls our `resolve()` synchronously the instant the page
        // hits `import(…)` — long before deno_core dispatches the
        // matching `load()` on its next event-loop tick. Bumping the
        // counter here gives the engine's settle predicate an
        // accurate read on "V8 just fired N dyn imports we have not
        // started loading yet". Without this, a SvelteKit / Vite
        // bootstrap that fires `Promise.all([import(start), import(app)])`
        // from a classic inline script saw `total_loads_started == 0`
        // between V8 firing the host callback and deno_core's poll
        // landing on `load()`, the settle loop bailed under
        // `quiet_turns >= 2`, and the page bricked on the next
        // microtask's unhandled rejection. Counted for every
        // resolution kind (main module, static `<script type="module">`,
        // and dynamic `import()`) so any pipeline that runs through
        // this loader registers — module resolution alone is a
        // strong signal the runtime is doing work.
        let _ = kind;
        self.total_resolves_started.fetch_add(1, Ordering::Relaxed);
        if let Ok(absolute) = Url::parse(specifier) {
            return Ok(absolute);
        }
        // First try the explicit referrer. Page-script imports
        // carry a real `https://…/#inline-script-N` referrer and
        // resolve fine; agent-evaluate synthetic referrers
        // (`<steer-agent-await-begin>`) fail to parse and fall
        // through to the page-URL fallback.
        if let Ok(base) = Url::parse(referrer) {
            return base.join(specifier).map_err(|err| {
                JsErrorBox::generic(format!(
                    "Failed to resolve module specifier {specifier} relative to {referrer}: {err}"
                ))
            });
        }
        if let Some(page) = self.page_url.borrow().as_ref() {
            return page.join(specifier).map_err(|err| {
                JsErrorBox::generic(format!(
                    "Failed to resolve module specifier {specifier} relative to page {page}: {err}"
                ))
            });
        }
        Err(JsErrorBox::generic(format!(
            "Invalid module referrer {referrer} and no page-URL fallback set"
        )))
    }

    fn load(
        &self,
        module_specifier: &ModuleSpecifier,
        maybe_referrer: Option<&ModuleLoadReferrer>,
        _options: ModuleLoadOptions,
    ) -> ModuleLoadResponse {
        if let Some(inline) = self.load_inline(module_specifier) {
            return ModuleLoadResponse::Sync(Ok(inline));
        }
        if let Some(data) = self.load_data_url(module_specifier) {
            return ModuleLoadResponse::Sync(Ok(data));
        }
        match module_specifier.scheme() {
            "http" | "https" => {
                let request_referrer = maybe_referrer
                    .map(|referrer| referrer.specifier.to_string())
                    .or_else(|| self.page_url.borrow().as_ref().map(Url::to_string));
                let request_origin = self.page_url.borrow().as_ref().map(Url::to_string);
                let module_url = module_specifier.to_string();
                let credentials_mode = {
                    let credentials = self.module_credentials.borrow();
                    credentials
                        .get(&module_url)
                        .copied()
                        .or_else(|| {
                            request_referrer
                                .as_deref()
                                .and_then(|referrer| credentials.get(referrer).copied())
                        })
                        .unwrap_or(ModuleCredentialsMode::SameOrigin)
                };
                self.module_credentials
                    .borrow_mut()
                    .entry(module_url)
                    .or_insert(credentials_mode);
                self.load_remote(
                    module_specifier,
                    request_referrer,
                    request_origin,
                    credentials_mode,
                )
            }
            "file" => {
                // Disk modules are rare in steer's runtime path
                // (the engine never writes to disk by design), but
                // the deno_core inspector and developer-tooling
                // layers pass `file://` URLs through here. Refuse
                // them with a clear error rather than silently
                // hanging.
                self.total_loads_started.fetch_add(1, Ordering::Relaxed);
                self.total_loads_failed.fetch_add(1, Ordering::Relaxed);
                let message = format!(
                    "Refused to load module {module_specifier}: file:// scheme not supported in the steer runtime"
                );
                self.diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                    url: module_specifier.to_string(),
                    kind: "file".to_string(),
                    bytes: 0,
                    from_cache: false,
                    status_code: None,
                    denied_reason: Some(message.clone()),
                });
                ModuleLoadResponse::Sync(Err(JsErrorBox::generic(message)))
            }
            scheme => {
                self.total_loads_started.fetch_add(1, Ordering::Relaxed);
                self.total_loads_failed.fetch_add(1, Ordering::Relaxed);
                let message = format!(
                    "Refused to load module {module_specifier}: unsupported scheme \"{scheme}\""
                );
                self.diagnostics.borrow_mut().push(ModuleLoadDiagnostic {
                    url: module_specifier.to_string(),
                    kind: "unsupported-scheme".to_string(),
                    bytes: 0,
                    from_cache: false,
                    status_code: None,
                    denied_reason: Some(message.clone()),
                });
                ModuleLoadResponse::Sync(Err(JsErrorBox::generic(message)))
            }
        }
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_digit(bytes[i + 1]), hex_digit(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(b);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_digit(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn parse_csp_hashes(directive: &str) -> Vec<(CspDigestKind, String)> {
    let mut out = Vec::new();
    for token in directive.split_ascii_whitespace() {
        let inner = match token.strip_prefix('\'') {
            Some(rest) => rest.strip_suffix('\'').unwrap_or(rest),
            None => token,
        };
        if let Some(rest) = inner.strip_prefix("sha256-") {
            out.push((CspDigestKind::Sha256, rest.to_string()));
        } else if let Some(rest) = inner.strip_prefix("sha384-") {
            out.push((CspDigestKind::Sha384, rest.to_string()));
        } else if let Some(rest) = inner.strip_prefix("sha512-") {
            out.push((CspDigestKind::Sha512, rest.to_string()));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use deno_core::RequestedModuleType;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    fn options() -> ModuleLoadOptions {
        ModuleLoadOptions {
            is_dynamic_import: false,
            is_synchronous: false,
            requested_module_type: RequestedModuleType::None,
        }
    }

    fn loader_with(fetch: FetchFn) -> (Rc<SteerModuleLoader>, Arc<AtomicUsize>) {
        let counter = Arc::new(AtomicUsize::new(0));
        let loader = SteerModuleLoader::new(fetch, counter.clone());
        (loader, counter)
    }

    fn assert_sync_ok(response: ModuleLoadResponse) -> ModuleSource {
        match response {
            ModuleLoadResponse::Sync(Ok(source)) => source,
            ModuleLoadResponse::Sync(Err(err)) => {
                panic!("expected Sync(Ok), got Sync(Err({err}))")
            }
            ModuleLoadResponse::Async(_) => panic!("expected Sync(Ok), got Async"),
        }
    }

    fn assert_sync_err(response: ModuleLoadResponse) {
        match response {
            ModuleLoadResponse::Sync(Err(_)) => {}
            ModuleLoadResponse::Sync(Ok(_)) => panic!("expected Sync(Err), got Sync(Ok)"),
            ModuleLoadResponse::Async(_) => panic!("expected Sync(Err), got Async"),
        }
    }

    fn assert_async_ok(response: ModuleLoadResponse) -> ModuleSource {
        let ModuleLoadResponse::Async(future) = response else {
            panic!("expected Async module load");
        };
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("test runtime should build")
            .block_on(future)
            .expect("async module load should succeed")
    }

    fn assert_async_err(response: ModuleLoadResponse) {
        let ModuleLoadResponse::Async(future) = response else {
            panic!("expected Async module load");
        };
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("test runtime should build")
            .block_on(future);
        assert!(result.is_err(), "async module load should fail");
    }

    fn module_source_text(source: ModuleSource) -> String {
        match source.code {
            ModuleSourceCode::Bytes(bytes) => {
                String::from_utf8(bytes.to_vec()).expect("module bytes are utf8")
            }
            ModuleSourceCode::String(s) => s.as_str().to_string(),
        }
    }

    #[test]
    fn resolves_relative_specifier_against_referrer() {
        let fetch: FetchFn = Arc::new(|_| Err(anyhow::anyhow!("not used")));
        let (loader, _) = loader_with(fetch);
        let resolved = loader
            .resolve(
                "./entry.js",
                "https://example.com/app/index.js",
                ResolutionKind::DynamicImport,
            )
            .unwrap();
        assert_eq!(resolved.as_str(), "https://example.com/app/entry.js");
    }

    #[test]
    fn resolves_absolute_specifier() {
        let fetch: FetchFn = Arc::new(|_| Err(anyhow::anyhow!("not used")));
        let (loader, _) = loader_with(fetch);
        let resolved = loader
            .resolve(
                "https://cdn.example.com/lib.js",
                "https://example.com/index.js",
                ResolutionKind::DynamicImport,
            )
            .unwrap();
        assert_eq!(resolved.as_str(), "https://cdn.example.com/lib.js");
    }

    #[test]
    fn loads_inline_registered_source() {
        let fetch: FetchFn = Arc::new(|_| Err(anyhow::anyhow!("not used")));
        let (loader, _) = loader_with(fetch);
        let specifier = Url::parse("https://example.com/page#inline-module-1").unwrap();
        loader.register_inline_source(specifier.as_str(), "export const x = 42;");
        let source = assert_sync_ok(loader.load(&specifier, None, options()));
        assert!(module_source_text(source).contains("export const x = 42"));
    }

    #[test]
    fn fetches_external_module_via_callback() {
        use std::sync::Mutex;
        let calls: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let calls_for_callback = calls.clone();
        let fetch: FetchFn = Arc::new(move |req: JsFetchRequest| {
            calls_for_callback.lock().unwrap().push(req.url.clone());
            Ok(JsFetchResponse {
                url: req.url,
                ok: true,
                status: 200,
                status_text: "OK".to_string(),
                from_http_cache: false,
                metadata: None,
                headers: [(
                    "content-type".to_string(),
                    vec!["application/javascript".to_string()],
                )]
                .into_iter()
                .collect(),
                body: b"export default 1;".to_vec(),
            })
        });
        let (loader, _) = loader_with(fetch);
        let specifier = Url::parse("https://example.com/lib.js").unwrap();
        let _ = assert_async_ok(loader.load(&specifier, None, options()));
        assert_eq!(calls.lock().unwrap().len(), 1);

        let _ = assert_sync_ok(loader.load(&specifier, None, options()));
        assert_eq!(
            calls.lock().unwrap().len(),
            1,
            "second load served from cache"
        );
    }

    #[test]
    fn module_fetch_carries_import_referrer_and_page_origin_separately() {
        use std::sync::Mutex;

        let requests = Arc::new(Mutex::new(Vec::<JsFetchRequest>::new()));
        let requests_for_callback = Arc::clone(&requests);
        let fetch: FetchFn = Arc::new(move |request| {
            requests_for_callback.lock().unwrap().push(request.clone());
            Ok(JsFetchResponse {
                url: request.url,
                ok: true,
                status: 200,
                status_text: "OK".to_string(),
                from_http_cache: false,
                metadata: None,
                headers: BTreeMap::from([(
                    "content-type".to_string(),
                    vec!["application/javascript".to_string()],
                )]),
                body: b"export default 1;".to_vec(),
            })
        });
        let (loader, _) = loader_with(fetch);
        loader.set_page_url(Some("https://page.example/app"));
        let specifier = Url::parse("https://cdn.example/chunk.js").unwrap();
        let importer = ModuleLoadReferrer {
            specifier: Url::parse("https://cdn.example/entry.js").unwrap(),
            line_number: 1,
            column_number: 1,
        };
        assert_async_ok(loader.load(&specifier, Some(&importer), options()));

        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(
            requests[0].referrer.as_deref(),
            Some("https://cdn.example/entry.js")
        );
        assert_eq!(
            requests[0].origin.as_deref(),
            Some("https://page.example/app")
        );
        assert_eq!(requests[0].mode.as_deref(), Some("cors"));
        assert_eq!(requests[0].credentials.as_deref(), Some("same-origin"));
    }

    #[test]
    fn use_credentials_is_inherited_by_the_entire_module_graph() {
        use std::sync::Mutex;

        let requests = Arc::new(Mutex::new(Vec::<JsFetchRequest>::new()));
        let requests_for_callback = Arc::clone(&requests);
        let fetch: FetchFn = Arc::new(move |request| {
            requests_for_callback.lock().unwrap().push(request.clone());
            Ok(JsFetchResponse {
                url: request.url,
                ok: true,
                status: 200,
                status_text: "OK".to_string(),
                from_http_cache: false,
                metadata: None,
                headers: BTreeMap::from([(
                    "content-type".to_string(),
                    vec!["application/javascript".to_string()],
                )]),
                body: b"export default 1;".to_vec(),
            })
        });
        let (loader, _) = loader_with(fetch);
        loader.set_page_url(Some("https://page.example/app"));
        let root = Url::parse("https://cdn.example/entry.js").unwrap();
        loader.set_entry_credentials(root.as_str(), ModuleCredentialsMode::Include);
        assert_async_ok(loader.load(&root, None, options()));

        let child = Url::parse("https://cdn.example/chunk.js").unwrap();
        let importer = ModuleLoadReferrer {
            specifier: root,
            line_number: 1,
            column_number: 1,
        };
        assert_async_ok(loader.load(&child, Some(&importer), options()));

        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests
            .iter()
            .all(|request| request.credentials.as_deref() == Some("include")));
        assert!(requests
            .iter()
            .all(|request| { request.origin.as_deref() == Some("https://page.example/app") }));
    }

    #[test]
    fn refuses_unsupported_scheme() {
        let fetch: FetchFn = Arc::new(|_| Err(anyhow::anyhow!("not used")));
        let (loader, _) = loader_with(fetch);
        let specifier = Url::parse("ftp://example.com/lib.js").unwrap();
        assert_sync_err(loader.load(&specifier, None, options()));
    }

    #[test]
    fn enforces_csp_self_origin() {
        let fetch: FetchFn = Arc::new(|req: JsFetchRequest| {
            Ok(JsFetchResponse {
                url: req.url,
                ok: true,
                status: 200,
                status_text: "OK".to_string(),
                from_http_cache: false,
                metadata: None,
                headers: [(
                    "content-type".to_string(),
                    vec!["application/javascript".to_string()],
                )]
                .into_iter()
                .collect(),
                body: b"".to_vec(),
            })
        });
        let (loader, _) = loader_with(fetch);
        loader.set_csp(CspModulePolicy {
            script_src: vec!["'self'".to_string()],
            page_origin: Some("https://example.com".to_string()),
            enforced: true,
            ..Default::default()
        });
        let same_origin = Url::parse("https://example.com/lib.js").unwrap();
        let cross_origin = Url::parse("https://cdn.evil.com/lib.js").unwrap();
        assert_async_ok(loader.load(&same_origin, None, options()));
        assert_sync_err(loader.load(&cross_origin, None, options()));
    }

    #[test]
    fn rejects_remote_module_without_javascript_mime_type() {
        let fetch: FetchFn = Arc::new(|req: JsFetchRequest| {
            Ok(JsFetchResponse {
                url: req.url,
                ok: true,
                status: 200,
                status_text: "OK".to_string(),
                from_http_cache: false,
                metadata: None,
                headers: BTreeMap::new(),
                body: b"export default 1;".to_vec(),
            })
        });
        let (loader, _) = loader_with(fetch);
        let specifier = Url::parse("https://example.com/missing-mime.js").unwrap();
        assert_async_err(loader.load(&specifier, None, options()));
    }

    #[test]
    fn remote_module_fetch_does_not_block_the_runtime_executor() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::time::Duration;

        let fetch_started = Arc::new(AtomicBool::new(false));
        let release_fetch = Arc::new(AtomicBool::new(false));
        let fetch_started_for_host = Arc::clone(&fetch_started);
        let release_fetch_for_host = Arc::clone(&release_fetch);
        let fetch: FetchFn = Arc::new(move |request| {
            fetch_started_for_host.store(true, Ordering::Release);
            while !release_fetch_for_host.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(1));
            }
            Ok(JsFetchResponse {
                url: request.url,
                ok: true,
                status: 200,
                status_text: "OK".to_string(),
                from_http_cache: false,
                metadata: None,
                headers: [(
                    "content-type".to_string(),
                    vec!["application/javascript".to_string()],
                )]
                .into_iter()
                .collect(),
                body: b"export default 1;".to_vec(),
            })
        });
        let (loader, pending) = loader_with(fetch);
        let specifier = Url::parse("https://example.com/slow.js").unwrap();
        let ModuleLoadResponse::Async(future) = loader.load(&specifier, None, options()) else {
            panic!("remote cache miss must be asynchronous");
        };

        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("test runtime should build");
        let timed_out = runtime.block_on(async {
            tokio::time::timeout(Duration::from_millis(100), future)
                .await
                .is_err()
        });
        // Let the detached blocking callback finish before the runtime drops,
        // even if an assertion below fails.
        release_fetch.store(true, Ordering::Release);

        assert!(timed_out, "executor timeout should beat blocked HTTP");
        assert!(
            fetch_started.load(Ordering::Acquire),
            "blocking callback should have started on the blocking pool"
        );
        assert_eq!(
            pending.load(Ordering::Relaxed),
            0,
            "dropping the async loader future must release pending admission"
        );
    }

    #[test]
    fn concurrent_module_cache_misses_share_one_network_fetch() {
        use std::sync::atomic::Ordering;
        use std::time::Duration;

        let callback_calls = Arc::new(AtomicUsize::new(0));
        let callback_calls_for_host = Arc::clone(&callback_calls);
        let fetch: FetchFn = Arc::new(move |request| {
            callback_calls_for_host.fetch_add(1, Ordering::Relaxed);
            // Keep the first request in flight long enough for both loader
            // futures to subscribe before the source cache is populated.
            std::thread::sleep(Duration::from_millis(20));
            Ok(JsFetchResponse {
                url: request.url,
                ok: true,
                status: 200,
                status_text: "OK".to_string(),
                from_http_cache: false,
                metadata: None,
                headers: [(
                    "content-type".to_string(),
                    vec!["application/javascript".to_string()],
                )]
                .into_iter()
                .collect(),
                body: b"export function sharedDependency() { return 42; }".to_vec(),
            })
        });
        let (loader, pending) = loader_with(fetch);
        let specifier = Url::parse("https://example.com/shared.js").unwrap();
        let ModuleLoadResponse::Async(first) = loader.load(&specifier, None, options()) else {
            panic!("first cache miss must be asynchronous");
        };
        let ModuleLoadResponse::Async(second) = loader.load(&specifier, None, options()) else {
            panic!("concurrent cache miss must join the in-flight fetch");
        };

        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("test runtime should build");
        let (first, second) = runtime.block_on(async { tokio::join!(first, second) });
        let first = first.expect("first shared load should succeed");
        let second = second.expect("second shared load should succeed");

        assert_eq!(
            module_source_text(first),
            module_source_text(second),
            "every importer must receive identical module source bytes"
        );
        assert_eq!(
            callback_calls.load(Ordering::Relaxed),
            1,
            "one canonical module URL must create one HTTP request"
        );
        assert_eq!(
            pending.load(Ordering::Relaxed),
            0,
            "all importer guards must release after the shared fetch settles"
        );
    }

    #[test]
    fn enforces_inline_csp_hash() {
        let fetch: FetchFn = Arc::new(|_| Err(anyhow::anyhow!("not used")));
        let (loader, _) = loader_with(fetch);
        let source = "export const ok = true;";
        let digest = base64_standard(&Sha256::digest(source.as_bytes()));
        loader.set_csp(CspModulePolicy {
            script_src: vec![format!("'sha256-{digest}'")],
            allowed_hashes: vec![(CspDigestKind::Sha256, digest)],
            enforced: true,
            ..Default::default()
        });
        let specifier = Url::parse("https://example.com/page#inline-module-1").unwrap();
        loader.register_inline_source(specifier.as_str(), source);
        assert_sync_ok(loader.load(&specifier, None, options()));

        loader.register_inline_source(specifier.as_str(), "export const ok = false;");
        assert_sync_err(loader.load(&specifier, None, options()));
    }

    #[test]
    fn loads_data_url_inline_module() {
        let fetch: FetchFn = Arc::new(|_| Err(anyhow::anyhow!("not used")));
        let (loader, _) = loader_with(fetch);
        let specifier =
            Url::parse("data:application/javascript,export%20const%20x%20%3D%2042;").unwrap();
        let source = assert_sync_ok(loader.load(&specifier, None, options()));
        assert!(module_source_text(source).contains("export const x = 42"));
    }
}
