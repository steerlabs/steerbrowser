//! CLI transports.
//!
//! Stateless `fetch` operations run the native engine directly when the
//! resolved target is local. Stateful local commands use an explicitly running
//! `steer serve`; cloud and custom targets use the same thin REST client without
//! a reachability preflight or implicit fallback.

use anyhow::{anyhow, Context, Result};
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};
use std::time::Duration;

const DEFAULT_SERVER_URL: &str = "http://127.0.0.1:8788";
const CLOUD_SERVER_URL: &str = "https://api.steerbrowser.com/v1";

fn normalize_configured_base_url(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
}

fn validated_custom_base_url(base: String) -> Result<String> {
    let parsed = reqwest::Url::parse(&base)
        .map_err(|_| anyhow!("invalid STEER_URL; expected an absolute http:// or https:// URL"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(anyhow!(
            "invalid STEER_URL; expected an absolute http:// or https:// URL"
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(anyhow!(
            "STEER_URL must not contain embedded credentials; use STEER_TOKEN for custom server authentication"
        ));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(anyhow!(
            "STEER_URL may contain a path prefix, but not a query or fragment"
        ));
    }
    Ok(base)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SelectedBy {
    Default,
    CliCloud,
    CliLocal,
    EnvTarget,
    EnvUrl,
}

impl SelectedBy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::CliCloud => "--cloud",
            Self::CliLocal => "--local",
            Self::EnvTarget => "STEER_TARGET",
            Self::EnvUrl => "STEER_URL",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ExecutionTarget {
    Local {
        selected_by: SelectedBy,
    },
    Cloud {
        selected_by: SelectedBy,
    },
    Custom {
        base: String,
        selected_by: SelectedBy,
    },
}

impl ExecutionTarget {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Local { .. } => "local",
            Self::Cloud { .. } => "cloud",
            Self::Custom { .. } => "custom",
        }
    }

    pub fn selected_by(&self) -> SelectedBy {
        match self {
            Self::Local { selected_by }
            | Self::Cloud { selected_by }
            | Self::Custom { selected_by, .. } => *selected_by,
        }
    }

    pub fn is_local(&self) -> bool {
        matches!(self, Self::Local { .. })
    }

    fn base_url(&self) -> &str {
        match self {
            Self::Local { .. } => DEFAULT_SERVER_URL,
            Self::Cloud { .. } => CLOUD_SERVER_URL,
            Self::Custom { base, .. } => base,
        }
    }
}

/// Resolve where client commands execute.
///
/// An explicit CLI flag has the highest precedence. Without one,
/// `STEER_TARGET` and `STEER_URL` are mutually exclusive because accepting both
/// would make the execution location ambiguous. Credentials never select a
/// target.
pub fn resolve_target(
    cli_cloud: bool,
    cli_local: bool,
    env_target: Option<String>,
    env_url: Option<String>,
) -> Result<ExecutionTarget> {
    if cli_cloud && cli_local {
        return Err(anyhow!("--cloud and --local cannot be used together"));
    }
    if cli_cloud {
        return Ok(ExecutionTarget::Cloud {
            selected_by: SelectedBy::CliCloud,
        });
    }
    if cli_local {
        return Ok(ExecutionTarget::Local {
            selected_by: SelectedBy::CliLocal,
        });
    }

    let target = env_target
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let url = normalize_configured_base_url(env_url);
    if target.is_some() && url.is_some() {
        return Err(anyhow!(
            "STEER_TARGET and STEER_URL are both set; unset one or use --local/--cloud explicitly"
        ));
    }

    match target {
        Some(value) if value.eq_ignore_ascii_case("local") => Ok(ExecutionTarget::Local {
            selected_by: SelectedBy::EnvTarget,
        }),
        Some(value) if value.eq_ignore_ascii_case("cloud") => Ok(ExecutionTarget::Cloud {
            selected_by: SelectedBy::EnvTarget,
        }),
        Some(value) => Err(anyhow!(
            "invalid STEER_TARGET {value:?}; expected `local` or `cloud`"
        )),
        None => match url {
            Some(base) if base.eq_ignore_ascii_case(CLOUD_SERVER_URL) => Err(anyhow!(
                "STEER_URL cannot select SteerBrowser Cloud; use --cloud or STEER_TARGET=cloud"
            )),
            Some(base) => Ok(ExecutionTarget::Custom {
                base: validated_custom_base_url(base)?,
                selected_by: SelectedBy::EnvUrl,
            }),
            None => Ok(ExecutionTarget::Local {
                selected_by: SelectedBy::Default,
            }),
        },
    }
}

pub fn resolve_target_from_env(cli_cloud: bool, cli_local: bool) -> Result<ExecutionTarget> {
    resolve_target(
        cli_cloud,
        cli_local,
        std::env::var("STEER_TARGET").ok(),
        std::env::var("STEER_URL").ok(),
    )
}

fn nonblank(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn select_auth_token(
    target: &ExecutionTarget,
    api_key: Option<String>,
    token: Option<String>,
) -> Option<String> {
    let api_key = nonblank(api_key);
    let token = nonblank(token);
    match target {
        ExecutionTarget::Cloud { .. } => api_key,
        ExecutionTarget::Local { .. } | ExecutionTarget::Custom { .. } => token,
    }
}

fn auth_token(target: &ExecutionTarget) -> Option<String> {
    select_auth_token(
        target,
        std::env::var("STEER_API_KEY").ok(),
        std::env::var("STEER_TOKEN").ok(),
    )
}

pub struct RemoteClient {
    base: String,
    token: Option<String>,
    http: reqwest::Client,
}

fn build_remote(target: &ExecutionTarget, require_cloud_key: bool) -> Result<RemoteClient> {
    build_remote_with_token(target, auth_token(target), require_cloud_key)
}

fn build_remote_with_token(
    target: &ExecutionTarget,
    token: Option<String>,
    require_cloud_key: bool,
) -> Result<RemoteClient> {
    if require_cloud_key && matches!(target, ExecutionTarget::Cloud { .. }) && token.is_none() {
        return Err(anyhow!(
            "cloud selected by {}; set STEER_API_KEY or use --local",
            target.selected_by().as_str()
        ));
    }
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .context("building Steer HTTP client")?;
    Ok(RemoteClient {
        base: target.base_url().to_string(),
        token,
        http,
    })
}

pub fn remote_client(target: &ExecutionTarget) -> Result<RemoteClient> {
    build_remote(target, true)
}

async fn health(remote: &RemoteClient) -> bool {
    let mut request = remote
        .http
        .get(format!("{}/health", remote.base))
        .timeout(Duration::from_millis(1500));
    if let Some(token) = &remote.token {
        request = request.bearer_auth(token);
    }
    matches!(
        request.send().await,
        Ok(resp) if resp.status().is_success()
    )
}

/// Build a client for an interactive command. Only the local target gets a
/// friendly `/health` preflight; cloud/custom targets issue exactly the real
/// request and surface its actual response.
pub async fn session_client(target: &ExecutionTarget) -> Result<RemoteClient> {
    let remote = remote_client(target)?;
    if !target.is_local() || health(&remote).await {
        return Ok(remote);
    }
    Err(anyhow!(
        "no Steer server reachable at {}; start one with `steer serve` or use --cloud/STEER_URL",
        remote.base
    ))
}

fn clean_error_field(value: &str, max_chars: usize) -> String {
    let mut clean = value
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if clean.chars().count() > max_chars {
        clean = clean.chars().take(max_chars).collect();
    }
    clean
}

fn response_error(method: &Method, path: &str, status: StatusCode, body: &Value) -> anyhow::Error {
    let mut message = clean_error_field(
        body.get("error")
            .and_then(Value::as_str)
            .or_else(|| body.get("message").and_then(Value::as_str))
            .unwrap_or_else(|| status.canonical_reason().unwrap_or("request failed")),
        512,
    );
    if message.is_empty() {
        message = status
            .canonical_reason()
            .unwrap_or("request failed")
            .to_string();
    }
    let code = body
        .get("code")
        .and_then(Value::as_str)
        .map(|code| clean_error_field(code, 64))
        .filter(|code| !code.is_empty())
        .map(|code| format!(" [{code}]"))
        .unwrap_or_default();
    anyhow!(
        "{method} {path} failed (HTTP {}{code}): {message}",
        status.as_u16()
    )
}

async fn request_json(
    remote: &RemoteClient,
    method: Method,
    path: &str,
    body: Option<&Value>,
    timeout_ms: u64,
) -> Result<Value> {
    let mut request = remote
        .http
        .request(method.clone(), format!("{}{path}", remote.base))
        .timeout(Duration::from_millis(timeout_ms));
    if let Some(body) = body {
        request = request.json(body);
    }
    if let Some(token) = &remote.token {
        request = request.bearer_auth(token);
    }
    let response = request
        .send()
        .await
        .with_context(|| format!("{method} {path} failed at {}", remote.base))?;
    let status = response.status();
    let bytes = response
        .bytes()
        .await
        .with_context(|| format!("reading {method} {path} response"))?;
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(value) => value,
            Err(_) if !status.is_success() => {
                let text = String::from_utf8_lossy(&bytes);
                let excerpt: String = text.chars().take(512).collect();
                json!({ "error": excerpt })
            }
            Err(error) => {
                return Err(error)
                    .with_context(|| format!("decoding {method} {path} response as JSON"));
            }
        }
    };
    if !status.is_success() {
        return Err(response_error(&method, path, status, &parsed));
    }
    Ok(parsed)
}

async fn post(remote: &RemoteClient, path: &str, body: &Value, timeout_ms: u64) -> Result<Value> {
    request_json(remote, Method::POST, path, Some(body), timeout_ms).await
}

async fn get(remote: &RemoteClient, path: &str, timeout_ms: u64) -> Result<Value> {
    request_json(remote, Method::GET, path, None, timeout_ms).await
}

async fn delete(remote: &RemoteClient, path: &str) -> Result<()> {
    request_json(remote, Method::DELETE, path, None, 5000).await?;
    Ok(())
}

async fn server_status(remote: &RemoteClient) -> Result<Value> {
    if !health(remote).await {
        return Ok(json!({ "engine": "down", "url": remote.base }));
    }
    let metrics = get(remote, "/metrics", 3000).await.unwrap_or(Value::Null);
    Ok(json!({ "engine": "up", "url": remote.base, "metrics": metrics }))
}

/// Report the resolved target without leaking credentials. Cloud status is
/// configuration-only; it does not create work or require a health endpoint.
pub async fn status(target: &ExecutionTarget) -> Result<Value> {
    let authenticated = auth_token(target).is_some();
    let mut result = json!({
        "target": target.name(),
        "selectedBy": target.selected_by().as_str(),
        "authenticated": authenticated,
    });
    match target {
        ExecutionTarget::Cloud { .. } => {
            result["endpoint"] = json!(target.base_url());
            result["fetch"] = json!("remote");
        }
        ExecutionTarget::Local { .. } => {
            result["fetch"] = json!("direct");
            result["sessionEndpoint"] = json!(target.base_url());
            let remote = build_remote(target, false)?;
            result["server"] = server_status(&remote).await?;
        }
        ExecutionTarget::Custom { .. } => {
            result["endpoint"] = json!(target.base_url());
            result["fetch"] = json!("remote");
            let remote = build_remote(target, false)?;
            result["server"] = server_status(&remote).await?;
        }
    }
    Ok(result)
}

/// Result of a one-shot page fetch.
#[derive(Debug)]
pub struct Fetched {
    pub status: i64,
    pub final_url: String,
    pub title: String,
    pub content: String,
    pub challenge: Option<String>,
}

/// Optional per-request knobs for `fetch` (mirrors the `/browse` body).
#[derive(Default)]
pub struct FetchOpts {
    pub wait_until: Option<String>,
    pub wait_for: Option<String>,
    pub region: Option<String>,
    pub proxy: Option<String>,
}

fn normalized_output(format: &str) -> &'static str {
    match format {
        "markdown" | "md" => "markdown",
        "text" | "txt" => "text",
        "json" => "json",
        // Default: the whole rendered DOM (outerHTML).
        _ => "html",
    }
}

fn compact_output(format: &str) -> bool {
    normalized_output(format) == "html"
}

fn fetch_request_body(url: &str, format: &str, timeout_ms: u64, opts: FetchOpts) -> Value {
    let output = normalized_output(format);
    let mut body = json!({
        "url": url,
        "output": output,
        "timeout": timeout_ms,
        "compact": compact_output(format)
    });
    if let Some(wait_until) = opts.wait_until {
        body["waitUntil"] = json!(wait_until);
    }
    if let Some(wait_for) = opts.wait_for {
        // A bare integer means milliseconds; anything else is a CSS selector.
        body["waitFor"] = match wait_for.parse::<u64>() {
            Ok(ms) => json!(ms),
            Err(_) => json!(wait_for),
        };
    }
    if let Some(region) = opts.region {
        body["region"] = json!(region);
    }
    if let Some(proxy) = opts.proxy {
        body["proxy"] = json!(proxy);
    }
    body
}

/// Execute a stateless fetch directly against the native runtime.
pub async fn fetch_direct(
    url: &str,
    format: &str,
    timeout_ms: u64,
    opts: FetchOpts,
) -> Result<Fetched> {
    let wait_for = opts.wait_for.map(|wait_for| match wait_for.parse::<u64>() {
        Ok(ms) => steer_server::BrowseWaitFor::DelayMs(ms),
        Err(_) => steer_server::BrowseWaitFor::Selector(wait_for),
    });
    let state = steer_server::AppState::default();
    let result = steer_server::browse_once(
        &state,
        steer_server::BrowseRequest {
            url: url.to_string(),
            output: Some(normalized_output(format).to_string()),
            headers: None,
            timeout: Some(timeout_ms),
            wait_until: opts.wait_until,
            wait_for,
            region: opts.region,
            cookies: None,
            proxy: opts.proxy,
            capture_network: false,
            include_bodies: None,
            compact: compact_output(format),
        },
    )
    .await?;
    Ok(Fetched {
        status: result.status,
        final_url: result.final_url,
        title: result.title,
        content: result.content,
        challenge: result
            .challenge
            .as_ref()
            .and_then(|challenge| challenge.get("type"))
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// `steer fetch <url>` — render the page (JS + dynamic content) and
/// return it in the requested representation. Default is the full
/// rendered DOM (`html`); the engine does no content filtering on that
/// path — the agent gets the whole page and extracts what it needs.
pub async fn fetch_remote(
    remote: &RemoteClient,
    url: &str,
    format: &str,
    timeout_ms: u64,
    opts: FetchOpts,
) -> Result<Fetched> {
    let body = fetch_request_body(url, format, timeout_ms, opts);
    let resp = post(remote, "/browse", &body, timeout_ms + 15_000).await?;
    if let Some(err) = resp.get("error").and_then(Value::as_str) {
        return Err(anyhow!("{err}"));
    }
    let challenge = resp
        .get("challenge")
        .and_then(|c| c.get("type"))
        .and_then(Value::as_str)
        .map(str::to_string);
    Ok(Fetched {
        status: resp.get("status").and_then(Value::as_i64).unwrap_or(0),
        final_url: resp
            .get("finalUrl")
            .and_then(Value::as_str)
            .unwrap_or(url)
            .to_string(),
        title: resp
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        content: resp
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        challenge,
    })
}

/// A compact page snapshot returned after opening/acting on a session, so
/// the agent can see what changed without a separate read call.
#[derive(Debug)]
pub struct Snapshot {
    pub session_id: String,
    pub url: String,
    pub title: String,
    pub links: usize,
    pub interactables: usize,
    pub challenge: Option<String>,
    pub agent_next: Option<String>,
}

fn snapshot_from(session_id: &str, resp: &Value) -> Snapshot {
    let observation = resp.get("observation").cloned().unwrap_or(Value::Null);
    let state = resp.get("state").cloned().unwrap_or(Value::Null);
    let extraction = observation
        .get("extraction")
        .cloned()
        .unwrap_or(Value::Null);
    let url = observation
        .get("url")
        .and_then(Value::as_str)
        .or_else(|| state.get("currentUrl").and_then(Value::as_str))
        .unwrap_or_default()
        .to_string();
    Snapshot {
        session_id: session_id.to_string(),
        url,
        title: observation
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        links: extraction
            .get("links")
            .and_then(Value::as_array)
            .map(Vec::len)
            .unwrap_or(0),
        interactables: extraction
            .get("interactables")
            .and_then(Value::as_array)
            .map(Vec::len)
            .unwrap_or(0),
        challenge: resp
            .get("challenge")
            .or_else(|| observation.get("challenge"))
            .and_then(|c| c.get("type"))
            .and_then(Value::as_str)
            .map(str::to_string),
        agent_next: resp
            .get("agentNext")
            .and_then(|n| n.get("action"))
            .and_then(Value::as_str)
            .map(str::to_string),
    }
}

pub async fn open(remote: &RemoteClient, url: &str, timeout_ms: u64) -> Result<Snapshot> {
    let resp = post(
        remote,
        "/sessions",
        &json!({
            "url": url,
            "includeObservation": true,
            "timeout": timeout_ms
        }),
        timeout_ms.saturating_add(15_000),
    )
    .await?;
    let session_id = resp
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("session was not created"))?
        .to_string();
    Ok(snapshot_from(&session_id, &resp))
}

pub async fn navigate(
    remote: &RemoteClient,
    session_id: &str,
    url: &str,
    timeout_ms: u64,
) -> Result<Snapshot> {
    let resp = post(
        remote,
        &format!("/sessions/{session_id}/navigate"),
        &json!({
            "url": url,
            "includeObservation": true,
            "timeout": timeout_ms
        }),
        timeout_ms.saturating_add(15_000),
    )
    .await?;
    Ok(snapshot_from(session_id, &resp))
}

pub async fn interact(
    remote: &RemoteClient,
    session_id: &str,
    action: Value,
    timeout_ms: u64,
) -> Result<Snapshot> {
    let resp = post(
        remote,
        &format!("/sessions/{session_id}/interact"),
        &action,
        timeout_ms + 15_000,
    )
    .await?;
    Ok(snapshot_from(session_id, &resp))
}

pub async fn evaluate(
    remote: &RemoteClient,
    session_id: &str,
    expression: &str,
    timeout_ms: u64,
) -> Result<Value> {
    let resp = post(
        remote,
        &format!("/sessions/{session_id}/evaluate"),
        &json!({ "expression": expression }),
        timeout_ms,
    )
    .await?;
    Ok(resp.get("value").cloned().unwrap_or(Value::Null))
}

pub async fn read(remote: &RemoteClient, session_id: &str, timeout_ms: u64) -> Result<String> {
    // Ask for the observation so `read` returns the same readable markdown
    // as `fetch`; the extract payload nests page content under `data`, not
    // `extraction`, and the clean markdown lives on the observation.
    let resp = post(
        remote,
        &format!("/sessions/{session_id}/extract"),
        &json!({ "includeObservation": true }),
        timeout_ms,
    )
    .await?;
    for pointer in [
        "/observation/markdown",
        "/observation/extraction/text",
        "/data/text",
    ] {
        if let Some(text) = resp.pointer(pointer).and_then(Value::as_str) {
            if !text.trim().is_empty() {
                return Ok(text.to_string());
            }
        }
    }
    Ok(String::new())
}

pub async fn close(remote: &RemoteClient, session_id: &str) -> Result<()> {
    delete(remote, &format!("/sessions/{session_id}")).await
}

#[cfg(test)]
mod tests {
    use super::{
        build_remote_with_token, compact_output, delete, fetch_remote, fetch_request_body,
        navigate, normalize_configured_base_url, normalized_output, open, resolve_target,
        response_error, select_auth_token, ExecutionTarget, FetchOpts, RemoteClient, SelectedBy,
    };
    use reqwest::{Method, StatusCode};
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    fn read_http_request(socket: &mut impl Read) -> String {
        let mut request = Vec::new();
        let mut buffer = [0_u8; 4096];
        loop {
            let read = socket.read(&mut buffer).expect("read mock request");
            if read == 0 {
                break;
            }
            request.extend_from_slice(&buffer[..read]);
            let Some(header_end) = request.windows(4).position(|window| window == b"\r\n\r\n")
            else {
                continue;
            };
            let headers = String::from_utf8_lossy(&request[..header_end]);
            let content_length = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    if name.eq_ignore_ascii_case("content-length") {
                        value.trim().parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            if request.len() >= header_end + 4 + content_length {
                break;
            }
        }
        String::from_utf8_lossy(&request).into_owned()
    }

    fn one_response(
        status: &str,
        body: &str,
    ) -> (String, mpsc::Receiver<String>, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let address = listener.local_addr().expect("mock address");
        let status = status.to_string();
        let body = body.to_string();
        let (request_tx, request_rx) = mpsc::channel();
        let handle = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().expect("accept mock request");
            request_tx
                .send(read_http_request(&mut socket))
                .expect("capture mock request");
            let response = format!(
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            socket
                .write_all(response.as_bytes())
                .expect("write mock response");
        });
        (format!("http://{address}"), request_rx, handle)
    }

    #[test]
    fn configured_server_url_is_explicit_and_normalized() {
        assert_eq!(normalize_configured_base_url(None), None);
        assert_eq!(normalize_configured_base_url(Some("  ".into())), None);
        assert_eq!(
            normalize_configured_base_url(Some(" https://steer.example/api/// ".into())),
            Some("https://steer.example/api".into())
        );
    }

    #[test]
    fn output_aliases_match_remote_browse_contract() {
        assert_eq!(normalized_output("md"), "markdown");
        assert_eq!(normalized_output("txt"), "text");
        assert_eq!(normalized_output("json"), "json");
        assert_eq!(normalized_output("html"), "html");
        assert_eq!(normalized_output("unknown"), "html");
    }

    #[test]
    fn compact_fetch_is_reserved_for_html_output() {
        assert!(compact_output("html"));
        assert!(compact_output("unknown"));
        for semantic in ["markdown", "md", "text", "txt", "json"] {
            assert!(
                !compact_output(semantic),
                "{semantic} needs the semantic observation path"
            );
        }
    }

    #[test]
    fn remote_fetch_request_preserves_the_requested_output_projection() {
        let markdown = fetch_request_body(
            "https://example.com",
            "markdown",
            45_000,
            FetchOpts::default(),
        );
        assert_eq!(markdown["output"], "markdown");
        assert_eq!(markdown["compact"], false);

        let html = fetch_request_body("https://example.com", "html", 45_000, FetchOpts::default());
        assert_eq!(html["output"], "html");
        assert_eq!(html["compact"], true);
    }

    #[test]
    fn target_resolution_defaults_local_and_accepts_explicit_env_targets() {
        assert_eq!(
            resolve_target(false, false, None, None).unwrap(),
            ExecutionTarget::Local {
                selected_by: SelectedBy::Default
            }
        );
        assert_eq!(
            resolve_target(false, false, Some(" CLOUD ".into()), None).unwrap(),
            ExecutionTarget::Cloud {
                selected_by: SelectedBy::EnvTarget
            }
        );
        assert_eq!(
            resolve_target(false, false, Some("local".into()), None).unwrap(),
            ExecutionTarget::Local {
                selected_by: SelectedBy::EnvTarget
            }
        );
        assert_eq!(
            resolve_target(false, false, Some("  ".into()), None).unwrap(),
            ExecutionTarget::Local {
                selected_by: SelectedBy::Default
            }
        );
    }

    #[test]
    fn target_resolution_uses_url_only_for_an_explicit_custom_target() {
        assert_eq!(
            resolve_target(
                false,
                false,
                None,
                Some(" https://steer.example/api/// ".into())
            )
            .unwrap(),
            ExecutionTarget::Custom {
                base: "https://steer.example/api".into(),
                selected_by: SelectedBy::EnvUrl
            }
        );
    }

    #[test]
    fn custom_target_accepts_path_prefixes_but_rejects_credential_leaks() {
        assert_eq!(
            resolve_target(
                false,
                false,
                None,
                Some(" https://steer.example/api/v1/// ".into())
            )
            .unwrap(),
            ExecutionTarget::Custom {
                base: "https://steer.example/api/v1".into(),
                selected_by: SelectedBy::EnvUrl
            }
        );

        let secret = "do-not-print-this-secret";
        let error = resolve_target(
            false,
            false,
            None,
            Some(format!("https://agent:{secret}@steer.example/api")),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("must not contain embedded credentials"));
        assert!(!error.contains(secret), "{error}");
        assert!(!error.contains("agent"), "{error}");

        for url in [
            "file:///tmp/steer.sock",
            "https://steer.example/api?token=secret",
            "https://steer.example/api#secret",
        ] {
            let error = resolve_target(false, false, None, Some(url.into()))
                .unwrap_err()
                .to_string();
            assert!(!error.contains("secret"), "{error}");
        }
    }

    #[test]
    fn official_cloud_url_requires_explicit_cloud_target_selection() {
        for url in [
            "https://api.steerbrowser.com/v1",
            " https://api.steerbrowser.com/v1/// ",
            "HTTPS://API.STEERBROWSER.COM/V1",
        ] {
            let error = resolve_target(false, false, None, Some(url.into()))
                .unwrap_err()
                .to_string();
            assert!(error.contains("use --cloud or STEER_TARGET=cloud"));
        }
    }

    #[test]
    fn cli_target_override_has_highest_precedence() {
        assert_eq!(
            resolve_target(
                true,
                false,
                Some("invalid".into()),
                Some("https://custom.example".into())
            )
            .unwrap(),
            ExecutionTarget::Cloud {
                selected_by: SelectedBy::CliCloud
            }
        );
        assert_eq!(
            resolve_target(
                false,
                true,
                Some("cloud".into()),
                Some("https://custom.example".into())
            )
            .unwrap(),
            ExecutionTarget::Local {
                selected_by: SelectedBy::CliLocal
            }
        );
    }

    #[test]
    fn ambiguous_or_invalid_target_configuration_fails_closed() {
        let conflicting = resolve_target(
            false,
            false,
            Some("cloud".into()),
            Some("https://custom.example".into()),
        )
        .unwrap_err()
        .to_string();
        assert!(conflicting.contains("STEER_TARGET and STEER_URL"));

        let invalid = resolve_target(false, false, Some("production".into()), None)
            .unwrap_err()
            .to_string();
        assert!(invalid.contains("expected `local` or `cloud`"));

        let flags = resolve_target(true, true, None, None)
            .unwrap_err()
            .to_string();
        assert!(flags.contains("--cloud and --local"));
    }

    #[test]
    fn credentials_are_scoped_to_the_resolved_target() {
        let cloud = ExecutionTarget::Cloud {
            selected_by: SelectedBy::CliCloud,
        };
        assert_eq!(
            select_auth_token(
                &cloud,
                Some(" cloud-key ".into()),
                Some("must-not-win".into()),
            ),
            Some("cloud-key".into())
        );
        assert_eq!(
            select_auth_token(&cloud, Some(" ".into()), Some("must-not-leak".into())),
            None
        );

        let local = ExecutionTarget::Local {
            selected_by: SelectedBy::Default,
        };
        assert_eq!(
            select_auth_token(
                &local,
                Some("must-not-leak".into()),
                Some(" local-admin ".into())
            ),
            Some("local-admin".into())
        );
        assert_eq!(
            select_auth_token(&local, Some("must-not-leak".into()), None),
            None
        );

        let missing = match build_remote_with_token(&cloud, None, true) {
            Ok(_) => panic!("cloud commands require credentials"),
            Err(error) => error.to_string(),
        };
        assert!(missing.contains("cloud selected by --cloud"));
        assert!(missing.contains("STEER_API_KEY"));
    }

    #[test]
    fn api_errors_preserve_http_status_code_and_message() {
        let error = response_error(
            &Method::POST,
            "/browse",
            StatusCode::PAYMENT_REQUIRED,
            &json!({
                "error": "Insufficient credits.",
                "code": "insufficient_funds"
            }),
        )
        .to_string();
        assert!(error.contains("HTTP 402"));
        assert!(error.contains("[insufficient_funds]"));
        assert!(error.contains("Insufficient credits."));
    }

    #[test]
    fn api_errors_are_bounded_single_line_terminal_safe_text() {
        let hostile = format!("\u{1b}[31mfirst\r\nsecond\u{7}{}", "x".repeat(1_000));
        let error = response_error(
            &Method::POST,
            "/browse",
            StatusCode::BAD_GATEWAY,
            &json!({
                "error": hostile,
                "code": "bad\ncode"
            }),
        )
        .to_string();

        assert!(!error.contains('\u{1b}'), "{error:?}");
        assert!(!error.contains('\r'), "{error:?}");
        assert!(!error.contains('\n'), "{error:?}");
        assert!(error.contains("[bad code]"), "{error}");
        assert!(error.len() < 650, "{}", error.len());
    }

    #[tokio::test]
    async fn failed_delete_is_not_reported_as_success() {
        let (base, request_rx, server) = one_response(
            "403 Forbidden",
            r#"{"error":"Session does not belong to this key.","code":"forbidden"}"#,
        );
        let remote = RemoteClient {
            base,
            token: None,
            http: reqwest::Client::builder()
                .no_proxy()
                .build()
                .expect("build mock HTTP client"),
        };
        let error = delete(&remote, "/sessions/ses_test")
            .await
            .expect_err("failed delete must propagate")
            .to_string();
        assert!(error.contains("HTTP 403"));
        assert!(error.contains("[forbidden]"));
        assert!(error.contains("Session does not belong to this key."));

        let request = request_rx.recv().expect("captured request");
        assert!(request.starts_with("DELETE /sessions/ses_test HTTP/1.1"));
        server.join().expect("mock server exits");
    }

    #[tokio::test]
    async fn remote_fetch_propagates_transport_and_wait_http_failures() {
        for (status, body, expected) in [
            (
                "502 Bad Gateway",
                r#"{"error":"Navigation failed: connection refused"}"#,
                "Navigation failed: connection refused",
            ),
            (
                "408 Request Timeout",
                r##"{"error":"Wait-for selector \"#never\" timed out after 100 ms"}"##,
                "Wait-for selector",
            ),
        ] {
            let (base, request_rx, server) = one_response(status, body);
            let remote = RemoteClient {
                base,
                token: None,
                http: reqwest::Client::builder()
                    .no_proxy()
                    .build()
                    .expect("build mock HTTP client"),
            };
            let error = fetch_remote(
                &remote,
                "https://example.com",
                "html",
                100,
                FetchOpts::default(),
            )
            .await
            .expect_err("remote browse failure must propagate")
            .to_string();
            assert!(error.contains(expected), "{error}");
            assert!(!error.contains("Native bootstrap error"), "{error}");

            let request = request_rx.recv().expect("captured request");
            assert!(request.starts_with("POST /browse HTTP/1.1"));
            server.join().expect("mock server exits");
        }
    }

    #[tokio::test]
    async fn remote_fetch_preserves_real_http_error_content_and_challenge() {
        let (base, request_rx, server) = one_response(
            "200 OK",
            r#"{
                "status":503,
                "finalUrl":"https://example.com/challenge",
                "title":"Challenge",
                "content":"rendered challenge body",
                "challenge":{"type":"generic-block"}
            }"#,
        );
        let remote = RemoteClient {
            base,
            token: None,
            http: reqwest::Client::builder()
                .no_proxy()
                .build()
                .expect("build mock HTTP client"),
        };
        let result = fetch_remote(
            &remote,
            "https://example.com",
            "text",
            1_000,
            FetchOpts::default(),
        )
        .await
        .expect("real website status remains a successful browser result");
        assert_eq!(result.status, 503);
        assert_eq!(result.content, "rendered challenge body");
        assert_eq!(result.challenge.as_deref(), Some("generic-block"));

        let request = request_rx.recv().expect("captured request");
        assert!(request.starts_with("POST /browse HTTP/1.1"));
        server.join().expect("mock server exits");
    }

    #[tokio::test]
    async fn remote_open_and_navigate_propagate_navigation_failures() {
        let cases = [
            (
                "/sessions",
                "502 Bad Gateway",
                r#"{"error":"Navigation failed: connection refused","sessionId":"failed-open"}"#,
                "Navigation failed: connection refused",
            ),
            (
                "/sessions/live-session/navigate",
                "504 Gateway Timeout",
                r#"{"error":"Navigation timed out after 30000 ms","sessionId":"live-session"}"#,
                "Navigation timed out after 30000 ms",
            ),
        ];

        for (path, status, body, expected) in cases {
            let (base, request_rx, server) = one_response(status, body);
            let remote = RemoteClient {
                base,
                token: None,
                http: reqwest::Client::builder()
                    .no_proxy()
                    .build()
                    .expect("build mock HTTP client"),
            };
            let result = if path == "/sessions" {
                open(&remote, "https://example.com", 1_000).await
            } else {
                navigate(&remote, "live-session", "https://example.com", 1_000).await
            };
            let error = result
                .expect_err("navigation HTTP errors must propagate")
                .to_string();
            assert!(error.contains(expected), "{error}");

            let request = request_rx.recv().expect("captured request");
            assert!(
                request.starts_with(&format!("POST {path} HTTP/1.1")),
                "{request}"
            );
            assert!(request.contains(r#""timeout":1000"#), "{request}");
            server.join().expect("mock server exits");
        }
    }
}
