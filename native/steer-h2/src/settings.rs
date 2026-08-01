//! HTTP/2 SETTINGS values and Chrome-shaped presets.
//!
//! The shape of an HTTP/2 client's SETTINGS frame is one of the
//! key signals an h2 fingerprinter (Akamai, Cloudflare, DataDome,
//! reCAPTCHA) keys off of: the *order* of the (id, value) pairs,
//! the specific values for HEADER_TABLE_SIZE / INITIAL_WINDOW_SIZE
//! / MAX_HEADER_LIST_SIZE, and the absence of ENABLE_PUSH.
//!
//! Chrome 131 desktop sends:
//!
//!   1. HEADER_TABLE_SIZE       (0x01) = 65 536
//!   2. ENABLE_PUSH             (0x02) = 0
//!   3. INITIAL_WINDOW_SIZE     (0x04) = 6 291 456 (6 MiB)
//!   4. MAX_HEADER_LIST_SIZE    (0x06) = 262 144
//!
//! immediately followed by a connection-level WINDOW_UPDATE on
//! stream 0 of `15 663 105` to grow the connection window from
//! 65 535 to 15 728 640. We mirror that exact sequence.

/// HTTP/2 setting identifiers (RFC 9113 §6.5.2).
pub mod id {
    /// HEADER_TABLE_SIZE.
    pub const HEADER_TABLE_SIZE: u16 = 0x01;
    /// ENABLE_PUSH.
    pub const ENABLE_PUSH: u16 = 0x02;
    /// MAX_CONCURRENT_STREAMS.
    pub const MAX_CONCURRENT_STREAMS: u16 = 0x03;
    /// INITIAL_WINDOW_SIZE.
    pub const INITIAL_WINDOW_SIZE: u16 = 0x04;
    /// MAX_FRAME_SIZE.
    pub const MAX_FRAME_SIZE: u16 = 0x05;
    /// MAX_HEADER_LIST_SIZE.
    pub const MAX_HEADER_LIST_SIZE: u16 = 0x06;
}

/// Modern Chrome desktop SETTINGS, in the order Chrome emits them.
///
/// Returned as a `Vec<(u16, u32)>` so the connection layer can
/// hand it directly to [`crate::frame::Frame::Settings`].
pub fn chrome_desktop_settings() -> Vec<(u16, u32)> {
    vec![
        (id::HEADER_TABLE_SIZE, 65_536),
        (id::ENABLE_PUSH, 0),
        (id::INITIAL_WINDOW_SIZE, 6_291_456),
        (id::MAX_HEADER_LIST_SIZE, 262_144),
    ]
}

/// Connection-level WINDOW_UPDATE that Chrome emits immediately
/// after its SETTINGS frame: increment of `15 663 105` so the
/// connection-level flow control window goes from `65 535` to
/// `15 728 640` (15 MiB).
pub const CHROME_INITIAL_CONNECTION_WINDOW_INCREMENT: u32 = 15_663_105;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chrome_settings_order_matches_chrome() {
        let settings = chrome_desktop_settings();
        assert_eq!(settings[0].0, id::HEADER_TABLE_SIZE);
        assert_eq!(settings[1].0, id::ENABLE_PUSH);
        assert_eq!(settings[2].0, id::INITIAL_WINDOW_SIZE);
        assert_eq!(settings[3].0, id::MAX_HEADER_LIST_SIZE);
    }

    #[test]
    fn chrome_settings_values_match_chrome() {
        let settings = chrome_desktop_settings();
        let map: std::collections::HashMap<u16, u32> = settings.into_iter().collect();
        assert_eq!(map[&id::HEADER_TABLE_SIZE], 65_536);
        assert_eq!(map[&id::ENABLE_PUSH], 0);
        assert_eq!(map[&id::INITIAL_WINDOW_SIZE], 6_291_456);
        assert_eq!(map[&id::MAX_HEADER_LIST_SIZE], 262_144);
    }
}
