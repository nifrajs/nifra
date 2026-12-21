//! Incremental RFC 6455 + RFC 7692 WebSocket server connection state machine.

use crate::deflate::{DeflateContext, NegotiatedDeflate, WsDeflateConfig};
use crate::frame::{
    encode_close, encode_frame, encode_frame_rsv1, is_valid_close_code, OP_BINARY, OP_CLOSE,
    OP_CONT, OP_PING, OP_PONG, OP_TEXT,
};

#[derive(Debug, PartialEq, Eq)]
pub enum WsEvent {
    Text(Vec<u8>),
    Binary(Vec<u8>),
    Close(u16, String),
    ProtocolError(u16),
}

/// Per-connection RFC 6455 WebSocket decoder + fragmentation reassembler + cork buffer.
pub struct WsConn {
    max_message_size: usize,
    max_lifetime_ms: u64,
    frag_opcode: u8,
    frag_compressed: bool,
    frag_buf: Vec<u8>,
    close_sent: bool,
    close_sent_at_ms: Option<u64>,
    ping_sent: bool,
    idle_started: bool,
    frame_seen: bool,
    cached_now_ms: u64,
    created_at_ms: u64,
    last_frame_ms: u64,
    deflate: Option<Box<DeflateContext>>,
    cork_buf: Option<Vec<u8>>,
    /// Bytes of an incomplete frame carried over by `feed_buffered`.
    partial_in: Vec<u8>,
}

impl WsConn {
    pub fn new(max_message_size: usize) -> Self {
        Self {
            max_message_size,
            max_lifetime_ms: 0,
            frag_opcode: 0,
            frag_compressed: false,
            frag_buf: Vec::new(),
            close_sent: false,
            close_sent_at_ms: None,
            ping_sent: false,
            idle_started: false,
            frame_seen: false,
            cached_now_ms: 0,
            created_at_ms: 0,
            last_frame_ms: 0,
            deflate: None,
            cork_buf: None,
            partial_in: Vec::new(),
        }
    }

    pub fn with_max_lifetime_ms(mut self, max_lifetime_ms: u64) -> Self {
        self.max_lifetime_ms = max_lifetime_ms;
        self
    }

    /// Periodic idle-timeout and max-lifetime check: tracks completed frame activity separately
    /// from raw transport reads, enforces `max_lifetime_ms` (sending Close 1001), sends a
    /// zero-alloc RFC 6455 `Ping` at half of `idle_ms`, sends Close 1001 on idle timeout, and
    /// enters a bounded closing phase awaiting peer Close.
    pub fn tick_idle(
        &mut self,
        now_ms: u64,
        last_active_ms: u64,
        idle_ms: u64,
        out_reply: &mut Vec<u8>,
    ) -> bool {
        self.begin_tracking(now_ms, last_active_ms);
        if self.frame_seen {
            self.frame_seen = false;
            self.last_frame_ms = now_ms;
        }
        if self.close_sent {
            return self.tick_closing(now_ms, idle_ms);
        }
        if self.expire_lifetime(now_ms, out_reply) {
            return false;
        }
        if idle_ms == 0 {
            return false;
        }
        let elapsed = now_ms.saturating_sub(self.last_frame_ms);
        if elapsed >= idle_ms {
            self.close_sent = true;
            self.close_sent_at_ms = Some(now_ms);
            encode_close(1001, "idle timeout", out_reply);
            return false;
        }
        let ping_at = (idle_ms / 2).min(idle_ms.saturating_sub(1));
        if ping_at > 0 && !self.ping_sent && elapsed >= ping_at {
            self.ping_sent = true;
            encode_frame(OP_PING, &[], true, out_reply);
        }
        false
    }

    /// Lifetime-only tick for a socket whose output is blocked: queues the lifetime Close once and
    /// generates nothing else.
    pub fn tick_lifetime(&mut self, now_ms: u64, last_active_ms: u64, out_reply: &mut Vec<u8>) {
        self.begin_tracking(now_ms, last_active_ms);
        if !self.close_sent {
            self.expire_lifetime(now_ms, out_reply);
        }
    }

    fn begin_tracking(&mut self, now_ms: u64, last_active_ms: u64) {
        self.cached_now_ms = now_ms;
        if !self.idle_started {
            self.idle_started = true;
            self.created_at_ms = last_active_ms;
            self.last_frame_ms = last_active_ms;
        }
    }

    fn expire_lifetime(&mut self, now_ms: u64, out_reply: &mut Vec<u8>) -> bool {
        if self.max_lifetime_ms == 0
            || now_ms.saturating_sub(self.created_at_ms) < self.max_lifetime_ms
        {
            return false;
        }
        self.close_sent = true;
        self.close_sent_at_ms = Some(now_ms);
        encode_close(1001, "max lifetime exceeded", out_reply);
        true
    }

    /// Closing-phase deadline: `true` once the peer has had the grace window to answer a sent
    /// Close. An application-initiated Close starts its window at the first tick that sees it.
    /// Generates no output, so it is safe while the socket has queued writes.
    pub fn tick_closing(&mut self, now_ms: u64, idle_ms: u64) -> bool {
        if !self.close_sent {
            return false;
        }
        let at = *self.close_sent_at_ms.get_or_insert(now_ms);
        now_ms.saturating_sub(at) >= idle_ms.clamp(1_000, 5_000)
    }

    pub fn with_deflate(mut self, cfg: Option<WsDeflateConfig>) -> Self {
        self.deflate = cfg
            .filter(|c| c.enabled)
            .map(|c| Box::new(DeflateContext::new(c, NegotiatedDeflate::from_config(&c))));
        self
    }

    pub fn with_negotiated_deflate(
        mut self,
        cfg: WsDeflateConfig,
        negotiated: NegotiatedDeflate,
    ) -> Self {
        if cfg.enabled {
            self.deflate = Some(Box::new(DeflateContext::new(cfg, negotiated)));
        }
        self
    }

    pub fn mark_close_sent(&mut self) {
        self.close_sent = true;
    }

    pub fn close_sent(&self) -> bool {
        self.close_sent
    }

    pub fn deflate_enabled(&self) -> bool {
        self.deflate.is_some()
    }

    pub fn stateless_deflate_key(&self) -> Option<(u8, u32, usize)> {
        self.deflate.as_ref()?.stateless_cache_key()
    }

    pub fn cork_begin(&mut self) {
        if self.cork_buf.is_none() {
            self.cork_buf = Some(Vec::with_capacity(4096));
        }
    }

    pub fn cork_end(&mut self) -> Option<Vec<u8>> {
        self.cork_buf.take().filter(|b| !b.is_empty())
    }

    pub fn cork_buffered_len(&self) -> usize {
        self.cork_buf.as_ref().map_or(0, Vec::len)
    }

    /// Append encoded frame bytes to the cork buffer if corked; returns `true` if buffered.
    pub fn push_corked(&mut self, bytes: &[u8]) -> bool {
        if let Some(buf) = self.cork_buf.as_mut() {
            buf.extend_from_slice(bytes);
            true
        } else {
            false
        }
    }

    /// Encode an outbound text/binary message, applying RFC 7692 deflate when negotiated and
    /// payload meets `threshold`.
    pub fn encode_outbound(&mut self, opcode: u8, payload: &[u8], out: &mut Vec<u8>) {
        if let Some(ref mut ctx) = self.deflate {
            if (opcode == OP_TEXT || opcode == OP_BINARY)
                && ctx.compress_into(payload, |comp| {
                    encode_frame_rsv1(opcode, comp, true, true, out);
                })
            {
                return;
            }
        }
        encode_frame(opcode, payload, true, out);
    }

    /// Forget the compression history after an encoded message was not delivered: the peer's
    /// decompressor never saw it, so later messages must not refer to it.
    pub fn reset_compression(&mut self) {
        if let Some(ref mut ctx) = self.deflate {
            ctx.reset_encoder();
        }
    }

    /// `feed` for transports that hand over arbitrary slices (HTTP/2 DATA): the bytes of an
    /// incomplete trailing frame are kept until the rest arrives. Returns `(input.len(), close)`.
    pub fn feed_buffered(
        &mut self,
        input: &[u8],
        out_events: &mut Vec<WsEvent>,
        out_reply: &mut Vec<u8>,
    ) -> (usize, bool) {
        if self.partial_in.is_empty() {
            let (consumed, close) = self.feed(input, out_events, out_reply);
            if !close && consumed < input.len() {
                self.partial_in.extend_from_slice(&input[consumed..]);
            }
            return (input.len(), close);
        }
        let mut joined = std::mem::take(&mut self.partial_in);
        joined.extend_from_slice(input);
        let (consumed, close) = self.feed(&joined, out_events, out_reply);
        if !close && consumed < joined.len() {
            joined.drain(..consumed);
            self.partial_in = joined;
        }
        (input.len(), close)
    }

    /// Parse all complete client frames from `input`.
    /// Returns `(consumed_bytes, should_close_after_write)`.
    pub fn feed(
        &mut self,
        input: &[u8],
        out_events: &mut Vec<WsEvent>,
        out_reply: &mut Vec<u8>,
    ) -> (usize, bool) {
        let mut pos = 0usize;
        while pos + 2 <= input.len() {
            let b0 = input[pos];
            let b1 = input[pos + 1];
            let fin = (b0 & 0x80) != 0;
            let rsv1 = (b0 & 0x40) != 0;
            let rsv23 = b0 & 0x30;
            let opcode = b0 & 0x0F;
            let masked = (b1 & 0x80) != 0;

            if rsv23 != 0 || !masked {
                return self.fail(1002, pos, out_events, out_reply);
            }
            let is_ctrl = (opcode & 0x08) != 0;
            if rsv1 && (self.deflate.is_none() || is_ctrl || opcode == OP_CONT) {
                return self.fail(1002, pos, out_events, out_reply);
            }

            let mut hdr_len = 2usize;
            let payload_len = match b1 & 0x7F {
                126 => {
                    if pos + 4 > input.len() {
                        break;
                    }
                    hdr_len = 4;
                    let len = u16::from_be_bytes([input[pos + 2], input[pos + 3]]) as usize;
                    // RFC 6455 5.2: the shortest length encoding is the only valid one.
                    if len < 126 {
                        return self.fail(1002, pos, out_events, out_reply);
                    }
                    len
                }
                127 => {
                    if pos + 10 > input.len() {
                        break;
                    }
                    hdr_len = 10;
                    let raw = u64::from_be_bytes([
                        input[pos + 2],
                        input[pos + 3],
                        input[pos + 4],
                        input[pos + 5],
                        input[pos + 6],
                        input[pos + 7],
                        input[pos + 8],
                        input[pos + 9],
                    ]);
                    if (raw >> 63) != 0 || raw <= u64::from(u16::MAX) {
                        return self.fail(1002, pos, out_events, out_reply);
                    }
                    raw as usize
                }
                n => n as usize,
            };

            if is_ctrl && (!fin || payload_len > 125) {
                return self.fail(1002, pos, out_events, out_reply);
            }
            if !is_ctrl && self.frag_buf.len().saturating_add(payload_len) > self.max_message_size {
                return self.fail(1009, pos, out_events, out_reply);
            }

            let mask_off = pos + hdr_len;
            let payload_off = mask_off + 4;
            let frame_end = payload_off.saturating_add(payload_len);
            if frame_end > input.len() {
                break;
            }

            let mask = [
                input[mask_off],
                input[mask_off + 1],
                input[mask_off + 2],
                input[mask_off + 3],
            ];
            let mut payload = input[payload_off..frame_end].to_vec();
            unmask_in_place(&mut payload, mask);
            pos = frame_end;
            self.ping_sent = false;
            self.frame_seen = true;

            match opcode {
                OP_PING => {
                    encode_frame(OP_PONG, &payload, true, out_reply);
                }
                OP_PONG => {}
                OP_CLOSE => {
                    let (code, reason) = match payload.len() {
                        0 => (1005u16, String::new()),
                        1 => return self.fail(1002, pos, out_events, out_reply),
                        _ => {
                            let c = u16::from_be_bytes([payload[0], payload[1]]);
                            if !is_valid_close_code(c) {
                                return self.fail(1002, pos, out_events, out_reply);
                            }
                            let Ok(r) = std::str::from_utf8(&payload[2..]) else {
                                return self.fail(1007, pos, out_events, out_reply);
                            };
                            (c, r.to_owned())
                        }
                    };
                    if !self.close_sent {
                        self.close_sent = true;
                        let reply_code = if code == 1005 { 1000 } else { code };
                        encode_close(reply_code, "", out_reply);
                    }
                    out_events.push(WsEvent::Close(code, reason));
                    return (pos, true);
                }
                OP_TEXT | OP_BINARY => {
                    if self.frag_opcode != 0 {
                        return self.fail(1002, pos, out_events, out_reply);
                    }
                    if fin {
                        if let Err(code) = self.emit_message(opcode, rsv1, payload, out_events) {
                            return self.fail(code, pos, out_events, out_reply);
                        }
                    } else {
                        self.frag_opcode = opcode;
                        self.frag_compressed = rsv1;
                        self.frag_buf = payload;
                    }
                }
                OP_CONT => {
                    if self.frag_opcode == 0 {
                        return self.fail(1002, pos, out_events, out_reply);
                    }
                    self.frag_buf.extend_from_slice(&payload);
                    if fin {
                        let op = self.frag_opcode;
                        let comp = self.frag_compressed;
                        self.frag_opcode = 0;
                        self.frag_compressed = false;
                        let msg = std::mem::take(&mut self.frag_buf);
                        if let Err(code) = self.emit_message(op, comp, msg, out_events) {
                            return self.fail(code, pos, out_events, out_reply);
                        }
                    }
                }
                _ => return self.fail(1002, pos, out_events, out_reply),
            }
        }
        (pos, false)
    }

    fn emit_message(
        &mut self,
        opcode: u8,
        compressed: bool,
        payload: Vec<u8>,
        out_events: &mut Vec<WsEvent>,
    ) -> Result<(), u16> {
        if self.close_sent {
            return Ok(());
        }
        let data = if compressed {
            let max_msg = self.max_message_size;
            let Some(ref mut ctx) = self.deflate else {
                return Err(1002);
            };
            ctx.decompress(&payload, max_msg)?
        } else {
            payload
        };
        if opcode == OP_TEXT && std::str::from_utf8(&data).is_err() {
            return Err(1007);
        }
        out_events.push(if opcode == OP_TEXT {
            WsEvent::Text(data)
        } else {
            WsEvent::Binary(data)
        });
        Ok(())
    }

    fn fail(
        &mut self,
        code: u16,
        consumed: usize,
        out_events: &mut Vec<WsEvent>,
        out_reply: &mut Vec<u8>,
    ) -> (usize, bool) {
        if !self.close_sent {
            self.close_sent = true;
            encode_close(code, "", out_reply);
        }
        out_events.push(WsEvent::ProtocolError(code));
        (consumed, true)
    }
}

#[inline]
fn unmask_in_place(payload: &mut [u8], mask: [u8; 4]) {
    let mask64 = u64::from_ne_bytes([
        mask[0], mask[1], mask[2], mask[3], mask[0], mask[1], mask[2], mask[3],
    ]);
    let (chunks, rest) = payload.as_chunks_mut::<8>();
    for chunk in chunks {
        *chunk = (u64::from_ne_bytes(*chunk) ^ mask64).to_ne_bytes();
    }
    for (i, byte) in rest.iter_mut().enumerate() {
        *byte ^= mask[i & 3];
    }
}

#[cfg(test)]
mod tests {
    use super::unmask_in_place;

    #[test]
    fn unmask_in_place_matches_byte_loop_across_alignment_lengths() {
        let mask = [0x37, 0xFA, 0x21, 0x3D];
        for len in 0..=19 {
            let orig: Vec<u8> = (0..len).map(|i| (i * 31 + 7) as u8).collect();
            let mut expected = orig.clone();
            for (i, b) in expected.iter_mut().enumerate() {
                *b ^= mask[i & 3];
            }
            let mut actual = orig;
            unmask_in_place(&mut actual, mask);
            assert_eq!(actual, expected, "length {len}");
        }
    }
}
