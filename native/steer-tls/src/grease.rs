//! GREASE values (RFC 8701).
//!
//! GREASE — "Generate Random Extensions And Sustain Extensibility" —
//! is a Chrome-pioneered technique to inject 16 reserved nonsense
//! values into TLS lists so middleboxes and servers stay tolerant
//! of unrecognised entries. Each session picks one GREASE value per
//! slot (cipher list, supported_groups, signature_algorithms,
//! key_share, extension list, ALPN list, ALPS list, version list)
//! and reuses it for every position that requires GREASE in that
//! handshake.
//!
//! For agent fingerprint hygiene we want two properties:
//!
//! 1. **Per-session uniqueness.** Reusing the same GREASE byte
//!    pattern across different sessions reduces our resemblance to
//!    real Chrome, which rotates per fresh connection.
//! 2. **Within-session stability.** Once a session picks a GREASE
//!    value, every retry/redirect/sub-resource fetch on that session
//!    must use the same value, so an Akamai/DataDome cookie issued
//!    after a successful handshake stays valid for follow-ups.
//!
//! The generator below produces the 16 reserved values from
//! RFC 8701 §3 (the "0x?A?A" pattern). A `GreaseSeed` ties them to
//! a deterministic per-session sequence — the seed is sampled once
//! when a connection is built and consumed in encoder order. Tests
//! use a fixed seed so the byte-exact ClientHello assertions are
//! reproducible.

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};

/// The 16 reserved GREASE u16 values from RFC 8701 §3. Order matters
/// here only so the constant is auditable; sampling picks indices
/// uniformly.
pub const GREASE_VALUES: [u16; 16] = [
    0x0A0A, 0x1A1A, 0x2A2A, 0x3A3A, 0x4A4A, 0x5A5A, 0x6A6A, 0x7A7A, 0x8A8A, 0x9A9A, 0xAAAA, 0xBABA,
    0xCACA, 0xDADA, 0xEAEA, 0xFAFA,
];

/// Generator that yields fresh GREASE values for one TLS session.
///
/// Constructed once per outgoing connection and consumed at each
/// GREASE slot the profile asks for. The internal RNG is seeded from
/// a `u64` so callers can produce deterministic handshakes (used by
/// byte-exact tests and replayable scenarios).
#[derive(Debug)]
pub struct GreaseGenerator {
    rng: StdRng,
}

impl GreaseGenerator {
    /// Build a generator with cryptographically random seed.
    pub fn fresh() -> Self {
        Self {
            rng: StdRng::from_entropy(),
        }
    }

    /// Build a generator seeded deterministically. Used by tests and
    /// by callers that want replayable session traces.
    pub fn from_seed(seed: u64) -> Self {
        Self {
            rng: StdRng::seed_from_u64(seed),
        }
    }

    /// Yield the next GREASE u16. Real Chrome assigns one GREASE
    /// value per slot type (cipher list, group list, signature list,
    /// extension list, etc.) and reuses it for every position in
    /// that slot. Higher-level callers use [`GreaseSlots`] for that
    /// shape; this is the primitive helper.
    pub fn next_value(&mut self) -> u16 {
        let idx = self.rng.gen_range(0..GREASE_VALUES.len());
        GREASE_VALUES[idx]
    }
}

/// One GREASE value per slot, allocated up front at session start.
///
/// Real Chrome's BoringSSL chooses one GREASE value per category and
/// reuses it for every position that requires GREASE in that category
/// during the same handshake. Capturing the choices in an immutable
/// struct keeps the ClientHello builder simple and makes
/// fingerprint stability obvious by inspection.
#[derive(Debug, Clone, Copy)]
pub struct GreaseSlots {
    /// GREASE value used inside `cipher_suites`.
    pub cipher: u16,
    /// GREASE value used inside `supported_groups`.
    pub group: u16,
    /// GREASE value used inside `signature_algorithms`.
    pub signature_algorithm: u16,
    /// GREASE value used inside `signature_algorithms_cert`.
    pub signature_algorithm_cert: u16,
    /// GREASE value used as a phantom `key_share` entry.
    pub key_share: u16,
    /// GREASE value used inside the `extensions` list itself.
    pub extension: u16,
    /// GREASE value used inside `supported_versions`.
    pub version: u16,
    /// GREASE value used inside `application_settings`.
    pub alps: u16,
    /// GREASE value used inside `psk_key_exchange_modes`.
    pub psk_kex_mode: u16,
}

impl GreaseSlots {
    /// Allocate slots from a generator. Each call to `next_value`
    /// is independent — this matches Chrome's behaviour where the
    /// per-slot value is sampled at session start.
    pub fn allocate(generator: &mut GreaseGenerator) -> Self {
        Self {
            cipher: generator.next_value(),
            group: generator.next_value(),
            signature_algorithm: generator.next_value(),
            signature_algorithm_cert: generator.next_value(),
            key_share: generator.next_value(),
            extension: generator.next_value(),
            version: generator.next_value(),
            alps: generator.next_value(),
            psk_kex_mode: generator.next_value(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_generator_produces_only_reserved_values() {
        let mut gen = GreaseGenerator::fresh();
        for _ in 0..256 {
            let value = gen.next_value();
            assert!(
                GREASE_VALUES.contains(&value),
                "non-grease value {value:#06x}"
            );
        }
    }

    #[test]
    fn seeded_generator_is_deterministic() {
        let mut a = GreaseGenerator::from_seed(0xDEAD_BEEF);
        let mut b = GreaseGenerator::from_seed(0xDEAD_BEEF);
        for _ in 0..32 {
            assert_eq!(a.next_value(), b.next_value());
        }
    }

    #[test]
    fn slots_allocate_distinct_values_in_seed_order() {
        // A specific seed exercise — values are not asserted to be
        // unique across slots (Chrome doesn't require that either),
        // only that two independent generators with the same seed
        // produce identical slot tuples.
        let mut a = GreaseGenerator::from_seed(1);
        let mut b = GreaseGenerator::from_seed(1);
        let slots_a = GreaseSlots::allocate(&mut a);
        let slots_b = GreaseSlots::allocate(&mut b);
        assert_eq!(slots_a.cipher, slots_b.cipher);
        assert_eq!(slots_a.group, slots_b.group);
        assert_eq!(slots_a.signature_algorithm, slots_b.signature_algorithm);
        assert_eq!(slots_a.key_share, slots_b.key_share);
        assert_eq!(slots_a.extension, slots_b.extension);
        assert_eq!(slots_a.version, slots_b.version);
        assert_eq!(slots_a.alps, slots_b.alps);
        assert_eq!(slots_a.psk_kex_mode, slots_b.psk_kex_mode);
        assert_eq!(
            slots_a.signature_algorithm_cert,
            slots_b.signature_algorithm_cert
        );
    }
}
