//! Sans-I/O RFC 9113 HTTP/2 + RFC 7541 HPACK server engine with full Huffman decoding,
//! multiplexed streams, flow control, graceful GOAWAY, and rapid-reset (CVE-2023-44487) guards.

mod frame;
mod hpack;

pub use frame::{
    CLIENT_PREFACE, ERR_CANCEL, ERR_COMPRESSION_ERROR, ERR_ENHANCE_YOUR_CALM,
    ERR_FLOW_CONTROL_ERROR, ERR_FRAME_SIZE_ERROR, ERR_INTERNAL_ERROR, ERR_NO_ERROR,
    ERR_PROTOCOL_ERROR, ERR_REFUSED_STREAM, ERR_STREAM_CLOSED,
};

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Bound::{Excluded, Included};
use std::sync::Arc;
use std::time::{Duration, Instant};

use frame::*;
use hpack::*;
pub(crate) use hpack::{encode_hpack_int, HUFFMAN_TABLE, STATIC_TABLE};
use crate::hpack_encoder::{encode_stateless, HpackEncoder};
use crate::{is_valid_header_name, is_valid_host, method_to_idx};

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

#[derive(Debug, Clone)]
pub struct H2Request {
    pub stream_id: u32,
    pub method_idx: u8,
    pub method: String,
    pub path: String,
    pub query: String,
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

/// RFC 9218 extensible stream priority: lower `urgency` (0..=7, default 3) goes first,
/// and `incremental` streams at the same urgency interleave frames round-robin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct StreamPriority {
    urgency: u8,
    incremental: bool,
}

impl StreamPriority {
    /// Send order: urgency, then non-incremental before incremental, then stream id.
    fn key(self, stream_id: u32) -> (u8, bool, u32) {
        (self.urgency, self.incremental, stream_id)
    }
}

impl Default for StreamPriority {
    fn default() -> Self {
        Self {
            urgency: 3,
            incremental: false,
        }
    }
}

/// An sf-integer in 0..=7. It allows `00` and `-0` but no `+`, which `parse` would accept.
fn urgency_value(val: &str) -> Option<u8> {
    if val.starts_with('+') {
        return None;
    }
    val.parse::<u8>()
        .ok()
        .or_else(|| {
            let digits = val.strip_prefix('-')?;
            (!digits.is_empty() && digits.bytes().all(|b| b == b'0')).then_some(0)
        })
        .filter(|urgency| *urgency <= 7)
}

/// Parse an RFC 9218 `Priority` dictionary field (`u=0..7`, `i` / `i=?1` / `i=?0`).
/// Unknown parameters and malformed members are ignored per RFC 9218 §4.
fn parse_priority_header(value: &str) -> StreamPriority {
    let mut prio = StreamPriority::default();
    let (mut quoted, mut escaped) = (false, false);
    // A comma inside a quoted string does not end a Dictionary member.
    let member_end = |c: char| {
        if escaped {
            escaped = false;
        } else if quoted && c == '\\' {
            escaped = true;
        } else if c == '"' {
            quoted = !quoted;
        } else {
            return c == ',' && !quoted;
        }
        false
    };
    for raw_member in value.split(member_end) {
        let member = raw_member.trim();
        if member.is_empty() {
            continue;
        }
        // Strip optional Structured Fields parameters (`;foo=bar`).
        let core = member.split(';').next().unwrap_or("").trim();
        // A bare key is Boolean true.
        let (key, val) = core
            .split_once('=')
            .map_or((core, "?1"), |(k, v)| (k.trim(), v.trim()));
        // The last value of a key replaces earlier ones, even when it is then unusable.
        match key {
            "u" => prio.urgency = urgency_value(val).unwrap_or(StreamPriority::default().urgency),
            "i" => prio.incremental = val == "?1",
            _ => {}
        }
    }
    prio
}

/// A response body still owed to the peer: sent as its flow-control windows open.
struct OutStream {
    window: i64,
    buf: Vec<u8>,
    sent: usize,
    end: bool,
    blocked: bool,
    priority: StreamPriority,
    /// Encoded trailer block that closes the stream once `buf` has gone.
    trailers: Option<Vec<u8>>,
}

/// RFC 3986 section 3.1.
fn is_uri_scheme(value: &str) -> bool {
    value.starts_with(|c: char| c.is_ascii_alphabetic())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

/// A field name or value HTTP/2 refuses: upper-case or non-token names, NUL/CR/LF in a value, or a
/// connection-specific field (RFC 9113 sections 8.2 and 8.2.2).
fn invalid_field(name: &str, val: &str) -> bool {
    name.bytes().any(|b| b.is_ascii_uppercase())
        // A UTF-8 lead byte of 0xC4 or more starts a character past U+00FF.
        || val.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n' | 0xc4..))
        || !is_valid_header_name(name)
        || connection_specific(name, val)
}

/// A field HTTP/2 refuses in trailers (RFC 9113 §8.1, RFC 9110 §6.5.1): anything invalid as an
/// ordinary field, pseudo-headers, or message-framing/routing fields forbidden in trailers.
fn invalid_trailer_field(name: &str, val: &str) -> bool {
    name.starts_with(':')
        || invalid_field(name, val)
        || matches!(name, "content-length" | "host" | "trailer" | "te")
}

fn connection_specific(name: &str, val: &str) -> bool {
    matches!(
        name,
        "connection" | "keep-alive" | "transfer-encoding" | "upgrade" | "proxy-connection"
    ) || (name == "te" && !val.eq_ignore_ascii_case("trailers"))
}

impl OutStream {
    fn new(window: i64, priority: StreamPriority) -> Self {
        Self {
            window,
            buf: Vec::new(),
            sent: 0,
            end: false,
            blocked: false,
            priority,
            trailers: None,
        }
    }

    fn backlog(&self) -> usize {
        self.buf.len() - self.sent
    }
}

struct HeaderContinuation {
    stream_id: u32,
    end_stream: bool,
    block: Vec<u8>,
    started: Instant,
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
    goaway_sent: bool,
    closed: bool,
    conn_send_window: i64,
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
            goaway_sent: false,
            closed: false,
            conn_send_window: INITIAL_WINDOW_SIZE as i64,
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

    /// Cancel expired uploads and return `(close_conn, expired_stream_ids)`.
    /// An incomplete HPACK block requires closing the connection.
    pub fn drain_expired_streams(&mut self, now: Instant, out: &mut Vec<u8>) -> (bool, Vec<u32>) {
        let Some(timeout) = self.cfg.request_timeout else {
            return (false, Vec::new());
        };
        if self
            .continuation
            .as_ref()
            .is_some_and(|cont| now.saturating_duration_since(cont.started) >= timeout)
        {
            return (true, Vec::new());
        }
        let expired: Vec<u32> = self
            .active_streams
            .iter()
            .filter(|(_, stream)| {
                !stream.is_ws_connect
                    && !stream.is_connect_tunnel
                    && now.saturating_duration_since(stream.started) >= timeout
            })
            .map(|(&id, _)| id)
            .collect();
        for &id in &expired {
            self.reset_stream(id, ERR_CANCEL, out);
        }
        (false, expired)
    }

    /// Cancel expired uploads. An incomplete HPACK block requires closing the connection.
    pub fn expire_requests(&mut self, now: Instant, out: &mut Vec<u8>) -> bool {
        self.drain_expired_streams(now, out).0
    }

    /// Queued outbound HTTP/2 DATA bytes waiting on flow control for `stream_id`.
    pub fn stream_queued_bytes(&self, stream_id: u32) -> usize {
        self.out_streams
            .get(&stream_id)
            .map_or(0, OutStream::backlog)
    }

    fn request_expired(&self, started: Instant) -> bool {
        self.cfg
            .request_timeout
            .is_some_and(|timeout| (self.clock)().saturating_duration_since(started) >= timeout)
    }

    /// When the oldest header block still arriving began: a partly received `HEADERS` frame, or one
    /// waiting for its `CONTINUATION` frames.
    pub fn oldest_incomplete_head(&self) -> Option<Instant> {
        let waiting = self.continuation.as_ref().map(|cont| cont.started);
        [waiting, self.partial_head].into_iter().flatten().min()
    }

    /// `rest` is what a read left unparsed. A frame too short to show its type may be a header frame.
    fn note_partial_head(&mut self, rest: &[u8], advanced: bool) {
        let may_be_head = !rest.is_empty() && rest.get(3).is_none_or(|&t| t == FRAME_HEADERS);
        if !may_be_head {
            self.partial_head = None;
        } else if advanced || self.partial_head.is_none() {
            self.partial_head = Some((self.clock)());
        }
    }

    /// After a header block: a request neither being received nor already answered was refused.
    fn drain_if_refused(&mut self, stream_id: u32, end_stream: bool) {
        if !end_stream
            && !self.active_streams.contains_key(&stream_id)
            && !self.draining.iter().any(|&(id, _)| id == stream_id)
        {
            self.drain_stream(stream_id, false);
        }
    }

    /// A stream nobody has opened. The server never pushes, so every even id stays idle.
    fn is_idle(&self, stream_id: u32) -> bool {
        stream_id & 1 == 0 || stream_id > self.seen_stream_id
    }

    fn note_opened(&mut self, stream_id: u32) {
        let next = if self.seen_stream_id == 0 {
            1
        } else {
            self.seen_stream_id + 2
        };
        if stream_id > next {
            self.skipped_ids = (next, stream_id - 2);
        }
        self.seen_stream_id = self.seen_stream_id.max(stream_id);
    }

    fn drain_stream(&mut self, stream_id: u32, rst_owed: bool) {
        if let Some(entry) = self.draining.iter_mut().find(|(id, _)| *id == stream_id) {
            entry.1 |= rst_owed;
            return;
        }
        if self.draining.len() >= DRAINING_LIMIT {
            let (forgotten, _) = self.draining.remove(0);
            self.forgotten_drain_id = self.forgotten_drain_id.max(forgotten);
        }
        self.draining.push((stream_id, rst_owed));
    }

    /// `DATA` for a stream that takes none. The peer may still be sending what was in flight when the
    /// server cut the stream short; anything else makes the server reset, and counts as such.
    fn stray_data(
        &mut self,
        stream_id: u32,
        end_stream: bool,
        out: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) {
        if let Some(at) = self.draining.iter().position(|&(id, _)| id == stream_id) {
            if std::mem::take(&mut self.draining[at].1) {
                write_rst_stream(stream_id, ERR_STREAM_CLOSED, out);
            }
            if end_stream {
                self.draining.remove(at);
            }
            return;
        }
        let owed = self.open_response_streams.contains_key(&stream_id)
            || self.out_streams.contains_key(&stream_id);
        self.fault(stream_id, ERR_STREAM_CLOSED, out);
        if owed {
            res.events.push(H2Event::StreamReset(stream_id));
        }
    }

    /// Whether `len` more bytes exceed what a paused stream was allowed to send. A paused stream
    /// gets no credit, so everything since the pause counts against one window.
    fn overruns(&self, stream_id: u32, len: u32) -> bool {
        // The protocol's default applies until the peer has seen a smaller setting.
        let window = self.cfg.initial_window_size.max(INITIAL_WINDOW_SIZE as u32);
        self.paused_recv_streams
            .get(&stream_id)
            .is_some_and(|held| held.saturating_add(len) > window)
    }

    /// Since when response bytes held by the peer's flow-control windows have not moved.
    pub fn output_stalled_since(&self) -> Option<Instant> {
        self.out_progress
            .filter(|_| self.queued_response_bytes() > 0)
    }

    /// Whether the peer has caused more stream resets than the window allows, counting this one.
    fn count_reset(&mut self) -> bool {
        let now = (self.clock)();
        match self.rst_window_start {
            Some(start) if now.saturating_duration_since(start) < RST_WINDOW => {
                self.rst_count += 1;
            }
            _ => {
                self.rst_window_start = Some(now);
                self.rst_count = 1;
            }
        }
        self.rst_count > self.cfg.max_rst_streams
    }

    /// Reset a stream the peer broke. Counted with its own `RST_STREAM`s: a peer that makes the
    /// server reset is as costly as one that resets (CVE-2025-8671).
    fn fault(&mut self, stream_id: u32, error_code: u32, out: &mut Vec<u8>) {
        self.reset_stream(stream_id, error_code, out);
        let _ = self.count_reset();
    }

    fn reset_and_emit(
        &mut self,
        stream_id: u32,
        error_code: u32,
        notify: bool,
        out: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) {
        self.fault(stream_id, error_code, out);
        if notify {
            res.events.push(H2Event::StreamReset(stream_id));
        }
    }

    fn encode_response(
        &mut self,
        status: u16,
        headers: &[(&str, &str)],
        content_length: Option<&str>,
        out: &mut Vec<u8>,
    ) {
        self.encoder.begin(out);
        let mut digits = itoa::Buffer::new();
        self.encoder
            .field(":status", digits.format(status).as_bytes(), out);
        for &(name, value) in headers {
            let lower;
            let name = if name.bytes().any(|byte| byte.is_ascii_uppercase()) {
                lower = name.to_ascii_lowercase();
                lower.as_str()
            } else {
                name
            };
            if matches!(
                name,
                "connection"
                    | "keep-alive"
                    | "transfer-encoding"
                    | "upgrade"
                    | "proxy-connection"
                    | "date"
            ) {
                continue;
            }
            crate::with_latin1(value, |wire| self.encoder.field(name, wire, out));
        }
        self.encoder.field("date", &crate::date::now(), out);
        if let Some(cl) = content_length {
            self.encoder.field("content-length", cl.as_bytes(), out);
        }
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

    /// RFC 9218 §7.1. `Err` is the connection error code.
    fn priority_update(&mut self, stream_id: u32, payload: &[u8]) -> Result<(), u32> {
        if stream_id != 0 {
            return Err(ERR_PROTOCOL_ERROR);
        }
        let Some((id, value)) = payload.split_first_chunk::<4>() else {
            return Err(ERR_FRAME_SIZE_ERROR);
        };
        let id = u32::from_be_bytes(*id) & 0x7FFF_FFFF;
        // Nothing is ever pushed, so an even id names an idle push stream.
        if id & 1 == 0 {
            return Err(ERR_PROTOCOL_ERROR);
        }
        let Ok(value) = std::str::from_utf8(value) else {
            return Ok(());
        };
        let priority = parse_priority_header(value);
        if id > self.seen_stream_id {
            if !self.idle_priorities.contains_key(&id)
                && self.open_stream_count() + self.idle_priorities.len()
                    >= self.cfg.max_concurrent_streams as usize
            {
                return Err(ERR_PROTOCOL_ERROR);
            }
            self.idle_priorities.insert(id, priority);
        } else if let Some(os) = self.out_streams.get_mut(&id) {
            if self.queued_streams.remove(&os.priority.key(id)) {
                self.queued_streams.insert(priority.key(id));
            }
            os.priority = priority;
        } else if self.open_response_streams.contains_key(&id)
            || self
                .active_streams
                .get(&id)
                .is_some_and(|st| !(st.streaming || st.is_ws_connect || st.is_connect_tunnel))
        {
            // Kept only while a response is still to come, so nothing is left behind.
            self.stream_priorities.insert(id, priority);
        }
        Ok(())
    }

    /// The buffered priority of a stream being opened. Lower ids can no longer open.
    fn take_idle_priority(&mut self, stream_id: u32) -> Option<StreamPriority> {
        let later = self.idle_priorities.split_off(&(stream_id + 1));
        std::mem::replace(&mut self.idle_priorities, later).remove(&stream_id)
    }

    fn remove_out_stream(&mut self, stream_id: u32) {
        if let Some(stream) = self.out_streams.remove(&stream_id) {
            self.queued_bytes -= stream.backlog();
            self.queued_streams.remove(&stream.priority.key(stream_id));
        }
    }

    fn new_out_stream(&mut self, stream_id: u32) -> OutStream {
        let credit = self.early_credit.remove(&stream_id).unwrap_or(0);
        let priority = self
            .stream_priorities
            .remove(&stream_id)
            .unwrap_or_default();
        OutStream::new(self.peer_initial_window + credit, priority)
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

            match ftype {
                FRAME_SETTINGS => {
                    if stream_id != 0 {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    if (flags & FLAG_ACK) != 0 {
                        if !payload.is_empty() {
                            self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
                            res.consumed = pos;
                            res.close_after_write = true;
                            return res;
                        }
                        // Blocks sent before this may still use the default table.
                        if self.server_settings_sent {
                            self.hpack.limit_table(self.cfg.header_table_size);
                        }
                    } else {
                        if !payload.len().is_multiple_of(6) {
                            self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
                            res.consumed = pos;
                            res.close_after_write = true;
                            return res;
                        }
                        let mut window_opened = false;
                        for chunk in payload.as_chunks::<6>().0 {
                            let id = u16::from_be_bytes([chunk[0], chunk[1]]);
                            let val = u32::from_be_bytes([chunk[2], chunk[3], chunk[4], chunk[5]]);
                            match id {
                                4 => {
                                    // INITIAL_WINDOW_SIZE: moves every open stream's send window.
                                    if i64::from(val) > MAX_WINDOW {
                                        self.send_goaway_internal(
                                            ERR_FLOW_CONTROL_ERROR,
                                            write_buf,
                                        );
                                        res.consumed = pos;
                                        res.close_after_write = true;
                                        return res;
                                    }
                                    let delta = i64::from(val) - self.peer_initial_window;
                                    self.peer_initial_window = i64::from(val);
                                    let mut overflow = false;
                                    for (&id, os) in &mut self.out_streams {
                                        let was_open = os.window > 0;
                                        os.window += delta;
                                        overflow |= os.window > MAX_WINDOW;
                                        if was_open != (os.window > 0) && os.backlog() > 0 {
                                            let key = os.priority.key(id);
                                            if was_open {
                                                self.queued_streams.remove(&key);
                                            } else {
                                                self.queued_streams.insert(key);
                                            }
                                        }
                                    }
                                    overflow |= self.early_credit.values().any(|credit| {
                                        self.peer_initial_window + credit > MAX_WINDOW
                                    });
                                    if overflow {
                                        self.send_goaway_internal(
                                            ERR_FLOW_CONTROL_ERROR,
                                            write_buf,
                                        );
                                        res.consumed = pos;
                                        res.close_after_write = true;
                                        return res;
                                    }
                                    window_opened = true;
                                }
                                5 => {
                                    // MAX_FRAME_SIZE
                                    if (val as usize) < DEFAULT_MAX_FRAME_SIZE
                                        || (val as usize) > MAX_ALLOWED_FRAME_SIZE
                                    {
                                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                                        res.consumed = pos;
                                        res.close_after_write = true;
                                        return res;
                                    }
                                    self.peer_max_frame_size = val as usize;
                                }
                                // HEADER_TABLE_SIZE: how much the peer's decoder will hold.
                                1 => self.encoder.set_peer_max(val as usize),
                                // ENABLE_PUSH (RFC 9113 §6.5.2) and NO_RFC7540_PRIORITIES
                                // (RFC 9218 §2.1) are 0 or 1.
                                2 | 9 if val > 1 => {
                                    self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                                    res.consumed = pos;
                                    res.close_after_write = true;
                                    return res;
                                }
                                _ => {}
                            }
                        }
                        write_frame(FRAME_SETTINGS, FLAG_ACK, 0, &[], write_buf);
                        if window_opened {
                            self.flush_all(write_buf, &mut res.writable);
                        }
                    }
                }
                FRAME_PING => {
                    if stream_id != 0 || payload.len() != 8 {
                        self.send_goaway_internal(
                            if stream_id != 0 {
                                ERR_PROTOCOL_ERROR
                            } else {
                                ERR_FRAME_SIZE_ERROR
                            },
                            write_buf,
                        );
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    if (flags & FLAG_ACK) == 0 {
                        write_frame(FRAME_PING, FLAG_ACK, 0, payload, write_buf);
                    } else if payload == PING_KEEPALIVE {
                        self.ping_sent = None;
                    } else if payload == PING_SHUTDOWN && self.shutdown_since.is_some() {
                        // Whatever the peer sent before seeing the first GOAWAY has arrived.
                        self.send_goaway_internal(ERR_NO_ERROR, write_buf);
                        if self.is_idle_connection() {
                            res.consumed = pos;
                            res.close_after_write = true;
                            return res;
                        }
                    }
                }
                FRAME_WINDOW_UPDATE => {
                    if payload.len() != 4 {
                        self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    if stream_id != 0 && self.is_idle(stream_id) {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    let inc =
                        u32::from_be_bytes([payload[0] & 0x7F, payload[1], payload[2], payload[3]]);
                    if inc == 0 {
                        if stream_id == 0 {
                            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                            res.consumed = pos;
                            res.close_after_write = true;
                            return res;
                        } else {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            res.events.push(H2Event::StreamReset(stream_id));
                        }
                    } else if stream_id == 0 {
                        self.conn_send_window += i64::from(inc);
                        if self.conn_send_window > MAX_WINDOW {
                            self.send_goaway_internal(ERR_FLOW_CONTROL_ERROR, write_buf);
                            res.consumed = pos;
                            res.close_after_write = true;
                            return res;
                        }
                        self.flush_all(write_buf, &mut res.writable);
                    } else if let Some(os) = self.out_streams.get_mut(&stream_id) {
                        os.window += i64::from(inc);
                        if os.window > MAX_WINDOW {
                            self.fault(stream_id, ERR_FLOW_CONTROL_ERROR, write_buf);
                            res.events.push(H2Event::StreamReset(stream_id));
                        } else {
                            self.flush_stream(stream_id, write_buf, &mut res.writable);
                        }
                    } else if self.active_streams.contains_key(&stream_id)
                        || self.open_response_streams.contains_key(&stream_id)
                    {
                        let credit = self.early_credit.entry(stream_id).or_insert(0);
                        *credit += i64::from(inc);
                        if self.peer_initial_window + *credit > MAX_WINDOW {
                            self.fault(stream_id, ERR_FLOW_CONTROL_ERROR, write_buf);
                            res.events.push(H2Event::StreamReset(stream_id));
                        }
                    }
                }
                FRAME_PRIORITY => {
                    if stream_id == 0 || payload.len() != 5 {
                        self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    if depends_on(payload, stream_id) {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                }
                FRAME_PRIORITY_UPDATE => {
                    if let Err(code) = self.priority_update(stream_id, payload) {
                        self.send_goaway_internal(code, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                }
                FRAME_RST_STREAM => {
                    if stream_id == 0 || payload.len() != 4 {
                        self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    if self.is_idle(stream_id) {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    let flooding = self.count_reset();
                    self.draining.retain(|&(id, _)| id != stream_id);
                    self.active_streams.remove(&stream_id);
                    self.open_response_streams.remove(&stream_id);
                    self.remove_out_stream(stream_id);
                    self.response_trailers.remove(&stream_id);
                    self.stream_priorities.remove(&stream_id);
                    self.early_credit.remove(&stream_id);
                    self.paused_recv_streams.remove(&stream_id);
                    res.events.push(H2Event::StreamReset(stream_id));
                    // Rapid-reset DoS protection (CVE-2023-44487).
                    if flooding {
                        self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                }
                FRAME_GOAWAY => {
                    res.events.push(H2Event::GoAway);
                    if self.active_response_streams() == 0 && self.active_streams.is_empty() {
                        self.closed = true;
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                }
                FRAME_PUSH_PROMISE => {
                    // Clients cannot push to servers (RFC 9113 §8.4).
                    self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                    res.consumed = pos;
                    res.close_after_write = true;
                    return res;
                }
                FRAME_HEADERS => {
                    if stream_id == 0 || (stream_id & 1) == 0 {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    let Some(frag) = strip_headers_padding_and_priority(payload, flags, stream_id)
                    else {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    };
                    let end_stream = (flags & FLAG_END_STREAM) != 0;
                    let end_headers = (flags & FLAG_END_HEADERS) != 0;
                    let started = (self.clock)();
                    if !end_headers {
                        self.continuation = Some(HeaderContinuation {
                            stream_id,
                            end_stream,
                            block: frag.to_vec(),
                            started: self
                                .active_streams
                                .get(&stream_id)
                                .map_or(started, |stream| stream.started),
                        });
                    } else if let Err(conn_err) = self.handle_header_block(
                        stream_id, end_stream, frag, started, write_buf, &mut res,
                    ) {
                        self.send_goaway_internal(conn_err, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    } else {
                        self.drain_if_refused(stream_id, end_stream);
                    }
                }
                FRAME_CONTINUATION => {
                    let Some(mut cont) = self.continuation.take() else {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    };
                    if cont.stream_id != stream_id || self.request_expired(cont.started) {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    if cont.block.len() + payload.len() > self.cfg.max_header_list_size * 2 {
                        self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    if payload.is_empty() && (flags & FLAG_END_HEADERS) == 0 {
                        self.empty_frame_count += 1;
                        if self.empty_frame_count > self.cfg.max_empty_frames {
                            self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
                            res.consumed = pos;
                            res.close_after_write = true;
                            return res;
                        }
                    }
                    cont.block.extend_from_slice(payload);
                    if (flags & FLAG_END_HEADERS) != 0 {
                        if let Err(conn_err) = self.handle_header_block(
                            cont.stream_id,
                            cont.end_stream,
                            &cont.block,
                            cont.started,
                            write_buf,
                            &mut res,
                        ) {
                            self.send_goaway_internal(conn_err, write_buf);
                            res.consumed = pos;
                            res.close_after_write = true;
                            return res;
                        }
                        self.drain_if_refused(cont.stream_id, cont.end_stream);
                    } else {
                        self.continuation = Some(cont);
                    }
                }
                FRAME_DATA => {
                    if stream_id == 0 {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    if self.is_idle(stream_id) {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    }
                    let Some(data) = strip_padding(payload, flags) else {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return res;
                    };
                    let end_stream = (flags & FLAG_END_STREAM) != 0;
                    if data.is_empty() && !end_stream {
                        self.empty_frame_count += 1;
                        if self.empty_frame_count > self.cfg.max_empty_frames {
                            self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
                            res.consumed = pos;
                            res.close_after_write = true;
                            return res;
                        }
                    }
                    // Replenish connection + stream flow-control windows (respecting stream recv pause).
                    if !payload.is_empty() {
                        let inc = payload.len() as u32;
                        write_frame(FRAME_WINDOW_UPDATE, 0, 0, &inc.to_be_bytes(), write_buf);
                        if self.overruns(stream_id, inc)
                            && self.active_streams.contains_key(&stream_id)
                        {
                            self.reset_and_emit(
                                stream_id,
                                ERR_FLOW_CONTROL_ERROR,
                                true,
                                write_buf,
                                &mut res,
                            );
                            continue;
                        }
                        if !end_stream && self.active_streams.contains_key(&stream_id) {
                            if let Some(held) = self.paused_recv_streams.get_mut(&stream_id) {
                                *held = held.saturating_add(inc);
                            } else {
                                write_frame(
                                    FRAME_WINDOW_UPDATE,
                                    0,
                                    stream_id,
                                    &inc.to_be_bytes(),
                                    write_buf,
                                );
                            }
                        }
                    }
                    let hard_cap = self
                        .cfg
                        .max_body_size
                        .saturating_add(self.cfg.oversize_window);
                    let buffered: usize =
                        self.active_streams.values().map(|st| st.body.len()).sum();
                    if self.active_streams.get(&stream_id).is_some_and(|st| {
                        !st.streaming && !st.is_ws_connect && !st.is_connect_tunnel
                    }) && buffered.saturating_add(data.len()) > hard_cap.max(CONN_BODY_LIMIT)
                    {
                        self.fault(stream_id, ERR_ENHANCE_YOUR_CALM, write_buf);
                        if !end_stream {
                            self.drain_stream(stream_id, false);
                        }
                        continue;
                    }
                    let mut remove_stream = false;
                    let mut too_large = false;
                    let mut streamed_chunk: Option<(Vec<u8>, bool)> = None;
                    if let Some(st) = self.active_streams.get_mut(&stream_id) {
                        if st.streaming || st.is_ws_connect || st.is_connect_tunnel {
                            let next_len = st.received_len.saturating_add(data.len() as u64);
                            if !st.is_ws_connect
                                && !st.is_connect_tunnel
                                && st.declared_cl.is_some_and(|cl| next_len > cl)
                            {
                                self.reset_and_emit(
                                    stream_id,
                                    ERR_PROTOCOL_ERROR,
                                    true,
                                    write_buf,
                                    &mut res,
                                );
                                if !end_stream {
                                    self.drain_stream(stream_id, false);
                                }
                                continue;
                            }
                            st.received_len = next_len;
                            if end_stream {
                                st.end_stream = true;
                                remove_stream = true;
                            }
                            if !data.is_empty() || end_stream {
                                streamed_chunk = Some((data.to_vec(), end_stream));
                            }
                        } else if st.body.len().saturating_add(data.len()) > hard_cap {
                            too_large = true;
                            remove_stream = true;
                        } else if st
                            .declared_cl
                            .is_some_and(|cl| (st.body.len() + data.len()) as u64 > cl)
                        {
                            // More body than content-length declared (RFC 9113 §8.1.1).
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            if !end_stream {
                                self.drain_stream(stream_id, false);
                            }
                            continue;
                        } else {
                            st.body.extend_from_slice(data);
                            st.received_len = st.body.len() as u64;
                            if end_stream {
                                st.end_stream = true;
                                remove_stream = true;
                            }
                        }
                    } else {
                        self.stray_data(stream_id, end_stream, write_buf, &mut res);
                        continue;
                    }
                    if let Some((chunk, is_end)) = streamed_chunk {
                        let (invalid_short, expired, notify_reset) = if remove_stream {
                            self.paused_recv_streams.remove(&stream_id);
                            self.active_streams.remove(&stream_id).map_or(
                                (false, false, false),
                                |st| {
                                    let short = !st.is_ws_connect
                                        && !st.is_connect_tunnel
                                        && st.declared_cl.is_some_and(|cl| cl != st.received_len);
                                    let exp = !st.is_ws_connect
                                        && !st.is_connect_tunnel
                                        && self.request_expired(st.started);
                                    (
                                        short,
                                        exp,
                                        st.streaming || st.is_ws_connect || st.is_connect_tunnel,
                                    )
                                },
                            )
                        } else {
                            (false, false, false)
                        };
                        if invalid_short {
                            self.reset_and_emit(
                                stream_id,
                                ERR_PROTOCOL_ERROR,
                                notify_reset,
                                write_buf,
                                &mut res,
                            );
                        } else if expired {
                            self.reset_and_emit(
                                stream_id,
                                ERR_CANCEL,
                                notify_reset,
                                write_buf,
                                &mut res,
                            );
                        } else {
                            res.events.push(H2Event::StreamData {
                                stream_id,
                                data: chunk,
                                end_stream: is_end,
                            });
                        }
                    } else if too_large {
                        self.active_streams.remove(&stream_id);
                        self.open_response_streams.insert(stream_id, ());
                        self.write_response(stream_id, 413, &[], None, write_buf);
                        if !end_stream {
                            self.drain_stream(stream_id, true);
                        }
                    } else if remove_stream {
                        if let Some(st) = self.active_streams.remove(&stream_id) {
                            if st.declared_cl.is_some_and(|cl| cl != st.body.len() as u64) {
                                self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            } else {
                                self.finalize_request(stream_id, st, write_buf, &mut res);
                            }
                        }
                    }
                }
                _ => {
                    // RFC 9113 §4.1: unknown frame types MUST be ignored.
                }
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

    fn handle_header_block(
        &mut self,
        stream_id: u32,
        end_stream: bool,
        block: &[u8],
        started: Instant,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> Result<(), u32> {
        let decoded = self
            .hpack
            .decode(block)
            .map_err(|_| ERR_COMPRESSION_ERROR)?;
        if stream_id <= self.seen_stream_id && !self.active_streams.contains_key(&stream_id) {
            // Trailers in flight when the server cut a stream short still count for the HPACK
            // table, which is why they are decoded first. Anything else is a peer error (§5.1).
            let Some(at) = self.draining.iter().position(|&(id, _)| id == stream_id) else {
                if stream_id <= self.forgotten_drain_id {
                    return Ok(());
                }
                let (first, last) = self.skipped_ids;
                return Err(if (first..=last).contains(&stream_id) {
                    ERR_PROTOCOL_ERROR
                } else {
                    ERR_STREAM_CLOSED
                });
            };
            if end_stream {
                self.draining.remove(at);
            }
            return Ok(());
        }
        self.note_opened(stream_id);
        // Check if this is trailing headers on an already-open stream.
        if let Some(st) = self.active_streams.get_mut(&stream_id) {
            if st.headers_done && end_stream && !st.is_ws_connect && !st.is_connect_tunnel {
                // Trailers are ordinary fields: a pseudo-header, a malformed name or value, or a
                // connection-specific field fails this stream (the table above is already in step).
                let notify = st.streaming;
                if decoded
                    .iter()
                    .any(|(name, val)| invalid_trailer_field(name, val))
                {
                    self.reset_and_emit(stream_id, ERR_PROTOCOL_ERROR, notify, write_buf, res);
                    return Ok(());
                }
                self.paused_recv_streams.remove(&stream_id);
                if let Some(mut st) = self.active_streams.remove(&stream_id) {
                    if st.streaming {
                        if st.declared_cl.is_some_and(|cl| cl != st.received_len) {
                            self.reset_and_emit(
                                stream_id,
                                ERR_PROTOCOL_ERROR,
                                true,
                                write_buf,
                                res,
                            );
                        } else if self.request_expired(st.started) {
                            self.reset_and_emit(stream_id, ERR_CANCEL, true, write_buf, res);
                        } else {
                            if !decoded.is_empty() {
                                res.events.push(H2Event::StreamTrailers {
                                    stream_id,
                                    trailers: owned_fields(&decoded),
                                });
                            }
                            res.events.push(H2Event::StreamData {
                                stream_id,
                                data: Vec::new(),
                                end_stream: true,
                            });
                        }
                    } else if st.declared_cl.is_some_and(|cl| cl != st.body.len() as u64) {
                        self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                    } else {
                        st.trailers = owned_fields(&decoded);
                        self.finalize_request(stream_id, st, write_buf, res);
                    }
                }
                return Ok(());
            }
            let notify = st.streaming || st.is_ws_connect || st.is_connect_tunnel;
            self.reset_and_emit(stream_id, ERR_PROTOCOL_ERROR, notify, write_buf, res);
            return Ok(());
        }

        let reprioritized = self.take_idle_priority(stream_id);
        if self.goaway_sent {
            self.fault(stream_id, ERR_REFUSED_STREAM, write_buf);
            return Ok(());
        }
        if self.open_stream_count() as u32 >= self.cfg.max_concurrent_streams {
            self.fault(stream_id, ERR_REFUSED_STREAM, write_buf);
            return Ok(());
        }
        self.last_stream_id = stream_id;

        let mut method: Option<String> = None;
        let mut raw_path: Option<String> = None;
        let mut authority: Option<String> = None;
        let mut has_pseudo_authority = false;
        let mut protocol: Option<String> = None;
        let mut seen_regular = false;
        let mut seen_scheme = false;
        let mut headers = Vec::with_capacity(decoded.len());
        let mut is_json_ct = false;
        let mut seen_content_type = false;
        let mut declared_cl: Option<u64> = None;
        let mut has_host = false;
        // Repeated field lines form one Dictionary (RFC 8941 §3.2).
        let mut priority_field = String::new();

        for (name, val) in decoded {
            // RFC 9113 §8.2: header field names MUST be lowercase.
            if name.bytes().any(|b| b.is_ascii_uppercase())
                || val.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n'))
                || (!name.starts_with(':') && !is_valid_header_name(&name))
            {
                self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                return Ok(());
            }
            if name.starts_with(':') {
                // A pseudo-header's value is UTF-8; a regular field's stays latin-1.
                let Some(val) = utf8_of(&val) else {
                    self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                    return Ok(());
                };
                if seen_regular {
                    self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                    return Ok(());
                }
                match &*name {
                    ":method" => {
                        if method.is_some() || !is_valid_header_name(&val) {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        method = Some(val);
                    }
                    ":path" => {
                        if raw_path.is_some()
                            || !(val.starts_with('/') || val == "*")
                            || val.bytes().any(|b| b <= b' ' || b == 0x7f)
                        {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        raw_path = Some(val);
                    }
                    ":authority" => {
                        if has_pseudo_authority {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        has_pseudo_authority = true;
                        authority = Some(val);
                    }
                    ":scheme" => {
                        if seen_scheme || !is_uri_scheme(&val) {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        seen_scheme = true;
                    }
                    ":protocol" => {
                        if !self.cfg.enable_connect_protocol || protocol.is_some() || val.is_empty()
                        {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        protocol = Some(val);
                    }
                    _ => {
                        self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                        return Ok(());
                    }
                }
                continue;
            }
            seen_regular = true;
            // RFC 9113 §8.2.2: forbidden connection-specific headers.
            if connection_specific(&name, &val) {
                self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                return Ok(());
            }
            if &*name == "host" {
                if has_host {
                    self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                    return Ok(());
                }
                has_host = true;
                if authority.is_none() {
                    authority = Some(val.to_string());
                }
            } else if &*name == "content-type" {
                // First occurrence wins, matching the HTTP/1 parser.
                if !seen_content_type {
                    seen_content_type = true;
                    let essence = val.split_once(';').map_or(&*val, |(e, _)| e).trim();
                    is_json_ct = essence.eq_ignore_ascii_case("application/json");
                }
            } else if &*name == "content-length" {
                let digits = val.trim();
                let parsed = if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                    None
                } else {
                    digits.parse::<u64>().ok()
                };
                match parsed {
                    Some(n) if declared_cl.is_none_or(|prev| prev == n) => declared_cl = Some(n),
                    _ => {
                        self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                        return Ok(());
                    }
                }
            } else if &*name == "priority" {
                if !priority_field.is_empty() {
                    priority_field.push(',');
                }
                priority_field.push_str(&val);
            }
            headers.push((name, val));
        }
        // A PRIORITY_UPDATE that came first outranks the header (RFC 9218 §7).
        let priority = reprioritized.unwrap_or_else(|| parse_priority_header(&priority_field));
        if priority != StreamPriority::default() {
            self.stream_priorities.insert(stream_id, priority);
        }

        let is_ws_connect = protocol
            .as_deref()
            .is_some_and(|p| p.eq_ignore_ascii_case("websocket"));
        let is_connect_tunnel = method.as_deref() == Some("CONNECT") && protocol.is_none();
        let valid_request = match method.as_deref() {
            None => false,
            Some("CONNECT") if protocol.is_none() => {
                raw_path.is_none()
                    && !seen_scheme
                    && has_pseudo_authority
                    && authority.as_deref().is_some_and(crate::is_authority_target)
                    && declared_cl.is_none()
            }
            Some("CONNECT") => {
                is_ws_connect
                    && raw_path.is_some()
                    && seen_scheme
                    && has_pseudo_authority
                    && !end_stream
                    && declared_cl.is_none()
            }
            _ => raw_path.is_some() && seen_scheme && protocol.is_none(),
        };
        if !valid_request {
            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
            return Ok(());
        }
        let method = method.unwrap_or_default();
        let raw_target = raw_path.unwrap_or_else(|| "/".to_owned());
        if self.cfg.max_uri_size > 0 && raw_target.len() > self.cfg.max_uri_size {
            self.open_response_streams.insert(stream_id, ());
            self.write_response(stream_id, 414, &[], None, write_buf);
            return Ok(());
        }
        if self.cfg.max_headers > 0 && headers.len() > self.cfg.max_headers {
            self.open_response_streams.insert(stream_id, ());
            self.write_response(stream_id, 431, &[], None, write_buf);
            return Ok(());
        }
        if !has_host {
            if let Some(ref auth) = authority {
                headers.push(("host".into(), auth.as_str().into()));
            }
        }

        let hard_cap =
            (self.cfg.max_body_size as u64).saturating_add(self.cfg.oversize_window as u64);
        if !self.cfg.stream_request_bodies && !is_ws_connect && !is_connect_tunnel {
            if let Some(cl) = declared_cl {
                if cl > hard_cap {
                    self.open_response_streams.insert(stream_id, ());
                    self.write_response(stream_id, 413, &[], None, write_buf);
                    if !end_stream {
                        self.drain_stream(stream_id, true);
                    }
                    return Ok(());
                }
            }
        }

        let (path, query) = match raw_target.find('?') {
            Some(pos) => (
                raw_target[..pos].to_owned(),
                raw_target[pos + 1..].to_owned(),
            ),
            None => (raw_target, String::new()),
        };

        let streaming = self.cfg.stream_request_bodies
            && !is_ws_connect
            && !is_connect_tunnel
            && !end_stream
            && declared_cl.is_none_or(|cl| cl > 0);
        let mut st = InStream {
            method,
            path,
            query,
            authority,
            headers,
            trailers: Vec::new(),
            is_json_ct,
            body: Vec::new(),
            declared_cl,
            received_len: 0,
            headers_done: true,
            end_stream,
            streaming,
            is_ws_connect,
            is_connect_tunnel,
            started,
        };

        if end_stream && !is_connect_tunnel {
            // Nothing follows the headers, so a declared body that is not empty never arrives.
            if st.declared_cl.is_some_and(|cl| cl != 0) {
                self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
            } else {
                self.finalize_request(stream_id, st, write_buf, res);
            }
        } else if is_ws_connect || is_connect_tunnel || streaming {
            self.open_response_streams.insert(stream_id, ());
            let host_valid = st
                .headers
                .iter()
                .find(|(name, _)| &**name == "host")
                .is_some_and(|(_, value)| is_valid_host(value));
            let method_idx = if is_ws_connect {
                0
            } else {
                method_to_idx(&st.method)
            };
            res.events.push(H2Event::Request(H2Request {
                stream_id,
                method_idx,
                method: if is_ws_connect {
                    "GET".to_owned()
                } else {
                    st.method.clone()
                },
                path: st.path.clone(),
                query: st.query.clone(),
                authority: st.authority.clone(),
                host_valid,
                is_json_ct: st.is_json_ct,
                over_max_body: false,
                is_ws_upgrade: is_ws_connect,
                is_connect_tunnel,
                streaming_body: streaming,
                headers: std::mem::take(&mut st.headers),
                trailers: Vec::new(),
                body: Vec::new(),
            }));
            if end_stream {
                res.events.push(H2Event::StreamData {
                    stream_id,
                    data: Vec::new(),
                    end_stream: true,
                });
            } else {
                self.active_streams.insert(stream_id, st);
            }
        } else {
            self.active_streams.insert(stream_id, st);
        }
        Ok(())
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
        self.open_response_streams.insert(stream_id, ());
        let over_max_body = st.body.len() > self.cfg.max_body_size
            || st
                .declared_cl
                .is_some_and(|cl| cl > self.cfg.max_body_size as u64);
        // Judged on the value the request's URL is built from, which a `host` field overrides.
        let host_valid = st
            .headers
            .iter()
            .find(|(name, _)| &**name == "host")
            .is_some_and(|(_, value)| is_valid_host(value));
        let method_idx = method_to_idx(&st.method);
        res.events.push(H2Event::Request(H2Request {
            stream_id,
            method_idx,
            method: st.method,
            path: st.path,
            query: st.query,
            authority: st.authority,
            host_valid,
            is_json_ct: st.is_json_ct,
            over_max_body,
            is_ws_upgrade: false,
            is_connect_tunnel: false,
            streaming_body: false,
            headers: st.headers,
            trailers: st.trailers,
            body: st.body,
        }));
    }

    /// Write an HTTP/2 `1xx` informational `HEADERS` frame (`100..=199`, excluding `101`)
    /// without `END_STREAM` before the final response headers are sent.
    #[inline(always)]
    fn take_scratch_block(&mut self) -> Vec<u8> {
        let mut block = std::mem::take(&mut self.scratch_block);
        block.clear();
        block
    }

    #[inline(always)]
    fn restore_scratch_block(&mut self, mut block: Vec<u8>) {
        if block.capacity() > 4096 {
            block.shrink_to(128);
        }
        self.scratch_block = block;
    }

    #[inline(always)]
    fn begin_status_block(&mut self, status: u16) -> Vec<u8> {
        let mut block = Vec::with_capacity(64);
        self.encoder.begin(&mut block);
        let mut digits = itoa::Buffer::new();
        self.encoder
            .field(":status", digits.format(status).as_bytes(), &mut block);
        block
    }

    #[inline(always)]
    fn is_omitted_non_body_header(name: &str) -> bool {
        matches!(
            name,
            "connection"
                | "keep-alive"
                | "transfer-encoding"
                | "upgrade"
                | "proxy-connection"
                | "content-length"
        )
    }

    pub fn write_informational(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) -> bool {
        if !(100..=199).contains(&status) || status == 101 {
            return false;
        }
        if !self.open_response_streams.contains_key(&stream_id) {
            return false;
        }
        let headers: Vec<_> = headers
            .iter()
            .map(|&(name, value)| (name.to_ascii_lowercase(), value))
            .collect();
        if headers
            .iter()
            .any(|(name, value)| invalid_field(name, value))
        {
            return false;
        }
        let mut block = self.begin_status_block(status);
        for (name, value) in headers {
            if Self::is_omitted_non_body_header(name.as_str()) {
                continue;
            }
            crate::with_latin1(value, |v| self.encoder.field(&name, v, &mut block));
        }
        write_header_frames(
            stream_id,
            FLAG_END_HEADERS,
            &block,
            self.peer_max_frame_size,
            out,
        );
        true
    }

    /// Write a complete buffered HTTP/2 response (`HEADERS` + `DATA` frames) and finish the stream.
    pub fn write_response(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
        out: &mut Vec<u8>,
    ) {
        if self.open_response_streams.remove(&stream_id).is_none() {
            // The peer reset this stream (or it never existed): nothing is owed, and a body queued
            // behind a window that will never open would sit in memory until the connection ends.
            return;
        }
        let bodyless = matches!(status, 204 | 205 | 304);
        let body_bytes = if bodyless {
            &[][..]
        } else {
            body.unwrap_or(&[])
        };
        // Checked before the bytes are added, so one response of any size still goes out.
        if !body_bytes.is_empty() && self.queued_response_bytes() >= self.cfg.max_send_buffer {
            self.reset_stream(stream_id, ERR_ENHANCE_YOUR_CALM, out);
            return;
        }
        let mut block = self.take_scratch_block();
        let mut length_digits = itoa::Buffer::new();
        let cl_str = if !bodyless {
            let has_cl = headers
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("content-length"));
            if has_cl {
                None
            } else {
                Some(length_digits.format(body_bytes.len()))
            }
        } else {
            None
        };
        self.encode_response(status, headers, cl_str, &mut block);
        if bodyless {
            self.response_trailers.remove(&stream_id);
        }
        let has_trailers = self.response_trailers.contains_key(&stream_id);
        let end_on_headers = body_bytes.is_empty() && !has_trailers;
        let hflags = FLAG_END_HEADERS | if end_on_headers { FLAG_END_STREAM } else { 0 };
        write_header_frames(stream_id, hflags, &block, self.peer_max_frame_size, out);
        self.restore_scratch_block(block);
        if end_on_headers {
            self.early_credit.remove(&stream_id);
            self.stream_priorities.remove(&stream_id);
        } else {
            self.queue_data(stream_id, body_bytes, true, out);
        }
    }

    /// Write the opening `HEADERS` frame for a streamed HTTP/2 response.
    pub fn write_stream_head(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        content_length: Option<u64>,
        out: &mut Vec<u8>,
    ) {
        // The peer may have reset the stream: no frame is owed, and the encoder stays untouched.
        if !self.open_response_streams.contains_key(&stream_id) {
            return;
        }
        let mut block = self.take_scratch_block();
        let mut length_digits = itoa::Buffer::new();
        let cl_str = content_length.map(|n| length_digits.format(n));
        self.encode_response(status, headers, cl_str, &mut block);
        write_header_frames(
            stream_id,
            FLAG_END_HEADERS,
            &block,
            self.peer_max_frame_size,
            out,
        );
        self.restore_scratch_block(block);
        if !self.out_streams.contains_key(&stream_id) {
            let os = self.new_out_stream(stream_id);
            self.out_streams.insert(stream_id, os);
        }
    }

    /// Write `DATA` for a streamed HTTP/2 response, as far as the peer's flow-control windows allow;
    /// the rest waits for its `WINDOW_UPDATE`. Returns `false` when too much is waiting, and the
    /// writer should pause until the stream shows up in [`H2FeedResult::writable`].
    pub fn write_stream_data(
        &mut self,
        stream_id: u32,
        chunk: &[u8],
        end_stream: bool,
        out: &mut Vec<u8>,
    ) -> bool {
        if !self.open_response_streams.contains_key(&stream_id) {
            return true;
        }
        if end_stream {
            self.open_response_streams.remove(&stream_id);
        }
        self.queue_data(stream_id, chunk, end_stream, out);
        let crowded = self.queued_response_bytes() > self.cfg.max_send_buffer;
        match self.out_streams.get_mut(&stream_id) {
            Some(os) if os.backlog() > STREAM_BACKLOG_LIMIT || (crowded && os.backlog() > 0) => {
                os.blocked = true;
                false
            }
            _ => true,
        }
    }

    /// Queue a reply the peer's own traffic provoked, such as a WebSocket pong. No writer waits on
    /// it to slow down, so a stream that leaves more than `max_send_buffer` held is reset: `false`
    /// then. What the peer's windows take at once is not held.
    pub fn write_reply(
        &mut self,
        stream_id: u32,
        data: &[u8],
        end_stream: bool,
        out: &mut Vec<u8>,
    ) -> bool {
        self.write_stream_data(stream_id, data, end_stream, out);
        if self.queued_response_bytes() > self.cfg.max_send_buffer
            && self.stream_queued_bytes(stream_id) > 0
        {
            self.fault(stream_id, ERR_ENHANCE_YOUR_CALM, out);
            return false;
        }
        true
    }

    /// Queue `data` for a response stream and send what the windows allow.
    fn queue_data(&mut self, stream_id: u32, data: &[u8], end_stream: bool, out: &mut Vec<u8>) {
        if data.is_empty() && !end_stream {
            return;
        }
        if !self.out_streams.contains_key(&stream_id) {
            // A whole body that fits the open windows needs no bookkeeping.
            let credit = self.early_credit.get(&stream_id).copied().unwrap_or(0);
            let room = (self.peer_initial_window + credit)
                .min(self.conn_send_window)
                .max(0) as usize;
            if end_stream && data.len() <= room {
                self.early_credit.remove(&stream_id);
                self.stream_priorities.remove(&stream_id);
                let trailers = self.response_trailers.remove(&stream_id);
                if !data.is_empty() || trailers.is_none() {
                    let end = trailers.is_none();
                    write_data_frames(stream_id, data, end, self.peer_max_frame_size, out);
                    self.conn_send_window -= data.len() as i64;
                }
                if let Some(block) = trailers {
                    let max_frame = self.peer_max_frame_size;
                    write_trailers(&mut self.encoder, stream_id, &block, max_frame, out);
                }
                return;
            }
            let os = self.new_out_stream(stream_id);
            self.out_streams.insert(stream_id, os);
        }
        if self.queued_response_bytes() == 0 {
            self.out_progress = None;
        }
        if let Some(os) = self.out_streams.get_mut(&stream_id) {
            // Streamed chunks that fit the open windows can be framed from the caller's slice.
            if !end_stream && !os.blocked && os.backlog() == 0 {
                let room = os.window.min(self.conn_send_window).max(0) as usize;
                if data.len() <= room {
                    write_data_frames(stream_id, data, false, self.peer_max_frame_size, out);
                    os.window -= data.len() as i64;
                    self.conn_send_window -= data.len() as i64;
                    if self.queued_bytes > 0 {
                        self.out_progress = Some((self.clock)());
                    }
                    return;
                }
            }
            os.buf.extend_from_slice(data);
            self.queued_bytes += data.len();
            os.end |= end_stream;
            if end_stream {
                os.trailers = self.response_trailers.remove(&stream_id);
            }
        }
        self.flush_stream(stream_id, out, &mut Vec::new());
    }

    /// Send as much of one stream's queued response as the windows allow.
    fn flush_stream(&mut self, stream_id: u32, out: &mut Vec<u8>, writable: &mut Vec<u32>) {
        self.flush_stream_limit(stream_id, None, out, writable);
    }

    /// Send up to `max_frames` (or all available when `None`) of one stream's queued response.
    fn flush_stream_limit(
        &mut self,
        stream_id: u32,
        max_frames: Option<usize>,
        out: &mut Vec<u8>,
        writable: &mut Vec<u32>,
    ) {
        let max_frame = self.peer_max_frame_size;
        let now = (self.clock)();
        let Some(os) = self.out_streams.get_mut(&stream_id) else {
            return;
        };
        let key = os.priority.key(stream_id);
        let mut finished = false;
        let mut frames_sent = 0usize;
        // Progress restarts the stall clock; a backlog that cannot move leaves it running.
        if os.backlog() > 0 {
            if os.window.min(self.conn_send_window) > 0 {
                self.out_progress = Some(now);
            } else {
                self.out_progress.get_or_insert(now);
            }
        }
        while os.backlog() > 0 && max_frames.is_none_or(|limit| frames_sent < limit) {
            let room = os.window.min(self.conn_send_window).max(0) as usize;
            if room == 0 {
                break;
            }
            let n = os.backlog().min(room).min(max_frame);
            let last = os.end && n == os.backlog() && os.trailers.is_none();
            write_frame(
                FRAME_DATA,
                if last { FLAG_END_STREAM } else { 0 },
                stream_id,
                &os.buf[os.sent..os.sent + n],
                out,
            );
            os.sent += n;
            self.queued_bytes -= n;
            os.window -= n as i64;
            self.conn_send_window -= n as i64;
            frames_sent += 1;
            finished = last;
        }
        if os.backlog() == 0 {
            if os.end && !finished {
                match os.trailers.take() {
                    Some(block) => {
                        write_trailers(&mut self.encoder, stream_id, &block, max_frame, out);
                    }
                    None => write_frame(FRAME_DATA, FLAG_END_STREAM, stream_id, &[], out),
                }
                finished = true;
            }
            os.buf.clear();
            os.sent = 0;
        } else if os.sent >= 64 * 1024 && os.sent * 2 >= os.buf.len() {
            os.buf.drain(..os.sent);
            os.sent = 0;
        }
        if finished {
            self.remove_out_stream(stream_id);
            return;
        }
        if os.backlog() > 0 && os.window > 0 {
            self.queued_streams.insert(key);
        } else {
            self.queued_streams.remove(&key);
        }
        if os.blocked && os.backlog() <= STREAM_BACKLOG_LIMIT / 2 {
            os.blocked = false;
            writable.push(stream_id);
        }
    }

    /// Send waiting streams by RFC 9218 priority, lowest urgency first. At one urgency,
    /// non-incremental streams go in id order and incremental ones round-robin; with both kinds
    /// waiting they take turns a frame at a time, so neither starves (§10).
    fn flush_all(&mut self, out: &mut Vec<u8>, writable: &mut Vec<u32>) {
        for urgency in 0..=7u8 {
            let level = usize::from(urgency);
            while self.conn_send_window > 0 {
                let first = self.queued_after(urgency, false, 0).next();
                let last = self.last_incremental_stream[level];
                let shared = self
                    .queued_after(urgency, true, last)
                    .next()
                    .or_else(|| self.queued_after(urgency, true, 0).next());
                let incremental = match (first, shared) {
                    (None, None) => break,
                    (Some(_), Some(_)) => {
                        let turn = self.incremental_turn[level];
                        self.incremental_turn[level] = !turn;
                        turn
                    }
                    (first, _) => first.is_none(),
                };
                if let Some(id) = shared.filter(|_| incremental) {
                    self.last_incremental_stream[level] = id;
                    self.flush_stream_limit(id, Some(1), out, writable);
                } else if let Some(id) = first {
                    self.flush_stream_limit(id, shared.map(|_| 1), out, writable);
                }
            }
        }
    }

    /// Queued stream ids above `id` in one priority class.
    fn queued_after(
        &self,
        urgency: u8,
        incremental: bool,
        id: u32,
    ) -> impl Iterator<Item = u32> + '_ {
        self.queued_streams
            .range((
                Excluded((urgency, incremental, id)),
                Included((urgency, incremental, u32::MAX)),
            ))
            .map(|&(_, _, id)| id)
    }

    /// Reset a single HTTP/2 stream (leaving the connection and sibling streams intact).
    pub fn reset_stream(&mut self, stream_id: u32, error_code: u32, out: &mut Vec<u8>) {
        // The peer may have frames in flight; they are not a violation.
        if self.active_streams.remove(&stream_id).is_some() {
            self.drain_stream(stream_id, false);
        }
        self.open_response_streams.remove(&stream_id);
        self.remove_out_stream(stream_id);
        self.response_trailers.remove(&stream_id);
        self.stream_priorities.remove(&stream_id);
        self.early_credit.remove(&stream_id);
        self.paused_recv_streams.remove(&stream_id);
        write_rst_stream(stream_id, error_code, out);
    }

    /// Accept an HTTP/2 `CONNECT` stream (RFC 9113 §8.5) with a `2xx` status without `END_STREAM`.
    pub fn write_connect_response(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) -> bool {
        if !(200..=299).contains(&status) || !self.open_response_streams.contains_key(&stream_id) {
            return false;
        }
        let mut block = self.begin_status_block(status);
        for &(k, v) in headers {
            let lower = k.to_ascii_lowercase();
            if Self::is_omitted_non_body_header(lower.as_str()) || invalid_field(&lower, v) {
                continue;
            }
            crate::with_latin1(v, |v| self.encoder.field(&lower, v, &mut block));
        }
        write_header_frames(
            stream_id,
            FLAG_END_HEADERS,
            &block,
            self.peer_max_frame_size,
            out,
        );
        if !self.out_streams.contains_key(&stream_id) {
            let os = self.new_out_stream(stream_id);
            self.out_streams.insert(stream_id, os);
        }
        true
    }

    /// Accept an RFC 8441 Extended CONNECT WebSocket tunnel with `:status 200` (without `END_STREAM`).
    pub fn write_ws_connect_response(
        &mut self,
        stream_id: u32,
        headers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) -> bool {
        if !self.open_response_streams.contains_key(&stream_id) {
            return false;
        }
        let mut block = self.take_scratch_block();
        self.encode_response(200, headers, None, &mut block);
        write_header_frames(
            stream_id,
            FLAG_END_HEADERS,
            &block,
            self.peer_max_frame_size,
            out,
        );
        self.restore_scratch_block(block);
        if !self.out_streams.contains_key(&stream_id) {
            let os = self.new_out_stream(stream_id);
            self.out_streams.insert(stream_id, os);
        }
        true
    }

    /// Pause or resume per-stream `WINDOW_UPDATE` credits for streaming uploads / WebSockets.
    pub fn set_stream_recv_paused(&mut self, stream_id: u32, paused: bool, out: &mut Vec<u8>) {
        if paused {
            self.paused_recv_streams.entry(stream_id).or_insert(0);
        } else if let Some(held) = self.paused_recv_streams.remove(&stream_id) {
            if held > 0 && self.active_streams.contains_key(&stream_id) {
                write_frame(FRAME_WINDOW_UPDATE, 0, stream_id, &held.to_be_bytes(), out);
            }
        }
    }

    /// Fields to send after the response body on `stream_id`, set before the body ends. Returns
    /// `false` when the stream takes no response, or a field cannot be a trailer.
    pub fn set_response_trailers(&mut self, stream_id: u32, trailers: &[(&str, &str)]) -> bool {
        if !self.open_response_streams.contains_key(&stream_id) {
            return false;
        }
        let mut block = Vec::new();
        for &(name, value) in trailers {
            let name = name.to_ascii_lowercase();
            if invalid_trailer_field(&name, value) {
                return false;
            }
            crate::with_latin1(value, |v| encode_stateless(&name, v, &mut block));
        }
        if block.is_empty() {
            self.response_trailers.remove(&stream_id);
        } else {
            self.response_trailers.insert(stream_id, block);
        }
        true
    }

    fn is_idle_connection(&self) -> bool {
        self.active_streams.is_empty()
            && self.active_response_streams() == 0
            && self.out_streams.is_empty()
    }

    /// Start a graceful shutdown (RFC 9113 section 6.8): a first `GOAWAY` that refuses nothing, and a
    /// `PING` whose acknowledgement brings the final one. Requests crossing it are still served.
    pub fn begin_shutdown(&mut self, out: &mut Vec<u8>) {
        if self.goaway_sent || self.shutdown_since.is_some() {
            return;
        }
        self.ensure_server_preface(out);
        self.shutdown_since = Some((self.clock)());
        let mut payload = [0u8; 8];
        payload[..4].copy_from_slice(&MAX_STREAM_ID.to_be_bytes());
        write_frame(FRAME_GOAWAY, 0, 0, &payload, out);
        write_frame(FRAME_PING, 0, 0, PING_SHUTDOWN, out);
    }

    /// A graceful shutdown still waiting to send its final `GOAWAY`.
    pub fn shutdown_pending(&self) -> bool {
        self.shutdown_since.is_some() && !self.goaway_sent
    }

    /// A graceful shutdown with nothing left to send: close once the output has left.
    pub fn shutdown_complete(&self) -> bool {
        self.shutdown_since.is_some() && self.goaway_sent && self.is_idle_connection()
    }

    /// Timers of the connection itself. Returns `true` when it must close now, unsent output or not.
    pub fn tick(&mut self, now: Instant, out: &mut Vec<u8>) -> bool {
        if let Some(since) = self.shutdown_since {
            if !self.goaway_sent {
                if now.saturating_duration_since(since) >= SHUTDOWN_PING_WAIT {
                    self.send_goaway_internal(ERR_NO_ERROR, out);
                }
                return false;
            }
        }
        let Some(interval) = self.cfg.ping_interval else {
            return false;
        };
        if let Some(sent) = self.ping_sent {
            return now.saturating_duration_since(sent) >= self.cfg.ping_timeout;
        }
        let heard = *self.last_heard.get_or_insert(now);
        if now.saturating_duration_since(heard) >= interval {
            self.ensure_server_preface(out);
            write_frame(FRAME_PING, 0, 0, PING_KEEPALIVE, out);
            self.ping_sent = Some(now);
        }
        false
    }

    /// Send `GOAWAY(NO_ERROR)` at once.
    pub fn send_goaway(&mut self, error_code: u32, out: &mut Vec<u8>) {
        self.send_goaway_internal(error_code, out);
    }

    fn send_goaway_internal(&mut self, error_code: u32, out: &mut Vec<u8>) {
        if self.goaway_sent {
            return;
        }
        self.goaway_sent = true;
        let mut payload = [0u8; 8];
        payload[0..4].copy_from_slice(&(self.last_stream_id & 0x7FFF_FFFF).to_be_bytes());
        payload[4..8].copy_from_slice(&error_code.to_be_bytes());
        write_frame(FRAME_GOAWAY, 0, 0, &payload, out);
        if error_code != ERR_NO_ERROR {
            self.closed = true;
        }
    }
}


#[cfg(test)]
mod tests;
