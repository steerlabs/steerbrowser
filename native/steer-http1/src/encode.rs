//! HTTP/1.1 request encoder.
//!
//! Builds the wire bytes for a single request — request-line + header
//! block + optional body — in a deterministic, byte-stable order.
//!
//! The encoder is intentionally minimal: it does not own a header
//! map type, it does not auto-add `Host`, and it does not auto-set
//! `Content-Length` from the body. Callers (the connection layer
//! and `steer-http`) supply pre-shaped headers so we can mimic
//! Chrome's exact header ordering.
//!
//! Chrome desktop's request-line is always:
//!
//! ```text
//! METHOD path HTTP/1.1\r\n
//! ```
//!
//! and its header block is constructed in a fixed order — see
//! [`HEADER_ORDER`] for the canonical reference.

use crate::error::{Error, Result};

/// Reference order in which Chrome's network stack emits HTTP/1.1
/// request headers (case-insensitive). Callers that want byte-stable
/// requests against fingerprint-strict servers should hand the
/// encoder the headers in this order.
///
/// This list is informational — the encoder itself does not enforce
/// order. The wrapper crate (`steer-http`) handles sorting.
pub const HEADER_ORDER: &[&str] = &[
    "Host",
    "Connection",
    "sec-ch-ua",
    "sec-ch-ua-mobile",
    "sec-ch-ua-platform",
    "Upgrade-Insecure-Requests",
    "User-Agent",
    "Accept",
    "Sec-Fetch-Site",
    "Sec-Fetch-Mode",
    "Sec-Fetch-User",
    "Sec-Fetch-Dest",
    "Accept-Encoding",
    "Accept-Language",
    "Cookie",
];

/// Encode an HTTP/1.1 request into a freshly allocated Vec.
///
/// `method`, `path`, and each header `name`/`value` must be ASCII
/// and free of CRs and LFs. Returns the wire bytes:
///
/// ```text
/// METHOD path HTTP/1.1\r\n
/// Header-1: value-1\r\n
/// Header-2: value-2\r\n
/// \r\n
/// (body bytes if any)
/// ```
pub fn encode_request(
    method: &[u8],
    path: &[u8],
    headers: &[(&[u8], &[u8])],
    body: &[u8],
) -> Result<Vec<u8>> {
    validate_token("method", method)?;
    validate_request_target(path)?;

    let mut out = Vec::with_capacity(method.len() + 1 + path.len() + 11 + body.len() + 256);
    out.extend_from_slice(method);
    out.push(b' ');
    out.extend_from_slice(path);
    out.extend_from_slice(b" HTTP/1.1\r\n");

    for (name, value) in headers {
        validate_token("header name", name)?;
        validate_field_value("header value", value)?;
        out.extend_from_slice(name);
        out.extend_from_slice(b": ");
        out.extend_from_slice(value);
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"\r\n");
    out.extend_from_slice(body);
    Ok(out)
}

fn validate_token(context: &'static str, bytes: &[u8]) -> Result<()> {
    if bytes.is_empty() {
        return Err(Error::protocol(context, "empty token"));
    }
    for &b in bytes {
        if !is_token_byte(b) {
            return Err(Error::protocol(
                context,
                format!("byte 0x{b:02x} not allowed"),
            ));
        }
    }
    Ok(())
}

fn validate_request_target(bytes: &[u8]) -> Result<()> {
    if bytes.is_empty() {
        return Err(Error::protocol("request target", "empty"));
    }
    for &b in bytes {
        if b == b' ' || b == b'\r' || b == b'\n' {
            return Err(Error::protocol(
                "request target",
                format!("byte 0x{b:02x} not allowed"),
            ));
        }
    }
    Ok(())
}

fn validate_field_value(context: &'static str, bytes: &[u8]) -> Result<()> {
    for &b in bytes {
        if b == b'\r' || b == b'\n' || b == 0 {
            return Err(Error::protocol(
                context,
                format!("byte 0x{b:02x} not allowed in header value"),
            ));
        }
    }
    Ok(())
}

fn is_token_byte(b: u8) -> bool {
    // RFC 9110 §5.6.2 token = 1*tchar
    matches!(
        b,
        b'!' | b'#'
            | b'$'
            | b'%'
            | b'&'
            | b'\''
            | b'*'
            | b'+'
            | b'-'
            | b'.'
            | b'^'
            | b'_'
            | b'`'
            | b'|'
            | b'~'
            | b'0'..=b'9'
            | b'A'..=b'Z'
            | b'a'..=b'z'
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_a_minimal_get_request() {
        let bytes = encode_request(
            b"GET",
            b"/",
            &[(b"Host", b"example.com"), (b"Accept", b"*/*")],
            b"",
        )
        .unwrap();
        assert_eq!(
            bytes,
            b"GET / HTTP/1.1\r\nHost: example.com\r\nAccept: */*\r\n\r\n"
        );
    }

    #[test]
    fn rejects_method_with_space() {
        let err = encode_request(b"GE T", b"/", &[], b"").unwrap_err();
        let msg = format!("{err}");
        assert!(msg.contains("method"), "{msg}");
    }

    #[test]
    fn rejects_path_with_space() {
        let err = encode_request(b"GET", b"/foo bar", &[], b"").unwrap_err();
        let msg = format!("{err}");
        assert!(msg.contains("request target"), "{msg}");
    }

    #[test]
    fn rejects_header_value_with_lf() {
        let err = encode_request(b"GET", b"/", &[(b"X-Test", b"oops\nbar")], b"").unwrap_err();
        let msg = format!("{err}");
        assert!(msg.contains("header value"), "{msg}");
    }

    #[test]
    fn body_is_appended_verbatim() {
        let bytes = encode_request(
            b"POST",
            b"/echo",
            &[
                (b"Host", b"example.com"),
                (b"Content-Length", b"5"),
                (b"Content-Type", b"text/plain"),
            ],
            b"hello",
        )
        .unwrap();
        let request = std::str::from_utf8(&bytes).unwrap();
        assert!(request.starts_with("POST /echo HTTP/1.1\r\n"));
        assert!(request.ends_with("\r\n\r\nhello"));
    }
}
