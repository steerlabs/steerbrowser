//! HTTP/1.1 client connection state machine.
//!
//! Joins the encoder, head parser, and body decoders into a single
//! state machine that takes raw bytes from the wire and yields
//! parsed (status, headers, body) tuples.
//!
//! Like [`steer_h2`](../steer_h2) and [`steer_tls`](../steer_tls)
//! it does no I/O — the async wrapper in `steer-http` handles
//! sockets.

use crate::body::{ChunkedDecoder, ContentLengthDecoder};
use crate::encode::encode_request;
use crate::error::{Error, Result};
use crate::parse::{parse_response_head, ResponseHead};

/// Body-framing strategy chosen after the response head is parsed.
#[derive(Debug)]
enum Body {
    Empty,
    ContentLength(ContentLengthDecoder),
    Chunked(ChunkedDecoder),
    Close,
}

/// One round-trip's worth of state: head, body buffer, and whether
/// the server signalled `Connection: close`.
#[derive(Debug)]
pub struct Exchange {
    /// Parsed response head (status line + headers).
    pub head: ResponseHead,
    /// Accumulated decoded body bytes.
    pub body: Vec<u8>,
    /// True iff the server signalled `Connection: close`.
    pub peer_close: bool,
    /// True iff the body framing has terminated.
    pub complete: bool,
}

/// Output of [`Http1Client::process_received`].
#[derive(Debug, Default)]
pub struct StepOutput {
    /// `Some` once the head is parsed; bytes_to_caller continues to
    /// flow into `body` until `complete` is true.
    pub exchange: Option<Exchange>,
}

/// HTTP/1.1 client connection.
#[derive(Debug)]
pub struct Http1Client {
    /// Pending bytes received from the wire that haven't been
    /// consumed by the parser/decoder yet.
    inbound: Vec<u8>,
    /// Phase of the read state machine.
    phase: ReadPhase,
    /// Parsed response head, populated once we cross from
    /// `ReadingHead` to `ReadingBody`.
    head: Option<ResponseHead>,
    /// Accumulated body bytes for the current exchange.
    body_buf: Vec<u8>,
    /// Body framing decoder.
    body: Body,
    /// True iff the response signals `Connection: close`.
    peer_close: bool,
    /// True iff the body framing has terminated for the current
    /// exchange.
    complete: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum ReadPhase {
    ReadingHead,
    ReadingBody,
    Idle,
}

impl Default for Http1Client {
    fn default() -> Self {
        Self::new()
    }
}

impl Http1Client {
    /// Build a fresh connection.
    pub fn new() -> Self {
        Self {
            inbound: Vec::new(),
            phase: ReadPhase::Idle,
            head: None,
            body_buf: Vec::new(),
            body: Body::Empty,
            peer_close: false,
            complete: false,
        }
    }

    /// Encode an outgoing request. The caller writes the returned
    /// bytes to the socket.
    pub fn encode_request(
        &mut self,
        method: &[u8],
        path: &[u8],
        headers: &[(&[u8], &[u8])],
        body: &[u8],
    ) -> Result<Vec<u8>> {
        self.phase = ReadPhase::ReadingHead;
        self.head = None;
        self.body_buf.clear();
        self.body = Body::Empty;
        self.peer_close = false;
        self.complete = false;
        encode_request(method, path, headers, body)
    }

    /// Feed bytes received from the socket. Returns the current
    /// exchange snapshot if anything advanced; the caller can poll
    /// `complete` to decide when to read the next response.
    pub fn process_received(&mut self, bytes: &[u8]) -> Result<StepOutput> {
        self.inbound.extend_from_slice(bytes);
        loop {
            match self.phase {
                ReadPhase::Idle => break,
                ReadPhase::ReadingHead => {
                    let parsed = parse_response_head(&self.inbound)?;
                    let Some((head, consumed)) = parsed else {
                        break;
                    };
                    self.inbound.drain(..consumed);
                    self.body = derive_body_decoder(&head)?;
                    self.peer_close = wants_close(&head);
                    self.head = Some(head);
                    self.phase = ReadPhase::ReadingBody;
                }
                ReadPhase::ReadingBody => {
                    let progressed = match &mut self.body {
                        Body::Empty => {
                            self.complete = true;
                            false
                        }
                        Body::ContentLength(d) => {
                            let step = d.feed(&self.inbound);
                            let consumed = step.consumed;
                            self.body_buf.extend(step.body);
                            self.inbound.drain(..consumed);
                            // Always honour the decoder's terminal
                            // signal — a 0-byte content-length is
                            // legitimately "done" the moment the head
                            // is parsed, before any body byte arrives.
                            self.complete = step.done;
                            consumed > 0
                        }
                        Body::Chunked(d) => {
                            let step = d.feed(&self.inbound)?;
                            let consumed = step.consumed;
                            self.body_buf.extend(step.body);
                            self.inbound.drain(..consumed);
                            self.complete = step.done;
                            consumed > 0
                        }
                        Body::Close => {
                            // Drain the buffer; completion is signalled
                            // by the caller invoking `notify_eof`.
                            if !self.inbound.is_empty() {
                                self.body_buf.extend_from_slice(&self.inbound);
                                self.inbound.clear();
                                true
                            } else {
                                false
                            }
                        }
                    };
                    if !progressed {
                        break;
                    }
                }
            }
        }

        let exchange = self.head.as_ref().map(|head| Exchange {
            head: head.clone(),
            body: self.body_buf.clone(),
            peer_close: self.peer_close,
            complete: self.complete,
        });
        Ok(StepOutput { exchange })
    }

    /// Tell the connection that the underlying transport has been
    /// closed by the peer (e.g. socket EOF). For
    /// `Connection: close` framing this is what flips the body to
    /// done; for length-delimited or chunked framing this is an
    /// error if the body wasn't already complete.
    pub fn notify_eof(&mut self) -> Result<()> {
        if matches!(self.body, Body::Close) {
            self.complete = true;
            return Ok(());
        }
        if !self.complete {
            return Err(Error::protocol(
                "connection",
                "peer closed before body finished",
            ));
        }
        Ok(())
    }

    /// Take ownership of the completed exchange (if any), resetting
    /// state for the next request on a keep-alive connection.
    pub fn take_exchange(&mut self) -> Option<Exchange> {
        if !self.complete {
            return None;
        }
        let head = self.head.take()?;
        let body = std::mem::take(&mut self.body_buf);
        let peer_close = self.peer_close;
        self.body = Body::Empty;
        self.complete = false;
        self.phase = ReadPhase::Idle;
        Some(Exchange {
            head,
            body,
            peer_close,
            complete: true,
        })
    }
}

fn derive_body_decoder(head: &ResponseHead) -> Result<Body> {
    // RFC 9112 §6.3: prefer Transfer-Encoding over Content-Length.
    if let Some(value) = head.header("transfer-encoding") {
        if value.eq_ignore_ascii_case(b"chunked")
            || value
                .split(|b| *b == b',')
                .any(|piece| trim_ascii(piece).eq_ignore_ascii_case(b"chunked"))
        {
            return Ok(Body::Chunked(ChunkedDecoder::new()));
        }
        return Err(Error::protocol(
            "Transfer-Encoding",
            format!("unsupported encoding {:?}", String::from_utf8_lossy(value)),
        ));
    }
    if let Some(value) = head.header("content-length") {
        let s = std::str::from_utf8(value)
            .map_err(|_| Error::protocol("Content-Length", "non-ASCII length"))?;
        let n: u64 = s
            .trim()
            .parse()
            .map_err(|_| Error::protocol("Content-Length", "invalid number"))?;
        return Ok(Body::ContentLength(ContentLengthDecoder::new(n)));
    }
    // 1xx, 204, 304, and HEAD responses imply no body. We don't
    // track HEAD here yet, but the decoder layer can be told to
    // skip the body via `Empty`. Default to `Close` to honour HTTP
    // 1.0-style framing if no length and no encoding given.
    if matches!(head.status, 100..=199 | 204 | 304) {
        return Ok(Body::Empty);
    }
    Ok(Body::Close)
}

fn wants_close(head: &ResponseHead) -> bool {
    head.headers_named("connection").any(|v| {
        v.split(|b| *b == b',')
            .any(|piece| trim_ascii(piece).eq_ignore_ascii_case(b"close"))
    }) || (head.version_major == 1 && head.version_minor == 0)
}

fn trim_ascii(bytes: &[u8]) -> &[u8] {
    let start = bytes
        .iter()
        .position(|b| *b != b' ' && *b != b'\t')
        .unwrap_or(bytes.len());
    let end = bytes[start..]
        .iter()
        .rposition(|b| *b != b' ' && *b != b'\t')
        .map(|i| start + i + 1)
        .unwrap_or(start);
    &bytes[start..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_a_simple_content_length_response() {
        let mut conn = Http1Client::new();
        conn.encode_request(b"GET", b"/", &[(b"Host", b"example.com")], b"")
            .unwrap();
        let raw = b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nContent-Type: text/plain\r\n\r\nhello";
        let step = conn.process_received(raw).unwrap();
        let ex = step.exchange.unwrap();
        assert!(ex.complete);
        assert_eq!(ex.head.status, 200);
        assert_eq!(ex.body, b"hello");
        let taken = conn.take_exchange().unwrap();
        assert_eq!(taken.body, b"hello");
        assert!(!taken.peer_close);
    }

    #[test]
    fn round_trips_a_chunked_response() {
        let mut conn = Http1Client::new();
        conn.encode_request(b"GET", b"/", &[(b"Host", b"x")], b"")
            .unwrap();
        let raw = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        let step = conn.process_received(raw).unwrap();
        let ex = step.exchange.unwrap();
        assert!(ex.complete);
        assert_eq!(ex.body, b"hello world");
    }

    #[test]
    fn detects_connection_close() {
        let mut conn = Http1Client::new();
        conn.encode_request(b"GET", b"/", &[(b"Host", b"x")], b"")
            .unwrap();
        let raw = b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
        let step = conn.process_received(raw).unwrap();
        let ex = step.exchange.unwrap();
        assert!(ex.peer_close);
    }

    #[test]
    fn zero_content_length_completes_when_head_arrives() {
        // Regression for "Azure returns 301 with Content-Length: 0,
        // then peer-closes": the body decoder should mark the
        // exchange complete the moment the head is parsed, with no
        // separate notify_eof needed.
        let mut conn = Http1Client::new();
        conn.encode_request(b"GET", b"/", &[(b"Host", b"x")], b"")
            .unwrap();
        let raw = b"HTTP/1.1 301 Moved Permanently\r\nLocation: /elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let step = conn.process_received(raw).unwrap();
        let ex = step.exchange.unwrap();
        assert!(
            ex.complete,
            "exchange must be complete after head with zero length"
        );
        assert_eq!(ex.body.len(), 0);
        assert_eq!(ex.head.status, 301);
    }

    #[test]
    fn streams_partial_chunks_across_calls() {
        let mut conn = Http1Client::new();
        conn.encode_request(b"GET", b"/", &[(b"Host", b"x")], b"")
            .unwrap();
        let part1 = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel";
        let part2 = b"lo\r\n0\r\n\r\n";
        let s1 = conn.process_received(part1).unwrap().exchange.unwrap();
        assert_eq!(s1.body, b"hel");
        assert!(!s1.complete);
        let s2 = conn.process_received(part2).unwrap().exchange.unwrap();
        assert_eq!(s2.body, b"hello");
        assert!(s2.complete);
    }
}
