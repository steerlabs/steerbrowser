//! HTTP/2 frame parser and encoder (RFC 9113 §4-§6).
//!
//! Every HTTP/2 frame has a 9-byte header on the wire:
//!
//! ```text
//!   uint24 length;
//!   uint8  type;
//!   uint8  flags;
//!   uint32 stream_id;  // top bit reserved
//! ```
//!
//! followed by `length` payload bytes. We model frames as enums
//! with typed payloads so the connection state machine can match
//! on the variant rather than parsing flags by hand at every call
//! site, but the byte layout is straight passthrough — every frame
//! emitted by [`Frame::encode`] is byte-identical to what Chrome's
//! BoringSSL/Cronet emits.

use crate::error::{Error, Result};

/// HTTP/2 frame header byte length.
pub const FRAME_HEADER_LEN: usize = 9;

/// Default maximum frame size before the peer sends a SETTINGS
/// override. Chrome emits 16384 in its initial SETTINGS just like
/// every other client.
pub const DEFAULT_MAX_FRAME_SIZE: u32 = 16_384;

/// HTTP/2 frame type identifiers (RFC 9113 §11.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameType {
    /// `DATA` (0x0).
    Data,
    /// `HEADERS` (0x1).
    Headers,
    /// `PRIORITY` (0x2).
    Priority,
    /// `RST_STREAM` (0x3).
    RstStream,
    /// `SETTINGS` (0x4).
    Settings,
    /// `PUSH_PROMISE` (0x5).
    PushPromise,
    /// `PING` (0x6).
    Ping,
    /// `GOAWAY` (0x7).
    GoAway,
    /// `WINDOW_UPDATE` (0x8).
    WindowUpdate,
    /// `CONTINUATION` (0x9).
    Continuation,
    /// Unknown frame type.
    Unknown(u8),
}

impl FrameType {
    /// Wire-level u8.
    pub fn as_u8(self) -> u8 {
        match self {
            Self::Data => 0x0,
            Self::Headers => 0x1,
            Self::Priority => 0x2,
            Self::RstStream => 0x3,
            Self::Settings => 0x4,
            Self::PushPromise => 0x5,
            Self::Ping => 0x6,
            Self::GoAway => 0x7,
            Self::WindowUpdate => 0x8,
            Self::Continuation => 0x9,
            Self::Unknown(b) => b,
        }
    }

    /// Map u8 to typed.
    pub fn from_u8(b: u8) -> Self {
        match b {
            0x0 => Self::Data,
            0x1 => Self::Headers,
            0x2 => Self::Priority,
            0x3 => Self::RstStream,
            0x4 => Self::Settings,
            0x5 => Self::PushPromise,
            0x6 => Self::Ping,
            0x7 => Self::GoAway,
            0x8 => Self::WindowUpdate,
            0x9 => Self::Continuation,
            other => Self::Unknown(other),
        }
    }
}

/// Common flag bits.
pub mod flag {
    /// END_STREAM on DATA / HEADERS / CONTINUATION.
    pub const END_STREAM: u8 = 0x1;
    /// ACK on SETTINGS / PING.
    pub const ACK: u8 = 0x1;
    /// END_HEADERS on HEADERS / PUSH_PROMISE / CONTINUATION.
    pub const END_HEADERS: u8 = 0x4;
    /// PADDED on DATA / HEADERS / PUSH_PROMISE.
    pub const PADDED: u8 = 0x8;
    /// PRIORITY on HEADERS.
    pub const PRIORITY: u8 = 0x20;
}

/// Parsed frame header (without payload).
#[derive(Debug, Clone, Copy)]
pub struct FrameHeader {
    /// Payload length.
    pub length: u32,
    /// Frame type.
    pub frame_type: FrameType,
    /// Flags byte.
    pub flags: u8,
    /// Stream identifier (low 31 bits).
    pub stream_id: u32,
}

impl FrameHeader {
    /// Parse the 9-byte header out of `bytes`.
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        if bytes.len() < FRAME_HEADER_LEN {
            return Err(Error::Short {
                needed: FRAME_HEADER_LEN,
                available: bytes.len(),
            });
        }
        let length = ((bytes[0] as u32) << 16) | ((bytes[1] as u32) << 8) | (bytes[2] as u32);
        let frame_type = FrameType::from_u8(bytes[3]);
        let flags = bytes[4];
        let stream_id = u32::from_be_bytes([bytes[5], bytes[6], bytes[7], bytes[8]]) & 0x7FFF_FFFF;
        Ok(Self {
            length,
            frame_type,
            flags,
            stream_id,
        })
    }

    /// Encode the header into a 9-byte array.
    pub fn encode(&self) -> [u8; FRAME_HEADER_LEN] {
        let mut out = [0u8; FRAME_HEADER_LEN];
        out[0] = ((self.length >> 16) & 0xFF) as u8;
        out[1] = ((self.length >> 8) & 0xFF) as u8;
        out[2] = (self.length & 0xFF) as u8;
        out[3] = self.frame_type.as_u8();
        out[4] = self.flags;
        let stream = self.stream_id & 0x7FFF_FFFF;
        out[5..9].copy_from_slice(&stream.to_be_bytes());
        out
    }
}

/// One concrete HTTP/2 frame, with its payload typed.
#[derive(Debug, Clone)]
pub enum Frame {
    /// `DATA` frame.
    Data {
        /// Stream id.
        stream_id: u32,
        /// Flags (END_STREAM, PADDED).
        flags: u8,
        /// Payload data (after padding stripping).
        data: Vec<u8>,
    },
    /// `HEADERS` frame. Holds the raw HPACK block — decoding into
    /// header pairs lives in [`crate::hpack`].
    Headers {
        /// Stream id.
        stream_id: u32,
        /// Flags (END_STREAM, END_HEADERS, PADDED, PRIORITY).
        flags: u8,
        /// HPACK-encoded header block fragment.
        block_fragment: Vec<u8>,
    },
    /// `SETTINGS` frame (or its ACK).
    Settings {
        /// Flags (ACK).
        flags: u8,
        /// (id, value) pairs.
        params: Vec<(u16, u32)>,
    },
    /// `WINDOW_UPDATE`.
    WindowUpdate {
        /// Stream id (0 for connection-level).
        stream_id: u32,
        /// Window-size increment.
        increment: u32,
    },
    /// `PING` (or PONG).
    Ping {
        /// ACK if PONG.
        flags: u8,
        /// 8-byte opaque payload.
        opaque: [u8; 8],
    },
    /// `GOAWAY`.
    GoAway {
        /// Last stream id processed by sender.
        last_stream_id: u32,
        /// Error code.
        error_code: u32,
        /// Optional debug bytes.
        debug_data: Vec<u8>,
    },
    /// `RST_STREAM`.
    RstStream {
        /// Stream id.
        stream_id: u32,
        /// Error code.
        error_code: u32,
    },
    /// `CONTINUATION` carrying additional HPACK header block.
    Continuation {
        /// Stream id.
        stream_id: u32,
        /// Flags (END_HEADERS).
        flags: u8,
        /// Header block fragment continuation.
        block_fragment: Vec<u8>,
    },
    /// Anything else.
    Unknown {
        /// Header.
        header: FrameHeader,
        /// Raw payload.
        payload: Vec<u8>,
    },
}

impl Frame {
    /// Parse one frame off the front of `bytes`. Returns
    /// `Ok(None)` if more bytes are needed to make a full frame.
    pub fn read_one(bytes: &[u8]) -> Result<Option<(Self, usize)>> {
        if bytes.len() < FRAME_HEADER_LEN {
            return Ok(None);
        }
        let header = FrameHeader::parse(bytes)?;
        let total = FRAME_HEADER_LEN + header.length as usize;
        if bytes.len() < total {
            return Ok(None);
        }
        let payload = &bytes[FRAME_HEADER_LEN..total];
        let frame = match header.frame_type {
            FrameType::Data => parse_data(header, payload)?,
            FrameType::Headers => parse_headers(header, payload)?,
            FrameType::Settings => parse_settings(header, payload)?,
            FrameType::WindowUpdate => parse_window_update(header, payload)?,
            FrameType::Ping => parse_ping(header, payload)?,
            FrameType::GoAway => parse_goaway(header, payload)?,
            FrameType::RstStream => parse_rst_stream(header, payload)?,
            FrameType::Continuation => Frame::Continuation {
                stream_id: header.stream_id,
                flags: header.flags,
                block_fragment: payload.to_vec(),
            },
            _ => Frame::Unknown {
                header,
                payload: payload.to_vec(),
            },
        };
        Ok(Some((frame, total)))
    }

    /// Encode the frame into its on-the-wire bytes.
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Frame::Data {
                stream_id,
                flags,
                data,
            } => encode_with_header(FrameType::Data, *flags, *stream_id, data),
            Frame::Headers {
                stream_id,
                flags,
                block_fragment,
            } => encode_with_header(FrameType::Headers, *flags, *stream_id, block_fragment),
            Frame::Settings { flags, params } => {
                let mut payload = Vec::with_capacity(params.len() * 6);
                for (id, value) in params {
                    payload.extend_from_slice(&id.to_be_bytes());
                    payload.extend_from_slice(&value.to_be_bytes());
                }
                encode_with_header(FrameType::Settings, *flags, 0, &payload)
            }
            Frame::WindowUpdate {
                stream_id,
                increment,
            } => {
                let payload = (increment & 0x7FFF_FFFF).to_be_bytes();
                encode_with_header(FrameType::WindowUpdate, 0, *stream_id, &payload)
            }
            Frame::Ping { flags, opaque } => encode_with_header(FrameType::Ping, *flags, 0, opaque),
            Frame::GoAway {
                last_stream_id,
                error_code,
                debug_data,
            } => {
                let mut payload = Vec::with_capacity(8 + debug_data.len());
                payload.extend_from_slice(&(last_stream_id & 0x7FFF_FFFF).to_be_bytes());
                payload.extend_from_slice(&error_code.to_be_bytes());
                payload.extend_from_slice(debug_data);
                encode_with_header(FrameType::GoAway, 0, 0, &payload)
            }
            Frame::RstStream {
                stream_id,
                error_code,
            } => {
                let payload = error_code.to_be_bytes();
                encode_with_header(FrameType::RstStream, 0, *stream_id, &payload)
            }
            Frame::Continuation {
                stream_id,
                flags,
                block_fragment,
            } => encode_with_header(FrameType::Continuation, *flags, *stream_id, block_fragment),
            Frame::Unknown { header, payload } => {
                let mut out = Vec::with_capacity(FRAME_HEADER_LEN + payload.len());
                out.extend_from_slice(&header.encode());
                out.extend_from_slice(payload);
                out
            }
        }
    }
}

fn encode_with_header(frame_type: FrameType, flags: u8, stream_id: u32, payload: &[u8]) -> Vec<u8> {
    let header = FrameHeader {
        length: payload.len() as u32,
        frame_type,
        flags,
        stream_id,
    };
    let mut out = Vec::with_capacity(FRAME_HEADER_LEN + payload.len());
    out.extend_from_slice(&header.encode());
    out.extend_from_slice(payload);
    out
}

fn parse_data(header: FrameHeader, payload: &[u8]) -> Result<Frame> {
    let data = strip_padding(header.flags, payload, "DATA")?;
    Ok(Frame::Data {
        stream_id: header.stream_id,
        flags: header.flags,
        data: data.to_vec(),
    })
}

fn parse_headers(header: FrameHeader, payload: &[u8]) -> Result<Frame> {
    let mut data = strip_padding(header.flags, payload, "HEADERS")?;
    if header.flags & flag::PRIORITY != 0 {
        if data.len() < 5 {
            return Err(Error::protocol(
                "HEADERS",
                "PRIORITY flag set but payload shorter than 5 bytes",
            ));
        }
        data = &data[5..];
    }
    Ok(Frame::Headers {
        stream_id: header.stream_id,
        flags: header.flags,
        block_fragment: data.to_vec(),
    })
}

fn parse_settings(header: FrameHeader, payload: &[u8]) -> Result<Frame> {
    if header.stream_id != 0 {
        return Err(Error::protocol(
            "SETTINGS",
            "stream id must be 0 for SETTINGS",
        ));
    }
    if header.flags & flag::ACK != 0 {
        if !payload.is_empty() {
            return Err(Error::protocol(
                "SETTINGS",
                "ACK frame must have empty payload",
            ));
        }
        return Ok(Frame::Settings {
            flags: header.flags,
            params: Vec::new(),
        });
    }
    if !payload.len().is_multiple_of(6) {
        return Err(Error::protocol(
            "SETTINGS",
            format!("payload length {} not a multiple of 6", payload.len()),
        ));
    }
    let mut params = Vec::with_capacity(payload.len() / 6);
    let mut cursor = 0;
    while cursor < payload.len() {
        let id = u16::from_be_bytes([payload[cursor], payload[cursor + 1]]);
        let value = u32::from_be_bytes([
            payload[cursor + 2],
            payload[cursor + 3],
            payload[cursor + 4],
            payload[cursor + 5],
        ]);
        params.push((id, value));
        cursor += 6;
    }
    Ok(Frame::Settings {
        flags: header.flags,
        params,
    })
}

fn parse_window_update(header: FrameHeader, payload: &[u8]) -> Result<Frame> {
    if payload.len() != 4 {
        return Err(Error::protocol(
            "WINDOW_UPDATE",
            format!("payload must be 4 bytes, got {}", payload.len()),
        ));
    }
    let increment =
        u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]) & 0x7FFF_FFFF;
    Ok(Frame::WindowUpdate {
        stream_id: header.stream_id,
        increment,
    })
}

fn parse_ping(header: FrameHeader, payload: &[u8]) -> Result<Frame> {
    if payload.len() != 8 {
        return Err(Error::protocol(
            "PING",
            format!("payload must be 8 bytes, got {}", payload.len()),
        ));
    }
    let mut opaque = [0u8; 8];
    opaque.copy_from_slice(payload);
    Ok(Frame::Ping {
        flags: header.flags,
        opaque,
    })
}

fn parse_goaway(_header: FrameHeader, payload: &[u8]) -> Result<Frame> {
    if payload.len() < 8 {
        return Err(Error::protocol(
            "GOAWAY",
            format!("payload must be at least 8 bytes, got {}", payload.len()),
        ));
    }
    let last_stream_id =
        u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]) & 0x7FFF_FFFF;
    let error_code = u32::from_be_bytes([payload[4], payload[5], payload[6], payload[7]]);
    let debug_data = payload[8..].to_vec();
    Ok(Frame::GoAway {
        last_stream_id,
        error_code,
        debug_data,
    })
}

fn parse_rst_stream(header: FrameHeader, payload: &[u8]) -> Result<Frame> {
    if payload.len() != 4 {
        return Err(Error::protocol(
            "RST_STREAM",
            format!("payload must be 4 bytes, got {}", payload.len()),
        ));
    }
    let error_code = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
    Ok(Frame::RstStream {
        stream_id: header.stream_id,
        error_code,
    })
}

fn strip_padding<'a>(flags: u8, payload: &'a [u8], context: &'static str) -> Result<&'a [u8]> {
    if flags & flag::PADDED == 0 {
        return Ok(payload);
    }
    if payload.is_empty() {
        return Err(Error::protocol(context, "PADDED but empty payload"));
    }
    let pad_len = payload[0] as usize;
    if pad_len + 1 > payload.len() {
        return Err(Error::protocol(
            context,
            format!("padding length {} exceeds payload size", pad_len),
        ));
    }
    Ok(&payload[1..payload.len() - pad_len])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_header_round_trip() {
        let h = FrameHeader {
            length: 0x123456,
            frame_type: FrameType::Headers,
            flags: 0x05,
            stream_id: 0x80FF_AAAA,
        };
        let bytes = h.encode();
        let parsed = FrameHeader::parse(&bytes).unwrap();
        assert_eq!(parsed.length, 0x123456);
        assert_eq!(parsed.frame_type, FrameType::Headers);
        assert_eq!(parsed.flags, 0x05);
        // Top bit was masked off.
        assert_eq!(parsed.stream_id, 0x00FF_AAAA);
    }

    #[test]
    fn settings_frame_round_trips() {
        let frame = Frame::Settings {
            flags: 0,
            params: vec![(0x01, 65536), (0x02, 0), (0x04, 6_291_456)],
        };
        let bytes = frame.encode();
        let (parsed, consumed) = Frame::read_one(&bytes).unwrap().unwrap();
        assert_eq!(consumed, bytes.len());
        match parsed {
            Frame::Settings { flags, params } => {
                assert_eq!(flags, 0);
                assert_eq!(params, vec![(0x01, 65536), (0x02, 0), (0x04, 6_291_456)]);
            }
            other => panic!("expected Settings, got {other:?}"),
        }
    }

    #[test]
    fn window_update_round_trips() {
        let frame = Frame::WindowUpdate {
            stream_id: 0,
            increment: 15_663_105,
        };
        let bytes = frame.encode();
        let (parsed, _) = Frame::read_one(&bytes).unwrap().unwrap();
        match parsed {
            Frame::WindowUpdate {
                stream_id,
                increment,
            } => {
                assert_eq!(stream_id, 0);
                assert_eq!(increment, 15_663_105);
            }
            other => panic!("expected WindowUpdate, got {other:?}"),
        }
    }

    #[test]
    fn data_frame_strips_padding() {
        let mut payload = vec![3u8]; // pad_len = 3
        payload.extend_from_slice(b"hello");
        payload.extend_from_slice(&[0u8; 3]);
        let frame = Frame::Data {
            stream_id: 1,
            flags: flag::PADDED,
            data: payload,
        };
        let bytes = frame.encode();
        let (parsed, _) = Frame::read_one(&bytes).unwrap().unwrap();
        match parsed {
            Frame::Data { data, .. } => {
                // Strip padding turns it back into "hello".
                assert_eq!(data, b"hello");
            }
            other => panic!("expected Data, got {other:?}"),
        }
    }

    #[test]
    fn settings_ack_must_be_empty() {
        let mut bytes = Vec::new();
        let header = FrameHeader {
            length: 6,
            frame_type: FrameType::Settings,
            flags: flag::ACK,
            stream_id: 0,
        };
        bytes.extend_from_slice(&header.encode());
        bytes.extend_from_slice(&[0u8; 6]);
        let result = Frame::read_one(&bytes);
        assert!(
            result.is_err(),
            "ACK with non-empty payload must be rejected"
        );
    }

    #[test]
    fn goaway_round_trips_with_debug_data() {
        let frame = Frame::GoAway {
            last_stream_id: 17,
            error_code: 0x05,
            debug_data: b"the world is ending".to_vec(),
        };
        let bytes = frame.encode();
        let (parsed, _) = Frame::read_one(&bytes).unwrap().unwrap();
        match parsed {
            Frame::GoAway {
                last_stream_id,
                error_code,
                debug_data,
            } => {
                assert_eq!(last_stream_id, 17);
                assert_eq!(error_code, 5);
                assert_eq!(debug_data, b"the world is ending");
            }
            other => panic!("expected GoAway, got {other:?}"),
        }
    }
}
