//! Browser fingerprint data structures
//!
//! This module contains all the types needed to define a complete browser fingerprint,
//! including TLS, HTTP/2, and HTTP header configurations.

pub mod database;
mod types;

use rand::Rng;

pub use types::*;

/// A complete browser fingerprint containing TLS, HTTP/2, and HTTP header configurations.
#[derive(Clone, Debug)]
pub struct BrowserFingerprint {
    pub name: String,
    pub version: String,
    pub tls: TlsFingerprint,
    pub http2: Http2Fingerprint,
    pub headers: Vec<(String, String)>,
}

impl BrowserFingerprint {
    pub fn new(
        name: impl Into<String>,
        version: impl Into<String>,
        tls: TlsFingerprint,
        http2: Http2Fingerprint,
        headers: Vec<(String, String)>,
    ) -> Self {
        Self {
            name: name.into(),
            version: version.into(),
            tls,
            http2,
            headers,
        }
    }

    pub fn generate_multipart_boundary(&self) -> String {
        match self.name.as_str() {
            "Chrome" => {
                const CHARS: &[u8] =
                    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
                let mut rng = rand::rng();
                let suffix: String = (0..16)
                    .map(|_| CHARS[rng.random_range(0..CHARS.len())] as char)
                    .collect();
                format!("----WebKitFormBoundary{suffix}")
            }
            "Firefox" => {
                let mut rng = rand::rng();
                let a: u64 = rng.random();
                let b: u64 = rng.random();
                format!("----geckoformboundary{a:x}{b:x}")
            }
            "OkHttp" => uuid::Uuid::new_v4().to_string(),
            _ => default_multipart_boundary(),
        }
    }
}

pub fn default_multipart_boundary() -> String {
    let mut rng = rand::rng();
    let suffix: String = (0..16)
        .map(|_| rng.random_range(0u8..10).to_string())
        .collect();
    format!("----formdata-impit-{suffix}")
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct TlsFingerprint {
    pub cipher_suites: Vec<CipherSuite>,
    pub key_exchange_groups: Vec<KeyExchangeGroup>,
    pub signature_algorithms: Vec<SignatureAlgorithm>,
    pub extensions: TlsExtensions,
    pub ech_config: Option<EchConfig>,
    pub alpn_protocols: Vec<Vec<u8>>,
}

impl TlsFingerprint {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        cipher_suites: Vec<CipherSuite>,
        key_exchange_groups: Vec<KeyExchangeGroup>,
        signature_algorithms: Vec<SignatureAlgorithm>,
        extensions: TlsExtensions,
        ech_config: Option<EchConfig>,
        alpn_protocols: Vec<Vec<u8>>,
    ) -> Self {
        Self {
            cipher_suites,
            key_exchange_groups,
            signature_algorithms,
            extensions,
            ech_config,
            alpn_protocols,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Http2Fingerprint {
    pub pseudo_header_order: Vec<String>,
    pub initial_stream_window_size: Option<u32>,
    pub initial_connection_window_size: Option<u32>,
    pub max_header_list_size: Option<u32>,
    /// When true, the patched h2 fork emits HEADER_TABLE_SIZE=65536 and
    /// suppresses hyper's default MAX_FRAME_SIZE=16384 to match Chrome
    /// 146+ SETTINGS layout.
    pub chrome_settings: bool,
    /// When true (Chrome 146 only), also emit the per-connection random
    /// unknown-ID GREASE SETTINGS entry that Chrome 146 sends. Chrome 147
    /// removed this entry, so that profile sets this field to false while
    /// keeping `chrome_settings: true`.
    pub chrome_grease_setting: bool,
}

impl Default for Http2Fingerprint {
    fn default() -> Self {
        Self {
            pseudo_header_order: Vec::new(),
            initial_stream_window_size: None,
            initial_connection_window_size: None,
            max_header_list_size: None,
            chrome_settings: false,
            chrome_grease_setting: false,
        }
    }
}

/// TLS extensions configuration.
#[derive(Clone, Debug, Hash, Eq, PartialEq)]
pub struct TlsExtensions {
    pub server_name: bool,
    pub status_request: bool,
    pub supported_groups: bool,
    pub signature_algorithms: bool,
    pub application_layer_protocol_negotiation: bool,
    pub signed_certificate_timestamp: bool,
    pub key_share: bool,
    pub psk_key_exchange_modes: bool,
    pub supported_versions: bool,
    pub compress_certificate: Option<Vec<CertificateCompressionAlgorithm>>,
    pub application_settings: bool,
    /// Use new ALPS codepoint (17613) instead of old (17513). Chrome 136+ uses new codepoint.
    pub use_new_alps_codepoint: bool,
    pub delegated_credentials: bool,
    pub record_size_limit: Option<u16>,
    pub extension_order: Vec<ExtensionType>,
    /// Whether to enable session tickets (TLS 1.2). Defaults to true.
    /// Set to false for browsers like Safari 18.0 that don't send session_ticket extension.
    pub session_ticket: bool,
    /// Whether to send padding extension (RFC7685).
    pub padding: bool,
    /// Whether to emit Chrome 146's "reserved-grease" extension (0xCA34) with
    /// a 2-byte `00 00` body. None = derive from `extension_order` (legacy
    /// behavior — emit if `ExtensionType::Grease` appears in the list).
    /// `Some(true)` = always emit; `Some(false)` = never emit.
    ///
    /// Chrome 146 emits 0xCA34. Chrome 147 dropped it. Use
    /// `.with_reserved_grease(false)` on Chrome 147+ profiles.
    pub reserved_grease: Option<bool>,
    /// Whether to emit the universal Chrome leading/trailing GREASE-pattern
    /// (0x?A?A) markers — one 0-byte extension at the head of the extension
    /// list and one 1-byte extension at the tail. Decoupled from the Chrome-
    /// 146-specific 0xCA34 above. None = infer (true if `extension_order`
    /// contains `ExtensionType::Grease` OR `reserved_grease` is `Some(true)`).
    /// Chrome 147+ profiles set `Some(true)` explicitly because they shuffle
    /// the entire extension list (empty `extension_order`) but still want
    /// the universal GREASE markers.
    pub pattern_grease: Option<bool>,
}

impl TlsExtensions {
    /// Creates a new TLS extensions configuration.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        server_name: bool,
        status_request: bool,
        supported_groups: bool,
        signature_algorithms: bool,
        application_layer_protocol_negotiation: bool,
        signed_certificate_timestamp: bool,
        key_share: bool,
        psk_key_exchange_modes: bool,
        supported_versions: bool,
        compress_certificate: Option<Vec<CertificateCompressionAlgorithm>>,
        application_settings: bool,
        delegated_credentials: bool,
        record_size_limit: Option<u16>,
        extension_order: Vec<ExtensionType>,
    ) -> Self {
        Self {
            server_name,
            status_request,
            supported_groups,
            signature_algorithms,
            application_layer_protocol_negotiation,
            signed_certificate_timestamp,
            key_share,
            psk_key_exchange_modes,
            supported_versions,
            compress_certificate,
            application_settings,
            use_new_alps_codepoint: false,
            delegated_credentials,
            record_size_limit,
            extension_order,
            session_ticket: true,
            padding: false,
            reserved_grease: None,
            pattern_grease: None,
        }
    }

    pub fn with_session_ticket(mut self, enabled: bool) -> Self {
        self.session_ticket = enabled;
        self
    }

    pub fn with_new_alps_codepoint(mut self, use_new: bool) -> Self {
        self.use_new_alps_codepoint = use_new;
        self
    }

    pub fn with_padding(mut self, enabled: bool) -> Self {
        self.padding = enabled;
        self
    }

    pub fn with_reserved_grease(mut self, enabled: bool) -> Self {
        self.reserved_grease = Some(enabled);
        self
    }

    pub fn with_pattern_grease(mut self, enabled: bool) -> Self {
        self.pattern_grease = Some(enabled);
        self
    }
}

/// ECH (Encrypted Client Hello) configuration.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct EchConfig {
    mode: EchMode,
    config_list: Option<Vec<u8>>,
}

impl EchConfig {
    /// Creates a new ECH configuration.
    pub fn new(mode: EchMode, config_list: Option<Vec<u8>>) -> Self {
        Self { mode, config_list }
    }

    /// Returns the ECH mode.
    pub fn mode(&self) -> &EchMode {
        &self.mode
    }

    /// Returns the ECH configuration list.
    pub fn config_list(&self) -> Option<&[u8]> {
        self.config_list.as_deref()
    }
}

/// ECH mode configuration.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum EchMode {
    /// ECH is disabled
    Disabled,
    /// ECH GREASE mode with specified HPKE suite
    Grease { hpke_suite: HpkeKemId },
    /// Real ECH with actual configuration
    Real,
}

impl TlsFingerprint {
    /// Converts this fingerprint to a rustls TlsFingerprint.
    pub fn to_rustls_fingerprint(&self) -> rustls::client::TlsFingerprint {
        use rustls::client::{
            FingerprintCertCompressionAlgorithm, FingerprintCipherSuite,
            FingerprintKeyExchangeGroup, FingerprintSignatureAlgorithm, TlsExtensionsConfig,
        };

        let cipher_suites: Vec<FingerprintCipherSuite> = self
            .cipher_suites
            .iter()
            .map(|cs| match cs {
                CipherSuite::TLS13_AES_128_GCM_SHA256 => {
                    FingerprintCipherSuite::TLS13_AES_128_GCM_SHA256
                }
                CipherSuite::TLS13_AES_256_GCM_SHA384 => {
                    FingerprintCipherSuite::TLS13_AES_256_GCM_SHA384
                }
                CipherSuite::TLS13_CHACHA20_POLY1305_SHA256 => {
                    FingerprintCipherSuite::TLS13_CHACHA20_POLY1305_SHA256
                }
                CipherSuite::TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256 => {
                    FingerprintCipherSuite::TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256
                }
                CipherSuite::TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256 => {
                    FingerprintCipherSuite::TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256
                }
                CipherSuite::TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384 => {
                    FingerprintCipherSuite::TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384
                }
                CipherSuite::TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384 => {
                    FingerprintCipherSuite::TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384
                }
                CipherSuite::TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256 => {
                    FingerprintCipherSuite::TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256
                }
                CipherSuite::TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256 => {
                    FingerprintCipherSuite::TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256
                }
                CipherSuite::TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA => {
                    FingerprintCipherSuite::TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA
                }
                CipherSuite::TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA => {
                    FingerprintCipherSuite::TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA
                }
                CipherSuite::TLS_RSA_WITH_AES_128_GCM_SHA256 => {
                    FingerprintCipherSuite::TLS_RSA_WITH_AES_128_GCM_SHA256
                }
                CipherSuite::TLS_RSA_WITH_AES_256_GCM_SHA384 => {
                    FingerprintCipherSuite::TLS_RSA_WITH_AES_256_GCM_SHA384
                }
                CipherSuite::TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA => {
                    FingerprintCipherSuite::TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA
                }
                CipherSuite::TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA => {
                    FingerprintCipherSuite::TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA
                }
                CipherSuite::TLS_RSA_WITH_AES_128_CBC_SHA => {
                    FingerprintCipherSuite::TLS_RSA_WITH_AES_128_CBC_SHA
                }
                CipherSuite::TLS_RSA_WITH_AES_256_CBC_SHA => {
                    FingerprintCipherSuite::TLS_RSA_WITH_AES_256_CBC_SHA
                }
                CipherSuite::Grease => FingerprintCipherSuite::Grease,
            })
            .collect();

        let key_exchange_groups: Vec<FingerprintKeyExchangeGroup> = self
            .key_exchange_groups
            .iter()
            .map(|kg| match kg {
                KeyExchangeGroup::X25519 => FingerprintKeyExchangeGroup::X25519,
                KeyExchangeGroup::X25519MLKEM768 => FingerprintKeyExchangeGroup::X25519MLKEM768,
                KeyExchangeGroup::Secp256r1 => FingerprintKeyExchangeGroup::Secp256r1,
                KeyExchangeGroup::Secp384r1 => FingerprintKeyExchangeGroup::Secp384r1,
                KeyExchangeGroup::Secp521r1 => FingerprintKeyExchangeGroup::Secp521r1,
                KeyExchangeGroup::Ffdhe2048 => FingerprintKeyExchangeGroup::Ffdhe2048,
                KeyExchangeGroup::Ffdhe3072 => FingerprintKeyExchangeGroup::Ffdhe3072,
                KeyExchangeGroup::Ffdhe4096 => FingerprintKeyExchangeGroup::Ffdhe4096,
                KeyExchangeGroup::Ffdhe6144 => FingerprintKeyExchangeGroup::Ffdhe6144,
                KeyExchangeGroup::Ffdhe8192 => FingerprintKeyExchangeGroup::Ffdhe8192,
                KeyExchangeGroup::Grease => FingerprintKeyExchangeGroup::Grease,
            })
            .collect();

        let signature_algorithms: Vec<FingerprintSignatureAlgorithm> = self
            .signature_algorithms
            .iter()
            .map(|sa| match sa {
                SignatureAlgorithm::EcdsaSecp256r1Sha256 => {
                    FingerprintSignatureAlgorithm::EcdsaSecp256r1Sha256
                }
                SignatureAlgorithm::EcdsaSecp384r1Sha384 => {
                    FingerprintSignatureAlgorithm::EcdsaSecp384r1Sha384
                }
                SignatureAlgorithm::EcdsaSecp521r1Sha512 => {
                    FingerprintSignatureAlgorithm::EcdsaSecp521r1Sha512
                }
                SignatureAlgorithm::RsaPssRsaSha256 => {
                    FingerprintSignatureAlgorithm::RsaPssRsaSha256
                }
                SignatureAlgorithm::RsaPssRsaSha384 => {
                    FingerprintSignatureAlgorithm::RsaPssRsaSha384
                }
                SignatureAlgorithm::RsaPssRsaSha512 => {
                    FingerprintSignatureAlgorithm::RsaPssRsaSha512
                }
                SignatureAlgorithm::RsaPkcs1Sha256 => FingerprintSignatureAlgorithm::RsaPkcs1Sha256,
                SignatureAlgorithm::RsaPkcs1Sha384 => FingerprintSignatureAlgorithm::RsaPkcs1Sha384,
                SignatureAlgorithm::RsaPkcs1Sha512 => FingerprintSignatureAlgorithm::RsaPkcs1Sha512,
                SignatureAlgorithm::RsaPkcs1Sha1 => FingerprintSignatureAlgorithm::RsaPkcs1Sha1,
                SignatureAlgorithm::Ed25519 => FingerprintSignatureAlgorithm::Ed25519,
                SignatureAlgorithm::Ed448 => FingerprintSignatureAlgorithm::Ed448,
                SignatureAlgorithm::EcdsaSha1Legacy => {
                    FingerprintSignatureAlgorithm::EcdsaSha1Legacy
                }
            })
            .collect();

        // Check if GREASE is needed based on extension order
        let has_grease = self
            .extensions
            .extension_order
            .iter()
            .any(|e| matches!(e, ExtensionType::Grease));

        use rustls::internal::msgs::enums::ExtensionType as RustlsExtType;

        let extension_order: Vec<RustlsExtType> = self
            .extensions
            .extension_order
            .iter()
            .filter_map(|ext| {
                match ext {
                    ExtensionType::ServerName => Some(RustlsExtType::ServerName),
                    ExtensionType::StatusRequest => Some(RustlsExtType::StatusRequest),
                    ExtensionType::SupportedGroups => Some(RustlsExtType::EllipticCurves),
                    ExtensionType::EcPointFormats => Some(RustlsExtType::ECPointFormats),
                    ExtensionType::SignatureAlgorithms => Some(RustlsExtType::SignatureAlgorithms),
                    ExtensionType::ApplicationLayerProtocolNegotiation => {
                        Some(RustlsExtType::ALProtocolNegotiation)
                    }
                    ExtensionType::SignedCertificateTimestamp => Some(RustlsExtType::SCT),
                    ExtensionType::KeyShare => Some(RustlsExtType::KeyShare),
                    ExtensionType::PskKeyExchangeModes => Some(RustlsExtType::PSKKeyExchangeModes),
                    ExtensionType::SupportedVersions => Some(RustlsExtType::SupportedVersions),
                    ExtensionType::CompressCertificate => Some(RustlsExtType::CompressCertificate),
                    ExtensionType::ApplicationSettings => Some(
                        if self.extensions.use_new_alps_codepoint {
                            RustlsExtType::ApplicationSettingsNew
                        } else {
                            RustlsExtType::ApplicationSettings
                        },
                    ),
                    ExtensionType::ExtendedMasterSecret => {
                        Some(RustlsExtType::ExtendedMasterSecret)
                    }
                    ExtensionType::SessionTicket => Some(RustlsExtType::SessionTicket),
                    ExtensionType::RenegotiationInfo => Some(RustlsExtType::RenegotiationInfo),
                    ExtensionType::Padding => Some(RustlsExtType::Padding),
                    ExtensionType::Grease => Some(RustlsExtType::ReservedGrease),
                    ExtensionType::EarlyData => Some(RustlsExtType::EarlyData),
                    ExtensionType::PostHandshakeAuth => Some(RustlsExtType::PostHandshakeAuth),
                    ExtensionType::SignatureAlgorithmsCert => {
                        Some(RustlsExtType::SignatureAlgorithmsCert)
                    }
                    // PreSharedKey is always last per TLS standard — it can't
                    // be in the extension order.
                    ExtensionType::PreSharedKey => None,
                    // ECH traditionally lives at the end (rustls default),
                    // but real Chrome 146/147 emit it at a specific
                    // mid-list position. Declaring it in `extension_order`
                    // tells rustls to use that position instead of the
                    // force-append-at-end fallback.
                    ExtensionType::EncryptedClientHello => {
                        Some(RustlsExtType::EncryptedClientHello)
                    }
                    // Skip types that don't map cleanly
                    _ => None,
                }
            })
            .collect();

        // Chrome 146 emits a special "reserved-grease" extension (0xCA34
        // with a `00 00` body) on top of the standard GREASE markers. Chrome
        // 147 dropped it. Honor an explicit per-profile flag if set;
        // otherwise fall back to the legacy heuristic (emit when
        // `ExtensionType::Grease` is in `extension_order`).
        let emit_reserved_grease = self.extensions.reserved_grease.unwrap_or(has_grease);

        // The standard leading/trailing GREASE-pattern (0x?A?A) markers are
        // universal Chrome behavior and decoupled from the 0xCA34 reserved-
        // GREASE extension. The per-profile `pattern_grease` flag overrides
        // any inference; otherwise we fall back to "emit if the profile
        // declared Grease in extension_order or opted into reserved_grease".
        let emit_pattern_grease = self
            .extensions
            .pattern_grease
            .unwrap_or(has_grease || emit_reserved_grease);

        let extensions_config = TlsExtensionsConfig {
            grease: emit_pattern_grease,
            reserved_grease_extension: emit_reserved_grease,
            signed_certificate_timestamp: self.extensions.signed_certificate_timestamp,
            application_settings: self.extensions.application_settings,
            use_new_alps_codepoint: self.extensions.use_new_alps_codepoint,
            delegated_credentials: self.extensions.delegated_credentials,
            record_size_limit: self.extensions.record_size_limit,
            renegotiation_info: true, // Common for both browsers
            padding: self.extensions.padding,
            supported_versions: self.extensions.supported_versions,
            extension_order,
        };

        let cert_compression = self.extensions.compress_certificate.clone().map(|algos| {
            algos
                .iter()
                .map(|alg| match alg {
                    CertificateCompressionAlgorithm::Zlib => {
                        FingerprintCertCompressionAlgorithm::Zlib
                    }
                    CertificateCompressionAlgorithm::Brotli => {
                        FingerprintCertCompressionAlgorithm::Brotli
                    }
                    CertificateCompressionAlgorithm::Zstd => {
                        FingerprintCertCompressionAlgorithm::Zstd
                    }
                })
                .collect()
        });

        rustls::client::TlsFingerprint::new(
            cipher_suites,
            key_exchange_groups,
            signature_algorithms,
            extensions_config,
            self.alpn_protocols.clone(),
            cert_compression,
        )
    }
}
