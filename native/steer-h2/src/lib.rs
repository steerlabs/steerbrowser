//! Hand-built HTTP/2 layer for SteerBrowser.
//!
//! Sits on top of `steer-tls`'s record layer. Owns:
//!
//!   * the 24-byte connection preface (`PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n`),
//!   * the SETTINGS frame contents (HEADER_TABLE_SIZE,
//!     ENABLE_PUSH = 0, INITIAL_WINDOW_SIZE, MAX_HEADER_LIST_SIZE),
//!   * the post-SETTINGS WINDOW_UPDATE that Chrome immediately
//!     emits to grow the connection-level flow control window,
//!   * the HEADERS frame pseudo-header order (`:method`,
//!     `:authority`, `:scheme`, `:path` for Chrome) that JA4 / H2
//!     fingerprinters key off of,
//!   * HPACK integer encoding, Huffman string encoding, and the
//!     static/dynamic header-table interplay (RFC 7541),
//!   * stream lifecycle, connection-level + stream-level flow
//!     control, GOAWAY handling, PING/PONG.
//!
//! No external HTTP/2 / HPACK crate is used. Every frame byte is
//! emitted by code in this crate, and therefore every shape that
//! shows up in an h2 fingerprint is owned end-to-end.
//!
//! ## Module layout
//!
//! - [`frame`]: HTTP/2 frame parser and encoder.
//! - [`hpack`]: integer encoding, Huffman encoding, static table,
//!   dynamic table, header-list encode/decode.
//! - [`settings`]: Chrome-shaped SETTINGS preset and WINDOW_UPDATE
//!   sequencing.
//! - [`connection`]: HTTP/2 connection state machine.

#![forbid(unsafe_code)]
#![deny(rust_2018_idioms)]
#![warn(missing_docs)]

pub mod connection;
pub mod error;
pub mod frame;
pub mod hpack;
pub mod settings;

pub use error::{Error, Result};

/// HTTP/2 connection preface. Sent unencrypted-on-the-wire (well,
/// inside a TLS application-data record) as the very first bytes a
/// client emits after the handshake.
pub const CONNECTION_PREFACE: &[u8] = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";
