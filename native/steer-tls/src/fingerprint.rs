//! JA3 and JA4 fingerprint computation over a [`ClientHello`].
//!
//! Both fingerprints summarise the *shape* of a TLS handshake into a
//! short string an anti-bot system can hash. They differ in the
//! details — JA3 hashes the extension list in observed order; JA4
//! sorts the extensions before hashing precisely because Chrome
//! started shuffling extensions in M110.
//!
//! ## JA3
//!
//! `JA3 = SSLVersion,Cipher,SSLExtension,EllipticCurve,EllipticCurvePointFormat`
//! where every list is comma-separated decimal u16 values, GREASE
//! values stripped. The resulting string is hashed with MD5 to
//! produce the JA3 hash.
//!
//! ## JA4
//!
//! `JA4 = JA4_a "_" JA4_b "_" JA4_c`. The header part `JA4_a`
//! summarises protocol/version/SNI/cipher count/extension count/ALPN
//! into 10 readable characters. `JA4_b` is the first 12 hex chars of
//! `SHA256(sorted ciphers, GREASE removed)`. `JA4_c` is the first 12
//! hex chars of `SHA256(sorted extensions excluding GREASE/SNI/ALPN
//! "_" signature_algorithms in original order)`. Reference:
//! <https://github.com/FoxIO-LLC/ja4>.
//!
//! This mirrors FoxIO/tls.peet.ws exactly: every non-GREASE extension is
//! counted (the `padding` extension included), and the sorted `JA4_c`
//! list drops only SNI (0x0000) and ALPN (0x0010). We deliberately do
//! **not** special-case padding here — instead the profile builder only
//! emits `padding` in BoringSSL's 256..=511 byte window, so real
//! Chrome-shaped hellos (with the large post-quantum key_share) carry no
//! padding on the wire and the count naturally lands at 17.
//!
//! Both functions take a borrowed `ClientHello` so they can be used
//! by the state machine layer (for telemetry / observability) and by
//! tests (for byte-exact assertions).

use crate::extension::ExtensionBody;
use crate::grease::GREASE_VALUES;
use crate::handshake::client_hello::ClientHello;
use crate::protocol::{ExtensionType, ProtocolVersion};

/// JA3 fingerprint summary of a [`ClientHello`].
#[derive(Debug, Clone)]
pub struct Ja3Fingerprint {
    /// Comma-separated string in JA3 form.
    pub raw: String,
    /// Hex-lowercase MD5 hash of `raw`.
    pub hash: String,
}

/// JA4 fingerprint summary of a [`ClientHello`].
#[derive(Debug, Clone)]
pub struct Ja4Fingerprint {
    /// Header (10 ASCII characters): protocol, version, SNI, cipher
    /// count, extension count, ALPN-2-char.
    pub header: String,
    /// First 12 hex chars of SHA-256 of the sorted cipher list.
    pub cipher_hash: String,
    /// First 12 hex chars of SHA-256 of the sorted extension list +
    /// `_` + signature_algorithms in original order.
    pub extension_hash: String,
}

impl Ja4Fingerprint {
    /// Format as `JA4_a_JA4_b_JA4_c`.
    pub fn formatted(&self) -> String {
        format!(
            "{}_{}_{}",
            self.header, self.cipher_hash, self.extension_hash
        )
    }
}

/// Compute the JA3 fingerprint of `hello`.
pub fn ja3(hello: &ClientHello) -> Ja3Fingerprint {
    let version = hello.legacy_version.as_u16();

    let ciphers: Vec<u16> = hello
        .cipher_suites
        .iter()
        .map(|c| c.as_u16())
        .filter(|v| !is_grease(*v))
        .collect();

    let extension_types: Vec<u16> = hello
        .extensions
        .iter()
        .map(|e| e.extension_type)
        .filter(|t| !is_grease(*t))
        .collect();

    let supported_groups = collect_supported_groups(hello);
    let ec_point_formats = collect_ec_point_formats(hello);

    let raw = format!(
        "{},{},{},{},{}",
        version,
        join_decimals(&ciphers),
        join_decimals(&extension_types),
        join_decimals(&supported_groups),
        join_decimals(&ec_point_formats),
    );
    let hash = md5_hex(raw.as_bytes());

    Ja3Fingerprint { raw, hash }
}

/// Compute the JA4 fingerprint of `hello`. Only TCP-side TLS is
/// covered here; the QUIC variant has the same structure with a
/// `q` prefix and is added when the QUIC stack lands.
pub fn ja4(hello: &ClientHello) -> Ja4Fingerprint {
    let version_label = ja4_version_label(hello);

    let sni_label = if hello
        .extensions
        .iter()
        .any(|e| e.extension_type == ExtensionType::ServerName.as_u16())
    {
        'd'
    } else {
        'i'
    };

    let cipher_count = hello
        .cipher_suites
        .iter()
        .filter(|c| !is_grease(c.as_u16()))
        .count();

    let extension_count = hello
        .extensions
        .iter()
        .filter(|e| !is_grease(e.extension_type))
        .count();

    let alpn_label = first_alpn_two_chars(hello);

    let header = format!(
        "t{}{}{:02}{:02}{}",
        version_label,
        sni_label,
        cipher_count.min(99),
        extension_count.min(99),
        alpn_label
    );

    let mut cipher_decimals: Vec<u16> = hello
        .cipher_suites
        .iter()
        .map(|c| c.as_u16())
        .filter(|v| !is_grease(*v))
        .collect();
    cipher_decimals.sort_unstable();
    let cipher_hex_list = cipher_decimals
        .iter()
        .map(|v| format!("{v:04x}"))
        .collect::<Vec<_>>()
        .join(",");
    let cipher_hash = sha256_first12_hex(cipher_hex_list.as_bytes());

    let mut extension_decimals: Vec<u16> = hello
        .extensions
        .iter()
        .map(|e| e.extension_type)
        .filter(|t| !is_grease(*t))
        .filter(|t| *t != ExtensionType::ServerName.as_u16() && *t != ExtensionType::Alpn.as_u16())
        .collect();
    extension_decimals.sort_unstable();
    let extension_hex_list = extension_decimals
        .iter()
        .map(|v| format!("{v:04x}"))
        .collect::<Vec<_>>()
        .join(",");

    let signature_algorithms = collect_signature_algorithms(hello);
    let signature_hex_list = signature_algorithms
        .iter()
        .map(|v| format!("{v:04x}"))
        .collect::<Vec<_>>()
        .join(",");

    let combined = if signature_hex_list.is_empty() {
        extension_hex_list
    } else {
        format!("{extension_hex_list}_{signature_hex_list}")
    };
    let extension_hash = sha256_first12_hex(combined.as_bytes());

    Ja4Fingerprint {
        header,
        cipher_hash,
        extension_hash,
    }
}

fn is_grease(value: u16) -> bool {
    GREASE_VALUES.contains(&value)
}

fn join_decimals(values: &[u16]) -> String {
    values
        .iter()
        .map(|v| v.to_string())
        .collect::<Vec<_>>()
        .join("-")
}

fn collect_supported_groups(hello: &ClientHello) -> Vec<u16> {
    for ext in &hello.extensions {
        if ext.extension_type == ExtensionType::SupportedGroups.as_u16() {
            if let ExtensionBody::SupportedGroups(groups) = &ext.body {
                return groups
                    .iter()
                    .map(|g| g.as_u16())
                    .filter(|v| !is_grease(*v))
                    .collect();
            }
        }
    }
    Vec::new()
}

fn collect_ec_point_formats(hello: &ClientHello) -> Vec<u16> {
    for ext in &hello.extensions {
        if ext.extension_type == ExtensionType::EcPointFormats.as_u16() {
            if let ExtensionBody::EcPointFormats(formats) = &ext.body {
                return formats.iter().map(|b| u16::from(*b)).collect();
            }
        }
    }
    Vec::new()
}

fn collect_signature_algorithms(hello: &ClientHello) -> Vec<u16> {
    for ext in &hello.extensions {
        if ext.extension_type == ExtensionType::SignatureAlgorithms.as_u16() {
            if let ExtensionBody::SignatureAlgorithms(schemes) = &ext.body {
                return schemes
                    .iter()
                    .map(|s| s.as_u16())
                    .filter(|v| !is_grease(*v))
                    .collect();
            }
        }
    }
    Vec::new()
}

fn first_alpn_two_chars(hello: &ClientHello) -> String {
    for ext in &hello.extensions {
        if ext.extension_type == ExtensionType::Alpn.as_u16() {
            if let ExtensionBody::Alpn(protocols) = &ext.body {
                if let Some(first) = protocols.first() {
                    if first.is_empty() {
                        return "00".to_string();
                    }
                    let first_byte = first[0] as char;
                    let last_byte = *first.last().unwrap() as char;
                    return format!("{first_byte}{last_byte}");
                }
            }
        }
    }
    "00".to_string()
}

fn ja4_version_label(hello: &ClientHello) -> &'static str {
    let mut highest = ProtocolVersion::Tls10;
    let mut highest_value: u16 = 0x0301;
    for ext in &hello.extensions {
        if ext.extension_type == ExtensionType::SupportedVersions.as_u16() {
            if let ExtensionBody::SupportedVersionsClient(versions) = &ext.body {
                for v in versions {
                    let raw = v.as_u16();
                    if !is_grease(raw) && raw > highest_value && raw <= 0x0304 {
                        highest_value = raw;
                        highest = *v;
                    }
                }
            }
        }
    }
    match highest {
        ProtocolVersion::Tls13 => "13",
        ProtocolVersion::Tls12 => "12",
        ProtocolVersion::Tls11 => "11",
        ProtocolVersion::Tls10 => "10",
        _ => "00",
    }
}

fn sha256_first12_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(12);
    for byte in &digest[..6] {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

/// MD5-as-hex implementation. JA3's only crypto requirement is MD5,
/// and pulling in a dedicated MD5 crate just for the fingerprint
/// helper isn't worth a dependency. Implementation follows RFC 1321
/// and is straightforward — there are no security implications since
/// MD5 here is purely an identifier hash, not a cryptographic
/// commitment.
fn md5_hex(input: &[u8]) -> String {
    let digest = md5(input);
    let mut hex = String::with_capacity(32);
    for byte in &digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

fn md5(input: &[u8]) -> [u8; 16] {
    // RFC 1321 MD5 implementation.
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5,
        9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10,
        15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    let original_len_bits = (input.len() as u64).wrapping_mul(8);
    let mut padded = input.to_vec();
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0x00);
    }
    padded.extend_from_slice(&original_len_bits.to_le_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            m[i] = u32::from_le_bytes([word[0], word[1], word[2], word[3]]);
        }

        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = if i < 16 {
                ((b & c) | (!b & d), i)
            } else if i < 32 {
                ((d & b) | (!d & c), (5 * i + 1) % 16)
            } else if i < 48 {
                (b ^ c ^ d, (3 * i + 5) % 16)
            } else {
                (c ^ (b | !d), (7 * i) % 16)
            };
            let temp = d;
            d = c;
            c = b;
            b = b.wrapping_add(
                a.wrapping_add(f)
                    .wrapping_add(K[i])
                    .wrapping_add(m[g])
                    .rotate_left(S[i]),
            );
            a = temp;
        }

        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut digest = [0u8; 16];
    digest[0..4].copy_from_slice(&a0.to_le_bytes());
    digest[4..8].copy_from_slice(&b0.to_le_bytes());
    digest[8..12].copy_from_slice(&c0.to_le_bytes());
    digest[12..16].copy_from_slice(&d0.to_le_bytes());
    digest
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extension::KeyShareEntry;
    use crate::profile::{
        chrome_desktop_2024_q4, chrome_desktop_2026_q1, chrome_desktop_latest, HandshakeInputs,
    };
    use crate::protocol::NamedGroup;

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

    /// Inputs that mirror what the live state machine ships for the
    /// Chrome-147 profile: the X25519MlKem768 post-quantum hybrid
    /// key_share (1184-byte ML-KEM-768 encapsulation key + 32-byte
    /// X25519 public) plus the classical X25519 entry. This pushes the
    /// ClientHello well past BoringSSL's 256..=511 padding window, so no
    /// `padding` extension is emitted — matching real Chrome on the wire.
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
    fn md5_matches_known_test_vectors() {
        // RFC 1321 §A.5 test vectors.
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"a"), "0cc175b9c0f1b6a831c399e269772661");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            md5_hex(b"message digest"),
            "f96b697d7cb7938d525a2f31aaf161d0"
        );
        assert_eq!(
            md5_hex(b"abcdefghijklmnopqrstuvwxyz"),
            "c3fcd3d76192e4007dfb496cca67e13b"
        );
    }

    #[test]
    fn ja3_strips_grease_and_uses_decimal_dash_format() {
        let hello = chrome_desktop_2024_q4()
            .build_client_hello(fixed_inputs())
            .unwrap();
        let fingerprint = ja3(&hello);
        // Ensure no GREASE values appear in the JA3 string.
        for grease in GREASE_VALUES.iter() {
            let needle = grease.to_string();
            assert!(
                !fingerprint.raw.contains(&format!(",{needle},"))
                    && !fingerprint.raw.contains(&format!(",{needle}-"))
                    && !fingerprint.raw.contains(&format!("-{needle},"))
                    && !fingerprint.raw.contains(&format!("-{needle}-")),
                "GREASE value {needle} leaked into JA3 string: {}",
                fingerprint.raw
            );
        }
        // Format: digits and `,` and `-` only.
        assert!(fingerprint
            .raw
            .chars()
            .all(|c| c.is_ascii_digit() || c == ',' || c == '-'));
        // Hash is 32 hex chars.
        assert_eq!(fingerprint.hash.len(), 32);
        assert!(fingerprint.hash.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn ja4_header_starts_with_t13_for_chrome_profile() {
        let hello = chrome_desktop_2024_q4()
            .build_client_hello(fixed_inputs())
            .unwrap();
        let fingerprint = ja4(&hello);
        assert!(
            fingerprint.header.starts_with("t13d"),
            "header should be t13d... for Chrome profile, got {}",
            fingerprint.header
        );
        // Must end with the ALPN 2-char marker. Chrome's profile ALPN
        // first protocol is "h2", so the marker is "h2".
        assert!(
            fingerprint.header.ends_with("h2"),
            "header should end with 'h2' for ALPN h2, got {}",
            fingerprint.header
        );
    }

    #[test]
    fn ja4_cipher_and_extension_hashes_are_12_hex_chars() {
        let hello = chrome_desktop_2024_q4()
            .build_client_hello(fixed_inputs())
            .unwrap();
        let fingerprint = ja4(&hello);
        assert_eq!(fingerprint.cipher_hash.len(), 12);
        assert_eq!(fingerprint.extension_hash.len(), 12);
        assert!(fingerprint
            .cipher_hash
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert!(fingerprint
            .extension_hash
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }

    #[test]
    fn ja4_matches_real_chrome_reference_for_2026_profile() {
        // Byte-parity guard against the real Chrome 147.0.7727.56 headed
        // oracle (docs/detector-ja4-147.md). The default 2026-Q1 profile
        // omits trust_anchors (0xCA34) to match real Chrome 147: 16
        // extensions (`t13d1516h2`) and extension hash `d8a2da3f94cd`.
        // `0xCA34` was a Chrome-146-ONLY blip (17 ext, `dcad5a053991`);
        // shipping it under our Chrome/147 UA is the UA-vs-JA4 tell DataDome
        // flags. `d8a2da3f94cd` is the dominant real-Chrome fingerprint
        // (Chrome <=145 and 147+), so matching it is correct, not automation.
        const EXPECTED: &str = "t13d1516h2_8daaf6152771_d8a2da3f94cd";
        // Build with the real PQ key_share so the wire matches live
        // Chrome: large hello, no padding extension, 16 extensions.
        let hello = chrome_desktop_2026_q1()
            .build_client_hello(pq_fixed_inputs())
            .unwrap();
        assert!(
            !hello
                .extensions
                .iter()
                .any(|e| e.extension_type == ExtensionType::Padding.as_u16()),
            "Chrome-147 hello with the PQ key_share must emit no padding (0x0015)"
        );
        assert_eq!(
            ja4(&hello).formatted(),
            EXPECTED,
            "2026-Q1 profile JA4 must match the real Chrome 147 headed oracle (count 16)"
        );
        // The alias must resolve to the same live profile / fingerprint.
        let latest = chrome_desktop_latest()
            .build_client_hello(pq_fixed_inputs())
            .unwrap();
        assert_eq!(ja4(&latest).formatted(), EXPECTED);
    }

    #[test]
    fn ja4_extension_set_matches_chrome_147_default() {
        // The default Chrome-147 profile must NOT emit trust_anchors (0xCA34 —
        // a Chrome-146-only blip that real Chrome 147 dropped; emitting it
        // under our Chrome/147 UA is the UA-vs-JA4 tell DataDome flags), must
        // NOT emit delegated_credentials (0x0022 — real Chrome dropped it),
        // and must NOT emit padding (0x0015) once the PQ key_share makes the
        // hello large. That set is exactly real Chrome 147 (`t13d1516h2`,
        // 16 extensions — docs/detector-ja4-147.md).
        let hello = chrome_desktop_2026_q1()
            .build_client_hello(pq_fixed_inputs())
            .unwrap();
        let types: Vec<u16> = hello.extensions.iter().map(|e| e.extension_type).collect();
        assert!(
            !types.contains(&ExtensionType::TrustAnchors.as_u16()),
            "trust_anchors (0xCA34) must be absent (real Chrome 147 dropped it)"
        );
        assert!(
            !types.contains(&ExtensionType::DelegatedCredentials.as_u16()),
            "delegated_credentials (0x0022) must be absent"
        );
        assert!(
            !types.contains(&ExtensionType::Padding.as_u16()),
            "padding (0x0015) must be absent for the PQ-sized hello"
        );
    }

    #[test]
    fn ja4_is_stable_across_extension_shuffles() {
        // JA4 sorts extensions before hashing, so two ClientHellos
        // built from the same profile with different shuffle seeds
        // should still share the same JA4 fingerprint.
        let mut a = fixed_inputs();
        a.seed = 0x1111;
        let mut b = fixed_inputs();
        b.seed = 0x2222;
        let profile = chrome_desktop_2024_q4();
        let hello_a = profile.build_client_hello(a).unwrap();
        let hello_b = profile.build_client_hello(b).unwrap();
        let ja4_a = ja4(&hello_a).formatted();
        let ja4_b = ja4(&hello_b).formatted();
        assert_eq!(
            ja4_a, ja4_b,
            "JA4 should be invariant under extension shuffle"
        );
    }

    #[test]
    fn ja3_changes_with_extension_shuffle_but_keeps_chrome_shape() {
        let mut a = fixed_inputs();
        a.seed = 0x1111;
        let mut b = fixed_inputs();
        b.seed = 0x2222;
        let profile = chrome_desktop_2024_q4();
        let hello_a = profile.build_client_hello(a).unwrap();
        let hello_b = profile.build_client_hello(b).unwrap();
        let ja3_a = ja3(&hello_a).hash;
        let ja3_b = ja3(&hello_b).hash;
        assert_ne!(
            ja3_a, ja3_b,
            "JA3 should change because extension order changes"
        );
        // Both should still parse back into a valid JA3 string with
        // the same number of components.
        assert_eq!(
            ja3(&hello_a).raw.split(',').count(),
            5,
            "JA3 should always have 5 fields"
        );
        assert_eq!(
            ja3(&hello_b).raw.split(',').count(),
            5,
            "JA3 should always have 5 fields"
        );
    }
}
