//! RFC 6455 WebSocket frame encoding and close-code validation.

pub const OP_CONT: u8 = 0x0;
pub const OP_TEXT: u8 = 0x1;
pub const OP_BINARY: u8 = 0x2;
pub const OP_CLOSE: u8 = 0x8;
pub const OP_PING: u8 = 0x9;
pub const OP_PONG: u8 = 0xA;

/// RFC 6455 §7.4.1 valid wire close status codes.
#[inline]
pub fn is_valid_close_code(code: u16) -> bool {
    matches!(code, 1000..=1003 | 1007..=1011 | 3000..=4999)
}

/// Encode an unmasked server-to-client RFC 6455 frame into `out`.
pub fn encode_frame(opcode: u8, payload: &[u8], fin: bool, out: &mut Vec<u8>) {
    encode_frame_rsv1(opcode, payload, fin, false, out);
}

/// Encode an unmasked server-to-client RFC 6455 frame with optional RSV1 (`permessage-deflate`).
pub fn encode_frame_rsv1(opcode: u8, payload: &[u8], fin: bool, rsv1: bool, out: &mut Vec<u8>) {
    let mut first = opcode & 0x0F;
    if fin {
        first |= 0x80;
    }
    if rsv1 {
        first |= 0x40;
    }
    out.push(first);
    let len = payload.len();
    if len < 126 {
        out.push(len as u8);
    } else if len <= 65_535 {
        out.push(126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    out.extend_from_slice(payload);
}

/// Encode an RFC 6455 Close frame (clamping reason to 123 UTF-8 bytes).
pub fn encode_close(code: u16, reason: &str, out: &mut Vec<u8>) {
    let mut reason_bytes = reason.as_bytes();
    if reason_bytes.len() > 123 {
        let mut end = 123;
        while end > 0 && !reason.is_char_boundary(end) {
            end -= 1;
        }
        reason_bytes = &reason_bytes[..end];
    }
    let mut payload = Vec::with_capacity(2 + reason_bytes.len());
    payload.extend_from_slice(&code.to_be_bytes());
    payload.extend_from_slice(reason_bytes);
    encode_frame(OP_CLOSE, &payload, true, out);
}
