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
        let mut out = Vec::with_capacity(16);
        self.decode_into(input, max_headers, max_header_bytes, &mut out)?;
        Ok(out)
    }

    /// Decode an HPACK header block into a caller-provided reusable buffer.
    pub fn decode_into(
        &mut self,
        input: &[u8],
        max_headers: usize,
        max_header_bytes: usize,
        out: &mut Vec<(String, String)>,
    ) -> Result<(), &'static str> {
        out.clear();
        let mut pos = 0usize;
        let mut decoded_bytes = 0usize;

        while pos < input.len() {
            let first = input[pos];
            if (first & 0x80) != 0 {
                // Indexed Header Field (6.1)
                let (idx, n) = decode_int(&input[pos..], 7)?;
                pos += n;
                let (k, v) = self.get_indexed(idx)?;
                decoded_bytes = decoded_bytes.saturating_add(latin1_len(k) + latin1_len(v));
                out.push((k.to_owned(), v.to_owned()));
            } else if (first & 0x40) != 0 {
                // Literal Header Field with Incremental Indexing (6.2.1)
                let (name, val, consumed) = self.decode_literal_field(&input[pos..], 6)?;
                pos += consumed;
                decoded_bytes = decoded_bytes.saturating_add(latin1_len(&name) + latin1_len(&val));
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
                decoded_bytes = decoded_bytes.saturating_add(latin1_len(&name) + latin1_len(&val));
                out.push((name, val));
            }
            if max_headers > 0 && out.len() > max_headers {
                return Err("too many headers");
            }
            if max_header_bytes > 0 && decoded_bytes > max_header_bytes {
                return Err("headers too large");
            }
        }
        Ok(())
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
        let entry_size = latin1_len(&name) + latin1_len(&val) + ENTRY_OVERHEAD;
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
                self.dyn_size -= latin1_len(&k) + latin1_len(&v) + ENTRY_OVERHEAD;
            } else {
                self.dyn_size = 0;
                break;
            }
        }
    }
}

#[inline]
fn latin1_len(s: &str) -> usize {
    if s.is_ascii() {
        s.len()
    } else {
        s.chars().count()
    }
}

type DynEntry = (Box<[u8]>, Box<[u8]>);

/// Stateful RFC 7541 HPACK response encoder with bounded dynamic table.
/// Steady-state repeated headers hit the dynamic table with zero heap allocations.
pub struct HpackEncoder {
    dynamic: VecDeque<DynEntry>,
    dyn_size: usize,
    max_size: usize,
    local_cap: usize,
    pending_size_update: Option<usize>,
    min_size_update: Option<usize>,
}

impl HpackEncoder {
    pub fn new(local_cap: usize) -> Self {
        let initial = local_cap.min(4096);
        Self {
            dynamic: VecDeque::new(),
            dyn_size: 0,
            max_size: initial,
            local_cap,
            pending_size_update: None,
            min_size_update: None,
        }
    }

    /// Apply a peer `SETTINGS_HEADER_TABLE_SIZE` update and queue RFC 7541 §6.3 size update(s).
    pub fn set_peer_max_size(&mut self, peer_max: usize) {
        let target = peer_max.min(self.local_cap);
        if let Some(prev) = self.pending_size_update {
            let cur_min = self.min_size_update.unwrap_or(prev);
            self.min_size_update = Some(cur_min.min(target));
        }
        self.max_size = target;
        self.evict();
        self.pending_size_update = Some(target);
    }

    #[inline]
    fn emit_pending_size_updates(&mut self, out: &mut Vec<u8>) {
        if let Some(final_sz) = self.pending_size_update.take() {
            if let Some(min_sz) = self.min_size_update.take() {
                if min_sz < final_sz {
                    encode_int(0x20, 5, min_sz, out);
                }
            }
            encode_int(0x20, 5, final_sz, out);
        }
    }

    #[inline]
    fn find_dynamic(&self, name: &[u8], val: &[u8]) -> (Option<usize>, Option<usize>) {
        let mut name_match = None;
        for (pos, (k, v)) in self.dynamic.iter().enumerate() {
            if k.eq_ignore_ascii_case(name) {
                let idx = STATIC_LEN + 1 + pos;
                if v.as_ref() == val {
                    return (Some(idx), Some(idx));
                }
                if name_match.is_none() {
                    name_match = Some(idx);
                }
            }
        }
        (None, name_match)
    }

    #[inline]
    fn is_indexable(name: &str, val_len: usize) -> bool {
        if val_len > 128 {
            return false;
        }
        !(name.eq_ignore_ascii_case("date")
            || name.eq_ignore_ascii_case("content-length")
            || name.eq_ignore_ascii_case("set-cookie")
            || name.eq_ignore_ascii_case("cookie")
            || name.eq_ignore_ascii_case("authorization")
            || name.eq_ignore_ascii_case("etag")
            || name.eq_ignore_ascii_case("x-request-id")
            || name.eq_ignore_ascii_case("age")
            || name.eq_ignore_ascii_case("expires")
            || name.eq_ignore_ascii_case("last-modified"))
    }

    fn insert(&mut self, name: &str, val_bytes: &[u8]) {
        let entry_size = name.len() + val_bytes.len() + ENTRY_OVERHEAD;
        if entry_size > self.max_size {
            self.dynamic.clear();
            self.dyn_size = 0;
            return;
        }
        let lower_name: Box<[u8]> = name.bytes().map(|b| b.to_ascii_lowercase()).collect();
        let val_box: Box<[u8]> = val_bytes.into();
        self.dynamic.push_front((lower_name, val_box));
        self.dyn_size += entry_size;
        self.evict();
    }

    fn evict(&mut self) {
        while self.dyn_size > self.max_size {
            if let Some((k, v)) = self.dynamic.pop_back() {
                self.dyn_size -= k.len() + v.len() + ENTRY_OVERHEAD;
            } else {
                self.dyn_size = 0;
                break;
            }
        }
    }

    #[inline]
    fn encode_field_bytes(&mut self, name: &str, val_bytes: &[u8], out: &mut Vec<u8>) {
        if is_h2_forbidden_header(name) {
            return;
        }
        let (exact_idx, dyn_name_idx) = if self.dynamic.is_empty() {
            (None, None)
        } else {
            self.find_dynamic(name.as_bytes(), val_bytes)
        };
        if let Some(idx) = exact_idx {
            encode_int(0x80, 7, idx, out);
            return;
        }
        let name_idx = static_name_index(name).or(dyn_name_idx);
        let entry_size = name.len() + val_bytes.len() + ENTRY_OVERHEAD;
        if self.max_size > 0
            && entry_size <= self.max_size
            && Self::is_indexable(name, val_bytes.len())
        {
            if let Some(idx) = name_idx {
                encode_int(0x40, 6, idx, out);
            } else {
                out.push(0x40);
                encode_lowercase_string(name.as_bytes(), out);
            }
            encode_raw_string(val_bytes, out);
            self.insert(name, val_bytes);
        } else {
            if let Some(idx) = name_idx {
                encode_int(0x00, 4, idx, out);
            } else {
                out.push(0x00);
                encode_lowercase_string(name.as_bytes(), out);
            }
            encode_raw_string(val_bytes, out);
        }
    }

    fn encode_pairs(&mut self, pairs: &[(&str, &str)], out: &mut Vec<u8>) {
        for &(name, val) in pairs {
            if val.is_ascii() {
                self.encode_field_bytes(name, val.as_bytes(), out);
            } else {
                let octets: Vec<u8> = val.chars().map(|c| c as u8).collect();
                self.encode_field_bytes(name, &octets, out);
            }
        }
    }

    /// Encode response `:status` and raw HTTP/1.1 header block using the dynamic table.
    pub fn encode_response_header_block(
        &mut self,
        status: u16,
        block: &[u8],
        date_text: &[u8],
        body_len: usize,
        out: &mut Vec<u8>,
    ) {
        self.emit_pending_size_updates(out);
        encode_block_with(status, block, date_text, body_len, out, |k, v, dst| {
            self.encode_field_bytes(k, v, dst);
        });
    }

    /// Encode response `:status` and header slice using the dynamic table.
    pub fn encode_response_headers(
        &mut self,
        status: u16,
        headers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) {
        self.emit_pending_size_updates(out);
        encode_status(status, out);
        self.encode_pairs(headers, out);
    }

    /// Encode trailing headers using the dynamic table.
    pub fn encode_trailers(&mut self, trailers: &[(&str, &str)], out: &mut Vec<u8>) {
        self.emit_pending_size_updates(out);
        self.encode_pairs(trailers, out);
    }
}

fn encode_block_with(
    status: u16,
    block: &[u8],
    date_text: &[u8],
    body_len: usize,
    out: &mut Vec<u8>,
    mut emit_field: impl FnMut(&str, &[u8], &mut Vec<u8>),
) {
    encode_status(status, out);
    let mut has_cl = false;
    for (key, val_bytes) in iter_header_block(block) {
        if key.eq_ignore_ascii_case("content-length") {
            has_cl = true;
        }
        emit_field(key, val_bytes, out);
    }
    if !date_text.is_empty() {
        encode_int(0x00, 4, 33, out);
        encode_raw_string(date_text, out);
    }
    if !matches!(status, 100..=199 | 204 | 304) && !(body_len == 0 && has_cl) {
        encode_int(0x00, 4, 28, out);
        let mut buf = itoa::Buffer::new();
        encode_raw_string(buf.format(body_len).as_bytes(), out);
    }
}

fn encode_status(status: u16, out: &mut Vec<u8>) {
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
}

/// Encode response `:status` and lowercase headers into an HPACK header block.
pub fn encode_response_headers(status: u16, headers: &[(&str, &str)], out: &mut Vec<u8>) {
    encode_status(status, out);
    encode_header_fields(headers, out);
}

#[inline]
fn find_crlf(slice: &[u8]) -> Option<usize> {
    let mut off = 0usize;
    while let Some(pos) = memchr::memchr(b'\r', &slice[off..]) {
        let idx = off + pos;
        if slice.get(idx + 1) == Some(&b'\n') {
            return Some(idx);
        }
        off = idx + 1;
    }
    None
}

/// Zero-allocation iterator over `name: value\r\n` entries in an HTTP/1.1 header block,
/// skipping empty/non-UTF-8 names and HTTP/2 connection-specific forbidden headers.
pub fn iter_header_block(block: &[u8]) -> impl Iterator<Item = (&str, &[u8])> {
    let mut pos = 0usize;
    std::iter::from_fn(move || {
        while pos < block.len() {
            let end = find_crlf(&block[pos..]).map_or(block.len(), |r| pos + r);
            let line = &block[pos..end];
            pos = (end + 2).min(block.len());
            let Some(colon) = memchr::memchr(b':', line) else {
                continue;
            };
            let key_bytes = line[..colon].trim_ascii();
            if key_bytes.is_empty() {
                continue;
            }
            let Ok(key) = std::str::from_utf8(key_bytes) else {
                continue;
            };
            if is_h2_forbidden_header(key) {
                continue;
            }
            let val_bytes = line[colon + 1..].trim_ascii();
            return Some((key, val_bytes));
        }
        None
    })
}

/// Encode response `:status`, a raw HTTP/1.1 header block (`name: val\r\n`), optional `date`,
/// and `content-length` directly into an HPACK header block with zero heap allocations.
pub fn encode_response_header_block(
    status: u16,
    block: &[u8],
    date_text: &[u8],
    body_len: usize,
    out: &mut Vec<u8>,
) {
    encode_block_with(
        status,
        block,
        date_text,
        body_len,
        out,
        encode_header_field_bytes,
    );
}

/// Encode HTTP/2 trailer fields (no `:status` pseudo-header) into an HPACK header block.
pub fn encode_trailers(trailers: &[(&str, &str)], out: &mut Vec<u8>) {
    encode_header_fields(trailers, out);
}

#[inline]
fn encode_header_field_bytes(name: &str, val_bytes: &[u8], out: &mut Vec<u8>) {
    if is_h2_forbidden_header(name) {
        return;
    }
    if let Some(static_idx) = static_name_index(name) {
        encode_int(0x00, 4, static_idx, out);
    } else {
        out.push(0x00);
        encode_lowercase_string(name.as_bytes(), out);
    }
    encode_raw_string(val_bytes, out);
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
        let s = if decoded.is_ascii() {
            String::from_utf8(decoded).unwrap_or_default()
        } else {
            decoded.into_iter().map(char::from).collect()
        };
        Ok((s, end))
    } else if raw.is_ascii() {
        Ok((std::str::from_utf8(raw).unwrap_or_default().to_owned(), end))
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
