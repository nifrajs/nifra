//! RFC 9113 + RFC 8441 HTTP/2 connection state machine (allocated strictly on demand for H2).

use crate::h1::ParseLimits;

use super::flow::FlowControl;
use super::frame::{
    write_goaway, write_ping_ack, write_rst_stream, write_settings, write_window_update,
    FrameHeader, CLIENT_PREFACE, DEFAULT_MAX_FRAME_SIZE, ERR_COMPRESSION_ERROR,
    ERR_FLOW_CONTROL_ERROR, ERR_FRAME_SIZE_ERROR, ERR_NO_ERROR, ERR_PROTOCOL_ERROR,
    ERR_REFUSED_STREAM, FLAG_ACK, FLAG_END_HEADERS, FLAG_END_STREAM, FLAG_PRIORITY,
    FRAME_HEADER_LEN, SETTINGS_ENABLE_CONNECT_PROTOCOL, SETTINGS_INITIAL_WINDOW_SIZE,
    SETTINGS_MAX_CONCURRENT_STREAMS, SETTINGS_MAX_FRAME_SIZE, TYPE_CONTINUATION, TYPE_DATA,
    TYPE_GOAWAY, TYPE_HEADERS, TYPE_PING, TYPE_PRIORITY, TYPE_PUSH_PROMISE, TYPE_RST_STREAM,
    TYPE_SETTINGS, TYPE_WINDOW_UPDATE,
};
use super::hpack::HpackDecoder;
use super::stream::{
    append_trailers, build_partial_stream, into_h2_request, strip_padding, validate_content_length,
    H2Event, PartialStream,
};
use super::{U32Map, U32Set};

/// Concurrent streams the server allows per connection (advertised in `SETTINGS`).
pub const MAX_CONCURRENT_STREAMS: usize = 128;
const MAX_TIMED_OUT_STREAMS: usize = 512;

struct HeaderContinuation {
    stream_id: u32,
    end_stream: bool,
    buf: Vec<u8>,
}

/// Per-connection HTTP/2 state machine.
pub struct H2Conn {
    preface_done: bool,
    closing: bool,
    peer_goaway: bool,
    limits: ParseLimits,
    decoder: HpackDecoder,
    pub(super) peer_max_frame_size: usize,
    last_stream_id: u32,
    streams: U32Map<PartialStream>,
    pub(super) protocol_open: U32Set,
    pub(super) connect_streams: U32Set,
    timed_out_streams: U32Set,
    timed_out_order: std::collections::VecDeque<u32>,
    continuation: Option<HeaderContinuation>,
    pub(super) hpack_scratch: Vec<u8>,
    headers_scratch: Vec<(String, String)>,
    pub(super) flow: FlowControl,
    /// Requests already handed to the application and not yet answered (set by the caller).
    dispatched_open: usize,
    /// The peer set HEADER_TABLE_SIZE, so the next header block must open with a table size update.
    pub(super) announce_table_size: bool,
    /// Requests emitted during the current `feed` call.
    emitted: usize,
}

impl H2Conn {
    pub fn new(limits: ParseLimits) -> Self {
        Self {
            preface_done: false,
            closing: false,
            peer_goaway: false,
            limits,
            decoder: HpackDecoder::new(4096),
            peer_max_frame_size: DEFAULT_MAX_FRAME_SIZE,
            last_stream_id: 0,
            streams: U32Map::default(),
            protocol_open: U32Set::default(),
            connect_streams: U32Set::default(),
            timed_out_streams: U32Set::default(),
            timed_out_order: std::collections::VecDeque::new(),
            continuation: None,
            hpack_scratch: Vec::with_capacity(256),
            headers_scratch: Vec::with_capacity(16),
            flow: FlowControl::default(),
            dispatched_open: 0,
            announce_table_size: false,
            emitted: 0,
        }
    }

    /// Tell the connection how many requests the application is still answering, so new streams
    /// beyond `MAX_CONCURRENT_STREAMS` are refused.
    pub fn set_dispatched_open(&mut self, open: usize) {
        self.dispatched_open = open;
    }

    /// Streams whose response `END_STREAM` has not yet left the flow-control queue or been reset.
    pub fn protocol_open_len(&self) -> usize {
        self.protocol_open.len()
    }

    /// Streams currently waiting for request body / trailing headers.
    pub fn receiving_len(&self) -> usize {
        self.streams.len()
    }

    /// Whether `stream_id` is currently waiting for request body / trailing headers (O(1)).
    #[inline]
    pub fn is_receiving_stream(&self, stream_id: u32) -> bool {
        self.streams.contains_key(&stream_id)
    }

    /// Zero-allocation iterator over stream IDs currently waiting for request body / trailers.
    #[inline]
    pub fn receiving_stream_ids_iter(&self) -> impl Iterator<Item = u32> + '_ {
        self.streams.keys().copied()
    }

    /// IDs of streams currently waiting for request body / trailing headers.
    pub fn receiving_stream_ids(&self) -> Vec<u32> {
        self.streams.keys().copied().collect()
    }

    /// Cancel an incomplete inbound stream on request timeout without closing the connection.
    pub fn reset_timed_out_stream(&mut self, stream_id: u32, out_reply: &mut Vec<u8>) -> bool {
        if self.streams.remove(&stream_id).is_none() {
            return false;
        }
        if self.timed_out_streams.insert(stream_id) {
            self.timed_out_order.push_back(stream_id);
            while self.timed_out_streams.len() > MAX_TIMED_OUT_STREAMS {
                if let Some(oldest) = self.timed_out_order.pop_front() {
                    self.timed_out_streams.remove(&oldest);
                } else {
                    break;
                }
            }
        }
        self.flow.remove_stream(stream_id);
        self.protocol_open.remove(&stream_id);
        self.connect_streams.remove(&stream_id);
        write_rst_stream(out_reply, stream_id, ERR_NO_ERROR);
        true
    }

    /// Bytes currently parked in HTTP/2 outbound flow-control queues.
    pub fn queued_output_bytes(&self) -> usize {
        self.flow.queued_bytes()
    }

    /// Whether the peer sent a `GOAWAY` frame.
    pub fn peer_goaway(&self) -> bool {
        self.peer_goaway
    }

    /// Fast check for whether any parked stream drained or completed since the last `take_drained`.
    #[inline]
    pub fn has_drained_or_completed(&self) -> bool {
        self.flow.has_pending_events()
    }

    /// Reap streams whose terminal DATA finished draining so admission sees freed slots immediately.
    pub(super) fn reap_completed(&mut self) {
        if !self.flow.has_pending_events() {
            return;
        }
        for sid in self.flow.take_completed() {
            self.protocol_open.remove(&sid);
            self.connect_streams.remove(&sid);
        }
    }

    /// Streams whose parked response bytes drained since the last call (writers may resume).
    pub fn take_drained(&mut self) -> Vec<u32> {
        if !self.flow.has_pending_events() {
            return Vec::new();
        }
        self.reap_completed();
        self.flow.take_drained()
    }

    pub(super) fn flush_ready_trailers(&mut self, out: &mut Vec<u8>) {
        if !self.flow.has_ready_trailers() {
            return;
        }
        let ready = self.flow.take_ready_trailers();
        for (sid, trailers) in ready {
            let refs: Vec<(&str, &str)> = trailers
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_str()))
                .collect();
            self.encode_trailers(sid, &refs, out);
        }
    }

    pub fn peer_max_frame_size(&self) -> usize {
        self.peer_max_frame_size
    }

    /// Feed inbound bytes; returns `(consumed_bytes, should_close_after_write)`.
    pub fn feed(
        &mut self,
        input: &[u8],
        out_events: &mut Vec<H2Event>,
        out_reply: &mut Vec<u8>,
    ) -> (usize, bool) {
        let mut pos = 0usize;
        self.emitted = 0;

        if !self.preface_done {
            if input.len() < CLIENT_PREFACE.len() {
                if !CLIENT_PREFACE.starts_with(input) {
                    write_goaway(out_reply, 0, ERR_PROTOCOL_ERROR);
                    return (input.len(), true);
                }
                return (0, false);
            }
            if &input[..CLIENT_PREFACE.len()] != CLIENT_PREFACE {
                write_goaway(out_reply, 0, ERR_PROTOCOL_ERROR);
                return (input.len(), true);
            }
            pos = CLIENT_PREFACE.len();
            self.preface_done = true;
            write_settings(
                out_reply,
                &[
                    (
                        SETTINGS_MAX_CONCURRENT_STREAMS,
                        MAX_CONCURRENT_STREAMS as u32,
                    ),
                    (SETTINGS_INITIAL_WINDOW_SIZE, 262_144),
                    (SETTINGS_MAX_FRAME_SIZE, DEFAULT_MAX_FRAME_SIZE as u32),
                    (SETTINGS_ENABLE_CONNECT_PROTOCOL, 1),
                ],
            );
            write_window_update(out_reply, 0, 262_144 - 65_535);
        }

        while pos + FRAME_HEADER_LEN <= input.len() {
            let Some(hdr) = FrameHeader::parse(&input[pos..]) else {
                break;
            };
            if hdr.length > DEFAULT_MAX_FRAME_SIZE {
                write_goaway(out_reply, self.last_stream_id, ERR_FRAME_SIZE_ERROR);
                return (pos, true);
            }
            let frame_end = pos + FRAME_HEADER_LEN + hdr.length;
            if frame_end > input.len() {
                break;
            }
            let payload = &input[pos + FRAME_HEADER_LEN..frame_end];
            pos = frame_end;

            if let Some(cont) = &self.continuation {
                if hdr.frame_type != TYPE_CONTINUATION || hdr.stream_id != cont.stream_id {
                    write_goaway(out_reply, self.last_stream_id, ERR_PROTOCOL_ERROR);
                    return (pos, true);
                }
            }

            if let Err(code) = self.handle_frame(hdr, payload, out_events, out_reply) {
                write_goaway(out_reply, self.last_stream_id, code);
                return (pos, true);
            }
            if self.closing {
                return (pos, true);
            }
        }
        (pos, false)
    }

    fn handle_frame(
        &mut self,
        hdr: FrameHeader,
        payload: &[u8],
        out_events: &mut Vec<H2Event>,
        out_reply: &mut Vec<u8>,
    ) -> Result<(), u32> {
        match hdr.frame_type {
            TYPE_SETTINGS => self.handle_settings(hdr, payload, out_reply),
            TYPE_PING => {
                if hdr.stream_id != 0 {
                    return Err(ERR_PROTOCOL_ERROR);
                }
                if payload.len() != 8 {
                    return Err(ERR_FRAME_SIZE_ERROR);
                }
                if (hdr.flags & FLAG_ACK) == 0 {
                    let opaque: [u8; 8] = payload.try_into().unwrap_or([0; 8]);
                    write_ping_ack(out_reply, &opaque);
                }
                Ok(())
            }
            TYPE_WINDOW_UPDATE => {
                if payload.len() != 4 {
                    return Err(ERR_FRAME_SIZE_ERROR);
                }
                let inc = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]])
                    & 0x7FFF_FFFF;
                if inc == 0 {
                    if hdr.stream_id == 0 {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                    self.reset_stream(hdr.stream_id, ERR_PROTOCOL_ERROR, out_events, out_reply);
                    return Ok(());
                }
                if !self.flow.on_window_update(
                    hdr.stream_id,
                    inc,
                    self.peer_max_frame_size,
                    out_reply,
                )? {
                    self.reset_stream(hdr.stream_id, ERR_FLOW_CONTROL_ERROR, out_events, out_reply);
                } else {
                    self.flush_ready_trailers(out_reply);
                    self.reap_completed();
                }
                Ok(())
            }
            TYPE_PRIORITY => {
                if hdr.stream_id == 0 || payload.len() != 5 {
                    return Err(ERR_FRAME_SIZE_ERROR);
                }
                Ok(())
            }
            TYPE_RST_STREAM => {
                if hdr.stream_id == 0 {
                    return Err(ERR_PROTOCOL_ERROR);
                }
                if payload.len() != 4 {
                    return Err(ERR_FRAME_SIZE_ERROR);
                }
                self.retire_stream(hdr.stream_id, out_events);
                Ok(())
            }
            TYPE_GOAWAY => {
                if hdr.stream_id != 0 || payload.len() < 8 {
                    return Err(ERR_PROTOCOL_ERROR);
                }
                let err_code = u32::from_be_bytes([payload[4], payload[5], payload[6], payload[7]]);
                self.peer_goaway = true;
                if err_code != ERR_NO_ERROR {
                    self.closing = true;
                }
                Ok(())
            }
            TYPE_PUSH_PROMISE => Err(ERR_PROTOCOL_ERROR),
            TYPE_HEADERS => self.handle_headers(hdr, payload, out_events, out_reply),
            TYPE_CONTINUATION => self.handle_continuation(hdr, payload, out_events, out_reply),
            TYPE_DATA => self.handle_data(hdr, payload, out_events, out_reply),
            _ => Ok(()),
        }
    }

    fn reset_stream(
        &mut self,
        stream_id: u32,
        code: u32,
        out_events: &mut Vec<H2Event>,
        out_reply: &mut Vec<u8>,
    ) {
        write_rst_stream(out_reply, stream_id, code);
        self.retire_stream(stream_id, out_events);
    }

    fn retire_stream(&mut self, stream_id: u32, out_events: &mut Vec<H2Event>) {
        self.streams.remove(&stream_id);
        self.timed_out_streams.remove(&stream_id);
        self.connect_streams.remove(&stream_id);
        self.flow.remove_stream(stream_id);
        if self.protocol_open.remove(&stream_id) {
            if self.emitted > 0 {
                self.emitted -= 1;
            } else {
                self.dispatched_open = self.dispatched_open.saturating_sub(1);
            }
        }
        out_events.push(H2Event::Reset(stream_id));
    }

    fn handle_headers(
        &mut self,
        hdr: FrameHeader,
        payload: &[u8],
        out_events: &mut Vec<H2Event>,
        out_reply: &mut Vec<u8>,
    ) -> Result<(), u32> {
        if hdr.stream_id == 0 || (hdr.stream_id & 1) == 0 {
            return Err(ERR_PROTOCOL_ERROR);
        }
        let mut slice = strip_padding(payload, hdr.flags)?;
        if (hdr.flags & FLAG_PRIORITY) != 0 {
            if slice.len() < 5 {
                return Err(ERR_FRAME_SIZE_ERROR);
            }
            slice = &slice[5..];
        }
        let end_stream = (hdr.flags & FLAG_END_STREAM) != 0;
        if (hdr.flags & FLAG_END_HEADERS) != 0 {
            self.finish_headers(hdr.stream_id, slice, end_stream, out_events, out_reply)
        } else {
            if self.limits.max_header_bytes > 0 && slice.len() > self.limits.max_header_bytes {
                return Err(ERR_COMPRESSION_ERROR);
            }
            self.continuation = Some(HeaderContinuation {
                stream_id: hdr.stream_id,
                end_stream,
                buf: slice.to_vec(),
            });
            Ok(())
        }
    }

    fn handle_continuation(
        &mut self,
        hdr: FrameHeader,
        payload: &[u8],
        out_events: &mut Vec<H2Event>,
        out_reply: &mut Vec<u8>,
    ) -> Result<(), u32> {
        let Some(mut cont) = self.continuation.take() else {
            return Err(ERR_PROTOCOL_ERROR);
        };
        if self.limits.max_header_bytes > 0
            && cont.buf.len() + payload.len() > self.limits.max_header_bytes
        {
            return Err(ERR_COMPRESSION_ERROR);
        }
        cont.buf.extend_from_slice(payload);
        if (hdr.flags & FLAG_END_HEADERS) != 0 {
            self.finish_headers(
                cont.stream_id,
                &cont.buf,
                cont.end_stream,
                out_events,
                out_reply,
            )
        } else {
            self.continuation = Some(cont);
            Ok(())
        }
    }

    fn finish_headers(
        &mut self,
        stream_id: u32,
        block: &[u8],
        end_stream: bool,
        out_events: &mut Vec<H2Event>,
        out_reply: &mut Vec<u8>,
    ) -> Result<(), u32> {
        self.decoder
            .decode_into(
                block,
                self.limits.max_headers,
                self.limits.max_header_bytes,
                &mut self.headers_scratch,
            )
            .map_err(|_| ERR_COMPRESSION_ERROR)?;
        if let Some(mut stream) = self.streams.remove(&stream_id) {
            if !end_stream {
                return Err(ERR_PROTOCOL_ERROR);
            }
            append_trailers(&mut stream, &mut self.headers_scratch)?;
            if let Err(code) = validate_content_length(&stream) {
                self.reset_stream(stream_id, code, out_events, out_reply);
                return Ok(());
            }
            self.protocol_open.insert(stream_id);
            self.emit(out_events, stream_id, stream);
            return Ok(());
        }
        if self.timed_out_streams.contains(&stream_id) {
            if end_stream {
                self.timed_out_streams.remove(&stream_id);
            }
            return Ok(());
        }
        if stream_id <= self.last_stream_id {
            return Err(ERR_PROTOCOL_ERROR);
        }
        self.last_stream_id = stream_id;
        self.reap_completed();
        if self.peer_goaway
            || self.streams.len()
                + self
                    .protocol_open
                    .len()
                    .max(self.dispatched_open + self.emitted)
                >= MAX_CONCURRENT_STREAMS
        {
            write_rst_stream(out_reply, stream_id, ERR_REFUSED_STREAM);
            return Ok(());
        }
        let stream = build_partial_stream(&mut self.headers_scratch, self.limits.max_uri_size)?;
        self.flow.register_stream(stream_id);
        if end_stream {
            if let Err(code) = validate_content_length(&stream) {
                self.reset_stream(stream_id, code, out_events, out_reply);
                return Ok(());
            }
            let is_connect = stream.method == "CONNECT";
            self.protocol_open.insert(stream_id);
            self.emit(out_events, stream_id, stream);
            if is_connect {
                out_events.push(H2Event::ConnectClose(stream_id));
            }
        } else if stream.method == "CONNECT" {
            self.connect_streams.insert(stream_id);
            self.protocol_open.insert(stream_id);
            self.emit(out_events, stream_id, stream);
        } else {
            self.streams.insert(stream_id, stream);
        }
        Ok(())
    }

    fn handle_data(
        &mut self,
        hdr: FrameHeader,
        payload: &[u8],
        out_events: &mut Vec<H2Event>,
        out_reply: &mut Vec<u8>,
    ) -> Result<(), u32> {
        if hdr.stream_id == 0 {
            return Err(ERR_PROTOCOL_ERROR);
        }
        let data = strip_padding(payload, hdr.flags)?;
        if !payload.is_empty() {
            let inc = payload.len() as u32;
            write_window_update(out_reply, 0, inc);
            write_window_update(out_reply, hdr.stream_id, inc);
        }
        if self.connect_streams.contains(&hdr.stream_id) {
            if !data.is_empty() {
                out_events.push(H2Event::ConnectData(hdr.stream_id, data.to_vec()));
            }
            if (hdr.flags & FLAG_END_STREAM) != 0 {
                self.connect_streams.remove(&hdr.stream_id);
                out_events.push(H2Event::ConnectClose(hdr.stream_id));
            }
            return Ok(());
        }
        let Some(stream) = self.streams.get_mut(&hdr.stream_id) else {
            if (hdr.flags & FLAG_END_STREAM) != 0 {
                self.timed_out_streams.remove(&hdr.stream_id);
            }
            return Ok(());
        };
        if !stream.over_max_body {
            if stream.body.len() + data.len() > self.limits.max_body_size {
                stream.over_max_body = true;
                stream.body.clear();
            } else {
                stream.body.extend_from_slice(data);
            }
        }
        if (hdr.flags & FLAG_END_STREAM) != 0 {
            if let Some(done) = self.streams.remove(&hdr.stream_id) {
                if let Err(code) = validate_content_length(&done) {
                    self.reset_stream(hdr.stream_id, code, out_events, out_reply);
                    return Ok(());
                }
                self.protocol_open.insert(hdr.stream_id);
                self.emit(out_events, hdr.stream_id, done);
            }
        }
        Ok(())
    }

    fn emit(&mut self, out_events: &mut Vec<H2Event>, stream_id: u32, stream: PartialStream) {
        self.emitted += 1;
        out_events.push(H2Event::Request(into_h2_request(stream_id, stream)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::h2::frame::write_frame_header;

    fn h2_frame(frame_type: u8, flags: u8, stream_id: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(FRAME_HEADER_LEN + payload.len());
        write_frame_header(&mut out, payload.len(), frame_type, flags, stream_id);
        out.extend_from_slice(payload);
        out
    }

    fn post_headers_block() -> Vec<u8> {
        // :method POST (index 3), :scheme http (index 6), :path / (index 4), :authority localhost
        let mut block = vec![0x83, 0x86, 0x84, 0x01, 9];
        block.extend_from_slice(b"localhost");
        block
    }

    fn get_headers_block() -> Vec<u8> {
        // :method GET (index 2), :scheme http (index 6), :path / (index 4), :authority localhost
        let mut block = vec![0x82, 0x86, 0x84, 0x01, 9];
        block.extend_from_slice(b"localhost");
        block
    }

    #[test]
    fn late_trailers_on_timed_out_stream_keep_conn_and_hpack_alive() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut events = Vec::new();
        let mut reply = Vec::new();

        let mut init = CLIENT_PREFACE.to_vec();
        init.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &post_headers_block(),
        ));
        let (_, close) = conn.feed(&init, &mut events, &mut reply);
        assert!(!close);
        assert!(conn.is_receiving_stream(1));

        reply.clear();
        assert!(conn.reset_timed_out_stream(1, &mut reply));
        assert!(!conn.is_receiving_stream(1));

        // Peer sends late trailers on stream 1 with literal-with-incremental-indexing (0x40),
        // split across HEADERS + CONTINUATION, then a new stream 3 referencing dynamic index 62.
        let mut trailer_block = vec![0x40, 6];
        trailer_block.extend_from_slice(b"x-late");
        trailer_block.push(3);
        trailer_block.extend_from_slice(b"val");

        let mut next_block = get_headers_block();
        next_block.push(0x80 | 62); // dynamic table index 62 ("x-late: val")

        let mut wire = Vec::new();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_STREAM,
            1,
            &trailer_block[..4],
        ));
        wire.extend_from_slice(&h2_frame(
            TYPE_CONTINUATION,
            FLAG_END_HEADERS,
            1,
            &trailer_block[4..],
        ));
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &next_block,
        ));

        events.clear();
        reply.clear();
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close, "late trailers on timed-out stream must not GOAWAY");
        assert_eq!(events.len(), 1);
        match &events[0] {
            H2Event::Request(req) => {
                assert_eq!(req.stream_id, 3);
                assert!(
                    req.raw_head
                        .windows(b"x-late: val".len())
                        .any(|w| w == b"x-late: val"),
                    "HPACK dynamic table must stay synchronized across discarded trailers"
                );
            }
            other => panic!("expected Request for stream 3, got {other:?}"),
        }
    }

    #[test]
    fn settings_window_drain_frees_stream_slot_before_same_feed_headers() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut events = Vec::new();
        let mut reply = Vec::new();

        // Preface + peer SETTINGS INITIAL_WINDOW_SIZE = 0 so responses park in flow control.
        let mut init = CLIENT_PREFACE.to_vec();
        let mut settings_zero = Vec::new();
        write_settings(&mut settings_zero, &[(SETTINGS_INITIAL_WINDOW_SIZE, 0)]);
        init.extend_from_slice(&settings_zero);
        let (_, close) = conn.feed(&init, &mut events, &mut reply);
        assert!(!close);

        // Open MAX_CONCURRENT_STREAMS (128) GET streams and encode parked responses for all of them.
        let hdrs = get_headers_block();
        let mut req_wire = Vec::new();
        for i in 0..MAX_CONCURRENT_STREAMS {
            let sid = (i as u32) * 2 + 1;
            req_wire.extend_from_slice(&h2_frame(
                TYPE_HEADERS,
                FLAG_END_HEADERS | FLAG_END_STREAM,
                sid,
                &hdrs,
            ));
        }
        events.clear();
        reply.clear();
        let (_, close) = conn.feed(&req_wire, &mut events, &mut reply);
        assert!(!close);
        assert_eq!(events.len(), MAX_CONCURRENT_STREAMS);
        conn.set_dispatched_open(0);
        for i in 0..MAX_CONCURRENT_STREAMS {
            let sid = (i as u32) * 2 + 1;
            conn.encode_response(sid, 200, &[], b"ok", &mut reply);
        }
        assert_eq!(conn.protocol_open_len(), MAX_CONCURRENT_STREAMS);

        // In the SAME feed() call, peer raises INITIAL_WINDOW_SIZE to drain all 128 responses
        // and opens stream 257 immediately after.
        let mut burst = Vec::new();
        write_settings(&mut burst, &[(SETTINGS_INITIAL_WINDOW_SIZE, 65_535)]);
        let next_sid = (MAX_CONCURRENT_STREAMS as u32) * 2 + 1;
        burst.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            next_sid,
            &hdrs,
        ));
        events.clear();
        reply.clear();
        let (_, close) = conn.feed(&burst, &mut events, &mut reply);
        assert!(!close);
        assert_eq!(
            events.len(),
            1,
            "stream {next_sid} must be admitted after same-feed SETTINGS drain"
        );
        match &events[0] {
            H2Event::Request(req) => assert_eq!(req.stream_id, next_sid),
            other => panic!("expected Request for stream {next_sid}, got {other:?}"),
        }
    }
}
