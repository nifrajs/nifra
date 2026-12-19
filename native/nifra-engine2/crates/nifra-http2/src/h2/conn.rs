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
    connect_streams: U32Set,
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
        self.flow.remove_stream(stream_id);
        self.protocol_open.remove(&stream_id);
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

    /// Streams whose parked response bytes drained since the last call (writers may resume).
    pub fn take_drained(&mut self) -> Vec<u32> {
        if !self.flow.has_pending_events() {
            return Vec::new();
        }
        for sid in self.flow.take_completed() {
            self.protocol_open.remove(&sid);
        }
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
        if stream_id <= self.last_stream_id {
            return Err(ERR_PROTOCOL_ERROR);
        }
        self.last_stream_id = stream_id;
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
            self.protocol_open.insert(stream_id);
            self.emit(out_events, stream_id, stream);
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
