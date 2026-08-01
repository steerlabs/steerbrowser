//! Dump the full TLS 1.2 handshake byte-by-byte to find why the
//! server is closing on us.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use steer_tls::profile::chrome_desktop_latest;
use steer_tls::state::{TlsClient, TlsClientConfig};

const HOST: &str = "httpbin.org";

fn hex(buf: &[u8]) -> String {
    buf.iter()
        .take(200)
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join("")
}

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
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(10)))
        .unwrap();

    let ch = tls.write_client_hello(0xDEAD_BEEF).expect("ch");
    eprintln!(
        "[tls12-diag] client hello {} bytes (first 64 hex: {})",
        ch.len(),
        hex(&ch)
    );
    stream.write_all(&ch).expect("write ch");

    let mut buf = [0u8; 32_768];
    let mut iteration = 0;
    let deadline = Instant::now() + Duration::from_secs(15);
    while !tls.is_handshake_complete() && Instant::now() < deadline {
        let n = match stream.read(&mut buf) {
            Ok(0) => {
                eprintln!("[tls12-diag] read EOF after iteration {iteration}");
                break;
            }
            Ok(n) => n,
            Err(e) => {
                eprintln!("[tls12-diag] read err {e}");
                break;
            }
        };
        iteration += 1;
        eprintln!(
            "[tls12-diag] read {} bytes (first 64 hex: {})",
            n,
            hex(&buf[..n])
        );
        let step = tls.process_received(&buf[..n]).expect("process");
        if !step.bytes_to_write.is_empty() {
            eprintln!(
                "[tls12-diag] write {} bytes (first 64 hex: {})",
                step.bytes_to_write.len(),
                hex(&step.bytes_to_write)
            );
            stream.write_all(&step.bytes_to_write).expect("write");
        }
        if step.closed {
            eprintln!("[tls12-diag] tls closed; alert={:?}", step.alert);
            break;
        }
        if !step.application_data.is_empty() {
            eprintln!(
                "[tls12-diag] application_data {} bytes",
                step.application_data.len()
            );
        }
    }
    eprintln!(
        "[tls12-diag] handshake_complete={}, closed={}",
        tls.is_handshake_complete(),
        tls.is_closed()
    );

    // Try one more read after Finished to see if the server sends anything.
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    match stream.read(&mut buf) {
        Ok(0) => eprintln!("[tls12-diag] post-finished read: EOF"),
        Ok(n) => eprintln!(
            "[tls12-diag] post-finished read: {} bytes (first 64 hex: {})",
            n,
            hex(&buf[..n])
        ),
        Err(e) => eprintln!("[tls12-diag] post-finished read err: {e}"),
    }
}
