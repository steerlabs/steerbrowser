//! Inspect what Azure's HTTPS edge returns when we send our exact
//! Chrome-shaped HTTP/1.1 request. Prints headers + first body chunk
//! and how the body terminated (length / chunked / EOF).

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use steer_http1::connection::Http1Client;
use steer_tls::profile::chrome_desktop_latest;
use steer_tls::state::{TlsClient, TlsClientConfig};

const HOST: &str = "azure.microsoft.com";
const PATH: &str = "/";

fn main() {
    let profile = chrome_desktop_latest();
    let mut tls = TlsClient::new(TlsClientConfig {
        server_name: HOST.to_string(),
        profile,
        seed: None,
    })
    .expect("tls client");

    let mut stream = TcpStream::connect((HOST, 443)).expect("connect");
    stream
        .set_read_timeout(Some(Duration::from_secs(15)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(15)))
        .unwrap();

    let ch = tls.write_client_hello(0xDEAD_BEEF).expect("ch");
    stream.write_all(&ch).expect("write ch");
    let mut buf = [0u8; 32_768];
    let deadline = Instant::now() + Duration::from_secs(10);
    while !tls.is_handshake_complete() && Instant::now() < deadline {
        let n = stream.read(&mut buf).expect("read tls");
        if n == 0 {
            panic!("tcp eof during handshake");
        }
        let step = tls.process_received(&buf[..n]).expect("tls step");
        if !step.bytes_to_write.is_empty() {
            stream.write_all(&step.bytes_to_write).expect("write");
        }
        if step.closed {
            panic!("tls closed during handshake: alert={:?}", step.alert);
        }
    }
    eprintln!(
        "[azure] tls handshake ok, alpn={:?}",
        tls.negotiated_alpn()
            .map(|b| String::from_utf8_lossy(b).into_owned())
    );

    let mut conn = Http1Client::new();
    let headers: Vec<(&[u8], &[u8])> = vec![
        (b"Host", HOST.as_bytes()),
        (
            b"User-Agent",
            b"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        ),
        (b"Accept", b"text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"),
        (b"Accept-Language", b"en-US,en;q=0.9"),
        (b"Accept-Encoding", b"gzip, deflate, br, zstd"),
        (b"Upgrade-Insecure-Requests", b"1"),
        (b"Connection", b"close"),
    ];
    let req = conn
        .encode_request(b"GET", PATH.as_bytes(), &headers, b"")
        .expect("encode");
    let req_rec = tls.write_application(&req).expect("encrypt");
    stream.write_all(&req_rec).expect("write req");
    eprintln!(
        "[azure] sent {} app bytes ({} record bytes)",
        req.len(),
        req_rec.len()
    );

    let mut peer_closed = false;
    let mut total_bytes = 0usize;
    let deadline = Instant::now() + Duration::from_secs(15);
    while !peer_closed && Instant::now() < deadline {
        let n = match stream.read(&mut buf) {
            Ok(0) => {
                peer_closed = true;
                break;
            }
            Ok(n) => n,
            Err(e) => {
                eprintln!("[azure] read err {e}");
                break;
            }
        };
        total_bytes += n;
        let step = tls.process_received(&buf[..n]).expect("tls step");
        if !step.bytes_to_write.is_empty() {
            stream.write_all(&step.bytes_to_write).expect("write tls");
        }
        if !step.application_data.is_empty() {
            eprintln!(
                "[azure] decrypted {} app bytes (total wire bytes so far={total_bytes})",
                step.application_data.len()
            );
            let out = conn.process_received(&step.application_data).expect("h1");
            if let Some(ex) = out.exchange {
                if ex.complete {
                    eprintln!(
                        "[azure] response complete: status={} body_len={}",
                        ex.head.status,
                        ex.body.len()
                    );
                    println!("status: {}", ex.head.status);
                    for (n, v) in &ex.head.headers {
                        println!(
                            "{}: {}",
                            String::from_utf8_lossy(n),
                            String::from_utf8_lossy(v)
                        );
                    }
                    println!();
                    println!("body ({} bytes):", ex.body.len());
                    println!(
                        "{}",
                        String::from_utf8_lossy(&ex.body[..ex.body.len().min(800)])
                    );
                    return;
                } else {
                    eprintln!(
                        "[azure] partial: status={} body_so_far={} headers:",
                        ex.head.status,
                        ex.body.len()
                    );
                    for (n, v) in &ex.head.headers {
                        eprintln!(
                            "  {}: {}",
                            String::from_utf8_lossy(n),
                            String::from_utf8_lossy(v)
                        );
                    }
                }
            }
        }
        if step.closed {
            peer_closed = true;
            break;
        }
    }
    eprintln!("[azure] terminated without complete; peer_closed={peer_closed}");
    if let Err(e) = conn.notify_eof() {
        eprintln!("[azure] notify_eof: {e}");
    }
    if let Some(ex) = conn.take_exchange() {
        println!("status: {}", ex.head.status);
        for (n, v) in &ex.head.headers {
            println!(
                "{}: {}",
                String::from_utf8_lossy(n),
                String::from_utf8_lossy(v)
            );
        }
        println!();
        println!("body ({} bytes):", ex.body.len());
        println!(
            "{}",
            String::from_utf8_lossy(&ex.body[..ex.body.len().min(800)])
        );
    }
}
