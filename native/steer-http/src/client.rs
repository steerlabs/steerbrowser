//! Synchronous Chrome-shaped HTTP client built on the hand-built
//! TLS + HTTP/2 + HTTP/1.1 stacks.
//!
//! Each request opens a fresh TCP connection, performs the TLS 1.3
//! handshake using the configured [`ChromeProfile`], dispatches the
//! request over either HTTP/2 or HTTP/1.1 (chosen by ALPN), reads
//! the full response, decodes the body, and tears the connection
//! down. Connection pooling is a follow-on.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use steer_h2::connection::{Http2Client, StepOutput as H2Step};
use steer_http1::connection::Http1Client;
use steer_tls::profile::{chrome_desktop_latest, ChromeProfile};
use steer_tls::state::{TlsClient, TlsClientConfig};
use url::Url;

use crate::error::{Error, Result};
use crate::response::{NegotiatedProtocol, SteerResponse};

/// Read/write socket timeout. Plenty for human-typical browsing.
const SOCKET_TIMEOUT: Duration = Duration::from_secs(30);

/// One outgoing request.
///
/// The header list is sent verbatim. If the caller wants Chrome's
/// default Accept / Accept-Language / Accept-Encoding / User-Agent /
/// etc. shape, they should populate the list themselves (or pass the
/// request through [`with_chrome_defaults`] before sending). This keeps
/// the client pluggable: callers like `steer-net`, which already
/// produce a Chrome-ordered header list, won't have those headers
/// duplicated or reordered behind their back.
#[derive(Debug, Clone)]
pub struct SteerNetRequest {
    /// Target URL (scheme must be `https`).
    pub url: String,
    /// HTTP method (e.g. `GET`, `POST`).
    pub method: String,
    /// Headers in the exact order the caller wants them transmitted.
    /// Header names are sent as-is for HTTP/1.1 and lowercased for
    /// HTTP/2 (per RFC 7540 §8.1.2). For HTTP/1.1 a `Host` header is
    /// auto-added to the front if absent. For HTTP/2 the
    /// `:authority` pseudo-header is auto-derived from the URL.
    pub headers: Vec<(String, String)>,
    /// Optional request body.
    pub body: Vec<u8>,
}

impl SteerNetRequest {
    /// Build a minimal GET request with no headers. Most callers
    /// should run the result through [`with_chrome_defaults`] or
    /// provide their own header list before sending.
    pub fn get(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            method: "GET".into(),
            headers: Vec::new(),
            body: Vec::new(),
        }
    }
}

/// Append Chrome's default navigation headers to `request` in the
/// order Chromium writes them, skipping any header already present
/// (case-insensitively). Used by the live tests and by external callers
/// that don't already have a header builder.
pub fn with_chrome_defaults(mut request: SteerNetRequest) -> SteerNetRequest {
    const DEFAULTS: &[(&str, &str)] = &[
        (
            "User-Agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        ),
        (
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        ),
        ("Accept-Language", "en-US,en;q=0.9"),
        ("Accept-Encoding", "gzip, deflate, br, zstd"),
        ("Upgrade-Insecure-Requests", "1"),
    ];
    for (name, value) in DEFAULTS {
        let already_present = request
            .headers
            .iter()
            .any(|(existing, _)| existing.eq_ignore_ascii_case(name));
        if !already_present {
            request
                .headers
                .push(((*name).to_string(), (*value).to_string()));
        }
    }
    request
}

/// Browser-shaped HTTP client.
pub struct SteerNetClient {
    profile: ChromeProfile,
}

impl Default for SteerNetClient {
    fn default() -> Self {
        Self::new()
    }
}

impl SteerNetClient {
    /// Build a client using the default Chrome desktop profile.
    pub fn new() -> Self {
        Self {
            profile: chrome_desktop_latest(),
        }
    }

    /// Build a client with a custom profile.
    pub fn with_profile(profile: ChromeProfile) -> Self {
        Self { profile }
    }

    /// Borrow the profile in use.
    pub fn profile(&self) -> &ChromeProfile {
        &self.profile
    }

    /// Send `request` and read the response synchronously.
    pub fn execute(&self, request: SteerNetRequest) -> Result<SteerResponse> {
        let url = Url::parse(&request.url)
            .map_err(|e| Error::InvalidUrl(format!("{}: {e}", request.url)))?;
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

        let mut stream = TcpStream::connect((host.as_str(), port))?;
        stream.set_read_timeout(Some(SOCKET_TIMEOUT))?;
        stream.set_write_timeout(Some(SOCKET_TIMEOUT))?;

        let config = TlsClientConfig {
            profile: self.profile.clone(),
            server_name: host.clone(),
            seed: None,
        };
        let mut tls = TlsClient::new(config)?;
        let ch_record = tls.write_client_hello(rand_seed())?;
        stream.write_all(&ch_record)?;

        run_tls_handshake(&mut tls, &mut stream)?;

        match tls.negotiated_alpn() {
            Some(alpn) if alpn == b"h2" => run_http2(&mut tls, &mut stream, &host, &path, &request),
            Some(alpn) if alpn == b"http/1.1" => {
                run_http1(&mut tls, &mut stream, &host, &path, &request)
            }
            None => run_http1(&mut tls, &mut stream, &host, &path, &request),
            Some(other) => Err(Error::Protocol(format!(
                "server picked unsupported ALPN protocol: {:?}",
                String::from_utf8_lossy(other)
            ))),
        }
    }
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
    use std::time::SystemTime;
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0xC0DE_F00D);
    (nanos as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ 0xBADD_CAFE_DEAD_BEEF
}

fn run_tls_handshake(tls: &mut TlsClient, stream: &mut TcpStream) -> Result<()> {
    let mut buf = [0u8; 16_384];
    while !tls.is_handshake_complete() {
        let n = stream.read(&mut buf)?;
        if n == 0 {
            return Err(Error::Protocol("server closed during TLS handshake".into()));
        }
        let step = tls.process_received(&buf[..n])?;
        if !step.bytes_to_write.is_empty() {
            stream.write_all(&step.bytes_to_write)?;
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

fn run_http2(
    tls: &mut TlsClient,
    stream: &mut TcpStream,
    host: &str,
    path: &str,
    request: &SteerNetRequest,
) -> Result<SteerResponse> {
    let mut h2 = Http2Client::new();
    let preface = h2.write_preface();
    let preface_record = tls.write_application(&preface)?;
    stream.write_all(&preface_record)?;

    let pseudo: Vec<(Vec<u8>, Vec<u8>)> = vec![
        (b":method".to_vec(), request.method.as_bytes().to_vec()),
        (b":authority".to_vec(), host.as_bytes().to_vec()),
        (b":scheme".to_vec(), b"https".to_vec()),
        (b":path".to_vec(), path.as_bytes().to_vec()),
    ];
    // HTTP/2 requires lowercased header names (RFC 7540 §8.1.2).
    let regular: Vec<(Vec<u8>, Vec<u8>)> = request
        .headers
        .iter()
        .filter(|(name, _)| !name.starts_with(':') && !is_h2_skipped_header(name))
        .map(|(name, value)| {
            (
                name.to_ascii_lowercase().into_bytes(),
                value.as_bytes().to_vec(),
            )
        })
        .collect();

    let pseudo_refs: Vec<(&[u8], &[u8])> = pseudo
        .iter()
        .map(|(n, v)| (n.as_slice(), v.as_slice()))
        .collect();
    let regular_refs: Vec<(&[u8], &[u8])> = regular
        .iter()
        .map(|(n, v)| (n.as_slice(), v.as_slice()))
        .collect();

    let (stream_id, headers_bytes) = h2.send_request_headers(&pseudo_refs, &regular_refs);
    let headers_record = tls.write_application(&headers_bytes)?;
    stream.write_all(&headers_record)?;

    let mut buf = [0u8; 32_768];
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    let mut completed = false;
    let mut last_error: Option<String> = None;
    let mut received_bytes = 0usize;
    while !completed && std::time::Instant::now() < deadline {
        let n = match stream.read(&mut buf) {
            Ok(0) => {
                last_error = Some(format!(
                    "tcp eof after {received_bytes} bytes (peer closed)"
                ));
                break;
            }
            Ok(n) => n,
            Err(e) => return Err(Error::Transport(e)),
        };
        received_bytes += n;
        let tls_step = tls.process_received(&buf[..n])?;
        if !tls_step.bytes_to_write.is_empty() {
            stream.write_all(&tls_step.bytes_to_write)?;
        }
        if !tls_step.application_data.is_empty() {
            let h2_step: H2Step = h2.process_received(&tls_step.application_data)?;
            if !h2_step.bytes_to_write.is_empty() {
                let r = tls.write_application(&h2_step.bytes_to_write)?;
                stream.write_all(&r)?;
            }
            if h2_step.completed_streams.contains(&stream_id) {
                completed = true;
            }
            if h2_step.closed {
                last_error = Some("h2 GOAWAY".into());
                break;
            }
        }
        if tls_step.closed {
            if let Some((level, desc)) = tls_step.alert {
                last_error = Some(format!(
                    "tls peer Alert level={} desc={} ({})",
                    level,
                    desc,
                    steer_tls::state::alert_description_name(desc),
                ));
            } else {
                last_error = Some("tls closed".into());
            }
            break;
        }
    }
    let response = h2.take_response(stream_id).ok_or_else(|| {
        Error::Protocol(match last_error {
            Some(detail) => format!("h2 response not delivered: {detail}"),
            None => "h2 response not delivered before timeout".into(),
        })
    })?;
    let status = response
        .headers
        .iter()
        .find(|(n, _)| n == b":status")
        .map(|(_, v)| std::str::from_utf8(v).unwrap_or("0"))
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| Error::Protocol("h2 response missing :status".into()))?;
    let mut headers: Vec<(Vec<u8>, Vec<u8>)> = response
        .headers
        .iter()
        .filter(|(n, _)| !n.starts_with(b":"))
        .map(|(n, v)| (n.clone(), v.clone()))
        .collect();
    let body = decode_body(&headers, response.body)?;
    drop_content_encoding(&mut headers);
    Ok(SteerResponse {
        status,
        headers,
        body,
        negotiated_protocol: NegotiatedProtocol::H2,
    })
}

fn run_http1(
    tls: &mut TlsClient,
    stream: &mut TcpStream,
    host: &str,
    path: &str,
    request: &SteerNetRequest,
) -> Result<SteerResponse> {
    let mut conn = Http1Client::new();
    let mut headers: Vec<(String, String)> = Vec::with_capacity(request.headers.len() + 2);
    let host_present = request
        .headers
        .iter()
        .any(|(n, _)| n.eq_ignore_ascii_case("host"));
    if !host_present {
        headers.push(("Host".to_string(), host.to_string()));
    }
    let connection_present = request
        .headers
        .iter()
        .any(|(n, _)| n.eq_ignore_ascii_case("connection"));
    headers.extend(request.headers.iter().cloned());
    if !connection_present {
        // We open a fresh connection per request for now; advertising
        // close lets the server cleanly stop sending data once our
        // body finishes.
        headers.push(("Connection".to_string(), "close".to_string()));
    }
    let header_refs: Vec<(&[u8], &[u8])> = headers
        .iter()
        .map(|(n, v)| (n.as_bytes(), v.as_bytes()))
        .collect();
    let request_bytes = conn.encode_request(
        request.method.as_bytes(),
        path.as_bytes(),
        &header_refs,
        &request.body,
    )?;
    let request_record = tls.write_application(&request_bytes)?;
    stream.write_all(&request_record)?;

    let mut buf = [0u8; 32_768];
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    let mut completed = false;
    let mut peer_closed = false;
    while !completed && std::time::Instant::now() < deadline {
        let n = match stream.read(&mut buf) {
            Ok(0) => {
                peer_closed = true;
                break;
            }
            Ok(n) => n,
            Err(e) => return Err(Error::Transport(e)),
        };
        let tls_step = tls.process_received(&buf[..n])?;
        if !tls_step.bytes_to_write.is_empty() {
            stream.write_all(&tls_step.bytes_to_write)?;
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
            peer_closed = true;
            break;
        }
    }
    if !completed && peer_closed {
        conn.notify_eof()?;
    }
    let exchange = conn
        .take_exchange()
        .ok_or_else(|| Error::Protocol("h1 response not delivered".into()))?;
    let mut response_headers: Vec<(Vec<u8>, Vec<u8>)> = exchange.head.headers;
    let body = decode_body(&response_headers, exchange.body)?;
    drop_content_encoding(&mut response_headers);
    Ok(SteerResponse {
        status: exchange.head.status,
        headers: response_headers,
        body,
        negotiated_protocol: NegotiatedProtocol::H1_1,
    })
}

fn is_h2_skipped_header(name: &str) -> bool {
    is_h2_skipped_header_str(name)
}

/// `pub(crate)` view of [`is_h2_skipped_header`] so the pool can
/// share the same drop-list when constructing HEADERS frames.
pub(crate) fn is_h2_skipped_header_str(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "connection" | "transfer-encoding" | "keep-alive" | "proxy-connection" | "upgrade" | "host"
    )
}

pub(crate) fn decode_body_for(headers: &[(Vec<u8>, Vec<u8>)], body: Vec<u8>) -> Result<Vec<u8>> {
    decode_body(headers, body)
}

fn decode_body(headers: &[(Vec<u8>, Vec<u8>)], body: Vec<u8>) -> Result<Vec<u8>> {
    let encoding = headers
        .iter()
        .find(|(n, _)| n == b"content-encoding")
        .map(|(_, v)| v.clone());
    let Some(value) = encoding else {
        return Ok(body);
    };
    let value = std::str::from_utf8(&value).unwrap_or("").trim();
    match value {
        "" | "identity" => Ok(body),
        "gzip" => {
            use std::io::Read;
            let mut out = Vec::new();
            flate2::read::GzDecoder::new(body.as_slice())
                .read_to_end(&mut out)
                .map_err(|e| Error::BodyDecode {
                    encoding: "gzip",
                    detail: e.to_string(),
                })?;
            Ok(out)
        }
        "deflate" => {
            use std::io::Read;
            let mut out = Vec::new();
            flate2::read::DeflateDecoder::new(body.as_slice())
                .read_to_end(&mut out)
                .map_err(|e| Error::BodyDecode {
                    encoding: "deflate",
                    detail: e.to_string(),
                })?;
            Ok(out)
        }
        "br" => {
            let mut out = Vec::new();
            let mut input = std::io::Cursor::new(body);
            brotli::BrotliDecompress(&mut input, &mut out).map_err(|e| Error::BodyDecode {
                encoding: "br",
                detail: e.to_string(),
            })?;
            Ok(out)
        }
        "zstd" => zstd::decode_all(body.as_slice()).map_err(|e| Error::BodyDecode {
            encoding: "zstd",
            detail: e.to_string(),
        }),
        other => Err(Error::BodyDecode {
            encoding: "unknown",
            detail: format!("unsupported content-encoding {other}"),
        }),
    }
}

pub(crate) fn drop_content_encoding(headers: &mut Vec<(Vec<u8>, Vec<u8>)>) {
    headers.retain(|(n, _)| n != b"content-encoding");
}
