//! HPACK header compression (RFC 7541).
//!
//! HPACK has three moving parts:
//!
//!   * Integer encoding with N-bit prefix (§5.1).
//!   * String literal encoding with optional Huffman compression
//!     (§5.2 + Appendix B).
//!   * The static + dynamic table holding (name, value) pairs
//!     (§2.3, §6).
//!
//! Header fields are represented as one of:
//!
//!   * `1xxxxxxx` — Indexed Header Field (§6.1).
//!   * `01xxxxxx` — Literal with Incremental Indexing (§6.2.1).
//!   * `001xxxxx` — Dynamic Table Size Update (§6.3).
//!   * `0000xxxx` — Literal without Indexing (§6.2.2).
//!   * `0001xxxx` — Literal Never Indexed (§6.2.3).
//!
//! The encoder we ship targets the Chrome-shaped output:
//!
//!   * pseudo-headers in the order `:method`, `:authority`,
//!     `:scheme`, `:path`,
//!   * Huffman-encode every value (Chrome unconditionally emits
//!     Huffman-compressed strings),
//!   * use static-table indices when available, otherwise emit
//!     "Literal with Incremental Indexing" so the dynamic table
//!     warms up.

mod huffman;
mod static_table;

use crate::error::{Error, Result};

pub use huffman::{decode_huffman, encode_huffman};
pub use static_table::{static_index_lookup, static_pair, STATIC_TABLE};

/// Owned HPACK header name and value bytes.
pub type HeaderField = (Vec<u8>, Vec<u8>);

/// One decoded header field and the number of input bytes consumed.
pub type DecodedHeaderField = (HeaderField, usize);

/// Encode an integer with `prefix_bits` of prefix bits (RFC 7541 §5.1).
/// The high bits of `prefix_byte` are the caller-controlled marker.
pub fn encode_integer(value: u64, prefix_bits: u8, prefix_byte: u8, out: &mut Vec<u8>) {
    debug_assert!(prefix_bits <= 8);
    let max = (1u64 << prefix_bits) - 1;
    if value < max {
        out.push(prefix_byte | (value as u8));
        return;
    }
    out.push(prefix_byte | (max as u8));
    let mut remaining = value - max;
    while remaining >= 128 {
        out.push((remaining as u8) | 0x80);
        remaining >>= 7;
    }
    out.push(remaining as u8);
}

/// Decode an integer with `prefix_bits` of prefix bits. Returns
/// `(value, bytes_consumed)`.
pub fn decode_integer(prefix_bits: u8, input: &[u8]) -> Result<(u64, usize)> {
    if input.is_empty() {
        return Err(Error::Short {
            needed: 1,
            available: 0,
        });
    }
    let prefix_max = (1u64 << prefix_bits) - 1;
    let masked = (input[0] as u64) & prefix_max;
    if masked < prefix_max {
        return Ok((masked, 1));
    }
    let mut value = prefix_max;
    let mut shift = 0u32;
    let mut i = 1;
    loop {
        if i >= input.len() {
            return Err(Error::Short {
                needed: 1,
                available: 0,
            });
        }
        let byte = input[i];
        i += 1;
        value = value
            .checked_add(((byte as u64) & 0x7F) << shift)
            .ok_or_else(|| Error::protocol("HPACK", "integer overflow"))?;
        if byte & 0x80 == 0 {
            return Ok((value, i));
        }
        shift += 7;
        if shift > 64 {
            return Err(Error::protocol("HPACK", "integer encoding too long"));
        }
    }
}

/// Encode a string literal: 1-bit Huffman flag + length + data.
/// We always emit Huffman-encoded form because that's what Chrome does.
pub fn encode_string_literal(s: &[u8], out: &mut Vec<u8>) {
    let huff = encode_huffman(s);
    if huff.len() < s.len() {
        encode_integer(huff.len() as u64, 7, 0x80, out);
        out.extend_from_slice(&huff);
    } else {
        encode_integer(s.len() as u64, 7, 0x00, out);
        out.extend_from_slice(s);
    }
}

/// Decode a string literal at the front of `input`. Returns
/// `(bytes, bytes_consumed)`.
pub fn decode_string_literal(input: &[u8]) -> Result<(Vec<u8>, usize)> {
    if input.is_empty() {
        return Err(Error::Short {
            needed: 1,
            available: 0,
        });
    }
    let huffman = input[0] & 0x80 != 0;
    let (length, length_bytes) = decode_integer(7, input)?;
    let length = length as usize;
    let start = length_bytes;
    let end = start + length;
    if input.len() < end {
        return Err(Error::Short {
            needed: end - input.len(),
            available: 0,
        });
    }
    let raw = &input[start..end];
    let value = if huffman {
        decode_huffman(raw)?
    } else {
        raw.to_vec()
    };
    Ok((value, end))
}

/// One entry in the dynamic table. Ownership is `Vec<u8>` because
/// HTTP header values are arbitrary bytes (RFC 9113 §8.2.1).
#[derive(Debug, Clone)]
struct DynEntry {
    name: Vec<u8>,
    value: Vec<u8>,
}

impl DynEntry {
    fn size(&self) -> usize {
        self.name.len() + self.value.len() + 32
    }
}

/// Bounded FIFO dynamic table for HPACK decoding.
#[derive(Debug)]
pub struct DynamicTable {
    entries: Vec<DynEntry>,
    size: usize,
    max_size: usize,
}

impl DynamicTable {
    /// Build with the given maximum size in bytes.
    pub fn new(max_size: usize) -> Self {
        Self {
            entries: Vec::new(),
            size: 0,
            max_size,
        }
    }

    /// Update the maximum size, evicting from the back if needed.
    pub fn set_max_size(&mut self, new_max: usize) {
        self.max_size = new_max;
        while self.size > self.max_size {
            self.evict_oldest();
        }
    }

    /// Insert `(name, value)` at index 0 (the front), evicting from
    /// the back until the table fits.
    pub fn insert(&mut self, name: Vec<u8>, value: Vec<u8>) {
        let entry = DynEntry { name, value };
        let entry_size = entry.size();
        if entry_size > self.max_size {
            // Per RFC 7541 §4.4: an attempt to add an entry larger
            // than the maximum size causes the table to be emptied.
            self.entries.clear();
            self.size = 0;
            return;
        }
        self.entries.insert(0, entry);
        self.size += entry_size;
        while self.size > self.max_size {
            self.evict_oldest();
        }
    }

    fn evict_oldest(&mut self) {
        if let Some(entry) = self.entries.pop() {
            self.size -= entry.size();
        }
    }

    /// Look up index `idx` in the unified static-then-dynamic
    /// indexing space. `1..=61` hits the static table; `>=62` hits
    /// the dynamic table at offset `idx - 62`.
    pub fn get_indexed(&self, idx: u64) -> Option<(&[u8], &[u8])> {
        if idx == 0 {
            return None;
        }
        if idx <= STATIC_TABLE.len() as u64 {
            let pair = STATIC_TABLE[idx as usize - 1];
            return Some((pair.0, pair.1));
        }
        let dyn_idx = (idx - STATIC_TABLE.len() as u64 - 1) as usize;
        let entry = self.entries.get(dyn_idx)?;
        Some((&entry.name, &entry.value))
    }
}

/// Header field representation chosen by the encoder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldKind {
    /// Indexed (index references existing static or dynamic entry).
    Indexed,
    /// Literal with Incremental Indexing — adds to dynamic table.
    LiteralIncrementalIndexed,
    /// Literal without Indexing — does not modify dynamic table.
    LiteralNotIndexed,
    /// Literal Never Indexed — does not modify dynamic table and
    /// the proxy must preserve this representation.
    LiteralNeverIndexed,
}

/// Encode a header list (name, value pairs) into an HPACK block.
/// The encoder always emits Huffman-encoded literals and uses the
/// static table whenever a name (or full pair) is already there.
pub fn encode_header_list(headers: &[(Vec<u8>, Vec<u8>)], out: &mut Vec<u8>) {
    for (name, value) in headers {
        let pair_index = static_pair(name, value);
        if let Some(idx) = pair_index {
            encode_integer(idx as u64, 7, 0x80, out);
            continue;
        }
        let name_index = static_index_lookup(name);
        if let Some(idx) = name_index {
            encode_integer(idx as u64, 6, 0x40, out);
        } else {
            out.push(0x40);
            encode_string_literal(name, out);
        }
        encode_string_literal(value, out);
    }
}

/// Decode one header field at the front of `input`, returning the
/// (name, value) pair plus how many bytes were consumed.
pub fn decode_header_field(input: &[u8], table: &mut DynamicTable) -> Result<DecodedHeaderField> {
    if input.is_empty() {
        return Err(Error::Short {
            needed: 1,
            available: 0,
        });
    }
    let first = input[0];
    if first & 0x80 != 0 {
        // Indexed.
        let (idx, n) = decode_integer(7, input)?;
        let (name, value) = table
            .get_indexed(idx)
            .ok_or_else(|| Error::protocol("HPACK", format!("indexed entry {idx} missing")))?;
        Ok(((name.to_vec(), value.to_vec()), n))
    } else if first & 0x40 != 0 {
        // Literal with Incremental Indexing.
        let (name, value, consumed) = decode_indexed_or_literal(input, 6, table)?;
        table.insert(name.clone(), value.clone());
        Ok(((name, value), consumed))
    } else if first & 0x20 != 0 {
        // Dynamic table size update.
        let (new_size, n) = decode_integer(5, input)?;
        table.set_max_size(new_size as usize);
        // Size updates produce no header pair; surface as empty
        // header. Higher-level decoder must skip these.
        Ok(((Vec::new(), Vec::new()), n))
    } else {
        // Literal without indexing or Literal Never Indexed.
        let (name, value, consumed) = decode_indexed_or_literal(input, 4, table)?;
        Ok(((name, value), consumed))
    }
}

fn decode_indexed_or_literal(
    input: &[u8],
    prefix_bits: u8,
    table: &mut DynamicTable,
) -> Result<(Vec<u8>, Vec<u8>, usize)> {
    let (idx, n) = decode_integer(prefix_bits, input)?;
    let mut consumed = n;
    let name = if idx == 0 {
        let (name_bytes, name_consumed) = decode_string_literal(&input[consumed..])?;
        consumed += name_consumed;
        name_bytes
    } else {
        let (name, _) = table
            .get_indexed(idx)
            .ok_or_else(|| Error::protocol("HPACK", format!("name index {idx} missing")))?;
        name.to_vec()
    };
    let (value, value_consumed) = decode_string_literal(&input[consumed..])?;
    consumed += value_consumed;
    Ok((name, value, consumed))
}

/// Decode an entire header block into a vector of (name, value)
/// pairs. Empty pairs (produced by dynamic table size updates) are
/// filtered out.
pub fn decode_header_block(
    input: &[u8],
    table: &mut DynamicTable,
) -> Result<Vec<(Vec<u8>, Vec<u8>)>> {
    let mut out = Vec::new();
    let mut cursor = 0;
    while cursor < input.len() {
        let (pair, consumed) = decode_header_field(&input[cursor..], table)?;
        cursor += consumed;
        if pair.0.is_empty() && pair.1.is_empty() {
            continue;
        }
        out.push(pair);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integer_encode_short_form() {
        let mut out = Vec::new();
        encode_integer(10, 5, 0b1010_0000, &mut out);
        assert_eq!(out, [0b1010_1010]);
    }

    #[test]
    fn integer_encode_long_form_rfc_7541_example_1_1() {
        // RFC 7541 §C.1.2: encoding 1337 in a 5-bit prefix.
        let mut out = Vec::new();
        encode_integer(1337, 5, 0, &mut out);
        // prefix_max = 31, value-max = 1337 - 31 = 1306, encoded as
        // 0x9A, 0x0A.
        assert_eq!(out, [0b0001_1111, 0x9A, 0x0A]);
    }

    #[test]
    fn integer_decode_round_trips() {
        for v in [0u64, 1, 30, 31, 32, 127, 128, 1337, 1_000_000] {
            for prefix in [4u8, 5, 7] {
                let mut out = Vec::new();
                encode_integer(v, prefix, 0, &mut out);
                let (decoded, _) = decode_integer(prefix, &out).unwrap();
                assert_eq!(decoded, v, "prefix={prefix}, value={v}");
            }
        }
    }

    #[test]
    fn string_literal_round_trips_huffman_and_raw() {
        for input in [b"www.example.com".as_slice(), b"foo", b""] {
            let mut out = Vec::new();
            encode_string_literal(input, &mut out);
            let (decoded, consumed) = decode_string_literal(&out).unwrap();
            assert_eq!(decoded, input);
            assert_eq!(consumed, out.len());
        }
    }

    #[test]
    fn dynamic_table_evicts_when_full() {
        let mut table = DynamicTable::new(80); // ~1 entry
        table.insert(b"x-a".to_vec(), b"value-a".to_vec());
        table.insert(b"x-b".to_vec(), b"value-b".to_vec());
        // First inserted should be evicted; only newest survives.
        let pair = table.get_indexed((STATIC_TABLE.len() + 1) as u64).unwrap();
        assert_eq!(pair.0, b"x-b");
    }

    #[test]
    fn header_list_round_trips_via_static_table() {
        let headers = vec![
            (b":method".to_vec(), b"GET".to_vec()),
            (b":authority".to_vec(), b"example.com".to_vec()),
            (b":scheme".to_vec(), b"https".to_vec()),
            (b":path".to_vec(), b"/".to_vec()),
            (b"user-agent".to_vec(), b"SteerBrowser".to_vec()),
        ];
        let mut block = Vec::new();
        encode_header_list(&headers, &mut block);
        let mut table = DynamicTable::new(4096);
        let decoded = decode_header_block(&block, &mut table).unwrap();
        assert_eq!(decoded, headers);
    }

    #[test]
    fn rfc_7541_request_without_huffman_decodes() {
        // RFC 7541 §C.2.1: example.com, GET / HTTP/1.1.
        // Encoded:
        //   :method GET = static(2) = 0x82
        //   :scheme http = static(6) = 0x86
        //   :path / = static(4) = 0x84
        //   :authority www.example.com = literal-with-indexing-name-static(1)
        //     0x41 0x0c "www.example.com"
        let bytes = [
            0x82, 0x86, 0x84, 0x41, 0x0F, b'w', b'w', b'w', b'.', b'e', b'x', b'a', b'm', b'p',
            b'l', b'e', b'.', b'c', b'o', b'm',
        ];
        let mut table = DynamicTable::new(4096);
        let decoded = decode_header_block(&bytes, &mut table).unwrap();
        assert_eq!(
            decoded,
            vec![
                (b":method".to_vec(), b"GET".to_vec()),
                (b":scheme".to_vec(), b"http".to_vec()),
                (b":path".to_vec(), b"/".to_vec()),
                (b":authority".to_vec(), b"www.example.com".to_vec()),
            ]
        );
    }
}
