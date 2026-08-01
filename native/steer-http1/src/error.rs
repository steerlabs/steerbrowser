//! Crate-wide error type.

use thiserror::Error;

/// HTTP/1.1 parse / encode error.
#[derive(Debug, Error)]
pub enum Error {
    /// Caller provided bytes that don't satisfy any HTTP/1.1 framing
    /// rule (e.g. CRLF missing, status line too long, chunked size
    /// not a hex number).
    #[error("HTTP/1.1 protocol error in {context}: {detail}")]
    Protocol {
        /// Where in the codec the error originated.
        context: &'static str,
        /// Free-form description.
        detail: String,
    },
    /// Header block exceeded an internal byte limit.
    #[error("HTTP/1.1 header block too large: {bytes} bytes")]
    HeaderBlockTooLarge {
        /// Bytes consumed before we gave up.
        bytes: usize,
    },
    /// Chunked body advertised a chunk size we can't represent.
    #[error("HTTP/1.1 chunked size overflow")]
    ChunkSizeOverflow,
}

impl Error {
    /// Construct a [`Error::Protocol`] from a context label and detail.
    pub fn protocol(context: &'static str, detail: impl Into<String>) -> Self {
        Self::Protocol {
            context,
            detail: detail.into(),
        }
    }
}

/// Crate-wide result alias.
pub type Result<T> = std::result::Result<T, Error>;
