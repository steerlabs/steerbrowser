use std::collections::BTreeSet;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener as StdTcpListener};
use std::path::PathBuf;
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use steer_server::{serve, AppState};
use tokio::net::TcpListener;

struct FixtureServer {
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl FixtureServer {
    fn start(html: String) -> Result<Self> {
        let listener =
            StdTcpListener::bind("127.0.0.1:0").context("failed to bind fixture HTTP listener")?;
        listener
            .set_nonblocking(true)
            .context("failed to configure fixture listener")?;
        let addr = listener
            .local_addr()
            .context("failed to read fixture listener address")?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);

        let thread = thread::spawn(move || {
            while !stop_flag.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut request_buffer = [0_u8; 2048];
                        let _ = stream.read(&mut request_buffer);
                        let response = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            html.len(),
                            html
                        );
                        let _ = stream.write_all(response.as_bytes());
                        let _ = stream.flush();
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });

        Ok(Self {
            addr,
            stop,
            thread: Some(thread),
        })
    }

    fn url(&self, path: &str) -> String {
        format!("http://{}{}", self.addr, path)
    }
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "stale TypeScript runtime comparison harness; native Rust is the only runtime"]
async fn compares_native_server_with_typescript_runtime_for_local_fixtures() -> Result<()> {
    let repo_root = repo_root();
    let native_listener = TcpListener::bind("127.0.0.1:0")
        .await
        .context("failed to bind native listener")?;
    let native_addr = native_listener
        .local_addr()
        .context("failed to read native listener address")?;
    let native_base_url = format!("http://{native_addr}");
    let native_server = tokio::spawn(async move {
        let _ = serve(native_listener, AppState::default()).await;
    });
    wait_for_health(native_addr).await?;

    for fixture_name in ["form.html", "article.html"] {
        let html = fs::read_to_string(
            repo_root
                .join("src")
                .join("__tests__")
                .join("fixtures")
                .join(fixture_name),
        )
        .with_context(|| format!("failed to read fixture {fixture_name}"))?;
        let fixture_server = FixtureServer::start(html)?;
        let fixture_url = fixture_server.url(&format!("/fixtures/{fixture_name}"));
        let payload =
            run_cross_runtime_probe(&repo_root, fixture_name, &fixture_url, &native_base_url)?;
        let ts_title = read_summary_string(&payload, "ts", "title");
        let native_title = read_summary_string(&payload, "native", "title");
        let ts_text = read_summary_string(&payload, "ts", "text");
        let native_text = read_summary_string(&payload, "native", "text");
        let ts_interactables = read_summary_usize(&payload, "ts", "interactables");
        let native_interactables = read_summary_usize(&payload, "native", "interactables");
        let ts_png_prefix = read_summary_png_prefix(&payload, "ts");
        let native_png_prefix = read_summary_png_prefix(&payload, "native");
        let ts_width = read_summary_u32(&payload, "ts", "width");
        let ts_height = read_summary_u32(&payload, "ts", "height");
        let native_width = read_summary_u32(&payload, "native", "width");
        let native_height = read_summary_u32(&payload, "native", "height");

        assert_eq!(
            ts_title, native_title,
            "titles diverged for fixture {fixture_name}"
        );

        let similarity = text_token_similarity(ts_text, native_text);
        assert!(
            similarity >= 0.80,
            "text similarity for {fixture_name} dropped below 80%: {similarity:.2}"
        );

        let interactable_delta = ts_interactables.abs_diff(native_interactables);
        let interactable_tolerance = ((ts_interactables as f32) * 0.20).ceil() as usize;
        assert!(
            interactable_delta <= interactable_tolerance.max(1),
            "interactable counts diverged for {fixture_name}: ts={} native={}",
            ts_interactables,
            native_interactables
        );

        assert_eq!(
            ts_png_prefix,
            vec![137, 80, 78, 71, 13, 10, 26, 10],
            "TypeScript runtime did not emit a PNG for {fixture_name}"
        );
        assert_eq!(
            native_png_prefix,
            vec![137, 80, 78, 71, 13, 10, 26, 10],
            "native runtime did not emit a PNG for {fixture_name}"
        );
        assert!(
            ts_width > 0 && ts_height > 0,
            "TypeScript runtime returned empty dimensions for {fixture_name}"
        );
        assert!(
            native_width > 0 && native_height > 0,
            "native runtime returned empty dimensions for {fixture_name}"
        );
    }

    native_server.abort();
    Ok(())
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
}

fn run_cross_runtime_probe(
    repo_root: &PathBuf,
    fixture_name: &str,
    fixture_url: &str,
    native_base_url: &str,
) -> Result<serde_json::Value> {
    let script = r#"
import { renderPage } from "./src/renderer/engine.ts";
import { NativeRuntime } from "./src/runtime/native-client.ts";
import { fixtureHtml } from "./src/__tests__/probe-utils.ts";
import { selectProfile } from "./src/fingerprint/index.ts";

(async () => {
  const [fixtureName, fixtureUrl, nativeBaseUrl] = process.argv.slice(-3);
  const html = fixtureHtml(fixtureName);
  const profile = selectProfile(0);
  const tsResult = await renderPage({
    url: fixtureUrl,
    html,
    profile,
    captureVisual: true,
    format: "png",
  });
  const nativeRuntime = new NativeRuntime(nativeBaseUrl);
  await nativeRuntime.load({ url: fixtureUrl });
  const nativeResult = await nativeRuntime.render({
    captureVisual: true,
    format: "png",
  });
  await nativeRuntime.close();

  const summarize = (result) => ({
    title: result.title ?? "",
    text: result.text ?? "",
    interactables: Array.isArray(result.interactables) ? result.interactables.length : 0,
    png_prefix: result.visual?.png
      ? Array.from(Buffer.from(result.visual.png, "base64").subarray(0, 8))
      : [],
    width: result.visual?.capture?.width ?? 0,
    height: result.visual?.capture?.height ?? 0,
  });

  console.log(JSON.stringify({
    ts: summarize(tsResult),
    native: summarize(nativeResult),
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
    let output = Command::new(&tsx)
        .args(["-e", script, fixture_name, fixture_url, native_base_url])
        .current_dir(repo_root)
        .output()
        .with_context(|| {
            format!(
                "failed to execute TypeScript/native comparison harness at {}",
                tsx.display()
            )
        })?;

    if !output.status.success() {
        return Err(anyhow!(
            "cross-runtime harness failed:\nstdout:\n{}\nstderr:\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr),
        ));
    }

    serde_json::from_slice(&output.stdout).context("failed to parse cross-runtime JSON payload")
}

async fn wait_for_health(addr: SocketAddr) -> Result<()> {
    for _ in 0..80 {
        if tokio::task::spawn_blocking(move || is_healthy(addr))
            .await
            .unwrap_or(false)
        {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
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
    stream.read_to_string(&mut response).is_ok() && response.starts_with("HTTP/1.1 200")
}

fn text_token_similarity(left: &str, right: &str) -> f32 {
    let left_tokens = tokenize(left);
    let right_tokens = tokenize(right);
    if left_tokens.is_empty() && right_tokens.is_empty() {
        return 1.0;
    }
    let (smaller, larger) = if left_tokens.len() <= right_tokens.len() {
        (&left_tokens, &right_tokens)
    } else {
        (&right_tokens, &left_tokens)
    };
    if smaller.is_empty() {
        return 0.0;
    }
    let overlap = smaller
        .iter()
        .filter(|token| larger.contains(*token))
        .count();
    overlap as f32 / smaller.len() as f32
}

fn tokenize(value: &str) -> BTreeSet<String> {
    value
        .split(|character: char| !character.is_alphanumeric())
        .filter_map(|token| {
            let normalized = token.trim().to_ascii_lowercase();
            (normalized.len() >= 2).then_some(normalized)
        })
        .collect()
}

fn read_summary_string<'a>(payload: &'a serde_json::Value, runtime: &str, field: &str) -> &'a str {
    payload[runtime][field].as_str().unwrap_or_default()
}

fn read_summary_usize(payload: &serde_json::Value, runtime: &str, field: &str) -> usize {
    payload[runtime][field].as_u64().unwrap_or_default() as usize
}

fn read_summary_u32(payload: &serde_json::Value, runtime: &str, field: &str) -> u32 {
    payload[runtime][field].as_u64().unwrap_or_default() as u32
}

fn read_summary_png_prefix(payload: &serde_json::Value, runtime: &str) -> Vec<u8> {
    payload[runtime]["png_prefix"]
        .as_array()
        .map(|values| {
            values
                .iter()
                .map(|value| value.as_u64().unwrap_or_default() as u8)
                .collect()
        })
        .unwrap_or_default()
}
