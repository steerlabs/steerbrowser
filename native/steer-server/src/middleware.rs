//! Production middleware: auth, rate limiting, CORS, error normalization.
//!
//! Mirrors the legacy TypeScript Hono middleware so that switching the
//! production entry from Hono to axum is observably equivalent.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{ConnectInfo, Request};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;
use tracing::info;

const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);
/// Default per-IP per-window quota for `/browse` / `/sessions/*` routes.
/// Matches the TS Hono `rateLimiter(300)` argument.
const DEFAULT_LIMIT: u32 = 300;
const RATE_LIMIT_ENV: &str = "STEER_RATE_LIMIT_PER_MIN";
const TRUST_PROXY_ENV: &str = "STEER_TRUST_PROXY_HEADERS";
const PRIMARY_TOKEN_ENV: &str = "STEER_API_TOKEN";
const TOKEN_REGISTRY_ENV: &str = "STEER_API_TOKENS";
const ALLOWED_ORIGINS_ENV: &str = "STEER_ALLOWED_ORIGINS";
const LEGACY_CDP_ALLOWED_ORIGINS_ENV: &str = "STEER_CDP_ALLOWED_ORIGINS";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AuthScope {
    Read,
    Write,
    Admin,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct AuthToken {
    token: String,
    scope: AuthScope,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct AuthConfig {
    tokens: Vec<AuthToken>,
    enabled: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AuthDecision {
    Authorized,
    Missing,
    Invalid,
    Insufficient { token_scope: AuthScope },
}

impl AuthScope {
    fn allows(self, required: AuthScope) -> bool {
        matches!(
            (self, required),
            (AuthScope::Admin, _)
                | (AuthScope::Write, AuthScope::Write)
                | (AuthScope::Write, AuthScope::Read)
                | (AuthScope::Read, AuthScope::Read)
        )
    }

    fn as_str(self) -> &'static str {
        match self {
            AuthScope::Read => "read",
            AuthScope::Write => "write",
            AuthScope::Admin => "admin",
        }
    }
}

#[derive(Default)]
struct RateLimitState {
    windows: HashMap<String, Window>,
}

struct Window {
    count: u32,
    reset_at: Instant,
}

static RATE_STATE: Mutex<Option<RateLimitState>> = Mutex::new(None);

pub async fn request_log(req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let started = Instant::now();
    let response = next.run(req).await;
    let status = response.status().as_u16();
    let elapsed_ms = started.elapsed().as_millis();

    info!(
        %method,
        %path,
        status,
        elapsed_ms,
        "steer-native request"
    );

    response
}

fn client_ip(req: &Request) -> String {
    client_ip_with(req, trust_proxy_headers())
}

fn client_ip_with(req: &Request, trust_proxy: bool) -> String {
    if let Some(ip) = trust_proxy.then(|| forwarded_ip(req.headers())).flatten() {
        return ip.to_string();
    }
    req.extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|peer| peer.0.ip().to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

fn forwarded_ip(headers: &HeaderMap) -> Option<IpAddr> {
    headers
        .get("cf-connecting-ip")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse().ok())
        .or_else(|| {
            headers
                .get("x-forwarded-for")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.split(',').next())
                .and_then(|value| value.trim().parse().ok())
        })
}

fn trust_proxy_headers() -> bool {
    std::env::var(TRUST_PROXY_ENV).ok().is_some_and(|value| {
        let value = value.trim();
        value == "1"
            || value.eq_ignore_ascii_case("true")
            || value.eq_ignore_ascii_case("yes")
            || value.eq_ignore_ascii_case("on")
    })
}

/// Per-IP sliding-window rate limiter. Only applied to mutation routes
/// (`/browse`, `/sessions/*`). `/health`, `/sabp/*` and `/cdp/*` are
/// rate-limited at the proxy layer if at all.
pub async fn rate_limit(req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    let limited = path == "/browse" || path.starts_with("/sessions");
    if !limited {
        return next.run(req).await;
    }

    let limit = configured_rate_limit();
    if limit == 0 {
        return next.run(req).await;
    }

    let ip = client_ip(&req);
    let now = Instant::now();
    let (allowed, remaining, reset_at) = {
        let mut guard = RATE_STATE.lock().unwrap();
        let state = guard.get_or_insert_with(RateLimitState::default);
        let entry = state.windows.entry(ip).or_insert(Window {
            count: 0,
            reset_at: now + RATE_LIMIT_WINDOW,
        });
        if now >= entry.reset_at {
            entry.count = 0;
            entry.reset_at = now + RATE_LIMIT_WINDOW;
        }
        entry.count += 1;
        let remaining = limit.saturating_sub(entry.count);
        let reset_at = entry.reset_at;
        let allowed = entry.count <= limit;
        // Periodic GC so a long-running server doesn't accumulate
        // entries for clients that have stopped calling.
        if state.windows.len() > 10_000 {
            state.windows.retain(|_, w| now < w.reset_at);
        }
        (allowed, remaining, reset_at)
    };

    if !allowed {
        let retry_after = reset_at.saturating_duration_since(now).as_secs();
        let mut response = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "error": "Too many requests",
                "retryAfter": retry_after,
            })),
        )
            .into_response();
        response.headers_mut().insert(
            "X-RateLimit-Limit",
            HeaderValue::from_str(&limit.to_string()).unwrap(),
        );
        response
            .headers_mut()
            .insert("X-RateLimit-Remaining", HeaderValue::from_static("0"));
        return response;
    }

    let mut response = next.run(req).await;
    response.headers_mut().insert(
        "X-RateLimit-Limit",
        HeaderValue::from_str(&limit.to_string()).unwrap(),
    );
    response.headers_mut().insert(
        "X-RateLimit-Remaining",
        HeaderValue::from_str(&remaining.to_string()).unwrap(),
    );
    response
}

pub(crate) fn rate_limit_payload() -> serde_json::Value {
    let limit = configured_rate_limit();
    let tracked_clients = RATE_STATE
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|state| state.windows.len()))
        .unwrap_or_default();
    json!({
        "limitPerMinute": limit,
        "windowSecs": RATE_LIMIT_WINDOW.as_secs(),
        "disabled": limit == 0,
        "trackedClients": tracked_clients,
    })
}

fn configured_rate_limit() -> u32 {
    std::env::var(RATE_LIMIT_ENV)
        .ok()
        .and_then(|value| value.parse::<u32>().ok())
        .unwrap_or(DEFAULT_LIMIT)
}

pub(crate) fn auth_payload() -> serde_json::Value {
    let config = auth_config_from_env();
    json!({
        "disabled": !config.enabled,
        "tokenCount": config.tokens.len(),
        "scopes": config
            .tokens
            .iter()
            .map(|token| token.scope.as_str())
            .collect::<Vec<_>>(),
    })
}

/// Optional bearer-token auth. Activated by `STEER_API_TOKEN` or
/// `STEER_API_TOKENS`. The registry form is semicolon-separated:
/// `reader-token=read;writer-token=write;admin-token=admin`.
pub async fn auth(req: Request, next: Next) -> Response {
    let config = auth_config_from_env();
    if !config.enabled {
        return next.run(req).await;
    };
    let required_scope = required_scope(req.method(), req.uri().path());
    let Some(required_scope) = required_scope else {
        return next.run(req).await;
    };

    let supplied = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(bearer_token);
    let Some(supplied) = supplied else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Missing Authorization header" })),
        )
            .into_response();
    };

    match authorize_token(&config, required_scope, Some(supplied.as_str())) {
        AuthDecision::Authorized => next.run(req).await,
        AuthDecision::Insufficient { token_scope } => (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": "Insufficient token scope",
                "requiredScope": required_scope.as_str(),
                "tokenScope": token_scope.as_str(),
            })),
        )
            .into_response(),
        AuthDecision::Invalid => (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Invalid API token" })),
        )
            .into_response(),
        AuthDecision::Missing => (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Missing Authorization header" })),
        )
            .into_response(),
    }
}

fn authorize_token(
    config: &AuthConfig,
    required_scope: AuthScope,
    supplied: Option<&str>,
) -> AuthDecision {
    let Some(supplied) = supplied else {
        return AuthDecision::Missing;
    };
    match config.tokens.iter().find(|token| token.token == supplied) {
        Some(token) if token.scope.allows(required_scope) => AuthDecision::Authorized,
        Some(token) => AuthDecision::Insufficient {
            token_scope: token.scope,
        },
        None => AuthDecision::Invalid,
    }
}

fn auth_config_from_env() -> AuthConfig {
    auth_config_from_values(
        std::env::var(PRIMARY_TOKEN_ENV).ok().as_deref(),
        std::env::var(TOKEN_REGISTRY_ENV).ok().as_deref(),
    )
}

fn auth_config_from_values(
    primary_token: Option<&str>,
    token_registry: Option<&str>,
) -> AuthConfig {
    let mut tokens = Vec::new();
    let mut enabled = false;

    if let Some(token) = primary_token
        .map(str::trim)
        .filter(|token| !token.is_empty())
    {
        enabled = true;
        tokens.push(AuthToken {
            token: token.to_string(),
            scope: AuthScope::Admin,
        });
    }

    if let Some(registry) = token_registry {
        for entry in registry
            .split(';')
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
        {
            enabled = true;
            let (token, scope) = match entry.split_once('=') {
                Some((token, scope)) => (token.trim(), parse_scope(scope)),
                None => (entry, Some(AuthScope::Admin)),
            };
            if let (false, Some(scope)) = (token.is_empty(), scope) {
                tokens.push(AuthToken {
                    token: token.to_string(),
                    scope,
                });
            }
        }
    }

    AuthConfig { tokens, enabled }
}

fn parse_scope(scope: &str) -> Option<AuthScope> {
    match scope.trim().to_ascii_lowercase().as_str() {
        "read" | "readonly" | "ro" => Some(AuthScope::Read),
        "write" | "readwrite" | "rw" => Some(AuthScope::Write),
        "admin" => Some(AuthScope::Admin),
        _ => None,
    }
}

fn required_scope(method: &Method, path: &str) -> Option<AuthScope> {
    if method == Method::OPTIONS || path == "/health" {
        return None;
    }
    // The WebSocket upgrade is a GET only at the HTTP layer. Once upgraded,
    // CDP can evaluate arbitrary JavaScript, navigate, mutate storage, and
    // read or write files, so it must never be authorized as a read route.
    if path == "/cdp/ws" || path.starts_with("/devtools/") {
        return Some(AuthScope::Write);
    }
    if matches!(
        path.trim_end_matches('/'),
        "/json/new" | "/json/close" | "/json/activate"
    ) || path.starts_with("/json/close/")
        || path.starts_with("/json/activate/")
    {
        return Some(AuthScope::Write);
    }
    if method == Method::GET || method == Method::HEAD {
        return Some(AuthScope::Read);
    }
    Some(AuthScope::Write)
}

fn bearer_token(value: &str) -> Option<String> {
    value
        .strip_prefix("Bearer ")
        .or_else(|| value.strip_prefix("bearer "))
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .map(ToOwned::to_owned)
}

pub async fn cors(req: Request, next: Next) -> Response {
    let decision = if native_client_headers(req.headers()) {
        BrowserOriginDecision::Native
    } else {
        browser_origin_decision(
            req.headers(),
            req.uri().path(),
            std::env::var(ALLOWED_ORIGINS_ENV).ok().as_deref(),
            std::env::var(LEGACY_CDP_ALLOWED_ORIGINS_ENV)
                .ok()
                .as_deref(),
        )
    };
    let origin = match decision {
        BrowserOriginDecision::Native => None,
        BrowserOriginDecision::Allowed(origin) => Some(origin),
        BrowserOriginDecision::Denied => {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "Browser origin is not allowed" })),
            )
                .into_response();
        }
    };

    if req.method() == Method::OPTIONS {
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::NO_CONTENT;
        if let Some(origin) = origin {
            apply_cors_headers(response.headers_mut(), origin);
        }
        return response;
    }
    let mut response = next.run(req).await;
    if let Some(origin) = origin {
        apply_cors_headers(response.headers_mut(), origin);
    }
    response
}

#[derive(Debug, PartialEq, Eq)]
enum BrowserOriginDecision {
    Native,
    Allowed(HeaderValue),
    Denied,
}

pub(crate) fn browser_origin_allowed(headers: &HeaderMap, path: &str) -> bool {
    if native_client_headers(headers) {
        return true;
    }
    browser_origin_allowed_with(
        headers,
        path,
        std::env::var(ALLOWED_ORIGINS_ENV).ok().as_deref(),
        std::env::var(LEGACY_CDP_ALLOWED_ORIGINS_ENV)
            .ok()
            .as_deref(),
    )
}

fn native_client_headers(headers: &HeaderMap) -> bool {
    !headers.contains_key(header::ORIGIN) && !headers.contains_key("sec-fetch-site")
}

pub(crate) fn browser_origin_allowed_with(
    headers: &HeaderMap,
    path: &str,
    allowlist: Option<&str>,
    legacy_cdp_allowlist: Option<&str>,
) -> bool {
    browser_origin_decision(headers, path, allowlist, legacy_cdp_allowlist)
        != BrowserOriginDecision::Denied
}

fn browser_origin_decision(
    headers: &HeaderMap,
    path: &str,
    allowlist: Option<&str>,
    legacy_cdp_allowlist: Option<&str>,
) -> BrowserOriginDecision {
    let origin = headers.get(header::ORIGIN);
    let fetch_site = headers
        .get("sec-fetch-site")
        .and_then(|value| value.to_str().ok())
        .map(str::trim);

    let Some(origin) = origin else {
        // `Sec-Fetch-Site` is the fetch-metadata signal that identifies the
        // caller's relationship to this origin. Native clients such as
        // Node/undici may send `Sec-Fetch-Mode` alone; treating that as a
        // browser request breaks normal SDK use without adding protection.
        // Browsers send `Sec-Fetch-Site`, so cross-site drive-by requests
        // remain fail-closed.
        let Some(site) = fetch_site else {
            return BrowserOriginDecision::Native;
        };
        let explicitly_allowed = host_allowlisted(headers, allowlist)
            || (is_cdp_path(path) && host_allowlisted(headers, legacy_cdp_allowlist));
        return if matches!(site, "same-origin" | "none")
            && (loopback_host(headers) || explicitly_allowed)
        {
            BrowserOriginDecision::Native
        } else {
            BrowserOriginDecision::Denied
        };
    };
    let Ok(origin_text) = origin.to_str() else {
        return BrowserOriginDecision::Denied;
    };
    let origin_text = origin_text.trim();
    if origin_text.is_empty() || normalize_origin(origin_text).is_none() {
        return BrowserOriginDecision::Denied;
    }

    let explicitly_allowed = origin_allowlisted(origin_text, allowlist)
        || (is_cdp_path(path) && origin_allowlisted(origin_text, legacy_cdp_allowlist));
    if !explicitly_allowed && !same_loopback_origin(origin_text, headers) {
        return BrowserOriginDecision::Denied;
    }

    HeaderValue::from_str(origin_text)
        .map(BrowserOriginDecision::Allowed)
        .unwrap_or(BrowserOriginDecision::Denied)
}

fn is_cdp_path(path: &str) -> bool {
    path == "/cdp"
        || path == "/cdp/ws"
        || path.starts_with("/devtools/")
        || path == "/json"
        || path.starts_with("/json/")
}

fn origin_allowlisted(origin: &str, allowlist: Option<&str>) -> bool {
    let Some(allowlist) = allowlist else {
        return false;
    };
    let normalized_origin = normalize_origin(origin);
    allowlist.split(',').map(str::trim).any(|allowed| {
        allowed == "*"
            || normalized_origin
                .as_ref()
                .is_some_and(|origin| normalize_origin(allowed).as_deref() == Some(origin.as_str()))
    })
}

fn host_allowlisted(headers: &HeaderMap, allowlist: Option<&str>) -> bool {
    host_allowlisted_with_scheme(
        headers,
        allowlist,
        trusted_forwarded_scheme(headers).unwrap_or("http"),
    )
}

fn host_allowlisted_with_scheme(
    headers: &HeaderMap,
    allowlist: Option<&str>,
    scheme: &str,
) -> bool {
    let Some(allowlist) = allowlist else {
        return false;
    };
    let Some(host) = request_host_url(headers, scheme) else {
        return false;
    };
    let host_origin = host.origin().ascii_serialization();
    allowlist.split(',').map(str::trim).any(|allowed| {
        if allowed == "*" {
            return true;
        }
        let Ok(allowed) = reqwest::Url::parse(allowed) else {
            return false;
        };
        normalize_origin(allowed.as_str()).as_deref() == Some(host_origin.as_str())
    })
}

fn trusted_forwarded_scheme(headers: &HeaderMap) -> Option<&'static str> {
    if !trust_proxy_headers() {
        return None;
    }
    let forwarded = headers
        .get("forwarded")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .and_then(|hop| {
            hop.split(';').find_map(|parameter| {
                let (name, value) = parameter.split_once('=')?;
                name.trim()
                    .eq_ignore_ascii_case("proto")
                    .then(|| value.trim().trim_matches('"'))
            })
        });
    let candidate = forwarded.or_else(|| {
        headers
            .get("x-forwarded-proto")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(',').next())
            .map(str::trim)
    })?;
    if candidate.eq_ignore_ascii_case("https") {
        Some("https")
    } else if candidate.eq_ignore_ascii_case("http") {
        Some("http")
    } else {
        None
    }
}

fn normalize_origin(origin: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(origin).ok()?;
    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || parsed.path() != "/"
    {
        return None;
    }
    Some(parsed.origin().ascii_serialization())
}

fn same_loopback_origin(origin: &str, headers: &HeaderMap) -> bool {
    let Ok(origin) = reqwest::Url::parse(origin) else {
        return false;
    };
    if !matches!(origin.scheme(), "http" | "https") || !url_host_is_loopback(&origin) {
        return false;
    }
    let Some(host) = request_host_url(headers, origin.scheme()) else {
        return false;
    };
    url_host_is_loopback(&host)
        && origin.host_str() == host.host_str()
        && origin.port_or_known_default() == host.port_or_known_default()
}

fn loopback_host(headers: &HeaderMap) -> bool {
    request_host_url(headers, "http").is_some_and(|url| url_host_is_loopback(&url))
}

fn request_host_url(headers: &HeaderMap, scheme: &str) -> Option<reqwest::Url> {
    let host = headers.get(header::HOST)?.to_str().ok()?.trim();
    if host.is_empty() || host.contains(['/', '@', '?', '#']) {
        return None;
    }
    reqwest::Url::parse(&format!("{scheme}://{host}/")).ok()
}

fn url_host_is_loopback(url: &reqwest::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    }
}

fn apply_cors_headers(headers: &mut HeaderMap, origin: HeaderValue) {
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    headers.append(header::VARY, HeaderValue::from_static("Origin"));
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, PUT, DELETE, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("authorization, content-type"),
    );
    headers.insert(
        header::ACCESS_CONTROL_MAX_AGE,
        HeaderValue::from_static("86400"),
    );
}

#[cfg(test)]
mod tests {
    use super::{
        apply_cors_headers, auth_config_from_values, authorize_token, bearer_token,
        browser_origin_decision, client_ip_with, host_allowlisted_with_scheme, required_scope,
        AuthDecision, AuthScope, AuthToken, BrowserOriginDecision,
    };
    use axum::body::Body;
    use axum::extract::ConnectInfo;
    use axum::http::{header, HeaderMap, HeaderValue, Method, Request};
    use std::net::SocketAddr;

    #[test]
    fn auth_registry_parses_multiple_scoped_tokens_and_legacy_token() {
        let config = auth_config_from_values(
            Some("legacy-admin"),
            Some("reader=read; writer = write ; admin=admin ; implicit-admin"),
        );

        assert_eq!(
            config.tokens,
            vec![
                AuthToken {
                    token: "legacy-admin".to_string(),
                    scope: AuthScope::Admin,
                },
                AuthToken {
                    token: "reader".to_string(),
                    scope: AuthScope::Read,
                },
                AuthToken {
                    token: "writer".to_string(),
                    scope: AuthScope::Write,
                },
                AuthToken {
                    token: "admin".to_string(),
                    scope: AuthScope::Admin,
                },
                AuthToken {
                    token: "implicit-admin".to_string(),
                    scope: AuthScope::Admin,
                },
            ]
        );
    }

    #[test]
    fn auth_scopes_are_hierarchical_for_agent_clients() {
        assert!(AuthScope::Admin.allows(AuthScope::Read));
        assert!(AuthScope::Admin.allows(AuthScope::Write));
        assert!(AuthScope::Write.allows(AuthScope::Read));
        assert!(AuthScope::Write.allows(AuthScope::Write));
        assert!(AuthScope::Read.allows(AuthScope::Read));
        assert!(!AuthScope::Read.allows(AuthScope::Write));
    }

    #[test]
    fn invalid_registry_scope_never_grants_admin_or_disables_auth() {
        let config = auth_config_from_values(None, Some("typo=owner"));

        assert!(config.enabled);
        assert!(config.tokens.is_empty());
        assert_eq!(
            authorize_token(&config, AuthScope::Read, Some("typo")),
            AuthDecision::Invalid
        );

        let mixed = auth_config_from_values(None, Some("reader=read;typo=owner"));
        assert!(mixed.enabled);
        assert_eq!(mixed.tokens.len(), 1);
        assert_eq!(
            authorize_token(&mixed, AuthScope::Write, Some("typo")),
            AuthDecision::Invalid
        );
    }

    #[test]
    fn auth_decision_enforces_read_and_write_scopes() {
        let config = auth_config_from_values(None, Some("reader=read;writer=write;admin=admin"));

        assert_eq!(
            authorize_token(&config, AuthScope::Read, Some("reader")),
            AuthDecision::Authorized
        );
        assert_eq!(
            authorize_token(&config, AuthScope::Write, Some("reader")),
            AuthDecision::Insufficient {
                token_scope: AuthScope::Read
            }
        );
        assert_eq!(
            authorize_token(&config, AuthScope::Read, Some("writer")),
            AuthDecision::Authorized
        );
        assert_eq!(
            authorize_token(&config, AuthScope::Write, Some("writer")),
            AuthDecision::Authorized
        );
        assert_eq!(
            authorize_token(&config, AuthScope::Write, Some("admin")),
            AuthDecision::Authorized
        );
        assert_eq!(
            authorize_token(&config, AuthScope::Read, Some("missing")),
            AuthDecision::Invalid
        );
        assert_eq!(
            authorize_token(&config, AuthScope::Read, None),
            AuthDecision::Missing
        );
    }

    #[test]
    fn auth_required_scope_keeps_health_and_preflight_open() {
        assert_eq!(required_scope(&Method::GET, "/health"), None);
        assert_eq!(required_scope(&Method::OPTIONS, "/sessions"), None);
        assert_eq!(
            required_scope(&Method::GET, "/sessions/id/agent-state"),
            Some(AuthScope::Read)
        );
        assert_eq!(
            required_scope(&Method::POST, "/sessions/id/interact"),
            Some(AuthScope::Write)
        );
        assert_eq!(
            required_scope(&Method::DELETE, "/sessions/id"),
            Some(AuthScope::Write)
        );
        assert_eq!(
            required_scope(&Method::GET, "/cdp/ws"),
            Some(AuthScope::Write)
        );
        assert_eq!(
            required_scope(&Method::GET, "/devtools/page/target-id"),
            Some(AuthScope::Write)
        );
        assert_eq!(
            required_scope(&Method::GET, "/json/new"),
            Some(AuthScope::Write)
        );
        assert_eq!(
            required_scope(&Method::GET, "/json/close/target-id"),
            Some(AuthScope::Write)
        );
        assert_eq!(
            required_scope(&Method::GET, "/json/activate/target-id"),
            Some(AuthScope::Write)
        );
        assert_eq!(
            required_scope(&Method::GET, "/json/list"),
            Some(AuthScope::Read)
        );
    }

    #[test]
    fn bearer_token_requires_bearer_scheme() {
        assert_eq!(bearer_token("Bearer abc123").as_deref(), Some("abc123"));
        assert_eq!(bearer_token("bearer abc123").as_deref(), Some("abc123"));
        assert_eq!(bearer_token("Token abc123"), None);
        assert_eq!(bearer_token("Bearer "), None);
    }

    #[test]
    fn browser_origin_policy_is_closed_except_native_loopback_and_allowlist() {
        let native = HeaderMap::new();
        assert_eq!(
            browser_origin_decision(&native, "/sessions", None, None),
            BrowserOriginDecision::Native
        );

        let mut loopback = HeaderMap::new();
        loopback.insert(header::HOST, "127.0.0.1:9377".parse().unwrap());
        loopback.insert(header::ORIGIN, "http://127.0.0.1:9377".parse().unwrap());
        assert!(matches!(
            browser_origin_decision(&loopback, "/sessions", None, None),
            BrowserOriginDecision::Allowed(_)
        ));
        loopback.insert(header::ORIGIN, "http://127.0.0.1:4000".parse().unwrap());
        assert_eq!(
            browser_origin_decision(&loopback, "/sessions", None, None),
            BrowserOriginDecision::Denied
        );

        let mut remote = HeaderMap::new();
        remote.insert(header::HOST, "steer.internal".parse().unwrap());
        remote.insert(header::ORIGIN, "https://dashboard.example".parse().unwrap());
        assert_eq!(
            browser_origin_decision(&remote, "/sessions", None, None),
            BrowserOriginDecision::Denied
        );
        assert_eq!(
            browser_origin_decision(
                &remote,
                "/sessions",
                Some("https://dashboard.example"),
                None,
            ),
            BrowserOriginDecision::Allowed(HeaderValue::from_static("https://dashboard.example"))
        );
    }

    #[test]
    fn browser_fetch_metadata_and_legacy_cdp_allowlist_are_scoped() {
        let mut native_fetch = HeaderMap::new();
        native_fetch.insert(header::HOST, "127.0.0.1:9377".parse().unwrap());
        native_fetch.insert("sec-fetch-mode", "cors".parse().unwrap());
        assert_eq!(
            browser_origin_decision(&native_fetch, "/health", None, None),
            BrowserOriginDecision::Native
        );

        let mut cross_site = HeaderMap::new();
        cross_site.insert(header::HOST, "127.0.0.1:9377".parse().unwrap());
        cross_site.insert("sec-fetch-site", "cross-site".parse().unwrap());
        assert_eq!(
            browser_origin_decision(&cross_site, "/json/new", None, None),
            BrowserOriginDecision::Denied
        );
        cross_site.insert("sec-fetch-site", "same-origin".parse().unwrap());
        assert_eq!(
            browser_origin_decision(&cross_site, "/json/new", None, None),
            BrowserOriginDecision::Native
        );

        let mut remote_same_origin = HeaderMap::new();
        remote_same_origin.insert(header::HOST, "steer.internal".parse().unwrap());
        remote_same_origin.insert("sec-fetch-site", "same-origin".parse().unwrap());
        assert_eq!(
            browser_origin_decision(&remote_same_origin, "/live", None, None),
            BrowserOriginDecision::Denied
        );
        assert_eq!(
            browser_origin_decision(
                &remote_same_origin,
                "/live",
                Some("http://steer.internal"),
                None,
            ),
            BrowserOriginDecision::Native
        );
        assert!(host_allowlisted_with_scheme(
            &remote_same_origin,
            Some("https://steer.internal"),
            "https"
        ));
        assert!(!host_allowlisted_with_scheme(
            &remote_same_origin,
            Some("https://steer.internal"),
            "http"
        ));

        let mut remote = HeaderMap::new();
        remote.insert(header::HOST, "steer.internal".parse().unwrap());
        remote.insert(header::ORIGIN, "https://dashboard.example".parse().unwrap());
        assert!(matches!(
            browser_origin_decision(
                &remote,
                "/devtools/browser/id",
                None,
                Some("https://dashboard.example"),
            ),
            BrowserOriginDecision::Allowed(_)
        ));
        assert_eq!(
            browser_origin_decision(
                &remote,
                "/sessions",
                None,
                Some("https://dashboard.example"),
            ),
            BrowserOriginDecision::Denied
        );
    }

    #[test]
    fn cors_echoes_the_exact_allowed_origin_and_varies() {
        let mut headers = HeaderMap::new();
        apply_cors_headers(
            &mut headers,
            HeaderValue::from_static("https://dashboard.example"),
        );

        assert_eq!(
            headers.get(header::ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(),
            "https://dashboard.example"
        );
        assert_eq!(headers.get(header::VARY).unwrap(), "Origin");
        assert_ne!(
            headers.get(header::ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(),
            "*"
        );
    }

    #[test]
    fn rate_limit_uses_peer_unless_valid_forwarding_is_trusted() {
        let peer: SocketAddr = "192.0.2.10:4123".parse().unwrap();
        let mut request = Request::builder()
            .header("cf-connecting-ip", "198.51.100.7")
            .header("x-forwarded-for", "203.0.113.8, 10.0.0.2")
            .body(Body::empty())
            .unwrap();
        request.extensions_mut().insert(ConnectInfo(peer));

        assert_eq!(client_ip_with(&request, false), "192.0.2.10");
        assert_eq!(client_ip_with(&request, true), "198.51.100.7");

        request
            .headers_mut()
            .insert("cf-connecting-ip", "not-an-ip".parse().unwrap());
        assert_eq!(client_ip_with(&request, true), "203.0.113.8");
        request
            .headers_mut()
            .insert("x-forwarded-for", "also-invalid".parse().unwrap());
        assert_eq!(client_ip_with(&request, true), "192.0.2.10");
    }
}
