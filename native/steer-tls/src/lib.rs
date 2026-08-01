//! SteerBrowser TLS layer.
//!
//! This crate is hand-built from the wire bytes up. SteerBrowser is an
//! AI-agent-native browser, and the difference between "looks like
//! Chrome" and "looks like a bot" lives in two places:
//!
//! 1. The shape of the TLS handshake — extension order, cipher list,
//!    GREASE injection, ALPS application_settings, key_share groups,
//!    PSK key-exchange modes, signature_algorithms, ALPN. None of
//!    that is provided by `rustls` (which deliberately re-orders
//!    cipher suites for security and skips GREASE) and only partly
//!    by `boring`/`openssl` (which support GREASE but want their
//!    own ordering).
//!
//! 2. The shape of the framing layer above TLS — HTTP/2 SETTINGS
//!    values and order, WINDOW_UPDATE timing, PRIORITY emission,
//!    HPACK dynamic-table sizing, pseudo-header order. That layer
//!    lives in the sibling `steer-h2` crate (next phase).
//!
//! Crypto primitives — AES-GCM, ChaCha20-Poly1305, X25519, P-256,
//! HKDF, SHA-2 — are pulled from `aws-lc-rs`, which is itself a
//! Rust binding around AWS-LC, a maintained BoringSSL fork. Chrome
//! uses BoringSSL primitives, so by construction we get cryptographic
//! byte parity with Chrome at the record layer. Hand-rolling those
//! primitives doesn't change a single byte we put on the wire and
//! adds enormous side-channel risk, so they are explicitly out of
//! scope for this crate.
//!
//! Everything else — the protocol enums, wire encoding, extension
//! framing, ClientHello byte builder, GREASE generator, profile
//! definitions, JA3/JA4 fingerprint computation, and the upcoming
//! TLS state machine + record layer — is owned end-to-end here.
//!
//! ## Module layout
//!
//! - [`wire`]: length-prefixed buffer encode/decode helpers and
//!   fixed-width integer readers/writers used by every protocol type.
//! - [`protocol`]: the IANA-registered TLS enums (ContentType,
//!   ProtocolVersion, CipherSuite, NamedGroup, SignatureScheme,
//!   ExtensionType, AlertDescription) with raw u16/u8 round-trip.
//! - [`extension`]: extension data shapes — SNI, supported_versions,
//!   supported_groups, signature_algorithms, key_share,
//!   psk_key_exchange_modes, ALPN, ALPS, application_settings,
//!   compress_certificate, ec_point_formats, status_request,
//!   signed_certificate_timestamp, padding.
//! - [`handshake::client_hello`]: byte-exact ClientHello builder
//!   that preserves caller-controlled cipher and extension order.
//! - [`grease`]: GREASE value generator (RFC 8701) with a deterministic
//!   per-connection seed so JA3/JA4 fingerprints stay stable across
//!   handshakes for the same agent session.
//! - [`profile`]: browser profile presets. The Chrome 147 macOS
//!   desktop profile is the first preset and the one verified by
//!   tests.
//! - [`fingerprint`]: JA3 + JA4 fingerprint computation over a
//!   ClientHello, used both for tests and for runtime introspection.
//! - [`error`]: crate-wide error type.
//!
//! ## Phased plan
//!
//! Phase 1 (this crate, in progress):
//! - Wire helpers, protocol enums, extension shapes, ClientHello
//!   byte builder, GREASE, Chrome 147 profile, JA3/JA4.
//!
//! Phase 2 (next crate or follow-on module):
//! - TLS 1.3 + 1.2 handshake state machine, record layer,
//!   key schedule, transcript hash, post-handshake messages,
//!   session ticket handling, certificate verification.
//!
//! Phase 3 (`steer-h2`):
//! - Hand-written HTTP/2 frame parser + encoder, HPACK,
//!   connection state machine, Chrome-shaped SETTINGS / PRIORITY.
//!
//! Phase 4 (`steer-h1`):
//! - HTTP/1.1 parser + encoder, chunked encoding, keep-alive.
//!
//! Phase 5 (migration):
//! - Replace `reqwest` inside `steer-net::SteerHttpClient` with the
//!   stack above.
//!
//! Phase 6 (later):
//! - HTTP/3 over QUIC, with the same byte-level fingerprint control.

#![forbid(unsafe_code)]
#![deny(rust_2018_idioms)]
#![warn(missing_docs)]

pub mod crypto;
pub mod error;
pub mod extension;
pub mod fingerprint;
pub mod grease;
pub mod handshake;
pub mod key_schedule;
pub mod profile;
pub mod protocol;
pub mod record;
pub mod state;
pub mod tls12;
pub mod transcript;
pub mod verify;
pub mod wire;

pub use error::{Error, Result};
