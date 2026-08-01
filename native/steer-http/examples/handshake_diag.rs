//! Run a single TLS handshake against a host with a configurable
//! ClientHello shape and report what the server returned. Used while
//! iterating on `steer-tls` to isolate which ClientHello field a
//! strict server objects to.

use std::time::Instant;

use steer_http::client::{with_chrome_defaults, SteerNetClient, SteerNetRequest};
use steer_tls::profile::{chrome_desktop_latest, ChromeProfile};
use steer_tls::protocol::{CipherSuite, NamedGroup, ProtocolVersion, SignatureScheme};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        eprintln!("usage: handshake_diag URL [selector]");
        std::process::exit(2);
    }
    let url = &args[1];
    let selector = args.get(2).cloned().unwrap_or_else(|| "default".into());

    let profile = build_profile(&selector);
    let client = SteerNetClient::with_profile(profile);
    let request = with_chrome_defaults(SteerNetRequest::get(url));
    let started = Instant::now();
    match client.execute(request) {
        Ok(resp) => {
            println!(
                "ok [{} ms] status={} alpn={:?} body={} bytes",
                started.elapsed().as_millis(),
                resp.status,
                resp.negotiated_protocol,
                resp.body.len()
            );
        }
        Err(err) => {
            println!("err [{} ms] {err}", started.elapsed().as_millis());
        }
    }
}

fn build_profile(selector: &str) -> ChromeProfile {
    let mut profile = chrome_desktop_latest();
    for flag in selector.split('+') {
        match flag {
            "default" => {}
            "bare" => apply_bare(&mut profile),
            "no-pq" => {
                profile
                    .supported_groups
                    .retain(|g| !matches!(g, NamedGroup::X25519MlKem768));
                profile.include_classical_x25519_keyshare = false;
            }
            "no-ech" => profile.include_ech_grease = false,
            "no-shuffle" => profile.shuffle_extensions = false,
            "no-delegated-credentials" => profile.delegated_credentials = None,
            "no-alps" => profile.alps.clear(),
            "no-padding" => profile.include_padding = false,
            "no-grease-top" => profile.include_grease_extensions = false,
            "no-grease-inner" => profile.grease_inner_lists = false,
            "no-grease-cipher" => profile.grease_cipher = false,
            "no-grease-groups" => profile.grease_supported_groups = false,
            "no-grease-keyshare" => profile.grease_key_share = false,
            "no-grease-versions" => profile.grease_supported_versions = false,
            "no-grease-ext" => profile.grease_extensions = false,
            "only-grease-keyshare" => {
                profile.grease_cipher = false;
                profile.grease_supported_groups = false;
                profile.grease_supported_versions = false;
                profile.grease_extensions = false;
                profile.grease_inner_lists = false;
                profile.grease_key_share = true;
            }
            "only-grease-cipher" => {
                profile.grease_cipher = true;
                profile.grease_supported_groups = false;
                profile.grease_key_share = false;
                profile.grease_supported_versions = false;
                profile.grease_extensions = false;
                profile.grease_inner_lists = false;
            }
            "only-grease-groups" => {
                profile.grease_cipher = false;
                profile.grease_supported_groups = true;
                profile.grease_key_share = false;
                profile.grease_supported_versions = false;
                profile.grease_extensions = false;
                profile.grease_inner_lists = false;
            }
            "only-grease-versions" => {
                profile.grease_cipher = false;
                profile.grease_supported_groups = false;
                profile.grease_key_share = false;
                profile.grease_supported_versions = true;
                profile.grease_extensions = false;
                profile.grease_inner_lists = false;
            }
            "only-grease-ext" => {
                profile.grease_cipher = false;
                profile.grease_supported_groups = false;
                profile.grease_key_share = false;
                profile.grease_supported_versions = false;
                profile.grease_extensions = true;
                profile.grease_inner_lists = false;
            }
            "old-alps" => profile.alps_codepoint_new = false,
            other => panic!("unknown selector {other}"),
        }
    }
    profile
}

fn apply_bare(profile: &mut ChromeProfile) {
    profile.supported_groups = vec![NamedGroup::X25519];
    profile.include_classical_x25519_keyshare = false;
    profile.include_ech_grease = false;
    profile.alps.clear();
    profile.delegated_credentials = None;
    profile.include_padding = false;
    profile.shuffle_extensions = false;
    profile.include_grease_extensions = false;
    profile.grease_inner_lists = false;
    profile.use_extended_master_secret = false;
    profile.use_renegotiation_info = false;
    profile.use_status_request = false;
    profile.use_signed_certificate_timestamp = false;
    profile.use_session_ticket = false;
    profile.compress_certificate.clear();
    profile.ec_point_formats.clear();
    profile.cipher_suites = vec![
        CipherSuite::TlsAes128GcmSha256,
        CipherSuite::TlsAes256GcmSha384,
        CipherSuite::TlsChacha20Poly1305Sha256,
    ];
    profile.supported_versions = vec![ProtocolVersion::Tls13];
    profile.signature_algorithms = vec![
        SignatureScheme::EcdsaSecp256r1Sha256,
        SignatureScheme::RsaPssRsaeSha256,
        SignatureScheme::RsaPkcs1Sha256,
    ];
}
