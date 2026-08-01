use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;
use std::io::Cursor;
#[cfg(any(target_os = "linux", test))]
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::Result;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine as _;
use png::{BitDepth, ColorType, Decoder, Encoder};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{watch, Mutex as TokioMutex, RwLock};
use tokio::time::{interval, sleep, timeout, MissedTickBehavior};
use tracing::{debug, info, warn};
use uuid::Uuid;

/// Hard wall-clock cap on a single navigation handler. Keeps SABP
/// `session.create` / `page.navigate` from wedging on a stuck V8 loop
/// or a script that ignores the per-component deadline.
pub(crate) const SABP_NAVIGATION_TIMEOUT: Duration = Duration::from_millis(60_000);
const DEFAULT_SESSION_IDLE_TTL: Duration = Duration::from_secs(30 * 60);
const DEFAULT_MAX_SESSIONS: usize = 256;
/// Bounded wait when reaping a removed session's V8 worker. Removing a
/// session from the map only drops an `Arc`; the default `Drop` path
/// uses a zero-length join deadline, which *detaches* the worker thread
/// instead of stopping it. A heavy SPA whose hydration tail is still
/// running then keeps burning a core and pinning its ~200-500 MB V8
/// isolate in RSS long after the session is "closed" — measurable as
/// idle RSS stuck at the concurrent high-water mark and the next
/// session's navigation starved of CPU. Reaping with a non-zero
/// deadline re-fires `terminate_execution` until the worker unwinds at
/// V8's next safepoint, disposing the isolate (freeing memory + CPU)
/// before we move on. 1.2 s covers the BBC dotcom / Salesforce / Etsy
/// class of hydration tails; a worker still stuck in native code past
/// it is detached as before (no worse than the old behavior).
pub(crate) const SESSION_REAP_DEADLINE: Duration = Duration::from_millis(1_200);
const DEFAULT_SESSION_SWEEP_INTERVAL: Duration = Duration::from_secs(60);
const DEFAULT_WAIT_TIMEOUT: Duration = Duration::from_millis(5_000);
const MAX_WAIT_TIMEOUT: Duration = Duration::from_millis(30_000);
const DEFAULT_WAIT_POLL: Duration = Duration::from_millis(50);
const MIN_WAIT_POLL: Duration = Duration::from_millis(10);
const MAX_WAIT_POLL: Duration = Duration::from_millis(1_000);
const DEFAULT_RECOVER_MAX_RETRIES: usize = 2;
const MAX_RECOVER_MAX_RETRIES: usize = 5;
const DEFAULT_RECOVER_MAX_BACKOFF: Duration = Duration::from_millis(2_000);
const MAX_RECOVER_MAX_BACKOFF: Duration = Duration::from_millis(30_000);

use steer_core::{
    describe_payload, empty_extraction, JsonRpcErrorObject, JsonRpcRequest, JsonRpcResponse,
    PageObservation, VisualSnapshot,
};
use steer_engine::{EngineNavOptions, EngineSession, SessionSnapshot};
use steer_fingerprint::{chrome_macos_profile, select_profile};
use steer_net::SteerHttpClient;

/// On macOS, route Rust allocations through jemalloc instead of Apple's
/// libmalloc. This is a memory-footprint decision, not a speed one:
/// Apple's allocator never returns small-object magazine pages to the
/// kernel — `malloc_zone_pressure_relief` only marks them reusable, and
/// `ps`-visible RSS keeps the high-water mark forever. A browse daemon
/// whose per-page working set is dominated by millions of small DOM/
/// string allocations therefore ratchets from a 23 MB idle to >1.2 GB
/// across a heavy-page sweep even though every session was fully
/// dropped. jemalloc decays freed runs back to the OS (and the adaptive
/// memory-maintenance path force-purges under batched/cgroup pressure),
/// which resets the daemon to near-idle between pages. Linux/glibc
/// keeps the system allocator + `malloc_trim`, which already achieves
/// the same reset.
#[cfg(target_os = "macos")]
#[global_allocator]
static GLOBAL_ALLOCATOR: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

/// Compile-time jemalloc tuning (read by jemalloc before `main`; the
/// prefixed build exports the config under `_rjem_malloc_conf`).
///
/// - `narenas:8`: jemalloc defaults to 4 arenas per CPU (64 on a
///   16-core box). Every arena retains its own partially-filled slabs,
///   so the browse daemon's burst-parallel allocations (a page load
///   fans out across tokio workers, fetch pool, and the V8 worker)
///   smear small objects across dozens of arenas and the post-request
///   purge can't release any slab that still hosts one live object.
///   Measured on the slow-set sweep this cross-arena smear kept
///   `active` at ~2.3× `allocated`. Eight arenas keep slabs dense
///   while still giving concurrent request bursts separate allocation
///   domains.
/// - `tcache_max:4096`: per-thread caches default to retaining blocks
///   up to 32 KiB, and this process runs ~60 threads (tokio workers,
///   net-fetch pool, HTTP pool, V8 platform pool). After a single
///   heavy page, ~15 MB of freed memory sat parked in idle threads'
///   tcaches — invisible to the arena purge, never returned. Capping
///   cached blocks at 4 KiB keeps the malloc fast path for the node/
///   string-sized churn that dominates parsing while letting larger
///   buffers flow back to the arena on free.
#[cfg(target_os = "macos")]
#[repr(transparent)]
struct MallocConf(*const std::ffi::c_char);
#[cfg(target_os = "macos")]
unsafe impl Sync for MallocConf {}
#[cfg(target_os = "macos")]
#[export_name = "_rjem_malloc_conf"]
static MALLOC_CONF: MallocConf = MallocConf(c"narenas:8,tcache_max:4096".as_ptr());

mod cdp;
mod download_io;
mod middleware;
mod rest;

pub use rest::{browse_once, BrowseError, BrowseRequest, BrowseResult, BrowseWaitFor};

/// A normalized result from the built-in search command.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

/// Browser-side extractor shared by direct and remote CLI search paths.
///
/// This remains JavaScript (rather than an HTML regex/parser in the CLI) so
/// search observes the same live DOM and URL behavior as every other browser
/// interaction.
pub const SEARCH_EXTRACTOR: &str = r#"
    const out = [];
    const seen = new Set();
    const push = (title, url, snippet) => {
      title = (title || '').trim();
      url = (url || '').trim();
      if (!title || !url || seen.has(url)) return;
      seen.add(url);
      out.push({ title, url, snippet: (snippet || '').trim().slice(0, 300) });
    };
    const decode = (href) => {
      try {
        const u = new URL(href, location.href);
        const wrapped = u.searchParams.get('uddg') || u.searchParams.get('u');
        return wrapped ? decodeURIComponent(wrapped) : u.href;
      } catch (_) { return href; }
    };
    // DuckDuckGo HTML endpoint
    for (const el of document.querySelectorAll('.result, .web-result')) {
      const a = el.querySelector('a.result__a, h2 a, a.result__url');
      if (!a) continue;
      push(a.textContent, decode(a.getAttribute('href') || ''), el.querySelector('.result__snippet')?.textContent || '');
    }
    // Bing fallback
    if (out.length === 0) {
      for (const el of document.querySelectorAll('li.b_algo, .b_algo')) {
        const a = el.querySelector('h2 a, a');
        if (!a) continue;
        push(a.textContent, a.href, el.querySelector('.b_caption p, p')?.textContent || '');
      }
    }
    return out;
"#;

/// Per-session lock. Wraps the engine in a tokio `Mutex` so each
/// `EngineSession` serializes its own work without dragging unrelated
/// sessions into the same wait queue. Cloning a `SessionHandle` is
/// cheap (`Arc::clone`) — call sites grab a handle from the outer map
/// briefly, then hold the per-session lock for the duration of their
/// engine work.
///
/// Architectural rationale: the prior `RwLock<HashMap<_, EngineSession>>`
/// design serialized every session under a single write lock. A
/// heavy SPA navigation (StackOverflow's webpack chunk hydration,
/// IMDB cold start) holding the lock for 8+ s blocked every other
/// CDP command on every other session — discovery endpoints stalled,
/// concurrent agent jobs starved, and the entire 30-task sweep ran
/// effectively single-threaded. Per-session locking keeps the
/// outer map lock for milliseconds (insert/remove/lookup) and lets
/// independent sessions make progress in parallel.
pub(crate) type SessionHandle = Arc<TokioMutex<EngineSession>>;

#[derive(Clone)]
pub struct AppState {
    pub(crate) client: SteerHttpClient,
    pub(crate) sessions: Arc<RwLock<HashMap<String, SessionHandle>>>,
    pub(crate) cdp: Arc<RwLock<cdp::CdpConnectionState>>,
    /// Browser-global CDP cookie attributes. The HTTP cookie jar is already
    /// shared by context; this sidecar preserves protocol-only attributes
    /// (HttpOnly, SameSite, expiry) across DevTools connections as Chrome
    /// does.
    pub(crate) cdp_cookie_metadata: Arc<StdMutex<HashMap<String, Vec<cdp::CdpCookieMetadata>>>>,
    /// Non-default browser contexts are browser-global, not properties of a
    /// DevTools socket. A synchronous lock is intentional: callers only clone
    /// a lightweight client handle and never hold the guard across an await.
    pub(crate) browser_contexts: Arc<StdMutex<HashMap<String, SteerHttpClient>>>,
    /// Stable identity for the lifetime of this browser process. Discovery
    /// exposes it through `/devtools/browser/{id}` while page descriptors use
    /// their own `/devtools/page/{targetId}` endpoints.
    pub(crate) browser_id: Arc<str>,
    pub(crate) session_lifecycle: SessionLifecycleConfig,
    pub(crate) lifecycle_stats: Arc<RwLock<SessionLifecycleStats>>,
    /// Side-table of per-target title/URL kept in lock-step with the
    /// `sessions` map. Discovery endpoints (`/json`, `/json/list`)
    /// read ONLY from here so a busy CDP command holding the
    /// `sessions` write lock cannot stall `connectOverCDP`. Every
    /// existing write to `sessions` is paired with a write to this
    /// cache (insert on create, remove on destroy, update on
    /// navigation/title-change). The HashMap is tiny — only what
    /// Chrome's discovery JSON needs — so contention here is
    /// negligible.
    pub(crate) target_metadata: Arc<RwLock<HashMap<String, cdp::TargetMetadata>>>,
    /// Retained, edge-triggered signal for browser-global target registry
    /// changes. CDP sockets subscribe to this instead of polling the session
    /// map; `watch` also closes the subscribe/read race because the latest
    /// revision is retained for late consumers.
    pub(crate) target_revision: watch::Sender<u64>,
    /// Exactly-once materialization table for `window.open` records. Every
    /// CDP connection consumes the same per-target event journal; keying by
    /// opener + journal sequence prevents two observers from creating two
    /// physical popup targets for one browser action.
    pub(crate) popup_targets: Arc<TokioMutex<HashMap<(String, u64), String>>>,
}

#[derive(Clone, Debug)]
pub struct SessionLifecycleConfig {
    pub idle_ttl: Duration,
    pub max_sessions: usize,
    pub sweep_interval: Duration,
}

#[derive(Clone, Debug, Default)]
pub struct SessionLifecycleStats {
    pub sweeps: u64,
    pub removed_total: u64,
    pub idle_expired: u64,
    pub pressure_evicted: u64,
    pub last_sweep_at: Option<i64>,
}

impl SessionLifecycleStats {
    fn record_sweep(&mut self, idle_expired: usize, pressure_evicted: usize) {
        self.sweeps = self.sweeps.saturating_add(1);
        self.idle_expired = self.idle_expired.saturating_add(idle_expired as u64);
        self.pressure_evicted = self
            .pressure_evicted
            .saturating_add(pressure_evicted as u64);
        self.removed_total = self
            .removed_total
            .saturating_add((idle_expired + pressure_evicted) as u64);
        self.last_sweep_at = Some(now_millis());
    }
}

impl SessionLifecycleConfig {
    pub fn from_env() -> Self {
        Self {
            idle_ttl: duration_env("STEER_SESSION_IDLE_TTL_SECS", DEFAULT_SESSION_IDLE_TTL),
            max_sessions: usize_env("STEER_MAX_SESSIONS", DEFAULT_MAX_SESSIONS),
            sweep_interval: nonzero_duration_env(
                "STEER_SESSION_SWEEP_INTERVAL_SECS",
                DEFAULT_SESSION_SWEEP_INTERVAL,
            ),
        }
    }

    pub fn disabled() -> Self {
        Self {
            idle_ttl: Duration::from_secs(0),
            max_sessions: 0,
            sweep_interval: DEFAULT_SESSION_SWEEP_INTERVAL,
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        let (target_revision, _) = watch::channel(0);
        Self {
            client: SteerHttpClient::new(&chrome_macos_profile())
                .expect("native HTTP client should build"),
            sessions: Arc::new(RwLock::new(HashMap::new())),
            cdp: Arc::new(RwLock::new(cdp::CdpConnectionState::default())),
            cdp_cookie_metadata: Arc::new(StdMutex::new(HashMap::new())),
            browser_contexts: Arc::new(StdMutex::new(HashMap::new())),
            browser_id: Arc::from(Uuid::new_v4().to_string()),
            session_lifecycle: SessionLifecycleConfig::from_env(),
            lifecycle_stats: Arc::new(RwLock::new(SessionLifecycleStats::default())),
            target_metadata: Arc::new(RwLock::new(HashMap::new())),
            target_revision,
            popup_targets: Arc::new(TokioMutex::new(HashMap::new())),
        }
    }
}

impl AppState {
    pub(crate) fn notify_target_registry_changed(&self) {
        self.target_revision
            .send_modify(|revision| *revision = revision.wrapping_add(1));
    }

    pub fn with_session_lifecycle(mut self, config: SessionLifecycleConfig) -> Self {
        self.session_lifecycle = config;
        self
    }

    /// Look up the per-session handle without holding the outer map
    /// lock. Returns `None` if the target isn't registered. Callers
    /// hold the resulting `TokioMutex` for the duration of their
    /// engine work; the outer `RwLock` is released the instant we
    /// clone the `Arc`.
    pub(crate) async fn session_handle(&self, target_id: &str) -> Option<SessionHandle> {
        self.sessions.read().await.get(target_id).cloned()
    }

    /// Insert a freshly built session into the map and return the
    /// per-session handle so the caller can keep operating on it
    /// without a second lookup. Outer write-lock is held for one
    /// HashMap insertion — microseconds — regardless of session size.
    pub(crate) async fn insert_session(
        &self,
        target_id: String,
        session: EngineSession,
    ) -> SessionHandle {
        let metadata = cdp::TargetMetadata {
            title: session.cached_title_projection(),
            url: session.current_url().unwrap_or("about:blank").to_string(),
            browser_context_id: "default".to_string(),
            opener_id: None,
        };
        let handle = Arc::new(TokioMutex::new(session));
        self.sessions
            .write()
            .await
            .insert(target_id.clone(), handle.clone());
        self.target_metadata
            .write()
            .await
            .insert(target_id, metadata);
        self.notify_target_registry_changed();
        handle
    }

    /// Remove a session from the map, returning the handle so the
    /// caller can run shutdown logic against it after releasing the
    /// outer lock. The Arc may still have outstanding clones held by
    /// in-flight handlers — they finish their work, then the engine
    /// is dropped when the last clone goes out of scope (or, if the
    /// caller `drop`s their handle explicitly, sooner).
    pub(crate) async fn remove_session(&self, target_id: &str) -> Option<SessionHandle> {
        let removed = self.sessions.write().await.remove(target_id);
        if removed.is_some() {
            self.target_metadata.write().await.remove(target_id);
            self.popup_targets
                .lock()
                .await
                // Keep a closed popup's event key as a tombstone while its
                // opener lives. New CDP attachment cursors must never replay
                // the retained window.open record into a second physical
                // popup. Removing the opener safely removes its whole history.
                .retain(|(opener_id, _), _popup_id| opener_id != target_id);
            self.notify_target_registry_changed();
        }
        removed
    }

    /// Snapshot of currently-tracked target ids. Useful for sweeps,
    /// discovery payloads, and lifecycle bookkeeping that need a
    /// consistent list without holding the map lock across awaits.
    #[cfg(test)]
    pub(crate) async fn session_target_ids(&self) -> Vec<String> {
        self.sessions.read().await.keys().cloned().collect()
    }

    /// Snapshot of (target_id, handle) pairs. Allows iterating every
    /// session in parallel without holding the outer lock — each
    /// caller can `.lock().await` its own handle when ready.
    pub(crate) async fn session_handles_snapshot(&self) -> Vec<(String, SessionHandle)> {
        self.sessions
            .read()
            .await
            .iter()
            .map(|(id, handle)| (id.clone(), handle.clone()))
            .collect()
    }
}

fn search_query_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// Run a web search entirely in this process.
///
/// This is the direct counterpart to the CLI's REST search flow: it navigates
/// the same search engines with the same browser engine and evaluates the same
/// DOM extractor, but does not start a listener, register a persistent session,
/// or serialize requests through localhost.
pub async fn search_once(query: &str, limit: usize, timeout_ms: u64) -> Result<Vec<SearchResult>> {
    let query = query.trim();
    if query.is_empty() {
        anyhow::bail!("search needs a query");
    }

    let state = AppState::default();
    let client = state.client.stateless_session_state();
    let encoded = search_query_encode(query);
    let engines = [
        format!("https://html.duckduckgo.com/html/?q={encoded}"),
        format!("https://www.bing.com/search?q={encoded}"),
    ];

    for engine_url in engines {
        let mut session = EngineSession::new(Uuid::new_v4().to_string());
        let navigation_budget =
            Duration::from_millis(timeout_ms.max(1)).min(SABP_NAVIGATION_TIMEOUT);
        let _ = timeout(navigation_budget, session.navigate(&client, &engine_url)).await;
        let _ = follow_pending_document_navigation(&state, &mut session, &client).await;

        let payload = runtime_evaluate_payload_with_client(
            &mut session,
            SEARCH_EXTRACTOR,
            false,
            None,
            &client,
        )
        .await;
        let value = payload.get("value").cloned().unwrap_or(Value::Null);
        let results = value
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let title = item.get("title")?.as_str()?.to_string();
                let url = item.get("url")?.as_str()?.to_string();
                let snippet = item
                    .get("snippet")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                (!title.is_empty() && !url.is_empty()).then_some(SearchResult {
                    title,
                    url,
                    snippet,
                })
            })
            .take(limit)
            .collect::<Vec<_>>();

        let cleanup_hint_bytes = session.estimated_cleanup_bytes();
        session.shutdown_runtime_blocking_fast(SESSION_REAP_DEADLINE);
        drop(session);
        maintain_process_memory(cleanup_hint_bytes);

        if !results.is_empty() {
            return Ok(results);
        }
    }

    Ok(Vec::new())
}

pub fn app(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics))
        .route("/sabp/describe", get(describe))
        .route("/sabp", post(handle_sabp))
        .route("/browse", post(rest::browse))
        .route(
            "/sessions",
            get(rest::sessions_list).post(rest::sessions_create),
        )
        .route(
            "/sessions/:id",
            axum::routing::delete(rest::sessions_destroy),
        )
        .route("/sessions/:id/navigate", post(rest::sessions_navigate))
        .route("/sessions/:id/reload", post(rest::sessions_retry))
        .route("/sessions/:id/retry", post(rest::sessions_retry))
        .route("/sessions/:id/recover", post(rest::sessions_recover))
        .route("/sessions/:id/interact", post(rest::sessions_interact))
        .route(
            "/sessions/:id/interact-batch",
            post(rest::sessions_interact_batch),
        )
        .route("/sessions/:id/state", get(rest::sessions_state))
        // Accept both GET and POST for read endpoints. Agents that
        // batch requests through a single POST helper would otherwise
        // hit a 405 on every refresh of agent-state — three of the v2
        // stress agents reproduced that. Matching the verb convention
        // of `/interact`, `/extract`, `/evaluate` (all POST) keeps the
        // surface uniform.
        .route(
            "/sessions/:id/agent-state",
            get(rest::sessions_agent_state).post(rest::sessions_agent_state),
        )
        .route("/sessions/:id/next", get(rest::sessions_next))
        // `/agent-next` is an alias for `/next`. Live agent-driven
        // tests showed AI agents reflexively reach for the verbose
        // form because the field on every response payload is
        // `agentNext` — failing them with a 404 here is friction
        // that doesn't earn anything. Accepting both verbs and
        // both spellings keeps the surface forgiving without
        // expanding the actual handler set.
        .route(
            "/sessions/:id/agent-next",
            get(rest::sessions_next).post(rest::sessions_next),
        )
        // `/observe` is an alias for `/extract` for the same reason —
        // the SABP RPC method is `page.observe`, so AI agents
        // first reach for that name. Extract returns the same
        // observation-shaped payload the embedded observation
        // block carries on `/navigate`, so the alias is a clean
        // mapping.
        .route("/sessions/:id/observe", post(rest::sessions_extract))
        // History navigation as a thin REST shim over the existing
        // SABP `page.back` / `page.forward` actions. Without these,
        // agents have to drop into JSON-RPC just to walk history,
        // which doesn't match how the rest of the surface looks.
        .route("/sessions/:id/back", post(rest::sessions_back))
        .route("/sessions/:id/forward", post(rest::sessions_forward))
        .route(
            "/sessions/:id/challenge-handoff",
            get(rest::sessions_challenge_handoff),
        )
        .route("/sessions/:id/dialogs", post(rest::sessions_dialogs))
        .route(
            "/sessions/:id/dialog-handler",
            post(rest::sessions_dialog_handler),
        )
        .route(
            "/sessions/:id/clipboard",
            get(rest::sessions_clipboard_read).post(rest::sessions_clipboard_write),
        )
        .route(
            "/sessions/:id/window-opens",
            post(rest::sessions_window_opens),
        )
        .route(
            "/sessions/:id/process-pending-scripts",
            post(rest::sessions_process_pending_scripts),
        )
        .route("/sessions/:id/network", get(rest::sessions_network))
        .route("/sessions/:id/headers", post(rest::sessions_headers))
        .route("/sessions/:id/diagnostics", get(rest::sessions_diagnostics))
        .route("/sessions/:id/evaluate", post(rest::sessions_evaluate))
        .route("/sessions/:id/extract", post(rest::sessions_extract))
        .route("/sessions/:id/resolve", post(rest::sessions_resolve))
        .route("/sessions/:id/wait", post(rest::sessions_wait))
        .route("/sessions/:id/visual", get(rest::sessions_visual))
        // Human-watchable live view. `/live` lists sessions, each linking to a
        // `/sessions/:id/live` HTML wrapper around the `/sessions/:id/view`
        // render-on-change MJPEG stream. Opt-in and in-memory: nothing renders
        // unless a viewer is connected.
        .route("/live", get(rest::live_index))
        .route("/sessions/:id/live", get(rest::sessions_live))
        .route("/sessions/:id/view", get(rest::sessions_view))
        // CDP discovery endpoints. Real Chrome accepts both `/json/X`
        // and `/json/X/` (Playwright's `connectOverCDP` hits the
        // trailing-slash form; chrome-remote-interface hits the
        // bare form). Axum's exact-match routing means we need both.
        .route("/json/version", get(cdp::json_version))
        .route("/json/version/", get(cdp::json_version))
        .route("/json/list", get(cdp::json_list))
        .route("/json/list/", get(cdp::json_list))
        .route("/json", get(cdp::json_list))
        .route("/json/", get(cdp::json_list))
        .route(
            "/json/new",
            axum::routing::put(cdp::json_new).get(cdp::json_new),
        )
        .route(
            "/json/new/",
            axum::routing::put(cdp::json_new).get(cdp::json_new),
        )
        .route(
            "/json/close/:id",
            // Accept GET, PUT, and POST. The DevTools wire spec
            // canonically uses GET, real Chrome's HTTP-fallback
            // endpoint accepts POST too, and various Playwright /
            // Puppeteer wrappers + raw `fetch()` clients in the
            // wild send POST. The previous PUT-and-GET-only matcher
            // returned 405 on POST, breaking any agent harness
            // that used the spec-recommended verb.
            axum::routing::get(cdp::json_close)
                .put(cdp::json_close)
                .post(cdp::json_close),
        )
        .route(
            "/json/close/:id/",
            axum::routing::get(cdp::json_close)
                .put(cdp::json_close)
                .post(cdp::json_close),
        )
        .route(
            "/json/activate/:id",
            axum::routing::put(cdp::json_activate).get(cdp::json_activate),
        )
        .route(
            "/json/activate/:id/",
            axum::routing::put(cdp::json_activate).get(cdp::json_activate),
        )
        .route("/json/protocol", get(cdp::json_protocol))
        .route("/json/protocol/", get(cdp::json_protocol))
        .route("/cdp", post(cdp::cdp_http))
        .route("/cdp/version", get(cdp_version))
        .route("/cdp/ws", get(cdp::cdp_ws))
        .route("/devtools/browser/:id", get(cdp::cdp_browser_ws))
        .route("/devtools/page/:id", get(cdp::cdp_page_ws))
        .layer(axum::middleware::from_fn(middleware::auth))
        .layer(axum::middleware::from_fn(middleware::rate_limit))
        .layer(axum::middleware::from_fn(middleware::cors))
        .layer(axum::middleware::from_fn(middleware::request_log))
        .with_state(state)
}

pub async fn serve(listener: TcpListener, state: AppState) -> Result<()> {
    serve_with_shutdown(listener, state, shutdown_signal()).await
}

pub async fn serve_with_shutdown<F>(
    listener: TcpListener,
    state: AppState,
    shutdown: F,
) -> Result<()>
where
    F: Future<Output = ()> + Send + 'static,
{
    let snapshot_started = Instant::now();
    match steer_engine::prepare_javascript_startup_snapshot() {
        Ok(0) => {
            debug!("V8 startup snapshot disabled; using bootstrap code cache");
        }
        Ok(snapshot_bytes) => {
            info!(
                snapshot_bytes,
                elapsed_ms = snapshot_started.elapsed().as_millis(),
                "V8 startup snapshot ready"
            );
        }
        Err(error) => {
            warn!(
                %error,
                "V8 startup snapshot warmup failed; using bootstrap code cache"
            );
        }
    }

    if let Ok(address) = listener.local_addr() {
        info!(%address, "steer-native server listening");
    }

    let (background_shutdown_tx, sweeper_shutdown_rx) = watch::channel(false);
    let sweeper = tokio::spawn(run_session_sweeper(state.clone(), sweeper_shutdown_rx));
    let server_result = axum::serve(
        listener,
        app(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown.await;
        info!("steer-native server shutdown signal received");
    })
    .await;
    let _ = background_shutdown_tx.send(true);
    let _ = sweeper.await;
    server_result?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            debug!(%error, "failed to install ctrl-c shutdown handler");
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(error) => {
                debug!(%error, "failed to install sigterm shutdown handler");
                std::future::pending::<()>().await;
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

async fn health() -> Json<Value> {
    Json(json!({
        "status": "ok",
        "service": "steer-native",
    }))
}

async fn metrics(State(state): State<AppState>) -> Json<Value> {
    let sessions = state.sessions.read().await;
    let mut oldest_last_activity_at: Option<i64> = None;
    let mut newest_last_activity_at: Option<i64> = None;
    let mut agent_action_counts = BTreeMap::<String, usize>::new();
    let mut challenge_type_counts = BTreeMap::<String, usize>::new();

    for handle in sessions.values() {
        let session = handle.lock().await;
        let snapshot = session.session_state();
        let last_activity_at = snapshot.last_activity_at;
        oldest_last_activity_at = Some(
            oldest_last_activity_at
                .map(|current| current.min(last_activity_at))
                .unwrap_or(last_activity_at),
        );
        newest_last_activity_at = Some(
            newest_last_activity_at
                .map(|current| current.max(last_activity_at))
                .unwrap_or(last_activity_at),
        );
        let agent_action = snapshot
            .agent_next
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_ascii_lowercase();
        *agent_action_counts.entry(agent_action).or_default() += 1;

        let challenge_type = snapshot
            .challenge
            .as_ref()
            .and_then(|challenge| challenge.get("type"))
            .and_then(Value::as_str)
            .or_else(|| {
                snapshot
                    .agent_next
                    .get("challengeType")
                    .and_then(Value::as_str)
            })
            .unwrap_or("none")
            .to_ascii_lowercase();
        *challenge_type_counts.entry(challenge_type).or_default() += 1;
    }
    let lifecycle_stats = state.lifecycle_stats.read().await.clone();

    Json(json!({
        "service": "steer-native",
        "now": now_millis(),
        "sessions": {
            "current": sessions.len(),
            "max": state.session_lifecycle.max_sessions,
            "idleTtlSecs": state.session_lifecycle.idle_ttl.as_secs(),
            "sweepIntervalSecs": state.session_lifecycle.sweep_interval.as_secs(),
            "oldestLastActivityAt": oldest_last_activity_at,
            "newestLastActivityAt": newest_last_activity_at,
            "agentActions": agent_action_counts,
            "challengeTypes": challenge_type_counts,
            "lifecycleEnforcement": {
                "runs": lifecycle_stats.sweeps,
                "lastRunAt": lifecycle_stats.last_sweep_at,
                "removedTotal": lifecycle_stats.removed_total,
                "removedByReason": {
                    "idleExpired": lifecycle_stats.idle_expired,
                    "pressureEvicted": lifecycle_stats.pressure_evicted,
                },
            },
            "sweeper": {
                "runs": lifecycle_stats.sweeps,
                "lastRunAt": lifecycle_stats.last_sweep_at,
                "removedTotal": lifecycle_stats.removed_total,
                "removedByReason": {
                    "idleExpired": lifecycle_stats.idle_expired,
                    "pressureEvicted": lifecycle_stats.pressure_evicted,
                },
            },
        },
        "rateLimit": middleware::rate_limit_payload(),
        "auth": middleware::auth_payload(),
    }))
}

pub(crate) fn session_list_payload(
    session_snapshots: &[SessionSnapshot],
    lifecycle: &SessionLifecycleConfig,
    params: &serde_json::Map<String, Value>,
) -> Value {
    struct SessionListRow {
        created_at: i64,
        last_activity_at: i64,
        payload: Value,
    }

    let now = now_millis();
    let total_live = session_snapshots.len();
    let agent_actions = string_set_param(params, "agentAction")
        .or_else(|| string_set_param(params, "agentActions"));
    let challenge_types = string_set_param(params, "challengeType")
        .or_else(|| string_set_param(params, "challengeTypes"));
    let idle_ttl_ms =
        (!lifecycle.idle_ttl.is_zero()).then_some(lifecycle.idle_ttl.as_millis() as i64);
    let mut rows = session_snapshots
        .iter()
        .filter_map(|snapshot| {
            let agent_action = snapshot
                .agent_next
                .get("action")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_ascii_lowercase();
            let challenge_type_text = snapshot
                .challenge
                .as_ref()
                .and_then(|challenge| challenge.get("type"))
                .and_then(Value::as_str)
                .or_else(|| {
                    snapshot
                        .agent_next
                        .get("challengeType")
                        .and_then(Value::as_str)
                })
                .unwrap_or("none")
                .to_ascii_lowercase();
            if let Some(agent_actions) = &agent_actions {
                if !agent_actions.contains(&agent_action) {
                    return None;
                }
            }
            if let Some(challenge_types) = &challenge_types {
                if !challenge_types.contains(&challenge_type_text) {
                    return None;
                }
            }
            let idle_age_ms = now.saturating_sub(snapshot.last_activity_at);
            let expires_at = idle_ttl_ms.map(|ttl| snapshot.last_activity_at.saturating_add(ttl));
            let challenge_type = snapshot
                .challenge
                .as_ref()
                .and_then(|challenge| challenge.get("type"))
                .cloned()
                .unwrap_or(Value::Null);
            Some(SessionListRow {
                created_at: snapshot.created_at,
                last_activity_at: snapshot.last_activity_at,
                payload: json!({
                    "sessionId": snapshot.session_id,
                    "currentUrl": snapshot.current_url,
                    "createdAt": snapshot.created_at,
                    "lastActivityAt": snapshot.last_activity_at,
                    "idleAgeMs": idle_age_ms,
                    "expiresAt": expires_at,
                    "historyLength": snapshot.history.len(),
                    "currentIndex": snapshot.current_index,
                    "challengeType": challenge_type,
                    "challenge": snapshot.challenge,
                    "agentNext": snapshot.agent_next,
                }),
            })
        })
        .collect::<Vec<_>>();

    match params
        .get("sort")
        .and_then(Value::as_str)
        .unwrap_or("oldest")
        .to_ascii_lowercase()
        .as_str()
    {
        "newest" | "recent" | "last-activity-desc" => {
            rows.sort_by_key(|row| std::cmp::Reverse(row.last_activity_at));
        }
        "created" | "created-asc" => rows.sort_by_key(|row| row.created_at),
        "created-desc" => rows.sort_by_key(|row| std::cmp::Reverse(row.created_at)),
        _ => rows.sort_by_key(|row| row.last_activity_at),
    }

    let matched = rows.len();
    let limit = usize_param(params, "limit").unwrap_or(matched).min(1_000);
    let sessions = rows
        .into_iter()
        .take(limit)
        .map(|row| row.payload)
        .collect::<Vec<_>>();

    json!({
        "now": now,
        "count": total_live,
        "matched": matched,
        "returned": sessions.len(),
        "truncated": sessions.len() < matched,
        "sessions": sessions,
        "lifecycle": {
            "max": lifecycle.max_sessions,
            "idleTtlSecs": lifecycle.idle_ttl.as_secs(),
            "sweepIntervalSecs": lifecycle.sweep_interval.as_secs(),
        },
        "filters": {
            "agentActions": sorted_string_set(agent_actions.as_ref()),
            "challengeTypes": sorted_string_set(challenge_types.as_ref()),
        },
    })
}

async fn describe() -> Json<Value> {
    Json(serde_json::to_value(describe_payload()).unwrap())
}

async fn cdp_version(State(state): State<AppState>, headers: axum::http::HeaderMap) -> Json<Value> {
    cdp::cdp_version(&state, headers).await
}

fn duration_env(name: &str, default: Duration) -> Duration {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(default)
}

fn nonzero_duration_env(name: &str, default: Duration) -> Duration {
    let duration = duration_env(name, default);
    if duration.is_zero() {
        default
    } else {
        duration
    }
}

fn usize_env(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(default)
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

async fn run_session_sweeper(state: AppState, mut shutdown: watch::Receiver<bool>) {
    let mut ticker = interval(state.session_lifecycle.sweep_interval);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = ticker.tick() => {
                sweep_sessions(&state).await;
            }
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() {
                    break;
                }
            }
        }
    }
}

pub(crate) async fn sweep_sessions(state: &AppState) -> usize {
    sweep_sessions_preserving(state, None).await
}

pub(crate) async fn sweep_sessions_preserving(
    state: &AppState,
    protected_session_id: Option<&str>,
) -> usize {
    let lifecycle = state.session_lifecycle.clone();
    if lifecycle.idle_ttl.is_zero() && lifecycle.max_sessions == 0 {
        record_session_sweep(state, 0, 0).await;
        return 0;
    }

    let idle_cutoff = (!lifecycle.idle_ttl.is_zero())
        .then(|| now_millis().saturating_sub(lifecycle.idle_ttl.as_millis() as i64));

    let snapshot = state.session_handles_snapshot().await;
    let mut activity_snapshot: Vec<(String, i64)> = Vec::with_capacity(snapshot.len());
    for (session_id, handle) in &snapshot {
        let session = handle.lock().await;
        activity_snapshot.push((session_id.clone(), session.session_state().last_activity_at));
    }

    let mut sessions = state.sessions.write().await;
    let before = sessions.len();
    let mut removed_session_ids = Vec::new();
    let mut removed_handles = Vec::new();
    let mut idle_expired = 0;
    let mut pressure_evicted = 0;

    if let Some(cutoff) = idle_cutoff {
        for (session_id, last_activity_at) in &activity_snapshot {
            if protected_session_id == Some(session_id.as_str()) {
                continue;
            }
            if *last_activity_at < cutoff {
                if let Some(handle) = sessions.remove(session_id) {
                    removed_session_ids.push(session_id.clone());
                    removed_handles.push(handle);
                    idle_expired += 1;
                }
            }
        }
    }

    if lifecycle.max_sessions > 0 && sessions.len() > lifecycle.max_sessions {
        let remove_count = sessions.len() - lifecycle.max_sessions;
        let mut oldest: Vec<(String, i64)> = activity_snapshot
            .iter()
            .filter(|(session_id, _)| {
                protected_session_id != Some(session_id.as_str())
                    && sessions.contains_key(session_id)
            })
            .cloned()
            .collect();
        oldest.sort_by_key(|(_, last_activity_at)| *last_activity_at);
        for (session_id, _) in oldest.into_iter().take(remove_count) {
            if let Some(handle) = sessions.remove(&session_id) {
                removed_session_ids.push(session_id);
                removed_handles.push(handle);
                pressure_evicted += 1;
            }
        }
    }

    let removed = before.saturating_sub(sessions.len());
    drop(sessions);
    // Reap the removed workers off the map lock so their V8 isolates are
    // disposed (RAM + CPU released) rather than left detached on a
    // hydration tail. Runs in the background sweeper task, so the bounded
    // joins never block a request path.
    if !removed_handles.is_empty() {
        let reaps = removed_handles.into_iter().map(reap_removed_session);
        futures::future::join_all(reaps).await;
    }

    cdp::prune_removed_sessions(state, &removed_session_ids).await;
    record_session_sweep(state, idle_expired, pressure_evicted).await;
    if removed > 0 {
        debug!(
            removed,
            idle_expired, pressure_evicted, "swept inactive steer sessions"
        );
    }
    removed
}

/// Return freed heap pages to the OS after a session's V8 isolate has
/// been disposed.
///
/// Disposing the isolate hands V8's own (mmap-backed) heap pages back to
/// the kernel, but the *Rust-side* per-page working set — the parsed DOM
/// arena (a heavy SPA like Amazon search or AP News parses 600 KB-1 MB of
/// HTML into hundreds of thousands of nodes), the cascaded style rules,
/// layout snapshots and decoded HTTP response buffers — was allocated
/// through glibc's `malloc`. glibc does NOT return that memory to the OS
/// on `free()`; it parks it in per-thread arenas for reuse. In an
/// unconstrained host that is invisible (the pages are reused on the next
/// load), but under a hard cgroup memory cap with no swap it is fatal:
/// the retained high-water mark from one heavy page stacks with the
/// transient hydration peak of the next, and the kernel OOM-killer reaps
/// the process even though no single instant needed that much.
///
/// `malloc_trim(0)` walks the arenas and `madvise(MADV_DONTNEED)`s the
/// free pages back, resetting the baseline between loads so every
/// navigation gets the full sandbox headroom. It is a glibc-only symbol;
/// on musl/Windows this compiles to a no-op (the corresponding
/// allocators already release on free or are not present in the sandbox
/// deployment target).
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn release_freed_heap_pages() {
    extern "C" {
        fn malloc_trim(pad: usize) -> i32;
    }
    // Safety: `malloc_trim` is a thread-safe glibc entry point that only
    // releases unused free-list pages; it takes the allocator's own locks
    // internally and has no aliasing or lifetime requirements.
    unsafe {
        malloc_trim(0);
    }
}

/// macOS analogue of the glibc `malloc_trim` path above. Rust
/// allocations go through jemalloc here (see `GLOBAL_ALLOCATOR`);
/// `arena.<MALLCTL_ARENAS_ALL>.purge` forces every arena to
/// `madvise`-return its dirty-but-free runs to the kernel immediately,
/// instead of waiting out the decay clock. Measured effect: a synthetic
/// 470 MB small-object churn drops back to ~4 MB RSS after the purge,
/// where Apple's libmalloc (even with `malloc_zone_pressure_relief`)
/// held the full high-water mark forever. That held high-water mark was
/// exactly the cross-page ratchet the heavy-page sweep exposed:
/// 23 MB idle climbing past 1.2 GB even though every one-shot `/browse`
/// session was fully dropped.
#[cfg(target_os = "macos")]
fn release_freed_heap_pages() {
    // `MALLCTL_ARENAS_ALL` from jemalloc's mallctl namespace (4096):
    // "purge" walks every arena. The tikv-jemalloc-ctl `raw` helpers
    // can't express a void-typed node, so call `mallctl` directly.
    // Safety: jemalloc entry point, takes its own locks; name/newp/oldp
    // follow the documented void-node calling convention (all null).
    unsafe {
        tikv_jemalloc_sys::mallctl(
            c"arena.4096.purge".as_ptr(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
        );
    }
}

#[cfg(not(any(all(target_os = "linux", target_env = "gnu"), target_os = "macos")))]
fn release_freed_heap_pages() {}

const MEMORY_MAINTENANCE_BATCH_BYTES: u64 = 128 * 1024 * 1024;
const TINY_SANDBOX_MAINTENANCE_BATCH_BYTES: u64 = 32 * 1024 * 1024;
const MEMORY_MAINTENANCE_MIN_INTERVAL: Duration = Duration::from_millis(250);
const MEMORY_MAINTENANCE_MAX_INTERVAL: Duration = Duration::from_secs(5);
const MEMORY_PRESSURE_MIN_INTERVAL: Duration = Duration::from_millis(50);
const TINY_SANDBOX_LIMIT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const TINY_SANDBOX_HEADROOM_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CgroupMemorySnapshot {
    current_bytes: u64,
    limit_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MemoryMaintenanceReason {
    CgroupPressure,
    TinySandboxPressure,
    FreedBatch,
    TinySandboxBatch,
    Periodic,
}

#[derive(Default)]
struct MemoryMaintenanceState {
    last_maintenance: Option<Instant>,
    pending_freed_bytes: u64,
}

fn memory_maintenance_state() -> &'static StdMutex<MemoryMaintenanceState> {
    static STATE: OnceLock<StdMutex<MemoryMaintenanceState>> = OnceLock::new();
    STATE.get_or_init(|| StdMutex::new(MemoryMaintenanceState::default()))
}

#[cfg(any(target_os = "linux", test))]
fn parse_memory_limit(value: &str) -> Option<u64> {
    let trimmed = value.trim();
    if trimmed.eq_ignore_ascii_case("max") {
        return None;
    }
    trimmed.parse::<u64>().ok().filter(|value| *value > 0)
}

#[cfg(any(target_os = "linux", test))]
fn decode_mountinfo_path(value: &str) -> PathBuf {
    // mountinfo escapes whitespace and backslashes as octal sequences.
    // Cgroup mount paths very rarely contain them, but decoding makes the
    // resolver correct for arbitrary sandbox mount namespaces.
    PathBuf::from(
        value
            .replace("\\040", " ")
            .replace("\\011", "\t")
            .replace("\\012", "\n")
            .replace("\\134", "\\"),
    )
}

#[cfg(any(target_os = "linux", test))]
fn resolve_cgroup_path(mount_root: &Path, mount_point: &Path, membership: &Path) -> PathBuf {
    let relative = membership
        .strip_prefix(mount_root)
        .or_else(|_| {
            // In a cgroup namespace `/proc/self/cgroup` commonly reports `/`
            // even when mountinfo's cgroup root is a host-side nested path.
            if membership == Path::new("/") {
                Ok(Path::new(""))
            } else {
                membership.strip_prefix("/")
            }
        })
        .unwrap_or(membership);
    mount_point.join(relative)
}

#[cfg(any(target_os = "linux", test))]
fn process_cgroup_memory_directories(cgroup: &str, mountinfo: &str) -> Vec<PathBuf> {
    let mut v2_membership = None;
    let mut v1_membership = None;
    for line in cgroup.lines() {
        let mut fields = line.splitn(3, ':');
        let _hierarchy = fields.next();
        let controllers = fields.next().unwrap_or_default();
        let membership = fields.next().unwrap_or_default();
        if membership.is_empty() {
            continue;
        }
        if controllers.is_empty() {
            v2_membership = Some(PathBuf::from(membership));
        } else if controllers
            .split(',')
            .any(|controller| controller == "memory")
        {
            v1_membership = Some(PathBuf::from(membership));
        }
    }

    let mut directories = Vec::new();
    for line in mountinfo.lines() {
        let Some((mount_fields, filesystem_fields)) = line.split_once(" - ") else {
            continue;
        };
        let fields = mount_fields.split_whitespace().collect::<Vec<_>>();
        let filesystem = filesystem_fields.split_whitespace().collect::<Vec<_>>();
        if fields.len() < 6 || filesystem.len() < 3 {
            continue;
        }
        let mount_root = decode_mountinfo_path(fields[3]);
        let mount_point = decode_mountinfo_path(fields[4]);
        match filesystem[0] {
            "cgroup2" => {
                if let Some(membership) = v2_membership.as_deref() {
                    directories.push(resolve_cgroup_path(&mount_root, &mount_point, membership));
                }
            }
            "cgroup" => {
                let has_memory_controller = fields[5].split(',').any(|value| value == "memory")
                    || filesystem[1].split(',').any(|value| value == "memory")
                    || filesystem[2].split(',').any(|value| value == "memory");
                if has_memory_controller {
                    if let Some(membership) = v1_membership.as_deref() {
                        directories.push(resolve_cgroup_path(
                            &mount_root,
                            &mount_point,
                            membership,
                        ));
                    }
                }
            }
            _ => {}
        }
    }
    directories
}

#[cfg(target_os = "linux")]
fn cgroup_memory_snapshot() -> Option<CgroupMemorySnapshot> {
    fn read_u64(path: &Path) -> Option<u64> {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|value| value.trim().parse::<u64>().ok())
    }
    fn read_limit(path: &Path) -> Option<u64> {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|value| parse_memory_limit(&value))
    }

    // Resolve the process's actual nested cgroup first. Root-only paths can
    // point at the host or an ancestor when a sandbox does not namespace the
    // hierarchy (common in CI and microVM/container hybrids).
    let cgroup = std::fs::read_to_string("/proc/self/cgroup").unwrap_or_default();
    let mountinfo = std::fs::read_to_string("/proc/self/mountinfo").unwrap_or_default();
    for directory in process_cgroup_memory_directories(&cgroup, &mountinfo) {
        let v2_current = directory.join("memory.current");
        let v2_limit = directory.join("memory.max");
        if let (Some(current_bytes), Some(limit_bytes)) =
            (read_u64(&v2_current), read_limit(&v2_limit))
        {
            return Some(CgroupMemorySnapshot {
                current_bytes,
                limit_bytes,
            });
        }

        let v1_current = directory.join("memory.usage_in_bytes");
        let v1_limit = directory.join("memory.limit_in_bytes");
        if let (Some(current_bytes), Some(limit_bytes)) =
            (read_u64(&v1_current), read_limit(&v1_limit))
        {
            if limit_bytes < (1_u64 << 60) {
                return Some(CgroupMemorySnapshot {
                    current_bytes,
                    limit_bytes,
                });
            }
        }
    }

    // Compatibility fallbacks for conventional fully-namespaced v2/v1
    // layouts, including older minimal containers without proc mountinfo.
    for (current, limit) in [
        (
            Path::new("/sys/fs/cgroup/memory.current"),
            Path::new("/sys/fs/cgroup/memory.max"),
        ),
        (
            Path::new("/sys/fs/cgroup/memory/memory.usage_in_bytes"),
            Path::new("/sys/fs/cgroup/memory/memory.limit_in_bytes"),
        ),
    ] {
        if let (Some(current_bytes), Some(limit_bytes)) = (read_u64(current), read_limit(limit)) {
            if limit_bytes < (1_u64 << 60) {
                return Some(CgroupMemorySnapshot {
                    current_bytes,
                    limit_bytes,
                });
            }
        }
    }
    None
}

#[cfg(not(target_os = "linux"))]
fn cgroup_memory_snapshot() -> Option<CgroupMemorySnapshot> {
    None
}

fn one_shot_should_reclaim_v8_heap_for(cgroup: Option<CgroupMemorySnapshot>) -> bool {
    cgroup.is_some_and(|cgroup| {
        cgroup.limit_bytes <= TINY_SANDBOX_LIMIT_BYTES
            || cgroup.current_bytes.saturating_mul(4) >= cgroup.limit_bytes.saturating_mul(3)
            || cgroup.limit_bytes.saturating_sub(cgroup.current_bytes)
                <= TINY_SANDBOX_HEADROOM_BYTES
    })
}

pub(crate) fn one_shot_should_reclaim_v8_heap() -> bool {
    one_shot_should_reclaim_v8_heap_for(cgroup_memory_snapshot())
}

fn memory_maintenance_reason(
    elapsed: Option<Duration>,
    pending_freed_bytes: u64,
    cgroup: Option<CgroupMemorySnapshot>,
) -> Option<MemoryMaintenanceReason> {
    let elapsed = elapsed.unwrap_or(Duration::MAX);
    if let Some(cgroup) = cgroup {
        let under_pressure =
            cgroup.current_bytes.saturating_mul(4) >= cgroup.limit_bytes.saturating_mul(3);
        let tiny = cgroup.limit_bytes <= TINY_SANDBOX_LIMIT_BYTES;
        let tiny_pressure = tiny
            && (cgroup.current_bytes.saturating_mul(20) >= cgroup.limit_bytes.saturating_mul(11)
                || cgroup.limit_bytes.saturating_sub(cgroup.current_bytes)
                    <= TINY_SANDBOX_HEADROOM_BYTES);
        if under_pressure && elapsed >= MEMORY_PRESSURE_MIN_INTERVAL {
            return Some(MemoryMaintenanceReason::CgroupPressure);
        }
        if tiny_pressure && elapsed >= MEMORY_PRESSURE_MIN_INTERVAL {
            return Some(MemoryMaintenanceReason::TinySandboxPressure);
        }
        if tiny
            && pending_freed_bytes >= TINY_SANDBOX_MAINTENANCE_BATCH_BYTES
            && elapsed >= MEMORY_MAINTENANCE_MIN_INTERVAL
        {
            return Some(MemoryMaintenanceReason::TinySandboxBatch);
        }
    }
    if pending_freed_bytes >= MEMORY_MAINTENANCE_BATCH_BYTES
        && elapsed >= MEMORY_MAINTENANCE_MIN_INTERVAL
    {
        return Some(MemoryMaintenanceReason::FreedBatch);
    }
    if pending_freed_bytes >= 16 * 1024 * 1024 && elapsed >= MEMORY_MAINTENANCE_MAX_INTERVAL {
        return Some(MemoryMaintenanceReason::Periodic);
    }
    None
}

/// Batch cache eviction + allocator purging until enough page-scoped memory
/// has actually been freed, or cgroup pressure makes reclaim urgent. This
/// preserves tiny-sandbox headroom without serializing every one-shot request
/// behind an all-arena purge.
pub(crate) fn maintain_process_memory(cleanup_hint_bytes: usize) {
    let now = Instant::now();
    let cgroup = cgroup_memory_snapshot();
    let (reason, pending_freed_bytes) = {
        let mut state = memory_maintenance_state()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.pending_freed_bytes = state
            .pending_freed_bytes
            .saturating_add(cleanup_hint_bytes as u64);
        let elapsed = state
            .last_maintenance
            .map(|last| now.saturating_duration_since(last));
        let reason = memory_maintenance_reason(elapsed, state.pending_freed_bytes, cgroup);
        if reason.is_some() {
            state.last_maintenance = Some(now);
            let pending = state.pending_freed_bytes;
            state.pending_freed_bytes = 0;
            (reason, pending)
        } else {
            (None, state.pending_freed_bytes)
        }
    };
    let Some(reason) = reason else {
        if std::env::var_os("STEER_NATIVE_TRACE_MEMORY").is_some() {
            eprintln!(
                "[steer-memory] maintenance deferred pending-freed-bytes={pending_freed_bytes} cgroup={cgroup:?}"
            );
        }
        return;
    };

    // Ordering matters: clearing caches first turns their pages into
    // allocator-visible free runs before malloc_trim/jemalloc purge.
    steer_engine::release_global_engine_caches();
    release_freed_heap_pages();
    if std::env::var_os("STEER_NATIVE_TRACE_MEMORY").is_some() {
        eprintln!(
            "[steer-memory] maintenance ran reason={reason:?} batched-freed-bytes={pending_freed_bytes} cgroup={cgroup:?}"
        );
    }
}

/// Reap a session that was just removed from the sessions map so its
/// V8 worker is stopped and its isolate disposed (RAM + CPU released)
/// instead of detached. MUST be called AFTER releasing the sessions map
/// write lock — it locks the per-session mutex and blocks (bounded) for
/// the worker to unwind, which must not happen while the global map lock
/// is held. `block_in_place` keeps the bounded join from starving the
/// async scheduler. If another in-flight request still holds the handle
/// the lock simply waits for it, then reaps.
pub(crate) async fn reap_removed_session(handle: SessionHandle) {
    let cleanup_hint_bytes = {
        let mut guard = handle.lock().await;
        let cleanup_hint_bytes = guard.estimated_cleanup_bytes();
        tokio::task::block_in_place(|| guard.shutdown_runtime_blocking_fast(SESSION_REAP_DEADLINE));
        cleanup_hint_bytes
    };
    // Isolate is disposed and the per-session Rust state has dropped; hand
    // the freed glibc arena pages back to the OS so a memory-capped
    // sandbox reclaims headroom between navigations instead of OOM-ing on
    // the cumulative high-water mark.
    tokio::task::block_in_place(|| maintain_process_memory(cleanup_hint_bytes));
}

async fn record_session_sweep(state: &AppState, idle_expired: usize, pressure_evicted: usize) {
    state
        .lifecycle_stats
        .write()
        .await
        .record_sweep(idle_expired, pressure_evicted);
}

async fn handle_sabp(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let payload = match body {
        Value::Array(calls) => {
            let mut responses = Vec::with_capacity(calls.len());
            for call in calls {
                responses.push(dispatch_from_value(&state, call).await);
            }
            Value::Array(responses)
        }
        value => dispatch_from_value(&state, value).await,
    };

    Json(payload).into_response()
}

async fn dispatch_from_value(state: &AppState, raw: Value) -> Value {
    match serde_json::from_value::<JsonRpcRequest>(raw) {
        Ok(request) => {
            serde_json::to_value(dispatch_request(state, request).await).unwrap_or_else(|error| {
                json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": {
                        "code": -32000,
                        "message": error.to_string(),
                    },
                })
            })
        }
        Err(error) => serde_json::to_value(rpc_error(
            None,
            -32600,
            format!("Invalid JSON-RPC request: {error}"),
        ))
        .unwrap(),
    }
}

async fn dispatch_request(state: &AppState, request: JsonRpcRequest) -> JsonRpcResponse {
    let id = request.id.clone();
    let params = request.params.unwrap_or_else(|| json!({}));
    let Some(params) = params.as_object() else {
        return rpc_error(id, -32602, "Expected params object");
    };

    let result = dispatch_method(state, &request.method, params).await;

    match result {
        Ok(result) => rpc_ok(id, result),
        Err(error) => JsonRpcResponse {
            jsonrpc: "2.0".to_string(),
            id,
            result: None,
            error: Some(error),
        },
    }
}

/// Per-session lock guard returned by [`take_session`].
///
/// Holds an exclusive lock on the session until dropped (or returned via
/// [`put_session`]). The guard derefs to `EngineSession`, so existing
/// call sites that treat the result as a session reference keep working.
pub(crate) type OwnedSession = tokio::sync::OwnedMutexGuard<EngineSession>;

pub(crate) async fn take_session(
    state: &AppState,
    session_id: &str,
) -> std::result::Result<OwnedSession, JsonRpcErrorObject> {
    let handle = state
        .session_handle(session_id)
        .await
        .ok_or_else(|| not_found("Session not found"))?;
    Ok(handle.lock_owned().await)
}

pub(crate) async fn put_session(state: &AppState, session_id: &str, session: OwnedSession) {
    drop(session);
    sweep_sessions_preserving(state, Some(session_id)).await;
}

pub(crate) fn current_retry_url(session: &EngineSession) -> Option<String> {
    session
        .session_state()
        .current_url
        .filter(|url| url != "about:blank")
}

pub(crate) async fn retry_session_navigation(
    state: &AppState,
    session: &mut EngineSession,
    url: &str,
    include_observation: bool,
    nav_opts: EngineNavOptions,
) -> Option<PageObservation> {
    // `nav_opts` carries the caller's absolute settle deadline (from the
    // original navigation's `timeoutMs`, resent by the client on retry/
    // recover). With `EngineNavOptions::default()` this is byte-for-byte the
    // previous `session.navigate(...)` behavior; with a deadline set it bounds
    // the retry's settle so a blocked-then-recovered page cannot settle
    // unbounded and hang past the caller's timeout.
    let step_budget = navigation_step_budget(nav_opts.absolute_deadline, SABP_NAVIGATION_TIMEOUT);
    let observation = if include_observation {
        Some(match step_budget {
            Some(step_budget) => match timeout(
                step_budget,
                session.navigate_with_preload_scripts_with_nav_options(
                    &state.client,
                    url,
                    &[],
                    nav_opts,
                ),
            )
            .await
            {
                Ok(Ok(observation)) => observation,
                Ok(Err(_)) | Err(_) => session.observe(),
            },
            None => session.observe(),
        })
    } else {
        if let Some(step_budget) = step_budget {
            let _ = timeout(
                step_budget,
                session.navigate_without_observation_with_nav_options(&state.client, url, nav_opts),
            )
            .await;
        }
        None
    };

    if let Some(navigated) =
        follow_pending_document_navigation_with_nav_options(state, session, &state.client, nav_opts)
            .await
    {
        if include_observation {
            Some(navigated)
        } else {
            None
        }
    } else {
        observation
    }
}

fn retry_after_ms(agent_next: &Value, challenge: Option<&Value>) -> u64 {
    agent_next
        .get("retryAfterMs")
        .and_then(Value::as_u64)
        .or_else(|| {
            challenge
                .and_then(|challenge| challenge.get("retryAfterMs"))
                .and_then(Value::as_u64)
        })
        .unwrap_or_default()
}

fn retry_url_from_params_or_session(
    session: &EngineSession,
    params: &serde_json::Map<String, Value>,
) -> Option<String> {
    params
        .get("url")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| current_retry_url(session))
}

pub(crate) fn session_diagnostics_payload(session: &mut EngineSession) -> Value {
    const RUNTIME_DIAGNOSTIC_PROBE_TIMEOUT: Duration = Duration::from_millis(200);

    session.touch();
    let challenge = session.challenge_diagnostics();
    let agent_next = session.agent_next_step();
    let performance = session.performance_metrics();
    let dialogs = session
        .dialog_log_if_idle(RUNTIME_DIAGNOSTIC_PROBE_TIMEOUT)
        .into_iter()
        .map(|entry| {
            json!({
                "kind": entry.kind,
                "message": entry.message,
                "defaultValue": entry.default_value,
                "response": entry.response,
                "accepted": entry.accepted,
            })
        })
        .collect::<Vec<_>>();
    let window_opens = session
        .window_open_log_if_idle(RUNTIME_DIAGNOSTIC_PROBE_TIMEOUT)
        .into_iter()
        .map(|entry| {
            json!({
                "url": entry.url,
                "target": entry.target,
                "features": entry.features,
            })
        })
        .collect::<Vec<_>>();
    json!({
        "console": session
            .console_messages_if_idle(RUNTIME_DIAGNOSTIC_PROBE_TIMEOUT)
            .into_iter()
            .map(|(level, message)| json!({
                "level": level,
                "message": message,
            }))
            .collect::<Vec<_>>(),
        "scriptErrors": session
            .script_errors()
            .into_iter()
            .map(|error| json!({
                "url": error.url,
                "message": error.message,
            }))
            .collect::<Vec<_>>(),
        "pendingResources": session
            .pending_resource_loads_if_idle(RUNTIME_DIAGNOSTIC_PROBE_TIMEOUT),
        "performance": {
            "documents": performance.documents,
            "frames": performance.frames,
            "nodes": performance.nodes,
            "jsHeapUsedSize": performance.js_heap_used_size,
            "jsHeapTotalSize": performance.js_heap_total_size,
        },
        "challenge": challenge,
        "agentNext": agent_next,
        "dialogs": dialogs,
        "windowOpens": window_opens,
    })
}

pub(crate) fn network_log_payload(
    session: &mut EngineSession,
    params: &serde_json::Map<String, Value>,
) -> Value {
    session.touch();
    network_log_payload_from_logs(session.network_log(), session.web_socket_log(), params)
}

#[cfg(test)]
fn network_log_payload_from_log(
    log: steer_core::NetworkLog,
    params: &serde_json::Map<String, Value>,
) -> Value {
    network_log_payload_from_logs(log, steer_core::WebSocketLog::default(), params)
}

fn network_log_payload_from_logs(
    log: steer_core::NetworkLog,
    web_socket_log: steer_core::WebSocketLog,
    params: &serde_json::Map<String, Value>,
) -> Value {
    let original_total = log.entries.len();
    let include_bodies = bool_param(params, "includeBodies").unwrap_or(false);
    let summary_only = bool_param(params, "summaryOnly").unwrap_or(false);
    let errors_only = bool_param(params, "errorsOnly").unwrap_or(false);
    let api_only = bool_param(params, "apiOnly").unwrap_or(false);
    let status_min = u64_param(params, "statusMin");
    let status_max = u64_param(params, "statusMax");
    let resource_types = string_set_param(params, "resourceType")
        .or_else(|| string_set_param(params, "resourceTypes"));
    let limit = usize_param(params, "limit").map(|limit| limit.min(1_000));
    let tail = bool_param(params, "tail").unwrap_or(true);

    let filtered_entries = log
        .entries
        .into_iter()
        .filter(|entry| {
            if errors_only && entry.status < 400 && entry.error_text.is_none() {
                return false;
            }
            if api_only && !network_entry_is_api(entry) {
                return false;
            }
            if let Some(status_min) = status_min {
                if u64::from(entry.status) < status_min {
                    return false;
                }
            }
            if let Some(status_max) = status_max {
                if u64::from(entry.status) > status_max {
                    return false;
                }
            }
            if let Some(resource_types) = &resource_types {
                let kind = entry
                    .resource_type
                    .as_deref()
                    .unwrap_or("other")
                    .to_ascii_lowercase();
                if !resource_types.contains(&kind) {
                    return false;
                }
            }
            true
        })
        .collect::<Vec<_>>();
    let matched_total = filtered_entries.len();
    let summary_entries = filtered_entries
        .iter()
        .map(network_entry_summary_value)
        .collect::<Vec<_>>();

    let limited_entries = if summary_only {
        Vec::new()
    } else if let Some(limit) = limit {
        if tail && filtered_entries.len() > limit {
            filtered_entries[filtered_entries.len() - limit..].to_vec()
        } else {
            filtered_entries.into_iter().take(limit).collect()
        }
    } else {
        filtered_entries
    };

    let mut entries = limited_entries
        .into_iter()
        .map(|entry| {
            let body_bytes = network_entry_body_byte_len(&entry);
            let request_post_data_bytes = network_entry_request_post_data_byte_len(&entry);
            let mut value = serde_json::to_value(entry).unwrap_or_else(|_| json!({}));
            if !include_bodies {
                if let Some(object) = value.as_object_mut() {
                    if object.remove("body").is_some() {
                        object.insert("bodyOmitted".to_string(), json!(true));
                        if let Some(bytes) = body_bytes {
                            object.insert("bodyBytes".to_string(), json!(bytes));
                        }
                    }
                    object.remove("base64Encoded");
                    if object.remove("requestPostData").is_some() {
                        object.insert("requestPostDataOmitted".to_string(), json!(true));
                        if let Some(bytes) = request_post_data_bytes {
                            object.insert("requestPostDataBytes".to_string(), json!(bytes));
                        }
                    }
                }
            }
            value
        })
        .collect::<Vec<_>>();
    if summary_only {
        entries.clear();
    }

    json!({
        "network": {
            "entries": entries,
            "summary": network_log_summary(NetworkLogSummaryInput {
                total_requests: original_total,
                matched_requests: matched_total,
                returned_requests: entries.len(),
                params,
                include_bodies,
                summary_only,
                limit,
                entries: &summary_entries,
            }),
            "webSockets": web_socket_log_payload(web_socket_log, params),
        }
    })
}

fn web_socket_log_payload(
    log: steer_core::WebSocketLog,
    params: &serde_json::Map<String, Value>,
) -> Value {
    let include_web_sockets = bool_param(params, "includeWebSockets").unwrap_or(false);
    let include_payloads = bool_param(params, "includeWebSocketPayloads").unwrap_or(false);
    let summary_only = bool_param(params, "summaryOnly").unwrap_or(false);
    let limit = include_web_sockets
        .then(|| {
            usize_param(params, "webSocketLimit")
                .or_else(|| usize_param(params, "limit"))
                .map(|limit| limit.min(1_000))
        })
        .flatten();
    let tail = bool_param(params, "webSocketTail")
        .or_else(|| bool_param(params, "tail"))
        .unwrap_or(true);

    let summary = web_socket_log_summary(&log);
    let total_events = log.entries.len();
    let mut entries = if include_web_sockets && !summary_only {
        if let Some(limit) = limit {
            if tail && log.entries.len() > limit {
                log.entries[log.entries.len() - limit..].to_vec()
            } else {
                log.entries.into_iter().take(limit).collect()
            }
        } else {
            log.entries
        }
    } else {
        Vec::new()
    }
    .into_iter()
    .map(|entry| {
        let payload_bytes = entry.data.as_ref().map(String::len);
        let mut value = serde_json::to_value(entry).unwrap_or_else(|_| json!({}));
        if !include_payloads {
            if let Some(object) = value.as_object_mut() {
                if object.remove("data").is_some() {
                    object.insert("payloadOmitted".to_string(), json!(true));
                    if let Some(bytes) = payload_bytes {
                        object.insert("payloadBytes".to_string(), json!(bytes));
                    }
                }
            }
        }
        value
    })
    .collect::<Vec<_>>();
    if summary_only {
        entries.clear();
    }
    let payloads_included = include_web_sockets && include_payloads && !summary_only;
    let truncated =
        include_web_sockets && (limit.is_some_and(|limit| total_events > limit) || summary_only);

    json!({
        "entries": entries,
        "summary": {
            "totalEvents": total_events,
            "returnedEvents": entries.len(),
            "payloadsIncluded": payloads_included,
            "truncated": truncated,
            "byEventType": summary.by_event_type,
            "byUrl": summary.by_url,
            "byProtocol": summary.by_protocol,
            "connections": summary.connections,
            "framesSent": summary.frames_sent,
            "framesReceived": summary.frames_received,
            "closed": summary.closed,
            "errors": summary.errors,
            "payloadEventCount": summary.payload_event_count,
            "totalPayloadBytes": summary.total_payload_bytes,
        },
    })
}

struct WebSocketLogSummary {
    by_event_type: BTreeMap<String, usize>,
    by_url: BTreeMap<String, usize>,
    by_protocol: BTreeMap<String, usize>,
    connections: usize,
    frames_sent: usize,
    frames_received: usize,
    closed: usize,
    errors: usize,
    payload_event_count: usize,
    total_payload_bytes: usize,
}

fn web_socket_log_summary(log: &steer_core::WebSocketLog) -> WebSocketLogSummary {
    let mut summary = WebSocketLogSummary {
        by_event_type: BTreeMap::new(),
        by_url: BTreeMap::new(),
        by_protocol: BTreeMap::new(),
        connections: 0,
        frames_sent: 0,
        frames_received: 0,
        closed: 0,
        errors: 0,
        payload_event_count: 0,
        total_payload_bytes: 0,
    };

    for entry in &log.entries {
        *summary
            .by_event_type
            .entry(entry.event_type.clone())
            .or_default() += 1;
        *summary.by_url.entry(entry.url.clone()).or_default() += 1;
        if let Some(protocol) = entry.protocol.as_deref().filter(|value| !value.is_empty()) {
            *summary.by_protocol.entry(protocol.to_string()).or_default() += 1;
        }
        match entry.event_type.as_str() {
            "created" => summary.connections += 1,
            "frameSent" => summary.frames_sent += 1,
            "frameReceived" => summary.frames_received += 1,
            "closed" => summary.closed += 1,
            "error" => summary.errors += 1,
            _ => {}
        }
        if let Some(data) = &entry.data {
            summary.payload_event_count += 1;
            summary.total_payload_bytes += data.len();
        }
    }

    summary
}

fn network_entry_body_byte_len(entry: &steer_core::NetworkEntry) -> Option<usize> {
    let body = entry.body.as_ref()?;
    if entry.base64_encoded {
        BASE64_STANDARD.decode(body).map(|bytes| bytes.len()).ok()
    } else {
        Some(body.len())
    }
}

fn network_entry_request_post_data_byte_len(entry: &steer_core::NetworkEntry) -> Option<usize> {
    entry
        .request_post_data_bytes
        .as_ref()
        .map(|bytes| bytes.len())
        .or_else(|| entry.request_post_data.as_ref().map(String::len))
}

fn network_entry_summary_value(entry: &steer_core::NetworkEntry) -> Value {
    json!({
        "url": entry.url,
        "status": entry.status,
        "resourceType": entry.resource_type.as_deref().unwrap_or("other"),
        "errorText": entry.error_text,
        "bodyBytes": network_entry_body_byte_len(entry),
        "requestPostDataBytes": network_entry_request_post_data_byte_len(entry),
    })
}

struct NetworkLogSummaryInput<'a> {
    total_requests: usize,
    matched_requests: usize,
    returned_requests: usize,
    params: &'a serde_json::Map<String, Value>,
    include_bodies: bool,
    summary_only: bool,
    limit: Option<usize>,
    entries: &'a [Value],
}

fn network_log_summary(input: NetworkLogSummaryInput<'_>) -> Value {
    let mut by_resource_type: BTreeMap<String, usize> = BTreeMap::new();
    let mut by_status_class: BTreeMap<String, usize> = BTreeMap::new();
    let mut by_domain: BTreeMap<String, usize> = BTreeMap::new();
    let mut error_count = 0usize;
    let mut api_count = 0usize;
    let mut body_count = 0usize;
    let mut total_body_bytes = 0u64;
    let mut request_post_data_count = 0usize;
    let mut total_request_post_data_bytes = 0u64;
    let mut document_status = Value::Null;
    let mut latest_url = Value::Null;

    for entry in input.entries {
        let resource_type = entry
            .get("resourceType")
            .and_then(Value::as_str)
            .unwrap_or("other")
            .to_ascii_lowercase();
        *by_resource_type.entry(resource_type.clone()).or_default() += 1;
        if matches!(resource_type.as_str(), "fetch" | "xhr" | "websocket") {
            api_count += 1;
        }
        if let Some(bytes) = entry.get("bodyBytes").and_then(Value::as_u64) {
            body_count += 1;
            total_body_bytes += bytes;
        }
        if let Some(bytes) = entry.get("requestPostDataBytes").and_then(Value::as_u64) {
            request_post_data_count += 1;
            total_request_post_data_bytes += bytes;
        }
        if let Some(url) = entry.get("url").and_then(Value::as_str) {
            *by_domain.entry(domain_from_url(url)).or_default() += 1;
            latest_url = json!(url);
        }
        if let Some(status) = entry.get("status").and_then(Value::as_u64) {
            let class = format!("{}xx", status / 100);
            *by_status_class.entry(class).or_default() += 1;
            if status >= 400 {
                error_count += 1;
            }
            if resource_type == "document" {
                document_status = json!(status);
            }
        } else if entry.get("errorText").is_some() {
            error_count += 1;
        }
    }

    json!({
        "totalRequests": input.total_requests,
        "matchedRequests": input.matched_requests,
        "returnedRequests": input.returned_requests,
        "totalApiCalls": api_count,
        "errorCount": error_count,
        "bodyCount": body_count,
        "totalBodyBytes": total_body_bytes,
        "requestPostDataCount": request_post_data_count,
        "totalRequestPostDataBytes": total_request_post_data_bytes,
        "byResourceType": by_resource_type,
        "byStatusClass": by_status_class,
        "byDomain": by_domain,
        "documentStatus": document_status,
        "latestUrl": latest_url,
        "bodiesIncluded": input.include_bodies,
        "summaryOnly": input.summary_only,
        "truncated": input.limit.is_some_and(|limit| input.matched_requests > limit) || input.summary_only,
        "filters": {
            "resourceType": input.params.get("resourceType").or_else(|| input.params.get("resourceTypes")).cloned().unwrap_or(Value::Null),
            "statusMin": input.params.get("statusMin").cloned().unwrap_or(Value::Null),
            "statusMax": input.params.get("statusMax").cloned().unwrap_or(Value::Null),
            "errorsOnly": bool_param(input.params, "errorsOnly").unwrap_or(false),
            "apiOnly": bool_param(input.params, "apiOnly").unwrap_or(false),
        }
    })
}

fn network_entry_is_api(entry: &steer_core::NetworkEntry) -> bool {
    if entry
        .resource_type
        .as_deref()
        .map(|kind| {
            matches!(
                kind.to_ascii_lowercase().as_str(),
                "fetch" | "xhr" | "websocket"
            )
        })
        .unwrap_or(false)
    {
        return true;
    }

    entry.response_headers.iter().any(|(name, values)| {
        name.eq_ignore_ascii_case("content-type")
            && values.iter().any(|value| {
                let value = value.to_ascii_lowercase();
                value.contains("application/json")
                    || value.contains("text/event-stream")
                    || value.contains("application/graphql")
            })
    })
}

fn domain_from_url(url: &str) -> String {
    let without_scheme = url.split_once("://").map(|(_, rest)| rest).unwrap_or(url);
    without_scheme
        .split('/')
        .next()
        .unwrap_or("")
        .rsplit('@')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn bool_param(params: &serde_json::Map<String, Value>, key: &str) -> Option<bool> {
    match params.get(key)? {
        Value::Bool(value) => Some(*value),
        Value::String(value) => match value.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" | "on" => Some(true),
            "false" | "0" | "no" | "off" => Some(false),
            _ => None,
        },
        Value::Number(value) => Some(value.as_u64().unwrap_or_default() != 0),
        _ => None,
    }
}

fn u64_param(params: &serde_json::Map<String, Value>, key: &str) -> Option<u64> {
    match params.get(key)? {
        Value::Number(value) => value.as_u64(),
        Value::String(value) => value.parse().ok(),
        _ => None,
    }
}

fn usize_param(params: &serde_json::Map<String, Value>, key: &str) -> Option<usize> {
    u64_param(params, key).and_then(|value| usize::try_from(value).ok())
}

fn string_set_param(params: &serde_json::Map<String, Value>, key: &str) -> Option<HashSet<String>> {
    let values = match params.get(key)? {
        Value::String(value) => value
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| value.to_ascii_lowercase())
            .collect::<HashSet<_>>(),
        Value::Array(values) => values
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| value.to_ascii_lowercase())
            .collect::<HashSet<_>>(),
        _ => HashSet::new(),
    };
    (!values.is_empty()).then_some(values)
}

fn string_map_param(
    params: &serde_json::Map<String, Value>,
    key: &str,
) -> Option<BTreeMap<String, String>> {
    let values = params
        .get(key)?
        .as_object()?
        .iter()
        .filter_map(|(name, value)| {
            value
                .as_str()
                .map(|value| (name.clone(), value.to_string()))
        })
        .collect::<BTreeMap<_, _>>();
    Some(values)
}

fn sorted_string_set(values: Option<&HashSet<String>>) -> Value {
    let Some(values) = values else {
        return Value::Null;
    };
    let mut values = values.iter().cloned().collect::<Vec<_>>();
    values.sort();
    json!(values)
}

pub(crate) fn challenge_handoff_payload(
    session: &mut EngineSession,
    include_visual: Option<bool>,
    full_page: bool,
    clip: Option<&Value>,
) -> Value {
    session.touch();
    let session_state = session.session_state();
    let challenge = session.challenge_diagnostics();
    let agent_next = session.agent_next_step();
    let action = agent_next
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("continue")
        .to_string();
    let requires_human = challenge
        .as_ref()
        .and_then(|challenge| challenge.get("requiresHuman"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let solver = build_solver_payload(&session_state, challenge.as_ref(), requires_human);
    let visual_recommended = challenge
        .as_ref()
        .and_then(|challenge| challenge.get("visualRecommended"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let handoff_required = action == "human-handoff" || requires_human;
    let include_visual = include_visual.unwrap_or(handoff_required && visual_recommended);
    let visual = include_visual.then(|| render_session_visual(session, full_page, clip));
    let challenge_url = challenge
        .as_ref()
        .and_then(|challenge| challenge.get("url"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .or(session_state.current_url.clone());
    let challenge_status = challenge
        .as_ref()
        .and_then(|challenge| challenge.get("status"))
        .cloned()
        .unwrap_or(Value::Null);
    let reason = challenge
        .as_ref()
        .and_then(|challenge| challenge.get("reason"))
        .cloned()
        .or_else(|| agent_next.get("reason").cloned())
        .unwrap_or_else(|| json!("page-content-available"));
    // Surface `challenge.vendor` directly in the handoff envelope so
    // callers don't need to dig into the nested `challenge` object
    // to route to the right captcha solver (per-vendor pricing,
    // per-vendor SLA, per-vendor fallback). Defaults to `unknown`
    // when the challenge type couldn't be classified — matches the
    // shape `build_solver_payload` already expects.
    let challenge_vendor = challenge
        .as_ref()
        .and_then(|challenge| challenge.get("vendor"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| "unknown".to_string());
    let kind = if handoff_required {
        "human"
    } else if action == "backoff-retry" {
        "retry-first"
    } else {
        "none"
    };
    let resume_hint = if handoff_required {
        "after-human-review-call-page-observe-or-page-retry"
    } else if action == "backoff-retry" {
        "wait-retry-after-then-call-page-recover"
    } else {
        "continue-agent-loop"
    };
    let retry_after_ms = agent_next
        .get("retryAfterMs")
        .cloned()
        .or_else(|| {
            challenge
                .as_ref()
                .and_then(|challenge| challenge.get("retryAfterMs"))
                .cloned()
        })
        .unwrap_or(Value::Null);
    let retry_at = retry_after_ms
        .as_u64()
        .map(|retry_after_ms| json!(now_millis().saturating_add(retry_after_ms as i64)))
        .unwrap_or(Value::Null);
    let resume_method = if handoff_required {
        "page.observe-or-page.retry"
    } else if action == "backoff-retry" {
        "page.recover"
    } else {
        "agent-loop"
    };

    let mut payload = json!({
        "agentNext": agent_next,
        "challenge": challenge,
        "handoff": {
            "required": handoff_required,
            "kind": kind,
            "sessionId": session_state.session_id,
            "url": challenge_url,
            "vendor": challenge_vendor,
            "status": challenge_status,
            "reason": reason,
            "action": action,
            "visualIncluded": visual.is_some(),
            "resumeHint": resume_hint,
            "resumeMethod": resume_method,
            "retryAfterMs": retry_after_ms,
            "retryAt": retry_at,
            "solver": solver,
        },
    });
    if let Some(visual) = visual {
        payload["visual"] = json!(visual);
    }
    payload
}

/// Build the `handoff.solver` payload that surfaces what the
/// configured [`CaptchaProvider`](steer_core::captcha::CaptchaProvider)
/// returned for this session's current challenge.
///
/// Returning `null` here keeps the payload backwards-compatible with
/// callers that don't yet know about solver tokens (the default
/// [`ManualProvider`](steer_core::captcha::ManualProvider) always
/// returns `HumanRequired`, so unconfigured deployments see exactly
/// the historical shape). When an embed registers a real provider
/// the field is populated with the solver's identifier and either
/// `{ status: "solved", token, tokenKind, cookies }`, `{ status:
/// "unsupported", reason }`, `{ status: "failed", reason }`, or
/// `{ status: "human-required" }`.
fn build_solver_payload(
    session_state: &steer_engine::SessionSnapshot,
    challenge: Option<&Value>,
    requires_human: bool,
) -> Value {
    use steer_core::captcha::{provider as captcha_provider, CaptchaRequest, CaptchaSolution};

    if !requires_human {
        return Value::Null;
    }
    let provider = captcha_provider();
    let request = CaptchaRequest {
        session_id: session_state.session_id.clone(),
        page_url: challenge
            .and_then(|challenge| challenge.get("url"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| session_state.current_url.clone())
            .unwrap_or_default(),
        vendor: challenge
            .and_then(|challenge| challenge.get("vendor"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| "unknown".to_string()),
        site_key: challenge
            .and_then(|challenge| challenge.get("siteKey"))
            .and_then(Value::as_str)
            .map(str::to_string),
        action: challenge
            .and_then(|challenge| challenge.get("action"))
            .and_then(Value::as_str)
            .map(str::to_string),
        user_agent: None,
        client_ip: None,
    };
    let solution = provider.solve(request);
    // Default provider returns `HumanRequired` with no detail. That's
    // confusing for agents: they can't tell whether the deployment
    // simply has no real provider configured (the common case) or
    // whether a real provider is bailing because the captcha is
    // too hard. Surfacing an explicit reason for the manual case
    // ("no automated solver is registered") closes that gap without
    // changing the wire shape — `reason` is already used by
    // `Unsupported` and `Failed`.
    let provider_id = provider.id();
    let is_manual_default = provider_id == "manual";
    let solution_payload = match &solution {
        CaptchaSolution::Solved {
            token,
            token_kind,
            cookies,
        } => json!({
            "status": "solved",
            "token": token,
            "tokenKind": token_kind,
            "cookies": cookies,
        }),
        CaptchaSolution::Unsupported { reason } => json!({
            "status": "unsupported",
            "reason": reason,
        }),
        CaptchaSolution::Failed { reason } => json!({
            "status": "failed",
            "reason": reason,
        }),
        CaptchaSolution::HumanRequired => {
            let reason = if is_manual_default {
                "no-automated-solver-registered"
            } else {
                "provider-deferred-to-human"
            };
            json!({
                "status": "human-required",
                "reason": reason,
            })
        }
    };
    json!({
        "provider": provider_id,
        "providerName": provider.display_name(),
        "result": solution_payload,
    })
}

pub(crate) fn render_session_visual(
    session: &mut EngineSession,
    full_page: bool,
    clip: Option<&Value>,
) -> VisualSnapshot {
    session.touch();
    let mut visual = session.render_page_visual(full_page);
    apply_visual_clip(&mut visual, clip);
    session.touch();
    visual
}

fn apply_visual_clip(visual: &mut VisualSnapshot, clip: Option<&Value>) {
    let Some((x, y, width, height, scale)) = visual_clip_values(clip) else {
        return;
    };
    let Some(data) = visual.png.as_deref() else {
        return;
    };
    let Some((cropped, byte_length, capture_width, capture_height)) =
        crop_png_base64(data, x, y, width, height, scale)
    else {
        return;
    };

    visual.png = Some(cropped);
    visual.png_byte_length = Some(byte_length);
    visual.capture.width = capture_width;
    visual.capture.height = capture_height;
    visual.hit_targets = clipped_hit_targets(&visual.hit_targets, x, y, width, height);
    visual.snapshot_id = format!("{}:clip", visual.snapshot_id);
}

fn visual_clip_values(clip: Option<&Value>) -> Option<(f64, f64, f64, f64, f64)> {
    let object = clip?.as_object()?;
    let x = object.get("x").and_then(Value::as_f64).unwrap_or(0.0);
    let y = object.get("y").and_then(Value::as_f64).unwrap_or(0.0);
    let width = object.get("width").and_then(Value::as_f64).unwrap_or(0.0);
    let height = object.get("height").and_then(Value::as_f64).unwrap_or(0.0);
    let scale = object.get("scale").and_then(Value::as_f64).unwrap_or(1.0);
    (width > 0.0 && height > 0.0 && scale > 0.0).then_some((x, y, width, height, scale))
}

fn crop_png_base64(
    data: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
) -> Option<(String, usize, u32, u32)> {
    let bytes = BASE64_STANDARD.decode(data).ok()?;
    let decoder = Decoder::new(Cursor::new(bytes));
    let mut reader = decoder.read_info().ok()?;
    let mut buffer = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buffer).ok()?;
    if info.color_type != ColorType::Rgba || info.bit_depth != BitDepth::Eight {
        return None;
    }

    let source_width = info.width;
    let source_height = info.height;
    let start_x = ((x * scale).floor().max(0.0) as u32).min(source_width);
    let start_y = ((y * scale).floor().max(0.0) as u32).min(source_height);
    let crop_width = ((width * scale).round().max(1.0) as u32).min(source_width - start_x);
    let crop_height = ((height * scale).round().max(1.0) as u32).min(source_height - start_y);
    if crop_width == 0 || crop_height == 0 {
        return None;
    }

    let source = &buffer[..info.buffer_size()];
    let mut cropped = vec![0; (crop_width * crop_height * 4) as usize];
    for row in 0..crop_height {
        let source_offset = (((start_y + row) * source_width + start_x) * 4) as usize;
        let target_offset = (row * crop_width * 4) as usize;
        let byte_len = (crop_width * 4) as usize;
        cropped[target_offset..target_offset + byte_len]
            .copy_from_slice(&source[source_offset..source_offset + byte_len]);
    }

    let mut encoded = Vec::new();
    {
        let mut encoder = Encoder::new(&mut encoded, crop_width, crop_height);
        encoder.set_color(ColorType::Rgba);
        encoder.set_depth(BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(&cropped).ok()?;
    }
    let encoded_len = encoded.len();
    Some((
        BASE64_STANDARD.encode(encoded),
        encoded_len,
        crop_width,
        crop_height,
    ))
}

fn clipped_hit_targets(
    hit_targets: &[steer_core::HitTarget],
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Vec<steer_core::HitTarget> {
    let clip_left = x.floor().max(0.0) as i32;
    let clip_top = y.floor().max(0.0) as i32;
    let clip_right = (x + width).ceil().max(0.0) as i32;
    let clip_bottom = (y + height).ceil().max(0.0) as i32;

    hit_targets
        .iter()
        .filter_map(|target| {
            let rect_right = target.rect.x.saturating_add(target.rect.width);
            let rect_bottom = target.rect.y.saturating_add(target.rect.height);
            let left = target.rect.x.max(clip_left);
            let top = target.rect.y.max(clip_top);
            let right = rect_right.min(clip_right);
            let bottom = rect_bottom.min(clip_bottom);
            if right <= left || bottom <= top {
                return None;
            }

            let mut clipped = target.clone();
            clipped.rect.x = left - clip_left;
            clipped.rect.y = top - clip_top;
            clipped.rect.width = right - left;
            clipped.rect.height = bottom - top;
            Some(clipped)
        })
        .collect()
}

/// Env toggle for origin cookie priming. Default ON; set
/// `STEER_DISABLE_ORIGIN_PRIMING=1` (or `STEER_ORIGIN_PRIMING=0/false/no/off`)
/// to disable.
fn origin_priming_enabled() -> bool {
    if let Ok(v) = std::env::var("STEER_DISABLE_ORIGIN_PRIMING") {
        if matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        ) {
            return false;
        }
    }
    if let Ok(v) = std::env::var("STEER_ORIGIN_PRIMING") {
        if matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "0" | "false" | "no" | "off"
        ) {
            return false;
        }
    }
    true
}

/// A "deep" target is anything other than the bare origin root — a
/// non-empty path or a query string. Only deep targets are worth
/// priming: the root is what priming would fetch anyway.
fn is_deep_target(target: &url::Url) -> bool {
    !target.path().trim_matches('/').is_empty() || target.query().is_some()
}

/// The origin root (`scheme://host[:port]/`) for a target URL.
fn origin_root_url(target: &url::Url) -> Option<url::Url> {
    let mut root = target.clone();
    root.set_query(None);
    root.set_fragment(None);
    root.set_path("/");
    Some(root)
}

/// Whether the freshly-navigated document reads as a bot block that a
/// returning visitor (one holding the origin's cookies) would not have
/// hit. Keyed on an explicit challenge classification or a hard WAF
/// status on the document fetch.
fn navigation_looks_blocked(session: &EngineSession) -> bool {
    if session.challenge_diagnostics().is_some() {
        return true;
    }
    session
        .last_document_status()
        .is_some_and(|status| matches!(status, 401 | 403 | 429 | 503))
}

/// Navigate `url` with reactive origin cookie priming.
///
/// A real browser rarely lands on a deep URL (search results, a product
/// page) as its first-ever request to an origin — it already holds
/// cookies the site set on an earlier homepage visit. A cold agent
/// request that jumps straight to a deep path arrives with an empty
/// cookie jar, and some WAFs (AWS WAF's `aws-waf-token`, etc.) answer a
/// cookieless deep hit with an interstitial / 503 while serving the same
/// URL fine to a returning visitor.
///
/// We stay lazy: navigate the target first (so the overwhelming majority
/// of sites, which don't gate on this, pay ZERO extra latency), and only
/// when that first hit reads as a block on a cold deep target do we fetch
/// the origin root to collect its cookies on the shared per-session jar,
/// then retry the target once. Best-effort and bounded — a failed or slow
/// prime never blocks the caller.
/// Resolve the per-request navigation budget + absolute engine deadline from a
/// SABP request's optional `timeoutMs`. Absent → historical
/// `SABP_NAVIGATION_TIMEOUT` budget and `None` (no engine-side ceiling, so
/// legacy callers are completely unaffected). Present → budget clamped to
/// `SABP_NAVIGATION_TIMEOUT`, paired with an absolute `Instant` ceiling the
/// engine's agent-settle phase must not overrun. This is what stops a page that
/// never goes network-quiet (e.g. an eBay SERP) from burning the full settle
/// budget and — across seed-fallback + recover — hanging past the caller's
/// timeout.
fn sabp_navigation_budget(params: &serde_json::Map<String, Value>) -> (Duration, Option<Instant>) {
    match u64_param(params, "timeoutMs") {
        Some(timeout_ms) => {
            let budget = Duration::from_millis(timeout_ms.max(1)).min(SABP_NAVIGATION_TIMEOUT);
            (budget, Some(Instant::now() + budget))
        }
        None => (SABP_NAVIGATION_TIMEOUT, None),
    }
}

fn navigation_step_budget(
    absolute_deadline: Option<Instant>,
    fallback: Duration,
) -> Option<Duration> {
    navigation_step_budget_at(absolute_deadline, fallback, Instant::now())
}

fn navigation_step_budget_at(
    absolute_deadline: Option<Instant>,
    fallback: Duration,
    now: Instant,
) -> Option<Duration> {
    match absolute_deadline {
        Some(deadline) => deadline
            .checked_duration_since(now)
            .filter(|left| !left.is_zero()),
        None => Some(fallback),
    }
}

fn recovery_backoff_budget_at(
    absolute_deadline: Option<Instant>,
    requested: Duration,
    now: Instant,
) -> Option<(Duration, bool)> {
    match absolute_deadline {
        Some(deadline) => {
            let remaining = deadline
                .checked_duration_since(now)
                .filter(|left| !left.is_zero())?;
            Some((requested.min(remaining), requested >= remaining))
        }
        None => Some((requested, false)),
    }
}

pub(crate) async fn navigate_with_origin_priming_with_nav_options(
    _state: &AppState,
    session: &mut EngineSession,
    url: &str,
    budget: Duration,
    client: &SteerHttpClient,
    options: EngineNavOptions,
) -> steer_core::PageObservation {
    let first = match navigation_step_budget(options.absolute_deadline, budget) {
        Some(step_budget) => match timeout(
            step_budget,
            session.navigate_with_preload_scripts_with_nav_options(client, url, &[], options),
        )
        .await
        {
            Ok(Ok(observation)) => observation,
            Ok(Err(_)) | Err(_) => {
                if options.include_observation_markdown {
                    session.observe()
                } else {
                    session.observe_without_markdown()
                }
            }
        },
        None => {
            if options.include_observation_markdown {
                session.observe()
            } else {
                session.observe_without_markdown()
            }
        }
    };

    if !origin_priming_enabled() {
        return first;
    }
    let Ok(target) = url::Url::parse(url) else {
        return first;
    };
    if !matches!(target.scheme(), "http" | "https") || !is_deep_target(&target) {
        return first;
    }
    if !navigation_looks_blocked(session) {
        return first;
    }
    let Some(root) = origin_root_url(&target) else {
        return first;
    };

    // Prime the origin root to collect cookies, bounded so it never eats
    // the whole navigation budget.
    let Some(prime_budget) = navigation_step_budget(options.absolute_deadline, budget) else {
        return first;
    };
    let prime_budget = prime_budget.min(Duration::from_secs(8));
    let _ = timeout(
        prime_budget,
        session.navigate_without_observation_with_nav_options(client, root.as_str(), options),
    )
    .await;

    // Retry the real target once, now that the jar is warm.
    let Some(retry_budget) = navigation_step_budget(options.absolute_deadline, budget) else {
        return first;
    };
    let retried = match timeout(
        retry_budget,
        session.navigate_with_preload_scripts_with_nav_options(client, url, &[], options),
    )
    .await
    {
        Ok(Ok(observation)) => observation,
        Ok(Err(_)) | Err(_) => {
            if options.include_observation_markdown {
                session.observe()
            } else {
                session.observe_without_markdown()
            }
        }
    };
    // Prefer the retry when it actually cleared; otherwise keep it anyway
    // (it's the freshest view and no worse than the first block).
    retried
}

pub(crate) async fn follow_pending_document_navigation(
    _state: &AppState,
    session: &mut EngineSession,
    client: &SteerHttpClient,
) -> Option<steer_core::PageObservation> {
    follow_pending_document_navigation_with_nav_options(
        _state,
        session,
        client,
        EngineNavOptions::default(),
    )
    .await
}

pub(crate) async fn follow_pending_document_navigation_with_nav_options(
    _state: &AppState,
    session: &mut EngineSession,
    client: &SteerHttpClient,
    options: EngineNavOptions,
) -> Option<steer_core::PageObservation> {
    // Follow redirect chains. A single click can produce multiple
    // navigations: the page may queue a `recordDocumentNavigation` to
    // a tracker URL, the tracker page's `<body onload>` then issues a
    // `window.location.replace` to the real destination, and so on.
    // Real browsers process these as a chain of navigations transparent
    // to the caller. We do the same here, capped at 8 hops to bound
    // pathological loops (HTTP-spec UAs cap at 20; 8 is more than
    // enough for any legitimate analytics + redirect + final URL chain).
    let mut last_observation = None;
    for _ in 0..8 {
        let Some(step_budget) =
            navigation_step_budget(options.absolute_deadline, SABP_NAVIGATION_TIMEOUT)
        else {
            break;
        };
        let Some(request) = session.drain_pending_document_navigation() else {
            break;
        };
        let result = timeout(
            step_budget,
            session.process_document_navigation_with_nav_options(client, request, options),
        )
        .await
        .ok()?
        .ok()?;
        last_observation = Some(result);
    }
    // A click whose handler ran history.back()/forward()/go() leaves a
    // pending traversal instead of a URL navigation. Follow it through the
    // same way so the agent observes the re-loaded prior document. Only when
    // no URL navigation already fired this turn (a top-level URL navigation
    // supersedes a traversal, mirroring a real browser cancelling the
    // in-flight back/forward when a fresh load starts).
    if last_observation.is_none() {
        if let Some(step_budget) =
            navigation_step_budget(options.absolute_deadline, SABP_NAVIGATION_TIMEOUT)
        {
            if let Some(delta) = session.drain_pending_history_traversal() {
                if let Ok(Ok(observation)) = timeout(
                    step_budget,
                    session.process_history_traversal_with_nav_options(client, delta, options),
                )
                .await
                {
                    last_observation = Some(observation);
                }
            }
        }
    }
    last_observation
}

pub(crate) async fn process_pending_scripts_payload(
    state: &AppState,
    session: &mut EngineSession,
    include_observation: bool,
) -> Value {
    let drained = session.process_pending_async_scripts().await;
    let mut observation = None;
    if let Some(request) = session.drain_pending_document_navigation() {
        observation = if let Ok(navigated) = session
            .process_document_navigation(&state.client, request)
            .await
        {
            include_observation.then_some(navigated)
        } else {
            include_observation.then(|| session.observe())
        };
    } else if include_observation {
        observation = Some(session.observe());
    }

    let session_state = session.session_state();
    let mut payload = json!({
        "drained": drained,
        "state": session_state,
    });
    if let Some(observation) = observation {
        payload["observation"] = json!(observation);
    }
    payload
}

/// True when an evaluate result is the engine's recoverable-failure error
/// envelope — a V8 wedge / channel timeout / closed worker channel. These all
/// mean "the isolate couldn't service the eval"; the engine has abandoned the
/// runtime, so retrying once lands on a fresh isolate.
fn is_recoverable_eval_error(value: &Value) -> bool {
    value
        .get("error")
        .and_then(Value::as_str)
        .map(|msg| {
            msg.contains("V8 wedged after terminate cascade and drain")
                || msg.contains("timed out waiting on channel")
                || msg.contains("closed channel")
                || msg.contains("sending on a closed")
        })
        .unwrap_or(false)
}

pub(crate) async fn runtime_evaluate_payload(
    state: &AppState,
    session: &mut EngineSession,
    expression: &str,
    include_observation: bool,
    timeout_ms: Option<u64>,
) -> Value {
    runtime_evaluate_payload_with_client(
        session,
        expression,
        include_observation,
        timeout_ms,
        &state.client,
    )
    .await
}

async fn runtime_evaluate_payload_with_client(
    session: &mut EngineSession,
    expression: &str,
    include_observation: bool,
    timeout_ms: Option<u64>,
    client: &SteerHttpClient,
) -> Value {
    let trace = std::env::var_os("STEER_NATIVE_TRACE_EVAL").is_some();
    let t_total = Instant::now();
    let wrapped = wrap_user_expression(expression);
    let t_eval = Instant::now();
    let mut value = match timeout_ms {
        Some(timeout_ms) => session.evaluate_awaited_with_timeout_ms(&wrapped, timeout_ms),
        None => session.evaluate_awaited(&wrapped),
    };
    // Wedge recovery (parity with the CDP evaluate path). When an evaluate
    // trips the V8 wedge detector on a JS-heavy page, the engine has already
    // abandoned + reaped the runtime, so a single retry lands on a fresh,
    // quiescent isolate (the DOM is carried forward and page scripts are not
    // re-run, so there's no churn to re-wedge). Without this the SABP/REST
    // evaluate surface returned the raw "V8 wedged" error while only CDP
    // recovered — the reason a trivial `1+1` kept failing after one wedge.
    if is_recoverable_eval_error(&value) {
        value = match timeout_ms {
            Some(timeout_ms) => session.evaluate_awaited_with_timeout_ms(&wrapped, timeout_ms),
            None => session.evaluate_awaited(&wrapped),
        };
    }
    if trace {
        eprintln!(
            "[server] runtime_evaluate eval-ms={}",
            t_eval.elapsed().as_millis()
        );
    }
    if let Some(request) = session.drain_pending_document_navigation() {
        let t_doc_nav = Instant::now();
        let _ = timeout(
            SABP_NAVIGATION_TIMEOUT,
            session.process_document_navigation(client, request),
        )
        .await;
        if trace {
            eprintln!(
                "[server] runtime_evaluate process_document_navigation-ms={}",
                t_doc_nav.elapsed().as_millis()
            );
        }
    } else if let Some(delta) = session.drain_pending_history_traversal() {
        // `history.back()`/`forward()`/`go()` evaluated directly (or via a
        // bookmarklet/agent expression) that crossed a document boundary.
        let t_hist = Instant::now();
        let _ = timeout(
            SABP_NAVIGATION_TIMEOUT,
            session.process_history_traversal(client, delta),
        )
        .await;
        if trace {
            eprintln!(
                "[server] runtime_evaluate process_history_traversal-ms={}",
                t_hist.elapsed().as_millis()
            );
        }
    }

    let t_state = Instant::now();
    let session_state = session.session_state();
    if trace {
        eprintln!(
            "[server] runtime_evaluate session_state-ms={}",
            t_state.elapsed().as_millis()
        );
    }
    let mut payload = json!({
        "value": value,
        "state": session_state,
    });
    if include_observation {
        let t_obs = Instant::now();
        payload["observation"] = json!(session.observe());
        if trace {
            eprintln!(
                "[server] runtime_evaluate observe-ms={}",
                t_obs.elapsed().as_millis()
            );
        }
    }
    if trace {
        eprintln!(
            "[server] runtime_evaluate total-ms={}",
            t_total.elapsed().as_millis()
        );
    }
    payload
}

pub(crate) async fn page_wait_for_payload(
    state: &AppState,
    session: &mut EngineSession,
    params: &serde_json::Map<String, Value>,
) -> Value {
    let include_observation = params
        .get("includeObservation")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let process_pending = params
        .get("processPending")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let timeout_duration = wait_duration(params, "timeoutMs", MAX_WAIT_TIMEOUT)
        .or_else(|| wait_duration(params, "timeout", MAX_WAIT_TIMEOUT))
        .unwrap_or(DEFAULT_WAIT_TIMEOUT);
    let poll_duration = wait_duration(params, "pollMs", MAX_WAIT_POLL)
        .unwrap_or(DEFAULT_WAIT_POLL)
        .clamp(MIN_WAIT_POLL, MAX_WAIT_POLL);

    let started = Instant::now();
    let deadline = started + timeout_duration;
    let mut attempts = 0usize;
    let mut drained_total = 0usize;

    let (ready, condition) = loop {
        attempts += 1;
        if process_pending {
            let drain_budget = deadline.saturating_duration_since(Instant::now());
            drained_total += session
                .process_pending_async_scripts_for(drain_budget)
                .await;
        }
        if let Some(navigated) =
            follow_pending_document_navigation(state, session, &state.client).await
        {
            if include_observation {
                let session_state = session.session_state();
                return json!({
                    "ready": true,
                    "timedOut": false,
                    "attempts": attempts,
                    "elapsedMs": started.elapsed().as_millis() as u64,
                    "drained": drained_total,
                    "condition": { "kind": "navigation" },
                    "state": session_state,
                    "observation": navigated,
                });
            }
        }

        let result = wait_condition_result(session, params);
        let ready = result.0;
        let condition = result.1;
        if ready || Instant::now() >= deadline {
            break (ready, condition);
        }

        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break (ready, condition);
        }
        sleep(poll_duration.min(remaining)).await;
    };

    let mut payload = json!({
        "ready": ready,
        "timedOut": !ready,
        "attempts": attempts,
        "elapsedMs": started.elapsed().as_millis() as u64,
        "drained": drained_total,
        "condition": condition,
        "state": session.session_state(),
    });
    if include_observation {
        payload["observation"] = json!(session.observe());
    }
    payload
}

pub(crate) async fn page_recover_payload(
    state: &AppState,
    session: &mut EngineSession,
    params: &serde_json::Map<String, Value>,
) -> Value {
    let include_observation = params
        .get("includeObservation")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let max_retries = params
        .get("maxRetries")
        .and_then(Value::as_u64)
        .map(|value| value.min(MAX_RECOVER_MAX_RETRIES as u64) as usize)
        .unwrap_or(DEFAULT_RECOVER_MAX_RETRIES);
    let max_backoff = wait_duration(params, "maxBackoffMs", MAX_RECOVER_MAX_BACKOFF)
        .unwrap_or(DEFAULT_RECOVER_MAX_BACKOFF);
    let started = Instant::now();
    let recovery_deadline = sabp_navigation_budget(params).1;
    let mut attempts = Vec::new();
    let mut retries = 0usize;
    let mut last_observation = None;

    let stop_reason = loop {
        let challenge = session.challenge_diagnostics();
        let agent_next = session.agent_next_step();
        let session_state = session.session_state();
        let action = agent_next
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("continue");
        let retryable = agent_next
            .get("retryable")
            .and_then(Value::as_bool)
            .unwrap_or(action == "backoff-retry");
        let retry_after_ms = retry_after_ms(&agent_next, challenge.as_ref());
        attempts.push(json!({
            "index": attempts.len(),
            "retry": retries,
            "url": session_state.current_url,
            "action": action,
            "challengeType": agent_next.get("challengeType").cloned().unwrap_or(Value::Null),
            "retryable": retryable,
            "retryAfterMs": retry_after_ms,
        }));

        if action == "continue" {
            break "content-ready";
        }
        if action == "human-handoff" {
            break "human-handoff";
        }
        if action != "backoff-retry" || !retryable {
            break "not-retryable";
        }
        if retries >= max_retries {
            break "max-retries";
        }

        let Some(url) = retry_url_from_params_or_session(session, params) else {
            break "missing-retry-url";
        };
        let sleep_ms = retry_after_ms.min(max_backoff.as_millis() as u64);
        let Some((backoff, exhausts_deadline)) = recovery_backoff_budget_at(
            recovery_deadline,
            Duration::from_millis(sleep_ms),
            Instant::now(),
        ) else {
            break "timeout";
        };
        if !backoff.is_zero() {
            sleep(backoff).await;
        }
        if exhausts_deadline || recovery_deadline.is_some_and(|deadline| Instant::now() >= deadline)
        {
            break "timeout";
        }
        retries += 1;
        let retry_nav_opts = EngineNavOptions {
            absolute_deadline: recovery_deadline,
            ..EngineNavOptions::default()
        };
        last_observation =
            retry_session_navigation(state, session, &url, include_observation, retry_nav_opts)
                .await;
    };

    let agent_next = session.agent_next_step();
    let challenge = session.challenge_diagnostics();
    let recovered = agent_next
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("continue")
        == "continue";
    let mut payload = json!({
        "recovered": recovered,
        "stopReason": stop_reason,
        "retries": retries,
        "attempts": attempts,
        "elapsedMs": started.elapsed().as_millis() as u64,
        "agentNext": agent_next,
        "challenge": challenge,
        "state": session.session_state(),
    });
    if include_observation {
        payload["observation"] = json!(last_observation.unwrap_or_else(|| session.observe()));
    }
    payload
}

fn wait_duration(
    params: &serde_json::Map<String, Value>,
    key: &str,
    max: Duration,
) -> Option<Duration> {
    let millis = params.get(key).and_then(Value::as_u64)?;
    Some(Duration::from_millis(millis).min(max))
}

pub(crate) fn wait_condition_result(
    session: &mut EngineSession,
    params: &serde_json::Map<String, Value>,
) -> (bool, Value) {
    if let Some(expression) = params.get("expression").and_then(Value::as_str) {
        let value = session.evaluate_awaited(&wrap_user_expression(expression));
        let ready = json_truthy(&value);
        return (
            ready,
            json!({
                "kind": "expression",
                "value": value,
            }),
        );
    }

    if let Some(selector) = extract_selector_from_params(params) {
        session.sync_runtime_state_if_dirty();
        let matches = session.css_selector_matches(&selector);
        let count = matches.len();
        return (
            count > 0,
            json!({
                "kind": "selector",
                "selector": selector,
                "count": count,
                "first": matches.first().cloned(),
            }),
        );
    }

    let (kind, value) = locator_kind_value(params);
    if kind.is_some() || value.is_some() {
        let resolved = page_resolve_payload(session, params);
        let matches = resolved
            .get("matches")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        return (
            !matches.is_empty(),
            json!({
                "kind": "locator",
                "locatorKind": kind,
                "value": value,
                "matches": matches,
            }),
        );
    }

    let state = session.agent_state(false, Some(1));
    let pending = state
        .get("scriptLoad")
        .and_then(|script| script.get("pending"))
        .and_then(Value::as_u64)
        .unwrap_or_default();
    let next_action = state
        .get("agentNext")
        .and_then(|next| next.get("action"))
        .and_then(Value::as_str)
        .unwrap_or("continue");
    let ready = pending == 0 && next_action == "continue";
    (
        ready,
        json!({
            "kind": "settled",
            "pendingScripts": pending,
            "agentNext": state.get("agentNext").cloned().unwrap_or(Value::Null),
        }),
    )
}

fn json_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => value.as_f64().is_some_and(|number| number != 0.0),
        Value::String(value) => !value.is_empty(),
        Value::Array(value) => !value.is_empty(),
        Value::Object(value) => !value.contains_key("error"),
    }
}

pub(crate) fn page_extract_payload(
    session: &mut EngineSession,
    params: &serde_json::Map<String, Value>,
    include_observation: bool,
) -> Value {
    // Empty body OR body that only carries control keys (`includeObservation`,
    // `limit`) → cheap state-dump path: title/text/counts/links/forms/controls.
    // This is the documented "agent just wants a snapshot" behaviour.
    let only_control_keys = params
        .keys()
        .all(|key| matches!(key.as_str(), "includeObservation" | "limit"));
    let data = if let Some(fields) = params.get("fields").and_then(Value::as_object) {
        extract_fields(session, None, fields)
    } else if let Some(items) = params.get("items").and_then(Value::as_object) {
        extract_items(session, items)
    } else if let Some(selector) = extract_selector_from_params(params) {
        extract_selector_data(session, &selector, params)
    } else if let Some(data) = extract_locator_data(session, params) {
        data
    } else if only_control_keys {
        let state = session.agent_state(
            false,
            params
                .get("limit")
                .and_then(Value::as_u64)
                .map(|value| value as usize),
        );
        json!({
            "title": state.get("title").cloned().unwrap_or(Value::Null),
            "text": state.get("text").cloned().unwrap_or(Value::Null),
            "counts": state.get("counts").cloned().unwrap_or(Value::Null),
            "links": state.get("links").cloned().unwrap_or(Value::Null),
            "forms": state.get("forms").cloned().unwrap_or(Value::Null),
            "controls": state.get("controls").cloned().unwrap_or(Value::Null),
        })
    } else {
        // Body has keys but none match a recognized verb. The agent's
        // intent is "extract these named fields from the page" — every
        // top-level key is a field name, every value is a field spec.
        // Pre-fix this fell through to the generic state dump, which
        // silently returned a completely different schema than the
        // agent asked for (the "extract silent fallback" bug). The
        // auto-fields path matches the same shape agents reach for
        // when writing JSON specs by hand: `{stars: "...", title: {selector: "..."}}`.
        let auto_fields = params
            .iter()
            .filter(|(key, _)| !matches!(key.as_str(), "includeObservation" | "limit"))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect::<serde_json::Map<String, Value>>();
        extract_fields(session, None, &auto_fields)
    };

    let mut payload = json!({
        "data": data,
        "state": session.session_state(),
    });
    if include_observation {
        payload["observation"] = json!(session.observe());
    }
    payload
}

fn extract_selector_data(
    session: &mut EngineSession,
    selector: &str,
    params: &serde_json::Map<String, Value>,
) -> Value {
    let field = params.get("field").and_then(Value::as_str);
    let attribute = params.get("attribute").and_then(Value::as_str);
    if params.get("all").and_then(Value::as_bool).unwrap_or(false) {
        let limit = extract_limit(params.get("limit"));
        Value::Array(
            session
                .css_selector_matches(selector)
                .into_iter()
                .take(limit)
                .map(|matched| extract_selector_value(session, &matched, field, attribute))
                .collect(),
        )
    } else {
        extract_selector_value(session, selector, field, attribute)
    }
}

fn extract_items(session: &EngineSession, items: &serde_json::Map<String, Value>) -> Value {
    let Some(selector) = extract_selector_from_params(items) else {
        return Value::Array(Vec::new());
    };
    let limit = extract_limit(items.get("limit"));
    let fields = items.get("fields").and_then(Value::as_object);
    Value::Array(
        session
            .css_selector_matches(&selector)
            .into_iter()
            .take(limit)
            .map(|matched| {
                if let Some(fields) = fields {
                    extract_fields(session, Some(&matched), fields)
                } else {
                    extract_selector_record(session, &matched)
                }
            })
            .collect(),
    )
}

fn extract_fields(
    session: &EngineSession,
    root_selector: Option<&str>,
    fields: &serde_json::Map<String, Value>,
) -> Value {
    let mut data = serde_json::Map::new();
    for (name, spec) in fields {
        data.insert(name.clone(), extract_field(session, root_selector, spec));
    }
    Value::Object(data)
}

fn extract_field(session: &EngineSession, root_selector: Option<&str>, spec: &Value) -> Value {
    if let Some(selector) = spec.as_str() {
        let selector = scoped_selector(root_selector, selector);
        return extract_selector_value(session, &selector, None, None);
    }

    let Some(object) = spec.as_object() else {
        return Value::Null;
    };
    let selector = object
        .get("selector")
        .and_then(Value::as_str)
        .or_else(|| object.get("css").and_then(Value::as_str))
        .map(|selector| scoped_selector(root_selector, selector))
        .or_else(|| root_selector.map(str::to_string));
    let field = object.get("field").and_then(Value::as_str);
    let attribute = object.get("attribute").and_then(Value::as_str);
    let all = object.get("all").and_then(Value::as_bool).unwrap_or(false);
    let Some(selector) = selector else {
        return Value::Null;
    };
    if all {
        let limit = extract_limit(object.get("limit"));
        Value::Array(
            session
                .css_selector_matches(&selector)
                .into_iter()
                .take(limit)
                .map(|matched| extract_selector_value(session, &matched, field, attribute))
                .collect(),
        )
    } else {
        extract_selector_value(session, &selector, field, attribute)
    }
}

fn extract_selector_record(session: &EngineSession, selector: &str) -> Value {
    json!({
        "selector": selector,
        "tag": extract_selector_value(session, selector, Some("tag"), None),
        "text": extract_selector_value(session, selector, Some("text"), None),
        "href": extract_selector_value(session, selector, Some("href"), None),
    })
}

fn extract_selector_value(
    session: &EngineSession,
    selector: &str,
    field: Option<&str>,
    attribute: Option<&str>,
) -> Value {
    if let Some(attribute) = attribute {
        return option_string(session.attribute_for_selector(selector, attribute));
    }

    match field.unwrap_or("text") {
        "text" => option_string(session.text_for_selector(selector)),
        "html" | "outerHTML" => {
            let html = session.outer_html_for_selector(Some(selector));
            if html.is_empty() {
                Value::Null
            } else {
                Value::String(html)
            }
        }
        "attributes" => attributes_object(session, selector),
        "tag" | "tagName" => {
            tag_name_from_outer_html(&session.outer_html_for_selector(Some(selector)))
                .map(Value::String)
                .unwrap_or(Value::Null)
        }
        "value" | "href" | "src" | "id" | "class" | "name" | "role" | "type" | "placeholder"
        | "title" | "alt" => {
            option_string(session.attribute_for_selector(selector, field.unwrap_or_default()))
        }
        other => option_string(session.attribute_for_selector(selector, other)),
    }
}

fn attributes_object(session: &EngineSession, selector: &str) -> Value {
    let Some(attributes) = session.attributes_for_selector(selector) else {
        return Value::Null;
    };
    let mut object = serde_json::Map::new();
    for pair in attributes.chunks(2) {
        if let [name, value] = pair {
            object.insert(name.clone(), Value::String(value.clone()));
        }
    }
    Value::Object(object)
}

fn option_string(value: Option<String>) -> Value {
    value.map(Value::String).unwrap_or(Value::Null)
}

fn extract_selector_from_params(params: &serde_json::Map<String, Value>) -> Option<String> {
    params
        .get("selector")
        .and_then(Value::as_str)
        .or_else(|| params.get("css").and_then(Value::as_str))
        .map(str::to_string)
        .or_else(|| {
            params
                .get("target")
                .and_then(Value::as_object)
                .and_then(|target| {
                    matches!(
                        target.get("kind").and_then(Value::as_str),
                        None | Some("css")
                    )
                    .then(|| {
                        target
                            .get("value")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    })
                    .flatten()
                })
        })
}

fn scoped_selector(root_selector: Option<&str>, selector: &str) -> String {
    let selector = selector.trim();
    match root_selector {
        Some(root) if selector == ":scope" => root.to_string(),
        Some(root) if selector.starts_with(":scope ") => {
            format!(
                "{root} {}",
                selector.trim_start_matches(":scope").trim_start()
            )
        }
        Some(root) if !selector.is_empty() => format!("{root} {selector}"),
        Some(root) => root.to_string(),
        None => selector.to_string(),
    }
}

fn extract_limit(value: Option<&Value>) -> usize {
    // SABP extract `items`/`all` slice cap. Old default (25 / max 100)
    // truncated hub-page result lists too aggressively — Amazon search
    // results, BBC News, news aggregators all expose 100s of clickable
    // anchors that agents need full visibility into. Aligned with the
    // engine-level agent-state surface (1500 default, 5000 hard cap)
    // so a single API never silently loses data the agent can see via
    // the lower-level evaluate endpoint.
    value.and_then(Value::as_u64).unwrap_or(1500).clamp(1, 5000) as usize
}

fn tag_name_from_outer_html(html: &str) -> Option<String> {
    let text = html.trim_start();
    let rest = text.strip_prefix('<')?;
    if rest.starts_with('!') || rest.starts_with('/') {
        return None;
    }
    let tag = rest
        .chars()
        .take_while(|character| character.is_ascii_alphanumeric() || *character == '-')
        .collect::<String>();
    (!tag.is_empty()).then_some(tag)
}

pub(crate) fn page_resolve_payload(
    session: &mut EngineSession,
    params: &serde_json::Map<String, Value>,
) -> Value {
    // Observe the live DOM: pull in any background page-JS mutations
    // (async/setTimeout-rendered content) before matching so resolve never
    // answers against a stale snapshot.
    session.sync_runtime_state_if_dirty();
    let limit = extract_limit(params.get("limit"));
    let (kind, value) = locator_kind_value(params);
    let mut matches = Vec::new();
    if let (Some(kind), Some(value)) = (kind.as_deref(), value.as_deref()) {
        match kind {
            "css" => push_css_resolve_matches(session, value, kind, limit, &mut matches),
            "id" => push_css_resolve_matches(
                session,
                &css_attribute_selector("id", value),
                kind,
                limit,
                &mut matches,
            ),
            "name" => push_css_resolve_matches(
                session,
                &css_attribute_selector("name", value),
                kind,
                limit,
                &mut matches,
            ),
            "href" => push_css_resolve_matches(
                session,
                &css_attribute_selector("href", value),
                kind,
                limit,
                &mut matches,
            ),
            // Semantic locators all flow through the single engine
            // resolver `semantic_match_candidates` so `/resolve` and
            // `/interact` Tier 2.5 see the same matches, ranked the
            // same way, with the same visibility tiebreaker. Pre-fix
            // these took divergent code paths — `/resolve` walked the
            // 100-cap `agent_state` projection while `/interact`
            // walked the DOM directly, leading to the github finding
            // where `resolve text="README.md"` returned zero matches
            // but `interact text="README.md"` then dispatched fine.
            "role" | "text" | "label" | "semantic" | "testId" | "testid" | "test-id"
            | "placeholder" => {
                let normalized_kind = match kind {
                    "testid" | "test-id" => "testId",
                    other => other,
                };
                for candidate in session.semantic_match_candidates(normalized_kind, value, limit) {
                    if matches
                        .iter()
                        .any(|entry| entry["selector"] == candidate.selector)
                    {
                        continue;
                    }
                    matches.push(json!({
                        "selector": candidate.selector,
                        "kind": kind,
                        "score": candidate.score,
                        "visible": candidate.visible,
                        "text": candidate.text,
                        "role": candidate.role,
                    }));
                    if matches.len() >= limit {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    json!({
        "matches": matches,
        "state": session.session_state(),
    })
}

/// Best-effort MIME type for an uploaded file, by extension. Mirrors a
/// browser's coarse type sniffing for `<input type=file>` so the resulting
/// `File.type` is sensible.
fn upload_mime_for_path(path: &str) -> &'static str {
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "txt" | "text" | "log" | "md" | "csv" | "tsv" => "text/plain",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "json" => "application/json",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// Resolve a single `upload` file entry into an in-memory descriptor the JS
/// surface can build a real `File` from. Reads host paths off disk and base64-
/// encodes them, decodes `data:` URLs, and passes through entries that are
/// already rich descriptors. The disk read lives in the server layer (where
/// CDP's `DOM.setFileInputFiles` also does it) so the engine stays in-memory.
/// Without this the engine receives bare path strings it cannot read, and
/// `input.files` stays empty.
fn resolve_upload_file_descriptor(value: &Value) -> Value {
    // Already a descriptor with bytes/content — leave it for the JS layer.
    if value.is_object() {
        return value.clone();
    }
    let Some(raw) = value.as_str() else {
        return value.clone();
    };
    if let Some(rest) = raw.strip_prefix("data:") {
        if let Some((metadata, content)) = rest.split_once(',') {
            let mut mime = "application/octet-stream".to_string();
            let mut name = "upload.bin".to_string();
            let mut base64_encoded = false;
            for part in metadata.split(';') {
                if part == "base64" {
                    base64_encoded = true;
                } else if part.contains('/') {
                    mime = part.to_string();
                } else if let Some(encoded) = part.strip_prefix("name=") {
                    name = encoded.to_string();
                }
            }
            return json!({
                "name": name,
                "content": content,
                "mimeType": mime,
                "type": mime,
                "base64Encoded": base64_encoded,
            });
        }
        return value.clone();
    }
    match std::fs::read(raw) {
        Ok(bytes) => {
            let name = std::path::Path::new(raw)
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|n| !n.is_empty())
                .unwrap_or("upload.bin")
                .to_string();
            let mime = upload_mime_for_path(raw);
            json!({
                "name": name,
                "content": BASE64_STANDARD.encode(&bytes),
                "size": bytes.len(),
                "type": mime,
                "mimeType": mime,
                "base64Encoded": true,
            })
        }
        // Unreadable path: leave it; the JS layer constructs an empty File so
        // the field still registers a name rather than silently doing nothing.
        Err(_) => value.clone(),
    }
}

pub(crate) fn action_with_resolved_locator(session: &mut EngineSession, action: &Value) -> Value {
    // Upload actions: read the referenced files off disk (server layer) into
    // descriptors before the action reaches the engine. The engine has no
    // filesystem access, so bare path strings would attach nothing.
    if action.get("type").and_then(Value::as_str) == Some("upload") {
        if let Some(files) = action.get("files").and_then(Value::as_array) {
            let resolved: Vec<Value> = files.iter().map(resolve_upload_file_descriptor).collect();
            let mut action = action.clone();
            if let Some(object) = action.as_object_mut() {
                object.insert("files".to_string(), Value::Array(resolved));
            }
            return action;
        }
    }
    let Some(target) = action.get("target").and_then(Value::as_object) else {
        return action.clone();
    };
    let kind = target.get("kind").and_then(Value::as_str).unwrap_or("css");
    if kind == "css" {
        return action.clone();
    }
    let Some(value) = target.get("value").and_then(Value::as_str) else {
        return action.clone();
    };

    let mut params = serde_json::Map::new();
    params.insert("kind".to_string(), Value::String(kind.to_string()));
    params.insert("value".to_string(), Value::String(value.to_string()));
    params.insert("limit".to_string(), json!(1));
    let resolved = page_resolve_payload(session, &params);
    let selector = resolved
        .get("matches")
        .and_then(Value::as_array)
        .and_then(|matches| matches.first())
        .and_then(|matched| matched.get("selector"))
        .and_then(Value::as_str)
        .unwrap_or(":root:not(:root)");

    let mut action = action.clone();
    if let Some(action_object) = action.as_object_mut() {
        action_object.insert(
            "target".to_string(),
            json!({
                "kind": "css",
                "value": selector,
                "resolvedFrom": {
                    "kind": kind,
                    "value": value,
                },
            }),
        );
    }
    action
}

fn locator_kind_value(params: &serde_json::Map<String, Value>) -> (Option<String>, Option<String>) {
    let locator = params
        .get("locator")
        .or_else(|| params.get("target"))
        .and_then(Value::as_object);
    let kind = params
        .get("kind")
        .and_then(Value::as_str)
        .or_else(|| locator.and_then(|locator| locator.get("kind").and_then(Value::as_str)))
        .map(str::to_string);
    let value = params
        .get("value")
        .and_then(Value::as_str)
        .or_else(|| locator.and_then(|locator| locator.get("value").and_then(Value::as_str)))
        .or_else(|| params.get("selector").and_then(Value::as_str))
        .map(str::to_string);
    let kind = kind.or_else(|| params.get("selector").is_some().then(|| "css".to_string()));
    // Flat-form locators (`{"text":"..."}`, `{"role":"button"}`, …) used by
    // /interact and agent SDKs — same shape as Tier 2.5 on act.
    if kind.is_some() && value.is_some() {
        return (kind, value);
    }
    for flat_kind in [
        "testId",
        "placeholder",
        "role",
        "label",
        "text",
        "href",
        "name",
    ] {
        if let Some(flat_value) = params.get(flat_kind).and_then(Value::as_str) {
            return (Some(flat_kind.to_string()), Some(flat_value.to_string()));
        }
    }
    (kind, value)
}

fn extract_locator_data(
    session: &mut EngineSession,
    params: &serde_json::Map<String, Value>,
) -> Option<Value> {
    let (kind, value) = locator_kind_value(params);
    let (Some(_), Some(_)) = (kind, value) else {
        return None;
    };
    let resolved = page_resolve_payload(session, params);
    let selectors = resolved
        .get("matches")
        .and_then(Value::as_array)
        .map(|matches| {
            matches
                .iter()
                .filter_map(|matched| matched.get("selector").and_then(Value::as_str))
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let field = params.get("field").and_then(Value::as_str);
    let attribute = params.get("attribute").and_then(Value::as_str);
    Some(
        if params.get("all").and_then(Value::as_bool).unwrap_or(false) {
            Value::Array(
                selectors
                    .iter()
                    .map(|selector| extract_selector_value(session, selector, field, attribute))
                    .collect(),
            )
        } else {
            selectors
                .first()
                .map(|selector| extract_selector_value(session, selector, field, attribute))
                .unwrap_or(Value::Null)
        },
    )
}

fn push_css_resolve_matches(
    session: &EngineSession,
    selector: &str,
    source: &str,
    limit: usize,
    matches: &mut Vec<Value>,
) {
    for matched in session.css_selector_matches(selector) {
        if matches.len() >= limit {
            return;
        }
        if matches.iter().any(|entry| entry["selector"] == matched) {
            continue;
        }
        matches.push(json!({
            "selector": matched,
            "kind": source,
            "score": 1.0,
        }));
    }
}

fn css_attribute_selector(attribute: &str, value: &str) -> String {
    format!(
        r#"[{attribute}="{}"]"#,
        value.replace('\\', r"\\").replace('"', r#"\""#)
    )
}

async fn dispatch_method(
    state: &AppState,
    method: &str,
    params: &serde_json::Map<String, Value>,
) -> std::result::Result<Value, JsonRpcErrorObject> {
    match method {
        "sabp.describe" => Ok(serde_json::to_value(describe_payload()).unwrap()),
        "session.list" => {
            let snapshot_handles = state.session_handles_snapshot().await;
            let mut snapshots = Vec::with_capacity(snapshot_handles.len());
            for (_, handle) in &snapshot_handles {
                let session = handle.lock().await;
                snapshots.push(session.session_state());
            }
            Ok(session_list_payload(
                &snapshots,
                &state.session_lifecycle,
                params,
            ))
        }
        "session.create" => {
            let url = require_string(params, "url")?;
            let include_observation = params
                .get("includeObservation")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let session_id = Uuid::new_v4().to_string();
            let mut session = EngineSession::new(session_id.clone());
            if let Some(seed) = params.get("seed").and_then(Value::as_u64) {
                session.set_fingerprint_profile(select_profile(seed as usize));
            }
            if let Some(headers) = string_map_param(params, "headers") {
                session.set_extra_http_headers(headers);
            }
            let (nav_budget, nav_deadline) = sabp_navigation_budget(params);
            let nav_opts = EngineNavOptions {
                absolute_deadline: nav_deadline,
                ..EngineNavOptions::default()
            };
            let observation = if include_observation {
                Some(
                    navigate_with_origin_priming_with_nav_options(
                        state,
                        &mut session,
                        &url,
                        nav_budget,
                        &state.client,
                        nav_opts,
                    )
                    .await,
                )
            } else {
                let _ = timeout(
                    nav_budget,
                    session.navigate_without_observation_with_nav_options(
                        &state.client,
                        &url,
                        nav_opts,
                    ),
                )
                .await;
                None
            };
            let observation = if let Some(navigated) =
                follow_pending_document_navigation_with_nav_options(
                    state,
                    &mut session,
                    &state.client,
                    nav_opts,
                )
                .await
            {
                if include_observation {
                    Some(navigated)
                } else {
                    None
                }
            } else {
                observation
            };
            let session_state_snapshot = session.session_state();
            state.insert_session(session_id.clone(), session).await;
            sweep_sessions_preserving(state, Some(&session_id)).await;
            let mut response = json!({
                "sessionId": session_id,
                "state": session_state_snapshot,
            });
            if let Some(observation) = observation {
                response["observation"] = json!(observation);
            }
            Ok(response)
        }
        "session.get" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    session.touch();
                    Ok(json!({
                        "state": session.session_state(),
                        "observation": session.observe(),
                    }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "session.close" => {
            let session_id = require_string(params, "sessionId")?;
            let removed = {
                let mut sessions = state.sessions.write().await;
                sessions.remove(&session_id)
            };
            let deleted = removed.is_some();
            if let Some(handle) = removed {
                reap_removed_session(handle).await;
                cdp::prune_removed_sessions(state, std::slice::from_ref(&session_id)).await;
            }
            Ok(json!({ "deleted": deleted }))
        }
        "page.navigate" => {
            let session_id = require_string(params, "sessionId")?;
            let url = require_string(params, "url")?;
            let include_observation = params
                .get("includeObservation")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let mut session = take_session(state, &session_id).await?;
            let (nav_budget, nav_deadline) = sabp_navigation_budget(params);
            let nav_opts = EngineNavOptions {
                absolute_deadline: nav_deadline,
                ..EngineNavOptions::default()
            };
            let observation = if include_observation {
                Some(
                    navigate_with_origin_priming_with_nav_options(
                        state,
                        &mut session,
                        &url,
                        nav_budget,
                        &state.client,
                        nav_opts,
                    )
                    .await,
                )
            } else {
                let _ = timeout(
                    nav_budget,
                    session.navigate_without_observation_with_nav_options(
                        &state.client,
                        &url,
                        nav_opts,
                    ),
                )
                .await;
                None
            };
            let observation = if let Some(navigated) =
                follow_pending_document_navigation_with_nav_options(
                    state,
                    &mut session,
                    &state.client,
                    nav_opts,
                )
                .await
            {
                if include_observation {
                    Some(navigated)
                } else {
                    None
                }
            } else {
                observation
            };
            let session_state = session.session_state();
            put_session(state, &session_id, session).await;
            let mut response = json!({ "state": session_state });
            if let Some(observation) = observation {
                response["observation"] = json!(observation);
            }
            Ok(response)
        }
        "page.back" | "page.forward" => {
            // History navigation. Existed in the engine
            // (`navigate_history_entry_with_preload_scripts`) but the SABP
            // dispatch table never exposed it, so agents driving any
            // research / multi-step flow had to remember every URL
            // themselves. Wire up both directions; honor the same
            // `includeObservation` and timeout contract as `page.navigate`.
            let session_id = require_string(params, "sessionId")?;
            let include_observation = params
                .get("includeObservation")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let mut session = take_session(state, &session_id).await?;
            let backward = method == "page.back";
            let result = if backward {
                timeout(
                    SABP_NAVIGATION_TIMEOUT,
                    session.navigate_back(&state.client),
                )
                .await
            } else {
                timeout(
                    SABP_NAVIGATION_TIMEOUT,
                    session.navigate_forward(&state.client),
                )
                .await
            };
            let observation = match result {
                Ok(Ok(observation)) if include_observation => Some(observation),
                Ok(Err(error)) => {
                    put_session(state, &session_id, session).await;
                    return Err(JsonRpcErrorObject {
                        code: -32603,
                        message: error.to_string(),
                        data: None,
                    });
                }
                _ => None,
            };
            let session_state = session.session_state();
            put_session(state, &session_id, session).await;
            let mut response = json!({ "state": session_state });
            if let Some(observation) = observation {
                response["observation"] = json!(observation);
            }
            Ok(response)
        }
        "page.reload" | "page.retry" => {
            let session_id = require_string(params, "sessionId")?;
            let include_observation = params
                .get("includeObservation")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut session = take_session(state, &session_id).await?;
            let target_url = retry_url_from_params_or_session(&session, params);
            let Some(url) = target_url else {
                put_session(state, &session_id, session).await;
                return Err(JsonRpcErrorObject {
                    code: -32602,
                    message: "Missing retry URL and session has no current URL".to_string(),
                    data: None,
                });
            };
            let retry_nav_opts = EngineNavOptions {
                absolute_deadline: sabp_navigation_budget(params).1,
                ..EngineNavOptions::default()
            };
            let observation = retry_session_navigation(
                state,
                &mut session,
                &url,
                include_observation,
                retry_nav_opts,
            )
            .await;
            let session_state = session.session_state();
            put_session(state, &session_id, session).await;
            let mut response = json!({ "state": session_state });
            if let Some(observation) = observation {
                response["observation"] = json!(observation);
            }
            Ok(response)
        }
        "page.observe" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(handle) => {
                    let mut session = handle.lock().await;
                    Ok(json!({ "observation": session.observe() }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "page.agentState" => {
            let session_id = require_string(params, "sessionId")?;
            let sync_dom = params
                .get("syncDom")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let limit = params
                .get("limit")
                .and_then(Value::as_u64)
                .map(|value| value as usize);
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(handle) => {
                    let mut session = handle.lock().await;
                    Ok(session.agent_state(sync_dom, limit))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "page.agentNext" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    session.touch();
                    let challenge = session.challenge_diagnostics();
                    Ok(json!({
                        "agentNext": session.agent_next_step(),
                        "challenge": challenge,
                    }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "page.challengeHandoff" => {
            let session_id = require_string(params, "sessionId")?;
            let include_visual = params.get("includeVisual").and_then(Value::as_bool);
            let full_page = params
                .get("fullPage")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(handle) => {
                    let mut session = handle.lock().await;
                    Ok(challenge_handoff_payload(
                        &mut session,
                        include_visual,
                        full_page,
                        params.get("clip"),
                    ))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "page.extract" => {
            let session_id = require_string(params, "sessionId")?;
            let include_observation = params
                .get("includeObservation")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut session = take_session(state, &session_id).await?;
            let payload = page_extract_payload(&mut session, params, include_observation);
            put_session(state, &session_id, session).await;
            Ok(payload)
        }
        "page.visual" => {
            let session_id = require_string(params, "sessionId")?;
            let full_page = params
                .get("fullPage")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    let visual = render_session_visual(&mut session, full_page, params.get("clip"));
                    Ok(json!({ "visual": visual }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "debug.layoutTree" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    session.touch();
                    let nodes = session.debug_layout_tree();
                    Ok(json!({ "nodes": nodes }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "computer.screenshot" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    session.touch();
                    let visual = session.render_visual();
                    session.touch();
                    Ok(json!({
                        "mimeType": "image/png",
                        "data": visual.png,
                        "snapshotId": visual.snapshot_id,
                        "width": visual.capture.width,
                        "height": visual.capture.height,
                        "scale": visual.capture.scale,
                    }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "computer.act" => {
            let session_id = require_string(params, "sessionId")?;
            let action = params.get("action").cloned().unwrap_or_else(|| json!({}));
            let Some(handle) = state.session_handle(&session_id).await else {
                return Err(not_found("Session not found"));
            };
            let mut session = handle.lock().await;
            Ok(json!({
                "result": session.computer_act(&action),
            }))
        }
        "computer.observe" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    session.touch();
                    let observation = session.observe();
                    let (scroll_x, scroll_y) = session.scroll_offset();
                    Ok(json!({
                        "observation": {
                            "url": observation.url,
                            "title": observation.title,
                            "focusedElement": session.focused_selector(),
                            "scroll": { "x": scroll_x, "y": scroll_y },
                            "interactiveElements": session
                                .interactive_elements()
                                .into_iter()
                                .map(|element| json!({
                                    "selector": element.selector,
                                    "tagName": element.tag_name,
                                    "text": element.text,
                                    "rect": element.rect,
                                    "actionable": element.actionable,
                                }))
                                .collect::<Vec<_>>(),
                        }
                    }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "computer.trace" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    session.touch();
                    Ok(json!({ "trace": session.computer_trace() }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "computer.reset" => {
            let session_id = require_string(params, "sessionId")?;
            let Some(handle) = state.session_handle(&session_id).await else {
                return Err(not_found("Session not found"));
            };
            let mut session = handle.lock().await;
            session.reset();
            Ok(json!({ "observation": session.observe() }))
        }
        "page.resolve" => {
            let session_id = require_string(params, "sessionId")?;
            let mut session = take_session(state, &session_id).await?;
            let payload = page_resolve_payload(&mut session, params);
            put_session(state, &session_id, session).await;
            Ok(payload)
        }
        "page.waitFor" => {
            let session_id = require_string(params, "sessionId")?;
            let mut session = take_session(state, &session_id).await?;
            let payload = page_wait_for_payload(state, &mut session, params).await;
            put_session(state, &session_id, session).await;
            Ok(payload)
        }
        "page.recover" => {
            let session_id = require_string(params, "sessionId")?;
            let mut session = take_session(state, &session_id).await?;
            let payload = page_recover_payload(state, &mut session, params).await;
            put_session(state, &session_id, session).await;
            Ok(payload)
        }
        "page.processPendingScripts" => {
            // Drains async/deferred script fetches that finished after
            // navigation returned. The agent calls this when
            // `observation.scriptLoad.pending > 0` and it needs the page fully
            // hydrated (e.g., before extracting data from a page whose render
            // depends on a late-arriving script). No-op when nothing is
            // pending. Returns the next observation by default so the agent can
            // re-read `scriptLoad.pending`; `includeObservation:false` keeps the
            // drain cheap when the next step is an eval or agent-state probe.
            let session_id = require_string(params, "sessionId")?;
            let include_observation = params
                .get("includeObservation")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let mut session = take_session(state, &session_id).await?;
            let payload =
                process_pending_scripts_payload(state, &mut session, include_observation).await;
            put_session(state, &session_id, session).await;
            Ok(payload)
        }
        "page.act" => {
            let session_id = require_string(params, "sessionId")?;
            let action = params.get("action").cloned().unwrap_or_else(|| json!({}));
            let include_observation = params
                .get("includeObservation")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let mut session = take_session(state, &session_id).await?;
            let action = action_with_resolved_locator(&mut session, &action);
            let (dispatched, mut observation) = if include_observation {
                (true, Some(session.act(&action)))
            } else {
                (session.act_without_observation(&action), None)
            };
            // If the action triggered a cross-document navigation (anchor
            // click, form submit, `location.href = ...`), follow through
            // with a real fetch + DOM replace before returning. This keeps
            // AI agents on the destination page semantics — they observe
            // the new document, not stale state with a mutated URL.
            if let Some(navigated) =
                follow_pending_document_navigation(state, &mut session, &state.client).await
            {
                if include_observation {
                    observation = Some(navigated);
                }
            }
            let result = observation
                .as_ref()
                .and_then(|observation| observation.extraction.clone())
                .map(serde_json::to_value)
                .transpose()
                .unwrap_or_else(|_| None)
                .unwrap_or_else(|| json!({ "ok": dispatched }));
            let session_state = session.session_state();
            put_session(state, &session_id, session).await;
            if include_observation {
                let observation = observation.unwrap_or_else(|| {
                    let extraction = empty_extraction(None);
                    steer_core::PageObservation {
                        extraction: Some(extraction),
                        ..Default::default()
                    }
                });
                Ok(json!({
                    "result": result,
                    "state": session_state,
                    "observation": observation,
                }))
            } else {
                Ok(json!({
                    "result": result,
                    "state": session_state,
                }))
            }
        }
        "page.actBatch" => {
            let session_id = require_string(params, "sessionId")?;
            let actions = params
                .get("actions")
                .and_then(Value::as_array)
                .cloned()
                .ok_or_else(|| JsonRpcErrorObject {
                    code: -32602,
                    message: "Missing array parameter: actions".to_string(),
                    data: None,
                })?;
            let include_observation = params
                .get("includeObservation")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let mut session = take_session(state, &session_id).await?;
            let mut dispatched = 0usize;
            let last_index = actions.len().saturating_sub(1);
            let mut observation = None;
            for (index, action) in actions.iter().enumerate() {
                let wants_observation = include_observation && index == last_index;
                let action = action_with_resolved_locator(&mut session, action);
                if wants_observation {
                    observation = Some(session.act(&action));
                    dispatched += 1;
                } else if session.act_without_observation(&action) {
                    dispatched += 1;
                }
                if let Some(navigated) =
                    follow_pending_document_navigation(state, &mut session, &state.client).await
                {
                    if wants_observation {
                        observation = Some(navigated);
                    }
                }
            }
            if include_observation && observation.is_none() {
                observation = Some(session.observe());
            }
            let result = json!({
                "ok": true,
                "actions": actions.len(),
                "dispatched": dispatched,
            });
            let session_state = session.session_state();
            put_session(state, &session_id, session).await;
            if include_observation {
                Ok(json!({
                    "result": result,
                    "state": session_state,
                    "observation": observation,
                }))
            } else {
                Ok(json!({
                    "result": result,
                    "state": session_state,
                }))
            }
        }
        "runtime.evaluate" => {
            let trace = std::env::var_os("STEER_NATIVE_TRACE_EVAL").is_some();
            let t_handler = Instant::now();
            let session_id = require_string(params, "sessionId")?;
            let expression = require_string(params, "expression")?;
            // Opt-in. Default: skip the observation snapshot so evaluation stays
            // fast on JS-heavy pages where the live DOM is mutating concurrently.
            // Agents that need fresh observation should call page.observe explicitly,
            // or pass `includeObservation: true` here to preserve the older shape.
            let include_observation = params
                .get("includeObservation")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let timeout_ms = params.get("timeoutMs").and_then(Value::as_u64);
            let t_take = Instant::now();
            let mut session = take_session(state, &session_id).await?;
            if trace {
                eprintln!(
                    "[sabp] runtime.evaluate take_session-ms={}",
                    t_take.elapsed().as_millis()
                );
            }
            // Accept both agent-friendly bare expressions (`document.title`)
            // and the older function-body shape (`return document.title`).
            // Plain semantic probes stay synchronous so they do not
            // accidentally pay background page promises on the first
            // post-navigation read.
            let t_payload = Instant::now();
            let result = runtime_evaluate_payload(
                state,
                &mut session,
                &expression,
                include_observation,
                timeout_ms,
            )
            .await;
            if trace {
                eprintln!(
                    "[sabp] runtime.evaluate payload-ms={}",
                    t_payload.elapsed().as_millis()
                );
            }
            let t_put = Instant::now();
            put_session(state, &session_id, session).await;
            if trace {
                eprintln!(
                    "[sabp] runtime.evaluate put_session-ms={} handler-total-ms={}",
                    t_put.elapsed().as_millis(),
                    t_handler.elapsed().as_millis()
                );
            }
            Ok(result)
        }
        "runtime.diagnostics" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(handle) => {
                    let mut session = handle.lock().await;
                    Ok(session_diagnostics_payload(&mut session))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "network.getLog" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(handle) => {
                    let mut session = handle.lock().await;
                    Ok(network_log_payload(&mut session, params))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "network.setExtraHTTPHeaders" => {
            let session_id = require_string(params, "sessionId")?;
            let headers = string_map_param(params, "headers").unwrap_or_default();
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    session.set_extra_http_headers(headers);
                    session.touch();
                    Ok(json!({ "state": session.session_state() }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "storage.getCookies" => {
            let session_id = require_string(params, "sessionId")?;
            let target_url = params.get("url").and_then(Value::as_str);
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    session.touch();
                    Ok(json!({ "cookies": session.get_cookies(target_url) }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "storage.setCookies" => {
            let session_id = require_string(params, "sessionId")?;
            let Some(cookies) = params.get("cookies").and_then(Value::as_object) else {
                return Err(JsonRpcErrorObject {
                    code: -32602,
                    message: "Missing cookies object".to_string(),
                    data: None,
                });
            };
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    session.touch();
                    Ok(json!({ "cookies": session.set_cookies(cookies) }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "dialog.list" => {
            // Drain captured `alert`/`confirm`/`prompt` calls so the
            // agent can audit what the page asked. Drain semantics
            // mean a second call returns only new dialogs.
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    let entries = session
                        .drain_dialog_log()
                        .into_iter()
                        .map(|entry| {
                            json!({
                                "kind": entry.kind,
                                "message": entry.message,
                                "defaultValue": entry.default_value,
                                "response": entry.response,
                                "accepted": entry.accepted,
                            })
                        })
                        .collect::<Vec<_>>();
                    Ok(json!({ "dialogs": entries }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "dialog.setHandler" => {
            // Configure how the engine auto-responds to subsequent
            // dialogs. Mode is "accept" or "dismiss". `promptText`
            // overrides the resolved prompt return value.
            let session_id = require_string(params, "sessionId")?;
            let mode = params
                .get("mode")
                .and_then(Value::as_str)
                .map(steer_engine::EngineDialogResponseMode::from_label)
                .unwrap_or_default();
            let prompt_text = params
                .get("promptText")
                .and_then(Value::as_str)
                .map(str::to_string);
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    let applied = session.set_dialog_handler(mode, prompt_text);
                    Ok(json!({ "applied": applied }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "clipboard.read" => {
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(handle) => {
                    let mut session = handle.lock().await;
                    Ok(json!({ "text": session.clipboard_read() }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "clipboard.write" => {
            let session_id = require_string(params, "sessionId")?;
            let text = params
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(handle) => {
                    let mut session = handle.lock().await;
                    Ok(json!({ "applied": session.clipboard_write(text) }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "page.windowOpens" => {
            // Drain captured `window.open(...)` requests. The agent
            // can inspect URLs and decide whether to fan out to a new
            // session for an OAuth popup.
            let session_id = require_string(params, "sessionId")?;
            let handle = state.session_handle(&session_id).await;
            match handle {
                Some(session) => {
                    let mut session = session.lock().await;
                    let entries = session
                        .drain_window_open_log()
                        .into_iter()
                        .map(|entry| {
                            json!({
                                "url": entry.url,
                                "target": entry.target,
                                "features": entry.features,
                            })
                        })
                        .collect::<Vec<_>>();
                    Ok(json!({ "opens": entries }))
                }
                None => Err(not_found("Session not found")),
            }
        }
        "oracle.available" => Ok(json!({ "available": false })),
        "oracle.screenshot" => Ok(json!({
            "mimeType": "image/png",
            "data": null,
            "width": 0,
            "height": 0,
        })),
        "oracle.evaluate" => Ok(json!({ "value": null })),
        _ => Err(JsonRpcErrorObject {
            code: -32601,
            message: format!("Unknown SABP method: {method}"),
            data: None,
        }),
    }
}

fn rpc_ok(id: Option<Value>, result: Value) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0".to_string(),
        id,
        result: Some(result),
        error: None,
    }
}

fn rpc_error(id: Option<Value>, code: i64, message: impl Into<String>) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0".to_string(),
        id,
        result: None,
        error: Some(JsonRpcErrorObject {
            code,
            message: message.into(),
            data: None,
        }),
    }
}

fn require_string(
    params: &serde_json::Map<String, Value>,
    key: &str,
) -> std::result::Result<String, JsonRpcErrorObject> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| JsonRpcErrorObject {
            code: -32602,
            message: format!("Missing string parameter: {key}"),
            data: None,
        })
}

fn not_found(message: &str) -> JsonRpcErrorObject {
    JsonRpcErrorObject {
        code: -32004,
        message: message.to_string(),
        data: None,
    }
}

/// Wrap user-supplied evaluate code. Agents usually send a bare expression like
/// `document.querySelector('#q').value`, while older callers may send a function
/// body with `return X` or statements plus top-level `await`.
fn wrap_user_expression(expression: &str) -> String {
    let trimmed = trim_trailing_expression_semicolons(expression.trim());
    if trimmed.is_empty() {
        return "(() => { return undefined\n})()".to_string();
    }
    let is_function_body = looks_like_function_body(trimmed);
    let needs_async = expression_contains_await_keyword(trimmed);

    match (is_function_body, needs_async) {
        (true, true) => format!("(async () => {{ {trimmed}\n}})()"),
        (true, false) => format!("(() => {{ {trimmed}\n}})()"),
        (false, true) => format!("(async () => {{ return ({trimmed})\n}})()"),
        (false, false) => format!("(() => {{ return ({trimmed})\n}})()"),
    }
}

fn trim_trailing_expression_semicolons(expression: &str) -> &str {
    expression.trim_end_matches(|char: char| char.is_whitespace() || char == ';')
}

fn looks_like_function_body(expression: &str) -> bool {
    if [
        "return", "const", "let", "var", "if", "for", "while", "do", "switch", "try", "throw",
        "class", "function", "import", "export", "debugger", "with",
    ]
    .iter()
    .any(|keyword| expression_starts_with_keyword(expression, keyword))
    {
        return true;
    }

    // Only TOP-LEVEL semicolons indicate a multi-statement function
    // body. The previous implementation used `expression.contains(';')`
    // which incorrectly flagged any expression containing nested
    // arrow-function or method bodies, e.g.
    //   `Array.from(xs).map(x => { x.foo; return x.bar })`
    // Wrapping that in `(() => { … })()` without a `return` produced
    // `value: null` for what was clearly a value-returning expression
    // — agents hit this constantly when inspecting DOM fragments.
    // Walk byte-by-byte tracking brace/bracket/paren/string nesting and
    // only treat a `;` as a body marker when depth is zero.
    contains_top_level_semicolon(expression)
}

/// Single-pass scanner that returns true iff the expression has a
/// `;` at lexical depth 0. Tracks JS string literals (single, double,
/// backtick) including escaped quotes so a quote inside a string can't
/// accidentally close it; tracks `(`/`)`, `[`/`]`, `{`/`}` for depth.
/// Comments are intentionally not recognized — `wrap_user_expression`
/// callers strip them before reaching here, and a stray `//` inside
/// a string is handled correctly by the string-state machine.
fn contains_top_level_semicolon(expression: &str) -> bool {
    let bytes = expression.as_bytes();
    let mut depth: i32 = 0;
    let mut quote: Option<u8> = None;
    let mut escape = false;
    for &byte in bytes {
        if let Some(q) = quote {
            if escape {
                escape = false;
            } else if byte == b'\\' {
                escape = true;
            } else if byte == q {
                quote = None;
            }
            continue;
        }
        match byte {
            b'"' | b'\'' | b'`' => quote = Some(byte),
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth = depth.saturating_sub(1),
            b';' if depth == 0 => return true,
            _ => {}
        }
    }
    false
}

fn expression_starts_with_keyword(expression: &str, keyword: &str) -> bool {
    expression.starts_with(keyword)
        && !expression
            .as_bytes()
            .get(keyword.len())
            .is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
}

fn expression_contains_await_keyword(expression: &str) -> bool {
    let bytes = expression.as_bytes();
    let needle = b"await";
    bytes
        .windows(needle.len())
        .enumerate()
        .any(|(index, window)| {
            window == needle
                && !bytes
                    .get(index.wrapping_sub(1))
                    .is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
                && !bytes
                    .get(index + needle.len())
                    .is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
        })
}

#[cfg(test)]
mod tests {
    use super::{
        app, follow_pending_document_navigation_with_nav_options, memory_maintenance_reason,
        navigation_step_budget_at, network_log_payload_from_log, network_log_payload_from_logs,
        now_millis, one_shot_should_reclaim_v8_heap_for, parse_memory_limit, put_session,
        recovery_backoff_budget_at, runtime_evaluate_payload_with_client, search_query_encode,
        serve_with_shutdown, sweep_sessions, sweep_sessions_preserving, take_session,
        wrap_user_expression, AppState, CgroupMemorySnapshot, MemoryMaintenanceReason,
        SessionLifecycleConfig, MEMORY_MAINTENANCE_BATCH_BYTES, MEMORY_MAINTENANCE_MIN_INTERVAL,
        MEMORY_PRESSURE_MIN_INTERVAL, SABP_NAVIGATION_TIMEOUT,
        TINY_SANDBOX_MAINTENANCE_BATCH_BYTES,
    };
    use axum::body::{to_bytes, Body};
    use axum::http::Request;
    use axum::http::{Method, StatusCode};
    use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
    use base64::Engine as _;
    use png::Decoder;
    use serde_json::{json, Value};
    use std::collections::BTreeMap;
    use std::io::Cursor;
    use std::time::{Duration, Instant};
    use steer_core::{NetworkEntry, NetworkLog, WebSocketEntry, WebSocketLog};
    use steer_engine::{EngineNavOptions, EngineSession};
    use steer_fingerprint::select_profile;
    use tower::ServiceExt;

    #[test]
    fn one_shot_gc_policy_preserves_tiny_sandbox_headroom() {
        assert!(!one_shot_should_reclaim_v8_heap_for(None));
        assert!(one_shot_should_reclaim_v8_heap_for(Some(
            CgroupMemorySnapshot {
                current_bytes: 300 * 1024 * 1024,
                limit_bytes: 1024 * 1024 * 1024,
            }
        )));
        assert!(one_shot_should_reclaim_v8_heap_for(Some(
            CgroupMemorySnapshot {
                current_bytes: 3500 * 1024 * 1024,
                limit_bytes: 4 * 1024 * 1024 * 1024,
            }
        )));
        assert!(!one_shot_should_reclaim_v8_heap_for(Some(
            CgroupMemorySnapshot {
                current_bytes: 1024 * 1024 * 1024,
                limit_bytes: 4 * 1024 * 1024 * 1024,
            }
        )));
    }

    #[test]
    fn explicit_navigation_deadline_is_one_total_budget() {
        let started = Instant::now();
        let deadline = started + Duration::from_secs(25);
        assert_eq!(
            navigation_step_budget_at(
                Some(deadline),
                SABP_NAVIGATION_TIMEOUT,
                started + Duration::from_secs(7),
            ),
            Some(Duration::from_secs(18))
        );
        assert_eq!(
            navigation_step_budget_at(
                Some(deadline),
                SABP_NAVIGATION_TIMEOUT,
                started + Duration::from_secs(24),
            ),
            Some(Duration::from_secs(1))
        );
        assert_eq!(
            navigation_step_budget_at(Some(deadline), SABP_NAVIGATION_TIMEOUT, deadline),
            None
        );
        assert_eq!(
            navigation_step_budget_at(
                None,
                SABP_NAVIGATION_TIMEOUT,
                started + Duration::from_secs(120),
            ),
            Some(SABP_NAVIGATION_TIMEOUT)
        );
    }

    #[test]
    fn recovery_backoff_and_retries_share_one_deadline() {
        let started = Instant::now();
        let deadline = started + Duration::from_secs(25);

        assert_eq!(
            recovery_backoff_budget_at(
                Some(deadline),
                Duration::from_secs(5),
                started + Duration::from_secs(10),
            ),
            Some((Duration::from_secs(5), false))
        );
        assert_eq!(
            recovery_backoff_budget_at(
                Some(deadline),
                Duration::from_secs(20),
                started + Duration::from_secs(10),
            ),
            Some((Duration::from_secs(15), true))
        );
        assert_eq!(
            recovery_backoff_budget_at(Some(deadline), Duration::ZERO, deadline),
            None
        );
        assert_eq!(
            recovery_backoff_budget_at(
                None,
                Duration::from_secs(20),
                started + Duration::from_secs(120),
            ),
            Some((Duration::from_secs(20), false))
        );
    }

    #[tokio::test]
    async fn pending_document_navigation_honors_remaining_absolute_budget() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let fixture = axum::Router::new().route(
            "/slow",
            axum::routing::get(|| async {
                tokio::time::sleep(Duration::from_secs(2)).await;
                axum::response::Html("<!doctype html><title>Too late</title>")
            }),
        );
        let fixture_task = tokio::spawn(async move {
            let _ = axum::serve(listener, fixture)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        let state = AppState::default();
        let mut session = EngineSession::new("pending-deadline".to_string());
        session.load_html(
            &format!("http://{address}/start"),
            "<!doctype html><script>location.href = '/slow';</script>",
        );
        let started = Instant::now();
        let result = follow_pending_document_navigation_with_nav_options(
            &state,
            &mut session,
            &state.client,
            EngineNavOptions {
                absolute_deadline: Some(started + Duration::from_millis(50)),
                ..EngineNavOptions::default()
            },
        )
        .await;

        assert!(result.is_none());
        assert!(
            started.elapsed() < Duration::from_millis(500),
            "pending navigation exceeded the shared deadline: {:?}",
            started.elapsed()
        );

        let _ = shutdown_tx.send(());
        let _ = tokio::time::timeout(Duration::from_secs(1), fixture_task).await;
    }

    #[tokio::test]
    async fn evaluation_navigation_keeps_the_supplied_stateless_client_identity() {
        async fn echo_cookie(headers: axum::http::HeaderMap) -> axum::response::Html<String> {
            let cookie = headers
                .get("cookie")
                .and_then(|value| value.to_str().ok())
                .unwrap_or("missing");
            axum::response::Html(format!("<!doctype html><title>{cookie}</title>"))
        }

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let fixture = axum::Router::new().route("/echo", axum::routing::get(echo_cookie));
        tokio::spawn(async move {
            let _ = axum::serve(listener, fixture).await;
        });

        let state = AppState::default();
        let client = state.client.stateless_session_state();
        let start_url = format!("http://{address}/start");
        let echo_url = format!("http://{address}/echo");
        state
            .client
            .set_cookie_str(&echo_url, "identity=global; Path=/")
            .unwrap();
        client
            .set_cookie_str(&echo_url, "identity=stateless; Path=/")
            .unwrap();

        let mut session = EngineSession::new("stateless-eval-navigation".to_string());
        session
            .load_html_with_client(
                &client,
                &start_url,
                "<!doctype html><title>start</title><script>void 0</script>",
            )
            .await;
        let expression = format!("location.href = {}; 'queued'", json!(echo_url));
        let _ =
            runtime_evaluate_payload_with_client(&mut session, &expression, false, None, &client)
                .await;

        assert_eq!(
            session.session_state().title.as_deref(),
            Some("identity=stateless")
        );
    }

    #[test]
    fn resolves_nested_and_namespaced_cgroup_mounts() {
        use super::process_cgroup_memory_directories;
        use std::path::PathBuf;

        let nested = process_cgroup_memory_directories(
            "0::/user.slice/runner.scope\n",
            "35 24 0:31 / /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup rw\n",
        );
        assert_eq!(
            nested,
            vec![PathBuf::from("/sys/fs/cgroup/user.slice/runner.scope")]
        );

        let namespaced = process_cgroup_memory_directories(
            "0::/\n",
            "35 24 0:31 /docker/abc /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup rw\n",
        );
        assert_eq!(namespaced, vec![PathBuf::from("/sys/fs/cgroup")]);

        let v1 = process_cgroup_memory_directories(
            "8:memory:/sandbox/job\n",
            "42 24 0:37 / /sys/fs/cgroup/memory rw,relatime - cgroup cgroup rw,memory\n",
        );
        assert_eq!(v1, vec![PathBuf::from("/sys/fs/cgroup/memory/sandbox/job")]);
    }

    #[test]
    fn adaptive_memory_maintenance_batches_normal_and_tiny_sandboxes() {
        assert_eq!(
            memory_maintenance_reason(
                Some(MEMORY_MAINTENANCE_MIN_INTERVAL),
                MEMORY_MAINTENANCE_BATCH_BYTES,
                None,
            ),
            Some(MemoryMaintenanceReason::FreedBatch)
        );
        assert_eq!(
            memory_maintenance_reason(
                Some(MEMORY_MAINTENANCE_MIN_INTERVAL),
                TINY_SANDBOX_MAINTENANCE_BATCH_BYTES,
                Some(CgroupMemorySnapshot {
                    current_bytes: 256 * 1024 * 1024,
                    limit_bytes: 1024 * 1024 * 1024,
                }),
            ),
            Some(MemoryMaintenanceReason::TinySandboxBatch)
        );
        assert_eq!(
            memory_maintenance_reason(
                Some(MEMORY_MAINTENANCE_MIN_INTERVAL),
                TINY_SANDBOX_MAINTENANCE_BATCH_BYTES,
                None,
            ),
            None,
            "normal hosts should not pay the tiny-sandbox purge cadence"
        );
    }

    #[test]
    fn adaptive_memory_maintenance_prioritizes_cgroup_pressure_but_rate_limits_it() {
        let tiny_pressure = CgroupMemorySnapshot {
            current_bytes: 600 * 1024 * 1024,
            limit_bytes: 1024 * 1024 * 1024,
        };
        assert_eq!(
            memory_maintenance_reason(Some(MEMORY_PRESSURE_MIN_INTERVAL), 0, Some(tiny_pressure),),
            Some(MemoryMaintenanceReason::TinySandboxPressure)
        );
        assert_eq!(
            memory_maintenance_reason(
                Some(MEMORY_PRESSURE_MIN_INTERVAL.saturating_sub(Duration::from_millis(1))),
                MEMORY_MAINTENANCE_BATCH_BYTES,
                Some(tiny_pressure),
            ),
            None
        );
    }

    #[test]
    fn cgroup_limit_parser_handles_v2_unlimited_and_numeric_limits() {
        assert_eq!(parse_memory_limit("max\n"), None);
        assert_eq!(parse_memory_limit("0"), None);
        assert_eq!(parse_memory_limit("1073741824\n"), Some(1_073_741_824));
    }

    #[test]
    fn direct_search_query_encoding_matches_browser_url_contract() {
        assert_eq!(
            search_query_encode("rust browser + agents"),
            "rust+browser+%2B+agents"
        );
        assert_eq!(search_query_encode("café"), "caf%C3%A9");
    }

    #[test]
    fn network_log_payload_can_return_compact_filtered_summaries() {
        let mut response_headers = BTreeMap::new();
        response_headers.insert(
            "content-type".to_string(),
            vec!["application/json; charset=utf-8".to_string()],
        );
        let log = NetworkLog {
            entries: vec![
                NetworkEntry {
                    url: "https://example.com/".to_string(),
                    method: "GET".to_string(),
                    status: 200,
                    resource_type: Some("Document".to_string()),
                    body: Some("<html>large document</html>".to_string()),
                    ..Default::default()
                },
                NetworkEntry {
                    url: "https://example.com/api/products".to_string(),
                    method: "GET".to_string(),
                    status: 503,
                    resource_type: Some("Fetch".to_string()),
                    response_headers,
                    body: Some("{\"error\":\"busy\"}".to_string()),
                    error_text: Some("Service Unavailable".to_string()),
                    ..Default::default()
                },
            ],
        };
        let params = json!({
            "apiOnly": true,
            "errorsOnly": true,
            "includeBodies": false,
            "limit": 1
        });
        let payload = network_log_payload_from_log(log, params.as_object().unwrap());
        let entries = payload["network"]["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["url"], json!("https://example.com/api/products"));
        assert!(entries[0].get("body").is_none());
        assert_eq!(payload["network"]["summary"]["totalRequests"], json!(2));
        assert_eq!(payload["network"]["summary"]["matchedRequests"], json!(1));
        assert_eq!(payload["network"]["summary"]["returnedRequests"], json!(1));
        assert_eq!(payload["network"]["summary"]["errorCount"], json!(1));
        assert_eq!(payload["network"]["summary"]["bodyCount"], json!(1));
        assert_eq!(payload["network"]["summary"]["totalBodyBytes"], json!(16));
        assert_eq!(
            payload["network"]["summary"]["byResourceType"]["fetch"],
            json!(1)
        );
    }

    #[test]
    fn network_log_payload_omits_bodies_by_default_with_explicit_opt_in() {
        let log = NetworkLog {
            entries: vec![NetworkEntry {
                url: "https://example.com/api/products".to_string(),
                method: "POST".to_string(),
                status: 200,
                resource_type: Some("Fetch".to_string()),
                body: Some("{\"ok\":true}".to_string()),
                request_post_data: Some("{\"query\":\"shoes\"}".to_string()),
                base64_encoded: false,
                ..Default::default()
            }],
        };

        let default_params = serde_json::Map::new();
        let default_payload = network_log_payload_from_log(log.clone(), &default_params);
        let default_entry = &default_payload["network"]["entries"][0];
        assert!(default_entry.get("body").is_none());
        assert!(default_entry.get("requestPostData").is_none());
        assert!(default_entry.get("base64Encoded").is_none());
        assert_eq!(default_entry["bodyOmitted"], json!(true));
        assert_eq!(default_entry["bodyBytes"], json!(11));
        assert_eq!(default_entry["requestPostDataOmitted"], json!(true));
        assert_eq!(default_entry["requestPostDataBytes"], json!(17));
        assert_eq!(
            default_payload["network"]["summary"]["bodiesIncluded"],
            json!(false)
        );
        assert_eq!(default_payload["network"]["summary"]["bodyCount"], json!(1));
        assert_eq!(
            default_payload["network"]["summary"]["totalBodyBytes"],
            json!(11)
        );
        assert_eq!(
            default_payload["network"]["summary"]["requestPostDataCount"],
            json!(1)
        );
        assert_eq!(
            default_payload["network"]["summary"]["totalRequestPostDataBytes"],
            json!(17)
        );

        let params = json!({ "includeBodies": true });
        let opt_in_payload = network_log_payload_from_log(log, params.as_object().unwrap());
        let opt_in_entry = &opt_in_payload["network"]["entries"][0];
        assert_eq!(opt_in_entry["body"], json!("{\"ok\":true}"));
        assert_eq!(
            opt_in_entry["requestPostData"],
            json!("{\"query\":\"shoes\"}")
        );
        assert_eq!(
            opt_in_payload["network"]["summary"]["bodiesIncluded"],
            json!(true)
        );
    }

    #[test]
    fn network_log_payload_summarizes_websockets_with_payload_opt_in() {
        let web_socket_log = WebSocketLog {
            entries: vec![
                WebSocketEntry {
                    request_id: "ws-1".to_string(),
                    event_type: "created".to_string(),
                    url: "wss://example.com/socket".to_string(),
                    ..Default::default()
                },
                WebSocketEntry {
                    request_id: "ws-1".to_string(),
                    event_type: "handshakeResponseReceived".to_string(),
                    url: "wss://example.com/socket".to_string(),
                    protocol: Some("agent.v1".to_string()),
                    ..Default::default()
                },
                WebSocketEntry {
                    request_id: "ws-1".to_string(),
                    event_type: "frameSent".to_string(),
                    url: "wss://example.com/socket".to_string(),
                    opcode: Some(1),
                    data: Some("hello agent".to_string()),
                    ..Default::default()
                },
                WebSocketEntry {
                    request_id: "ws-1".to_string(),
                    event_type: "frameReceived".to_string(),
                    url: "wss://example.com/socket".to_string(),
                    opcode: Some(1),
                    data: Some("echo:hello agent".to_string()),
                    ..Default::default()
                },
                WebSocketEntry {
                    request_id: "ws-1".to_string(),
                    event_type: "closed".to_string(),
                    url: "wss://example.com/socket".to_string(),
                    code: Some(1000),
                    reason: Some("done".to_string()),
                    ..Default::default()
                },
            ],
        };

        let default_payload = network_log_payload_from_logs(
            NetworkLog::default(),
            web_socket_log.clone(),
            &serde_json::Map::new(),
        );
        assert!(default_payload["network"]["webSockets"]["entries"]
            .as_array()
            .unwrap()
            .is_empty());
        assert_eq!(
            default_payload["network"]["webSockets"]["summary"]["totalEvents"],
            json!(5)
        );
        assert_eq!(
            default_payload["network"]["webSockets"]["summary"]["truncated"],
            json!(false)
        );
        assert_eq!(
            default_payload["network"]["webSockets"]["summary"]["payloadsIncluded"],
            json!(false)
        );
        assert_eq!(
            default_payload["network"]["webSockets"]["summary"]["framesSent"],
            json!(1)
        );
        assert_eq!(
            default_payload["network"]["webSockets"]["summary"]["framesReceived"],
            json!(1)
        );
        assert_eq!(
            default_payload["network"]["webSockets"]["summary"]["byProtocol"]["agent.v1"],
            json!(1)
        );
        assert_eq!(
            default_payload["network"]["webSockets"]["summary"]["payloadEventCount"],
            json!(2)
        );
        assert_eq!(
            default_payload["network"]["webSockets"]["summary"]["totalPayloadBytes"],
            json!(27)
        );

        let params = json!({
            "includeWebSockets": true,
            "webSocketLimit": 3,
        });
        let compact_payload = network_log_payload_from_logs(
            NetworkLog::default(),
            web_socket_log.clone(),
            params.as_object().unwrap(),
        );
        let entries = compact_payload["network"]["webSockets"]["entries"]
            .as_array()
            .unwrap();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0]["eventType"], json!("frameSent"));
        assert!(entries[0].get("data").is_none());
        assert_eq!(entries[0]["payloadOmitted"], json!(true));
        assert_eq!(entries[0]["payloadBytes"], json!(11));
        assert_eq!(
            compact_payload["network"]["webSockets"]["summary"]["returnedEvents"],
            json!(3)
        );
        assert_eq!(
            compact_payload["network"]["webSockets"]["summary"]["truncated"],
            json!(true)
        );

        let params = json!({
            "includeWebSockets": true,
            "includeWebSocketPayloads": true,
        });
        let payload_opt_in = network_log_payload_from_logs(
            NetworkLog::default(),
            web_socket_log,
            params.as_object().unwrap(),
        );
        let entries = payload_opt_in["network"]["webSockets"]["entries"]
            .as_array()
            .unwrap();
        let received = entries
            .iter()
            .find(|entry| entry["eventType"] == json!("frameReceived"))
            .unwrap();
        assert_eq!(received["data"], json!("echo:hello agent"));
        assert_eq!(
            payload_opt_in["network"]["webSockets"]["summary"]["payloadsIncluded"],
            json!(true)
        );
    }

    #[test]
    fn runtime_evaluate_wrapper_keeps_plain_agent_probes_synchronous() {
        assert_eq!(
            wrap_user_expression("return document.title"),
            "(() => { return document.title\n})()"
        );
        assert_eq!(
            wrap_user_expression("return(document.title)"),
            "(() => { return(document.title)\n})()"
        );
        assert_eq!(
            wrap_user_expression("document.title"),
            "(() => { return (document.title)\n})()"
        );
        assert_eq!(
            wrap_user_expression(" ; "),
            "(() => { return undefined\n})()"
        );
        assert_eq!(
            wrap_user_expression("document.querySelector('#name').value;"),
            "(() => { return (document.querySelector('#name').value)\n})()"
        );
        assert_eq!(
            wrap_user_expression("await fetch('/api').then(response => response.ok)"),
            "(async () => { return (await fetch('/api').then(response => response.ok))\n})()"
        );
        assert_eq!(
            wrap_user_expression("const response = await fetch('/api'); return response.ok"),
            "(async () => { const response = await fetch('/api'); return response.ok\n})()"
        );
    }

    #[test]
    fn runtime_evaluate_wrapper_handles_nested_semicolons() {
        // Real agent probes that hit the prior `expression.contains(';')`
        // bug. These are value-returning expressions whose semicolons
        // live INSIDE arrow-function or callback bodies. Pre-fix they
        // got wrapped as `(() => { … })()` without `return`, dropping
        // the value to `null`. Post-fix they're treated as expressions
        // and wrapped with `return (…)`.
        let probes = [
            "Array.from(document.querySelectorAll('button')).filter(b => { return /accept/i.test(b.textContent); })",
            "[...document.querySelectorAll('a')].map(a => ({ text: a.textContent.trim(); href: a.href }))",
            "(() => { let total = 0; for (const node of document.querySelectorAll('p')) { total += node.textContent.length; } return total; })()",
        ];
        for probe in probes {
            let wrapped = wrap_user_expression(probe);
            assert!(
                wrapped.starts_with("(() => { return ("),
                "expression with nested-only semicolons should wrap as a value expression, got {wrapped}",
            );
        }

        // Top-level semicolons still mark the expression as a body
        // (multi-statement, agent expects to use `return` themselves).
        assert_eq!(
            wrap_user_expression("let x = 1; return x"),
            "(() => { let x = 1; return x\n})()"
        );

        // Strings containing semicolons must NOT trip the body marker.
        assert_eq!(
            wrap_user_expression("'a;b;c'.split(';')"),
            "(() => { return ('a;b;c'.split(';'))\n})()"
        );
    }

    #[tokio::test]
    async fn describe_route_returns_sabp_metadata() {
        let response = app(AppState::default())
            .oneshot(
                Request::builder()
                    .uri("/sabp/describe")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["protocol"], "SABP");
        let methods = payload["methods"].as_array().unwrap();
        for method in [
            "page.agentNext",
            "dialog.list",
            "dialog.setHandler",
            "clipboard.read",
            "clipboard.write",
            "page.windowOpens",
        ] {
            assert!(
                methods.iter().any(|candidate| candidate == method),
                "describe should advertise {method}"
            );
        }
    }

    #[tokio::test]
    async fn metrics_route_reports_in_memory_session_lifecycle() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_secs(123),
            max_sessions: 7,
            sweep_interval: Duration::from_secs(11),
        });
        {
            let mut first = EngineSession::new("first".to_string());
            first.load_html(
                "https://example.com/first",
                "<html><body>available content</body></html>",
            );
            state.insert_session("first".to_string(), first).await;
            let mut second = EngineSession::new("second".to_string());
            // The DataDome detector only fires on a real challenge URL or
            // a 403/429 with DataDome markers — body-only sniffing
            // produces too many false positives on cleared pages that
            // still embed DataDome's tracking pixel. Use the
            // interstitial URL pattern so the detector classifies this
            // session as a human-handoff DataDome challenge.
            second.load_html(
                "https://geo.captcha-delivery.com/captcha/?initialCid=session",
                "<html><body>DataDome challenge interstitial</body></html>",
            );
            state.insert_session("second".to_string(), second).await;
        }

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .uri("/metrics")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["service"], "steer-native");
        assert_eq!(payload["sessions"]["current"], json!(2));
        assert_eq!(payload["sessions"]["max"], json!(7));
        assert_eq!(payload["sessions"]["idleTtlSecs"], json!(123));
        assert_eq!(payload["sessions"]["sweepIntervalSecs"], json!(11));
        assert_eq!(payload["sessions"]["agentActions"]["continue"], json!(1));
        assert_eq!(
            payload["sessions"]["agentActions"]["human-handoff"],
            json!(1)
        );
        assert_eq!(payload["sessions"]["challengeTypes"]["none"], json!(1));
        assert_eq!(payload["sessions"]["challengeTypes"]["datadome"], json!(1));
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["runs"],
            json!(0)
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["lastRunAt"],
            json!(null)
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["removedTotal"],
            json!(0)
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["removedByReason"]["idleExpired"],
            json!(0)
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["removedByReason"]["pressureEvicted"],
            json!(0)
        );
        assert_eq!(payload["sessions"]["sweeper"]["runs"], json!(0));
        assert_eq!(payload["sessions"]["sweeper"]["lastRunAt"], json!(null));
        assert_eq!(payload["sessions"]["sweeper"]["removedTotal"], json!(0));
        assert_eq!(
            payload["sessions"]["sweeper"]["removedByReason"]["idleExpired"],
            json!(0)
        );
        assert_eq!(
            payload["sessions"]["sweeper"]["removedByReason"]["pressureEvicted"],
            json!(0)
        );
        assert_eq!(payload["rateLimit"]["limitPerMinute"], json!(300));
        assert_eq!(payload["rateLimit"]["windowSecs"], json!(60));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn lifecycle_metrics_record_idle_sweep_removals() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_millis(20),
            max_sessions: 0,
            sweep_interval: Duration::from_secs(60),
        });
        let mut session = EngineSession::new("idle-session".to_string());
        session.load_html("https://example.com/idle", "<html><body>idle</body></html>");
        state
            .insert_session("idle-session".to_string(), session)
            .await;

        tokio::time::sleep(Duration::from_millis(30)).await;

        assert_eq!(sweep_sessions(&state).await, 1);

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .uri("/metrics")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["runs"],
            json!(1)
        );
        assert!(
            payload["sessions"]["lifecycleEnforcement"]["lastRunAt"]
                .as_i64()
                .is_some(),
            "lifecycle enforcement should expose the last in-memory run timestamp"
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["removedTotal"],
            json!(1)
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["removedByReason"]["idleExpired"],
            json!(1)
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["removedByReason"]["pressureEvicted"],
            json!(0)
        );
        assert_eq!(payload["sessions"]["sweeper"]["runs"], json!(1));
        assert!(
            payload["sessions"]["sweeper"]["lastRunAt"]
                .as_i64()
                .is_some(),
            "sweeper should expose the last in-memory run timestamp"
        );
        assert_eq!(payload["sessions"]["sweeper"]["removedTotal"], json!(1));
        assert_eq!(
            payload["sessions"]["sweeper"]["removedByReason"]["idleExpired"],
            json!(1)
        );
        assert_eq!(
            payload["sessions"]["sweeper"]["removedByReason"]["pressureEvicted"],
            json!(0)
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn lifecycle_metrics_record_pressure_sweep_removals() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_secs(0),
            max_sessions: 1,
            sweep_interval: Duration::from_secs(60),
        });
        for session_id in ["first", "second"] {
            let mut session = EngineSession::new(session_id.to_string());
            session.load_html(
                &format!("https://example.com/{session_id}"),
                "<html><body>resident</body></html>",
            );
            state.insert_session(session_id.to_string(), session).await;
            tokio::time::sleep(Duration::from_millis(2)).await;
        }

        assert_eq!(sweep_sessions(&state).await, 1);

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .uri("/metrics")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["sessions"]["current"], json!(1));
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["runs"],
            json!(1)
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["removedTotal"],
            json!(1)
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["removedByReason"]["idleExpired"],
            json!(0)
        );
        assert_eq!(
            payload["sessions"]["lifecycleEnforcement"]["removedByReason"]["pressureEvicted"],
            json!(1)
        );
        assert_eq!(payload["sessions"]["sweeper"]["runs"], json!(1));
        assert_eq!(payload["sessions"]["sweeper"]["removedTotal"], json!(1));
        assert_eq!(
            payload["sessions"]["sweeper"]["removedByReason"]["idleExpired"],
            json!(0)
        );
        assert_eq!(
            payload["sessions"]["sweeper"]["removedByReason"]["pressureEvicted"],
            json!(1)
        );
    }

    #[tokio::test]
    async fn session_list_reports_inventory_without_refreshing_activity() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_secs(123),
            max_sessions: 7,
            sweep_interval: Duration::from_secs(11),
        });
        let mut first = EngineSession::new("first".to_string());
        first.load_html(
            "https://example.com/first",
            "<html><title>First</title><body>first</body></html>",
        );
        state.insert_session("first".to_string(), first).await;
        tokio::time::sleep(Duration::from_millis(2)).await;
        let mut second = EngineSession::new("second".to_string());
        second.load_html(
            "https://geo.captcha-delivery.com/captcha/?initialCid=second",
            "<html><title>Second</title><body>DataDome challenge interstitial</body></html>",
        );
        state.insert_session("second".to_string(), second).await;
        let first_before = state
            .session_handle("first")
            .await
            .unwrap()
            .lock()
            .await
            .session_state()
            .last_activity_at;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .uri("/sessions?limit=1&sort=oldest")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["count"], json!(2));
        assert_eq!(payload["matched"], json!(2));
        assert_eq!(payload["returned"], json!(1));
        assert_eq!(payload["truncated"], json!(true));
        assert_eq!(payload["sessions"][0]["sessionId"], json!("first"));
        assert_eq!(
            payload["sessions"][0]["currentUrl"],
            json!("https://example.com/first")
        );
        assert_eq!(payload["lifecycle"]["max"], json!(7));

        let filtered_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .uri("/sessions?agentAction=human-handoff&challengeType=datadome")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(filtered_response.status(), StatusCode::OK);
        let bytes = to_bytes(filtered_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["count"], json!(2));
        assert_eq!(payload["matched"], json!(1));
        assert_eq!(payload["returned"], json!(1));
        assert_eq!(payload["truncated"], json!(false));
        assert_eq!(payload["filters"]["agentActions"], json!(["human-handoff"]));
        assert_eq!(payload["filters"]["challengeTypes"], json!(["datadome"]));
        assert_eq!(payload["sessions"][0]["sessionId"], json!("second"));
        assert_eq!(
            payload["sessions"][0]["agentNext"]["action"],
            json!("human-handoff")
        );
        assert_eq!(payload["sessions"][0]["challengeType"], json!("datadome"));

        let sabp_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "session.list",
                            "params": {
                                "sort": "newest",
                                "limit": 1
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sabp_response.status(), StatusCode::OK);
        let bytes = to_bytes(sabp_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            payload["result"]["sessions"][0]["sessionId"],
            json!("second")
        );

        let first_after = state
            .session_handle("first")
            .await
            .unwrap()
            .lock()
            .await
            .session_state()
            .last_activity_at;
        assert_eq!(first_after, first_before);
    }

    #[tokio::test]
    async fn serve_with_shutdown_drains_server_and_sweeper() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let server = tokio::spawn(serve_with_shutdown(
            listener,
            AppState::default(),
            async move {
                let _ = shutdown_rx.await;
            },
        ));

        let health_url = format!("http://{addr}/health");
        let mut healthy = false;
        for _ in 0..50 {
            match reqwest::get(&health_url).await {
                Ok(response) if response.status().is_success() => {
                    healthy = true;
                    break;
                }
                _ => tokio::time::sleep(Duration::from_millis(20)).await,
            }
        }
        assert!(healthy, "native server did not become healthy");

        shutdown_tx.send(()).unwrap();
        let result = tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .expect("server did not shut down in time")
            .expect("server task panicked");
        result.expect("server returned an error");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn session_lifecycle_evicts_least_recently_active_session() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_secs(0),
            max_sessions: 1,
            sweep_interval: Duration::from_secs(60),
        });

        let first_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(first_response.status(), StatusCode::CREATED);
        let first_bytes = to_bytes(first_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let first_payload: Value = serde_json::from_slice(&first_bytes).unwrap();
        let first_id = first_payload["sessionId"].as_str().unwrap().to_string();

        tokio::time::sleep(Duration::from_millis(2)).await;

        let second_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(second_response.status(), StatusCode::CREATED);
        let second_bytes = to_bytes(second_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let second_payload: Value = serde_json::from_slice(&second_bytes).unwrap();
        let second_id = second_payload["sessionId"].as_str().unwrap().to_string();

        let sessions = state.sessions.read().await;
        assert_eq!(sessions.len(), 1);
        assert!(!sessions.contains_key(&first_id));
        assert!(sessions.contains_key(&second_id));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn session_lifecycle_enforces_max_when_in_flight_session_returns() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_secs(0),
            max_sessions: 1,
            sweep_interval: Duration::from_secs(60),
        });
        let mut resident = EngineSession::new("resident-session".to_string());
        resident.load_html(
            "https://example.com/resident",
            "<html><body>resident</body></html>",
        );
        state
            .insert_session("resident-session".to_string(), resident)
            .await;

        tokio::time::sleep(Duration::from_millis(2)).await;

        let mut returning = EngineSession::new("returning-session".to_string());
        returning.load_html(
            "https://example.com/returning",
            "<html><body>returning</body></html>",
        );
        state
            .insert_session("returning-session".to_string(), returning)
            .await;
        sweep_sessions_preserving(&state, Some("returning-session")).await;

        let ids = state.session_target_ids().await;
        assert_eq!(ids.len(), 1);
        assert!(!ids.contains(&"resident-session".to_string()));
        assert!(ids.contains(&"returning-session".to_string()));
    }

    #[tokio::test]
    async fn session_lifecycle_treats_observation_free_eval_as_activity() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_millis(100),
            max_sessions: 0,
            sweep_interval: Duration::from_secs(60),
        });
        let mut session = EngineSession::new("probe-session".to_string());
        session.load_html(
            "https://example.com/probe",
            "<html><body><input id='name' value='Ada'></body></html>",
        );
        state
            .insert_session("probe-session".to_string(), session)
            .await;

        tokio::time::sleep(Duration::from_millis(150)).await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "runtime.evaluate",
                            "params": {
                                "sessionId": "probe-session",
                                "expression": "return document.querySelector('#name').value",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        assert_eq!(sweep_sessions(&state).await, 0);
        assert!(state.sessions.read().await.contains_key("probe-session"));
    }

    #[tokio::test]
    async fn session_lifecycle_treats_read_only_agent_probes_as_activity() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_millis(100),
            max_sessions: 0,
            sweep_interval: Duration::from_secs(60),
        });
        let mut session = EngineSession::new("read-probe-session".to_string());
        session.load_html(
            "https://example.com/read-probe",
            "<html><body><button id='run'>Run</button></body></html>",
        );
        state
            .insert_session("read-probe-session".to_string(), session)
            .await;

        tokio::time::sleep(Duration::from_millis(150)).await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "computer.trace",
                            "params": {
                                "sessionId": "read-probe-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        assert_eq!(sweep_sessions(&state).await, 0);
        assert!(state
            .sessions
            .read()
            .await
            .contains_key("read-probe-session"));
    }

    #[tokio::test]
    async fn session_lifecycle_treats_runtime_diagnostics_as_activity() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_millis(100),
            max_sessions: 0,
            sweep_interval: Duration::from_secs(60),
        });
        let mut session = EngineSession::new("diagnostics-probe-session".to_string());
        session.load_html(
            "https://example.com/diagnostics-probe",
            "<html><body><script>console.warn('still active');</script></body></html>",
        );
        state
            .insert_session("diagnostics-probe-session".to_string(), session)
            .await;

        tokio::time::sleep(Duration::from_millis(150)).await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "runtime.diagnostics",
                            "params": {
                                "sessionId": "diagnostics-probe-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        assert_eq!(sweep_sessions(&state).await, 0);
        assert!(state
            .sessions
            .read()
            .await
            .contains_key("diagnostics-probe-session"));
    }

    #[tokio::test]
    async fn session_lifecycle_treats_side_channel_agent_probes_as_activity() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_millis(100),
            max_sessions: 0,
            sweep_interval: Duration::from_secs(60),
        });
        let mut session = EngineSession::new("side-channel-session".to_string());
        session.load_html(
            "https://example.com/popup",
            r#"<html><body><script>
                window.open("/oauth?provider=demo", "auth");
            </script></body></html>"#,
        );
        state
            .insert_session("side-channel-session".to_string(), session)
            .await;

        tokio::time::sleep(Duration::from_millis(150)).await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.windowOpens",
                            "params": {
                                "sessionId": "side-channel-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        assert_eq!(sweep_sessions(&state).await, 0);
        assert!(state
            .sessions
            .read()
            .await
            .contains_key("side-channel-session"));
    }

    #[tokio::test]
    async fn session_lifecycle_treats_rest_side_channel_probes_as_activity() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_millis(100),
            max_sessions: 0,
            sweep_interval: Duration::from_secs(60),
        });
        let mut session = EngineSession::new("rest-side-channel-active".to_string());
        session.load_html(
            "https://example.com/clipboard",
            "<html><body>clipboard side channel</body></html>",
        );
        session.clipboard_write("agent-state".to_string());
        state
            .insert_session("rest-side-channel-active".to_string(), session)
            .await;

        tokio::time::sleep(Duration::from_millis(150)).await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-side-channel-active/clipboard")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        assert_eq!(sweep_sessions(&state).await, 0);
        assert!(state
            .sessions
            .read()
            .await
            .contains_key("rest-side-channel-active"));
    }

    #[tokio::test]
    async fn session_lifecycle_treats_selective_visual_capture_as_activity() {
        let state = AppState::default().with_session_lifecycle(SessionLifecycleConfig {
            idle_ttl: Duration::from_millis(100),
            max_sessions: 0,
            sweep_interval: Duration::from_secs(60),
        });
        let mut session = EngineSession::new("visual-active-session".to_string());
        session.load_html(
            "https://example.com/visual",
            "<html><body><main style='width:200px;height:120px'>visual session</main></body></html>",
        );
        state
            .insert_session("visual-active-session".to_string(), session)
            .await;

        tokio::time::sleep(Duration::from_millis(150)).await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.visual",
                            "params": {
                                "sessionId": "visual-active-session",
                                "clip": {
                                    "x": 0,
                                    "y": 0,
                                    "width": 160,
                                    "height": 90
                                }
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        assert_eq!(sweep_sessions(&state).await, 0);
        assert!(state
            .sessions
            .read()
            .await
            .contains_key("visual-active-session"));
    }

    #[tokio::test]
    async fn session_create_returns_a_session_identifier() {
        let request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "session.create",
                    "params": {
                        "url": "https://example.com"
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let response = app(AppState::default()).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload["result"]["sessionId"].is_string());
    }

    #[tokio::test]
    async fn session_create_can_skip_initial_observation_snapshot() {
        let state = AppState::default();
        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "session.create",
                            "params": {
                                "url": "data:text/html,<title>skip-create</title><input id='name' value='Ada'>",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload["result"]["observation"].is_null());
        assert_eq!(
            payload["result"]["state"]["currentUrl"].as_str(),
            Some("data:text/html,<title>skip-create</title><input id='name' value='Ada'>")
        );
        let session_id = payload["result"]["sessionId"].as_str().unwrap();

        let eval_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "runtime.evaluate",
                            "params": {
                                "sessionId": session_id,
                                "expression": "return document.querySelector('#name').value",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(eval_response.status(), StatusCode::OK);

        let bytes = to_bytes(eval_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["result"]["value"], json!("Ada"));
    }

    #[tokio::test]
    async fn page_navigate_can_skip_observation_snapshot() {
        let state = AppState::default();
        let mut session = EngineSession::new("skip-nav-session".to_string());
        session.load_html(
            "data:text/html,<title>before</title>",
            "<html><head><title>before</title></head><body></body></html>",
        );
        state
            .insert_session("skip-nav-session".to_string(), session)
            .await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.navigate",
                            "params": {
                                "sessionId": "skip-nav-session",
                                "url": "data:text/html,<title>skip-nav</title><input id='name' value='Grace'>",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload["result"]["observation"].is_null());
        assert_eq!(
            payload["result"]["state"]["currentUrl"].as_str(),
            Some("data:text/html,<title>skip-nav</title><input id='name' value='Grace'>")
        );

        let eval_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "runtime.evaluate",
                            "params": {
                                "sessionId": "skip-nav-session",
                                "expression": "return document.querySelector('#name').value",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(eval_response.status(), StatusCode::OK);

        let bytes = to_bytes(eval_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["result"]["value"], json!("Grace"));
    }

    #[tokio::test]
    async fn page_retry_reuses_session_hints_without_observation() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let fixture = axum::Router::new().route(
            "/",
            axum::routing::get(|headers: axum::http::HeaderMap| async move {
                let cookie = headers
                    .get(axum::http::header::COOKIE)
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default();
                if cookie.contains("steer_retry_pass=1") {
                    let mut response_headers = axum::http::HeaderMap::new();
                    response_headers.insert(
                        axum::http::header::SERVER,
                        axum::http::HeaderValue::from_static("fixture-origin"),
                    );
                    return (
                        response_headers,
                        axum::response::Html(
                            "<!doctype html><title>Retry Passed</title><main><a href='/item'>Headphones result</a></main>",
                        ),
                    );
                }
                let mut response_headers = axum::http::HeaderMap::new();
                response_headers.insert(
                    axum::http::header::SERVER,
                    axum::http::HeaderValue::from_static("ebay-proxy-server"),
                );
                response_headers.insert(
                    axum::http::header::SET_COOKIE,
                    axum::http::HeaderValue::from_static(
                        "steer_retry_pass=1; Path=/; SameSite=Lax",
                    ),
                );
                response_headers.insert(
                    axum::http::HeaderName::from_static("accept-ch"),
                    axum::http::HeaderValue::from_static("Sec-CH-UA-Full"),
                );
                (
                    response_headers,
                    axum::response::Html(
                        r#"<!doctype html>
                        <title>Checking your browser</title>
                        <script src="https://ir.ebaystatic.com/rs/c/challenge--fixture.js"></script>
                        <script>pageName:'challengeGet'</script>"#,
                    ),
                )
            }),
        );
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, fixture)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });
        tokio::task::yield_now().await;

        let state = AppState::default();
        let url = format!("http://{addr}/");
        let create_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "session.create",
                            "params": {
                                "url": url,
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_response.status(), StatusCode::OK);
        let create_bytes = to_bytes(create_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let create_payload: Value = serde_json::from_slice(&create_bytes).unwrap();
        let session_id = create_payload["result"]["sessionId"]
            .as_str()
            .expect("session id");
        assert_eq!(
            create_payload["result"]["state"]["agentNext"]["action"],
            json!("backoff-retry")
        );
        assert!(create_payload["result"].get("observation").is_none());

        let retry_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "page.retry",
                            "params": {
                                "sessionId": session_id,
                                "url": url
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(retry_response.status(), StatusCode::OK);
        let retry_bytes = to_bytes(retry_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let retry_payload: Value = serde_json::from_slice(&retry_bytes).unwrap();
        assert!(retry_payload["result"].get("observation").is_none());
        assert_eq!(
            retry_payload["result"]["state"]["agentNext"]["action"],
            json!("continue")
        );

        let observe_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 3,
                            "method": "page.observe",
                            "params": {
                                "sessionId": session_id
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let observe_bytes = to_bytes(observe_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let observe_payload: Value = serde_json::from_slice(&observe_bytes).unwrap();
        assert!(observe_payload["result"]["observation"]["markdown"]
            .as_str()
            .unwrap_or_default()
            .contains("Headphones result"));

        let recover_state = AppState::default();
        let recover_create_response = app(recover_state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 4,
                            "method": "session.create",
                            "params": {
                                "url": url,
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let recover_create_bytes = to_bytes(recover_create_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let recover_create_payload: Value = serde_json::from_slice(&recover_create_bytes).unwrap();
        let recover_session_id = recover_create_payload["result"]["sessionId"]
            .as_str()
            .expect("recover session id");

        let recover_response = app(recover_state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 5,
                            "method": "page.recover",
                            "params": {
                                "sessionId": recover_session_id,
                                "url": url,
                                "maxRetries": 2,
                                "maxBackoffMs": 0
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let recover_bytes = to_bytes(recover_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let recover_payload: Value = serde_json::from_slice(&recover_bytes).unwrap();
        assert_eq!(recover_payload["result"]["recovered"], json!(true));
        assert_eq!(
            recover_payload["result"]["stopReason"],
            json!("content-ready")
        );
        assert_eq!(recover_payload["result"]["retries"], json!(1));
        assert_eq!(
            recover_payload["result"]["attempts"][0]["action"],
            json!("backoff-retry")
        );
        assert_eq!(
            recover_payload["result"]["attempts"][1]["action"],
            json!("continue")
        );
        assert!(recover_payload["result"].get("observation").is_none());

        let _ = shutdown_tx.send(());
        let _ = tokio::time::timeout(Duration::from_secs(1), handle).await;
    }

    #[tokio::test]
    async fn page_retry_without_real_current_url_preserves_session() {
        let state = AppState::default();
        state
            .insert_session(
                "blank-retry-session".to_string(),
                EngineSession::new("blank-retry-session".to_string()),
            )
            .await;

        let retry_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.retry",
                            "params": {
                                "sessionId": "blank-retry-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(retry_response.status(), StatusCode::OK);
        let bytes = to_bytes(retry_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["error"]["code"], json!(-32602));
        assert_eq!(
            payload["error"]["message"],
            json!("Missing retry URL and session has no current URL")
        );

        let state_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "session.get",
                            "params": {
                                "sessionId": "blank-retry-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(state_response.status(), StatusCode::OK);
        let bytes = to_bytes(state_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            payload["result"]["state"]["currentUrl"],
            json!("about:blank")
        );
    }

    #[tokio::test]
    async fn session_create_seed_selects_deterministic_fingerprint_profile() {
        let state = AppState::default();
        let seeded_profile = select_profile(1);
        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "session.create",
                            "params": {
                                "url": "data:text/html,<title>seeded</title>",
                                "seed": 1
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let session_id = payload["result"]["sessionId"].as_str().unwrap();

        let eval_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "runtime.evaluate",
                            "params": {
                                "sessionId": session_id,
                                "expression": "return navigator.userAgent",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(eval_response.status(), StatusCode::OK);

        let bytes = to_bytes(eval_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["result"]["value"], json!(seeded_profile.user_agent));
    }

    #[tokio::test]
    async fn rest_session_create_seed_selects_deterministic_fingerprint_profile() {
        let state = AppState::default();
        let seeded_profile = select_profile(2);
        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": "data:text/html,<title>seeded-rest</title>",
                            "seed": 2
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let session_id = payload["sessionId"].as_str().unwrap();

        let handle = state
            .session_handle(session_id)
            .await
            .expect("seeded REST session should be retained");
        let mut session = handle.lock().await;
        assert_eq!(
            session.evaluate("navigator.userAgent"),
            json!(seeded_profile.user_agent)
        );
    }

    #[tokio::test]
    async fn session_create_applies_extra_headers_for_rest_and_sabp() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let fixture = axum::Router::new().route(
            "/",
            axum::routing::get(|headers: axum::http::HeaderMap| async move {
                let probe_header = headers
                    .get("x-agent-probe")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or("missing");
                axum::response::Html(format!(
                    "<!doctype html><title>Session header fixture</title><body>session header {probe_header}</body>",
                ))
            }),
        );
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, fixture)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });
        tokio::task::yield_now().await;

        let url = format!("http://{addr}/");
        let state = AppState::default();
        let rest_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": url,
                            "headers": {
                                "x-agent-probe": "rest-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_response.status(), StatusCode::CREATED);
        let bytes = to_bytes(rest_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload["observation"]["markdown"]
            .as_str()
            .unwrap_or_default()
            .contains("session header rest-session"));

        let sabp_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "session.create",
                            "params": {
                                "url": url,
                                "headers": {
                                    "x-agent-probe": "sabp-session"
                                }
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sabp_response.status(), StatusCode::OK);
        let bytes = to_bytes(sabp_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload["result"]["observation"]["markdown"]
            .as_str()
            .unwrap_or_default()
            .contains("session header sabp-session"));

        let _ = shutdown_tx.send(());
        let _ = tokio::time::timeout(Duration::from_secs(1), handle).await;
    }

    #[tokio::test]
    async fn session_headers_update_applies_to_later_rest_and_sabp_navigation() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let fixture = axum::Router::new().route(
            "/",
            axum::routing::get(|headers: axum::http::HeaderMap| async move {
                let probe_header = headers
                    .get("x-agent-probe")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or("missing");
                axum::response::Html(format!(
                    "<!doctype html><title>Header update fixture</title><body>header update {probe_header}</body>",
                ))
            }),
        );
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, fixture)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });
        tokio::task::yield_now().await;

        let url = format!("http://{addr}/");
        let state = AppState::default();
        let rest_create = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({ "includeObservation": false })).unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_create.status(), StatusCode::CREATED);
        let bytes = to_bytes(rest_create.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let rest_session_id = payload["sessionId"].as_str().unwrap();

        let rest_headers = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/sessions/{rest_session_id}/headers"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "headers": {
                                "x-agent-probe": "rest-updated"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_headers.status(), StatusCode::OK);

        let rest_nav = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/sessions/{rest_session_id}/navigate"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({ "url": url })).unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_nav.status(), StatusCode::OK);
        let bytes = to_bytes(rest_nav.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload["observation"]["markdown"]
            .as_str()
            .unwrap_or_default()
            .contains("header update rest-updated"));

        let sabp_create = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "session.create",
                            "params": {
                                "url": "data:text/html,<title>headers</title>",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sabp_create.status(), StatusCode::OK);
        let bytes = to_bytes(sabp_create.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let sabp_session_id = payload["result"]["sessionId"].as_str().unwrap();

        let sabp_headers = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "network.setExtraHTTPHeaders",
                            "params": {
                                "sessionId": sabp_session_id,
                                "headers": {
                                    "x-agent-probe": "sabp-updated"
                                }
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sabp_headers.status(), StatusCode::OK);

        let sabp_nav = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 3,
                            "method": "page.navigate",
                            "params": {
                                "sessionId": sabp_session_id,
                                "url": url
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sabp_nav.status(), StatusCode::OK);
        let bytes = to_bytes(sabp_nav.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload["result"]["observation"]["markdown"]
            .as_str()
            .unwrap_or_default()
            .contains("header update sabp-updated"));

        let _ = shutdown_tx.send(());
        let _ = tokio::time::timeout(Duration::from_secs(1), handle).await;
    }

    #[tokio::test]
    async fn cdp_http_round_trip_controls_native_session_without_visual_capture() {
        let state = AppState::default();
        let create = post_cdp(
            state.clone(),
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "Target.createTarget",
                "params": { "url": "about:blank" }
            }),
        )
        .await;
        assert!(create["result"]["targetId"].is_string());

        let evaluate = post_cdp(
            state.clone(),
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "Runtime.evaluate",
                "params": {
                    "expression": "(document.body.innerHTML = '<button id=\"run-action\" type=\"button\">Run</button>', document.title = 'CDP Native', document.title)",
                    "returnByValue": true
                }
            }),
        )
        .await;
        assert_eq!(evaluate["result"]["result"]["value"], json!("CDP Native"));

        let document = post_cdp(
            state.clone(),
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "DOM.getDocument",
                "params": { "depth": 1 }
            }),
        )
        .await;
        assert_eq!(document["result"]["root"]["nodeId"], json!(1));

        let query = post_cdp(
            state.clone(),
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "DOM.querySelector",
                "params": { "nodeId": 1, "selector": "#run-action" }
            }),
        )
        .await;
        let node_id = query["result"]["nodeId"].as_u64().unwrap_or_default();
        assert!(node_id > 2);

        let outer_html = post_cdp(
            state,
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "DOM.getOuterHTML",
                "params": { "nodeId": node_id }
            }),
        )
        .await;
        assert!(outer_html["result"]["outerHTML"]
            .as_str()
            .unwrap_or_default()
            .contains("run-action"));
    }

    #[tokio::test]
    async fn page_act_round_trip_mutates_dom_for_fixture_session() {
        let state = AppState::default();
        let mut session = EngineSession::new("fixture-session".to_string());
        session.load_html(
            "https://example.com/fixture",
            r#"
            <html>
              <body>
                <button id="run-action" type="button">Run</button>
                <output id="status">Waiting</output>
                <script>
                  document.querySelector('#run-action').addEventListener('click', function () {
                    document.querySelector('#status').textContent = 'Clicked';
                    document.body.setAttribute('data-clicked', 'yes');
                  });
                </script>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("fixture-session".to_string(), session)
            .await;

        let request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "page.act",
                    "params": {
                        "sessionId": "fixture-session",
                        "action": {
                            "type": "click",
                            "target": { "kind": "css", "value": "#run-action" }
                        }
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let response = app(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload["result"]["result"]["html"]
            .as_str()
            .unwrap_or_default()
            .contains("data-clicked=\"yes\""));
        assert_eq!(
            payload["result"]["state"]["agentNext"]["action"],
            json!("continue")
        );
        assert!(payload["result"]["observation"]["markdown"]
            .as_str()
            .unwrap_or_default()
            .contains("Clicked"));
    }

    #[tokio::test]
    async fn page_act_can_skip_observation_snapshot() {
        let state = AppState::default();
        let mut session = EngineSession::new("fast-act-session".to_string());
        session.load_html(
            "https://example.com/fast-act",
            r#"
            <html>
              <body>
                <input id="name" value="">
              </body>
            </html>
            "#,
        );
        state
            .insert_session("fast-act-session".to_string(), session)
            .await;

        let act_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "page.act",
                    "params": {
                        "sessionId": "fast-act-session",
                        "includeObservation": false,
                        "action": {
                            "type": "fill",
                            "target": { "kind": "css", "value": "#name" },
                            "value": "Ada"
                        }
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let act_response = app(state.clone()).oneshot(act_request).await.unwrap();
        assert_eq!(act_response.status(), StatusCode::OK);

        let act_bytes = to_bytes(act_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let act_payload: Value = serde_json::from_slice(&act_bytes).unwrap();
        assert_eq!(act_payload["result"]["result"]["ok"], json!(true));
        assert_eq!(
            act_payload["result"]["state"]["agentNext"]["action"],
            json!("continue")
        );
        assert!(act_payload["result"]["observation"].is_null());

        let eval_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "runtime.evaluate",
                    "params": {
                        "sessionId": "fast-act-session",
                        "expression": "document.querySelector('#name').value"
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let eval_response = app(state).oneshot(eval_request).await.unwrap();
        assert_eq!(eval_response.status(), StatusCode::OK);
        let eval_bytes = to_bytes(eval_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let eval_payload: Value = serde_json::from_slice(&eval_bytes).unwrap();
        assert_eq!(eval_payload["result"]["value"], json!("Ada"));
    }

    #[tokio::test]
    async fn page_act_batch_returns_one_final_observation() {
        let state = AppState::default();
        let mut session = EngineSession::new("batch-act-session".to_string());
        session.load_html(
            "https://example.com/batch-act",
            r#"
            <html>
              <body>
                <input id="name" value="">
                <input id="agree" type="checkbox">
                <select id="choice">
                  <option value="a">A</option>
                  <option value="b">B</option>
                </select>
                <output id="status">empty</output>
                <script>
                  function update() {
                    status.textContent = name.value + ':' + agree.checked + ':' + choice.value;
                  }
                  name.addEventListener('input', update);
                  agree.addEventListener('change', update);
                  choice.addEventListener('change', update);
                </script>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("batch-act-session".to_string(), session)
            .await;

        let request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "page.actBatch",
                    "params": {
                        "sessionId": "batch-act-session",
                        "actions": [
                            {
                                "type": "fill",
                                "target": { "kind": "css", "value": "#name" },
                                "value": "Ada"
                            },
                            {
                                "type": "check",
                                "target": { "kind": "css", "value": "#agree" }
                            },
                            {
                                "type": "select",
                                "target": { "kind": "css", "value": "#choice" },
                                "value": "b"
                            }
                        ]
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let response = app(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["result"]["result"]["actions"], json!(3));
        assert_eq!(payload["result"]["result"]["dispatched"], json!(3));
        assert_eq!(
            payload["result"]["state"]["agentNext"]["action"],
            json!("continue")
        );
        assert!(payload["result"]["observation"]["markdown"]
            .as_str()
            .unwrap_or_default()
            .contains("Ada:true:b"));
    }

    #[tokio::test]
    async fn runtime_evaluate_round_trip_uses_rehydrated_v8_runtime() {
        let state = AppState::default();
        let mut session = EngineSession::new("eval-session".to_string());
        session.load_html(
            "https://example.com/eval",
            r#"
            <html>
              <body>
                <script>
                  window.answer = 41 + 1;
                </script>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("eval-session".to_string(), session)
            .await;

        let request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "runtime.evaluate",
                    "params": {
                        "sessionId": "eval-session",
                        "expression": "navigator.userAgent.includes('Chrome/') && document.querySelector('body') !== null"
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let response = app(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["result"]["value"], json!(true));
    }

    #[tokio::test]
    async fn runtime_diagnostics_returns_console_and_script_errors_without_observation() {
        let state = AppState::default();
        let mut session = EngineSession::new("diagnostics-session".to_string());
        session.load_html(
            "https://example.com/diagnostics",
            r#"
            <html>
              <body>
                <script>
                  console.warn("agent-visible warning");
                  throw new Error("diagnostic boom");
                </script>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("diagnostics-session".to_string(), session)
            .await;

        let request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "runtime.diagnostics",
                    "params": {
                        "sessionId": "diagnostics-session"
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let response = app(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let result = &payload["result"];
        assert!(result.get("observation").is_none());
        assert!(result["console"]
            .as_array()
            .map(|entries| entries.iter().any(|entry| {
                entry["message"]
                    .as_str()
                    .unwrap_or_default()
                    .contains("agent-visible warning")
            }))
            .unwrap_or(false));
        assert!(result["scriptErrors"]
            .as_array()
            .map(|entries| entries.iter().any(|entry| {
                entry["message"]
                    .as_str()
                    .unwrap_or_default()
                    .contains("diagnostic boom")
            }))
            .unwrap_or(false));
        assert!(result["pendingResources"].as_array().is_some());
    }

    #[tokio::test]
    async fn runtime_diagnostics_surfaces_challenge_without_observation() {
        let state = AppState::default();
        state
            .insert_session(
                "challenge-diagnostics-session".to_string(),
                datadome_challenge_session("challenge-diagnostics-session"),
            )
            .await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "runtime.diagnostics",
                            "params": {
                                "sessionId": "challenge-diagnostics-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let result = &payload["result"];
        assert!(result.get("observation").is_none());
        assert_eq!(result["challenge"]["detected"], json!(true));
        assert_eq!(result["challenge"]["type"], json!("datadome"));
        assert_eq!(result["challenge"]["requiresHuman"], json!(true));
        assert_eq!(result["challenge"]["retryable"], json!(false));
        assert_eq!(
            result["challenge"]["recommendedAction"],
            json!("human-handoff")
        );
        assert_eq!(result["agentNext"]["action"], json!("human-handoff"));
        assert_eq!(result["agentNext"]["requiresHuman"], json!(true));
        assert_eq!(result["agentNext"]["contentUsable"], json!(false));
        assert_eq!(
            result["challenge"]["handoff"],
            json!("human-or-external-solver")
        );
        assert_eq!(result["challenge"]["contentUsable"], json!(false));
        assert_eq!(result["challenge"]["visualRecommended"], json!(true));
    }

    fn datadome_challenge_session(session_id: &str) -> EngineSession {
        let mut session = EngineSession::new(session_id.to_string());
        session.load_html(
            "https://www.etsy.com/search?q=ceramic+mug",
            r#"
            <html>
              <head><title>etsy.com</title></head>
              <body>
                <main>
                  <h1>Verify you are human</h1>
                  <script>var dd = { host: "geo.captcha-delivery.com" };</script>
                  <iframe src="https://geo.captcha-delivery.com/captcha/"></iframe>
                </main>
              </body>
            </html>
            "#,
        );
        let mut response_headers = BTreeMap::new();
        response_headers.insert("server".to_string(), vec!["DataDome".to_string()]);
        response_headers.insert("x-datadome".to_string(), vec!["protected".to_string()]);
        session.append_network_entry(NetworkEntry {
            url: "https://www.etsy.com/search?q=ceramic+mug".to_string(),
            method: "GET".to_string(),
            status: 403,
            resource_type: Some("Document".to_string()),
            response_headers,
            ..NetworkEntry::default()
        });
        session
    }

    #[tokio::test]
    async fn page_challenge_handoff_includes_visual_for_human_challenge_without_observation() {
        let state = AppState::default();
        state
            .insert_session(
                "challenge-handoff-session".to_string(),
                datadome_challenge_session("challenge-handoff-session"),
            )
            .await;

        let response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.challengeHandoff",
                            "params": {
                                "sessionId": "challenge-handoff-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let result = &payload["result"];
        assert!(result.get("observation").is_none());
        assert_eq!(result["agentNext"]["action"], json!("human-handoff"));
        assert_eq!(result["challenge"]["type"], json!("datadome"));
        assert_eq!(result["handoff"]["required"], json!(true));
        assert_eq!(result["handoff"]["kind"], json!("human"));
        assert_eq!(
            result["handoff"]["resumeHint"],
            json!("after-human-review-call-page-observe-or-page-retry")
        );
        assert_eq!(
            result["handoff"]["resumeMethod"],
            json!("page.observe-or-page.retry")
        );
        assert_eq!(result["handoff"]["retryAfterMs"], json!(null));
        assert_eq!(result["handoff"]["retryAt"], json!(null));
        assert_eq!(result["handoff"]["visualIncluded"], json!(true));
        let visual = &result["visual"];
        assert_eq!(visual["capture"]["width"], json!(1280));
        assert_eq!(visual["capture"]["height"], json!(720));
        assert!(visual["png"].as_str().unwrap_or_default().len() > 100);
    }

    fn status_200_akamai_challenge_session(session_id: &str) -> EngineSession {
        let mut session = EngineSession::new(session_id.to_string());
        session.load_html(
            "https://www.ebay.com/splashui/challenge?ap=1",
            r#"
            <html>
              <head><title>Checking your browser</title></head>
              <body>
                <script src="https://ir.ebaystatic.com/rs/c/challenge--ztYv1eD.js"></script>
                <script>pageName:'challengeGet'</script>
              </body>
            </html>
            "#,
        );
        let mut response_headers = BTreeMap::new();
        response_headers.insert("server".to_string(), vec!["ebay-proxy-server".to_string()]);
        response_headers.insert("accept-ch".to_string(), vec!["Sec-CH-UA-Full".to_string()]);
        session.append_network_entry(NetworkEntry {
            url: "https://www.ebay.com/splashui/challenge?ap=1".to_string(),
            method: "GET".to_string(),
            status: 200,
            resource_type: Some("Document".to_string()),
            response_headers,
            ..NetworkEntry::default()
        });
        session
    }

    #[tokio::test]
    async fn sabp_surfaces_retryable_akamai_interstitial_without_observation() {
        let state = AppState::default();
        state
            .insert_session(
                "akamai-challenge-session".to_string(),
                status_200_akamai_challenge_session("akamai-challenge-session"),
            )
            .await;

        let diagnostics_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "runtime.diagnostics",
                            "params": {
                                "sessionId": "akamai-challenge-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(diagnostics_response.status(), StatusCode::OK);

        let diagnostics_bytes = to_bytes(diagnostics_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let diagnostics_payload: Value = serde_json::from_slice(&diagnostics_bytes).unwrap();
        let diagnostics = &diagnostics_payload["result"];
        assert!(diagnostics.get("observation").is_none());
        assert_eq!(diagnostics["challenge"]["detected"], json!(true));
        assert_eq!(diagnostics["challenge"]["type"], json!("akamai"));
        assert_eq!(
            diagnostics["challenge"]["reason"],
            json!("akamai-challenge-document")
        );
        assert_eq!(diagnostics["challenge"]["status"], json!(200));
        assert_eq!(diagnostics["challenge"]["requiresHuman"], json!(false));
        assert_eq!(diagnostics["challenge"]["retryable"], json!(true));
        assert_eq!(
            diagnostics["challenge"]["recommendedAction"],
            json!("backoff-retry")
        );
        assert_eq!(
            diagnostics["challenge"]["handoff"],
            json!("backoff-and-retry-or-human-review")
        );
        assert_eq!(diagnostics["challenge"]["contentUsable"], json!(false));
        assert_eq!(diagnostics["challenge"]["retryAfterMs"], json!(15_000));
        assert_eq!(diagnostics["challenge"]["visualRecommended"], json!(false));
        assert_eq!(diagnostics["agentNext"]["action"], json!("backoff-retry"));
        assert_eq!(diagnostics["agentNext"]["challengeType"], json!("akamai"));
        assert_eq!(diagnostics["agentNext"]["retryAfterMs"], json!(15_000));

        let agent_state_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "page.agentState",
                            "params": {
                                "sessionId": "akamai-challenge-session",
                                "limit": 1
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(agent_state_response.status(), StatusCode::OK);

        let agent_state_bytes = to_bytes(agent_state_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let agent_state_payload: Value = serde_json::from_slice(&agent_state_bytes).unwrap();
        let agent_state = &agent_state_payload["result"];
        assert!(agent_state.get("observation").is_none());
        assert!(agent_state.get("visual").is_none());
        assert_eq!(agent_state["challenge"]["detected"], json!(true));
        assert_eq!(agent_state["challenge"]["type"], json!("akamai"));
        assert_eq!(agent_state["challenge"]["requiresHuman"], json!(false));
        assert_eq!(agent_state["challenge"]["retryable"], json!(true));
        assert_eq!(
            agent_state["challenge"]["recommendedAction"],
            json!("backoff-retry")
        );
        assert_eq!(
            agent_state["challenge"]["handoff"],
            json!("backoff-and-retry-or-human-review")
        );
        assert_eq!(agent_state["challenge"]["contentUsable"], json!(false));
        assert_eq!(agent_state["challenge"]["retryAfterMs"], json!(15_000));
        assert_eq!(agent_state["agentNext"]["action"], json!("backoff-retry"));
        assert_eq!(agent_state["agentNext"]["challengeType"], json!("akamai"));
        assert_eq!(agent_state["agentNext"]["retryAfterMs"], json!(15_000));

        let next_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 3,
                            "method": "page.agentNext",
                            "params": {
                                "sessionId": "akamai-challenge-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(next_response.status(), StatusCode::OK);
        let next_bytes = to_bytes(next_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let next_payload: Value = serde_json::from_slice(&next_bytes).unwrap();
        let next = &next_payload["result"];
        assert!(next.get("observation").is_none());
        assert!(next.get("visual").is_none());
        assert_eq!(next["agentNext"]["action"], json!("backoff-retry"));
        assert_eq!(next["agentNext"]["challengeType"], json!("akamai"));
        assert_eq!(next["challenge"]["type"], json!("akamai"));
    }

    #[tokio::test]
    async fn page_agent_state_returns_semantic_state_without_observation_or_visual() {
        let state = AppState::default();
        let mut session = EngineSession::new("agent-state-session".to_string());
        session.load_html(
            "https://example.com/agent-state",
            r#"
            <html>
              <head><title>Agent State</title></head>
              <body>
                <a id="docs" href="/docs">Docs</a>
                <form id="search" action="/search" method="get">
                  <input id="query" name="q" placeholder="Search">
                  <button id="go">Go</button>
                </form>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("agent-state-session".to_string(), session)
            .await;

        let response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.agentState",
                            "params": {
                                "sessionId": "agent-state-session",
                                "limit": 4
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let result = &payload["result"];
        assert!(result.get("observation").is_none());
        assert!(result.get("visual").is_none());
        assert_eq!(result["title"], json!("Agent State"));
        assert_eq!(result["counts"]["forms"], json!(1));
        assert_eq!(
            result["links"][0]["href"],
            json!("https://example.com/docs")
        );
        assert_eq!(result["controls"][0]["selector"], json!("#docs"));
        assert_eq!(result["dom"]["syncAttempted"], json!(false));
        assert_eq!(result["agentNext"]["action"], json!("continue"));
        assert_eq!(result["agentNext"]["contentUsable"], json!(true));
    }

    #[tokio::test]
    async fn agent_next_returns_continue_for_normal_content_without_observation() {
        let state = AppState::default();
        let mut session = EngineSession::new("normal-next-session".to_string());
        session.load_html(
            "https://example.com/normal-next",
            r#"
            <html>
              <head><title>Normal Content</title></head>
              <body><main><a href="/docs">Docs</a></main></body>
            </html>
            "#,
        );
        state
            .insert_session("normal-next-session".to_string(), session)
            .await;

        let sabp_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.agentNext",
                            "params": {
                                "sessionId": "normal-next-session"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sabp_response.status(), StatusCode::OK);
        let sabp_bytes = to_bytes(sabp_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let sabp_payload: Value = serde_json::from_slice(&sabp_bytes).unwrap();
        let sabp_result = &sabp_payload["result"];
        assert!(sabp_result.get("observation").is_none());
        assert!(sabp_result.get("visual").is_none());
        assert_eq!(sabp_result["challenge"], json!(null));
        assert_eq!(sabp_result["agentNext"]["action"], json!("continue"));
        assert_eq!(sabp_result["agentNext"]["contentUsable"], json!(true));
        assert_eq!(
            sabp_result["agentNext"]["hydration"]["status"],
            json!("settled")
        );

        let rest_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/normal-next-session/next")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_response.status(), StatusCode::OK);
        let rest_bytes = to_bytes(rest_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let rest_payload: Value = serde_json::from_slice(&rest_bytes).unwrap();
        assert!(rest_payload.get("observation").is_none());
        assert!(rest_payload.get("visual").is_none());
        assert_eq!(rest_payload["challenge"], json!(null));
        assert_eq!(rest_payload["agentNext"]["action"], json!("continue"));
        assert_eq!(rest_payload["agentNext"]["contentUsable"], json!(true));
        assert_eq!(
            rest_payload["agentNext"]["hydration"]["status"],
            json!("settled")
        );
    }

    #[tokio::test]
    async fn page_resolve_returns_locator_matches_without_observation() {
        let state = AppState::default();
        let mut session = EngineSession::new("resolve-session".to_string());
        session.load_html(
            "https://example.com/resolve",
            r#"
            <html>
              <head><title>Resolve</title></head>
              <body>
                <button id="save" aria-label="Save changes"></button>
                <input id="query" name="q" placeholder="Search products">
                <a id="docs" href="/docs">Docs</a>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("resolve-session".to_string(), session)
            .await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.resolve",
                            "params": {
                                "sessionId": "resolve-session",
                                "kind": "text",
                                "value": "save changes"
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let matches = payload["result"]["matches"].as_array().expect("matches");
        assert!(matches
            .iter()
            .any(|entry| entry["selector"] == json!("#save")));
        assert!(payload["result"].get("observation").is_none());
        assert!(payload["result"].get("visual").is_none());
        assert_eq!(
            payload["result"]["state"]["agentNext"]["action"],
            json!("continue")
        );

        let rest_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/resolve-session/resolve")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "kind": "placeholder",
                            "value": "Search products"
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_response.status(), StatusCode::OK);
        let rest_bytes = to_bytes(rest_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let rest_payload: Value = serde_json::from_slice(&rest_bytes).unwrap();
        assert!(rest_payload["matches"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["selector"] == json!("#query")));
        assert!(rest_payload.get("observation").is_none());
    }

    #[tokio::test]
    async fn page_act_resolves_semantic_targets_before_dispatch() {
        let state = AppState::default();
        let mut session = EngineSession::new("semantic-action-session".to_string());
        session.load_html(
            "https://example.com/semantic-action",
            r#"
            <html>
              <body>
                <button id="save" aria-label="Save changes" onclick="window.saved = (window.saved || 0) + 1">Save</button>
                <button id="cancel" aria-label="Cancel changes" onclick="window.cancelled = (window.cancelled || 0) + 1">Cancel</button>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("semantic-action-session".to_string(), session)
            .await;

        let sabp_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.act",
                            "params": {
                                "sessionId": "semantic-action-session",
                                "includeObservation": false,
                                "action": {
                                    "type": "click",
                                    "target": { "kind": "text", "value": "save changes" }
                                }
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sabp_response.status(), StatusCode::OK);
        let sabp_bytes = to_bytes(sabp_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let sabp_payload: Value = serde_json::from_slice(&sabp_bytes).unwrap();
        assert_eq!(sabp_payload["result"]["result"]["ok"], json!(true));
        assert!(sabp_payload["result"].get("observation").is_none());

        let rest_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/semantic-action-session/interact")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "type": "click",
                            "target": { "kind": "text", "value": "cancel changes" },
                            "includeObservation": false
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_response.status(), StatusCode::OK);
        let rest_bytes = to_bytes(rest_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let rest_payload: Value = serde_json::from_slice(&rest_bytes).unwrap();
        assert_eq!(rest_payload["result"]["ok"], json!(true));
        assert!(rest_payload.get("observation").is_none());

        let evaluate_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "runtime.evaluate",
                            "params": {
                                "sessionId": "semantic-action-session",
                                "expression": "({ saved: window.saved || 0, cancelled: window.cancelled || 0 })",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(evaluate_response.status(), StatusCode::OK);
        let evaluate_bytes = to_bytes(evaluate_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let evaluate_payload: Value = serde_json::from_slice(&evaluate_bytes).unwrap();
        assert_eq!(evaluate_payload["result"]["value"]["saved"], json!(1));
        assert_eq!(evaluate_payload["result"]["value"]["cancelled"], json!(1));
    }

    #[tokio::test]
    async fn page_wait_for_returns_readiness_without_observation_by_default() {
        let state = AppState::default();
        let mut session = EngineSession::new("wait-session".to_string());
        session.load_html(
            "https://example.com/wait",
            r#"
            <html>
              <head><title>Wait</title></head>
              <body>
                <main id="ready">Ready</main>
                <button id="save" aria-label="Save changes">Save</button>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("wait-session".to_string(), session)
            .await;

        let sabp_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.waitFor",
                            "params": {
                                "sessionId": "wait-session",
                                "selector": "#ready",
                                "timeoutMs": 0
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sabp_response.status(), StatusCode::OK);
        let sabp_bytes = to_bytes(sabp_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let sabp_payload: Value = serde_json::from_slice(&sabp_bytes).unwrap();
        assert_eq!(sabp_payload["result"]["ready"], json!(true));
        assert_eq!(sabp_payload["result"]["timedOut"], json!(false));
        assert_eq!(
            sabp_payload["result"]["condition"]["kind"],
            json!("selector")
        );
        assert!(sabp_payload["result"].get("observation").is_none());
        assert_eq!(
            sabp_payload["result"]["state"]["agentNext"]["action"],
            json!("continue")
        );

        let rest_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/wait-session/wait")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "expression": "document.querySelector('#save')?.getAttribute('aria-label') === 'Save changes'",
                            "timeoutMs": 0
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_response.status(), StatusCode::OK);
        let rest_bytes = to_bytes(rest_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let rest_payload: Value = serde_json::from_slice(&rest_bytes).unwrap();
        assert_eq!(rest_payload["ready"], json!(true));
        assert_eq!(rest_payload["condition"]["kind"], json!("expression"));
        assert!(rest_payload.get("observation").is_none());

        let timeout_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/wait-session/wait")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "selector": "#missing",
                            "timeoutMs": 0
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(timeout_response.status(), StatusCode::OK);
        let timeout_bytes = to_bytes(timeout_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let timeout_payload: Value = serde_json::from_slice(&timeout_bytes).unwrap();
        assert_eq!(timeout_payload["ready"], json!(false));
        assert_eq!(timeout_payload["timedOut"], json!(true));
        assert!(timeout_payload.get("observation").is_none());
    }

    #[tokio::test]
    async fn process_pending_scripts_can_skip_observation_snapshot() {
        let state = AppState::default();
        let mut session = EngineSession::new("pending-fast-session".to_string());
        session.load_html(
            "https://example.com/pending-fast",
            r#"
            <html>
              <head><title>Pending Fast Path</title></head>
              <body><main>Ready</main></body>
            </html>
            "#,
        );
        state
            .insert_session("pending-fast-session".to_string(), session)
            .await;

        let sabp_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.processPendingScripts",
                            "params": {
                                "sessionId": "pending-fast-session",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sabp_response.status(), StatusCode::OK);
        let sabp_bytes = to_bytes(sabp_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let sabp_payload: Value = serde_json::from_slice(&sabp_bytes).unwrap();
        let sabp_result = &sabp_payload["result"];
        assert_eq!(sabp_result["drained"], json!(0));
        assert!(sabp_result.get("observation").is_none());
        assert!(sabp_result.get("visual").is_none());
        assert_eq!(
            sabp_result["state"]["agentNext"]["action"],
            json!("continue")
        );

        let rest_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/pending-fast-session/process-pending-scripts")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({ "includeObservation": false })).unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_response.status(), StatusCode::OK);
        let rest_bytes = to_bytes(rest_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let rest_payload: Value = serde_json::from_slice(&rest_bytes).unwrap();
        assert_eq!(rest_payload["drained"], json!(0));
        assert!(rest_payload.get("observation").is_none());
        assert!(rest_payload.get("visual").is_none());
        assert_eq!(
            rest_payload["state"]["agentNext"]["action"],
            json!("continue")
        );
    }

    #[tokio::test]
    async fn rest_session_evaluate_defaults_to_no_observation_and_accepts_bare_expression() {
        let state = AppState::default();
        let mut session = EngineSession::new("rest-eval-session".to_string());
        session.load_html(
            "https://example.com/rest-eval",
            r#"
            <html>
              <head><title>REST Eval</title></head>
              <body><input id="name" value="Ada"></body>
            </html>
            "#,
        );
        state
            .insert_session("rest-eval-session".to_string(), session)
            .await;

        let response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/rest-eval-session/evaluate")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "expression": "document.querySelector('#name').value"
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["value"], json!("Ada"));
        assert!(payload.get("observation").is_none());
        assert!(payload.get("visual").is_none());
        assert_eq!(payload["state"]["agentNext"]["action"], json!("continue"));
    }

    #[tokio::test]
    async fn page_extract_returns_structured_data_without_observation_by_default() {
        let state = AppState::default();
        let mut session = EngineSession::new("extract-session".to_string());
        session.load_html(
            "https://example.com/extract",
            r#"
            <html>
              <head><title>Extract Products</title></head>
              <body>
                <article id="p1" class="product" data-sku="sku-1">
                  <h2><a href="/p1">First Product</a></h2>
                  <p class="price">$10</p>
                </article>
                <article id="p2" class="product" data-sku="sku-2">
                  <h2><a href="/p2">Second Product</a></h2>
                  <p class="price">$20</p>
                </article>
                <a class="doc-link" href="/docs/one">Docs</a>
                <a class="doc-link" href="/docs/two">Docs</a>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("extract-session".to_string(), session)
            .await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.extract",
                            "params": {
                                "sessionId": "extract-session",
                                "items": {
                                    "selector": ".product",
                                    "fields": {
                                        "title": { "selector": "h2 a", "field": "text" },
                                        "href": { "selector": "h2 a", "field": "href" },
                                        "price": ".price",
                                        "sku": { "selector": ":scope", "attribute": "data-sku" }
                                    }
                                }
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let data = payload["result"]["data"].as_array().expect("items");
        assert_eq!(data.len(), 2);
        assert_eq!(data[0]["title"], json!("First Product"));
        assert_eq!(data[0]["href"], json!("/p1"));
        assert_eq!(data[0]["price"], json!("$10"));
        assert_eq!(data[0]["sku"], json!("sku-1"));
        assert_eq!(data[1]["title"], json!("Second Product"));
        assert!(payload["result"].get("observation").is_none());
        assert!(payload["result"].get("visual").is_none());
        assert_eq!(
            payload["result"]["state"]["agentNext"]["action"],
            json!("continue")
        );

        let rest_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/extract-session/extract")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "kind": "text",
                            "value": "First Product",
                            "field": "href"
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rest_response.status(), StatusCode::OK);
        let rest_bytes = to_bytes(rest_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let rest_payload: Value = serde_json::from_slice(&rest_bytes).unwrap();
        assert_eq!(rest_payload["data"], json!("/p1"));
        assert!(rest_payload.get("observation").is_none());
        assert_eq!(
            rest_payload["state"]["agentNext"]["action"],
            json!("continue")
        );

        let locator_all_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/extract-session/extract")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "kind": "text",
                            "value": "Docs",
                            "field": "href",
                            "all": true,
                            "limit": 5
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(locator_all_response.status(), StatusCode::OK);
        let locator_all_bytes = to_bytes(locator_all_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let locator_all_payload: Value = serde_json::from_slice(&locator_all_bytes).unwrap();
        assert_eq!(
            locator_all_payload["data"],
            json!(["/docs/one", "/docs/two"])
        );
        assert!(locator_all_payload.get("observation").is_none());
    }

    #[tokio::test]
    async fn page_visual_honors_clip_without_observation() {
        let state = AppState::default();
        let mut session = EngineSession::new("visual-clip-session".to_string());
        session.load_html(
            "https://example.com/visual-clip",
            r#"
            <html>
              <head><title>Visual Clip</title></head>
              <body>
                <button id="visible" style="width: 120px; height: 80px">Visible</button>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("visual-clip-session".to_string(), session)
            .await;

        let response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "page.visual",
                            "params": {
                                "sessionId": "visual-clip-session",
                                "clip": { "x": 0, "y": 0, "width": 96, "height": 48, "scale": 1 }
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let visual = &payload["result"]["visual"];
        assert!(payload["result"].get("observation").is_none());
        assert_eq!(visual["capture"]["width"], json!(96));
        assert_eq!(visual["capture"]["height"], json!(48));
        let png = visual["png"].as_str().expect("visual should include png");
        assert_eq!(png_dimensions_from_base64(png), (96, 48));
    }

    #[tokio::test]
    async fn rest_session_diagnostics_returns_runtime_details_without_observation() {
        let state = AppState::default();
        let mut session = EngineSession::new("rest-diagnostics-session".to_string());
        session.load_html(
            "https://example.com/rest-diagnostics",
            r#"
            <html>
              <body>
                <script>
                  console.warn("rest-visible warning");
                  throw new Error("rest diagnostic boom");
                </script>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("rest-diagnostics-session".to_string(), session)
            .await;

        let response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-diagnostics-session/diagnostics")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload.get("observation").is_none());
        assert!(payload["console"]
            .as_array()
            .map(|entries| entries.iter().any(|entry| {
                entry["message"]
                    .as_str()
                    .unwrap_or_default()
                    .contains("rest-visible warning")
            }))
            .unwrap_or(false));
        assert!(payload["scriptErrors"]
            .as_array()
            .map(|entries| entries.iter().any(|entry| {
                entry["message"]
                    .as_str()
                    .unwrap_or_default()
                    .contains("rest diagnostic boom")
            }))
            .unwrap_or(false));
        assert!(payload["pendingResources"].as_array().is_some());
    }

    #[tokio::test]
    async fn rest_session_agent_state_returns_semantics_without_observation() {
        let state = AppState::default();
        let mut session = EngineSession::new("rest-agent-state-session".to_string());
        session.load_html(
            "https://example.com/rest-agent-state",
            r#"
            <html>
              <head><title>REST Agent State</title></head>
              <body>
                <a id="home" href="/">Home</a>
                <button id="save" aria-label="Save changes"></button>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("rest-agent-state-session".to_string(), session)
            .await;

        let response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-agent-state-session/agent-state?limit=2")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let agent_state = &payload["agentState"];
        assert!(agent_state.get("observation").is_none());
        assert_eq!(agent_state["title"], json!("REST Agent State"));
        assert_eq!(agent_state["controls"][1]["text"], json!("Save changes"));
        assert_eq!(agent_state["agentNext"]["action"], json!("continue"));
        assert_eq!(agent_state["agentNext"]["contentUsable"], json!(true));
    }

    #[tokio::test]
    async fn rest_surfaces_retryable_akamai_interstitial_without_observation() {
        let state = AppState::default();
        state
            .insert_session(
                "rest-akamai-challenge-session".to_string(),
                status_200_akamai_challenge_session("rest-akamai-challenge-session"),
            )
            .await;

        let diagnostics_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-akamai-challenge-session/diagnostics")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(diagnostics_response.status(), StatusCode::OK);

        let diagnostics_bytes = to_bytes(diagnostics_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let diagnostics: Value = serde_json::from_slice(&diagnostics_bytes).unwrap();
        assert!(diagnostics.get("observation").is_none());
        assert_eq!(diagnostics["challenge"]["detected"], json!(true));
        assert_eq!(diagnostics["challenge"]["type"], json!("akamai"));
        assert_eq!(diagnostics["challenge"]["requiresHuman"], json!(false));
        assert_eq!(diagnostics["challenge"]["retryable"], json!(true));
        assert_eq!(
            diagnostics["challenge"]["recommendedAction"],
            json!("backoff-retry")
        );
        assert_eq!(
            diagnostics["challenge"]["handoff"],
            json!("backoff-and-retry-or-human-review")
        );
        assert_eq!(diagnostics["challenge"]["contentUsable"], json!(false));
        assert_eq!(diagnostics["challenge"]["retryAfterMs"], json!(15_000));
        assert_eq!(diagnostics["agentNext"]["action"], json!("backoff-retry"));
        assert_eq!(diagnostics["agentNext"]["challengeType"], json!("akamai"));
        assert_eq!(diagnostics["agentNext"]["retryAfterMs"], json!(15_000));

        let agent_state_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-akamai-challenge-session/agent-state?limit=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(agent_state_response.status(), StatusCode::OK);

        let agent_state_bytes = to_bytes(agent_state_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let agent_state_payload: Value = serde_json::from_slice(&agent_state_bytes).unwrap();
        let agent_state = &agent_state_payload["agentState"];
        assert!(agent_state.get("observation").is_none());
        assert!(agent_state.get("visual").is_none());
        assert_eq!(agent_state["challenge"]["type"], json!("akamai"));
        assert_eq!(agent_state["challenge"]["requiresHuman"], json!(false));
        assert_eq!(agent_state["challenge"]["retryable"], json!(true));
        assert_eq!(
            agent_state["challenge"]["recommendedAction"],
            json!("backoff-retry")
        );
        assert_eq!(
            agent_state["challenge"]["handoff"],
            json!("backoff-and-retry-or-human-review")
        );
        assert_eq!(agent_state["challenge"]["contentUsable"], json!(false));
        assert_eq!(agent_state["challenge"]["retryAfterMs"], json!(15_000));
        assert_eq!(agent_state["agentNext"]["action"], json!("backoff-retry"));
        assert_eq!(agent_state["agentNext"]["challengeType"], json!("akamai"));
        assert_eq!(agent_state["agentNext"]["retryAfterMs"], json!(15_000));

        let next_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-akamai-challenge-session/next")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(next_response.status(), StatusCode::OK);

        let next_bytes = to_bytes(next_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let next: Value = serde_json::from_slice(&next_bytes).unwrap();
        assert!(next.get("observation").is_none());
        assert!(next.get("visual").is_none());
        assert_eq!(next["agentNext"]["action"], json!("backoff-retry"));
        assert_eq!(next["agentNext"]["challengeType"], json!("akamai"));
        assert_eq!(next["challenge"]["type"], json!("akamai"));
    }

    #[tokio::test]
    async fn rest_challenge_handoff_keeps_retry_first_interstitial_visual_free_by_default() {
        let state = AppState::default();
        state
            .insert_session(
                "rest-handoff-akamai-session".to_string(),
                status_200_akamai_challenge_session("rest-handoff-akamai-session"),
            )
            .await;

        let response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-handoff-akamai-session/challenge-handoff")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload.get("observation").is_none());
        assert!(payload.get("visual").is_none());
        assert_eq!(payload["agentNext"]["action"], json!("backoff-retry"));
        assert_eq!(payload["challenge"]["type"], json!("akamai"));
        assert_eq!(payload["handoff"]["required"], json!(false));
        assert_eq!(payload["handoff"]["kind"], json!("retry-first"));
        assert_eq!(
            payload["handoff"]["resumeHint"],
            json!("wait-retry-after-then-call-page-recover")
        );
        assert_eq!(payload["handoff"]["resumeMethod"], json!("page.recover"));
        assert_eq!(payload["handoff"]["retryAfterMs"], json!(15_000));
        assert!(payload["handoff"]["retryAt"].as_i64().unwrap_or_default() >= now_millis());
        assert_eq!(payload["handoff"]["visualIncluded"], json!(false));
    }

    #[tokio::test]
    async fn rest_recover_reports_retryable_interstitial_without_observation() {
        let state = AppState::default();
        state
            .insert_session(
                "rest-recover-akamai-session".to_string(),
                status_200_akamai_challenge_session("rest-recover-akamai-session"),
            )
            .await;

        let response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/rest-recover-akamai-session/recover")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "maxRetries": 0,
                            "maxBackoffMs": 0
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["recovered"], json!(false));
        assert_eq!(payload["stopReason"], json!("max-retries"));
        assert_eq!(payload["retries"], json!(0));
        assert_eq!(payload["attempts"][0]["action"], json!("backoff-retry"));
        assert_eq!(payload["agentNext"]["action"], json!("backoff-retry"));
        assert_eq!(payload["challenge"]["type"], json!("akamai"));
        assert!(payload.get("observation").is_none());
        assert!(payload.get("visual").is_none());
    }

    #[tokio::test]
    async fn rest_session_routes_can_skip_observation_snapshots() {
        let state = AppState::default();
        let create_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": "data:text/html,<title>REST skip create</title><input id='name' value=''>",
                            "includeObservation": false
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_response.status(), StatusCode::CREATED);
        let bytes = to_bytes(create_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload.get("observation").is_none());
        assert!(payload["state"]["currentUrl"]
            .as_str()
            .unwrap_or_default()
            .contains("REST skip create"));
        let session_id = payload["sessionId"].as_str().unwrap();

        let interact_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/sessions/{session_id}/interact"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "type": "fill",
                            "selector": "#name",
                            "value": "Ada",
                            "includeObservation": false
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(interact_response.status(), StatusCode::OK);
        let bytes = to_bytes(interact_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload.get("observation").is_none());
        assert_eq!(payload["result"]["ok"], json!(true));
        assert_eq!(payload["state"]["agentNext"]["action"], json!("continue"));

        let eval_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "runtime.evaluate",
                            "params": {
                                "sessionId": session_id,
                                "expression": "return document.querySelector('#name').value",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(eval_response.status(), StatusCode::OK);
        let bytes = to_bytes(eval_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["result"]["value"], json!("Ada"));

        let navigate_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/sessions/{session_id}/navigate"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": "data:text/html,<title>REST skip nav</title><button id='go'>Go</button>",
                            "includeObservation": false
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(navigate_response.status(), StatusCode::OK);
        let bytes = to_bytes(navigate_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload.get("observation").is_none());
        assert!(payload["state"]["currentUrl"]
            .as_str()
            .unwrap_or_default()
            .contains("REST skip nav"));

        let retry_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/sessions/{session_id}/retry"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": "data:text/html,<title>REST retry</title><main>retried content</main>"
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(retry_response.status(), StatusCode::OK);
        let bytes = to_bytes(retry_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload.get("observation").is_none());
        assert!(payload["state"]["currentUrl"]
            .as_str()
            .unwrap_or_default()
            .contains("REST retry"));
        assert_eq!(payload["state"]["agentNext"]["action"], json!("continue"));
    }

    #[tokio::test]
    async fn rest_retry_without_real_current_url_preserves_session() {
        let state = AppState::default();
        state
            .insert_session(
                "rest-blank-retry-session".to_string(),
                EngineSession::new("rest-blank-retry-session".to_string()),
            )
            .await;

        let retry_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/rest-blank-retry-session/retry")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(retry_response.status(), StatusCode::BAD_REQUEST);

        let state_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-blank-retry-session/state")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(state_response.status(), StatusCode::OK);
        let bytes = to_bytes(state_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["state"]["currentUrl"], json!("about:blank"));
    }

    #[tokio::test]
    async fn rest_navigation_endpoints_follow_page_triggered_document_navigation() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let fixture = axum::Router::new()
            .route(
                "/start",
                axum::routing::get(|| async {
                    axum::response::Html(
                        r#"<!doctype html>
                        <title>REST Redirect Start</title>
                        <script>location.href = "/dest";</script>
                        <body>redirecting</body>"#,
                    )
                }),
            )
            .route(
                "/dest",
                axum::routing::get(|| async {
                    axum::response::Html(
                        r#"<!doctype html>
                        <title>REST Destination</title>
                        <main id="arrived">Arrived through pending navigation</main>"#,
                    )
                }),
            );
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, fixture)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });
        tokio::task::yield_now().await;

        let start_url = format!("http://{addr}/start");
        let dest_url = format!("http://{addr}/dest");
        let browse_response = app(AppState::default())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/browse")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": start_url,
                            "captureNetwork": true
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(browse_response.status(), StatusCode::OK);
        let bytes = to_bytes(browse_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["finalUrl"], json!(dest_url));
        assert_eq!(payload["title"], json!("REST Destination"));
        assert!(payload["content"]
            .as_str()
            .unwrap_or_default()
            .contains("Arrived through pending navigation"));
        assert!(payload["network"]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| {
                entry["url"].as_str() == Some(dest_url.as_str())
                    && entry["resourceType"].as_str() == Some("Document")
            }));

        let state = AppState::default();
        let create_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": start_url,
                            "includeObservation": false
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_response.status(), StatusCode::CREATED);
        let bytes = to_bytes(create_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload.get("observation").is_none());
        assert_eq!(payload["state"]["currentUrl"], json!(dest_url));
        let session_id = payload["sessionId"].as_str().unwrap();

        let navigate_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/sessions/{session_id}/navigate"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": start_url,
                            "includeObservation": false
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(navigate_response.status(), StatusCode::OK);
        let bytes = to_bytes(navigate_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload.get("observation").is_none());
        assert_eq!(payload["state"]["currentUrl"], json!(dest_url));

        let observe_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/sessions/{session_id}/state"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(observe_response.status(), StatusCode::OK);
        let bytes = to_bytes(observe_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["observation"]["title"], json!("REST Destination"));

        let _ = shutdown_tx.send(());
        let _ = tokio::time::timeout(Duration::from_secs(1), handle).await;
    }

    #[tokio::test]
    async fn rest_session_visual_honors_clip_query() {
        let state = AppState::default();
        let mut session = EngineSession::new("rest-visual-clip-session".to_string());
        session.load_html(
            "https://example.com/rest-visual-clip",
            r#"
            <html>
              <head><title>REST Visual Clip</title></head>
              <body><button id="visible">Visible</button></body>
            </html>
            "#,
        );
        state
            .insert_session("rest-visual-clip-session".to_string(), session)
            .await;

        let response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-visual-clip-session/visual?x=0&y=0&width=80&height=40")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let visual = &payload["visual"];
        assert_eq!(visual["capture"]["width"], json!(80));
        assert_eq!(visual["capture"]["height"], json!(40));
        let png = visual["png"].as_str().expect("visual should include png");
        assert_eq!(png_dimensions_from_base64(png), (80, 40));
    }

    #[tokio::test]
    async fn rest_session_interact_batch_uses_one_final_observation() {
        let state = AppState::default();
        let mut session = EngineSession::new("rest-batch-session".to_string());
        session.load_html(
            "https://example.com/rest-batch",
            r#"
            <html>
              <head><title>REST Batch</title></head>
              <body>
                <input id="first" value="">
                <input id="second" value="">
              </body>
            </html>
            "#,
        );
        state
            .insert_session("rest-batch-session".to_string(), session)
            .await;

        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/rest-batch-session/interact-batch")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "actions": [
                                { "type": "fill", "selector": "#first", "value": "Ada" },
                                { "type": "fill", "selector": "#second", "value": "Lovelace" }
                            ],
                            "includeObservation": true
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["result"]["actions"], json!(2));
        assert_eq!(payload["result"]["dispatched"], json!(2));
        assert_eq!(payload["state"]["agentNext"]["action"], json!("continue"));
        assert_eq!(payload["observation"]["title"], json!("REST Batch"));

        let eval_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sabp")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "runtime.evaluate",
                            "params": {
                                "sessionId": "rest-batch-session",
                                "expression": "return [document.querySelector('#first').value, document.querySelector('#second').value]",
                                "includeObservation": false
                            }
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(eval_response.status(), StatusCode::OK);
        let bytes = to_bytes(eval_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["result"]["value"], json!(["Ada", "Lovelace"]));
    }

    #[tokio::test]
    async fn rest_browse_includes_network_log_only_when_requested() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let fixture = axum::Router::new().route(
            "/",
            axum::routing::get(|headers: axum::http::HeaderMap| async move {
                let probe_header = headers
                    .get("x-agent-probe")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or("missing");
                axum::response::Html(format!(
                    "<!doctype html><title>Network fixture</title><body>network fixture {probe_header}</body>",
                ))
            }),
        );
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, fixture)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });
        tokio::task::yield_now().await;

        let url = format!("http://{addr}/");
        let default_response = app(AppState::default())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/browse")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({ "url": url })).unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(default_response.status(), StatusCode::OK);

        let bytes = to_bytes(default_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload.get("network").is_none());

        let response = app(AppState::default())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/browse")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": url,
                            "headers": {
                                "x-agent-probe": "rest-browse"
                            },
                            "captureNetwork": true
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(payload["content"]
            .as_str()
            .unwrap_or_default()
            .contains("network fixture rest-browse"));
        let entries = payload["network"]["entries"].as_array().unwrap();
        assert!(entries.iter().any(|entry| {
            entry["url"].as_str() == Some(url.as_str())
                && entry["status"] == json!(200)
                && entry["resourceType"].as_str() == Some("Document")
        }));
        assert_eq!(
            payload["network"]["summary"]["bodiesIncluded"],
            json!(false)
        );
        assert!(
            payload["network"]["summary"]["totalBodyBytes"]
                .as_u64()
                .unwrap_or_default()
                > 0
        );
        assert!(entries.iter().all(|entry| entry.get("body").is_none()));
        assert!(entries.iter().any(|entry| {
            entry["bodyOmitted"] == json!(true)
                && entry["bodyBytes"].as_u64().unwrap_or_default() > 0
        }));

        let body_opt_in_response = app(AppState::default())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/browse")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "url": url,
                            "captureNetwork": true,
                            "includeBodies": true
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(body_opt_in_response.status(), StatusCode::OK);
        let bytes = to_bytes(body_opt_in_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let body_opt_in_payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            body_opt_in_payload["network"]["summary"]["bodiesIncluded"],
            json!(true)
        );
        assert!(body_opt_in_payload["network"]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry
                .get("body")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .contains("network fixture")));

        let _ = shutdown_tx.send(());
        let _ = tokio::time::timeout(Duration::from_secs(1), handle).await;
    }

    #[tokio::test]
    async fn rest_browse_returns_agent_next_for_stateless_probe() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let fixture = axum::Router::new().route(
            "/",
            axum::routing::get(|| async {
                (
                    [(axum::http::header::SERVER, "ebay-proxy-server")],
                    axum::response::Html(
                        r#"<!doctype html>
                        <title>Checking your browser</title>
                        <script src="https://ir.ebaystatic.com/rs/c/challenge--fixture.js"></script>
                        <script>pageName:'challengeGet'</script>"#,
                    ),
                )
            }),
        );
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, fixture)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });
        tokio::task::yield_now().await;

        let state = AppState::default();
        let url = format!("http://{addr}/");
        let response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/browse")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({ "url": url })).unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["agentNext"]["action"], json!("backoff-retry"));
        assert_eq!(payload["agentNext"]["contentUsable"], json!(false));
        assert_eq!(payload["challenge"]["type"], json!("akamai"));
        assert_eq!(payload["challenge"]["requiresHuman"], json!(false));
        assert_eq!(payload["challenge"]["retryable"], json!(true));
        assert!(payload.get("observation").is_some());
        assert!(state.sessions.read().await.is_empty());

        let _ = shutdown_tx.send(());
        let _ = tokio::time::timeout(Duration::from_secs(1), handle).await;
    }

    #[tokio::test]
    async fn computer_observe_returns_real_interactive_elements() {
        let state = AppState::default();
        let mut session = EngineSession::new("observe-session".to_string());
        session.load_html(
            "https://example.com/observe",
            r#"
            <html>
              <body>
                <button id="run-action" type="button">Run</button>
              </body>
            </html>
            "#,
        );
        state
            .insert_session("observe-session".to_string(), session)
            .await;

        let request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "computer.observe",
                    "params": {
                        "sessionId": "observe-session"
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let response = app(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let interactive_elements = payload["result"]["observation"]["interactiveElements"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        assert!(!interactive_elements.is_empty());
        assert!(interactive_elements.iter().any(|element| {
            element["selector"] == json!("#run-action") && element["tagName"] == json!("button")
        }));
    }

    #[tokio::test]
    async fn storage_cookie_routes_use_the_session_cookie_jar() {
        let state = AppState::default();
        state
            .client
            .set_cookie_str("https://example.com/", "native=1; Path=/")
            .expect("cookie should be inserted into the jar");
        let mut session = EngineSession::new("cookie-session".to_string());
        session
            .load_html_with_client(
                &state.client,
                "https://example.com/",
                "<html><body>cookie</body></html>",
            )
            .await;
        state
            .insert_session("cookie-session".to_string(), session)
            .await;

        let get_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "storage.getCookies",
                    "params": {
                        "sessionId": "cookie-session"
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let get_response = app(state.clone()).oneshot(get_request).await.unwrap();
        assert_eq!(get_response.status(), StatusCode::OK);
        let get_bytes = to_bytes(get_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let get_payload: Value = serde_json::from_slice(&get_bytes).unwrap();
        assert_eq!(get_payload["result"]["cookies"][0], json!("native=1"));

        let set_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "storage.setCookies",
                    "params": {
                        "sessionId": "cookie-session",
                        "cookies": {
                            "js": "2"
                        }
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let set_response = app(state).oneshot(set_request).await.unwrap();
        assert_eq!(set_response.status(), StatusCode::OK);
        let set_bytes = to_bytes(set_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let set_payload: Value = serde_json::from_slice(&set_bytes).unwrap();
        let cookies = set_payload["result"]["cookies"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        assert!(cookies.iter().any(|cookie| cookie == "js=2"));
    }

    #[tokio::test]
    async fn dialog_routes_record_alert_confirm_prompt_and_honor_handler() {
        // Round-trip a confirm() through SABP: load page that calls
        // confirm() inside an inline script, then `dialog.list` returns
        // the captured record. Flip mode to "dismiss" via
        // `dialog.setHandler` and verify the next confirm returns false.
        let state = AppState::default();
        let mut session = EngineSession::new("dialog-session".to_string());
        session.load_html(
            "https://example.com/dialog",
            r#"<html><body><script>
                window.__first = confirm("ship it?");
            </script></body></html>"#,
        );
        state
            .insert_session("dialog-session".to_string(), session)
            .await;

        let list_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "dialog.list",
                    "params": { "sessionId": "dialog-session" }
                }))
                .unwrap(),
            ))
            .unwrap();
        let list_response = app(state.clone()).oneshot(list_request).await.unwrap();
        let list_bytes = to_bytes(list_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let list_payload: Value = serde_json::from_slice(&list_bytes).unwrap();
        let dialogs = list_payload["result"]["dialogs"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        assert_eq!(dialogs.len(), 1);
        assert_eq!(dialogs[0]["kind"], json!("confirm"));
        assert_eq!(dialogs[0]["accepted"], json!(true));

        // Flip mode and re-trigger by reloading the page in the same
        // session — the handler must persist across runtime respawn.
        let set_handler_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "dialog.setHandler",
                    "params": { "sessionId": "dialog-session", "mode": "dismiss" }
                }))
                .unwrap(),
            ))
            .unwrap();
        let _ = app(state.clone())
            .oneshot(set_handler_request)
            .await
            .unwrap();
        let mut session = take_session(&state, "dialog-session").await.unwrap();
        session.load_html(
            "https://example.com/dialog2",
            r#"<html><body><script>
                window.__second = confirm("again?");
            </script></body></html>"#,
        );
        assert_eq!(session.evaluate("window.__second"), json!(false));
        put_session(&state, "dialog-session", session).await;
    }

    #[tokio::test]
    async fn clipboard_round_trip_through_sabp() {
        let state = AppState::default();
        let mut session = EngineSession::new("clip-session".to_string());
        session.load_html("https://example.com/clip", r#"<html><body></body></html>"#);
        state
            .insert_session("clip-session".to_string(), session)
            .await;

        let write_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "clipboard.write",
                    "params": { "sessionId": "clip-session", "text": "agent-pasted" }
                }))
                .unwrap(),
            ))
            .unwrap();
        let _ = app(state.clone()).oneshot(write_request).await.unwrap();

        let read_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "clipboard.read",
                    "params": { "sessionId": "clip-session" }
                }))
                .unwrap(),
            ))
            .unwrap();
        let read_response = app(state.clone()).oneshot(read_request).await.unwrap();
        let read_bytes = to_bytes(read_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let read_payload: Value = serde_json::from_slice(&read_bytes).unwrap();
        assert_eq!(read_payload["result"]["text"], json!("agent-pasted"));
    }

    #[tokio::test]
    async fn window_open_route_drains_recorded_popups() {
        let state = AppState::default();
        let mut session = EngineSession::new("popup-session".to_string());
        session.load_html(
            "https://example.com/page",
            r#"<html><body><script>
                window.open("/oauth?provider=demo", "auth");
            </script></body></html>"#,
        );
        state
            .insert_session("popup-session".to_string(), session)
            .await;

        let request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "page.windowOpens",
                    "params": { "sessionId": "popup-session" }
                }))
                .unwrap(),
            ))
            .unwrap();
        let response = app(state).oneshot(request).await.unwrap();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&bytes).unwrap();
        let opens = payload["result"]["opens"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        assert_eq!(opens.len(), 1);
        assert_eq!(opens[0]["url"], json!("/oauth?provider=demo"));
        assert_eq!(opens[0]["target"], json!("auth"));
    }

    #[tokio::test]
    async fn rest_side_channel_routes_cover_dialog_clipboard_and_popup_intents() {
        let state = AppState::default();
        let mut session = EngineSession::new("rest-side-channel-session".to_string());
        session.load_html(
            "https://example.com/rest-side-channel",
            r#"<html><body><script>
                window.__confirmed = confirm("continue?");
                window.open("/oauth?provider=demo", "auth", "popup");
            </script></body></html>"#,
        );
        state
            .insert_session("rest-side-channel-session".to_string(), session)
            .await;

        let dialogs_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/rest-side-channel-session/dialogs")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dialogs_response.status(), StatusCode::OK);
        let dialogs_bytes = to_bytes(dialogs_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let dialogs_payload: Value = serde_json::from_slice(&dialogs_bytes).unwrap();
        let dialogs = dialogs_payload["dialogs"].as_array().unwrap();
        assert_eq!(dialogs.len(), 1);
        assert_eq!(dialogs[0]["kind"], json!("confirm"));
        assert_eq!(dialogs[0]["accepted"], json!(true));

        let handler_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/rest-side-channel-session/dialog-handler")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "mode": "dismiss",
                            "promptText": "agent text"
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(handler_response.status(), StatusCode::OK);

        let write_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/rest-side-channel-session/clipboard")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({ "text": "agent-pasted" })).unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(write_response.status(), StatusCode::OK);

        let read_response = app(state.clone())
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/sessions/rest-side-channel-session/clipboard")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let read_bytes = to_bytes(read_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let read_payload: Value = serde_json::from_slice(&read_bytes).unwrap();
        assert_eq!(read_payload["text"], json!("agent-pasted"));

        let opens_response = app(state)
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/sessions/rest-side-channel-session/window-opens")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let opens_bytes = to_bytes(opens_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let opens_payload: Value = serde_json::from_slice(&opens_bytes).unwrap();
        let opens = opens_payload["opens"].as_array().unwrap();
        assert_eq!(opens.len(), 1);
        assert_eq!(opens[0]["url"], json!("/oauth?provider=demo"));
        assert_eq!(opens[0]["target"], json!("auth"));
    }

    #[tokio::test]
    async fn computer_trace_returns_logged_actions() {
        let state = AppState::default();
        let mut session = EngineSession::new("trace-session".to_string());
        session.load_html(
            "https://example.com/trace",
            r#"
            <html>
              <body>
                <button id="run-action" type="button">Run</button>
                <script>
                  document.querySelector('#run-action').addEventListener('click', function () {
                    document.body.setAttribute('data-clicked', 'yes');
                  });
                </script>
              </body>
            </html>
            "#,
        );
        let visual = session.render_visual();
        let target = visual
            .hit_targets
            .iter()
            .find(|node| node.selector.as_deref() == Some("#run-action"))
            .expect("visual snapshot should expose the button hit target");
        let x = target.rect.x + target.rect.width / 2;
        let y = target.rect.y + target.rect.height / 2;
        state
            .insert_session("trace-session".to_string(), session)
            .await;

        let act_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "computer.act",
                    "params": {
                        "sessionId": "trace-session",
                        "action": {
                            "type": "click",
                            "x": x,
                            "y": y
                        }
                    }
                }))
                .unwrap(),
            ))
            .unwrap();
        let act_response = app(state.clone()).oneshot(act_request).await.unwrap();
        assert_eq!(act_response.status(), StatusCode::OK);

        let trace_request = Request::builder()
            .method(Method::POST)
            .uri("/sabp")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "computer.trace",
                    "params": {
                        "sessionId": "trace-session"
                    }
                }))
                .unwrap(),
            ))
            .unwrap();

        let trace_response = app(state).oneshot(trace_request).await.unwrap();
        assert_eq!(trace_response.status(), StatusCode::OK);
        let trace_bytes = to_bytes(trace_response.into_body(), usize::MAX)
            .await
            .unwrap();
        let trace_payload: Value = serde_json::from_slice(&trace_bytes).unwrap();
        assert_eq!(trace_payload["result"]["trace"][0]["type"], json!("click"));
        assert_eq!(
            trace_payload["result"]["trace"][0]["action"]["type"],
            json!("click")
        );
        assert_eq!(
            trace_payload["result"]["trace"][0]["result"]["success"],
            json!(true)
        );
    }

    async fn post_cdp(state: AppState, body: Value) -> Value {
        let request = Request::builder()
            .method(Method::POST)
            .uri("/cdp")
            .header("content-type", "application/json")
            .body(Body::from(serde_json::to_vec(&body).unwrap()))
            .unwrap();

        let response = app(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    fn png_dimensions_from_base64(data: &str) -> (u32, u32) {
        let bytes = BASE64_STANDARD
            .decode(data)
            .expect("visual should be base64 PNG");
        let decoder = Decoder::new(Cursor::new(bytes));
        let reader = decoder.read_info().expect("PNG header should decode");
        let info = reader.info();
        (info.width, info.height)
    }
}
