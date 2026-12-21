//! HTTP/2 (RFC 9113) frame constants, wire writers, and padding/priority helpers.

use std::time::Duration;

use crate::hpack_encoder::HpackEncoder;

pub const CLIENT_PREFACE: &[u8] = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";

// RFC 9113 §6 frame types.
pub(super) const FRAME_DATA: u8 = 0x0;
pub(super) const FRAME_HEADERS: u8 = 0x1;
pub(super) const FRAME_PRIORITY: u8 = 0x2;
pub(super) const FRAME_RST_STREAM: u8 = 0x3;
pub(super) const FRAME_SETTINGS: u8 = 0x4;
pub(super) const FRAME_PUSH_PROMISE: u8 = 0x5;
pub(super) const FRAME_PING: u8 = 0x6;
pub(super) const FRAME_GOAWAY: u8 = 0x7;
pub(super) const FRAME_WINDOW_UPDATE: u8 = 0x8;
pub(super) const FRAME_CONTINUATION: u8 = 0x9;
pub(super) const FRAME_PRIORITY_UPDATE: u8 = 0x10;

// RFC 9113 frame flags.
pub(super) const FLAG_END_STREAM: u8 = 0x1;
pub(super) const FLAG_ACK: u8 = 0x1;
pub(super) const FLAG_END_HEADERS: u8 = 0x4;
pub(super) const FLAG_PADDED: u8 = 0x8;
pub(super) const FLAG_PRIORITY: u8 = 0x20;

// RFC 9113 §7 error codes.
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

/// Largest HPACK dynamic table a peer may use; the default, since the server never advertises another.
pub(super) const HPACK_TABLE_LIMIT: usize = 4096;
/// Resets are counted per window, so a long-lived connection that cancels requests now and then is
/// not mistaken for a rapid-reset attack.
pub(super) const RST_WINDOW: Duration = Duration::from_secs(30);
/// Response bytes a stream may hold back for flow control before the writer is told to wait.
pub(super) const STREAM_BACKLOG_LIMIT: usize = 1024 * 1024;
/// Response bytes one connection may hold back behind flow control before it is given no more.
pub(super) const CONN_BACKLOG_LIMIT: usize = 16 * 1024 * 1024;
/// Request body bytes one connection may hold across the streams still receiving. One body of the
/// largest accepted size always fits.
pub(super) const CONN_BODY_LIMIT: usize = 32 * 1024 * 1024;
/// Cut-short uploads a connection remembers, so their in-flight `DATA` is not held against the peer.
pub(super) const DRAINING_LIMIT: usize = 128;
pub(super) const MAX_WINDOW: i64 = 0x7FFF_FFFF;
pub(super) const DEFAULT_MAX_FRAME_SIZE: usize = 16_384;
pub(super) const MAX_ALLOWED_FRAME_SIZE: usize = 16_777_215;
pub(super) const INITIAL_WINDOW_SIZE: i32 = 65_535;
pub(super) const CONN_RECV_WINDOW_TARGET: u32 = 4 * 1024 * 1024;
pub(super) const STREAM_RECV_WINDOW_TARGET: u32 = 1024 * 1024;
pub(super) const MAX_STREAM_ID: u32 = 0x7FFF_FFFF;
/// Opaque `PING` payloads: which of the server's pings an acknowledgement answers.
pub(super) const PING_KEEPALIVE: &[u8; 8] = b"nifra-ka";
pub(super) const PING_SHUTDOWN: &[u8; 8] = b"nifra-sd";
/// How long a shutdown waits for its `PING` to come back before the final `GOAWAY`.
pub(super) const SHUTDOWN_PING_WAIT: Duration = Duration::from_secs(1);
/// Maximum `CONTINUATION` frames allowed for a single header block (CVE-2024-27316).
pub(super) const MAX_CONTINUATION_FRAMES: u32 = 16;
/// Control-frame flood bucket: drains 1 token per 50 ms (20/s), trips above 500.
pub(super) const FLOOD_DRAIN_MS: u64 = 50;
pub(super) const MAX_CTRL_FLOOD: u32 = 500;

pub(super) fn write_frame(ftype: u8, flags: u8, stream_id: u32, payload: &[u8], out: &mut Vec<u8>) {
    let len = payload.len();
    out.push(((len >> 16) & 0xFF) as u8);
    out.push(((len >> 8) & 0xFF) as u8);
    out.push((len & 0xFF) as u8);
    out.push(ftype);
    out.push(flags);
    out.extend_from_slice(&(stream_id & 0x7FFF_FFFF).to_be_bytes());
    out.extend_from_slice(payload);
}

pub(super) fn write_rst_stream(stream_id: u32, error_code: u32, out: &mut Vec<u8>) {
    write_frame(
        FRAME_RST_STREAM,
        0,
        stream_id,
        &error_code.to_be_bytes(),
        out,
    );
}

/// A trailer block is encoded when it is set but sent later, so a table size update owed to the peer
/// is added here (RFC 7541 section 4.2).
pub(super) fn write_trailers(
    encoder: &mut HpackEncoder,
    stream_id: u32,
    fields: &[u8],
    max_frame: usize,
    out: &mut Vec<u8>,
) {
    let mut block = Vec::with_capacity(fields.len() + 8);
    encoder.begin(&mut block);
    block.extend_from_slice(fields);
    let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
    write_header_frames(stream_id, flags, &block, max_frame, out);
}

pub(super) fn write_header_frames(
    stream_id: u32,
    flags: u8,
    block: &[u8],
    max_frame: usize,
    out: &mut Vec<u8>,
) {
    if block.len() <= max_frame {
        write_frame(FRAME_HEADERS, flags, stream_id, block, out);
        return;
    }
    let end_stream_flag = flags & FLAG_END_STREAM;
    let first_end = max_frame.min(block.len());
    write_frame(
        FRAME_HEADERS,
        end_stream_flag,
        stream_id,
        &block[..first_end],
        out,
    );
    let mut off = first_end;
    while off < block.len() {
        let end = (off + max_frame).min(block.len());
        let cont_flags = if end == block.len() {
            FLAG_END_HEADERS
        } else {
            0
        };
        write_frame(
            FRAME_CONTINUATION,
            cont_flags,
            stream_id,
            &block[off..end],
            out,
        );
        off = end;
    }
}

pub(super) fn write_data_frames(
    stream_id: u32,
    data: &[u8],
    end_stream: bool,
    max_frame: usize,
    out: &mut Vec<u8>,
) {
    if data.is_empty() {
        if end_stream {
            write_frame(FRAME_DATA, FLAG_END_STREAM, stream_id, &[], out);
        }
        return;
    }
    let mut off = 0usize;
    while off < data.len() {
        let end = (off + max_frame).min(data.len());
        let flags = if end_stream && end == data.len() {
            FLAG_END_STREAM
        } else {
            0
        };
        write_frame(FRAME_DATA, flags, stream_id, &data[off..end], out);
        off = end;
    }
}

pub(super) fn strip_padding(payload: &[u8], flags: u8) -> Option<&[u8]> {
    if (flags & FLAG_PADDED) == 0 {
        return Some(payload);
    }
    let pad = *payload.first()? as usize;
    if 1 + pad > payload.len() {
        return None;
    }
    Some(&payload[1..payload.len() - pad])
}

/// Whether a priority block names its own stream as the dependency (RFC 7540 §5.3.1).
pub(super) fn depends_on(priority: &[u8], stream_id: u32) -> bool {
    priority
        .first_chunk::<4>()
        .is_some_and(|dep| u32::from_be_bytes(*dep) & 0x7FFF_FFFF == stream_id)
}

pub(super) fn strip_headers_padding_and_priority(
    payload: &[u8],
    flags: u8,
    stream_id: u32,
) -> Option<&[u8]> {
    let mut start = 0usize;
    let mut end = payload.len();
    if (flags & FLAG_PADDED) != 0 {
        let pad = *payload.first()? as usize;
        start += 1;
        if start + pad > end {
            return None;
        }
        end -= pad;
    }
    if (flags & FLAG_PRIORITY) != 0 {
        if start + 5 > end || depends_on(&payload[start..], stream_id) {
            return None;
        }
        start += 5;
    }
    Some(&payload[start..end])
}

// ---------------------------------------------------------------------------
// RFC 7541 HPACK Encoder & Decoder
// ---------------------------------------------------------------------------
