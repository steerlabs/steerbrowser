//! Trace exactly what bytes flow between our client and a target host
//! over a complete TLS+H2 exchange, printing every TLS record and H2
//! frame. Used while diagnosing post-handshake rejections such as
//! Google's `unexpected_message` alert.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use steer_h2::connection::Http2Client;
use steer_h2::frame::Frame;
use steer_tls::profile::{chrome_desktop_2024_q4, chrome_desktop_latest};
use steer_tls::state::{alert_description_name, TlsClient, TlsClientConfig};

fn main() {
    let url = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "https://www.google.com/".to_string());
    let parsed = url::Url::parse(&url).expect("url");
    let host = parsed.host_str().expect("host").to_string();
    let port = parsed.port_or_known_default().unwrap_or(443);
    let path = if parsed.path().is_empty() {
        "/".to_string()
    } else {
        parsed.path().to_string()
    };

    let mut stream = TcpStream::connect((host.as_str(), port)).expect("tcp");
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("read timeout");
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .expect("write timeout");

    let profile = if std::env::var("USE_OLD_PROFILE").is_ok() {
        chrome_desktop_2024_q4()
    } else {
        chrome_desktop_latest()
    };
    let profile = if std::env::var("NO_PQ").is_ok() {
        let mut p = profile;
        p.supported_groups.retain(|g| {
            matches!(
                g,
                steer_tls::protocol::NamedGroup::X25519
                    | steer_tls::protocol::NamedGroup::Secp256r1
                    | steer_tls::protocol::NamedGroup::Secp384r1
            )
        });
        p
    } else {
        profile
    };
    let profile = if std::env::var("FORCE_AES256").is_ok() {
        let mut p = profile;
        use steer_tls::protocol::CipherSuite;
        p.cipher_suites = vec![
            CipherSuite::TlsAes256GcmSha384,
            CipherSuite::TlsAes128GcmSha256,
            CipherSuite::TlsChacha20Poly1305Sha256,
        ];
        p
    } else {
        profile
    };
    let profile = if std::env::var("NO_ALPS").is_ok() {
        let mut p = profile;
        p.alps = Vec::new();
        p
    } else {
        profile
    };
    let profile = if std::env::var("NO_COMPRESS_CERT").is_ok() {
        let mut p = profile;
        p.compress_certificate = Vec::new();
        p
    } else {
        profile
    };
    let mut tls = TlsClient::new(TlsClientConfig {
        profile,
        server_name: host.clone(),
        seed: None,
    })
    .expect("tls init");
    let ch_record = tls.write_client_hello(rand::random()).expect("ch");
    stream.write_all(&ch_record).expect("ch write");
    eprintln!("[trace] sent ClientHello ({} bytes)", ch_record.len());

    let mut buf = [0u8; 32_768];
    while !tls.is_handshake_complete() {
        let n = stream.read(&mut buf).expect("read");
        if n == 0 {
            eprintln!("[trace] peer closed during handshake");
            return;
        }
        eprintln!("[trace] read {n} bytes during handshake");
        let step = tls.process_received(&buf[..n]).expect("process");
        if !step.bytes_to_write.is_empty() {
            stream.write_all(&step.bytes_to_write).expect("write");
            eprintln!(
                "[trace] wrote {} bytes during handshake",
                step.bytes_to_write.len()
            );
        }
        if step.closed {
            if let Some((level, desc)) = step.alert {
                eprintln!(
                    "[trace] handshake closed by peer: alert level={level} desc={desc} ({})",
                    alert_description_name(desc)
                );
            } else {
                eprintln!("[trace] handshake closed by peer (no alert)");
            }
            return;
        }
    }
    eprintln!(
        "[trace] handshake complete, ALPN={:?}",
        tls.negotiated_alpn().map(String::from_utf8_lossy)
    );

    // After handshake completes, optionally peek if Google sends us
    // anything before we touch the wire. If they send an alert here,
    // the alert is in response to our CCS+Finished, not to our
    // application data.
    if std::env::var("PEEK_AFTER_HANDSHAKE").is_ok() {
        eprintln!("[trace] PEEK_AFTER_HANDSHAKE: reading before sending preface");
        stream
            .set_read_timeout(Some(Duration::from_millis(2000)))
            .expect("read timeout");
        match stream.read(&mut buf) {
            Ok(0) => eprintln!("[trace] PEEK got tcp eof"),
            Ok(n) => {
                eprintln!("[trace] PEEK got {n} bytes");
                let tls_step = tls.process_received(&buf[..n]).expect("peek process");
                if let Some((level, desc)) = tls_step.alert {
                    eprintln!(
                        "[trace] PEEK got TLS alert level={level} desc={desc} ({}) — server rejected our CCS+Finished",
                        alert_description_name(desc)
                    );
                    return;
                }
                eprintln!(
                    "[trace] PEEK decrypted {} app bytes (handshake-only)",
                    tls_step.application_data.len()
                );
                if !tls_step.application_data.is_empty() {
                    print_frames(&tls_step.application_data);
                }
            }
            Err(err) => eprintln!("[trace] PEEK error: {err}"),
        }
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("reset timeout");
    }

    let mut h2 = Http2Client::new();
    let preface = h2.write_preface();
    let preface_record = tls.write_application(&preface).expect("write app");
    stream.write_all(&preface_record).expect("preface");
    eprintln!(
        "[trace] sent H2 preface+SETTINGS+WINDOW_UPDATE ({} bytes app, {} bytes record)",
        preface.len(),
        preface_record.len()
    );

    let pseudo: Vec<(Vec<u8>, Vec<u8>)> = vec![
        (b":method".to_vec(), b"GET".to_vec()),
        (b":authority".to_vec(), host.clone().into_bytes()),
        (b":scheme".to_vec(), b"https".to_vec()),
        (b":path".to_vec(), path.clone().into_bytes()),
    ];
    let pseudo_refs: Vec<(&[u8], &[u8])> = pseudo
        .iter()
        .map(|(n, v)| (n.as_slice(), v.as_slice()))
        .collect();
    let regular: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    let regular_refs: Vec<(&[u8], &[u8])> = regular
        .iter()
        .map(|(n, v)| (n.as_slice(), v.as_slice()))
        .collect();
    let send_headers = std::env::var("SEND_HEADERS").is_ok();
    if !send_headers {
        eprintln!("[trace] SEND_HEADERS unset, only sending preface");
    }
    let (stream_id, headers_bytes, headers_record) = if send_headers {
        let (sid, bytes) = h2.send_request_headers(&pseudo_refs, &regular_refs);
        let rec = tls.write_application(&bytes).expect("h headers");
        (sid, bytes, rec)
    } else {
        (1u32, Vec::new(), Vec::new())
    };
    eprintln!("[trace] preface raw bytes ({}):", preface.len());
    for chunk in preface.chunks(32) {
        eprintln!("  {}", hex_encode(chunk));
    }
    eprintln!("[trace] preface_record on wire ({}):", preface_record.len());
    for chunk in preface_record.chunks(32) {
        eprintln!("  {}", hex_encode(chunk));
    }
    eprintln!("[trace] headers raw bytes ({}):", headers_bytes.len());
    for chunk in headers_bytes.chunks(32) {
        eprintln!("  {}", hex_encode(chunk));
    }
    eprintln!("[trace] headers_record on wire ({}):", headers_record.len());
    for chunk in headers_record.chunks(32) {
        eprintln!("  {}", hex_encode(chunk));
    }
    if send_headers {
        stream.write_all(&headers_record).expect("headers");
        eprintln!(
            "[trace] sent HEADERS frame ({} bytes app, {} bytes record) stream_id={stream_id}",
            headers_bytes.len(),
            headers_record.len()
        );
    }

    let mut total_app_bytes = 0usize;
    loop {
        let n = match stream.read(&mut buf) {
            Ok(0) => {
                eprintln!("[trace] tcp EOF after {total_app_bytes} app bytes");
                return;
            }
            Ok(n) => n,
            Err(err) => {
                eprintln!("[trace] read error: {err}");
                return;
            }
        };
        eprintln!("[trace] read {n} raw bytes");
        let tls_step = tls.process_received(&buf[..n]).expect("process tls");
        if !tls_step.bytes_to_write.is_empty() {
            stream
                .write_all(&tls_step.bytes_to_write)
                .expect("tls write");
            eprintln!(
                "[trace] wrote {} tls bytes (state machine)",
                tls_step.bytes_to_write.len()
            );
        }
        if !tls_step.application_data.is_empty() {
            total_app_bytes += tls_step.application_data.len();
            eprintln!(
                "[trace] decrypted {} app bytes:",
                tls_step.application_data.len()
            );
            print_frames(&tls_step.application_data);
            let h2_step = h2.process_received(&tls_step.application_data).expect("h2");
            if !h2_step.bytes_to_write.is_empty() {
                eprintln!("[trace] h2 reply bytes ({}):", h2_step.bytes_to_write.len());
                for chunk in h2_step.bytes_to_write.chunks(32) {
                    eprintln!("  {}", hex_encode(chunk));
                }
                let r = tls
                    .write_application(&h2_step.bytes_to_write)
                    .expect("encr");
                eprintln!("[trace] h2 reply record on wire ({}):", r.len());
                for chunk in r.chunks(32) {
                    eprintln!("  {}", hex_encode(chunk));
                }
                stream.write_all(&r).expect("h2 write");
            }
            if h2_step.completed_streams.contains(&stream_id) {
                eprintln!("[trace] stream {stream_id} completed");
                return;
            }
            if h2_step.closed {
                eprintln!("[trace] h2 connection closed (GOAWAY)");
                return;
            }
        }
        if tls_step.closed {
            if let Some((level, desc)) = tls_step.alert {
                eprintln!(
                    "[trace] tls closed by peer: alert level={level} desc={desc} ({})",
                    alert_description_name(desc)
                );
            } else {
                eprintln!("[trace] tls closed by peer (no alert)");
            }
            return;
        }
    }
}

fn print_frames(mut data: &[u8]) {
    while !data.is_empty() {
        match Frame::read_one(data) {
            Ok(Some((frame, consumed))) => {
                eprintln!("[trace]   h2 frame: {}", describe(&frame));
                data = &data[consumed..];
            }
            Ok(None) => {
                eprintln!("[trace]   (partial frame, {} bytes left)", data.len());
                break;
            }
            Err(err) => {
                eprintln!("[trace]   h2 parse error: {err}");
                break;
            }
        }
    }
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

fn describe(frame: &Frame) -> String {
    match frame {
        Frame::Settings { flags, params } => {
            format!("Settings flags=0x{flags:02x} params={params:?}")
        }
        Frame::WindowUpdate {
            stream_id,
            increment,
        } => format!("WindowUpdate stream={stream_id} +{increment}"),
        Frame::Headers {
            stream_id,
            flags,
            block_fragment,
        } => format!(
            "Headers stream={stream_id} flags=0x{flags:02x} block={}",
            block_fragment.len()
        ),
        Frame::Continuation {
            stream_id,
            flags,
            block_fragment,
        } => format!(
            "Continuation stream={stream_id} flags=0x{flags:02x} block={}",
            block_fragment.len()
        ),
        Frame::Data {
            stream_id,
            flags,
            data,
        } => format!(
            "Data stream={stream_id} flags=0x{flags:02x} bytes={}",
            data.len()
        ),
        Frame::Ping { flags, opaque } => format!("Ping flags=0x{flags:02x} {:x?}", opaque),
        Frame::GoAway {
            last_stream_id,
            error_code,
            debug_data,
        } => format!(
            "GoAway last_stream_id={last_stream_id} error_code={error_code} debug={:?}",
            String::from_utf8_lossy(debug_data)
        ),
        Frame::RstStream {
            stream_id,
            error_code,
        } => format!("RstStream stream={stream_id} error_code={error_code}"),
        Frame::Unknown { header, payload } => format!(
            "Unknown type=0x{:02x} flags=0x{:02x} stream={} payload={}",
            header.frame_type.as_u8(),
            header.flags,
            header.stream_id,
            payload.len()
        ),
    }
}
