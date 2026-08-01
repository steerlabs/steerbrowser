//! Running TLS handshake transcript hash.
//!
//! TLS 1.3 derives every handshake / application secret from a hash
//! over the *concatenated* handshake messages exchanged so far
//! (RFC 8446 §4.4.1). The transcript starts at ClientHello and is
//! extended at every additional message — ServerHello, then
//! EncryptedExtensions/Certificate/CertificateVerify, etc.
//!
//! The transcript is also hashed implicitly into the
//! `CertificateVerify` signature input and the `Finished` MAC, so
//! we keep an incremental hasher that can produce the digest at
//! arbitrary points without having to hold every byte forever.

use aws_lc_rs::digest::{Context, SHA256, SHA384};

use crate::crypto::HashAlgorithm;

/// Incremental hash of the handshake transcript.
///
/// Construction is type-safe: the caller picks SHA-256 or SHA-384
/// once when the cipher suite is known, and from then on every
/// `update` call extends the same digest. Snapshots clone the
/// underlying context so the live transcript can keep growing
/// while the snapshot is consumed.
pub struct TranscriptHasher {
    algorithm: HashAlgorithm,
    context: Context,
}

impl TranscriptHasher {
    /// Build a fresh hasher for the given algorithm.
    pub fn new(algorithm: HashAlgorithm) -> Self {
        let context = match algorithm {
            HashAlgorithm::Sha256 => Context::new(&SHA256),
            HashAlgorithm::Sha384 => Context::new(&SHA384),
        };
        Self { algorithm, context }
    }

    /// Algorithm in use.
    pub fn algorithm(&self) -> HashAlgorithm {
        self.algorithm
    }

    /// Append `data` to the transcript.
    pub fn update(&mut self, data: &[u8]) {
        self.context.update(data);
    }

    /// Snapshot the current digest. Does not consume the transcript;
    /// the caller can keep extending it after this returns.
    pub fn snapshot(&self) -> Vec<u8> {
        self.context.clone().finish().as_ref().to_vec()
    }
}

impl std::fmt::Debug for TranscriptHasher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TranscriptHasher")
            .field("algorithm", &self.algorithm)
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_sha256_transcript_matches_known_hash() {
        let hasher = TranscriptHasher::new(HashAlgorithm::Sha256);
        let snapshot = hasher.snapshot();
        let hex: String = snapshot.iter().map(|b| format!("{b:02x}")).collect();
        // SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
        assert_eq!(
            hex,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn sha256_running_transcript_matches_one_shot() {
        let mut hasher = TranscriptHasher::new(HashAlgorithm::Sha256);
        hasher.update(b"a");
        hasher.update(b"b");
        hasher.update(b"c");
        let running = hasher.snapshot();
        let one_shot = HashAlgorithm::Sha256.digest(b"abc");
        assert_eq!(running, one_shot);
    }

    #[test]
    fn snapshot_does_not_close_hasher() {
        let mut hasher = TranscriptHasher::new(HashAlgorithm::Sha256);
        hasher.update(b"abc");
        let _ = hasher.snapshot();
        hasher.update(b"def");
        let combined = hasher.snapshot();
        let one_shot = HashAlgorithm::Sha256.digest(b"abcdef");
        assert_eq!(combined, one_shot);
    }
}
