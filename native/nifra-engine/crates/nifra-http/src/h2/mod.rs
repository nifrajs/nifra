//! Sans-I/O RFC 9113 HTTP/2 + RFC 7541 HPACK server engine with full Huffman decoding,
//! multiplexed streams, flow control, graceful GOAWAY, and rapid-reset (CVE-2023-44487) guards.

mod feed;
mod flow;
mod frame;
mod headers;
mod hpack;
mod lifecycle;
mod priority;

pub use frame::{
    CLIENT_PREFACE, ERR_CANCEL, ERR_COMPRESSION_ERROR, ERR_ENHANCE_YOUR_CALM,
    ERR_FLOW_CONTROL_ERROR, ERR_FRAME_SIZE_ERROR, ERR_INTERNAL_ERROR, ERR_NO_ERROR,
    ERR_PROTOCOL_ERROR, ERR_REFUSED_STREAM, ERR_STREAM_CLOSED,
};

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Bound::{Excluded, Included};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::hpack_encoder::{encode_stateless, HpackEncoder};
use crate::{is_valid_header_name, is_valid_host, method_to_idx};
use flow::OutStream;
use frame::*;
#[cfg(test)]
use headers::is_uri_scheme;
#[cfg(test)]
pub(crate) use hpack::HpackDecoder;
use hpack::*;
pub(crate) use hpack::{encode_hpack_int, HUFFMAN_TABLE, STATIC_TABLE};
#[cfg(test)]
use priority::parse_priority_header;
use priority::{PriorityParser, StreamPriority};

#[derive(Debug, Clone, Copy)]
pub struct H2Config {
    pub max_concurrent_streams: u32,
    pub max_header_list_size: usize,
    pub max_headers: usize,
    pub max_uri_size: usize,
    pub max_body_size: usize,
    pub oversize_window: usize,
    pub max_rst_streams: u32,
    pub max_empty_frames: u32,
    pub request_timeout: Option<Duration>,
    /// Advertise RFC 8441 Extended CONNECT (`SETTINGS_ENABLE_CONNECT_PROTOCOL = 1`).
    pub enable_connect_protocol: bool,
    /// Emit `H2Event::Request` on head arrival and stream body via `H2Event::StreamData`.
    pub stream_request_bodies: bool,
    /// Advertised `SETTINGS_INITIAL_WINDOW_SIZE`: the receive window of each stream.
    pub initial_window_size: u32,
    /// The connection's receive window; no smaller than the 65,535 it starts with.
    pub connection_window_size: u32,
    /// Largest frame the peer may send (16,384 to 16,777,215).
    pub max_frame_size: usize,
    /// HPACK table for each direction.
    pub header_table_size: usize,
    /// Response bytes one connection may hold back for the peer's flow-control windows.
    pub max_send_buffer: usize,
    /// Probe a quiet connection with `PING` this often.
    pub ping_interval: Option<Duration>,
    /// Close the connection when a probe is not acknowledged in time.
    pub ping_timeout: Duration,
}

impl Default for H2Config {
    fn default() -> Self {
        Self {
            max_concurrent_streams: 128,
            max_header_list_size: 64 * 1024,
            max_headers: 100,
            max_uri_size: 0,
            max_body_size: 1_048_576,
            oversize_window: 1_048_576,
            max_rst_streams: 100,
            max_empty_frames: 64,
            request_timeout: None,
            enable_connect_protocol: false,
            stream_request_bodies: false,
            initial_window_size: STREAM_RECV_WINDOW_TARGET,
            connection_window_size: CONN_RECV_WINDOW_TARGET,
            max_frame_size: DEFAULT_MAX_FRAME_SIZE,
            header_table_size: HPACK_TABLE_LIMIT,
            max_send_buffer: CONN_BACKLOG_LIMIT,
            ping_interval: None,
            ping_timeout: Duration::from_secs(20),
        }
    }
}

/// A field name or value, shared with the HPACK table so that a repeated field is not copied. The
/// text is the wire bytes read as latin-1, one `char` per byte.
pub type HeaderStr = Arc<str>;

const HEADERS_POOL_LIMIT: usize = 64;
const HEADERS_POOL_MAX_CAP: usize = 256;

thread_local! {
    static HEADERS_BUF_POOL: std::cell::RefCell<Vec<Vec<(HeaderStr, HeaderStr)>>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

/// Borrow a cleared header vector from the thread-local pool, or allocate one with `min_cap`.
#[inline]
pub fn take_headers_buf(min_cap: usize) -> Vec<(HeaderStr, HeaderStr)> {
    let mut buf = HEADERS_BUF_POOL
        .with(|pool| pool.borrow_mut().pop())
        .unwrap_or_default();
    if buf.capacity() < min_cap {
        buf.reserve(min_cap);
    }
    buf
}

/// Return a header vector to the thread-local pool, releasing its entries immediately.
/// Oversized vectors and excess buffers past the pool cap are dropped.
#[inline]
pub fn stash_headers_buf(mut buf: Vec<(HeaderStr, HeaderStr)>) {
    if buf.capacity() == 0 || buf.capacity() > HEADERS_POOL_MAX_CAP {
        return;
    }
    buf.clear();
    HEADERS_BUF_POOL.with(|pool| {
        let mut pool = pool.borrow_mut();
        if pool.len() < HEADERS_POOL_LIMIT {
            pool.push(buf);
        }
    });
}

#[derive(Debug, Clone)]
pub struct H2Request {
    pub stream_id: u32,
    pub method_idx: u8,
    pub method: String,
    pub path: String,
    pub query: String,
    pub has_query: bool,
    pub authority: Option<String>,
    pub host_valid: bool,
    pub is_json_ct: bool,
    pub over_max_body: bool,
    pub is_ws_upgrade: bool,
    pub is_connect_tunnel: bool,
    pub streaming_body: bool,
    pub headers: Vec<(HeaderStr, HeaderStr)>,
    pub trailers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

#[derive(Debug)]
pub enum H2Event {
    Request(H2Request),
    StreamData {
        stream_id: u32,
        data: Vec<u8>,
        end_stream: bool,
    },
    StreamTrailers {
        stream_id: u32,
        trailers: Vec<(String, String)>,
    },
    StreamReset(u32),
    GoAway,
}

#[derive(Debug, Default)]
pub struct H2FeedResult {
    pub consumed: usize,
    pub events: Vec<H2Event>,
    pub close_after_write: bool,
    /// Streams whose held-back response bytes drained enough for the writer to resume.
    pub writable: Vec<u32>,
}

struct InStream {
    method: String,
    path: String,
    query: String,
    has_query: bool,
    authority: Option<String>,
    headers: Vec<(HeaderStr, HeaderStr)>,
    trailers: Vec<(String, String)>,
    is_json_ct: bool,
    body: Vec<u8>,
    declared_cl: Option<u64>,
    received_len: u64,
    headers_done: bool,
    end_stream: bool,
    streaming: bool,
    is_ws_connect: bool,
    is_connect_tunnel: bool,
    started: Instant,
}

impl InStream {
    fn into_request_event(
        self,
        stream_id: u32,
        over_max_body: bool,
        is_ws_upgrade: bool,
        is_connect_tunnel: bool,
        streaming_body: bool,
    ) -> H2Event {
        // Judged on the value the request's URL is built from, which a `host` field overrides.
        let host_valid = self
            .headers
            .iter()
            .find(|(name, _)| &**name == "host")
            .is_some_and(|(_, value)| is_valid_host(value));
        let method_idx = method_to_idx(&self.method);
        H2Event::Request(H2Request {
            stream_id,
            method_idx,
            method: self.method,
            path: self.path,
            query: self.query,
            has_query: self.has_query,
            authority: self.authority,
            host_valid,
            is_json_ct: self.is_json_ct,
            over_max_body,
            is_ws_upgrade,
            is_connect_tunnel,
            streaming_body,
            headers: self.headers,
            trailers: self.trailers,
            body: self.body,
        })
    }
}

struct HeaderContinuation {
    stream_id: u32,
    end_stream: bool,
    block: Vec<u8>,
    started: Instant,
    frames: u32,
}

/// Leaky-bucket guard against control-frame floods (`PING`/`SETTINGS`/`PRIORITY`/tiny `WINDOW_UPDATE`).
#[derive(Clone, Copy, Default)]
struct FloodBucket {
    level: u32,
    last: Option<Instant>,
}

impl FloodBucket {
    fn bump(&mut self, now: Instant) -> bool {
        if let Some(prev) = self.last {
            let drained =
                (now.saturating_duration_since(prev).as_millis() as u64 / FLOOD_DRAIN_MS) as u32;
            if drained > 0 {
                self.level = self.level.saturating_sub(drained);
                self.last = Some(prev + Duration::from_millis(drained as u64 * FLOOD_DRAIN_MS));
            }
        } else {
            self.last = Some(now);
        }
        self.level = self.level.saturating_add(1);
        self.level > MAX_CTRL_FLOOD
    }

    fn credit(&mut self, amount: u32) {
        self.level = self.level.saturating_sub(amount);
    }
}

/// Sans-I/O RFC 9113 HTTP/2 server connection state machine.
pub struct H2Conn {
    cfg: H2Config,
    preface_seen: bool,
    server_settings_sent: bool,
    peer_max_frame_size: usize,
    last_stream_id: u32,
    /// Highest stream the peer has opened, refused ones included; any id above it is idle.
    seen_stream_id: u32,
    /// The latest run of ids the peer jumped over: closed without ever being used.
    skipped_ids: (u32, u32),
    /// Highest stream pushed out of `draining`. At or below it, late trailers cannot be told from a
    /// violation, so they are ignored.
    forgotten_drain_id: u32,
    active_streams: HashMap<u32, InStream>,
    open_response_streams: HashMap<u32, ()>,
    continuation: Option<HeaderContinuation>,
    /// When the header frame now arriving began.
    partial_head: Option<Instant>,
    /// Streams answered or reset while the peer was still sending, each with whether its first late
    /// `DATA` is still owed an `RST_STREAM`.
    draining: Vec<(u32, bool)>,
    hpack: HpackDecoder,
    rst_count: u32,
    rst_window_start: Option<Instant>,
    clock: fn() -> Instant,
    empty_frame_count: u32,
    ctrl_flood: FloodBucket,
    goaway_sent: bool,
    closed: bool,
    conn_send_window: i64,
    /// Bytes sent against `conn_send_window` not yet replenished by a peer `WINDOW_UPDATE`.
    conn_send_deficit: u64,
    peer_initial_window: i64,
    out_streams: HashMap<u32, OutStream>,
    queued_streams: BTreeSet<(u8, bool, u32)>,
    /// Last incremental stream served at each urgency, even when the connection window ran out.
    last_incremental_stream: [u32; 8],
    /// Whose turn it is at an urgency that has both kinds waiting.
    incremental_turn: [bool; 8],
    queued_bytes: usize,
    /// RFC 9218 priorities parsed from request headers until the response stream starts.
    stream_priorities: HashMap<u32, StreamPriority>,
    /// `PRIORITY_UPDATE` values for streams the peer has not opened yet.
    idle_priorities: BTreeMap<u32, StreamPriority>,
    /// `WINDOW_UPDATE` credit a peer granted a stream before its response began, applied when it does.
    early_credit: HashMap<u32, i64>,
    client_settings_seen: bool,
    /// When response bytes held by flow control last moved.
    out_progress: Option<Instant>,
    /// Per-stream held `WINDOW_UPDATE` credit while application-level stream recv is paused.
    paused_recv_streams: HashMap<u32, u32>,
    encoder: HpackEncoder,
    /// Reusable buffer for HPACK-encoded response header blocks.
    scratch_block: Vec<u8>,
    /// Encoded trailer blocks for responses whose body has not ended yet.
    response_trailers: HashMap<u32, Vec<u8>>,
    shutdown_since: Option<Instant>,
    ping_sent: Option<Instant>,
    /// Last time the peer sent anything; kept only while keepalive is on.
    last_heard: Option<Instant>,
}

impl H2Conn {
    pub fn new(cfg: H2Config) -> Self {
        Self {
            cfg,
            preface_seen: false,
            server_settings_sent: false,
            peer_max_frame_size: DEFAULT_MAX_FRAME_SIZE,
            last_stream_id: 0,
            seen_stream_id: 0,
            skipped_ids: (1, 0),
            forgotten_drain_id: 0,
            active_streams: HashMap::with_capacity(16),
            open_response_streams: HashMap::with_capacity(16),
            continuation: None,
            partial_head: None,
            draining: Vec::new(),
            hpack: HpackDecoder::new(4096, cfg.max_header_list_size)
                .with_table_limit(cfg.header_table_size.max(HPACK_TABLE_LIMIT)),
            encoder: HpackEncoder::new(cfg.header_table_size),
            scratch_block: Vec::with_capacity(128),
            response_trailers: HashMap::new(),
            shutdown_since: None,
            ping_sent: None,
            last_heard: None,
            rst_count: 0,
            rst_window_start: None,
            clock: Instant::now,
            empty_frame_count: 0,
            ctrl_flood: FloodBucket::default(),
            goaway_sent: false,
            closed: false,
            conn_send_window: INITIAL_WINDOW_SIZE as i64,
            conn_send_deficit: 0,
            peer_initial_window: INITIAL_WINDOW_SIZE as i64,
            out_streams: HashMap::new(),
            queued_streams: BTreeSet::new(),
            last_incremental_stream: [0; 8],
            incremental_turn: [false; 8],
            queued_bytes: 0,
            stream_priorities: HashMap::new(),
            idle_priorities: BTreeMap::new(),
            early_credit: HashMap::new(),
            client_settings_seen: false,
            out_progress: None,
            paused_recv_streams: HashMap::new(),
        }
    }

    /// Response streams the connection still owes the peer: not yet ended, or ended with bytes
    /// held back by flow control.
    pub fn active_response_streams(&self) -> usize {
        self.open_response_streams.len()
            + self
                .out_streams
                .keys()
                .filter(|id| !self.open_response_streams.contains_key(id))
                .count()
    }

    fn queued_response_bytes(&self) -> usize {
        self.queued_bytes
    }

    fn open_stream_count(&self) -> usize {
        self.active_streams.len()
            + self
                .open_response_streams
                .keys()
                .filter(|id| !self.active_streams.contains_key(id))
                .count()
            + self
                .out_streams
                .keys()
                .filter(|id| {
                    !self.active_streams.contains_key(id)
                        && !self.open_response_streams.contains_key(id)
                })
                .count()
    }

    /// Emit the initial server `SETTINGS` frame and connection `WINDOW_UPDATE` once.
    pub fn ensure_server_preface(&mut self, out: &mut Vec<u8>) {
        if self.server_settings_sent {
            return;
        }
        self.server_settings_sent = true;
        // MAX_CONCURRENT_STREAMS (3), INITIAL_WINDOW_SIZE (4), MAX_HEADER_LIST_SIZE (6), and the
        // rest only when they differ from the protocol's defaults.
        let mut payload = Vec::with_capacity(42);
        let mut setting = |id: u16, value: u32| {
            payload.extend_from_slice(&id.to_be_bytes());
            payload.extend_from_slice(&value.to_be_bytes());
        };
        setting(3, self.cfg.max_concurrent_streams);
        setting(4, self.cfg.initial_window_size);
        setting(6, self.cfg.max_header_list_size as u32);
        // NO_RFC7540_PRIORITIES (RFC 9218 §2.1).
        setting(9, 1);
        if self.cfg.header_table_size != HPACK_TABLE_LIMIT {
            setting(1, self.cfg.header_table_size as u32);
        }
        if self.cfg.max_frame_size != DEFAULT_MAX_FRAME_SIZE {
            setting(5, self.cfg.max_frame_size as u32);
        }
        if self.cfg.enable_connect_protocol {
            setting(8, 1);
        }
        write_frame(FRAME_SETTINGS, 0, 0, &payload, out);

        // The connection window only grows by WINDOW_UPDATE; large uploads need more than 64 KiB.
        let delta = self
            .cfg
            .connection_window_size
            .saturating_sub(INITIAL_WINDOW_SIZE as u32);
        if delta > 0 {
            write_frame(FRAME_WINDOW_UPDATE, 0, 0, &delta.to_be_bytes(), out);
        }
    }

    /// Feed raw bytes from TCP/TLS into the HTTP/2 parser.
    pub fn feed(&mut self, buf: &[u8], write_buf: &mut Vec<u8>) -> H2FeedResult {
        let mut res = H2FeedResult::default();
        if self.closed {
            res.consumed = buf.len();
            res.close_after_write = true;
            return res;
        }

        let mut pos = 0usize;
        if !self.preface_seen {
            if buf.len() < CLIENT_PREFACE.len() {
                if !CLIENT_PREFACE.starts_with(buf) {
                    self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                    res.consumed = buf.len();
                    res.close_after_write = true;
                }
                return res;
            }
            if &buf[..CLIENT_PREFACE.len()] != CLIENT_PREFACE {
                self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                res.consumed = buf.len();
                res.close_after_write = true;
                return res;
            }
            self.preface_seen = true;
            pos = CLIENT_PREFACE.len();
            self.ensure_server_preface(write_buf);
        }

        if self.cfg.ping_interval.is_some() && pos < buf.len() {
            self.last_heard = Some((self.clock)());
        }
        let first_frame = pos;
        while pos + 9 <= buf.len() {
            if self.rst_count > self.cfg.max_rst_streams {
                break;
            }
            let len = ((buf[pos] as usize) << 16)
                | ((buf[pos + 1] as usize) << 8)
                | (buf[pos + 2] as usize);
            let ftype = buf[pos + 3];
            let flags = buf[pos + 4];
            let stream_id = u32::from_be_bytes([
                buf[pos + 5] & 0x7F,
                buf[pos + 6],
                buf[pos + 7],
                buf[pos + 8],
            ]);

            if len > self.cfg.max_frame_size {
                self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
                res.consumed = buf.len();
                res.close_after_write = true;
                return res;
            }
            if pos + 9 + len > buf.len() {
                break;
            }

            let payload = &buf[pos + 9..pos + 9 + len];
            pos += 9 + len;

            // If we're expecting a CONTINUATION frame, any other frame is a PROTOCOL_ERROR.
            if self.continuation.is_some() && ftype != FRAME_CONTINUATION {
                self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return res;
            }

            // The first frame after the preface must be the client's own SETTINGS (RFC 9113 §3.4).
            if !self.client_settings_seen {
                if ftype == FRAME_SETTINGS && (flags & FLAG_ACK) == 0 {
                    self.client_settings_seen = true;
                } else {
                    self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                    res.consumed = pos;
                    res.close_after_write = true;
                    return res;
                }
            }

            let keep_open =
                match ftype {
                    FRAME_SETTINGS => self
                        .handle_settings_frame(stream_id, flags, payload, pos, write_buf, &mut res),
                    FRAME_PING => {
                        self.handle_ping_frame(stream_id, flags, payload, pos, write_buf, &mut res)
                    }
                    FRAME_WINDOW_UPDATE => self
                        .handle_window_update_frame(stream_id, payload, pos, write_buf, &mut res),
                    FRAME_PRIORITY => {
                        self.handle_priority_frame(stream_id, payload, pos, write_buf, &mut res)
                    }
                    FRAME_PRIORITY_UPDATE => self
                        .handle_priority_update_frame(stream_id, payload, pos, write_buf, &mut res),
                    FRAME_RST_STREAM => {
                        self.handle_rst_stream_frame(stream_id, payload, pos, write_buf, &mut res)
                    }
                    FRAME_GOAWAY => self.handle_goaway_frame(pos, &mut res),
                    FRAME_PUSH_PROMISE => {
                        // Clients cannot push to servers (RFC 9113 §8.4).
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        false
                    }
                    FRAME_HEADERS => self
                        .handle_headers_frame(stream_id, flags, payload, pos, write_buf, &mut res),
                    FRAME_CONTINUATION => self.handle_continuation_frame(
                        stream_id, flags, payload, pos, write_buf, &mut res,
                    ),
                    FRAME_DATA => {
                        self.handle_data_frame(stream_id, flags, payload, pos, write_buf, &mut res)
                    }
                    // RFC 9113 §4.1: unknown frame types MUST be ignored.
                    _ => true,
                };
            if !keep_open {
                return res;
            }
        }

        if self.rst_count > self.cfg.max_rst_streams {
            self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
            res.consumed = buf.len();
            res.close_after_write = true;
            return res;
        }
        self.note_partial_head(&buf[pos..], pos > first_frame);
        res.consumed = pos;
        res
    }

    fn finalize_request(
        &mut self,
        stream_id: u32,
        st: InStream,
        out: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) {
        if self.request_expired(st.started) {
            self.reset_stream(stream_id, ERR_CANCEL, out);
            return;
        }
        self.ctrl_flood.credit(8);
        self.open_response_streams.insert(stream_id, ());
        let over_max_body = st.body.len() > self.cfg.max_body_size
            || st
                .declared_cl
                .is_some_and(|cl| cl > self.cfg.max_body_size as u64);
        // Judged on the value the request's URL is built from, which a `host` field overrides.
        res.events
            .push(st.into_request_event(stream_id, over_max_body, false, false, false));
    }
}

#[cfg(test)]
mod tests;
