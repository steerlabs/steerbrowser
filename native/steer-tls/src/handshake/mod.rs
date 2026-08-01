//! Handshake messages.
//!
//! `client_hello` builds the byte-exact ClientHello that controls
//! our network fingerprint. `server_messages` parses every TLS 1.3
//! handshake message a server can send back: ServerHello,
//! EncryptedExtensions, Certificate, CertificateVerify, Finished,
//! and NewSessionTicket. Together with the record layer in
//! [`crate::record`] and the key schedule in [`crate::key_schedule`]
//! they form the protocol substrate the state machine drives.

pub mod client_hello;
pub mod server_messages;
