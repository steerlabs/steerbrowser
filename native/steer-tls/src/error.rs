//! Crate-wide error type.
//!
//! TLS surfaces a lot of small failure modes. Lumping them under a
//! single `Error` keeps call sites tidy, and richer typed variants
//! make matching at higher layers (state machine, fingerprint code)
//! straightforward without leaking internal details.

use thiserror::Error;

/// Result alias used throughout the crate.
pub type Result<T> = std::result::Result<T, Error>;

/// Errors produced by the TLS layer.
///
/// Variants are intentionally specific so callers above the wire
/// layer (the upcoming TLS state machine, the JA3/JA4 fingerprint
/// computation) can react to a particular failure without parsing
/// strings.
#[derive(Debug, Error)]
pub enum Error {
    /// A reader hit the end of the buffer before completing a parse.
    /// The handshake was truncated or the caller passed a buffer
    /// smaller than the expected message.
    #[error("unexpected end of buffer while reading TLS data: needed {needed} more bytes, had {available}")]
    UnexpectedEof {
        /// Bytes required to complete the read.
        needed: usize,
        /// Bytes still available in the buffer.
        available: usize,
    },

    /// A length-prefixed vector declared a body length that doesn't
    /// fit the encoding's prefix (e.g. a u8-prefixed vector trying
    /// to declare 300 bytes).
    #[error("length-prefixed vector body of {body_len} bytes exceeds the {prefix_max} maximum the {prefix_kind} prefix can encode")]
    LengthOverflow {
        /// Width of the prefix in bytes.
        prefix_kind: &'static str,
        /// Maximum length the prefix can represent.
        prefix_max: usize,
        /// Actual body length the encoder was asked to write.
        body_len: usize,
    },

    /// An extension or handshake message body was longer than the
    /// caller-imposed limit. Used by the state-machine layer to
    /// avoid pathological inputs.
    #[error("TLS body of {actual} bytes exceeds the {limit}-byte cap for {context}")]
    BodyTooLarge {
        /// Logical name of the body — e.g. "ClientHello".
        context: &'static str,
        /// Cap configured by the caller.
        limit: usize,
        /// Actual encoded length.
        actual: usize,
    },

    /// The wire data did not parse cleanly. Use this for any
    /// well-formed-but-rejected condition we don't have a more
    /// specific variant for.
    #[error("TLS protocol error parsing {context}: {detail}")]
    Protocol {
        /// Logical name of the construct being parsed.
        context: &'static str,
        /// Human-readable detail about what went wrong.
        detail: String,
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
