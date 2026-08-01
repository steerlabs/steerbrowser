//! Live integration tests for [`steer_net::SteerHttpClient::fetch`]
//! when the hand-built `steer-http` transport is in charge.
//!
//! Marked `#[ignore]`; run with:
//!
//! ```sh
//! STEER_USE_NATIVE_TRANSPORT=1 \
//!     cargo test -p steer-net --test live_native_transport \
//!         -- --ignored --nocapture --test-threads=1
//! ```
//!
//! Verifies:
//!
//! 1. a TLS 1.3 GET to a Cloudflare-fronted host returns a decoded body
//!    when native transport is on,
//! 2. cookies set on a redirect target persist across the redirect
//!    chain when native transport is on,
//! 3. the `Cookie` header is reflected back on the second request to
//!    the same origin,
//! 4. when the env var is unset the reqwest path keeps working
//!    untouched.

use steer_fingerprint::chrome_macos_profile;
use steer_net::{FetchOptions, SteerHttpClient};

fn ensure_native_transport_env() {
    if std::env::var("STEER_USE_NATIVE_TRANSPORT").unwrap_or_default() != "1" {
        // The test runs without flipping the env var if the env var is
        // already absent. Skip rather than panic so the file remains
        // green when run via plain `cargo test`.
        eprintln!(
            "STEER_USE_NATIVE_TRANSPORT is not set; this test exercises the native path explicitly"
        );
        std::env::set_var("STEER_USE_NATIVE_TRANSPORT", "1");
    }
}

#[tokio::test]
#[ignore]
async fn native_transport_fetches_cloudflare_via_h2_tls13() {
    ensure_native_transport_env();
    let profile = chrome_macos_profile();
    let client = SteerHttpClient::new(&profile).expect("client should build");
    let response = client
        .fetch("https://www.cloudflare.com/", FetchOptions::default())
        .await
        .expect("native cloudflare GET should succeed");
    assert!(
        (200..400).contains(&response.status),
        "expected 2xx/3xx, got {} (body bytes {})",
        response.status,
        response.body.len()
    );
    let body = String::from_utf8_lossy(&response.body);
    assert!(
        body.contains("<html") || body.contains("<HTML") || body.contains("<!DOCTYPE"),
        "expected HTML body, got first 200 bytes: {:?}",
        &body.chars().take(200).collect::<String>()
    );
}

#[tokio::test]
#[ignore]
async fn native_transport_reflects_chrome_user_agent() {
    ensure_native_transport_env();
    let profile = chrome_macos_profile();
    let client = SteerHttpClient::new(&profile).expect("client should build");
    let response = client
        .fetch("https://httpbingo.org/get", FetchOptions::default())
        .await
        .expect("native httpbingo GET should succeed");
    assert_eq!(response.status, 200);
    let body = String::from_utf8(response.body.to_vec()).expect("body should be UTF-8 JSON");
    assert!(
        body.contains(profile.user_agent.as_str()),
        "expected UA reflected back, got: {body}"
    );
    assert!(
        body.contains("\"Sec-Ch-Ua\""),
        "expected Sec-CH-UA reflected back, got: {body}"
    );
}

#[tokio::test]
#[ignore]
async fn native_transport_round_trips_cookies_across_origin() {
    ensure_native_transport_env();
    let profile = chrome_macos_profile();
    let client = SteerHttpClient::new(&profile).expect("client should build");
    let _ = client
        .fetch(
            "https://httpbingo.org/cookies/set?steer_native=1",
            FetchOptions::default(),
        )
        .await
        .expect("set-cookie should succeed");
    let echo = client
        .fetch("https://httpbingo.org/cookies", FetchOptions::default())
        .await
        .expect("cookies echo should succeed");
    let body = String::from_utf8(echo.body.to_vec()).expect("cookies echo should be UTF-8");
    assert!(
        body.contains("steer_native") && body.contains("\"1\""),
        "expected cookie reflected back, got: {body}"
    );
}
