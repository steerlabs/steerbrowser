use std::collections::{BTreeMap, BTreeSet};
use std::error::Error as _;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, OnceLock, RwLock,
};
use std::time::{Duration, Instant};

mod http_cache;

use tokio::runtime::Runtime;
use tokio::sync::Notify;

use anyhow::{Context, Result};
use reqwest::cookie::{CookieStore, Jar};
use reqwest::header::{
    HeaderMap, HeaderName, HeaderValue, ACCEPT, ACCEPT_ENCODING, ACCEPT_LANGUAGE, AUTHORIZATION,
    CACHE_CONTROL, CONTENT_ENCODING, CONTENT_LANGUAGE, CONTENT_LENGTH, CONTENT_LOCATION,
    CONTENT_TYPE, COOKIE, LOCATION, PRAGMA, REFERER, STRICT_TRANSPORT_SECURITY,
    UPGRADE_INSECURE_REQUESTS, USER_AGENT,
};
use reqwest::redirect::Policy;
use reqwest::{Method, Url};

use steer_fingerprint::FingerprintProfile;

use http_cache::{
    BrowserHttpCache, CacheGeneration, CacheLookup, CacheRequest, CacheTiming, HttpCacheConfig,
};

pub const CHROME_HEADER_TABLE_SIZE: u32 = 65_536;
pub const CHROME_ENABLE_PUSH: bool = false;
pub const CHROME_INITIAL_WINDOW_SIZE: u32 = 6_291_456;
pub const CHROME_MAX_HEADER_LIST_SIZE: u32 = 262_144;
pub const CHROME_WINDOW_UPDATE_INCREMENT: u32 = 15_663_105;
const MAX_REDIRECTS: usize = 20;

/// Per-resource response body caps. Streamed reads abort with an error
/// when a single response exceeds these. The caps are sized for an
/// AI-agent browser: documents and scripts have generous-but-bounded
/// limits because modern SPA bundles can be tens of megabytes; media
/// gets the largest budget; everything else is conservative. Without
/// these, a hostile or misconfigured server could OOM the engine via
/// `Content-Length: <huge>`.
const MAX_BODY_BYTES_DOCUMENT: u64 = 50 * 1024 * 1024;
const MAX_BODY_BYTES_SCRIPT: u64 = 50 * 1024 * 1024;
const MAX_BODY_BYTES_STYLE: u64 = 16 * 1024 * 1024;
const MAX_BODY_BYTES_IMAGE: u64 = 64 * 1024 * 1024;
const MAX_BODY_BYTES_FONT: u64 = 16 * 1024 * 1024;
const MAX_BODY_BYTES_XHR: u64 = 200 * 1024 * 1024;
const MAX_BODY_BYTES_OTHER: u64 = 64 * 1024 * 1024;

/// Process-wide multi-threaded tokio runtime that anchors every
/// `reqwest` dispatch task. We share one runtime across all engine
/// instances and across all `fetch_sync` calls so reqwest's hyper
/// connection pool can keep keep-alive sockets warm between requests
/// instead of throwing them out the moment the per-request runtime is
/// dropped (the cause of mass "dispatch task is gone" errors on
/// Twitch's chunk loader). Mirrors the shape of the runtime used by
/// `steer-http::ConnectionPool` for the native transport.
fn shared_fetch_runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("steer-net-fetch")
            .build()
            .expect("steer-net: failed to build shared fetch runtime")
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TlsClientProfile {
    pub alpn: Vec<&'static str>,
    pub cipher_suites: Vec<&'static str>,
    pub supported_groups: Vec<&'static str>,
    pub notes: Vec<&'static str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FetchResource {
    Document,
    Script,
    /// CORS-mode JavaScript fetch (ES modules and classic crossorigin tags).
    Module,
    Style,
    Image,
    Font,
    Xhr,
    Other,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum FetchRedirectMode {
    #[default]
    Follow,
    Error,
    Manual,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum FetchCredentialsMode {
    #[default]
    Include,
    SameOrigin,
    Omit,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum FetchCacheMode {
    #[default]
    Default,
    NoStore,
    Reload,
    NoCache,
    ForceCache,
    OnlyIfCached,
}

/// Explicit network-isolation identity for the private HTTP cache.
///
/// Chromium partitions cached representations by both the top-frame site and
/// the frame/request context. Steer uses exact origins (rather than
/// registrable sites), which safely over-partitions while preventing
/// site-bound iframe/challenge bytes from crossing embedding contexts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchCachePartition {
    top_level_site: String,
    frame_site: String,
}

impl FetchCachePartition {
    pub fn from_urls(top_level_url: &str, frame_url: &str) -> Option<Self> {
        Some(Self {
            top_level_site: cache_partition_origin(top_level_url)?,
            frame_site: cache_partition_origin(frame_url)?,
        })
    }

    pub fn for_top_level(url: &str) -> Option<Self> {
        Self::from_urls(url, url)
    }
}

fn cache_partition_origin(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    matches!(url.scheme(), "http" | "https").then(|| url.origin().ascii_serialization())
}

#[derive(Debug, Clone)]
pub struct FetchOptions {
    pub method: Method,
    pub headers: HeaderMap,
    pub body: Option<Vec<u8>>,
    pub resource: FetchResource,
    pub referrer: Option<String>,
    /// Origin used for credentials/CORS decisions when it differs from the
    /// Referer URL, as in a cross-origin module dependency graph.
    pub credential_origin: Option<String>,
    pub timeout: Option<Duration>,
    pub redirect: FetchRedirectMode,
    pub credentials: FetchCredentialsMode,
    pub cache_mode: FetchCacheMode,
    /// Browser network-isolation identity. Engine-managed requests always set
    /// this explicitly. A missing value is accepted only for a top-level
    /// `Document` fetch; ambiguous subresource requests bypass HTTP caching.
    pub cache_partition: Option<FetchCachePartition>,
}

impl Default for FetchOptions {
    fn default() -> Self {
        Self {
            method: Method::GET,
            headers: HeaderMap::new(),
            body: None,
            resource: FetchResource::Document,
            referrer: None,
            credential_origin: None,
            timeout: None,
            redirect: FetchRedirectMode::Follow,
            credentials: FetchCredentialsMode::Include,
            cache_mode: FetchCacheMode::Default,
            cache_partition: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchResponse {
    pub url: String,
    pub status: u16,
    /// True only when the response body was reused from Steer's private HTTP
    /// cache and no response bytes were transferred on this request.
    pub from_http_cache: bool,
    /// Application protocol actually used by the final response hop.
    pub protocol: String,
    /// Encoded entity bytes from Content-Length when supplied, otherwise the
    /// decoded body length as a conservative fallback for chunked responses.
    pub encoded_body_size: usize,
    pub request_headers: BTreeMap<String, Vec<String>>,
    pub headers: BTreeMap<String, Vec<String>>,
    /// Immutable response bytes. Arc makes memory-cache hits O(1) and avoids
    /// cloning multi-megabyte bodies while holding the cache metadata lock;
    /// consumers that require owned mutable bytes opt into that copy.
    pub body: Arc<[u8]>,
    pub redirects: Vec<FetchRedirect>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchRedirect {
    pub url: String,
    pub method: String,
    pub status: u16,
    pub protocol: String,
    pub encoded_body_size: usize,
    pub request_headers: BTreeMap<String, Vec<String>>,
    pub headers: BTreeMap<String, Vec<String>>,
}

impl FetchResponse {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .get(&name.to_ascii_lowercase())
            .and_then(|values| values.first())
            .map(String::as_str)
    }
}

#[derive(Clone)]
pub struct SteerHttpClient {
    /// Reqwest is the plain-HTTP, explicit-proxy, and native-disabled path.
    /// Building a client loads platform/webpki roots and constructs a hyper
    /// pool, which is material startup work. Keep the plain, verified-TLS,
    /// and certificate-ignored variants lazy so an idle server and the normal
    /// native-HTTPS path do not pay for fallback infrastructure they never
    /// use. Cookies are applied by Steer rather than bound to the pool, which
    /// lets isolated sessions safely reuse warm connections. Plain HTTP has a
    /// separate root-free pool so it also avoids certificate-store work.
    reqwest_clients: Arc<LazyReqwestClients>,
    cookie_jar: Arc<ClearableCookieJar>,
    http_auth_cache: Arc<RwLock<BTreeMap<HttpAuthCacheKey, HeaderValue>>>,
    accepted_client_hints: Arc<RwLock<BTreeMap<String, BTreeSet<String>>>>,
    /// Dynamic HTTP Strict Transport Security state learned from verified
    /// HTTPS responses. Keeping this beside cookies and client hints makes an
    /// in-memory Steer session follow the same redirect decisions as a browser
    /// without adding disk state to one-shot CLI calls.
    hsts: Arc<HstsStore>,
    /// Browser-context-local RFC 9111 cache. Clones within one context share
    /// entries; `isolated_session_state` always receives an empty cache so
    /// representations can never carry user state across isolation boundaries.
    http_cache: Arc<BrowserHttpCache>,
    /// Target-local CDP bypass state. This is deliberately separate from the
    /// browser-context cache itself: `Network.setCacheDisabled` on one target
    /// must not disable or repartition sibling targets in the same context.
    http_cache_disabled: Arc<AtomicBool>,
    profile: FingerprintProfile,
    ignore_certificate_errors: Arc<AtomicBool>,
    /// True iff the hand-built TLS+H2/H1 stack in `steer-http` should
    /// drive the wire instead of `reqwest`. Toggle by setting the
    /// environment variable `STEER_USE_NATIVE_TRANSPORT=1` at process
    /// start. After Chrome is established for an origin, native HTTPS failures
    /// are surfaced without changing transport identity.
    use_native_transport: bool,
    /// Process-wide multiplexed connection pool used for HTTPS when
    /// `use_native_transport` is set. Cloning the pool clones an
    /// `Arc`, so all `SteerHttpClient` clones share connections.
    native_pool: steer_http::ConnectionPool,
    /// Secondary fully-native connection pool that uses the
    /// `generic_tooling_profile` ClientHello shape. It is selected only by the
    /// explicit tooling opt-in and always pairs with neutral HTTP headers.
    native_pool_neutral: steer_http::ConnectionPool,
    /// Tooling-only escape hatch that permits changing both the TLS and HTTP
    /// identity from the configured browser profile to the explicit neutral
    /// profile. Default-off: a browser session must not silently become
    /// `Steer/1.0`; even when enabled, this can be selected only after an
    /// initial hard failure before the origin has returned any HTTP response.
    allow_neutral_tooling_fallback: bool,
    /// Sticky per-(host, port) transport decisions for this browser client.
    ///
    /// The first HTTPS request probes the Chrome-native stack. Any HTTP
    /// response permanently establishes Chrome for that origin, including a
    /// challenge response. Only a hard failure before the origin has returned
    /// any HTTP response may choose a fallback. That choice is then sticky for
    /// the client lifetime, so concurrent requests and later subresources
    /// cannot oscillate between wire identities.
    origin_transports: Arc<OriginTransportTable>,
}

/// Ensures an unsafe request closes its cache-mutation interval on every exit,
/// including transport errors and cancellation while awaiting the network.
/// Without this drop guard, a concurrent GET that started after the opening
/// marker could repopulate an older representation after the mutation reached
/// the origin but before its response was observed locally.
struct UnsafeCacheMutationGuard {
    cache: Arc<BrowserHttpCache>,
    urls: Vec<Url>,
}

impl UnsafeCacheMutationGuard {
    fn begin(cache: Arc<BrowserHttpCache>, url: Url) -> Self {
        cache.invalidate_url(&url);
        Self {
            cache,
            urls: vec![url],
        }
    }

    /// Extend the mutation interval to an unsafe redirect target before its
    /// request is dispatched. 307/308 preserve the method, so each target is
    /// independently capable of mutating server state and must not retain (or
    /// race-repopulate) a stale cached representation if a later hop fails.
    fn track(&mut self, url: &Url) {
        if self.urls.iter().any(|tracked| tracked == url) {
            return;
        }
        self.cache.invalidate_url(url);
        self.urls.push(url.clone());
    }
}

impl Drop for UnsafeCacheMutationGuard {
    fn drop(&mut self) {
        for url in &self.urls {
            self.cache.invalidate_url(url);
        }
    }
}

type CachedReqwestClient = std::result::Result<reqwest::Client, String>;

struct LazyReqwestClients {
    profile: FingerprintProfile,
    proxy: Option<String>,
    http: OnceLock<CachedReqwestClient>,
    secure: OnceLock<CachedReqwestClient>,
    insecure: OnceLock<CachedReqwestClient>,
}

#[derive(Debug, Clone, Copy)]
struct HstsPolicy {
    /// `None` means the server supplied an expiry beyond this process's
    /// monotonic-clock range. Treat it as valid for the process lifetime
    /// rather than silently shortening a security policy.
    expires_at: Option<Instant>,
    include_subdomains: bool,
}

impl HstsPolicy {
    fn is_expired(self, now: Instant) -> bool {
        self.expires_at.is_some_and(|expires_at| now >= expires_at)
    }
}

#[derive(Debug, Default)]
struct HstsStore {
    policies: RwLock<BTreeMap<String, HstsPolicy>>,
}

impl HstsStore {
    /// Learn dynamic HSTS only from a certificate-verified HTTPS response.
    /// RFC 6797 explicitly forbids accepting this policy over insecure HTTP;
    /// we also decline to learn it while certificate errors are ignored.
    fn observe_response(&self, url: &Url, headers: &HeaderMap, certificate_errors_ignored: bool) {
        if certificate_errors_ignored || url.scheme() != "https" {
            return;
        }
        // `domain()` excludes IP literals. HSTS is a DNS-host policy, and
        // this also prevents an untrusted local endpoint from affecting other
        // requests through textual IP aliases.
        let Some(host) = url.domain() else {
            return;
        };
        let Some(value) = headers
            .get_all(STRICT_TRANSPORT_SECURITY)
            .iter()
            .next()
            .and_then(|value| value.to_str().ok())
        else {
            return;
        };
        let Some((max_age, include_subdomains)) = parse_hsts_header(value) else {
            return;
        };

        let Ok(mut policies) = self.policies.write() else {
            return;
        };
        let now = Instant::now();
        policies.retain(|_, policy| !policy.is_expired(now));
        let host = host.to_ascii_lowercase();
        if max_age.is_zero() {
            policies.remove(&host);
            return;
        }
        policies.insert(
            host,
            HstsPolicy {
                expires_at: now.checked_add(max_age),
                include_subdomains,
            },
        );
    }

    fn should_upgrade(&self, url: &Url) -> bool {
        if url.scheme() != "http" {
            return false;
        }
        let Some(host) = url.domain() else {
            return false;
        };
        let Ok(policies) = self.policies.read() else {
            return false;
        };
        let now = Instant::now();
        let host = host.to_ascii_lowercase();
        let mut candidate = host.as_str();
        loop {
            if let Some(policy) = policies.get(candidate) {
                let exact_match = candidate.len() == host.len();
                if !policy.is_expired(now) && (exact_match || policy.include_subdomains) {
                    return true;
                }
            }
            let Some(dot) = candidate.find('.') else {
                return false;
            };
            candidate = &candidate[dot + 1..];
        }
    }

    fn upgrade_url(&self, url: Url) -> Url {
        if !self.should_upgrade(&url) {
            return url;
        }
        let mut upgraded = url;
        // URL canonicalization removes an explicit default `:80`; a
        // non-default port remains and must be preserved by RFC 6797.
        upgraded
            .set_scheme("https")
            .expect("an HTTP URL can always be upgraded to HTTPS");
        upgraded
    }
}

/// Parse the two HSTS directives Steer acts on. Unknown extensions (including
/// `preload`) are ignored, while malformed or duplicate security directives
/// reject the header instead of guessing.
fn parse_hsts_header(value: &str) -> Option<(Duration, bool)> {
    let mut max_age = None;
    let mut include_subdomains = false;
    let mut saw_include_subdomains = false;

    for directive in value.split(';') {
        let directive = directive.trim();
        if directive.is_empty() {
            continue;
        }
        let (name, parameter) = directive
            .split_once('=')
            .map_or((directive, None), |(name, parameter)| {
                (name.trim(), Some(parameter.trim()))
            });
        if name.eq_ignore_ascii_case("max-age") {
            if max_age.is_some() {
                return None;
            }
            let seconds = parameter?.parse::<u64>().ok()?;
            max_age = Some(Duration::from_secs(seconds));
        } else if name.eq_ignore_ascii_case("includesubdomains") {
            if saw_include_subdomains || parameter.is_some() {
                return None;
            }
            saw_include_subdomains = true;
            include_subdomains = true;
        }
    }

    max_age.map(|max_age| (max_age, include_subdomains))
}

impl LazyReqwestClients {
    fn new(profile: &FingerprintProfile, proxy: Option<String>) -> Self {
        Self {
            profile: profile.clone(),
            proxy,
            http: OnceLock::new(),
            secure: OnceLock::new(),
            insecure: OnceLock::new(),
        }
    }

    fn get(
        &self,
        ignore_certificate_errors: bool,
        needs_tls_roots: bool,
    ) -> Result<reqwest::Client> {
        // A proxy can itself use TLS, even when the destination URL is plain
        // HTTP. Keep proxy clients certificate-capable rather than guessing
        // from the destination scheme alone.
        let needs_tls_roots = needs_tls_roots || self.proxy.is_some();
        let slot = match (needs_tls_roots, ignore_certificate_errors) {
            (false, _) => &self.http,
            (true, true) => &self.insecure,
            (true, false) => &self.secure,
        };
        let cached = slot.get_or_init(|| {
            build_reqwest_client(
                &self.profile,
                ignore_certificate_errors,
                self.proxy.as_deref(),
                needs_tls_roots,
            )
            .map_err(|error| format!("{error:#}"))
        });
        cached
            .as_ref()
            .cloned()
            .map_err(|error| anyhow::anyhow!("{error}"))
    }
}

const NEUTRAL_TOOLING_FALLBACK_ENV: &str = "STEER_TOOLING_ALLOW_NEUTRAL_TRANSPORT";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OriginTransportState {
    Unknown,
    ChromeProbeInFlight,
    ChromeEstablished,
    ReqwestSelected,
    NeutralSelected,
}

#[derive(Debug)]
struct OriginTransportCell {
    state: std::sync::Mutex<OriginTransportState>,
    changed: Notify,
}

impl Default for OriginTransportCell {
    fn default() -> Self {
        Self {
            state: std::sync::Mutex::new(OriginTransportState::Unknown),
            changed: Notify::new(),
        }
    }
}

#[derive(Debug, Default)]
struct OriginTransportTable {
    entries: RwLock<BTreeMap<(String, u16), Arc<OriginTransportCell>>>,
}

enum OriginRequestRoute {
    ProbeChrome(OriginProbeLease),
    Chrome,
    Reqwest,
    Neutral,
}

struct OriginProbeLease {
    cell: Arc<OriginTransportCell>,
    active: bool,
}

impl OriginProbeLease {
    fn complete(mut self, selected: OriginTransportState) -> bool {
        debug_assert!(matches!(
            selected,
            OriginTransportState::ChromeEstablished
                | OriginTransportState::ReqwestSelected
                | OriginTransportState::NeutralSelected
        ));
        let mut state = self
            .cell
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let transitioned = if *state == OriginTransportState::ChromeProbeInFlight {
            *state = selected;
            true
        } else {
            false
        };
        self.active = false;
        drop(state);
        self.cell.changed.notify_waiters();
        transitioned
    }
}

impl Drop for OriginProbeLease {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        let mut state = self
            .cell
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if *state == OriginTransportState::ChromeProbeInFlight {
            *state = OriginTransportState::Unknown;
        }
        drop(state);
        self.cell.changed.notify_waiters();
    }
}

impl OriginTransportTable {
    fn cell(&self, key: &(String, u16)) -> Arc<OriginTransportCell> {
        if let Ok(entries) = self.entries.read() {
            if let Some(cell) = entries.get(key) {
                return cell.clone();
            }
        }

        let mut entries = self
            .entries
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        entries
            .entry(key.clone())
            .or_insert_with(|| Arc::new(OriginTransportCell::default()))
            .clone()
    }

    async fn begin(&self, key: &(String, u16)) -> OriginRequestRoute {
        let cell = self.cell(key);
        loop {
            // Register before inspecting state so a probe completion between
            // the inspection and `.await` cannot strand this waiter.
            let changed = cell.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            let route = {
                let mut state = cell
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                match *state {
                    OriginTransportState::Unknown => {
                        *state = OriginTransportState::ChromeProbeInFlight;
                        Some(OriginRequestRoute::ProbeChrome(OriginProbeLease {
                            cell: cell.clone(),
                            active: true,
                        }))
                    }
                    OriginTransportState::ChromeProbeInFlight => None,
                    OriginTransportState::ChromeEstablished => Some(OriginRequestRoute::Chrome),
                    OriginTransportState::ReqwestSelected => Some(OriginRequestRoute::Reqwest),
                    OriginTransportState::NeutralSelected => Some(OriginRequestRoute::Neutral),
                }
            };
            if let Some(route) = route {
                return route;
            }
            changed.as_mut().await;
        }
    }

    fn record_chrome_response(&self, key: &(String, u16)) {
        let cell = self.cell(key);
        let mut state = cell
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if matches!(
            *state,
            OriginTransportState::Unknown
                | OriginTransportState::ChromeProbeInFlight
                | OriginTransportState::ChromeEstablished
        ) {
            *state = OriginTransportState::ChromeEstablished;
        }
        drop(state);
        cell.changed.notify_waiters();
    }

    #[cfg(test)]
    fn state(&self, key: &(String, u16)) -> OriginTransportState {
        let cell = self.cell(key);
        let state = cell
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *state
    }
}

#[derive(Debug, Clone, Copy)]
enum NativePool {
    Chrome,
    Neutral,
}

/// Strip Chrome-claiming HTTP headers from a request before sending
/// it on the neutral-tooling TLS profile. Leaving them in would
/// produce a wire-level rustls hello *with* a Chrome UA — the worst
/// possible JA3+UA combo for anti-bot vendors. Sec-CH-UA*, the
/// Chrome-shaped User-Agent, and Sec-Fetch-* are all swapped for a
/// minimal "Steer/1.0" tooling signature that reads as a generic
/// developer client.
fn strip_chrome_branding_headers(headers: &mut HeaderMap) {
    let chrome_only = [
        "sec-ch-ua",
        "sec-ch-ua-arch",
        "sec-ch-ua-bitness",
        "sec-ch-ua-full-version",
        "sec-ch-ua-full-version-list",
        "sec-ch-ua-mobile",
        "sec-ch-ua-model",
        "sec-ch-ua-platform",
        "sec-ch-ua-platform-version",
        "sec-ch-ua-wow64",
        "sec-fetch-dest",
        "sec-fetch-mode",
        "sec-fetch-site",
        "sec-fetch-user",
        "upgrade-insecure-requests",
        "x-client-data",
    ];
    for name in chrome_only {
        if let Ok(parsed) = HeaderName::from_bytes(name.as_bytes()) {
            headers.remove(parsed);
        }
    }
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static("Steer/1.0 (+https://opensteer.dev)"),
    );
}

fn host_port_from_url(url: &str) -> Option<(String, u16)> {
    let parsed = Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_string();
    let port = parsed.port_or_known_default()?;
    Some((host, port))
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct HttpAuthCacheKey {
    origin: String,
    scheme: String,
    realm: String,
}

#[derive(Debug, Default)]
pub struct ClearableCookieJar {
    inner: RwLock<Jar>,
    script_store: RwLock<cookie_store::CookieStore>,
}

impl ClearableCookieJar {
    fn add_cookie_str(&self, cookie: &str, url: &Url) {
        if let Ok(jar) = self.inner.read() {
            jar.add_cookie_str(cookie, url);
        }
        if let Ok(mut store) = self.script_store.write() {
            let _ = store.parse(cookie, url);
        }
    }

    fn clear(&self) {
        if let Ok(mut jar) = self.inner.write() {
            *jar = Jar::default();
        }
        if let Ok(mut store) = self.script_store.write() {
            store.clear();
        }
    }

    fn document_cookie_header(&self, url: &Url) -> Option<HeaderValue> {
        let store = self.script_store.read().ok()?;
        let value = store
            .matches(url)
            .into_iter()
            .filter(|cookie| !cookie.http_only().unwrap_or(false))
            .map(|cookie| format!("{}={}", cookie.name(), cookie.value()))
            .collect::<Vec<_>>()
            .join("; ");
        (!value.is_empty())
            .then(|| HeaderValue::from_str(&value).ok())
            .flatten()
    }
}

impl CookieStore for ClearableCookieJar {
    fn set_cookies(&self, cookie_headers: &mut dyn Iterator<Item = &HeaderValue>, url: &Url) {
        let cookie_headers = cookie_headers.cloned().collect::<Vec<_>>();
        if let Ok(jar) = self.inner.read() {
            jar.set_cookies(&mut cookie_headers.iter(), url);
        }
        if let Ok(mut store) = self.script_store.write() {
            for header in &cookie_headers {
                if let Ok(header) = header.to_str() {
                    let _ = store.parse(header, url);
                }
            }
        }
    }

    fn cookies(&self, url: &Url) -> Option<HeaderValue> {
        self.inner.read().ok().and_then(|jar| jar.cookies(url))
    }
}

pub fn chrome_tls_baseline() -> TlsClientProfile {
    TlsClientProfile {
        alpn: vec!["h2", "http/1.1"],
        cipher_suites: vec![
            "TLS_AES_128_GCM_SHA256",
            "TLS_AES_256_GCM_SHA384",
            "TLS_CHACHA20_POLY1305_SHA256",
            "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256",
            "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256",
            "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384",
            "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384",
            "TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256",
            "TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256",
        ],
        supported_groups: vec!["X25519", "P-256", "P-384"],
        notes: vec![
            "The native client now installs a preconfigured rustls ClientConfig with Chrome-leaning cipher-suite and key-share ordering.",
            "reqwest still does not expose every BoringSSL detail, so GREASE, delegated credentials, and exact JA3/JA4 parity remain out of reach without a lower-level transport.",
        ],
    }
}

/// Install `ring` as the process-wide default `rustls::crypto::CryptoProvider`.
///
/// We link two crypto providers in the same binary: `aws-lc-rs` from
/// `steer-tls` (our hand-built TLS stack) and `ring` from rustls's
/// own crate features (used by `reqwest`'s rustls backend). Rustls
/// 0.23 refuses to auto-pick when more than one is present and
/// instead panics on first TLS use with
/// "Could not automatically determine the process-level
/// CryptoProvider from Rustls crate features". This was observed
/// once-per-load against `steer-cli` during the agent reliability
/// runs and is a real instability source — the panicking thread is a
/// reqwest worker, so the host process keeps running but the
/// in-flight request is lost. We pin `ring` here because that is the
/// feature reqwest's rustls is configured with, which keeps the
/// fallback transport's crypto consistent. The native transport in
/// `steer-tls` does its own crypto via `aws-lc-rs` directly, so this
/// only affects reqwest's TLS path.
fn ensure_crypto_provider_installed() {
    use std::sync::OnceLock;
    static INSTALLED: OnceLock<()> = OnceLock::new();
    INSTALLED.get_or_init(|| {
        // `install_default` is a no-op (returns Err) if some other
        // caller already installed a provider — that's fine, we just
        // need *one* to be present before any rustls handshake runs.
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

impl SteerHttpClient {
    pub fn new(profile: &FingerprintProfile) -> Result<Self> {
        Self::new_with_proxy(profile, None)
    }

    /// Build a client, optionally routing all reqwest traffic through `proxy`
    /// (e.g. `"http://user:pass@host:port"`). When a proxy is set, the native
    /// TLS+H2 transport is disabled so the request actually goes through
    /// reqwest's proxy layer.
    pub fn new_with_proxy(profile: &FingerprintProfile, proxy: Option<&str>) -> Result<Self> {
        Self::new_with_proxy_and_cache_config(profile, proxy, HttpCacheConfig::from_env())
    }

    fn new_with_proxy_and_cache_config(
        profile: &FingerprintProfile,
        proxy: Option<&str>,
        cache_config: HttpCacheConfig,
    ) -> Result<Self> {
        let proxy = proxy
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        if let Some(proxy) = proxy.as_deref() {
            // Preserve construction-time validation even though the expensive
            // reqwest client/pool itself is now initialized on first use.
            let _ = reqwest::Proxy::all(proxy).context("invalid proxy URL")?;
        }
        let cookie_jar = Arc::new(ClearableCookieJar::default());
        let reqwest_clients = Arc::new(LazyReqwestClients::new(profile, proxy.clone()));

        Ok(Self {
            reqwest_clients,
            cookie_jar,
            http_auth_cache: Arc::new(RwLock::new(BTreeMap::new())),
            accepted_client_hints: Arc::new(RwLock::new(BTreeMap::new())),
            hsts: Arc::new(HstsStore::default()),
            http_cache: Arc::new(BrowserHttpCache::new(cache_config)),
            http_cache_disabled: Arc::new(AtomicBool::new(false)),
            profile: profile.clone(),
            ignore_certificate_errors: Arc::new(AtomicBool::new(false)),
            // Proxy only applies to the reqwest transport; force it on when set.
            use_native_transport: proxy.is_none() && native_transport_enabled(),
            native_pool: steer_http::ConnectionPool::new(),
            native_pool_neutral: steer_http::ConnectionPool::with_profile(
                steer_http::generic_tooling_profile(),
            ),
            allow_neutral_tooling_fallback: neutral_tooling_fallback_enabled(),
            origin_transports: Arc::new(OriginTransportTable::default()),
        })
    }

    /// Create a request/session-local cookie and HTTP-auth context while
    /// retaining the expensive transport pools and public origin policy.
    ///
    /// This is the isolation boundary for a new persistent browser context:
    /// cookies, credentials, and cached representations never cross contexts,
    /// while native TLS/H2 connections, transport identity decisions, client
    /// hints, and HSTS remain warm.
    pub fn isolated_session_state(&self) -> Self {
        Self {
            reqwest_clients: self.reqwest_clients.clone(),
            cookie_jar: Arc::new(ClearableCookieJar::default()),
            http_auth_cache: Arc::new(RwLock::new(BTreeMap::new())),
            accepted_client_hints: self.accepted_client_hints.clone(),
            hsts: self.hsts.clone(),
            http_cache: Arc::new(self.http_cache.isolated()),
            http_cache_disabled: Arc::new(AtomicBool::new(false)),
            profile: self.profile.clone(),
            ignore_certificate_errors: self.ignore_certificate_errors.clone(),
            use_native_transport: self.use_native_transport,
            native_pool: self.native_pool.clone(),
            native_pool_neutral: self.native_pool_neutral.clone(),
            allow_neutral_tooling_fallback: self.allow_neutral_tooling_fallback,
            origin_transports: self.origin_transports.clone(),
        }
    }

    /// Create a one-shot request context with no HTTP response storage.
    ///
    /// A stateless browse/search call cannot reuse a cached representation on
    /// a later navigation, so retaining its response body only raises peak
    /// RSS. Cookie/auth isolation and warm transport sharing are otherwise
    /// identical to `isolated_session_state`.
    pub fn stateless_session_state(&self) -> Self {
        let mut state = self.isolated_session_state();
        state.http_cache = Arc::new(BrowserHttpCache::disabled());
        state
    }

    pub async fn fetch(&self, url: &str, mut options: FetchOptions) -> Result<FetchResponse> {
        let effective_url = self
            .hsts
            .upgrade_url(Url::parse(url).with_context(|| format!("invalid URL: {url}"))?);
        apply_cache_mode_request_headers(&mut options.headers, options.cache_mode);

        // `only-if-cached` is an absolute no-wire contract. Reject unsupported
        // methods and every conservative cache-bypass case before unsafe
        // invalidation or transport dispatch can occur.
        if options.cache_mode == FetchCacheMode::OnlyIfCached
            && (!matches!(options.method.as_str(), "GET" | "HEAD") || options.body.is_some())
        {
            anyhow::bail!("only-if-cached request had no reusable cached response");
        }

        // RFC 9111 invalidation is triggered by successful unsafe requests.
        // Drop the directly-addressed entry before dispatch as well: if a
        // mutation reaches the origin but its response is lost, retaining a
        // known-old representation is more dangerous than taking a cache miss.
        if method_is_unsafe(&options.method) {
            let mut mutation =
                UnsafeCacheMutationGuard::begin(self.http_cache.clone(), effective_url.clone());
            let response = self
                .fetch_uncached_inner(effective_url.as_str(), options, None, Some(&mut mutation))
                .await?;
            if (200..400).contains(&response.status) {
                self.invalidate_after_unsafe_request(&effective_url, &response);
            }
            drop(mutation);
            return Ok(response);
        }

        // The explicit neutral-tooling transport is a different HTTP identity.
        // It is intentionally never mixed with entries keyed from the browser
        // profile's request headers.
        if !self.http_cache.enabled()
            || self.http_cache_disabled.load(Ordering::Acquire)
            || self.allow_neutral_tooling_fallback
            // GET/HEAD request content has no generally defined cache-key
            // semantics. Never alias two nonstandard body-bearing requests by
            // URL alone.
            || options.body.is_some()
            // Preserve transport behavior for explicitly supplied identity
            // headers. In particular, credential modes and the native versus
            // reqwest cookie-jar paths can alter these headers differently;
            // bypassing prevents a response from being stored under a
            // synthetic identity that was not actually sent.
            || options.headers.contains_key(COOKIE)
            || options.headers.contains_key(AUTHORIZATION)
            || options.headers.contains_key(header_name("proxy-authorization"))
            || options.cache_mode == FetchCacheMode::NoStore
            || (effective_url.scheme() == "https" && self.ignore_certificate_errors())
        {
            if options.cache_mode == FetchCacheMode::OnlyIfCached {
                anyhow::bail!("only-if-cached request had no reusable cached response");
            }
            return self.fetch_uncached(effective_url.as_str(), options).await;
        }

        let cache_partition = options.cache_partition.clone().or_else(|| {
            (options.resource == FetchResource::Document)
                .then(|| FetchCachePartition::for_top_level(effective_url.as_str()))
                .flatten()
        });
        let Some(cache_partition) = cache_partition else {
            if options.cache_mode == FetchCacheMode::OnlyIfCached {
                anyhow::bail!("only-if-cached request had no reusable cached response");
            }
            return self.fetch_uncached(effective_url.as_str(), options).await;
        };
        let prepared_headers = self.cache_request_headers(&effective_url, &options)?;
        let Some(cache_request) = CacheRequest::new(
            &options.method,
            &effective_url,
            &prepared_headers,
            &cache_partition,
            options.cache_mode,
        ) else {
            if options.cache_mode == FetchCacheMode::OnlyIfCached {
                anyhow::bail!("only-if-cached request had no reusable cached response");
            }
            return self.fetch_uncached(effective_url.as_str(), options).await;
        };
        let visible_request_headers = normalize_headers(&prepared_headers);

        if options.cache_mode == FetchCacheMode::Reload {
            // Reload means "bypass old, replace with new", not merely
            // "ignore old for this one request". Remove every Vary variant
            // before dispatch so an uncacheable/error response cannot leave
            // the previously cached representation available for a later
            // ordinary navigation (stale resurrection).
            self.http_cache.invalidate_url(&effective_url);
            let generation = self.http_cache.generation(&effective_url);
            let started_at = Instant::now();
            let response = self
                .fetch_uncached_prepared(effective_url.as_str(), options, prepared_headers)
                .await?;
            self.store_http_cache_if_enabled(
                &cache_request,
                &response,
                CacheTiming::from_request(started_at),
                generation,
            );
            return Ok(response);
        }

        match self.http_cache.lookup(&cache_request, Instant::now()) {
            CacheLookup::Fresh(mut response) => {
                // No bytes went on the wire, but consumers that inspect Steer's
                // network record should see the headers this request would have
                // used, not those from an older request that populated the body.
                response.request_headers = visible_request_headers;
                Ok(response)
            }
            CacheLookup::Miss => {
                if options.cache_mode == FetchCacheMode::OnlyIfCached {
                    anyhow::bail!("only-if-cached request had no reusable cached response");
                }
                let generation = self.http_cache.generation(&effective_url);
                let started_at = Instant::now();
                let response = self
                    .fetch_uncached_prepared(effective_url.as_str(), options, prepared_headers)
                    .await?;
                self.store_http_cache_if_enabled(
                    &cache_request,
                    &response,
                    CacheTiming::from_request(started_at),
                    generation,
                );
                Ok(response)
            }
        }
    }

    fn store_http_cache_if_enabled(
        &self,
        request: &CacheRequest,
        response: &FetchResponse,
        timing: CacheTiming,
        generation: CacheGeneration,
    ) {
        if !self.http_cache_disabled.load(Ordering::Acquire) && !self.ignore_certificate_errors() {
            self.http_cache
                .store_if_generation(request, response, timing, generation);
        }
    }

    fn cache_request_headers(&self, url: &Url, options: &FetchOptions) -> Result<HeaderMap> {
        let include_credentials = credentials_are_included(url, options);
        let accepted_client_hints = self.accepted_client_hints_for(url);
        let mut headers = chrome_request_headers_with_accepted_client_hints(
            &self.profile,
            url,
            options,
            &accepted_client_hints,
        )?;
        if !include_credentials {
            headers.remove(COOKIE);
            headers.remove(AUTHORIZATION);
            return Ok(headers);
        }
        if !headers.contains_key(COOKIE) {
            if let Some(cookie_value) = self.cookie_jar.cookies(url) {
                headers.insert(COOKIE, cookie_value);
            }
        }
        if !headers.contains_key(AUTHORIZATION) {
            if let Some(authorization) = self.cached_basic_auth_header(url) {
                headers.insert(AUTHORIZATION, authorization);
            }
        }
        Ok(headers)
    }

    fn invalidate_after_unsafe_request(&self, initial_url: &Url, response: &FetchResponse) {
        self.http_cache.invalidate_url(initial_url);
        if let Ok(final_url) = Url::parse(&response.url) {
            self.http_cache.invalidate_url(&final_url);
            self.invalidate_same_origin_locations(&final_url, &response.headers);
        }
        for redirect in &response.redirects {
            if let Ok(redirect_url) = Url::parse(&redirect.url) {
                self.http_cache.invalidate_url(&redirect_url);
                self.invalidate_same_origin_locations(&redirect_url, &redirect.headers);
            }
        }
    }

    fn invalidate_same_origin_locations(
        &self,
        base_url: &Url,
        headers: &BTreeMap<String, Vec<String>>,
    ) {
        for name in ["location", "content-location"] {
            for value in headers.get(name).into_iter().flatten() {
                let Ok(target) = base_url.join(value) else {
                    continue;
                };
                if target.origin() == base_url.origin() {
                    self.http_cache.invalidate_url(&target);
                }
            }
        }
    }

    async fn fetch_uncached(&self, url: &str, options: FetchOptions) -> Result<FetchResponse> {
        self.fetch_uncached_inner(url, options, None, None).await
    }

    /// Dispatch a cacheable first hop with the exact headers used to construct
    /// its cache key. Redirect hops still rebuild normally for their new URL.
    async fn fetch_uncached_prepared(
        &self,
        url: &str,
        options: FetchOptions,
        prepared_headers: HeaderMap,
    ) -> Result<FetchResponse> {
        self.fetch_uncached_inner(url, options, Some(prepared_headers), None)
            .await
    }

    async fn fetch_uncached_inner(
        &self,
        url: &str,
        options: FetchOptions,
        initial_headers: Option<HeaderMap>,
        mut unsafe_mutation: Option<&mut UnsafeCacheMutationGuard>,
    ) -> Result<FetchResponse> {
        // Architecture summary:
        //
        // 1. Try the **Chrome-shaped native** transport first. This is
        //    the byte-perfect Chrome ClientHello + HTTP/2 SETTINGS
        //    that gets us past JA3/JA4 detectors *and* delivers full
        //    browser-class headers to standards-compliant origins
        //    (Google, Apple, Cloudflare, Akamai-non-BMP, vanilla Nginx).
        //
        // 2. Any HTTP response establishes Chrome for the origin for this
        //    client's lifetime. That includes 403/429 challenge responses:
        //    receiving the wrong document is not a transport failure and must
        //    never trigger an identity switch.
        //
        // 3. A hard transport error before the origin has produced any HTTP
        //    response may select a fallback exactly once. Normal browsing
        //    selects reqwest while retaining this client's configured Chrome
        //    UA, client hints, cookies, and auth state. Tooling may explicitly
        //    opt into the coherent neutral pair (generic-tooling TLS +
        //    `Steer/1.0` HTTP) instead. Either decision is sticky per origin.
        //
        // The native pool is HTTPS-only by design — its whole reason
        // for existing is the TLS+H2 fingerprint surface. Plain HTTP
        // requests have no TLS layer to fingerprint, so they take the
        // reqwest path (which speaks HTTP and HTTPS both). Explicit proxy and
        // `STEER_USE_NATIVE_TRANSPORT=0` modes also select reqwest up front.
        let effective_url = self
            .hsts
            .upgrade_url(Url::parse(url).with_context(|| format!("invalid URL: {url}"))?);
        let url = effective_url.as_str();
        let scheme_is_https = effective_url.scheme() == "https";
        if self.use_native_transport && scheme_is_https {
            let host_port = host_port_from_url(url)
                .ok_or_else(|| anyhow::anyhow!("HTTPS URL has no routable host: {url}"))?;
            match self.origin_transports.begin(&host_port).await {
                OriginRequestRoute::Chrome => {
                    return self
                        .fetch_native(
                            url,
                            options,
                            initial_headers,
                            unsafe_mutation.as_deref_mut(),
                        )
                        .await
                        .with_context(|| {
                        format!(
                            "Chrome-native transport failed after Chrome was established for {}:{}; refusing to switch transport",
                            host_port.0, host_port.1
                        )
                    });
                }
                OriginRequestRoute::Reqwest => {
                    return self
                        .fetch_reqwest_with_retry(
                            url,
                            options,
                            initial_headers,
                            unsafe_mutation.as_deref_mut(),
                        )
                        .await;
                }
                OriginRequestRoute::Neutral => {
                    return self
                        .fetch_native_neutral(
                            url,
                            options,
                            initial_headers,
                            unsafe_mutation.as_deref_mut(),
                        )
                        .await
                        .with_context(|| {
                            format!(
                                "sticky neutral tooling transport failed for {}:{}",
                                host_port.0, host_port.1
                            )
                        });
                }
                OriginRequestRoute::ProbeChrome(probe) => {
                    match self
                        .fetch_native(
                            url,
                            options.clone(),
                            initial_headers.clone(),
                            unsafe_mutation.as_deref_mut(),
                        )
                        .await
                    {
                        Ok(response) => {
                            probe.complete(OriginTransportState::ChromeEstablished);
                            if response_is_anti_bot_challenge(&response, url)
                                && std::env::var_os("STEER_NATIVE_TRACE_TRANSPORT").is_some()
                            {
                                eprintln!(
                                    "[steer-net] Chrome-native returned a challenge for {url} status={}; Chrome remains sticky for this origin",
                                    response.status
                                );
                            }
                            return Ok(response);
                        }
                        Err(native_error) if self.allow_neutral_tooling_fallback => {
                            if !probe.complete(OriginTransportState::NeutralSelected) {
                                return Err(native_error.context(format!(
                                    "Chrome-native transport failed after an HTTP response established Chrome for {}:{}; refusing to switch transport",
                                    host_port.0, host_port.1
                                )));
                            }
                            if std::env::var_os("STEER_NATIVE_TRACE_TRANSPORT").is_some() {
                                eprintln!(
                                    "[steer-net] initial Chrome-native transport failed for {url}: {native_error}; selecting explicitly enabled neutral tooling transport for this origin"
                                );
                            }
                            return self
                                .fetch_native_neutral(
                                    url,
                                    options,
                                    initial_headers,
                                    unsafe_mutation.as_deref_mut(),
                                )
                                .await
                                .with_context(|| {
                                    format!(
                                        "Chrome-native failed before any HTTP response for {url}: {native_error}; sticky neutral tooling fallback also failed"
                                    )
                                });
                        }
                        Err(native_error) => {
                            if !probe.complete(OriginTransportState::ReqwestSelected) {
                                return Err(native_error.context(format!(
                                    "Chrome-native transport failed after an HTTP response established Chrome for {}:{}; refusing to switch transport",
                                    host_port.0, host_port.1
                                )));
                            }
                            if std::env::var_os("STEER_NATIVE_TRACE_TRANSPORT").is_some() {
                                eprintln!(
                                    "[steer-net] initial Chrome-native transport failed for {url}: {native_error}; selecting reqwest with the configured Chrome HTTP profile for this origin"
                                );
                            }
                            return self
                                .fetch_reqwest_with_retry(
                                    url,
                                    options,
                                    initial_headers,
                                    unsafe_mutation.as_deref_mut(),
                                )
                                .await
                                .with_context(|| {
                                    format!(
                                        "Chrome-native failed before any HTTP response for {url}: {native_error}; sticky reqwest fallback also failed"
                                    )
                                });
                        }
                    }
                }
            }
        }
        self.fetch_reqwest_with_retry(url, options, initial_headers, unsafe_mutation)
            .await
    }

    async fn fetch_reqwest_with_retry(
        &self,
        url: &str,
        options: FetchOptions,
        initial_headers: Option<HeaderMap>,
        mut unsafe_mutation: Option<&mut UnsafeCacheMutationGuard>,
    ) -> Result<FetchResponse> {
        let first = self
            .fetch_reqwest(
                url,
                options.clone(),
                initial_headers.clone(),
                unsafe_mutation.as_deref_mut(),
            )
            .await;
        match first {
            Ok(response) => Ok(response),
            Err(err)
                if is_idempotent_method(&options.method) && is_transient_network_error(&err) =>
            {
                eprintln!(
                    "[steer-net] reqwest fetch transiently failed for {url}: {err}; retrying once"
                );
                self.fetch_reqwest(url, options, initial_headers, unsafe_mutation)
                    .await
            }
            Err(err) => Err(err),
        }
    }

    async fn fetch_reqwest(
        &self,
        url: &str,
        options: FetchOptions,
        initial_headers: Option<HeaderMap>,
        mut unsafe_mutation: Option<&mut UnsafeCacheMutationGuard>,
    ) -> Result<FetchResponse> {
        let mut request_url = Url::parse(url).with_context(|| format!("invalid URL: {url}"))?;
        let mut method = options.method.clone();
        let mut body = options.body.clone();
        let mut hop_headers = options.headers.clone();
        let mut redirects = Vec::new();
        let mut initial_headers = initial_headers;

        loop {
            if method_is_unsafe(&method) {
                if let Some(mutation) = unsafe_mutation.as_deref_mut() {
                    mutation.track(&request_url);
                }
            }
            let hop_options = FetchOptions {
                method: method.clone(),
                headers: hop_headers.clone(),
                body: body.clone(),
                resource: options.resource,
                referrer: options.referrer.clone(),
                credential_origin: options.credential_origin.clone(),
                timeout: options.timeout,
                redirect: options.redirect,
                credentials: options.credentials,
                cache_mode: options.cache_mode,
                cache_partition: options.cache_partition.clone(),
            };
            let include_credentials = credentials_are_included(&request_url, &hop_options);
            let headers = if let Some(headers) = initial_headers.take() {
                headers
            } else {
                let accepted_client_hints = self.accepted_client_hints_for(&request_url);
                let mut headers = chrome_request_headers_with_accepted_client_hints(
                    &self.profile,
                    &request_url,
                    &hop_options,
                    &accepted_client_hints,
                )?;
                if !include_credentials {
                    headers.remove(COOKIE);
                } else {
                    if !headers.contains_key(COOKIE) {
                        if let Some(cookie_value) = self.cookie_jar.cookies(&request_url) {
                            headers.insert(COOKIE, cookie_value);
                        }
                    }
                    if !headers.contains_key(AUTHORIZATION) {
                        if let Some(authorization) = self.cached_basic_auth_header(&request_url) {
                            headers.insert(AUTHORIZATION, authorization);
                        }
                    }
                }
                headers
            };
            let request_headers = normalize_headers(&headers);
            let client = self.active_client(request_url.scheme() == "https")?;
            let mut request = client
                .request(method.clone(), request_url.clone())
                .headers(headers);

            if let Some(timeout) = options.timeout {
                request = request.timeout(timeout);
            }

            if let Some(body) = body.clone() {
                request = request.body(body);
            }

            let response = request
                .send()
                .await
                .with_context(|| format!("request failed for {request_url}"))?;
            self.record_accepted_client_hints(&request_url, response.headers());
            self.hsts.observe_response(
                &request_url,
                response.headers(),
                self.ignore_certificate_errors(),
            );
            if include_credentials {
                for value in response.headers().get_all(header_name("set-cookie")) {
                    let Ok(cookie_str) = value.to_str() else {
                        continue;
                    };
                    self.cookie_jar.add_cookie_str(cookie_str, &request_url);
                }
            }
            let status = response.status();
            let response_headers = normalize_headers(response.headers());

            if status.is_redirection() {
                if options.redirect == FetchRedirectMode::Error {
                    anyhow::bail!("redirect blocked by fetch redirect mode for {request_url}");
                }
                if options.redirect == FetchRedirectMode::Manual {
                    return finalize_fetch_response(
                        response,
                        request_headers,
                        redirects,
                        options.resource,
                        &method,
                    )
                    .await;
                }
                let Some(location) = response.headers().get(LOCATION) else {
                    return finalize_fetch_response(
                        response,
                        request_headers,
                        redirects,
                        options.resource,
                        &method,
                    )
                    .await;
                };
                let location = location
                    .to_str()
                    .context("redirect Location header was not valid UTF-8")?;
                let next_url = request_url
                    .join(location)
                    .with_context(|| format!("invalid redirect Location header: {location}"))?;
                let next_url = self.hsts.upgrade_url(next_url);
                // A reload bypasses every URL it actually traverses, not only
                // the caller's first-hop URL. Likewise, once an unsafe
                // request starts, every followed redirect target belongs to
                // the mutation interval even when 301/302/303 rewrites the
                // next hop to GET. Invalidate before dispatch so failure or
                // cancellation cannot resurrect an older target entry.
                if options.cache_mode == FetchCacheMode::Reload {
                    self.http_cache.invalidate_url(&next_url);
                }
                if let Some(mutation) = unsafe_mutation.as_deref_mut() {
                    mutation.track(&next_url);
                }
                let origin_changed = request_url.origin() != next_url.origin();
                redirects.push(FetchRedirect {
                    url: request_url.to_string(),
                    method: method.as_str().to_string(),
                    status: status.as_u16(),
                    protocol: response_protocol(response.version()).to_string(),
                    encoded_body_size: response_encoded_body_size(
                        &response_headers,
                        0,
                        &method,
                        status.as_u16(),
                    ),
                    request_headers,
                    headers: response_headers,
                });
                if redirects.len() > MAX_REDIRECTS {
                    anyhow::bail!("too many redirects while fetching {url}");
                }
                update_method_for_redirect(
                    status.as_u16(),
                    &mut method,
                    &mut body,
                    &mut hop_headers,
                );
                if origin_changed {
                    strip_cors_non_wildcard_request_headers(&mut hop_headers);
                }
                request_url = next_url;
                continue;
            }

            return finalize_fetch_response(
                response,
                request_headers,
                redirects,
                options.resource,
                &method,
            )
            .await;
        }
    }

    /// Hand-built TLS+H2/H1 transport variant of [`Self::fetch`].
    ///
    /// Drives the wire through `steer-http::SteerNetClient` so the
    /// browser advertises the byte-exact Chrome ClientHello, GREASE,
    /// hybrid PQ key share, HTTP/2 SETTINGS shape, and HPACK ordering
    /// that an ordinary Chrome install does — none of which `reqwest`
    /// exposes. Cookie jar reuse, redirect handling, and Accept-CH
    /// persistence stay identical.
    async fn fetch_native(
        &self,
        url: &str,
        options: FetchOptions,
        initial_headers: Option<HeaderMap>,
        unsafe_mutation: Option<&mut UnsafeCacheMutationGuard>,
    ) -> Result<FetchResponse> {
        self.fetch_native_with_pool(
            url,
            options,
            NativePool::Chrome,
            initial_headers,
            unsafe_mutation,
        )
        .await
    }

    /// Same as `fetch_native` but always dispatches through the
    /// neutral-tooling pool (no Chrome wire-shape claims). The
    /// request headers are also stripped of the Chrome User-Agent
    /// and Client-Hints — claiming Chrome at the HTTP layer while
    /// presenting a non-Chrome TLS shape would be exactly the
    /// "fake Chrome" signal the neutral path exists to avoid.
    async fn fetch_native_neutral(
        &self,
        url: &str,
        options: FetchOptions,
        initial_headers: Option<HeaderMap>,
        unsafe_mutation: Option<&mut UnsafeCacheMutationGuard>,
    ) -> Result<FetchResponse> {
        self.fetch_native_with_pool(
            url,
            options,
            NativePool::Neutral,
            initial_headers,
            unsafe_mutation,
        )
        .await
    }

    async fn fetch_native_with_pool(
        &self,
        url: &str,
        options: FetchOptions,
        which: NativePool,
        initial_headers: Option<HeaderMap>,
        mut unsafe_mutation: Option<&mut UnsafeCacheMutationGuard>,
    ) -> Result<FetchResponse> {
        let mut request_url = Url::parse(url).with_context(|| format!("invalid URL: {url}"))?;
        let mut method = options.method.clone();
        let mut body = options.body.clone();
        let mut hop_headers = options.headers.clone();
        let mut redirects = Vec::new();
        let mut initial_headers = initial_headers;

        let pool: &steer_http::ConnectionPool = match which {
            NativePool::Chrome => &self.native_pool,
            NativePool::Neutral => &self.native_pool_neutral,
        };

        loop {
            if method_is_unsafe(&method) {
                if let Some(mutation) = unsafe_mutation.as_deref_mut() {
                    mutation.track(&request_url);
                }
            }
            let hop_options = FetchOptions {
                method: method.clone(),
                headers: hop_headers.clone(),
                body: body.clone(),
                resource: options.resource,
                referrer: options.referrer.clone(),
                credential_origin: options.credential_origin.clone(),
                timeout: options.timeout,
                redirect: options.redirect,
                credentials: options.credentials,
                cache_mode: options.cache_mode,
                cache_partition: options.cache_partition.clone(),
            };
            let include_credentials = credentials_are_included(&request_url, &hop_options);
            let headers = if let Some(headers) = initial_headers.take() {
                headers
            } else {
                let accepted_client_hints = self.accepted_client_hints_for(&request_url);
                let mut headers = chrome_request_headers_with_accepted_client_hints(
                    &self.profile,
                    &request_url,
                    &hop_options,
                    &accepted_client_hints,
                )?;
                if matches!(which, NativePool::Neutral) {
                    strip_chrome_branding_headers(&mut headers);
                }
                if !include_credentials {
                    headers.remove(COOKIE);
                } else {
                    if !headers.contains_key(AUTHORIZATION) {
                        if let Some(authorization) = self.cached_basic_auth_header(&request_url) {
                            headers.insert(AUTHORIZATION, authorization);
                        }
                    }
                    if let Some(cookie_value) = self.cookie_jar.cookies(&request_url) {
                        headers.insert(COOKIE, cookie_value);
                    }
                }
                headers
            };
            let request_headers = normalize_headers(&headers);
            let response = native_transport_send(
                pool,
                &method,
                &request_url,
                &headers,
                body.clone(),
                options.timeout,
            )
            .await?;
            if matches!(which, NativePool::Chrome) {
                if let Some(origin) = host_port_from_url(request_url.as_str()) {
                    // Record the boundary at the moment an HTTP response
                    // exists, not only after the whole redirect chain
                    // completes. A later hop may fail, but that must not make
                    // us reinterpret the already-observed origin as an
                    // unestablished transport and retry it through reqwest.
                    self.origin_transports.record_chrome_response(&origin);
                }
            }
            self.record_accepted_client_hints(&request_url, &response.headers);
            self.hsts.observe_response(
                &request_url,
                &response.headers,
                self.ignore_certificate_errors(),
            );
            if include_credentials {
                for value in response.headers.get_all(header_name("set-cookie")) {
                    let Ok(cookie_str) = value.to_str() else {
                        continue;
                    };
                    self.cookie_jar.add_cookie_str(cookie_str, &request_url);
                }
            }

            let status = response.status;
            let response_headers = normalize_headers(&response.headers);

            let limit = max_body_bytes_for(options.resource);
            if (response.body.len() as u64) > limit {
                anyhow::bail!("response body exceeds size limit (>{limit} bytes)");
            }

            if (300..400).contains(&status) {
                if options.redirect == FetchRedirectMode::Error {
                    anyhow::bail!("redirect blocked by fetch redirect mode for {request_url}");
                }
                if options.redirect == FetchRedirectMode::Manual {
                    return Ok(FetchResponse {
                        url: request_url.to_string(),
                        status,
                        from_http_cache: false,
                        protocol: response.protocol.clone(),
                        encoded_body_size: response_encoded_body_size(
                            &response_headers,
                            response.body.len(),
                            &method,
                            status,
                        ),
                        request_headers,
                        headers: response_headers,
                        body: response.body.into(),
                        redirects,
                    });
                }
                let Some(location) = response.headers.get(LOCATION) else {
                    return Ok(FetchResponse {
                        url: request_url.to_string(),
                        status,
                        from_http_cache: false,
                        protocol: response.protocol.clone(),
                        encoded_body_size: response_encoded_body_size(
                            &response_headers,
                            response.body.len(),
                            &method,
                            status,
                        ),
                        request_headers,
                        headers: response_headers,
                        body: response.body.into(),
                        redirects,
                    });
                };
                let location = location
                    .to_str()
                    .context("redirect Location header was not valid UTF-8")?;
                let next_url = request_url
                    .join(location)
                    .with_context(|| format!("invalid redirect Location header: {location}"))?;
                let next_url = self.hsts.upgrade_url(next_url);
                if options.cache_mode == FetchCacheMode::Reload {
                    self.http_cache.invalidate_url(&next_url);
                }
                if let Some(mutation) = unsafe_mutation.as_deref_mut() {
                    mutation.track(&next_url);
                }
                let origin_changed = request_url.origin() != next_url.origin();
                redirects.push(FetchRedirect {
                    url: request_url.to_string(),
                    method: method.as_str().to_string(),
                    status,
                    protocol: response.protocol.clone(),
                    encoded_body_size: response_encoded_body_size(
                        &response_headers,
                        response.body.len(),
                        &method,
                        status,
                    ),
                    request_headers,
                    headers: response_headers,
                });
                if redirects.len() > MAX_REDIRECTS {
                    anyhow::bail!("too many redirects while fetching {url}");
                }
                update_method_for_redirect(status, &mut method, &mut body, &mut hop_headers);
                if origin_changed {
                    strip_cors_non_wildcard_request_headers(&mut hop_headers);
                }
                request_url = next_url;
                continue;
            }

            return Ok(FetchResponse {
                url: request_url.to_string(),
                status,
                from_http_cache: false,
                protocol: response.protocol,
                encoded_body_size: response_encoded_body_size(
                    &response_headers,
                    response.body.len(),
                    &method,
                    status,
                ),
                request_headers,
                headers: response_headers,
                body: response.body.into(),
                redirects,
            });
        }
    }

    pub fn fetch_sync(&self, url: &str, options: FetchOptions) -> Result<FetchResponse> {
        // Why a process-wide runtime: reqwest's hyper backend spawns an
        // internal "dispatch task" per connection on whichever runtime
        // executes the future. Pre-fix, every `fetch_sync` built a
        // brand-new current-thread runtime, drove the request, and
        // dropped the runtime — which cancels every dispatch task
        // attached to it. The pooled HTTP/2 connection that was
        // multiplexing the next 60 chunk requests would lose its driver
        // mid-stream, surfacing as "client error (SendRequest):
        // dispatch task is gone: runtime dropped the dispatch task" on
        // Twitch's webpack chunk loader (~70% of remaining failures).
        //
        // The shared multi-thread runtime keeps the dispatch task alive
        // for the lifetime of the process, exactly like the network
        // thread inside real Chrome. Hyper now reuses keep-alive
        // sockets across page chunks, and the connection pool inside
        // reqwest behaves as a real browser cache instead of being
        // re-bootstrapped on every request.
        //
        // Two call shapes still have to work:
        //   1. Host plumbing (CDP, sync XHR, sendBeacon) — caller has
        //      no entered tokio context. We schedule onto the shared
        //      runtime via `Handle::block_on`.
        //   2. The host-callback path from steer-js worker —
        //      `Handle::try_current` returns the per-isolate runtime,
        //      so we hop the work to the shared runtime via
        //      `block_in_place` to avoid nested-runtime panic.
        let handle = shared_fetch_runtime().handle().clone();
        if tokio::runtime::Handle::try_current().is_ok() {
            // We're inside some other tokio runtime (typically the
            // per-isolate JS runtime invoking us via spawn_blocking).
            // Hop the future to our shared runtime so reqwest's
            // dispatch task is anchored there.
            let url = url.to_string();
            let client = self.clone();
            let join = handle.spawn(async move { client.fetch(&url, options).await });
            return futures::executor::block_on(join)
                .map_err(|error| anyhow::anyhow!("sync fetch task failed: {error}"))?;
        }
        handle.block_on(self.fetch(url, options))
    }

    pub fn cookie_header_for(&self, url: &str) -> Option<String> {
        let url = Url::parse(url).ok()?;
        self.cookie_jar
            .cookies(&url)
            .and_then(|value| value.to_str().ok().map(str::to_string))
    }

    /// Cookie header exposed to JavaScript's `document.cookie`. Network
    /// requests must include matching HttpOnly cookies, but script reads must
    /// never reveal them.
    pub fn document_cookie_header_for(&self, url: &str) -> Option<String> {
        let url = Url::parse(url).ok()?;
        self.cookie_jar
            .document_cookie_header(&url)
            .and_then(|value| value.to_str().ok().map(str::to_string))
    }

    pub fn set_cookie_str(&self, url: &str, cookie: &str) -> Result<()> {
        let url = Url::parse(url).with_context(|| format!("invalid URL: {url}"))?;
        self.cookie_jar.add_cookie_str(cookie, &url);
        Ok(())
    }

    pub fn clear_cookies(&self) {
        self.cookie_jar.clear();
    }

    /// Clear only this browser context's in-memory HTTP representations.
    /// Cookies, HSTS, accepted client hints, credentials, and warm transport
    /// connections are intentionally unaffected.
    pub fn clear_http_cache(&self) {
        self.http_cache.clear();
    }

    /// Return a client handle with target-local HTTP-cache bypass state while
    /// preserving the browser context's cookies, credentials, cache entries,
    /// HSTS/client-hint state, and transport pools.
    pub fn with_http_cache_disabled_flag(&self, disabled: Arc<AtomicBool>) -> Self {
        let mut client = self.clone();
        client.http_cache_disabled = disabled;
        client
    }

    pub fn remember_basic_auth(
        &self,
        origin: &str,
        realm: &str,
        authorization: &str,
    ) -> Result<()> {
        let authorization = HeaderValue::from_str(authorization)
            .context("basic auth Authorization header was not valid")?;
        if let Ok(mut cache) = self.http_auth_cache.write() {
            cache.insert(
                HttpAuthCacheKey {
                    origin: origin.to_string(),
                    scheme: "basic".to_string(),
                    realm: realm.to_string(),
                },
                authorization,
            );
        }
        Ok(())
    }

    fn cached_basic_auth_header(&self, url: &Url) -> Option<HeaderValue> {
        let origin = auth_cache_origin(url)?;
        self.http_auth_cache
            .read()
            .ok()?
            .iter()
            .find(|(key, _)| key.origin == origin && key.scheme == "basic")
            .map(|(_, authorization)| authorization.clone())
    }

    pub fn set_ignore_certificate_errors(&self, ignore: bool) {
        if self
            .ignore_certificate_errors
            .swap(ignore, Ordering::AcqRel)
            != ignore
        {
            self.http_cache.clear();
        }
    }

    pub fn ignore_certificate_errors(&self) -> bool {
        self.ignore_certificate_errors.load(Ordering::Acquire)
    }

    fn accepted_client_hints_for(&self, url: &Url) -> BTreeSet<String> {
        let origin = client_hint_origin_key(url);
        self.accepted_client_hints
            .read()
            .ok()
            .and_then(|hints_by_origin| hints_by_origin.get(&origin).cloned())
            .unwrap_or_default()
    }

    fn record_accepted_client_hints(&self, url: &Url, headers: &HeaderMap) {
        let mut accepted = BTreeSet::new();
        for value in headers.get_all(header_name("accept-ch")) {
            let Ok(value) = value.to_str() else {
                continue;
            };
            for token in value.split(',') {
                let token = token.trim().trim_matches('"').to_ascii_lowercase();
                if token.starts_with("sec-ch-") {
                    accepted.insert(token);
                }
            }
        }
        if accepted.is_empty() {
            return;
        }

        let origin = client_hint_origin_key(url);
        if let Ok(mut hints_by_origin) = self.accepted_client_hints.write() {
            hints_by_origin.entry(origin).or_default().extend(accepted);
        }
    }

    pub fn cookie_jar(&self) -> Arc<ClearableCookieJar> {
        self.cookie_jar.clone()
    }

    fn active_client(&self, needs_tls_roots: bool) -> Result<reqwest::Client> {
        self.reqwest_clients.get(
            self.ignore_certificate_errors.load(Ordering::Relaxed),
            needs_tls_roots,
        )
    }
}

/// Read the `STEER_USE_NATIVE_TRANSPORT` env var at startup.
///
/// The default is **on** — the hand-built `steer-tls` Chrome JA3/JA4
/// stack is the whole reason this engine can talk to bot-protected
/// CDNs (DataDome, Akamai, Kasada, Cloudflare) without an immediate
/// 403/429. `reqwest`'s rustls path produces a recognisably non-
/// Chrome ClientHello — the cipher list and extension permutation
/// don't match BoringSSL — and that is the single biggest tell most
/// JA3 detectors look for. We therefore flip the polarity here: the
/// env var has to be explicitly set to a falsy value (`0`, `false`,
/// `no`, `off`) to disable the native transport, which is only
/// expected when debugging the reqwest fallback in isolation.
///
/// After a hard native failure on an origin that has not produced an HTTP
/// response yet, reqwest may be selected once for compatibility. That
/// selection is sticky for the browser-client lifetime and keeps this
/// configured Chrome HTTP profile, cookie jar, and accepted client hints.
/// Reqwest is also selected up front for plain HTTP, explicit proxy use, or
/// this explicit native-disabled debug mode.
fn native_transport_enabled() -> bool {
    match std::env::var("STEER_USE_NATIVE_TRANSPORT") {
        Ok(v) => {
            let v = v.trim().to_ascii_lowercase();
            !matches!(v.as_str(), "0" | "false" | "no" | "off")
        }
        Err(_) => true,
    }
}

/// Explicit tooling opt-in for changing a configured browser identity to the
/// neutral transport identity. This is deliberately stricter than
/// `native_transport_enabled`: absence, an empty value, and unknown values all
/// mean disabled so production/browser callers cannot enter the neutral path
/// accidentally through a typo.
fn neutral_tooling_fallback_value_enabled(value: Option<&str>) -> bool {
    value.is_some_and(|value| {
        matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
}

fn neutral_tooling_fallback_enabled() -> bool {
    let value = std::env::var(NEUTRAL_TOOLING_FALLBACK_ENV).ok();
    neutral_tooling_fallback_value_enabled(value.as_deref())
}

/// Detect anti-bot challenge responses that indicate a successful
/// native-transport fetch returned the wrong document (DataDome
/// interstitial, Akamai access-denied, PerimeterX captcha gate, etc).
///
/// These responses are always returned unchanged so the engine's challenge
/// diagnostics can classify them without mutating the session identity. The
/// detector remains useful for transport tracing, but it never authorizes a
/// retry on another profile.
///
/// Signals checked:
///   * DataDome: `server: datadome` header, `x-datadome-cid`
///     response header, or body containing the
///     `captcha-delivery.com/interstitial` iframe URL.
///   * Akamai: `server: akamaighost` + 403 status, or body containing
///     the canonical `akam/13/pixel_…` no-JS tracker payload.
///   * PerimeterX (HUMAN Security): body containing `pxhd` cookies
///     mention, the `_px3` challenge cookie marker, or
///     `"Press & hold"` Walmart-style banner.
///
/// All checks are O(body-size) substring scans on the first 2 KB of
/// the response — anti-bot interstitials are small, and we don't want
/// to spend latency scanning multi-megabyte assets.
fn response_is_anti_bot_challenge(response: &FetchResponse, _url: &str) -> bool {
    let status = response.status;
    // Only treat 403/429 as fallback-worthy. A 200 response containing
    // DataDome / Akamai script references is a *cleared* page (the
    // vendor's tracking script ships on every successful page load on
    // their customers' sites), not a challenge — falling back from
    // those would break navigation on Yelp / TripAdvisor / Amazon
    // when the original native fetch already worked.
    if !(status == 403 || status == 429) {
        return false;
    }
    let header_contains = |key: &str, needle: &str| -> bool {
        response
            .headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, values)| {
                values
                    .iter()
                    .any(|value| value.to_ascii_lowercase().contains(needle))
            })
            .unwrap_or(false)
    };
    let body_prefix = if response.body.len() > 4096 {
        &response.body[..4096]
    } else {
        &response.body
    };
    let body_prefix_lower = String::from_utf8_lossy(body_prefix).to_ascii_lowercase();
    // DataDome: explicit `server: datadome` header on the block page,
    // or the canonical interstitial iframe URL in the body. The block
    // page also serves with `x-datadome-cid` set, but a *cleared*
    // page from a DataDome-protected site also sets x-datadome-cid
    // (it's a tracking cookie ID), so we must not key on header
    // presence alone. Status alone (403/429) plus any DataDome
    // signature is enough — successful pages don't ship 403.
    if header_contains("server", "datadome")
        || body_prefix_lower.contains("captcha-delivery.com/interstitial")
        || body_prefix_lower.contains("geo.captcha-delivery.com")
    {
        return true;
    }
    // Akamai access-denied / BMP block page.
    if header_contains("server", "akamaighost")
        || body_prefix_lower.contains("/akam/13/pixel_")
        || body_prefix_lower.contains("/akam/11/pixel_")
        || body_prefix_lower.contains("errors.edgesuite.net")
    {
        return true;
    }
    // PerimeterX / HUMAN Security press-and-hold gate.
    if body_prefix_lower.contains("px-captcha")
        || body_prefix_lower.contains("perimeterx")
        || (body_prefix_lower.contains("press &amp; hold")
            && body_prefix_lower.contains("verify you are a human"))
    {
        return true;
    }
    false
}

#[derive(Debug)]
struct NativeTransportResponse {
    status: u16,
    headers: HeaderMap,
    body: Vec<u8>,
    protocol: String,
}

async fn native_transport_send(
    pool: &steer_http::ConnectionPool,
    method: &Method,
    url: &Url,
    headers: &HeaderMap,
    body: Option<Vec<u8>>,
    timeout: Option<Duration>,
) -> Result<NativeTransportResponse> {
    let url_str = url.to_string();
    let method_str = method.as_str().to_string();
    let header_pairs: Vec<(String, String)> = headers
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_string(),
                value
                    .to_str()
                    .map(str::to_string)
                    .unwrap_or_else(|_| String::from_utf8_lossy(value.as_bytes()).into_owned()),
            )
        })
        .collect();
    let body_bytes = body.unwrap_or_default();
    let request = steer_http::SteerNetRequest {
        url: url_str,
        method: method_str,
        headers: header_pairs,
        body: body_bytes,
    };
    let send = pool.execute(request);
    let response = match timeout {
        Some(t) => tokio::time::timeout(t, send)
            .await
            .map_err(|_| anyhow::anyhow!("native transport timeout after {t:?}"))?,
        None => send.await,
    }
    .map_err(|err| anyhow::anyhow!("native transport: {err}"))?;
    let protocol = match response.negotiated_protocol {
        steer_http::NegotiatedProtocol::H2 => "h2",
        steer_http::NegotiatedProtocol::H1_1 => "http/1.1",
    }
    .to_string();
    let mut header_map = HeaderMap::new();
    for (name, value) in response.headers {
        let header_name = match HeaderName::from_bytes(&name) {
            Ok(name) => name,
            Err(_) => continue,
        };
        let header_value = match HeaderValue::from_bytes(&value) {
            Ok(value) => value,
            Err(_) => continue,
        };
        header_map.append(header_name, header_value);
    }
    Ok(NativeTransportResponse {
        status: response.status,
        headers: header_map,
        body: response.body,
        protocol,
    })
}

fn response_encoded_body_size(
    headers: &BTreeMap<String, Vec<String>>,
    decoded_body_size: usize,
    method: &Method,
    status: u16,
) -> usize {
    // HEAD and body-forbidden statuses have a zero transferred entity even
    // when Content-Length describes the corresponding GET representation.
    if *method == Method::HEAD || (100..200).contains(&status) || matches!(status, 204 | 304) {
        return 0;
    }
    headers
        .get("content-length")
        .and_then(|values| values.first())
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(decoded_body_size)
}

fn build_reqwest_client(
    profile: &FingerprintProfile,
    accept_invalid_certificates: bool,
    proxy: Option<&str>,
    needs_tls_roots: bool,
) -> Result<reqwest::Client> {
    ensure_crypto_provider_installed();
    let default_headers = chrome_default_headers(profile)?;
    let mut builder = reqwest::Client::builder()
        .user_agent(profile.user_agent.clone())
        .default_headers(default_headers)
        // Plain HTTP has no certificate verification surface. Avoid loading
        // and parsing the platform trust store until HTTPS (or a proxy that
        // may itself be HTTPS) actually selects a TLS-capable pool.
        .tls_built_in_webpki_certs(needs_tls_roots)
        .tls_built_in_native_certs(needs_tls_roots)
        .danger_accept_invalid_certs(accept_invalid_certificates)
        .danger_accept_invalid_hostnames(accept_invalid_certificates)
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(12))
        .http2_initial_stream_window_size(CHROME_INITIAL_WINDOW_SIZE)
        .http2_initial_connection_window_size(
            CHROME_INITIAL_WINDOW_SIZE + CHROME_WINDOW_UPDATE_INCREMENT,
        )
        .http2_max_header_list_size(CHROME_MAX_HEADER_LIST_SIZE)
        .http2_adaptive_window(false)
        // Persistent connection caching: keep idle connections alive
        // for 5 minutes (matches Chrome's idle keep-alive) and allow
        // up to 16 idle conns per origin so concurrent subresource
        // fetches on a heavy page don't trigger fresh TLS handshakes.
        // Pre-fix the first navigation to a fresh origin paid the
        // full TLS+H2 SETTINGS warmup (~7 s on claude.com via DDG)
        // because the pool defaults closed connections aggressively.
        .pool_idle_timeout(Duration::from_secs(300))
        .pool_max_idle_per_host(16)
        // TCP keep-alive matches Chrome — 45 s probe interval keeps
        // intermediate NATs from dropping the connection silently
        // while preserving network resources on idle sessions.
        .tcp_keepalive(Some(Duration::from_secs(45)))
        // HTTP/2 keep-alive PING frames — without them, reused
        // connections to a CDN that doesn't proactively close are
        // discovered dead at the moment we try to reuse, costing
        // another full handshake. 30 s ping cadence with 10 s timeout
        // is what Chrome ships.
        .http2_keep_alive_interval(Some(Duration::from_secs(30)))
        .http2_keep_alive_timeout(Duration::from_secs(10))
        .http2_keep_alive_while_idle(true)
        .redirect(Policy::none());
    if let Some(proxy) = proxy.filter(|value| !value.trim().is_empty()) {
        builder = builder.proxy(reqwest::Proxy::all(proxy).context("invalid proxy URL")?);
    }
    builder.build().context("failed to build reqwest client")
}

fn credentials_are_included(url: &Url, options: &FetchOptions) -> bool {
    match options.credentials {
        FetchCredentialsMode::Include => true,
        FetchCredentialsMode::Omit => false,
        FetchCredentialsMode::SameOrigin => options
            .credential_origin
            .as_deref()
            .or(options.referrer.as_deref())
            .and_then(|referrer| Url::parse(referrer).ok())
            .is_some_and(|referrer| referrer.origin() == url.origin()),
    }
}

fn auth_cache_origin(url: &Url) -> Option<String> {
    let host = url.host_str()?;
    let port = url
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    Some(format!("{}://{}{}", url.scheme(), host, port))
}

async fn finalize_fetch_response(
    response: reqwest::Response,
    request_headers: BTreeMap<String, Vec<String>>,
    redirects: Vec<FetchRedirect>,
    resource: FetchResource,
    method: &Method,
) -> Result<FetchResponse> {
    let final_url = response.url().to_string();
    let status = response.status().as_u16();
    let protocol = response_protocol(response.version()).to_string();
    let headers = normalize_headers(response.headers());
    let limit = max_body_bytes_for(resource);
    let body = read_body_with_limit(response, limit)
        .await
        .with_context(|| format!("failed to read response body for {final_url}"))?;

    Ok(FetchResponse {
        url: final_url,
        status,
        from_http_cache: false,
        protocol,
        encoded_body_size: response_encoded_body_size(&headers, body.len(), method, status),
        request_headers,
        headers,
        body: body.into(),
        redirects,
    })
}

fn response_protocol(version: reqwest::Version) -> &'static str {
    if version == reqwest::Version::HTTP_2 {
        "h2"
    } else if version == reqwest::Version::HTTP_3 {
        "h3"
    } else {
        "http/1.1"
    }
}

/// Stream the response body chunk-by-chunk, refusing to allocate past
/// the per-resource cap. Pre-checks `Content-Length` for an early reject
/// so a hostile server can't trick us into starting an enormous read.
/// Returns the body bytes or an error that includes the limit (the
/// engine surfaces the failure as a network error so the page sees the
/// same outcome a real browser would for an aborted resource).
async fn read_body_with_limit(response: reqwest::Response, limit: u64) -> Result<Vec<u8>> {
    if let Some(declared) = response.content_length() {
        if declared > limit {
            anyhow::bail!("response body exceeds size limit ({declared} > {limit} bytes)");
        }
    }
    let mut response = response;
    let mut body: Vec<u8> = Vec::new();
    let limit_usize = usize::try_from(limit).unwrap_or(usize::MAX);
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if body.len().saturating_add(chunk.len()) > limit_usize {
                    anyhow::bail!("response body exceeds size limit (>{limit} bytes)");
                }
                body.extend_from_slice(&chunk);
            }
            Ok(None) => return Ok(body),
            Err(error) => {
                // Surface as much of the underlying network reason as we
                // can — a hyper/h2 RST_STREAM, IO close, or decoder error
                // would otherwise reach the page as the bare anyhow
                // wrapper added by `finalize_fetch_response`. Twitch's
                // webpack chunk loader prints `ChunkLoadError: Loading
                // chunk … failed` and gives up on the page; we want the
                // root cause in the engine console so the next layer up
                // (retry / fallback) can decide whether to retry.
                let detail = format!(
                    "{error}{}",
                    error
                        .source()
                        .map(|src| format!(" (source: {src})"))
                        .unwrap_or_default(),
                );
                anyhow::bail!(
                    "response body read failed after {} bytes: {detail}",
                    body.len()
                );
            }
        }
    }
}

/// Apply the Fetch Standard's cache-mode request header modifications without
/// overwriting caller-authored values. These headers are transport semantics,
/// so they are added even when Steer's private cache is disabled or bypassed.
fn apply_cache_mode_request_headers(headers: &mut HeaderMap, mode: FetchCacheMode) {
    match mode {
        FetchCacheMode::NoCache => {
            if !headers.contains_key(CACHE_CONTROL) {
                headers.insert(CACHE_CONTROL, HeaderValue::from_static("max-age=0"));
            }
        }
        FetchCacheMode::NoStore | FetchCacheMode::Reload => {
            if !headers.contains_key(PRAGMA) {
                headers.insert(PRAGMA, HeaderValue::from_static("no-cache"));
            }
            if !headers.contains_key(CACHE_CONTROL) {
                headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            }
        }
        FetchCacheMode::Default | FetchCacheMode::ForceCache | FetchCacheMode::OnlyIfCached => {}
    }
}

fn max_body_bytes_for(resource: FetchResource) -> u64 {
    match resource {
        FetchResource::Document => MAX_BODY_BYTES_DOCUMENT,
        FetchResource::Script | FetchResource::Module => MAX_BODY_BYTES_SCRIPT,
        FetchResource::Style => MAX_BODY_BYTES_STYLE,
        FetchResource::Image => MAX_BODY_BYTES_IMAGE,
        FetchResource::Font => MAX_BODY_BYTES_FONT,
        FetchResource::Xhr => MAX_BODY_BYTES_XHR,
        FetchResource::Other => MAX_BODY_BYTES_OTHER,
    }
}

/// True for HTTP methods where a fresh retry after a transient transport
/// failure is safe per RFC 9110. We retry only on those because a POST
/// retry could re-charge a card or duplicate a record.
fn is_idempotent_method(method: &Method) -> bool {
    matches!(
        method.as_str(),
        "GET" | "HEAD" | "OPTIONS" | "PUT" | "DELETE" | "TRACE"
    )
}

/// RFC 9110 safe methods do not request a state change. Every other method is
/// treated as unsafe for cache invalidation, even when it happens to be
/// idempotent (PUT/DELETE).
fn method_is_unsafe(method: &Method) -> bool {
    !matches!(method.as_str(), "GET" | "HEAD" | "OPTIONS" | "TRACE")
}

/// Decides whether a `reqwest`/anyhow error chain is something a single
/// retry can fix. The most common culprits we see in agent runs:
///   * `tcp connection reset` mid-body — the CDN aged out the keep-alive.
///   * `h2 RST_STREAM` mid-body — the server load-balanced us off.
///   * `incomplete chunk encoded body` — our content-length read bailed.
///   * `connection closed before response` — pool reused a half-closed
///     socket.
///
/// Body-size-limit and TLS-cert errors are _not_ transient — retrying
/// would just hit the same wall.
fn is_transient_network_error(err: &anyhow::Error) -> bool {
    let mut current: Option<&dyn std::error::Error> = Some(err.as_ref());
    while let Some(node) = current {
        let lower = node.to_string().to_lowercase();
        if lower.contains("response body read failed")
            || lower.contains("connection reset")
            || lower.contains("connection closed before message completed")
            || lower.contains("connection closed before response")
            || lower.contains("incompletemessage")
            || lower.contains("incomplete chunk")
            || lower.contains("rst_stream")
            || lower.contains("frame with frame size error")
            || lower.contains("broken pipe")
            || lower.contains("unexpected eof")
        {
            return true;
        }
        if lower.contains("response body exceeds size limit")
            || lower.contains("invalid certificate")
            || lower.contains("invalid peer certificate")
            || lower.contains("blocked by fetch redirect")
        {
            return false;
        }
        current = node.source();
    }
    false
}

fn update_method_for_redirect(
    status: u16,
    method: &mut Method,
    body: &mut Option<Vec<u8>>,
    headers: &mut HeaderMap,
) {
    let should_rewrite_to_get = status == 303 && *method != Method::HEAD
        || matches!(status, 301 | 302) && *method == Method::POST;
    if should_rewrite_to_get {
        *method = Method::GET;
        *body = None;
        strip_request_body_headers(headers);
    }
}

fn strip_request_body_headers(headers: &mut HeaderMap) {
    for header_name in [
        CONTENT_ENCODING,
        CONTENT_LANGUAGE,
        CONTENT_LOCATION,
        CONTENT_TYPE,
        CONTENT_LENGTH,
    ] {
        headers.remove(header_name);
    }
}

fn strip_cors_non_wildcard_request_headers(headers: &mut HeaderMap) {
    headers.remove(AUTHORIZATION);
}

fn chrome_default_headers(profile: &FingerprintProfile) -> Result<HeaderMap> {
    let mut headers = HeaderMap::new();
    insert_header(&mut headers, USER_AGENT, profile.user_agent.as_str())?;
    insert_header(
        &mut headers,
        ACCEPT,
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
    )?;
    insert_header(&mut headers, ACCEPT_LANGUAGE, "en-US,en;q=0.9")?;
    // Intentionally omit `cache-control: max-age=0` — real Chrome only
    // emits it on explicit user reload, and shipping it on every
    // request is a tell that anti-bot vendors score against.
    insert_header(&mut headers, UPGRADE_INSECURE_REQUESTS, "1")?;
    Ok(headers)
}

fn chrome_request_headers_with_accepted_client_hints(
    profile: &FingerprintProfile,
    url: &Url,
    options: &FetchOptions,
    accepted_client_hints: &BTreeSet<String>,
) -> Result<HeaderMap> {
    let mut headers = HeaderMap::new();
    for (name, value) in chrome_request_header_pairs(profile, url, options)? {
        headers.insert(name, value);
    }
    apply_accepted_client_hints(&mut headers, profile, accepted_client_hints)?;
    for (name, value) in &options.headers {
        headers.insert(name.clone(), value.clone());
    }
    // HTTP/2 can delimit a request body with END_STREAM alone, but Chrome
    // still sends Content-Length for buffered form submissions and fetch
    // bodies. Some widely deployed multipart parsers (including Rack's)
    // reject an otherwise valid H2 upload when the length is absent. Reqwest
    // adds this header for us; the native Chrome-shaped transport does not,
    // so calculate it at the shared header boundary to keep both transports
    // wire-compatible. Always replace a caller-provided value with the actual
    // buffered length to prevent a stale redirect/body header mismatch.
    if let Some(body) = options.body.as_ref() {
        headers.insert(
            CONTENT_LENGTH,
            HeaderValue::from_str(&body.len().to_string())
                .context("request body length was not a valid header value")?,
        );
    }
    Ok(headers)
}

fn chrome_request_header_pairs(
    profile: &FingerprintProfile,
    url: &Url,
    options: &FetchOptions,
) -> Result<Vec<(HeaderName, HeaderValue)>> {
    let accept_language = format_accept_language(&profile.languages);
    let mut pairs = Vec::with_capacity(16);

    match options.resource {
        FetchResource::Document => {
            // Real Chrome only emits `cache-control: max-age=0` on
            // explicit reload (Cmd+R / F5). Typed-URL and link-click
            // navigations omit it entirely. Sending it on every nav
            // is a clear "this is automation forcing a re-fetch"
            // tell that DataDome and Akamai score against. AI agents
            // never do user-initiated reload, so dropping it
            // unconditionally is the right architectural call.
            push_header(
                &mut pairs,
                header_name("sec-ch-ua"),
                profile.sec_ch_ua.as_str(),
            )?;
            push_header(
                &mut pairs,
                header_name("sec-ch-ua-mobile"),
                profile.sec_ch_ua_mobile.as_str(),
            )?;
            push_header(
                &mut pairs,
                header_name("sec-ch-ua-platform"),
                profile.sec_ch_ua_platform.as_str(),
            )?;
            push_header(&mut pairs, UPGRADE_INSECURE_REQUESTS, "1")?;
            push_header(&mut pairs, USER_AGENT, profile.user_agent.as_str())?;
            // Chrome 126+ navigation `accept` header includes
            // `application/signed-exchange;v=b3;q=0.7` as a final
            // q-weighted entry — it advertises support for Google's
            // Signed-HTTP-Exchange. Missing this entry is one of the
            // signals Google's bot detector uses to flag a non-Chrome
            // client even when the User-Agent claims to be Chrome.
            push_header(
                &mut pairs,
                ACCEPT,
                "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
            )?;
            push_header(
                &mut pairs,
                header_name("sec-fetch-site"),
                fetch_site_value(url, options.referrer.as_deref()),
            )?;
            push_header(&mut pairs, header_name("sec-fetch-mode"), "navigate")?;
            push_header(&mut pairs, header_name("sec-fetch-user"), "?1")?;
            push_header(&mut pairs, header_name("sec-fetch-dest"), "document")?;
            push_header(&mut pairs, ACCEPT_ENCODING, "gzip, deflate, br, zstd")?;
            push_header(&mut pairs, ACCEPT_LANGUAGE, accept_language.as_str())?;
            // `priority: u=0, i` is the documented Chrome
            // navigation priority — keep it last to match the on-the-
            // wire order observed in Chrome devtools captures.
            push_header(&mut pairs, header_name("priority"), "u=0, i")?;
        }
        resource => {
            push_header(&mut pairs, USER_AGENT, profile.user_agent.as_str())?;
            push_header(
                &mut pairs,
                header_name("sec-ch-ua"),
                profile.sec_ch_ua.as_str(),
            )?;
            push_header(
                &mut pairs,
                header_name("sec-ch-ua-mobile"),
                profile.sec_ch_ua_mobile.as_str(),
            )?;
            push_header(
                &mut pairs,
                header_name("sec-ch-ua-platform"),
                profile.sec_ch_ua_platform.as_str(),
            )?;
            push_header(
                &mut pairs,
                header_name("sec-fetch-dest"),
                fetch_dest_value(resource),
            )?;
            push_header(
                &mut pairs,
                header_name("sec-fetch-mode"),
                fetch_mode_value(resource),
            )?;
            push_header(
                &mut pairs,
                header_name("sec-fetch-site"),
                fetch_site_value(url, options.referrer.as_deref()),
            )?;
            push_header(
                &mut pairs,
                header_name("priority"),
                priority_value(resource),
            )?;
            push_header(&mut pairs, ACCEPT_ENCODING, "gzip, deflate, br, zstd")?;
            push_header(&mut pairs, ACCEPT_LANGUAGE, accept_language.as_str())?;
            push_header(&mut pairs, ACCEPT, accept_value(resource))?;
        }
    }

    if let Some(referrer) = &options.referrer {
        push_header(&mut pairs, REFERER, referrer)?;
    }

    Ok(pairs)
}

fn apply_accepted_client_hints(
    headers: &mut HeaderMap,
    profile: &FingerprintProfile,
    accepted_client_hints: &BTreeSet<String>,
) -> Result<()> {
    for hint in accepted_client_hints {
        match hint.as_str() {
            "sec-ch-ua" => insert_header(
                headers,
                header_name("sec-ch-ua"),
                profile.sec_ch_ua.as_str(),
            )?,
            "sec-ch-ua-mobile" => insert_header(
                headers,
                header_name("sec-ch-ua-mobile"),
                profile.sec_ch_ua_mobile.as_str(),
            )?,
            "sec-ch-ua-platform" => insert_header(
                headers,
                header_name("sec-ch-ua-platform"),
                profile.sec_ch_ua_platform.as_str(),
            )?,
            "sec-ch-ua-arch" => insert_header(
                headers,
                header_name("sec-ch-ua-arch"),
                client_hint_arch(profile).as_str(),
            )?,
            "sec-ch-ua-bitness" => insert_header(
                headers,
                header_name("sec-ch-ua-bitness"),
                client_hint_bitness(profile).as_str(),
            )?,
            "sec-ch-ua-full-version" => {
                if let Some(version) = &profile.ua_full_version {
                    insert_header(
                        headers,
                        header_name("sec-ch-ua-full-version"),
                        &format!("\"{version}\""),
                    )?;
                }
            }
            "sec-ch-ua-full-version-list" => {
                if let Some(version) = &profile.ua_full_version {
                    insert_header(
                        headers,
                        header_name("sec-ch-ua-full-version-list"),
                        full_version_list_client_hint(version).as_str(),
                    )?;
                }
            }
            "sec-ch-ua-platform-version" => {
                if let Some(platform_version) = &profile.platform_version {
                    insert_header(
                        headers,
                        header_name("sec-ch-ua-platform-version"),
                        &format!("\"{platform_version}\""),
                    )?;
                }
            }
            "sec-ch-ua-model" => {
                insert_header(headers, header_name("sec-ch-ua-model"), "\"\"")?;
            }
            "sec-ch-ua-wow64" => {
                // Desktop Chrome always sends `?0` (not running under WoW64).
                // macOS/Linux never run WoW64; Windows x64 Chrome is also `?0`.
                insert_header(headers, header_name("sec-ch-ua-wow64"), "?0")?;
            }
            "sec-ch-ua-form-factors" => {
                // Chrome 144+ advertises form factors when Accept-CH asks.
                // All shipped steer profiles are desktop Chrome.
                insert_header(
                    headers,
                    header_name("sec-ch-ua-form-factors"),
                    "\"Desktop\"",
                )?;
            }
            "sec-ch-device-memory" => insert_header(
                headers,
                header_name("sec-ch-device-memory"),
                profile.device_memory.to_string().as_str(),
            )?,
            _ => {}
        }
    }
    Ok(())
}

fn client_hint_arch(profile: &FingerprintProfile) -> String {
    // Prefer the fingerprint profile's explicit architecture. Inferring
    // from UA/WebGL strings left room for mismatch (and Mac UA never
    // contains "arm64", so the old path depended solely on the GPU
    // renderer string).
    let arch = profile.architecture.trim();
    if !arch.is_empty() {
        return format!("\"{arch}\"");
    }
    let platform = profile.platform.to_ascii_lowercase();
    let ua = profile.user_agent.to_ascii_lowercase();
    let renderer = profile.webgl.renderer.to_ascii_lowercase();
    if (platform.contains("mac")
        && (renderer.contains("apple m") || renderer.contains("apple gpu")))
        || ua.contains("aarch64")
        || ua.contains("arm64")
        || arch.eq_ignore_ascii_case("arm")
    {
        "\"arm\"".to_string()
    } else {
        "\"x86\"".to_string()
    }
}

fn client_hint_bitness(profile: &FingerprintProfile) -> String {
    // Real desktop Chrome always reports `"64"`, including macOS where the
    // UA string has no `x64`/`Win64`/`x86_64` token. Matching only those
    // substrings left macOS Accept-CH replies at `""` — a hard Akamai /
    // bot-manager tell against Sec-CH-UA-Bitness.
    let _ = profile;
    "\"64\"".to_string()
}

fn full_version_list_client_hint(full_version: &str) -> String {
    format!(
        "\"Google Chrome\";v=\"{full_version}\", \"Not.A/Brand\";v=\"8.0.0.0\", \"Chromium\";v=\"{full_version}\""
    )
}

fn client_hint_origin_key(url: &Url) -> String {
    url.origin().ascii_serialization()
}

fn insert_header(headers: &mut HeaderMap, name: impl Into<HeaderName>, value: &str) -> Result<()> {
    let name = name.into();
    let value =
        HeaderValue::from_str(value).with_context(|| format!("invalid header value for {name}"))?;
    headers.insert(name, value);
    Ok(())
}

fn push_header(
    headers: &mut Vec<(HeaderName, HeaderValue)>,
    name: impl Into<HeaderName>,
    value: impl AsRef<str>,
) -> Result<()> {
    let name = name.into();
    let header_value = HeaderValue::from_str(value.as_ref())
        .with_context(|| format!("invalid header value for {name}"))?;
    headers.push((name, header_value));
    Ok(())
}

fn header_name(name: &'static str) -> HeaderName {
    HeaderName::from_static(name)
}

fn format_accept_language(languages: &[String]) -> String {
    if languages.is_empty() {
        return "en-US,en;q=0.9".to_string();
    }

    languages
        .iter()
        .enumerate()
        .map(|(index, language)| {
            if index == 0 {
                language.clone()
            } else {
                let quality = (1.0 - index as f32 * 0.1).max(0.1);
                format!("{language};q={quality:.1}")
            }
        })
        .collect::<Vec<_>>()
        .join(",")
}

fn fetch_site_value(url: &Url, referrer: Option<&str>) -> &'static str {
    let Some(referrer) = referrer else {
        return "none";
    };
    let Ok(referrer_url) = Url::parse(referrer) else {
        return "cross-site";
    };
    if referrer_url.origin() == url.origin() {
        return "same-origin";
    }
    if site_key(&referrer_url) == site_key(url) {
        return "same-site";
    }
    "cross-site"
}

fn site_key(url: &Url) -> String {
    url.host_str()
        .map(|host| {
            let parts = host.split('.').collect::<Vec<_>>();
            if parts.len() >= 2 {
                parts[parts.len() - 2..].join(".")
            } else {
                host.to_string()
            }
        })
        .unwrap_or_default()
}

fn fetch_dest_value(resource: FetchResource) -> &'static str {
    match resource {
        FetchResource::Document => "document",
        FetchResource::Script | FetchResource::Module => "script",
        FetchResource::Style => "style",
        FetchResource::Image => "image",
        FetchResource::Font => "font",
        FetchResource::Xhr | FetchResource::Other => "empty",
    }
}

fn fetch_mode_value(resource: FetchResource) -> &'static str {
    match resource {
        FetchResource::Xhr | FetchResource::Module => "cors",
        FetchResource::Document => "navigate",
        _ => "no-cors",
    }
}

fn priority_value(resource: FetchResource) -> &'static str {
    match resource {
        FetchResource::Style | FetchResource::Font => "u=0",
        FetchResource::Script | FetchResource::Module | FetchResource::Xhr => "u=1, i",
        FetchResource::Image => "u=2, i",
        FetchResource::Document | FetchResource::Other => "u=0, i",
    }
}

fn accept_value(resource: FetchResource) -> &'static str {
    match resource {
        FetchResource::Document => {
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8"
        }
        FetchResource::Script | FetchResource::Module => "*/*",
        FetchResource::Style => "text/css,*/*;q=0.1",
        FetchResource::Image => "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        FetchResource::Xhr => "application/json, text/plain, */*",
        FetchResource::Font | FetchResource::Other => "*/*",
    }
}

fn normalize_headers(headers: &HeaderMap) -> BTreeMap<String, Vec<String>> {
    let mut normalized = BTreeMap::new();
    for (name, value) in headers {
        normalized
            .entry(name.as_str().to_ascii_lowercase())
            .or_insert_with(Vec::new)
            .push(
                value
                    .to_str()
                    .map(str::to_string)
                    .unwrap_or_else(|_| String::from_utf8_lossy(value.as_bytes()).into_owned()),
            );
    }
    normalized
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap as TestBTreeMap;
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;

    use axum::body::Body;
    use axum::extract::State;
    use axum::http::{HeaderMap, Method as AxumMethod, Response, StatusCode, Uri};
    use axum::routing::get;
    use axum::{Json, Router};
    use reqwest::header::HeaderValue;
    use reqwest::Url;
    use serde_json::{json, Value};
    use tokio::net::TcpListener;

    use steer_fingerprint::chrome_macos_profile;

    use super::{
        chrome_request_header_pairs, chrome_request_headers_with_accepted_client_hints,
        chrome_tls_baseline, max_body_bytes_for, neutral_tooling_fallback_value_enabled,
        parse_hsts_header, response_is_anti_bot_challenge, strip_chrome_branding_headers,
        FetchCacheMode, FetchCredentialsMode, FetchOptions, FetchResource, FetchResponse,
        HstsStore, HttpCacheConfig, OriginRequestRoute, OriginTransportState, OriginTransportTable,
        SteerHttpClient, CHROME_ENABLE_PUSH, CHROME_HEADER_TABLE_SIZE, CHROME_INITIAL_WINDOW_SIZE,
        CHROME_MAX_HEADER_LIST_SIZE, CHROME_WINDOW_UPDATE_INCREMENT, MAX_BODY_BYTES_DOCUMENT,
        MAX_BODY_BYTES_FONT, MAX_BODY_BYTES_IMAGE, MAX_BODY_BYTES_OTHER, MAX_BODY_BYTES_SCRIPT,
        MAX_BODY_BYTES_STYLE, MAX_BODY_BYTES_XHR,
    };

    #[derive(Clone, Default)]
    struct HttpCacheFixtureState {
        inner: Arc<HttpCacheFixtureInner>,
    }

    #[derive(Default)]
    struct HttpCacheFixtureInner {
        counts: StdMutex<TestBTreeMap<String, usize>>,
        mutable_version: std::sync::atomic::AtomicUsize,
        race_started: tokio::sync::Notify,
        race_release: tokio::sync::Notify,
        mutation_started: tokio::sync::Notify,
        mutation_release: tokio::sync::Notify,
        mutation_committed: tokio::sync::Notify,
        mutation_response_release: tokio::sync::Notify,
    }

    impl HttpCacheFixtureState {
        fn bump(&self, path: &str) -> usize {
            let mut counts = self
                .inner
                .counts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let count = counts.entry(path.to_string()).or_default();
            *count += 1;
            *count
        }

        fn count(&self, path: &str) -> usize {
            self.inner
                .counts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .get(path)
                .copied()
                .unwrap_or_default()
        }
    }

    fn cache_fixture_response(
        status: StatusCode,
        headers: Vec<(&'static str, String)>,
        body: Vec<u8>,
    ) -> Response<Body> {
        let mut response = Response::builder().status(status);
        for (name, value) in headers {
            response = response.header(name, value);
        }
        response.body(Body::from(body)).expect("fixture response")
    }

    async fn http_cache_fixture(
        State(state): State<HttpCacheFixtureState>,
        method: AxumMethod,
        uri: Uri,
        request_headers: HeaderMap,
    ) -> Response<Body> {
        let path = uri.path();
        let count = state.bump(path);
        let header = |name: &'static str| {
            request_headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_string()
        };
        let ok = StatusCode::OK;
        match path {
            "/fresh" => cache_fixture_response(
                ok,
                vec![("cache-control", "max-age=600".to_string())],
                vec![0, 1, 2, 255, 128, 42],
            ),
            "/expires" => {
                let date = std::time::SystemTime::now();
                let expires = date
                    .checked_add(Duration::from_secs(600))
                    .expect("future expiry");
                cache_fixture_response(
                    ok,
                    vec![
                        ("date", httpdate::fmt_http_date(date)),
                        ("expires", httpdate::fmt_http_date(expires)),
                    ],
                    b"expires-body".to_vec(),
                )
            }
            "/aged" => cache_fixture_response(
                ok,
                vec![
                    ("cache-control", "max-age=600".to_string()),
                    ("age", "700".to_string()),
                ],
                format!("aged-{count}").into_bytes(),
            ),
            "/s-maxage" => cache_fixture_response(
                ok,
                vec![("cache-control", "s-maxage=600".to_string())],
                format!("shared-only-{count}").into_bytes(),
            ),
            "/no-store" => cache_fixture_response(
                ok,
                vec![("cache-control", "no-store, max-age=600".to_string())],
                format!("no-store-{count}").into_bytes(),
            ),
            "/mode" => cache_fixture_response(
                ok,
                vec![
                    ("cache-control", "max-age=600".to_string()),
                    ("x-request-cache-control", header("cache-control")),
                    ("x-request-pragma", header("pragma")),
                ],
                format!("mode-{count}").into_bytes(),
            ),
            "/mode-stale" => cache_fixture_response(
                ok,
                vec![("cache-control", "max-age=1".to_string())],
                format!("mode-stale-{count}").into_bytes(),
            ),
            "/etag" => {
                if header("if-none-match") == "\"fixture-v1\"" {
                    cache_fixture_response(
                        StatusCode::NOT_MODIFIED,
                        vec![
                            ("cache-control", "max-age=600".to_string()),
                            ("etag", "\"fixture-v1\"".to_string()),
                            ("x-revalidated", "etag".to_string()),
                        ],
                        Vec::new(),
                    )
                } else {
                    cache_fixture_response(
                        ok,
                        vec![
                            (
                                "cache-control",
                                "no-cache, must-revalidate, max-age=600".to_string(),
                            ),
                            ("etag", "\"fixture-v1\"".to_string()),
                            ("content-type", "application/octet-stream".to_string()),
                        ],
                        vec![9, 0, 255, 7],
                    )
                }
            }
            "/last-modified" => {
                let validator = "Sun, 06 Nov 1994 08:49:37 GMT";
                if header("if-modified-since") == validator {
                    cache_fixture_response(
                        StatusCode::NOT_MODIFIED,
                        vec![
                            ("cache-control", "max-age=600".to_string()),
                            ("last-modified", validator.to_string()),
                            ("x-revalidated", "last-modified".to_string()),
                        ],
                        Vec::new(),
                    )
                } else {
                    cache_fixture_response(
                        ok,
                        vec![
                            ("cache-control", "max-age=0".to_string()),
                            ("last-modified", validator.to_string()),
                        ],
                        b"last-modified-body".to_vec(),
                    )
                }
            }
            "/vary" => cache_fixture_response(
                ok,
                vec![
                    ("cache-control", "max-age=600".to_string()),
                    ("vary", "accept-language".to_string()),
                ],
                header("accept-language").into_bytes(),
            ),
            "/vary-star" => cache_fixture_response(
                ok,
                vec![
                    ("cache-control", "max-age=600".to_string()),
                    ("vary", "*".to_string()),
                ],
                format!("vary-star-{count}").into_bytes(),
            ),
            "/cookie" => cache_fixture_response(
                ok,
                vec![("cache-control", "private, max-age=600".to_string())],
                header("cookie").into_bytes(),
            ),
            "/set-cookie" => cache_fixture_response(
                ok,
                vec![
                    ("cache-control", "private, max-age=600".to_string()),
                    ("set-cookie", format!("fixture_cookie={count}; Path=/")),
                ],
                format!("set-cookie-{count}").into_bytes(),
            ),
            "/auth" => cache_fixture_response(
                ok,
                vec![("cache-control", "private, max-age=600".to_string())],
                header("authorization").into_bytes(),
            ),
            "/redirect" => cache_fixture_response(
                StatusCode::FOUND,
                vec![
                    ("cache-control", "max-age=600".to_string()),
                    ("location", "/redirect-final".to_string()),
                ],
                Vec::new(),
            ),
            "/redirect-final" => cache_fixture_response(
                ok,
                vec![("cache-control", "max-age=600".to_string())],
                b"redirect-final".to_vec(),
            ),
            "/redirect-reload-start" => cache_fixture_response(
                StatusCode::FOUND,
                vec![("location", "/redirect-reload-target".to_string())],
                Vec::new(),
            ),
            "/redirect-reload-target" => cache_fixture_response(
                ok,
                vec![("cache-control", "max-age=600".to_string())],
                format!("redirect-reload-{count}").into_bytes(),
            ),
            "/redirect-rewrite-start" if method == AxumMethod::POST => {
                state.inner.mutable_version.fetch_add(1, Ordering::SeqCst);
                cache_fixture_response(
                    StatusCode::FOUND,
                    vec![("location", "/redirect-rewrite-target".to_string())],
                    Vec::new(),
                )
            }
            "/redirect-rewrite-target" if count == 2 => cache_fixture_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                Vec::new(),
                b"mutation-followup-failed".to_vec(),
            ),
            "/redirect-rewrite-target" => {
                let version = state.inner.mutable_version.load(Ordering::SeqCst);
                cache_fixture_response(
                    ok,
                    vec![("cache-control", "max-age=600".to_string())],
                    format!("redirect-rewrite-version-{version}").into_bytes(),
                )
            }
            "/mutable" if method == AxumMethod::POST => {
                let version = state.inner.mutable_version.fetch_add(1, Ordering::SeqCst) + 1;
                cache_fixture_response(ok, Vec::new(), format!("mutated-{version}").into_bytes())
            }
            "/mutable" => {
                let version = state.inner.mutable_version.load(Ordering::SeqCst);
                cache_fixture_response(
                    ok,
                    vec![("cache-control", "max-age=600".to_string())],
                    format!("version-{version}").into_bytes(),
                )
            }
            "/race" if method == AxumMethod::POST => {
                let version = state.inner.mutable_version.fetch_add(1, Ordering::SeqCst) + 1;
                cache_fixture_response(ok, Vec::new(), format!("mutated-{version}").into_bytes())
            }
            "/race" => {
                let version = state.inner.mutable_version.load(Ordering::SeqCst);
                if count == 1 {
                    state.inner.race_started.notify_one();
                    state.inner.race_release.notified().await;
                }
                cache_fixture_response(
                    ok,
                    vec![("cache-control", "max-age=600".to_string())],
                    format!("race-version-{version}").into_bytes(),
                )
            }
            "/cancel-race" if method == AxumMethod::POST => {
                state.inner.mutation_started.notify_one();
                state.inner.mutation_release.notified().await;
                let version = state.inner.mutable_version.fetch_add(1, Ordering::SeqCst) + 1;
                state.inner.mutation_committed.notify_one();
                state.inner.mutation_response_release.notified().await;
                cache_fixture_response(ok, Vec::new(), format!("mutated-{version}").into_bytes())
            }
            "/cancel-race" => {
                let version = state.inner.mutable_version.load(Ordering::SeqCst);
                cache_fixture_response(
                    ok,
                    vec![("cache-control", "max-age=600".to_string())],
                    format!("cancel-version-{version}").into_bytes(),
                )
            }
            "/redirect-cancel-start" if method == AxumMethod::POST => cache_fixture_response(
                StatusCode::TEMPORARY_REDIRECT,
                vec![("location", "/redirect-cancel-target".to_string())],
                Vec::new(),
            ),
            "/redirect-cancel-target" if method == AxumMethod::POST => {
                state.inner.mutation_started.notify_one();
                state.inner.mutation_release.notified().await;
                let version = state.inner.mutable_version.fetch_add(1, Ordering::SeqCst) + 1;
                state.inner.mutation_committed.notify_one();
                state.inner.mutation_response_release.notified().await;
                cache_fixture_response(ok, Vec::new(), format!("mutated-{version}").into_bytes())
            }
            "/redirect-cancel-target" => {
                let version = state.inner.mutable_version.load(Ordering::SeqCst);
                cache_fixture_response(
                    ok,
                    vec![("cache-control", "max-age=600".to_string())],
                    format!("redirect-cancel-version-{version}").into_bytes(),
                )
            }
            path if path.starts_with("/evict/") => cache_fixture_response(
                ok,
                vec![("cache-control", "max-age=600".to_string())],
                path.as_bytes().to_vec(),
            ),
            _ => cache_fixture_response(StatusCode::NOT_FOUND, Vec::new(), Vec::new()),
        }
    }

    async fn start_http_cache_fixture() -> (String, HttpCacheFixtureState) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("cache fixture listener");
        let address = listener.local_addr().expect("cache fixture address");
        let state = HttpCacheFixtureState::default();
        let app = Router::new()
            .fallback(http_cache_fixture)
            .with_state(state.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), state)
    }

    fn http_cache_test_client(config: HttpCacheConfig) -> SteerHttpClient {
        SteerHttpClient::new_with_proxy_and_cache_config(&chrome_macos_profile(), None, config)
            .expect("cache test client")
    }

    #[test]
    fn encodes_chrome_http2_baseline_settings() {
        let baseline = chrome_tls_baseline();
        let enable_push = CHROME_ENABLE_PUSH;
        assert_eq!(CHROME_HEADER_TABLE_SIZE, 65_536);
        assert!(!enable_push);
        assert_eq!(CHROME_INITIAL_WINDOW_SIZE, 6_291_456);
        assert_eq!(CHROME_MAX_HEADER_LIST_SIZE, 262_144);
        assert_eq!(CHROME_WINDOW_UPDATE_INCREMENT, 15_663_105);
        assert_eq!(baseline.alpn, vec!["h2", "http/1.1"]);
        assert_eq!(baseline.cipher_suites[0], "TLS_AES_128_GCM_SHA256");
        assert_eq!(baseline.supported_groups, vec!["X25519", "P-256", "P-384"]);
    }

    #[test]
    fn neutral_transport_identity_requires_an_explicit_tooling_opt_in() {
        for value in [
            None,
            Some(""),
            Some("0"),
            Some("false"),
            Some("off"),
            Some("typo"),
        ] {
            assert!(
                !neutral_tooling_fallback_value_enabled(value),
                "neutral fallback must remain disabled for {value:?}"
            );
        }
        for value in [Some("1"), Some("true"), Some("YES"), Some(" on ")] {
            assert!(
                neutral_tooling_fallback_value_enabled(value),
                "explicit tooling opt-in should be accepted for {value:?}"
            );
        }
    }

    #[test]
    fn parses_hsts_without_accepting_ambiguous_security_directives() {
        assert_eq!(
            parse_hsts_header("max-age=48211200; includeSubDomains; preload"),
            Some((std::time::Duration::from_secs(48_211_200), true))
        );
        assert_eq!(
            parse_hsts_header(" MAX-AGE = 60 ; extension=value "),
            Some((std::time::Duration::from_secs(60), false))
        );
        for invalid in [
            "",
            "includeSubDomains",
            "max-age=-1",
            "max-age=1; max-age=2",
            "max-age=1; includeSubDomains=value",
            "max-age=1; includeSubDomains; includeSubDomains",
        ] {
            assert_eq!(
                parse_hsts_header(invalid),
                None,
                "malformed HSTS must be ignored: {invalid}"
            );
        }
    }

    #[test]
    fn hsts_upgrades_only_verified_policy_hosts_and_their_opted_in_subdomains() {
        let store = HstsStore::default();
        let source = Url::parse("https://www.iana.org/domains/example").expect("valid URL");
        let mut headers = HeaderMap::new();
        headers.insert(
            reqwest::header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=48211200; includeSubDomains; preload"),
        );
        store.observe_response(&source, &headers, false);

        let redirected = source
            .join("http://www.iana.org/help/example-domains")
            .expect("valid redirect");
        assert_eq!(
            store.upgrade_url(redirected).as_str(),
            "https://www.iana.org/help/example-domains"
        );
        assert_eq!(
            store
                .upgrade_url(
                    Url::parse("http://deep.www.iana.org:8080/path").expect("valid subdomain URL")
                )
                .as_str(),
            "https://deep.www.iana.org:8080/path"
        );
        assert_eq!(
            store
                .upgrade_url(Url::parse("http://iana.org/path").expect("valid sibling URL"))
                .scheme(),
            "http",
            "a policy for www.iana.org must not affect its parent"
        );
        assert_eq!(
            store
                .upgrade_url(Url::parse("http://notiana.org/path").expect("valid unrelated URL"))
                .scheme(),
            "http",
            "a suffix without a DNS-label boundary must not match"
        );
    }

    #[test]
    fn hsts_ignores_insecure_or_unverified_advertisements_and_honors_removal() {
        let store = HstsStore::default();
        let mut enable = HeaderMap::new();
        enable.insert(
            reqwest::header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=60"),
        );
        store.observe_response(
            &Url::parse("http://example.test/").expect("valid HTTP URL"),
            &enable,
            false,
        );
        store.observe_response(
            &Url::parse("https://ignored.example/").expect("valid HTTPS URL"),
            &enable,
            true,
        );
        assert!(!store.should_upgrade(&Url::parse("http://example.test/").expect("valid HTTP URL")));
        assert!(
            !store.should_upgrade(&Url::parse("http://ignored.example/").expect("valid HTTP URL"))
        );

        let verified = Url::parse("https://remove.example/").expect("valid HTTPS URL");
        store.observe_response(&verified, &enable, false);
        assert!(
            store.should_upgrade(&Url::parse("http://remove.example/").expect("valid HTTP URL"))
        );
        let mut remove = HeaderMap::new();
        remove.insert(
            reqwest::header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=0"),
        );
        store.observe_response(&verified, &remove, false);
        assert!(
            !store.should_upgrade(&Url::parse("http://remove.example/").expect("valid HTTP URL"))
        );
    }

    #[tokio::test]
    async fn challenge_http_response_locks_chrome_and_rejects_fallback_transition() {
        let table = OriginTransportTable::default();
        let key = ("challenge.example".to_string(), 443);
        let challenge = FetchResponse {
            url: "https://challenge.example/".to_string(),
            status: 403,
            from_http_cache: false,
            protocol: "h2".to_string(),
            encoded_body_size: b"<html>captcha-delivery.com challenge</html>".len(),
            request_headers: Default::default(),
            headers: std::collections::BTreeMap::from([(
                "server".to_string(),
                vec!["DataDome".to_string()],
            )]),
            body: Arc::from(&b"<html>captcha-delivery.com challenge</html>"[..]),
            redirects: Vec::new(),
        };
        assert!(response_is_anti_bot_challenge(&challenge, &challenge.url));

        let OriginRequestRoute::ProbeChrome(probe) = table.begin(&key).await else {
            panic!("first request must own the Chrome probe");
        };
        table.record_chrome_response(&key);
        assert!(
            !probe.complete(OriginTransportState::ReqwestSelected),
            "a later redirect-hop failure must not override an observed HTTP response"
        );

        assert_eq!(table.state(&key), OriginTransportState::ChromeEstablished);
        assert!(matches!(
            table.begin(&key).await,
            OriginRequestRoute::Chrome
        ));
    }

    #[tokio::test]
    async fn initial_hard_failure_selects_reqwest_once_and_stays_sticky() {
        let table = OriginTransportTable::default();
        let key = ("legacy-edge.example".to_string(), 443);

        let OriginRequestRoute::ProbeChrome(probe) = table.begin(&key).await else {
            panic!("first request must own the Chrome probe");
        };
        probe.complete(OriginTransportState::ReqwestSelected);

        assert_eq!(table.state(&key), OriginTransportState::ReqwestSelected);
        assert!(matches!(
            table.begin(&key).await,
            OriginRequestRoute::Reqwest
        ));
    }

    #[tokio::test]
    async fn concurrent_first_requests_share_one_origin_decision() {
        let table = std::sync::Arc::new(OriginTransportTable::default());
        let key = ("parallel.example".to_string(), 443);
        let OriginRequestRoute::ProbeChrome(probe) = table.begin(&key).await else {
            panic!("first request must own the Chrome probe");
        };

        let waiting_table = table.clone();
        let waiting_key = key.clone();
        let mut waiter = tokio::spawn(async move { waiting_table.begin(&waiting_key).await });
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(20), &mut waiter)
                .await
                .is_err(),
            "a concurrent request must wait for the first origin probe"
        );

        probe.complete(OriginTransportState::ReqwestSelected);
        let route = tokio::time::timeout(std::time::Duration::from_secs(1), waiter)
            .await
            .expect("waiter should wake after the route is selected")
            .expect("waiter task should finish");
        assert!(matches!(route, OriginRequestRoute::Reqwest));
    }

    #[tokio::test]
    async fn cancelled_origin_probe_releases_concurrent_waiters() {
        let table = std::sync::Arc::new(OriginTransportTable::default());
        let key = ("cancelled.example".to_string(), 443);
        let OriginRequestRoute::ProbeChrome(probe) = table.begin(&key).await else {
            panic!("first request must own the Chrome probe");
        };

        let waiting_table = table.clone();
        let waiting_key = key.clone();
        let waiter = tokio::spawn(async move { waiting_table.begin(&waiting_key).await });
        tokio::task::yield_now().await;
        drop(probe);

        let route = tokio::time::timeout(std::time::Duration::from_secs(1), waiter)
            .await
            .expect("waiter should wake when a cancelled probe releases its lease")
            .expect("waiter task should finish");
        let OriginRequestRoute::ProbeChrome(replacement_probe) = route else {
            panic!("a waiter should take over the cancelled Chrome probe");
        };
        replacement_probe.complete(OriginTransportState::ChromeEstablished);
    }

    #[test]
    fn neutral_header_rewrite_is_a_coherent_identity_pair() {
        let profile = chrome_macos_profile();
        let url = Url::parse("https://example.com/").expect("valid URL");
        let mut headers = chrome_request_headers_with_accepted_client_hints(
            &profile,
            &url,
            &FetchOptions::default(),
            &Default::default(),
        )
        .expect("Chrome headers should build");

        strip_chrome_branding_headers(&mut headers);

        assert_eq!(
            headers
                .get(reqwest::header::USER_AGENT)
                .and_then(|value| value.to_str().ok()),
            Some("Steer/1.0 (+https://opensteer.dev)")
        );
        assert!(!headers.contains_key("sec-ch-ua"));
        assert!(!headers.contains_key("sec-fetch-mode"));
    }

    #[test]
    fn proxy_mode_keeps_the_configured_browser_http_profile() {
        let profile = chrome_macos_profile();
        let client = SteerHttpClient::new_with_proxy(&profile, Some("http://127.0.0.1:65535"))
            .expect("proxy client should build lazily");

        assert!(!client.use_native_transport);
        assert_eq!(client.profile.user_agent, profile.user_agent);
        assert_eq!(
            client.reqwest_clients.profile.user_agent,
            profile.user_agent
        );
    }

    #[test]
    fn invalid_proxy_errors_do_not_echo_embedded_credentials() {
        let error = match SteerHttpClient::new_with_proxy(
            &chrome_macos_profile(),
            Some("http://agent:super-secret@[invalid"),
        ) {
            Ok(_) => panic!("invalid proxy URL must be rejected"),
            Err(error) => error.to_string(),
        };
        assert!(error.contains("invalid proxy URL"), "{error}");
        assert!(!error.contains("agent"), "{error}");
        assert!(!error.contains("super-secret"), "{error}");
    }

    #[test]
    fn reqwest_fallback_pools_initialize_only_when_selected() {
        let client = SteerHttpClient::new(&chrome_macos_profile()).expect("client should build");
        let lazy = &client.reqwest_clients;

        assert!(lazy.http.get().is_none());
        assert!(lazy.secure.get().is_none());
        assert!(lazy.insecure.get().is_none());

        client
            .active_client(false)
            .expect("selected plain-HTTP reqwest fallback should build");

        assert!(lazy.http.get().is_some());
        assert!(lazy.secure.get().is_none());
        assert!(lazy.insecure.get().is_none());

        client
            .active_client(true)
            .expect("selected HTTPS reqwest fallback should build");

        assert!(lazy.secure.get().is_some());
    }

    #[test]
    fn isolated_session_state_shares_transport_but_not_cookies_or_auth() {
        let client = SteerHttpClient::new(&chrome_macos_profile()).expect("client should build");
        let first = client.isolated_session_state();
        let second = client.isolated_session_state();
        let url = "https://example.com/";

        first
            .set_cookie_str(url, "session=first; Path=/")
            .expect("set isolated cookie");
        first
            .remember_basic_auth("https://example.com", "private", "Basic Zmlyc3Q6c2VjcmV0")
            .expect("remember isolated auth");

        assert_eq!(
            first.cookie_header_for(url).as_deref(),
            Some("session=first")
        );
        assert!(second.cookie_header_for(url).is_none());
        assert!(client.cookie_header_for(url).is_none());
        assert!(second.http_auth_cache.read().unwrap().is_empty());
        assert!(client.http_auth_cache.read().unwrap().is_empty());

        assert!(Arc::ptr_eq(&first.reqwest_clients, &second.reqwest_clients));
        assert!(Arc::ptr_eq(&first.hsts, &second.hsts));
        assert!(Arc::ptr_eq(
            &first.accepted_client_hints,
            &second.accepted_client_hints
        ));
    }

    #[test]
    fn builds_navigation_and_script_headers_in_chrome_order() {
        let profile = chrome_macos_profile();
        let navigation_headers = chrome_request_header_pairs(
            &profile,
            &Url::parse("https://example.com/dashboard").expect("valid URL"),
            &FetchOptions::default(),
        )
        .expect("navigation headers should build");
        let navigation_keys = navigation_headers
            .iter()
            .map(|(name, _)| name.as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            &navigation_keys[..7],
            &[
                "sec-ch-ua",
                "sec-ch-ua-mobile",
                "sec-ch-ua-platform",
                "upgrade-insecure-requests",
                "user-agent",
                "accept",
                "sec-fetch-site",
            ]
        );

        let script_headers = chrome_request_header_pairs(
            &profile,
            &Url::parse("https://example.com/app.js").expect("valid URL"),
            &FetchOptions {
                resource: FetchResource::Script,
                referrer: Some("https://example.com/dashboard".to_string()),
                ..FetchOptions::default()
            },
        )
        .expect("script headers should build");
        let script_keys = script_headers
            .iter()
            .map(|(name, _)| name.as_str())
            .collect::<Vec<_>>();
        assert!(script_keys.contains(&"sec-fetch-dest"));
        assert!(script_keys.contains(&"priority"));
        let pairs = script_headers
            .iter()
            .map(|(name, value)| (name.as_str(), value.to_str().unwrap_or_default()))
            .collect::<Vec<_>>();
        assert!(pairs.contains(&("sec-fetch-dest", "script")));
        assert!(pairs.contains(&("sec-fetch-mode", "no-cors")));
        assert!(pairs.contains(&("sec-fetch-site", "same-origin")));
    }

    #[test]
    fn buffered_request_bodies_include_their_actual_content_length() {
        let profile = chrome_macos_profile();
        let url = Url::parse("https://example.com/upload").expect("valid URL");
        let mut options = FetchOptions {
            method: reqwest::Method::POST,
            body: Some(b"multipart bytes".to_vec()),
            ..FetchOptions::default()
        };
        options.headers.insert(
            reqwest::header::CONTENT_LENGTH,
            HeaderValue::from_static("999"),
        );

        let headers = chrome_request_headers_with_accepted_client_hints(
            &profile,
            &url,
            &options,
            &Default::default(),
        )
        .expect("request headers should build");

        assert_eq!(
            headers
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|value| value.to_str().ok()),
            Some("15"),
        );
    }

    #[test]
    fn body_limits_per_resource_are_finite_and_proportional() {
        // The OOM guard hinges on each resource type having a finite
        // ceiling. Documents/scripts allow more headroom than CSS/font
        // because real pages routinely pull large bundles, and XHR
        // gets the largest budget for streaming JSON. A regression
        // that wires `u64::MAX` would silently re-introduce the
        // unbounded-read crash; this test fails fast on that.
        let limits = [
            (FetchResource::Document, MAX_BODY_BYTES_DOCUMENT),
            (FetchResource::Script, MAX_BODY_BYTES_SCRIPT),
            (FetchResource::Module, MAX_BODY_BYTES_SCRIPT),
            (FetchResource::Style, MAX_BODY_BYTES_STYLE),
            (FetchResource::Image, MAX_BODY_BYTES_IMAGE),
            (FetchResource::Font, MAX_BODY_BYTES_FONT),
            (FetchResource::Xhr, MAX_BODY_BYTES_XHR),
            (FetchResource::Other, MAX_BODY_BYTES_OTHER),
        ];
        for (resource, expected) in limits {
            let actual = max_body_bytes_for(resource);
            assert_eq!(actual, expected, "resource {resource:?} mismatch");
            assert!(
                actual > 0,
                "resource {resource:?} must have a non-zero limit"
            );
            assert!(
                actual < 1024 * 1024 * 1024,
                "resource {resource:?} must be bounded under 1 GiB",
            );
        }
        // CSS/font ceilings stay tight; XHR gets the most headroom for
        // streaming JSON; document and script sit in the middle.
        const {
            assert!(MAX_BODY_BYTES_STYLE <= MAX_BODY_BYTES_DOCUMENT);
            assert!(MAX_BODY_BYTES_FONT <= MAX_BODY_BYTES_DOCUMENT);
            assert!(MAX_BODY_BYTES_XHR >= MAX_BODY_BYTES_DOCUMENT);
        }
    }

    #[tokio::test]
    async fn fetches_local_endpoint_and_exposes_response_headers() {
        async fn echo_request(headers: HeaderMap) -> Json<Value> {
            let header = |name: &'static str| {
                headers
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default()
                    .to_string()
            };
            Json(json!({
                "url": format!("http://{}/get", header("host")),
                "headers": {
                    "User-Agent": header("user-agent"),
                    "Sec-Ch-Ua": header("sec-ch-ua"),
                    "Sec-Ch-Ua-Platform": header("sec-ch-ua-platform"),
                },
            }))
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("listener should bind");
        let address: SocketAddr = listener
            .local_addr()
            .expect("listener should expose a local address");
        let app = Router::new().route("/get", get(echo_request));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let profile = chrome_macos_profile();
        let client = SteerHttpClient::new(&profile).expect("client should build");
        let url = format!("http://{address}/get");
        let response = client
            .fetch(&url, FetchOptions::default())
            .await
            .expect("local request should succeed");

        assert_eq!(response.status, 200);
        assert!(response.header("content-type").is_some());

        let payload: Value =
            serde_json::from_slice(&response.body).expect("response body should be JSON");
        assert_eq!(payload["url"], json!(url));
        assert_eq!(payload["headers"]["User-Agent"], json!(profile.user_agent));
        assert_eq!(payload["headers"]["Sec-Ch-Ua"], json!(profile.sec_ch_ua));
        assert_eq!(
            payload["headers"]["Sec-Ch-Ua-Platform"],
            json!(profile.sec_ch_ua_platform)
        );
    }

    #[tokio::test]
    async fn sends_cookies_on_follow_up_requests() {
        #[derive(Clone)]
        struct CookieState;

        async fn set_cookie() -> (HeaderMap, &'static str) {
            let mut headers = HeaderMap::new();
            headers.insert(
                "set-cookie",
                HeaderValue::from_static("steer_native=1; Path=/; SameSite=Lax"),
            );
            (headers, "ok")
        }

        async fn echo_cookie(State(_state): State<CookieState>, headers: HeaderMap) -> Json<Value> {
            Json(json!({
                "cookie": headers.get("cookie").and_then(|value| value.to_str().ok()).unwrap_or_default(),
            }))
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("listener should bind");
        let address: SocketAddr = listener
            .local_addr()
            .expect("listener should expose a local address");
        let app = Router::new()
            .route("/set", get(set_cookie))
            .route("/echo", get(echo_cookie))
            .with_state(CookieState);

        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = SteerHttpClient::new(&chrome_macos_profile()).expect("client should build");
        let origin = format!("http://{address}");
        client
            .fetch(&format!("{origin}/set"), FetchOptions::default())
            .await
            .expect("set-cookie request should succeed");
        let echo = client
            .fetch(&format!("{origin}/echo"), FetchOptions::default())
            .await
            .expect("echo request should succeed");

        let payload: Value = serde_json::from_slice(&echo.body).expect("echo body should be JSON");
        assert_eq!(payload["cookie"], json!("steer_native=1"));
    }

    #[test]
    fn document_cookie_header_excludes_http_only_cookies() {
        let client = SteerHttpClient::new(&chrome_macos_profile()).expect("client should build");
        let url = "https://example.test/account";
        client
            .set_cookie_str(url, "visible=1; Path=/; Secure")
            .expect("visible cookie");
        client
            .set_cookie_str(url, "secret=2; Path=/; Secure; HttpOnly")
            .expect("HttpOnly cookie");

        let network = client.cookie_header_for(url).expect("network cookies");
        assert!(network.contains("visible=1"));
        assert!(network.contains("secret=2"));
        assert_eq!(
            client.document_cookie_header_for(url).as_deref(),
            Some("visible=1")
        );
    }

    #[tokio::test]
    async fn persists_accept_ch_and_sends_high_entropy_client_hints() {
        async fn seed_accept_ch() -> (HeaderMap, &'static str) {
            let mut headers = HeaderMap::new();
            headers.insert(
                "accept-ch",
                HeaderValue::from_static(
                    "Sec-CH-UA-Arch, Sec-CH-UA-Bitness, Sec-CH-UA-Full-Version-List, Sec-CH-UA-Platform-Version, Sec-CH-Device-Memory, Sec-CH-UA-Model, Sec-CH-UA-WoW64, Sec-CH-UA-Form-Factors",
                ),
            );
            (headers, "ok")
        }

        async fn echo_hints(headers: HeaderMap) -> Json<Value> {
            let get = |name: &'static str| {
                headers
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default()
                    .to_string()
            };
            Json(json!({
                "arch": get("sec-ch-ua-arch"),
                "bitness": get("sec-ch-ua-bitness"),
                "fullVersionList": get("sec-ch-ua-full-version-list"),
                "platformVersion": get("sec-ch-ua-platform-version"),
                "deviceMemory": get("sec-ch-device-memory"),
                "model": get("sec-ch-ua-model"),
                "wow64": get("sec-ch-ua-wow64"),
                "formFactors": get("sec-ch-ua-form-factors"),
            }))
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("listener should bind");
        let address: SocketAddr = listener
            .local_addr()
            .expect("listener should expose a local address");
        let app = Router::new()
            .route("/seed", get(seed_accept_ch))
            .route("/echo", get(echo_hints));

        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let profile = chrome_macos_profile();
        let client = SteerHttpClient::new(&profile).expect("client should build");
        let origin = format!("http://{address}");
        client
            .fetch(&format!("{origin}/seed"), FetchOptions::default())
            .await
            .expect("Accept-CH seed request should succeed");
        let echo = client
            .fetch(&format!("{origin}/echo"), FetchOptions::default())
            .await
            .expect("echo request should succeed");

        let payload: Value = serde_json::from_slice(&echo.body).expect("echo body should be JSON");
        assert_eq!(payload["arch"], json!("\"arm\""));
        // macOS UA has no x64 token — bitness must still be "64".
        assert_eq!(payload["bitness"], json!("\"64\""));
        assert_eq!(payload["platformVersion"], json!("\"26.3.2\""));
        assert_eq!(payload["deviceMemory"], json!("8"));
        assert_eq!(payload["model"], json!("\"\""));
        assert_eq!(payload["wow64"], json!("?0"));
        assert_eq!(payload["formFactors"], json!("\"Desktop\""));
        assert_eq!(
            payload["fullVersionList"],
            json!("\"Google Chrome\";v=\"147.0.7727.56\", \"Not.A/Brand\";v=\"8.0.0.0\", \"Chromium\";v=\"147.0.7727.56\"")
        );
    }

    #[tokio::test]
    async fn fetch_credentials_modes_gate_cookie_send_and_storage() {
        async fn set_cookie() -> (HeaderMap, &'static str) {
            let mut headers = HeaderMap::new();
            headers.insert(
                "set-cookie",
                HeaderValue::from_static("session=1; Path=/; SameSite=Lax"),
            );
            (headers, "ok")
        }

        async fn echo_cookie(headers: HeaderMap) -> Json<Value> {
            Json(json!({
                "cookie": headers.get("cookie").and_then(|value| value.to_str().ok()).unwrap_or_default(),
            }))
        }

        async fn echo_set_same(headers: HeaderMap) -> (HeaderMap, Json<Value>) {
            echo_and_set(headers, "same_stored=1; Path=/; SameSite=Lax")
        }

        async fn echo_set_omit(headers: HeaderMap) -> (HeaderMap, Json<Value>) {
            echo_and_set(headers, "omit_stored=1; Path=/; SameSite=Lax")
        }

        async fn echo_set_cross(headers: HeaderMap) -> (HeaderMap, Json<Value>) {
            echo_and_set(headers, "cross_stored=1; Path=/; SameSite=Lax")
        }

        fn echo_and_set(headers: HeaderMap, cookie: &'static str) -> (HeaderMap, Json<Value>) {
            let mut response_headers = HeaderMap::new();
            response_headers.insert("set-cookie", HeaderValue::from_static(cookie));
            (
                response_headers,
                Json(json!({
                    "cookie": headers.get("cookie").and_then(|value| value.to_str().ok()).unwrap_or_default(),
                })),
            )
        }

        async fn start_cookie_server() -> String {
            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .expect("listener should bind");
            let address: SocketAddr = listener
                .local_addr()
                .expect("listener should expose a local address");
            let app = Router::new()
                .route("/set", get(set_cookie))
                .route("/echo", get(echo_cookie))
                .route("/echo-set-same", get(echo_set_same))
                .route("/echo-set-omit", get(echo_set_omit))
                .route("/echo-set-cross", get(echo_set_cross));

            tokio::spawn(async move {
                let _ = axum::serve(listener, app).await;
            });

            format!("http://{address}")
        }

        let client = SteerHttpClient::new(&chrome_macos_profile()).expect("client should build");
        let same_origin = start_cookie_server().await;
        let cross_origin = start_cookie_server().await;

        client
            .fetch(&format!("{same_origin}/set"), FetchOptions::default())
            .await
            .expect("same-origin seed cookie should store");

        let same_response = client
            .fetch(
                &format!("{same_origin}/echo-set-same"),
                FetchOptions {
                    credentials: FetchCredentialsMode::SameOrigin,
                    referrer: Some(format!("{same_origin}/page")),
                    ..FetchOptions::default()
                },
            )
            .await
            .expect("same-origin credentialed request should succeed");
        let same_payload: Value =
            serde_json::from_slice(&same_response.body).expect("same response should be JSON");
        assert_eq!(same_payload["cookie"], json!("session=1"));

        let same_echo = client
            .fetch(&format!("{same_origin}/echo"), FetchOptions::default())
            .await
            .expect("same-origin cookie echo should succeed");
        let same_echo_payload: Value =
            serde_json::from_slice(&same_echo.body).expect("same echo should be JSON");
        let same_cookie = same_echo_payload["cookie"].as_str().unwrap_or_default();
        assert!(same_cookie.contains("session=1"));
        assert!(same_cookie.contains("same_stored=1"));

        let omit_response = client
            .fetch(
                &format!("{same_origin}/echo-set-omit"),
                FetchOptions {
                    credentials: FetchCredentialsMode::Omit,
                    referrer: Some(format!("{same_origin}/page")),
                    ..FetchOptions::default()
                },
            )
            .await
            .expect("omit credential request should succeed");
        let omit_payload: Value =
            serde_json::from_slice(&omit_response.body).expect("omit response should be JSON");
        assert_eq!(omit_payload["cookie"], json!(""));

        let omit_echo = client
            .fetch(&format!("{same_origin}/echo"), FetchOptions::default())
            .await
            .expect("omit storage echo should succeed");
        let omit_echo_payload: Value =
            serde_json::from_slice(&omit_echo.body).expect("omit echo should be JSON");
        let omit_cookie = omit_echo_payload["cookie"].as_str().unwrap_or_default();
        assert!(omit_cookie.contains("session=1"));
        assert!(omit_cookie.contains("same_stored=1"));
        assert!(!omit_cookie.contains("omit_stored=1"));

        client
            .fetch(&format!("{cross_origin}/set"), FetchOptions::default())
            .await
            .expect("cross-origin seed cookie should store");

        let cross_response = client
            .fetch(
                &format!("{cross_origin}/echo-set-cross"),
                FetchOptions {
                    credentials: FetchCredentialsMode::SameOrigin,
                    referrer: Some(format!("{same_origin}/page")),
                    ..FetchOptions::default()
                },
            )
            .await
            .expect("cross-origin same-origin-mode request should succeed");
        let cross_payload: Value =
            serde_json::from_slice(&cross_response.body).expect("cross response should be JSON");
        assert_eq!(cross_payload["cookie"], json!(""));

        let cross_echo = client
            .fetch(&format!("{cross_origin}/echo"), FetchOptions::default())
            .await
            .expect("cross echo should succeed");
        let cross_echo_payload: Value =
            serde_json::from_slice(&cross_echo.body).expect("cross echo should be JSON");
        let cross_cookie = cross_echo_payload["cookie"].as_str().unwrap_or_default();
        assert!(cross_cookie.contains("session=1"));
        assert!(!cross_cookie.contains("cross_stored=1"));
    }

    #[tokio::test]
    async fn http_cache_preserves_bytes_and_honors_freshness_age_expires_and_vary() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());

        let first = client
            .fetch(&format!("{origin}/fresh"), FetchOptions::default())
            .await
            .expect("first binary response");
        let second = client
            .fetch(&format!("{origin}/fresh"), FetchOptions::default())
            .await
            .expect("cached binary response");
        assert_eq!(first.status, second.status);
        assert!(!first.from_http_cache);
        assert!(second.from_http_cache);
        assert_eq!(first.url, second.url);
        assert_eq!(first.body.as_ref(), &[0, 1, 2, 255, 128, 42]);
        assert_eq!(second.body, first.body, "cache hit changed response bytes");
        assert_eq!(state.count("/fresh"), 1);
        assert!(second.header("age").is_some(), "cache hit must expose Age");

        let head_options = FetchOptions {
            method: reqwest::Method::HEAD,
            ..FetchOptions::default()
        };
        let head_one = client
            .fetch(&format!("{origin}/fresh"), head_options.clone())
            .await
            .expect("first HEAD response");
        let head_two = client
            .fetch(&format!("{origin}/fresh"), head_options)
            .await
            .expect("cached HEAD response");
        assert!(head_one.body.is_empty());
        assert_eq!(head_two.body, head_one.body);
        assert_eq!(state.count("/fresh"), 2, "HEAD uses its own cache key");

        for language in ["en-US", "fr-FR"] {
            let mut options = FetchOptions::default();
            options.headers.insert(
                reqwest::header::ACCEPT_LANGUAGE,
                HeaderValue::from_str(language).unwrap(),
            );
            let one = client
                .fetch(&format!("{origin}/vary"), options.clone())
                .await
                .expect("first vary response");
            let two = client
                .fetch(&format!("{origin}/vary"), options)
                .await
                .expect("cached vary response");
            assert_eq!(one.body.as_ref(), language.as_bytes());
            assert_eq!(two.body, one.body);
        }
        assert_eq!(state.count("/vary"), 2, "variants must not alias");

        let vary_star_one = client
            .fetch(&format!("{origin}/vary-star"), FetchOptions::default())
            .await
            .unwrap();
        let vary_star_two = client
            .fetch(&format!("{origin}/vary-star"), FetchOptions::default())
            .await
            .unwrap();
        assert_ne!(vary_star_one.body, vary_star_two.body);
        assert_eq!(state.count("/vary-star"), 2);

        let expired_one = client
            .fetch(&format!("{origin}/aged"), FetchOptions::default())
            .await
            .unwrap();
        let expired_two = client
            .fetch(&format!("{origin}/aged"), FetchOptions::default())
            .await
            .unwrap();
        assert_ne!(expired_one.body, expired_two.body);
        assert_eq!(state.count("/aged"), 2, "Age must reduce freshness");

        for path in ["s-maxage", "no-store"] {
            let one = client
                .fetch(&format!("{origin}/{path}"), FetchOptions::default())
                .await
                .unwrap();
            let two = client
                .fetch(&format!("{origin}/{path}"), FetchOptions::default())
                .await
                .unwrap();
            assert_ne!(one.body, two.body, "{path} was incorrectly reused");
            assert_eq!(state.count(&format!("/{path}")), 2);
        }

        let expires_one = client
            .fetch(&format!("{origin}/expires"), FetchOptions::default())
            .await
            .unwrap();
        let expires_two = client
            .fetch(&format!("{origin}/expires"), FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(expires_one.body, expires_two.body);
        assert_eq!(state.count("/expires"), 1);
    }

    #[tokio::test]
    async fn stateless_session_state_does_not_retain_http_responses() {
        let (origin, state) = start_http_cache_fixture().await;
        let base = http_cache_test_client(HttpCacheConfig::default());
        let stateless = base.stateless_session_state();
        let url = format!("{origin}/fresh");

        let first = stateless
            .fetch(&url, FetchOptions::default())
            .await
            .expect("first stateless fetch");
        let second = stateless
            .fetch(&url, FetchOptions::default())
            .await
            .expect("second stateless fetch");
        assert_eq!(first.body, second.body);
        assert_eq!(
            state.count("/fresh"),
            2,
            "stateless context retained a response it cannot reuse later"
        );

        let isolated = base.isolated_session_state();
        isolated
            .fetch(&url, FetchOptions::default())
            .await
            .expect("isolated context seed");
        isolated
            .fetch(&url, FetchOptions::default())
            .await
            .expect("isolated context hit");
        assert_eq!(
            state.count("/fresh"),
            3,
            "persistent isolated contexts should remain cache-capable"
        );
    }

    #[tokio::test]
    async fn prepared_cache_identity_is_the_exact_first_hop_wire_identity() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());
        let url = format!("{origin}/cookie");
        let parsed = reqwest::Url::parse(&url).unwrap();
        let options = FetchOptions::default();

        client
            .set_cookie_str(&url, "user=prepared; Path=/")
            .expect("prepared cookie");
        let prepared = client
            .cache_request_headers(&parsed, &options)
            .expect("prepare cache identity");
        assert_eq!(
            prepared
                .get(reqwest::header::COOKIE)
                .and_then(|value| value.to_str().ok()),
            Some("user=prepared")
        );

        // Deterministically model a concurrent cookie mutation after cache-key
        // construction but before transport dispatch. The first hop must use
        // the frozen map, never re-read the now-mutated jar.
        client
            .set_cookie_str(&url, "user=mutated; Path=/")
            .expect("mutated cookie");
        let response = client
            .fetch_uncached_prepared(&url, options, prepared)
            .await
            .expect("prepared dispatch");
        assert_eq!(response.body.as_ref(), b"user=prepared");
        assert_eq!(
            response
                .request_headers
                .get("cookie")
                .and_then(|values| values.first())
                .map(String::as_str),
            Some("user=prepared")
        );
        assert_eq!(state.count("/cookie"), 1);
    }

    #[tokio::test]
    async fn http_cache_bypasses_nonstandard_get_request_content() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());
        let url = format!("{origin}/evict/get-with-body");
        let options = FetchOptions {
            body: Some(b"request-specific-content".to_vec()),
            ..FetchOptions::default()
        };

        client.fetch(&url, options.clone()).await.unwrap();
        client.fetch(&url, options).await.unwrap();
        assert_eq!(
            state.count("/evict/get-with-body"),
            2,
            "GET content was incorrectly omitted from cache identity"
        );
    }

    #[tokio::test]
    async fn validator_only_responses_use_unconditional_network_fetches() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());

        let etag_first = client
            .fetch(&format!("{origin}/etag"), FetchOptions::default())
            .await
            .expect("etag seed");
        let etag_second = client
            .fetch(&format!("{origin}/etag"), FetchOptions::default())
            .await
            .expect("second etag fetch");
        assert_eq!(etag_first.status, 200);
        assert_eq!(etag_second.status, 200);
        assert_eq!(etag_second.body, etag_first.body);
        assert!(!etag_second.from_http_cache);
        assert!(!etag_second.request_headers.contains_key("if-none-match"));
        assert_eq!(state.count("/etag"), 2);

        client
            .fetch(&format!("{origin}/last-modified"), FetchOptions::default())
            .await
            .expect("last-modified seed");
        let modified_second = client
            .fetch(&format!("{origin}/last-modified"), FetchOptions::default())
            .await
            .expect("second last-modified fetch");
        assert_eq!(modified_second.status, 200);
        assert!(!modified_second.from_http_cache);
        assert!(!modified_second
            .request_headers
            .contains_key("if-modified-since"));
        assert_eq!(state.count("/last-modified"), 2);
    }

    #[tokio::test]
    async fn fetch_cache_modes_preserve_wire_and_storage_contracts() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());
        let url = format!("{origin}/mode");

        let seed = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(seed.body.as_ref(), b"mode-1");
        assert!(!seed.from_http_cache);
        let default_hit = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(default_hit.body, seed.body);
        assert!(default_hit.from_http_cache);
        assert_eq!(state.count("/mode"), 1);

        let no_store = client
            .fetch(
                &url,
                FetchOptions {
                    cache_mode: FetchCacheMode::NoStore,
                    ..FetchOptions::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(no_store.body.as_ref(), b"mode-2");
        assert_eq!(no_store.header("x-request-cache-control"), Some("no-cache"));
        assert_eq!(no_store.header("x-request-pragma"), Some("no-cache"));
        let unchanged = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(unchanged.body, seed.body, "no-store updated the cache");

        let reload = client
            .fetch(
                &url,
                FetchOptions {
                    cache_mode: FetchCacheMode::Reload,
                    ..FetchOptions::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(reload.body.as_ref(), b"mode-3");
        assert_eq!(reload.header("x-request-cache-control"), Some("no-cache"));
        assert_eq!(reload.header("x-request-pragma"), Some("no-cache"));
        let reload_hit = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(reload_hit.body, reload.body);
        assert!(reload_hit.from_http_cache);

        let no_cache = client
            .fetch(
                &url,
                FetchOptions {
                    cache_mode: FetchCacheMode::NoCache,
                    ..FetchOptions::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(no_cache.body.as_ref(), b"mode-4");
        assert_eq!(
            no_cache.header("x-request-cache-control"),
            Some("max-age=0")
        );
        assert_eq!(no_cache.header("x-request-pragma"), Some(""));
        let no_cache_hit = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(no_cache_hit.body, no_cache.body);
        assert_eq!(state.count("/mode"), 4);

        let stale_url = format!("{origin}/mode-stale");
        client
            .fetch(&stale_url, FetchOptions::default())
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(1_100)).await;
        for mode in [FetchCacheMode::ForceCache, FetchCacheMode::OnlyIfCached] {
            let hit = client
                .fetch(
                    &stale_url,
                    FetchOptions {
                        cache_mode: mode,
                        ..FetchOptions::default()
                    },
                )
                .await
                .unwrap();
            assert_eq!(hit.body.as_ref(), b"mode-stale-1");
            assert!(hit.from_http_cache);
        }
        assert_eq!(state.count("/mode-stale"), 1);

        let missing_url = format!("{origin}/evict/only-if-missing");
        let stateless = client.stateless_session_state();
        for cache_client in [&client, &stateless] {
            let result = cache_client
                .fetch(
                    &missing_url,
                    FetchOptions {
                        cache_mode: FetchCacheMode::OnlyIfCached,
                        ..FetchOptions::default()
                    },
                )
                .await;
            assert!(result.is_err());
        }
        let mut explicit_cookie = FetchOptions {
            cache_mode: FetchCacheMode::OnlyIfCached,
            ..FetchOptions::default()
        };
        explicit_cookie.headers.insert(
            reqwest::header::COOKIE,
            HeaderValue::from_static("user=raw"),
        );
        assert!(client.fetch(&missing_url, explicit_cookie).await.is_err());
        assert!(client
            .fetch(
                &missing_url,
                FetchOptions {
                    resource: FetchResource::Xhr,
                    cache_mode: FetchCacheMode::OnlyIfCached,
                    cache_partition: None,
                    ..FetchOptions::default()
                },
            )
            .await
            .is_err());
        assert_eq!(state.count("/evict/only-if-missing"), 0);
    }

    #[tokio::test]
    async fn redirected_reload_invalidates_the_final_url_and_unsafe_rewrite_cannot_resurrect_it() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());

        let reload_target = format!("{origin}/redirect-reload-target");
        let seeded = client
            .fetch(&reload_target, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(seeded.body.as_ref(), b"redirect-reload-1");
        assert!(
            client
                .fetch(&reload_target, FetchOptions::default())
                .await
                .unwrap()
                .from_http_cache
        );
        let redirected_reload = client
            .fetch(
                &format!("{origin}/redirect-reload-start"),
                FetchOptions {
                    cache_mode: FetchCacheMode::Reload,
                    ..FetchOptions::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(redirected_reload.body.as_ref(), b"redirect-reload-2");
        let after_reload = client
            .fetch(&reload_target, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(after_reload.body.as_ref(), b"redirect-reload-3");
        assert!(!after_reload.from_http_cache);

        let rewrite_target = format!("{origin}/redirect-rewrite-target");
        let old = client
            .fetch(&rewrite_target, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(old.body.as_ref(), b"redirect-rewrite-version-0");
        assert!(
            client
                .fetch(&rewrite_target, FetchOptions::default())
                .await
                .unwrap()
                .from_http_cache
        );
        let failed_followup = client
            .fetch(
                &format!("{origin}/redirect-rewrite-start"),
                FetchOptions {
                    method: reqwest::Method::POST,
                    body: Some(b"mutate".to_vec()),
                    ..FetchOptions::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(failed_followup.status, 500);
        let current = client
            .fetch(&rewrite_target, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(current.body.as_ref(), b"redirect-rewrite-version-1");
        assert!(!current.from_http_cache);
        assert_eq!(state.count("/redirect-rewrite-target"), 3);
    }

    #[tokio::test]
    async fn unsafe_mutation_rejects_a_delayed_get_store() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());
        let url = format!("{origin}/race");
        let delayed_client = client.clone();
        let delayed_url = url.clone();
        let delayed = tokio::spawn(async move {
            delayed_client
                .fetch(&delayed_url, FetchOptions::default())
                .await
        });

        state.inner.race_started.notified().await;
        client
            .fetch(
                &url,
                FetchOptions {
                    method: reqwest::Method::POST,
                    body: Some(b"mutate".to_vec()),
                    ..FetchOptions::default()
                },
            )
            .await
            .unwrap();
        state.inner.race_release.notify_one();
        let stale = delayed.await.unwrap().unwrap();
        assert_eq!(stale.body.as_ref(), b"race-version-0");

        let current = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(current.body.as_ref(), b"race-version-1");
        assert!(!current.from_http_cache, "delayed stale GET was reinserted");
        let current_hit = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(current_hit.body, current.body);
        assert!(current_hit.from_http_cache);
        assert_eq!(state.count("/race"), 3);
    }

    #[tokio::test]
    async fn cancelling_an_unsafe_request_closes_its_cache_mutation_interval() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());
        let url = format!("{origin}/cancel-race");
        let mutation_client = client.clone();
        let mutation_url = url.clone();
        let mutation = tokio::spawn(async move {
            mutation_client
                .fetch(
                    &mutation_url,
                    FetchOptions {
                        method: reqwest::Method::POST,
                        body: Some(b"mutate".to_vec()),
                        ..FetchOptions::default()
                    },
                )
                .await
        });

        state.inner.mutation_started.notified().await;
        let overlapping = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(overlapping.body.as_ref(), b"cancel-version-0");
        state.inner.mutation_release.notify_one();
        state.inner.mutation_committed.notified().await;
        mutation.abort();
        let _ = mutation.await;

        let current = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(current.body.as_ref(), b"cancel-version-1");
        assert!(
            !current.from_http_cache,
            "overlapping GET survived a cancelled unsafe mutation"
        );
        let current_hit = client.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(current_hit.body, current.body);
        assert!(current_hit.from_http_cache);
        state.inner.mutation_response_release.notify_one();
    }

    #[tokio::test]
    async fn cancelling_a_redirected_unsafe_request_closes_every_target_interval() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());
        let start_url = format!("{origin}/redirect-cancel-start");
        let target_url = format!("{origin}/redirect-cancel-target");

        let cached = client
            .fetch(&target_url, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(cached.body.as_ref(), b"redirect-cancel-version-0");
        assert!(
            client
                .fetch(&target_url, FetchOptions::default())
                .await
                .unwrap()
                .from_http_cache
        );

        let mutation_client = client.clone();
        let mutation = tokio::spawn(async move {
            mutation_client
                .fetch(
                    &start_url,
                    FetchOptions {
                        method: reqwest::Method::POST,
                        body: Some(b"mutate".to_vec()),
                        ..FetchOptions::default()
                    },
                )
                .await
        });

        state.inner.mutation_started.notified().await;
        let overlapping = client
            .fetch(&target_url, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(overlapping.body.as_ref(), b"redirect-cancel-version-0");
        assert!(!overlapping.from_http_cache);
        state.inner.mutation_release.notify_one();
        state.inner.mutation_committed.notified().await;
        mutation.abort();
        let _ = mutation.await;

        let current = client
            .fetch(&target_url, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(current.body.as_ref(), b"redirect-cancel-version-1");
        assert!(!current.from_http_cache);
        assert!(
            client
                .fetch(&target_url, FetchOptions::default())
                .await
                .unwrap()
                .from_http_cache
        );
        state.inner.mutation_response_release.notify_one();
    }

    #[tokio::test]
    async fn http_cache_partitions_cookies_contexts_and_bypasses_auth_and_set_cookie() {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig::default());
        let cookie_url = format!("{origin}/cookie");

        client
            .set_cookie_str(&cookie_url, "user=a; Path=/")
            .expect("cookie a");
        let a_one = client
            .fetch(&cookie_url, FetchOptions::default())
            .await
            .unwrap();
        let a_two = client
            .fetch(&cookie_url, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(a_one.body.as_ref(), b"user=a");
        assert_eq!(a_two.body, a_one.body);
        assert_eq!(state.count("/cookie"), 1);

        client
            .set_cookie_str(&cookie_url, "user=b; Path=/")
            .expect("cookie b");
        let b = client
            .fetch(&cookie_url, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(b.body.as_ref(), b"user=b");
        assert_eq!(state.count("/cookie"), 2);

        let isolated = client.isolated_session_state();
        let anonymous = isolated
            .fetch(&cookie_url, FetchOptions::default())
            .await
            .unwrap();
        assert!(anonymous.body.is_empty());
        assert_eq!(state.count("/cookie"), 3);

        for (authorization, credentials) in [
            ("Bearer first", FetchCredentialsMode::Include),
            ("Bearer second", FetchCredentialsMode::Include),
            ("Bearer omit-first", FetchCredentialsMode::Omit),
            ("Bearer omit-second", FetchCredentialsMode::Omit),
        ] {
            let mut options = FetchOptions {
                credentials,
                ..FetchOptions::default()
            };
            options.headers.insert(
                reqwest::header::AUTHORIZATION,
                HeaderValue::from_str(authorization).unwrap(),
            );
            let response = client
                .fetch(&format!("{origin}/auth"), options)
                .await
                .unwrap();
            assert_eq!(response.body.as_ref(), authorization.as_bytes());
        }
        assert_eq!(state.count("/auth"), 4, "Authorization must bypass");

        let set_cookie_one = client
            .fetch(&format!("{origin}/set-cookie"), FetchOptions::default())
            .await
            .unwrap();
        let set_cookie_two = client
            .fetch(&format!("{origin}/set-cookie"), FetchOptions::default())
            .await
            .unwrap();
        assert_ne!(set_cookie_one.body, set_cookie_two.body);
        assert_eq!(state.count("/set-cookie"), 2);
    }

    #[tokio::test]
    async fn http_cache_invalidates_mutations_bypasses_redirect_chains_and_obeys_bounds_and_kill_switch(
    ) {
        let (origin, state) = start_http_cache_fixture().await;
        let client = http_cache_test_client(HttpCacheConfig {
            enabled: true,
            max_entries: 2,
            max_bytes: 128 * 1024,
        });

        let mutable_url = format!("{origin}/mutable");
        let old = client
            .fetch(&mutable_url, FetchOptions::default())
            .await
            .unwrap();
        let cached_old = client
            .fetch(&mutable_url, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(old.body.as_ref(), b"version-0");
        assert_eq!(cached_old.body, old.body);
        client
            .fetch(
                &mutable_url,
                FetchOptions {
                    method: reqwest::Method::POST,
                    body: Some(b"change".to_vec()),
                    ..FetchOptions::default()
                },
            )
            .await
            .expect("unsafe mutation");
        let new = client
            .fetch(&mutable_url, FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(new.body.as_ref(), b"version-1");
        assert_eq!(state.count("/mutable"), 3);

        for _ in 0..2 {
            let response = client
                .fetch(&format!("{origin}/redirect"), FetchOptions::default())
                .await
                .unwrap();
            assert_eq!(response.body.as_ref(), b"redirect-final");
        }
        assert_eq!(state.count("/redirect"), 2);
        assert_eq!(state.count("/redirect-final"), 2);

        for suffix in ["a", "b"] {
            client
                .fetch(&format!("{origin}/evict/{suffix}"), FetchOptions::default())
                .await
                .unwrap();
        }
        client
            .fetch(&format!("{origin}/evict/a"), FetchOptions::default())
            .await
            .unwrap();
        client
            .fetch(&format!("{origin}/evict/c"), FetchOptions::default())
            .await
            .unwrap();
        client
            .fetch(&format!("{origin}/evict/b"), FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(state.count("/evict/a"), 1);
        assert_eq!(state.count("/evict/b"), 2, "LRU entry was not evicted");
        assert_eq!(state.count("/evict/c"), 1);

        let disabled = http_cache_test_client(HttpCacheConfig {
            enabled: false,
            ..HttpCacheConfig::default()
        });
        let disabled_one = disabled
            .fetch(&format!("{origin}/fresh"), FetchOptions::default())
            .await
            .unwrap();
        let disabled_two = disabled
            .fetch(&format!("{origin}/fresh"), FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(disabled_one.body, disabled_two.body);
        assert_eq!(state.count("/fresh"), 2, "disabled cache made a hit");

        let clear_client = http_cache_test_client(HttpCacheConfig::default());
        clear_client
            .fetch(&format!("{origin}/fresh"), FetchOptions::default())
            .await
            .unwrap();
        clear_client
            .fetch(&format!("{origin}/fresh"), FetchOptions::default())
            .await
            .unwrap();
        clear_client.clear_http_cache();
        clear_client
            .fetch(&format!("{origin}/fresh"), FetchOptions::default())
            .await
            .unwrap();
        assert_eq!(state.count("/fresh"), 4);
    }

    #[tokio::test]
    async fn http_cache_target_bypass_is_live_and_does_not_repartition_context() {
        let (origin, state) = start_http_cache_fixture().await;
        let context = http_cache_test_client(HttpCacheConfig::default());
        let disabled = Arc::new(AtomicBool::new(true));
        let target = context.with_http_cache_disabled_flag(disabled.clone());
        let url = format!("{origin}/evict/target-flag");

        target.fetch(&url, FetchOptions::default()).await.unwrap();
        target.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(state.count("/evict/target-flag"), 2);

        context.fetch(&url, FetchOptions::default()).await.unwrap();
        context.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(state.count("/evict/target-flag"), 3);

        disabled.store(false, Ordering::Relaxed);
        target.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(
            state.count("/evict/target-flag"),
            3,
            "re-enabled target should see its context's existing entry"
        );

        disabled.store(true, Ordering::Relaxed);
        target.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(state.count("/evict/target-flag"), 4);
        context.fetch(&url, FetchOptions::default()).await.unwrap();
        assert_eq!(
            state.count("/evict/target-flag"),
            4,
            "disabled target must not evict or disable sibling cache use"
        );
    }
}
