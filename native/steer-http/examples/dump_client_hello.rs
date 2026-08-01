//! Build a ClientHello with a configurable profile and dump its
//! bytes as a single line of hex. Use with `tlslite` or `openssl
//! s_client` to inspect what we emit on the wire.
//!
//! Usage:
//!     cargo run -p steer-http --example dump_client_hello -- HOST [selector]
//!
//! Selector matches `handshake_diag` semantics.

use steer_tls::profile::{chrome_desktop_latest, ChromeProfile};
use steer_tls::protocol::NamedGroup;
use steer_tls::state::{TlsClient, TlsClientConfig};

fn main() {
    let host = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "example.com".to_string());
    let selector = std::env::args()
        .nth(2)
        .unwrap_or_else(|| "default".to_string());

    let profile = build_profile(&selector);
    let config = TlsClientConfig {
        profile,
        server_name: host,
        seed: Some(0x1234_5678_DEAD_BEEF),
    };
    let mut tls = TlsClient::new(config).expect("tls init");
    let bytes = tls
        .write_client_hello(0x1234_5678_DEAD_BEEF)
        .expect("hello");
    println!("{}", hex_encode(&bytes));
    eprintln!(
        "emitted {} bytes total (including record header)",
        bytes.len()
    );
}

fn build_profile(selector: &str) -> ChromeProfile {
    let mut profile = chrome_desktop_latest();
    for flag in selector.split('+') {
        match flag {
            "default" => {}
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
            "old-alps" => profile.alps_codepoint_new = false,
            "minimal" => {
                profile.supported_groups = vec![NamedGroup::X25519, NamedGroup::Secp256r1];
                profile.include_classical_x25519_keyshare = false;
                profile.include_ech_grease = false;
                profile.alps.clear();
                profile.delegated_credentials = None;
                profile.include_padding = false;
                profile.shuffle_extensions = false;
            }
            "bare" => {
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
                    steer_tls::protocol::CipherSuite::TlsAes128GcmSha256,
                    steer_tls::protocol::CipherSuite::TlsAes256GcmSha384,
                    steer_tls::protocol::CipherSuite::TlsChacha20Poly1305Sha256,
                ];
                profile.supported_versions = vec![steer_tls::protocol::ProtocolVersion::Tls13];
                profile.signature_algorithms = vec![
                    steer_tls::protocol::SignatureScheme::EcdsaSecp256r1Sha256,
                    steer_tls::protocol::SignatureScheme::RsaPssRsaeSha256,
                    steer_tls::protocol::SignatureScheme::RsaPkcs1Sha256,
                ];
            }
            other => panic!("unknown selector {other}"),
        }
    }
    profile
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}
