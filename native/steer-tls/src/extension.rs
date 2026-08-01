//! TLS extension data shapes.
//!
//! An extension on the wire is `extension_type` (u16) followed by a
//! u16-prefixed `extension_data` blob (RFC 8446 §4.2). Each typed
//! extension parses its blob into its own body shape, and the
//! body shape is what controls how Chrome-shaped a particular
//! extension is.
//!
//! Every body type is constructable from typed inputs (so callers can
//! say `Alpn::new(&["h2", "http/1.1"])`) and exposes a single
//! `encode_body` method that writes the body bytes — *without* the
//! outer extension type and length prefix. That keeps the
//! ClientHello builder honest: it walks an ordered list of
//! extensions and is the only thing that emits the
//! `extension_type` u16 and the u16 length prefix. Extension order
//! itself is therefore caller-controlled and part of the JA3
//! fingerprint.

use crate::error::Result;
use crate::protocol::{NamedGroup, ProtocolVersion, SignatureScheme};
use crate::wire::Encoder;

/// One concrete extension to emit inside a ClientHello. The
/// `extension_type` is kept as a raw u16 so GREASE values
/// (`ExtensionKind::Grease`) can sit alongside well-known kinds
/// without losing byte fidelity on encode.
#[derive(Debug, Clone)]
pub struct Extension {
    /// Wire-level extension type. Use [`Extension::new`] to
    /// construct from typed kinds; pass raw u16 directly for GREASE.
    pub extension_type: u16,
    /// Body of the extension. Some extensions are empty
    /// ([`ExtensionBody::Empty`]); others have structured bodies.
    pub body: ExtensionBody,
}

impl Extension {
    /// Build from a known typed kind plus its body.
    pub fn new(extension_type: u16, body: ExtensionBody) -> Self {
        Self {
            extension_type,
            body,
        }
    }
}

/// Extension body data. Each variant carries the typed inputs and
/// knows how to write its own body bytes. Adding a new extension
/// reduces to "add a variant + an `encode_body` arm" — no plumbing
/// changes anywhere else.
#[derive(Debug, Clone)]
pub enum ExtensionBody {
    /// Body is exactly zero bytes. Used for `extended_master_secret`,
    /// `session_ticket` (when no ticket is being presented), and
    /// `signed_certificate_timestamp`.
    Empty,

    /// Body is a verbatim byte string. Escape hatch for unusual or
    /// experimental extensions and for re-emitting captured bodies
    /// during fingerprint replay.
    Raw(Vec<u8>),

    /// `server_name` (RFC 6066 §3) as the client emits it: a list
    /// of one ServerName entry of type `host_name`.
    ServerName(ServerName),

    /// `supported_versions` (ClientHello variant): u8-prefixed list
    /// of u16 versions. GREASE values appear as raw u16 wrapped in
    /// `ProtocolVersion::Unknown` so order and exact bytes are
    /// preserved.
    SupportedVersionsClient(Vec<ProtocolVersion>),

    /// `supported_groups` (RFC 8422): u16-prefixed list of u16 groups.
    SupportedGroups(Vec<NamedGroup>),

    /// `signature_algorithms` (RFC 8446 §4.2.3): u16-prefixed list
    /// of u16 schemes.
    SignatureAlgorithms(Vec<SignatureScheme>),

    /// `signature_algorithms_cert` (RFC 8446 §4.2.3): same shape as
    /// `signature_algorithms`, advertised separately so servers can
    /// pick a different scheme for the certificate signature than
    /// for CertificateVerify.
    SignatureAlgorithmsCert(Vec<SignatureScheme>),

    /// `delegated_credentials` (RFC 9345): u16-prefixed list of u16
    /// signature schemes that the client will accept in a delegated
    /// credential. Wire shape matches `signature_algorithms`; Chrome
    /// ships a four-entry list (ECDSA P-256/SHA-256, P-384/SHA-384,
    /// P-521/SHA-512, ECDSA-SHA1) per BoringSSL `kSignSchemes`.
    DelegatedCredentials(Vec<SignatureScheme>),

    /// `trust_anchors` / TLS trust anchor identifiers (0xCA34,
    /// draft-ietf-tls-trust-anchor-ids). Default stable Chrome 141+
    /// advertises support by sending this in the ClientHello carrying
    /// an EMPTY `TrustAnchorIdentifierList`. That list is a
    /// `<0..2^16-1>` vector, so an empty list is a two-byte `00 00`
    /// length prefix — NOT a zero-length extension body. Real Chrome's
    /// on-wire `extension_data` is `00 00`
    /// (reference/chrome-146-macos/wire/tls-ja4.json → `"data":"0000"`).
    /// Emitting zero bytes instead is malformed: servers that implement
    /// the draft (Google, Cloudflare edge, Fastly) reject it with a
    /// fatal `illegal_parameter` alert, which is why enabling this
    /// previously forced a fingerprint-inverting fallback.
    TrustAnchors,

    /// `key_share` (ClientHello variant): u16-prefixed list of
    /// (group, key_exchange) entries.
    KeyShareClient(Vec<KeyShareEntry>),

    /// `psk_key_exchange_modes` (RFC 8446 §4.2.9): u8-prefixed list
    /// of u8 modes. We keep the modes as raw u8 (0 = psk_ke,
    /// 1 = psk_dhe_ke) so GREASE / new modes pass through.
    PskKeyExchangeModes(Vec<u8>),

    /// `application_layer_protocol_negotiation` (RFC 7301): u16-prefixed
    /// list of u8-prefixed protocol identifiers.
    Alpn(Vec<Vec<u8>>),

    /// Chrome's `application_settings` (ALPS): same shape as ALPN.
    ApplicationSettings(Vec<Vec<u8>>),

    /// `compress_certificate` (RFC 8879): u8-prefixed list of u16
    /// algorithms.
    CompressCertificate(Vec<u16>),

    /// `ec_point_formats` (RFC 8422 §5.1.2): u8-prefixed list of u8
    /// formats. Chrome still emits `[0x00]` for backwards compat.
    EcPointFormats(Vec<u8>),

    /// `status_request` (RFC 6066): a one-byte
    /// CertificateStatusType (1 = ocsp) followed by two empty
    /// u16-length lists. Chrome's exact body is `01 00 00 00 00`.
    StatusRequest,

    /// `record_size_limit` (RFC 8449): a single u16 byte limit.
    RecordSizeLimit(u16),

    /// `padding` (RFC 7685): a count of zero bytes. Used by Chrome
    /// to keep ClientHello length aligned away from F5/older
    /// middlebox triggers.
    Padding(usize),

    /// `renegotiation_info` (RFC 5746): u8-prefixed bytes. The
    /// initial handshake emits an empty body (`00`).
    RenegotiationInfo(Vec<u8>),

    /// `cookie` (RFC 8446 §4.2.2): u16-prefixed opaque bytes.
    /// Echoed verbatim by the client in the post-HRR ClientHello.
    Cookie(Vec<u8>),

    /// `encrypted_client_hello` (0xfe0d) GREASE body — the outer
    /// ClientHello tells the server "I support ECH" by carrying a
    /// random-looking config blob. Chrome ships this every handshake
    /// (with or without a real ECHConfigList) so absence is a strong
    /// signal that the client isn't a real Chrome. The wire shape
    /// matches BoringSSL:
    ///   uint8  type;                  // 0x00 = OuterClientHello
    ///   uint16 hpke_kdf_id;           // 0x0001 = HKDF-SHA256
    ///   uint16 hpke_aead_id;          // 0x0001 = AES-128-GCM
    ///   uint8  config_id;             // random byte
    ///   uint16 enc_len; opaque enc[]; // 32-byte X25519 ephemeral
    ///   uint16 payload_len; opaque payload[]; // random ciphertext
    EncryptedClientHelloGrease(EncryptedClientHelloGrease),
}

/// `encrypted_client_hello` outer-ClientHello GREASE body.
///
/// `enc` is a fresh 32-byte X25519 ephemeral public point that
/// BoringSSL generates per handshake; `payload` is a buffer of
/// random AES-128-GCM-shaped ciphertext bytes whose length is the
/// inner ClientHello length plus 16 (the AEAD tag). BoringSSL
/// candidate inner-CH lengths are 128, 160, 192, 224 → ciphertext
/// of 144, 176, 208, 240. We pick one per handshake so the
/// per-connection size variance matches Chrome.
#[derive(Debug, Clone)]
pub struct EncryptedClientHelloGrease {
    /// HPKE KDF identifier. Chrome ships HKDF-SHA256 (0x0001).
    pub hpke_kdf_id: u16,
    /// HPKE AEAD identifier. Chrome ships AES-128-GCM (0x0001).
    pub hpke_aead_id: u16,
    /// Random config_id byte.
    pub config_id: u8,
    /// Encapsulated key — for HPKE/X25519 this is a 32-byte ephemeral
    /// public point.
    pub enc: Vec<u8>,
    /// Random payload bytes simulating the encrypted inner ClientHello.
    pub payload: Vec<u8>,
}

impl EncryptedClientHelloGrease {
    /// Build a fresh BoringSSL-shaped GREASE blob.
    ///
    /// `payload_len_choices` is the menu of candidate ciphertext
    /// lengths (pre-tag). Chrome ships `[128, 160, 192, 224]`.
    /// `seed` is the per-connection PRNG seed so we stay deterministic
    /// under the same handshake (so HRR retries produce the same body).
    pub fn from_seed(seed: u64, payload_len_choices: &[u16]) -> Self {
        use rand::{Rng, RngCore, SeedableRng};
        let mut rng = rand::rngs::StdRng::seed_from_u64(seed);
        let mut enc = vec![0u8; 32];
        rng.fill_bytes(&mut enc);
        let config_id: u8 = rng.gen();
        let choice = if payload_len_choices.is_empty() {
            144u16
        } else {
            let idx = (rng.next_u32() as usize) % payload_len_choices.len();
            payload_len_choices[idx] + 16
        };
        let mut payload = vec![0u8; choice as usize];
        rng.fill_bytes(&mut payload);
        Self {
            hpke_kdf_id: 0x0001,
            hpke_aead_id: 0x0001,
            config_id,
            enc,
            payload,
        }
    }
}

/// A single ServerName entry.
#[derive(Debug, Clone)]
pub struct ServerName {
    /// Name type. `0x00` for `host_name`, the only RFC-defined type.
    pub name_type: u8,
    /// UTF-8 hostname bytes, no trailing NUL.
    pub host_name: Vec<u8>,
}

impl ServerName {
    /// Convenience constructor for the `host_name` form.
    pub fn host_name(name: impl Into<Vec<u8>>) -> Self {
        Self {
            name_type: 0x00,
            host_name: name.into(),
        }
    }
}

/// One entry in `key_share` (ClientHello variant). Each entry is a
/// u16 group label followed by a u16-prefixed `key_exchange` blob.
#[derive(Debug, Clone)]
pub struct KeyShareEntry {
    /// Group identifier — typed for known groups, `Unknown` for GREASE.
    pub group: NamedGroup,
    /// Key exchange material. For X25519 this is 32 bytes; for
    /// secp256r1 it's a 65-byte uncompressed point. GREASE entries
    /// carry a single 0x00 byte by Chrome's convention.
    pub key_exchange: Vec<u8>,
}

impl ExtensionBody {
    /// Emit the body bytes (i.e. everything after the outer u16 length
    /// prefix) into `enc`. This never writes the extension's outer
    /// u16 type or the u16 body-length prefix; the ClientHello
    /// builder owns those frames.
    pub fn encode(&self, enc: &mut Encoder) -> Result<()> {
        match self {
            Self::Empty => Ok(()),
            Self::Raw(bytes) => {
                enc.put_slice(bytes);
                Ok(())
            }
            Self::ServerName(server_name) => encode_server_name(enc, server_name),
            Self::SupportedVersionsClient(versions) => {
                encode_supported_versions_client(enc, versions)
            }
            Self::SupportedGroups(groups) => encode_supported_groups(enc, groups),
            Self::SignatureAlgorithms(schemes)
            | Self::SignatureAlgorithmsCert(schemes)
            | Self::DelegatedCredentials(schemes) => encode_signature_algorithms(enc, schemes),
            Self::TrustAnchors => {
                // Empty TrustAnchorIdentifierList: a u16 length prefix of
                // zero. Byte-identical to real Chrome's `00 00` body.
                enc.put_u16(0);
                Ok(())
            }
            Self::KeyShareClient(entries) => encode_key_share_client(enc, entries),
            Self::PskKeyExchangeModes(modes) => encode_psk_key_exchange_modes(enc, modes),
            Self::Alpn(protocols) | Self::ApplicationSettings(protocols) => {
                encode_protocol_name_list(enc, protocols)
            }
            Self::CompressCertificate(algorithms) => encode_compress_certificate(enc, algorithms),
            Self::EcPointFormats(formats) => encode_ec_point_formats(enc, formats),
            Self::StatusRequest => encode_status_request(enc),
            Self::RecordSizeLimit(limit) => {
                enc.put_u16(*limit);
                Ok(())
            }
            Self::Padding(zero_count) => {
                for _ in 0..*zero_count {
                    enc.put_u8(0);
                }
                Ok(())
            }
            Self::RenegotiationInfo(value) => enc.put_vec_u8(|inner| {
                inner.put_slice(value);
                Ok(())
            }),
            Self::Cookie(bytes) => enc.put_vec_u16(|inner| {
                inner.put_slice(bytes);
                Ok(())
            }),
            Self::EncryptedClientHelloGrease(ech) => encode_ech_grease(enc, ech),
        }
    }
}

fn encode_ech_grease(enc: &mut Encoder, ech: &EncryptedClientHelloGrease) -> Result<()> {
    enc.put_u8(0x00);
    enc.put_u16(ech.hpke_kdf_id);
    enc.put_u16(ech.hpke_aead_id);
    enc.put_u8(ech.config_id);
    enc.put_vec_u16(|enc_buf| {
        enc_buf.put_slice(&ech.enc);
        Ok(())
    })?;
    enc.put_vec_u16(|payload_buf| {
        payload_buf.put_slice(&ech.payload);
        Ok(())
    })?;
    Ok(())
}

fn encode_server_name(enc: &mut Encoder, server_name: &ServerName) -> Result<()> {
    // server_name list — RFC 6066 §3:
    //   ServerName server_name_list<1..2^16-1>;
    //   ServerName: NameType name_type; select (name_type) { case host_name: HostName; }
    //   HostName: opaque<1..2^16-1>;
    enc.put_vec_u16(|list| {
        list.put_u8(server_name.name_type);
        list.put_vec_u16(|name| {
            name.put_slice(&server_name.host_name);
            Ok(())
        })
    })
}

fn encode_supported_versions_client(enc: &mut Encoder, versions: &[ProtocolVersion]) -> Result<()> {
    // supported_versions ClientHello variant — RFC 8446 §4.2.1:
    //   ProtocolVersion versions<2..254>;
    enc.put_vec_u8(|list| {
        for v in versions {
            list.put_u16(v.as_u16());
        }
        Ok(())
    })
}

fn encode_supported_groups(enc: &mut Encoder, groups: &[NamedGroup]) -> Result<()> {
    // supported_groups — RFC 8422 §5.1:
    //   NamedGroup named_group_list<2..2^16-1>;
    enc.put_vec_u16(|list| {
        for g in groups {
            list.put_u16(g.as_u16());
        }
        Ok(())
    })
}

fn encode_signature_algorithms(enc: &mut Encoder, schemes: &[SignatureScheme]) -> Result<()> {
    enc.put_vec_u16(|list| {
        for s in schemes {
            list.put_u16(s.as_u16());
        }
        Ok(())
    })
}

fn encode_key_share_client(enc: &mut Encoder, entries: &[KeyShareEntry]) -> Result<()> {
    // key_share ClientHello variant — RFC 8446 §4.2.8:
    //   KeyShareEntry client_shares<0..2^16-1>;
    //   KeyShareEntry: NamedGroup group; opaque<1..2^16-1> key_exchange;
    enc.put_vec_u16(|list| {
        for entry in entries {
            list.put_u16(entry.group.as_u16());
            list.put_vec_u16(|ke| {
                ke.put_slice(&entry.key_exchange);
                Ok(())
            })?;
        }
        Ok(())
    })
}

fn encode_psk_key_exchange_modes(enc: &mut Encoder, modes: &[u8]) -> Result<()> {
    enc.put_vec_u8(|list| {
        list.put_slice(modes);
        Ok(())
    })
}

fn encode_protocol_name_list(enc: &mut Encoder, protocols: &[Vec<u8>]) -> Result<()> {
    // ALPN/ALPS shape — RFC 7301 §3.1:
    //   ProtocolName protocol_name_list<2..2^16-1>;
    //   ProtocolName: opaque<1..2^8-1>;
    enc.put_vec_u16(|list| {
        for protocol in protocols {
            list.put_vec_u8(|name| {
                name.put_slice(protocol);
                Ok(())
            })?;
        }
        Ok(())
    })
}

fn encode_compress_certificate(enc: &mut Encoder, algorithms: &[u16]) -> Result<()> {
    enc.put_vec_u8(|list| {
        for a in algorithms {
            list.put_u16(*a);
        }
        Ok(())
    })
}

fn encode_ec_point_formats(enc: &mut Encoder, formats: &[u8]) -> Result<()> {
    enc.put_vec_u8(|list| {
        list.put_slice(formats);
        Ok(())
    })
}

fn encode_status_request(enc: &mut Encoder) -> Result<()> {
    // CertificateStatusRequest — RFC 6066 §8:
    //   status_type (1 byte) = ocsp (1)
    //   responder_id_list   (u16 length) — empty
    //   request_extensions  (u16 length) — empty
    enc.put_u8(0x01);
    enc.put_u16(0x0000);
    enc.put_u16(0x0000);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encoded(body: &ExtensionBody) -> Vec<u8> {
        let mut enc = Encoder::new();
        body.encode(&mut enc).expect("encode");
        enc.finish()
    }

    #[test]
    fn empty_body_emits_no_bytes() {
        assert!(encoded(&ExtensionBody::Empty).is_empty());
    }

    #[test]
    fn trust_anchors_emits_empty_list_length_prefix() {
        // Chrome sends trust_anchors (0xCA34) carrying an empty
        // TrustAnchorIdentifierList, which is a u16-length-prefixed
        // vector: an empty list is the two bytes `00 00`, NOT a
        // zero-length body. Matches reference/chrome-146-macos/wire/
        // tls-ja4.json ("data":"0000").
        assert_eq!(encoded(&ExtensionBody::TrustAnchors), vec![0x00, 0x00]);
    }

    #[test]
    fn server_name_matches_rfc_6066_layout() {
        let body = ExtensionBody::ServerName(ServerName::host_name(b"example.com".to_vec()));
        // server_name_list length(2) + name_type(1) + host_name length(2) + host_name(11) = 16 body bytes
        // 2 bytes server_name_list = 0x000E (14 bytes after) — name_type(1) + name length(2) + name(11) = 14
        let bytes = encoded(&body);
        assert_eq!(
            bytes,
            [
                0x00, 0x0E, // server_name_list length = 14
                0x00, // name_type = host_name
                0x00, 0x0B, // host_name length = 11
                b'e', b'x', b'a', b'm', b'p', b'l', b'e', b'.', b'c', b'o', b'm',
            ]
        );
    }

    #[test]
    fn supported_versions_client_emits_u8_prefix() {
        let body = ExtensionBody::SupportedVersionsClient(vec![
            ProtocolVersion::Unknown(0x0A0A),
            ProtocolVersion::Tls13,
            ProtocolVersion::Tls12,
        ]);
        let bytes = encoded(&body);
        assert_eq!(bytes, [0x06, 0x0A, 0x0A, 0x03, 0x04, 0x03, 0x03]);
    }

    #[test]
    fn supported_groups_emits_u16_prefix() {
        let body = ExtensionBody::SupportedGroups(vec![NamedGroup::X25519, NamedGroup::Secp256r1]);
        let bytes = encoded(&body);
        assert_eq!(bytes, [0x00, 0x04, 0x00, 0x1D, 0x00, 0x17]);
    }

    #[test]
    fn signature_algorithms_emits_u16_prefix() {
        let body = ExtensionBody::SignatureAlgorithms(vec![
            SignatureScheme::EcdsaSecp256r1Sha256,
            SignatureScheme::RsaPssRsaeSha256,
        ]);
        let bytes = encoded(&body);
        assert_eq!(bytes, [0x00, 0x04, 0x04, 0x03, 0x08, 0x04]);
    }

    #[test]
    fn key_share_client_layout_is_byte_exact() {
        let body = ExtensionBody::KeyShareClient(vec![KeyShareEntry {
            group: NamedGroup::X25519,
            key_exchange: vec![0xAA; 32],
        }]);
        let bytes = encoded(&body);
        // group(2) + key_exchange length(2) + key_exchange(32) = 36 bytes per entry
        // client_shares length = 36 = 0x0024
        assert_eq!(bytes.len(), 38);
        assert_eq!(&bytes[0..2], &[0x00, 0x24]);
        assert_eq!(&bytes[2..4], &[0x00, 0x1D]);
        assert_eq!(&bytes[4..6], &[0x00, 0x20]);
        assert!(bytes[6..].iter().all(|&b| b == 0xAA));
    }

    #[test]
    fn alpn_emits_protocol_name_list() {
        let body = ExtensionBody::Alpn(vec![b"h2".to_vec(), b"http/1.1".to_vec()]);
        let bytes = encoded(&body);
        // protocol_name_list length(2) + entries
        // entry 1: u8(2) + "h2"   = 3 bytes
        // entry 2: u8(8) + "http/1.1" = 9 bytes
        // total entries = 12 bytes
        assert_eq!(
            bytes,
            [0x00, 0x0C, 0x02, b'h', b'2', 0x08, b'h', b't', b't', b'p', b'/', b'1', b'.', b'1',]
        );
    }

    #[test]
    fn application_settings_uses_same_shape_as_alpn() {
        let body = ExtensionBody::ApplicationSettings(vec![b"h2".to_vec()]);
        let bytes = encoded(&body);
        assert_eq!(bytes, [0x00, 0x03, 0x02, b'h', b'2']);
    }

    #[test]
    fn status_request_emits_chrome_default_body() {
        assert_eq!(
            encoded(&ExtensionBody::StatusRequest),
            [0x01, 0x00, 0x00, 0x00, 0x00]
        );
    }

    #[test]
    fn padding_writes_requested_zero_bytes() {
        assert_eq!(encoded(&ExtensionBody::Padding(5)), [0x00; 5]);
    }

    #[test]
    fn record_size_limit_emits_u16() {
        assert_eq!(
            encoded(&ExtensionBody::RecordSizeLimit(0x4001)),
            [0x40, 0x01]
        );
    }

    #[test]
    fn renegotiation_info_first_handshake_is_empty_u8_vec() {
        assert_eq!(
            encoded(&ExtensionBody::RenegotiationInfo(Vec::new())),
            [0x00]
        );
    }
}
