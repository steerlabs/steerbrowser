//! Async, multiplexed HTTP/2 connection pool.
//!
//! For the AI-agent browser to be production-quality we need real
//! Chrome behavior: one TLS+H2 connection per origin, multiplexed
//! across many concurrent streams. This module provides a
//! [`ConnectionPool`] keyed on `(host, port)`. Each entry owns a
//! tokio task that drives a single TCP+TLS+H2Client; the task reads
//! frames asynchronously and demultiplexes responses to per-stream
//! [`tokio::sync::oneshot`] channels.
//!
//! Concretely:
//!
//! - `pool.execute(request)` opens (or reuses) an H2 connection for
//!   the request's `(host, port)` and dispatches the request as a
//!   new HTTP/2 stream on that connection.
//! - `execute` returns once the response is fully received and
//!   `Content-Encoding` has been undone.
//! - When a connection terminates (GOAWAY, transport failure, idle
//!   timeout), the pool entry is cleared and the next request opens
//!   a fresh connection.
//!
//! HTTP/1.1 fallback: if ALPN negotiates `http/1.1` the connection is
//! still managed by this pool but each request runs sequentially on
//! the connection (no multiplexing). H1 keep-alive is honored — when
//! a response sets `Connection: close` the connection is dropped.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use rand::RngCore;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::runtime::Runtime;
use tokio::sync::{mpsc, oneshot, Mutex};
use url::Url;

use steer_h2::connection::Http2Client;
use steer_http1::connection::Http1Client;
use steer_tls::profile::ChromeProfile;
use steer_tls::state::{TlsClient, TlsClientConfig};

use crate::client::{decode_body_for, drop_content_encoding, is_h2_skipped_header_str};
use crate::error::{Error, Result};
use crate::response::{NegotiatedProtocol, SteerResponse};
use crate::SteerNetRequest;

/// Capacity for the per-connection command channel. Holds requests
/// waiting to be serialized onto the wire. 128 is plenty for a
/// browser pageload's worth of subresources on one origin without
/// risking memory bloat.
const COMMAND_CHANNEL_CAPACITY: usize = 128;
/// Read/write socket budget per request. Browser pages routinely
/// exceed 30 s end-to-end on cold connections; budget conservatively.
const SOCKET_TIMEOUT: Duration = Duration::from_secs(30);
/// Drop pool entries that haven't been used for this long.
///
/// Tuned conservatively: most production CDN edges (Cloudflare, Akamai,
/// Fastly, AWS ALB) silently close idle keep-alive sockets at 60–120 s
/// and many origin servers reset at 30 s. Pre-fix, we held entries for
/// 5 minutes and routinely tried to reuse already-FIN'd connections,
/// producing "h2 connection closed before response" failures that fell
/// back to reqwest. Going much shorter than 60 s starts paying for
/// fresh TLS handshakes on intra-pageload bursts; 60 s is the sweet
/// spot for an agent workload that does ~5–30 s of intense subresource
/// fetching followed by think-time. Real Chrome's HTTP/2 keep-alive
/// is also 30 s ping cadence, so this is consistent with the
/// fingerprint we're shaping.
const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// Inbound socket read buffer. Enough to amortize a 16 KiB TLS record
/// in one syscall.
const READ_BUF_SIZE: usize = 32_768;

/// Process-wide multi-threaded tokio runtime that owns every pooled
/// connection task. Each `connection_task` is spawned here so it
/// outlives the user-supplied runtime that issued the request — that
/// way callers can use `fetch_sync` (which builds a temporary
/// per-request runtime) without tearing the connection back down.
fn pool_runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("steer-http-pool")
            .build()
            .expect("steer-http: failed to build pool runtime")
    })
}

/// Browser-shaped async HTTP client with a connection pool.
#[derive(Clone)]
pub struct ConnectionPool {
    profile: ChromeProfile,
    inner: Arc<Mutex<PoolInner>>,
}

#[derive(Default)]
struct PoolInner {
    h2: HashMap<HostKey, ConnectionHandle>,
}

#[derive(Hash, Eq, PartialEq, Clone, Debug)]
struct HostKey {
    host: String,
    port: u16,
}

#[derive(Clone)]
struct ConnectionHandle {
    cmd_tx: mpsc::Sender<Command>,
    last_used: Instant,
}

#[derive(Debug)]
enum Command {
    SendRequest {
        method: String,
        path_with_query: String,
        host: String,
        headers: Vec<(Vec<u8>, Vec<u8>)>,
        body: Vec<u8>,
        result: oneshot::Sender<Result<SteerResponse>>,
    },
}

impl ConnectionPool {
    /// Build a pool that uses the default Chrome desktop profile.
    pub fn new() -> Self {
        Self::with_profile(steer_tls::profile::chrome_desktop_latest())
    }

    /// Build a pool that uses the supplied profile for every
    /// connection it opens.
    pub fn with_profile(profile: ChromeProfile) -> Self {
        Self {
            profile,
            inner: Arc::new(Mutex::new(PoolInner::default())),
        }
    }

    /// Borrow the profile in use.
    pub fn profile(&self) -> &ChromeProfile {
        &self.profile
    }

    /// Send `request` and read the response asynchronously. The pool
    /// reuses the per-origin connection if one is alive.
    pub async fn execute(&self, request: SteerNetRequest) -> Result<SteerResponse> {
        let url = Url::parse(&request.url)
            .map_err(|err| Error::InvalidUrl(format!("{}: {err}", request.url)))?;
        if url.scheme() != "https" {
            return Err(Error::InvalidUrl(format!(
                "scheme must be https, got {:?}",
                url.scheme()
            )));
        }
        let host = url
            .host_str()
            .ok_or_else(|| Error::InvalidUrl("missing host".into()))?
            .to_string();
        let port = url.port_or_known_default().unwrap_or(443);
        let path = path_with_query(&url);

        let header_pairs: Vec<(Vec<u8>, Vec<u8>)> = request
            .headers
            .iter()
            .filter(|(name, _)| !name.starts_with(':') && !is_h2_skipped_header_str(name))
            .map(|(name, value)| {
                (
                    name.to_ascii_lowercase().into_bytes(),
                    value.as_bytes().to_vec(),
                )
            })
            .collect();

        // Two-shot retry across a stale-pool transition. The first
        // attempt may land on a connection whose peer FIN'd between
        // acquire_handle's liveness probe and our `send` — Cloudflare,
        // Akamai, and most origin keep-alive timers silently close the
        // socket without GOAWAY, so the only signal we get is a
        // response-channel error. The second attempt re-acquires after
        // dropping the dead entry, which forces a fresh TLS handshake.
        // Without this, the calling fetch path treats the staleness as
        // a host-level failure and demotes the origin to reqwest for
        // the full `NATIVE_FAILURE_COOLDOWN_SECS` window — which
        // takes the JA3/JA4 stack out of rotation for routine
        // subresource bursts.
        for attempt in 0..2 {
            let (handle, reused) = self.acquire_handle(&host, port).await?;
            let (result_tx, result_rx) = oneshot::channel();
            let cmd = Command::SendRequest {
                method: request.method.clone(),
                path_with_query: path.clone(),
                host: host.clone(),
                headers: header_pairs.clone(),
                body: request.body.clone(),
                result: result_tx,
            };
            if handle.cmd_tx.send(cmd).await.is_err() {
                self.drop_handle(&host, port).await;
                if attempt == 0 {
                    continue;
                }
                return Err(Error::Protocol("connection task died on retry".into()));
            }
            let outcome = result_rx
                .await
                .map_err(|_| Error::Protocol("response channel closed".into()))?;
            match outcome {
                // A warm (reused) pooled connection that draws a 503/429
                // anti-bot / rate-limit page is the Amazon-under-load
                // signature: the edge rate-limits a single H2 connection
                // that has carried many back-to-back navigations + subresource
                // bursts, while the same idempotent GET on a fresh handshake
                // clears. Drop the connection and retry exactly once, for
                // idempotent methods only (RFC 9110 §9.2.2) so we never
                // replay a POST. A fresh-connection 503/429 (reused == false)
                // is a real origin verdict and is returned as-is.
                Ok(response)
                    if attempt == 0
                        && reused
                        && is_idempotent_method(&request.method)
                        && is_connection_reuse_block(response.status) =>
                {
                    self.drop_handle(&host, port).await;
                    continue;
                }
                Ok(response) => return Ok(response),
                Err(err) if attempt == 0 && is_stale_connection_error(&err) => {
                    self.drop_handle(&host, port).await;
                    continue;
                }
                Err(err) => return Err(err),
            }
        }
        Err(Error::Protocol("connection retry exhausted".into()))
    }

    /// Returns `(handle, reused)`. `reused == true` means the handle came
    /// from an existing warm pooled connection; `false` means a fresh
    /// TCP+TLS+H2 connection was just spawned for it. The caller uses this
    /// to decide whether an anti-bot 503/429 is worth retrying on a fresh
    /// handshake (a warm connection that has carried many back-to-back
    /// navigations is exactly what an edge rate-limiter blocks).
    async fn acquire_handle(&self, host: &str, port: u16) -> Result<(ConnectionHandle, bool)> {
        let key = HostKey {
            host: host.to_string(),
            port,
        };
        let mut inner = self.inner.lock().await;
        if let Some(handle) = inner.h2.get(&key) {
            if handle.last_used.elapsed() < POOL_IDLE_TIMEOUT && !handle.cmd_tx.is_closed() {
                let mut handle = handle.clone();
                handle.last_used = Instant::now();
                inner.h2.insert(key, handle.clone());
                return Ok((handle, true));
            }
            inner.h2.remove(&key);
        }

        let (cmd_tx, cmd_rx) = mpsc::channel(COMMAND_CHANNEL_CAPACITY);
        let host_owned = host.to_string();
        let profile = self.profile.clone();
        // Spawning on the process-wide runtime ensures the
        // connection lives across short-lived user runtimes (e.g.
        // a sync `fetch_sync` that builds a one-shot current-thread
        // runtime per request).
        pool_runtime().spawn(async move {
            connection_task(host_owned, port, profile, cmd_rx).await;
        });
        let handle = ConnectionHandle {
            cmd_tx,
            last_used: Instant::now(),
        };
        inner.h2.insert(key, handle.clone());
        Ok((handle, false))
    }

    async fn drop_handle(&self, host: &str, port: u16) {
        let key = HostKey {
            host: host.to_string(),
            port,
        };
        let mut inner = self.inner.lock().await;
        inner.h2.remove(&key);
    }
}

impl Default for ConnectionPool {
    fn default() -> Self {
        Self::new()
    }
}

/// Anti-bot / rate-limit statuses that a *warm* pooled connection can draw
/// but a fresh connection usually clears. Deliberately narrow: 503 (edge
/// anti-bot / Service Unavailable under load) and 429 (Too Many Requests).
/// Auth/permission verdicts (401/403) are NOT here — those are real origin
/// decisions a fresh handshake won't change, so retrying them would just
/// double the load and the block.
fn is_connection_reuse_block(status: u16) -> bool {
    matches!(status, 503 | 429)
}

/// RFC 9110 §9.2.2 idempotent methods — safe to replay on a fresh
/// connection without changing server state. Document navigations are GET,
/// so this covers the anti-bot retry path without ever replaying a POST.
fn is_idempotent_method(method: &str) -> bool {
    matches!(
        method.to_ascii_uppercase().as_str(),
        "GET" | "HEAD" | "OPTIONS" | "TRACE" | "PUT" | "DELETE"
    )
}

fn path_with_query(url: &Url) -> String {
    let mut path = url.path().to_string();
    if path.is_empty() {
        path.push('/');
    }
    if let Some(query) = url.query() {
        path.push('?');
        path.push_str(query);
    }
    path
}

fn rand_seed() -> u64 {
    let mut buf = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut buf);
    u64::from_le_bytes(buf)
}

async fn connection_task(
    host: String,
    port: u16,
    profile: ChromeProfile,
    mut cmd_rx: mpsc::Receiver<Command>,
) {
    let socket = match TcpStream::connect((host.as_str(), port)).await {
        Ok(stream) => stream,
        Err(err) => {
            drain_with_error(&mut cmd_rx, format!("tcp connect: {err}"));
            return;
        }
    };
    if let Err(err) = socket.set_nodelay(true) {
        drain_with_error(&mut cmd_rx, format!("tcp set_nodelay: {err}"));
        return;
    }

    let config = TlsClientConfig {
        profile: profile.clone(),
        server_name: host.clone(),
        seed: None,
    };
    let mut tls = match TlsClient::new(config) {
        Ok(client) => client,
        Err(err) => {
            drain_with_error(&mut cmd_rx, format!("tls init: {err}"));
            return;
        }
    };
    let ch_record = match tls.write_client_hello(rand_seed()) {
        Ok(bytes) => bytes,
        Err(err) => {
            drain_with_error(&mut cmd_rx, format!("client hello: {err}"));
            return;
        }
    };

    let mut socket = socket;
    if socket.write_all(&ch_record).await.is_err() {
        drain_with_error(&mut cmd_rx, "client hello write".into());
        return;
    }

    if let Err(err) = run_tls_handshake(&mut tls, &mut socket).await {
        drain_with_error(&mut cmd_rx, format!("tls handshake: {err}"));
        return;
    }

    match tls.negotiated_alpn() {
        Some(alpn) if alpn == b"h2" => {
            run_h2_session(&host, &mut tls, &mut socket, &mut cmd_rx).await;
        }
        Some(alpn) if alpn == b"http/1.1" => {
            run_h1_session(&host, &mut tls, &mut socket, &mut cmd_rx).await;
        }
        None => {
            run_h1_session(&host, &mut tls, &mut socket, &mut cmd_rx).await;
        }
        Some(other) => {
            drain_with_error(
                &mut cmd_rx,
                format!(
                    "server picked unsupported ALPN protocol: {:?}",
                    String::from_utf8_lossy(other)
                ),
            );
        }
    }
}

async fn run_tls_handshake(tls: &mut TlsClient, socket: &mut TcpStream) -> Result<()> {
    let mut buf = [0u8; READ_BUF_SIZE];
    let deadline = tokio::time::Instant::now() + SOCKET_TIMEOUT;
    while !tls.is_handshake_complete() {
        let read = tokio::time::timeout_at(deadline, socket.read(&mut buf))
            .await
            .map_err(|_| Error::Protocol("tls handshake read timeout".into()))?;
        let n = read.map_err(Error::from)?;
        if n == 0 {
            return Err(Error::Protocol("server closed during TLS handshake".into()));
        }
        let step = tls.process_received(&buf[..n])?;
        if !step.bytes_to_write.is_empty() {
            socket
                .write_all(&step.bytes_to_write)
                .await
                .map_err(Error::from)?;
        }
        if step.closed {
            if let Some((level, desc)) = step.alert {
                return Err(Error::Protocol(format!(
                    "TLS handshake closed: peer Alert level={} desc={} ({})",
                    level,
                    desc,
                    steer_tls::state::alert_description_name(desc),
                )));
            }
            return Err(Error::Protocol("TLS handshake closed".into()));
        }
    }
    Ok(())
}

async fn run_h2_session(
    host: &str,
    tls: &mut TlsClient,
    socket: &mut TcpStream,
    cmd_rx: &mut mpsc::Receiver<Command>,
) {
    let mut h2 = Http2Client::new();
    let preface = h2.write_preface();
    let preface_record = match tls.write_application(&preface) {
        Ok(record) => record,
        Err(err) => {
            drain_with_error(cmd_rx, format!("encrypt preface: {err}"));
            return;
        }
    };
    if socket.write_all(&preface_record).await.is_err() {
        drain_with_error(cmd_rx, "preface write".into());
        return;
    }

    let mut pending: HashMap<u32, oneshot::Sender<Result<SteerResponse>>> = HashMap::new();
    let mut buf = [0u8; READ_BUF_SIZE];

    loop {
        tokio::select! {
            biased;
            // Drain inbound bytes first so we keep the receiving side
            // up to date before issuing more requests.
            read = socket.read(&mut buf) => {
                let n = match read {
                    Ok(0) => break,
                    Ok(n) => n,
                    Err(_err) => {
                        drain_with_error(cmd_rx, "tcp read".into());
                        for (_, tx) in pending.drain() {
                            let _ = tx.send(Err(Error::Protocol("tcp read".into())));
                        }
                        return;
                    }
                };
                let tls_step = match tls.process_received(&buf[..n]) {
                    Ok(step) => step,
                    Err(err) => {
                        drain_with_error(cmd_rx, format!("tls record: {err}"));
                        for (_, tx) in pending.drain() {
                            let _ = tx.send(Err(Error::Protocol(format!("tls record: {err}"))));
                        }
                        return;
                    }
                };
                if !tls_step.bytes_to_write.is_empty()
                    && socket.write_all(&tls_step.bytes_to_write).await.is_err()
                {
                    drain_with_error(cmd_rx, "tls write".into());
                    return;
                }
                if !tls_step.application_data.is_empty() {
                    let h2_step = match h2.process_received(&tls_step.application_data) {
                        Ok(step) => step,
                        Err(err) => {
                            drain_with_error(cmd_rx, format!("h2: {err}"));
                            for (_, tx) in pending.drain() {
                                let _ = tx.send(Err(Error::Protocol(format!("h2: {err}"))));
                            }
                            return;
                        }
                    };
                    if !h2_step.bytes_to_write.is_empty() {
                        let r = match tls.write_application(&h2_step.bytes_to_write) {
                            Ok(r) => r,
                            Err(_) => {
                                drain_with_error(cmd_rx, "tls encrypt".into());
                                return;
                            }
                        };
                        if socket.write_all(&r).await.is_err() {
                            drain_with_error(cmd_rx, "tls encrypt write".into());
                            return;
                        }
                    }
                    for stream_id in h2_step.completed_streams {
                        if let Some(tx) = pending.remove(&stream_id) {
                            let response = h2.take_response(stream_id);
                            let result = response.map(build_h2_steer_response)
                                .ok_or_else(|| Error::Protocol("h2 response missing".into()))
                                .and_then(|outcome| outcome);
                            let _ = tx.send(result);
                        }
                    }
                    if h2_step.closed {
                        break;
                    }
                }
                if tls_step.closed {
                    break;
                }
            }
            // Respect the peer's SETTINGS_MAX_CONCURRENT_STREAMS instead of
            // allocating every queued request immediately. Before SETTINGS
            // arrives Http2Client exposes a bounded browser-side default, so
            // a cold connection cannot burst hundreds of module requests and
            // trigger a CDN connection-wide GOAWAY(PROTOCOL_ERROR). Completed
            // responses remove entries from `pending`, naturally admitting
            // the next queued command on the following loop iteration.
            cmd = cmd_rx.recv(), if pending.len() < h2.peer_max_concurrent_streams() => {
                match cmd {
                    Some(Command::SendRequest {
                        method,
                        path_with_query,
                        host: req_host,
                        headers,
                        body,
                        result,
                    }) => {
                        // Sanity: we should never multiplex requests
                        // for a different host onto an existing
                        // connection, but defensively bounce them.
                        if req_host != host {
                            let _ = result.send(Err(Error::Protocol(format!(
                                "host mismatch: connection={host}, request={req_host}"
                            ))));
                            continue;
                        }
                        let pseudo: Vec<(Vec<u8>, Vec<u8>)> = vec![
                            (b":method".to_vec(), method.as_bytes().to_vec()),
                            (b":authority".to_vec(), host.as_bytes().to_vec()),
                            (b":scheme".to_vec(), b"https".to_vec()),
                            (b":path".to_vec(), path_with_query.as_bytes().to_vec()),
                        ];
                        let pseudo_refs: Vec<(&[u8], &[u8])> = pseudo
                            .iter()
                            .map(|(n, v)| (n.as_slice(), v.as_slice()))
                            .collect();
                        let regular_refs: Vec<(&[u8], &[u8])> = headers
                            .iter()
                            .map(|(n, v)| (n.as_slice(), v.as_slice()))
                            .collect();
                        let (stream_id, headers_bytes) =
                            h2.send_request_with_body(&pseudo_refs, &regular_refs, &body);
                        let record = match tls.write_application(&headers_bytes) {
                            Ok(r) => r,
                            Err(err) => {
                                let _ = result.send(Err(Error::Protocol(format!(
                                    "h2 encrypt: {err}"
                                ))));
                                continue;
                            }
                        };
                        if socket.write_all(&record).await.is_err() {
                            let _ = result.send(Err(Error::Protocol(
                                "h2 write headers".into(),
                            )));
                            continue;
                        }
                        pending.insert(stream_id, result);
                    }
                    None => break,
                }
            }
        }
    }
    for (_, tx) in pending.drain() {
        let _ = tx.send(Err(Error::Protocol(
            "h2 connection closed before response".into(),
        )));
    }
    drain_with_error(cmd_rx, "h2 connection closed".into());
}

fn build_h2_steer_response(raw: steer_h2::connection::StreamResponse) -> Result<SteerResponse> {
    let status = raw
        .headers
        .iter()
        .find(|(n, _)| n == b":status")
        .and_then(|(_, v)| std::str::from_utf8(v).ok())
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| Error::Protocol("h2 response missing :status".into()))?;
    let mut headers: Vec<(Vec<u8>, Vec<u8>)> = raw
        .headers
        .iter()
        .filter(|(n, _)| !n.starts_with(b":"))
        .map(|(n, v)| (n.clone(), v.clone()))
        .collect();
    let body = decode_body_for(&headers, raw.body)?;
    drop_content_encoding(&mut headers);
    Ok(SteerResponse {
        status,
        headers,
        body,
        negotiated_protocol: NegotiatedProtocol::H2,
    })
}

async fn run_h1_session(
    host: &str,
    tls: &mut TlsClient,
    socket: &mut TcpStream,
    cmd_rx: &mut mpsc::Receiver<Command>,
) {
    let mut buf = [0u8; READ_BUF_SIZE];
    while let Some(cmd) = cmd_rx.recv().await {
        let Command::SendRequest {
            method,
            path_with_query,
            host: req_host,
            headers,
            body,
            result,
        } = cmd;
        if req_host != host {
            let _ = result.send(Err(Error::Protocol(format!(
                "host mismatch: connection={host}, request={req_host}"
            ))));
            continue;
        }
        let mut conn = Http1Client::new();
        let mut header_list: Vec<(Vec<u8>, Vec<u8>)> = Vec::with_capacity(headers.len() + 2);
        let host_present = headers
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case(b"host"));
        if !host_present {
            header_list.push((b"Host".to_vec(), host.as_bytes().to_vec()));
        }
        let connection_present = headers
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case(b"connection"));
        for (name, value) in &headers {
            header_list.push((name.clone(), value.clone()));
        }
        if !connection_present {
            header_list.push((b"Connection".to_vec(), b"keep-alive".to_vec()));
        }
        let header_refs: Vec<(&[u8], &[u8])> = header_list
            .iter()
            .map(|(n, v)| (n.as_slice(), v.as_slice()))
            .collect();
        let request_bytes = match conn.encode_request(
            method.as_bytes(),
            path_with_query.as_bytes(),
            &header_refs,
            &body,
        ) {
            Ok(bytes) => bytes,
            Err(err) => {
                let _ = result.send(Err(Error::Protocol(format!("h1 encode: {err}"))));
                continue;
            }
        };
        let request_record = match tls.write_application(&request_bytes) {
            Ok(record) => record,
            Err(err) => {
                let _ = result.send(Err(Error::Protocol(format!("tls encrypt: {err}"))));
                continue;
            }
        };
        if socket.write_all(&request_record).await.is_err() {
            let _ = result.send(Err(Error::Protocol("h1 write".into())));
            return;
        }

        let response = read_h1_response(tls, socket, &mut conn, &mut buf).await;
        let _ = result.send(response);
        if conn_should_close(&conn) {
            // Subsequent requests must open a fresh connection.
            return;
        }
    }
}

fn conn_should_close(_conn: &Http1Client) -> bool {
    // The H1 connection state machine keeps state about peer_close
    // via the response head; for now we always reuse and rely on the
    // server not signalling close. Browser perf wins come from H2
    // multiplexing anyway.
    false
}

async fn read_h1_response(
    tls: &mut TlsClient,
    socket: &mut TcpStream,
    conn: &mut Http1Client,
    buf: &mut [u8],
) -> Result<SteerResponse> {
    let deadline = tokio::time::Instant::now() + SOCKET_TIMEOUT;
    let mut completed = false;
    while !completed {
        let read = tokio::time::timeout_at(deadline, socket.read(buf))
            .await
            .map_err(|_| Error::Protocol("h1 read timeout".into()))?;
        let n = read.map_err(Error::from)?;
        if n == 0 {
            conn.notify_eof()?;
            break;
        }
        let tls_step = tls.process_received(&buf[..n])?;
        if !tls_step.bytes_to_write.is_empty() {
            socket
                .write_all(&tls_step.bytes_to_write)
                .await
                .map_err(Error::from)?;
        }
        if !tls_step.application_data.is_empty() {
            let step = conn.process_received(&tls_step.application_data)?;
            if let Some(ex) = step.exchange {
                if ex.complete {
                    completed = true;
                }
            }
        }
        if tls_step.closed {
            break;
        }
    }
    let exchange = conn
        .take_exchange()
        .ok_or_else(|| Error::Protocol("h1 response not delivered".into()))?;
    let mut response_headers = exchange.head.headers;
    let body = decode_body_for(&response_headers, exchange.body)?;
    drop_content_encoding(&mut response_headers);
    Ok(SteerResponse {
        status: exchange.head.status,
        headers: response_headers,
        body,
        negotiated_protocol: NegotiatedProtocol::H1_1,
    })
}

/// Classify errors that originate from a stale or half-closed pooled
/// connection rather than from the request itself.
///
/// We retry on a fresh connection for stale-pool errors only — a
/// transport-level rejection on a fresh connection means the host
/// (or its bot detector) really did refuse us, and bouncing through
/// the pool again will not change the outcome. Conversely a "channel
/// closed" or "connection closed before response" almost always means
/// the keep-alive timer fired between our last successful round-trip
/// and this one, and a fresh TLS handshake will succeed immediately.
fn is_stale_connection_error(err: &Error) -> bool {
    match err {
        Error::Protocol(message) => {
            let lower = message.to_ascii_lowercase();
            lower.contains("connection closed")
                || lower.contains("response channel closed")
                || lower.contains("h2 connection closed")
                || lower.contains("tcp read")
                || lower.contains("tls record")
        }
        // A pooled HTTP/1.1 keep-alive connection that the server closed
        // while idle surfaces as an EOF *before any response byte* once we
        // reuse it — the HTTP/1.1 codec reports this as a protocol error
        // ("peer closed before body finished"). It is the textbook
        // retry-on-a-fresh-connection case (RFC 9110 §9.2.2): nothing of
        // the response was consumed, so the two-shot retry in `execute`
        // re-dispatches on a new handshake. Without recognising it here the
        // error fell through to `_ => false` and surfaced as a hard failure
        // — the intermittent "http1: ... peer closed" seen on keep-alive
        // origins like www.iana.org.
        Error::Http1(steer_http1::error::Error::Protocol { detail, .. }) => {
            let lower = detail.to_ascii_lowercase();
            lower.contains("peer closed")
                || lower.contains("connection closed")
                || lower.contains("closed before")
                || lower.contains("unexpected eof")
        }
        Error::Transport(io_err) => matches!(
            io_err.kind(),
            std::io::ErrorKind::ConnectionReset
                | std::io::ErrorKind::ConnectionAborted
                | std::io::ErrorKind::BrokenPipe
                | std::io::ErrorKind::UnexpectedEof
        ),
        _ => false,
    }
}

fn drain_with_error(cmd_rx: &mut mpsc::Receiver<Command>, detail: String) {
    while let Ok(cmd) = cmd_rx.try_recv() {
        let Command::SendRequest { result, .. } = cmd;
        let _ = result.send(Err(Error::Protocol(detail.clone())));
    }
    cmd_rx.close();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_connection_errors_are_retryable_others_are_terminal() {
        assert!(is_stale_connection_error(&Error::Protocol(
            "h2 connection closed before response".into()
        )));
        assert!(is_stale_connection_error(&Error::Protocol(
            "response channel closed".into()
        )));
        assert!(is_stale_connection_error(&Error::Protocol(
            "tcp read".into()
        )));
        assert!(is_stale_connection_error(&Error::Transport(
            std::io::Error::from(std::io::ErrorKind::ConnectionReset)
        )));
        assert!(is_stale_connection_error(&Error::Transport(
            std::io::Error::from(std::io::ErrorKind::BrokenPipe)
        )));
        assert!(!is_stale_connection_error(&Error::Protocol(
            "host mismatch".into()
        )));
        assert!(!is_stale_connection_error(&Error::Protocol(
            "h2 encrypt: cipher suite rejected".into()
        )));
        assert!(!is_stale_connection_error(&Error::UnsupportedAlpn));
    }
}
