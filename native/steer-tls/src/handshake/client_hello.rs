//! ClientHello — the most fingerprint-sensitive structure in the
//! whole network stack.
//!
//! On the wire (RFC 8446 §4.1.2 + RFC 5246 §7.4.1.2):
//!
//! ```text
//!   uint16 ProtocolVersion;            // legacy_version, always 0x0303 in TLS 1.3
//!   opaque Random[32];                 // 32 random bytes, no GMT prefix in TLS 1.3
//!   opaque<0..32> legacy_session_id;
//!   CipherSuite cipher_suites<2..2^16-2>;
//!   opaque<1..2^8-1> legacy_compression_methods; // [0x00] in modern TLS
//!   Extension extensions<8..2^16-1>;
//! ```
//!
//! The wrap is then a single Handshake record:
//!
//! ```text
//!   HandshakeType msg_type = client_hello (1);
//!   uint24 length;
//!   opaque body[length];
//! ```
//!
//! There are five fingerprint-shaping decisions encoded here:
//!
//! 1. **Cipher list order.** Chrome emits ciphers in a stable order
//!    with one GREASE entry first.
//! 2. **Extension list order.** JA3 hashes the extension *types* in
//!    the order they appear, so any reorder changes our fingerprint.
//! 3. **GREASE injection.** GREASE values appear in cipher list,
//!    extensions, supported_groups, key_share, signature_algorithms,
//!    supported_versions, ALPS, and psk_key_exchange_modes.
//! 4. **Padding extension.** Chrome appends a `padding` extension
//!    sized to bring the ClientHello record to ~512 bytes (or the
//!    next multiple of 256 when the body is already over 512). Older
//!    F5 BIG-IP appliances corrupt mid-range record sizes, and the
//!    padding side-steps the bug — same reason Chrome added it.
//! 5. **Session ID.** Chrome populates `legacy_session_id` with 32
//!    random bytes even on a fresh handshake (legacy TLS 1.2 trick
//!    used as a TLS 1.3 sentinel for `compatibility_mode`).
//!
//! This module owns all five.

use crate::error::Result;
use crate::extension::Extension;
use crate::protocol::{CipherSuite, HandshakeType, ProtocolVersion};
use crate::wire::Encoder;

/// The TLS 1.2 legacy compression methods slot. RFC 8446 mandates
/// `[null]` (= `[0x00]`); Chrome and every modern client emit
/// exactly this single byte.
pub const LEGACY_COMPRESSION_METHODS: &[u8] = &[0x00];

/// Built ClientHello, owned at the protocol level.
///
/// Construction is deliberately verbose: callers fill in every slot
/// explicitly so the byte-exactness of the encoded form is obvious
/// when reading the call site. There is no "convenience" constructor
/// that picks defaults silently — the [`crate::profile`] module
/// provides high-level presets that build a `ClientHello` for a
/// given browser profile.
#[derive(Debug, Clone)]
pub struct ClientHello {
    /// `legacy_version` field. RFC 8446 mandates 0x0303 (TLS 1.2).
    /// The actual negotiated version travels in the
    /// `supported_versions` extension.
    pub legacy_version: ProtocolVersion,
    /// 32 random bytes. TLS 1.3 dropped the GMT prefix; we emit a
    /// flat 32-byte buffer.
    pub random: [u8; 32],
    /// `legacy_session_id`. RFC 8446 §4.1.2 says it must be 32
    /// random bytes when the client wants TLS 1.3 compatibility
    /// mode (which is what every browser does today). Empty on
    /// profiles that disable compatibility mode.
    pub legacy_session_id: Vec<u8>,
    /// Cipher list in the order they should appear on the wire.
    /// Callers append GREASE entries by inserting
    /// `CipherSuite::Unknown(0x?A?A)` in the desired position.
    pub cipher_suites: Vec<CipherSuite>,
    /// Extension list in the order they should appear on the wire.
    pub extensions: Vec<Extension>,
}

impl ClientHello {
    /// Encode the ClientHello as a `Handshake` message body — i.e.
    /// the byte sequence that goes inside a `Handshake` record after
    /// `msg_type (u8) || length (u24)`. Use [`Self::encode_handshake_message`]
    /// if you want the framed message including those four bytes.
    pub fn encode_body(&self, enc: &mut Encoder) -> Result<()> {
        enc.put_u16(self.legacy_version.as_u16());
        enc.put_slice(&self.random);

        enc.put_vec_u8(|session| {
            session.put_slice(&self.legacy_session_id);
            Ok(())
        })?;

        enc.put_vec_u16(|ciphers| {
            for cipher in &self.cipher_suites {
                ciphers.put_u16(cipher.as_u16());
            }
            Ok(())
        })?;

        enc.put_vec_u8(|comp| {
            comp.put_slice(LEGACY_COMPRESSION_METHODS);
            Ok(())
        })?;

        enc.put_vec_u16(|exts| {
            for extension in &self.extensions {
                exts.put_u16(extension.extension_type);
                exts.put_vec_u16(|body| extension.body.encode(body))?;
            }
            Ok(())
        })?;

        Ok(())
    }

    /// Insert (or replace) the `cookie` extension on this
    /// ClientHello. Used by the post-HRR retry path where the
    /// server hands us an opaque cookie blob we must echo verbatim
    /// (RFC 8446 §4.2.2).
    pub fn set_cookie(&mut self, cookie_bytes: Vec<u8>) {
        let cookie_type = crate::protocol::ExtensionType::Cookie.as_u16();
        let new_extension = Extension::new(
            cookie_type,
            crate::extension::ExtensionBody::Cookie(cookie_bytes),
        );
        if let Some(pos) = self
            .extensions
            .iter()
            .position(|e| e.extension_type == cookie_type)
        {
            self.extensions[pos] = new_extension;
        } else {
            // Insert before any padding extension if present, so
            // padding stays last for length-alignment purposes.
            let padding_pos = self
                .extensions
                .iter()
                .position(|e| matches!(e.body, crate::extension::ExtensionBody::Padding(_)));
            match padding_pos {
                Some(idx) => self.extensions.insert(idx, new_extension),
                None => self.extensions.push(new_extension),
            }
        }
    }

    /// Encode the ClientHello as a fully framed `Handshake` message:
    /// `client_hello (1) || u24 length || body`. This is the byte
    /// sequence that goes into a TLS record's plaintext payload.
    pub fn encode_handshake_message(&self) -> Result<Vec<u8>> {
        let mut body_enc = Encoder::with_capacity(512);
        self.encode_body(&mut body_enc)?;
        let body = body_enc.finish();

        let mut enc = Encoder::with_capacity(body.len() + 4);
        enc.put_u8(HandshakeType::ClientHello.as_u8());
        enc.put_u24(body.len() as u32);
        enc.put_slice(&body);
        Ok(enc.finish())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extension::ExtensionBody;
    use crate::protocol::ExtensionType;

    fn minimal_hello() -> ClientHello {
        ClientHello {
            legacy_version: ProtocolVersion::Tls12,
            random: [0x42; 32],
            legacy_session_id: vec![0xAB; 32],
            cipher_suites: vec![CipherSuite::TlsAes128GcmSha256],
            extensions: vec![Extension::new(
                ExtensionType::ServerName.as_u16(),
                ExtensionBody::Empty,
            )],
        }
    }

    #[test]
    fn body_layout_is_correct_byte_for_byte() {
        let hello = minimal_hello();
        let mut enc = Encoder::new();
        hello.encode_body(&mut enc).unwrap();
        let bytes = enc.finish();

        // Walk the encoded body byte by byte:
        // legacy_version (2) = 03 03
        assert_eq!(&bytes[0..2], &[0x03, 0x03]);
        // random (32) = 0x42 * 32
        assert!(bytes[2..34].iter().all(|&b| b == 0x42));
        // legacy_session_id length(1) = 32
        assert_eq!(bytes[34], 0x20);
        // legacy_session_id bytes (32) = 0xAB * 32
        assert!(bytes[35..67].iter().all(|&b| b == 0xAB));
        // cipher_suites length(2) = 2 (one entry of 2 bytes)
        assert_eq!(&bytes[67..69], &[0x00, 0x02]);
        // cipher entry = TLS_AES_128_GCM_SHA256 (0x1301)
        assert_eq!(&bytes[69..71], &[0x13, 0x01]);
        // legacy_compression_methods length(1) + bytes = [0x01, 0x00]
        assert_eq!(&bytes[71..73], &[0x01, 0x00]);
        // extensions length(2) = 4 (server_name extension type(2) + body length(2) + body(0))
        assert_eq!(&bytes[73..75], &[0x00, 0x04]);
        // extension type(2) = 0x0000 (server_name)
        assert_eq!(&bytes[75..77], &[0x00, 0x00]);
        // extension body length(2) = 0
        assert_eq!(&bytes[77..79], &[0x00, 0x00]);

        assert_eq!(bytes.len(), 79);
    }

    #[test]
    fn handshake_framing_includes_msg_type_and_length() {
        let hello = minimal_hello();
        let bytes = hello.encode_handshake_message().unwrap();
        // msg_type (1) = client_hello (1)
        assert_eq!(bytes[0], 0x01);
        // u24 length = body length (79 from previous test) = 0x00 0x00 0x4F
        assert_eq!(&bytes[1..4], &[0x00, 0x00, 0x4F]);
        assert_eq!(bytes.len(), 4 + 79);
    }

    #[test]
    fn extension_order_is_preserved() {
        let mut hello = minimal_hello();
        hello.extensions = vec![
            Extension::new(
                ExtensionType::SupportedVersions.as_u16(),
                ExtensionBody::Empty,
            ),
            Extension::new(ExtensionType::KeyShare.as_u16(), ExtensionBody::Empty),
            Extension::new(ExtensionType::Alpn.as_u16(), ExtensionBody::Empty),
        ];
        let mut enc = Encoder::new();
        hello.encode_body(&mut enc).unwrap();
        let bytes = enc.finish();

        let exts_offset = 2 + 32 + 1 + 32 + 2 + 2 + 2; // up to "extensions length"
                                                       // extensions list length = 3 extensions × (type 2 + length 2 + body 0) = 12 bytes
        assert_eq!(&bytes[exts_offset..exts_offset + 2], &[0x00, 0x0C]);
        let mut cursor = exts_offset + 2;
        // First extension: supported_versions = 0x002B
        assert_eq!(&bytes[cursor..cursor + 2], &[0x00, 0x2B]);
        cursor += 4; // type + body length
                     // Second: key_share = 0x0033
        assert_eq!(&bytes[cursor..cursor + 2], &[0x00, 0x33]);
        cursor += 4;
        // Third: alpn = 0x0010
        assert_eq!(&bytes[cursor..cursor + 2], &[0x00, 0x10]);
    }

    #[test]
    fn cipher_list_preserves_order_including_grease() {
        let mut hello = minimal_hello();
        hello.cipher_suites = vec![
            CipherSuite::Unknown(0x3A3A), // GREASE first
            CipherSuite::TlsAes128GcmSha256,
            CipherSuite::TlsChacha20Poly1305Sha256,
        ];
        let mut enc = Encoder::new();
        hello.encode_body(&mut enc).unwrap();
        let bytes = enc.finish();
        let cipher_list_offset = 2 + 32 + 1 + 32; // legacy_version + random + session_id length + session_id
                                                  // length = 6 (3 entries × 2 bytes)
        assert_eq!(
            &bytes[cipher_list_offset..cipher_list_offset + 2],
            &[0x00, 0x06]
        );
        // First entry = GREASE (0x3A3A)
        assert_eq!(
            &bytes[cipher_list_offset + 2..cipher_list_offset + 4],
            &[0x3A, 0x3A]
        );
        assert_eq!(
            &bytes[cipher_list_offset + 4..cipher_list_offset + 6],
            &[0x13, 0x01]
        );
        assert_eq!(
            &bytes[cipher_list_offset + 6..cipher_list_offset + 8],
            &[0x13, 0x03]
        );
    }
}
