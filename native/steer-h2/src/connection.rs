//! HTTP/2 client connection state machine.
//!
//! This sits on top of [`crate::frame`] and [`crate::hpack`] and
//! drives the lifecycle of an HTTP/2 connection from a client's
//! point of view: emit the connection preface, exchange SETTINGS,
//! grow the connection-level flow control window, multiplex
//! request streams, decode response headers/body, handle GOAWAY
//! and PING.
//!
//! Like `steer_tls::state::TlsClient`, it does no I/O — it's
//! a pure state machine. The async wrapper in `steer-http` drives
//! sockets.

use std::collections::HashMap;

use crate::error::{Error, Result};
use crate::frame::{flag, Frame};
use crate::hpack::{decode_header_block, encode_header_list, DynamicTable};
use crate::settings::{chrome_desktop_settings, id, CHROME_INITIAL_CONNECTION_WINDOW_INCREMENT};
use crate::CONNECTION_PREFACE;

/// Default initial flow-control window size before SETTINGS exchange
/// (RFC 9113 §6.9.2): 65 535 octets.
pub const DEFAULT_INITIAL_WINDOW_SIZE: u32 = 65_535;

/// Browser-side safety limit used until the peer's SETTINGS frame arrives.
///
/// RFC 9113 defines an unlimited default for peers that omit
/// `SETTINGS_MAX_CONCURRENT_STREAMS`, but browsers still bound their own
/// per-origin work. More importantly, a client may begin sending requests
/// before the server SETTINGS reaches it. Treating that short window as
/// unlimited let a large ES-module graph put hundreds of streams on the wire
/// and exceed the limit the CDN announced a few milliseconds later. A
/// conservative browser-sized admission limit keeps that race bounded; once
/// SETTINGS arrives, the peer's explicit value takes over.
pub const DEFAULT_PEER_MAX_CONCURRENT_STREAMS: u32 = 100;

/// Legacy HTTP/2 priority block that real Chrome stamps on every
/// request's HEADERS frame (RFC 7540 §6.2, still emitted by Chrome
/// 146–150 alongside the RFC 9218 `priority` header): an EXCLUSIVE
/// dependency on stream 0 with weight 256. On the wire that is
/// `E(1 bit)=1 | Stream Dependency(31 bits)=0 | Weight(8 bits)=255`
/// — the weight field carries value-minus-one, so 255 means 256. A
/// HEADERS frame with no PRIORITY flag is a cheap tell that separates
/// a hand-rolled h2 client from BoringSSL/Cronet; captures of real
/// Chrome on this platform show the flag set with exactly these
/// fields (see reference/chrome-146-macos/wire/http2-fingerprint.json
/// and a live Chrome 150 capture from tls.peet.ws).
const CHROME_HEADERS_PRIORITY_BLOCK: [u8; 5] = [0x80, 0x00, 0x00, 0x00, 0xFF];

/// Per-stream state machine (RFC 9113 §5.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamState {
    /// Open: both endpoints can send.
    Open,
    /// HalfClosedLocal: we sent END_STREAM, server can still send.
    HalfClosedLocal,
    /// HalfClosedRemote: server sent END_STREAM, we can still send.
    HalfClosedRemote,
    /// Closed.
    Closed,
}

/// Response accumulated for one stream.
#[derive(Debug, Clone, Default)]
pub struct StreamResponse {
    /// Final pseudo + regular headers in the order received. Excludes
    /// any 1xx informational response header set (RFC 7540 §8.1.4 /
    /// RFC 9110 §15.2): early-hint headers contaminate downstream
    /// consumers that just `find_first(":status")` since the very
    /// first :status they see would be 103, not 200.
    pub headers: Vec<(Vec<u8>, Vec<u8>)>,
    /// Concatenated DATA frame contents.
    pub body: Vec<u8>,
    /// True iff the server sent END_STREAM.
    pub end_stream: bool,
    /// Header sets received before the final response, in order. Each
    /// entry is one full set of pseudo + regular headers that ended
    /// in END_HEADERS without END_STREAM and whose `:status` was 1xx.
    /// Useful for clients that want to surface 103 Early Hints links.
    pub interim_headers: Vec<Vec<(Vec<u8>, Vec<u8>)>>,
}

/// Internal stream record.
#[derive(Debug)]
struct Stream {
    state: StreamState,
    response: StreamResponse,
    /// Bytes of header-block fragment received but not yet
    /// terminated by END_HEADERS. Only used for streams that
    /// fragment a header set across HEADERS + CONTINUATION frames.
    header_buffer: Vec<u8>,
    /// Per-stream flow control window we still owe the peer.
    inbound_window: i32,
}

/// Returned by [`Http2Client::process_received`].
#[derive(Debug, Default)]
pub struct StepOutput {
    /// Bytes to write back (e.g. SETTINGS ACK, PING ACK).
    pub bytes_to_write: Vec<u8>,
    /// Streams that completed during this step (END_STREAM seen).
    pub completed_streams: Vec<u32>,
    /// True iff a GOAWAY closed the connection.
    pub closed: bool,
}

/// HTTP/2 client connection state machine.
pub struct Http2Client {
    /// Last odd stream id we issued.
    next_stream_id: u32,
    /// Stream table (open + half-closed streams).
    streams: HashMap<u32, Stream>,
    /// HPACK dynamic table for decoding server header blocks.
    decoder_table: DynamicTable,
    /// HPACK dynamic table for our own encoder. We currently never
    /// emit references that would mutate it (always Literal-with-
    /// Indexing on first send), but we track it for future
    /// optimization.
    #[allow(dead_code)]
    encoder_table: DynamicTable,
    /// Server's announced INITIAL_WINDOW_SIZE.
    peer_initial_window_size: u32,
    /// Server's announced MAX_CONCURRENT_STREAMS. The async connection
    /// driver uses this as an admission limit before allocating a new stream.
    peer_max_concurrent_streams: u32,
    /// Connection-level flow control window the server has granted us.
    #[allow(dead_code)]
    outbound_connection_window: i64,
    /// Bytes the caller still owes to the socket.
    pending_outbound: Vec<u8>,
    /// Inbound buffer: bytes received from the wire that we haven't
    /// yet been able to slice into a complete frame. We append every
    /// chunk the caller hands us and re-parse from the front so that
    /// frames spanning multiple TLS records or socket reads are
    /// reassembled cleanly.
    pending_inbound: Vec<u8>,
    /// True once we've sent the preface + SETTINGS + WINDOW_UPDATE.
    preface_sent: bool,
}

/// Either install the just-decoded header set as the final response or,
/// if it's a 1xx interim response (RFC 9110 §15.2), park it on
/// [`StreamResponse::interim_headers`] and leave the slot for the
/// final headers untouched. Without this, callers that scan
/// `response.headers` for the first `:status` would read 103 from a
/// `103 Early Hints` interim response and miss the real 200.
fn attach_response_headers(response: &mut StreamResponse, pairs: Vec<(Vec<u8>, Vec<u8>)>) {
    if header_status_is_interim(&pairs) {
        response.interim_headers.push(pairs);
        return;
    }
    response.headers.extend(pairs);
}

fn header_status_is_interim(pairs: &[(Vec<u8>, Vec<u8>)]) -> bool {
    let Some((_, value)) = pairs.iter().find(|(name, _)| name == b":status") else {
        return false;
    };
    let Ok(status_str) = std::str::from_utf8(value) else {
        return false;
    };
    let Ok(status) = status_str.parse::<u16>() else {
        return false;
    };
    (100..200).contains(&status)
}

impl Http2Client {
    /// Build a fresh client. Defaults to the Chrome-shaped SETTINGS
    /// preset.
    pub fn new() -> Self {
        Self {
            next_stream_id: 1,
            streams: HashMap::new(),
            decoder_table: DynamicTable::new(4096),
            encoder_table: DynamicTable::new(4096),
            peer_initial_window_size: DEFAULT_INITIAL_WINDOW_SIZE,
            peer_max_concurrent_streams: DEFAULT_PEER_MAX_CONCURRENT_STREAMS,
            outbound_connection_window: DEFAULT_INITIAL_WINDOW_SIZE as i64,
            pending_outbound: Vec::new(),
            pending_inbound: Vec::new(),
            preface_sent: false,
        }
    }

    /// Maximum number of request streams the peer currently permits.
    ///
    /// This is intentionally exposed to the async socket driver rather than
    /// enforced in `send_request_*`: the driver can leave excess requests on
    /// its bounded command channel without allocating stream IDs or buffering
    /// wire bytes.
    pub fn peer_max_concurrent_streams(&self) -> usize {
        usize::try_from(self.peer_max_concurrent_streams).unwrap_or(usize::MAX)
    }

    /// Bytes to write to the peer at the very start of the
    /// connection: the 24-byte preface, our Chrome-shaped SETTINGS
    /// frame, and the immediate connection-level WINDOW_UPDATE.
    /// Returns an empty Vec if already sent.
    pub fn write_preface(&mut self) -> Vec<u8> {
        if self.preface_sent {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(CONNECTION_PREFACE.len() + 50);
        out.extend_from_slice(CONNECTION_PREFACE);
        let settings = Frame::Settings {
            flags: 0,
            params: chrome_desktop_settings(),
        };
        out.extend_from_slice(&settings.encode());
        let window_update = Frame::WindowUpdate {
            stream_id: 0,
            increment: CHROME_INITIAL_CONNECTION_WINDOW_INCREMENT,
        };
        out.extend_from_slice(&window_update.encode());
        self.preface_sent = true;
        out
    }

    /// Allocate the next client stream id (odd integers, monotone).
    fn allocate_stream_id(&mut self) -> u32 {
        let id = self.next_stream_id;
        self.next_stream_id += 2;
        id
    }

    /// Open a request stream and emit the bytes for HEADERS (with
    /// END_HEADERS and END_STREAM) over the given pseudo-headers
    /// and request-headers, with no request body.
    ///
    /// Pseudo-headers must be in the Chrome-shaped order:
    ///   `:method`, `:authority`, `:scheme`, `:path`.
    pub fn send_request_headers(
        &mut self,
        pseudo: &[(&[u8], &[u8])],
        regular: &[(&[u8], &[u8])],
    ) -> (u32, Vec<u8>) {
        let stream_id = self.allocate_stream_id();
        let mut block = Vec::new();
        let merged: Vec<(Vec<u8>, Vec<u8>)> = pseudo
            .iter()
            .chain(regular.iter())
            .map(|(n, v)| (n.to_vec(), v.to_vec()))
            .collect();
        encode_header_list(&merged, &mut block);
        // Chrome-shaped HEADERS: PRIORITY flag set, priority block first,
        // then the HPACK header block (RFC 9113 §6.2 payload layout).
        let mut payload = Vec::with_capacity(CHROME_HEADERS_PRIORITY_BLOCK.len() + block.len());
        payload.extend_from_slice(&CHROME_HEADERS_PRIORITY_BLOCK);
        payload.extend_from_slice(&block);
        let frame = Frame::Headers {
            stream_id,
            flags: flag::END_HEADERS | flag::END_STREAM | flag::PRIORITY,
            block_fragment: payload,
        };
        let bytes = frame.encode();
        let stream = Stream {
            state: StreamState::HalfClosedLocal,
            response: StreamResponse::default(),
            header_buffer: Vec::new(),
            inbound_window: DEFAULT_INITIAL_WINDOW_SIZE as i32,
        };
        self.streams.insert(stream_id, stream);
        (stream_id, bytes)
    }

    /// Open a request stream that carries a request body. Emits
    /// HEADERS (with END_HEADERS, *without* END_STREAM) followed by
    /// one or more DATA frames covering `body`. The final DATA frame
    /// carries END_STREAM. Returns the new stream id and the
    /// concatenated wire bytes ready to be written to the socket.
    ///
    /// `body` is split into frames at the peer's `MAX_FRAME_SIZE`
    /// boundary (defaults to 16 384 bytes). For an empty body this
    /// is equivalent to [`Self::send_request_headers`].
    pub fn send_request_with_body(
        &mut self,
        pseudo: &[(&[u8], &[u8])],
        regular: &[(&[u8], &[u8])],
        body: &[u8],
    ) -> (u32, Vec<u8>) {
        if body.is_empty() {
            return self.send_request_headers(pseudo, regular);
        }
        let stream_id = self.allocate_stream_id();
        let mut block = Vec::new();
        let merged: Vec<(Vec<u8>, Vec<u8>)> = pseudo
            .iter()
            .chain(regular.iter())
            .map(|(n, v)| (n.to_vec(), v.to_vec()))
            .collect();
        encode_header_list(&merged, &mut block);
        // Chrome sets the PRIORITY flag on the HEADERS frame even when a
        // request body follows (END_STREAM lands on the final DATA frame).
        let mut payload = Vec::with_capacity(CHROME_HEADERS_PRIORITY_BLOCK.len() + block.len());
        payload.extend_from_slice(&CHROME_HEADERS_PRIORITY_BLOCK);
        payload.extend_from_slice(&block);
        let headers_frame = Frame::Headers {
            stream_id,
            flags: flag::END_HEADERS | flag::PRIORITY,
            block_fragment: payload,
        };
        let mut bytes = headers_frame.encode();

        const MAX_DATA_FRAME: usize = 16_384;
        let mut offset = 0;
        while offset < body.len() {
            let chunk_end = (offset + MAX_DATA_FRAME).min(body.len());
            let is_last = chunk_end == body.len();
            let data = body[offset..chunk_end].to_vec();
            let data_frame = Frame::Data {
                stream_id,
                flags: if is_last { flag::END_STREAM } else { 0 },
                data,
            };
            bytes.extend_from_slice(&data_frame.encode());
            offset = chunk_end;
        }

        let stream = Stream {
            state: StreamState::HalfClosedLocal,
            response: StreamResponse::default(),
            header_buffer: Vec::new(),
            inbound_window: DEFAULT_INITIAL_WINDOW_SIZE as i32,
        };
        self.streams.insert(stream_id, stream);
        (stream_id, bytes)
    }

    /// Feed bytes received from the socket. Returns any bytes the
    /// caller now needs to write back, plus the set of streams that
    /// reached end-of-stream during this step.
    ///
    /// Frames may straddle TLS record / socket-read boundaries, so
    /// we append every input chunk to a pending buffer and parse as
    /// many complete frames as we can off the front. Whatever
    /// remains after the last complete frame stays in the buffer
    /// until the next call.
    pub fn process_received(&mut self, bytes: &[u8]) -> Result<StepOutput> {
        self.pending_outbound.clear();
        let mut output = StepOutput::default();
        self.pending_inbound.extend_from_slice(bytes);
        let mut cursor = 0;
        loop {
            let parsed = Frame::read_one(&self.pending_inbound[cursor..])?;
            let Some((frame, consumed)) = parsed else {
                break;
            };
            cursor += consumed;
            self.dispatch_frame(frame, &mut output)?;
            if output.closed {
                break;
            }
        }
        if cursor > 0 {
            self.pending_inbound.drain(..cursor);
        }

        if !self.pending_outbound.is_empty() {
            output
                .bytes_to_write
                .append(&mut std::mem::take(&mut self.pending_outbound));
        }
        Ok(output)
    }

    fn dispatch_frame(&mut self, frame: Frame, output: &mut StepOutput) -> Result<()> {
        match frame {
            Frame::Settings { flags, params } => self.handle_settings(flags, params, output)?,
            Frame::WindowUpdate {
                stream_id,
                increment,
            } => self.handle_window_update(stream_id, increment),
            Frame::Ping { flags, opaque } => {
                if flags & flag::ACK == 0 {
                    let pong = Frame::Ping {
                        flags: flag::ACK,
                        opaque,
                    };
                    self.pending_outbound.extend_from_slice(&pong.encode());
                }
            }
            Frame::Headers {
                stream_id,
                flags,
                block_fragment,
            } => self.handle_headers(stream_id, flags, block_fragment, output)?,
            Frame::Continuation {
                stream_id,
                flags,
                block_fragment,
            } => self.handle_continuation(stream_id, flags, block_fragment, output)?,
            Frame::Data {
                stream_id,
                flags,
                data,
            } => self.handle_data(stream_id, flags, data, output)?,
            Frame::GoAway {
                last_stream_id,
                error_code,
                debug_data,
            } => {
                output.closed = true;
                if error_code != 0 {
                    return Err(Error::GoAway {
                        error_code,
                        last_stream_id,
                        debug_data,
                    });
                }
            }
            Frame::RstStream {
                stream_id,
                error_code: _,
            } => {
                if let Some(stream) = self.streams.get_mut(&stream_id) {
                    stream.state = StreamState::Closed;
                }
            }
            Frame::Unknown { .. } => {
                // Unknown frame types must be ignored per RFC 9113 §4.1.
            }
        }
        Ok(())
    }

    fn handle_settings(
        &mut self,
        flags: u8,
        params: Vec<(u16, u32)>,
        _output: &mut StepOutput,
    ) -> Result<()> {
        if flags & flag::ACK != 0 {
            // Server acknowledged our SETTINGS — nothing to do.
            return Ok(());
        }
        for (setting_id, value) in params {
            if setting_id == id::INITIAL_WINDOW_SIZE {
                self.peer_initial_window_size = value;
            }
            if setting_id == id::MAX_CONCURRENT_STREAMS {
                self.peer_max_concurrent_streams = value;
            }
            // We currently don't enforce HEADER_TABLE_SIZE on our
            // encoder — Literal-with-Indexing is always safe.
        }
        // Send our ACK.
        let ack = Frame::Settings {
            flags: flag::ACK,
            params: Vec::new(),
        };
        self.pending_outbound.extend_from_slice(&ack.encode());
        Ok(())
    }

    fn handle_window_update(&mut self, stream_id: u32, increment: u32) {
        if stream_id == 0 {
            self.outbound_connection_window = self
                .outbound_connection_window
                .saturating_add(increment as i64);
        } else if let Some(_stream) = self.streams.get_mut(&stream_id) {
            // Per-stream send window is tracked once we send DATA.
        }
    }

    fn handle_headers(
        &mut self,
        stream_id: u32,
        flags: u8,
        block_fragment: Vec<u8>,
        output: &mut StepOutput,
    ) -> Result<()> {
        let stream = self.streams.entry(stream_id).or_insert_with(|| Stream {
            state: StreamState::Open,
            response: StreamResponse::default(),
            header_buffer: Vec::new(),
            inbound_window: DEFAULT_INITIAL_WINDOW_SIZE as i32,
        });
        stream.header_buffer.extend_from_slice(&block_fragment);
        if flags & flag::END_HEADERS != 0 {
            let buffer = std::mem::take(&mut stream.header_buffer);
            let pairs = decode_header_block(&buffer, &mut self.decoder_table)?;
            attach_response_headers(&mut stream.response, pairs);
            if flags & flag::END_STREAM != 0 {
                stream.response.end_stream = true;
                stream.state = StreamState::Closed;
                output.completed_streams.push(stream_id);
            }
        }
        Ok(())
    }

    fn handle_continuation(
        &mut self,
        stream_id: u32,
        flags: u8,
        block_fragment: Vec<u8>,
        output: &mut StepOutput,
    ) -> Result<()> {
        let stream = self.streams.get_mut(&stream_id).ok_or_else(|| {
            Error::protocol(
                "CONTINUATION",
                format!("CONTINUATION on unknown stream {stream_id}"),
            )
        })?;
        stream.header_buffer.extend_from_slice(&block_fragment);
        if flags & flag::END_HEADERS != 0 {
            let buffer = std::mem::take(&mut stream.header_buffer);
            let pairs = decode_header_block(&buffer, &mut self.decoder_table)?;
            attach_response_headers(&mut stream.response, pairs);
            if stream.response.end_stream {
                stream.state = StreamState::Closed;
                output.completed_streams.push(stream_id);
            }
        }
        Ok(())
    }

    fn handle_data(
        &mut self,
        stream_id: u32,
        flags: u8,
        data: Vec<u8>,
        output: &mut StepOutput,
    ) -> Result<()> {
        let len = data.len() as i32;
        let stream = self.streams.get_mut(&stream_id).ok_or_else(|| {
            Error::protocol("DATA", format!("DATA on unknown stream {stream_id}"))
        })?;
        stream.response.body.extend_from_slice(&data);
        stream.inbound_window -= len;
        if flags & flag::END_STREAM != 0 {
            stream.response.end_stream = true;
            stream.state = StreamState::Closed;
            output.completed_streams.push(stream_id);
        }
        // Replenish flow control: send WINDOW_UPDATE for both
        // connection and stream when we've consumed >= 16k bytes.
        if len > 0 {
            let connection_update = Frame::WindowUpdate {
                stream_id: 0,
                increment: len as u32,
            };
            self.pending_outbound
                .extend_from_slice(&connection_update.encode());
            if stream.state != StreamState::Closed {
                let stream_update = Frame::WindowUpdate {
                    stream_id,
                    increment: len as u32,
                };
                self.pending_outbound
                    .extend_from_slice(&stream_update.encode());
            }
        }
        Ok(())
    }

    /// Drain (and remove) the response for a stream that has
    /// completed. Returns `None` if the stream is still open or
    /// hasn't been seen.
    pub fn take_response(&mut self, stream_id: u32) -> Option<StreamResponse> {
        let stream = self.streams.remove(&stream_id)?;
        if stream.response.end_stream {
            Some(stream.response)
        } else {
            // Re-insert; not yet ready.
            self.streams.insert(stream_id, stream);
            None
        }
    }

    /// Borrow the current accumulated state of a stream without
    /// removing it.
    pub fn peek_response(&self, stream_id: u32) -> Option<&StreamResponse> {
        self.streams.get(&stream_id).map(|s| &s.response)
    }
}

impl Default for Http2Client {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preface_starts_with_pri_string() {
        let mut client = Http2Client::new();
        let bytes = client.write_preface();
        assert!(bytes.starts_with(b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"));
    }

    #[test]
    fn preface_includes_settings_then_window_update() {
        let mut client = Http2Client::new();
        let bytes = client.write_preface();
        // Skip preface, parse first frame -> Settings.
        let after_preface = &bytes[CONNECTION_PREFACE.len()..];
        let (frame, consumed) = Frame::read_one(after_preface).unwrap().unwrap();
        match frame {
            Frame::Settings { flags, params } => {
                assert_eq!(flags, 0);
                assert_eq!(params[0], (id::HEADER_TABLE_SIZE, 65_536));
                assert_eq!(params[1], (id::ENABLE_PUSH, 0));
                assert_eq!(params[2], (id::INITIAL_WINDOW_SIZE, 6_291_456));
                assert_eq!(params[3], (id::MAX_HEADER_LIST_SIZE, 262_144));
            }
            other => panic!("expected Settings, got {other:?}"),
        }
        let (frame, _) = Frame::read_one(&after_preface[consumed..])
            .unwrap()
            .unwrap();
        match frame {
            Frame::WindowUpdate {
                stream_id,
                increment,
            } => {
                assert_eq!(stream_id, 0);
                assert_eq!(increment, CHROME_INITIAL_CONNECTION_WINDOW_INCREMENT);
            }
            other => panic!("expected WindowUpdate, got {other:?}"),
        }
    }

    #[test]
    fn send_request_headers_emits_open_stream() {
        let mut client = Http2Client::new();
        let pseudo = [
            (b":method".as_slice(), b"GET".as_slice()),
            (b":authority", b"example.com"),
            (b":scheme", b"https"),
            (b":path", b"/"),
        ];
        let regular = [(b"user-agent".as_slice(), b"SteerBrowser".as_slice())];
        let (stream_id, bytes) = client.send_request_headers(&pseudo, &regular);
        assert_eq!(stream_id, 1);
        let (frame, _) = Frame::read_one(&bytes).unwrap().unwrap();
        match frame {
            Frame::Headers {
                stream_id,
                flags,
                block_fragment,
            } => {
                assert_eq!(stream_id, 1);
                assert!(flags & flag::END_HEADERS != 0);
                assert!(flags & flag::END_STREAM != 0);
                let mut table = DynamicTable::new(4096);
                let decoded = decode_header_block(&block_fragment, &mut table).unwrap();
                assert_eq!(
                    decoded,
                    vec![
                        (b":method".to_vec(), b"GET".to_vec()),
                        (b":authority".to_vec(), b"example.com".to_vec()),
                        (b":scheme".to_vec(), b"https".to_vec()),
                        (b":path".to_vec(), b"/".to_vec()),
                        (b"user-agent".to_vec(), b"SteerBrowser".to_vec()),
                    ]
                );
            }
            other => panic!("expected Headers, got {other:?}"),
        }
    }

    #[test]
    fn send_request_with_body_emits_headers_then_data_with_end_stream() {
        let mut client = Http2Client::new();
        let pseudo = [
            (b":method".as_slice(), b"POST".as_slice()),
            (b":authority", b"example.com"),
            (b":scheme", b"https"),
            (b":path", b"/upload"),
        ];
        let regular = [
            (b"content-type".as_slice(), b"application/json".as_slice()),
            (b"content-length", b"5"),
        ];
        let body = b"hello";
        let (stream_id, bytes) = client.send_request_with_body(&pseudo, &regular, body);
        assert_eq!(stream_id, 1);
        let (headers_frame, headers_consumed) = Frame::read_one(&bytes).unwrap().unwrap();
        match headers_frame {
            Frame::Headers { flags, .. } => {
                assert!(flags & flag::END_HEADERS != 0);
                assert!(
                    flags & flag::END_STREAM == 0,
                    "request body should keep stream open after HEADERS"
                );
            }
            other => panic!("expected Headers, got {other:?}"),
        }
        let (data_frame, _) = Frame::read_one(&bytes[headers_consumed..])
            .unwrap()
            .unwrap();
        match data_frame {
            Frame::Data {
                stream_id,
                flags,
                data,
            } => {
                assert_eq!(stream_id, 1);
                assert!(flags & flag::END_STREAM != 0);
                assert_eq!(data, body);
            }
            other => panic!("expected Data, got {other:?}"),
        }
    }

    #[test]
    fn process_received_acks_settings() {
        let mut client = Http2Client::new();
        assert_eq!(
            client.peer_max_concurrent_streams(),
            DEFAULT_PEER_MAX_CONCURRENT_STREAMS as usize
        );
        let _ = client.write_preface();
        let server_settings = Frame::Settings {
            flags: 0,
            params: vec![
                (id::HEADER_TABLE_SIZE, 4096),
                (id::MAX_CONCURRENT_STREAMS, 37),
                (id::INITIAL_WINDOW_SIZE, 65_535),
            ],
        };
        let bytes = server_settings.encode();
        let step = client.process_received(&bytes).unwrap();
        let (frame, _) = Frame::read_one(&step.bytes_to_write).unwrap().unwrap();
        match frame {
            Frame::Settings { flags, params } => {
                assert!(flags & flag::ACK != 0);
                assert!(params.is_empty());
            }
            other => panic!("expected Settings ACK, got {other:?}"),
        }
        assert_eq!(client.peer_max_concurrent_streams(), 37);
    }

    #[test]
    fn ping_is_acked_with_same_payload() {
        let mut client = Http2Client::new();
        let ping = Frame::Ping {
            flags: 0,
            opaque: [0xAA; 8],
        };
        let step = client.process_received(&ping.encode()).unwrap();
        let (frame, _) = Frame::read_one(&step.bytes_to_write).unwrap().unwrap();
        match frame {
            Frame::Ping { flags, opaque } => {
                assert!(flags & flag::ACK != 0);
                assert_eq!(opaque, [0xAA; 8]);
            }
            other => panic!("expected Ping ACK, got {other:?}"),
        }
    }

    #[test]
    fn interim_103_response_does_not_overwrite_final_status() {
        // Vercel and Cloudflare both ship Early Hints (RFC 8297). The
        // server emits two HEADERS frames: one with `:status: 103`
        // (no END_STREAM) carrying preconnect/preload Link headers,
        // then the real `:status: 200` frame. Without the interim
        // routing the caller sees `:status: 103` because it's the
        // first match in the merged header list.
        let mut client = Http2Client::new();
        let _preface = client.write_preface();
        let _ = client.send_request_headers(
            &[
                (b":method".as_slice(), b"GET".as_slice()),
                (b":authority", b"vercel.com"),
                (b":scheme", b"https"),
                (b":path", b"/docs"),
            ],
            &[],
        );

        let mut interim_block = Vec::new();
        encode_header_list(
            &[(b":status".to_vec(), b"103".to_vec())],
            &mut interim_block,
        );
        let interim_frame = Frame::Headers {
            stream_id: 1,
            flags: flag::END_HEADERS,
            block_fragment: interim_block,
        };
        let mut final_block = Vec::new();
        encode_header_list(
            &[
                (b":status".to_vec(), b"200".to_vec()),
                (b"content-type".to_vec(), b"text/html".to_vec()),
            ],
            &mut final_block,
        );
        let final_frame = Frame::Headers {
            stream_id: 1,
            flags: flag::END_HEADERS | flag::END_STREAM,
            block_fragment: final_block,
        };
        let mut wire = interim_frame.encode();
        wire.extend(final_frame.encode());
        let step = client.process_received(&wire).unwrap();
        assert!(step.completed_streams.contains(&1));
        let response = client.take_response(1).expect("response delivered");
        let status = response
            .headers
            .iter()
            .find(|(name, _)| name == b":status")
            .map(|(_, value)| std::str::from_utf8(value).unwrap_or("0"))
            .unwrap_or("0");
        assert_eq!(status, "200", "expected final 200, got {status}");
        assert_eq!(response.interim_headers.len(), 1);
        assert_eq!(
            response.interim_headers[0]
                .iter()
                .find(|(name, _)| name == b":status")
                .map(|(_, value)| std::str::from_utf8(value).unwrap_or("0"))
                .unwrap(),
            "103",
        );
    }
}
