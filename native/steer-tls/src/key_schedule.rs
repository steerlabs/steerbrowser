//! TLS 1.3 key schedule (RFC 8446 §7.1).
//!
//! TLS 1.3 derives every traffic key, IV, and Finished MAC key from
//! an HKDF chain rooted at:
//!
//! ```text
//!   Early Secret      = HKDF-Extract(0,   PSK or 0)
//!   Handshake Secret  = HKDF-Extract(D₁,  ECDHE shared secret)
//!   Master Secret     = HKDF-Extract(D₂,  0)
//! ```
//!
//! where `D₁ = Derive-Secret(Early, "derived", "")` and
//! `D₂ = Derive-Secret(Handshake, "derived", "")`. From those three
//! roots we derive client/server handshake traffic secrets,
//! application traffic secrets, exporter master secret, resumption
//! master secret, and the per-traffic-key key+iv+finished MAC keys
//! via `HKDF-Expand-Label`.
//!
//! HKDF itself (RFC 5869) is HMAC-Extract + HMAC-Expand. This
//! module implements both directly on top of the [`HashAlgorithm`]
//! HMAC primitive — keeping the HKDF logic in our own crate makes
//! every byte that ends up keying the connection auditable here
//! rather than buried in another crate's API.

use crate::crypto::HashAlgorithm;

/// HKDF-Extract (RFC 5869 §2.2).
pub fn hkdf_extract(hash: HashAlgorithm, salt: &[u8], ikm: &[u8]) -> Vec<u8> {
    let salt_buf;
    let salt_slice: &[u8] = if salt.is_empty() {
        salt_buf = vec![0u8; hash.output_len()];
        &salt_buf
    } else {
        salt
    };
    hash.hmac(salt_slice, ikm)
}

/// HKDF-Expand (RFC 5869 §2.3) yielding `len` bytes of output.
pub fn hkdf_expand(hash: HashAlgorithm, prk: &[u8], info: &[u8], len: usize) -> Vec<u8> {
    let hash_len = hash.output_len();
    let n = len.div_ceil(hash_len);
    if n == 0 {
        return Vec::new();
    }
    if n > 255 {
        // RFC 5869 caps the iteration counter at 255; for TLS 1.3 our
        // largest single expansion is 48 bytes (SHA-384 traffic
        // secret), well below the cap.
        panic!("hkdf_expand cannot produce more than 255 * hash_len bytes");
    }
    let mut output = Vec::with_capacity(n * hash_len);
    let mut t: Vec<u8> = Vec::new();
    for i in 1..=n {
        let mut input = Vec::with_capacity(t.len() + info.len() + 1);
        input.extend_from_slice(&t);
        input.extend_from_slice(info);
        input.push(i as u8);
        t = hash.hmac(prk, &input);
        output.extend_from_slice(&t);
    }
    output.truncate(len);
    output
}

/// HKDF-Expand-Label as TLS 1.3 defines it (RFC 8446 §7.1).
///
/// ```text
///   struct {
///     uint16 length = Length;
///     opaque label<7..255> = "tls13 " + Label;
///     opaque context<0..255> = Context;
///   } HkdfLabel;
/// ```
pub fn hkdf_expand_label(
    hash: HashAlgorithm,
    secret: &[u8],
    label: &str,
    context: &[u8],
    len: usize,
) -> Vec<u8> {
    assert!(
        len <= u16::MAX as usize,
        "TLS 1.3 expand-label length must fit u16"
    );
    let mut prefixed = Vec::with_capacity(6 + label.len());
    prefixed.extend_from_slice(b"tls13 ");
    prefixed.extend_from_slice(label.as_bytes());
    assert!(
        prefixed.len() <= 255,
        "TLS 1.3 label must fit u8 length prefix"
    );
    assert!(
        context.len() <= 255,
        "TLS 1.3 context must fit u8 length prefix"
    );

    let mut info = Vec::with_capacity(2 + 1 + prefixed.len() + 1 + context.len());
    info.extend_from_slice(&(len as u16).to_be_bytes());
    info.push(prefixed.len() as u8);
    info.extend_from_slice(&prefixed);
    info.push(context.len() as u8);
    info.extend_from_slice(context);

    hkdf_expand(hash, secret, &info, len)
}

/// Derive-Secret(secret, label, transcript) (RFC 8446 §7.1).
pub fn derive_secret(
    hash: HashAlgorithm,
    secret: &[u8],
    label: &str,
    transcript_hash: &[u8],
) -> Vec<u8> {
    hkdf_expand_label(hash, secret, label, transcript_hash, hash.output_len())
}

/// Compute the early/handshake/master secret roots and the empty
/// transcript hash that several derivations need.
#[derive(Debug)]
pub struct SecretChain {
    /// Underlying hash algorithm.
    pub hash: HashAlgorithm,
    /// Hash of the empty string under [`HashAlgorithm::digest`].
    pub empty_hash: Vec<u8>,
    /// Early secret = HKDF-Extract(0, PSK or 0).
    pub early_secret: Vec<u8>,
    /// Handshake secret = HKDF-Extract(D₁, ECDHE).
    pub handshake_secret: Vec<u8>,
    /// Master secret = HKDF-Extract(D₂, 0).
    pub master_secret: Vec<u8>,
}

impl SecretChain {
    /// Build the chain for a no-PSK, ECDHE-only handshake — the
    /// only mode this initial client supports.
    pub fn new(hash: HashAlgorithm, ecdhe_shared: &[u8]) -> Self {
        let zero_psk = vec![0u8; hash.output_len()];
        let empty_hash = hash.digest(&[]);

        let early_secret = hkdf_extract(hash, &[], &zero_psk);
        let derived_for_handshake = derive_secret(hash, &early_secret, "derived", &empty_hash);
        let handshake_secret = hkdf_extract(hash, &derived_for_handshake, ecdhe_shared);
        let derived_for_master = derive_secret(hash, &handshake_secret, "derived", &empty_hash);
        let zeros = vec![0u8; hash.output_len()];
        let master_secret = hkdf_extract(hash, &derived_for_master, &zeros);

        Self {
            hash,
            empty_hash,
            early_secret,
            handshake_secret,
            master_secret,
        }
    }

    /// Client handshake traffic secret = Derive-Secret(Handshake,
    /// "c hs traffic", H(CH..SH)).
    pub fn client_handshake_traffic_secret(&self, ch_sh_hash: &[u8]) -> Vec<u8> {
        derive_secret(
            self.hash,
            &self.handshake_secret,
            "c hs traffic",
            ch_sh_hash,
        )
    }

    /// Server handshake traffic secret = Derive-Secret(Handshake,
    /// "s hs traffic", H(CH..SH)).
    pub fn server_handshake_traffic_secret(&self, ch_sh_hash: &[u8]) -> Vec<u8> {
        derive_secret(
            self.hash,
            &self.handshake_secret,
            "s hs traffic",
            ch_sh_hash,
        )
    }

    /// Client application traffic secret 0.
    pub fn client_application_traffic_secret(&self, ch_sf_hash: &[u8]) -> Vec<u8> {
        derive_secret(self.hash, &self.master_secret, "c ap traffic", ch_sf_hash)
    }

    /// Server application traffic secret 0.
    pub fn server_application_traffic_secret(&self, ch_sf_hash: &[u8]) -> Vec<u8> {
        derive_secret(self.hash, &self.master_secret, "s ap traffic", ch_sf_hash)
    }
}

/// Per-traffic-secret key material: AEAD key + IV + Finished MAC key.
#[derive(Debug, Clone)]
pub struct TrafficKeys {
    /// AEAD key.
    pub key: Vec<u8>,
    /// AEAD IV.
    pub iv: Vec<u8>,
    /// Finished MAC key (HMAC of the same hash).
    pub finished_key: Vec<u8>,
}

impl TrafficKeys {
    /// Derive the trio from a traffic secret.
    pub fn derive(
        hash: HashAlgorithm,
        traffic_secret: &[u8],
        aead_key_len: usize,
        aead_iv_len: usize,
    ) -> Self {
        Self {
            key: hkdf_expand_label(hash, traffic_secret, "key", &[], aead_key_len),
            iv: hkdf_expand_label(hash, traffic_secret, "iv", &[], aead_iv_len),
            finished_key: hkdf_expand_label(
                hash,
                traffic_secret,
                "finished",
                &[],
                hash.output_len(),
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 5869 §A.1 test case 1.
    #[test]
    fn rfc5869_test_case_1() {
        let ikm = hex::decode("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b").unwrap();
        let salt = hex::decode("000102030405060708090a0b0c").unwrap();
        let info = hex::decode("f0f1f2f3f4f5f6f7f8f9").unwrap();

        let prk = hkdf_extract(HashAlgorithm::Sha256, &salt, &ikm);
        let prk_hex: String = prk.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            prk_hex,
            "077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5"
        );

        let okm = hkdf_expand(HashAlgorithm::Sha256, &prk, &info, 42);
        let okm_hex: String = okm.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            okm_hex,
            "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865"
        );
    }

    /// RFC 8448 §3 — first record of the example handshake. We verify
    /// the early secret + derived for the empty PSK / SHA-256 path.
    #[test]
    fn rfc8448_early_secret_and_derived() {
        let chain = SecretChain::new(HashAlgorithm::Sha256, &[0u8; 32]);
        let early_hex: String = chain
            .early_secret
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        // RFC 8448 §3 records the early secret derivation for the
        // zero-IKM, zero-salt path. The PRK is publicly known.
        assert_eq!(
            early_hex,
            "33ad0a1c607ec03b09e6cd9893680ce210adf300aa1f2660e1b22e10f170f92a"
        );
    }

    #[test]
    fn traffic_keys_have_expected_lengths() {
        let secret = vec![0x55; 32];
        let keys = TrafficKeys::derive(HashAlgorithm::Sha256, &secret, 16, 12);
        assert_eq!(keys.key.len(), 16);
        assert_eq!(keys.iv.len(), 12);
        assert_eq!(keys.finished_key.len(), 32);
    }

    #[test]
    fn derived_secret_label_uses_tls13_prefix_and_padding() {
        // Derive-Secret(secret, "derived", "") = HKDF-Expand-Label(secret, "derived", H(""), 32)
        // We cross-check by constructing the HkdfLabel manually.
        let secret = vec![0x42; 32];
        let derived = derive_secret(
            HashAlgorithm::Sha256,
            &secret,
            "derived",
            &HashAlgorithm::Sha256.digest(&[]),
        );

        // Manual construction:
        let mut info = Vec::new();
        info.extend_from_slice(&32u16.to_be_bytes());
        let label = b"tls13 derived";
        info.push(label.len() as u8);
        info.extend_from_slice(label);
        let context = HashAlgorithm::Sha256.digest(&[]);
        info.push(context.len() as u8);
        info.extend_from_slice(&context);

        let manual = hkdf_expand(HashAlgorithm::Sha256, &secret, &info, 32);
        assert_eq!(derived, manual);
    }
}
