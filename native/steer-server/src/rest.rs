//! REST endpoints that mirror the legacy TypeScript Hono server.
//!
//! These are thin convenience wrappers over the same `EngineSession` machinery
//! that backs the SABP JSON-RPC endpoint. AI agents should prefer SABP — it is
//! batch-friendly and exposes the full action vocabulary — but `/browse` and
//! `/sessions/*` keep the server compatible with existing CLI / curl users.

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Json, Response};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine as _;
use bytes::{Bytes, BytesMut};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::convert::Infallible;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};
use steer_core::empty_extraction;
use steer_engine::{EngineNavOptions, EngineSession, ViewFingerprint};
use steer_fingerprint::{chrome_macos_profile, select_profile};
use steer_net::SteerHttpClient;
use tokio::sync::Mutex as TokioMutex;
use tokio::time::{sleep, timeout};
use uuid::Uuid;

use crate::{
    action_with_resolved_locator, cdp, challenge_handoff_payload, current_retry_url,
    follow_pending_document_navigation, follow_pending_document_navigation_with_nav_options,
    network_log_payload, page_extract_payload, page_recover_payload, page_resolve_payload,
    page_wait_for_payload, process_pending_scripts_payload, put_session, reap_removed_session,
    render_session_visual, retry_session_navigation, runtime_evaluate_payload,
    session_diagnostics_payload, session_list_payload, sweep_sessions_preserving, take_session,
    wait_condition_result, AppState, SABP_NAVIGATION_TIMEOUT,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseCookie {
    pub name: String,
    pub value: String,
    pub domain: Option<String>,
    pub path: Option<String>,
}

/// Capture trigger for `/browse`: CSS selector, delay in ms, JS predicate,
/// or an object form of either selector / function.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum BrowseWaitFor {
    DelayMs(u64),
    Selector(String),
    Function { function: String },
    SelectorObj { selector: String },
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct BrowseRequest {
    pub url: String,
    pub output: Option<String>,
    pub headers: Option<std::collections::HashMap<String, String>>,
    /// Navigation + wait budget in milliseconds. Only `timeout` is accepted
    /// (the former `timeoutMs` alias has been removed).
    pub timeout: Option<u64>,
    /// Navigation readiness milestone: `load` (default) | `domcontentloaded`
    /// | `networkidle`.
    pub wait_until: Option<String>,
    /// Capture trigger: selector string, delay ms, `{function}`, or `{selector}`.
    pub wait_for: Option<BrowseWaitFor>,
    /// Region code (e.g. `US`, `JP`) — sets Accept-Language + timezone.
    pub region: Option<String>,
    /// Per-request cookies (isolated jar; does not touch the shared client).
    pub cookies: Option<Vec<BrowseCookie>>,
    /// Route this request through an HTTP proxy (`http://user:pass@host:port`).
    pub proxy: Option<String>,
    #[serde(default)]
    pub capture_network: bool,
    #[serde(default, alias = "includeNetworkBodies")]
    pub include_bodies: Option<bool>,
    /// Return only the core navigation fields and rendered HTML, omitting the
    /// rich semantic observation and agent-next projection. The default stays
    /// `false`, preserving the full `/browse` response. This is primarily for
    /// CLI/pipeline callers that consume only `content`.
    #[serde(default)]
    pub compact: bool,
}

/// Result of one stateless browser navigation.
///
/// This is the transport-independent operation behind both `POST /browse`
/// and the direct `steer fetch` CLI path. Keeping the browser operation here
/// means the local CLI does not need to start an HTTP server (or duplicate any
/// navigation, fingerprinting, waiting, extraction, or teardown semantics).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseResult {
    pub url: String,
    pub final_url: String,
    pub status: i64,
    pub title: String,
    pub content: String,
    pub challenge: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_next: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observation: Option<steer_core::PageObservation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network: Option<Value>,
    /// Page-scoped allocation weight freed before this result was returned.
    /// Transport-private: used to batch allocator/cache maintenance without
    /// changing the response schema.
    #[serde(skip)]
    cleanup_hint_bytes: usize,
}

#[derive(Debug)]
pub struct BrowseError {
    status: StatusCode,
    message: String,
}

impl BrowseError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for BrowseError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for BrowseError {}

fn stop_failed_browse(
    session: &mut EngineSession,
    status: StatusCode,
    message: impl Into<String>,
) -> BrowseError {
    let cleanup_hint_bytes = session.estimated_cleanup_bytes();
    let _ = session.shutdown_runtime_blocking_fast(crate::SESSION_REAP_DEADLINE);
    crate::maintain_process_memory(cleanup_hint_bytes);
    BrowseError::new(status, message)
}

fn document_transport_failure(session: &EngineSession) -> Option<String> {
    if !session.last_document_transport_failed() {
        return None;
    }
    let detail = session
        .network_log()
        .entries
        .into_iter()
        .rev()
        .find(|entry| {
            entry.status == 599
                && entry
                    .resource_type
                    .as_deref()
                    .is_some_and(|kind| kind.eq_ignore_ascii_case("document"))
        })
        .and_then(|entry| entry.error_text)?;
    Some(format!(
        "Navigation failed: {}",
        concise_transport_reason(Some(&detail))
    ))
}

fn concise_transport_reason(detail: Option<&str>) -> &'static str {
    let detail = detail.unwrap_or_default().to_ascii_lowercase();
    if detail.contains("err_name_not_resolved")
        || detail.contains("dns")
        || detail.contains("name or service not known")
        || detail.contains("nodename nor servname")
    {
        "DNS lookup failed"
    } else if detail.contains("proxy") {
        "proxy connection failed"
    } else if detail.contains("err_connection_refused") || detail.contains("connection refused") {
        "connection refused"
    } else if detail.contains("err_timed_out")
        || detail.contains("timed out")
        || detail.contains("timeout")
    {
        "navigation timed out"
    } else if detail.contains("certificate") || detail.contains("tls") {
        "TLS connection failed"
    } else if detail.contains("err_internet_disconnected") || detail.contains("offline") {
        "network is offline"
    } else if detail.contains("err_blocked_by_client") || detail.contains("blocked by client") {
        "request blocked by client"
    } else if detail.contains("native transport") {
        "native transport failed"
    } else {
        "transport/bootstrap failure"
    }
}

fn region_locale(region: &str) -> (&'static str, &'static str) {
    match region.trim().to_ascii_uppercase().as_str() {
        "US" => ("America/New_York", "en-US"),
        "GB" => ("Europe/London", "en-GB"),
        "JP" => ("Asia/Tokyo", "ja-JP"),
        "DE" => ("Europe/Berlin", "de-DE"),
        "FR" => ("Europe/Paris", "fr-FR"),
        _ => ("America/New_York", "en-US"),
    }
}

fn browse_nav_options(
    include_markdown: bool,
    has_explicit_wait: bool,
    needs_networkidle: bool,
    reclaim_before_dispose: bool,
) -> EngineNavOptions {
    // Explicit waits own readiness, so skip the engine's duplicate agent
    // settle and leave the request budget to that wait. They continue to run
    // page JS after navigation, so retain the normal headroom-reclaim policy.
    // Skipping the post-load full GC is only sound when the isolate is headed
    // straight for disposal.
    if has_explicit_wait || needs_networkidle {
        EngineNavOptions {
            include_observation_markdown: include_markdown,
            ..EngineNavOptions::for_protocol()
        }
    } else if reclaim_before_dispose {
        EngineNavOptions {
            include_observation_markdown: include_markdown,
            ..EngineNavOptions::default()
        }
    } else {
        EngineNavOptions::for_stateless_one_shot(include_markdown)
    }
}

async fn browse_target_navigation(
    session: &mut EngineSession,
    client: &SteerHttpClient,
    url: &str,
    compact: bool,
    options: EngineNavOptions,
    deadline: Instant,
    navigation_timeout: Duration,
) -> Result<Option<steer_core::PageObservation>, BrowseError> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(BrowseError::new(
            StatusCode::GATEWAY_TIMEOUT,
            format!(
                "Navigation timed out after {} ms",
                navigation_timeout.as_millis()
            ),
        ));
    }
    if compact {
        match timeout(
            remaining,
            session.navigate_without_observation_with_nav_options(client, url, options),
        )
        .await
        {
            Ok(Ok(())) => Ok(None),
            Ok(Err(error)) => Err(BrowseError::new(
                StatusCode::BAD_GATEWAY,
                format!(
                    "Navigation failed: {}",
                    concise_transport_reason(Some(&error.to_string()))
                ),
            )),
            Err(_) => Err(BrowseError::new(
                StatusCode::GATEWAY_TIMEOUT,
                format!(
                    "Navigation timed out after {} ms",
                    navigation_timeout.as_millis()
                ),
            )),
        }
    } else {
        match timeout(
            remaining,
            session.navigate_with_preload_scripts_with_nav_options(client, url, &[], options),
        )
        .await
        {
            Ok(Ok(observation)) => Ok(Some(observation)),
            Ok(Err(error)) => Err(BrowseError::new(
                StatusCode::BAD_GATEWAY,
                format!(
                    "Navigation failed: {}",
                    concise_transport_reason(Some(&error.to_string()))
                ),
            )),
            Err(_) => Err(BrowseError::new(
                StatusCode::GATEWAY_TIMEOUT,
                format!(
                    "Navigation timed out after {} ms",
                    navigation_timeout.as_millis()
                ),
            )),
        }
    }
}

async fn browse_navigation_with_origin_priming(
    session: &mut EngineSession,
    client: &SteerHttpClient,
    url: &url::Url,
    compact: bool,
    options: EngineNavOptions,
    deadline: Instant,
    navigation_timeout: Duration,
) -> Result<Option<steer_core::PageObservation>, BrowseError> {
    let first = browse_target_navigation(
        session,
        client,
        url.as_str(),
        compact,
        options,
        deadline,
        navigation_timeout,
    )
    .await?;

    if !crate::origin_priming_enabled()
        || !crate::is_deep_target(url)
        || !crate::navigation_looks_blocked(session)
    {
        return Ok(first);
    }
    let Some(root) = crate::origin_root_url(url) else {
        return Ok(first);
    };

    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(BrowseError::new(
            StatusCode::GATEWAY_TIMEOUT,
            format!(
                "Navigation timed out after {} ms",
                navigation_timeout.as_millis()
            ),
        ));
    }
    let prime_budget = remaining.min(Duration::from_secs(8));
    let _ = timeout(
        prime_budget,
        session.navigate_without_observation_with_nav_options(client, root.as_str(), options),
    )
    .await;

    browse_target_navigation(
        session,
        client,
        url.as_str(),
        compact,
        options,
        deadline,
        navigation_timeout,
    )
    .await
}

fn network_idle_ready(session: &mut EngineSession) -> bool {
    let pending_scripts = session
        .agent_state(false, Some(1))
        .get("scriptLoad")
        .and_then(|script_load| script_load.get("pending"))
        .and_then(Value::as_u64)
        .unwrap_or_default();
    let pending_resources = session
        .pending_resource_loads()
        .as_array()
        .map_or(0, Vec::len);
    pending_scripts == 0 && pending_resources == 0
}

/// `POST /browse` — one-shot fetch + extract. Spins up a fresh
/// `EngineSession`, navigates, returns the observation, then drops the
/// session so we don't accumulate state across stateless requests.
pub async fn browse(State(state): State<AppState>, Json(body): Json<BrowseRequest>) -> Response {
    match browse_once(&state, body).await {
        Ok(result) => {
            // Serialize directly from the typed result rather than staging a
            // `serde_json::Value` tree. Large pages can carry tens of MiB of
            // HTML, so avoiding a second object graph is material.
            let cleanup_hint_bytes = result.cleanup_hint_bytes;
            let body = serde_json::to_vec(&result).unwrap_or_else(|_| b"{}".to_vec());
            drop(result);
            crate::maintain_process_memory(cleanup_hint_bytes);
            (
                StatusCode::OK,
                [(header::CONTENT_TYPE, "application/json")],
                body,
            )
                .into_response()
        }
        Err(error) => error_response(error.status, &error.message),
    }
}

/// Execute the `/browse` operation directly in the current process.
///
/// Callers that need more than one operation may reuse an `AppState` to keep
/// the HTTP connection pool warm. The returned value is typed and has not
/// passed through HTTP or JSON serialization.
pub async fn browse_once(
    state: &AppState,
    body: BrowseRequest,
) -> Result<BrowseResult, BrowseError> {
    let url = body.url.trim();
    if url.is_empty() {
        return Err(BrowseError::new(
            StatusCode::BAD_REQUEST,
            "Missing required field: url",
        ));
    }
    let parsed = match url::Url::parse(url) {
        Ok(u) if matches!(u.scheme(), "http" | "https") => u,
        Ok(_) => {
            return Err(BrowseError::new(
                StatusCode::BAD_REQUEST,
                "Only HTTP/HTTPS URLs are supported",
            ));
        }
        Err(_) => {
            return Err(BrowseError::new(StatusCode::BAD_REQUEST, "Invalid URL"));
        }
    };

    let request_started = Instant::now();
    let session_id = Uuid::new_v4().to_string();
    let mut session = EngineSession::new(session_id.clone());

    // Region → timezone on fingerprint profile + Accept-Language header.
    // Caller-supplied `headers` win over the region default.
    let mut extra_headers: std::collections::BTreeMap<String, String> = body
        .headers
        .clone()
        .unwrap_or_default()
        .into_iter()
        .collect();
    if let Some(region) = body.region.as_deref() {
        let (timezone, accept_language) = region_locale(region);
        // Keep locale/timezone session-local. Installing a whole fingerprint
        // profile here would also install a new HTTP client, bypassing the
        // isolated request state and its shared warm transport pools.
        session.set_timezone_override(Some(timezone));
        session.set_locale_override(Some(accept_language));
        extra_headers
            .entry("Accept-Language".to_string())
            .or_insert_with(|| accept_language.to_string());
    }
    if !extra_headers.is_empty() {
        session.set_extra_http_headers(extra_headers);
    }

    let navigation_timeout = body
        .timeout
        .map(std::time::Duration::from_millis)
        .unwrap_or(SABP_NAVIGATION_TIMEOUT);
    let deadline = request_started + navigation_timeout;
    let include_markdown = matches!(body.output.as_deref(), Some("markdown") | Some("md"));
    // Compact mode is intentionally HTML-only. Markdown/text/JSON are
    // semantic projections and therefore retain the normal observation path
    // so their content does not change.
    let compact = body.compact
        && !matches!(
            body.output.as_deref(),
            Some("markdown" | "md" | "text" | "txt" | "json")
        );
    let wait_until = body.wait_until.as_deref().unwrap_or("load");
    let needs_networkidle = wait_until.eq_ignore_ascii_case("networkidle");
    let one_shot_nav_options = browse_nav_options(
        include_markdown,
        body.wait_for.is_some(),
        needs_networkidle,
        crate::one_shot_should_reclaim_v8_heap(),
    );

    // Every stateless call gets an empty cookie/auth context and response
    // caching is disabled because no later navigation can reuse those bytes.
    // The normal path still shares the expensive native TLS/H2 + reqwest
    // pools; an explicit proxy builds its own isolated transport first.
    let owned_client = if body.proxy.is_some() {
        let profile = chrome_macos_profile();
        match SteerHttpClient::new_with_proxy(&profile, body.proxy.as_deref()) {
            Ok(client) => client.stateless_session_state(),
            Err(err) => {
                return Err(BrowseError::new(
                    StatusCode::BAD_REQUEST,
                    format!("Failed to build request client: {err}"),
                ));
            }
        }
    } else {
        state.client.stateless_session_state()
    };
    if let Some(cookies) = body.cookies.as_ref() {
        for cookie in cookies {
            let path = cookie.path.as_deref().unwrap_or("/");
            let mut cookie_header = format!(
                "{}={}; Path={}",
                cookie.name.trim(),
                cookie.value,
                if path.is_empty() { "/" } else { path }
            );
            if let Some(domain) = cookie
                .domain
                .as_deref()
                .map(str::trim)
                .filter(|domain| !domain.is_empty())
            {
                cookie_header.push_str("; Domain=");
                cookie_header.push_str(domain);
            }
            let cookie_url = cookie
                .domain
                .as_deref()
                .map(str::trim)
                .filter(|domain| !domain.is_empty())
                .map(|domain| {
                    let host = domain.trim_start_matches('.');
                    format!("https://{host}/")
                })
                .unwrap_or_else(|| parsed.as_str().to_string());
            let _ = owned_client.set_cookie_str(&cookie_url, &cookie_header);
        }
    }
    let client = &owned_client;

    let mut observation = match browse_navigation_with_origin_priming(
        &mut session,
        client,
        &parsed,
        compact,
        one_shot_nav_options,
        deadline,
        navigation_timeout,
    )
    .await
    {
        Ok(observation) => observation,
        Err(error) => {
            return Err(stop_failed_browse(
                &mut session,
                error.status,
                error.message,
            ));
        }
    };
    let remaining = deadline.saturating_duration_since(Instant::now());
    let pending_navigation = timeout(
        remaining,
        follow_pending_document_navigation_with_nav_options(
            state,
            &mut session,
            client,
            one_shot_nav_options,
        ),
    )
    .await;
    let pending_navigation = match pending_navigation {
        Ok(navigated) => navigated,
        Err(_) => {
            return Err(stop_failed_browse(
                &mut session,
                StatusCode::GATEWAY_TIMEOUT,
                format!(
                    "Navigation timed out after {} ms",
                    navigation_timeout.as_millis()
                ),
            ));
        }
    };
    if let Some(navigated) = pending_navigation {
        if !compact {
            observation = Some(navigated);
        }
    }
    if let Some(message) = document_transport_failure(&session) {
        return Err(stop_failed_browse(
            &mut session,
            StatusCode::BAD_GATEWAY,
            message,
        ));
    }

    // Optional wait: `waitUntil: networkidle` settles deferred fetches;
    // `waitFor` waits for a selector / JS predicate / fixed delay.
    // `load` / `domcontentloaded` (default) are already satisfied after
    // navigation — fast path unchanged when both knobs are absent.
    match body.wait_for.as_ref() {
        Some(BrowseWaitFor::DelayMs(ms)) => {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let requested = Duration::from_millis(*ms);
            if requested > remaining {
                if !remaining.is_zero() {
                    sleep(remaining).await;
                }
                return Err(stop_failed_browse(
                    &mut session,
                    StatusCode::REQUEST_TIMEOUT,
                    format!(
                        "Wait-for delay of {ms} ms timed out after {} ms",
                        navigation_timeout.as_millis()
                    ),
                ));
            }
            if !requested.is_zero() {
                sleep(requested).await;
            }
            let _ = follow_pending_document_navigation_with_nav_options(
                state,
                &mut session,
                client,
                one_shot_nav_options,
            )
            .await;
            if !compact {
                observation = Some(if include_markdown {
                    session.observe()
                } else {
                    session.observe_without_markdown()
                });
            }
        }
        Some(other) => {
            let mut params = serde_json::Map::new();
            let wait_description = match other {
                BrowseWaitFor::Selector(selector) | BrowseWaitFor::SelectorObj { selector } => {
                    params.insert("selector".to_string(), json!(selector));
                    format!("selector {selector:?}")
                }
                BrowseWaitFor::Function { function } => {
                    params.insert("expression".to_string(), json!(function));
                    "function".to_string()
                }
                BrowseWaitFor::DelayMs(_) => unreachable!(),
            };
            let mut ready = wait_condition_result(&mut session, &params).0;
            loop {
                if ready {
                    break;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                session.process_pending_async_scripts_for(remaining).await;
                let _ = follow_pending_document_navigation_with_nav_options(
                    state,
                    &mut session,
                    client,
                    one_shot_nav_options,
                )
                .await;
                ready = wait_condition_result(&mut session, &params).0;
                if ready {
                    break;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                sleep(Duration::from_millis(100).min(remaining)).await;
            }
            if !ready {
                return Err(stop_failed_browse(
                    &mut session,
                    StatusCode::REQUEST_TIMEOUT,
                    format!(
                        "Wait-for {wait_description} timed out after {} ms",
                        navigation_timeout.as_millis()
                    ),
                ));
            }
            if !compact {
                observation = Some(if include_markdown {
                    session.observe()
                } else {
                    session.observe_without_markdown()
                });
            }
        }
        None if needs_networkidle => {
            let mut ready = if Instant::now() < deadline {
                let idle = network_idle_ready(&mut session);
                idle && Instant::now() <= deadline
            } else {
                false
            };
            loop {
                if ready {
                    break;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                session.process_pending_async_scripts_for(remaining).await;
                let _ = follow_pending_document_navigation_with_nav_options(
                    state,
                    &mut session,
                    client,
                    one_shot_nav_options,
                )
                .await;
                ready = if Instant::now() < deadline {
                    let idle = network_idle_ready(&mut session);
                    idle && Instant::now() <= deadline
                } else {
                    false
                };
                if ready {
                    break;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                sleep(Duration::from_millis(100).min(remaining)).await;
            }
            if !ready {
                return Err(stop_failed_browse(
                    &mut session,
                    StatusCode::REQUEST_TIMEOUT,
                    format!(
                        "Wait-until networkidle timed out after {} ms",
                        navigation_timeout.as_millis()
                    ),
                ));
            }
            if !compact {
                observation = Some(if include_markdown {
                    session.observe()
                } else {
                    session.observe_without_markdown()
                });
            }
        }
        None => {}
    }

    if compact {
        // `navigate_without_observation` deliberately leaves the semantic
        // extractor idle, but rendered HTML still needs the final V8 DOM.
        session.sync_runtime_state_if_dirty();
    }
    let title = observation
        .as_ref()
        .map(|observation| observation.title.clone())
        .unwrap_or_else(|| session.cached_title_projection());
    let final_url = observation
        .as_ref()
        .and_then(|observation| observation.url.clone())
        .or_else(|| session.current_url().map(str::to_string))
        .unwrap_or_else(|| parsed.to_string());
    // Read the status directly from the navigation state. Cloning the full
    // network log here used to copy every captured response body even when
    // `captureNetwork` was disabled.
    let status = session.last_document_status().map(i64::from).unwrap_or(200);
    let challenge = session.challenge_diagnostics();
    let agent_next = (!compact).then(|| session.agent_next_step_with_challenge(challenge.as_ref()));
    let cleanup_hint_bytes = session.estimated_cleanup_bytes();

    // `/browse` is stateless. Dispose V8 before allocating/serializing the
    // potentially huge Rust-side HTML/text result. This avoids overlapping
    // an unreclaimed isolate with a second full-document allocation on
    // memory-capped sandboxes while preserving the exact rendered DOM and
    // diagnostics already captured above. Runtime-produced network entries
    // are drained by shutdown and remain available in the session log.
    let shutdown = session.shutdown_runtime_blocking_fast(crate::SESSION_REAP_DEADLINE);
    if std::env::var_os("STEER_NATIVE_TRACE_MEMORY").is_some() {
        eprintln!(
            "[steer-memory] one-shot shutdown completed={} wait-ms={} terminate-attempts={} cleanup-hint-bytes={cleanup_hint_bytes}",
            shutdown.completed,
            shutdown.wait_millis,
            shutdown.termination_attempts,
        );
    }

    // steer is a browser: by DEFAULT `/browse` returns the full rendered
    // DOM (`outerHTML`) and lets the agent extract whatever it needs —
    // like Chrome over CDP — rather than imposing a curated view. Nothing
    // is filtered on the default path; the agent gets maximum context.
    // Opt into a lighter surface with `output`: `markdown` (curated reader
    // view), `text` (flattened innerText), or `json` (structured
    // extraction).
    //
    // `content` OWNS the chosen surface, moved out of the observation with
    // `mem::take` (no clone). We then blank the observation's bulky
    // extraction fields so the JSON response ships the page bytes exactly
    // once (as `content`) instead of duplicating them under `observation`,
    // while the agent still gets the lightweight observation fields
    // (title, url, links, interactables, history).
    let content: String = if compact {
        session.take_html_projection()
    } else {
        let observation = observation
            .as_mut()
            .expect("non-compact browse must retain its semantic observation");
        match body.output.as_deref() {
            Some("markdown") | Some("md") => {
                if observation.markdown.is_empty() {
                    observation
                        .extraction
                        .as_mut()
                        .map(|e| std::mem::take(&mut e.text))
                        .unwrap_or_default()
                } else {
                    std::mem::take(&mut observation.markdown)
                }
            }
            Some("text") | Some("txt") => observation
                .extraction
                .as_mut()
                .map(|e| std::mem::take(&mut e.text))
                .unwrap_or_default(),
            Some("json") => observation
                .extraction
                .as_ref()
                .and_then(|e| serde_json::to_string(&e).ok())
                .unwrap_or_default(),
            // Default (and explicit `html`): the whole rendered document.
            // Prefer the already-serialized extraction HTML; mega-docs leave
            // it empty to avoid a clone on the observe path, so fall back to
            // serializing the live DOM.
            _ => {
                let taken = observation
                    .extraction
                    .as_mut()
                    .map(|e| std::mem::take(&mut e.html))
                    .filter(|html| !html.is_empty());
                taken.unwrap_or_else(|| session.take_html_projection())
            }
        }
    };
    if let Some(extraction) = observation
        .as_mut()
        .and_then(|observation| observation.extraction.as_mut())
    {
        extraction.html.clear();
        extraction.text.clear();
    }
    if let Some(observation) = observation.as_mut() {
        observation.markdown.clear();
    }
    let network = body.capture_network.then(|| {
        let mut network_params = serde_json::Map::new();
        if let Some(include_bodies) = body.include_bodies {
            network_params.insert("includeBodies".to_string(), json!(include_bodies));
        }
        let payload = network_log_payload(&mut session, &network_params);
        payload
            .get("network")
            .cloned()
            .unwrap_or_else(|| json!({ "entries": [] }))
    });

    let result = BrowseResult {
        url: parsed.as_str().to_string(),
        final_url,
        status,
        title,
        content,
        challenge,
        agent_next,
        observation,
        network,
        cleanup_hint_bytes,
    };

    drop(session);
    Ok(result)
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionListQuery {
    pub limit: Option<usize>,
    pub sort: Option<String>,
    pub agent_action: Option<String>,
    pub challenge_type: Option<String>,
}

pub async fn sessions_list(
    State(state): State<AppState>,
    Query(query): Query<SessionListQuery>,
) -> Response {
    let snapshot_handles = state.session_handles_snapshot().await;
    let mut snapshots = Vec::with_capacity(snapshot_handles.len());
    for (_, handle) in &snapshot_handles {
        let session = handle.lock().await;
        snapshots.push(session.session_state());
    }
    Json(session_list_payload(
        &snapshots,
        &state.session_lifecycle,
        &session_list_query_params(query),
    ))
    .into_response()
}

fn session_list_query_params(query: SessionListQuery) -> serde_json::Map<String, Value> {
    let mut params = serde_json::Map::new();
    if let Some(value) = query.limit {
        params.insert("limit".to_string(), json!(value));
    }
    if let Some(value) = query.sort {
        params.insert("sort".to_string(), json!(value));
    }
    if let Some(value) = query.agent_action {
        params.insert("agentAction".to_string(), json!(value));
    }
    if let Some(value) = query.challenge_type {
        params.insert("challengeType".to_string(), json!(value));
    }
    params
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionCreateRequest {
    pub url: Option<String>,
    pub seed: Option<u64>,
    pub headers: Option<std::collections::HashMap<String, String>>,
    pub include_observation: Option<bool>,
    /// Navigation deadline in milliseconds. Defaults to the server's bounded
    /// navigation budget and is capped there for untrusted API callers.
    pub timeout: Option<u64>,
}

fn session_navigation_timeout(timeout_ms: Option<u64>) -> Duration {
    timeout_ms
        .map(|value| Duration::from_millis(value.max(1)))
        .unwrap_or(SABP_NAVIGATION_TIMEOUT)
        .min(SABP_NAVIGATION_TIMEOUT)
}

async fn navigate_session_with_timeout(
    session: &mut EngineSession,
    client: &SteerHttpClient,
    url: &str,
    include_observation: bool,
    navigation_timeout: Duration,
) -> (Option<steer_core::PageObservation>, Option<BrowseError>) {
    if navigation_timeout.is_zero() {
        return (
            None,
            Some(BrowseError::new(
                StatusCode::GATEWAY_TIMEOUT,
                "Navigation timed out after 0 ms",
            )),
        );
    }
    if include_observation {
        match timeout(navigation_timeout, session.navigate(client, url)).await {
            Ok(Ok(observation)) => (Some(observation), None),
            Ok(Err(error)) => (
                None,
                Some(BrowseError::new(
                    StatusCode::BAD_GATEWAY,
                    format!(
                        "Navigation failed: {}",
                        concise_transport_reason(Some(&error.to_string()))
                    ),
                )),
            ),
            Err(_) => (
                None,
                Some(BrowseError::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    format!(
                        "Navigation timed out after {} ms",
                        navigation_timeout.as_millis()
                    ),
                )),
            ),
        }
    } else {
        match timeout(
            navigation_timeout,
            session.navigate_without_observation(client, url),
        )
        .await
        {
            Ok(Ok(())) => (None, None),
            Ok(Err(error)) => (
                None,
                Some(BrowseError::new(
                    StatusCode::BAD_GATEWAY,
                    format!(
                        "Navigation failed: {}",
                        concise_transport_reason(Some(&error.to_string()))
                    ),
                )),
            ),
            Err(_) => (
                None,
                Some(BrowseError::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    format!(
                        "Navigation timed out after {} ms",
                        navigation_timeout.as_millis()
                    ),
                )),
            ),
        }
    }
}

fn session_navigation_error_response(error: BrowseError, session_id: &str) -> Response {
    (
        error.status,
        Json(json!({
            "error": error.message,
            "sessionId": session_id,
        })),
    )
        .into_response()
}

pub async fn sessions_create(
    State(state): State<AppState>,
    Json(body): Json<SessionCreateRequest>,
) -> Response {
    let session_id = Uuid::new_v4().to_string();
    let mut session = EngineSession::new(session_id.clone());
    if let Some(seed) = body.seed {
        session.set_fingerprint_profile(select_profile(seed as usize));
    }
    if let Some(headers) = body.headers {
        session.set_extra_http_headers(headers.into_iter().collect());
    }

    let include_observation = body.include_observation.unwrap_or(true);
    let navigation_timeout = session_navigation_timeout(body.timeout);
    let (mut observation, mut navigation_error) = if let Some(url) = body.url.as_deref() {
        navigate_session_with_timeout(
            &mut session,
            &state.client,
            url,
            include_observation,
            navigation_timeout,
        )
        .await
    } else {
        (
            include_observation.then(|| session.observe()),
            None::<BrowseError>,
        )
    };
    if navigation_error.is_none() {
        if let Some(navigated) =
            follow_pending_document_navigation(&state, &mut session, &state.client).await
        {
            if include_observation {
                observation = Some(navigated);
            }
        }
        if let Some(message) = document_transport_failure(&session) {
            navigation_error = Some(BrowseError::new(StatusCode::BAD_GATEWAY, message));
        }
    }
    let session_state = session.session_state();

    state.insert_session(session_id.clone(), session).await;
    sweep_sessions_preserving(&state, Some(&session_id)).await;

    if let Some(error) = navigation_error {
        return session_navigation_error_response(error, &session_id);
    }

    (
        StatusCode::CREATED,
        Json({
            let mut response = json!({
            "sessionId": session_id,
            "state": session_state,
            });
            if let Some(observation) = observation {
                response["observation"] = json!(observation);
            }
            response
        }),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct NavigateRequest {
    pub url: String,
    #[serde(default, alias = "includeObservation")]
    pub include_observation: Option<bool>,
    pub timeout: Option<u64>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RetryRequest {
    pub url: Option<String>,
    pub include_observation: Option<bool>,
}

pub async fn sessions_navigate(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<NavigateRequest>,
) -> Response {
    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    let include_observation = body.include_observation.unwrap_or(true);
    let navigation_timeout = session_navigation_timeout(body.timeout);
    let (mut observation, mut navigation_error) = navigate_session_with_timeout(
        &mut session,
        &state.client,
        &body.url,
        include_observation,
        navigation_timeout,
    )
    .await;
    if navigation_error.is_none() {
        if let Some(navigated) =
            follow_pending_document_navigation(&state, &mut session, &state.client).await
        {
            if include_observation {
                observation = Some(navigated);
            }
        }
        if let Some(message) = document_transport_failure(&session) {
            navigation_error = Some(BrowseError::new(StatusCode::BAD_GATEWAY, message));
        }
    }
    let session_state = session.session_state();
    let mut response = json!({ "state": session_state });
    if let Some(observation) = observation {
        response["observation"] = json!(observation);
    };
    put_session(&state, &id, session).await;
    if let Some(error) = navigation_error {
        return session_navigation_error_response(error, &id);
    }
    Json(response).into_response()
}

pub async fn sessions_retry(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<RetryRequest>,
) -> Response {
    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    let target_url = body.url.clone().or_else(|| current_retry_url(&session));
    let Some(url) = target_url else {
        put_session(&state, &id, session).await;
        return error_response(
            StatusCode::BAD_REQUEST,
            "Missing retry URL and session has no current URL",
        );
    };
    let include_observation = body.include_observation.unwrap_or(false);
    let observation = retry_session_navigation(
        &state,
        &mut session,
        &url,
        include_observation,
        EngineNavOptions::default(),
    )
    .await;
    let session_state = session.session_state();
    let mut response = json!({ "state": session_state });
    if let Some(observation) = observation {
        response["observation"] = json!(observation);
    }
    put_session(&state, &id, session).await;
    Json(response).into_response()
}

/// History-traversal handler shared by `/back` and `/forward`. Wraps
/// the engine's `navigate_back` / `navigate_forward` (already exercised
/// by SABP `page.back` / `page.forward`) so REST callers don't need to
/// drop into JSON-RPC just to walk history. Body is optional; when
/// `includeObservation:false` the response only carries state.
async fn sessions_history_step(
    state: AppState,
    id: String,
    body: Value,
    forward: bool,
) -> Response {
    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    // Default to including the observation. Navigate and interact both
    // return observation by default; back/forward should match so an
    // agent stepping through history sees the post-navigation document
    // without an extra round-trip. Callers that explicitly want only
    // the state envelope can pass `includeObservation:false`.
    let include_observation = body
        .get("includeObservation")
        .or_else(|| body.get("include_observation"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let result = if forward {
        session.navigate_forward(&state.client).await
    } else {
        session.navigate_back(&state.client).await
    };
    let session_state = session.session_state();
    let mut response = json!({ "state": session_state });
    match result {
        Ok(observation) => {
            response["result"] = json!({ "ok": true });
            if include_observation {
                response["observation"] = json!(observation);
            }
        }
        Err(error) => {
            response["result"] = json!({
                "ok": false,
                "error": error.to_string(),
            });
        }
    }
    put_session(&state, &id, session).await;
    Json(response).into_response()
}

pub async fn sessions_back(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Response {
    let body = body.map(|Json(value)| value).unwrap_or_else(|| json!({}));
    sessions_history_step(state, id, body, false).await
}

pub async fn sessions_forward(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Response {
    let body = body.map(|Json(value)| value).unwrap_or_else(|| json!({}));
    sessions_history_step(state, id, body, true).await
}

pub async fn sessions_recover(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let Some(params) = body.as_object() else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "Recover body must be a JSON object",
        );
    };
    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    let payload = page_recover_payload(&state, &mut session, params).await;
    put_session(&state, &id, session).await;
    Json(payload).into_response()
}

#[derive(Debug, Deserialize)]
pub struct InteractRequest {
    #[serde(rename = "type")]
    pub action_type: String,
    pub target: Option<Value>,
    pub selector: Option<String>,
    /// Agent-native target: click the anchor whose resolved href equals
    /// this value. Sidesteps the absolute/relative href mismatch where
    /// `agent-state` reports the resolved URL but the DOM stores the
    /// raw attribute, so `selector: a[href="https://..."]` silently
    /// no-ops.
    pub href: Option<String>,
    pub value: Option<Value>,
    pub key: Option<String>,
    /// For `type:"upload"`: the files to attach to an `<input type=file>`.
    /// Entries are host file paths, `data:` URLs, or pre-built `{name,
    /// content, base64Encoded}` descriptors. The server reads host paths off
    /// disk before dispatch. Previously dropped by the flat REST form, so
    /// uploads over `/interact` attached nothing.
    pub files: Option<Vec<Value>>,
    /// For `click`/`hover`/`focus` and other targeting actions, `text`
    /// is a semantic locator: "find the control whose visible text /
    /// aria-label matches this string". For `fill`/`type`/computer.type,
    /// `text` is the value to type (the legacy alias for `value`).
    /// The engine disambiguates by `action_type`.
    pub text: Option<String>,
    /// ARIA role locator. `{type:"click", role:"button"}` clicks the
    /// first focusable control whose effective role (explicit
    /// `role=` attribute, falling back to the HTML AAM implicit role
    /// for `<button>`, `<a href>`, `<input>` etc.) matches.
    pub role: Option<String>,
    /// Accessible name locator. Matches `aria-label`, then visible text.
    pub label: Option<String>,
    /// `data-testid` (and `data-test-id` / `data-test`) locator. Useful
    /// when an agent has stable test IDs and doesn't want to depend on
    /// text or selectors.
    #[serde(alias = "test_id", alias = "testid")]
    pub test_id: Option<String>,
    /// `placeholder` attribute locator. Matches input/textarea whose
    /// placeholder is or contains the supplied value.
    pub placeholder: Option<String>,
    pub x: Option<i64>,
    pub y: Option<i64>,
    pub delta_x: Option<i64>,
    pub delta_y: Option<i64>,
    /// `type:"scroll"` relative/absolute amount (alias the engine accepts
    /// alongside `y`). Forwarded so the documented `amount` field works on
    /// the flat REST interact form, not just `y`/`deltaY`.
    pub amount: Option<i64>,
    #[serde(default)]
    pub force: bool,
    #[serde(default, alias = "includeObservation")]
    pub include_observation: Option<bool>,
    /// `type:"scroll"` opt-in: dispatch the synchronous scroll event
    /// chain (legacy slow path). Defaults to false so an agent gets
    /// the fast scroll path that just updates the viewport.
    #[serde(default, alias = "dispatchEvents")]
    pub dispatch_events: Option<bool>,
}

pub async fn sessions_interact(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<InteractRequest>,
) -> Response {
    let include_observation = body.include_observation.unwrap_or(true);
    let action_value = interact_request_to_action(body);

    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    let action_value = action_with_resolved_locator(&mut session, &action_value);

    let url_before = session.current_url().map(str::to_string);

    let (dispatched, mut observation) = if include_observation {
        let (dispatched, observation) = session.act_with_dispatched(&action_value);
        (dispatched, Some(observation))
    } else {
        let dispatched = session.act_without_observation(&action_value);
        (dispatched, None)
    };
    if let Some(navigated) =
        follow_pending_document_navigation(&state, &mut session, &state.client).await
    {
        if include_observation {
            observation = Some(navigated);
        }
    }
    let session_state = session.session_state();
    let url_after = session_state.current_url.clone();
    let url_changed = url_before != url_after;
    put_session(&state, &id, session).await;

    let result_payload = json!({
        "ok": dispatched,
        "dispatched": dispatched,
        // `urlChanged` distinguishes "click hit a handler that
        // navigated" from "click hit an element but nothing observable
        // happened". Agents previously had to diff `state.currentUrl`
        // themselves, which obscured the no-effect case behind a
        // truthy `dispatched`. The HN finding (clicked top-story title
        // → dispatched:true but no URL change) was the smoking gun.
        "urlChanged": url_changed,
        "urlBefore": url_before,
        "urlAfter": url_after,
    });

    if !include_observation {
        // `dispatched=false` means the action's selector resolved to
        // no element (or the page-side handler explicitly returned
        // false). Returning `ok: false` surfaces that as an explicit
        // signal so the agent can branch — a silent `ok: true` on a
        // selector miss looks identical to a successful click and
        // sends agents down wrong paths.
        return Json(json!({
            "result": result_payload,
            "state": session_state,
        }))
        .into_response();
    }

    let observation = observation.unwrap_or_else(|| {
        let extraction = empty_extraction(None);
        steer_core::PageObservation {
            extraction: Some(extraction),
            ..Default::default()
        }
    });
    Json(json!({
        "observation": observation,
        "result": result_payload,
        "state": session_state,
    }))
    .into_response()
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InteractBatchRequest {
    pub actions: Vec<InteractRequest>,
    pub include_observation: Option<bool>,
}

pub async fn sessions_interact_batch(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<InteractBatchRequest>,
) -> Response {
    let include_observation = body.include_observation.unwrap_or(true);
    let actions = body
        .actions
        .into_iter()
        .map(interact_request_to_action)
        .collect::<Vec<_>>();

    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };

    let last_index = actions.len().saturating_sub(1);
    let mut dispatched = 0usize;
    let mut observation = None;
    let mut last_dispatched = true;
    // Settle parameters for between-action recovery. Mirrors the
    // evaluate hot path's wedge-recovery so a batch action that
    // triggers heavy JS (Amazon search autocomplete, React onClick
    // re-renders) doesn't leave the next action queued behind a
    // runaway microtask chain.
    const BATCH_SETTLE_IDLE_MS: u64 = 500;
    const BATCH_SETTLE_TERMINATE_RETRIES: u8 = 4;
    const BATCH_SETTLE_RECOVERY_MS: u64 = 250;
    let mut runtime_wedged = false;
    for (index, action) in actions.iter().enumerate() {
        // Before every action after the first, give the runtime a
        // chance to drain whatever the previous action triggered, and
        // force-terminate V8 if it never drains. Without this the
        // next action's V8 dispatch silently misses (the worker is
        // still chewing through the previous action's microtask chain)
        // and `dispatched` reports a count smaller than `actions.len()`.
        if index > 0 && !runtime_wedged {
            runtime_wedged = !session.settle_runtime_or_terminate(
                BATCH_SETTLE_IDLE_MS,
                BATCH_SETTLE_TERMINATE_RETRIES,
                BATCH_SETTLE_RECOVERY_MS,
            );
        }
        let wants_observation = include_observation && index == last_index;
        let action = action_with_resolved_locator(&mut session, action);
        // A wedged runtime can't dispatch reliably. Mark the action as
        // not-dispatched and continue so `result.dispatched` reports
        // accurate progress, but skip the V8 round-trip.
        let action_dispatched = if runtime_wedged {
            false
        } else if wants_observation {
            let (action_dispatched, action_observation) = session.act_with_dispatched(&action);
            observation = Some(action_observation);
            action_dispatched
        } else {
            session.act_without_observation(&action)
        };
        if action_dispatched {
            dispatched += 1;
        }
        last_dispatched = action_dispatched;
        if let Some(navigated) =
            follow_pending_document_navigation(&state, &mut session, &state.client).await
        {
            if wants_observation {
                observation = Some(navigated);
            }
        }
    }
    if include_observation && observation.is_none() {
        observation = Some(session.observe());
    }
    let session_state = session.session_state();
    put_session(&state, &id, session).await;

    // `ok` is the AND of every action — a single missed selector in
    // the batch flips the whole batch to `ok: false`. `dispatched`
    // continues to count successful dispatches so the agent can see
    // partial progress; `lastDispatched` reports whether the final
    // action specifically landed (the one whose observation we kept).
    let all_dispatched = dispatched == actions.len();
    let mut response = json!({
        "result": {
            "ok": all_dispatched,
            "actions": actions.len(),
            "dispatched": dispatched,
            "lastDispatched": last_dispatched,
        },
        "state": session_state,
    });
    if include_observation {
        response["observation"] = json!(observation);
    }
    Json(response).into_response()
}

fn interact_request_to_action(body: InteractRequest) -> Value {
    let mut action = serde_json::Map::new();
    // Agents call this `key` colloquially, but the engine matches on
    // `press` for full keydown→keypress→keyup sequences (the only
    // mode that triggers `activateKeyDefault`, which is how an Enter
    // inside an input gets to `form.requestSubmit`). Pre-fix `key`
    // fell through every match arm and silently no-op'd.
    // Normalize action-type aliases. `key` → `press` lets agents use
    // their colloquial spelling; pre-fix it fell through every match
    // arm and silently no-op'd. `clickLink` → `click` aliases an
    // older variant some agent SDKs still use; the engine treats it
    // identically to `click` (it's the href that distinguishes
    // anchor-clicks from generic clicks, not the action type).
    let normalized_type = match body.action_type.as_str() {
        "key" => "press".to_string(),
        "clickLink" | "click_link" | "clickAnchor" | "click_anchor" => "click".to_string(),
        _ => body.action_type.clone(),
    };
    action.insert("type".to_string(), Value::String(normalized_type));
    if let Some(target) = body.target {
        action.insert("target".to_string(), target);
    }
    if let Some(selector) = body.selector {
        action.insert("selector".to_string(), Value::String(selector));
    }
    if let Some(href) = body.href {
        action.insert("href".to_string(), Value::String(href));
    }
    if let Some(value) = body.value {
        action.insert("value".to_string(), value);
    }
    if let Some(files) = body.files {
        action.insert("files".to_string(), Value::Array(files));
    }
    if let Some(key) = body.key {
        action.insert("key".to_string(), Value::String(key));
    }
    if let Some(text) = body.text {
        action.insert("text".to_string(), Value::String(text));
    }
    // Flat-form semantic locators. The engine resolves these in Tier
    // 2.5 of `resolve_action_selector_with_intent`. Forwarding them
    // unconditionally — the engine resolver only consults them on
    // actions that need a target (`click`, `hover`, …) and ignores
    // them on `type`/`fill` where the typed value lives in
    // `text`/`value`.
    if let Some(role) = body.role {
        action.insert("role".to_string(), Value::String(role));
    }
    if let Some(label) = body.label {
        action.insert("label".to_string(), Value::String(label));
    }
    if let Some(test_id) = body.test_id {
        action.insert("testId".to_string(), Value::String(test_id));
    }
    if let Some(placeholder) = body.placeholder {
        action.insert("placeholder".to_string(), Value::String(placeholder));
    }
    if let Some(x) = body.x {
        action.insert("x".to_string(), Value::Number(x.into()));
    }
    if let Some(y) = body.y {
        action.insert("y".to_string(), Value::Number(y.into()));
    }
    if let Some(dx) = body.delta_x {
        action.insert("deltaX".to_string(), Value::Number(dx.into()));
    }
    if let Some(dy) = body.delta_y {
        action.insert("deltaY".to_string(), Value::Number(dy.into()));
    }
    if let Some(amount) = body.amount {
        action.insert("amount".to_string(), Value::Number(amount.into()));
    }
    if body.force {
        action.insert("force".to_string(), Value::Bool(true));
    }
    if let Some(dispatch_events) = body.dispatch_events {
        action.insert("dispatchEvents".to_string(), Value::Bool(dispatch_events));
    }
    Value::Object(action)
}

pub async fn sessions_state(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(session) => {
            let mut session = session.lock().await;
            session.touch();
            Json(json!({
                "state": session.session_state(),
                "observation": session.observe(),
            }))
            .into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentStateQuery {
    pub sync_dom: Option<String>,
    pub limit: Option<usize>,
}

pub async fn sessions_agent_state(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<AgentStateQuery>,
) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(session) => {
            let mut session = session.lock().await;
            let sync_dom = matches!(query.sync_dom.as_deref(), Some("true") | Some("1"));
            // Match the response envelope the rest of the surface
            // uses: top-level `state` for the session-state object,
            // top-level `agentState` for the rich agent-friendly
            // projection. Pre-fix this endpoint returned only
            // `{agentState: {...}}` while every other endpoint
            // returned `{state: {...}, observation: {...}}`,
            // forcing agents to special-case shape detection.
            let agent_state = session.agent_state(sync_dom, query.limit);
            // `agent_state` may perform the first lazy runtime DOM sync and
            // update runtime-health diagnostics. Snapshot session state after
            // that work so both envelopes expose the same agentNext.
            let session_state = session.session_state();
            Json(json!({
                "agentState": agent_state,
                "state": session_state,
            }))
            .into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

pub async fn sessions_next(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(session) => {
            let mut session = session.lock().await;
            session.touch();
            let challenge = session.challenge_diagnostics();
            Json(json!({
                "agentNext": session.agent_next_step(),
                "challenge": challenge,
            }))
            .into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChallengeHandoffQuery {
    pub include_visual: Option<String>,
    pub full_page: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub scale: Option<f64>,
}

pub async fn sessions_challenge_handoff(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<ChallengeHandoffQuery>,
) -> Response {
    let Some(handle) = state.session_handle(&id).await else {
        return error_response(StatusCode::NOT_FOUND, "Session not found");
    };
    let mut session = handle.lock().await;
    let full_page = query_bool(query.full_page.as_deref()).unwrap_or(false);
    let include_visual = query_bool(query.include_visual.as_deref());
    let clip = query.width.zip(query.height).map(|(width, height)| {
        json!({
            "x": query.x.unwrap_or(0.0),
            "y": query.y.unwrap_or(0.0),
            "width": width,
            "height": height,
            "scale": query.scale.unwrap_or(1.0),
        })
    });
    Json(challenge_handoff_payload(
        &mut session,
        include_visual,
        full_page,
        clip.as_ref(),
    ))
    .into_response()
}

pub async fn sessions_dialogs(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(session) => {
            let mut session = session.lock().await;
            let dialogs = session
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
            Json(json!({ "dialogs": dialogs })).into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DialogHandlerRequest {
    pub mode: Option<String>,
    pub prompt_text: Option<String>,
}

pub async fn sessions_dialog_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<DialogHandlerRequest>,
) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(session) => {
            let mut session = session.lock().await;
            let mode = body
                .mode
                .as_deref()
                .map(steer_engine::EngineDialogResponseMode::from_label)
                .unwrap_or_default();
            let applied = session.set_dialog_handler(mode, body.prompt_text);
            Json(json!({ "applied": applied })).into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

pub async fn sessions_clipboard_read(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(handle) => {
            let mut session = handle.lock().await;
            Json(json!({ "text": session.clipboard_read() })).into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ClipboardWriteRequest {
    pub text: Option<String>,
}

pub async fn sessions_clipboard_write(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<ClipboardWriteRequest>,
) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(handle) => {
            let mut session = handle.lock().await;
            Json(json!({
                "applied": session.clipboard_write(body.text.unwrap_or_default()),
            }))
            .into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

pub async fn sessions_window_opens(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(session) => {
            let mut session = session.lock().await;
            let opens = session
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
            Json(json!({ "opens": opens })).into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProcessPendingScriptsRequest {
    pub include_observation: Option<bool>,
}

pub async fn sessions_process_pending_scripts(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<ProcessPendingScriptsRequest>>,
) -> Response {
    let include_observation = body
        .map(|Json(body)| body.include_observation.unwrap_or(true))
        .unwrap_or(true);
    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    let payload = process_pending_scripts_payload(&state, &mut session, include_observation).await;
    put_session(&state, &id, session).await;
    Json(payload).into_response()
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkQuery {
    pub limit: Option<usize>,
    pub tail: Option<String>,
    pub resource_type: Option<String>,
    pub resource_types: Option<String>,
    pub status_min: Option<u16>,
    pub status_max: Option<u16>,
    pub errors_only: Option<String>,
    pub api_only: Option<String>,
    pub include_bodies: Option<String>,
    pub include_web_sockets: Option<String>,
    pub include_web_socket_payloads: Option<String>,
    pub web_socket_limit: Option<usize>,
    pub web_socket_tail: Option<String>,
    pub summary_only: Option<String>,
}

pub async fn sessions_network(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<NetworkQuery>,
) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(session) => {
            let mut session = session.lock().await;
            Json(network_log_payload(
                &mut session,
                &network_query_params(query),
            ))
            .into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct HeadersRequest {
    #[serde(default)]
    pub headers: std::collections::HashMap<String, String>,
}

pub async fn sessions_headers(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<HeadersRequest>,
) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(session) => {
            let mut session = session.lock().await;
            session.set_extra_http_headers(body.headers.into_iter().collect());
            session.touch();
            Json(json!({ "state": session.session_state() })).into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

fn network_query_params(query: NetworkQuery) -> serde_json::Map<String, Value> {
    let mut params = serde_json::Map::new();
    if let Some(value) = query.limit {
        params.insert("limit".to_string(), json!(value));
    }
    if let Some(value) = query.tail {
        params.insert("tail".to_string(), json!(value));
    }
    if let Some(value) = query.resource_type {
        params.insert("resourceType".to_string(), json!(value));
    }
    if let Some(value) = query.resource_types {
        params.insert("resourceTypes".to_string(), json!(value));
    }
    if let Some(value) = query.status_min {
        params.insert("statusMin".to_string(), json!(value));
    }
    if let Some(value) = query.status_max {
        params.insert("statusMax".to_string(), json!(value));
    }
    if let Some(value) = query.errors_only {
        params.insert("errorsOnly".to_string(), json!(value));
    }
    if let Some(value) = query.api_only {
        params.insert("apiOnly".to_string(), json!(value));
    }
    if let Some(value) = query.include_bodies {
        params.insert("includeBodies".to_string(), json!(value));
    }
    if let Some(value) = query.include_web_sockets {
        params.insert("includeWebSockets".to_string(), json!(value));
    }
    if let Some(value) = query.include_web_socket_payloads {
        params.insert("includeWebSocketPayloads".to_string(), json!(value));
    }
    if let Some(value) = query.web_socket_limit {
        params.insert("webSocketLimit".to_string(), json!(value));
    }
    if let Some(value) = query.web_socket_tail {
        params.insert("webSocketTail".to_string(), json!(value));
    }
    if let Some(value) = query.summary_only {
        params.insert("summaryOnly".to_string(), json!(value));
    }
    params
}

pub async fn sessions_diagnostics(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    let handle = state.session_handle(&id).await;
    match handle {
        Some(handle) => {
            let mut session = handle.lock().await;
            Json(session_diagnostics_payload(&mut session)).into_response()
        }
        None => error_response(StatusCode::NOT_FOUND, "Session not found"),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvaluateRequest {
    pub expression: String,
    pub include_observation: Option<bool>,
    /// Optional millisecond cap for V8 execution. Defaults to the
    /// agent fast-path budget (1.75 s); callers that legitimately
    /// need longer (deep dynamic `import(…)` probes, large module
    /// graphs, multi-second async fetches) can request up to 30 s.
    /// The engine clamps to that ceiling so a slow agent can't pin
    /// a session worker indefinitely.
    pub timeout_ms: Option<u64>,
}

pub async fn sessions_evaluate(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<EvaluateRequest>,
) -> Response {
    let include_observation = body.include_observation.unwrap_or(false);
    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    let payload = runtime_evaluate_payload(
        &state,
        &mut session,
        &body.expression,
        include_observation,
        body.timeout_ms,
    )
    .await;
    put_session(&state, &id, session).await;
    Json(payload).into_response()
}

pub async fn sessions_extract(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let Some(params) = body.as_object() else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "Extract body must be a JSON object",
        );
    };
    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    let include_observation = params
        .get("includeObservation")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let payload = page_extract_payload(&mut session, params, include_observation);
    put_session(&state, &id, session).await;
    Json(payload).into_response()
}

pub async fn sessions_resolve(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let Some(params) = body.as_object() else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "Resolve body must be a JSON object",
        );
    };
    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    let payload = page_resolve_payload(&mut session, params);
    put_session(&state, &id, session).await;
    Json(payload).into_response()
}

pub async fn sessions_wait(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let Some(params) = body.as_object() else {
        return error_response(StatusCode::BAD_REQUEST, "Wait body must be a JSON object");
    };
    let mut session = match take_session(&state, &id).await {
        Ok(session) => session,
        Err(error) => return error_response(StatusCode::NOT_FOUND, &error.message),
    };
    let payload = page_wait_for_payload(&state, &mut session, params).await;
    put_session(&state, &id, session).await;
    Json(payload).into_response()
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VisualQuery {
    pub format: Option<String>,
    pub full_page: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub scale: Option<f64>,
}

pub async fn sessions_visual(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<VisualQuery>,
) -> Response {
    let Some(handle) = state.session_handle(&id).await else {
        return error_response(StatusCode::NOT_FOUND, "Session not found");
    };
    let mut session = handle.lock().await;
    let full_page = query_bool(query.full_page.as_deref()).unwrap_or(false);
    let clip = query.width.zip(query.height).map(|(width, height)| {
        json!({
            "x": query.x.unwrap_or(0.0),
            "y": query.y.unwrap_or(0.0),
            "width": width,
            "height": height,
            "scale": query.scale.unwrap_or(1.0),
        })
    });
    let visual = render_session_visual(&mut session, full_page, clip.as_ref());
    let _ = query.format; // png/svg formatting handled client-side for now
    Json(json!({ "visual": visual })).into_response()
}

fn query_bool(value: Option<&str>) -> Option<bool> {
    match value?.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" | "on" => Some(true),
        "false" | "0" | "no" | "off" => Some(false),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Live viewer
//
// A human-watchable, render-on-change MJPEG view of a session. It is streamed
// natively from axum as `multipart/x-mixed-replace`, so a bare <img> — or just
// navigating a browser straight at the URL — shows it live with zero client
// JS. Frames render only when the painted page would actually change (gated on
// the cheap `view_fingerprint`: nav generation + worker DOM epoch + scroll),
// and only while a viewer is connected (closing the tab drops the stream and
// stops all work). Everything stays in-memory: PNG bytes are streamed, never
// written to disk.
// ---------------------------------------------------------------------------

/// Multipart boundary token for the MJPEG-style stream.
const VIEW_BOUNDARY: &str = "steerframe";
/// How often the (cheap) view fingerprint is re-checked for a change.
const VIEW_POLL_INTERVAL: Duration = Duration::from_millis(200);
/// Floor on the gap between two renders, so even a trivially cheap page
/// can't drive the renderer faster than ~6–7 fps.
const VIEW_MIN_FRAME_GAP: Duration = Duration::from_millis(150);

struct ViewStreamState {
    weak: Weak<TokioMutex<EngineSession>>,
    last_fingerprint: Option<ViewFingerprint>,
    next_render_allowed: Instant,
    started: bool,
}

/// Frame a raw PNG as one `multipart/x-mixed-replace` part.
fn mjpeg_part(png: &[u8]) -> Bytes {
    let head = format!(
        "--{VIEW_BOUNDARY}\r\nContent-Type: image/png\r\nContent-Length: {}\r\n\r\n",
        png.len(),
    );
    let mut buf = BytesMut::with_capacity(head.len() + png.len() + 2);
    buf.extend_from_slice(head.as_bytes());
    buf.extend_from_slice(png);
    buf.extend_from_slice(b"\r\n");
    buf.freeze()
}

fn decode_png(base64_png: &str) -> Option<Vec<u8>> {
    BASE64_STANDARD.decode(base64_png).ok()
}

/// `GET /sessions/:id/view` — live MJPEG stream of the rendered page.
pub async fn sessions_view(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let Some(handle) = state.session_handle(&id).await else {
        return error_response(StatusCode::NOT_FOUND, "Session not found");
    };
    // Keep only a Weak ref across the (possibly long-lived) stream so a
    // forgotten viewer tab can't pin a destroyed session in memory: once the
    // session leaves the map and no handler holds it, `upgrade()` fails and the
    // stream ends on its own.
    let weak = Arc::downgrade(&handle);
    drop(handle);

    let initial = ViewStreamState {
        weak,
        last_fingerprint: None,
        next_render_allowed: Instant::now(),
        started: false,
    };

    let stream = futures::stream::unfold(initial, |mut st| async move {
        loop {
            let handle = st.weak.upgrade()?; // session gone -> end stream

            let frame = {
                let mut guard = handle.lock().await;
                let fingerprint = guard.view_fingerprint();
                let changed = st.last_fingerprint != Some(fingerprint);
                if (!st.started || changed) && Instant::now() >= st.next_render_allowed {
                    guard.sync_runtime_state_if_dirty();
                    let render_started = Instant::now();
                    let visual = render_session_visual(&mut guard, false, None);
                    let render_took = render_started.elapsed();
                    // Re-read after sync+render so the next iteration compares
                    // against the state we actually painted, not the pre-sync one.
                    let painted = guard.view_fingerprint();
                    drop(guard);
                    Some((visual, painted, render_took))
                } else {
                    None
                }
            };

            match frame {
                Some((visual, painted, render_took)) => {
                    st.started = true;
                    st.last_fingerprint = Some(painted);
                    // Self-throttle: never start the next render until at least
                    // as long as the previous one took has elapsed. On a heavy
                    // page this caps the viewer near 50% of the shared session
                    // lock so the agent stays responsive; on a light page the
                    // floor (VIEW_MIN_FRAME_GAP) governs instead.
                    let gap = render_took.max(VIEW_MIN_FRAME_GAP);
                    st.next_render_allowed = Instant::now() + gap;
                    if let Some(png) = visual.png.as_deref().and_then(decode_png) {
                        // Browsers' `multipart/x-mixed-replace` decoders paint a
                        // part only once the *next* part's header block arrives
                        // (verified against Chrome 148: a single frame on an
                        // idle stream never displays). Since this is a
                        // render-on-change stream that then goes quiet, emit each
                        // rendered frame twice back-to-back: the second copy
                        // makes the browser paint the first, then it holds the
                        // identical second copy, so the latest frame stays on
                        // screen through arbitrary idle. The expensive render ran
                        // once; we only retransmit the bytes.
                        let part = mjpeg_part(&png);
                        let mut framed = BytesMut::with_capacity(part.len() * 2);
                        framed.extend_from_slice(&part);
                        framed.extend_from_slice(&part);
                        return Some((Ok::<Bytes, Infallible>(framed.freeze()), st));
                    }
                    // No PNG this round (oversized-page placeholder or a
                    // transient miss) — wait and retry.
                    sleep(VIEW_POLL_INTERVAL).await;
                }
                None => sleep(VIEW_POLL_INTERVAL).await,
            }
        }
    });

    Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/x-mixed-replace; boundary={VIEW_BOUNDARY}"),
        )
        .header(header::CACHE_CONTROL, "no-store, no-cache, must-revalidate")
        // Defeat reverse-proxy response buffering so frames flush immediately.
        .header("X-Accel-Buffering", "no")
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| {
            error_response(StatusCode::INTERNAL_SERVER_ERROR, "view stream init failed")
        })
}

fn html_response(html: String) -> Response {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], html).into_response()
}

fn escape_html(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// `GET /sessions/:id/live` — minimal HTML wrapper around the MJPEG stream so a
/// human can just open the URL in any browser.
pub async fn sessions_live(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    if state.session_handle(&id).await.is_none() {
        return error_response(StatusCode::NOT_FOUND, "Session not found");
    }
    let safe_id = escape_html(&id);
    let html = format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>steerbrowser · {safe_id}</title>
<style>
  :root {{ color-scheme: dark; }}
  html, body {{ margin: 0; height: 100%; background: #0b0d10; color: #c9d1d9;
    font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }}
  header {{ display: flex; gap: 12px; align-items: center; padding: 8px 12px;
    border-bottom: 1px solid #21262d; }}
  header .dot {{ width: 8px; height: 8px; border-radius: 50%; background: #3fb950; }}
  header code {{ color: #8b949e; }}
  main {{ display: grid; place-items: center; padding: 16px; }}
  img {{ max-width: 100%; height: auto; background: #fff;
    box-shadow: 0 0 0 1px #21262d, 0 8px 30px rgba(0,0,0,.4); }}
</style>
</head>
<body>
<header><span class="dot"></span><strong>steerbrowser</strong><code>{safe_id}</code></header>
<main><img id="view" alt="live session view" src="/sessions/{safe_id}/view"></main>
<script>
  // If the stream ever drops (session reaped, server restart), retry with a
  // cache-busting query so the browser reopens the connection.
  const img = document.getElementById('view');
  img.addEventListener('error', () => {{
    setTimeout(() => {{ img.src = '/sessions/{safe_id}/view?t=' + Date.now(); }}, 1000);
  }});
</script>
</body>
</html>"#
    );
    html_response(html)
}

/// `GET /live` — index of sessions, each linking to its live view.
pub async fn live_index(State(state): State<AppState>) -> Response {
    let handles = state.session_handles_snapshot().await;
    let mut rows = String::new();
    for (id, handle) in &handles {
        // Lock briefly to read the URL; never block the index on a busy agent.
        let url = match timeout(Duration::from_millis(50), handle.lock()).await {
            Ok(guard) => guard.current_url().map(str::to_owned),
            Err(_) => Some("(busy)".to_string()),
        };
        let safe_id = escape_html(id);
        let safe_url = escape_html(url.as_deref().unwrap_or("about:blank"));
        rows.push_str(&format!(
            r#"<li><a href="/sessions/{safe_id}/live">{safe_id}</a> <span>{safe_url}</span></li>"#
        ));
    }
    if handles.is_empty() {
        rows.push_str("<li class=\"empty\">No active sessions.</li>");
    }
    let html = format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>steerbrowser · live sessions</title>
<style>
  :root {{ color-scheme: dark; }}
  body {{ margin: 0; background: #0b0d10; color: #c9d1d9; padding: 24px;
    font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }}
  h1 {{ font-size: 16px; margin: 0 0 16px; }}
  ul {{ list-style: none; padding: 0; margin: 0; }}
  li {{ padding: 10px 12px; border: 1px solid #21262d; border-radius: 8px;
    margin-bottom: 8px; display: flex; gap: 12px; align-items: baseline; }}
  li.empty {{ color: #8b949e; }}
  a {{ color: #58a6ff; text-decoration: none; font-weight: 600; }}
  span {{ color: #8b949e; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
</style>
</head>
<body>
<h1>steerbrowser · live sessions</h1>
<ul>{rows}</ul>
</body>
</html>"#
    );
    html_response(html)
}

pub async fn sessions_destroy(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let removed = {
        let mut sessions = state.sessions.write().await;
        sessions.remove(&id)
    };
    let deleted = removed.is_some();
    if let Some(handle) = removed {
        reap_removed_session(handle).await;
        cdp::prune_removed_sessions(&state, std::slice::from_ref(&id)).await;
    }
    Json(json!({ "deleted": deleted })).into_response()
}

fn error_response(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

#[cfg(test)]
mod direct_tests {
    use super::{
        browse_nav_options, browse_once, concise_transport_reason, navigate_session_with_timeout,
        session_navigation_timeout, BrowseRequest, BrowseWaitFor,
    };
    use crate::AppState;
    use axum::body::Body;
    use axum::http::{header, HeaderMap, Request, StatusCode};
    use axum::response::Html;
    use axum::routing::get;
    use axum::Router;
    use serde_json::{json, Value};
    use steer_engine::EngineSession;
    use tokio::net::TcpListener;
    use tokio::sync::oneshot;
    use tokio::time::{sleep, Duration};
    use tower::ServiceExt;

    async fn spawn_fixture(
        status: StatusCode,
        html: &'static str,
    ) -> (String, oneshot::Sender<()>, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let fixture = tokio::spawn(async move {
            let app = Router::new().route("/", get(move || async move { (status, Html(html)) }));
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await
                .unwrap();
        });
        (format!("http://{address}/"), shutdown_tx, fixture)
    }

    #[test]
    fn one_shot_gc_skip_is_limited_to_requests_without_post_navigation_work() {
        use steer_engine::PostLoadGcPolicy;

        assert_eq!(
            browse_nav_options(false, false, false, false).post_load_gc,
            PostLoadGcPolicy::SkipBeforeImmediateDispose
        );
        assert_eq!(
            browse_nav_options(false, true, false, false).post_load_gc,
            PostLoadGcPolicy::ReclaimForContinuedUse
        );
        assert_eq!(
            browse_nav_options(false, false, true, false).post_load_gc,
            PostLoadGcPolicy::ReclaimForContinuedUse
        );
        assert_eq!(
            browse_nav_options(false, false, false, true).post_load_gc,
            PostLoadGcPolicy::ReclaimForContinuedUse,
            "memory-capped sandboxes keep the final headroom-reclaiming GC"
        );
        assert!(browse_nav_options(true, false, false, false).include_observation_markdown);
        assert!(!browse_nav_options(false, true, false, false).include_observation_markdown);
        assert!(browse_nav_options(false, true, false, false).skip_agent_settle);
        assert!(browse_nav_options(false, false, true, false).skip_agent_settle);
        assert!(!browse_nav_options(false, false, false, false).skip_agent_settle);
        assert!(!browse_nav_options(false, false, false, true).skip_agent_settle);
    }

    #[test]
    fn bootstrap_details_are_reduced_to_safe_direct_reasons() {
        assert_eq!(
            concise_transport_reason(Some("dns error: failed to lookup address")),
            "DNS lookup failed"
        );
        assert_eq!(
            concise_transport_reason(Some("proxy connect: connection refused")),
            "proxy connection failed"
        );
        assert_eq!(
            concise_transport_reason(Some("native transport: handshake failed")),
            "native transport failed"
        );
    }

    #[tokio::test]
    async fn direct_browse_uses_the_same_rendered_page_operation_without_http_api() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let fixture = tokio::spawn(async move {
            const HTML: &str = r#"<!doctype html><title>Direct fixture</title>
                <main id="result">before</main>
                <script>document.querySelector('#result').textContent = 'after';</script>"#;
            let app = Router::new().route("/", get(|| async { Html(HTML) }));
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await
                .unwrap();
        });

        let result = browse_once(
            &AppState::default(),
            BrowseRequest {
                url: format!("http://{address}/"),
                output: Some("text".to_string()),
                timeout: Some(5_000),
                ..BrowseRequest::default()
            },
        )
        .await
        .expect("direct browse");

        let _ = shutdown_tx.send(());
        fixture.await.unwrap();
        assert_eq!(result.status, 200);
        assert_eq!(result.title, "Direct fixture");
        assert!(result.content.contains("after"), "{}", result.content);
        assert!(!result.content.contains("before"), "{}", result.content);
        assert!(result.observation.is_some());
        assert!(result.agent_next.is_some());
    }

    #[tokio::test]
    async fn compact_browse_keeps_rendered_html_but_omits_rich_projection() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let fixture = tokio::spawn(async move {
            const HTML: &str = r#"<!doctype html><title>Compact fixture</title>
                <main id="result">before</main>
                <script>document.querySelector('#result').textContent = 'after';</script>"#;
            let app = Router::new().route("/", get(|| async { Html(HTML) }));
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await
                .unwrap();
        });

        let result = browse_once(
            &AppState::default(),
            BrowseRequest {
                url: format!("http://{address}/"),
                output: Some("html".to_string()),
                timeout: Some(5_000),
                compact: true,
                ..BrowseRequest::default()
            },
        )
        .await
        .expect("compact direct browse");

        let _ = shutdown_tx.send(());
        fixture.await.unwrap();
        assert_eq!(result.status, 200);
        assert_eq!(result.title, "Compact fixture");
        assert!(result.content.contains(">after<"), "{}", result.content);
        assert!(!result.content.contains(">before<"), "{}", result.content);
        assert!(result.observation.is_none());
        assert!(result.agent_next.is_none());
    }

    #[tokio::test]
    async fn stateless_browse_calls_do_not_share_response_cookies() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let fixture = tokio::spawn(async move {
            let app = Router::new()
                .route(
                    "/set",
                    get(|| async {
                        (
                            [(header::SET_COOKIE, "stateless_leak=1; Path=/")],
                            Html("<!doctype html><title>Cookie set</title>"),
                        )
                    }),
                )
                .route(
                    "/echo",
                    get(|headers: HeaderMap| async move {
                        let cookie = headers
                            .get(header::COOKIE)
                            .and_then(|value| value.to_str().ok())
                            .unwrap_or_default();
                        Html(format!(
                            "<!doctype html><title>Cookie echo</title><main>{cookie}</main>"
                        ))
                    }),
                );
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await
                .unwrap();
        });

        let browser_app = crate::app(AppState::default());
        let first = browser_app
            .clone()
            .oneshot(
                Request::post("/browse")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "url": format!("http://{address}/set"),
                            "output": "text"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(first.status(), StatusCode::OK);

        let second = browser_app
            .oneshot(
                Request::post("/browse")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "url": format!("http://{address}/echo"),
                            "output": "text"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(second.status(), StatusCode::OK);
        let body = axum::body::to_bytes(second.into_body(), 1_000_000)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&body).unwrap();
        assert!(
            !payload["content"]
                .as_str()
                .unwrap_or_default()
                .contains("stateless_leak"),
            "{payload}"
        );

        let _ = shutdown_tx.send(());
        fixture.await.unwrap();
    }

    #[tokio::test]
    async fn direct_browse_rejects_non_http_urls_before_starting_a_session() {
        let error = browse_once(
            &AppState::default(),
            BrowseRequest {
                url: "file:///etc/passwd".to_string(),
                ..BrowseRequest::default()
            },
        )
        .await
        .expect_err("file URLs must be rejected");
        assert_eq!(error.to_string(), "Only HTTP/HTTPS URLs are supported");
    }

    #[tokio::test]
    async fn real_http_challenge_status_and_content_remain_a_successful_browser_result() {
        let (url, shutdown, fixture) = spawn_fixture(
            StatusCode::SERVICE_UNAVAILABLE,
            "<!doctype html><title>Challenge</title><main>challenge body stays visible</main>",
        )
        .await;
        let result = browse_once(
            &AppState::default(),
            BrowseRequest {
                url,
                output: Some("text".to_string()),
                timeout: Some(2_000),
                wait_until: Some("networkidle".to_string()),
                ..BrowseRequest::default()
            },
        )
        .await
        .expect("real website HTTP errors remain readable results");
        let _ = shutdown.send(());
        fixture.await.unwrap();

        assert_eq!(result.status, 503);
        assert!(result.content.contains("challenge body stays visible"));
        assert_eq!(
            result
                .challenge
                .as_ref()
                .and_then(|challenge| challenge.get("type"))
                .and_then(Value::as_str),
            Some("generic-block")
        );
    }

    #[tokio::test]
    async fn real_http_599_content_is_not_misclassified_as_a_transport_failure() {
        let status = StatusCode::from_u16(599).unwrap();
        let (url, shutdown, fixture) = spawn_fixture(
            status,
            "<!doctype html><title>Native bootstrap error</title>\
             <h1>Native bootstrap error</h1><pre>connection refused</pre>\
             <main>real origin response</main>",
        )
        .await;
        let result = browse_once(
            &AppState::default(),
            BrowseRequest {
                url,
                output: Some("text".to_string()),
                timeout: Some(2_000),
                ..BrowseRequest::default()
            },
        )
        .await
        .expect("an origin's real HTTP 599 remains a readable browser result");
        let _ = shutdown.send(());
        fixture.await.unwrap();

        assert_eq!(result.status, 599);
        assert!(result.content.contains("real origin response"));
        assert_ne!(
            result
                .agent_next
                .as_ref()
                .and_then(|next| next.get("reason"))
                .and_then(Value::as_str),
            Some("navigation-failed")
        );
    }

    #[tokio::test]
    async fn unmet_networkidle_is_an_explicit_timeout() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let fixture = tokio::spawn(async move {
            let app = Router::new()
                .route(
                    "/",
                    get(|| async {
                        Html(
                            r#"<!doctype html><title>Pending</title><main>usable</main>
                            <script>fetch("/slow").catch(() => {});</script>"#,
                        )
                    }),
                )
                .route(
                    "/slow",
                    get(|| async {
                        sleep(Duration::from_secs(2)).await;
                        ([(header::CONTENT_TYPE, "text/plain")], "finished")
                    }),
                );
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await
                .unwrap();
        });
        let error = browse_once(
            &AppState::default(),
            BrowseRequest {
                url: format!("http://{address}/"),
                timeout: Some(500),
                wait_until: Some("networkidle".to_string()),
                ..BrowseRequest::default()
            },
        )
        .await
        .expect_err("an unsettled networkidle condition must fail at its deadline");
        assert_eq!(error.status, StatusCode::REQUEST_TIMEOUT);
        assert_eq!(
            error.to_string(),
            "Wait-until networkidle timed out after 500 ms"
        );

        let _ = shutdown_tx.send(());
        fixture.await.unwrap();
    }

    #[tokio::test]
    async fn raw_navigation_timeout_is_an_explicit_gateway_timeout() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let fixture = tokio::spawn(async move {
            let app = Router::new().route(
                "/",
                get(|| async {
                    sleep(Duration::from_millis(100)).await;
                    Html("<!doctype html><title>Slow response</title>")
                }),
            );
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await
                .unwrap();
        });

        let error = browse_once(
            &AppState::default(),
            BrowseRequest {
                url: format!("http://{address}/"),
                timeout: Some(5),
                ..BrowseRequest::default()
            },
        )
        .await
        .expect_err("an actual document navigation timeout must not look successful");
        assert_eq!(error.status, StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(error.to_string(), "Navigation timed out after 5 ms");

        let _ = shutdown_tx.send(());
        fixture.await.unwrap();
    }

    #[tokio::test]
    async fn top_level_transport_failure_is_a_concise_bad_gateway_error() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);

        let error = browse_once(
            &AppState::default(),
            BrowseRequest {
                url: format!("http://{address}/"),
                timeout: Some(1_000),
                ..BrowseRequest::default()
            },
        )
        .await
        .expect_err("connection refusal must not become a synthetic page result");

        assert_eq!(error.status, StatusCode::BAD_GATEWAY);
        assert!(error.to_string().starts_with("Navigation failed:"));
        assert!(!error.to_string().contains("Native bootstrap error"));
        assert!(error.to_string().len() < 100, "{}", error);
    }

    #[tokio::test]
    async fn selector_wait_succeeds_and_delay_wait_remains_successful() {
        let (url, shutdown, fixture) = spawn_fixture(
            StatusCode::OK,
            "<!doctype html><title>Wait fixture</title><main id=\"ready\">ready</main>",
        )
        .await;

        for wait_for in [
            BrowseWaitFor::Selector("#ready".to_string()),
            BrowseWaitFor::DelayMs(1),
        ] {
            let result = browse_once(
                &AppState::default(),
                BrowseRequest {
                    url: url.clone(),
                    output: Some("text".to_string()),
                    timeout: Some(1_000),
                    wait_for: Some(wait_for),
                    ..BrowseRequest::default()
                },
            )
            .await
            .expect("satisfied selector and fixed delay remain successful");
            assert_eq!(result.status, 200);
            assert!(result.content.contains("ready"));
        }

        let _ = shutdown.send(());
        fixture.await.unwrap();
    }

    #[tokio::test]
    async fn delay_longer_than_the_remaining_deadline_is_an_explicit_timeout() {
        let (url, shutdown, fixture) =
            spawn_fixture(StatusCode::OK, "<!doctype html><title>Delay</title>").await;
        let error = browse_once(
            &AppState::default(),
            BrowseRequest {
                url,
                timeout: Some(100),
                wait_for: Some(BrowseWaitFor::DelayMs(500)),
                ..BrowseRequest::default()
            },
        )
        .await
        .expect_err("a truncated delay must not be reported as completed");
        assert_eq!(error.status, StatusCode::REQUEST_TIMEOUT);
        assert_eq!(
            error.to_string(),
            "Wait-for delay of 500 ms timed out after 100 ms"
        );

        let _ = shutdown.send(());
        fixture.await.unwrap();
    }

    #[tokio::test]
    async fn unmet_selector_is_408_for_direct_and_http_callers() {
        let (url, shutdown, fixture) =
            spawn_fixture(StatusCode::OK, "<!doctype html><title>No marker</title>").await;
        let error = browse_once(
            &AppState::default(),
            BrowseRequest {
                url: url.clone(),
                timeout: Some(100),
                wait_for: Some(BrowseWaitFor::Selector("#never".to_string())),
                ..BrowseRequest::default()
            },
        )
        .await
        .expect_err("unmet selector must fail at its deadline");
        assert_eq!(error.status, StatusCode::REQUEST_TIMEOUT);
        assert_eq!(
            error.to_string(),
            "Wait-for selector \"#never\" timed out after 100 ms"
        );

        let response = crate::app(AppState::default())
            .oneshot(
                Request::post("/browse")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "url": url,
                            "timeout": 100,
                            "waitFor": { "function": "false" }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::REQUEST_TIMEOUT);
        let body = axum::body::to_bytes(response.into_body(), 4_096)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(payload["error"], "Wait-for function timed out after 100 ms");

        let _ = shutdown.send(());
        fixture.await.unwrap();
    }

    #[tokio::test]
    async fn session_navigation_deadline_is_an_explicit_gateway_timeout() {
        let (url, shutdown, fixture) =
            spawn_fixture(StatusCode::OK, "<!doctype html><title>Too late</title>").await;
        let state = AppState::default();
        let mut session = EngineSession::new("timeout-session".to_string());
        let (_, error) =
            navigate_session_with_timeout(&mut session, &state.client, &url, true, Duration::ZERO)
                .await;
        let error = error.expect("an elapsed navigation must be an API failure");
        assert_eq!(error.status, StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(error.to_string(), "Navigation timed out after 0 ms");

        let _ = shutdown.send(());
        fixture.await.unwrap();
    }

    #[test]
    fn session_navigation_timeout_defaults_and_caps_untrusted_values() {
        assert_eq!(
            session_navigation_timeout(None),
            super::SABP_NAVIGATION_TIMEOUT
        );
        assert_eq!(
            session_navigation_timeout(Some(0)),
            Duration::from_millis(1)
        );
        assert_eq!(
            session_navigation_timeout(Some(u64::MAX)),
            super::SABP_NAVIGATION_TIMEOUT
        );
        assert_eq!(
            session_navigation_timeout(Some(1_234)),
            Duration::from_millis(1_234)
        );
    }

    #[tokio::test]
    async fn session_create_honors_the_request_navigation_timeout() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let fixture = tokio::spawn(async move {
            let app = Router::new().route(
                "/",
                get(|| async {
                    sleep(Duration::from_millis(50)).await;
                    Html("<!doctype html><title>Slow</title>")
                }),
            );
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await
                .unwrap();
        });

        let response = crate::app(AppState::default())
            .oneshot(
                Request::post("/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "url": format!("http://{address}/"),
                            "includeObservation": true,
                            "timeout": 1
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
        let body = axum::body::to_bytes(response.into_body(), 4_096)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(payload["error"], "Navigation timed out after 1 ms");
        assert!(payload["sessionId"].as_str().is_some(), "{payload}");

        let _ = shutdown_tx.send(());
        fixture.await.unwrap();
    }

    #[tokio::test]
    async fn session_create_transport_failure_is_non_2xx_and_session_is_preserved() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);

        let app = crate::app(AppState::default());
        let response = app
            .clone()
            .oneshot(
                Request::post("/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "url": format!("http://{address}/"),
                            "includeObservation": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
        let body = axum::body::to_bytes(response.into_body(), 4_096)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&body).unwrap();
        assert!(
            payload["error"]
                .as_str()
                .is_some_and(|message| message.starts_with("Navigation failed:")),
            "{payload}"
        );
        let session_id = payload["sessionId"]
            .as_str()
            .expect("failed session remains addressable");

        let state_response = app
            .oneshot(
                Request::get(format!("/sessions/{session_id}/state"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(state_response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn session_navigate_transport_failure_is_non_2xx_and_session_is_preserved() {
        let app = crate::app(AppState::default());
        let create_response = app
            .clone()
            .oneshot(
                Request::post("/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"includeObservation":false}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_response.status(), StatusCode::CREATED);
        let body = axum::body::to_bytes(create_response.into_body(), 4_096)
            .await
            .unwrap();
        let created: Value = serde_json::from_slice(&body).unwrap();
        let session_id = created["sessionId"].as_str().unwrap().to_string();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        let navigate_response = app
            .clone()
            .oneshot(
                Request::post(format!("/sessions/{session_id}/navigate"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "url": format!("http://{address}/"),
                            "includeObservation": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(navigate_response.status(), StatusCode::BAD_GATEWAY);
        let body = axum::body::to_bytes(navigate_response.into_body(), 4_096)
            .await
            .unwrap();
        let payload: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(payload["sessionId"], session_id);
        assert!(
            payload["error"]
                .as_str()
                .is_some_and(|message| message.starts_with("Navigation failed:")),
            "{payload}"
        );

        let state_response = app
            .oneshot(
                Request::get(format!("/sessions/{session_id}/state"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(state_response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn session_create_and_navigate_preserve_real_http_challenges() {
        let (url, shutdown, fixture) = spawn_fixture(
            StatusCode::SERVICE_UNAVAILABLE,
            "<!doctype html><title>Challenge</title><main>challenge body</main>",
        )
        .await;
        let app = crate::app(AppState::default());
        let create_response = app
            .clone()
            .oneshot(
                Request::post("/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "url": url, "includeObservation": true }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_response.status(), StatusCode::CREATED);
        let body = axum::body::to_bytes(create_response.into_body(), 1_000_000)
            .await
            .unwrap();
        let created: Value = serde_json::from_slice(&body).unwrap();
        let session_id = created["sessionId"].as_str().unwrap().to_string();
        assert_eq!(created["state"]["challenge"]["status"], 503);
        assert!(
            created["observation"]["extraction"]["text"]
                .as_str()
                .is_some_and(|text| text.contains("challenge body")),
            "{created}"
        );

        let navigate_response = app
            .oneshot(
                Request::post(format!("/sessions/{session_id}/navigate"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "url": url, "includeObservation": true }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(navigate_response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(navigate_response.into_body(), 1_000_000)
            .await
            .unwrap();
        let navigated: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(navigated["state"]["challenge"]["status"], 503);
        assert!(
            navigated["observation"]["extraction"]["text"]
                .as_str()
                .is_some_and(|text| text.contains("challenge body")),
            "{navigated}"
        );

        let _ = shutdown.send(());
        fixture.await.unwrap();
    }
}
