//! Browser profile presets.
//!
//! A profile fully specifies the *structure* of an outgoing
//! ClientHello — cipher list, extension set, supported groups,
//! signature schemes, ALPS, ALPN, padding policy — without the
//! per-connection randomness (random nonce, session id, ephemeral
//! key shares, GREASE allocation, extension permutation seed).
//! Those high-entropy inputs come from the state-machine layer
//! when it builds an actual handshake, which keeps the profile
//! itself deterministic and easy to test.
//!
//! Modern Chrome (≥ M110) randomises extension order per
//! connection in BoringSSL, with the constraint that
//! `pre_shared_key`, when present, must always be last (RFC 8446
//! §4.2.11). We mirror that behaviour: `shuffle_extensions = true`
//! permutes the middle extensions using a deterministic seed,
//! while the padding extension (if any) always stays last so the
//! 512-byte alignment stays correct.
//!
//! Tests pin every input — random, session id, key-share bytes,
//! shuffle seed — so we can assert byte-exact ClientHello output
//! against a reference.

use crate::extension::{
    EncryptedClientHelloGrease, Extension, ExtensionBody, KeyShareEntry, ServerName,
};
use crate::grease::{GreaseGenerator, GreaseSlots};
use crate::handshake::client_hello::ClientHello;
use crate::protocol::{CipherSuite, ExtensionType, NamedGroup, ProtocolVersion, SignatureScheme};
use crate::Result;

/// Whether the builder is producing the initial ClientHello or the
/// retry that follows a HelloRetryRequest. The two modes diverge in
/// places where RFC 8446 imposes constraints (currently just the
/// `key_share` GREASE entry).
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum BuildMode {
    /// Initial ClientHello (first one on a connection).
    Initial,
    /// Second ClientHello sent in response to a HelloRetryRequest.
    HrrRetry,
}

/// Inputs the state machine has to provide for every handshake.
///
/// All fields are required so there's no "default" that quietly
/// changes the fingerprint surface from one call site to another.
#[derive(Debug, Clone)]
pub struct HandshakeInputs<'a> {
    /// SNI hostname (or `None` for IP-literal connections).
    pub server_name: Option<&'a str>,
    /// 32-byte ClientHello.random.
    pub random: [u8; 32],
    /// 32-byte legacy_session_id used to drive TLS 1.3 compatibility
    /// mode. Empty if the caller wants compatibility mode disabled.
    pub session_id: Vec<u8>,
    /// Real key-share entries, one per group the profile asks for.
    /// Each entry's `key_exchange` is the public ephemeral key.
    pub key_shares: Vec<KeyShareEntry>,
    /// Seed used both for GREASE allocation and the per-connection
    /// extension permutation. Reusing the same seed on the same
    /// session yields a deterministic ClientHello, which is what
    /// the tests rely on.
    pub seed: u64,
}

/// Browser profile.
///
/// One instance describes one (browser, version, platform) combination.
/// Profiles are pure data: every field is straightforward to inspect,
/// diff, and version-control. The `chrome_desktop_2024_q4` constant
/// at the bottom of this module is the first preset.
#[derive(Debug, Clone)]
pub struct ChromeProfile {
    /// Human-readable label — e.g. "Chrome 131 macOS desktop".
    pub label: &'static str,

    /// `legacy_version` field. Always `Tls12` for any modern profile.
    pub legacy_version: ProtocolVersion,

    /// Cipher list in canonical order, *without* GREASE. The builder
    /// inserts one GREASE entry at the front — Chrome's BoringSSL
    /// does the same.
    pub cipher_suites: Vec<CipherSuite>,

    /// `supported_versions` list in canonical order, without GREASE.
    /// One GREASE entry is inserted at the front by the builder.
    pub supported_versions: Vec<ProtocolVersion>,

    /// `supported_groups` list in canonical order, without GREASE.
    /// One GREASE entry is inserted at the front by the builder.
    pub supported_groups: Vec<NamedGroup>,

    /// `signature_algorithms`.
    pub signature_algorithms: Vec<SignatureScheme>,

    /// Optional `signature_algorithms_cert`. Chrome emits this only
    /// when the cert and CertificateVerify schemes can differ.
    pub signature_algorithms_cert: Option<Vec<SignatureScheme>>,

    /// Optional `delegated_credentials` (RFC 9345). Current stable
    /// Chrome on desktop does **not** emit this extension, so the live
    /// Chrome profile leaves it `None`; sending it is a fake-Chrome
    /// tell. Retained as an option only for non-Chrome profiles or
    /// replaying peers that do advertise it.
    pub delegated_credentials: Option<Vec<SignatureScheme>>,

    /// Emit `trust_anchors` (0xCA34, TLS trust anchor identifiers) with
    /// an empty body. Default stable Chrome 141+ sends this; it is what
    /// makes the JA4 extension count 17 (`t13d1517h2`) and adds `ca34`
    /// to the sorted JA4 extension list.
    pub use_trust_anchors: bool,

    /// `application_layer_protocol_negotiation` list. Each entry is
    /// the protocol identifier bytes (e.g. `b"h2"`).
    pub alpn: Vec<Vec<u8>>,

    /// `application_settings` (Chrome's ALPS) protocol list. Same
    /// shape as ALPN.
    pub alps: Vec<Vec<u8>>,

    /// `compress_certificate` algorithm list. `0x0002` = brotli.
    pub compress_certificate: Vec<u16>,

    /// `psk_key_exchange_modes` list. `[0x01]` = psk_dhe_ke.
    pub psk_key_exchange_modes: Vec<u8>,

    /// `ec_point_formats` list. `[0x00]` is uncompressed; Chrome
    /// still emits this for back-compat.
    pub ec_point_formats: Vec<u8>,

    /// Emit `session_ticket` extension (empty body).
    pub use_session_ticket: bool,

    /// Emit `signed_certificate_timestamp` extension (empty body).
    pub use_signed_certificate_timestamp: bool,

    /// Emit `extended_master_secret` extension (empty body).
    pub use_extended_master_secret: bool,

    /// Emit `renegotiation_info` extension (empty u8-prefixed value).
    pub use_renegotiation_info: bool,

    /// Emit `status_request` extension (Chrome default body).
    pub use_status_request: bool,

    /// Optional `record_size_limit` value. Chrome doesn't currently
    /// emit this; Firefox does.
    pub use_record_size_limit: Option<u16>,

    /// Insert one GREASE extension at the start and one at the end
    /// of the extension list. Chrome 110+ does this.
    ///
    /// **Note**: this flag is a coarse roll-up. The individual GREASE
    /// slots (`grease_cipher`, `grease_supported_groups`,
    /// `grease_key_share`, `grease_supported_versions`,
    /// `grease_extensions`) each gate one specific injection point
    /// and default to `true` when this flag is `true`. Set the
    /// per-slot flags to `false` to bisect a misbehaving server.
    pub include_grease_extensions: bool,

    /// Inject a GREASE entry at the front of the cipher list.
    pub grease_cipher: bool,

    /// Inject a GREASE entry at the front of `supported_groups`.
    pub grease_supported_groups: bool,

    /// Inject a phantom GREASE `KeyShareEntry` in front of the real
    /// key shares. RFC 8701 §4 allows the entry's `key_exchange` to
    /// be 1 byte; we follow Chrome's lead and ship a single `0x00`.
    pub grease_key_share: bool,

    /// Inject a GREASE protocol-version entry at the front of
    /// `supported_versions`.
    pub grease_supported_versions: bool,

    /// Inject two GREASE *extension* entries — one at the start of
    /// the extension list and one at the end. Real Chrome emits these
    /// as a fingerprint signal that the client is BoringSSL-shaped.
    pub grease_extensions: bool,

    /// Pad the ClientHello with the `padding` extension so the entire
    /// `Handshake` message reaches `padding_target` bytes. Chrome's
    /// BoringSSL pads to 512 bytes (or the next multiple of 256
    /// when the body is already over 512). When false, no padding
    /// extension is emitted.
    pub include_padding: bool,

    /// Target length of the encoded `Handshake` message (1-byte
    /// msg_type + 3-byte length + body). Used only when
    /// `include_padding` is true.
    pub padding_target: usize,

    /// Permute the middle extensions per-connection. Modern Chrome
    /// does this to defeat extension-order fingerprinting.
    pub shuffle_extensions: bool,

    /// Whether to emit the `encrypted_client_hello` (0xfe0d)
    /// extension carrying BoringSSL-shaped GREASE bytes. Real
    /// Chrome 117+ always sends this even when no ECHConfigList is
    /// known for the host, so absence is a near-perfect "not a real
    /// Chrome" signal for anti-bot vendors.
    pub include_ech_grease: bool,

    /// Use the new ALPS codepoint (0x44CD) instead of the old one
    /// (0x4469). Chrome 133+ rolled to the new codepoint; older
    /// Chromes still emit the old codepoint. Mutually exclusive at
    /// the profile layer — set whichever the target Chrome version
    /// would emit.
    pub alps_codepoint_new: bool,

    /// Include GREASE entries inside `signature_algorithms` and
    /// `psk_key_exchange_modes`. Real Chrome does *not* GREASE
    /// these two extensions — only the top-level extension list,
    /// cipher list, supported_groups, key_share, and
    /// supported_versions. Anti-bot vendors flag extra GREASE in
    /// the sig-algs or PSK-modes list as a synthetic-fingerprint
    /// signal.
    pub grease_inner_lists: bool,

    /// Include a second classical X25519 KeyShareEntry alongside the
    /// post-quantum hybrid. Real Chrome 131+ ships both so the server
    /// can pick the classical group without a HelloRetryRequest if it
    /// can't / won't do the PQ exchange.
    pub include_classical_x25519_keyshare: bool,
}

impl ChromeProfile {
    /// Build a [`ClientHello`] for the given handshake inputs.
    ///
    /// Pure function over (profile, inputs) — no global state, no
    /// I/O — so two calls with the same inputs produce identical
    /// bytes. That's the property the byte-exact tests depend on.
    pub fn build_client_hello(&self, inputs: HandshakeInputs<'_>) -> Result<ClientHello> {
        self.build_client_hello_inner(inputs, BuildMode::Initial)
    }

    /// Build the post-HRR retry ClientHello.
    ///
    /// RFC 8446 §4.1.4 requires the retry to carry a *single*
    /// KeyShareEntry for the group the server selected — the
    /// GREASE entry that lives in the initial Hello must be
    /// dropped. This entry point makes that explicit so the rest
    /// of the profile builder stays a pure mapping.
    pub fn build_retry_client_hello(&self, inputs: HandshakeInputs<'_>) -> Result<ClientHello> {
        self.build_client_hello_inner(inputs, BuildMode::HrrRetry)
    }

    fn build_client_hello_inner(
        &self,
        inputs: HandshakeInputs<'_>,
        mode: BuildMode,
    ) -> Result<ClientHello> {
        let mut grease_generator = GreaseGenerator::from_seed(inputs.seed);
        let grease = GreaseSlots::allocate(&mut grease_generator);

        let cipher_suites = self.build_cipher_list(&grease);
        let extensions = self.build_extensions(&grease, &inputs, mode)?;

        let extensions = if self.shuffle_extensions {
            shuffle_extensions(extensions, inputs.seed.wrapping_add(0xA5A5_A5A5_A5A5_A5A5))
        } else {
            extensions
        };

        Ok(ClientHello {
            legacy_version: self.legacy_version,
            random: inputs.random,
            legacy_session_id: inputs.session_id,
            cipher_suites,
            extensions,
        })
    }

    fn build_cipher_list(&self, grease: &GreaseSlots) -> Vec<CipherSuite> {
        let mut list = Vec::with_capacity(self.cipher_suites.len() + 1);
        if self.include_grease_extensions && self.grease_cipher {
            list.push(CipherSuite::Unknown(grease.cipher));
        }
        list.extend_from_slice(&self.cipher_suites);
        list
    }

    fn build_extensions(
        &self,
        grease: &GreaseSlots,
        inputs: &HandshakeInputs<'_>,
        mode: BuildMode,
    ) -> Result<Vec<Extension>> {
        let mut middle: Vec<Extension> = Vec::new();

        if let Some(host) = inputs.server_name {
            middle.push(Extension::new(
                ExtensionType::ServerName.as_u16(),
                ExtensionBody::ServerName(ServerName::host_name(host.as_bytes().to_vec())),
            ));
        }

        if self.use_extended_master_secret {
            middle.push(Extension::new(
                ExtensionType::ExtendedMasterSecret.as_u16(),
                ExtensionBody::Empty,
            ));
        }

        if self.use_renegotiation_info {
            middle.push(Extension::new(
                ExtensionType::RenegotiationInfo.as_u16(),
                ExtensionBody::RenegotiationInfo(Vec::new()),
            ));
        }

        let mut groups = Vec::with_capacity(self.supported_groups.len() + 1);
        if self.include_grease_extensions && self.grease_supported_groups {
            groups.push(NamedGroup::Unknown(grease.group));
        }
        groups.extend_from_slice(&self.supported_groups);
        middle.push(Extension::new(
            ExtensionType::SupportedGroups.as_u16(),
            ExtensionBody::SupportedGroups(groups),
        ));

        middle.push(Extension::new(
            ExtensionType::EcPointFormats.as_u16(),
            ExtensionBody::EcPointFormats(self.ec_point_formats.clone()),
        ));

        if self.use_session_ticket {
            middle.push(Extension::new(
                ExtensionType::SessionTicket.as_u16(),
                ExtensionBody::Empty,
            ));
        }

        middle.push(Extension::new(
            ExtensionType::Alpn.as_u16(),
            ExtensionBody::Alpn(self.alpn.clone()),
        ));

        if self.use_status_request {
            middle.push(Extension::new(
                ExtensionType::StatusRequest.as_u16(),
                ExtensionBody::StatusRequest,
            ));
        }

        let mut sigs = Vec::with_capacity(self.signature_algorithms.len() + 1);
        if self.grease_inner_lists {
            sigs.push(SignatureScheme::Unknown(grease.signature_algorithm));
        }
        sigs.extend_from_slice(&self.signature_algorithms);
        middle.push(Extension::new(
            ExtensionType::SignatureAlgorithms.as_u16(),
            ExtensionBody::SignatureAlgorithms(sigs),
        ));

        if let Some(cert_sigs) = &self.signature_algorithms_cert {
            let mut full = Vec::with_capacity(cert_sigs.len() + 1);
            full.push(SignatureScheme::Unknown(grease.signature_algorithm_cert));
            full.extend_from_slice(cert_sigs);
            middle.push(Extension::new(
                ExtensionType::SignatureAlgorithmsCert.as_u16(),
                ExtensionBody::SignatureAlgorithmsCert(full),
            ));
        }

        if self.use_signed_certificate_timestamp {
            middle.push(Extension::new(
                ExtensionType::SignedCertificateTimestamp.as_u16(),
                ExtensionBody::Empty,
            ));
        }

        if let Some(schemes) = &self.delegated_credentials {
            middle.push(Extension::new(
                ExtensionType::DelegatedCredentials.as_u16(),
                ExtensionBody::DelegatedCredentials(schemes.clone()),
            ));
        }

        if self.use_trust_anchors {
            middle.push(Extension::new(
                ExtensionType::TrustAnchors.as_u16(),
                ExtensionBody::TrustAnchors,
            ));
        }

        let mut key_shares = Vec::with_capacity(inputs.key_shares.len() + 1);
        if matches!(mode, BuildMode::Initial)
            && self.include_grease_extensions
            && self.grease_key_share
        {
            // RFC 8701 §4: GREASE the key_share list on first contact.
            // RFC 8446 §4.1.4 forbids it on the post-HRR retry,
            // which must carry a single entry for the requested
            // group only.
            //
            // The opaque `key_exchange` field MUST be at least 1 byte;
            // BoringSSL ships a single 0x00 and that's what we emit
            // when this slot is enabled. The default Chrome 147
            // profile keeps `grease_key_share = false` because a
            // handful of strict servers (Wikipedia, GitHub,
            // archive.org, DuckDuckGo, news.ycombinator.com) reject
            // any GREASE entry in this position regardless of the
            // key length — a behaviour empirically confirmed by
            // capturing Chrome 147 stable against those origins.
            key_shares.push(KeyShareEntry {
                group: NamedGroup::Unknown(grease.key_share),
                key_exchange: vec![0x00],
            });
        }
        key_shares.extend(inputs.key_shares.iter().cloned());
        middle.push(Extension::new(
            ExtensionType::KeyShare.as_u16(),
            ExtensionBody::KeyShareClient(key_shares),
        ));

        let mut psk_modes = Vec::with_capacity(self.psk_key_exchange_modes.len() + 1);
        if self.grease_inner_lists {
            psk_modes.push(grease.psk_kex_mode as u8);
        }
        psk_modes.extend_from_slice(&self.psk_key_exchange_modes);
        middle.push(Extension::new(
            ExtensionType::PskKeyExchangeModes.as_u16(),
            ExtensionBody::PskKeyExchangeModes(psk_modes),
        ));

        let mut versions = Vec::with_capacity(self.supported_versions.len() + 1);
        if self.include_grease_extensions && self.grease_supported_versions {
            versions.push(ProtocolVersion::Unknown(grease.version));
        }
        versions.extend_from_slice(&self.supported_versions);
        middle.push(Extension::new(
            ExtensionType::SupportedVersions.as_u16(),
            ExtensionBody::SupportedVersionsClient(versions),
        ));

        if !self.compress_certificate.is_empty() {
            middle.push(Extension::new(
                ExtensionType::CompressCertificate.as_u16(),
                ExtensionBody::CompressCertificate(self.compress_certificate.clone()),
            ));
        }

        if !self.alps.is_empty() {
            let codepoint = if self.alps_codepoint_new {
                ExtensionType::ApplicationSettingsNew.as_u16()
            } else {
                ExtensionType::ApplicationSettings.as_u16()
            };
            middle.push(Extension::new(
                codepoint,
                ExtensionBody::ApplicationSettings(self.alps.clone()),
            ));
        }

        if self.include_ech_grease {
            middle.push(Extension::new(
                ExtensionType::EncryptedClientHello.as_u16(),
                ExtensionBody::EncryptedClientHelloGrease(EncryptedClientHelloGrease::from_seed(
                    inputs.seed,
                    &[128, 160, 192, 224],
                )),
            ));
        }

        if let Some(limit) = self.use_record_size_limit {
            middle.push(Extension::new(
                ExtensionType::RecordSizeLimit.as_u16(),
                ExtensionBody::RecordSizeLimit(limit),
            ));
        }

        let mut full: Vec<Extension> = Vec::with_capacity(middle.len() + 3);
        let inject_wrap_grease = self.include_grease_extensions && self.grease_extensions;
        if inject_wrap_grease {
            full.push(Extension::new(grease.extension, ExtensionBody::Empty));
        }
        full.extend(middle);
        if inject_wrap_grease {
            // BoringSSL convention: the FIRST GREASE in the extension
            // list has an empty body, the SECOND has a single zero
            // byte. Anti-bot vendors fingerprint on this exact shape.
            full.push(Extension::new(
                grease.extension.wrapping_add(0x1010),
                ExtensionBody::Raw(vec![0x00]),
            ));
        }

        if self.include_padding {
            let body_len =
                estimate_client_hello_size(&full, &inputs.session_id, self.cipher_suites.len() + 1);
            let padding_extension_overhead = 4; // 2 bytes type + 2 bytes length
            let message_len = body_len + 4; // +4 for handshake msg_type + u24 length
                                            // Real BoringSSL (`SSL_pad_client_hello`) only pads a
                                            // ClientHello whose encoded handshake-message length falls in
                                            // the F5/BIG-IP-buggy window of 256..=511 bytes, and only up
                                            // to `padding_target` (512). It is NOT a "round up to the next
                                            // 256 boundary" rule: a hello at or past 512 bytes is left
                                            // unpadded (no padding extension at all).
                                            //
                                            // This matters for the fingerprint: modern Chrome carries the
                                            // X25519MlKem768 post-quantum key_share (~1.2 KB), so the real
                                            // hello is far past the window and emits NO padding extension.
                                            // That is why real Chrome's JA4 counts 17 extensions
                                            // (`t13d1517h2`) — see reference/chrome-146-macos/wire/tls-ja4.json,
                                            // which contains no 0x0015. The earlier "keep padding to avoid
                                            // an irregular-size tell" reasoning was wrong for the PQ era.
                                            // Only a small (e.g. classical-only) hello ever gets padded.
            let needed = message_len + padding_extension_overhead;
            let in_padding_window = (0x100..self.padding_target).contains(&message_len);
            if in_padding_window && needed < self.padding_target {
                let pad_zeros = self.padding_target - needed;
                full.push(Extension::new(
                    ExtensionType::Padding.as_u16(),
                    ExtensionBody::Padding(pad_zeros),
                ));
            }
        }

        Ok(full)
    }
}

/// Approximate the encoded ClientHello body length given the current
/// extension list and session id, so the padding extension can size
/// itself. The estimate is exact for everything except the padding
/// extension (which is what we're sizing) and is computed directly
/// from the encoder so it stays in sync with the real layout.
fn estimate_client_hello_size(
    extensions: &[Extension],
    session_id: &[u8],
    cipher_count: usize,
) -> usize {
    use crate::wire::Encoder;
    // Build a fake ClientHello body with a sentinel extension list
    // matching the real one and measure the byte length. This is
    // O(extensions) but extension count is bounded — fine for a
    // one-shot estimate at handshake construction time.
    let mut enc = Encoder::with_capacity(256);
    enc.put_u16(ProtocolVersion::Tls12.as_u16());
    enc.put_slice(&[0; 32]);
    enc.put_vec_u8(|s| {
        s.put_slice(session_id);
        Ok(())
    })
    .ok();
    enc.put_vec_u16(|c| {
        for _ in 0..cipher_count {
            c.put_u16(0);
        }
        Ok(())
    })
    .ok();
    enc.put_vec_u8(|comp| {
        comp.put_u8(0);
        Ok(())
    })
    .ok();
    enc.put_vec_u16(|exts| {
        for extension in extensions {
            exts.put_u16(extension.extension_type);
            exts.put_vec_u16(|body| extension.body.encode(body))?;
        }
        Ok(())
    })
    .ok();
    enc.len()
}

/// Permute extensions deterministically, modelling BoringSSL's
/// `ShuffleChromeTLSExtensions` (Chrome 107+). The shuffle is
/// constrained:
///
/// * `pre_shared_key`, when present, must be last (RFC 8446 §4.2.11).
/// * `padding`, when present, must be last (length-alignment is sized
///   from the rest of the body before padding is inserted).
/// * The two GREASE extension entries (`UtlsGREASEExtension`) keep
///   their positions: BoringSSL emits one as the first extension and
///   one as the last (before any padding / PSK). Anti-bot vendors
///   key on this exact placement.
/// * `server_name` is **not** pinned by BoringSSL — Chrome 107+ does
///   shuffle SNI into the middle. We honour that to match.
/// * `encrypted_client_hello` rides along with the middle shuffle.
///
/// Anything else (the "middle" extensions) is permuted using a
/// deterministic RNG seeded from the per-connection seed so two
/// runs with the same seed produce byte-identical ClientHellos
/// (the property our tests rely on).
fn shuffle_extensions(mut extensions: Vec<Extension>, seed: u64) -> Vec<Extension> {
    use rand::seq::SliceRandom;
    use rand::SeedableRng;

    fn is_grease_extension_type(ty: u16) -> bool {
        // GREASE values have the form 0x?A?A — the BoringSSL
        // convention. RFC 8701 §3.1.
        (ty >> 8) == (ty & 0x00FF) && (ty & 0x0F) == 0x0A
    }

    // Peel off the first GREASE if it's leading the list.
    let leading_grease = extensions
        .first()
        .map(|e| is_grease_extension_type(e.extension_type))
        .unwrap_or(false)
        .then(|| extensions.remove(0));

    // Peel off any trailing tail that must stay last: padding, PSK,
    // or a trailing GREASE. We collect them in reverse-discovery
    // order so the pop-and-push loop below is straightforward.
    let mut trailing: Vec<Extension> = Vec::new();
    while let Some(last) = extensions.last() {
        let ty = last.extension_type;
        let pin_to_end = ty == ExtensionType::Padding.as_u16()
            || ty == ExtensionType::PreSharedKey.as_u16()
            || is_grease_extension_type(ty);
        if pin_to_end {
            trailing.push(extensions.pop().expect("just peeked above"));
        } else {
            break;
        }
    }

    let mut rng = rand::rngs::StdRng::seed_from_u64(seed);
    extensions.shuffle(&mut rng);

    let mut shuffled: Vec<Extension> =
        Vec::with_capacity(extensions.len() + trailing.len() + leading_grease.is_some() as usize);
    if let Some(g) = leading_grease {
        shuffled.push(g);
    }
    shuffled.extend(extensions);
    // Reverse `trailing` because we popped from the end, so the last
    // item to be popped was actually closer to the middle.
    for extension in trailing.into_iter().rev() {
        shuffled.push(extension);
    }
    shuffled
}

/// Modern Chrome desktop profile based on Chrome 131 stable on macOS,
/// late 2024. Cipher list, extension set, supported groups, signature
/// schemes, ALPS, and ALPN match Chrome's BoringSSL configuration as
/// observed in public packet captures.
///
/// Profile contents are pure data; future captures from new Chrome
/// versions land as additional builder functions in this module rather
/// than in-place edits, so an agent session can pick its profile at
/// runtime without code changes.
pub fn chrome_desktop_2024_q4() -> ChromeProfile {
    ChromeProfile {
        label: "Chrome 131 macOS desktop (2024-Q4)",
        legacy_version: ProtocolVersion::Tls12,
        cipher_suites: vec![
            CipherSuite::TlsAes128GcmSha256,
            CipherSuite::TlsAes256GcmSha384,
            CipherSuite::TlsChacha20Poly1305Sha256,
            CipherSuite::TlsEcdheEcdsaAes128GcmSha256,
            CipherSuite::TlsEcdheRsaAes128GcmSha256,
            CipherSuite::TlsEcdheEcdsaAes256GcmSha384,
            CipherSuite::TlsEcdheRsaAes256GcmSha384,
            CipherSuite::TlsEcdheEcdsaChacha20Poly1305,
            CipherSuite::TlsEcdheRsaChacha20Poly1305,
            CipherSuite::TlsEcdheRsaAes128CbcSha,
            CipherSuite::TlsEcdheRsaAes256CbcSha,
            CipherSuite::TlsRsaAes128GcmSha256,
            CipherSuite::TlsRsaAes256GcmSha384,
            CipherSuite::TlsRsaAes128CbcSha,
            CipherSuite::TlsRsaAes256CbcSha,
        ],
        supported_versions: vec![ProtocolVersion::Tls13, ProtocolVersion::Tls12],
        supported_groups: vec![
            NamedGroup::X25519MlKem768,
            NamedGroup::X25519,
            NamedGroup::Secp256r1,
            NamedGroup::Secp384r1,
        ],
        signature_algorithms: vec![
            SignatureScheme::EcdsaSecp256r1Sha256,
            SignatureScheme::RsaPssRsaeSha256,
            SignatureScheme::RsaPkcs1Sha256,
            SignatureScheme::EcdsaSecp384r1Sha384,
            SignatureScheme::RsaPssRsaeSha384,
            SignatureScheme::RsaPkcs1Sha384,
            SignatureScheme::RsaPssRsaeSha512,
            SignatureScheme::RsaPkcs1Sha512,
        ],
        signature_algorithms_cert: None,
        delegated_credentials: None,
        use_trust_anchors: false,
        alpn: vec![b"h2".to_vec(), b"http/1.1".to_vec()],
        alps: vec![b"h2".to_vec()],
        compress_certificate: vec![0x0002], // brotli
        psk_key_exchange_modes: vec![0x01], // psk_dhe_ke
        ec_point_formats: vec![0x00],       // uncompressed
        use_session_ticket: true,
        use_signed_certificate_timestamp: true,
        use_extended_master_secret: true,
        use_renegotiation_info: true,
        use_status_request: true,
        use_record_size_limit: None,
        include_grease_extensions: true,
        grease_cipher: true,
        grease_supported_groups: true,
        // See `chrome_desktop_2026_q1` — Wikipedia/GitHub/archive.org
        // reject the GREASE key_share entry as illegal_parameter, and
        // real Chrome 131+ has dropped this slot too. Keep the flag
        // here for parity with the 2026 profile.
        grease_key_share: false,
        grease_supported_versions: true,
        grease_extensions: true,
        include_padding: true,
        padding_target: 512,
        shuffle_extensions: true,
        include_ech_grease: false,
        alps_codepoint_new: false,
        grease_inner_lists: true,
        include_classical_x25519_keyshare: false,
    }
}

/// Modern Chrome desktop profile tracking Chrome 147 stable on macOS,
/// 2026-Q1. The cipher list, extension set, and supported groups are
/// stable across Chrome 131→147 — the post-quantum hybrid
/// X25519MlKem768 (codepoint 0x11EC) shipped to stable in Chrome 131,
/// the legacy Kyber draft (0x6399) was removed in Chrome 133, and the
/// h2 SETTINGS shape (HEADER_TABLE_SIZE 65 536, ENABLE_PUSH 0,
/// INITIAL_WINDOW_SIZE 6 MiB, MAX_HEADER_LIST_SIZE 256 KiB) hasn't
/// shifted since the M110 redesign. The signature_algorithms_cert
/// extension is still suppressed because Chrome only emits it when
/// the verify and certificate schemes differ, which doesn't happen
/// in the stable channel.
///
/// Wire-shape differences from `chrome_desktop_2024_q4`:
///   - label updated (anti-bot vendors don't key on label, but
///     consumers like steer-fingerprint surface it for diagnostics).
///   - ALPS list explicit so we can extend per-protocol if a future
///     Chrome version splits h2 and h3.
pub fn chrome_desktop_2026_q1() -> ChromeProfile {
    ChromeProfile {
        label: "Chrome 147 macOS desktop (2026-Q1)",
        legacy_version: ProtocolVersion::Tls12,
        // Chrome 147 emits 16 cipher suites (15 + 1 GREASE prefix added
        // by the GREASE builder). The TlsEcdheRsa AES-CBC SHA pair
        // (0xC013, 0xC014) was missing in earlier captures, which
        // tripped Akamai's JA3 fingerprint check: anti-bot vendors
        // alert on cipher-suite-list-length mismatches even when the
        // contents look "close enough" to Chrome.
        cipher_suites: vec![
            CipherSuite::TlsAes128GcmSha256,
            CipherSuite::TlsAes256GcmSha384,
            CipherSuite::TlsChacha20Poly1305Sha256,
            CipherSuite::TlsEcdheEcdsaAes128GcmSha256,
            CipherSuite::TlsEcdheRsaAes128GcmSha256,
            CipherSuite::TlsEcdheEcdsaAes256GcmSha384,
            CipherSuite::TlsEcdheRsaAes256GcmSha384,
            CipherSuite::TlsEcdheEcdsaChacha20Poly1305,
            CipherSuite::TlsEcdheRsaChacha20Poly1305,
            CipherSuite::TlsEcdheRsaAes128CbcSha,
            CipherSuite::TlsEcdheRsaAes256CbcSha,
            CipherSuite::TlsRsaAes128GcmSha256,
            CipherSuite::TlsRsaAes256GcmSha384,
            CipherSuite::TlsRsaAes128CbcSha,
            CipherSuite::TlsRsaAes256CbcSha,
        ],
        supported_versions: vec![ProtocolVersion::Tls13, ProtocolVersion::Tls12],
        supported_groups: vec![
            NamedGroup::X25519MlKem768,
            NamedGroup::X25519,
            NamedGroup::Secp256r1,
            NamedGroup::Secp384r1,
        ],
        signature_algorithms: vec![
            SignatureScheme::EcdsaSecp256r1Sha256,
            SignatureScheme::RsaPssRsaeSha256,
            SignatureScheme::RsaPkcs1Sha256,
            SignatureScheme::EcdsaSecp384r1Sha384,
            SignatureScheme::RsaPssRsaeSha384,
            SignatureScheme::RsaPkcs1Sha384,
            SignatureScheme::RsaPssRsaeSha512,
            SignatureScheme::RsaPkcs1Sha512,
        ],
        signature_algorithms_cert: None,
        // Current stable Chrome on desktop does NOT send
        // `delegated_credentials` (0x0022) in its ClientHello. External
        // ground truth (FoxIO JA4 database, refraction-networking utls
        // #397, and reference/chrome-146-macos/wire/tls-ja4.json) shows
        // no 0x0022, so emitting it is itself a fake-Chrome tell. Leave
        // it off.
        delegated_credentials: None,
        // Chrome 147 stable does NOT send `trust_anchors` (0xCA34). The real
        // 147.0.7727.56 headed oracle (docs/detector-ja4-147.md, captured off
        // tls.peet.ws via tools/detector/probe-chrome147-wire.mts) is 16
        // extensions -> JA4 `t13d1516h2_8daaf6152771_d8a2da3f94cd`.
        //
        // `0xCA34` was a SHORT-LIVED Chrome-146-only GREASE-class extension:
        // Chrome <=145 and Chrome 147 both OMIT it (16 ext, `d8a2da3f94cd`),
        // and ONLY Chrome 146 emitted it (17 ext, `dcad5a053991`). So
        // `d8a2da3f94cd` is the DOMINANT real-Chrome fingerprint — uTLS's
        // HelloChrome matches it precisely because it matches real Chrome, not
        // because it is "automation". Shipping `0xCA34` under our Chrome/147 UA
        // pins us to the Chrome-146-ONLY anomaly: a UA-vs-JA4 version mismatch
        // that DataDome cross-references and flags (reproducible Etsy 403).
        // Default OFF so our default emit is byte-identical to real Chrome 147.
        //
        // Removing a GREASE-class extension never breaks a handshake (servers
        // never require it), so this is handshake-safe. The prior
        // `illegal_parameter` (desc 47) failures were a body-ENCODING bug (zero
        // bytes vs the draft's two-byte `00 00` empty-list prefix), fixed in
        // `ExtensionBody::TrustAnchors`; they were never caused by the
        // extension's presence. Escape hatch: set `STEER_TLS_TRUST_ANCHORS=1`
        // to restore the Chrome-146 (17-ext `t13d1517h2`) shape for A/B tests.
        use_trust_anchors: std::env::var("STEER_TLS_TRUST_ANCHORS").as_deref() == Ok("1"),
        alpn: vec![b"h2".to_vec(), b"http/1.1".to_vec()],
        alps: vec![b"h2".to_vec()],
        compress_certificate: vec![0x0002],
        psk_key_exchange_modes: vec![0x01],
        ec_point_formats: vec![0x00],
        use_session_ticket: true,
        use_signed_certificate_timestamp: true,
        use_extended_master_secret: true,
        use_renegotiation_info: true,
        use_status_request: true,
        use_record_size_limit: None,
        include_grease_extensions: true,
        grease_cipher: true,
        grease_supported_groups: true,
        // Chrome 131+ does NOT inject a GREASE entry into key_share.
        // A trio of strict TLS servers (en.wikipedia.org, github.com,
        // archive.org, duckduckgo.com, news.ycombinator.com) treat
        // the synthetic GREASE entry as a real group and reject the
        // 1-byte key as `illegal_parameter`. Real Chrome ships
        // X25519MLKEM768 + X25519 only — no GREASE in this position.
        // Confirmed empirically by capturing a Chrome 147 stable
        // handshake against each of those origins.
        grease_key_share: false,
        grease_supported_versions: true,
        grease_extensions: true,
        // Leave `include_padding` on, but the size-conditional logic in
        // `build_extensions` mirrors BoringSSL's `SSL_pad_client_hello`:
        // it only pads a hello whose message length is in the 256..=511
        // window. This profile always carries the X25519MlKem768
        // post-quantum key_share (~1.2 KB), so the hello is far past that
        // window and NO padding extension is emitted — exactly like real
        // Chrome 146/147 (reference/chrome-146-macos/wire/tls-ja4.json has
        // no 0x0015, giving 17 extensions / `t13d1517h2`). The old comment
        // claiming Chrome pads to 768/1024 to avoid an "irregular size
        // tell" was wrong: real Chrome sends zero padding here.
        include_padding: true,
        padding_target: 512,
        shuffle_extensions: true,
        // ECH GREASE: Chrome 117+ ships this every handshake. Vendors
        // that whitelist Chrome's TLS fingerprint check for this
        // extension's presence + canonical body shape. Absence is one
        // of the strongest non-Chrome signals available to them.
        include_ech_grease: true,
        // Chrome 133+ uses the new ALPS codepoint 0x44CD. Our claimed
        // UA is Chrome/147 so we follow suit.
        alps_codepoint_new: true,
        // Chrome 131+ does NOT GREASE the inner lists for
        // signature_algorithms or psk_key_exchange_modes. Anti-bot
        // vendors compute a per-extension digest and flag spurious
        // GREASE there as a tell.
        grease_inner_lists: false,
        // Real Chrome 131+ ships both X25519MLKEM768 (PQ hybrid) and a
        // classical X25519 entry in key_share so the server can pick
        // either group without an HRR round-trip.
        include_classical_x25519_keyshare: true,
    }
}

/// Alias resolving to the most recent profile we ship. New code
/// should call this and *not* a dated builder so a single edit in
/// this module rolls the whole stack forward.
pub fn chrome_desktop_latest() -> ChromeProfile {
    chrome_desktop_2026_q1()
}

/// Neutral "generic Rust tooling" profile.
///
/// This is **not** a browser profile. It's the deliberately small,
/// boring ClientHello shape that production rustls / hyper /
/// urllib3 / Go's `crypto/tls` ship by default: TLS 1.3 only, no
/// GREASE, no ALPS, no `compress_certificate`, no
/// `delegated_credentials`, no `application_settings`, ALPN
/// `["h2", "http/1.1"]`, a vanilla cipher list, and the three core
/// supported_groups. Real browsers don't claim to be this profile —
/// it's just what every Rust HTTP client looks like to a JA3 / JA4
/// detector.
///
/// Why does the SteerBrowser stack ship it?
///
/// Anti-bot vendors (DataDome, Akamai BMP, PerimeterX) score
/// requests by comparing the *TLS shape* to the *UA-claimed shape*.
/// A Chrome-shaped wire + Chrome UA that isn't byte-perfect is the
/// strongest "fake Chrome" signal they look for; a vanilla
/// rustls-shaped wire that *doesn't* claim Chrome reads as benign
/// developer tooling and the vendors serve it the real page. Real
/// Chrome at the TLS layer is great for unprotected origins
/// (Google, Cloudflare, Akamai-non-BMP) but actively triggers the
/// detector on top-tier-protected hosts. We therefore keep two
/// fully-native profiles and let the engine pick which one based on
/// what the origin's anti-bot stack does. The previous
/// implementation reached for `reqwest` as the second profile — but
/// `reqwest` is just rustls under the hood, so doing it ourselves
/// in `steer-http` keeps the whole transport 100% in-memory and
/// removes the only fallback edge in the architecture.
pub fn generic_tooling_profile() -> ChromeProfile {
    ChromeProfile {
        label: "generic-tooling (rustls-shaped, non-browser)",
        legacy_version: ProtocolVersion::Tls12,
        cipher_suites: vec![
            CipherSuite::TlsAes256GcmSha384,
            CipherSuite::TlsChacha20Poly1305Sha256,
            CipherSuite::TlsAes128GcmSha256,
            CipherSuite::TlsEcdheEcdsaAes256GcmSha384,
            CipherSuite::TlsEcdheEcdsaChacha20Poly1305,
            CipherSuite::TlsEcdheEcdsaAes128GcmSha256,
            CipherSuite::TlsEcdheRsaAes256GcmSha384,
            CipherSuite::TlsEcdheRsaChacha20Poly1305,
            CipherSuite::TlsEcdheRsaAes128GcmSha256,
        ],
        supported_versions: vec![ProtocolVersion::Tls13, ProtocolVersion::Tls12],
        supported_groups: vec![
            NamedGroup::X25519,
            NamedGroup::Secp256r1,
            NamedGroup::Secp384r1,
        ],
        signature_algorithms: vec![
            SignatureScheme::EcdsaSecp256r1Sha256,
            SignatureScheme::EcdsaSecp384r1Sha384,
            SignatureScheme::EcdsaSecp521r1Sha512,
            SignatureScheme::Ed25519,
            SignatureScheme::RsaPssRsaeSha256,
            SignatureScheme::RsaPssRsaeSha384,
            SignatureScheme::RsaPssRsaeSha512,
            SignatureScheme::RsaPkcs1Sha256,
            SignatureScheme::RsaPkcs1Sha384,
            SignatureScheme::RsaPkcs1Sha512,
        ],
        signature_algorithms_cert: None,
        delegated_credentials: None,
        use_trust_anchors: false,
        alpn: vec![b"h2".to_vec(), b"http/1.1".to_vec()],
        alps: vec![],
        compress_certificate: vec![],
        psk_key_exchange_modes: vec![0x01],
        ec_point_formats: vec![0x00],
        use_session_ticket: true,
        use_signed_certificate_timestamp: false,
        use_extended_master_secret: true,
        use_renegotiation_info: true,
        use_status_request: false,
        use_record_size_limit: None,
        include_grease_extensions: false,
        grease_cipher: false,
        grease_supported_groups: false,
        grease_key_share: false,
        grease_supported_versions: false,
        grease_extensions: false,
        include_padding: false,
        padding_target: 0,
        shuffle_extensions: false,
        include_ech_grease: false,
        alps_codepoint_new: false,
        grease_inner_lists: false,
        include_classical_x25519_keyshare: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixed_inputs() -> HandshakeInputs<'static> {
        HandshakeInputs {
            server_name: Some("example.com"),
            random: [0x42; 32],
            session_id: vec![0xAB; 32],
            key_shares: vec![KeyShareEntry {
                group: NamedGroup::X25519,
                key_exchange: vec![0xCC; 32],
            }],
            seed: 0xDEAD_BEEF_CAFE_BABE,
        }
    }

    /// Inputs carrying the real X25519MlKem768 post-quantum hybrid
    /// key_share (1184-byte ML-KEM-768 encapsulation key + 32-byte
    /// X25519) plus the classical X25519 entry, as the live state
    /// machine ships for the Chrome-147 profile. The resulting hello is
    /// ~1.7 KB — past BoringSSL's 256..=511 padding window — so no
    /// padding extension is emitted, matching real Chrome.
    fn pq_fixed_inputs() -> HandshakeInputs<'static> {
        HandshakeInputs {
            server_name: Some("example.com"),
            random: [0x42; 32],
            session_id: vec![0xAB; 32],
            key_shares: vec![
                KeyShareEntry {
                    group: NamedGroup::X25519MlKem768,
                    key_exchange: vec![0xCC; 1184 + 32],
                },
                KeyShareEntry {
                    group: NamedGroup::X25519,
                    key_exchange: vec![0xDD; 32],
                },
            ],
            seed: 0xDEAD_BEEF_CAFE_BABE,
        }
    }

    #[test]
    fn chrome_profile_produces_deterministic_client_hello() {
        let profile = chrome_desktop_2024_q4();
        let hello_a = profile.build_client_hello(fixed_inputs()).unwrap();
        let hello_b = profile.build_client_hello(fixed_inputs()).unwrap();
        let bytes_a = hello_a.encode_handshake_message().unwrap();
        let bytes_b = hello_b.encode_handshake_message().unwrap();
        assert_eq!(bytes_a, bytes_b);
    }

    #[test]
    fn chrome_profile_pads_to_target() {
        let profile = chrome_desktop_2024_q4();
        let hello = profile.build_client_hello(fixed_inputs()).unwrap();
        let bytes = hello.encode_handshake_message().unwrap();
        assert_eq!(
            bytes.len(),
            512,
            "ClientHello should pad to 512 bytes, got {}",
            bytes.len()
        );
    }

    #[test]
    fn chrome_profile_includes_modern_chrome_distinctive_extensions() {
        let profile = chrome_desktop_2024_q4();
        let hello = profile.build_client_hello(fixed_inputs()).unwrap();
        let extension_types: Vec<u16> = hello.extensions.iter().map(|e| e.extension_type).collect();
        // Distinctive Chrome extensions:
        assert!(extension_types.contains(&ExtensionType::ApplicationSettings.as_u16()));
        assert!(extension_types.contains(&ExtensionType::CompressCertificate.as_u16()));
        assert!(extension_types.contains(&ExtensionType::PskKeyExchangeModes.as_u16()));
        assert!(extension_types.contains(&ExtensionType::SupportedVersions.as_u16()));
        assert!(extension_types.contains(&ExtensionType::KeyShare.as_u16()));
        // Padding always last
        assert_eq!(
            *extension_types.last().unwrap(),
            ExtensionType::Padding.as_u16()
        );
        // GREASE extension present
        assert!(extension_types
            .iter()
            .any(|t| crate::grease::GREASE_VALUES.contains(t)));
    }

    #[test]
    fn shuffle_keeps_padding_last_and_permutes_middle() {
        let profile = chrome_desktop_2024_q4();
        let mut a = fixed_inputs();
        a.seed = 0x1111;
        let mut b = fixed_inputs();
        b.seed = 0x2222;
        let hello_a = profile.build_client_hello(a).unwrap();
        let hello_b = profile.build_client_hello(b).unwrap();
        let order_a: Vec<u16> = hello_a
            .extensions
            .iter()
            .map(|e| e.extension_type)
            .collect();
        let order_b: Vec<u16> = hello_b
            .extensions
            .iter()
            .map(|e| e.extension_type)
            .collect();
        assert_ne!(
            order_a, order_b,
            "different seeds should produce different extension orders"
        );
        assert_eq!(*order_a.last().unwrap(), ExtensionType::Padding.as_u16());
        assert_eq!(*order_b.last().unwrap(), ExtensionType::Padding.as_u16());
    }

    #[test]
    fn cipher_list_starts_with_grease() {
        let profile = chrome_desktop_2024_q4();
        let hello = profile.build_client_hello(fixed_inputs()).unwrap();
        let first = hello.cipher_suites[0].as_u16();
        assert!(
            crate::grease::GREASE_VALUES.contains(&first),
            "first cipher should be GREASE; got {first:#06x}"
        );
        assert_eq!(
            hello.cipher_suites[1],
            CipherSuite::TlsAes128GcmSha256,
            "first non-GREASE cipher should be TLS_AES_128_GCM_SHA256"
        );
    }

    #[test]
    fn chrome_2026_profile_matches_chrome_131_shape_with_pq_first() {
        let profile = chrome_desktop_2026_q1();
        assert!(profile.label.contains("Chrome 147"));
        let hello = profile.build_client_hello(pq_fixed_inputs()).unwrap();
        let groups = hello
            .extensions
            .iter()
            .find_map(|e| match &e.body {
                ExtensionBody::SupportedGroups(g) => Some(g.clone()),
                _ => None,
            })
            .expect("supported_groups present");
        let first_non_grease = groups
            .iter()
            .find(|g| !crate::grease::GREASE_VALUES.contains(&g.as_u16()))
            .copied()
            .expect("non-GREASE supported_group");
        assert_eq!(
            first_non_grease,
            NamedGroup::X25519MlKem768,
            "Chrome 131+ puts the post-quantum hybrid first"
        );
        // With the PQ key_share the hello is far past BoringSSL's
        // 256..=511 padding window, so real Chrome emits NO padding
        // extension and the message is left at its natural length (no
        // 256-byte alignment). This is what makes JA4 count 17.
        assert!(
            !hello
                .extensions
                .iter()
                .any(|e| e.extension_type == ExtensionType::Padding.as_u16()),
            "PQ-sized Chrome hello must not carry a padding extension"
        );
        let bytes = hello.encode_handshake_message().unwrap();
        assert!(
            bytes.len() > 0x200,
            "PQ hello should be well past the 512-byte padding window, got {} bytes",
            bytes.len()
        );
    }

    #[test]
    fn chrome_desktop_latest_returns_2026_profile() {
        assert_eq!(
            chrome_desktop_latest().label,
            chrome_desktop_2026_q1().label
        );
    }
}
