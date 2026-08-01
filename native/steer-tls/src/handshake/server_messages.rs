//! Parsers for every handshake message a TLS 1.3 server sends after
//! ClientHello: ServerHello (and its HelloRetryRequest variant),
//! EncryptedExtensions, Certificate, CertificateVerify, Finished,
//! and NewSessionTicket.
//!
//! Each parser is the inverse of the byte layout in RFC 8446 §4.
//! The parsers are deliberately lenient about unknown extensions —
//! we keep their raw bytes around (`RawExtension`) so the state
//! machine can decide what to do with them, and so re-emitting a
//! parsed message would be byte-stable if we ever needed it.

use crate::error::Result;
use crate::protocol::{
    CipherSuite, ExtensionType, HandshakeType, NamedGroup, ProtocolVersion, SignatureScheme,
};
use crate::wire::Decoder;

/// Magic ServerHello.random that signals a HelloRetryRequest
/// (RFC 8446 §4.1.4): SHA-256("HelloRetryRequest").
pub const HELLO_RETRY_REQUEST_RANDOM: [u8; 32] = [
    0xCF, 0x21, 0xAD, 0x74, 0xE5, 0x9A, 0x61, 0x11, 0xBE, 0x1D, 0x8C, 0x02, 0x1E, 0x65, 0xB8, 0x91,
    0xC2, 0xA2, 0x11, 0x16, 0x7A, 0xBB, 0x8C, 0x5E, 0x07, 0x9E, 0x09, 0xE2, 0xC8, 0xA8, 0x33, 0x9C,
];

/// One handshake message peeled off the transcript: type byte +
/// u24 length + body. The state machine consumes the byte slice
/// off the record stream, parses the body into a typed message,
/// and feeds the *raw* bytes (including this 4-byte header) into
/// the running transcript hash.
#[derive(Debug, Clone)]
pub struct HandshakeMessage<'a> {
    /// Real handshake type byte.
    pub msg_type: HandshakeType,
    /// Body bytes (everything after the u24 length).
    pub body: &'a [u8],
    /// The full message bytes including the 4-byte header — the
    /// span the transcript hasher needs to ingest.
    pub raw: &'a [u8],
}

impl<'a> HandshakeMessage<'a> {
    /// Read one handshake message off the front of `bytes`. Returns
    /// `Ok(None)` if not enough bytes are buffered yet.
    pub fn read_one(bytes: &'a [u8]) -> Result<Option<Self>> {
        if bytes.len() < 4 {
            return Ok(None);
        }
        let length = ((bytes[1] as usize) << 16) | ((bytes[2] as usize) << 8) | (bytes[3] as usize);
        let total = 4 + length;
        if bytes.len() < total {
            return Ok(None);
        }
        let msg_type = HandshakeType::from_u8(bytes[0]);
        let body = &bytes[4..total];
        let raw = &bytes[..total];
        Ok(Some(Self {
            msg_type,
            body,
            raw,
        }))
    }
}

/// One extension as it appears inside a ServerHello, EncryptedExtensions,
/// or per-cert Certificate entry.
#[derive(Debug, Clone)]
pub struct RawExtension {
    /// Wire-level extension type.
    pub extension_type: u16,
    /// Body bytes after the u16 length prefix.
    pub data: Vec<u8>,
}

impl RawExtension {
    fn parse_list(dec: &mut Decoder<'_>) -> Result<Vec<RawExtension>> {
        let mut list = dec.read_vec_u16()?;
        let mut out = Vec::new();
        while !list.is_empty() {
            let extension_type = list.read_u16()?;
            let data_dec = list.read_vec_u16()?;
            out.push(RawExtension {
                extension_type,
                data: data_dec.peek_remaining().to_vec(),
            });
        }
        Ok(out)
    }

    /// Find the first extension matching `kind`.
    pub fn find(extensions: &[RawExtension], kind: ExtensionType) -> Option<&RawExtension> {
        extensions
            .iter()
            .find(|e| e.extension_type == kind.as_u16())
    }
}

/// Parsed ServerHello. The HelloRetryRequest case shares the same
/// wire shape; callers detect it by checking [`ServerHello::is_hello_retry_request`].
#[derive(Debug, Clone)]
pub struct ServerHello {
    /// `legacy_version` field. Always 0x0303 for TLS 1.3 servers.
    pub legacy_version: ProtocolVersion,
    /// 32-byte random (or the HelloRetryRequest sentinel).
    pub random: [u8; 32],
    /// Echo of ClientHello.legacy_session_id.
    pub legacy_session_id: Vec<u8>,
    /// Selected cipher suite.
    pub cipher_suite: CipherSuite,
    /// Legacy compression method byte. Always 0x00.
    pub legacy_compression_method: u8,
    /// Extensions.
    pub extensions: Vec<RawExtension>,
}

impl ServerHello {
    /// True iff this ServerHello is actually a HelloRetryRequest.
    pub fn is_hello_retry_request(&self) -> bool {
        self.random == HELLO_RETRY_REQUEST_RANDOM
    }

    /// Parse a ServerHello body.
    pub fn parse(body: &[u8]) -> Result<Self> {
        let mut dec = Decoder::new(body);
        let legacy_version = ProtocolVersion::from_u16(dec.read_u16()?);
        let random_bytes = dec.read(32)?;
        let mut random = [0u8; 32];
        random.copy_from_slice(random_bytes);
        let session_id_dec = dec.read_vec_u8()?;
        let legacy_session_id = session_id_dec.peek_remaining().to_vec();
        let cipher_suite = CipherSuite::from_u16(dec.read_u16()?);
        let legacy_compression_method = dec.read_u8()?;
        let extensions = RawExtension::parse_list(&mut dec)?;
        Ok(Self {
            legacy_version,
            random,
            legacy_session_id,
            cipher_suite,
            legacy_compression_method,
            extensions,
        })
    }

    /// Pull the negotiated TLS protocol version out of
    /// `supported_versions`, or fall back to `legacy_version`.
    pub fn negotiated_version(&self) -> ProtocolVersion {
        if let Some(ext) = RawExtension::find(&self.extensions, ExtensionType::SupportedVersions) {
            if ext.data.len() == 2 {
                return ProtocolVersion::from_u16(u16::from_be_bytes([ext.data[0], ext.data[1]]));
            }
        }
        self.legacy_version
    }

    /// Pull the server-selected key share (group, key_exchange).
    pub fn negotiated_key_share(&self) -> Option<(NamedGroup, Vec<u8>)> {
        let ext = RawExtension::find(&self.extensions, ExtensionType::KeyShare)?;
        let mut dec = Decoder::new(&ext.data);
        let group = NamedGroup::from_u16(dec.read_u16().ok()?);
        let body = dec.read_vec_u16().ok()?;
        Some((group, body.peek_remaining().to_vec()))
    }
}

/// Parsed EncryptedExtensions message — list of extensions the
/// server is sending in encrypted form (RFC 8446 §4.3.1).
#[derive(Debug, Clone)]
pub struct EncryptedExtensions {
    /// Encrypted extensions list.
    pub extensions: Vec<RawExtension>,
}

impl EncryptedExtensions {
    /// Parse an EncryptedExtensions body.
    pub fn parse(body: &[u8]) -> Result<Self> {
        let mut dec = Decoder::new(body);
        let extensions = RawExtension::parse_list(&mut dec)?;
        Ok(Self { extensions })
    }
}

/// Parsed Certificate message (TLS 1.3 form, RFC 8446 §4.4.2).
#[derive(Debug, Clone)]
pub struct Certificate {
    /// Optional context echo. Always empty for server certs.
    pub certificate_request_context: Vec<u8>,
    /// Certificate chain. Index 0 is the leaf.
    pub certificate_list: Vec<CertEntry>,
}

/// One entry in a TLS 1.3 Certificate chain.
#[derive(Debug, Clone)]
pub struct CertEntry {
    /// DER-encoded certificate bytes.
    pub cert_data: Vec<u8>,
    /// Per-entry extensions.
    pub extensions: Vec<RawExtension>,
}

impl Certificate {
    /// Parse a TLS 1.3 Certificate body
    /// (`opaque certificate_request_context<0..2^8-1>` followed by
    /// `CertificateEntry certificate_list<0..2^24-1>`).
    pub fn parse(body: &[u8]) -> Result<Self> {
        let mut dec = Decoder::new(body);
        let context_dec = dec.read_vec_u8()?;
        let certificate_request_context = context_dec.peek_remaining().to_vec();
        let mut list_dec = dec.read_vec_u24()?;
        let mut certificate_list = Vec::new();
        while !list_dec.is_empty() {
            let cert_data_dec = list_dec.read_vec_u24()?;
            let cert_data = cert_data_dec.peek_remaining().to_vec();
            let extensions = RawExtension::parse_list(&mut list_dec)?;
            certificate_list.push(CertEntry {
                cert_data,
                extensions,
            });
        }
        Ok(Self {
            certificate_request_context,
            certificate_list,
        })
    }

    /// Parse a TLS 1.2 Certificate body (RFC 5246 §7.4.2).
    ///
    /// Differs from [`Self::parse`] in two ways:
    /// 1. No leading `certificate_request_context` byte string.
    /// 2. No per-cert extensions; each list entry is just the DER bytes.
    pub fn parse_tls12(body: &[u8]) -> Result<Self> {
        let mut dec = Decoder::new(body);
        let mut list_dec = dec.read_vec_u24()?;
        let mut certificate_list = Vec::new();
        while !list_dec.is_empty() {
            let cert_data_dec = list_dec.read_vec_u24()?;
            let cert_data = cert_data_dec.peek_remaining().to_vec();
            certificate_list.push(CertEntry {
                cert_data,
                extensions: Vec::new(),
            });
        }
        Ok(Self {
            certificate_request_context: Vec::new(),
            certificate_list,
        })
    }
}

/// Parsed CompressedCertificate handshake message (RFC 8879).
///
/// Layout:
/// ```text
/// CertificateCompressionAlgorithm algorithm;        // u16
/// uint24 uncompressed_length;
/// opaque compressed_certificate_message<1..2^24-1>; // u24-prefixed
/// ```
#[derive(Debug, Clone)]
pub struct CompressedCertificate {
    /// Compression algorithm. `0x0002` = brotli (Chrome default).
    pub algorithm: u16,
    /// Length of the inflated Certificate body (without the 4-byte
    /// handshake header).
    pub uncompressed_length: u32,
    /// Raw compressed bytes.
    pub compressed: Vec<u8>,
}

impl CompressedCertificate {
    /// Parse a CompressedCertificate body.
    pub fn parse(body: &[u8]) -> Result<Self> {
        let mut dec = Decoder::new(body);
        let algorithm = dec.read_u16()?;
        let uncompressed_length = dec.read_u24()?;
        let compressed_dec = dec.read_vec_u24()?;
        let compressed = compressed_dec.peek_remaining().to_vec();
        Ok(Self {
            algorithm,
            uncompressed_length,
            compressed,
        })
    }

    /// Decompress and synthesize the original `Certificate`
    /// handshake message — type byte (11) + u24 length + body.
    /// Per RFC 8879 §5, the *synthesized* message is what the
    /// transcript hash absorbs (not the CompressedCertificate
    /// itself).
    pub fn into_synthetic_certificate_message(&self) -> Result<Vec<u8>> {
        if self.algorithm != 0x0002 {
            return Err(crate::error::Error::protocol(
                "CompressedCertificate",
                format!(
                    "unsupported compression algorithm 0x{:04x}; only brotli (0x0002) is supported",
                    self.algorithm
                ),
            ));
        }
        let mut decompressed = Vec::with_capacity(self.uncompressed_length as usize);
        let mut input = std::io::Cursor::new(&self.compressed);
        brotli::BrotliDecompress(&mut input, &mut decompressed).map_err(|err| {
            crate::error::Error::protocol(
                "CompressedCertificate",
                format!("brotli decompression failed: {err}"),
            )
        })?;
        if decompressed.len() != self.uncompressed_length as usize {
            return Err(crate::error::Error::protocol(
                "CompressedCertificate",
                format!(
                    "decompressed length {} != advertised {}",
                    decompressed.len(),
                    self.uncompressed_length
                ),
            ));
        }

        let mut synth = Vec::with_capacity(4 + decompressed.len());
        synth.push(HandshakeType::Certificate.as_u8());
        let len = decompressed.len() as u32;
        synth.push(((len >> 16) & 0xFF) as u8);
        synth.push(((len >> 8) & 0xFF) as u8);
        synth.push((len & 0xFF) as u8);
        synth.extend_from_slice(&decompressed);
        Ok(synth)
    }
}

#[cfg(test)]
mod compressed_certificate_tests {
    use super::*;

    #[test]
    fn round_trip_via_brotli_round_trip() {
        // Build a fake Certificate body, compress it, parse a
        // CompressedCertificate from the compressed bytes, and
        // verify the synthesized Certificate matches the input.
        let original_body: Vec<u8> = (0..512u32).map(|i| i as u8).collect();

        let mut compressed = Vec::new();
        let params = brotli::enc::BrotliEncoderParams::default();
        brotli::BrotliCompress(
            &mut std::io::Cursor::new(&original_body),
            &mut compressed,
            &params,
        )
        .expect("brotli compress");

        let mut wire = Vec::new();
        wire.extend_from_slice(&[0x00, 0x02]);
        let len = original_body.len() as u32;
        wire.push(((len >> 16) & 0xFF) as u8);
        wire.push(((len >> 8) & 0xFF) as u8);
        wire.push((len & 0xFF) as u8);
        let comp_len = compressed.len() as u32;
        wire.push(((comp_len >> 16) & 0xFF) as u8);
        wire.push(((comp_len >> 8) & 0xFF) as u8);
        wire.push((comp_len & 0xFF) as u8);
        wire.extend_from_slice(&compressed);

        let parsed = CompressedCertificate::parse(&wire).expect("parse");
        assert_eq!(parsed.algorithm, 0x0002);
        assert_eq!(parsed.uncompressed_length as usize, original_body.len());

        let synth = parsed
            .into_synthetic_certificate_message()
            .expect("decompress");
        assert_eq!(synth[0], 0x0b);
        let recovered_len =
            ((synth[1] as usize) << 16) | ((synth[2] as usize) << 8) | (synth[3] as usize);
        assert_eq!(recovered_len, original_body.len());
        assert_eq!(&synth[4..], &original_body[..]);
    }
}

/// Parsed CertificateVerify message (RFC 8446 §4.4.3).
#[derive(Debug, Clone)]
pub struct CertificateVerify {
    /// Signature algorithm the server used.
    pub algorithm: SignatureScheme,
    /// Signature bytes.
    pub signature: Vec<u8>,
}

impl CertificateVerify {
    /// Parse a CertificateVerify body.
    pub fn parse(body: &[u8]) -> Result<Self> {
        let mut dec = Decoder::new(body);
        let algorithm = SignatureScheme::from_u16(dec.read_u16()?);
        let signature_dec = dec.read_vec_u16()?;
        Ok(Self {
            algorithm,
            signature: signature_dec.peek_remaining().to_vec(),
        })
    }
}

/// Parsed Finished message body — just the verify_data.
#[derive(Debug, Clone)]
pub struct Finished {
    /// HMAC-Hash output keyed by the per-direction Finished key.
    pub verify_data: Vec<u8>,
}

impl Finished {
    /// Parse a Finished body. Length is implied by the cipher
    /// suite's hash output; we trust the outer u24 length.
    pub fn parse(body: &[u8]) -> Self {
        Self {
            verify_data: body.to_vec(),
        }
    }
}

/// Parsed NewSessionTicket (RFC 8446 §4.6.1). We don't yet do PSK
/// resumption, so the parser exists only so the state machine can
/// drain post-handshake tickets without aborting.
#[derive(Debug, Clone)]
pub struct NewSessionTicket {
    /// Lifetime in seconds (advisory).
    pub ticket_lifetime: u32,
    /// Age add for ticket-age obfuscation.
    pub ticket_age_add: u32,
    /// Server-issued opaque nonce.
    pub ticket_nonce: Vec<u8>,
    /// Opaque ticket bytes.
    pub ticket: Vec<u8>,
    /// Ticket extensions.
    pub extensions: Vec<RawExtension>,
}

impl NewSessionTicket {
    /// Parse a NewSessionTicket body.
    pub fn parse(body: &[u8]) -> Result<Self> {
        let mut dec = Decoder::new(body);
        let ticket_lifetime = dec.read_u32()?;
        let ticket_age_add = dec.read_u32()?;
        let nonce_dec = dec.read_vec_u8()?;
        let ticket_nonce = nonce_dec.peek_remaining().to_vec();
        let ticket_dec = dec.read_vec_u16()?;
        let ticket = ticket_dec.peek_remaining().to_vec();
        let extensions = RawExtension::parse_list(&mut dec)?;
        Ok(Self {
            ticket_lifetime,
            ticket_age_add,
            ticket_nonce,
            ticket,
            extensions,
        })
    }
}

/// Build the data the server signed in CertificateVerify (RFC 8446
/// §4.4.3): 64 bytes of 0x20, the context label, a single 0x00, and
/// the transcript hash up through the Certificate message. Context
/// label for a server is `"TLS 1.3, server CertificateVerify"`.
pub fn certificate_verify_signed_data(transcript_hash: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(64 + 33 + 1 + transcript_hash.len());
    out.extend_from_slice(&[0x20; 64]);
    out.extend_from_slice(b"TLS 1.3, server CertificateVerify");
    out.push(0x00);
    out.extend_from_slice(transcript_hash);
    out
}

/// Compute the verify_data for the Finished message: HMAC-Hash over
/// the running transcript hash, keyed by the per-direction Finished
/// key.
pub fn compute_finished_verify_data(
    hash: crate::crypto::HashAlgorithm,
    finished_key: &[u8],
    transcript_hash: &[u8],
) -> Vec<u8> {
    hash.hmac(finished_key, transcript_hash)
}

/// Encode a TLS 1.3 (Client) EncryptedExtensions handshake message
/// from a flat extensions list. Used to satisfy draft-vvv-tls-alps
/// section 4.1: when a server negotiates ALPS the client MUST send
/// this back, encrypted under the handshake traffic keys, **before**
/// its own Finished. Failing to do so causes Google GFE to abort the
/// handshake with `unexpected_message` (alert 10).
///
/// Wire shape:
///   uint8  msg_type = 8 (EncryptedExtensions)
///   uint24 length
///   uint16 extensions_length
///     repeated:
///       uint16 extension_type
///       uint16 extension_data_length
///       opaque `extension_data[extension_data_length]`
pub fn encode_client_encrypted_extensions(extensions: &[(u16, Vec<u8>)]) -> Vec<u8> {
    let mut inner = Vec::new();
    for (kind, data) in extensions {
        inner.extend_from_slice(&kind.to_be_bytes());
        inner.extend_from_slice(&(data.len() as u16).to_be_bytes());
        inner.extend_from_slice(data);
    }
    let mut body = Vec::with_capacity(2 + inner.len());
    body.extend_from_slice(&(inner.len() as u16).to_be_bytes());
    body.extend_from_slice(&inner);

    let mut out = Vec::with_capacity(4 + body.len());
    out.push(HandshakeType::EncryptedExtensions.as_u8());
    let len = body.len();
    out.push(((len >> 16) & 0xFF) as u8);
    out.push(((len >> 8) & 0xFF) as u8);
    out.push((len & 0xFF) as u8);
    out.extend_from_slice(&body);
    out
}

/// Encode a Finished handshake message (4-byte header + body)
/// from the verify_data the caller computed.
pub fn encode_finished_message(verify_data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + verify_data.len());
    out.push(HandshakeType::Finished.as_u8());
    let len = verify_data.len();
    out.push(((len >> 16) & 0xFF) as u8);
    out.push(((len >> 8) & 0xFF) as u8);
    out.push((len & 0xFF) as u8);
    out.extend_from_slice(verify_data);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::HashAlgorithm;
    use crate::wire::Encoder;

    fn server_hello_bytes_for_test() -> Vec<u8> {
        let mut enc = Encoder::new();
        enc.put_u16(ProtocolVersion::Tls12.as_u16());
        enc.put_slice(&[0x55; 32]);
        enc.put_vec_u8(|s| {
            s.put_slice(&[0xAB; 32]);
            Ok(())
        })
        .unwrap();
        enc.put_u16(CipherSuite::TlsAes128GcmSha256.as_u16());
        enc.put_u8(0x00);
        enc.put_vec_u16(|exts| {
            // supported_versions = 0x0304
            exts.put_u16(ExtensionType::SupportedVersions.as_u16());
            exts.put_vec_u16(|body| {
                body.put_u16(ProtocolVersion::Tls13.as_u16());
                Ok(())
            })?;
            // key_share = X25519, 32-byte key
            exts.put_u16(ExtensionType::KeyShare.as_u16());
            exts.put_vec_u16(|body| {
                body.put_u16(NamedGroup::X25519.as_u16());
                body.put_vec_u16(|ks| {
                    ks.put_slice(&[0x77; 32]);
                    Ok(())
                })
            })?;
            Ok(())
        })
        .unwrap();
        enc.finish()
    }

    #[test]
    fn server_hello_round_trips_minimal_layout() {
        let bytes = server_hello_bytes_for_test();
        let sh = ServerHello::parse(&bytes).unwrap();
        assert_eq!(sh.cipher_suite, CipherSuite::TlsAes128GcmSha256);
        assert_eq!(sh.legacy_compression_method, 0x00);
        assert_eq!(sh.legacy_session_id.len(), 32);
        assert!(!sh.is_hello_retry_request());
        assert_eq!(sh.negotiated_version(), ProtocolVersion::Tls13);
        let (group, key) = sh.negotiated_key_share().unwrap();
        assert_eq!(group, NamedGroup::X25519);
        assert_eq!(key.len(), 32);
        assert!(key.iter().all(|&b| b == 0x77));
    }

    #[test]
    fn server_hello_detects_hello_retry_request() {
        let mut enc = Encoder::new();
        enc.put_u16(ProtocolVersion::Tls12.as_u16());
        enc.put_slice(&HELLO_RETRY_REQUEST_RANDOM);
        enc.put_vec_u8(|_| Ok(())).unwrap();
        enc.put_u16(CipherSuite::TlsAes128GcmSha256.as_u16());
        enc.put_u8(0x00);
        enc.put_vec_u16(|_| Ok(())).unwrap();
        let sh = ServerHello::parse(&enc.finish()).unwrap();
        assert!(sh.is_hello_retry_request());
    }

    #[test]
    fn handshake_message_reads_one_message_with_header() {
        // Synthetic: type=20 (Finished), len=4, body=[1,2,3,4]
        let bytes = [0x14, 0x00, 0x00, 0x04, 0x01, 0x02, 0x03, 0x04];
        let msg = HandshakeMessage::read_one(&bytes).unwrap().unwrap();
        assert_eq!(msg.msg_type, HandshakeType::Finished);
        assert_eq!(msg.body, &[1, 2, 3, 4]);
        assert_eq!(msg.raw, bytes);
    }

    #[test]
    fn handshake_message_returns_none_for_short_buffer() {
        let bytes = [0x14, 0x00, 0x00, 0x04, 0x01]; // body shorter than length
        assert!(HandshakeMessage::read_one(&bytes).unwrap().is_none());
    }

    #[test]
    fn certificate_chain_parses_two_entries() {
        let mut enc = Encoder::new();
        enc.put_vec_u8(|_| Ok(())).unwrap(); // empty context
        enc.put_vec_u24(|list| {
            for cert_id in 0..2u8 {
                list.put_vec_u24(|cert| {
                    cert.put_slice(&[cert_id; 16]);
                    Ok(())
                })?;
                list.put_vec_u16(|_| Ok(()))?; // no per-cert extensions
            }
            Ok(())
        })
        .unwrap();
        let cert = Certificate::parse(&enc.finish()).unwrap();
        assert_eq!(cert.certificate_list.len(), 2);
        assert_eq!(cert.certificate_list[0].cert_data, vec![0; 16]);
        assert_eq!(cert.certificate_list[1].cert_data, vec![1; 16]);
    }

    #[test]
    fn certificate_verify_round_trips() {
        let mut enc = Encoder::new();
        enc.put_u16(SignatureScheme::EcdsaSecp256r1Sha256.as_u16());
        enc.put_vec_u16(|sig| {
            sig.put_slice(&[0xCC; 64]);
            Ok(())
        })
        .unwrap();
        let cv = CertificateVerify::parse(&enc.finish()).unwrap();
        assert_eq!(cv.algorithm, SignatureScheme::EcdsaSecp256r1Sha256);
        assert_eq!(cv.signature.len(), 64);
    }

    #[test]
    fn certificate_verify_signed_data_has_rfc_layout() {
        let transcript = vec![0xAA; 32];
        let signed = certificate_verify_signed_data(&transcript);
        assert_eq!(signed[..64], [0x20; 64]);
        assert_eq!(
            &signed[64..64 + b"TLS 1.3, server CertificateVerify".len()],
            b"TLS 1.3, server CertificateVerify"
        );
        assert_eq!(signed[64 + 33], 0x00);
        assert_eq!(&signed[64 + 33 + 1..], &transcript[..]);
    }

    #[test]
    fn finished_round_trips_through_helper() {
        let key = vec![0x11; 32];
        let transcript = vec![0x22; 32];
        let verify = compute_finished_verify_data(HashAlgorithm::Sha256, &key, &transcript);
        let bytes = encode_finished_message(&verify);
        // Bytes: type(0x14), len_u24(=32), body
        assert_eq!(bytes[0], HandshakeType::Finished.as_u8());
        assert_eq!(&bytes[1..4], &[0x00, 0x00, 0x20]);
        assert_eq!(&bytes[4..], &verify[..]);
        let parsed = Finished::parse(&bytes[4..]);
        assert_eq!(parsed.verify_data, verify);
    }

    #[test]
    fn new_session_ticket_parses_minimal_body() {
        let mut enc = Encoder::new();
        enc.put_u32(86400);
        enc.put_u32(0xDEAD_BEEF);
        enc.put_vec_u8(|n| {
            n.put_slice(&[0x01, 0x02]);
            Ok(())
        })
        .unwrap();
        enc.put_vec_u16(|t| {
            t.put_slice(&[0xFE; 16]);
            Ok(())
        })
        .unwrap();
        enc.put_vec_u16(|_| Ok(())).unwrap();
        let nst = NewSessionTicket::parse(&enc.finish()).unwrap();
        assert_eq!(nst.ticket_lifetime, 86400);
        assert_eq!(nst.ticket_age_add, 0xDEAD_BEEF);
        assert_eq!(nst.ticket_nonce, vec![0x01, 0x02]);
        assert_eq!(nst.ticket.len(), 16);
        assert!(nst.extensions.is_empty());
    }
}
