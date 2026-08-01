//! Crate-wide error type for HTTP/2.

use thiserror::Error;

/// Result alias used throughout the crate.
pub type Result<T> = std::result::Result<T, Error>;

/// Errors produced by the HTTP/2 layer.
#[derive(Debug, Error)]
pub enum Error {
    /// Tried to decode a frame from a buffer shorter than the
    /// frame header (9 bytes) or shorter than the declared
    /// payload length.
    #[error("HTTP/2 short read: needed {needed} more bytes, had {available}")]
    Short {
        /// Bytes required to complete the read.
        needed: usize,
        /// Bytes still available.
        available: usize,
    },

    /// Frame violated an HTTP/2 invariant (RFC 7540 / RFC 9113).
    #[error("HTTP/2 protocol error in {context}: {detail}")]
    Protocol {
        /// Logical name of the construct.
        context: &'static str,
        /// Human-readable detail.
        detail: String,
    },

    /// Server sent GOAWAY.
    #[error(
        "HTTP/2 server sent GOAWAY: error code {error_code:#010x}, last_stream_id {last_stream_id}"
    )]
    GoAway {
        /// HTTP/2 error code from the GOAWAY frame.
        error_code: u32,
        /// Last stream id processed.
        last_stream_id: u32,
        /// Optional debug data.
        debug_data: Vec<u8>,
    },
}

impl Error {
    /// Helper to construct a `Protocol` error without ceremony.
    pub fn protocol(context: &'static str, detail: impl Into<String>) -> Self {
        Self::Protocol {
            context,
            detail: detail.into(),
        }
    }
}
