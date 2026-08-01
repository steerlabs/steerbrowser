//! TLS 1.3 client connection state machine.
//!
//! This is the protocol orchestrator. It owns:
//!
//!   * the running transcript hash,
//!   * the X25519 ephemeral key pair built for our `key_share`,
//!   * the per-direction record ciphers,
//!   * the buffered ciphertext bytes from the socket,
//!   * the buffered plaintext bytes still to write,
//!   * the connection state (which message comes next),
//!   * the [`crate::profile::ChromeProfile`] used to build the
//!     ClientHello.
//!
//! It does **no** I/O. The state machine runs in three operations:
//!
//!   1. [`TlsClient::write_client_hello`] — produces the bytes for
//!      the very first record (the ClientHello inside a TLSPlaintext
//!      record). Caller writes those bytes to the socket.
//!   2. [`TlsClient::process_received`] — feeds bytes from the
//!      socket. Drives every internal state transition (parse
//!      ServerHello → derive handshake secrets → decrypt the rest
//!      of the handshake → verify cert + Finished → derive
//!      application keys → emit our Finished). Returns any bytes
//!      we now need to write back, plus any decrypted application
//!      data we received.
//!   3. [`TlsClient::write_application`] — encrypt application data
//!      to send.
//!
//! The async wrapper that drives sockets lives elsewhere
//! (`steer-http`) and is intentionally trivial: feed bytes in, get
//! bytes out.

use rand::RngCore;

use crate::crypto::{
    cipher_suite_pair, key_share_agree, key_share_generate, AeadAlgorithm, HashAlgorithm,
    KeyShareSecrets,
};
use crate::error::{Error, Result};
use crate::extension::KeyShareEntry;
use crate::handshake::client_hello::ClientHello;
use crate::handshake::server_messages::{
    certificate_verify_signed_data, compute_finished_verify_data,
    encode_client_encrypted_extensions, encode_finished_message, Certificate, CertificateVerify,
    CompressedCertificate, EncryptedExtensions, Finished, HandshakeMessage, NewSessionTicket,
    RawExtension, ServerHello,
};
use crate::key_schedule::{SecretChain, TrafficKeys};
use crate::profile::{ChromeProfile, HandshakeInputs};
use crate::protocol::{ContentType, ExtensionType, HandshakeType, NamedGroup, ProtocolVersion};
use crate::record::{PlaintextRecordWriter, RecordCipher, RecordReader};
use crate::transcript::TranscriptHasher;
use crate::verify::verify_server_chain_and_signature;

/// Configuration the caller hands to [`TlsClient::new`].
pub struct TlsClientConfig {
    /// Which Chrome profile to advertise.
    pub profile: ChromeProfile,
    /// SNI hostname.
    pub server_name: String,
    /// Optional explicit GREASE/profile seed. If `None`, a fresh
    /// 64-bit value is sampled from the OS RNG.
    pub seed: Option<u64>,
}

impl TlsClientConfig {
    /// Build with the default Chrome profile and a fresh seed.
    pub fn for_host(server_name: impl Into<String>) -> Self {
        Self {
            profile: crate::profile::chrome_desktop_latest(),
            server_name: server_name.into(),
            seed: None,
        }
    }
}

/// One step of the state machine. Returned by
/// [`TlsClient::process_received`] so the caller knows what to do.
#[derive(Debug, Default)]
pub struct StepOutput {
    /// Bytes the caller should write to the socket. Empty if we
    /// didn't have anything to send during this step.
    pub bytes_to_write: Vec<u8>,
    /// Application data we decrypted during this step.
    pub application_data: Vec<u8>,
    /// True iff the connection has been closed by either party.
    pub closed: bool,
    /// Alert level + description (e.g. `(2, 40)` = fatal/handshake_failure)
    /// when the peer sent a TLS Alert. Surfaced so the caller can
    /// diagnose fingerprint rejections without packet captures.
    pub alert: Option<(u8, u8)>,
}

/// Map a TLS alert description code to a short human-readable label.
///
/// RFC 8446 §6 plus extensions. The label is concise on purpose: it's
/// designed to surface in log lines and JSON diagnostics.
pub fn alert_description_name(desc: u8) -> &'static str {
    match desc {
        0 => "close_notify",
        10 => "unexpected_message",
        20 => "bad_record_mac",
        21 => "decryption_failed",
        22 => "record_overflow",
        30 => "decompression_failure",
        40 => "handshake_failure",
        41 => "no_certificate",
        42 => "bad_certificate",
        43 => "unsupported_certificate",
        44 => "certificate_revoked",
        45 => "certificate_expired",
        46 => "certificate_unknown",
        47 => "illegal_parameter",
        48 => "unknown_ca",
        49 => "access_denied",
        50 => "decode_error",
        51 => "decrypt_error",
        60 => "export_restriction",
        70 => "protocol_version",
        71 => "insufficient_security",
        80 => "internal_error",
        86 => "inappropriate_fallback",
        90 => "user_canceled",
        100 => "no_renegotiation",
        109 => "missing_extension",
        110 => "unsupported_extension",
        111 => "certificate_unobtainable",
        112 => "unrecognized_name",
        113 => "bad_certificate_status_response",
        114 => "bad_certificate_hash_value",
        115 => "unknown_psk_identity",
        116 => "certificate_required",
        120 => "no_application_protocol",
        _ => "unknown",
    }
}

fn parse_alert(plaintext: &[u8]) -> (u8, u8) {
    let level = plaintext.first().copied().unwrap_or(0);
    let desc = plaintext.get(1).copied().unwrap_or(0);
    (level, desc)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    AwaitServerHello,
    AwaitEncryptedExtensions,
    AwaitCertificate,
    AwaitCertificateVerify,
    AwaitServerFinished,
    Established,
    Closed,
    /// We saw the ServerHello and noticed the server picked TLS 1.2.
    /// All subsequent records are forwarded to [`crate::tls12::Tls12Client`]
    /// (held in `tls12_state`).
    Tls12,
}

/// Hand-built TLS 1.3 client.
///
/// This is the state machine; it does no I/O. See module-level
/// documentation for the operating model.
pub struct TlsClient {
    state: State,

    /// Server name we advertised in SNI and validate against the
    /// leaf cert.
    server_name: String,

    /// Profile we built the ClientHello from. Held so the
    /// fingerprint module can reflect on what we actually offered.
    profile: ChromeProfile,

    /// Running transcript hash; lazily picks SHA-256 vs SHA-384
    /// once the cipher suite is known.
    transcript: Option<TranscriptHasher>,

    /// Snapshot of the ClientHello bytes (handshake-message form,
    /// no record header). The transcript starts here.
    client_hello_bytes: Option<Vec<u8>>,

    /// Secret material for the group we currently key-share.
    /// Initially the hybrid X25519+ML-KEM-768 group (matching modern
    /// Chrome desktop); replaced after a HelloRetryRequest if the
    /// server selects a different group.
    chosen_private: Option<KeyShareSecrets>,

    /// Group whose key share we are currently advertising.
    chosen_group: NamedGroup,

    /// Public bytes for the currently-active key share, in the
    /// wire format the `key_share` extension expects.
    chosen_public: Vec<u8>,

    /// Optional second classical X25519 ephemeral, shipped alongside
    /// the post-quantum hybrid when the profile sets
    /// `include_classical_x25519_keyshare`. Real Chrome 131+ sends
    /// both so the server can pick the classical group without an
    /// HRR. We hold both secrets — the right one is consumed when
    /// the server's ServerHello tells us which group it picked.
    classical_secrets: Option<KeyShareSecrets>,

    /// Public bytes for the classical X25519 key share (32 bytes).
    classical_public: Vec<u8>,

    /// True after we've already processed one HelloRetryRequest;
    /// receiving a second is a fatal protocol error per RFC 8446.
    hrr_already_seen: bool,

    /// Snapshot of which extensions appeared in the *first*
    /// ClientHello, captured at emission time. On HRR retries we
    /// rebuild the second ClientHello with the same extension set
    /// (only `key_share` is replaced and `cookie` is added) to
    /// satisfy RFC 8446 §4.1.2's "all other fields must stay the
    /// same" rule.
    original_had_padding: bool,

    /// Per-connection seed for GREASE / extension shuffling. We
    /// keep this stable across HRR retries so the second
    /// ClientHello is a clean transformation of the first.
    seed: u64,

    /// 32-byte ClientHello.random preserved across HRR retries
    /// (RFC 8446 §4.1.2: random must NOT change after HRR).
    saved_random: [u8; 32],

    /// Session id preserved across HRR retries (RFC 8446 §4.1.2:
    /// session id MUST be echoed verbatim in the second
    /// ClientHello).
    saved_session_id: Vec<u8>,

    /// Negotiated AEAD + hash from ServerHello.
    aead: Option<AeadAlgorithm>,
    hash: Option<HashAlgorithm>,

    /// Key schedule once the ECDHE secret has landed.
    secret_chain: Option<SecretChain>,
    client_handshake_secret: Option<Vec<u8>>,
    server_handshake_secret: Option<Vec<u8>>,

    /// Per-direction record ciphers.
    decrypt_cipher: Option<RecordCipher>,
    encrypt_cipher: Option<RecordCipher>,

    /// Application-data ciphers, set up after server Finished.
    application_decrypt: Option<RecordCipher>,
    application_encrypt: Option<RecordCipher>,

    /// Cached transcript hash captured at ServerHello, used for
    /// handshake-secret derivation.
    transcript_at_server_hello: Option<Vec<u8>>,

    /// Cached transcript hash captured before server CertificateVerify,
    /// used to recompute the signed_data and verify the signature.
    transcript_at_certificate: Option<Vec<u8>>,

    /// Server's parsed Certificate message — held until CertificateVerify.
    server_certificate: Option<Certificate>,

    /// Held CertificateVerify message until we've verified the chain.
    pending_certificate_verify: Option<CertificateVerify>,

    /// Buffered ciphertext from the socket waiting to be parsed
    /// into records.
    inbound_buf: Vec<u8>,

    /// Plaintext queue — handshake-protected handshake bytes that
    /// arrive concatenated across multiple records.
    handshake_inbound: Vec<u8>,

    /// Bytes the caller still owes to the socket (e.g. our Finished).
    pending_write: Vec<u8>,

    /// ALPN protocol the server selected via EncryptedExtensions, if any.
    negotiated_alpn: Option<Vec<u8>>,

    /// Whether we've already emitted the dummy client-side
    /// ChangeCipherSpec record required by RFC 8446 Appendix D.4
    /// (middlebox compatibility mode). Real Chrome always sends this
    /// before its first encrypted client message; some strict TLS
    /// stacks (notably Google's frontend) reject the encrypted
    /// Finished with an `unexpected_message` alert if it never arrives.
    client_ccs_sent: bool,

    /// Codepoint of the ALPS extension the server echoed in its
    /// EncryptedExtensions, if any. Per draft-vvv-tls-alps when the
    /// server negotiates ALPS the client MUST follow up with a client
    /// EncryptedExtensions handshake carrying its own ALPS settings;
    /// otherwise the server aborts with `unexpected_message` (which is
    /// exactly what Google GFE does today). We remember the
    /// codepoint so we can echo whichever variant the server picked
    /// (0x4469 vs the Chrome 133+ 0x44CD).
    alps_negotiated_codepoint: Option<u16>,

    /// Sub-state machine for TLS 1.2 connections. We always start as
    /// a TLS 1.3 client; if the server's ServerHello declines to
    /// negotiate TLS 1.3 we hand the rest of the handshake here.
    /// Pure-TLS-1.3 connections never instantiate this.
    tls12_state: Option<crate::tls12::Tls12Client>,
}

/// Dummy ChangeCipherSpec record the client sends for middlebox
/// compatibility. 6 bytes: outer type 0x14, legacy version 0x0303,
/// length 1, payload 0x01.
const CLIENT_CHANGE_CIPHER_SPEC: [u8; 6] = [0x14, 0x03, 0x03, 0x00, 0x01, 0x01];

/// Body to send in the client ALPS extension for HTTP/2. The
/// draft-vvv-tls-alps spec leaves this opaque to TLS — the bytes are
/// protocol-specific. In Chromium the field stores raw HTTP/2
/// SETTINGS frame parameters (id, value pairs, 6 bytes each). Real
/// Chrome currently ships an empty client settings blob for HTTP/2
/// because the server only needs to know the client supports ALPS;
/// the client's actual SETTINGS arrive over the application channel.
/// Empty is also what BoringSSL's `SSL_add_application_settings`
/// accepts and what Google GFE expects to receive.
fn chrome_h2_client_alps_settings() -> Vec<u8> {
    Vec::new()
}

impl TlsClient {
    /// Build a fresh client. The initial ephemeral key share is
    /// generated for the first entry in the profile's
    /// `supported_groups`, so configuring a profile that doesn't list
    /// X25519MlKem768 (e.g. an older Chrome or a debug profile) doesn't
    /// silently ship a key share for a group we no longer claim to
    /// support. If a profile lists nothing this falls back to X25519,
    /// which is the broadest TLS 1.3 group every server speaks. If the
    /// server replies HRR demanding a different group we generate a
    /// new one for that group.
    pub fn new(config: TlsClientConfig) -> Result<Self> {
        let initial_group = config
            .profile
            .supported_groups
            .first()
            .copied()
            .unwrap_or(NamedGroup::X25519);
        let (secrets, pub_bytes) = key_share_generate(initial_group)?;
        let classical_pending =
            config.profile.include_classical_x25519_keyshare && initial_group != NamedGroup::X25519;
        let (classical_secrets, classical_public) = if classical_pending {
            let (s, p) = key_share_generate(NamedGroup::X25519)?;
            (Some(s), p)
        } else {
            (None, Vec::new())
        };
        Ok(Self {
            state: State::AwaitServerHello,
            server_name: config.server_name,
            profile: config.profile,
            transcript: None,
            client_hello_bytes: None,
            chosen_private: Some(secrets),
            chosen_group: initial_group,
            chosen_public: pub_bytes,
            classical_secrets,
            classical_public,
            hrr_already_seen: false,
            original_had_padding: false,
            seed: 0,
            saved_random: [0u8; 32],
            saved_session_id: Vec::new(),
            aead: None,
            hash: None,
            secret_chain: None,
            client_handshake_secret: None,
            server_handshake_secret: None,
            decrypt_cipher: None,
            encrypt_cipher: None,
            application_decrypt: None,
            application_encrypt: None,
            transcript_at_server_hello: None,
            transcript_at_certificate: None,
            server_certificate: None,
            pending_certificate_verify: None,
            inbound_buf: Vec::new(),
            handshake_inbound: Vec::new(),
            pending_write: Vec::new(),
            negotiated_alpn: None,
            client_ccs_sent: false,
            alps_negotiated_codepoint: None,
            tls12_state: None,
        })
    }

    /// Negotiated SNI hostname.
    pub fn server_name(&self) -> &str {
        &self.server_name
    }

    /// ALPN protocol the server selected (e.g. `b"h2"` or
    /// `b"http/1.1"`). `None` if the server did not echo any ALPN.
    pub fn negotiated_alpn(&self) -> Option<&[u8]> {
        if let Some(t12) = self.tls12_state.as_ref() {
            return t12.negotiated_alpn();
        }
        self.negotiated_alpn.as_deref()
    }

    /// True iff the handshake has finished and application data
    /// can flow.
    pub fn is_handshake_complete(&self) -> bool {
        if let Some(t12) = self.tls12_state.as_ref() {
            return t12.is_handshake_complete();
        }
        matches!(self.state, State::Established)
    }

    /// True iff the connection has been closed.
    pub fn is_closed(&self) -> bool {
        if let Some(t12) = self.tls12_state.as_ref() {
            return t12.is_closed();
        }
        matches!(self.state, State::Closed)
    }

    /// Borrow the [`ChromeProfile`] used to build the ClientHello.
    pub fn profile(&self) -> &ChromeProfile {
        &self.profile
    }

    /// Build and emit the first record (ClientHello inside a
    /// TLSPlaintext). Caller writes the returned bytes to the
    /// socket.
    pub fn write_client_hello(&mut self, seed: u64) -> Result<Vec<u8>> {
        if self.client_hello_bytes.is_some() {
            return Err(Error::protocol("TlsClient", "ClientHello already written"));
        }
        let mut random = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut random);
        let mut session_id = vec![0u8; 32];
        rand::thread_rng().fill_bytes(&mut session_id);

        self.seed = seed;
        self.saved_random = random;
        self.saved_session_id = session_id.clone();

        let hello = self.build_client_hello(None, false)?;
        self.original_had_padding = hello
            .extensions
            .iter()
            .any(|e| matches!(e.body, crate::extension::ExtensionBody::Padding(_)));
        let handshake_bytes = hello.encode_handshake_message()?;
        self.client_hello_bytes = Some(handshake_bytes.clone());
        // Real Chrome and OpenSSL both use legacy_record_version=0x0301
        // (TLS 1.0) on the outer record header carrying the initial
        // ClientHello. Some middleboxes treat 0x0303 here as a non-
        // browser tell; matching the wire shape keeps us indistinguishable
        // from a real Chrome handshake.
        Ok(PlaintextRecordWriter::write_with_version(
            ContentType::Handshake,
            &handshake_bytes,
            crate::record::LEGACY_RECORD_VERSION_INITIAL_HELLO,
        ))
    }

    /// Build the [`ClientHello`] for either the initial Hello
    /// (`is_retry = false`) or the post-HRR retry Hello
    /// (`is_retry = true`).
    ///
    /// On HRR retries, RFC 8446 §4.1.2 requires the extension set
    /// to stay identical to the original Hello apart from
    /// `key_share` (replaced) and `cookie` (added). We honour that
    /// by forcing `include_padding` on the retry to match whatever
    /// the original Hello did — independent of whether the HRR
    /// included a cookie.
    fn build_client_hello(&self, cookie: Option<Vec<u8>>, is_retry: bool) -> Result<ClientHello> {
        // Initial Hello: ship one entry for the post-quantum hybrid
        // plus, if the profile wants it, a classical X25519 entry so
        // the server can pick X25519 without an HRR. Post-HRR retry:
        // RFC 8446 §4.1.4 requires exactly one entry for the group
        // the server picked, so we drop the secondary entirely.
        let mut key_shares = Vec::with_capacity(2);
        key_shares.push(KeyShareEntry {
            group: self.chosen_group,
            key_exchange: self.chosen_public.clone(),
        });
        if !is_retry
            && self.profile.include_classical_x25519_keyshare
            && !self.classical_public.is_empty()
            && self.chosen_group != NamedGroup::X25519
        {
            key_shares.push(KeyShareEntry {
                group: NamedGroup::X25519,
                key_exchange: self.classical_public.clone(),
            });
        }
        let inputs = HandshakeInputs {
            server_name: Some(&self.server_name),
            random: self.saved_random,
            session_id: self.saved_session_id.clone(),
            key_shares,
            seed: self.seed,
        };

        let mut profile = self.profile.clone();
        if is_retry {
            profile.include_padding = self.original_had_padding;
        }

        let mut hello: ClientHello = if is_retry {
            profile.build_retry_client_hello(inputs)?
        } else {
            profile.build_client_hello(inputs)?
        };
        if let Some(cookie_bytes) = cookie {
            hello.set_cookie(cookie_bytes);
        }
        Ok(hello)
    }

    fn build_retry_client_hello_bytes(&self, cookie: Option<Vec<u8>>) -> Result<Vec<u8>> {
        let hello = self.build_client_hello(cookie, true)?;
        hello.encode_handshake_message()
    }

    /// Feed bytes from the socket. May produce bytes to write back
    /// (e.g. our Finished after we verify the server) or decrypted
    /// application data (after handshake completion).
    pub fn process_received(&mut self, bytes: &[u8]) -> Result<StepOutput> {
        // Once the orchestrator has noticed the server picked TLS 1.2,
        // all further bytes are owned by the TLS 1.2 sub-state machine.
        if let Some(t12) = self.tls12_state.as_mut() {
            let t12_step = t12.process_received(bytes)?;
            return Ok(StepOutput {
                bytes_to_write: t12_step.bytes_to_write,
                application_data: t12_step.application_data,
                closed: t12_step.closed,
                alert: t12_step.alert,
            });
        }
        self.inbound_buf.extend_from_slice(bytes);
        let mut output = StepOutput::default();

        loop {
            // If a prior iteration handed off to TLS 1.2, flush the
            // remaining un-consumed bytes through that sub-state
            // machine and stop iterating here.
            if let Some(t12) = self.tls12_state.as_mut() {
                let pending = std::mem::take(&mut self.inbound_buf);
                let t12_step = t12.process_received(&pending)?;
                output.bytes_to_write.extend(t12_step.bytes_to_write);
                output.application_data.extend(t12_step.application_data);
                if t12_step.closed {
                    output.closed = true;
                    output.alert = t12_step.alert;
                }
                break;
            }
            let parsed = RecordReader::read_one(&self.inbound_buf)?;
            let Some((content_type, _legacy_version, body, total)) = parsed else {
                break;
            };
            self.inbound_buf.drain(..total);

            match content_type {
                ContentType::ChangeCipherSpec => {
                    // RFC 8446 §5: client may receive 1 plaintext CCS;
                    // accept silently.
                }
                ContentType::Handshake => {
                    self.handshake_inbound.extend_from_slice(&body);
                    self.drain_handshake_messages(&mut output, /*encrypted=*/ false)?;
                }
                ContentType::ApplicationData => {
                    let mut header = [0u8; 5];
                    header[0] = ContentType::ApplicationData.as_u8();
                    header[1..3].copy_from_slice(&[0x03, 0x03]);
                    header[3..5].copy_from_slice(&(body.len() as u16).to_be_bytes());

                    let cipher = match self.state {
                        State::AwaitEncryptedExtensions
                        | State::AwaitCertificate
                        | State::AwaitCertificateVerify
                        | State::AwaitServerFinished => self.decrypt_cipher.as_mut(),
                        State::Established => self.application_decrypt.as_mut(),
                        _ => None,
                    };
                    let cipher = cipher.ok_or_else(|| {
                        Error::protocol(
                            "ApplicationData",
                            format!("received encrypted record while in state {:?}", self.state),
                        )
                    })?;
                    let (inner_type, plaintext) = cipher.decrypt(&header, &body)?;
                    match inner_type {
                        ContentType::Handshake => {
                            self.handshake_inbound.extend_from_slice(&plaintext);
                            self.drain_handshake_messages(&mut output, /*encrypted=*/ true)?;
                        }
                        ContentType::ApplicationData => {
                            output.application_data.extend_from_slice(&plaintext);
                        }
                        ContentType::Alert => {
                            // 2-byte alert: level + description.
                            // Surface the description so the caller
                            // can diagnose fingerprint/handshake
                            // rejections without packet captures.
                            let (level, desc) = parse_alert(&plaintext);
                            output.alert = Some((level, desc));
                            self.state = State::Closed;
                            output.closed = true;
                            return Ok(output);
                        }
                        ContentType::ChangeCipherSpec | ContentType::Unknown(_) => {}
                    }
                }
                ContentType::Alert => {
                    let (level, desc) = parse_alert(&body);
                    output.alert = Some((level, desc));
                    self.state = State::Closed;
                    output.closed = true;
                    return Ok(output);
                }
                ContentType::Unknown(_) => {
                    return Err(Error::protocol(
                        "record",
                        format!("unknown record content type {}", content_type.as_u8()),
                    ));
                }
            }
        }

        // After a TLS 1.2 handoff the sub-state machine emits its
        // ClientKeyExchange/CCS/Finished into output.bytes_to_write
        // directly; we still need to flush any pending TLS 1.3
        // write-buffer that accumulated before the handoff (there is
        // none in practice, but the invariant matters).
        if !self.pending_write.is_empty() {
            output.bytes_to_write.append(&mut self.pending_write);
        }
        Ok(output)
    }

    fn drain_handshake_messages(
        &mut self,
        output: &mut StepOutput,
        _encrypted: bool,
    ) -> Result<()> {
        while let Some(msg) = HandshakeMessage::read_one(&self.handshake_inbound)? {
            let (msg_type, body, raw, raw_len) = (
                msg.msg_type,
                msg.body.to_vec(),
                msg.raw.to_vec(),
                msg.raw.len(),
            );
            self.handshake_inbound.drain(..raw_len);
            self.dispatch_handshake_message(msg_type, &body, &raw, output)?;
        }
        Ok(())
    }

    fn dispatch_handshake_message(
        &mut self,
        msg_type: HandshakeType,
        body: &[u8],
        raw: &[u8],
        output: &mut StepOutput,
    ) -> Result<()> {
        match (self.state, msg_type) {
            (State::AwaitServerHello, HandshakeType::ServerHello) => {
                self.handle_server_hello(body, raw)?;
            }
            (State::AwaitEncryptedExtensions, HandshakeType::EncryptedExtensions) => {
                let ee = EncryptedExtensions::parse(body)?;
                self.negotiated_alpn = ee
                    .extensions
                    .iter()
                    .find(|x| x.extension_type == ExtensionType::Alpn.as_u16())
                    .and_then(|raw| parse_alpn_protocol(&raw.data));
                self.alps_negotiated_codepoint = ee
                    .extensions
                    .iter()
                    .find(|x| {
                        x.extension_type == ExtensionType::ApplicationSettings.as_u16()
                            || x.extension_type == ExtensionType::ApplicationSettingsNew.as_u16()
                    })
                    .map(|raw| raw.extension_type);
                self.update_transcript(raw);
                self.state = State::AwaitCertificate;
            }
            (State::AwaitCertificate, HandshakeType::Certificate) => {
                let cert = Certificate::parse(body)?;
                self.update_transcript(raw);
                let hash = self.hash.expect("hash set");
                self.transcript_at_certificate = Some(self.transcript_snapshot(hash));
                self.server_certificate = Some(cert);
                self.state = State::AwaitCertificateVerify;
            }
            (State::AwaitCertificate, HandshakeType::CompressedCertificate) => {
                // RFC 8879 §4: decompress the body, parse the
                // resulting Certificate, and verify the chain
                // exactly as if it had been received uncompressed.
                // For the transcript hash we feed the *wire bytes*
                // (the CompressedCertificate as-received) — RFC 8879
                // does not redirect transcript hashing to a
                // synthesized Certificate; only the parse-and-
                // verify path uses the decompressed contents.
                // Empirically Cloudflare and BoringSSL both depend
                // on this behaviour: hashing the synthesized
                // Certificate produces a transcript that does not
                // match the server's CertificateVerify signature.
                let compressed = CompressedCertificate::parse(body)?;
                let synth = compressed.into_synthetic_certificate_message()?;
                let cert = Certificate::parse(&synth[4..])?;
                self.update_transcript(raw);
                let hash = self.hash.expect("hash set");
                self.transcript_at_certificate = Some(self.transcript_snapshot(hash));
                self.server_certificate = Some(cert);
                self.state = State::AwaitCertificateVerify;
            }
            (State::AwaitCertificateVerify, HandshakeType::CertificateVerify) => {
                let cv = CertificateVerify::parse(body)?;
                self.handle_certificate_verify(&cv)?;
                self.pending_certificate_verify = Some(cv);
                self.update_transcript(raw);
                self.state = State::AwaitServerFinished;
            }
            (State::AwaitServerFinished, HandshakeType::Finished) => {
                self.handle_server_finished(body, raw, output)?;
            }
            (State::Established, HandshakeType::NewSessionTicket) => {
                let _ticket = NewSessionTicket::parse(body)?;
                // Tickets accepted but currently ignored; PSK
                // resumption is a follow-on phase.
            }
            (state, msg) => {
                return Err(Error::protocol(
                    "TlsClient",
                    format!("unexpected handshake {:?} in state {:?}", msg, state),
                ));
            }
        }
        Ok(())
    }

    fn handle_server_hello(&mut self, body: &[u8], raw: &[u8]) -> Result<()> {
        let sh = ServerHello::parse(body)?;
        if sh.is_hello_retry_request() {
            return self.handle_hello_retry_request(sh, raw);
        }
        if sh.negotiated_version() == ProtocolVersion::Tls12 {
            return self.handoff_to_tls12(sh, raw);
        }
        if sh.negotiated_version() != ProtocolVersion::Tls13 {
            return Err(Error::protocol(
                "ServerHello",
                format!(
                    "server selected {:?} but this client only supports TLS 1.3 and TLS 1.2",
                    sh.negotiated_version()
                ),
            ));
        }
        let (hash, aead) = cipher_suite_pair(sh.cipher_suite).ok_or_else(|| {
            Error::protocol(
                "ServerHello",
                format!(
                    "server selected unsupported cipher suite {:?}",
                    sh.cipher_suite
                ),
            )
        })?;
        self.hash = Some(hash);
        self.aead = Some(aead);

        let (group, server_key) = sh.negotiated_key_share().ok_or_else(|| {
            Error::protocol("ServerHello", "no key_share extension in ServerHello")
        })?;
        // We may have shipped two key shares on the initial Hello —
        // the PQ hybrid (chosen_group) and a classical X25519
        // fallback (classical_secrets). If the server picked the
        // classical group, swap our active secrets to the classical
        // one before deriving the shared secret. The same group ID
        // must remain consistent for the rest of the handshake.
        if group != self.chosen_group {
            if group == NamedGroup::X25519 && self.classical_secrets.is_some() {
                let classical = self.classical_secrets.take().expect("just checked");
                let classical_pub = std::mem::take(&mut self.classical_public);
                self.chosen_private = Some(classical);
                self.chosen_group = NamedGroup::X25519;
                self.chosen_public = classical_pub;
            } else {
                return Err(Error::protocol(
                    "ServerHello",
                    format!(
                        "server selected key_share group {:?} but our active key share \
                         was for group {:?}; this should have been resolved by HRR",
                        group, self.chosen_group
                    ),
                ));
            }
        }

        // Initialize transcript and replay ClientHello, OR — if a
        // HelloRetryRequest already populated the transcript with
        // the synthetic message + HRR + 2nd ClientHello — just
        // append this real ServerHello.
        let ch_sh_hash = if self.hrr_already_seen {
            let transcript = self
                .transcript
                .as_mut()
                .expect("transcript present after HRR");
            transcript.update(raw);
            transcript.snapshot()
        } else {
            let mut transcript = TranscriptHasher::new(hash);
            let ch_bytes = self
                .client_hello_bytes
                .as_ref()
                .ok_or_else(|| Error::protocol("ServerHello", "ClientHello bytes not captured"))?;
            transcript.update(ch_bytes);
            transcript.update(raw);
            let snapshot = transcript.snapshot();
            self.transcript = Some(transcript);
            snapshot
        };
        self.transcript_at_server_hello = Some(ch_sh_hash.clone());

        // ECDHE shared secret for the negotiated group.
        let private = self.chosen_private.take().ok_or_else(|| {
            Error::protocol("ServerHello", "ephemeral private key already consumed")
        })?;
        let shared = key_share_agree(self.chosen_group, private, &server_key)?;
        let chain = SecretChain::new(hash, &shared);
        let client_handshake = chain.client_handshake_traffic_secret(&ch_sh_hash);
        let server_handshake = chain.server_handshake_traffic_secret(&ch_sh_hash);

        let client_keys =
            TrafficKeys::derive(hash, &client_handshake, aead.key_len(), aead.nonce_len());
        let server_keys =
            TrafficKeys::derive(hash, &server_handshake, aead.key_len(), aead.nonce_len());

        self.encrypt_cipher = Some(RecordCipher::new(aead, &client_keys)?);
        self.decrypt_cipher = Some(RecordCipher::new(aead, &server_keys)?);
        self.client_handshake_secret = Some(client_handshake);
        self.server_handshake_secret = Some(server_handshake);
        self.secret_chain = Some(chain);

        self.state = State::AwaitEncryptedExtensions;
        Ok(())
    }

    fn update_transcript(&mut self, bytes: &[u8]) {
        if let Some(transcript) = self.transcript.as_mut() {
            transcript.update(bytes);
        }
    }

    /// Drop into TLS 1.2 mode after the server's ServerHello declines
    /// to negotiate TLS 1.3. Builds the TLS 1.2 sub-state machine and
    /// hands it the ClientHello + ServerHello transcript so the
    /// downstream Finished MACs line up.
    fn handoff_to_tls12(&mut self, sh: ServerHello, sh_raw: &[u8]) -> Result<()> {
        let suite = crate::tls12::tls12_cipher_pair(sh.cipher_suite).ok_or_else(|| {
            Error::protocol(
                "ServerHello",
                format!(
                    "server selected TLS 1.2 cipher {:?} which this client does not implement",
                    sh.cipher_suite
                ),
            )
        })?;

        // Build the transcript hasher and seed it with the
        // ClientHello + this ServerHello. The TLS 1.2 sub-state machine
        // continues to append every subsequent handshake message.
        let mut transcript = TranscriptHasher::new(suite.hash);
        let ch_bytes = self
            .client_hello_bytes
            .as_ref()
            .ok_or_else(|| Error::protocol("ServerHello", "ClientHello bytes not captured"))?;
        transcript.update(ch_bytes);
        transcript.update(sh_raw);

        // ALPN can already arrive in the ServerHello at TLS 1.2 (the
        // extension is allowed in either ServerHello or
        // EncryptedExtensions). Surface what the server picked so the
        // caller (steer-http) selects HTTP/2 vs HTTP/1.1 correctly.
        let negotiated_alpn = sh
            .extensions
            .iter()
            .find(|x| x.extension_type == ExtensionType::Alpn.as_u16())
            .and_then(|raw| parse_alpn_protocol(&raw.data));

        // RFC 7627: when both peers advertise extended_master_secret,
        // the master secret derivation switches to the session-hash
        // form. The server echoes the extension in ServerHello to
        // confirm — if the extension is absent we MUST fall back to
        // the legacy formula.
        let use_extended_master_secret = sh
            .extensions
            .iter()
            .any(|x| x.extension_type == ExtensionType::ExtendedMasterSecret.as_u16());

        let config = crate::tls12::Tls12ClientConfig {
            suite,
            server_chain: Vec::new(),
            server_name: self.server_name.clone(),
            client_random: self.saved_random,
            server_random: sh.random,
            transcript,
            negotiated_alpn,
            use_extended_master_secret,
        };
        self.tls12_state = Some(crate::tls12::Tls12Client::new(config));
        self.state = State::Tls12;
        Ok(())
    }

    /// HelloRetryRequest path (RFC 8446 §4.1.4):
    ///
    /// 1. Lock to the cipher suite the server picked (we now know
    ///    the hash, so we can build the synthetic transcript).
    /// 2. Synthesise the message-hash entry that replaces the first
    ///    ClientHello in the running transcript:
    ///    `0xFE || 00 00 hash_len || hash(ClientHello1)`.
    /// 3. Update the transcript with the synthetic + the HRR bytes.
    /// 4. Generate a fresh key_share for the group the HRR demanded.
    /// 5. Rebuild the ClientHello with that key_share + any cookie
    ///    the server gave us.
    /// 6. Send the new ClientHello.
    /// 7. Stay in `AwaitServerHello` and wait for the real
    ///    ServerHello.
    fn handle_hello_retry_request(&mut self, hrr: ServerHello, raw: &[u8]) -> Result<()> {
        if self.hrr_already_seen {
            return Err(Error::protocol(
                "HelloRetryRequest",
                "received a second HelloRetryRequest — illegal per RFC 8446 §4.1.4",
            ));
        }
        self.hrr_already_seen = true;

        let (hash, _aead) = cipher_suite_pair(hrr.cipher_suite).ok_or_else(|| {
            Error::protocol(
                "HelloRetryRequest",
                format!(
                    "server selected unsupported cipher suite {:?}",
                    hrr.cipher_suite
                ),
            )
        })?;
        self.hash = Some(hash);

        let requested_group = hrr_requested_group(&hrr.extensions).ok_or_else(|| {
            Error::protocol(
                "HelloRetryRequest",
                "HRR did not carry a key_share extension naming a NamedGroup",
            )
        })?;
        let cookie = hrr_cookie(&hrr.extensions);

        let ch1_bytes = self
            .client_hello_bytes
            .clone()
            .ok_or_else(|| Error::protocol("HelloRetryRequest", "ClientHello bytes missing"))?;
        let ch1_hash = hash.digest(&ch1_bytes);
        let mut synthetic = Vec::with_capacity(4 + ch1_hash.len());
        synthetic.push(HandshakeType::MessageHash.as_u8());
        synthetic.push(0);
        synthetic.push(0);
        synthetic.push(ch1_hash.len() as u8);
        synthetic.extend_from_slice(&ch1_hash);

        let mut transcript = TranscriptHasher::new(hash);
        transcript.update(&synthetic);
        transcript.update(raw);
        self.transcript = Some(transcript);

        let (new_secrets, new_pub) = key_share_generate(requested_group)?;
        self.chosen_group = requested_group;
        self.chosen_public = new_pub;
        self.chosen_private = Some(new_secrets);

        let new_ch_bytes = self.build_retry_client_hello_bytes(cookie)?;
        self.client_hello_bytes = Some(new_ch_bytes.clone());

        if let Some(transcript) = self.transcript.as_mut() {
            transcript.update(&new_ch_bytes);
        }

        let record = PlaintextRecordWriter::write(ContentType::Handshake, &new_ch_bytes);
        self.pending_write.extend_from_slice(&record);
        Ok(())
    }

    fn transcript_snapshot(&self, _hash: HashAlgorithm) -> Vec<u8> {
        self.transcript
            .as_ref()
            .expect("transcript present after ServerHello")
            .snapshot()
    }

    fn handle_certificate_verify(&mut self, cv: &CertificateVerify) -> Result<()> {
        let cert = self
            .server_certificate
            .as_ref()
            .ok_or_else(|| Error::protocol("CertificateVerify", "no Certificate seen yet"))?;
        let transcript_hash = self
            .transcript_at_certificate
            .as_ref()
            .ok_or_else(|| Error::protocol("CertificateVerify", "transcript snapshot missing"))?;
        let signed_data = certificate_verify_signed_data(transcript_hash);
        verify_server_chain_and_signature(
            cert,
            &self.server_name,
            cv.algorithm,
            &signed_data,
            &cv.signature,
        )
    }

    fn handle_server_finished(
        &mut self,
        body: &[u8],
        raw: &[u8],
        output: &mut StepOutput,
    ) -> Result<()> {
        let hash = self.hash.expect("hash set");
        let aead = self.aead.expect("aead set");
        let server_handshake = self
            .server_handshake_secret
            .clone()
            .ok_or_else(|| Error::protocol("Finished", "server handshake secret missing"))?;
        let client_handshake = self
            .client_handshake_secret
            .clone()
            .ok_or_else(|| Error::protocol("Finished", "client handshake secret missing"))?;

        let transcript_pre_finished = self
            .transcript
            .as_ref()
            .expect("transcript present")
            .snapshot();

        let server_finished_key = crate::key_schedule::hkdf_expand_label(
            hash,
            &server_handshake,
            "finished",
            &[],
            hash.output_len(),
        );
        let expected =
            compute_finished_verify_data(hash, &server_finished_key, &transcript_pre_finished);
        let received = Finished::parse(body);
        if expected != received.verify_data {
            return Err(Error::protocol(
                "Finished",
                "server Finished MAC verification failed",
            ));
        }
        self.update_transcript(raw);

        let transcript_after_server_finished = self
            .transcript
            .as_ref()
            .expect("transcript present")
            .snapshot();

        let (client_application_secret, server_application_secret) = {
            let chain = self
                .secret_chain
                .as_ref()
                .ok_or_else(|| Error::protocol("Finished", "secret chain missing"))?;
            (
                chain.client_application_traffic_secret(&transcript_after_server_finished),
                chain.server_application_traffic_secret(&transcript_after_server_finished),
            )
        };

        let client_app_keys = TrafficKeys::derive(
            hash,
            &client_application_secret,
            aead.key_len(),
            aead.nonce_len(),
        );
        let server_app_keys = TrafficKeys::derive(
            hash,
            &server_application_secret,
            aead.key_len(),
            aead.nonce_len(),
        );

        let client_finished_key = crate::key_schedule::hkdf_expand_label(
            hash,
            &client_handshake,
            "finished",
            &[],
            hash.output_len(),
        );
        let mut handshake_encrypt = self
            .encrypt_cipher
            .take()
            .ok_or_else(|| Error::protocol("Finished", "encrypt cipher missing"))?;
        if !self.client_ccs_sent {
            output
                .bytes_to_write
                .extend_from_slice(&CLIENT_CHANGE_CIPHER_SPEC);
            self.client_ccs_sent = true;
        }

        // Per draft-vvv-tls-alps section 4: when the server negotiates
        // ALPS in its EncryptedExtensions, the client MUST send back
        // its own EncryptedExtensions message carrying the
        // `application_settings` extension under the SAME codepoint
        // before sending its Finished. Skipping this is what makes
        // Google GFE abort the handshake with `unexpected_message`
        // (alert 10) right after our Finished arrives.
        //
        // We update the running transcript with the client-EE bytes so
        // OUR Finished MAC is computed over the correct context, then
        // also emit the encrypted record on the wire.
        if let Some(codepoint) = self.alps_negotiated_codepoint {
            let alps_settings = chrome_h2_client_alps_settings();
            let client_ee = encode_client_encrypted_extensions(&[(codepoint, alps_settings)]);
            self.update_transcript(&client_ee);
            let ee_record = handshake_encrypt.encrypt(ContentType::Handshake, &client_ee)?;
            output.bytes_to_write.extend_from_slice(&ee_record);
        }

        // Now that the (optional) client EE is in the transcript, derive
        // our Finished MAC and encode the Finished handshake message.
        let transcript_with_client_ee = self
            .transcript
            .as_ref()
            .expect("transcript present")
            .snapshot();
        let our_verify_data =
            compute_finished_verify_data(hash, &client_finished_key, &transcript_with_client_ee);
        let our_finished = encode_finished_message(&our_verify_data);

        let record = handshake_encrypt.encrypt(ContentType::Handshake, &our_finished)?;
        output.bytes_to_write.extend_from_slice(&record);
        self.update_transcript(&our_finished);

        // Application traffic secrets are anchored at the
        // ClientHello..server Finished transcript per RFC 8446 §7.1.
        // The client EE (when present) lands AFTER that snapshot in the
        // chain but is fed only into the *client* Finished MAC, not
        // into the application secrets — exactly matching what
        // BoringSSL/Chrome do. We keep this binding explicit.
        let _ = transcript_after_server_finished;

        self.application_encrypt = Some(RecordCipher::new(aead, &client_app_keys)?);
        self.application_decrypt = Some(RecordCipher::new(aead, &server_app_keys)?);
        self.encrypt_cipher = None;
        self.decrypt_cipher = None;

        self.state = State::Established;
        Ok(())
    }

    /// Encrypt application data and return the ciphertext record.
    pub fn write_application(&mut self, plaintext: &[u8]) -> Result<Vec<u8>> {
        if let Some(t12) = self.tls12_state.as_mut() {
            return t12.write_application(plaintext);
        }
        if !self.is_handshake_complete() {
            return Err(Error::protocol(
                "TlsClient",
                "cannot write application data before handshake completes",
            ));
        }
        let cipher = self
            .application_encrypt
            .as_mut()
            .ok_or_else(|| Error::protocol("TlsClient", "application encrypt cipher missing"))?;
        let mut out = Vec::new();
        for chunk in plaintext.chunks(crate::record::MAX_PLAINTEXT) {
            let record = cipher.encrypt(ContentType::ApplicationData, chunk)?;
            out.extend_from_slice(&record);
        }
        Ok(out)
    }

    /// Emit a close_notify alert encrypted under the current
    /// application keys, then mark the connection closed locally.
    pub fn write_close_notify(&mut self) -> Result<Vec<u8>> {
        if !self.is_handshake_complete() {
            self.state = State::Closed;
            return Ok(Vec::new());
        }
        let cipher = self
            .application_encrypt
            .as_mut()
            .ok_or_else(|| Error::protocol("TlsClient", "application encrypt cipher missing"))?;
        // close_notify alert: level=warning(1), description=close_notify(0)
        let alert = [0x01, 0x00];
        let record = cipher.encrypt(ContentType::Alert, &alert)?;
        self.state = State::Closed;
        Ok(record)
    }

    /// Placeholder for server-extension introspection (e.g. ALPN echo).
    /// Returns `None` until the [`crate::state`] state machine starts
    /// retaining parsed EncryptedExtensions for callers — a follow-on
    /// enhancement that doesn't change the wire fingerprint.
    pub fn server_extension(&self, _kind: ExtensionType) -> Option<Vec<u8>> {
        None
    }
}

fn hrr_requested_group(extensions: &[RawExtension]) -> Option<NamedGroup> {
    let ks = RawExtension::find(extensions, ExtensionType::KeyShare)?;
    if ks.data.len() < 2 {
        return None;
    }
    let group = u16::from_be_bytes([ks.data[0], ks.data[1]]);
    Some(NamedGroup::from_u16(group))
}

/// Parse the body of an ALPN extension as sent by the server in
/// EncryptedExtensions. The server must echo a single
/// ProtocolName, prefixed by the standard u16+u8 wrapping
/// (RFC 7301 §3.1).
fn parse_alpn_protocol(data: &[u8]) -> Option<Vec<u8>> {
    if data.len() < 2 {
        return None;
    }
    let outer_len = u16::from_be_bytes([data[0], data[1]]) as usize;
    let outer_end = 2usize.checked_add(outer_len)?;
    if outer_len == 0 || data.len() < outer_end {
        return None;
    }
    let inner_len = data[2] as usize;
    let inner_start = 3usize;
    let inner_end = inner_start.checked_add(inner_len)?;
    if inner_end > outer_end {
        return None;
    }
    Some(data[inner_start..inner_end].to_vec())
}

fn hrr_cookie(extensions: &[RawExtension]) -> Option<Vec<u8>> {
    let cookie = RawExtension::find(extensions, ExtensionType::Cookie)?;
    if cookie.data.len() < 2 {
        return Some(Vec::new());
    }
    let len = u16::from_be_bytes([cookie.data[0], cookie.data[1]]) as usize;
    if cookie.data.len() < 2 + len {
        return Some(Vec::new());
    }
    Some(cookie.data[2..2 + len].to_vec())
}
