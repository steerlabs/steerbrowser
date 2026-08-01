//! Live end-to-end test: hand-built TLS 1.3 + hand-built HTTP/2
//! against a real public server.
//!
//! Marked `#[ignore]`. Run with:
//!
//! ```sh
//! cargo test -p steer-h2 --test live_h2_via_tls -- --ignored --nocapture
//! ```

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use steer_h2::connection::{Http2Client, StepOutput as H2Step};
use steer_tls::state::{TlsClient, TlsClientConfig};

#[test]
#[ignore]
fn live_h2_get_against_cloudflare() {
    let host = "www.cloudflare.com";
    let port = 443;
    let stream = TcpStream::connect((host, port)).expect("connect");
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let mut socket = stream;

    let config = TlsClientConfig::for_host(host);
    let mut tls = TlsClient::new(config).expect("TlsClient::new");
    let ch = tls.write_client_hello(0xDEAD_BEEF).expect("write CH");
    socket.write_all(&ch).expect("send CH");

    let mut tls_buf = [0u8; 16_384];
    while !tls.is_handshake_complete() {
        let n = socket.read(&mut tls_buf).expect("socket read");
        assert!(n > 0, "server closed during handshake");
        let step = tls.process_received(&tls_buf[..n]).expect("tls step");
        if !step.bytes_to_write.is_empty() {
            socket.write_all(&step.bytes_to_write).expect("send");
        }
        if step.closed {
            panic!("server closed during handshake");
        }
    }
    eprintln!("TLS handshake complete; starting HTTP/2");

    let mut h2 = Http2Client::new();
    let preface = h2.write_preface();
    let preface_record = tls.write_application(&preface).expect("encrypt preface");
    socket
        .write_all(&preface_record)
        .expect("send preface record");

    let pseudo: [(&[u8], &[u8]); 4] = [
        (b":method", b"GET"),
        (b":authority", host.as_bytes()),
        (b":scheme", b"https"),
        (b":path", b"/"),
    ];
    let regular: [(&[u8], &[u8]); 5] = [
        (
            b"user-agent",
            b"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        ),
        (b"accept", b"text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"),
        (b"accept-language", b"en-US,en;q=0.9"),
        (b"accept-encoding", b"gzip, deflate"),
        (b"upgrade-insecure-requests", b"1"),
    ];
    let (stream_id, headers_bytes) = h2.send_request_headers(&pseudo, &regular);
    let headers_record = tls
        .write_application(&headers_bytes)
        .expect("encrypt HEADERS");
    socket
        .write_all(&headers_record)
        .expect("send HEADERS record");

    eprintln!("Sent HTTP/2 GET / on stream {stream_id}; waiting for response");
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    let mut response_complete = false;
    while !response_complete && std::time::Instant::now() < deadline {
        let n = match socket.read(&mut tls_buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) => {
                eprintln!("read error: {e}");
                break;
            }
        };
        let tls_step = tls
            .process_received(&tls_buf[..n])
            .expect("tls step on response");
        if !tls_step.bytes_to_write.is_empty() {
            socket
                .write_all(&tls_step.bytes_to_write)
                .expect("write tls bytes");
        }
        if !tls_step.application_data.is_empty() {
            let h2_step: H2Step = h2
                .process_received(&tls_step.application_data)
                .expect("h2 step");
            if !h2_step.bytes_to_write.is_empty() {
                let r = tls
                    .write_application(&h2_step.bytes_to_write)
                    .expect("encrypt h2 ack");
                socket.write_all(&r).expect("send h2 ack");
            }
            if h2_step.completed_streams.contains(&stream_id) {
                response_complete = true;
            }
            if h2_step.closed {
                eprintln!("server sent GOAWAY");
                break;
            }
        }
        if tls_step.closed {
            break;
        }
    }
    assert!(response_complete, "did not complete response in time");
    let response = h2.take_response(stream_id).expect("take response");

    let status = response
        .headers
        .iter()
        .find(|(n, _)| n == b":status")
        .map(|(_, v)| String::from_utf8_lossy(v).into_owned())
        .unwrap_or_else(|| "<no :status>".to_string());
    eprintln!("=== response ===");
    eprintln!(":status = {status}");
    for (name, value) in response.headers.iter().take(15) {
        let n = String::from_utf8_lossy(name);
        let v = String::from_utf8_lossy(value);
        eprintln!("  {n}: {v}");
    }
    eprintln!("body bytes: {}", response.body.len());
    assert!(
        status.starts_with('2') || status.starts_with('3'),
        "expected 2xx/3xx, got {status}"
    );
}
