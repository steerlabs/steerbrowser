//! Hand-built HTTP/1.1 codec.
//!
//! Owns every byte of the request line, header block, chunked
//! transfer-encoding framing, and connection-close detection so it
//! can be paired with the [`steer_tls`](../steer_tls) fingerprint
//! surface without taking a dependency on `hyper`/`h1`/`http`.
//!
//! This crate is a pure encoder/parser pair plus a small connection
//! state machine. It does no I/O. The async wrapper in
//! [`steer_http`](../steer_http) drives sockets.
//!
//! Modules:
//!
//! - [`encode`]: build a Chrome-shaped HTTP/1.1 request as bytes.
//! - [`parse`]: incremental status-line + headers parser.
//! - [`body`]: chunked / content-length / connection-close body
//!   decoders.
//! - [`connection`]: connection-level state machine joining the
//!   parser pieces together.
//! - [`error`]: crate-wide error type.

#![warn(missing_docs)]

pub mod body;
pub mod connection;
pub mod encode;
pub mod error;
pub mod parse;

pub use error::{Error, Result};
