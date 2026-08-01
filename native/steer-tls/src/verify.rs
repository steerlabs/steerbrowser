//! Certificate-chain verification + CertificateVerify signature
//! validation.
//!
//! PKIX path validation (RFC 5280) and certificate signature
//! verification are pure math — every browser, every TLS stack,
//! every BSD `openssl verify` produces the same answer for a given
//! chain. It does not affect what we put on the wire and therefore
//! does not affect our JA3/JA4 fingerprint. We lean on
//! `rustls-webpki` here for the same reason we lean on `aws-lc-rs`
//! for AEAD primitives: it's a vetted implementation of universal
//! math, not a fingerprint-shaping framework.

use std::time::{SystemTime, UNIX_EPOCH};

use rustls_pki_types::{
    CertificateDer, ServerName, SignatureVerificationAlgorithm, TrustAnchor, UnixTime,
};
use webpki::{EndEntityCert, KeyUsage};

use crate::error::{Error, Result};
use crate::handshake::server_messages::Certificate;
use crate::protocol::SignatureScheme;

// All ECDSA curve × hash combinations that production browsers
// (Chrome, Firefox, Safari) actually accept, plus the RSA and Ed25519
// schemes those browsers accept. Restricting ECDSA to "key curve must
// match hash size" is over-strict: real chains in the wild (e.g.
// TikTok's CDN edge) sign a P-384 key with SHA-256 because RFC 5480
// only constrains the *signature*, not the parent key. Production
// browsers therefore enumerate every combination and so do we.
static SUPPORTED_SIG_ALGS: &[&dyn SignatureVerificationAlgorithm] = &[
    webpki::aws_lc_rs::ECDSA_P256_SHA256,
    webpki::aws_lc_rs::ECDSA_P256_SHA384,
    webpki::aws_lc_rs::ECDSA_P256_SHA512,
    webpki::aws_lc_rs::ECDSA_P384_SHA256,
    webpki::aws_lc_rs::ECDSA_P384_SHA384,
    webpki::aws_lc_rs::ECDSA_P384_SHA512,
    webpki::aws_lc_rs::ECDSA_P521_SHA256,
    webpki::aws_lc_rs::ECDSA_P521_SHA384,
    webpki::aws_lc_rs::ECDSA_P521_SHA512,
    webpki::aws_lc_rs::RSA_PSS_2048_8192_SHA256_LEGACY_KEY,
    webpki::aws_lc_rs::RSA_PSS_2048_8192_SHA384_LEGACY_KEY,
    webpki::aws_lc_rs::RSA_PSS_2048_8192_SHA512_LEGACY_KEY,
    webpki::aws_lc_rs::RSA_PKCS1_2048_8192_SHA256,
    webpki::aws_lc_rs::RSA_PKCS1_2048_8192_SHA384,
    webpki::aws_lc_rs::RSA_PKCS1_2048_8192_SHA512,
    webpki::aws_lc_rs::RSA_PKCS1_2048_8192_SHA256_ABSENT_PARAMS,
    webpki::aws_lc_rs::RSA_PKCS1_2048_8192_SHA384_ABSENT_PARAMS,
    webpki::aws_lc_rs::RSA_PKCS1_2048_8192_SHA512_ABSENT_PARAMS,
    webpki::aws_lc_rs::RSA_PKCS1_3072_8192_SHA384,
    webpki::aws_lc_rs::ED25519,
];

/// Map a TLS SignatureScheme (used in CertificateVerify and
/// ServerKeyExchange) to the matching webpki signature-verification
/// algorithm. Public so the TLS 1.2 ServerKeyExchange verifier can
/// reuse the same code path.
pub fn certificate_verify_algorithm(
    scheme: SignatureScheme,
) -> Option<&'static dyn SignatureVerificationAlgorithm> {
    use webpki::aws_lc_rs as alg;
    match scheme {
        SignatureScheme::EcdsaSecp256r1Sha256 => Some(alg::ECDSA_P256_SHA256),
        SignatureScheme::EcdsaSecp384r1Sha384 => Some(alg::ECDSA_P384_SHA384),
        SignatureScheme::EcdsaSecp521r1Sha512 => Some(alg::ECDSA_P521_SHA512),
        SignatureScheme::RsaPssRsaeSha256 => Some(alg::RSA_PSS_2048_8192_SHA256_LEGACY_KEY),
        SignatureScheme::RsaPssRsaeSha384 => Some(alg::RSA_PSS_2048_8192_SHA384_LEGACY_KEY),
        SignatureScheme::RsaPssRsaeSha512 => Some(alg::RSA_PSS_2048_8192_SHA512_LEGACY_KEY),
        SignatureScheme::RsaPssPssSha256 => Some(alg::RSA_PSS_2048_8192_SHA256_LEGACY_KEY),
        SignatureScheme::RsaPssPssSha384 => Some(alg::RSA_PSS_2048_8192_SHA384_LEGACY_KEY),
        SignatureScheme::RsaPssPssSha512 => Some(alg::RSA_PSS_2048_8192_SHA512_LEGACY_KEY),
        SignatureScheme::RsaPkcs1Sha256 => Some(alg::RSA_PKCS1_2048_8192_SHA256),
        SignatureScheme::RsaPkcs1Sha384 => Some(alg::RSA_PKCS1_2048_8192_SHA384),
        SignatureScheme::RsaPkcs1Sha512 => Some(alg::RSA_PKCS1_2048_8192_SHA512),
        SignatureScheme::Ed25519 => Some(alg::ED25519),
        _ => None,
    }
}

/// For TLS 1.2 ServerKeyExchange signatures the wire encodes
/// `SignatureAndHashAlgorithm` (hash + sig type) — *not* the curve.
/// The signing curve is determined entirely by the leaf certificate
/// SPKI. Real-world chains routinely combine a hash size with a
/// "wrong" curve (BBC's edge signs a P-256 key with SHA-384, TikTok
/// signs a P-384 key with SHA-256). webpki's per-curve verifier
/// rejects these as `UnsupportedSignatureAlgorithmForPublicKeyContext`
/// when we pick the verifier from the (TLS 1.3-flavoured)
/// SignatureScheme alone. This helper returns every (curve, hash)
/// pair that matches the *hash* component of the scheme, so the TLS
/// 1.2 verifier can try each curve until one matches the leaf key.
static ECDSA_SHA256_CURVES: &[&dyn SignatureVerificationAlgorithm] = &[
    webpki::aws_lc_rs::ECDSA_P256_SHA256,
    webpki::aws_lc_rs::ECDSA_P384_SHA256,
    webpki::aws_lc_rs::ECDSA_P521_SHA256,
];

static ECDSA_SHA384_CURVES: &[&dyn SignatureVerificationAlgorithm] = &[
    webpki::aws_lc_rs::ECDSA_P256_SHA384,
    webpki::aws_lc_rs::ECDSA_P384_SHA384,
    webpki::aws_lc_rs::ECDSA_P521_SHA384,
];

static ECDSA_SHA512_CURVES: &[&dyn SignatureVerificationAlgorithm] = &[
    webpki::aws_lc_rs::ECDSA_P256_SHA512,
    webpki::aws_lc_rs::ECDSA_P384_SHA512,
    webpki::aws_lc_rs::ECDSA_P521_SHA512,
];

/// All ECDSA curve verifiers that share the hash component of the
/// given TLS 1.2 SignatureScheme. The caller tries each in turn until
/// one matches the leaf SPKI curve.
pub fn tls12_ecdsa_verifiers_for_scheme(
    scheme: SignatureScheme,
) -> &'static [&'static dyn SignatureVerificationAlgorithm] {
    match scheme {
        SignatureScheme::EcdsaSecp256r1Sha256 => ECDSA_SHA256_CURVES,
        SignatureScheme::EcdsaSecp384r1Sha384 => ECDSA_SHA384_CURVES,
        SignatureScheme::EcdsaSecp521r1Sha512 => ECDSA_SHA512_CURVES,
        _ => &[],
    }
}

/// Verify a server certificate chain for a hostname, without checking
/// a separate signature alongside it. Used by the TLS 1.2 client
/// when the ServerKeyExchange signature is verified separately.
pub fn verify_chain_for_host(chain_der: &[Vec<u8>], server_name: &str) -> Result<()> {
    let leaf_bytes = chain_der
        .first()
        .ok_or_else(|| Error::protocol("Certificate", "empty certificate chain"))?;
    let leaf_der = CertificateDer::from(leaf_bytes.as_slice());
    let leaf = EndEntityCert::try_from(&leaf_der)
        .map_err(|e| Error::protocol("Certificate", format!("leaf cert parse failed: {e:?}")))?;

    let intermediates: Vec<CertificateDer<'_>> = chain_der
        .iter()
        .skip(1)
        .map(|bytes| CertificateDer::from(bytes.as_slice()))
        .collect();

    let trust_anchors: Vec<TrustAnchor<'static>> = webpki_roots::TLS_SERVER_ROOTS.to_vec();

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| Error::protocol("Certificate", format!("system clock invalid: {e}")))?;
    let now = UnixTime::since_unix_epoch(now);

    leaf.verify_for_usage(
        SUPPORTED_SIG_ALGS,
        &trust_anchors,
        &intermediates,
        now,
        KeyUsage::server_auth(),
        None,
        None,
    )
    .map_err(|e| Error::protocol("Certificate", format!("chain verification failed: {e:?}")))?;

    let server_name_owned = ServerName::try_from(server_name).map_err(|e| {
        Error::protocol(
            "Certificate",
            format!("server name {server_name:?} not a valid DNS name: {e}"),
        )
    })?;
    leaf.verify_is_valid_for_subject_name(&server_name_owned)
        .map_err(|e| {
            Error::protocol(
                "Certificate",
                format!("server name {server_name:?} not present in cert: {e:?}"),
            )
        })?;
    Ok(())
}

/// Verify a TLS 1.3 server Certificate + CertificateVerify in one
/// pass.
///
/// This rolls path validation, hostname matching, and the
/// CertificateVerify signature check into a single function so the
/// caller can hand us a [`Certificate`] (which owns its bytes) plus
/// the CV signature without having to keep a parsed leaf cert
/// alive across multiple state-machine steps. That works around the
/// awkward lifetime that `EndEntityCert<'_>` would otherwise force
/// upstream.
pub fn verify_server_chain_and_signature(
    cert: &Certificate,
    server_name: &str,
    cv_scheme: SignatureScheme,
    cv_signed_data: &[u8],
    cv_signature: &[u8],
) -> Result<()> {
    let leaf_entry = cert
        .certificate_list
        .first()
        .ok_or_else(|| Error::protocol("Certificate", "empty certificate chain"))?;
    let leaf_der = CertificateDer::from(leaf_entry.cert_data.as_slice());
    let leaf = EndEntityCert::try_from(&leaf_der)
        .map_err(|e| Error::protocol("Certificate", format!("leaf cert parse failed: {e:?}")))?;

    let intermediates: Vec<CertificateDer<'_>> = cert
        .certificate_list
        .iter()
        .skip(1)
        .map(|entry| CertificateDer::from(entry.cert_data.as_slice()))
        .collect();

    let trust_anchors: Vec<TrustAnchor<'static>> = webpki_roots::TLS_SERVER_ROOTS.to_vec();

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| Error::protocol("Certificate", format!("system clock invalid: {e}")))?;
    let now = UnixTime::since_unix_epoch(now);

    leaf.verify_for_usage(
        SUPPORTED_SIG_ALGS,
        &trust_anchors,
        &intermediates,
        now,
        KeyUsage::server_auth(),
        None,
        None,
    )
    .map_err(|e| Error::protocol("Certificate", format!("chain verification failed: {e:?}")))?;

    let server_name_owned = ServerName::try_from(server_name).map_err(|e| {
        Error::protocol(
            "Certificate",
            format!("server name {server_name:?} not a valid DNS name: {e}"),
        )
    })?;
    leaf.verify_is_valid_for_subject_name(&server_name_owned)
        .map_err(|e| {
            Error::protocol(
                "Certificate",
                format!("server name {server_name:?} not present in cert: {e:?}"),
            )
        })?;

    let cv_alg = certificate_verify_algorithm(cv_scheme).ok_or_else(|| {
        Error::protocol(
            "CertificateVerify",
            format!("unsupported signature scheme {cv_scheme:?}"),
        )
    })?;
    leaf.verify_signature(cv_alg, cv_signed_data, cv_signature)
        .map_err(|e| {
            Error::protocol(
                "CertificateVerify",
                format!("signature verification failed: {e:?}"),
            )
        })?;
    Ok(())
}
