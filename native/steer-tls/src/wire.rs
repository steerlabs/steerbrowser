//! Wire helpers for TLS encoding and decoding.
//!
//! Every TLS structure is a tree of either:
//!   * fixed-width unsigned integers in network (big-endian) order, or
//!   * length-prefixed vectors where the prefix is an integer big
//!     enough to express the maximum body length (RFC 8446 §3.4).
//!
//! `Encoder` and `Decoder` keep the encoding rules in one place so
//! every protocol type just stitches them together. The encoder
//! API is byte-exact: callers always control how many bytes end up
//! in the buffer because that is how we keep our ClientHello
//! identical to Chrome's down to the last padding byte.

use crate::error::{Error, Result};

/// Mutable buffer that knows how to write TLS-shaped values.
///
/// The encoder is intentionally append-only and never allocates an
/// auxiliary buffer for length-prefixed regions. Instead, callers
/// reserve a length placeholder, write the body, and then patch
/// the placeholder with the body length. That mirrors how Chrome's
/// BoringSSL implementation builds its ClientHello and avoids the
/// double-copy that an "encode body then emit length+body" approach
/// would force.
#[derive(Debug, Default)]
pub struct Encoder {
    buf: Vec<u8>,
}

impl Encoder {
    /// Create an empty encoder.
    pub fn new() -> Self {
        Self { buf: Vec::new() }
    }

    /// Create an encoder with `capacity` bytes pre-allocated.
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            buf: Vec::with_capacity(capacity),
        }
    }

    /// Take the encoded byte vector. The encoder is consumed.
    pub fn finish(self) -> Vec<u8> {
        self.buf
    }

    /// Borrow the encoded bytes without consuming the encoder.
    pub fn as_bytes(&self) -> &[u8] {
        &self.buf
    }

    /// Number of bytes currently written.
    pub fn len(&self) -> usize {
        self.buf.len()
    }

    /// True iff no bytes have been written.
    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    /// Append a single byte.
    pub fn put_u8(&mut self, value: u8) {
        self.buf.push(value);
    }

    /// Append a big-endian u16.
    pub fn put_u16(&mut self, value: u16) {
        self.buf.extend_from_slice(&value.to_be_bytes());
    }

    /// Append a big-endian u24 (low three bytes of a u32). Used for
    /// the handshake message length prefix.
    pub fn put_u24(&mut self, value: u32) {
        if value > 0x00FF_FFFF {
            // Internal-only invariant; callers never ask u24 to
            // hold more than 16 MiB. Saturating defensively avoids
            // a panic in release builds.
            let value = value & 0x00FF_FFFF;
            self.buf.extend_from_slice(&[
                ((value >> 16) & 0xFF) as u8,
                ((value >> 8) & 0xFF) as u8,
                (value & 0xFF) as u8,
            ]);
            return;
        }
        self.buf.extend_from_slice(&[
            ((value >> 16) & 0xFF) as u8,
            ((value >> 8) & 0xFF) as u8,
            (value & 0xFF) as u8,
        ]);
    }

    /// Append a big-endian u32.
    pub fn put_u32(&mut self, value: u32) {
        self.buf.extend_from_slice(&value.to_be_bytes());
    }

    /// Append raw bytes verbatim.
    pub fn put_slice(&mut self, slice: &[u8]) {
        self.buf.extend_from_slice(slice);
    }

    /// Encode a vector body whose length is described by a u8 prefix.
    /// The body length must fit in 0..=255.
    pub fn put_vec_u8<F>(&mut self, build_body: F) -> Result<()>
    where
        F: FnOnce(&mut Encoder) -> Result<()>,
    {
        self.write_length_prefixed(LengthPrefix::U8, build_body)
    }

    /// Encode a vector body whose length is described by a u16 prefix.
    /// The body length must fit in 0..=65 535.
    pub fn put_vec_u16<F>(&mut self, build_body: F) -> Result<()>
    where
        F: FnOnce(&mut Encoder) -> Result<()>,
    {
        self.write_length_prefixed(LengthPrefix::U16, build_body)
    }

    /// Encode a vector body whose length is described by a u24 prefix.
    /// The body length must fit in 0..=16 777 215.
    pub fn put_vec_u24<F>(&mut self, build_body: F) -> Result<()>
    where
        F: FnOnce(&mut Encoder) -> Result<()>,
    {
        self.write_length_prefixed(LengthPrefix::U24, build_body)
    }

    fn write_length_prefixed<F>(&mut self, prefix: LengthPrefix, build_body: F) -> Result<()>
    where
        F: FnOnce(&mut Encoder) -> Result<()>,
    {
        let placeholder_start = self.buf.len();
        for _ in 0..prefix.width() {
            self.buf.push(0);
        }
        let body_start = self.buf.len();
        build_body(self)?;
        let body_len = self.buf.len() - body_start;
        if body_len > prefix.max() {
            return Err(Error::LengthOverflow {
                prefix_kind: prefix.label(),
                prefix_max: prefix.max(),
                body_len,
            });
        }
        prefix.patch(&mut self.buf, placeholder_start, body_len);
        Ok(())
    }
}

/// Witness for the prefix width of a length-prefixed vector.
#[derive(Debug, Clone, Copy)]
enum LengthPrefix {
    U8,
    U16,
    U24,
}

impl LengthPrefix {
    fn width(self) -> usize {
        match self {
            Self::U8 => 1,
            Self::U16 => 2,
            Self::U24 => 3,
        }
    }

    fn max(self) -> usize {
        match self {
            Self::U8 => 0xFF,
            Self::U16 => 0xFFFF,
            Self::U24 => 0x00FF_FFFF,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::U8 => "u8",
            Self::U16 => "u16",
            Self::U24 => "u24",
        }
    }

    fn patch(self, buf: &mut [u8], start: usize, body_len: usize) {
        match self {
            Self::U8 => {
                buf[start] = body_len as u8;
            }
            Self::U16 => {
                buf[start] = ((body_len >> 8) & 0xFF) as u8;
                buf[start + 1] = (body_len & 0xFF) as u8;
            }
            Self::U24 => {
                buf[start] = ((body_len >> 16) & 0xFF) as u8;
                buf[start + 1] = ((body_len >> 8) & 0xFF) as u8;
                buf[start + 2] = (body_len & 0xFF) as u8;
            }
        }
    }
}

/// Read cursor over an immutable byte slice.
///
/// `Decoder` mirrors the encoder shape and is the single place
/// where buffer-underrun checks live so every protocol parser
/// stays small.
#[derive(Debug)]
pub struct Decoder<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Decoder<'a> {
    /// Wrap a byte slice for reading.
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    /// True iff every byte has been consumed.
    pub fn is_empty(&self) -> bool {
        self.pos >= self.buf.len()
    }

    /// Bytes still unread.
    pub fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    /// Borrow the unread bytes without advancing the cursor.
    pub fn peek_remaining(&self) -> &'a [u8] {
        &self.buf[self.pos..]
    }

    /// Read `n` bytes into a borrowed slice and advance the cursor.
    pub fn read(&mut self, n: usize) -> Result<&'a [u8]> {
        if self.remaining() < n {
            return Err(Error::UnexpectedEof {
                needed: n,
                available: self.remaining(),
            });
        }
        let start = self.pos;
        self.pos += n;
        Ok(&self.buf[start..self.pos])
    }

    /// Read a u8.
    pub fn read_u8(&mut self) -> Result<u8> {
        let bytes = self.read(1)?;
        Ok(bytes[0])
    }

    /// Read a big-endian u16.
    pub fn read_u16(&mut self) -> Result<u16> {
        let bytes = self.read(2)?;
        Ok(u16::from_be_bytes([bytes[0], bytes[1]]))
    }

    /// Read a big-endian u24, returned as the low three bytes of a u32.
    pub fn read_u24(&mut self) -> Result<u32> {
        let bytes = self.read(3)?;
        Ok((u32::from(bytes[0]) << 16) | (u32::from(bytes[1]) << 8) | u32::from(bytes[2]))
    }

    /// Read a big-endian u32.
    pub fn read_u32(&mut self) -> Result<u32> {
        let bytes = self.read(4)?;
        Ok(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }

    /// Read a u8-length-prefixed vector and return a sub-decoder
    /// over the body.
    pub fn read_vec_u8(&mut self) -> Result<Decoder<'a>> {
        let len = self.read_u8()? as usize;
        let body = self.read(len)?;
        Ok(Decoder::new(body))
    }

    /// Read a u16-length-prefixed vector and return a sub-decoder.
    pub fn read_vec_u16(&mut self) -> Result<Decoder<'a>> {
        let len = self.read_u16()? as usize;
        let body = self.read(len)?;
        Ok(Decoder::new(body))
    }

    /// Read a u24-length-prefixed vector and return a sub-decoder.
    pub fn read_vec_u24(&mut self) -> Result<Decoder<'a>> {
        let len = self.read_u24()? as usize;
        let body = self.read(len)?;
        Ok(Decoder::new(body))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encoder_round_trips_basic_primitives() {
        let mut enc = Encoder::new();
        enc.put_u8(0x01);
        enc.put_u16(0x0203);
        enc.put_u24(0x040506);
        enc.put_u32(0x0708090a);
        enc.put_slice(&[0xAA, 0xBB]);
        assert_eq!(
            enc.as_bytes(),
            &[0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0xAA, 0xBB]
        );
    }

    #[test]
    fn encoder_writes_u8_prefixed_vector() {
        let mut enc = Encoder::new();
        enc.put_vec_u8(|inner| {
            inner.put_u8(0xAA);
            inner.put_u8(0xBB);
            Ok(())
        })
        .unwrap();
        assert_eq!(enc.as_bytes(), &[0x02, 0xAA, 0xBB]);
    }

    #[test]
    fn encoder_rejects_oversize_u8_vector() {
        let mut enc = Encoder::new();
        let result = enc.put_vec_u8(|inner| {
            for _ in 0..256 {
                inner.put_u8(0);
            }
            Ok(())
        });
        let err = result.expect_err("u8 prefix can hold at most 255 bytes");
        match err {
            Error::LengthOverflow {
                prefix_kind,
                prefix_max,
                body_len,
            } => {
                assert_eq!(prefix_kind, "u8");
                assert_eq!(prefix_max, 0xFF);
                assert_eq!(body_len, 256);
            }
            other => panic!("expected LengthOverflow, got {other:?}"),
        }
    }

    #[test]
    fn encoder_writes_u16_prefixed_vector_correctly() {
        let mut enc = Encoder::new();
        enc.put_vec_u16(|inner| {
            for byte in 0..300u16 {
                inner.put_u8((byte & 0xFF) as u8);
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(&enc.as_bytes()[0..2], &[0x01, 0x2C]); // 300 in big-endian
        assert_eq!(enc.as_bytes().len(), 302);
    }

    #[test]
    fn decoder_reads_back_what_encoder_wrote() {
        let mut enc = Encoder::new();
        enc.put_u8(0x10);
        enc.put_u16(0x2030);
        enc.put_u24(0x405060);
        enc.put_u32(0x708090A0);
        enc.put_vec_u16(|body| {
            body.put_slice(&[0xDE, 0xAD, 0xBE, 0xEF]);
            Ok(())
        })
        .unwrap();
        let bytes = enc.finish();

        let mut dec = Decoder::new(&bytes);
        assert_eq!(dec.read_u8().unwrap(), 0x10);
        assert_eq!(dec.read_u16().unwrap(), 0x2030);
        assert_eq!(dec.read_u24().unwrap(), 0x405060);
        assert_eq!(dec.read_u32().unwrap(), 0x708090A0);
        let mut body = dec.read_vec_u16().unwrap();
        assert_eq!(body.read(4).unwrap(), &[0xDE, 0xAD, 0xBE, 0xEF]);
        assert!(body.is_empty());
        assert!(dec.is_empty());
    }

    #[test]
    fn decoder_signals_short_buffer() {
        let mut dec = Decoder::new(&[0x01, 0x02]);
        let err = dec.read(5).expect_err("expected short read to fail");
        match err {
            Error::UnexpectedEof { needed, available } => {
                assert_eq!(needed, 5);
                assert_eq!(available, 2);
            }
            other => panic!("expected UnexpectedEof, got {other:?}"),
        }
    }
}
