//! Probe the native TLS+HTTP stack against a list of hosts and emit a
//! per-host outcome. Used while iterating on `steer-tls` /
//! `steer-http` to see exactly which hosts reject our ClientHello and
//! with which TLS alert.
//!
//! Run with:
//!     cargo run -p steer-http --example native_probe -- < hosts.txt
//!
//! Reads one URL per line on stdin. Empty lines and `#`-prefixed
//! lines are ignored.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::time::Instant;

use steer_http::client::{with_chrome_defaults, SteerNetClient, SteerNetRequest};

fn main() {
    let urls = read_urls();
    if urls.is_empty() {
        eprintln!("no urls on stdin");
        std::process::exit(2);
    }

    let client = SteerNetClient::new();
    let mut outcomes: Vec<(String, String, u128)> = Vec::with_capacity(urls.len());

    for url in urls.iter() {
        let request = with_chrome_defaults(SteerNetRequest::get(url));
        let started = Instant::now();
        let outcome = match client.execute(request) {
            Ok(resp) => format!(
                "ok status={} alpn={:?} body={}B",
                resp.status,
                resp.negotiated_protocol,
                resp.body.len()
            ),
            Err(err) => format!("err {err}"),
        };
        let elapsed = started.elapsed().as_millis();
        outcomes.push((url.clone(), outcome, elapsed));
    }

    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut ok = 0usize;
    for (url, outcome, elapsed) in outcomes.iter() {
        let bucket = bucketize(outcome);
        *counts.entry(bucket.clone()).or_insert(0) += 1;
        if outcome.starts_with("ok ") {
            ok += 1;
        }
        println!("[{bucket}] {url} ({elapsed} ms): {outcome}");
    }

    println!();
    println!("--- summary ---");
    println!("total = {}", outcomes.len());
    println!("ok = {}", ok);
    let mut buckets: Vec<(String, usize)> = counts.into_iter().collect();
    buckets.sort_by(|a, b| b.1.cmp(&a.1));
    for (b, n) in buckets {
        println!("{b}: {n}");
    }
}

fn read_urls() -> Vec<String> {
    let reader = BufReader::new(std::io::stdin());
    reader
        .lines()
        .map_while(Result::ok)
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .collect()
}

fn bucketize(outcome: &str) -> String {
    if outcome.starts_with("ok ") {
        return "ok".to_string();
    }
    if let Some(rest) = outcome.strip_prefix("err ") {
        // Anchor on common prefixes; otherwise normalize the message
        // until the first colon to keep buckets small.
        for prefix in [
            "tls handshake: peer Alert",
            "tls handshake: TLS handshake closed: peer Alert",
            "tls handshake closed",
            "tls handshake: server selected",
            "tls handshake: server closed during TLS handshake",
            "tls handshake: tls handshake read timeout",
            "h2 connection closed",
            "h2 frame:",
            "tcp connect",
            "tcp read",
            "tls record",
            "Tls protocol error parsing ServerHello",
        ] {
            if rest.contains(prefix) {
                return prefix.to_string();
            }
        }
        return rest.split(':').next().unwrap_or(rest).to_string();
    }
    outcome.to_string()
}
