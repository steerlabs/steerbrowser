//! Public response shape returned by [`crate::SteerNetClient`].

/// Which application protocol was actually selected during the
/// handshake.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NegotiatedProtocol {
    /// HTTP/2 was selected via ALPN.
    H2,
    /// HTTP/1.1 was selected (either via ALPN or because the server
    /// didn't advertise any ALPN at all).
    H1_1,
}

/// Result of a single request through [`crate::SteerNetClient`].
#[derive(Debug, Clone)]
pub struct SteerResponse {
    /// HTTP status code.
    pub status: u16,
    /// Headers in receive order. Names are lowercased.
    pub headers: Vec<(Vec<u8>, Vec<u8>)>,
    /// Decoded body bytes (Content-Encoding has already been
    /// undone).
    pub body: Vec<u8>,
    /// Which application protocol the connection used.
    pub negotiated_protocol: NegotiatedProtocol,
}

impl SteerResponse {
    /// First header value matching `name` (case-insensitive).
    pub fn header(&self, name: &str) -> Option<&[u8]> {
        let lower = name.to_ascii_lowercase();
        self.headers
            .iter()
            .find(|(n, _)| n == lower.as_bytes())
            .map(|(_, v)| v.as_slice())
    }
}
