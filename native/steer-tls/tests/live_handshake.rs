//! Live integration test: the hand-built TLS 1.3 client completes a
//! real handshake against a public server and successfully exchanges
//! HTTP/1.1 application data.
//!
//! Marked `#[ignore]` so it doesn't run by default — network access
//! is mandatory and the test is intended to be invoked directly:
//!
//! ```sh
//! cargo test -p steer-tls --test live_handshake -- --ignored --nocapture
//! ```

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use steer_tls::state::{TlsClient, TlsClientConfig};

const TEST_HOST: &str = "tls.peet.ws";
const TEST_PORT: u16 = 443;

fn drive_handshake(host: &str, port: u16) -> (TlsClient, TcpStream) {
    let stream = TcpStream::connect((host, port)).expect("TCP connect");
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let mut stream = stream;

    let config = TlsClientConfig::for_host(host);
    let mut client = TlsClient::new(config).expect("build TlsClient");

    let ch = client.write_client_hello(0xCAFEF00D).expect("write CH");
    eprintln!("ClientHello record bytes = {}", ch.len());
    eprintln!("first 5 bytes (record header): {:02x?}", &ch[..5]);
    stream.write_all(&ch).expect("send CH");

    let mut buf = [0u8; 16384];
    while !client.is_handshake_complete() {
        let n = stream.read(&mut buf).expect("socket read");
        if n == 0 {
            panic!("server closed the connection during handshake (read 0 bytes)");
        }
        eprintln!(
            "read {} bytes from server; first byte = 0x{:02x}",
            n, buf[0]
        );
        if buf[0] == 0x15 && n >= 7 {
            eprintln!("ALERT level={} code={}", buf[5], buf[6],);
        }
        let step = client.process_received(&buf[..n]).expect("step");
        if !step.bytes_to_write.is_empty() {
            eprintln!(
                "client wants to send {} bytes back",
                step.bytes_to_write.len()
            );
            stream.write_all(&step.bytes_to_write).expect("send");
        }
        if step.closed {
            panic!("server sent close before handshake completed");
        }
    }
    (client, stream)
}

#[test]
#[ignore]
fn live_tls13_handshake_against_httpbin_completes_and_serves_get() {
    let (mut client, mut stream) = drive_handshake(TEST_HOST, TEST_PORT);
    assert!(client.is_handshake_complete(), "handshake should complete");

    let request = format!(
        "GET /api/all HTTP/1.1\r\nHost: {host}\r\nUser-Agent: SteerBrowser/0.1\r\nConnection: close\r\nAccept: */*\r\n\r\n",
        host = TEST_HOST,
    );
    let request_bytes = client
        .write_application(request.as_bytes())
        .expect("encrypt request");
    stream.write_all(&request_bytes).expect("send request");

    let mut response = Vec::new();
    let mut buf = [0u8; 8192];
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    while std::time::Instant::now() < deadline {
        let n = match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        let step = client.process_received(&buf[..n]).expect("step");
        response.extend_from_slice(&step.application_data);
        if step.closed {
            break;
        }
    }

    let body = String::from_utf8_lossy(&response);
    eprintln!("--- response ({} bytes) ---", response.len());
    eprintln!("{}", body);
    eprintln!("--- end response ---");

    assert!(
        body.starts_with("HTTP/1.1 200")
            || body.starts_with("HTTP/1.0 200")
            || body.starts_with("HTTP/1.1 301")
            || body.starts_with("HTTP/1.1 302"),
        "expected an HTTP status line, got: {}",
        body.lines().next().unwrap_or("")
    );
}
