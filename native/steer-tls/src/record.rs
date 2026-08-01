//! TLS 1.3 record layer (RFC 8446 §5).
//!
//! Every TLS message — handshake messages, application data, alerts —
//! travels in a TLSPlaintext record:
//!
//! ```text
//!   struct {
//!     ContentType opaque_type;
//!     ProtocolVersion legacy_record_version = 0x0303;  // TLS 1.2
//!     uint16 length;
//!     opaque fragment[length];
//!   } TLSPlaintext;
//! ```
//!
//! Once the handshake derives traffic keys, every record after the
//! first one becomes a TLSCiphertext: `opaque_type` is fixed to
//! `application_data (23)`, `legacy_record_version` stays at 0x0303,
//! and `fragment` is the AEAD ciphertext over a TLSInnerPlaintext:
//!
//! ```text
//!   struct {
//!     opaque content[TLSPlaintext.length];
//!     ContentType type;
//!     uint8 zeros[length_of_padding];
//!   } TLSInnerPlaintext;
//! ```
//!
//! The AEAD nonce is `iv XOR seq_num_padded_to_iv_len` and the
//! AEAD additional data is the 5-byte TLSCiphertext header. This
//! file is the only place where those rules live; the state
//! machine, message parsers, and stream API all sit on top of it.

use crate::crypto::{AeadAlgorithm, HashAlgorithm};
use crate::error::{Error, Result};
use crate::key_schedule::TrafficKeys;
use crate::protocol::ContentType;

/// Maximum plaintext length per TLSCiphertext record (RFC 8446
/// §5.1: 2^14 + 256). The +256 accounts for inner type + padding.
pub const MAX_PLAINTEXT: usize = 16_384;

/// Legacy record version emitted by every TLS 1.3 record. RFC 8446
/// §5.1 mandates 0x0303 except for the initial ClientHello, which
/// MAY use 0x0301 for middlebox compatibility.
pub const LEGACY_RECORD_VERSION: u16 = 0x0303;

/// Legacy record version used by real Chrome (and OpenSSL) on the
/// outer record carrying the initial ClientHello. Some strict
/// middleboxes rejected 0x0303 here; both shipping browsers default
/// to 0x0301 for compatibility.
pub const LEGACY_RECORD_VERSION_INITIAL_HELLO: u16 = 0x0301;

/// One decoded TLS record off the wire — content type plus
/// fragment. Used both for plaintext records (handshake messages
/// before keys are derived) and for opened ciphertext (the inner
/// content type lives inside the plaintext, not in the outer
/// record header).
#[derive(Debug, Clone)]
pub struct Record {
    /// Real content type after AEAD opening (or the on-wire type
    /// for plaintext records).
    pub content_type: ContentType,
    /// Fragment bytes — handshake message bytes, application data,
    /// alert content, or change-cipher-spec marker.
    pub payload: Vec<u8>,
}

/// Content type, legacy version, body, and bytes consumed for one
/// complete record decoded from the wire buffer.
pub type DecodedRecord = (ContentType, u16, Vec<u8>, usize);

/// Plaintext record reader. Pulls one TLSPlaintext or one
/// TLSCiphertext header off the front of a byte buffer and returns
/// the framed bytes.
///
/// This lives at the wire level: callers feed it bytes from the
/// socket and either:
///   * receive a fully-framed record (if enough bytes were buffered), or
///   * receive `Ok(None)` indicating "not enough yet, keep buffering".
pub struct RecordReader;

impl RecordReader {
    /// Try to peel one record header + body off `buf`. On success,
    /// returns `(content_type, legacy_version, body, total_consumed)`.
    pub fn read_one(buf: &[u8]) -> Result<Option<DecodedRecord>> {
        if buf.len() < 5 {
            return Ok(None);
        }
        let content_type = ContentType::from_u8(buf[0]);
        let legacy_version = u16::from_be_bytes([buf[1], buf[2]]);
        let length = u16::from_be_bytes([buf[3], buf[4]]) as usize;
        if length > MAX_PLAINTEXT + 256 {
            return Err(Error::protocol(
                "record",
                format!("record length {} exceeds 16640", length),
            ));
        }
        let total = 5 + length;
        if buf.len() < total {
            return Ok(None);
        }
        let body = buf[5..total].to_vec();
        Ok(Some((content_type, legacy_version, body, total)))
    }
}

/// Plaintext record writer for handshake messages emitted before
/// the keys are derived (e.g. the ClientHello itself).
pub struct PlaintextRecordWriter;

impl PlaintextRecordWriter {
    /// Encode a single TLSPlaintext record. Splits long fragments
    /// across multiple records at the 16 KiB boundary.
    pub fn write(content_type: ContentType, fragment: &[u8]) -> Vec<u8> {
        Self::write_with_version(content_type, fragment, LEGACY_RECORD_VERSION)
    }

    /// Encode a single TLSPlaintext record with a caller-supplied
    /// legacy_record_version. Used for the initial ClientHello where
    /// 0x0301 mimics Chrome's middlebox-compatibility wire shape.
    pub fn write_with_version(
        content_type: ContentType,
        fragment: &[u8],
        legacy_version: u16,
    ) -> Vec<u8> {
        let mut out = Vec::with_capacity(fragment.len() + 5);
        for chunk in fragment.chunks(MAX_PLAINTEXT) {
            out.push(content_type.as_u8());
            out.extend_from_slice(&legacy_version.to_be_bytes());
            out.extend_from_slice(&(chunk.len() as u16).to_be_bytes());
            out.extend_from_slice(chunk);
        }
        out
    }
}

/// One direction of an established TLS 1.3 record cipher.
///
/// Holds the AEAD key, IV, sequence number, and AEAD primitive.
/// Each direction is independent — client and server own one
/// `RecordCipher` apiece per epoch (handshake, application, post-
/// handshake KeyUpdate-rotated).
pub struct RecordCipher {
    aead: AeadAlgorithm,
    /// Static AEAD key derived once via HKDF-Expand-Label("key").
    key: Vec<u8>,
    /// Static AEAD IV derived once via HKDF-Expand-Label("iv").
    iv: Vec<u8>,
    /// Per-direction monotonic counter starting at 0 for each
    /// epoch. Reset to 0 on KeyUpdate-induced re-key.
    seq_num: u64,
}

impl RecordCipher {
    /// Build a cipher from a [`TrafficKeys`] trio. The
    /// `finished_key` field of the trio is used elsewhere (Finished
    /// MAC), not here.
    pub fn new(aead: AeadAlgorithm, keys: &TrafficKeys) -> Result<Self> {
        if keys.key.len() != aead.key_len() {
            return Err(Error::protocol(
                "RecordCipher",
                format!(
                    "key length mismatch: AEAD wants {}, got {}",
                    aead.key_len(),
                    keys.key.len()
                ),
            ));
        }
        if keys.iv.len() != aead.nonce_len() {
            return Err(Error::protocol(
                "RecordCipher",
                format!(
                    "iv length mismatch: AEAD wants {}, got {}",
                    aead.nonce_len(),
                    keys.iv.len()
                ),
            ));
        }
        Ok(Self {
            aead,
            key: keys.key.clone(),
            iv: keys.iv.clone(),
            seq_num: 0,
        })
    }

    /// Construct the AEAD nonce for the next record:
    /// `iv XOR seq_num_padded_to_iv_len_bigendian`.
    fn nonce_for_seq(&self, seq: u64) -> Vec<u8> {
        let iv_len = self.iv.len();
        let mut padded = vec![0u8; iv_len];
        padded[iv_len - 8..].copy_from_slice(&seq.to_be_bytes());
        padded
            .iter()
            .zip(self.iv.iter())
            .map(|(a, b)| a ^ b)
            .collect()
    }

    /// Seal one record: encrypts `inner_plaintext` with the inner
    /// content type appended (no padding for now), produces a
    /// TLSCiphertext on the wire.
    pub fn encrypt(&mut self, inner_type: ContentType, plaintext: &[u8]) -> Result<Vec<u8>> {
        if plaintext.len() > MAX_PLAINTEXT {
            return Err(Error::BodyTooLarge {
                context: "TLSCiphertext",
                limit: MAX_PLAINTEXT,
                actual: plaintext.len(),
            });
        }
        let mut inner = Vec::with_capacity(plaintext.len() + 1);
        inner.extend_from_slice(plaintext);
        inner.push(inner_type.as_u8());
        // We could append zero-byte padding here for length hiding;
        // RFC 8446 makes it optional and Chrome doesn't pad
        // application data, so we skip it for fingerprint parity.

        let total_ciphertext_len = inner.len() + self.aead.tag_len();
        let mut header = Vec::with_capacity(5);
        header.push(ContentType::ApplicationData.as_u8());
        header.extend_from_slice(&LEGACY_RECORD_VERSION.to_be_bytes());
        header.extend_from_slice(&(total_ciphertext_len as u16).to_be_bytes());

        let nonce = self.nonce_for_seq(self.seq_num);
        let mut buf = inner;
        self.aead
            .seal_in_place(&self.key, &nonce, &header, &mut buf)?;
        self.seq_num = self.seq_num.wrapping_add(1);

        let mut record = Vec::with_capacity(5 + buf.len());
        record.extend_from_slice(&header);
        record.extend_from_slice(&buf);
        Ok(record)
    }

    /// Open one already-framed TLSCiphertext body (the bytes after
    /// the 5-byte record header) given the original record header.
    /// On success, returns the inner content type + plaintext.
    pub fn decrypt(
        &mut self,
        record_header: &[u8; 5],
        ciphertext_body: &[u8],
    ) -> Result<(ContentType, Vec<u8>)> {
        if ciphertext_body.len() < self.aead.tag_len() {
            return Err(Error::protocol(
                "TLSCiphertext",
                format!(
                    "body of {} bytes is shorter than AEAD tag ({})",
                    ciphertext_body.len(),
                    self.aead.tag_len()
                ),
            ));
        }
        let nonce = self.nonce_for_seq(self.seq_num);
        let mut buf = ciphertext_body.to_vec();
        self.aead
            .open_in_place(&self.key, &nonce, record_header, &mut buf)?;
        self.seq_num = self.seq_num.wrapping_add(1);

        let inner_type_byte = strip_inner_padding_and_take_type(&mut buf)?;
        Ok((ContentType::from_u8(inner_type_byte), buf))
    }

    /// Reset the sequence counter to zero. Called when a KeyUpdate
    /// rotates the per-direction key.
    pub fn reset_sequence(&mut self) {
        self.seq_num = 0;
    }
}

/// Strip trailing zero-byte padding from a TLSInnerPlaintext, then
/// pop the (now last) byte as the real content type.
fn strip_inner_padding_and_take_type(buf: &mut Vec<u8>) -> Result<u8> {
    while let Some(&0) = buf.last() {
        buf.pop();
    }
    let inner_type = buf.pop().ok_or_else(|| {
        Error::protocol(
            "TLSInnerPlaintext",
            "ciphertext decrypted to empty buffer (no inner content type)",
        )
    })?;
    Ok(inner_type)
}

/// Re-export for callers that want the hash algorithm associated
/// with a TrafficKeys.
pub use crate::crypto::HashAlgorithm as _CryptoHash;
const _: HashAlgorithm = HashAlgorithm::Sha256; // silence unused-import in non-test builds

#[cfg(test)]
mod tests {
    use super::*;
    use crate::key_schedule::hkdf_expand_label;

    fn fake_keys(aead: AeadAlgorithm) -> TrafficKeys {
        let secret = vec![0x33; 32];
        TrafficKeys {
            key: hkdf_expand_label(HashAlgorithm::Sha256, &secret, "key", &[], aead.key_len()),
            iv: hkdf_expand_label(HashAlgorithm::Sha256, &secret, "iv", &[], aead.nonce_len()),
            finished_key: hkdf_expand_label(HashAlgorithm::Sha256, &secret, "finished", &[], 32),
        }
    }

    #[test]
    fn record_reader_rejects_oversized_records() {
        // Crafted header with length > 16640
        let mut buf = Vec::new();
        buf.push(ContentType::ApplicationData.as_u8());
        buf.extend_from_slice(&LEGACY_RECORD_VERSION.to_be_bytes());
        buf.extend_from_slice(&65000u16.to_be_bytes());
        buf.resize(5 + 65000, 0);
        let result = RecordReader::read_one(&buf);
        assert!(result.is_err());
    }

    #[test]
    fn record_reader_returns_none_for_short_buffer() {
        let buf = [0u8; 3];
        assert!(RecordReader::read_one(&buf).unwrap().is_none());
    }

    #[test]
    fn plaintext_writer_emits_one_record_for_short_fragment() {
        let body = b"hello";
        let bytes = PlaintextRecordWriter::write(ContentType::Handshake, body);
        assert_eq!(bytes[0], ContentType::Handshake.as_u8());
        assert_eq!(&bytes[1..3], &[0x03, 0x03]);
        assert_eq!(&bytes[3..5], &(body.len() as u16).to_be_bytes());
        assert_eq!(&bytes[5..], body);
    }

    #[test]
    fn plaintext_writer_splits_at_16k_boundary() {
        let body = vec![0u8; MAX_PLAINTEXT + 100];
        let bytes = PlaintextRecordWriter::write(ContentType::Handshake, &body);
        // Two records: first MAX_PLAINTEXT bytes + 5-byte header, then 100 bytes + 5-byte header.
        assert_eq!(bytes.len(), MAX_PLAINTEXT + 100 + 10);
        assert_eq!(&bytes[3..5], &(MAX_PLAINTEXT as u16).to_be_bytes());
        let second_header_off = 5 + MAX_PLAINTEXT;
        assert_eq!(bytes[second_header_off], ContentType::Handshake.as_u8());
        assert_eq!(
            &bytes[second_header_off + 3..second_header_off + 5],
            &100u16.to_be_bytes()
        );
    }

    #[test]
    fn record_cipher_round_trips_application_data() {
        let aead = AeadAlgorithm::Aes128Gcm;
        let keys = fake_keys(aead);
        let mut send = RecordCipher::new(aead, &keys).unwrap();
        let mut recv = RecordCipher::new(aead, &keys).unwrap();
        let plaintext = b"hello, world";
        let record = send
            .encrypt(ContentType::ApplicationData, plaintext)
            .unwrap();
        // Split header + body
        let mut header = [0u8; 5];
        header.copy_from_slice(&record[0..5]);
        let body = &record[5..];
        let (inner_type, decrypted) = recv.decrypt(&header, body).unwrap();
        assert_eq!(inner_type, ContentType::ApplicationData);
        assert_eq!(decrypted, plaintext);
    }

    #[test]
    fn record_cipher_round_trips_handshake_under_application_record_type() {
        let aead = AeadAlgorithm::ChaCha20Poly1305;
        let keys = fake_keys(aead);
        let mut send = RecordCipher::new(aead, &keys).unwrap();
        let mut recv = RecordCipher::new(aead, &keys).unwrap();
        let handshake_bytes = b"\x14\x00\x00\x20somehandshakebodybytes...........";
        let record = send
            .encrypt(ContentType::Handshake, handshake_bytes)
            .unwrap();
        // Outer type is application_data even though the inner is handshake.
        assert_eq!(record[0], ContentType::ApplicationData.as_u8());
        let mut header = [0u8; 5];
        header.copy_from_slice(&record[0..5]);
        let body = &record[5..];
        let (inner_type, decrypted) = recv.decrypt(&header, body).unwrap();
        assert_eq!(inner_type, ContentType::Handshake);
        assert_eq!(&decrypted, handshake_bytes);
    }

    #[test]
    fn record_cipher_advances_sequence_per_record() {
        let aead = AeadAlgorithm::Aes128Gcm;
        let keys = fake_keys(aead);
        let mut send = RecordCipher::new(aead, &keys).unwrap();
        let r1 = send.encrypt(ContentType::ApplicationData, b"one").unwrap();
        let r2 = send.encrypt(ContentType::ApplicationData, b"two").unwrap();
        // Same plaintext length, different sequence numbers, so
        // ciphertext bodies must differ.
        assert_ne!(r1, r2);
    }

    #[test]
    fn record_cipher_decrypt_with_wrong_sequence_fails() {
        let aead = AeadAlgorithm::Aes128Gcm;
        let keys = fake_keys(aead);
        let mut send = RecordCipher::new(aead, &keys).unwrap();
        let mut recv = RecordCipher::new(aead, &keys).unwrap();
        // Send two records, drop the first to skew sequence numbers.
        let _ = send
            .encrypt(ContentType::ApplicationData, b"first")
            .unwrap();
        let r2 = send
            .encrypt(ContentType::ApplicationData, b"second")
            .unwrap();
        let mut header = [0u8; 5];
        header.copy_from_slice(&r2[0..5]);
        let body = &r2[5..];
        let result = recv.decrypt(&header, body);
        assert!(result.is_err());
    }
}
