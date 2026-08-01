//! Crate-wide error type.

use thiserror::Error;

/// `steer-http` error.
#[derive(Debug, Error)]
pub enum Error {
    /// Bad URL passed to the client.
    #[error("invalid URL: {0}")]
    InvalidUrl(String),
    /// TCP connect / read / write failure.
    #[error("transport: {0}")]
    Transport(#[from] std::io::Error),
    /// Underlying TLS layer failed.
    #[error("tls: {0}")]
    Tls(#[from] steer_tls::error::Error),
    /// Underlying HTTP/2 layer failed.
    #[error("http2: {0}")]
    Http2(#[from] steer_h2::error::Error),
    /// Underlying HTTP/1.1 layer failed.
    #[error("http1: {0}")]
    Http1(#[from] steer_http1::error::Error),
    /// Server did not negotiate any of our advertised ALPN protocols.
    #[error("no acceptable ALPN: server picked nothing supported")]
    UnsupportedAlpn,
    /// Body decoding failed (gzip/brotli/zstd).
    #[error("body decode ({encoding}): {detail}")]
    BodyDecode {
        /// Encoding we tried to decode.
        encoding: &'static str,
        /// Free-form detail.
        detail: String,
    },
    /// Generic protocol error.
    #[error("{0}")]
    Protocol(String),
}

/// Crate-wide result alias.
pub type Result<T> = std::result::Result<T, Error>;
