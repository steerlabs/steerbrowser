//! HTTP/1.1 body decoders.
//!
//! Three body framings are accepted:
//!
//! - `Content-Length` — fixed-length body. Decoder waits until the
//!   advertised number of bytes have arrived, then signals EOF.
//! - `Transfer-Encoding: chunked` — chunked transfer coding (RFC
//!   9112 §7.1). Each chunk is a hex size, CRLF, payload, CRLF;
//!   terminated by a zero-size chunk.
//! - Connection-close — body runs until the connection is closed.
//!   (Not yet implemented at the body layer; the connection state
//!   machine handles it via the socket EOF signal.)
//!
//! The decoders are pure: they take a slice of inbound bytes and
//! return how many bytes were consumed plus any decoded payload.

use crate::error::{Error, Result};

/// Result of feeding bytes to a body decoder.
#[derive(Debug, Default)]
pub struct DecodeStep {
    /// Bytes consumed off the front of the input slice.
    pub consumed: usize,
    /// Decoded body bytes ready for the caller.
    pub body: Vec<u8>,
    /// True iff the body framing has terminated (e.g. the chunked
    /// terminator was seen, or content-length bytes have arrived).
    pub done: bool,
}

/// Fixed-length body decoder.
#[derive(Debug, Clone)]
pub struct ContentLengthDecoder {
    /// Total bytes the body promises.
    expected: u64,
    /// Bytes consumed so far.
    received: u64,
}

impl ContentLengthDecoder {
    /// Build a decoder that reads `expected` bytes.
    pub fn new(expected: u64) -> Self {
        Self {
            expected,
            received: 0,
        }
    }

    /// Feed bytes; returns how many were consumed and whether the
    /// body has finished.
    pub fn feed(&mut self, bytes: &[u8]) -> DecodeStep {
        let remaining = self.expected.saturating_sub(self.received) as usize;
        let take = bytes.len().min(remaining);
        let body = bytes[..take].to_vec();
        self.received += take as u64;
        DecodeStep {
            consumed: take,
            body,
            done: self.received == self.expected,
        }
    }

    /// Whether the body has finished.
    pub fn is_done(&self) -> bool {
        self.received == self.expected
    }
}

/// Chunked transfer-encoding decoder (RFC 9112 §7.1).
#[derive(Debug, Clone)]
pub struct ChunkedDecoder {
    state: ChunkState,
}

#[derive(Debug, Clone)]
enum ChunkState {
    /// Reading the hex chunk size and optional ;extension followed by CRLF.
    ReadingSize,
    /// Reading `remaining` bytes of payload.
    ReadingChunk { remaining: u64 },
    /// Expecting CRLF after a chunk's payload.
    ExpectingPayloadCrlf,
    /// Reading optional trailer fields (each terminated by CRLF; an
    /// empty line ends the trailer block).
    ReadingTrailers,
    /// Body complete.
    Done,
}

impl Default for ChunkedDecoder {
    fn default() -> Self {
        Self {
            state: ChunkState::ReadingSize,
        }
    }
}

impl ChunkedDecoder {
    /// Construct a fresh chunked decoder.
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed bytes; returns consumed count, decoded chunk payload, and
    /// whether the body has finished.
    pub fn feed(&mut self, bytes: &[u8]) -> Result<DecodeStep> {
        let mut consumed = 0usize;
        let mut body: Vec<u8> = Vec::new();
        loop {
            match &mut self.state {
                ChunkState::Done => break,
                ChunkState::ReadingSize => {
                    let Some(crlf) = find_crlf(&bytes[consumed..]) else {
                        break;
                    };
                    let line = &bytes[consumed..consumed + crlf];
                    let size_end = line.iter().position(|b| *b == b';').unwrap_or(line.len());
                    let size_str = &line[..size_end];
                    let size = parse_hex_u64(size_str)?;
                    consumed += crlf + 2;
                    if size == 0 {
                        self.state = ChunkState::ReadingTrailers;
                    } else {
                        self.state = ChunkState::ReadingChunk { remaining: size };
                    }
                }
                ChunkState::ReadingChunk { remaining } => {
                    let want = (*remaining).min((bytes.len() - consumed) as u64) as usize;
                    body.extend_from_slice(&bytes[consumed..consumed + want]);
                    consumed += want;
                    *remaining -= want as u64;
                    if *remaining == 0 {
                        self.state = ChunkState::ExpectingPayloadCrlf;
                    } else {
                        // Need more bytes for this chunk's payload.
                        break;
                    }
                }
                ChunkState::ExpectingPayloadCrlf => {
                    if bytes.len() - consumed < 2 {
                        break;
                    }
                    if &bytes[consumed..consumed + 2] != b"\r\n" {
                        return Err(Error::protocol(
                            "chunked",
                            "missing CRLF after chunk payload",
                        ));
                    }
                    consumed += 2;
                    self.state = ChunkState::ReadingSize;
                }
                ChunkState::ReadingTrailers => {
                    let Some(crlf) = find_crlf(&bytes[consumed..]) else {
                        break;
                    };
                    let line_len = crlf;
                    consumed += crlf + 2;
                    if line_len == 0 {
                        self.state = ChunkState::Done;
                    }
                    // We currently discard trailer fields. They're
                    // legal but rare on responses, and re-emitting
                    // them is a follow-on task.
                }
            }
        }
        Ok(DecodeStep {
            consumed,
            body,
            done: matches!(self.state, ChunkState::Done),
        })
    }

    /// Whether the body has finished.
    pub fn is_done(&self) -> bool {
        matches!(self.state, ChunkState::Done)
    }
}

fn find_crlf(bytes: &[u8]) -> Option<usize> {
    bytes.windows(2).position(|w| w == b"\r\n")
}

fn parse_hex_u64(bytes: &[u8]) -> Result<u64> {
    if bytes.is_empty() {
        return Err(Error::protocol("chunked", "empty chunk size"));
    }
    let mut acc: u64 = 0;
    for &b in bytes {
        let digit = match b {
            b'0'..=b'9' => b - b'0',
            b'a'..=b'f' => b - b'a' + 10,
            b'A'..=b'F' => b - b'A' + 10,
            other => {
                return Err(Error::protocol(
                    "chunked",
                    format!("non-hex byte 0x{other:02x} in chunk size"),
                ))
            }
        };
        acc = acc.checked_shl(4).ok_or(Error::ChunkSizeOverflow)?;
        acc = acc
            .checked_add(digit as u64)
            .ok_or(Error::ChunkSizeOverflow)?;
    }
    Ok(acc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_length_decoder_consumes_exactly_expected_bytes() {
        let mut d = ContentLengthDecoder::new(5);
        let step1 = d.feed(b"abc");
        assert_eq!(step1.consumed, 3);
        assert_eq!(step1.body, b"abc");
        assert!(!step1.done);

        let step2 = d.feed(b"deXY");
        assert_eq!(step2.consumed, 2);
        assert_eq!(step2.body, b"de");
        assert!(step2.done);
    }

    #[test]
    fn chunked_decoder_full_body_in_one_call() {
        let mut d = ChunkedDecoder::new();
        let raw = b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        let step = d.feed(raw).unwrap();
        assert!(step.done);
        assert_eq!(step.body, b"hello world");
        assert_eq!(step.consumed, raw.len());
    }

    #[test]
    fn chunked_decoder_handles_chunk_extensions() {
        let mut d = ChunkedDecoder::new();
        let step = d.feed(b"5;ext=blah\r\nhello\r\n0\r\n\r\n").unwrap();
        assert!(step.done);
        assert_eq!(step.body, b"hello");
    }

    #[test]
    fn chunked_decoder_streams_partial_input() {
        let mut d = ChunkedDecoder::new();
        let s1 = d.feed(b"5\r\nhel").unwrap();
        assert_eq!(s1.body, b"hel");
        assert!(!s1.done);
        let s2 = d.feed(b"lo\r\n0\r\n\r\n").unwrap();
        assert_eq!(s2.body, b"lo");
        assert!(s2.done);
    }

    #[test]
    fn chunked_decoder_rejects_non_hex_size() {
        let mut d = ChunkedDecoder::new();
        let err = d.feed(b"zz\r\nhello\r\n0\r\n\r\n").unwrap_err();
        assert!(format!("{err}").contains("non-hex"));
    }
}
