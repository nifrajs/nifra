//! RFC 9113 HTTP/2 connection state machine (allocated strictly on demand for H2 connections).

use std::collections::HashMap;

use crate::h1::ParseLimits;

use super::flow::{DataOutcome, FlowControl};
use super::frame::{
    write_goaway, write_headers_block, write_ping_ack, write_rst_stream,
    write_settings, write_settings_ack, write_window_update, FrameHeader, CLIENT_PREFACE,
    DEFAULT_MAX_FRAME_SIZE, ERR_COMPRESSION_ERROR, ERR_FRAME_SIZE_ERROR, ERR_NO_ERROR,
    ERR_PROTOCOL_ERROR, ERR_REFUSED_STREAM, FLAG_ACK, FLAG_END_HEADERS, FLAG_END_STREAM, FLAG_PRIORITY,
    FRAME_HEADER_LEN, MAX_ALLOWED_FRAME_SIZE,
    SETTINGS_HEADER_TABLE_SIZE, SETTINGS_INITIAL_WINDOW_SIZE, SETTINGS_MAX_CONCURRENT_STREAMS,
    SETTINGS_MAX_FRAME_SIZE,
    TYPE_CONTINUATION, TYPE_DATA, TYPE_GOAWAY, TYPE_HEADERS, TYPE_PING, TYPE_PRIORITY,
    TYPE_PUSH_PROMISE, TYPE_RST_STREAM, TYPE_SETTINGS, TYPE_WINDOW_UPDATE,
};
use super::hpack::{encode_response_headers, HpackDecoder};
use super::stream::{build_partial_stream, into_h2_request, strip_padding, H2Event, PartialStream};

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
    limits: ParseLimits,
    decoder: HpackDecoder,
    peer_max_frame_size: usize,
    last_stream_id: u32,
    streams: HashMap<u32, PartialStream>,
    continuation: Option<HeaderContinuation>,
    hpack_scratch: Vec<u8>,
    flow: FlowControl,
    /// Requests already handed to the application and not yet answered (set by the caller).
    dispatched_open: usize,
    /// The peer set HEADER_TABLE_SIZE, so the next header block must open with a table size update.
    announce_table_size: bool,
    /// Requests emitted during the current `feed` call.
    emitted: usize,
}

impl H2Conn {
    pub fn new(limits: ParseLimits) -> Self {
        Self {
            preface_done: false,
            closing: false,
            limits,
            decoder: HpackDecoder::new(4096),
            peer_max_frame_size: DEFAULT_MAX_FRAME_SIZE,
            last_stream_id: 0,
            streams: HashMap::new(),
            continuation: None,
            hpack_scratch: Vec::with_capacity(256),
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

    /// Streams whose parked response bytes drained since the last call (writers may resume).
    pub fn take_drained(&mut self) -> Vec<u32> {
        self.flow.take_drained()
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
                    (SETTINGS_MAX_CONCURRENT_STREAMS, MAX_CONCURRENT_STREAMS as u32),
                    (SETTINGS_INITIAL_WINDOW_SIZE, 262_144),
                    (SETTINGS_MAX_FRAME_SIZE, DEFAULT_MAX_FRAME_SIZE as u32),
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
                if hdr.stream_id != 0 { return Err(ERR_PROTOCOL_ERROR); }
                if payload.len() != 8 { return Err(ERR_FRAME_SIZE_ERROR); }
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
                    write_rst_stream(out_reply, hdr.stream_id, ERR_PROTOCOL_ERROR);
                    return Ok(());
                }
                self.flow.on_window_update(hdr.stream_id, inc, self.peer_max_frame_size, out_reply);
                Ok(())
            }
            TYPE_PRIORITY => {
                if hdr.stream_id == 0 || payload.len() != 5 { return Err(ERR_FRAME_SIZE_ERROR); }
                Ok(())
            }
            TYPE_RST_STREAM => {
                if hdr.stream_id == 0 { return Err(ERR_PROTOCOL_ERROR); }
                if payload.len() != 4 { return Err(ERR_FRAME_SIZE_ERROR); }
                self.streams.remove(&hdr.stream_id);
                self.flow.remove_stream(hdr.stream_id);
                out_events.push(H2Event::Reset(hdr.stream_id));
                Ok(())
            }
            TYPE_GOAWAY => {
                if hdr.stream_id != 0 || payload.len() < 8 { return Err(ERR_PROTOCOL_ERROR); }
                self.closing = true;
                Ok(())
            }
            TYPE_PUSH_PROMISE => Err(ERR_PROTOCOL_ERROR),
            TYPE_HEADERS => self.handle_headers(hdr, payload, out_events, out_reply),
            TYPE_CONTINUATION => self.handle_continuation(hdr, payload, out_events, out_reply),
            TYPE_DATA => self.handle_data(hdr, payload, out_events, out_reply),
            _ => Ok(()),
        }
    }

    fn handle_settings(
        &mut self,
        hdr: FrameHeader,
        payload: &[u8],
        out_reply: &mut Vec<u8>,
    ) -> Result<(), u32> {
        if hdr.stream_id != 0 { return Err(ERR_PROTOCOL_ERROR); }
        if (hdr.flags & FLAG_ACK) != 0 {
            return if payload.is_empty() {
                Ok(())
            } else {
                Err(ERR_FRAME_SIZE_ERROR)
            };
        }
        if !payload.len().is_multiple_of(6) { return Err(ERR_FRAME_SIZE_ERROR); }
        for chunk in payload.as_chunks::<6>().0 {
            let id = u16::from_be_bytes([chunk[0], chunk[1]]);
            let val = u32::from_be_bytes([chunk[2], chunk[3], chunk[4], chunk[5]]);
            match id {
                // The peer's HEADER_TABLE_SIZE bounds our encoder, which never indexes, so it must
                // not touch the decoder table (that one is sized by what we advertise). RFC 7541
                // 4.2 still obliges us to acknowledge it with a size update in our next block.
                SETTINGS_HEADER_TABLE_SIZE => self.announce_table_size = true,
                SETTINGS_MAX_FRAME_SIZE => {
                    let sz = val as usize;
                    if !(DEFAULT_MAX_FRAME_SIZE..=MAX_ALLOWED_FRAME_SIZE).contains(&sz) {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                    self.peer_max_frame_size = sz;
                }
                SETTINGS_INITIAL_WINDOW_SIZE => {
                    if val > 0x7FFF_FFFF { return Err(ERR_PROTOCOL_ERROR); }
                    self.flow.on_initial_window_change(val);
                }
                _ => {}
            }
        }
        write_settings_ack(out_reply);
        Ok(())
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
            if slice.len() > self.limits.max_header_bytes {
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
        if cont.buf.len() + payload.len() > self.limits.max_header_bytes {
            return Err(ERR_COMPRESSION_ERROR);
        }
        cont.buf.extend_from_slice(payload);
        if (hdr.flags & FLAG_END_HEADERS) != 0 {
            self.finish_headers(cont.stream_id, &cont.buf, cont.end_stream, out_events, out_reply)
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
        let headers = self
            .decoder
            .decode(block, self.limits.max_headers)
            .map_err(|_| ERR_COMPRESSION_ERROR)?;
        if let Some(stream) = self.streams.remove(&stream_id) {
            if end_stream {
                self.emit(out_events, stream_id, stream);
            } else {
                self.streams.insert(stream_id, stream);
            }
            return Ok(());
        }
        if stream_id <= self.last_stream_id {
            return Err(ERR_PROTOCOL_ERROR);
        }
        self.last_stream_id = stream_id;
        if self.streams.len() + self.dispatched_open + self.emitted >= MAX_CONCURRENT_STREAMS {
            write_rst_stream(out_reply, stream_id, ERR_REFUSED_STREAM);
            return Ok(());
        }
        let stream = build_partial_stream(&headers)?;
        if end_stream {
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
        if hdr.stream_id == 0 { return Err(ERR_PROTOCOL_ERROR); }
        let data = strip_padding(payload, hdr.flags)?;
        if !payload.is_empty() {
            let inc = payload.len() as u32;
            write_window_update(out_reply, 0, inc);
            write_window_update(out_reply, hdr.stream_id, inc);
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
                self.emit(out_events, hdr.stream_id, done);
            }
        }
        Ok(())
    }

    fn emit(&mut self, out_events: &mut Vec<H2Event>, stream_id: u32, stream: PartialStream) {
        self.emitted += 1;
        out_events.push(H2Event::Request(into_h2_request(stream_id, stream)));
    }

    /// Encode a complete HTTP/2 response (HEADERS + optional DATA frames) into `out`.
    pub fn encode_response(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        body: &[u8],
        out: &mut Vec<u8>,
    ) {
        self.encode_head(stream_id, status, headers, body.is_empty(), out);
        if !body.is_empty() {
            let _ = self
                .flow
                .write_data(stream_id, body, true, self.peer_max_frame_size, out);
        }
    }

    /// Encode HTTP/2 response HEADERS frame (for streaming or 1xx informational).
    pub fn encode_head(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        end_stream: bool,
        out: &mut Vec<u8>,
    ) {
        self.hpack_scratch.clear();
        if std::mem::take(&mut self.announce_table_size) {
            // Dynamic Table Size Update to 0: this encoder never uses the dynamic table.
            self.hpack_scratch.push(0x20);
        }
        encode_response_headers(status, headers, &mut self.hpack_scratch);
        write_headers_block(
            out,
            stream_id,
            &self.hpack_scratch,
            end_stream,
            self.peer_max_frame_size,
        );
    }

    pub fn encode_data(
        &mut self,
        stream_id: u32,
        chunk: &[u8],
        end_stream: bool,
        out: &mut Vec<u8>,
    ) -> DataOutcome {
        self.flow
            .write_data(stream_id, chunk, end_stream, self.peer_max_frame_size, out)
    }

    /// Refuse a stream the application cannot take (`REFUSED_STREAM`: safe for the peer to retry).
    pub fn encode_refused(&mut self, stream_id: u32, out: &mut Vec<u8>) {
        write_rst_stream(out, stream_id, ERR_REFUSED_STREAM);
    }

    pub fn encode_rst(&mut self, stream_id: u32, out: &mut Vec<u8>) {
        self.flow.remove_stream(stream_id);
        write_rst_stream(out, stream_id, ERR_NO_ERROR);
    }
}
