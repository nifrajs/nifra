//! RFC 7541 HPACK header block decoder and encoder.

use std::collections::VecDeque;

use super::hpack_table::{huffman_decode, STATIC_TABLE};

const ENTRY_OVERHEAD: usize = 32;
const STATIC_LEN: usize = 61;

/// Stateful HPACK decoder maintaining the RFC 7541 dynamic header table.
pub struct HpackDecoder {
    dynamic: VecDeque<(String, String)>,
    dyn_size: usize,
    max_table_size: usize,
    protocol_max_size: usize,
}

impl HpackDecoder {
    pub fn new(max_table_size: usize) -> Self {
        Self {
            dynamic: VecDeque::new(),
            dyn_size: 0,
            max_table_size,
            protocol_max_size: max_table_size,
        }
    }

    /// Decode an HPACK header block into `(name, value)` pairs.
    pub fn decode(
        &mut self,
        input: &[u8],
        max_headers: usize,
        max_header_bytes: usize,
    ) -> Result<Vec<(String, String)>, &'static str> {
        let mut out = Vec::new();
        let mut pos = 0usize;
        let mut decoded_bytes = 0usize;

        while pos < input.len() {
            let first = input[pos];
            if (first & 0x80) != 0 {
                // Indexed Header Field (6.1)
                let (idx, n) = decode_int(&input[pos..], 7)?;
                pos += n;
                let (k, v) = self.get_indexed(idx)?;
                decoded_bytes = decoded_bytes.saturating_add(k.chars().count() + v.chars().count());
                out.push((k.to_owned(), v.to_owned()));
            } else if (first & 0x40) != 0 {
                // Literal Header Field with Incremental Indexing (6.2.1)
                let (name, val, consumed) = self.decode_literal_field(&input[pos..], 6)?;
                pos += consumed;
                decoded_bytes =
                    decoded_bytes.saturating_add(name.chars().count() + val.chars().count());
                self.insert(name.clone(), val.clone());
                out.push((name, val));
            } else if (first & 0x20) != 0 {
                // Dynamic Table Size Update (6.3)
                let (new_max, n) = decode_int(&input[pos..], 5)?;
                pos += n;
                if new_max > self.protocol_max_size {
                    return Err("hpack table size exceeds limit");
                }
                self.max_table_size = new_max;
                self.evict();
            } else {
                // Literal without indexing (6.2.2) or never indexed (6.2.3)
                let (name, val, consumed) = self.decode_literal_field(&input[pos..], 4)?;
                pos += consumed;
                decoded_bytes =
                    decoded_bytes.saturating_add(name.chars().count() + val.chars().count());
                out.push((name, val));
            }
            if max_headers > 0 && out.len() > max_headers {
                return Err("too many headers");
            }
            if max_header_bytes > 0 && decoded_bytes > max_header_bytes {
                return Err("headers too large");
            }
        }
        Ok(out)
    }

    fn decode_literal_field(
        &self,
        input: &[u8],
        prefix_bits: u8,
    ) -> Result<(String, String, usize), &'static str> {
        let (idx, mut pos) = decode_int(input, prefix_bits)?;
        let name = if idx == 0 {
            let (s, consumed) = decode_string(&input[pos..])?;
            pos += consumed;
            s
        } else {
            self.get_indexed(idx)?.0.to_owned()
        };
        let (val, consumed) = decode_string(&input[pos..])?;
        pos += consumed;
        Ok((name, val, pos))
    }

    fn get_indexed(&self, idx: usize) -> Result<(&str, &str), &'static str> {
        if idx == 0 {
            return Err("hpack index 0");
        }
        if idx <= STATIC_LEN {
            return Ok(STATIC_TABLE[idx]);
        }
        let dyn_idx = idx - STATIC_LEN - 1;
        self.dynamic
            .get(dyn_idx)
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .ok_or("hpack index out of range")
    }

    fn insert(&mut self, name: String, val: String) {
        let entry_size = name.chars().count() + val.chars().count() + ENTRY_OVERHEAD;
        if entry_size > self.max_table_size {
            self.dynamic.clear();
            self.dyn_size = 0;
            return;
        }
        self.dynamic.push_front((name, val));
        self.dyn_size += entry_size;
        self.evict();
    }

    fn evict(&mut self) {
        while self.dyn_size > self.max_table_size {
            if let Some((k, v)) = self.dynamic.pop_back() {
                self.dyn_size -= k.chars().count() + v.chars().count() + ENTRY_OVERHEAD;
            } else {
                self.dyn_size = 0;
                break;
            }
        }
    }
}

/// Encode response `:status` and lowercase headers into an HPACK header block.
pub fn encode_response_headers(status: u16, headers: &[(&str, &str)], out: &mut Vec<u8>) {
    match status {
        200 => out.push(0x80 | 8),
        204 => out.push(0x80 | 9),
        206 => out.push(0x80 | 10),
        304 => out.push(0x80 | 11),
        400 => out.push(0x80 | 12),
        404 => out.push(0x80 | 13),
        500 => out.push(0x80 | 14),
        _ => {
            // Literal without indexing, static index 8 (`:status`)
            out.push(0x08);
            let mut buf = itoa::Buffer::new();
            encode_raw_string(buf.format(status).as_bytes(), out);
        }
    }

    encode_header_fields(headers, out);
}

/// Encode HTTP/2 trailer fields (no `:status` pseudo-header) into an HPACK header block.
pub fn encode_trailers(trailers: &[(&str, &str)], out: &mut Vec<u8>) {
    encode_header_fields(trailers, out);
}

fn encode_header_fields(headers: &[(&str, &str)], out: &mut Vec<u8>) {
    for &(name, val) in headers {
        // RFC 9113 §8.2.2: skip connection-specific HTTP/1.1 headers.
        if is_h2_forbidden_header(name) {
            continue;
        }
        if let Some(static_idx) = static_name_index(name) {
            encode_int(0x00, 4, static_idx, out);
        } else {
            out.push(0x00);
            encode_lowercase_string(name.as_bytes(), out);
        }
        if val.is_ascii() {
            encode_raw_string(val.as_bytes(), out);
        } else {
            let octets: Vec<u8> = val.chars().map(|c| c as u8).collect();
            encode_raw_string(&octets, out);
        }
    }
}

fn is_h2_forbidden_header(name: &str) -> bool {
    name.eq_ignore_ascii_case("connection")
        || name.eq_ignore_ascii_case("keep-alive")
        || name.eq_ignore_ascii_case("proxy-connection")
        || name.eq_ignore_ascii_case("transfer-encoding")
        || name.eq_ignore_ascii_case("upgrade")
}

fn static_name_index(name: &str) -> Option<usize> {
    if name.eq_ignore_ascii_case("content-type") {
        return Some(31);
    }
    if name.eq_ignore_ascii_case("content-length") {
        return Some(28);
    }
    if name.eq_ignore_ascii_case("date") {
        return Some(33);
    }
    if name.eq_ignore_ascii_case("cache-control") {
        return Some(24);
    }
    if name.eq_ignore_ascii_case("content-encoding") {
        return Some(26);
    }
    if name.eq_ignore_ascii_case("set-cookie") {
        return Some(55);
    }
    if name.eq_ignore_ascii_case("vary") {
        return Some(59);
    }
    None
}

fn decode_int(input: &[u8], prefix_bits: u8) -> Result<(usize, usize), &'static str> {
    if input.is_empty() {
        return Err("truncated hpack int");
    }
    let max_prefix = (1usize << prefix_bits) - 1;
    let val = (input[0] as usize) & max_prefix;
    if val < max_prefix {
        return Ok((val, 1));
    }
    let mut acc = val;
    let mut shift = 0u32;
    for (i, &b) in input[1..].iter().enumerate() {
        if shift >= 28 {
            return Err("hpack int overflow");
        }
        acc += ((b & 0x7F) as usize) << shift;
        shift += 7;
        if (b & 0x80) == 0 {
            return Ok((acc, i + 2));
        }
    }
    Err("truncated hpack varint")
}

fn decode_string(input: &[u8]) -> Result<(String, usize), &'static str> {
    if input.is_empty() {
        return Err("truncated hpack string");
    }
    let huffman = (input[0] & 0x80) != 0;
    let (len, n) = decode_int(input, 7)?;
    let end = n.checked_add(len).ok_or("hpack string len overflow")?;
    if end > input.len() {
        return Err("truncated hpack string payload");
    }
    let raw = &input[n..end];
    if huffman {
        let mut decoded = Vec::with_capacity(raw.len() * 2);
        huffman_decode(raw, &mut decoded)?;
        Ok((decoded.into_iter().map(char::from).collect(), end))
    } else {
        Ok((raw.iter().map(|&b| char::from(b)).collect(), end))
    }
}

fn encode_int(prefix_mask: u8, prefix_bits: u8, value: usize, out: &mut Vec<u8>) {
    let max_prefix = (1usize << prefix_bits) - 1;
    if value < max_prefix {
        out.push(prefix_mask | (value as u8));
        return;
    }
    out.push(prefix_mask | (max_prefix as u8));
    let mut rem = value - max_prefix;
    while rem >= 128 {
        out.push(((rem & 0x7F) as u8) | 0x80);
        rem >>= 7;
    }
    out.push(rem as u8);
}

fn encode_raw_string(bytes: &[u8], out: &mut Vec<u8>) {
    encode_int(0x00, 7, bytes.len(), out);
    out.extend_from_slice(bytes);
}

fn encode_lowercase_string(bytes: &[u8], out: &mut Vec<u8>) {
    encode_int(0x00, 7, bytes.len(), out);
    for &b in bytes {
        out.push(b.to_ascii_lowercase());
    }
}
