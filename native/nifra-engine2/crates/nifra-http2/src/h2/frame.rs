//! RFC 9113 HTTP/2 binary frame constants, parser, and writers.

pub const CLIENT_PREFACE: &[u8; 24] = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";

pub const FRAME_HEADER_LEN: usize = 9;
pub const DEFAULT_MAX_FRAME_SIZE: usize = 16_384;
pub const MAX_ALLOWED_FRAME_SIZE: usize = 16_777_215;

pub const TYPE_DATA: u8 = 0x0;
pub const TYPE_HEADERS: u8 = 0x1;
pub const TYPE_PRIORITY: u8 = 0x2;
pub const TYPE_RST_STREAM: u8 = 0x3;
pub const TYPE_SETTINGS: u8 = 0x4;
pub const TYPE_PUSH_PROMISE: u8 = 0x5;
pub const TYPE_PING: u8 = 0x6;
pub const TYPE_GOAWAY: u8 = 0x7;
pub const TYPE_WINDOW_UPDATE: u8 = 0x8;
pub const TYPE_CONTINUATION: u8 = 0x9;
pub const TYPE_PRIORITY_UPDATE: u8 = 0x10;

pub const FLAG_END_STREAM: u8 = 0x1;
pub const FLAG_ACK: u8 = 0x1;
pub const FLAG_END_HEADERS: u8 = 0x4;
pub const FLAG_PADDED: u8 = 0x8;
pub const FLAG_PRIORITY: u8 = 0x20;

pub const ERR_NO_ERROR: u32 = 0x0;
pub const ERR_PROTOCOL_ERROR: u32 = 0x1;
pub const ERR_INTERNAL_ERROR: u32 = 0x2;
pub const ERR_FLOW_CONTROL_ERROR: u32 = 0x3;
pub const ERR_STREAM_CLOSED: u32 = 0x5;
pub const ERR_FRAME_SIZE_ERROR: u32 = 0x6;
pub const ERR_REFUSED_STREAM: u32 = 0x7;
pub const ERR_CANCEL: u32 = 0x8;
pub const ERR_COMPRESSION_ERROR: u32 = 0x9;
pub const ERR_ENHANCE_YOUR_CALM: u32 = 0xb;

pub const SETTINGS_HEADER_TABLE_SIZE: u16 = 0x1;
pub const SETTINGS_ENABLE_PUSH: u16 = 0x2;
pub const SETTINGS_MAX_CONCURRENT_STREAMS: u16 = 0x3;
pub const SETTINGS_INITIAL_WINDOW_SIZE: u16 = 0x4;
pub const SETTINGS_MAX_FRAME_SIZE: u16 = 0x5;
pub const SETTINGS_MAX_HEADER_LIST_SIZE: u16 = 0x6;
pub const SETTINGS_ENABLE_CONNECT_PROTOCOL: u16 = 0x8;
pub const SETTINGS_NO_RFC7540_PRIORITIES: u16 = 0x9;

/// RFC 9218 extensible HTTP/2 stream priority parameters (`u=0..=7`, `i`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StreamPriority {
    pub urgency: u8,
    pub incremental: bool,
}

impl Default for StreamPriority {
    fn default() -> Self {
        Self {
            urgency: 3,
            incremental: false,
        }
    }
}

/// Zero-allocation RFC 9218 §4 Structured Fields dictionary parser for `Priority` header and
/// `PRIORITY_UPDATE` frame field values. Unknown or malformed members are ignored.
pub fn parse_priority_field_value(raw: &[u8]) -> StreamPriority {
    let mut prio = StreamPriority::default();
    apply_priority_field_value(&mut prio, raw);
    prio
}

/// Fold one `Priority` field line into `prio`. Repeated field lines are one comma-joined
/// dictionary (RFC 9218 §4, RFC 8941 §4.2), so a later line only overrides the members it names.
pub fn apply_priority_field_value(prio: &mut StreamPriority, raw: &[u8]) {
    let mut rest = raw;
    while !rest.is_empty() {
        let (member, tail) = split_dictionary_member(rest);
        rest = tail;
        let member = member.trim_ascii();
        if member.is_empty() {
            continue;
        }
        // Strip optional SF parameters (`;key=val`).
        let core = match memchr::memchr(b';', member) {
            Some(idx) => member[..idx].trim_ascii(),
            None => member,
        };
        if core == b"i" || core == b"i=?1" {
            prio.incremental = true;
        } else if core == b"i=?0" {
            prio.incremental = false;
        } else if let Some(urgency) = core.strip_prefix(b"u=").and_then(sf_integer) {
            if urgency <= 7 {
                prio.urgency = urgency as u8;
            }
        }
    }
}

/// An RFC 8941 §3.3.1 non-negative integer: 1 to 15 digits, leading zeros allowed.
fn sf_integer(raw: &[u8]) -> Option<u64> {
    if raw.is_empty() || raw.len() > 15 {
        return None;
    }
    raw.iter().try_fold(0u64, |acc, &b| {
        b.is_ascii_digit().then(|| acc * 10 + u64::from(b - b'0'))
    })
}

/// Split off the first dictionary member: a comma inside a quoted string does not end it.
fn split_dictionary_member(raw: &[u8]) -> (&[u8], &[u8]) {
    let (mut quoted, mut escaped) = (false, false);
    for (idx, &b) in raw.iter().enumerate() {
        if quoted {
            match (escaped, b) {
                (true, _) => escaped = false,
                (false, b'\\') => escaped = true,
                (false, b'"') => quoted = false,
                _ => {}
            }
        } else if b == b'"' {
            quoted = true;
        } else if b == b',' {
            return (&raw[..idx], &raw[idx + 1..]);
        }
    }
    (raw, &[])
}

#[cfg(test)]
mod priority_tests {
    use super::*;

    #[test]
    fn a_quoted_string_does_not_split_dictionary_members() {
        let p = parse_priority_field_value(br#"x="a,u=0,b""#);
        assert_eq!(p, StreamPriority::default());
        let p = parse_priority_field_value(br#"x="a\",u=1", u=5, i"#);
        assert_eq!((p.urgency, p.incremental), (5, true));
    }

    #[test]
    fn urgency_is_an_integer_so_leading_zeros_count() {
        assert_eq!(parse_priority_field_value(b"u=00").urgency, 0);
        assert_eq!(parse_priority_field_value(b"u=007").urgency, 7);
        assert_eq!(parse_priority_field_value(b"u=8").urgency, 3);
        assert_eq!(parse_priority_field_value(b"u=0000000000000008").urgency, 3);
        assert_eq!(parse_priority_field_value(b"u=1x").urgency, 3);
    }

    #[test]
    fn repeated_field_lines_combine_like_one_comma_joined_dictionary() {
        let mut p = StreamPriority::default();
        apply_priority_field_value(&mut p, b"u=0");
        apply_priority_field_value(&mut p, b"i");
        assert_eq!(p, parse_priority_field_value(b"u=0, i"));
        assert_eq!((p.urgency, p.incremental), (0, true));
    }
}

#[derive(Clone, Copy, Debug)]
pub struct FrameHeader {
    pub length: usize,
    pub frame_type: u8,
    pub flags: u8,
    pub stream_id: u32,
}

impl FrameHeader {
    pub fn parse(buf: &[u8]) -> Option<Self> {
        if buf.len() < FRAME_HEADER_LEN {
            return None;
        }
        let length = ((buf[0] as usize) << 16) | ((buf[1] as usize) << 8) | (buf[2] as usize);
        let frame_type = buf[3];
        let flags = buf[4];
        let stream_id = u32::from_be_bytes([buf[5], buf[6], buf[7], buf[8]]) & 0x7FFF_FFFF;
        Some(Self {
            length,
            frame_type,
            flags,
            stream_id,
        })
    }
}

pub fn write_frame_header(
    out: &mut Vec<u8>,
    length: usize,
    frame_type: u8,
    flags: u8,
    stream_id: u32,
) {
    out.push(((length >> 16) & 0xFF) as u8);
    out.push(((length >> 8) & 0xFF) as u8);
    out.push((length & 0xFF) as u8);
    out.push(frame_type);
    out.push(flags);
    out.extend_from_slice(&(stream_id & 0x7FFF_FFFF).to_be_bytes());
}

pub fn write_settings(out: &mut Vec<u8>, pairs: &[(u16, u32)]) {
    write_frame_header(out, pairs.len() * 6, TYPE_SETTINGS, 0, 0);
    for &(id, val) in pairs {
        out.extend_from_slice(&id.to_be_bytes());
        out.extend_from_slice(&val.to_be_bytes());
    }
}

pub fn write_settings_ack(out: &mut Vec<u8>) {
    write_frame_header(out, 0, TYPE_SETTINGS, FLAG_ACK, 0);
}

pub fn write_ping(out: &mut Vec<u8>, opaque: &[u8; 8]) {
    write_frame_header(out, 8, TYPE_PING, 0, 0);
    out.extend_from_slice(opaque);
}

pub fn write_ping_ack(out: &mut Vec<u8>, opaque: &[u8; 8]) {
    write_frame_header(out, 8, TYPE_PING, FLAG_ACK, 0);
    out.extend_from_slice(opaque);
}

pub fn write_window_update(out: &mut Vec<u8>, stream_id: u32, increment: u32) {
    if increment == 0 {
        return;
    }
    write_frame_header(out, 4, TYPE_WINDOW_UPDATE, 0, stream_id);
    out.extend_from_slice(&(increment & 0x7FFF_FFFF).to_be_bytes());
}

pub fn write_rst_stream(out: &mut Vec<u8>, stream_id: u32, error_code: u32) {
    write_frame_header(out, 4, TYPE_RST_STREAM, 0, stream_id);
    out.extend_from_slice(&error_code.to_be_bytes());
}

pub fn write_goaway(out: &mut Vec<u8>, last_stream_id: u32, error_code: u32) {
    write_frame_header(out, 8, TYPE_GOAWAY, 0, 0);
    out.extend_from_slice(&(last_stream_id & 0x7FFF_FFFF).to_be_bytes());
    out.extend_from_slice(&error_code.to_be_bytes());
}

pub fn write_headers_block(
    out: &mut Vec<u8>,
    stream_id: u32,
    block: &[u8],
    end_stream: bool,
    max_frame_size: usize,
) {
    let max_sz = max_frame_size.max(DEFAULT_MAX_FRAME_SIZE);
    if block.len() <= max_sz {
        let flags = FLAG_END_HEADERS | if end_stream { FLAG_END_STREAM } else { 0 };
        write_frame_header(out, block.len(), TYPE_HEADERS, flags, stream_id);
        out.extend_from_slice(block);
        return;
    }
    let first_end = max_sz.min(block.len());
    let first_flags = if end_stream { FLAG_END_STREAM } else { 0 };
    write_frame_header(out, first_end, TYPE_HEADERS, first_flags, stream_id);
    out.extend_from_slice(&block[..first_end]);
    let mut off = first_end;
    while off < block.len() {
        let next = (off + max_sz).min(block.len());
        let flags = if next == block.len() {
            FLAG_END_HEADERS
        } else {
            0
        };
        write_frame_header(out, next - off, TYPE_CONTINUATION, flags, stream_id);
        out.extend_from_slice(&block[off..next]);
        off = next;
    }
}

pub fn write_data_frames(
    out: &mut Vec<u8>,
    stream_id: u32,
    data: &[u8],
    end_stream: bool,
    max_frame_size: usize,
) {
    let max_sz = max_frame_size.max(DEFAULT_MAX_FRAME_SIZE);
    if data.is_empty() {
        if end_stream {
            write_frame_header(out, 0, TYPE_DATA, FLAG_END_STREAM, stream_id);
        }
        return;
    }
    let mut off = 0usize;
    while off < data.len() {
        let next = (off + max_sz).min(data.len());
        let is_last = next == data.len();
        let flags = if is_last && end_stream {
            FLAG_END_STREAM
        } else {
            0
        };
        write_frame_header(out, next - off, TYPE_DATA, flags, stream_id);
        out.extend_from_slice(&data[off..next]);
        off = next;
    }
}
