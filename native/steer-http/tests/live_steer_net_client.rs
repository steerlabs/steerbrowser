//! Live end-to-end smoke tests for [`steer_http::SteerNetClient`].
//!
//! These run against real public servers and are gated behind
//! `--ignored`. Run with:
//!
//! ```sh
//! cargo test -p steer-http --test live_steer_net_client \
//!     -- --ignored --nocapture
//! ```
//!
//! They verify that:
//!
//! 1. an HTTP/2 GET to a Cloudflare-fronted host returns a decoded
//!    body and lists `h2` as the negotiated protocol;
//! 2. a GET to httpbin returns valid JSON with our default Chrome
//!    headers reflected back;
//! 3. brotli/gzip/zstd content encodings are transparently undone.

use steer_http::{
    client::with_chrome_defaults, NegotiatedProtocol, SteerNetClient, SteerNetRequest,
};

#[test]
#[ignore]
fn h2_get_against_cloudflare_returns_decoded_html() {
    let client = SteerNetClient::new();
    let response = client
        .execute(with_chrome_defaults(SteerNetRequest::get(
            "https://www.cloudflare.com/",
        )))
        .expect("h2 GET should succeed");

    assert_eq!(response.negotiated_protocol, NegotiatedProtocol::H2);
    assert!(
        (200..400).contains(&response.status),
        "expected 2xx/3xx, got {} (body bytes: {})",
        response.status,
        response.body.len()
    );
    let body = String::from_utf8_lossy(&response.body);
    assert!(
        body.contains("<html") || body.contains("<HTML") || body.contains("<!DOCTYPE"),
        "expected HTML body, got first 200 bytes: {:?}",
        &body.chars().take(200).collect::<String>()
    );
    assert!(
        response.header("content-encoding").is_none(),
        "content-encoding should have been stripped after decoding"
    );
}

#[test]
#[ignore]
fn h2_httpbingo_reflects_chrome_headers_back() {
    // httpbingo.org is the modern Go-backed reimplementation of httpbin
    // which speaks TLS 1.3. The original httpbin.org is TLS 1.2-only,
    // which our hand-built stack is intentionally TLS 1.3-only at this
    // phase (TLS 1.2 fallback is the next phase).
    let client = SteerNetClient::new();
    let response = client
        .execute(with_chrome_defaults(SteerNetRequest::get(
            "https://httpbingo.org/get",
        )))
        .expect("httpbingo GET should succeed");

    assert_eq!(response.status, 200);
    let body = String::from_utf8(response.body).expect("httpbingo returns UTF-8 JSON");
    assert!(
        body.contains("\"User-Agent\"") && body.contains("Chrome/"),
        "expected reflected Chrome User-Agent, got body: {body}"
    );
    assert!(
        body.contains("\"Accept-Encoding\""),
        "expected reflected Accept-Encoding, got body: {body}"
    );
}

#[test]
#[ignore]
fn h2_handles_brotli_response_body() {
    // Cloudflare brotli-encodes www.cloudflare.com when we send
    // `accept-encoding: br`. We assert the body decoded back to HTML.
    let client = SteerNetClient::new();
    let mut req = with_chrome_defaults(SteerNetRequest::get("https://www.cloudflare.com/"));
    if let Some((_, value)) = req
        .headers
        .iter_mut()
        .find(|(n, _)| n.eq_ignore_ascii_case("accept-encoding"))
    {
        *value = "br".into();
    }
    let response = client.execute(req).expect("brotli GET should succeed");
    assert_eq!(response.status, 200);
    assert!(
        response.header("content-encoding").is_none(),
        "content-encoding should have been stripped after decoding"
    );
    let body = String::from_utf8_lossy(&response.body);
    assert!(
        body.contains("<html") || body.contains("<HTML") || body.contains("<!DOCTYPE"),
        "expected decoded HTML, got: {:?}",
        &body.chars().take(200).collect::<String>()
    );
}

#[test]
#[ignore]
fn h2_handles_gzip_response_body() {
    let client = SteerNetClient::new();
    let mut req = with_chrome_defaults(SteerNetRequest::get("https://httpbingo.org/gzip"));
    if let Some((_, value)) = req
        .headers
        .iter_mut()
        .find(|(n, _)| n.eq_ignore_ascii_case("accept-encoding"))
    {
        *value = "gzip".into();
    }
    let response = client.execute(req).expect("gzip GET should succeed");
    assert_eq!(response.status, 200);
    assert!(response.header("content-encoding").is_none());
    let body = String::from_utf8(response.body).expect("body decodes to UTF-8");
    assert!(
        body.contains("\"gzipped\"") && body.contains("true"),
        "expected gzip echo body, got: {body}"
    );
}

#[test]
#[ignore]
fn h1_only_server_serves_get() {
    // RFC 7230 still has a few public servers that don't speak h2 over
    // TLS (most have migrated). The TLS layer advertises both `h2` and
    // `http/1.1` ALPNs; a plain h1-only server will pick `http/1.1`.
    let client = SteerNetClient::new();
    let response = client
        .execute(with_chrome_defaults(SteerNetRequest::get(
            "https://www.example.com/",
        )))
        .expect("example.com GET should succeed");
    assert_eq!(response.status, 200);
    let body = String::from_utf8_lossy(&response.body);
    assert!(
        body.contains("Example Domain"),
        "expected example.com body, got: {body}"
    );
}
