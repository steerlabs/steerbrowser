//! Crypto primitive adapter.
//!
//! This module is a thin Rust shim over `aws-lc-rs` that exposes
//! exactly the primitive operations our hand-built TLS state machine
//! needs: a hash, an HMAC, AEAD seal/open with a specific nonce, an
//! HKDF chain, X25519 key agreement, and signature verification.
//! It deliberately stays narrow — the upper layers (record, key
//! schedule, handshake messages) work on raw byte slices, so the
//! protocol layer never sees the underlying crypto crate.

use aws_lc_rs::aead::{
    Aad, LessSafeKey, Nonce, UnboundKey, AES_128_GCM, AES_256_GCM, CHACHA20_POLY1305,
};
use aws_lc_rs::agreement::{
    agree_ephemeral, EphemeralPrivateKey, UnparsedPublicKey, ECDH_P256, ECDH_P384, X25519,
};
use aws_lc_rs::digest;
use aws_lc_rs::hmac;
#[cfg_attr(not(test), allow(unused_imports))]
use aws_lc_rs::kem::{Ciphertext, DecapsulationKey, EncapsulationKey, ML_KEM_768};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{self, UnparsedPublicKey as SigPublicKey};

use crate::error::{Error, Result};
use crate::protocol::{CipherSuite, NamedGroup, SignatureScheme};

/// Length in bytes of an ML-KEM-768 encapsulation key.
pub const ML_KEM_768_EK_LEN: usize = 1184;
/// Length in bytes of an ML-KEM-768 ciphertext.
pub const ML_KEM_768_CT_LEN: usize = 1088;
/// Length in bytes of an X25519 public point.
pub const X25519_PUB_LEN: usize = 32;

/// Hash function family. We only carry SHA-256 and SHA-384 since
/// every TLS 1.3 cipher suite is keyed off one of those two.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HashAlgorithm {
    /// SHA-256 — used by AES-128-GCM-SHA256 and CHACHA20-POLY1305-SHA256.
    Sha256,
    /// SHA-384 — used by AES-256-GCM-SHA384.
    Sha384,
}

impl HashAlgorithm {
    /// Output length in bytes.
    pub fn output_len(self) -> usize {
        match self {
            Self::Sha256 => 32,
            Self::Sha384 => 48,
        }
    }

    /// Block size in bytes (used by HMAC).
    pub fn block_len(self) -> usize {
        match self {
            Self::Sha256 => 64,
            Self::Sha384 => 128,
        }
    }

    /// Compute the digest of `data`.
    pub fn digest(self, data: &[u8]) -> Vec<u8> {
        let alg = match self {
            Self::Sha256 => &digest::SHA256,
            Self::Sha384 => &digest::SHA384,
        };
        digest::digest(alg, data).as_ref().to_vec()
    }

    /// Compute HMAC-Hash(key, data).
    pub fn hmac(self, key: &[u8], data: &[u8]) -> Vec<u8> {
        let alg = match self {
            Self::Sha256 => hmac::HMAC_SHA256,
            Self::Sha384 => hmac::HMAC_SHA384,
        };
        let key = hmac::Key::new(alg, key);
        hmac::sign(&key, data).as_ref().to_vec()
    }
}

/// AEAD algorithm chosen by the negotiated cipher suite.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AeadAlgorithm {
    /// AES-128-GCM.
    Aes128Gcm,
    /// AES-256-GCM.
    Aes256Gcm,
    /// ChaCha20-Poly1305.
    ChaCha20Poly1305,
}

impl AeadAlgorithm {
    /// Key length in bytes.
    pub fn key_len(self) -> usize {
        match self {
            Self::Aes128Gcm => 16,
            Self::Aes256Gcm => 32,
            Self::ChaCha20Poly1305 => 32,
        }
    }

    /// Nonce / IV length in bytes (TLS 1.3 always 12).
    pub fn nonce_len(self) -> usize {
        12
    }

    /// AEAD authentication tag length in bytes (TLS 1.3 always 16).
    pub fn tag_len(self) -> usize {
        16
    }

    fn aws_lc_alg(self) -> &'static aws_lc_rs::aead::Algorithm {
        match self {
            Self::Aes128Gcm => &AES_128_GCM,
            Self::Aes256Gcm => &AES_256_GCM,
            Self::ChaCha20Poly1305 => &CHACHA20_POLY1305,
        }
    }

    /// Seal `plaintext` in place: encrypts into the buffer and
    /// appends a 16-byte authentication tag.
    pub fn seal_in_place(
        self,
        key: &[u8],
        nonce: &[u8],
        aad: &[u8],
        in_out: &mut Vec<u8>,
    ) -> Result<()> {
        if key.len() != self.key_len() {
            return Err(Error::protocol(
                "AEAD seal",
                format!("expected {}-byte key, got {}", self.key_len(), key.len()),
            ));
        }
        if nonce.len() != self.nonce_len() {
            return Err(Error::protocol(
                "AEAD seal",
                format!(
                    "expected {}-byte nonce, got {}",
                    self.nonce_len(),
                    nonce.len()
                ),
            ));
        }
        let unbound = UnboundKey::new(self.aws_lc_alg(), key)
            .map_err(|_| Error::protocol("AEAD seal", "invalid key"))?;
        let key = LessSafeKey::new(unbound);
        let mut nonce_array = [0u8; 12];
        nonce_array.copy_from_slice(nonce);
        let nonce = Nonce::assume_unique_for_key(nonce_array);
        key.seal_in_place_append_tag(nonce, Aad::from(aad), in_out)
            .map_err(|_| Error::protocol("AEAD seal", "encryption failed"))?;
        Ok(())
    }

    /// Open `ciphertext_with_tag` in place: verifies the tag and
    /// decrypts. On success the buffer is shrunk to plaintext length.
    pub fn open_in_place(
        self,
        key: &[u8],
        nonce: &[u8],
        aad: &[u8],
        in_out: &mut Vec<u8>,
    ) -> Result<()> {
        if key.len() != self.key_len() {
            return Err(Error::protocol(
                "AEAD open",
                format!("expected {}-byte key, got {}", self.key_len(), key.len()),
            ));
        }
        if nonce.len() != self.nonce_len() {
            return Err(Error::protocol(
                "AEAD open",
                format!(
                    "expected {}-byte nonce, got {}",
                    self.nonce_len(),
                    nonce.len()
                ),
            ));
        }
        let unbound = UnboundKey::new(self.aws_lc_alg(), key)
            .map_err(|_| Error::protocol("AEAD open", "invalid key"))?;
        let key = LessSafeKey::new(unbound);
        let mut nonce_array = [0u8; 12];
        nonce_array.copy_from_slice(nonce);
        let nonce = Nonce::assume_unique_for_key(nonce_array);
        let plaintext_len = key
            .open_in_place(nonce, Aad::from(aad), in_out)
            .map_err(|_| Error::protocol("AEAD open", "tag verification failed"))?
            .len();
        in_out.truncate(plaintext_len);
        Ok(())
    }
}

/// Map a TLS 1.3 cipher suite to its (hash, AEAD) pair.
///
/// Only TLS 1.3 cipher suites can negotiate; legacy TLS 1.2 entries
/// in the cipher list are advertisements for backwards compat and
/// never end up here once a TLS 1.3 connection has been established.
pub fn cipher_suite_pair(suite: CipherSuite) -> Option<(HashAlgorithm, AeadAlgorithm)> {
    match suite {
        CipherSuite::TlsAes128GcmSha256 => Some((HashAlgorithm::Sha256, AeadAlgorithm::Aes128Gcm)),
        CipherSuite::TlsAes256GcmSha384 => Some((HashAlgorithm::Sha384, AeadAlgorithm::Aes256Gcm)),
        CipherSuite::TlsChacha20Poly1305Sha256 => {
            Some((HashAlgorithm::Sha256, AeadAlgorithm::ChaCha20Poly1305))
        }
        _ => None,
    }
}

/// Generate an X25519 ephemeral key pair, returning (private, public_bytes).
pub fn x25519_generate() -> Result<(EphemeralPrivateKey, [u8; 32])> {
    let rng = SystemRandom::new();
    let private = EphemeralPrivateKey::generate(&X25519, &rng)
        .map_err(|_| Error::protocol("X25519", "key generation failed"))?;
    let public = private
        .compute_public_key()
        .map_err(|_| Error::protocol("X25519", "public key derivation failed"))?;
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(public.as_ref());
    Ok((private, bytes))
}

/// Run X25519 key agreement.
pub fn x25519_agree(private: EphemeralPrivateKey, server_public: &[u8]) -> Result<Vec<u8>> {
    ecdh_agree(private, &X25519, server_public, "X25519")
}

/// Per-handshake secret material associated with one of our
/// `key_share` entries. Held by the state machine until the
/// matching ServerHello arrives.
pub enum KeyShareSecrets {
    /// Classic ECDHE / X25519: a single ephemeral private key.
    Classic(EphemeralPrivateKey),
    /// X25519 + ML-KEM-768 hybrid (RFC draft hybrid design): both
    /// secret-key halves live here. The ECDHE shared bytes are
    /// concatenated with the KEM shared bytes when the server
    /// responds.
    Hybrid {
        /// X25519 ephemeral private key.
        classic: EphemeralPrivateKey,
        /// ML-KEM-768 decapsulation key.
        kem: DecapsulationKey<aws_lc_rs::kem::AlgorithmId>,
    },
}

/// Generate an ephemeral key pair for one of the named groups we
/// support. Returns the secret material + the on-the-wire
/// `key_exchange` bytes that go in the `key_share` extension. For
/// hybrid groups the on-the-wire bytes are the concatenation of
/// both halves in Chrome / RFC-draft order (X25519 first, ML-KEM
/// second for codepoint 0x11EC X25519MlKem768).
pub fn key_share_generate(group: NamedGroup) -> Result<(KeyShareSecrets, Vec<u8>)> {
    let rng = SystemRandom::new();
    match group {
        NamedGroup::X25519 => {
            let private = EphemeralPrivateKey::generate(&X25519, &rng)
                .map_err(|_| Error::protocol("key_share", "X25519 keygen failed"))?;
            let pub_bytes = private
                .compute_public_key()
                .map_err(|_| Error::protocol("key_share", "X25519 public derivation failed"))?
                .as_ref()
                .to_vec();
            Ok((KeyShareSecrets::Classic(private), pub_bytes))
        }
        NamedGroup::Secp256r1 => generate_classic(&ECDH_P256, "P-256"),
        NamedGroup::Secp384r1 => generate_classic(&ECDH_P384, "P-384"),
        NamedGroup::X25519MlKem768 => generate_hybrid_x25519_mlkem768(),
        other => Err(Error::protocol(
            "key_share",
            format!("group {:?} is not supported by this client yet", other),
        )),
    }
}

fn generate_classic(
    alg: &'static aws_lc_rs::agreement::Algorithm,
    ctx: &'static str,
) -> Result<(KeyShareSecrets, Vec<u8>)> {
    let rng = SystemRandom::new();
    let private = EphemeralPrivateKey::generate(alg, &rng)
        .map_err(|_| Error::protocol("key_share", format!("{ctx} keygen failed")))?;
    let pub_bytes = private
        .compute_public_key()
        .map_err(|_| Error::protocol("key_share", format!("{ctx} public derivation failed")))?
        .as_ref()
        .to_vec();
    Ok((KeyShareSecrets::Classic(private), pub_bytes))
}

fn generate_hybrid_x25519_mlkem768() -> Result<(KeyShareSecrets, Vec<u8>)> {
    let rng = SystemRandom::new();
    let x_private = EphemeralPrivateKey::generate(&X25519, &rng)
        .map_err(|_| Error::protocol("key_share", "X25519 keygen failed"))?;
    let x_public = x_private
        .compute_public_key()
        .map_err(|_| Error::protocol("key_share", "X25519 public derivation failed"))?;

    let kem_decap = DecapsulationKey::generate(&ML_KEM_768)
        .map_err(|_| Error::protocol("key_share", "ML-KEM-768 keygen failed"))?;
    let kem_encap = kem_decap
        .encapsulation_key()
        .map_err(|_| Error::protocol("key_share", "ML-KEM-768 ek extract failed"))?;
    let kem_pub_bytes = kem_encap
        .key_bytes()
        .map_err(|_| Error::protocol("key_share", "ML-KEM-768 ek bytes failed"))?;
    let kem_pub_bytes = kem_pub_bytes.as_ref().to_vec();
    if kem_pub_bytes.len() != ML_KEM_768_EK_LEN {
        return Err(Error::protocol(
            "key_share",
            format!(
                "ML-KEM-768 ek length {} != expected {}",
                kem_pub_bytes.len(),
                ML_KEM_768_EK_LEN
            ),
        ));
    }

    // draft-kwiatkowski-tls-ecdhe-mlkem §3:
    //   client_share = ML-KEM-768 encapsulation key (1184) || X25519 public (32)
    //   server_share = ML-KEM-768 ciphertext            (1088) || X25519 public (32)
    //   shared_secret = ML-KEM-768 shared secret (32) || X25519 shared secret (32)
    let mut on_wire = Vec::with_capacity(ML_KEM_768_EK_LEN + X25519_PUB_LEN);
    on_wire.extend_from_slice(&kem_pub_bytes);
    on_wire.extend_from_slice(x_public.as_ref());

    Ok((
        KeyShareSecrets::Hybrid {
            classic: x_private,
            kem: kem_decap,
        },
        on_wire,
    ))
}

/// Run key agreement for the given named group, returning the raw
/// shared secret bytes that feed the TLS 1.3 key schedule.
pub fn key_share_agree(
    group: NamedGroup,
    secrets: KeyShareSecrets,
    server_public: &[u8],
) -> Result<Vec<u8>> {
    match (group, secrets) {
        (NamedGroup::X25519, KeyShareSecrets::Classic(priv_key)) => {
            ecdh_agree(priv_key, &X25519, server_public, "X25519")
        }
        (NamedGroup::Secp256r1, KeyShareSecrets::Classic(priv_key)) => {
            ecdh_agree(priv_key, &ECDH_P256, server_public, "P-256")
        }
        (NamedGroup::Secp384r1, KeyShareSecrets::Classic(priv_key)) => {
            ecdh_agree(priv_key, &ECDH_P384, server_public, "P-384")
        }
        (NamedGroup::X25519MlKem768, KeyShareSecrets::Hybrid { classic, kem }) => {
            agree_hybrid_x25519_mlkem768(classic, kem, server_public)
        }
        (other_group, _) => Err(Error::protocol(
            "key_share",
            format!("group {:?} not supported", other_group),
        )),
    }
}

fn agree_hybrid_x25519_mlkem768(
    classic: EphemeralPrivateKey,
    kem: DecapsulationKey<aws_lc_rs::kem::AlgorithmId>,
    server_public: &[u8],
) -> Result<Vec<u8>> {
    if server_public.len() != ML_KEM_768_CT_LEN + X25519_PUB_LEN {
        return Err(Error::protocol(
            "X25519MlKem768",
            format!(
                "server key_share length {} != expected {}",
                server_public.len(),
                ML_KEM_768_CT_LEN + X25519_PUB_LEN
            ),
        ));
    }
    let server_kem_ct = &server_public[..ML_KEM_768_CT_LEN];
    let server_x_pub = &server_public[ML_KEM_768_CT_LEN..];

    let ct = Ciphertext::from(server_kem_ct);
    let kem_shared = kem
        .decapsulate(ct)
        .map_err(|_| Error::protocol("X25519MlKem768", "ML-KEM-768 decapsulation failed"))?;
    let kem_shared = kem_shared.as_ref().to_vec();

    let x_shared = ecdh_agree(classic, &X25519, server_x_pub, "X25519")?;

    let mut out = Vec::with_capacity(kem_shared.len() + x_shared.len());
    out.extend_from_slice(&kem_shared);
    out.extend_from_slice(&x_shared);
    Ok(out)
}

// Bring EncapsulationKey + ML_KEM_768 into scope for tests below
// without forcing them to be re-imported there.
#[cfg(test)]
#[allow(dead_code)]
const _: fn() = || {
    let _ = EncapsulationKey::<aws_lc_rs::kem::AlgorithmId>::new;
    let _ = ML_KEM_768;
};

fn ecdh_agree(
    private: EphemeralPrivateKey,
    alg: &'static aws_lc_rs::agreement::Algorithm,
    server_public: &[u8],
    ctx: &'static str,
) -> Result<Vec<u8>> {
    let peer = UnparsedPublicKey::new(alg, server_public);
    let secret = agree_ephemeral(
        private,
        peer,
        Error::protocol(ctx, "key agreement failed"),
        |shared| Ok(shared.to_vec()),
    )?;
    Ok(secret)
}

/// Verify a TLS 1.3 CertificateVerify signature.
///
/// `signed_data` is the 64-zero-byte prefix + context label + 0x00
/// + transcript hash, as constructed by the caller (RFC 8446 §4.4.3).
///
/// `public_key_spki` is the SubjectPublicKeyInfo DER bytes pulled from
/// the leaf certificate.
pub fn verify_tls13_signature(
    scheme: SignatureScheme,
    public_key_spki: &[u8],
    signed_data: &[u8],
    signature: &[u8],
) -> Result<()> {
    let alg = signature_scheme_alg(scheme).ok_or_else(|| {
        Error::protocol(
            "CertificateVerify",
            format!("unsupported signature scheme {:?}", scheme),
        )
    })?;
    let key = SigPublicKey::new(alg, public_key_spki);
    key.verify(signed_data, signature)
        .map_err(|_| Error::protocol("CertificateVerify", "signature verification failed"))
}

fn signature_scheme_alg(
    scheme: SignatureScheme,
) -> Option<&'static dyn signature::VerificationAlgorithm> {
    match scheme {
        SignatureScheme::EcdsaSecp256r1Sha256 => Some(&signature::ECDSA_P256_SHA256_ASN1),
        SignatureScheme::EcdsaSecp384r1Sha384 => Some(&signature::ECDSA_P384_SHA384_ASN1),
        SignatureScheme::RsaPssRsaeSha256 => Some(&signature::RSA_PSS_2048_8192_SHA256),
        SignatureScheme::RsaPssRsaeSha384 => Some(&signature::RSA_PSS_2048_8192_SHA384),
        SignatureScheme::RsaPssRsaeSha512 => Some(&signature::RSA_PSS_2048_8192_SHA512),
        SignatureScheme::RsaPkcs1Sha256 => Some(&signature::RSA_PKCS1_2048_8192_SHA256),
        SignatureScheme::RsaPkcs1Sha384 => Some(&signature::RSA_PKCS1_2048_8192_SHA384),
        SignatureScheme::RsaPkcs1Sha512 => Some(&signature::RSA_PKCS1_2048_8192_SHA512),
        SignatureScheme::Ed25519 => Some(&signature::ED25519),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_known_vector() {
        // FIPS 180-4 §B.1: SHA-256("abc") = ba7816bf...
        let digest = HashAlgorithm::Sha256.digest(b"abc");
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            hex,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn sha384_matches_known_vector() {
        let digest = HashAlgorithm::Sha384.digest(b"abc");
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            hex,
            "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7"
        );
    }

    #[test]
    fn hmac_sha256_matches_rfc_4231_vector() {
        // RFC 4231 §4.2: key = 0x0b * 20, data = "Hi There"
        let key = vec![0x0b; 20];
        let data = b"Hi There";
        let mac = HashAlgorithm::Sha256.hmac(&key, data);
        let hex: String = mac.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            hex,
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
    }

    #[test]
    fn aead_aes_128_gcm_round_trips() {
        let key = [0x42; 16];
        let nonce = [0x10; 12];
        let aad = b"header";
        let mut buf = b"plaintext".to_vec();
        AeadAlgorithm::Aes128Gcm
            .seal_in_place(&key, &nonce, aad, &mut buf)
            .unwrap();
        assert_eq!(buf.len(), 9 + 16); // plaintext + tag
        AeadAlgorithm::Aes128Gcm
            .open_in_place(&key, &nonce, aad, &mut buf)
            .unwrap();
        assert_eq!(buf, b"plaintext");
    }

    #[test]
    fn aead_chacha20_poly1305_round_trips() {
        let key = [0x42; 32];
        let nonce = [0x10; 12];
        let aad = b"header";
        let mut buf = b"hello world".to_vec();
        AeadAlgorithm::ChaCha20Poly1305
            .seal_in_place(&key, &nonce, aad, &mut buf)
            .unwrap();
        AeadAlgorithm::ChaCha20Poly1305
            .open_in_place(&key, &nonce, aad, &mut buf)
            .unwrap();
        assert_eq!(buf, b"hello world");
    }

    #[test]
    fn aead_open_with_wrong_aad_fails() {
        let key = [0x42; 16];
        let nonce = [0x10; 12];
        let mut buf = b"plaintext".to_vec();
        AeadAlgorithm::Aes128Gcm
            .seal_in_place(&key, &nonce, b"aad-a", &mut buf)
            .unwrap();
        let result = AeadAlgorithm::Aes128Gcm.open_in_place(&key, &nonce, b"aad-b", &mut buf);
        assert!(result.is_err(), "open with wrong AAD should fail");
    }

    #[test]
    fn x25519_generates_and_agrees() {
        let (priv_a, pub_a) = x25519_generate().unwrap();
        let (priv_b, pub_b) = x25519_generate().unwrap();
        let shared_a = x25519_agree(priv_a, &pub_b).unwrap();
        let shared_b = x25519_agree(priv_b, &pub_a).unwrap();
        assert_eq!(shared_a, shared_b);
    }

    #[test]
    fn p256_key_share_round_trip() {
        let (priv_a, pub_a) = key_share_generate(NamedGroup::Secp256r1).unwrap();
        let (priv_b, pub_b) = key_share_generate(NamedGroup::Secp256r1).unwrap();
        let shared_a = key_share_agree(NamedGroup::Secp256r1, priv_a, &pub_b).unwrap();
        let shared_b = key_share_agree(NamedGroup::Secp256r1, priv_b, &pub_a).unwrap();
        assert_eq!(shared_a, shared_b);
        assert_eq!(shared_a.len(), 32); // P-256 shared secret length
    }

    #[test]
    fn p384_key_share_round_trip() {
        let (priv_a, pub_a) = key_share_generate(NamedGroup::Secp384r1).unwrap();
        let (priv_b, pub_b) = key_share_generate(NamedGroup::Secp384r1).unwrap();
        let shared_a = key_share_agree(NamedGroup::Secp384r1, priv_a, &pub_b).unwrap();
        let shared_b = key_share_agree(NamedGroup::Secp384r1, priv_b, &pub_a).unwrap();
        assert_eq!(shared_a, shared_b);
        assert_eq!(shared_a.len(), 48);
    }

    #[test]
    fn x25519_mlkem768_hybrid_share_has_expected_lengths() {
        let (_secrets, on_wire) = key_share_generate(NamedGroup::X25519MlKem768).unwrap();
        assert_eq!(on_wire.len(), ML_KEM_768_EK_LEN + X25519_PUB_LEN);
    }

    #[test]
    fn x25519_mlkem768_full_round_trip_via_simulated_server() {
        // Client side: generate hybrid key share and capture the
        // public bytes we'd send over the wire.
        let (client_secrets, client_pub) = key_share_generate(NamedGroup::X25519MlKem768).unwrap();

        // Simulate the server: split the client's public bytes,
        // generate its own X25519 key + ML-KEM ciphertext, and
        // produce the server's response payload + its derived
        // shared secret.
        let server_secret;
        let server_pub_response;
        {
            // draft-kwiatkowski-tls-ecdhe-mlkem: ML-KEM first, X25519 second.
            let client_kem_ek = &client_pub[..ML_KEM_768_EK_LEN];
            let client_x_pub = &client_pub[ML_KEM_768_EK_LEN..];

            let rng = aws_lc_rs::rand::SystemRandom::new();
            let server_x_priv = EphemeralPrivateKey::generate(&X25519, &rng).unwrap();
            let server_x_pub = server_x_priv.compute_public_key().unwrap();
            let x_shared = ecdh_agree(server_x_priv, &X25519, client_x_pub, "X25519").unwrap();

            let server_kem_ek = EncapsulationKey::new(&ML_KEM_768, client_kem_ek).unwrap();
            let (kem_ct, kem_shared) = server_kem_ek.encapsulate().unwrap();

            let mut combined = Vec::new();
            combined.extend_from_slice(kem_shared.as_ref());
            combined.extend_from_slice(&x_shared);
            server_secret = combined;

            let mut server_response = Vec::new();
            server_response.extend_from_slice(kem_ct.as_ref());
            server_response.extend_from_slice(server_x_pub.as_ref());
            server_pub_response = server_response;
        }

        // Client side: agree using the server's response, must
        // produce the same combined shared secret.
        let client_shared = key_share_agree(
            NamedGroup::X25519MlKem768,
            client_secrets,
            &server_pub_response,
        )
        .unwrap();
        assert_eq!(client_shared, server_secret);
        assert_eq!(client_shared.len(), 64); // 32 + 32
    }

    #[test]
    fn cipher_suite_pair_maps_known_tls13_suites() {
        assert_eq!(
            cipher_suite_pair(CipherSuite::TlsAes128GcmSha256),
            Some((HashAlgorithm::Sha256, AeadAlgorithm::Aes128Gcm))
        );
        assert_eq!(
            cipher_suite_pair(CipherSuite::TlsAes256GcmSha384),
            Some((HashAlgorithm::Sha384, AeadAlgorithm::Aes256Gcm))
        );
        assert_eq!(
            cipher_suite_pair(CipherSuite::TlsChacha20Poly1305Sha256),
            Some((HashAlgorithm::Sha256, AeadAlgorithm::ChaCha20Poly1305))
        );
        assert_eq!(cipher_suite_pair(CipherSuite::TlsRsaAes128GcmSha256), None);
    }
}
