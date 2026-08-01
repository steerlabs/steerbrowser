//! Incremental HTTP/1.1 status-line + header-block parser.
//!
//! The parser does not own a buffer — the caller (the connection
//! state machine) keeps bytes in its own ring buffer and feeds slices
//! to [`parse_response_head`]. The parser returns `Ok(None)` if it
//! needs more bytes, or `Ok(Some((head, consumed)))` on success.

use crate::error::{Error, Result};

/// Maximum size in bytes of the head (status line + headers) we
/// accept. Chrome's default for the headers block is 256 KiB.
pub const MAX_HEAD_BYTES: usize = 256 * 1024;

/// Parsed HTTP/1.1 response head.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResponseHead {
    /// HTTP version major.
    pub version_major: u8,
    /// HTTP version minor.
    pub version_minor: u8,
    /// Status code (e.g. 200, 404).
    pub status: u16,
    /// Reason phrase. May be empty on HTTP/1.1.
    pub reason: Vec<u8>,
    /// Headers in receive order. Names are lowercased — TLS-strict
    /// servers don't care, and downstream consumers want
    /// case-insensitive lookups anyway.
    pub headers: Vec<(Vec<u8>, Vec<u8>)>,
}

impl ResponseHead {
    /// Look up the first header value matching `name` (case-insensitive).
    pub fn header(&self, name: &str) -> Option<&[u8]> {
        let lower = name.to_ascii_lowercase();
        self.headers
            .iter()
            .find(|(n, _)| n == lower.as_bytes())
            .map(|(_, v)| v.as_slice())
    }

    /// Iterate all header values matching `name`.
    pub fn headers_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a [u8]> + 'a {
        let lower = name.to_ascii_lowercase();
        self.headers.iter().filter_map(move |(n, v)| {
            if n == lower.as_bytes() {
                Some(v.as_slice())
            } else {
                None
            }
        })
    }
}

/// Try to parse a response head from the front of `bytes`. Returns
/// `Ok(None)` if more bytes are needed.
pub fn parse_response_head(bytes: &[u8]) -> Result<Option<(ResponseHead, usize)>> {
    let head_end = match find_double_crlf(bytes) {
        Some(idx) => idx,
        None => {
            if bytes.len() > MAX_HEAD_BYTES {
                return Err(Error::HeaderBlockTooLarge { bytes: bytes.len() });
            }
            return Ok(None);
        }
    };
    if head_end > MAX_HEAD_BYTES {
        return Err(Error::HeaderBlockTooLarge { bytes: head_end });
    }

    let head_bytes = &bytes[..head_end];
    let mut iter = LineIter::new(head_bytes);

    let status_line = iter
        .next()
        .ok_or_else(|| Error::protocol("status line", "missing status line"))?;
    let (version_major, version_minor, status, reason) = parse_status_line(status_line)?;

    let mut headers: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    for line in iter {
        if line.is_empty() {
            break;
        }
        let (name, value) = parse_header_line(line)?;
        headers.push((name, value));
    }

    Ok(Some((
        ResponseHead {
            version_major,
            version_minor,
            status,
            reason,
            headers,
        },
        head_end + 4, // consume the trailing \r\n\r\n
    )))
}

fn find_double_crlf(bytes: &[u8]) -> Option<usize> {
    let target = b"\r\n\r\n";
    bytes.windows(target.len()).position(|w| w == target)
}

fn parse_status_line(line: &[u8]) -> Result<(u8, u8, u16, Vec<u8>)> {
    let mut parts = line.splitn(3, |b| *b == b' ');
    let version = parts
        .next()
        .ok_or_else(|| Error::protocol("status line", "missing HTTP version"))?;
    let status = parts
        .next()
        .ok_or_else(|| Error::protocol("status line", "missing status code"))?;
    let reason = parts.next().unwrap_or(&[]);

    if !version.starts_with(b"HTTP/") {
        return Err(Error::protocol(
            "status line",
            format!(
                "invalid HTTP version: {:?}",
                String::from_utf8_lossy(version)
            ),
        ));
    }
    let version_rest = &version[5..];
    let mut version_parts = version_rest.split(|b| *b == b'.');
    let major = version_parts
        .next()
        .and_then(parse_decimal_u8)
        .ok_or_else(|| Error::protocol("status line", "bad version major"))?;
    let minor = version_parts
        .next()
        .and_then(parse_decimal_u8)
        .ok_or_else(|| Error::protocol("status line", "bad version minor"))?;

    let status_code = parse_decimal_u16(status)
        .ok_or_else(|| Error::protocol("status line", "non-numeric status code"))?;

    Ok((major, minor, status_code, reason.to_vec()))
}

fn parse_header_line(line: &[u8]) -> Result<(Vec<u8>, Vec<u8>)> {
    let colon = line
        .iter()
        .position(|b| *b == b':')
        .ok_or_else(|| Error::protocol("header line", "no colon"))?;
    let name = &line[..colon];
    if name.is_empty() {
        return Err(Error::protocol("header line", "empty header name"));
    }
    let mut value_start = colon + 1;
    while value_start < line.len() && (line[value_start] == b' ' || line[value_start] == b'\t') {
        value_start += 1;
    }
    let mut value_end = line.len();
    while value_end > value_start && (line[value_end - 1] == b' ' || line[value_end - 1] == b'\t') {
        value_end -= 1;
    }
    let lowered: Vec<u8> = name.iter().map(|b| b.to_ascii_lowercase()).collect();
    let value = line[value_start..value_end].to_vec();
    Ok((lowered, value))
}

fn parse_decimal_u8(bytes: &[u8]) -> Option<u8> {
    let mut acc: u32 = 0;
    if bytes.is_empty() {
        return None;
    }
    for &b in bytes {
        if !b.is_ascii_digit() {
            return None;
        }
        acc = acc.checked_mul(10)?.checked_add((b - b'0') as u32)?;
    }
    if acc > u8::MAX as u32 {
        None
    } else {
        Some(acc as u8)
    }
}

fn parse_decimal_u16(bytes: &[u8]) -> Option<u16> {
    let mut acc: u32 = 0;
    if bytes.is_empty() {
        return None;
    }
    for &b in bytes {
        if !b.is_ascii_digit() {
            return None;
        }
        acc = acc.checked_mul(10)?.checked_add((b - b'0') as u32)?;
    }
    if acc > u16::MAX as u32 {
        None
    } else {
        Some(acc as u16)
    }
}

struct LineIter<'a> {
    rest: &'a [u8],
}

impl<'a> LineIter<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { rest: bytes }
    }
}

impl<'a> Iterator for LineIter<'a> {
    type Item = &'a [u8];

    fn next(&mut self) -> Option<&'a [u8]> {
        if self.rest.is_empty() {
            return None;
        }
        if let Some(idx) = self.rest.windows(2).position(|w| w == b"\r\n") {
            let line = &self.rest[..idx];
            self.rest = &self.rest[idx + 2..];
            Some(line)
        } else {
            let line = self.rest;
            self.rest = &[];
            Some(line)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_simple_response_head() {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nContent-Type: text/plain\r\n\r\nhello";
        let (head, consumed) = parse_response_head(raw).unwrap().unwrap();
        assert_eq!(head.version_major, 1);
        assert_eq!(head.version_minor, 1);
        assert_eq!(head.status, 200);
        assert_eq!(head.reason, b"OK");
        assert_eq!(head.headers.len(), 2);
        assert_eq!(head.header("content-length"), Some(b"5".as_slice()));
        assert_eq!(head.header("Content-Type"), Some(b"text/plain".as_slice()));
        assert_eq!(consumed, raw.len() - b"hello".len());
    }

    #[test]
    fn returns_none_when_head_incomplete() {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nContent-Type: text/plain\r\n";
        assert!(parse_response_head(raw).unwrap().is_none());
    }

    #[test]
    fn rejects_invalid_status_code() {
        let raw = b"HTTP/1.1 abc OK\r\n\r\n";
        let err = parse_response_head(raw).unwrap_err();
        assert!(format!("{err}").contains("non-numeric"));
    }

    #[test]
    fn folds_repeated_set_cookie_headers() {
        let raw = b"HTTP/1.1 200 OK\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\n\r\n";
        let (head, _) = parse_response_head(raw).unwrap().unwrap();
        let cookies: Vec<&[u8]> = head.headers_named("set-cookie").collect();
        assert_eq!(cookies, vec![b"a=1".as_slice(), b"b=2".as_slice()]);
    }
}
