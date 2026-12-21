//! RFC 6455 WebSocket frame opcodes, close-code validation, writers, and masking.

pub const OPCODE_CONT: u8 = 0x0;
pub const OPCODE_TEXT: u8 = 0x1;
pub const OPCODE_BINARY: u8 = 0x2;
pub const OPCODE_CLOSE: u8 = 0x8;
pub const OPCODE_PING: u8 = 0x9;
pub const OPCODE_PONG: u8 = 0xA;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsCloseInfo {
    pub code: u16,
    pub reason: String,
}

/// Decode an RFC 6455 close frame payload into `(code, reason)`.
pub fn parse_close_payload(payload: &[u8]) -> WsCloseInfo {
    if payload.len() < 2 {
        return WsCloseInfo {
            code: 1005,
            reason: String::new(),
        };
    }
    let code = u16::from_be_bytes([payload[0], payload[1]]);
    let reason = std::str::from_utf8(&payload[2..]).unwrap_or("").to_owned();
    WsCloseInfo { code, reason }
}

/// RFC 6455 §7.4: a close code a peer may put on the wire. 1004-1006 and 1015 are reserved for local
/// use, and 1016-2999 and above 4999 are unassigned.
pub fn is_valid_close_code(code: u16) -> bool {
    matches!(code, 1000..=1003 | 1007..=1014 | 3000..=4999)
}

/// Decode a close frame payload the way a server must accept it: an empty body, or a valid code with
/// a UTF-8 reason. On refusal, the close code to fail the connection with (1002 or 1007).
pub fn try_parse_close_payload(payload: &[u8]) -> Result<WsCloseInfo, u16> {
    match payload.len() {
        0 => Ok(WsCloseInfo {
            code: 1005,
            reason: String::new(),
        }),
        1 => Err(1002),
        _ => {
            let code = u16::from_be_bytes([payload[0], payload[1]]);
            if !is_valid_close_code(code) {
                return Err(1002);
            }
            let reason = std::str::from_utf8(&payload[2..]).map_err(|_| 1007u16)?;
            Ok(WsCloseInfo {
                code,
                reason: reason.to_owned(),
            })
        }
    }
}

#[inline]
pub fn exceeds_payload_cap(len: usize, cap: usize) -> bool {
    len > cap
}

pub fn write_server_frame_rsv(opcode: u8, rsv1: bool, payload: &[u8], out: &mut Vec<u8>) {
    let rsv_bit = if rsv1 { 0x40 } else { 0 };
    out.push(0x80 | rsv_bit | (opcode & 0x0F));
    let len = payload.len();
    if len < 126 {
        out.push(len as u8);
    } else if len <= u16::MAX as usize {
        out.push(126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    out.extend_from_slice(payload);
}

/// Write an unmasked server-to-client RFC 6455 frame.
pub fn write_server_frame(opcode: u8, payload: &[u8], out: &mut Vec<u8>) {
    write_server_frame_rsv(opcode, false, payload, out);
}

/// Write an unmasked server-to-client RFC 6455 Close frame with `(code, reason)`.
pub fn write_close_frame(code: u16, reason: &str, out: &mut Vec<u8>) {
    // A control frame carries at most 125 bytes: the code, then the reason cut on a character boundary.
    let mut end = reason.len().min(123);
    while !reason.is_char_boundary(end) {
        end -= 1;
    }
    let capped = &reason.as_bytes()[..end];
    let mut payload = Vec::with_capacity(2 + capped.len());
    payload.extend_from_slice(&code.to_be_bytes());
    payload.extend_from_slice(capped);
    write_server_frame(OPCODE_CLOSE, &payload, out);
}

pub(crate) fn apply_mask(data: &mut [u8], mask: [u8; 4]) {
    for (i, b) in data.iter_mut().enumerate() {
        *b ^= mask[i & 3];
    }
}
