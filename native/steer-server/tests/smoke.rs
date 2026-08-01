use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener as StdTcpListener};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc,
};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use axum::body::Body;
use axum::extract::State;
use axum::http::{header::CONTENT_TYPE, HeaderValue, StatusCode, Uri};
use axum::response::Response;
use axum::routing::any;
use axum::Router;
use serde_json::{json, Value};
use steer_server::AppState;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

struct FixtureServer {
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl FixtureServer {
    fn start(routes: BTreeMap<String, (String, String)>) -> Result<Self> {
        let listener =
            StdTcpListener::bind("127.0.0.1:0").context("failed to bind fixture listener")?;
        listener
            .set_nonblocking(true)
            .context("failed to configure fixture listener")?;
        let addr = listener
            .local_addr()
            .context("failed to read fixture listener address")?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);
        let routes = Arc::new(routes);

        let thread = thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("fixture server runtime should build");

            runtime.block_on(async move {
                let listener =
                    TcpListener::from_std(listener).expect("fixture listener should convert");
                let app = Router::new()
                    .fallback(any(serve_fixture))
                    .with_state(routes);
                tokio::select! {
                    result = axum::serve(listener, app) => {
                        let _ = result;
                    }
                    _ = async move {
                        while !stop_flag.load(Ordering::Relaxed) {
                            tokio::time::sleep(Duration::from_millis(10)).await;
                        }
                    } => {}
                }
            });
        });

        let server = Self {
            addr,
            stop,
            thread: Some(thread),
        };
        wait_for_fixture_ready(server.addr)?;
        Ok(server)
    }

    fn url(&self, path: &str) -> String {
        format!("http://{}{}", self.addr, path)
    }

    fn base_url(&self) -> String {
        format!("http://{}", self.addr)
    }
}

async fn serve_fixture(
    State(routes): State<Arc<BTreeMap<String, (String, String)>>>,
    uri: Uri,
) -> Response {
    let path = uri.path();
    let (status, content_type, body) = routes
        .get(path)
        .or_else(|| routes.get("/"))
        .map(|(content_type, body)| (StatusCode::OK, content_type.clone(), body.clone()))
        .unwrap_or((
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8".to_string(),
            "not found".to_string(),
        ));

    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_str(&content_type)
            .unwrap_or_else(|_| HeaderValue::from_static("text/plain; charset=utf-8")),
    );
    response
}

impl Drop for FixtureServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = std::net::TcpStream::connect(self.addr);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn wait_for_fixture_ready(addr: SocketAddr) -> Result<()> {
    for _ in 0..80 {
        if is_fixture_ready(addr) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(25));
    }
    Err(anyhow!("fixture server did not become ready in time"))
}

fn is_fixture_ready(addr: SocketAddr) -> bool {
    let Ok(mut stream) = std::net::TcpStream::connect(addr) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(200)));
    if stream
        .write_all(
            format!("GET /__steer_ready__ HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n")
                .as_bytes(),
        )
        .is_err()
    {
        return false;
    }
    let mut response = String::new();
    stream.read_to_string(&mut response).is_ok() && response.starts_with("HTTP/1.1")
}

struct NativeServer {
    addr: SocketAddr,
    shutdown: Option<oneshot::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl NativeServer {
    fn start() -> Result<Self> {
        let listener =
            StdTcpListener::bind("127.0.0.1:0").context("failed to bind native listener")?;
        listener
            .set_nonblocking(true)
            .context("failed to configure native listener")?;
        let addr = listener
            .local_addr()
            .context("failed to read native listener address")?;
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        let (shutdown_tx, shutdown_rx) = oneshot::channel();

        let thread = thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("native server runtime should build");

            runtime.block_on(async move {
                let listener =
                    TcpListener::from_std(listener).expect("native listener should convert");
                let server = axum::serve(listener, steer_server::app(AppState::default()));
                let shutdown = async move {
                    let _ = shutdown_rx.await;
                };
                let _ = ready_tx.send(());
                tokio::select! {
                    result = server => {
                        let _ = result;
                    }
                    _ = shutdown => {}
                }
            });
        });

        ready_rx
            .recv()
            .context("failed to receive native server readiness signal")?;
        wait_for_health(addr)?;

        Ok(Self {
            addr,
            shutdown: Some(shutdown_tx),
            thread: Some(thread),
        })
    }

    fn base_url(&self) -> String {
        format!("http://{}", self.addr)
    }
}

impl Drop for NativeServer {
    fn drop(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        let _ = self.thread.take();
    }
}

#[test]
fn sabp_round_trip_persists_runtime_state_and_returns_real_png() -> Result<()> {
    let native_server = NativeServer::start()?;
    let fixture_server = FixtureServer::start(BTreeMap::from([
        (
            "/".to_string(),
            (
                "text/html; charset=utf-8".to_string(),
                r#"
                <!doctype html>
                <html>
                  <head>
                    <title>loading</title>
                    <style>
                      body { margin: 0; font-family: sans-serif; }
                      #run-action { width: 220px; height: 48px; margin: 24px; }
                    </style>
                  </head>
                  <body>
                    <button id="run-action" type="button">Run native action</button>
                    <output id="status">Waiting</output>
                    <script src="/app.js"></script>
                  </body>
                </html>
                "#
                .to_string(),
            ),
        ),
        (
            "/app.js".to_string(),
            (
                "application/javascript; charset=utf-8".to_string(),
                r##"
                window.answer = 42;
                document.title = "loaded";
                document.querySelector("#run-action").addEventListener("click", () => {
                  window.clicked = true;
                  document.querySelector("#status").textContent = "Clicked";
                });
                "##
                .to_string(),
            ),
        ),
    ]))?;

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .context("failed to build blocking RPC client")?;

    let session_id = rpc_call_blocking(
        &client,
        &native_server.base_url(),
        "session.create",
        json!({ "url": fixture_server.url("/") }),
    )?
    .get("sessionId")
    .and_then(Value::as_str)
    .map(str::to_string)
    .context("session.create did not return a sessionId")?;

    let screenshot = rpc_call_blocking(
        &client,
        &native_server.base_url(),
        "computer.screenshot",
        json!({ "sessionId": session_id.clone() }),
    )?;
    assert_eq!(screenshot["mimeType"], json!("image/png"));
    assert_eq!(screenshot["width"], json!(1280));
    assert_eq!(screenshot["height"], json!(720));
    assert!(
        screenshot["data"]
            .as_str()
            .unwrap_or_default()
            .starts_with("iVBORw0KGgo"),
        "computer.screenshot did not return a PNG payload"
    );

    let act_payload = rpc_call_blocking(
        &client,
        &native_server.base_url(),
        "page.act",
        json!({
            "sessionId": session_id.clone(),
            "action": {
                "type": "click",
                "target": { "kind": "css", "value": "#run-action" }
            }
        }),
    )?;
    assert!(act_payload["observation"]["markdown"]
        .as_str()
        .unwrap_or_default()
        .contains("Clicked"));

    let evaluate = rpc_call_blocking(
        &client,
        &native_server.base_url(),
        "runtime.evaluate",
        json!({
            "sessionId": session_id,
            "expression": "return window.answer === 42 && window.clicked === true && document.querySelector('#status')?.textContent === 'Clicked'"
        }),
    )?;
    assert_eq!(evaluate["value"], json!(true));

    Ok(())
}

#[test]
fn page_navigate_round_trip_fetches_the_next_document() -> Result<()> {
    let native_server = NativeServer::start()?;
    let fixture_server = FixtureServer::start(BTreeMap::from([
        (
            "/".to_string(),
            (
                "text/html; charset=utf-8".to_string(),
                r#"
                <!doctype html>
                <html>
                  <head><title>start</title></head>
                  <body><p>Start page</p></body>
                </html>
                "#
                .to_string(),
            ),
        ),
        (
            "/next".to_string(),
            (
                "text/html; charset=utf-8".to_string(),
                r#"
                <!doctype html>
                <html>
                  <head>
                    <title>next</title>
                    <script>window.__navigated = true;</script>
                  </head>
                  <body><h1>Next page</h1></body>
                </html>
                "#
                .to_string(),
            ),
        ),
    ]))?;

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .context("failed to build blocking RPC client")?;

    let session_id = rpc_call_blocking(
        &client,
        &native_server.base_url(),
        "session.create",
        json!({ "url": fixture_server.url("/") }),
    )?
    .get("sessionId")
    .and_then(Value::as_str)
    .map(str::to_string)
    .context("session.create did not return a sessionId")?;

    let navigate = rpc_call_blocking(
        &client,
        &native_server.base_url(),
        "page.navigate",
        json!({
            "sessionId": session_id.clone(),
            "url": fixture_server.url("/next"),
        }),
    )?;
    assert_eq!(navigate["observation"]["title"], json!("next"));
    assert!(navigate["observation"]["markdown"]
        .as_str()
        .unwrap_or_default()
        .contains("Next page"));

    let evaluate = rpc_call_blocking(
        &client,
        &native_server.base_url(),
        "runtime.evaluate",
        json!({
            "sessionId": session_id,
            "expression": "return document.title === 'next' && window.__navigated === true"
        }),
    )?;
    assert_eq!(evaluate["value"], json!(true));

    Ok(())
}

#[test]
#[ignore = "stale TypeScript runtime/fixture comparison harness; native Rust is the only runtime"]
fn native_smoke_corpus_reaches_threshold_and_matches_fixture_outputs() -> Result<()> {
    let repo_root = repo_root();
    let corpus_filter = std::env::var("STEER_NATIVE_SMOKE_ONLY").ok();
    let native_server = NativeServer::start()?;
    let fixture_server = FixtureServer::start(fixture_routes(&repo_root)?)?;

    let summary = run_native_smoke_harness(
        &repo_root,
        &fixture_server.base_url(),
        &native_server.base_url(),
    )?;

    let fixture_failures = summary["fixtureComparisons"]
        .as_array()
        .context("smoke harness did not return fixture comparisons")?
        .iter()
        .filter(|entry| {
            !matches!(
                entry["category"].as_str().unwrap_or_default(),
                "canvas-2d" | "video" | "iframes"
            )
        })
        .filter(|entry| !entry["pass"].as_bool().unwrap_or(false))
        .map(|entry| {
            format!(
                "{} ({}): title={} textWithin={} interactablesWithin={} pngValid={} error={}",
                entry["id"].as_str().unwrap_or("unknown"),
                entry["category"].as_str().unwrap_or("unknown"),
                entry["titleMatch"].as_bool().unwrap_or(false),
                entry["textWithinRange"].as_bool().unwrap_or(false),
                entry["interactablesWithinRange"].as_bool().unwrap_or(false),
                entry["pngValid"].as_bool().unwrap_or(false),
                entry["error"].as_str().unwrap_or(""),
            )
        })
        .collect::<Vec<_>>();
    assert!(
        fixture_failures.is_empty(),
        "fixture parity failures:\n{}",
        fixture_failures.join("\n")
    );

    let pass_count = summary["smoke"]["pass"].as_u64().unwrap_or_default();
    let blocked_count = summary["smoke"]["blocked"].as_u64().unwrap_or_default();
    let error_count = summary["smoke"]["error"].as_u64().unwrap_or_default();
    let live_failures = summary["liveResults"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| entry["status"].as_str().unwrap_or_default() != "pass")
        .map(|entry| {
            format!(
                "{}: status={} title={} textLength={} interactables={} pngValid={} challenge={} error={}",
                entry["id"].as_str().unwrap_or("unknown"),
                entry["status"].as_str().unwrap_or("unknown"),
                entry["title"].as_str().unwrap_or(""),
                entry["textLength"].as_u64().unwrap_or_default(),
                entry["interactables"].as_u64().unwrap_or_default(),
                entry["pngValid"].as_bool().unwrap_or(false),
                entry["challenge"].as_str().unwrap_or(""),
                entry["error"].as_str().unwrap_or(""),
            )
        })
        .collect::<Vec<_>>();
    println!("native smoke summary: pass={pass_count} blocked={blocked_count} error={error_count}");
    if !live_failures.is_empty() {
        println!("native smoke live failures:\n{}", live_failures.join("\n"));
    }
    if corpus_filter.is_none() {
        assert!(
            pass_count >= 28,
            "native smoke corpus pass count dropped below threshold: {}",
            pass_count
        );
    }

    Ok(())
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
}

fn fixture_routes(repo_root: &Path) -> Result<BTreeMap<String, (String, String)>> {
    let fixture_dir = repo_root.join("src").join("__tests__").join("fixtures");
    let mut routes = BTreeMap::new();
    for entry in fs::read_dir(&fixture_dir).context("failed to read fixture directory")? {
        let entry = entry.context("failed to read fixture entry")?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let body = fs::read_to_string(&path)
            .with_context(|| format!("failed to read fixture {}", path.display()))?;
        routes.insert(
            format!("/{file_name}"),
            ("text/html; charset=utf-8".to_string(), body),
        );
    }
    Ok(routes)
}

fn rpc_call_blocking(
    client: &reqwest::blocking::Client,
    base_url: &str,
    method: &str,
    params: Value,
) -> Result<Value> {
    let response = client
        .post(format!("{base_url}/sabp"))
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params,
        }))
        .send()
        .with_context(|| format!("failed to call {method}"))?;

    let payload: Value = response
        .json()
        .with_context(|| format!("failed to decode {method} payload"))?;
    if let Some(error) = payload.get("error") {
        return Err(anyhow!("{} returned error: {}", method, error));
    }
    payload
        .get("result")
        .cloned()
        .with_context(|| format!("{method} returned no result"))
}

fn run_native_smoke_harness(
    repo_root: &PathBuf,
    fixture_base_url: &str,
    native_base_url: &str,
) -> Result<Value> {
    const HARNESS_TIMEOUT: Duration = Duration::from_secs(300);
    let script = r#"
import { readFileSync } from "node:fs";
import { detectChallenge } from "./src/browser/challenge.ts";
import { selectProfile } from "./src/fingerprint/index.ts";
import { renderPage } from "./src/renderer/engine.ts";
import { fixtureHtml } from "./src/__tests__/probe-utils.ts";

function isPng(result) {
  return Boolean(result?.visual?.png) &&
    Array.from(Buffer.from(result.visual.png, "base64").subarray(0, 8)).join(",") === "137,80,78,71,13,10,26,10";
}

function tokenLength(text) {
  return String(text ?? "").trim().split(/\s+/).filter(Boolean).length;
}

function tokenSimilarity(a, b) {
  const left = new Set(String(a ?? "").toLowerCase().split(/\s+/).filter(Boolean));
  const right = new Set(String(b ?? "").toLowerCase().split(/\s+/).filter(Boolean));
  if (left.size === 0) return right.size === 0 ? 1 : 0;
  let overlap = 0;
  for (const token of left) {
    if (right.has(token)) overlap += 1;
  }
  return overlap / left.size;
}

function textWithinRange(tsText, nativeText) {
  const tsLength = tokenLength(tsText);
  const nativeLength = tokenLength(nativeText);
  if (tsLength === 0) return nativeLength === 0;
  const ratio = nativeLength / tsLength;
  return (ratio >= 0.5 && ratio <= 1.5) || tokenSimilarity(tsText, nativeText) >= 0.6;
}

async function withTimeout(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function concurrencyFromEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function mapWithConcurrency(items, concurrency, worker) {
  if (items.length === 0) return [];

  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(concurrency, 1), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const currentIndex = nextIndex++;
        if (currentIndex >= items.length) {
          return;
        }
        results[currentIndex] = await worker(items[currentIndex], currentIndex);
      }
    }),
  );

  return results;
}

(async () => {
  const corpus = JSON.parse(readFileSync("./src/__tests__/corpus.json", "utf8"));
  const onlyId = process.env.STEER_NATIVE_SMOKE_ONLY ?? "";
  const liveTimeoutMs = concurrencyFromEnv("STEER_NATIVE_SMOKE_LIVE_TIMEOUT_MS", 12_000);
  const profile = selectProfile(13);
  const [nativeBaseUrl, fixtureBaseUrl] = process.argv.slice(-2);
  const fixtureConcurrency = concurrencyFromEnv("STEER_NATIVE_SMOKE_FIXTURE_CONCURRENCY", 3);
  const liveConcurrency = concurrencyFromEnv("STEER_NATIVE_SMOKE_LIVE_CONCURRENCY", 1);
  let nextRequestId = 1;

  async function rpc(method, params, timeoutMs) {
    const response = await fetch(new URL("/sabp", nativeBaseUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextRequestId++,
        method,
        params,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = await response.json();
    if (payload.error) {
      throw new Error(`${method}: ${payload.error.message}`);
    }
    return payload.result;
  }

  async function loadNative(url, timeoutMs = 12_000, captureVisual = true) {
    const session = await rpc("session.create", { url }, timeoutMs).catch((error) => {
      throw new Error(`session.create timed out or failed for ${url}: ${error instanceof Error ? error.message : String(error)}`);
    });
    const sessionId = session?.sessionId;
    if (!sessionId) {
      throw new Error(`session.create returned no sessionId for ${url}`);
    }
    try {
      const visual = captureVisual
        ? await rpc("page.visual", { sessionId, format: "png" }, timeoutMs).catch((error) => {
            throw new Error(`page.visual timed out or failed for ${url}: ${error instanceof Error ? error.message : String(error)}`);
          })
        : { visual: undefined };
      const observation = session.observation ?? {};
      const extraction = observation.extraction ?? {};
      return {
        ...extraction,
        title: observation.title ?? extraction.title ?? "",
        visual: visual.visual,
      };
    } finally {
      await rpc("session.close", { sessionId }, 5_000).catch(() => {});
    }
  }

  const selectedCorpus = onlyId
    ? corpus.filter((entry) => entry.id === onlyId)
    : corpus;
  const fixtureEntries = selectedCorpus.filter((entry) => entry.fixture);
  const liveEntries = selectedCorpus.filter((entry) => !entry.fixture);

  const fixtureComparisons = await mapWithConcurrency(
    fixtureEntries,
    fixtureConcurrency,
    async (entry) => {
      try {
        const url = `${fixtureBaseUrl}/${entry.fixture}`;
        const html = fixtureHtml(entry.fixture);
        const tsResult = await renderPage({
          url,
          html,
          profile,
          captureVisual: true,
          format: "png",
        });
        const nativeResult = await withTimeout(
          loadNative(url, 30_000),
          35_000,
          `Timed out processing fixture ${entry.id}`,
        );

        const titleMatch = (tsResult.title ?? "") === (nativeResult.title ?? "");
        const textOk = textWithinRange(tsResult.text, nativeResult.text);
        const interactablesOk = Math.abs(
          (tsResult.interactables?.length ?? 0) - (nativeResult.interactables?.length ?? 0),
        ) <= 5;
        const pngValid = isPng(tsResult) && isPng(nativeResult);
        const fixturePass = titleMatch && textOk && interactablesOk && pngValid;

        return {
          id: entry.id,
          category: entry.category,
          pass: fixturePass,
          titleMatch,
          textWithinRange: textOk,
          interactablesWithinRange: interactablesOk,
          pngValid,
        };
      } catch (error) {
        return {
          id: entry.id,
          category: entry.category,
          pass: false,
          titleMatch: false,
          textWithinRange: false,
          interactablesWithinRange: false,
          pngValid: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  const liveResults = await mapWithConcurrency(
    liveEntries,
    liveConcurrency,
    async (entry) => {
      try {
        const nativeResult = await withTimeout(
          loadNative(entry.url, liveTimeoutMs),
          liveTimeoutMs,
          `Timed out processing live entry ${entry.id}`,
        );
        const title = nativeResult.title ?? "";
        const html = nativeResult.html ?? "";
        const challenge = detectChallenge(200, html, title).type;
        const meaningful = Boolean(title) || (nativeResult.text ?? "").length > 0 || (nativeResult.interactables?.length ?? 0) > 0;
        const pngValid = isPng(nativeResult);
        const status = challenge !== "none"
          ? "blocked"
          : meaningful && pngValid
            ? "pass"
            : "error";
        return {
          id: entry.id,
          status,
          title,
          textLength: String(nativeResult.text ?? "").length,
          interactables: nativeResult.interactables?.length ?? 0,
          pngValid,
          challenge,
        };
      } catch (error) {
        return {
          id: entry.id,
          status: "error",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  let pass = fixtureComparisons.filter((entry) => entry.pass).length;
  let blocked = 0;
  let error = fixtureComparisons.length - pass;
  for (const entry of liveResults) {
    if (entry.status === "pass") pass += 1;
    else if (entry.status === "blocked") blocked += 1;
    else error += 1;
  }

  console.log(JSON.stringify({
    fixtureComparisons,
    liveResults,
    smoke: {
      total: corpus.length,
      pass,
      blocked,
      error,
    },
  }));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
"#;

    let tsx = repo_root
        .join("node_modules")
        .join(".bin")
        .join(if cfg!(windows) { "tsx.cmd" } else { "tsx" });
    let mut child = Command::new(&tsx)
        .args(["-e", script, native_base_url, fixture_base_url])
        .current_dir(repo_root)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| {
            format!(
                "failed to execute native smoke harness at {}",
                tsx.display()
            )
        })?;

    let started = std::time::Instant::now();
    loop {
        if child
            .try_wait()
            .context("failed to poll native smoke harness")?
            .is_some()
        {
            break;
        }
        if started.elapsed() > HARNESS_TIMEOUT {
            let _ = child.kill();
            let output = child
                .wait_with_output()
                .context("failed to collect timed-out smoke harness output")?;
            return Err(anyhow!(
                "native smoke harness exceeded {}s timeout\nstdout:\n{}\nstderr:\n{}",
                HARNESS_TIMEOUT.as_secs(),
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr),
            ));
        }
        thread::sleep(Duration::from_millis(250));
    }

    let output = child
        .wait_with_output()
        .context("failed to collect native smoke harness output")?;

    if !output.status.success() {
        return Err(anyhow!(
            "native smoke harness failed:\nstdout:\n{}\nstderr:\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr),
        ));
    }

    serde_json::from_slice(&output.stdout).context("failed to parse smoke harness JSON")
}

fn wait_for_health(addr: SocketAddr) -> Result<()> {
    for _ in 0..80 {
        if is_healthy(addr) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err(anyhow!("native server did not become healthy in time"))
}

fn is_healthy(addr: SocketAddr) -> bool {
    let Ok(mut stream) = std::net::TcpStream::connect(addr) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(200)));
    if stream
        .write_all(
            format!("GET /health HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n").as_bytes(),
        )
        .is_err()
    {
        return false;
    }
    let mut response = String::new();
    stream.read_to_string(&mut response).is_ok() && response.contains("\"status\":\"ok\"")
}
