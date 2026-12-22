//! RFC 6455 WebSocket handshake, sans-I/O framing, fragmentation reassembly,
//! per-route payload cap enforcement, and peer close-reason propagation.

mod deflate;
mod frame;
mod handshake;

pub use fastwebsockets::{Frame, OpCode, Payload};
pub use flate2::Compress;

pub use deflate::{
    compress_deflate_payload, negotiate_permessage_deflate, new_shared_compressor,
    SharedCompressorPool, WsDeflateState,
};
pub use frame::{
    exceeds_payload_cap, is_valid_close_code, parse_close_payload, try_parse_close_payload,
    write_close_frame, write_server_frame, write_server_frame_rsv, WsCloseInfo, OPCODE_BINARY,
    OPCODE_CLOSE, OPCODE_CONT, OPCODE_PING, OPCODE_PONG, OPCODE_TEXT,
};
pub use handshake::{
    compute_accept_key, validate_upgrade_headers, write_upgrade_response,
    write_upgrade_response_with_extensions,
};

use flate2::{Compression, Decompress};

use deflate::decompress_deflate_payload;
use frame::apply_mask;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WsDeflateConfig {
    pub enabled: bool,
    pub server_no_context_takeover: bool,
    pub client_no_context_takeover: bool,
    pub server_max_window_bits: u8,
    pub client_max_window_bits: u8,
    pub threshold: usize,
    /// Hard upper bound on inflated message bytes (protection against zip bombs). `0` inherits
    /// `max_message_size`.
    pub max_decompressed_size: usize,
    pub level: u8,
    pub shared_compressor: bool,
}

impl Default for WsDeflateConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            server_no_context_takeover: false,
            client_no_context_takeover: false,
            server_max_window_bits: 15,
            client_max_window_bits: 15,
            threshold: 0,
            max_decompressed_size: 0,
            level: 6,
            shared_compressor: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NegotiatedDeflate {
    pub header_value: String,
    pub server_no_context_takeover: bool,
    pub client_no_context_takeover: bool,
    pub server_max_window_bits: u8,
    pub client_max_window_bits: u8,
    pub threshold: usize,
    pub max_decompressed_size: usize,
    pub level: u8,
    pub shared_compressor: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct WsConfig {
    pub max_message_size: usize,
    pub backpressure_limit: usize,
    pub deflate: WsDeflateConfig,
}

impl Default for WsConfig {
    fn default() -> Self {
        Self {
            max_message_size: 16 * 1024 * 1024,
            backpressure_limit: 1024 * 1024,
            deflate: WsDeflateConfig::default(),
        }
    }
}

/// Structured close event that preserves the peer's close reason string (RFC 6455 §5.5.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsEvent {
    Text(String),
    Binary(Vec<u8>),
    Close { code: u16, reason: String },
}

#[derive(Debug, Default)]
pub struct WsFeedResult {
    pub consumed: usize,
    pub events: Vec<WsEvent>,
    pub close_after_write: bool,
}

/// Sans-I/O RFC 6455 server-side WebSocket connection state machine.
#[derive(Debug)]
pub struct WsConn {
    max_message_size: usize,
    frag_opcode: Option<u8>,
    frag_compressed: bool,
    frag_buf: Vec<u8>,
    /// The bytes of a frame still arriving, for `feed_buffered`. `feed` caps a frame's declared
    /// length before it waits for the body, which bounds this.
    partial_in: Vec<u8>,
    deflate: Option<WsDeflateState>,
    close_sent: bool,
    closed: bool,
}

impl WsConn {
    pub fn new(max_message_size: usize) -> Self {
        Self::with_deflate(max_message_size, None)
    }

    pub fn with_deflate(max_message_size: usize, negotiated: Option<&NegotiatedDeflate>) -> Self {
        let deflate = negotiated.map(|n| {
            let server_bits = n.server_max_window_bits.clamp(9, 15);
            WsDeflateState {
                compress: if n.shared_compressor {
                    None
                } else {
                    Some(Compress::new_with_window_bits(
                        Compression::new(u32::from(n.level)),
                        false,
                        server_bits,
                    ))
                },
                decompress: Decompress::new_with_window_bits(
                    false,
                    n.client_max_window_bits.clamp(9, 15),
                ),
                server_max_window_bits: server_bits,
                server_no_context_takeover: n.server_no_context_takeover,
                client_no_context_takeover: n.client_no_context_takeover,
                threshold: n.threshold,
                max_decompressed_size: if n.max_decompressed_size > 0 {
                    n.max_decompressed_size.min(max_message_size)
                } else {
                    max_message_size
                },
                shared_compressor: n.shared_compressor,
            }
        });
        Self {
            max_message_size,
            frag_opcode: None,
            frag_compressed: false,
            frag_buf: Vec::new(),
            partial_in: Vec::new(),
            deflate,
            close_sent: false,
            closed: false,
        }
    }

    /// Negotiated `server_max_window_bits` (`9..=15`) when `shared_compressor` is active.
    pub fn deflate_server_window_bits(&self) -> Option<u8> {
        self.deflate
            .as_ref()
            .filter(|d| d.shared_compressor)
            .map(|d| d.server_max_window_bits)
    }

    /// A shared compressor has no history across messages. A publication can reuse this
    /// exact wire representation for every recipient with the same negotiated window.
    pub fn shared_deflate_window(&self, payload_len: usize) -> Option<u8> {
        self.deflate_server_window_bits().filter(|_| {
            self.deflate
                .as_ref()
                .is_some_and(|d| payload_len > 0 && payload_len >= d.threshold)
        })
    }

    /// Encode an outgoing text/binary message, applying RFC 7692 compression when negotiated and
    /// above `threshold`. Pass `shared_compress` when `shared_compressor: true` is active.
    pub fn encode_server_message(
        &mut self,
        opcode: u8,
        payload: &[u8],
        shared_compress: Option<&mut Compress>,
        out: &mut Vec<u8>,
    ) {
        if let Some(ref mut d) = self.deflate {
            if !payload.is_empty() && payload.len() >= d.threshold {
                let comp_opt = if d.shared_compressor {
                    shared_compress
                } else {
                    d.compress.as_mut()
                };
                if let Some(comp) = comp_opt {
                    let mut compressed = Vec::with_capacity(payload.len().min(4096) + 16);
                    compress_deflate_payload(comp, payload, &mut compressed);
                    if d.server_no_context_takeover || d.shared_compressor {
                        comp.reset();
                    }
                    write_server_frame_rsv(opcode, true, &compressed, out);
                    return;
                }
            }
        }
        write_server_frame_rsv(opcode, false, payload, out);
    }

    pub fn mark_close_sent(&mut self) {
        self.close_sent = true;
        // A half-received message is never delivered, and must not count against later frames.
        self.frag_opcode = None;
        self.frag_compressed = false;
        self.frag_buf = Vec::new();
    }

    pub fn close_sent(&self) -> bool {
        self.close_sent
    }

    pub fn is_closed(&self) -> bool {
        self.closed
    }

    /// `feed` for a transport that hands over arbitrary slices (HTTP/2 DATA) and keeps nothing:
    /// an incomplete trailing frame is held until the rest arrives.
    pub fn feed_buffered(&mut self, buf: &[u8], write_buf: &mut Vec<u8>) -> WsFeedResult {
        if self.partial_in.is_empty() {
            let res = self.feed(buf, write_buf);
            if !res.close_after_write && res.consumed < buf.len() {
                self.partial_in.extend_from_slice(&buf[res.consumed..]);
            }
            return res;
        }
        let mut joined = std::mem::take(&mut self.partial_in);
        joined.extend_from_slice(buf);
        let res = self.feed(&joined, write_buf);
        if !res.close_after_write && res.consumed < joined.len() {
            joined.drain(..res.consumed);
            self.partial_in = joined;
        }
        res
    }

    /// Feed raw bytes from the TCP/TLS read buffer into the WebSocket frame decoder.
    /// Any automatic protocol replies (Pong, Close) are appended to `write_buf`.
    pub fn feed(&mut self, buf: &[u8], write_buf: &mut Vec<u8>) -> WsFeedResult {
        let mut res = WsFeedResult::default();
        if self.closed {
            res.consumed = buf.len();
            res.close_after_write = true;
            return res;
        }

        let mut pos = 0usize;
        while pos < buf.len() {
            let rem = &buf[pos..];
            if rem.len() < 2 {
                break;
            }
            let b0 = rem[0];
            let b1 = rem[1];
            let fin = (b0 & 0x80) != 0;
            let rsv = b0 & 0x70;
            let opcode = b0 & 0x0F;
            let masked = (b1 & 0x80) != 0;
            let len7 = (b1 & 0x7F) as usize;
            let is_control = (opcode & 0x08) != 0;

            let rsv1 = (rsv & 0x40) != 0;
            let bad_rsv = if is_control || self.deflate.is_none() || opcode == OPCODE_CONT {
                rsv != 0
            } else {
                (rsv & 0x30) != 0
            };

            // RFC 6455 §5.2 & RFC 7692 §6: reserved bits must be 0 except RSV1 on first data frame
            // when `permessage-deflate` was negotiated; client frames MUST be masked.
            if bad_rsv || !masked {
                self.fail_protocol(1002, "protocol error", write_buf, &mut res, buf.len());
                return res;
            }

            if is_control && (!fin || len7 > 125) {
                self.fail_protocol(1002, "protocol error", write_buf, &mut res, buf.len());
                return res;
            }

            let (payload_len, mut hdr_len) = match len7 {
                0..=125 => (len7, 2usize),
                126 => {
                    if rem.len() < 4 {
                        break;
                    }
                    let wide = u16::from_be_bytes([rem[2], rem[3]]) as usize;
                    // RFC 6455 §5.2: the shortest length form that holds the payload.
                    if wide < 126 {
                        self.fail_protocol(1002, "protocol error", write_buf, &mut res, buf.len());
                        return res;
                    }
                    (wide, 4usize)
                }
                127 => {
                    if rem.len() < 10 {
                        break;
                    }
                    let raw64 = u64::from_be_bytes([
                        rem[2], rem[3], rem[4], rem[5], rem[6], rem[7], rem[8], rem[9],
                    ]);
                    if (raw64 >> 63) != 0 || raw64 < 65_536 {
                        self.fail_protocol(1002, "protocol error", write_buf, &mut res, buf.len());
                        return res;
                    }
                    (raw64 as usize, 10usize)
                }
                // `len7` is seven bits, so nothing else reaches here.
                _ => {
                    self.fail_protocol(1002, "protocol error", write_buf, &mut res, buf.len());
                    return res;
                }
            };

            // Enforce payload cap immediately before waiting for an oversized body.
            if !is_control {
                let total_len = self.frag_buf.len().saturating_add(payload_len);
                if exceeds_payload_cap(total_len, self.max_message_size) {
                    self.fail_protocol(1009, "message too large", write_buf, &mut res, buf.len());
                    return res;
                }
            }

            let mask_offset = hdr_len;
            hdr_len += 4;
            let Some(frame_end) = hdr_len.checked_add(payload_len) else {
                self.fail_protocol(1009, "message too large", write_buf, &mut res, buf.len());
                return res;
            };
            if rem.len() < frame_end {
                break;
            }

            let mask = [
                rem[mask_offset],
                rem[mask_offset + 1],
                rem[mask_offset + 2],
                rem[mask_offset + 3],
            ];
            let mut payload = rem[hdr_len..frame_end].to_vec();
            apply_mask(&mut payload, mask);
            pos += frame_end;

            match opcode {
                OPCODE_PING => {
                    write_server_frame(OPCODE_PONG, &payload, write_buf);
                }
                OPCODE_PONG => {}
                OPCODE_CLOSE => {
                    let info = match try_parse_close_payload(&payload) {
                        Ok(info) => info,
                        Err(code) => {
                            let reason = if code == 1007 {
                                "invalid utf-8"
                            } else {
                                "protocol error"
                            };
                            self.fail_protocol(code, reason, write_buf, &mut res, pos);
                            return res;
                        }
                    };
                    if !self.close_sent {
                        let reply_code = if info.code == 1005 { 1000 } else { info.code };
                        write_close_frame(reply_code, &info.reason, write_buf);
                        self.close_sent = true;
                    }
                    self.closed = true;
                    res.events.push(WsEvent::Close {
                        code: info.code,
                        reason: info.reason,
                    });
                    res.consumed = pos;
                    res.close_after_write = true;
                    return res;
                }
                // After this side sent Close nothing more is delivered; Ping and the peer's Close
                // still run so the closing handshake can finish.
                OPCODE_TEXT | OPCODE_BINARY | OPCODE_CONT if self.close_sent => {}
                OPCODE_TEXT | OPCODE_BINARY => {
                    if self.frag_opcode.is_some() {
                        self.fail_protocol(1002, "protocol error", write_buf, &mut res, pos);
                        return res;
                    }
                    if fin {
                        if !self.emit_message(opcode, rsv1, payload, write_buf, &mut res, pos) {
                            return res;
                        }
                    } else {
                        self.frag_opcode = Some(opcode);
                        self.frag_compressed = rsv1;
                        self.frag_buf = payload;
                    }
                }
                OPCODE_CONT => {
                    let Some(orig_op) = self.frag_opcode else {
                        self.fail_protocol(1002, "protocol error", write_buf, &mut res, pos);
                        return res;
                    };
                    self.frag_buf.extend_from_slice(&payload);
                    if fin {
                        let op = orig_op;
                        let compressed = self.frag_compressed;
                        self.frag_opcode = None;
                        self.frag_compressed = false;
                        let full = std::mem::take(&mut self.frag_buf);
                        if !self.emit_message(op, compressed, full, write_buf, &mut res, pos) {
                            return res;
                        }
                    }
                }
                _ => {
                    self.fail_protocol(1002, "protocol error", write_buf, &mut res, pos);
                    return res;
                }
            }
        }

        res.consumed = pos;
        res
    }

    fn emit_message(
        &mut self,
        opcode: u8,
        compressed: bool,
        mut payload: Vec<u8>,
        write_buf: &mut Vec<u8>,
        res: &mut WsFeedResult,
        consumed: usize,
    ) -> bool {
        if compressed {
            let Some(ref mut d) = self.deflate else {
                self.fail_protocol(1002, "protocol error", write_buf, res, consumed);
                return false;
            };
            match decompress_deflate_payload(
                &mut d.decompress,
                &payload,
                d.max_decompressed_size,
                d.client_no_context_takeover,
            ) {
                Ok(inflated) => {
                    if d.client_no_context_takeover {
                        d.decompress.reset(false);
                    }
                    payload = inflated;
                }
                Err(1009) => {
                    self.fail_protocol(1009, "message too large", write_buf, res, consumed);
                    return false;
                }
                Err(code) => {
                    self.fail_protocol(
                        code,
                        "invalid compressed payload",
                        write_buf,
                        res,
                        consumed,
                    );
                    return false;
                }
            }
        }
        if opcode == OPCODE_TEXT {
            match String::from_utf8(payload) {
                Ok(text) => {
                    res.events.push(WsEvent::Text(text));
                    true
                }
                Err(_) => {
                    self.fail_protocol(1007, "invalid utf-8", write_buf, res, consumed);
                    false
                }
            }
        } else {
            res.events.push(WsEvent::Binary(payload));
            true
        }
    }

    fn fail_protocol(
        &mut self,
        code: u16,
        reason: &str,
        write_buf: &mut Vec<u8>,
        res: &mut WsFeedResult,
        consumed: usize,
    ) {
        if !self.close_sent {
            write_close_frame(code, reason, write_buf);
            self.close_sent = true;
        }
        self.closed = true;
        res.events.push(WsEvent::Close {
            code,
            reason: reason.to_owned(),
        });
        res.consumed = consumed;
        res.close_after_write = true;
    }
}

#[cfg(test)]
mod tests;
