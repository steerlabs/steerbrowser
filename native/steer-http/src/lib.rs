//! Browser-shaped HTTP client.
//!
//! Stitches together
//!
//! - [`steer_tls::state::TlsClient`] — hand-built TLS 1.3 with
//!   Chrome-shaped ClientHello, GREASE, hybrid PQ key share, HRR
//!   handling, and brotli-compressed certificates.
//! - [`steer_h2::connection::Http2Client`] — hand-built HTTP/2
//!   connection with HPACK and Chrome-shaped SETTINGS.
//! - [`steer_http1::connection::Http1Client`] — hand-built HTTP/1.1
//!   request/response codec.
//!
//! …into a single high-level [`SteerNetClient`] that:
//!
//! - resolves the host via `std::net::TcpStream`,
//! - performs the TLS handshake using a [`ChromeProfile`],
//! - negotiates HTTP/2 vs HTTP/1.1 via ALPN,
//! - sends the request and reads the response,
//! - decodes `Content-Encoding` (gzip/brotli/deflate/zstd),
//! - returns a [`SteerResponse`] to the caller.
//!
//! The client is intentionally synchronous and single-call. Connection
//! pooling and cookie jar reuse are handled in
//! [`crate::client::SteerNetClient`] itself; the runtime layer
//! (`steer-net`) drives parallel requests.

#![warn(missing_docs)]

pub mod client;
pub mod error;
pub mod pool;
pub mod response;

pub use client::{SteerNetClient, SteerNetRequest};
pub use error::{Error, Result};
pub use pool::ConnectionPool;
pub use response::{NegotiatedProtocol, SteerResponse};

pub use steer_tls::profile::{
    chrome_desktop_2024_q4, chrome_desktop_2026_q1, chrome_desktop_latest, generic_tooling_profile,
    ChromeProfile,
};
