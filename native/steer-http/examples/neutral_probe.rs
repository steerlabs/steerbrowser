//! Like `native_probe` but uses the `generic_tooling_profile`
//! ClientHello shape — the same wire shape `reqwest`+`rustls` would
//! produce. Used to verify that the neutral native path gets through
//! DataDome / Akamai BMP / PerimeterX on the URLs where the
//! Chrome-shaped path is challenged.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::time::Instant;

use steer_http::client::{SteerNetClient, SteerNetRequest};
use steer_http::generic_tooling_profile;

fn main() {
    let urls = read_urls();
    if urls.is_empty() {
        eprintln!("no urls on stdin");
        std::process::exit(2);
    }

    let client = SteerNetClient::with_profile(generic_tooling_profile());
    let mut outcomes: Vec<(String, String, u128)> = Vec::with_capacity(urls.len());

    for url in urls.iter() {
        let mut request = SteerNetRequest::get(url);
        request.headers.extend([
            (
                "user-agent".into(),
                "Steer/1.0 (+https://opensteer.dev)".into(),
            ),
            ("accept".into(), "*/*".into()),
            ("accept-encoding".into(), "gzip, br".into()),
            ("accept-language".into(), "en-US,en;q=0.9".into()),
        ]);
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
        if rest.contains("TLS handshake closed") {
            return "TLS handshake closed".to_string();
        }
        if rest.starts_with("tls") {
            return "tls".to_string();
        }
        if rest.starts_with("h2") {
            return "h2".to_string();
        }
        if rest.starts_with("http1") {
            return "http1".to_string();
        }
        return "transport".to_string();
    }
    "other".to_string()
}
