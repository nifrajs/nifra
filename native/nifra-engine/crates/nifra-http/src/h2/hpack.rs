//! RFC 7541 HPACK header encoding, decoding, and Huffman codec.

use std::borrow::Cow;
use std::collections::VecDeque;

use super::frame::HPACK_TABLE_LIMIT;
use super::HeaderStr;

#[cfg(test)]
pub(super) fn encode_header_pair(name_lower: &str, value: &[u8], out: &mut Vec<u8>) {
    let static_idx = match name_lower {
        "cache-control" => Some(24u8),
        "content-length" => Some(28u8),
        "content-type" => Some(31u8),
        "date" => Some(33u8),
        "etag" => Some(34u8),
        "location" => Some(46u8),
        "server" => Some(54u8),
        "set-cookie" => Some(55u8),
        "vary" => Some(59u8),
        _ => None,
    };
    if let Some(idx) = static_idx {
        // Literal header field without indexing (0000xxxx, 4-bit prefix)
        encode_hpack_int(idx as usize, 4, 0x00, out);
    } else {
        out.push(0x00);
        encode_hpack_str(name_lower.as_bytes(), out);
    }
    encode_hpack_str(value, out);
}

pub(crate) fn encode_hpack_int(
    mut value: usize,
    prefix_bits: u8,
    first_mask: u8,
    out: &mut Vec<u8>,
) {
    let max_prefix = (1usize << prefix_bits) - 1;
    if value < max_prefix {
        out.push(first_mask | (value as u8));
        return;
    }
    out.push(first_mask | (max_prefix as u8));
    value -= max_prefix;
    while value >= 128 {
        out.push(((value & 0x7F) as u8) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

#[cfg(test)]
pub(super) fn encode_hpack_str(bytes: &[u8], out: &mut Vec<u8>) {
    encode_hpack_int(bytes.len(), 7, 0x00, out);
    out.extend_from_slice(bytes);
}

/// One decoded header: `(name, value)`.
pub(super) type Field = (HeaderStr, HeaderStr);

pub(super) fn header_str(bytes: &[u8]) -> HeaderStr {
    match std::str::from_utf8(bytes) {
        Ok(text) if text.is_ascii() => text.into(),
        _ => crate::latin1(bytes).into(),
    }
}

/// How many bytes `text` took on the wire, which is what HPACK sizes count.
pub(super) fn wire_len(text: &str) -> usize {
    text.chars().count()
}

/// The UTF-8 reading of the bytes `text` holds as latin-1.
pub(super) fn utf8_of(text: &str) -> Option<String> {
    if text.is_ascii() {
        return Some(text.to_owned());
    }
    String::from_utf8(text.chars().map(|c| c as u8).collect()).ok()
}

pub(super) fn owned_fields(fields: &[Field]) -> Vec<(String, String)> {
    fields
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect()
}

thread_local! {
    static STATIC_FIELDS: Vec<Field> = STATIC_TABLE
        .iter()
        .map(|&(name, value)| (name.into(), value.into()))
        .collect();
}

pub(super) struct HpackDecoder {
    // Latin-1 holds any bytes: a header value is only required to be bytes, and the table must stay
    // in step with the peer's whatever they hold.
    pub(super) dynamic: VecDeque<Field>,
    dynamic_size: usize,
    pub(super) max_dynamic_size: usize,
    max_header_list_size: usize,
    /// Largest table size the peer's encoder may announce.
    pub(super) table_limit: usize,
}

impl HpackDecoder {
    pub(super) fn new(max_dynamic_size: usize, max_header_list_size: usize) -> Self {
        Self {
            dynamic: VecDeque::new(),
            dynamic_size: 0,
            max_dynamic_size,
            max_header_list_size,
            table_limit: HPACK_TABLE_LIMIT,
        }
    }

    pub(super) fn with_table_limit(mut self, limit: usize) -> Self {
        self.table_limit = limit;
        self
    }

    /// Lower both the table and what the peer may resize it to (RFC 7541 section 4.2).
    pub(super) fn limit_table(&mut self, limit: usize) {
        self.table_limit = limit;
        if self.max_dynamic_size > limit {
            self.set_max_table_size(limit);
        }
    }

    fn set_max_table_size(&mut self, max_size: usize) {
        self.max_dynamic_size = max_size;
        self.evict();
    }

    pub(super) fn evict(&mut self) {
        while self.dynamic_size > self.max_dynamic_size {
            if let Some((k, v)) = self.dynamic.pop_back() {
                self.dynamic_size = self
                    .dynamic_size
                    .saturating_sub(wire_len(&k) + wire_len(&v) + 32);
            } else {
                self.dynamic_size = 0;
                break;
            }
        }
    }

    fn insert(&mut self, name: HeaderStr, value: HeaderStr) {
        let entry_size = wire_len(&name) + wire_len(&value) + 32;
        if entry_size > self.max_dynamic_size {
            self.dynamic.clear();
            self.dynamic_size = 0;
            return;
        }
        self.dynamic_size += entry_size;
        self.dynamic.push_front((name, value));
        self.evict();
    }

    fn get(&self, index: usize) -> Result<Field, ()> {
        if index == 0 {
            return Err(());
        }
        if index <= STATIC_TABLE.len() {
            return Ok(STATIC_FIELDS.with(|fields| fields[index - 1].clone()));
        }
        let dyn_idx = index - STATIC_TABLE.len() - 1;
        self.dynamic.get(dyn_idx).cloned().ok_or(())
    }

    #[inline(always)]
    fn decode_literal_field(
        &self,
        buf: &[u8],
        pos: &mut usize,
        prefix_bits: u8,
        total_size: &mut usize,
    ) -> Result<Field, ()> {
        let (idx, used) = decode_hpack_int(&buf[*pos..], prefix_bits)?;
        *pos += used;
        let name = if idx == 0 {
            let (s, u) = decode_hpack_str(&buf[*pos..])?;
            *pos += u;
            header_str(&s)
        } else {
            self.get(idx)?.0
        };
        let (val, u) = decode_hpack_str(&buf[*pos..])?;
        let val = header_str(&val);
        *pos += u;
        *total_size += wire_len(&name) + wire_len(&val) + 32;
        if *total_size > self.max_header_list_size {
            return Err(());
        }
        Ok((name, val))
    }

    pub(super) fn decode(&mut self, buf: &[u8]) -> Result<Vec<Field>, ()> {
        let mut out = Vec::with_capacity(16);
        let mut total_size = 0usize;
        let mut pos = 0usize;

        while pos < buf.len() {
            let b = buf[pos];
            if (b & 0x80) != 0 {
                // Indexed Header Field (RFC 7541 §6.1)
                let (idx, used) = decode_hpack_int(&buf[pos..], 7)?;
                pos += used;
                let (k, v) = self.get(idx)?;
                total_size += wire_len(&k) + wire_len(&v) + 32;
                if total_size > self.max_header_list_size {
                    return Err(());
                }
                out.push((k, v));
            } else if (b & 0x40) != 0 {
                // Literal with Incremental Indexing (RFC 7541 §6.2.1)
                let (name, val) = self.decode_literal_field(buf, &mut pos, 6, &mut total_size)?;
                self.insert(name.clone(), val.clone());
                out.push((name, val));
            } else if (b & 0x20) != 0 {
                // Dynamic Table Size Update (RFC 7541 §6.3), only ahead of the first field (§4.2).
                if !out.is_empty() {
                    return Err(());
                }
                let (new_max, used) = decode_hpack_int(&buf[pos..], 5)?;
                pos += used;
                if new_max > self.table_limit {
                    return Err(());
                }
                self.set_max_table_size(new_max);
            } else {
                // Literal without Indexing / Never Indexed (RFC 7541 §6.2.2 / §6.2.3)
                let field = self.decode_literal_field(buf, &mut pos, 4, &mut total_size)?;
                out.push(field);
            }
        }

        Ok(out)
    }
}

pub(super) fn decode_hpack_int(buf: &[u8], prefix_bits: u8) -> Result<(usize, usize), ()> {
    if buf.is_empty() {
        return Err(());
    }
    let mask = ((1u16 << prefix_bits) - 1) as u8;
    let mut val = (buf[0] & mask) as usize;
    if val < mask as usize {
        return Ok((val, 1));
    }
    let mut m = 0u32;
    let mut pos = 1usize;
    loop {
        if pos >= buf.len() || m > 28 {
            return Err(());
        }
        let b = buf[pos];
        pos += 1;
        val = val.checked_add(((b & 0x7F) as usize) << m).ok_or(())?;
        if (b & 0x80) == 0 {
            return Ok((val, pos));
        }
        m += 7;
    }
}

pub(super) fn decode_hpack_str(buf: &[u8]) -> Result<(Cow<'_, [u8]>, usize), ()> {
    if buf.is_empty() {
        return Err(());
    }
    let huffman = (buf[0] & 0x80) != 0;
    let (len, used) = decode_hpack_int(buf, 7)?;
    let end = used.checked_add(len).ok_or(())?;
    if end > buf.len() {
        return Err(());
    }
    let raw = &buf[used..end];
    let bytes = if huffman {
        Cow::Owned(huffman_decode(raw)?)
    } else {
        Cow::Borrowed(raw)
    };
    Ok((bytes, end))
}

pub(crate) const STATIC_TABLE: [(&str, &str); 61] = [
    (":authority", ""),
    (":method", "GET"),
    (":method", "POST"),
    (":path", "/"),
    (":path", "/index.html"),
    (":scheme", "http"),
    (":scheme", "https"),
    (":status", "200"),
    (":status", "204"),
    (":status", "206"),
    (":status", "304"),
    (":status", "400"),
    (":status", "404"),
    (":status", "500"),
    ("accept-charset", ""),
    ("accept-encoding", "gzip, deflate"),
    ("accept-language", ""),
    ("accept-ranges", ""),
    ("accept", ""),
    ("access-control-allow-origin", ""),
    ("age", ""),
    ("allow", ""),
    ("authorization", ""),
    ("cache-control", ""),
    ("content-disposition", ""),
    ("content-encoding", ""),
    ("content-language", ""),
    ("content-length", ""),
    ("content-location", ""),
    ("content-range", ""),
    ("content-type", ""),
    ("cookie", ""),
    ("date", ""),
    ("etag", ""),
    ("expect", ""),
    ("expires", ""),
    ("from", ""),
    ("host", ""),
    ("if-match", ""),
    ("if-modified-since", ""),
    ("if-none-match", ""),
    ("if-range", ""),
    ("if-unmodified-since", ""),
    ("last-modified", ""),
    ("link", ""),
    ("location", ""),
    ("max-forwards", ""),
    ("proxy-authenticate", ""),
    ("proxy-authorization", ""),
    ("range", ""),
    ("referer", ""),
    ("refresh", ""),
    ("retry-after", ""),
    ("server", ""),
    ("set-cookie", ""),
    ("strict-transport-security", ""),
    ("transfer-encoding", ""),
    ("user-agent", ""),
    ("vary", ""),
    ("via", ""),
    ("www-authenticate", ""),
];

// RFC 7541 Appendix B Huffman codes: `(code, bit_len)` for symbols 0..=255.
pub(crate) const HUFFMAN_TABLE: [(u32, u8); 256] = [
    (0x1ff8, 13),
    (0x7fffd8, 23),
    (0xfffffe2, 28),
    (0xfffffe3, 28),
    (0xfffffe4, 28),
    (0xfffffe5, 28),
    (0xfffffe6, 28),
    (0xfffffe7, 28),
    (0xfffffe8, 28),
    (0xffffea, 24),
    (0x3ffffffc, 30),
    (0xfffffe9, 28),
    (0xfffffea, 28),
    (0x3ffffffd, 30),
    (0xfffffeb, 28),
    (0xfffffec, 28),
    (0xfffffed, 28),
    (0xfffffee, 28),
    (0xfffffef, 28),
    (0xffffff0, 28),
    (0xffffff1, 28),
    (0xffffff2, 28),
    (0x3ffffffe, 30),
    (0xffffff3, 28),
    (0xffffff4, 28),
    (0xffffff5, 28),
    (0xffffff6, 28),
    (0xffffff7, 28),
    (0xffffff8, 28),
    (0xffffff9, 28),
    (0xffffffa, 28),
    (0xffffffb, 28),
    (0x14, 6),
    (0x3f8, 10),
    (0x3f9, 10),
    (0xffa, 12),
    (0x1ff9, 13),
    (0x15, 6),
    (0xf8, 8),
    (0x7fa, 11),
    (0x3fa, 10),
    (0x3fb, 10),
    (0xf9, 8),
    (0x7fb, 11),
    (0xfa, 8),
    (0x16, 6),
    (0x17, 6),
    (0x18, 6),
    (0x0, 5),
    (0x1, 5),
    (0x2, 5),
    (0x19, 6),
    (0x1a, 6),
    (0x1b, 6),
    (0x1c, 6),
    (0x1d, 6),
    (0x1e, 6),
    (0x1f, 6),
    (0x5c, 7),
    (0xfb, 8),
    (0x7ffc, 15),
    (0x20, 6),
    (0xffb, 12),
    (0x3fc, 10),
    (0x1ffa, 13),
    (0x21, 6),
    (0x5d, 7),
    (0x5e, 7),
    (0x5f, 7),
    (0x60, 7),
    (0x61, 7),
    (0x62, 7),
    (0x63, 7),
    (0x64, 7),
    (0x65, 7),
    (0x66, 7),
    (0x67, 7),
    (0x68, 7),
    (0x69, 7),
    (0x6a, 7),
    (0x6b, 7),
    (0x6c, 7),
    (0x6d, 7),
    (0x6e, 7),
    (0x6f, 7),
    (0x70, 7),
    (0x71, 7),
    (0x72, 7),
    (0xfc, 8),
    (0x73, 7),
    (0xfd, 8),
    (0x1ffb, 13),
    (0x7fff0, 19),
    (0x1ffc, 13),
    (0x3ffc, 14),
    (0x22, 6),
    (0x7ffd, 15),
    (0x3, 5),
    (0x23, 6),
    (0x4, 5),
    (0x24, 6),
    (0x5, 5),
    (0x25, 6),
    (0x26, 6),
    (0x27, 6),
    (0x6, 5),
    (0x74, 7),
    (0x75, 7),
    (0x28, 6),
    (0x29, 6),
    (0x2a, 6),
    (0x7, 5),
    (0x2b, 6),
    (0x76, 7),
    (0x2c, 6),
    (0x8, 5),
    (0x9, 5),
    (0x2d, 6),
    (0x77, 7),
    (0x78, 7),
    (0x79, 7),
    (0x7a, 7),
    (0x7b, 7),
    (0x7ffe, 15),
    (0x7fc, 11),
    (0x3ffd, 14),
    (0x1ffd, 13),
    (0xffffffc, 28),
    (0xfffe6, 20),
    (0x3fffd2, 22),
    (0xfffe7, 20),
    (0xfffe8, 20),
    (0x3fffd3, 22),
    (0x3fffd4, 22),
    (0x3fffd5, 22),
    (0x7fffd9, 23),
    (0x3fffd6, 22),
    (0x7fffda, 23),
    (0x7fffdb, 23),
    (0x7fffdc, 23),
    (0x7fffdd, 23),
    (0x7fffde, 23),
    (0xffffeb, 24),
    (0x7fffdf, 23),
    (0xffffec, 24),
    (0xffffed, 24),
    (0x3fffd7, 22),
    (0x7fffe0, 23),
    (0xffffee, 24),
    (0x7fffe1, 23),
    (0x7fffe2, 23),
    (0x7fffe3, 23),
    (0x7fffe4, 23),
    (0x1fffdc, 21),
    (0x3fffd8, 22),
    (0x7fffe5, 23),
    (0x3fffd9, 22),
    (0x7fffe6, 23),
    (0x7fffe7, 23),
    (0xffffef, 24),
    (0x3fffda, 22),
    (0x1fffdd, 21),
    (0xfffe9, 20),
    (0x3fffdb, 22),
    (0x3fffdc, 22),
    (0x7fffe8, 23),
    (0x7fffe9, 23),
    (0x1fffde, 21),
    (0x7fffea, 23),
    (0x3fffdd, 22),
    (0x3fffde, 22),
    (0xfffff0, 24),
    (0x1fffdf, 21),
    (0x3fffdf, 22),
    (0x7fffeb, 23),
    (0x7fffec, 23),
    (0x1fffe0, 21),
    (0x1fffe1, 21),
    (0x3fffe0, 22),
    (0x1fffe2, 21),
    (0x7fffed, 23),
    (0x3fffe1, 22),
    (0x7fffee, 23),
    (0x7fffef, 23),
    (0xfffea, 20),
    (0x3fffe2, 22),
    (0x3fffe3, 22),
    (0x3fffe4, 22),
    (0x7ffff0, 23),
    (0x3fffe5, 22),
    (0x3fffe6, 22),
    (0x7ffff1, 23),
    (0x3ffffe0, 26),
    (0x3ffffe1, 26),
    (0xfffeb, 20),
    (0x7fff1, 19),
    (0x3fffe7, 22),
    (0x7ffff2, 23),
    (0x3fffe8, 22),
    (0x1ffffec, 25),
    (0x3ffffe2, 26),
    (0x3ffffe3, 26),
    (0x3ffffe4, 26),
    (0x7ffffde, 27),
    (0x7ffffdf, 27),
    (0x3ffffe5, 26),
    (0xfffff1, 24),
    (0x1ffffed, 25),
    (0x7fff2, 19),
    (0x1fffe3, 21),
    (0x3ffffe6, 26),
    (0x7ffffe0, 27),
    (0x7ffffe1, 27),
    (0x3ffffe7, 26),
    (0x7ffffe2, 27),
    (0xfffff2, 24),
    (0x1fffe4, 21),
    (0x1fffe5, 21),
    (0x3ffffe8, 26),
    (0x3ffffe9, 26),
    (0xffffffd, 28),
    (0x7ffffe3, 27),
    (0x7ffffe4, 27),
    (0x7ffffe5, 27),
    (0xfffec, 20),
    (0xfffff3, 24),
    (0xfffed, 20),
    (0x1fffe6, 21),
    (0x3fffe9, 22),
    (0x1fffe7, 21),
    (0x1fffe8, 21),
    (0x7ffff3, 23),
    (0x3fffea, 22),
    (0x3fffeb, 22),
    (0x1ffffee, 25),
    (0x1ffffef, 25),
    (0xfffff4, 24),
    (0xfffff5, 24),
    (0x3ffffea, 26),
    (0x7ffff4, 23),
    (0x3ffffeb, 26),
    (0x7ffffe6, 27),
    (0x3ffffec, 26),
    (0x3ffffed, 26),
    (0x7ffffe7, 27),
    (0x7ffffe8, 27),
    (0x7ffffe9, 27),
    (0x7ffffea, 27),
    (0x7ffffeb, 27),
    (0xffffffe, 28),
    (0x7ffffec, 27),
    (0x7ffffed, 27),
    (0x7ffffee, 27),
    (0x7ffffef, 27),
    (0x7fffff0, 27),
    (0x3ffffee, 26),
];

struct HuffNode {
    children: [u16; 2],
    sym: Option<u8>,
}

fn huffman_trie() -> &'static [HuffNode] {
    use std::sync::OnceLock;
    static TRIE: OnceLock<Vec<HuffNode>> = OnceLock::new();
    TRIE.get_or_init(|| {
        let mut nodes = vec![HuffNode {
            children: [0, 0],
            sym: None,
        }];
        for (sym, &(code, len)) in HUFFMAN_TABLE.iter().enumerate() {
            let mut cur = 0usize;
            for bit_idx in (0..len).rev() {
                let bit = ((code >> bit_idx) & 1) as usize;
                let next = nodes[cur].children[bit] as usize;
                if next == 0 {
                    let new_idx = nodes.len() as u16;
                    nodes.push(HuffNode {
                        children: [0, 0],
                        sym: None,
                    });
                    nodes[cur].children[bit] = new_idx;
                    cur = new_idx as usize;
                } else {
                    cur = next;
                }
            }
            nodes[cur].sym = Some(sym as u8);
        }
        nodes
    })
}

pub(super) fn huffman_decode(input: &[u8]) -> Result<Vec<u8>, ()> {
    let trie = huffman_trie();
    let mut out = Vec::with_capacity(input.len() * 2);
    let mut cur = 0usize;
    let mut pending_bits = 0u8;
    let mut all_ones = true;

    for &byte in input {
        for shift in (0..8).rev() {
            let bit = ((byte >> shift) & 1) as usize;
            if bit == 0 {
                all_ones = false;
            }
            pending_bits += 1;
            let next = trie[cur].children[bit] as usize;
            if next == 0 {
                // EOS or invalid prefix.
                return Err(());
            }
            cur = next;
            if let Some(sym) = trie[cur].sym {
                out.push(sym);
                cur = 0;
                pending_bits = 0;
                all_ones = true;
            }
        }
    }

    // RFC 7541 §5.2: trailing padding must be < 8 bits of all 1s.
    if pending_bits >= 8 || (pending_bits > 0 && !all_ones) {
        return Err(());
    }
    Ok(out)
}

