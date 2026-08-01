//! Core TLS protocol enumerations.
//!
//! Every value in this module is encoded as a fixed-width unsigned
//! integer on the wire (RFC 8446). We treat the wire form (`u8`/`u16`)
//! as the source of truth and keep typed variants alongside an
//! escape hatch (`Unknown(raw)`) so we can re-emit GREASE values and
//! other unrecognised registry entries verbatim. Reserialising a
//! parsed `ClientHello` therefore produces byte-identical output —
//! a property we lean on heavily for fingerprint stability.

use crate::wire::{Decoder, Encoder};

macro_rules! protocol_u16_enum {
    (
        $(#[$meta:meta])*
        pub enum $name:ident {
            $(
                $(#[$variant_meta:meta])*
                $variant:ident = $value:expr,
            )*
        }
    ) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum $name {
            $(
                $(#[$variant_meta])*
                $variant,
            )*
            /// Wire value not enumerated above (typically GREASE or a
            /// new-since-spec entry). The raw `u16` is preserved
            /// verbatim so re-encoding is byte-stable.
            Unknown(u16),
        }

        impl $name {
            /// Wire-level u16 representation.
            pub fn as_u16(self) -> u16 {
                match self {
                    $(Self::$variant => $value,)*
                    Self::Unknown(raw) => raw,
                }
            }

            /// Map a raw u16 to a typed variant, falling back to
            /// `Unknown` for anything outside the well-known set.
            pub fn from_u16(value: u16) -> Self {
                match value {
                    $($value => Self::$variant,)*
                    other => Self::Unknown(other),
                }
            }

            /// Encode the value to the given encoder as a u16.
            pub fn encode(self, enc: &mut Encoder) {
                enc.put_u16(self.as_u16());
            }

            /// Decode a u16 from the given decoder into a typed variant.
            pub fn decode(dec: &mut Decoder<'_>) -> crate::Result<Self> {
                Ok(Self::from_u16(dec.read_u16()?))
            }
        }
    };
}

/// TLS record content type. Lives at the start of every TLSPlaintext
/// (RFC 8446 §5.1). Values come from the IANA TLS ContentType
/// registry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ContentType {
    /// Legacy TLS 1.2 ChangeCipherSpec record. Sent for compatibility
    /// with middleboxes that expect the TLS 1.2 framing dance during
    /// the TLS 1.3 handshake.
    ChangeCipherSpec,
    /// Alert record.
    Alert,
    /// Handshake message.
    Handshake,
    /// Application data.
    ApplicationData,
    /// Wire value outside the known set.
    Unknown(u8),
}

impl ContentType {
    /// Wire-level u8 representation.
    pub fn as_u8(self) -> u8 {
        match self {
            Self::ChangeCipherSpec => 20,
            Self::Alert => 21,
            Self::Handshake => 22,
            Self::ApplicationData => 23,
            Self::Unknown(raw) => raw,
        }
    }

    /// Map a raw u8 to a typed variant.
    pub fn from_u8(value: u8) -> Self {
        match value {
            20 => Self::ChangeCipherSpec,
            21 => Self::Alert,
            22 => Self::Handshake,
            23 => Self::ApplicationData,
            other => Self::Unknown(other),
        }
    }
}

/// TLS protocol version. ClientHello.legacy_version is always
/// `TLS 1.2`; the actual negotiated version travels in the
/// `supported_versions` extension (RFC 8446 §4.2.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProtocolVersion {
    /// SSL 3.0 (legacy).
    Ssl30,
    /// TLS 1.0 (legacy).
    Tls10,
    /// TLS 1.1 (legacy).
    Tls11,
    /// TLS 1.2.
    Tls12,
    /// TLS 1.3.
    Tls13,
    /// Wire value outside the known set.
    Unknown(u16),
}

impl ProtocolVersion {
    /// Wire-level u16 representation.
    pub fn as_u16(self) -> u16 {
        match self {
            Self::Ssl30 => 0x0300,
            Self::Tls10 => 0x0301,
            Self::Tls11 => 0x0302,
            Self::Tls12 => 0x0303,
            Self::Tls13 => 0x0304,
            Self::Unknown(raw) => raw,
        }
    }

    /// Map a raw u16 to a typed variant.
    pub fn from_u16(value: u16) -> Self {
        match value {
            0x0300 => Self::Ssl30,
            0x0301 => Self::Tls10,
            0x0302 => Self::Tls11,
            0x0303 => Self::Tls12,
            0x0304 => Self::Tls13,
            other => Self::Unknown(other),
        }
    }
}

/// TLS handshake message type (RFC 8446 §4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HandshakeType {
    /// HelloRequest (TLS 1.2 only).
    HelloRequest,
    /// ClientHello.
    ClientHello,
    /// ServerHello.
    ServerHello,
    /// HelloVerifyRequest (DTLS).
    HelloVerifyRequest,
    /// NewSessionTicket.
    NewSessionTicket,
    /// EndOfEarlyData.
    EndOfEarlyData,
    /// EncryptedExtensions.
    EncryptedExtensions,
    /// Certificate.
    Certificate,
    /// ServerKeyExchange (TLS 1.2 only).
    ServerKeyExchange,
    /// CertificateRequest.
    CertificateRequest,
    /// ServerHelloDone (TLS 1.2 only).
    ServerHelloDone,
    /// CertificateVerify.
    CertificateVerify,
    /// ClientKeyExchange (TLS 1.2 only).
    ClientKeyExchange,
    /// Finished.
    Finished,
    /// CertificateUrl (legacy).
    CertificateUrl,
    /// CertificateStatus (legacy OCSP stapling).
    CertificateStatus,
    /// SupplementalData (legacy).
    SupplementalData,
    /// KeyUpdate.
    KeyUpdate,
    /// CompressedCertificate (RFC 8879).
    CompressedCertificate,
    /// MessageHash (used inside the transcript hash).
    MessageHash,
    /// Wire value outside the known set.
    Unknown(u8),
}

impl HandshakeType {
    /// Wire-level u8 representation.
    pub fn as_u8(self) -> u8 {
        match self {
            Self::HelloRequest => 0,
            Self::ClientHello => 1,
            Self::ServerHello => 2,
            Self::HelloVerifyRequest => 3,
            Self::NewSessionTicket => 4,
            Self::EndOfEarlyData => 5,
            Self::EncryptedExtensions => 8,
            Self::Certificate => 11,
            Self::ServerKeyExchange => 12,
            Self::CertificateRequest => 13,
            Self::ServerHelloDone => 14,
            Self::CertificateVerify => 15,
            Self::ClientKeyExchange => 16,
            Self::Finished => 20,
            Self::CertificateUrl => 21,
            Self::CertificateStatus => 22,
            Self::SupplementalData => 23,
            Self::KeyUpdate => 24,
            Self::CompressedCertificate => 25,
            Self::MessageHash => 254,
            Self::Unknown(raw) => raw,
        }
    }

    /// Map a raw u8 to a typed variant.
    pub fn from_u8(value: u8) -> Self {
        match value {
            0 => Self::HelloRequest,
            1 => Self::ClientHello,
            2 => Self::ServerHello,
            3 => Self::HelloVerifyRequest,
            4 => Self::NewSessionTicket,
            5 => Self::EndOfEarlyData,
            8 => Self::EncryptedExtensions,
            11 => Self::Certificate,
            12 => Self::ServerKeyExchange,
            13 => Self::CertificateRequest,
            14 => Self::ServerHelloDone,
            15 => Self::CertificateVerify,
            16 => Self::ClientKeyExchange,
            20 => Self::Finished,
            21 => Self::CertificateUrl,
            22 => Self::CertificateStatus,
            23 => Self::SupplementalData,
            24 => Self::KeyUpdate,
            25 => Self::CompressedCertificate,
            254 => Self::MessageHash,
            other => Self::Unknown(other),
        }
    }
}

protocol_u16_enum! {
    /// IANA TLS Cipher Suites registry. Includes both the TLS 1.3
    /// AEAD-only cipher suites and the legacy TLS 1.2 ECDHE-RSA /
    /// ECDHE-ECDSA suites Chrome offers for server compatibility.
    pub enum CipherSuite {
        /// TLS_AES_128_GCM_SHA256 (TLS 1.3).
        TlsAes128GcmSha256 = 0x1301,
        /// TLS_AES_256_GCM_SHA384 (TLS 1.3).
        TlsAes256GcmSha384 = 0x1302,
        /// TLS_CHACHA20_POLY1305_SHA256 (TLS 1.3).
        TlsChacha20Poly1305Sha256 = 0x1303,

        /// TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256.
        TlsEcdheEcdsaAes128GcmSha256 = 0xC02B,
        /// TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256.
        TlsEcdheRsaAes128GcmSha256 = 0xC02F,
        /// TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384.
        TlsEcdheEcdsaAes256GcmSha384 = 0xC02C,
        /// TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384.
        TlsEcdheRsaAes256GcmSha384 = 0xC030,
        /// TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256.
        TlsEcdheEcdsaChacha20Poly1305 = 0xCCA9,
        /// TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256.
        TlsEcdheRsaChacha20Poly1305 = 0xCCA8,

        /// TLS_RSA_WITH_AES_128_GCM_SHA256 (RSA key exchange, legacy).
        TlsRsaAes128GcmSha256 = 0x009C,
        /// TLS_RSA_WITH_AES_256_GCM_SHA384.
        TlsRsaAes256GcmSha384 = 0x009D,
        /// TLS_RSA_WITH_AES_128_CBC_SHA.
        TlsRsaAes128CbcSha = 0x002F,
        /// TLS_RSA_WITH_AES_256_CBC_SHA.
        TlsRsaAes256CbcSha = 0x0035,

        /// TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA.
        TlsEcdheRsaAes128CbcSha = 0xC013,
        /// TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA.
        TlsEcdheRsaAes256CbcSha = 0xC014,
    }
}

protocol_u16_enum! {
    /// IANA TLS Supported Groups registry (RFC 8422, RFC 8446).
    /// The set Chrome offers in 2026 mixes X25519, the NIST primes,
    /// and post-quantum hybrid groups.
    pub enum NamedGroup {
        /// secp256r1 / NIST P-256.
        Secp256r1 = 0x0017,
        /// secp384r1 / NIST P-384.
        Secp384r1 = 0x0018,
        /// secp521r1 / NIST P-521.
        Secp521r1 = 0x0019,
        /// x25519.
        X25519 = 0x001D,
        /// x448.
        X448 = 0x001E,
        /// X25519 + Kyber768 hybrid (post-quantum).
        X25519Kyber768Draft00 = 0x6399,
        /// X25519 + ML-KEM 768 hybrid (post-quantum, RFC 9794).
        X25519MlKem768 = 0x11EC,
        /// ffdhe2048.
        Ffdhe2048 = 0x0100,
        /// ffdhe3072.
        Ffdhe3072 = 0x0101,
        /// ffdhe4096.
        Ffdhe4096 = 0x0102,
    }
}

protocol_u16_enum! {
    /// IANA TLS SignatureScheme registry (RFC 8446 §4.2.3).
    pub enum SignatureScheme {
        /// ecdsa_sha1 — legacy; Chrome only emits this inside the
        /// `delegated_credentials` body (not `signature_algorithms`).
        EcdsaSha1 = 0x0203,
        /// ecdsa_secp256r1_sha256.
        EcdsaSecp256r1Sha256 = 0x0403,
        /// ecdsa_secp384r1_sha384.
        EcdsaSecp384r1Sha384 = 0x0503,
        /// ecdsa_secp521r1_sha512.
        EcdsaSecp521r1Sha512 = 0x0603,
        /// rsa_pss_rsae_sha256.
        RsaPssRsaeSha256 = 0x0804,
        /// rsa_pss_rsae_sha384.
        RsaPssRsaeSha384 = 0x0805,
        /// rsa_pss_rsae_sha512.
        RsaPssRsaeSha512 = 0x0806,
        /// rsa_pss_pss_sha256.
        RsaPssPssSha256 = 0x0809,
        /// rsa_pss_pss_sha384.
        RsaPssPssSha384 = 0x080A,
        /// rsa_pss_pss_sha512.
        RsaPssPssSha512 = 0x080B,
        /// rsa_pkcs1_sha256.
        RsaPkcs1Sha256 = 0x0401,
        /// rsa_pkcs1_sha384.
        RsaPkcs1Sha384 = 0x0501,
        /// rsa_pkcs1_sha512.
        RsaPkcs1Sha512 = 0x0601,
        /// ed25519.
        Ed25519 = 0x0807,
        /// ed448.
        Ed448 = 0x0808,
    }
}

protocol_u16_enum! {
    /// IANA TLS ExtensionType registry. The order in which Chrome
    /// emits extensions is itself part of the JA3/JA4 fingerprint,
    /// so callers always control extension ordering directly via
    /// the [`crate::profile::ChromeProfile`] vector — these enum
    /// values are only for typed identification.
    pub enum ExtensionType {
        /// server_name (RFC 6066).
        ServerName = 0x0000,
        /// max_fragment_length.
        MaxFragmentLength = 0x0001,
        /// status_request (OCSP).
        StatusRequest = 0x0005,
        /// supported_groups (RFC 8422).
        SupportedGroups = 0x000A,
        /// ec_point_formats.
        EcPointFormats = 0x000B,
        /// signature_algorithms (RFC 5246, RFC 8446).
        SignatureAlgorithms = 0x000D,
        /// use_srtp.
        UseSrtp = 0x000E,
        /// heartbeat.
        Heartbeat = 0x000F,
        /// application_layer_protocol_negotiation (RFC 7301).
        Alpn = 0x0010,
        /// signed_certificate_timestamp (RFC 6962).
        SignedCertificateTimestamp = 0x0012,
        /// padding (RFC 7685).
        Padding = 0x0015,
        /// extended_master_secret (RFC 7627).
        ExtendedMasterSecret = 0x0017,
        /// delegated_credentials (RFC 9345). Current stable Chrome on
        /// desktop does **not** send this extension in its ClientHello —
        /// external captures (FoxIO JA4 database, refraction-networking
        /// utls #397) show no 0x0022 — so emitting it is itself a
        /// fake-Chrome tell. Kept in the registry only so we can parse
        /// or replay peers that do send it.
        DelegatedCredentials = 0x0022,
        /// compress_certificate (RFC 8879).
        CompressCertificate = 0x001B,
        /// record_size_limit (RFC 8449).
        RecordSizeLimit = 0x001C,
        /// session_ticket (RFC 5077).
        SessionTicket = 0x0023,
        /// pre_shared_key (RFC 8446).
        PreSharedKey = 0x0029,
        /// early_data (RFC 8446).
        EarlyData = 0x002A,
        /// supported_versions (RFC 8446).
        SupportedVersions = 0x002B,
        /// cookie (RFC 8446).
        Cookie = 0x002C,
        /// psk_key_exchange_modes (RFC 8446).
        PskKeyExchangeModes = 0x002D,
        /// certificate_authorities.
        CertificateAuthorities = 0x002F,
        /// post_handshake_auth.
        PostHandshakeAuth = 0x0031,
        /// signature_algorithms_cert.
        SignatureAlgorithmsCert = 0x0032,
        /// key_share (RFC 8446).
        KeyShare = 0x0033,
        /// trust_anchors / TLS trust anchor identifiers
        /// (draft-ietf-tls-trust-anchor-ids, codepoint 0xCA34). Default
        /// stable Chrome 141+ sends this with an EMPTY body in the
        /// ClientHello. Its presence is what makes the JA4 extension
        /// count 17 (`t13d1517h2`) and contributes `ca34` to the sorted
        /// JA4 extension list.
        TrustAnchors = 0xCA34,
        /// application_settings (Chrome's "ALPS", draft-vvv-tls-alps).
        /// Chrome 96 → Chrome 132 used this codepoint. Chrome 133
        /// renamed to ApplicationSettingsNew (0x44CD).
        ApplicationSettings = 0x4469,
        /// application_settings_new (Chrome 133+). Same wire shape
        /// as ApplicationSettings but a different IANA-unassigned
        /// codepoint. PerimeterX, Akamai, and DataDome flag the old
        /// codepoint on traffic claiming UA Chrome/133+.
        ApplicationSettingsNew = 0x44CD,
        /// encrypted_client_hello (draft-ietf-tls-esni).
        EncryptedClientHello = 0xFE0D,
        /// renegotiation_info (RFC 5746).
        RenegotiationInfo = 0xFF01,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cipher_suite_round_trips_unknown() {
        let raw = 0xBEEF;
        let cs = CipherSuite::from_u16(raw);
        assert!(matches!(cs, CipherSuite::Unknown(0xBEEF)));
        assert_eq!(cs.as_u16(), raw);
    }

    #[test]
    fn cipher_suite_round_trips_known() {
        let cs = CipherSuite::TlsAes128GcmSha256;
        assert_eq!(cs.as_u16(), 0x1301);
        assert_eq!(
            CipherSuite::from_u16(0x1301),
            CipherSuite::TlsAes128GcmSha256
        );
    }

    #[test]
    fn extension_type_keeps_grease_values_intact() {
        let raw = 0x0A0A; // GREASE value
        let ext = ExtensionType::from_u16(raw);
        assert!(matches!(ext, ExtensionType::Unknown(0x0A0A)));
        assert_eq!(ext.as_u16(), raw);
    }

    #[test]
    fn protocol_version_from_u16_handles_legacy_and_new() {
        assert_eq!(ProtocolVersion::from_u16(0x0303), ProtocolVersion::Tls12);
        assert_eq!(ProtocolVersion::from_u16(0x0304), ProtocolVersion::Tls13);
        assert_eq!(
            ProtocolVersion::from_u16(0xABCD),
            ProtocolVersion::Unknown(0xABCD)
        );
    }

    #[test]
    fn handshake_type_round_trips() {
        assert_eq!(HandshakeType::ClientHello.as_u8(), 1);
        assert_eq!(HandshakeType::from_u8(1), HandshakeType::ClientHello);
        assert_eq!(HandshakeType::from_u8(99), HandshakeType::Unknown(99));
        assert_eq!(HandshakeType::Unknown(99).as_u8(), 99);
    }

    #[test]
    fn content_type_round_trips() {
        assert_eq!(ContentType::Handshake.as_u8(), 22);
        assert_eq!(ContentType::from_u8(22), ContentType::Handshake);
        assert_eq!(ContentType::from_u8(99), ContentType::Unknown(99));
    }
}
