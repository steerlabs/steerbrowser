use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Command;
use std::sync::mpsc;

fn one_response(
    status: &str,
    body: &str,
) -> (String, mpsc::Receiver<String>, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
    let address = listener.local_addr().expect("mock address");
    let status = status.to_string();
    let body = body.to_string();
    let (request_tx, request_rx) = mpsc::channel();
    let handle = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().expect("accept mock request");
        let mut buffer = [0_u8; 8_192];
        let read = socket.read(&mut buffer).expect("read mock request");
        request_tx
            .send(String::from_utf8_lossy(&buffer[..read]).into_owned())
            .expect("capture mock request");
        let response = format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        );
        socket
            .write_all(response.as_bytes())
            .expect("write mock response");
    });
    (format!("http://{address}"), request_rx, handle)
}

fn steer_fetch(base: &str) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_steer"));
    command
        .args([
            "fetch",
            "https://example.com",
            "--format",
            "text",
            "--timeout",
            "100",
        ])
        .env("STEER_URL", base)
        .env_remove("STEER_TARGET")
        .env_remove("STEER_API_KEY")
        .env_remove("STEER_TOKEN");
    command
}

fn steer_remote(base: &str, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_steer"));
    command
        .args(args)
        .env("STEER_URL", base)
        .env_remove("STEER_TARGET")
        .env_remove("STEER_API_KEY")
        .env_remove("STEER_TOKEN");
    command
}

#[test]
fn remote_cli_exits_nonzero_without_printing_a_synthetic_error_document() {
    let (base, request_rx, server) = one_response(
        "502 Bad Gateway",
        r#"{"error":"Navigation failed: connection refused"}"#,
    );
    let output = steer_fetch(&base).output().expect("run steer");
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("Navigation failed: connection refused"),
        "{stderr}"
    );
    assert!(!stderr.contains("Native bootstrap error"), "{stderr}");

    let request = request_rx.recv().expect("captured request");
    assert!(request.starts_with("POST /browse HTTP/1.1"));
    server.join().expect("mock server exits");
}

#[test]
fn remote_cli_preserves_real_website_error_content_and_challenge() {
    let (base, request_rx, server) = one_response(
        "200 OK",
        r#"{
            "status":503,
            "finalUrl":"https://example.com/challenge",
            "title":"Challenge",
            "content":"rendered challenge body",
            "challenge":{"type":"generic-block"}
        }"#,
    );
    let output = steer_fetch(&base).output().expect("run steer");
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        "rendered challenge body\n"
    );
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("anti-bot challenge (generic-block)"));
    assert!(stderr.contains("(HTTP 503)"));

    let request = request_rx.recv().expect("captured request");
    assert!(request.starts_with("POST /browse HTTP/1.1"));
    server.join().expect("mock server exits");
}

#[test]
fn remote_open_and_goto_exit_nonzero_on_navigation_failures() {
    let cases: [(&[&str], &str, &str, &str); 2] = [
        (
            &["open", "https://example.com", "--timeout", "100"],
            "502 Bad Gateway",
            r#"{"error":"Navigation failed: connection refused","sessionId":"failed-open"}"#,
            "POST /sessions HTTP/1.1",
        ),
        (
            &[
                "goto",
                "live-session",
                "https://example.com",
                "--timeout",
                "100",
            ],
            "504 Gateway Timeout",
            r#"{"error":"Navigation timed out after 30000 ms","sessionId":"live-session"}"#,
            "POST /sessions/live-session/navigate HTTP/1.1",
        ),
    ];

    for (args, status, body, request_prefix) in cases {
        let (base, request_rx, server) = one_response(status, body);
        let output = steer_remote(&base, args).output().expect("run steer");
        assert!(!output.status.success(), "{output:?}");
        assert!(output.stdout.is_empty(), "{output:?}");
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(
            stderr.contains("Navigation failed:")
                || stderr.contains("Navigation timed out after 30000 ms"),
            "{stderr}"
        );

        let request = request_rx.recv().expect("captured request");
        assert!(request.starts_with(request_prefix), "{request}");
        server.join().expect("mock server exits");
    }
}
