//! RFC 9113 + RFC 8441 HTTP/2 connection state machine (allocated strictly on demand for H2).

use crate::h1::ParseLimits;

use super::flow::{FlowControl, DEFAULT_MAX_SEND_BUFFER};
use super::frame::{
    parse_priority_field_value, write_goaway, write_ping, write_ping_ack, write_rst_stream,
    write_settings, write_window_update, FrameHeader, CLIENT_PREFACE, DEFAULT_MAX_FRAME_SIZE,
    ERR_COMPRESSION_ERROR, ERR_ENHANCE_YOUR_CALM, ERR_FLOW_CONTROL_ERROR, ERR_FRAME_SIZE_ERROR,
    ERR_NO_ERROR, ERR_PROTOCOL_ERROR, ERR_REFUSED_STREAM, ERR_STREAM_CLOSED, FLAG_ACK,
    FLAG_END_HEADERS, FLAG_END_STREAM, FLAG_PRIORITY, FRAME_HEADER_LEN, MAX_ALLOWED_FRAME_SIZE,
    SETTINGS_ENABLE_CONNECT_PROTOCOL, SETTINGS_HEADER_TABLE_SIZE, SETTINGS_INITIAL_WINDOW_SIZE,
    SETTINGS_MAX_CONCURRENT_STREAMS, SETTINGS_MAX_FRAME_SIZE, SETTINGS_MAX_HEADER_LIST_SIZE,
    SETTINGS_NO_RFC7540_PRIORITIES, TYPE_CONTINUATION, TYPE_DATA, TYPE_GOAWAY, TYPE_HEADERS,
    TYPE_PING, TYPE_PRIORITY, TYPE_PRIORITY_UPDATE, TYPE_PUSH_PROMISE, TYPE_RST_STREAM,
    TYPE_SETTINGS, TYPE_WINDOW_UPDATE,
};
use super::hpack::{HpackDecoder, HpackEncoder};
use super::stream::{
    append_trailers, build_partial_stream, into_h2_request, strip_padding, validate_content_length,
    validate_trailers, H2Event, PartialStream,
};
use super::{U32Map, U32Set};

/// Concurrent streams the server allows per connection (advertised in `SETTINGS`).
pub const MAX_CONCURRENT_STREAMS: usize = 128;
const MAX_TIMED_OUT_STREAMS: usize = 512;
/// Maximum `CONTINUATION` frames allowed in a single header block (CVE-2024-27316).
const MAX_CONTINUATION_FRAMES: u32 = 16;
/// Maximum `RST_STREAM` burst not offset by completed responses or drained over time (CVE-2023-44487).
const MAX_RST_BURST: u32 = 200;
/// Maximum control/empty-frame flood without intervening completed responses.
const MAX_CTRL_FLOOD: u32 = 500;

/// Configurable HTTP/2 connection parameters (RFC 9113 SETTINGS + keepalive + send buffer).
#[derive(Clone, Copy, Debug)]
pub struct H2Config {
    pub max_concurrent_streams: usize,
    pub initial_window_size: u32,
    pub connection_window_size: u32,
    pub max_frame_size: usize,
    pub header_table_size: usize,
    pub max_header_list_size: usize,
    pub max_send_buffer: usize,
    pub ping_interval_ms: u64,
    pub ping_timeout_ms: u64,
}

impl Default for H2Config {
    fn default() -> Self {
        Self {
            max_concurrent_streams: MAX_CONCURRENT_STREAMS,
            initial_window_size: 262_144,
            connection_window_size: 262_144,
            max_frame_size: DEFAULT_MAX_FRAME_SIZE,
            header_table_size: 4096,
            max_header_list_size: 64 * 1024,
            max_send_buffer: DEFAULT_MAX_SEND_BUFFER,
            ping_interval_ms: 0,
            ping_timeout_ms: 10_000,
        }
    }
}

impl H2Config {
    fn sanitized(self) -> Self {
        Self {
            max_concurrent_streams: self
                .max_concurrent_streams
                .clamp(1, super::flow::MAX_TRACKED_STREAMS),
            initial_window_size: self.initial_window_size.clamp(16_384, 0x7FFF_FFFF),
            connection_window_size: self.connection_window_size.clamp(65_535, 0x7FFF_FFFF),
            max_frame_size: self
                .max_frame_size
                .clamp(DEFAULT_MAX_FRAME_SIZE, MAX_ALLOWED_FRAME_SIZE),
            header_table_size: self.header_table_size.min(65_536),
            max_header_list_size: self.max_header_list_size.max(1024),
            max_send_buffer: self.max_send_buffer.max(16 * 1024),
            ping_interval_ms: self.ping_interval_ms,
            ping_timeout_ms: self.ping_timeout_ms.max(1_000),
        }
    }
}

struct HeaderContinuation {
    stream_id: u32,
    end_stream: bool,
    frames: u32,
    buf: Vec<u8>,
}

struct StreamingStream {
    declared_content_length: Option<u64>,
    received_bytes: u64,
    paused: bool,
    deferred_window: u32,
    /// Receive credit left for this stream: advertised minus received plus replenished.
    recv_window: i64,
}

/// One flood-counter step drains this many milliseconds of idle time (20 events per second).
const FLOOD_DRAIN_MS: u64 = 50;

/// Leaky counter for flood defenses: each event adds one and the level drains at a steady rate, so
/// a connection that only stays open (keepalive PINGs, an occasional cancelled stream) never
/// accumulates toward its cap, while a burst still reaches it at once.
#[derive(Clone, Copy, Debug, Default)]
struct FloodBucket {
    level: u32,
    drained_at_ms: u64,
}

impl FloodBucket {
    fn drain(&mut self, now_ms: u64) {
        if self.level == 0 {
            self.drained_at_ms = now_ms;
            return;
        }
        let steps = now_ms.saturating_sub(self.drained_at_ms) / FLOOD_DRAIN_MS;
        if steps > 0 {
            self.level = self
                .level
                .saturating_sub(u32::try_from(steps).unwrap_or(u32::MAX));
            self.drained_at_ms = self.drained_at_ms.saturating_add(steps * FLOOD_DRAIN_MS);
        }
    }

    /// Records one event and reports whether the level now exceeds `cap`.
    fn add(&mut self, now_ms: u64, cap: u32) -> bool {
        self.drain(now_ms);
        self.level = self.level.saturating_add(1);
        self.level > cap
    }

    fn credit(&mut self, events: u32) {
        self.level = self.level.saturating_sub(events);
    }
}

fn flood_clock_ms() -> u64 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    u64::try_from(
        START
            .get_or_init(std::time::Instant::now)
            .elapsed()
            .as_millis(),
    )
    .unwrap_or(u64::MAX)
}

/// Per-connection HTTP/2 state machine.
/// How a frame for a stream without receive state is to be answered.
enum LateFrame {
    /// Never opened by the peer, or an even id: a connection error.
    Idle,
    /// Reset by this side: what is already in flight is discarded.
    Discarded,
    /// The peer finished sending while the response is still open: a stream error.
    HalfClosed,
    /// Opened and finished earlier.
    Closed,
}

pub struct H2Conn {
    preface_done: bool,
    closing: bool,
    peer_goaway: bool,
    limits: ParseLimits,
    config: H2Config,
    decoder: HpackDecoder,
    pub(super) encoder: HpackEncoder,
    pub(super) peer_max_frame_size: usize,
    last_stream_id: u32,
    streams: U32Map<PartialStream>,
    streaming_streams: U32Map<StreamingStream>,
    pub(super) protocol_open: U32Set,
    pub(super) connect_streams: U32Set,
    paused_connect_streams: U32Map<u32>,
    /// CONNECT streams whose local half already ended; they stay open until the peer finishes.
    connect_send_done: U32Set,
    /// Receive credit left for each accepted CONNECT stream.
    connect_recv_window: U32Map<i64>,
    timed_out_streams: U32Set,
    timed_out_order: std::collections::VecDeque<u32>,
    continuation: Option<HeaderContinuation>,
    pub(super) hpack_scratch: Vec<u8>,
    headers_scratch: Vec<(String, String)>,
    pub(super) flow: FlowControl,
    /// Requests already handed to the application and not yet answered (set by the caller).
    dispatched_open: usize,
    /// Requests emitted during the current `feed` call.
    emitted: usize,
    /// `RST_STREAM` frames not yet drained or offset by completed responses (Rapid Reset defense).
    rst_burst: FloodBucket,
    /// Control / empty DATA frames not yet drained or offset by completed responses (flood defense).
    ctrl_flood: FloodBucket,
    /// Cached loop tick in milliseconds; avoids calling `clock_ms` per control frame when nonzero.
    cached_now_ms: u64,
    clock_ms: fn() -> u64,
    /// Server-initiated PING keepalive state.
    last_ping_sent_ms: u64,
    ping_pending: Option<(u64, [u8; 8])>,
    ping_seq: u64,
    /// The peer acknowledged our SETTINGS, so the limits they carry now bind it.
    local_settings_acked: bool,
}

/// The HPACK table size every peer starts with until it sees our SETTINGS.
const DEFAULT_HEADER_TABLE_SIZE: usize = 4096;
/// The flow-control window every stream starts with until the peer acknowledges our SETTINGS.
const DEFAULT_INITIAL_WINDOW: i64 = 65_535;

impl H2Conn {
    pub fn new(limits: ParseLimits) -> Self {
        Self::with_config(limits, H2Config::default())
    }

    pub fn with_config(limits: ParseLimits, config: H2Config) -> Self {
        let cfg = config.sanitized();
        let mut flow = FlowControl::default();
        flow.set_max_send_buffer(cfg.max_send_buffer);
        Self {
            preface_done: false,
            closing: false,
            peer_goaway: false,
            limits,
            config: cfg,
            decoder: HpackDecoder::new(cfg.header_table_size.max(DEFAULT_HEADER_TABLE_SIZE)),
            encoder: HpackEncoder::new(cfg.header_table_size),
            peer_max_frame_size: DEFAULT_MAX_FRAME_SIZE,
            last_stream_id: 0,
            streams: U32Map::default(),
            streaming_streams: U32Map::default(),
            protocol_open: U32Set::default(),
            connect_streams: U32Set::default(),
            paused_connect_streams: U32Map::default(),
            connect_send_done: U32Set::default(),
            connect_recv_window: U32Map::default(),
            timed_out_streams: U32Set::default(),
            timed_out_order: std::collections::VecDeque::new(),
            continuation: None,
            hpack_scratch: Vec::with_capacity(256),
            headers_scratch: Vec::with_capacity(16),
            flow,
            dispatched_open: 0,
            emitted: 0,
            rst_burst: FloodBucket::default(),
            ctrl_flood: FloodBucket::default(),
            cached_now_ms: 0,
            clock_ms: flood_clock_ms,
            last_ping_sent_ms: 0,
            ping_pending: None,
            ping_seq: 0,
            local_settings_acked: false,
        }
    }

    /// Periodic keepalive check: sends server `PING` after `ping_interval_ms` of idle time and
    /// returns `true` (emitting `GOAWAY`) if an outstanding `PING` goes unacknowledged past `ping_timeout_ms`.
    /// Update the cached monotonic loop timestamp used by flood defenses.
    #[inline]
    pub fn set_cached_now_ms(&mut self, now_ms: u64) {
        self.cached_now_ms = now_ms;
    }

    /// Return the cached monotonic loop timestamp (`0` before the first loop tick).
    #[inline]
    pub fn cached_now_ms(&self) -> u64 {
        self.cached_now_ms
    }

    /// Return the cached monotonic loop timestamp, falling back to `clock_ms` before the first tick.
    #[inline]
    pub fn now_ms(&self) -> u64 {
        if self.cached_now_ms != 0 {
            self.cached_now_ms
        } else {
            (self.clock_ms)()
        }
    }

    /// Close the connection with `GOAWAY` when a sent `PING` has gone unacknowledged past the timeout.
    /// Safe to call while output is queued: it only checks an already-sent `PING`. `stalled_ms` is how
    /// long output has been continuously queued (`u64::MAX` when nothing is queued).
    pub fn expire_ping(&mut self, now_ms: u64, stalled_ms: u64, out_reply: &mut Vec<u8>) -> bool {
        self.cached_now_ms = now_ms;
        let Some((sent_ms, _)) = self.ping_pending else {
            return false;
        };
        let timeout = self.config.ping_timeout_ms;
        // The PING is timed from when it was encoded; while output is queued it may still sit
        // unsent behind it, so the connection must also have been blocked for the whole timeout.
        if self.closing || now_ms.saturating_sub(sent_ms) < timeout || stalled_ms < timeout {
            return false;
        }
        write_goaway(out_reply, self.last_stream_id, ERR_NO_ERROR);
        self.closing = true;
        true
    }

    pub fn tick_keepalive(
        &mut self,
        now_ms: u64,
        last_active_ms: u64,
        out_reply: &mut Vec<u8>,
    ) -> bool {
        self.cached_now_ms = now_ms;
        if self.config.ping_interval_ms == 0 || !self.preface_done || self.closing {
            return false;
        }
        if self.ping_pending.is_some() {
            return self.expire_ping(now_ms, u64::MAX, out_reply);
        }
        let ref_ms = last_active_ms.max(self.last_ping_sent_ms);
        if now_ms.saturating_sub(ref_ms) >= self.config.ping_interval_ms {
            self.ping_seq = self.ping_seq.wrapping_add(1);
            let opaque = self.ping_seq.to_be_bytes();
            write_ping(out_reply, &opaque);
            self.ping_pending = Some((now_ms, opaque));
            self.last_ping_sent_ms = now_ms;
        }
        false
    }

    /// Pause inbound `WINDOW_UPDATE` replenishment for a streaming request body.
    pub fn pause_stream_body(&mut self, stream_id: u32) -> bool {
        let Some(st) = self.streaming_streams.get_mut(&stream_id) else {
            return false;
        };
        st.paused = true;
        true
    }

    /// Resume inbound `WINDOW_UPDATE` replenishment for a streaming request body.
    pub fn resume_stream_body(&mut self, stream_id: u32, out_reply: &mut Vec<u8>) -> bool {
        let Some(st) = self.streaming_streams.get_mut(&stream_id) else {
            return false;
        };
        st.paused = false;
        let deferred = std::mem::take(&mut st.deferred_window);
        if deferred > 0 {
            st.recv_window += i64::from(deferred);
            write_window_update(out_reply, stream_id, deferred);
        }
        true
    }

    /// Whether `stream_id` is still open for inbound CONNECT tunnel DATA.
    #[inline]
    pub fn is_connect_stream(&self, stream_id: u32) -> bool {
        self.connect_streams.contains(&stream_id)
    }

    /// Pause inbound `WINDOW_UPDATE` replenishment for an accepted H2 CONNECT tunnel.
    pub fn pause_connect_stream(&mut self, stream_id: u32) -> bool {
        if !self.connect_streams.contains(&stream_id) {
            return false;
        }
        self.paused_connect_streams.entry(stream_id).or_insert(0);
        true
    }

    /// Resume inbound `WINDOW_UPDATE` replenishment for an accepted H2 CONNECT tunnel.
    pub fn resume_connect_stream(&mut self, stream_id: u32, out_reply: &mut Vec<u8>) -> bool {
        let Some(deferred) = self.paused_connect_streams.remove(&stream_id) else {
            return false;
        };
        if deferred > 0 && self.connect_streams.contains(&stream_id) {
            if let Some(window) = self.connect_recv_window.get_mut(&stream_id) {
                *window += i64::from(deferred);
            }
            write_window_update(out_reply, stream_id, deferred);
        }
        true
    }

    /// Cap bytes parked in outbound HTTP/2 flow-control queues. The cap is never lifted: values
    /// below 16 KiB, including 0, are raised to 16 KiB so a stalled peer cannot grow it without bound.
    pub fn set_max_send_buffer(&mut self, max_bytes: usize) {
        self.flow.set_max_send_buffer(max_bytes);
    }

    #[inline]
    pub(super) fn on_response_complete(&mut self) {
        self.rst_burst.credit(1);
        self.ctrl_flood.credit(8);
    }

    #[inline]
    fn bump_ctrl_flood(&mut self) -> Result<(), u32> {
        if self.ctrl_flood.add(self.now_ms(), MAX_CTRL_FLOOD) {
            return Err(ERR_ENHANCE_YOUR_CALM);
        }
        Ok(())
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

    fn remove_timed_out(&mut self, stream_id: u32) {
        if self.timed_out_streams.remove(&stream_id) {
            self.timed_out_order.retain(|&id| id != stream_id);
        }
    }

    /// The stream whose header block is still open (HEADERS or CONTINUATION without
    /// `END_HEADERS`). Its fragments are held here, so the transport buffer looks empty.
    pub fn pending_header_block(&self) -> Option<u32> {
        self.continuation.as_ref().map(|c| c.stream_id)
    }

    /// Streams currently waiting for request body / trailing headers.
    pub fn receiving_len(&self) -> usize {
        self.streams.len() + self.streaming_streams.len()
    }

    /// Whether `stream_id` is currently waiting for request body / trailing headers (O(1)).
    #[inline]
    pub fn is_receiving_stream(&self, stream_id: u32) -> bool {
        self.streams.contains_key(&stream_id) || self.streaming_streams.contains_key(&stream_id)
    }

    /// Zero-allocation iterator over stream IDs currently waiting for request body / trailers.
    #[inline]
    pub fn receiving_stream_ids_iter(&self) -> impl Iterator<Item = u32> + '_ {
        self.streams
            .keys()
            .chain(self.streaming_streams.keys())
            .copied()
    }

    /// IDs of streams currently waiting for request body / trailing headers.
    pub fn receiving_stream_ids(&self) -> Vec<u32> {
        self.receiving_stream_ids_iter().collect()
    }

    /// Cancel an incomplete inbound stream on request timeout without closing the connection.
    pub fn reset_timed_out_stream(&mut self, stream_id: u32, out_reply: &mut Vec<u8>) -> bool {
        let removed_buf = self.streams.remove(&stream_id).is_some();
        let removed_stream = self.streaming_streams.remove(&stream_id).is_some();
        if !removed_buf && !removed_stream {
            return false;
        }
        self.mark_timed_out(stream_id);
        self.flow.remove_stream(stream_id);
        self.protocol_open.remove(&stream_id);
        self.drop_connect_state(stream_id);
        write_rst_stream(out_reply, stream_id, ERR_NO_ERROR);
        true
    }

    /// Where a stream stands when a frame arrives for it and it has no receive state (RFC 9113 5.1).
    /// Every handler asks here, so HEADERS and DATA answer a late frame the same way.
    fn late_frame(&self, stream_id: u32) -> LateFrame {
        if self.timed_out_streams.contains(&stream_id) {
            LateFrame::Discarded
        } else if (stream_id & 1) == 0 || stream_id > self.last_stream_id {
            LateFrame::Idle
        } else if self.protocol_open.contains(&stream_id) {
            LateFrame::HalfClosed
        } else {
            LateFrame::Closed
        }
    }

    /// Remember a stream this side reset so its late frames are discarded, bounded to the newest entries.
    fn mark_timed_out(&mut self, stream_id: u32) {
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
    }

    /// Credit a new stream starts with: until the peer acknowledges our SETTINGS it still sends
    /// against the default window, even when we advertised less.
    fn initial_recv_window(&self) -> i64 {
        let configured = i64::from(self.config.initial_window_size);
        if self.local_settings_acked {
            configured
        } else {
            configured.max(DEFAULT_INITIAL_WINDOW)
        }
    }

    /// Our SETTINGS took effect at the peer: enforce a smaller header table and receive window.
    pub(super) fn on_local_settings_acked(&mut self) {
        if self.local_settings_acked {
            return;
        }
        self.local_settings_acked = true;
        self.decoder.set_local_limit(self.config.header_table_size);
        let configured = i64::from(self.config.initial_window_size);
        if configured < DEFAULT_INITIAL_WINDOW {
            let delta = DEFAULT_INITIAL_WINDOW - configured;
            for window in self.connect_recv_window.values_mut() {
                *window -= delta;
            }
            for st in self.streaming_streams.values_mut() {
                st.recv_window -= delta;
            }
        }
    }

    fn drop_connect_state(&mut self, stream_id: u32) {
        self.connect_streams.remove(&stream_id);
        self.paused_connect_streams.remove(&stream_id);
        self.connect_send_done.remove(&stream_id);
        self.connect_recv_window.remove(&stream_id);
    }

    /// The response side of `stream_id` finished. A CONNECT tunnel stays registered until the peer
    /// also finishes; every other stream is done.
    pub(super) fn finish_local_send(&mut self, stream_id: u32) {
        if self.connect_streams.contains(&stream_id) {
            self.connect_send_done.insert(stream_id);
        } else {
            self.protocol_open.remove(&stream_id);
        }
    }

    /// A CONNECT answered with anything but 1xx or 2xx never becomes a tunnel: stop delivering its
    /// inbound data as tunnel input.
    pub(super) fn settle_connect_status(&mut self, stream_id: u32, status: u16) {
        if !(100..300).contains(&status) {
            self.drop_connect_state(stream_id);
        }
    }

    /// This side reset `stream_id`: drop its receive state so it frees its admission slot, and keep
    /// a bounded record so the peer's in-flight frames are discarded instead of failing the connection.
    pub(super) fn retire_receive_state(&mut self, stream_id: u32) {
        let had_receive = self.streams.remove(&stream_id).is_some()
            | self.streaming_streams.remove(&stream_id).is_some();
        if had_receive || self.connect_streams.contains(&stream_id) {
            self.mark_timed_out(stream_id);
        }
        self.drop_connect_state(stream_id);
    }

    /// Bytes currently parked in HTTP/2 outbound flow-control queues.
    pub fn queued_output_bytes(&self) -> usize {
        self.flow.queued_bytes()
    }

    /// Bytes of `stream_id` alone parked in outbound flow-control queues.
    #[inline]
    pub fn stream_queued_output_bytes(&self, stream_id: u32) -> usize {
        self.flow.stream_queued_bytes(stream_id)
    }

    /// Whether `stream_id` currently has outbound DATA queued behind flow control.
    #[inline]
    pub fn has_queued_data(&self, stream_id: u32) -> bool {
        self.flow.has_queued_data(stream_id)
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
            self.finish_local_send(sid);
            self.on_response_complete();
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
                        SETTINGS_HEADER_TABLE_SIZE,
                        self.config.header_table_size as u32,
                    ),
                    (
                        SETTINGS_MAX_CONCURRENT_STREAMS,
                        self.config.max_concurrent_streams as u32,
                    ),
                    (
                        SETTINGS_INITIAL_WINDOW_SIZE,
                        self.config.initial_window_size,
                    ),
                    (SETTINGS_MAX_FRAME_SIZE, self.config.max_frame_size as u32),
                    (
                        SETTINGS_MAX_HEADER_LIST_SIZE,
                        u32::try_from(self.config.max_header_list_size).unwrap_or(u32::MAX),
                    ),
                    (SETTINGS_ENABLE_CONNECT_PROTOCOL, 1),
                    (SETTINGS_NO_RFC7540_PRIORITIES, 1),
                ],
            );
            let conn_inc = self.config.connection_window_size.saturating_sub(65_535);
            if conn_inc > 0 {
                write_window_update(out_reply, 0, conn_inc);
            }
        }

        while pos + FRAME_HEADER_LEN <= input.len() {
            let Some(hdr) = FrameHeader::parse(&input[pos..]) else {
                break;
            };
            if hdr.length > self.config.max_frame_size {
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
            TYPE_SETTINGS => {
                if (hdr.flags & FLAG_ACK) == 0 {
                    self.bump_ctrl_flood()?;
                }
                self.handle_settings(hdr, payload, out_reply)
            }
            TYPE_PING => {
                if hdr.stream_id != 0 {
                    return Err(ERR_PROTOCOL_ERROR);
                }
                if payload.len() != 8 {
                    return Err(ERR_FRAME_SIZE_ERROR);
                }
                if (hdr.flags & FLAG_ACK) == 0 {
                    self.bump_ctrl_flood()?;
                    let opaque: [u8; 8] = payload.try_into().unwrap_or([0; 8]);
                    write_ping_ack(out_reply, &opaque);
                } else if let Some((_, expected)) = self.ping_pending {
                    if payload == expected {
                        self.ping_pending = None;
                    }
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
                if inc < 64 && self.flow.queued_bytes() == 0 {
                    self.bump_ctrl_flood()?;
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
                self.bump_ctrl_flood()?;
                Ok(())
            }
            TYPE_PRIORITY_UPDATE => {
                if hdr.stream_id != 0 {
                    return Err(ERR_PROTOCOL_ERROR);
                }
                if payload.len() < 4 {
                    return Err(ERR_FRAME_SIZE_ERROR);
                }
                self.bump_ctrl_flood()?;
                let prioritized_id =
                    u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]])
                        & 0x7FFF_FFFF;
                if prioritized_id == 0 {
                    return Err(ERR_PROTOCOL_ERROR);
                }
                let prio = parse_priority_field_value(&payload[4..]);
                if let Some(partial) = self.streams.get_mut(&prioritized_id) {
                    partial.priority = prio;
                }
                self.flow.set_stream_priority(prioritized_id, prio);
                Ok(())
            }
            TYPE_RST_STREAM => {
                if hdr.stream_id == 0 {
                    return Err(ERR_PROTOCOL_ERROR);
                }
                if payload.len() != 4 {
                    return Err(ERR_FRAME_SIZE_ERROR);
                }
                if self.rst_burst.add(self.now_ms(), MAX_RST_BURST) {
                    return Err(ERR_ENHANCE_YOUR_CALM);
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
        // The peer may already have frames for this stream in flight (trailers, DATA): keep a
        // bounded record so they are discarded instead of failing the connection.
        self.mark_timed_out(stream_id);
    }

    fn retire_stream(&mut self, stream_id: u32, out_events: &mut Vec<H2Event>) {
        self.streams.remove(&stream_id);
        self.streaming_streams.remove(&stream_id);
        self.remove_timed_out(stream_id);
        self.drop_connect_state(stream_id);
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
            let max_encoded = self
                .limits
                .max_header_bytes
                .saturating_mul(2)
                .max(16 * 1024);
            if self.limits.max_header_bytes > 0 && slice.len() > max_encoded {
                return Err(ERR_COMPRESSION_ERROR);
            }
            self.continuation = Some(HeaderContinuation {
                stream_id: hdr.stream_id,
                end_stream,
                frames: 0,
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
        cont.frames = cont.frames.saturating_add(1);
        if cont.frames > MAX_CONTINUATION_FRAMES {
            return Err(ERR_ENHANCE_YOUR_CALM);
        }
        let max_encoded = self
            .limits
            .max_header_bytes
            .saturating_mul(2)
            .max(16 * 1024);
        if self.limits.max_header_bytes > 0 && cont.buf.len() + payload.len() > max_encoded {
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
        // RFC 9113 §6.5.2: header list size is the sum of (name + value octets + 32).
        let list_size = self
            .decoder
            .last_octets()
            .saturating_add(self.headers_scratch.len().saturating_mul(32));
        if list_size > self.config.max_header_list_size {
            if self.timed_out_streams.contains(&stream_id) {
                if end_stream {
                    self.remove_timed_out(stream_id);
                }
                return Ok(());
            }
            if stream_id > self.last_stream_id
                && !self.streams.contains_key(&stream_id)
                && !self.streaming_streams.contains_key(&stream_id)
            {
                self.last_stream_id = stream_id;
            }
            self.reset_stream(stream_id, ERR_ENHANCE_YOUR_CALM, out_events, out_reply);
            if !end_stream {
                self.mark_timed_out(stream_id);
            }
            return Ok(());
        }
        if let Some(mut stream) = self.streams.remove(&stream_id) {
            if !end_stream {
                self.reset_stream(stream_id, ERR_PROTOCOL_ERROR, out_events, out_reply);
                return Ok(());
            }
            if let Err(code) = append_trailers(&mut stream, &mut self.headers_scratch) {
                self.reset_stream(stream_id, code, out_events, out_reply);
                return Ok(());
            }
            if let Err(code) = validate_content_length(&stream) {
                self.reset_stream(stream_id, code, out_events, out_reply);
                return Ok(());
            }
            self.protocol_open.insert(stream_id);
            self.emit(out_events, stream_id, stream);
            return Ok(());
        }
        if let Some(st) = self.streaming_streams.remove(&stream_id) {
            if !end_stream {
                self.reset_stream(stream_id, ERR_PROTOCOL_ERROR, out_events, out_reply);
                return Ok(());
            }
            if let Err(code) = validate_trailers(&self.headers_scratch) {
                self.reset_stream(stream_id, code, out_events, out_reply);
                return Ok(());
            }
            if let Some(declared) = st.declared_content_length {
                if declared != st.received_bytes {
                    self.reset_stream(stream_id, ERR_PROTOCOL_ERROR, out_events, out_reply);
                    return Ok(());
                }
            }
            if !self.headers_scratch.is_empty() {
                let trailers = std::mem::take(&mut self.headers_scratch);
                out_events.push(H2Event::BodyTrailers {
                    stream_id,
                    trailers,
                });
            }
            out_events.push(H2Event::BodyChunk {
                stream_id,
                data: Vec::new(),
                end_stream: true,
            });
            return Ok(());
        }
        if self.timed_out_streams.contains(&stream_id) {
            if end_stream {
                self.remove_timed_out(stream_id);
            }
            return Ok(());
        }
        if stream_id <= self.last_stream_id {
            // The peer already finished this stream but the response is still open: that is its
            // mistake alone. Any other id at or below the last one is a connection error.
            if matches!(self.late_frame(stream_id), LateFrame::HalfClosed) {
                self.reset_stream(stream_id, ERR_STREAM_CLOSED, out_events, out_reply);
                return Ok(());
            }
            return Err(ERR_PROTOCOL_ERROR);
        }
        self.last_stream_id = stream_id;
        self.reap_completed();
        let streaming_orphans = if self.streaming_streams.is_empty() {
            0
        } else {
            self.streaming_streams
                .keys()
                .filter(|sid| !self.protocol_open.contains(sid))
                .count()
        };
        if self.peer_goaway
            || self.streams.len()
                + streaming_orphans
                + self
                    .protocol_open
                    .len()
                    .max(self.dispatched_open + self.emitted)
                >= self.config.max_concurrent_streams
        {
            write_rst_stream(out_reply, stream_id, ERR_REFUSED_STREAM);
            if !end_stream {
                // The peer's frames for this stream are already in flight.
                self.mark_timed_out(stream_id);
            }
            return Ok(());
        }
        let stream = match build_partial_stream(&mut self.headers_scratch, self.limits.max_uri_size)
        {
            Ok(s) => s,
            Err(code) => {
                self.reset_stream(stream_id, code, out_events, out_reply);
                return Ok(());
            }
        };
        self.flow
            .register_stream_with_priority(stream_id, stream.priority);
        if !end_stream && stream.expect_continue && stream.method != "CONNECT" {
            self.encode_head(stream_id, 100, &[], false, out_reply);
        }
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
            self.connect_recv_window
                .insert(stream_id, self.initial_recv_window());
            self.protocol_open.insert(stream_id);
            self.emit(out_events, stream_id, stream);
        } else if self.limits.stream_body {
            self.streaming_streams.insert(
                stream_id,
                StreamingStream {
                    declared_content_length: stream.declared_content_length,
                    received_bytes: 0,
                    paused: false,
                    deferred_window: 0,
                    recv_window: self.initial_recv_window(),
                },
            );
            self.protocol_open.insert(stream_id);
            self.emitted += 1;
            out_events.push(H2Event::HeadStream(into_h2_request(stream_id, stream)));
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
        if data.is_empty() && (hdr.flags & FLAG_END_STREAM) == 0 {
            self.bump_ctrl_flood()?;
        }
        if let Some(st) = self.streaming_streams.get_mut(&hdr.stream_id) {
            let end_stream = (hdr.flags & FLAG_END_STREAM) != 0;
            // Credit is spent by the whole frame, padding included; a peer past it broke flow control.
            // A frame that spends nothing (an empty END_STREAM) cannot overdraw a window that a
            // SETTINGS change already pushed below zero (RFC 9113 6.9.1).
            st.recv_window -= payload.len() as i64;
            if st.recv_window < 0 && !payload.is_empty() {
                self.reset_stream(hdr.stream_id, ERR_FLOW_CONTROL_ERROR, out_events, out_reply);
                return Ok(());
            }
            if !payload.is_empty() {
                let inc = payload.len() as u32;
                // Always replenish connection window so one paused stream never stalls others.
                write_window_update(out_reply, 0, inc);
                if !end_stream {
                    if st.paused {
                        st.deferred_window = st.deferred_window.saturating_add(inc);
                    } else {
                        st.recv_window += i64::from(inc);
                        write_window_update(out_reply, hdr.stream_id, inc);
                    }
                }
            }
            // A raw streamed body is bounded by flow control and by whoever reads it, not by the
            // buffered-body limit.
            st.received_bytes = st.received_bytes.saturating_add(data.len() as u64);
            if end_stream {
                let done = self.streaming_streams.remove(&hdr.stream_id);
                if let Some(done) = done {
                    if let Some(declared) = done.declared_content_length {
                        if declared != done.received_bytes {
                            self.reset_stream(
                                hdr.stream_id,
                                ERR_PROTOCOL_ERROR,
                                out_events,
                                out_reply,
                            );
                            return Ok(());
                        }
                    }
                }
            }
            if !data.is_empty() || end_stream {
                out_events.push(H2Event::BodyChunk {
                    stream_id: hdr.stream_id,
                    data: data.to_vec(),
                    end_stream,
                });
            }
            return Ok(());
        }
        if self.connect_streams.contains(&hdr.stream_id) {
            let end_stream = (hdr.flags & FLAG_END_STREAM) != 0;
            let spent = payload.len() as i64;
            let window = self.connect_recv_window.entry(hdr.stream_id).or_insert(0);
            *window -= spent;
            if *window < 0 && spent > 0 {
                // The peer sent past the credit it holds, for example while the tunnel is paused.
                self.reset_stream(hdr.stream_id, ERR_FLOW_CONTROL_ERROR, out_events, out_reply);
                out_events.push(H2Event::ConnectClose(hdr.stream_id));
                return Ok(());
            }
            if !payload.is_empty() {
                let inc = payload.len() as u32;
                write_window_update(out_reply, 0, inc);
                if !end_stream {
                    if let Some(deferred) = self.paused_connect_streams.get_mut(&hdr.stream_id) {
                        *deferred = deferred.saturating_add(inc);
                    } else {
                        *window += i64::from(inc);
                        write_window_update(out_reply, hdr.stream_id, inc);
                    }
                }
            }
            if !data.is_empty() {
                out_events.push(H2Event::ConnectData(hdr.stream_id, data.to_vec()));
            }
            if end_stream {
                // Both halves are done once the local send already finished: free the slot.
                if self.connect_send_done.contains(&hdr.stream_id) {
                    self.protocol_open.remove(&hdr.stream_id);
                }
                self.drop_connect_state(hdr.stream_id);
                out_events.push(H2Event::ConnectClose(hdr.stream_id));
            }
            return Ok(());
        }
        let end_stream = (hdr.flags & FLAG_END_STREAM) != 0;
        let Some(stream) = self.streams.get_mut(&hdr.stream_id) else {
            let late = self.late_frame(hdr.stream_id);
            if matches!(late, LateFrame::Idle) {
                return Err(ERR_PROTOCOL_ERROR);
            }
            // The frame still spent connection credit: give it back.
            if !payload.is_empty() {
                write_window_update(out_reply, 0, payload.len() as u32);
            }
            match late {
                LateFrame::Discarded => {
                    if end_stream {
                        self.remove_timed_out(hdr.stream_id);
                    }
                }
                // Retiring the stream also drops its queued response, so a later WINDOW_UPDATE
                // cannot send DATA after the reset.
                _ => self.reset_stream(hdr.stream_id, ERR_STREAM_CLOSED, out_events, out_reply),
            }
            return Ok(());
        };
        if !payload.is_empty() {
            let inc = payload.len() as u32;
            write_window_update(out_reply, 0, inc);
            if !end_stream {
                write_window_update(out_reply, hdr.stream_id, inc);
            }
        }
        let body_dropped = stream.over_max_body && stream.body.is_empty();
        if !body_dropped {
            let hard_cap = self
                .limits
                .max_body_size
                .saturating_add(self.limits.oversize_window);
            let next_len = stream.body.len().saturating_add(data.len());
            if next_len > hard_cap {
                stream.over_max_body = true;
                stream.body.clear();
            } else {
                stream.body.extend_from_slice(data);
                if next_len > self.limits.max_body_size {
                    stream.over_max_body = true;
                }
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
    use crate::h2::frame::{
        write_frame_header, SETTINGS_ENABLE_PUSH, SETTINGS_INITIAL_WINDOW_SIZE,
    };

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

    fn extract_goaway_code(reply: &[u8]) -> Option<u32> {
        let mut pos = 0;
        while pos + FRAME_HEADER_LEN <= reply.len() {
            let hdr = FrameHeader::parse(&reply[pos..])?;
            let end = pos + FRAME_HEADER_LEN + hdr.length;
            if end > reply.len() {
                return None;
            }
            if hdr.frame_type == TYPE_GOAWAY && hdr.length >= 8 {
                let p = &reply[pos + FRAME_HEADER_LEN..end];
                return Some(u32::from_be_bytes([p[4], p[5], p[6], p[7]]));
            }
            pos = end;
        }
        None
    }

    #[test]
    fn rapid_reset_burst_closes_with_enhance_your_calm() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let hdrs = get_headers_block();

        let mut wire = CLIENT_PREFACE.to_vec();
        for i in 0..=(MAX_RST_BURST as usize) {
            let sid = (i as u32) * 2 + 1;
            wire.extend_from_slice(&h2_frame(
                TYPE_HEADERS,
                FLAG_END_HEADERS | FLAG_END_STREAM,
                sid,
                &hdrs,
            ));
            wire.extend_from_slice(&h2_frame(TYPE_RST_STREAM, 0, sid, &0u32.to_be_bytes()));
        }
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(close, "Rapid Reset burst must close connection");
        assert_eq!(extract_goaway_code(&reply), Some(ERR_ENHANCE_YOUR_CALM));
    }

    #[test]
    fn continuation_flood_closes_with_enhance_your_calm() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(TYPE_HEADERS, FLAG_END_STREAM, 1, &[]));
        for _ in 0..=(MAX_CONTINUATION_FRAMES as usize) {
            wire.extend_from_slice(&h2_frame(TYPE_CONTINUATION, 0, 1, &[]));
        }
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(close, "CONTINUATION flood must close connection");
        assert_eq!(extract_goaway_code(&reply), Some(ERR_ENHANCE_YOUR_CALM));
    }

    #[test]
    fn control_frame_flood_closes_with_enhance_your_calm() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let mut wire = CLIENT_PREFACE.to_vec();
        for _ in 0..=(MAX_CTRL_FLOOD as usize) {
            wire.extend_from_slice(&h2_frame(TYPE_PING, 0, 0, &[1, 2, 3, 4, 5, 6, 7, 8]));
        }
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(close, "PING flood must close connection");
        assert_eq!(extract_goaway_code(&reply), Some(ERR_ENHANCE_YOUR_CALM));
    }

    #[test]
    fn queued_output_is_accounted_per_stream() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut init = CLIENT_PREFACE.to_vec();
        write_settings(&mut init, &[(SETTINGS_INITIAL_WINDOW_SIZE, 0)]);
        for sid in [1, 3] {
            init.extend_from_slice(&h2_frame(
                TYPE_HEADERS,
                FLAG_END_HEADERS | FLAG_END_STREAM,
                sid,
                &get_headers_block(),
            ));
        }
        conn.feed(&init, &mut events, &mut reply);
        conn.encode_data(1, &[b'x'; 1024], false, &mut reply);
        assert_eq!(conn.stream_queued_output_bytes(1), 1024);
        assert_eq!(conn.stream_queued_output_bytes(3), 0);
        assert_eq!(conn.queued_output_bytes(), 1024);
    }

    #[test]
    fn max_send_buffer_overflow_resets_stream_with_enhance_your_calm() {
        let mut conn = H2Conn::new(ParseLimits::default());
        conn.set_max_send_buffer(16 * 1024);
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let mut init = CLIENT_PREFACE.to_vec();
        write_settings(&mut init, &[(SETTINGS_INITIAL_WINDOW_SIZE, 0)]);
        init.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers_block(),
        ));
        let (_, close) = conn.feed(&init, &mut events, &mut reply);
        assert!(!close);

        reply.clear();
        conn.encode_response(1, 200, &[], &vec![b'x'; 16 * 1024 + 64], &mut reply);
        assert_eq!(conn.queued_output_bytes(), 0);
        assert_eq!(conn.protocol_open_len(), 0);
        // Verify RST_STREAM(ENHANCE_YOUR_CALM) was emitted.
        let mut pos = 0;
        let mut saw_rst = None;
        while pos + FRAME_HEADER_LEN <= reply.len() {
            let hdr = FrameHeader::parse(&reply[pos..]).unwrap();
            let end = pos + FRAME_HEADER_LEN + hdr.length;
            if hdr.frame_type == TYPE_RST_STREAM && hdr.stream_id == 1 && hdr.length == 4 {
                let p = &reply[pos + FRAME_HEADER_LEN..end];
                saw_rst = Some(u32::from_be_bytes([p[0], p[1], p[2], p[3]]));
            }
            pos = end;
        }
        assert_eq!(saw_rst, Some(ERR_ENHANCE_YOUR_CALM));
    }

    #[test]
    fn h2_oversize_window_retains_within_window_and_drops_above_cap() {
        let limits = ParseLimits {
            max_body_size: 10,
            oversize_window: 5,
            ..ParseLimits::default()
        };
        let mut conn = H2Conn::new(limits);
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let mut wire = CLIENT_PREFACE.to_vec();
        // Stream 1: 12 bytes (between 10 and 15) -> retained with over_max_body = true.
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &post_headers_block(),
        ));
        wire.extend_from_slice(&h2_frame(TYPE_DATA, FLAG_END_STREAM, 1, b"0123456789ab"));
        // Stream 3: 16 bytes (above hard_cap 15) -> dropped with over_max_body = true.
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            3,
            &post_headers_block(),
        ));
        wire.extend_from_slice(&h2_frame(
            TYPE_DATA,
            FLAG_END_STREAM,
            3,
            b"0123456789abcdef",
        ));

        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);
        assert_eq!(events.len(), 2);
        match &events[0] {
            H2Event::Request(req) => {
                assert_eq!(req.stream_id, 1);
                assert!(req.over_max_body);
                assert_eq!(req.body, b"0123456789ab");
            }
            other => panic!("expected Request 1, got {other:?}"),
        }
        match &events[1] {
            H2Event::Request(req) => {
                assert_eq!(req.stream_id, 3);
                assert!(req.over_max_body);
                assert!(req.body.is_empty());
            }
            other => panic!("expected Request 3, got {other:?}"),
        }
    }

    #[test]
    fn hpack_dynamic_table_indexes_repeated_response_headers() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers_block(),
        ));
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &get_headers_block(),
        ));
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);

        let block = b"x-powered-by: nifra-engine2\r\ncache-control: public, max-age=60\r\n";
        let mut out1 = Vec::new();
        conn.encode_response_block_with_trailers(1, 200, block, b"", b"ok", &[], &mut out1);
        let mut out2 = Vec::new();
        conn.encode_response_block_with_trailers(3, 200, block, b"", b"ok", &[], &mut out2);
        assert!(
            out2.len() < out1.len(),
            "second response ({}) should be smaller than first ({}) via HPACK dynamic table",
            out2.len(),
            out1.len()
        );

        let mut dec = HpackDecoder::new(4096);
        let h1 = FrameHeader::parse(&out1).unwrap();
        let p1 = &out1[FRAME_HEADER_LEN..FRAME_HEADER_LEN + h1.length];
        let d1 = dec.decode(p1, 64, 4096).expect("decode first response");
        let h2 = FrameHeader::parse(&out2).unwrap();
        let p2 = &out2[FRAME_HEADER_LEN..FRAME_HEADER_LEN + h2.length];
        let d2 = dec.decode(p2, 64, 4096).expect("decode second response");
        assert_eq!(d1, d2);
        assert!(d2
            .iter()
            .any(|(k, v)| k == "x-powered-by" && v == "nifra-engine2"));
    }

    #[test]
    fn ping_keepalive_sends_ping_and_closes_on_timeout() {
        let cfg = H2Config {
            ping_interval_ms: 1_000,
            ping_timeout_ms: 2_000,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(ParseLimits::default(), cfg);
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let (_, close) = conn.feed(CLIENT_PREFACE, &mut events, &mut reply);
        assert!(!close);

        reply.clear();
        assert!(!conn.tick_keepalive(1_500, 0, &mut reply));
        let hdr = FrameHeader::parse(&reply).expect("PING frame emitted");
        assert_eq!(hdr.frame_type, TYPE_PING);
        assert_eq!(hdr.flags, 0);
        assert_eq!(hdr.length, 8);
        let opaque = &reply[FRAME_HEADER_LEN..FRAME_HEADER_LEN + 8];

        let ack = h2_frame(TYPE_PING, FLAG_ACK, 0, opaque);
        reply.clear();
        let (_, close) = conn.feed(&ack, &mut events, &mut reply);
        assert!(!close);
        assert!(!conn.tick_keepalive(2_000, 1_500, &mut reply));

        reply.clear();
        assert!(!conn.tick_keepalive(3_000, 1_500, &mut reply));
        assert!(FrameHeader::parse(&reply).is_some_and(|h| h.frame_type == TYPE_PING));
        reply.clear();
        assert!(conn.tick_keepalive(5_000, 1_500, &mut reply));
        assert_eq!(extract_goaway_code(&reply), Some(ERR_NO_ERROR));
    }

    #[test]
    fn h2_stream_request_bodies_emits_head_and_chunks_with_pause_resume() {
        let limits = ParseLimits {
            stream_body: true,
            ..ParseLimits::default()
        };
        let mut conn = H2Conn::new(limits);
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &post_headers_block(),
        ));
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);
        assert_eq!(events.len(), 1);
        assert!(matches!(&events[0], H2Event::HeadStream(r) if r.stream_id == 1));

        assert!(conn.pause_stream_body(1));
        events.clear();
        reply.clear();
        let data_frame = h2_frame(TYPE_DATA, 0, 1, b"hello ");
        let (_, close) = conn.feed(&data_frame, &mut events, &mut reply);
        assert!(!close);
        assert_eq!(events.len(), 1);
        assert!(matches!(
            &events[0],
            H2Event::BodyChunk { stream_id: 1, data, end_stream: false } if data == b"hello "
        ));

        let mut wu_streams = Vec::new();
        let mut pos = 0;
        while pos + FRAME_HEADER_LEN <= reply.len() {
            let hdr = FrameHeader::parse(&reply[pos..]).unwrap();
            if hdr.frame_type == TYPE_WINDOW_UPDATE {
                wu_streams.push(hdr.stream_id);
            }
            pos += FRAME_HEADER_LEN + hdr.length;
        }
        assert_eq!(wu_streams, vec![0]);

        reply.clear();
        assert!(conn.resume_stream_body(1, &mut reply));
        let hdr = FrameHeader::parse(&reply).expect("deferred WINDOW_UPDATE emitted");
        assert_eq!(hdr.frame_type, TYPE_WINDOW_UPDATE);
        assert_eq!(hdr.stream_id, 1);

        events.clear();
        reply.clear();
        let end_frame = h2_frame(TYPE_DATA, FLAG_END_STREAM, 1, b"world");
        let (_, close) = conn.feed(&end_frame, &mut events, &mut reply);
        assert!(!close);
        assert!(matches!(
            &events[0],
            H2Event::BodyChunk { stream_id: 1, data, end_stream: true } if data == b"world"
        ));
        assert!(!conn.pause_stream_body(1));
    }

    thread_local! {
        static FAKE_NOW_MS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
    }

    fn fake_clock() -> u64 {
        FAKE_NOW_MS.with(std::cell::Cell::get)
    }

    fn fake_conn() -> H2Conn {
        FAKE_NOW_MS.with(|c| c.set(0));
        let mut conn = H2Conn::new(ParseLimits::default());
        conn.clock_ms = fake_clock;
        conn
    }

    fn preface_and_settings(conn: &mut H2Conn) {
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(TYPE_SETTINGS, 0, 0, &[]));
        let (_, close) = conn.feed(&wire, &mut Vec::new(), &mut Vec::new());
        assert!(!close);
    }

    #[test]
    fn keepalive_pings_over_a_long_connection_never_trip_the_flood_cap() {
        let mut conn = fake_conn();
        preface_and_settings(&mut conn);
        let ping = h2_frame(TYPE_PING, 0, 0, &[0, 0, 0, 0, 0, 0, 0, 1]);
        // One ping every 20 s for 12 hours is far more pings than the cap and must never close.
        for n in 1..=2160 {
            FAKE_NOW_MS.with(|c| c.set(c.get() + 20_000));
            let (_, close) = conn.feed(&ping, &mut Vec::new(), &mut Vec::new());
            assert!(!close, "keepalive ping {n} closed the connection");
        }
    }

    #[test]
    fn ping_burst_still_closes_with_enhance_your_calm() {
        let mut conn = fake_conn();
        preface_and_settings(&mut conn);
        let mut reply = Vec::new();
        let mut closed = false;
        for _ in 0..=(MAX_CTRL_FLOOD as usize + 1) {
            let (_, close) = conn.feed(
                &h2_frame(TYPE_PING, 0, 0, &[0, 0, 0, 0, 0, 0, 0, 1]),
                &mut Vec::new(),
                &mut reply,
            );
            if close {
                closed = true;
                break;
            }
        }
        assert!(closed, "a burst at one instant must reach the cap");
        assert_eq!(extract_goaway_code(&reply), Some(ERR_ENHANCE_YOUR_CALM));
    }

    #[test]
    fn occasional_cancels_over_a_long_connection_never_trip_the_reset_cap() {
        let mut conn = fake_conn();
        preface_and_settings(&mut conn);
        let hdrs = get_headers_block();
        // A cancel every second for an hour, none answered: far past the cap in total, never in rate.
        for i in 0..3600u32 {
            FAKE_NOW_MS.with(|c| c.set(c.get() + 1000));
            let sid = i * 2 + 1;
            let mut wire = h2_frame(TYPE_HEADERS, FLAG_END_HEADERS | FLAG_END_STREAM, sid, &hdrs);
            wire.extend_from_slice(&h2_frame(TYPE_RST_STREAM, 0, sid, &0u32.to_be_bytes()));
            let (_, close) = conn.feed(&wire, &mut Vec::new(), &mut Vec::new());
            assert!(!close, "cancel {i} closed the connection");
        }
    }

    #[test]
    fn flood_bucket_drains_with_time_and_credits() {
        let mut b = FloodBucket::default();
        for _ in 0..10 {
            assert!(!b.add(0, 10));
        }
        assert!(
            b.add(0, 10),
            "the eleventh event at one instant exceeds a cap of 10"
        );
        b.drain(FLOOD_DRAIN_MS * 11);
        assert_eq!(b.level, 0);
        b.level = 5;
        b.credit(8);
        assert_eq!(b.level, 0);
    }

    fn rst_codes(reply: &[u8]) -> Vec<(u32, u32)> {
        let mut out = Vec::new();
        let mut pos = 0;
        while pos + FRAME_HEADER_LEN <= reply.len() {
            let hdr = FrameHeader::parse(&reply[pos..]).unwrap();
            if hdr.frame_type == TYPE_RST_STREAM && hdr.length == 4 {
                let at = pos + FRAME_HEADER_LEN;
                let code =
                    u32::from_be_bytes([reply[at], reply[at + 1], reply[at + 2], reply[at + 3]]);
                out.push((hdr.stream_id, code));
            }
            pos += FRAME_HEADER_LEN + hdr.length;
        }
        out
    }

    fn connect_headers_block() -> Vec<u8> {
        // :method CONNECT and :authority a.test:443 as literals with incremental indexing.
        let mut block = vec![0x42, 7];
        block.extend_from_slice(b"CONNECT");
        block.extend_from_slice(&[0x41, 10]);
        block.extend_from_slice(b"a.test:443");
        block
    }

    #[test]
    fn raw_streamed_uploads_ignore_the_buffered_limit_but_not_flow_control() {
        let limits = ParseLimits {
            stream_body: true,
            max_body_size: 10,
            oversize_window: 5,
            ..ParseLimits::default()
        };
        let mut conn = H2Conn::new(limits);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &post_headers_block(),
        ));
        wire.extend_from_slice(&h2_frame(TYPE_DATA, 0, 1, &[7u8; 16]));
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);
        assert!(
            rst_codes(&reply).is_empty(),
            "16 bytes over a 10 byte limit is not reset"
        );
        assert!(events
            .iter()
            .any(|e| matches!(e, H2Event::BodyChunk { data, .. } if data.len() == 16)));

        // Paused readers never get credit back, so a peer that keeps sending breaks flow control.
        assert!(conn.pause_stream_body(1));
        events.clear();
        reply.clear();
        let mut burst = Vec::new();
        for _ in 0..17 {
            burst.extend_from_slice(&h2_frame(TYPE_DATA, 0, 1, &[1u8; 16_384]));
        }
        let (_, close) = conn.feed(&burst, &mut events, &mut reply);
        assert!(!close, "a stream error keeps the connection");
        assert_eq!(rst_codes(&reply), vec![(1, ERR_FLOW_CONTROL_ERROR)]);
        assert!(events.iter().any(|e| matches!(e, H2Event::Reset(1))));
    }

    #[test]
    fn connect_tunnel_keeps_receiving_after_the_local_half_closes() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &connect_headers_block(),
        ));
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);
        assert!(conn.is_connect_stream(1));

        let mut out = Vec::new();
        conn.encode_head(1, 200, &[], false, &mut out);
        conn.encode_data(1, &[], true, &mut out);
        assert!(conn.is_connect_stream(1), "the peer may still send");

        events.clear();
        reply.clear();
        let mut more = h2_frame(TYPE_DATA, 0, 1, b"ping");
        more.extend_from_slice(&h2_frame(TYPE_DATA, FLAG_END_STREAM, 1, &[]));
        let (_, close) = conn.feed(&more, &mut events, &mut reply);
        assert!(!close);
        assert!(events
            .iter()
            .any(|e| matches!(e, H2Event::ConnectData(1, d) if d == b"ping")));
        assert!(events.iter().any(|e| matches!(e, H2Event::ConnectClose(1))));
        assert!(!conn.is_connect_stream(1));
    }

    #[test]
    fn an_empty_end_stream_is_accepted_after_a_settings_ack_overdrew_the_window() {
        let config = H2Config {
            initial_window_size: 16_384,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(ParseLimits::default(), config);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &connect_headers_block(),
        ));
        conn.feed(&wire, &mut events, &mut reply);
        assert!(conn.pause_connect_stream(1));
        let mut data = Vec::new();
        for _ in 0..2 {
            data.extend_from_slice(&h2_frame(TYPE_DATA, 0, 1, &[1u8; 16_384]));
        }
        data.extend_from_slice(&h2_frame(TYPE_SETTINGS, FLAG_ACK, 0, &[]));
        conn.feed(&data, &mut events, &mut reply);
        events.clear();
        reply.clear();
        let fin = h2_frame(TYPE_DATA, FLAG_END_STREAM, 1, &[]);
        let (_, close) = conn.feed(&fin, &mut events, &mut reply);
        assert!(!close);
        assert!(rst_codes(&reply).is_empty(), "{:?}", rst_codes(&reply));
        assert!(events.iter().any(|e| matches!(e, H2Event::ConnectClose(1))));
    }

    #[test]
    fn a_connect_request_without_authority_is_malformed() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        // :method CONNECT and :path / as literals with incremental indexing; no :authority.
        let mut block = vec![0x42, 7];
        block.extend_from_slice(b"CONNECT");
        block.extend_from_slice(&[0x44, 1, b'/']);
        wire.extend_from_slice(&h2_frame(TYPE_HEADERS, FLAG_END_HEADERS, 1, &block));
        conn.feed(&wire, &mut events, &mut reply);
        assert_eq!(rst_codes(&reply), vec![(1, ERR_PROTOCOL_ERROR)]);
        assert!(!events
            .iter()
            .any(|e| matches!(e, H2Event::Request(_) | H2Event::HeadStream(_))));
    }

    #[test]
    fn a_plain_connect_with_path_or_scheme_is_malformed() {
        for extra in [
            &[0x44, 1, b'/'][..],
            &[0x46, 5, b'h', b't', b't', b'p', b's'][..],
        ] {
            let mut conn = H2Conn::new(ParseLimits::default());
            let (mut events, mut reply) = (Vec::new(), Vec::new());
            let mut wire = CLIENT_PREFACE.to_vec();
            let mut block = connect_headers_block();
            block.extend_from_slice(extra);
            wire.extend_from_slice(&h2_frame(TYPE_HEADERS, FLAG_END_HEADERS, 1, &block));
            conn.feed(&wire, &mut events, &mut reply);
            assert_eq!(rst_codes(&reply), vec![(1, ERR_PROTOCOL_ERROR)]);
        }
    }

    #[test]
    fn a_buffered_request_that_expects_100_continue_gets_the_interim_response() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        // :method POST, :scheme https, :path /, then `expect: 100-continue` as a new literal.
        let mut block = vec![0x83, 0x87, 0x84, 0x00, 6];
        block.extend_from_slice(b"expect");
        block.push(12);
        block.extend_from_slice(b"100-continue");
        wire.extend_from_slice(&h2_frame(TYPE_HEADERS, FLAG_END_HEADERS, 1, &block));
        conn.feed(&wire, &mut events, &mut reply);
        let mut pos = 0;
        let mut interim = None;
        while pos + FRAME_HEADER_LEN <= reply.len() {
            let hdr = FrameHeader::parse(&reply[pos..]).unwrap();
            let at = pos + FRAME_HEADER_LEN;
            if hdr.frame_type == TYPE_HEADERS && hdr.stream_id == 1 {
                interim = Some(reply[at..at + hdr.length].to_vec());
            }
            pos = at + hdr.length;
        }
        assert_eq!(interim.as_deref(), Some(&[0x08, 3, b'1', b'0', b'0'][..]));
    }

    #[test]
    fn paused_connect_tunnel_resets_a_peer_that_sends_past_its_credit() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &connect_headers_block(),
        ));
        conn.feed(&wire, &mut events, &mut reply);
        assert!(conn.pause_connect_stream(1));
        events.clear();
        reply.clear();
        let mut burst = Vec::new();
        for _ in 0..17 {
            burst.extend_from_slice(&h2_frame(TYPE_DATA, 0, 1, &[1u8; 16_384]));
        }
        let (_, close) = conn.feed(&burst, &mut events, &mut reply);
        assert!(!close);
        assert_eq!(rst_codes(&reply), vec![(1, ERR_FLOW_CONTROL_ERROR)]);
        assert!(events.iter().any(|e| matches!(e, H2Event::ConnectClose(1))));
        assert!(!conn.is_connect_stream(1));
    }

    #[test]
    fn refusing_a_streamed_request_frees_its_admission_slot() {
        let limits = ParseLimits {
            stream_body: true,
            ..ParseLimits::default()
        };
        let config = H2Config {
            max_concurrent_streams: 1,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(limits, config);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &post_headers_block(),
        ));
        conn.feed(&wire, &mut events, &mut reply);
        assert!(matches!(events.first(), Some(H2Event::HeadStream(r)) if r.stream_id == 1));

        let mut out = Vec::new();
        conn.encode_refused(1, &mut out);
        events.clear();
        reply.clear();
        let next = h2_frame(TYPE_HEADERS, FLAG_END_HEADERS, 3, &post_headers_block());
        conn.feed(&next, &mut events, &mut reply);
        assert!(
            matches!(events.first(), Some(H2Event::HeadStream(r)) if r.stream_id == 3),
            "stream 3 must be admitted once stream 1 is retired: {events:?} {:?}",
            rst_codes(&reply)
        );

        // The peer's frames for the refused stream that were already in flight are ignored.
        events.clear();
        reply.clear();
        let late = h2_frame(TYPE_DATA, FLAG_END_STREAM, 1, b"x");
        let (_, close) = conn.feed(&late, &mut events, &mut reply);
        assert!(!close);
    }

    #[test]
    fn a_sent_ping_still_expires_while_output_is_queued() {
        let cfg = H2Config {
            ping_interval_ms: 1_000,
            ping_timeout_ms: 2_000,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(ParseLimits::default(), cfg);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        conn.feed(CLIENT_PREFACE, &mut events, &mut reply);
        reply.clear();
        assert!(
            !conn.expire_ping(1_500, u64::MAX, &mut reply),
            "nothing sent yet, nothing to expire"
        );
        assert!(!conn.tick_keepalive(1_500, 0, &mut reply));
        reply.clear();
        assert!(!conn.expire_ping(2_000, u64::MAX, &mut reply));
        assert!(reply.is_empty());
        assert!(
            !conn.expire_ping(3_600, 500, &mut reply),
            "a PING queued behind output is not expired before the queue has been blocked for the timeout"
        );
        assert!(conn.expire_ping(3_600, 2_000, &mut reply));
        assert_eq!(extract_goaway_code(&reply), Some(ERR_NO_ERROR));
    }

    #[test]
    fn a_rejected_connect_streamed_head_stops_delivering_tunnel_input() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &connect_headers_block(),
        ));
        conn.feed(&wire, &mut events, &mut reply);
        assert!(conn.is_connect_stream(1));
        let mut out = Vec::new();
        conn.encode_head(1, 403, &[], false, &mut out);
        assert!(
            !conn.is_connect_stream(1),
            "a non-2xx streamed head ends tunnel ownership"
        );
    }

    #[test]
    fn a_stream_reset_for_a_zero_window_update_discards_its_late_trailers() {
        let limits = ParseLimits {
            stream_body: true,
            ..ParseLimits::default()
        };
        let mut conn = H2Conn::with_config(limits, H2Config::default());
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &post_headers_block(),
        ));
        wire.extend_from_slice(&h2_frame(TYPE_WINDOW_UPDATE, 0, 1, &[0, 0, 0, 0]));
        conn.feed(&wire, &mut events, &mut reply);
        assert_eq!(rst_codes(&reply), vec![(1, ERR_PROTOCOL_ERROR)]);

        events.clear();
        reply.clear();
        let trailers = h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &post_headers_block(),
        );
        let (_, close) = conn.feed(&trailers, &mut events, &mut reply);
        assert!(
            !close,
            "late frames of a reset stream must not fail the connection"
        );
    }

    #[test]
    fn peer_end_after_the_local_half_close_releases_the_connect_admission_slot() {
        let config = H2Config {
            max_concurrent_streams: 1,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(ParseLimits::default(), config);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &connect_headers_block(),
        ));
        conn.feed(&wire, &mut events, &mut reply);
        let mut out = Vec::new();
        conn.encode_head(1, 200, &[], false, &mut out);
        conn.encode_data(1, &[], true, &mut out);

        events.clear();
        reply.clear();
        let mut next = h2_frame(TYPE_DATA, FLAG_END_STREAM, 1, &[]);
        next.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &get_headers_block(),
        ));
        let (_, close) = conn.feed(&next, &mut events, &mut reply);
        assert!(!close);
        assert!(
            rst_codes(&reply).is_empty(),
            "stream 3 must be admitted once both halves of stream 1 ended: {:?}",
            rst_codes(&reply)
        );
        assert!(events
            .iter()
            .any(|e| matches!(e, H2Event::Request(r) if r.stream_id == 3)));
    }

    #[test]
    fn max_header_list_size_is_advertised_and_enforced_per_rfc9113() {
        let cfg = H2Config {
            max_header_list_size: 1024,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(ParseLimits::default(), cfg);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let (_, close) = conn.feed(CLIENT_PREFACE, &mut events, &mut reply);
        assert!(!close);

        // Verify preface SETTINGS advertises SETTINGS_MAX_HEADER_LIST_SIZE = 1024.
        let hdr = FrameHeader::parse(&reply).expect("preface SETTINGS frame");
        assert_eq!(hdr.frame_type, TYPE_SETTINGS);
        let payload = &reply[FRAME_HEADER_LEN..FRAME_HEADER_LEN + hdr.length];
        let mut advertised = None;
        for chunk in payload.as_chunks::<6>().0 {
            let id = u16::from_be_bytes([chunk[0], chunk[1]]);
            let val = u32::from_be_bytes([chunk[2], chunk[3], chunk[4], chunk[5]]);
            if id == SETTINGS_MAX_HEADER_LIST_SIZE {
                advertised = Some(val);
            }
        }
        assert_eq!(advertised, Some(1024));

        // Build a stream 1 header block whose RFC 9113 §6.5.2 size exceeds 1024 bytes.
        let mut big = get_headers_block();
        // Add 10 literal headers of name "x-hdr" (5) + value (75) + 32 = 112 bytes each (> 1024).
        for _ in 0..10 {
            big.push(0x00);
            big.push(5);
            big.extend_from_slice(b"x-hdr");
            big.push(75);
            big.extend_from_slice(&[b'a'; 75]);
        }
        let mut wire = h2_frame(TYPE_HEADERS, FLAG_END_HEADERS | FLAG_END_STREAM, 1, &big);
        // Follow with a small valid stream 3 to confirm HPACK and connection stay alive.
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &get_headers_block(),
        ));
        events.clear();
        reply.clear();
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close, "oversize header list resets stream without GOAWAY");
        assert_eq!(rst_codes(&reply), vec![(1, ERR_ENHANCE_YOUR_CALM)]);
        assert!(events
            .iter()
            .any(|e| matches!(e, H2Event::Request(r) if r.stream_id == 3)));
    }

    #[test]
    fn rfc9218_priority_header_and_priority_update_frames_work_and_validate() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let (_, close) = conn.feed(CLIENT_PREFACE, &mut events, &mut reply);
        assert!(!close);

        // Verify preface SETTINGS advertises SETTINGS_NO_RFC7540_PRIORITIES = 1.
        let hdr = FrameHeader::parse(&reply).expect("preface SETTINGS");
        let payload = &reply[FRAME_HEADER_LEN..FRAME_HEADER_LEN + hdr.length];
        let no_rfc7540 = payload.as_chunks::<6>().0.iter().any(|c| {
            u16::from_be_bytes([c[0], c[1]]) == SETTINGS_NO_RFC7540_PRIORITIES
                && u32::from_be_bytes([c[2], c[3], c[4], c[5]]) == 1
        });
        assert!(
            no_rfc7540,
            "must advertise SETTINGS_NO_RFC7540_PRIORITIES=1"
        );

        // Stream 1 with `priority: u=1, i` header.
        let mut h1 = get_headers_block();
        h1.push(0x00);
        h1.push(8);
        h1.extend_from_slice(b"priority");
        h1.push(6);
        h1.extend_from_slice(b"u=1, i");
        let mut wire = h2_frame(TYPE_HEADERS, FLAG_END_HEADERS | FLAG_END_STREAM, 1, &h1);
        // Valid PRIORITY_UPDATE for stream 1 changing to u=0.
        let mut pu = 1u32.to_be_bytes().to_vec();
        pu.extend_from_slice(b"u=0");
        wire.extend_from_slice(&h2_frame(TYPE_PRIORITY_UPDATE, 0, 0, &pu));
        events.clear();
        reply.clear();
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);
        match &events[0] {
            H2Event::Request(req) => {
                assert_eq!(req.priority.urgency, 1);
                assert!(req.priority.incremental);
            }
            other => panic!("expected Request, got {other:?}"),
        }

        // PRIORITY_UPDATE on non-zero stream_id -> PROTOCOL_ERROR GOAWAY.
        reply.clear();
        let (_, close) = conn.feed(
            &h2_frame(TYPE_PRIORITY_UPDATE, 0, 1, &pu),
            &mut events,
            &mut reply,
        );
        assert!(close);
        assert_eq!(extract_goaway_code(&reply), Some(ERR_PROTOCOL_ERROR));

        // PRIORITY_UPDATE with prioritized_id == 0 -> PROTOCOL_ERROR GOAWAY.
        let mut conn2 = H2Conn::new(ParseLimits::default());
        preface_and_settings(&mut conn2);
        reply.clear();
        let (_, close) = conn2.feed(
            &h2_frame(TYPE_PRIORITY_UPDATE, 0, 0, &0u32.to_be_bytes()),
            &mut events,
            &mut reply,
        );
        assert!(close);
        assert_eq!(extract_goaway_code(&reply), Some(ERR_PROTOCOL_ERROR));
    }

    #[test]
    fn a_reduced_header_table_binds_the_peer_only_once_it_acknowledges_the_setting() {
        let config = H2Config {
            header_table_size: 0,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(ParseLimits::default(), config);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        for (id, block) in [
            (1, vec![0x82, 0x86, 0x84, 0x41, 0x01, b'x']),
            (3, vec![0x82, 0x86, 0x84, 0xbe]),
        ] {
            wire.extend_from_slice(&h2_frame(
                TYPE_HEADERS,
                FLAG_END_HEADERS | FLAG_END_STREAM,
                id,
                &block,
            ));
        }
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close, "the peer still encodes against the default table");
        assert_eq!(events.len(), 2);

        let ack = h2_frame(TYPE_SETTINGS, FLAG_ACK, 0, &[]);
        let after = h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            5,
            &[0x82, 0x86, 0x84, 0xbe],
        );
        let mut next = ack;
        next.extend_from_slice(&after);
        let (_, close) = conn.feed(&next, &mut events, &mut reply);
        assert!(close, "after the acknowledgment the table is gone");
    }

    #[test]
    fn the_header_list_size_counts_the_octets_the_peer_sent() {
        let config = H2Config {
            max_header_list_size: 1024,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(ParseLimits::default(), config);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut block = vec![0x82, 0x86, 0x84, 0x00, 0x07];
        block.extend_from_slice(b"x-value");
        block.extend_from_slice(&[0x7f, 0xd9, 0x03]);
        block.extend(std::iter::repeat_n(0xE9u8, 600));
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &block,
        ));
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);
        assert!(rst_codes(&reply).is_empty(), "{:?}", rst_codes(&reply));
        assert_eq!(events.len(), 1);
    }

    #[test]
    fn a_capacity_refused_stream_discards_its_late_trailers() {
        let config = H2Config {
            max_concurrent_streams: 1,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(ParseLimits::default(), config);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &post_headers_block(),
        ));
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            3,
            &post_headers_block(),
        ));
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &post_headers_block(),
        ));
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(
            !close,
            "late frames of a refused stream must not fail the connection"
        );
        assert_eq!(rst_codes(&reply), vec![(3, ERR_REFUSED_STREAM)]);
    }

    #[test]
    fn data_sent_under_the_default_window_is_honored_until_the_settings_are_acknowledged() {
        let config = H2Config {
            initial_window_size: 16_384,
            ..H2Config::default()
        };
        let mut conn = H2Conn::with_config(ParseLimits::default(), config);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS,
            1,
            &connect_headers_block(),
        ));
        conn.feed(&wire, &mut events, &mut reply);
        assert!(conn.pause_connect_stream(1));
        reply.clear();
        let mut burst = Vec::new();
        for _ in 0..2 {
            burst.extend_from_slice(&h2_frame(TYPE_DATA, 0, 1, &[1u8; 16_384]));
        }
        let (_, close) = conn.feed(&burst, &mut events, &mut reply);
        assert!(!close);
        assert!(
            rst_codes(&reply).is_empty(),
            "sent under the default window: {:?}",
            rst_codes(&reply)
        );

        reply.clear();
        let mut after = h2_frame(TYPE_SETTINGS, FLAG_ACK, 0, &[]);
        after.extend_from_slice(&h2_frame(TYPE_DATA, 0, 1, &[1u8; 16_384]));
        conn.feed(&after, &mut events, &mut reply);
        assert_eq!(rst_codes(&reply), vec![(1, ERR_FLOW_CONTROL_ERROR)]);
    }

    fn settings_frame(entries: &[(u16, u32)]) -> Vec<u8> {
        let mut payload = Vec::new();
        for (id, value) in entries {
            payload.extend_from_slice(&id.to_be_bytes());
            payload.extend_from_slice(&value.to_be_bytes());
        }
        h2_frame(TYPE_SETTINGS, 0, 0, &payload)
    }

    fn frame_types(reply: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut pos = 0;
        while pos + FRAME_HEADER_LEN <= reply.len() {
            let hdr = FrameHeader::parse(&reply[pos..]).unwrap();
            out.push(hdr.frame_type);
            pos += FRAME_HEADER_LEN + hdr.length;
        }
        out
    }

    /// A connection whose peer advertised a zero initial window, with a GET on stream 1 already
    /// ended and one response byte parked behind the closed window.
    fn parked_response() -> H2Conn {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut wire = CLIENT_PREFACE.to_vec();
        wire.extend_from_slice(&settings_frame(&[(SETTINGS_INITIAL_WINDOW_SIZE, 0)]));
        wire.extend_from_slice(&h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers_block(),
        ));
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);
        let mut out = Vec::new();
        conn.encode_data(1, b"x", false, &mut out);
        assert!(
            !frame_types(&out).contains(&TYPE_DATA),
            "the window is closed"
        );
        conn
    }

    #[test]
    fn only_the_final_initial_window_of_a_settings_frame_decides_what_is_sent() {
        let mut conn = parked_response();
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let both = settings_frame(&[
            (SETTINGS_INITIAL_WINDOW_SIZE, 1),
            (SETTINGS_INITIAL_WINDOW_SIZE, 0),
        ]);
        let (_, close) = conn.feed(&both, &mut events, &mut reply);
        assert!(!close);
        let types = frame_types(&reply);
        assert!(types.contains(&TYPE_SETTINGS), "the frame is acknowledged");
        assert!(
            !types.contains(&TYPE_DATA),
            "a window of 1 that the same frame closed again must not release the byte"
        );

        reply.clear();
        let open = settings_frame(&[(SETTINGS_INITIAL_WINDOW_SIZE, 1)]);
        conn.feed(&open, &mut events, &mut reply);
        assert!(
            frame_types(&reply).contains(&TYPE_DATA),
            "a window that stays open does"
        );
    }

    #[test]
    fn late_data_retires_the_stream_so_a_window_update_cannot_revive_its_response() {
        let mut conn = parked_response();
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        conn.feed(&h2_frame(TYPE_DATA, 0, 1, b"late"), &mut events, &mut reply);
        assert_eq!(rst_codes(&reply), vec![(1, ERR_STREAM_CLOSED)]);
        assert!(events.iter().any(|e| matches!(e, H2Event::Reset(1))));

        reply.clear();
        let grant = 100u32.to_be_bytes();
        conn.feed(
            &h2_frame(TYPE_WINDOW_UPDATE, 0, 1, &grant),
            &mut events,
            &mut reply,
        );
        conn.feed(
            &h2_frame(TYPE_WINDOW_UPDATE, 0, 0, &grant),
            &mut events,
            &mut reply,
        );
        assert!(
            !frame_types(&reply).contains(&TYPE_DATA),
            "a reset stream sends nothing more"
        );
    }

    #[test]
    fn headers_on_a_stream_the_peer_already_ended_reset_that_stream_only() {
        let mut conn = parked_response();
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let again = h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers_block(),
        );
        let (_, close) = conn.feed(&again, &mut events, &mut reply);
        assert!(!close, "one stream's mistake must not end the connection");
        assert_eq!(rst_codes(&reply), vec![(1, ERR_STREAM_CLOSED)]);
        assert_eq!(extract_goaway_code(&reply), None);

        reply.clear();
        let lower = h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &get_headers_block(),
        );
        conn.feed(&lower, &mut events, &mut reply);
        let stale = h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers_block(),
        );
        let (_, close) = conn.feed(&stale, &mut events, &mut reply);
        assert!(!close, "a reset stream's late frames are discarded");
    }

    #[test]
    fn an_open_header_block_is_visible_until_its_last_fragment_arrives() {
        let mut conn = H2Conn::new(ParseLimits::default());
        preface_and_settings(&mut conn);
        let block = get_headers_block();
        let (head, tail) = block.split_at(block.len() / 2);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        assert_eq!(conn.pending_header_block(), None);
        conn.feed(
            &h2_frame(TYPE_HEADERS, FLAG_END_STREAM, 1, head),
            &mut events,
            &mut reply,
        );
        assert_eq!(conn.pending_header_block(), Some(1));
        conn.feed(
            &h2_frame(TYPE_CONTINUATION, FLAG_END_HEADERS, 1, tail),
            &mut events,
            &mut reply,
        );
        assert_eq!(conn.pending_header_block(), None);
    }

    #[test]
    fn enable_push_other_than_zero_or_one_is_a_connection_error_without_an_ack() {
        let settings = |value: u32| {
            let mut payload = SETTINGS_ENABLE_PUSH.to_be_bytes().to_vec();
            payload.extend_from_slice(&value.to_be_bytes());
            h2_frame(TYPE_SETTINGS, 0, 0, &payload)
        };
        let mut conn = H2Conn::new(ParseLimits::default());
        preface_and_settings(&mut conn);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let (_, close) = conn.feed(&settings(2), &mut events, &mut reply);
        assert!(close, "ENABLE_PUSH = 2 must fail the connection");
        assert_eq!(extract_goaway_code(&reply), Some(ERR_PROTOCOL_ERROR));

        let mut conn = H2Conn::new(ParseLimits::default());
        preface_and_settings(&mut conn);
        for value in [0, 1] {
            let (_, close) = conn.feed(&settings(value), &mut events, &mut Vec::new());
            assert!(!close, "ENABLE_PUSH = {value} is legal");
        }
    }

    #[test]
    fn data_on_idle_stream_closes_with_protocol_error_and_no_window_update() {
        let mut conn = H2Conn::new(ParseLimits::default());
        preface_and_settings(&mut conn);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let (_, close) = conn.feed(
            &h2_frame(TYPE_DATA, 0, 9, b"hello"),
            &mut events,
            &mut reply,
        );
        assert!(close, "DATA on idle stream must GOAWAY(PROTOCOL_ERROR)");
        assert_eq!(extract_goaway_code(&reply), Some(ERR_PROTOCOL_ERROR));
        let mut pos = 0;
        while pos + FRAME_HEADER_LEN <= reply.len() {
            let hdr = FrameHeader::parse(&reply[pos..]).unwrap();
            assert_ne!(
                hdr.frame_type, TYPE_WINDOW_UPDATE,
                "idle DATA must not emit WINDOW_UPDATE"
            );
            pos += FRAME_HEADER_LEN + hdr.length;
        }
    }

    #[test]
    fn data_on_closed_stream_resets_with_stream_closed_and_no_stream_window_update() {
        let mut conn = H2Conn::new(ParseLimits::default());
        preface_and_settings(&mut conn);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let get = h2_frame(
            TYPE_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers_block(),
        );
        let (_, close) = conn.feed(&get, &mut events, &mut reply);
        assert!(!close);

        events.clear();
        reply.clear();
        let (_, close) = conn.feed(&h2_frame(TYPE_DATA, 0, 1, b"late"), &mut events, &mut reply);
        assert!(
            !close,
            "DATA on closed stream is a stream error, not a connection error"
        );
        assert_eq!(rst_codes(&reply), vec![(1, ERR_STREAM_CLOSED)]);
        let mut wu_streams = Vec::new();
        let mut pos = 0;
        while pos + FRAME_HEADER_LEN <= reply.len() {
            let hdr = FrameHeader::parse(&reply[pos..]).unwrap();
            if hdr.frame_type == TYPE_WINDOW_UPDATE {
                wu_streams.push(hdr.stream_id);
            }
            pos += FRAME_HEADER_LEN + hdr.length;
        }
        assert_eq!(
            wu_streams,
            vec![0],
            "only connection window may be replenished"
        );
    }
}
