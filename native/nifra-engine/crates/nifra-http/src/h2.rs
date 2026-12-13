//! Sans-I/O RFC 9113 HTTP/2 + RFC 7541 HPACK server engine with full Huffman decoding,
//! multiplexed streams, flow control, graceful GOAWAY, and rapid-reset (CVE-2023-44487) guards.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::ops::Bound::{Excluded, Included};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::hpack_encoder::{encode_stateless, HpackEncoder};
use crate::{is_valid_header_name, is_valid_host, method_to_idx};

pub const CLIENT_PREFACE: &[u8] = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";

// RFC 9113 §6 frame types.
const FRAME_DATA: u8 = 0x0;
const FRAME_HEADERS: u8 = 0x1;
const FRAME_PRIORITY: u8 = 0x2;
const FRAME_RST_STREAM: u8 = 0x3;
const FRAME_SETTINGS: u8 = 0x4;
const FRAME_PUSH_PROMISE: u8 = 0x5;
const FRAME_PING: u8 = 0x6;
const FRAME_GOAWAY: u8 = 0x7;
const FRAME_WINDOW_UPDATE: u8 = 0x8;
const FRAME_CONTINUATION: u8 = 0x9;
const FRAME_PRIORITY_UPDATE: u8 = 0x10;

// RFC 9113 frame flags.
const FLAG_END_STREAM: u8 = 0x1;
const FLAG_ACK: u8 = 0x1;
const FLAG_END_HEADERS: u8 = 0x4;
const FLAG_PADDED: u8 = 0x8;
const FLAG_PRIORITY: u8 = 0x20;

// RFC 9113 §7 error codes.
pub const ERR_NO_ERROR: u32 = 0x0;
pub const ERR_PROTOCOL_ERROR: u32 = 0x1;
pub const ERR_INTERNAL_ERROR: u32 = 0x2;
pub const ERR_FLOW_CONTROL_ERROR: u32 = 0x3;
pub const ERR_STREAM_CLOSED: u32 = 0x5;
pub const ERR_FRAME_SIZE_ERROR: u32 = 0x6;
pub const ERR_REFUSED_STREAM: u32 = 0x7;
pub const ERR_CANCEL: u32 = 0x8;
pub const ERR_COMPRESSION_ERROR: u32 = 0x9;
pub const ERR_ENHANCE_YOUR_CALM: u32 = 0xb;

/// Largest HPACK dynamic table a peer may use; the default, since the server never advertises another.
const HPACK_TABLE_LIMIT: usize = 4096;
/// Resets are counted per window, so a long-lived connection that cancels requests now and then is
/// not mistaken for a rapid-reset attack.
const RST_WINDOW: Duration = Duration::from_secs(30);
/// Response bytes a stream may hold back for flow control before the writer is told to wait.
const STREAM_BACKLOG_LIMIT: usize = 1024 * 1024;
/// Response bytes one connection may hold back behind flow control before it is given no more.
const CONN_BACKLOG_LIMIT: usize = 16 * 1024 * 1024;
/// Request body bytes one connection may hold across the streams still receiving. One body of the
/// largest accepted size always fits.
const CONN_BODY_LIMIT: usize = 32 * 1024 * 1024;
/// Cut-short uploads a connection remembers, so their in-flight `DATA` is not held against the peer.
const DRAINING_LIMIT: usize = 128;
const MAX_WINDOW: i64 = 0x7FFF_FFFF;
const DEFAULT_MAX_FRAME_SIZE: usize = 16_384;
const MAX_ALLOWED_FRAME_SIZE: usize = 16_777_215;
const INITIAL_WINDOW_SIZE: i32 = 65_535;
const CONN_RECV_WINDOW_TARGET: u32 = 4 * 1024 * 1024;
const STREAM_RECV_WINDOW_TARGET: u32 = 1024 * 1024;
const MAX_STREAM_ID: u32 = 0x7FFF_FFFF;
/// Opaque `PING` payloads: which of the server's pings an acknowledgement answers.
const PING_KEEPALIVE: &[u8; 8] = b"nifra-ka";
const PING_SHUTDOWN: &[u8; 8] = b"nifra-sd";
/// How long a shutdown waits for its `PING` to come back before the final `GOAWAY`.
const SHUTDOWN_PING_WAIT: Duration = Duration::from_secs(1);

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
                    .any(|(name, val)| name.starts_with(':') || invalid_field(name, val))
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
        let mut block = Vec::with_capacity(64);
        self.encoder.begin(&mut block);
        let mut digits = itoa::Buffer::new();
        self.encoder
            .field(":status", digits.format(status).as_bytes(), &mut block);
        for (name, value) in headers {
            if matches!(
                name.as_str(),
                "connection"
                    | "keep-alive"
                    | "transfer-encoding"
                    | "upgrade"
                    | "proxy-connection"
                    | "content-length"
            ) {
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
        let mut block = Vec::with_capacity(128);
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
        let mut block = Vec::with_capacity(128);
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
        let mut block = Vec::with_capacity(64);
        self.encoder.begin(&mut block);
        let mut digits = itoa::Buffer::new();
        self.encoder
            .field(":status", digits.format(status).as_bytes(), &mut block);
        for &(k, v) in headers {
            let lower = k.to_ascii_lowercase();
            if matches!(
                lower.as_str(),
                "connection"
                    | "keep-alive"
                    | "transfer-encoding"
                    | "upgrade"
                    | "proxy-connection"
                    | "content-length"
            ) || invalid_field(&lower, v)
            {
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
        let mut block = Vec::with_capacity(64);
        self.encode_response(200, headers, None, &mut block);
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
            if invalid_field(&name, value) || matches!(&*name, "content-length" | "host" | "te") {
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

fn write_frame(ftype: u8, flags: u8, stream_id: u32, payload: &[u8], out: &mut Vec<u8>) {
    let len = payload.len();
    out.push(((len >> 16) & 0xFF) as u8);
    out.push(((len >> 8) & 0xFF) as u8);
    out.push((len & 0xFF) as u8);
    out.push(ftype);
    out.push(flags);
    out.extend_from_slice(&(stream_id & 0x7FFF_FFFF).to_be_bytes());
    out.extend_from_slice(payload);
}

fn write_rst_stream(stream_id: u32, error_code: u32, out: &mut Vec<u8>) {
    write_frame(
        FRAME_RST_STREAM,
        0,
        stream_id,
        &error_code.to_be_bytes(),
        out,
    );
}

/// A trailer block is encoded when it is set but sent later, so a table size update owed to the peer
/// is added here (RFC 7541 section 4.2).
fn write_trailers(
    encoder: &mut HpackEncoder,
    stream_id: u32,
    fields: &[u8],
    max_frame: usize,
    out: &mut Vec<u8>,
) {
    let mut block = Vec::with_capacity(fields.len() + 8);
    encoder.begin(&mut block);
    block.extend_from_slice(fields);
    let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
    write_header_frames(stream_id, flags, &block, max_frame, out);
}

fn write_header_frames(
    stream_id: u32,
    flags: u8,
    block: &[u8],
    max_frame: usize,
    out: &mut Vec<u8>,
) {
    if block.len() <= max_frame {
        write_frame(FRAME_HEADERS, flags, stream_id, block, out);
        return;
    }
    let end_stream_flag = flags & FLAG_END_STREAM;
    let first_end = max_frame.min(block.len());
    write_frame(
        FRAME_HEADERS,
        end_stream_flag,
        stream_id,
        &block[..first_end],
        out,
    );
    let mut off = first_end;
    while off < block.len() {
        let end = (off + max_frame).min(block.len());
        let cont_flags = if end == block.len() {
            FLAG_END_HEADERS
        } else {
            0
        };
        write_frame(
            FRAME_CONTINUATION,
            cont_flags,
            stream_id,
            &block[off..end],
            out,
        );
        off = end;
    }
}

fn write_data_frames(
    stream_id: u32,
    data: &[u8],
    end_stream: bool,
    max_frame: usize,
    out: &mut Vec<u8>,
) {
    if data.is_empty() {
        if end_stream {
            write_frame(FRAME_DATA, FLAG_END_STREAM, stream_id, &[], out);
        }
        return;
    }
    let mut off = 0usize;
    while off < data.len() {
        let end = (off + max_frame).min(data.len());
        let flags = if end_stream && end == data.len() {
            FLAG_END_STREAM
        } else {
            0
        };
        write_frame(FRAME_DATA, flags, stream_id, &data[off..end], out);
        off = end;
    }
}

fn strip_padding(payload: &[u8], flags: u8) -> Option<&[u8]> {
    if (flags & FLAG_PADDED) == 0 {
        return Some(payload);
    }
    let pad = *payload.first()? as usize;
    if 1 + pad > payload.len() {
        return None;
    }
    Some(&payload[1..payload.len() - pad])
}

/// Whether a priority block names its own stream as the dependency (RFC 7540 §5.3.1).
fn depends_on(priority: &[u8], stream_id: u32) -> bool {
    priority
        .first_chunk::<4>()
        .is_some_and(|dep| u32::from_be_bytes(*dep) & 0x7FFF_FFFF == stream_id)
}

fn strip_headers_padding_and_priority(payload: &[u8], flags: u8, stream_id: u32) -> Option<&[u8]> {
    let mut start = 0usize;
    let mut end = payload.len();
    if (flags & FLAG_PADDED) != 0 {
        let pad = *payload.first()? as usize;
        start += 1;
        if start + pad > end {
            return None;
        }
        end -= pad;
    }
    if (flags & FLAG_PRIORITY) != 0 {
        if start + 5 > end || depends_on(&payload[start..], stream_id) {
            return None;
        }
        start += 5;
    }
    Some(&payload[start..end])
}

// ---------------------------------------------------------------------------
// RFC 7541 HPACK Encoder & Decoder
// ---------------------------------------------------------------------------

#[cfg(test)]
fn encode_header_pair(name_lower: &str, value: &[u8], out: &mut Vec<u8>) {
    let static_idx = match name_lower {
        "cache-control" => Some(24u8),
        "content-length" => Some(28u8),
        "content-type" => Some(31u8),
        "date" => Some(33u8),
        "etag" => Some(34u8),
        "location" => Some(46u8),
        "server" => Some(54u8),
        "set-cookie" => Some(55u8),
        "vary" => Some(59u8),
        _ => None,
    };
    if let Some(idx) = static_idx {
        // Literal header field without indexing (0000xxxx, 4-bit prefix)
        encode_hpack_int(idx as usize, 4, 0x00, out);
    } else {
        out.push(0x00);
        encode_hpack_str(name_lower.as_bytes(), out);
    }
    encode_hpack_str(value, out);
}

pub(crate) fn encode_hpack_int(
    mut value: usize,
    prefix_bits: u8,
    first_mask: u8,
    out: &mut Vec<u8>,
) {
    let max_prefix = (1usize << prefix_bits) - 1;
    if value < max_prefix {
        out.push(first_mask | (value as u8));
        return;
    }
    out.push(first_mask | (max_prefix as u8));
    value -= max_prefix;
    while value >= 128 {
        out.push(((value & 0x7F) as u8) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

#[cfg(test)]
fn encode_hpack_str(bytes: &[u8], out: &mut Vec<u8>) {
    encode_hpack_int(bytes.len(), 7, 0x00, out);
    out.extend_from_slice(bytes);
}

/// One decoded header: `(name, value)`.
type Field = (HeaderStr, HeaderStr);

fn header_str(bytes: &[u8]) -> HeaderStr {
    match std::str::from_utf8(bytes) {
        Ok(text) if text.is_ascii() => text.into(),
        _ => crate::latin1(bytes).into(),
    }
}

/// How many bytes `text` took on the wire, which is what HPACK sizes count.
fn wire_len(text: &str) -> usize {
    text.chars().count()
}

/// The UTF-8 reading of the bytes `text` holds as latin-1.
fn utf8_of(text: &str) -> Option<String> {
    if text.is_ascii() {
        return Some(text.to_owned());
    }
    String::from_utf8(text.chars().map(|c| c as u8).collect()).ok()
}

fn owned_fields(fields: &[Field]) -> Vec<(String, String)> {
    fields
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect()
}

thread_local! {
    static STATIC_FIELDS: Vec<Field> = STATIC_TABLE
        .iter()
        .map(|&(name, value)| (name.into(), value.into()))
        .collect();
}

struct HpackDecoder {
    // Latin-1 holds any bytes: a header value is only required to be bytes, and the table must stay
    // in step with the peer's whatever they hold.
    dynamic: VecDeque<Field>,
    dynamic_size: usize,
    max_dynamic_size: usize,
    max_header_list_size: usize,
    /// Largest table size the peer's encoder may announce.
    table_limit: usize,
}

impl HpackDecoder {
    fn new(max_dynamic_size: usize, max_header_list_size: usize) -> Self {
        Self {
            dynamic: VecDeque::new(),
            dynamic_size: 0,
            max_dynamic_size,
            max_header_list_size,
            table_limit: HPACK_TABLE_LIMIT,
        }
    }

    fn with_table_limit(mut self, limit: usize) -> Self {
        self.table_limit = limit;
        self
    }

    /// Lower both the table and what the peer may resize it to (RFC 7541 section 4.2).
    fn limit_table(&mut self, limit: usize) {
        self.table_limit = limit;
        if self.max_dynamic_size > limit {
            self.set_max_table_size(limit);
        }
    }

    fn set_max_table_size(&mut self, max_size: usize) {
        self.max_dynamic_size = max_size;
        self.evict();
    }

    fn evict(&mut self) {
        while self.dynamic_size > self.max_dynamic_size {
            if let Some((k, v)) = self.dynamic.pop_back() {
                self.dynamic_size = self
                    .dynamic_size
                    .saturating_sub(wire_len(&k) + wire_len(&v) + 32);
            } else {
                self.dynamic_size = 0;
                break;
            }
        }
    }

    fn insert(&mut self, name: HeaderStr, value: HeaderStr) {
        let entry_size = wire_len(&name) + wire_len(&value) + 32;
        if entry_size > self.max_dynamic_size {
            self.dynamic.clear();
            self.dynamic_size = 0;
            return;
        }
        self.dynamic_size += entry_size;
        self.dynamic.push_front((name, value));
        self.evict();
    }

    fn get(&self, index: usize) -> Result<Field, ()> {
        if index == 0 {
            return Err(());
        }
        if index <= STATIC_TABLE.len() {
            return Ok(STATIC_FIELDS.with(|fields| fields[index - 1].clone()));
        }
        let dyn_idx = index - STATIC_TABLE.len() - 1;
        self.dynamic.get(dyn_idx).cloned().ok_or(())
    }

    fn decode(&mut self, buf: &[u8]) -> Result<Vec<Field>, ()> {
        let mut out = Vec::with_capacity(16);
        let mut total_size = 0usize;
        let mut pos = 0usize;

        while pos < buf.len() {
            let b = buf[pos];
            if (b & 0x80) != 0 {
                // Indexed Header Field (RFC 7541 §6.1)
                let (idx, used) = decode_hpack_int(&buf[pos..], 7)?;
                pos += used;
                let (k, v) = self.get(idx)?;
                total_size += wire_len(&k) + wire_len(&v) + 32;
                if total_size > self.max_header_list_size {
                    return Err(());
                }
                out.push((k, v));
            } else if (b & 0x40) != 0 {
                // Literal with Incremental Indexing (RFC 7541 §6.2.1)
                let (idx, used) = decode_hpack_int(&buf[pos..], 6)?;
                pos += used;
                let name = if idx == 0 {
                    let (s, u) = decode_hpack_str(&buf[pos..])?;
                    pos += u;
                    header_str(&s)
                } else {
                    self.get(idx)?.0
                };
                let (val, u) = decode_hpack_str(&buf[pos..])?;
                let val = header_str(&val);
                pos += u;
                total_size += wire_len(&name) + wire_len(&val) + 32;
                if total_size > self.max_header_list_size {
                    return Err(());
                }
                self.insert(name.clone(), val.clone());
                out.push((name, val));
            } else if (b & 0x20) != 0 {
                // Dynamic Table Size Update (RFC 7541 §6.3), only ahead of the first field (§4.2).
                if !out.is_empty() {
                    return Err(());
                }
                let (new_max, used) = decode_hpack_int(&buf[pos..], 5)?;
                pos += used;
                if new_max > self.table_limit {
                    return Err(());
                }
                self.set_max_table_size(new_max);
            } else {
                // Literal without Indexing / Never Indexed (RFC 7541 §6.2.2 / §6.2.3)
                let (idx, used) = decode_hpack_int(&buf[pos..], 4)?;
                pos += used;
                let name = if idx == 0 {
                    let (s, u) = decode_hpack_str(&buf[pos..])?;
                    pos += u;
                    header_str(&s)
                } else {
                    self.get(idx)?.0
                };
                let (val, u) = decode_hpack_str(&buf[pos..])?;
                let val = header_str(&val);
                pos += u;
                total_size += wire_len(&name) + wire_len(&val) + 32;
                if total_size > self.max_header_list_size {
                    return Err(());
                }
                out.push((name, val));
            }
        }

        Ok(out)
    }
}

fn decode_hpack_int(buf: &[u8], prefix_bits: u8) -> Result<(usize, usize), ()> {
    if buf.is_empty() {
        return Err(());
    }
    let mask = ((1u16 << prefix_bits) - 1) as u8;
    let mut val = (buf[0] & mask) as usize;
    if val < mask as usize {
        return Ok((val, 1));
    }
    let mut m = 0u32;
    let mut pos = 1usize;
    loop {
        if pos >= buf.len() || m > 28 {
            return Err(());
        }
        let b = buf[pos];
        pos += 1;
        val = val.checked_add(((b & 0x7F) as usize) << m).ok_or(())?;
        if (b & 0x80) == 0 {
            return Ok((val, pos));
        }
        m += 7;
    }
}

fn decode_hpack_str(buf: &[u8]) -> Result<(Cow<'_, [u8]>, usize), ()> {
    if buf.is_empty() {
        return Err(());
    }
    let huffman = (buf[0] & 0x80) != 0;
    let (len, used) = decode_hpack_int(buf, 7)?;
    let end = used.checked_add(len).ok_or(())?;
    if end > buf.len() {
        return Err(());
    }
    let raw = &buf[used..end];
    let bytes = if huffman {
        Cow::Owned(huffman_decode(raw)?)
    } else {
        Cow::Borrowed(raw)
    };
    Ok((bytes, end))
}

pub(crate) const STATIC_TABLE: [(&str, &str); 61] = [
    (":authority", ""),
    (":method", "GET"),
    (":method", "POST"),
    (":path", "/"),
    (":path", "/index.html"),
    (":scheme", "http"),
    (":scheme", "https"),
    (":status", "200"),
    (":status", "204"),
    (":status", "206"),
    (":status", "304"),
    (":status", "400"),
    (":status", "404"),
    (":status", "500"),
    ("accept-charset", ""),
    ("accept-encoding", "gzip, deflate"),
    ("accept-language", ""),
    ("accept-ranges", ""),
    ("accept", ""),
    ("access-control-allow-origin", ""),
    ("age", ""),
    ("allow", ""),
    ("authorization", ""),
    ("cache-control", ""),
    ("content-disposition", ""),
    ("content-encoding", ""),
    ("content-language", ""),
    ("content-length", ""),
    ("content-location", ""),
    ("content-range", ""),
    ("content-type", ""),
    ("cookie", ""),
    ("date", ""),
    ("etag", ""),
    ("expect", ""),
    ("expires", ""),
    ("from", ""),
    ("host", ""),
    ("if-match", ""),
    ("if-modified-since", ""),
    ("if-none-match", ""),
    ("if-range", ""),
    ("if-unmodified-since", ""),
    ("last-modified", ""),
    ("link", ""),
    ("location", ""),
    ("max-forwards", ""),
    ("proxy-authenticate", ""),
    ("proxy-authorization", ""),
    ("range", ""),
    ("referer", ""),
    ("refresh", ""),
    ("retry-after", ""),
    ("server", ""),
    ("set-cookie", ""),
    ("strict-transport-security", ""),
    ("transfer-encoding", ""),
    ("user-agent", ""),
    ("vary", ""),
    ("via", ""),
    ("www-authenticate", ""),
];

// RFC 7541 Appendix B Huffman codes: `(code, bit_len)` for symbols 0..=255.
pub(crate) const HUFFMAN_TABLE: [(u32, u8); 256] = [
    (0x1ff8, 13),
    (0x7fffd8, 23),
    (0xfffffe2, 28),
    (0xfffffe3, 28),
    (0xfffffe4, 28),
    (0xfffffe5, 28),
    (0xfffffe6, 28),
    (0xfffffe7, 28),
    (0xfffffe8, 28),
    (0xffffea, 24),
    (0x3ffffffc, 30),
    (0xfffffe9, 28),
    (0xfffffea, 28),
    (0x3ffffffd, 30),
    (0xfffffeb, 28),
    (0xfffffec, 28),
    (0xfffffed, 28),
    (0xfffffee, 28),
    (0xfffffef, 28),
    (0xffffff0, 28),
    (0xffffff1, 28),
    (0xffffff2, 28),
    (0x3ffffffe, 30),
    (0xffffff3, 28),
    (0xffffff4, 28),
    (0xffffff5, 28),
    (0xffffff6, 28),
    (0xffffff7, 28),
    (0xffffff8, 28),
    (0xffffff9, 28),
    (0xffffffa, 28),
    (0xffffffb, 28),
    (0x14, 6),
    (0x3f8, 10),
    (0x3f9, 10),
    (0xffa, 12),
    (0x1ff9, 13),
    (0x15, 6),
    (0xf8, 8),
    (0x7fa, 11),
    (0x3fa, 10),
    (0x3fb, 10),
    (0xf9, 8),
    (0x7fb, 11),
    (0xfa, 8),
    (0x16, 6),
    (0x17, 6),
    (0x18, 6),
    (0x0, 5),
    (0x1, 5),
    (0x2, 5),
    (0x19, 6),
    (0x1a, 6),
    (0x1b, 6),
    (0x1c, 6),
    (0x1d, 6),
    (0x1e, 6),
    (0x1f, 6),
    (0x5c, 7),
    (0xfb, 8),
    (0x7ffc, 15),
    (0x20, 6),
    (0xffb, 12),
    (0x3fc, 10),
    (0x1ffa, 13),
    (0x21, 6),
    (0x5d, 7),
    (0x5e, 7),
    (0x5f, 7),
    (0x60, 7),
    (0x61, 7),
    (0x62, 7),
    (0x63, 7),
    (0x64, 7),
    (0x65, 7),
    (0x66, 7),
    (0x67, 7),
    (0x68, 7),
    (0x69, 7),
    (0x6a, 7),
    (0x6b, 7),
    (0x6c, 7),
    (0x6d, 7),
    (0x6e, 7),
    (0x6f, 7),
    (0x70, 7),
    (0x71, 7),
    (0x72, 7),
    (0xfc, 8),
    (0x73, 7),
    (0xfd, 8),
    (0x1ffb, 13),
    (0x7fff0, 19),
    (0x1ffc, 13),
    (0x3ffc, 14),
    (0x22, 6),
    (0x7ffd, 15),
    (0x3, 5),
    (0x23, 6),
    (0x4, 5),
    (0x24, 6),
    (0x5, 5),
    (0x25, 6),
    (0x26, 6),
    (0x27, 6),
    (0x6, 5),
    (0x74, 7),
    (0x75, 7),
    (0x28, 6),
    (0x29, 6),
    (0x2a, 6),
    (0x7, 5),
    (0x2b, 6),
    (0x76, 7),
    (0x2c, 6),
    (0x8, 5),
    (0x9, 5),
    (0x2d, 6),
    (0x77, 7),
    (0x78, 7),
    (0x79, 7),
    (0x7a, 7),
    (0x7b, 7),
    (0x7ffe, 15),
    (0x7fc, 11),
    (0x3ffd, 14),
    (0x1ffd, 13),
    (0xffffffc, 28),
    (0xfffe6, 20),
    (0x3fffd2, 22),
    (0xfffe7, 20),
    (0xfffe8, 20),
    (0x3fffd3, 22),
    (0x3fffd4, 22),
    (0x3fffd5, 22),
    (0x7fffd9, 23),
    (0x3fffd6, 22),
    (0x7fffda, 23),
    (0x7fffdb, 23),
    (0x7fffdc, 23),
    (0x7fffdd, 23),
    (0x7fffde, 23),
    (0xffffeb, 24),
    (0x7fffdf, 23),
    (0xffffec, 24),
    (0xffffed, 24),
    (0x3fffd7, 22),
    (0x7fffe0, 23),
    (0xffffee, 24),
    (0x7fffe1, 23),
    (0x7fffe2, 23),
    (0x7fffe3, 23),
    (0x7fffe4, 23),
    (0x1fffdc, 21),
    (0x3fffd8, 22),
    (0x7fffe5, 23),
    (0x3fffd9, 22),
    (0x7fffe6, 23),
    (0x7fffe7, 23),
    (0xffffef, 24),
    (0x3fffda, 22),
    (0x1fffdd, 21),
    (0xfffe9, 20),
    (0x3fffdb, 22),
    (0x3fffdc, 22),
    (0x7fffe8, 23),
    (0x7fffe9, 23),
    (0x1fffde, 21),
    (0x7fffea, 23),
    (0x3fffdd, 22),
    (0x3fffde, 22),
    (0xfffff0, 24),
    (0x1fffdf, 21),
    (0x3fffdf, 22),
    (0x7fffeb, 23),
    (0x7fffec, 23),
    (0x1fffe0, 21),
    (0x1fffe1, 21),
    (0x3fffe0, 22),
    (0x1fffe2, 21),
    (0x7fffed, 23),
    (0x3fffe1, 22),
    (0x7fffee, 23),
    (0x7fffef, 23),
    (0xfffea, 20),
    (0x3fffe2, 22),
    (0x3fffe3, 22),
    (0x3fffe4, 22),
    (0x7ffff0, 23),
    (0x3fffe5, 22),
    (0x3fffe6, 22),
    (0x7ffff1, 23),
    (0x3ffffe0, 26),
    (0x3ffffe1, 26),
    (0xfffeb, 20),
    (0x7fff1, 19),
    (0x3fffe7, 22),
    (0x7ffff2, 23),
    (0x3fffe8, 22),
    (0x1ffffec, 25),
    (0x3ffffe2, 26),
    (0x3ffffe3, 26),
    (0x3ffffe4, 26),
    (0x7ffffde, 27),
    (0x7ffffdf, 27),
    (0x3ffffe5, 26),
    (0xfffff1, 24),
    (0x1ffffed, 25),
    (0x7fff2, 19),
    (0x1fffe3, 21),
    (0x3ffffe6, 26),
    (0x7ffffe0, 27),
    (0x7ffffe1, 27),
    (0x3ffffe7, 26),
    (0x7ffffe2, 27),
    (0xfffff2, 24),
    (0x1fffe4, 21),
    (0x1fffe5, 21),
    (0x3ffffe8, 26),
    (0x3ffffe9, 26),
    (0xffffffd, 28),
    (0x7ffffe3, 27),
    (0x7ffffe4, 27),
    (0x7ffffe5, 27),
    (0xfffec, 20),
    (0xfffff3, 24),
    (0xfffed, 20),
    (0x1fffe6, 21),
    (0x3fffe9, 22),
    (0x1fffe7, 21),
    (0x1fffe8, 21),
    (0x7ffff3, 23),
    (0x3fffea, 22),
    (0x3fffeb, 22),
    (0x1ffffee, 25),
    (0x1ffffef, 25),
    (0xfffff4, 24),
    (0xfffff5, 24),
    (0x3ffffea, 26),
    (0x7ffff4, 23),
    (0x3ffffeb, 26),
    (0x7ffffe6, 27),
    (0x3ffffec, 26),
    (0x3ffffed, 26),
    (0x7ffffe7, 27),
    (0x7ffffe8, 27),
    (0x7ffffe9, 27),
    (0x7ffffea, 27),
    (0x7ffffeb, 27),
    (0xffffffe, 28),
    (0x7ffffec, 27),
    (0x7ffffed, 27),
    (0x7ffffee, 27),
    (0x7ffffef, 27),
    (0x7fffff0, 27),
    (0x3ffffee, 26),
];

struct HuffNode {
    children: [u16; 2],
    sym: Option<u8>,
}

fn huffman_trie() -> &'static [HuffNode] {
    use std::sync::OnceLock;
    static TRIE: OnceLock<Vec<HuffNode>> = OnceLock::new();
    TRIE.get_or_init(|| {
        let mut nodes = vec![HuffNode {
            children: [0, 0],
            sym: None,
        }];
        for (sym, &(code, len)) in HUFFMAN_TABLE.iter().enumerate() {
            let mut cur = 0usize;
            for bit_idx in (0..len).rev() {
                let bit = ((code >> bit_idx) & 1) as usize;
                let next = nodes[cur].children[bit] as usize;
                if next == 0 {
                    let new_idx = nodes.len() as u16;
                    nodes.push(HuffNode {
                        children: [0, 0],
                        sym: None,
                    });
                    nodes[cur].children[bit] = new_idx;
                    cur = new_idx as usize;
                } else {
                    cur = next;
                }
            }
            nodes[cur].sym = Some(sym as u8);
        }
        nodes
    })
}

fn huffman_decode(input: &[u8]) -> Result<Vec<u8>, ()> {
    let trie = huffman_trie();
    let mut out = Vec::with_capacity(input.len() * 2);
    let mut cur = 0usize;
    let mut pending_bits = 0u8;
    let mut all_ones = true;

    for &byte in input {
        for shift in (0..8).rev() {
            let bit = ((byte >> shift) & 1) as usize;
            if bit == 0 {
                all_ones = false;
            }
            pending_bits += 1;
            let next = trie[cur].children[bit] as usize;
            if next == 0 {
                // EOS or invalid prefix.
                return Err(());
            }
            cur = next;
            if let Some(sym) = trie[cur].sym {
                out.push(sym);
                cur = 0;
                pending_bits = 0;
                all_ones = true;
            }
        }
    }

    // RFC 7541 §5.2: trailing padding must be < 8 bits of all 1s.
    if pending_bits >= 8 || (pending_bits > 0 && !all_ones) {
        return Err(());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hpack_decodes_rfc7541_huffman_example() {
        // RFC 7541 C.4.1: "www.example.com" Huffman-encoded = f1e3 c2e5 f23a 6ba0 ab90 f4ff
        let encoded = [
            0xf1, 0xe3, 0xc2, 0xe5, 0xf2, 0x3a, 0x6b, 0xa0, 0xab, 0x90, 0xf4, 0xff,
        ];
        assert_eq!(huffman_decode(&encoded).unwrap(), b"www.example.com");
    }

    #[test]
    fn h2_handles_preface_multiplexed_get_and_post() {
        let mut conn = H2Conn::new(H2Config::default());
        let mut wire = Vec::new();
        wire.extend_from_slice(CLIENT_PREFACE);
        // Empty client SETTINGS
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        // Stream 1: GET / (indexed :method=GET (2), :path=/ (4), :scheme=http (6))
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &[0x82, 0x84, 0x86],
            &mut wire,
        );
        // Stream 3: POST /echo with JSON body
        let mut h3 = Vec::new();
        h3.push(0x83); // :method POST
        h3.push(0x04); // :path literal
        encode_hpack_str(b"/echo?n=1", &mut h3);
        h3.push(0x86); // :scheme http
        encode_header_pair("content-type", b"application/json", &mut h3);
        write_frame(FRAME_HEADERS, FLAG_END_HEADERS, 3, &h3, &mut wire);
        write_frame(FRAME_DATA, FLAG_END_STREAM, 3, br#"{"ok":1}"#, &mut wire);

        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert_eq!(res.consumed, wire.len());
        assert!(!res.close_after_write);
        assert_eq!(res.events.len(), 2);

        match &res.events[0] {
            H2Event::Request(r) => {
                assert_eq!(r.stream_id, 1);
                assert_eq!(r.method, "GET");
                assert_eq!(r.path, "/");
            }
            _ => panic!("expected request on stream 1"),
        }
        match &res.events[1] {
            H2Event::Request(r) => {
                assert_eq!(r.stream_id, 3);
                assert_eq!(r.method, "POST");
                assert_eq!(r.path, "/echo");
                assert_eq!(r.query, "n=1");
                assert!(r.is_json_ct);
                assert_eq!(r.body, br#"{"ok":1}"#);
            }
            _ => panic!("expected request on stream 3"),
        }

        // Write response for stream 1 and verify HEADERS + DATA framing.
        let mut resp = Vec::new();
        conn.write_response(
            1,
            200,
            &[("x-fixed", "1"), ("connection", "keep-alive")],
            Some(b"ok"),
            &mut resp,
        );
        assert!(resp.len() > 9);
        assert_eq!(resp[3], FRAME_HEADERS);
        assert_eq!(conn.active_response_streams(), 1); // stream 3 still open
    }

    #[test]
    fn h2_content_type_is_classified_without_slicing_utf8() {
        // `application/jso` + `é` puts a char boundary-straddling byte at offset 16.
        let cases: [(&str, bool); 6] = [
            ("application/jso\u{e9}", false),
            ("application/json-evil", false),
            ("application/json", true),
            ("Application/JSON; charset=utf-8", true),
            ("  application/json  ;x=1", true),
            ("text/plain", false),
        ];
        for (value, expected) in cases {
            let mut conn = H2Conn::new(H2Config::default());
            let mut wire = CLIENT_PREFACE.to_vec();
            write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
            let mut block = vec![0x82, 0x84, 0x86];
            encode_header_pair("content-type", value.as_bytes(), &mut block);
            write_frame(
                FRAME_HEADERS,
                FLAG_END_HEADERS | FLAG_END_STREAM,
                1,
                &block,
                &mut wire,
            );
            let res = conn.feed(&wire, &mut Vec::new());
            let Some(H2Event::Request(req)) = res.events.first() else {
                panic!("expected a request for {value:?}");
            };
            assert_eq!(req.is_json_ct, expected, "{value:?}");
        }
    }

    fn frames(wire: &[u8]) -> Vec<(u8, u8, u32, Vec<u8>)> {
        let mut out = Vec::new();
        let mut pos = 0;
        while pos + 9 <= wire.len() {
            let len = ((wire[pos] as usize) << 16)
                | ((wire[pos + 1] as usize) << 8)
                | wire[pos + 2] as usize;
            let sid = u32::from_be_bytes([
                wire[pos + 5] & 0x7F,
                wire[pos + 6],
                wire[pos + 7],
                wire[pos + 8],
            ]);
            out.push((
                wire[pos + 3],
                wire[pos + 4],
                sid,
                wire[pos + 9..pos + 9 + len].to_vec(),
            ));
            pos += 9 + len;
        }
        out
    }

    fn data_bytes(wire: &[u8], stream: u32) -> (usize, bool) {
        let mut total = 0;
        let mut ended = false;
        for (ty, flags, sid, payload) in frames(wire) {
            if ty == FRAME_DATA && sid == stream {
                total += payload.len();
                ended |= flags & FLAG_END_STREAM != 0;
            }
        }
        (total, ended)
    }

    /// A connection with one open request on stream 1, past the preface and SETTINGS exchange.
    fn open_conn(cfg: H2Config) -> H2Conn {
        let mut conn = H2Conn::new(cfg);
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &[0x82, 0x84, 0x86],
            &mut wire,
        );
        let res = conn.feed(&wire, &mut Vec::new());
        assert!(matches!(res.events.first(), Some(H2Event::Request(_))));
        conn
    }

    fn initial_window(size: i32) -> Vec<u8> {
        let mut payload = vec![0, 4];
        payload.extend_from_slice(&size.to_be_bytes());
        let mut wire = Vec::new();
        write_frame(FRAME_SETTINGS, 0, 0, &payload, &mut wire);
        wire
    }

    fn window_update(stream: u32, inc: u32) -> Vec<u8> {
        let mut wire = Vec::new();
        write_frame(
            FRAME_WINDOW_UPDATE,
            0,
            stream,
            &inc.to_be_bytes(),
            &mut wire,
        );
        wire
    }

    #[test]
    fn h2_a_paused_stream_is_reset_once_the_peer_overruns_its_window() {
        let (mut conn, mut wire) = {
            let mut wire = CLIENT_PREFACE.to_vec();
            write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
            let cfg = H2Config {
                stream_request_bodies: true,
                initial_window_size: 65_535,
                ..H2Config::default()
            };
            (H2Conn::new(cfg), wire)
        };
        headers_frame(&mut wire, 1, FLAG_END_HEADERS, &get_block("/", &[]));
        let mut out = Vec::new();
        conn.feed(&wire, &mut out);
        conn.set_stream_recv_paused(1, true, &mut out);

        let mut within = Vec::new();
        for len in [16_384, 16_384, 16_384, 16_383] {
            write_frame(FRAME_DATA, 0, 1, &vec![0; len], &mut within);
        }
        out.clear();
        conn.feed(&within, &mut out);
        assert!(frames(&out).iter().all(|f| f.0 != FRAME_RST_STREAM));

        let mut over = Vec::new();
        write_frame(FRAME_DATA, 0, 1, &[0], &mut over);
        out.clear();
        let res = conn.feed(&over, &mut out);
        let reset = (
            FRAME_RST_STREAM,
            0,
            1,
            ERR_FLOW_CONTROL_ERROR.to_be_bytes().to_vec(),
        );
        assert!(frames(&out).contains(&reset));
        assert!(matches!(res.events.first(), Some(H2Event::StreamReset(1))));
        assert!(!res.close_after_write);
    }

    #[test]
    fn h2_replies_the_peer_provokes_stop_at_the_send_buffer() {
        let mut conn = open_conn(H2Config {
            max_send_buffer: 8,
            ..H2Config::default()
        });
        let mut out = Vec::new();
        let mut closed_window = Vec::new();
        write_frame(
            FRAME_SETTINGS,
            0,
            0,
            &[0, 4, 0, 0, 0, 0],
            &mut closed_window,
        );
        conn.feed(&closed_window, &mut out);
        conn.write_stream_head(1, 200, &[], None, &mut out);

        assert!(conn.write_reply(1, &[0; 8], false, &mut out));
        assert_eq!(conn.stream_queued_bytes(1), 8);
        out.clear();
        assert!(!conn.write_reply(1, &[0; 8], false, &mut out));
        let reset = (
            FRAME_RST_STREAM,
            0,
            1,
            ERR_ENHANCE_YOUR_CALM.to_be_bytes().to_vec(),
        );
        assert!(frames(&out).contains(&reset));
        assert_eq!(conn.stream_queued_bytes(1), 0);
    }

    #[test]
    fn h2_one_reply_past_the_send_buffer_is_cut_only_if_the_window_holds_it() {
        for (window, held) in [(None, false), (Some(0u8), true)] {
            let mut conn = open_conn(H2Config {
                max_send_buffer: 8,
                ..H2Config::default()
            });
            let mut out = Vec::new();
            if let Some(size) = window {
                let mut settings = Vec::new();
                write_frame(FRAME_SETTINGS, 0, 0, &[0, 4, 0, 0, 0, size], &mut settings);
                conn.feed(&settings, &mut out);
            }
            conn.write_stream_head(1, 200, &[], None, &mut out);
            assert_eq!(conn.write_reply(1, &[0; 9], false, &mut out), !held);
            assert_eq!(conn.stream_queued_bytes(1), 0, "held={held}");
        }
    }

    #[test]
    fn h2_response_waits_for_the_peers_flow_control_window() {
        let mut conn = open_conn(H2Config::default());
        let body = vec![7u8; 100_000];
        let mut out = Vec::new();
        conn.write_response(1, 200, &[], Some(&body), &mut out);
        // Only the default 65_535-byte window may be used, and the stream is not finished.
        assert_eq!(data_bytes(&out, 1), (65_535, false));

        // A stream-level update alone is not enough: the connection window is spent.
        let mut more = Vec::new();
        conn.feed(&window_update(1, 100_000), &mut more);
        assert_eq!(data_bytes(&more, 1), (0, false));

        // Opening the connection window releases the rest, with END_STREAM on the last frame.
        let mut rest = Vec::new();
        conn.feed(&window_update(0, 100_000), &mut rest);
        assert_eq!(data_bytes(&rest, 1), (100_000 - 65_535, true));
        assert_eq!(conn.active_response_streams(), 0);
    }

    #[test]
    fn h2_initial_window_setting_moves_open_stream_windows() {
        let mut conn = open_conn(H2Config::default());
        let mut out = Vec::new();
        conn.write_response(1, 200, &[], Some(&vec![1u8; 70_000]), &mut out);
        assert_eq!(data_bytes(&out, 1).0, 65_535);
        // Connection window first (SETTINGS does not touch it), then a bigger stream window (983_040).
        conn.feed(&window_update(0, 1_000_000), &mut Vec::new());
        let mut settings = Vec::new();
        write_frame(FRAME_SETTINGS, 0, 0, &[0, 4, 0, 0x0F, 0, 0], &mut settings);
        let mut rest = Vec::new();
        conn.feed(&settings, &mut rest);
        assert_eq!(data_bytes(&rest, 1), (70_000 - 65_535, true));
    }

    #[test]
    fn h2_a_reset_stream_gets_no_streamed_head() {
        let mut conn = open_conn(H2Config::default());
        let reset = frame(FRAME_RST_STREAM, 0, 1, &ERR_CANCEL.to_be_bytes());
        let open = frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &get_headers(&[]),
        );
        conn.feed(&open, &mut Vec::new());
        conn.feed(&reset, &mut Vec::new());
        let headers = [("x-trace", "one")];
        let mut out = Vec::new();
        conn.write_stream_head(1, 200, &headers, None, &mut out);
        assert_eq!(frames(&out), vec![]);

        // A peer that never saw stream 1's head must still decode the next one.
        conn.write_stream_head(3, 200, &headers, None, &mut out);
        let mut decoder = HpackDecoder::new(4096, 1 << 20);
        let blocks = response_fields(&mut decoder, &out);
        assert!(blocks[0].contains(&("x-trace".to_string(), "one".to_string())));
    }

    #[test]
    fn h2_queue_updates_after_a_peer_reset_and_skips_buffering_a_writable_chunk() {
        let mut conn = open_conn(H2Config::default());
        let mut out = Vec::new();
        conn.write_stream_head(1, 200, &[], None, &mut out);
        assert!(conn.write_stream_data(1, b"first", false, &mut out));
        assert_eq!(conn.out_streams.get(&1).unwrap().buf.capacity(), 0);
        assert!(conn.queued_streams.is_empty());
        conn.conn_send_window = 0;
        assert!(conn.write_stream_data(1, b"held", false, &mut out));
        assert_eq!(conn.queued_response_bytes(), 4);
        assert!(conn.queued_streams.contains(&(3, false, 1)));
        let mut reset = Vec::new();
        write_rst_stream(1, ERR_CANCEL, &mut reset);
        conn.feed(&reset, &mut out);
        assert_eq!(conn.queued_response_bytes(), 0);
        assert!(conn.queued_streams.is_empty());
    }

    #[test]
    fn h2_streamed_response_reports_backpressure_and_resumes() {
        let mut conn = open_conn(H2Config::default());
        let mut out = Vec::new();
        conn.write_stream_head(1, 200, &[], None, &mut out);
        let chunk = vec![3u8; 512 * 1024];
        assert!(conn.write_stream_data(1, &chunk, false, &mut out));
        // 65_535 went out; the backlog is now 458_753 bytes, then 971_265, then past the 1 MiB limit.
        assert!(conn.write_stream_data(1, &chunk, false, &mut out));
        assert!(!conn.write_stream_data(1, &chunk, false, &mut out));
        let mut sink = Vec::new();
        let first = conn.feed(&window_update(0, 4_000_000), &mut sink);
        assert!(first.writable.is_empty(), "stream window is still shut");
        let second = conn.feed(&window_update(1, 4_000_000), &mut sink);
        assert_eq!(second.writable, vec![1]);
        assert_eq!(data_bytes(&sink, 1).0, 3 * 512 * 1024 - 65_535);
    }

    #[test]
    fn h2_resets_are_counted_per_window() {
        use std::sync::atomic::{AtomicU64, Ordering};
        use std::sync::OnceLock;
        static BASE: OnceLock<Instant> = OnceLock::new();
        static OFFSET_MS: AtomicU64 = AtomicU64::new(0);
        fn fake_now() -> Instant {
            *BASE.get_or_init(Instant::now)
                + Duration::from_millis(OFFSET_MS.load(Ordering::SeqCst))
        }
        let rst = |conn: &mut H2Conn, stream: u32| {
            let wire = open_and_reset(stream);
            conn.feed(&wire, &mut Vec::new()).close_after_write
        };
        let cfg = H2Config {
            max_rst_streams: 3,
            ..H2Config::default()
        };
        let mut conn = H2Conn::new(cfg);
        conn.clock = fake_now;
        let mut opening = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut opening);
        conn.feed(&opening, &mut Vec::new());
        // Three resets in each of many windows never trip the limit...
        for round in 0..5u64 {
            OFFSET_MS.store(round * 31_000, Ordering::SeqCst);
            for i in 0..3 {
                assert!(
                    !rst(&mut conn, (round as u32) * 10 + i * 2 + 1),
                    "round {round}"
                );
            }
        }
        // ...a fourth inside one window does.
        assert!(rst(&mut conn, 101));
    }

    #[test]
    fn h2_malformed_requests_are_reset_not_dispatched() {
        let request = |extra: &[(&str, &str)], body: Option<&[u8]>| {
            let mut conn = H2Conn::new(H2Config::default());
            let mut wire = CLIENT_PREFACE.to_vec();
            write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
            let mut block = vec![0x83, 0x84, 0x86];
            for (name, value) in extra {
                encode_header_pair(name, value.as_bytes(), &mut block);
            }
            let flags = FLAG_END_HEADERS | if body.is_none() { FLAG_END_STREAM } else { 0 };
            write_frame(FRAME_HEADERS, flags, 1, &block, &mut wire);
            if let Some(body) = body {
                write_frame(FRAME_DATA, FLAG_END_STREAM, 1, body, &mut wire);
            }
            let mut out = Vec::new();
            let res = conn.feed(&wire, &mut out);
            let reset = frames(&out).iter().any(|(ty, _, sid, payload)| {
                *ty == FRAME_RST_STREAM && *sid == 1 && payload == &ERR_PROTOCOL_ERROR.to_be_bytes()
            });
            (
                res.events.iter().any(|e| matches!(e, H2Event::Request(_))),
                reset,
                res.close_after_write,
            )
        };
        assert_eq!(
            request(&[("x-ok", "fine")], Some(b"")),
            (true, false, false)
        );
        for (label, extra, body) in [
            ("CR in value", vec![("x-a", "a\r\nx-b: 1")], None),
            ("LF in value", vec![("x-a", "a\nb")], None),
            ("NUL in value", vec![("x-a", "a\0b")], None),
            ("bad name", vec![("bad name", "v")], None),
            (
                "short body",
                vec![("content-length", "5")],
                Some(&b"abc"[..]),
            ),
            (
                "long body",
                vec![("content-length", "2")],
                Some(&b"abc"[..]),
            ),
            (
                "declared body, none sent",
                vec![("content-length", "5")],
                None,
            ),
            (
                "signed length",
                vec![("content-length", "+3")],
                Some(&b"abc"[..]),
            ),
            (
                "conflicting lengths",
                vec![("content-length", "3"), ("content-length", "4")],
                Some(&b"abc"[..]),
            ),
        ] {
            assert_eq!(request(&extra, body), (false, true, false), "{label}");
        }
        assert_eq!(
            request(&[("content-length", "3")], Some(b"abc")),
            (true, false, false)
        );
    }

    #[test]
    fn h2_hpack_table_follows_the_advertised_size_not_the_peers_setting() {
        let mut conn = H2Conn::new(H2Config::default());
        let mut wire = CLIENT_PREFACE.to_vec();
        // The peer says its own header table is 0 bytes; that governs what the server may encode with.
        write_frame(FRAME_SETTINGS, 0, 0, &[0, 1, 0, 0, 0, 0], &mut wire);
        // Stream 1 indexes x-token: v (dynamic entry 62); stream 3 refers back to it.
        let mut first = vec![0x82, 0x84, 0x86, 0x40];
        encode_hpack_str(b"x-token", &mut first);
        encode_hpack_str(b"v", &mut first);
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &first,
            &mut wire,
        );
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &[0x82, 0x84, 0x86, 0xBE],
            &mut wire,
        );
        let res = conn.feed(&wire, &mut Vec::new());
        let requests: Vec<_> = res
            .events
            .iter()
            .filter_map(|e| match e {
                H2Event::Request(r) => Some(r),
                _ => None,
            })
            .collect();
        assert_eq!(requests.len(), 2);
        assert!(requests[1]
            .headers
            .iter()
            .any(|(k, v)| &**k == "x-token" && &**v == "v"));
        assert!(!res.close_after_write);

        // A size update above what the server advertised is a compression error.
        let mut conn = H2Conn::new(H2Config::default());
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        let mut block = vec![0x3F, 0xE2, 0x1F]; // dynamic table size update to 4097
        block.extend_from_slice(&[0x82, 0x84, 0x86]);
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &block,
            &mut wire,
        );
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(res.close_after_write);
        assert!(frames(&out)
            .iter()
            .any(|(ty, _, _, p)| *ty == FRAME_GOAWAY
                && p[4..8] == ERR_COMPRESSION_ERROR.to_be_bytes()));
    }

    #[test]
    fn h2_non_utf8_target_resets_only_that_stream() {
        let mut conn = H2Conn::new(H2Config::default());
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        // Stream 1 indexes a good entry, then a target that is not UTF-8: table entries 63 and 62.
        let mut bad = vec![0x82, 0x86, 0x40];
        encode_hpack_str(b"x-ok", &mut bad);
        encode_hpack_str(b"1", &mut bad);
        // `:path`, literal with indexing (static name 4).
        bad.push(0x44);
        encode_hpack_str(&[b'/', 0xFF], &mut bad);
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &bad,
            &mut wire,
        );
        // Stream 3 refers to entry 63, which only resolves if the table stayed in step with the peer's
        // through the request that was refused.
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &[0x82, 0x84, 0x86, 0xBF],
            &mut wire,
        );
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(!res.close_after_write, "the connection survives");
        let resets: Vec<u32> = frames(&out)
            .iter()
            .filter(|(ty, _, _, _)| *ty == FRAME_RST_STREAM)
            .map(|(_, _, sid, _)| *sid)
            .collect();
        assert_eq!(resets, vec![1]);
        let served: Vec<&H2Request> = res
            .events
            .iter()
            .filter_map(|e| match e {
                H2Event::Request(r) => Some(r),
                _ => None,
            })
            .collect();
        assert_eq!(served.len(), 1);
        assert_eq!(served[0].stream_id, 3);
        assert!(served[0]
            .headers
            .iter()
            .any(|(k, v)| &**k == "x-ok" && &**v == "1"));
    }

    /// A `GET` header block with literal, unindexed fields after the pseudo-headers.
    fn get_block(path: &str, extra: &[(&str, &[u8])]) -> Vec<u8> {
        let mut block = vec![0x82, 0x86];
        let pseudo: [(&str, &[u8]); 2] = [(":path", path.as_bytes()), (":authority", b"a")];
        for (name, value) in pseudo.iter().chain(extra) {
            block.push(0x00);
            encode_hpack_str(name.as_bytes(), &mut block);
            encode_hpack_str(value, &mut block);
        }
        block
    }

    fn open_wire() -> (H2Conn, Vec<u8>) {
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        (H2Conn::new(H2Config::default()), wire)
    }

    fn requests(res: &H2FeedResult) -> Vec<&H2Request> {
        res.events
            .iter()
            .filter_map(|e| match e {
                H2Event::Request(r) => Some(r),
                _ => None,
            })
            .collect()
    }

    fn headers_frame(wire: &mut Vec<u8>, stream_id: u32, flags: u8, block: &[u8]) {
        write_frame(FRAME_HEADERS, flags, stream_id, block, wire);
    }

    const WHOLE: u8 = FLAG_END_HEADERS | FLAG_END_STREAM;

    /// A literal with incremental indexing and a new name (RFC 7541 section 6.2.1).
    fn indexed_literal(name: &[u8], value: &[u8]) -> Vec<u8> {
        let mut block = vec![0x40];
        encode_hpack_str(name, &mut block);
        encode_hpack_str(value, &mut block);
        block
    }

    #[test]
    fn hpack_shares_a_repeated_field_with_its_table_entry() {
        let mut decoder = HpackDecoder::new(4096, 64 * 1024);
        let first = decoder.decode(&indexed_literal(b"x-a", b"one")).unwrap();
        let again = decoder.decode(&[0xbe]).unwrap();
        assert!(Arc::ptr_eq(&first[0].0, &again[0].0));
        assert!(Arc::ptr_eq(&first[0].1, &again[0].1));
    }

    #[test]
    fn hpack_sizes_count_wire_bytes_not_the_bytes_of_the_text() {
        // 3 + 4 + 32 octets on the wire; the value's text is 8 bytes of UTF-8.
        let mut decoder = HpackDecoder::new(39, 39);
        let literal = indexed_literal(b"x-a", &[0xe9; 4]);
        assert_eq!(
            &*decoder.decode(&literal).unwrap()[0].1,
            "\u{e9}\u{e9}\u{e9}\u{e9}"
        );
        assert_eq!(&*decoder.decode(&[0xbe]).unwrap()[0].0, "x-a");
    }

    #[test]
    fn h2_header_values_are_latin1() {
        let (mut conn, mut wire) = open_wire();
        headers_frame(
            &mut wire,
            1,
            WHOLE,
            &get_block("/", &[("x-raw", &[0xE9, 0xFF])]),
        );
        let res = conn.feed(&wire, &mut Vec::new());
        assert!(requests(&res)[0]
            .headers
            .iter()
            .any(|(k, v)| &**k == "x-raw" && &**v == "\u{e9}\u{ff}"));
    }

    #[test]
    fn h2_refuses_a_target_without_a_slash_and_a_second_host() {
        let (mut conn, mut wire) = open_wire();
        headers_frame(&mut wire, 1, WHOLE, &get_block("@evil.test/x", &[]));
        headers_frame(
            &mut wire,
            3,
            WHOLE,
            &get_block("/", &[("host", b"a"), ("host", b"b")]),
        );
        let res = conn.feed(&wire, &mut Vec::new());
        assert!(requests(&res).is_empty());
    }

    #[test]
    fn h2_host_validity_follows_the_host_field_the_url_uses() {
        let (mut conn, mut wire) = open_wire();
        headers_frame(
            &mut wire,
            1,
            WHOLE,
            &get_block("/", &[("host", b"evil.test/public?")]),
        );
        let res = conn.feed(&wire, &mut Vec::new());
        assert!(!requests(&res)[0].host_valid);
    }

    #[test]
    fn h2_resets_the_peer_provokes_are_counted() {
        let (mut conn, mut wire) = open_wire();
        for i in 0..300u32 {
            let id = 1 + i * 2;
            headers_frame(&mut wire, id, WHOLE, &get_block("/", &[]));
            write_frame(FRAME_WINDOW_UPDATE, 0, id, &[0; 4], &mut wire);
        }
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(res.close_after_write);
        assert!(requests(&res).len() <= 101, "{}", requests(&res).len());
        assert!(frames(&out)
            .iter()
            .any(|(ty, _, _, p)| *ty == FRAME_GOAWAY
                && p[4..8] == ERR_ENHANCE_YOUR_CALM.to_be_bytes()));
    }

    #[test]
    fn h2_a_headers_frame_still_arriving_is_an_incomplete_head() {
        let (mut conn, mut wire) = open_wire();
        conn.feed(&wire, &mut Vec::new());
        assert!(conn.oldest_incomplete_head().is_none());
        wire.clear();
        headers_frame(&mut wire, 1, WHOLE, &get_block("/", &[]));
        conn.feed(&wire[..2], &mut Vec::new());
        let began = conn.oldest_incomplete_head().expect("type not yet known");
        conn.feed(&wire[..wire.len() - 1], &mut Vec::new());
        assert_eq!(conn.oldest_incomplete_head(), Some(began));
        conn.feed(&wire, &mut Vec::new());
        assert!(conn.oldest_incomplete_head().is_none());
        // A frame of another type that is still arriving is not a head.
        wire.clear();
        write_frame(FRAME_DATA, 0, 3, b"abc", &mut wire);
        conn.feed(&wire[..wire.len() - 1], &mut Vec::new());
        assert!(conn.oldest_incomplete_head().is_none());
    }

    #[test]
    fn h2_data_on_a_finished_stream_counts_as_a_reset() {
        let (mut conn, mut wire) = open_wire();
        headers_frame(&mut wire, 1, WHOLE, &get_block("/", &[]));
        for _ in 0..300 {
            write_frame(FRAME_DATA, FLAG_END_STREAM, 1, &[], &mut wire);
        }
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(res.close_after_write);
        let sent = frames(&out);
        assert!(sent.iter().filter(|f| f.0 == FRAME_RST_STREAM).count() <= 101);
        assert!(sent
            .iter()
            .any(|(ty, _, _, p)| *ty == FRAME_GOAWAY
                && p[4..8] == ERR_ENHANCE_YOUR_CALM.to_be_bytes()));
        // The handler still owed a response on it is told the stream is gone.
        assert!(res
            .events
            .iter()
            .any(|e| matches!(e, H2Event::StreamReset(1))));
    }

    #[test]
    fn h2_data_in_flight_for_a_cut_short_upload_is_not_held_against_the_peer() {
        let (mut conn, mut wire) = open_wire();
        let block = get_block("/", &[("content-length", b"999999999999")]);
        headers_frame(&mut wire, 1, FLAG_END_HEADERS, &block);
        for _ in 0..300 {
            write_frame(FRAME_DATA, 0, 1, b"late", &mut wire);
        }
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(!res.close_after_write);
        let resets = frames(&out)
            .iter()
            .filter(|f| f.0 == FRAME_RST_STREAM)
            .count();
        assert_eq!(resets, 1);
    }

    #[test]
    fn h2_bounds_the_bodies_one_connection_holds() {
        let (mut conn, mut wire) = open_wire();
        let mut out = Vec::new();
        conn.feed(&wire, &mut out);
        let chunk = vec![0u8; DEFAULT_MAX_FRAME_SIZE];
        let mut held = 0usize;
        for i in 0..64u32 {
            let id = 1 + i * 2;
            wire.clear();
            headers_frame(&mut wire, id, FLAG_END_HEADERS, &get_block("/", &[]));
            for _ in 0..64 {
                write_frame(FRAME_DATA, 0, id, &chunk, &mut wire);
            }
            out.clear();
            conn.feed(&wire, &mut out);
            held = conn.active_streams.values().map(|st| st.body.len()).sum();
            assert!(held <= CONN_BODY_LIMIT);
        }
        assert!(held > CONN_BODY_LIMIT / 2);
    }

    #[test]
    fn h2_reports_output_stalled_behind_a_closed_window() {
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[0, 4, 0, 0, 0, 0], &mut wire);
        headers_frame(&mut wire, 1, WHOLE, &get_block("/", &[]));
        let mut conn = H2Conn::new(H2Config::default());
        let mut out = Vec::new();
        conn.feed(&wire, &mut out);
        assert!(conn.output_stalled_since().is_none());
        conn.write_response(1, 200, &[], Some(b"held"), &mut out);
        assert!(conn.output_stalled_since().is_some());
        let mut update = Vec::new();
        write_frame(FRAME_WINDOW_UPDATE, 0, 1, &16u32.to_be_bytes(), &mut update);
        conn.feed(&update, &mut out);
        assert!(conn.output_stalled_since().is_none());
    }

    #[test]
    fn h2_rapid_reset_triggers_goaway_enhance_your_calm() {
        let cfg = H2Config {
            max_rst_streams: 2,
            ..H2Config::default()
        };
        let mut conn = H2Conn::new(cfg);
        let mut wire = Vec::new();
        wire.extend_from_slice(CLIENT_PREFACE);
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        for stream in [1, 3, 5] {
            wire.extend_from_slice(&open_and_reset(stream));
        }

        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(res.close_after_write);
        assert!(frames(&out)
            .iter()
            .any(|(ty, _, _, p)| *ty == FRAME_GOAWAY
                && p[4..8] == ERR_ENHANCE_YOUR_CALM.to_be_bytes()));
    }

    /// A connection on a clock the test moves, with one request waiting on stream 1.
    fn waiting_conn(cfg: H2Config, clock: fn() -> Instant) -> H2Conn {
        let mut conn = ready_conn(cfg);
        conn.clock = clock;
        let get = frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers(&[]),
        );
        conn.feed(&get, &mut Vec::new());
        conn
    }

    fn response_fields(decoder: &mut HpackDecoder, out: &[u8]) -> Vec<Vec<(String, String)>> {
        frames(out)
            .iter()
            .filter(|f| f.0 == FRAME_HEADERS)
            .map(|f| {
                decoder
                    .decode(&f.3)
                    .unwrap()
                    .iter()
                    .map(|(name, value)| (name.to_string(), value.to_string()))
                    .collect()
            })
            .collect()
    }

    #[test]
    fn response_headers_compress_and_decode_across_blocks_and_table_resizes() {
        let mut conn = ready_conn(H2Config::default());
        let mut decoder = HpackDecoder::new(4096, 1 << 20);
        let headers = [
            ("content-type", "application/json; charset=utf-8"),
            (
                "strict-transport-security",
                "max-age=31536000; includeSubDomains",
            ),
            ("set-cookie", "session=s3cret-value; HttpOnly"),
            ("x-latin", "caf\u{e9} \u{1}\u{7f}"),
        ];
        let mut sizes = Vec::new();
        for round in 0..200u32 {
            let stream = round * 2 + 1;
            // The peer shrinks and grows its table between responses.
            if let Some(size) = [(50, 0u32), (90, 80), (120, 4096)]
                .iter()
                .find(|(at, _)| *at == round)
            {
                let setting = [&1u16.to_be_bytes()[..], &size.1.to_be_bytes()].concat();
                conn.feed(&frame(FRAME_SETTINGS, 0, 0, &setting), &mut Vec::new());
            }
            let get = get_headers(&[]);
            let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
            conn.feed(&frame(FRAME_HEADERS, flags, stream, &get), &mut Vec::new());
            let unique = format!("request-{round}-{}", "z".repeat(round as usize % 70));
            let mut sent = headers.to_vec();
            sent.push(("x-request-id", &unique));
            let mut out = Vec::new();
            conn.write_response(
                stream,
                200 + (round % 3) as u16,
                &sent,
                Some(b"ok"),
                &mut out,
            );
            sizes.push(frames(&out)[0].3.len());
            let got = response_fields(&mut decoder, &out).remove(0);
            assert_eq!(got[0].0, ":status");
            for (name, value) in &sent {
                // The decoder reads latin-1, so the value comes back as it went in.
                assert!(
                    got.contains(&(name.to_string(), value.to_string())),
                    "round {round}: {name} in {got:?}"
                );
            }
        }
        // Repeated fields come from the table after the first response.
        assert!(sizes[1] * 2 < sizes[0], "{} then {}", sizes[0], sizes[1]);
        assert!(!decoder
            .dynamic
            .iter()
            .any(|(name, _)| &**name == "set-cookie"));
    }

    #[test]
    fn response_trailers_close_the_stream_after_the_body() {
        let end = FLAG_END_HEADERS | FLAG_END_STREAM;
        for (body, window) in [(&b"payload"[..], 65_535u32), (b"", 65_535), (b"payload", 0)] {
            let mut conn = ready_conn(H2Config::default());
            let setting = [&4u16.to_be_bytes()[..], &window.to_be_bytes()].concat();
            conn.feed(&frame(FRAME_SETTINGS, 0, 0, &setting), &mut Vec::new());
            let get = get_headers(&[]);
            conn.feed(&frame(FRAME_HEADERS, end, 1, &get), &mut Vec::new());
            assert!(conn.set_response_trailers(1, &[("Grpc-Status", "0")]));
            assert!(!conn.set_response_trailers(1, &[(":status", "200")]));
            assert!(!conn.set_response_trailers(1, &[("content-length", "1")]));
            let mut out = Vec::new();
            conn.write_response(1, 200, &[], Some(body), &mut out);
            if window == 0 {
                // Nothing may end the stream while the body waits for the peer's window.
                assert!(!frames(&out).iter().any(|f| f.1 & FLAG_END_STREAM != 0));
                let credit = frame(FRAME_WINDOW_UPDATE, 0, 1, &100u32.to_be_bytes());
                conn.feed(&credit, &mut out);
            }
            let sent = frames(&out);
            let data: Vec<u8> = sent
                .iter()
                .filter(|f| f.0 == FRAME_DATA)
                .flat_map(|f| f.3.clone())
                .collect();
            assert_eq!(data, body);
            let last = sent.last().unwrap();
            assert_eq!((last.0, last.1, last.2), (FRAME_HEADERS, end, 1));
            assert_eq!(
                sent.iter()
                    .filter(|f| f.1 & FLAG_END_STREAM != 0 && f.2 == 1)
                    .count(),
                1
            );
            let mut decoder = HpackDecoder::new(4096, 1 << 20);
            let blocks = response_fields(&mut decoder, &out);
            assert_eq!(blocks[1], [("grpc-status".to_string(), "0".to_string())]);
            assert_eq!(conn.active_response_streams(), 0);
            assert!(!conn.set_response_trailers(1, &[("grpc-status", "0")]));
        }
    }

    #[test]
    fn the_advertised_decoder_table_applies_once_it_is_acknowledged() {
        let mut conn = ready_conn(H2Config {
            header_table_size: 0,
            ..H2Config::default()
        });
        assert_eq!(conn.hpack.table_limit, HPACK_TABLE_LIMIT);
        conn.feed(&frame(FRAME_SETTINGS, FLAG_ACK, 0, &[]), &mut Vec::new());
        assert_eq!(
            (conn.hpack.table_limit, conn.hpack.max_dynamic_size),
            (0, 0)
        );
    }

    #[test]
    fn a_bodyless_status_drops_its_trailers() {
        for status in [204, 205, 304] {
            let mut conn = ready_conn(H2Config::default());
            let end = FLAG_END_HEADERS | FLAG_END_STREAM;
            conn.feed(
                &frame(FRAME_HEADERS, end, 1, &get_headers(&[])),
                &mut Vec::new(),
            );
            assert!(conn.set_response_trailers(1, &[("x-checksum", "abc")]));
            let mut out = Vec::new();
            conn.write_response(1, status, &[], None, &mut out);
            let sent = frames(&out);
            assert_eq!((sent.len(), sent[0].0, sent[0].1), (1, FRAME_HEADERS, end));
        }
    }

    #[test]
    fn trailers_lead_with_an_owed_table_size_update_and_keep_secrets_unindexed() {
        let mut conn = ready_conn(H2Config::default());
        let end = FLAG_END_HEADERS | FLAG_END_STREAM;
        conn.feed(
            &frame(FRAME_HEADERS, end, 1, &get_headers(&[])),
            &mut Vec::new(),
        );
        assert!(conn.set_response_trailers(1, &[("set-cookie", "id=1")]));
        conn.write_stream_head(1, 200, &[], None, &mut Vec::new());
        let setting = [&1u16.to_be_bytes()[..], &0u32.to_be_bytes()].concat();
        conn.feed(&frame(FRAME_SETTINGS, 0, 0, &setting), &mut Vec::new());
        let mut out = Vec::new();
        conn.write_stream_data(1, b"", true, &mut out);
        let sent = frames(&out);
        let block = &sent.last().expect("trailers").3;
        // Size update to 0, then a never-indexed literal naming static entry 55.
        assert_eq!(block[..3], [0x20, 0x1f, 55 - 15]);
    }

    #[test]
    fn graceful_shutdown_serves_what_crossed_it_then_refuses_the_rest() {
        let end = FLAG_END_HEADERS | FLAG_END_STREAM;
        let get = |stream| frame(FRAME_HEADERS, end, stream, &get_headers(&[]));
        let mut conn = waiting_conn(H2Config::default(), Instant::now);
        let mut out = Vec::new();
        conn.begin_shutdown(&mut out);
        let sent = frames(&out);
        assert_eq!(
            (sent[0].0, &sent[0].3[..4]),
            (FRAME_GOAWAY, &MAX_STREAM_ID.to_be_bytes()[..])
        );
        assert_eq!(
            (sent[1].0, &sent[1].3[..]),
            (FRAME_PING, &PING_SHUTDOWN[..])
        );
        assert_eq!(requests(&conn.feed(&get(3), &mut Vec::new())).len(), 1);

        out.clear();
        let ack = frame(FRAME_PING, FLAG_ACK, 0, PING_SHUTDOWN);
        assert!(
            !conn.feed(&ack, &mut out).close_after_write,
            "responses are still owed"
        );
        assert_eq!(
            (frames(&out)[0].0, &frames(&out)[0].3[..4]),
            (FRAME_GOAWAY, &3u32.to_be_bytes()[..])
        );
        let refused = conn.feed(&get(5), &mut out);
        assert!(requests(&refused).is_empty());
        for stream in [1, 3] {
            assert!(!conn.shutdown_complete());
            conn.write_response(stream, 200, &[], Some(b"ok"), &mut out);
        }
        assert!(conn.shutdown_complete());
        assert!(!conn.tick(Instant::now(), &mut out));
    }

    #[test]
    fn graceful_shutdown_does_not_wait_forever_for_the_ping() {
        let mut conn = ready_conn(H2Config::default());
        conn.begin_shutdown(&mut Vec::new());
        let mut out = Vec::new();
        assert!(!conn.tick(Instant::now(), &mut out));
        assert!(out.is_empty());
        assert!(!conn.tick(Instant::now() + SHUTDOWN_PING_WAIT, &mut out));
        assert_eq!(frames(&out)[0].0, FRAME_GOAWAY);
        assert!(conn.shutdown_complete());
    }

    #[test]
    fn keepalive_pings_a_quiet_peer_and_drops_a_silent_one() {
        let second = Duration::from_secs(1);
        let mut conn = ready_conn(H2Config {
            ping_interval: Some(10 * second),
            ping_timeout: 5 * second,
            ..H2Config::default()
        });
        let start = conn.last_heard.unwrap();
        let mut out = Vec::new();
        assert!(!conn.tick(start + 9 * second, &mut out));
        assert!(out.is_empty());
        assert!(!conn.tick(start + 10 * second, &mut out));
        assert_eq!(
            (frames(&out)[0].0, &frames(&out)[0].3[..]),
            (FRAME_PING, &PING_KEEPALIVE[..])
        );
        assert!(!conn.tick(start + 14 * second, &mut out));
        conn.feed(&frame(FRAME_PING, FLAG_ACK, 0, PING_KEEPALIVE), &mut out);
        // The answer restarts the quiet period; the next unanswered probe ends the connection.
        let asked = conn.last_heard.unwrap() + 10 * second;
        out.clear();
        assert!(!conn.tick(asked - second, &mut out));
        assert!(out.is_empty());
        assert!(!conn.tick(asked, &mut out));
        assert!(!conn.tick(asked + 4 * second, &mut out));
        assert!(conn.tick(asked + 5 * second, &mut out));
    }

    #[test]
    fn configured_windows_frame_and_table_sizes_are_advertised_and_enforced() {
        let cfg = H2Config {
            initial_window_size: 70_000,
            connection_window_size: 100_000,
            max_frame_size: 32_768,
            header_table_size: 8192,
            ..H2Config::default()
        };
        let mut conn = H2Conn::new(cfg);
        let mut out = Vec::new();
        conn.ensure_server_preface(&mut out);
        let sent = frames(&out);
        let settings: Vec<(u16, u32)> = sent[0]
            .3
            .chunks(6)
            .map(|c| {
                (
                    u16::from_be_bytes([c[0], c[1]]),
                    u32::from_be_bytes([c[2], c[3], c[4], c[5]]),
                )
            })
            .collect();
        for expected in [(1, 8192), (4, 70_000), (5, 32_768)] {
            assert!(settings.contains(&expected), "{settings:?}");
        }
        assert_eq!(sent[1].3, (100_000u32 - 65_535).to_be_bytes());

        let big = vec![0u8; 20_000];
        for (cfg, closes) in [(cfg, false), (H2Config::default(), true)] {
            let mut conn = ready_conn(cfg);
            let post = frame(FRAME_HEADERS, FLAG_END_HEADERS, 1, &get_headers(&[]));
            conn.feed(&post, &mut Vec::new());
            let data = frame(FRAME_DATA, FLAG_END_STREAM, 1, &big);
            assert_eq!(conn.feed(&data, &mut Vec::new()).close_after_write, closes);
        }
    }

    fn open_and_reset(stream: u32) -> Vec<u8> {
        let mut wire = Vec::new();
        let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
        write_frame(FRAME_HEADERS, flags, stream, &get_headers(&[]), &mut wire);
        write_rst_stream(stream, ERR_CANCEL, &mut wire);
        wire
    }

    /// The GOAWAY error code a ready connection answers `wire` with, if it closes.
    fn goaway_for(wire: &[u8]) -> Option<u32> {
        let mut out = Vec::new();
        ready_conn(H2Config::default()).feed(wire, &mut out);
        frames(&out)
            .iter()
            .find(|frame| frame.0 == FRAME_GOAWAY)
            .map(|frame| u32::from_be_bytes([frame.3[4], frame.3[5], frame.3[6], frame.3[7]]))
    }

    fn frame(ty: u8, flags: u8, stream: u32, payload: &[u8]) -> Vec<u8> {
        let mut wire = Vec::new();
        write_frame(ty, flags, stream, payload, &mut wire);
        wire
    }

    #[test]
    fn h2_frames_on_idle_streams_close_the_connection() {
        let opened = open_and_reset(3);
        for stream in [1, 2, 5] {
            for idle in [
                frame(FRAME_DATA, 0, stream, b"x"),
                frame(FRAME_RST_STREAM, 0, stream, &ERR_CANCEL.to_be_bytes()),
                frame(FRAME_WINDOW_UPDATE, 0, stream, &1u32.to_be_bytes()),
            ] {
                // Stream 1 was skipped over, so it is closed rather than idle once 3 is open.
                let wire = [
                    if stream == 1 {
                        Vec::new()
                    } else {
                        opened.clone()
                    },
                    idle,
                ]
                .concat();
                assert_eq!(goaway_for(&wire), Some(ERR_PROTOCOL_ERROR), "{wire:?}");
            }
        }
    }

    #[test]
    fn h2_headers_on_a_stream_that_is_gone_close_the_connection() {
        let get = |stream| {
            let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
            frame(FRAME_HEADERS, flags, stream, &get_headers(&[]))
        };
        // Reset by the peer, and half-closed with the response still owed.
        for first in [open_and_reset(1), get(1)] {
            let wire = [first, get(1)].concat();
            assert_eq!(goaway_for(&wire), Some(ERR_STREAM_CLOSED));
        }
        // Never used: the peer jumped past it.
        let wire = [get(5), get(3)].concat();
        assert_eq!(goaway_for(&wire), Some(ERR_PROTOCOL_ERROR));
    }

    #[test]
    fn h2_trailers_in_flight_after_a_server_reset_are_ignored() {
        let mut conn = ready_conn(H2Config::default());
        let upload = frame(FRAME_HEADERS, FLAG_END_HEADERS, 1, &get_headers(&[]));
        conn.feed(&upload, &mut Vec::new());
        conn.reset_stream(1, ERR_CANCEL, &mut Vec::new());
        let mut trailers = Vec::new();
        encode_header_pair("x-sum", b"1", &mut trailers);
        let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
        let late = frame(FRAME_HEADERS, flags, 1, &trailers);
        assert!(!conn.feed(&late, &mut Vec::new()).close_after_write);
        // The trailers ended the peer's side, so nothing more is expected.
        assert!(conn.feed(&late, &mut Vec::new()).close_after_write);
    }

    #[test]
    fn h2_trailers_for_a_reset_pushed_out_of_the_list_are_still_ignored() {
        let mut conn = ready_conn(H2Config {
            max_concurrent_streams: 256,
            ..H2Config::default()
        });
        let streams = (0..=DRAINING_LIMIT as u32).map(|n| n * 2 + 1);
        for stream in streams {
            let upload = frame(FRAME_HEADERS, FLAG_END_HEADERS, stream, &get_headers(&[]));
            conn.feed(&upload, &mut Vec::new());
            conn.reset_stream(stream, ERR_CANCEL, &mut Vec::new());
        }
        let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
        let late = frame(FRAME_HEADERS, flags, 1, &[]);
        assert!(!conn.feed(&late, &mut Vec::new()).close_after_write);
    }

    #[test]
    fn h2_rejects_self_dependency_enable_push_and_a_late_table_resize() {
        let on_itself = [0, 0, 0, 1, 16];
        let priority = frame(FRAME_PRIORITY, 0, 1, &on_itself);
        assert_eq!(goaway_for(&priority), Some(ERR_PROTOCOL_ERROR));

        let block = [&on_itself[..], &get_headers(&[])].concat();
        let flags = FLAG_END_HEADERS | FLAG_END_STREAM | FLAG_PRIORITY;
        let headers = frame(FRAME_HEADERS, flags, 1, &block);
        assert_eq!(goaway_for(&headers), Some(ERR_PROTOCOL_ERROR));

        let push = frame(FRAME_SETTINGS, 0, 0, &[0, 2, 0, 0, 0, 2]);
        assert_eq!(goaway_for(&push), Some(ERR_PROTOCOL_ERROR));

        let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
        let late = frame(FRAME_HEADERS, flags, 1, &get_headers(&[0x20]));
        assert_eq!(goaway_for(&late), Some(ERR_COMPRESSION_ERROR));
        let early = [&[0x20][..], &get_headers(&[])].concat();
        assert_eq!(goaway_for(&frame(FRAME_HEADERS, flags, 1, &early)), None);
    }

    /// A connection that has read the preface and a SETTINGS frame, with the server's own output drained.
    fn ready_conn(cfg: H2Config) -> H2Conn {
        let mut conn = H2Conn::new(cfg);
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        conn.feed(&wire, &mut Vec::new());
        conn
    }

    fn get_headers(extra: &[u8]) -> Vec<u8> {
        let mut block = vec![0x82, 0x84, 0x86];
        block.extend_from_slice(extra);
        block
    }

    #[test]
    fn h2_first_frame_must_be_the_client_settings() {
        let mut conn = H2Conn::new(H2Config::default());
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers(&[]),
            &mut wire,
        );
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(res.close_after_write);
        assert!(res.events.is_empty());
        assert!(frames(&out).iter().any(
            |(ty, _, _, p)| *ty == FRAME_GOAWAY && p[4..8] == ERR_PROTOCOL_ERROR.to_be_bytes()
        ));
    }

    #[test]
    fn h2_a_request_needs_exactly_one_scheme() {
        let attempt = |block: &[u8]| {
            let mut conn = ready_conn(H2Config::default());
            let mut wire = Vec::new();
            write_frame(
                FRAME_HEADERS,
                FLAG_END_HEADERS | FLAG_END_STREAM,
                1,
                block,
                &mut wire,
            );
            let mut out = Vec::new();
            let res = conn.feed(&wire, &mut out);
            let reset = frames(&out)
                .iter()
                .any(|(ty, _, sid, _)| *ty == FRAME_RST_STREAM && *sid == 1);
            (
                res.events.iter().any(|e| matches!(e, H2Event::Request(_))),
                reset,
            )
        };
        assert_eq!(attempt(&[0x82, 0x84, 0x86]), (true, false));
        assert_eq!(attempt(&[0x82, 0x84]), (false, true));
        assert_eq!(attempt(&[0x82, 0x84, 0x86, 0x87]), (false, true));
    }

    #[test]
    fn h2_trailers_with_a_pseudo_header_or_connection_field_reset_the_stream() {
        let attempt = |trailer: &[(&str, &str)]| {
            let mut conn = ready_conn(H2Config::default());
            let mut wire = Vec::new();
            write_frame(
                FRAME_HEADERS,
                FLAG_END_HEADERS,
                1,
                &get_headers(&[]),
                &mut wire,
            );
            write_frame(FRAME_DATA, 0, 1, b"abc", &mut wire);
            let mut block = Vec::new();
            for (name, value) in trailer {
                encode_header_pair(name, value.as_bytes(), &mut block);
            }
            write_frame(
                FRAME_HEADERS,
                FLAG_END_HEADERS | FLAG_END_STREAM,
                1,
                &block,
                &mut wire,
            );
            let mut out = Vec::new();
            let res = conn.feed(&wire, &mut out);
            let reset = frames(&out)
                .iter()
                .any(|(ty, _, sid, _)| *ty == FRAME_RST_STREAM && *sid == 1);
            (
                res.events.iter().any(|e| matches!(e, H2Event::Request(_))),
                reset,
                res.close_after_write,
            )
        };
        assert_eq!(attempt(&[("x-checksum", "1")]), (true, false, false));
        assert_eq!(attempt(&[(":path", "/other")]), (false, true, false));
        assert_eq!(attempt(&[("connection", "close")]), (false, true, false));
        assert_eq!(attempt(&[("x-a", "a\r\nb")]), (false, true, false));
    }

    /// A response that waits on flow control still counts toward the stream limit, so a peer that
    /// withholds credit cannot keep opening streams.
    #[test]
    fn h2_a_response_held_by_flow_control_still_counts_as_open() {
        let cfg = H2Config {
            max_concurrent_streams: 1,
            ..H2Config::default()
        };
        let mut conn = ready_conn(cfg);
        let mut wire = Vec::new();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers(&[]),
            &mut wire,
        );
        let res = conn.feed(&wire, &mut Vec::new());
        assert!(res
            .events
            .iter()
            .any(|e| matches!(e, H2Event::Request(r) if r.stream_id == 1)));
        // A body larger than the initial 65,535-byte window cannot leave in one go.
        let body = vec![b'x'; 200_000];
        conn.write_response(1, 200, &[], Some(&body), &mut Vec::new());
        assert_eq!(conn.active_response_streams(), 1);

        let mut second = Vec::new();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            3,
            &get_headers(&[]),
            &mut second,
        );
        let mut out = Vec::new();
        let res = conn.feed(&second, &mut out);
        assert!(!res.events.iter().any(|e| matches!(e, H2Event::Request(_))));
        assert!(frames(&out).iter().any(|(ty, _, sid, p)| {
            *ty == FRAME_RST_STREAM && *sid == 3 && p == &ERR_REFUSED_STREAM.to_be_bytes()
        }));
    }

    /// Credit granted before the response began is not lost: the response starts with it.
    #[test]
    fn h2_stream_credit_sent_before_the_response_is_kept() {
        let mut conn = ready_conn(H2Config::default());
        let mut wire = Vec::new();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &get_headers(&[]),
            &mut wire,
        );
        write_frame(
            FRAME_WINDOW_UPDATE,
            0,
            1,
            &100_000u32.to_be_bytes(),
            &mut wire,
        );
        write_frame(
            FRAME_WINDOW_UPDATE,
            0,
            0,
            &100_000u32.to_be_bytes(),
            &mut wire,
        );
        conn.feed(&wire, &mut Vec::new());
        let body = vec![b'x'; 150_000];
        let mut out = Vec::new();
        conn.write_response(1, 200, &[], Some(&body), &mut out);
        let sent: usize = frames(&out)
            .iter()
            .filter(|(ty, _, sid, _)| *ty == FRAME_DATA && *sid == 1)
            .map(|(_, _, _, p)| p.len())
            .sum();
        assert_eq!(sent, 150_000);
        assert_eq!(conn.active_response_streams(), 0);
    }

    #[test]
    fn h2_an_unfinished_header_block_counts_toward_the_request_deadline() {
        let timeout = Duration::from_secs(1);
        let mut conn = ready_conn(H2Config {
            request_timeout: Some(timeout),
            ..H2Config::default()
        });
        let mut wire = Vec::new();
        let mut out = Vec::new();
        write_frame(FRAME_HEADERS, 0, 1, &get_headers(&[]), &mut wire);
        conn.feed(&wire, &mut out);
        let started = conn.continuation.as_ref().unwrap().started;
        assert!(!conn.expire_requests(started, &mut out));
        assert!(conn.expire_requests(started + timeout, &mut out));
    }

    #[test]
    fn h2_an_empty_scheme_resets_the_stream() {
        assert!(!is_uri_scheme(""));
        assert!(!is_uri_scheme("1http"));
        assert!(is_uri_scheme("coap+tcp"));
    }

    #[test]
    fn h2_held_response_bytes_are_bounded_per_connection() {
        let mut conn = ready_conn(H2Config::default());
        let mut out = Vec::new();
        let body = vec![0u8; CONN_BACKLOG_LIMIT];
        for id in [1u32, 3, 5] {
            conn.open_response_streams.insert(id, ());
            conn.write_response(id, 200, &[], Some(&body), &mut out);
        }
        assert!(conn.queued_response_bytes() <= CONN_BACKLOG_LIMIT * 2);
        // Streams 1 and 3 still owe bytes; 5, past the limit, was reset and holds none.
        assert_eq!(conn.active_response_streams(), 2);
        assert!(!conn.out_streams.contains_key(&5));
        let mut reset = Vec::new();
        write_rst_stream(5, ERR_ENHANCE_YOUR_CALM, &mut reset);
        assert!(out.ends_with(&reset));
    }

    #[test]
    fn h2_a_request_finishing_after_its_deadline_is_not_dispatched_between_sweeps() {
        let timeout = Duration::from_secs(1);
        let mut conn = ready_conn(H2Config {
            request_timeout: Some(timeout),
            ..H2Config::default()
        });
        let mut wire = Vec::new();
        let mut out = Vec::new();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS,
            1,
            &get_headers(&[]),
            &mut wire,
        );
        conn.feed(&wire, &mut out);
        conn.active_streams.get_mut(&1).unwrap().started -= timeout;
        wire.clear();
        out.clear();
        write_frame(FRAME_DATA, FLAG_END_STREAM, 1, &[], &mut wire);
        let result = conn.feed(&wire, &mut out);
        assert!(result.events.is_empty());
        assert!(!result.close_after_write);
        assert_eq!(
            frames(&out),
            vec![(FRAME_RST_STREAM, 0, 1, ERR_CANCEL.to_be_bytes().to_vec())]
        );
    }

    #[test]
    fn h2_late_trailers_on_a_timed_out_stream_do_not_close_the_connection() {
        let timeout = Duration::from_secs(1);
        let mut conn = ready_conn(H2Config {
            request_timeout: Some(timeout),
            ..H2Config::default()
        });
        let mut wire = Vec::new();
        let mut out = Vec::new();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS,
            1,
            &get_headers(&[]),
            &mut wire,
        );
        conn.feed(&wire, &mut out);
        let started = conn.active_streams.get(&1).unwrap().started;
        assert!(!conn.expire_requests(started + timeout, &mut out));
        wire.clear();
        out.clear();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &[],
            &mut wire,
        );
        let result = conn.feed(&wire, &mut out);
        assert!(result.events.is_empty());
        assert!(!result.close_after_write);
        assert!(out.is_empty());
    }

    #[test]
    fn rfc8441_extended_connect_websocket_and_streaming_body_work() {
        let mut conn = ready_conn(H2Config {
            enable_connect_protocol: true,
            stream_request_bodies: true,
            ..H2Config::default()
        });
        let mut wire = Vec::new();
        let mut out = Vec::new();
        // :method CONNECT (encoded literal without indexing), :protocol websocket, :scheme https, :authority a, :path /ws
        let mut hblock = Vec::new();
        let fields: &[(&str, &str)] = &[
            (":method", "CONNECT"),
            (":protocol", "websocket"),
            (":scheme", "https"),
            (":authority", "example.test"),
            (":path", "/ws"),
            ("sec-websocket-version", "13"),
        ];
        for (k, v) in fields {
            hblock.push(0x00);
            hblock.push(k.len() as u8);
            hblock.extend_from_slice(k.as_bytes());
            hblock.push(v.len() as u8);
            hblock.extend_from_slice(v.as_bytes());
        }
        write_frame(FRAME_HEADERS, FLAG_END_HEADERS, 1, &hblock, &mut wire);
        write_frame(FRAME_DATA, 0, 1, b"frame-bytes", &mut wire);
        let result = conn.feed(&wire, &mut out);
        assert!(matches!(
            result.events.as_slice(),
            [
                H2Event::Request(req),
                H2Event::StreamData { stream_id: 1, data, end_stream: false }
            ] if req.is_ws_upgrade && req.path == "/ws" && data == b"frame-bytes"
        ));
        let mut resp = Vec::new();
        assert!(conn.write_ws_connect_response(1, &[], &mut resp));
        assert!(!frames(&resp).is_empty());
    }

    #[test]
    fn rfc9218_priority_header_parses_urgency_and_incremental() {
        assert_eq!(parse_priority_header(""), StreamPriority::default());
        assert_eq!(
            parse_priority_header("u=0"),
            StreamPriority {
                urgency: 0,
                incremental: false
            }
        );
        assert_eq!(
            parse_priority_header("u=6, i"),
            StreamPriority {
                urgency: 6,
                incremental: true
            }
        );
        assert_eq!(
            parse_priority_header("u=1;foo=bar, i=?1, unknown=9"),
            StreamPriority {
                urgency: 1,
                incremental: true
            }
        );
        assert_eq!(
            parse_priority_header("i, i=?0, u=8, u=-1"),
            StreamPriority {
                urgency: 3,
                incremental: false
            }
        );
        for quoted in [r#"u=7, x="a, u=0, i, b""#, r#"u=7, x="a\", u=0, i""#] {
            assert_eq!(
                parse_priority_header(quoted),
                StreamPriority {
                    urgency: 7,
                    incremental: false
                }
            );
        }
        for zero in ["u=00", "u=-0"] {
            assert_eq!(parse_priority_header(zero).urgency, 0);
        }
        for unusable in ["u=+1", "u=-+0", "u=0, u=8", "u=0, u", "u=0, u=?0"] {
            assert_eq!(parse_priority_header(unusable).urgency, 3, "{unusable}");
        }
        assert_eq!(parse_priority_header("u=0, u=1").urgency, 1);
        assert!(!parse_priority_header("i, i=1").incremental);
    }

    #[test]
    fn rfc9218_incremental_rotation_skips_a_stream_without_window() {
        let mut conn = ready_conn(H2Config::default());
        conn.conn_send_window = 0;
        let mut wire = Vec::new();
        for id in [1, 3] {
            headers_frame(&mut wire, id, WHOLE, &get_block("/", &[("priority", b"i")]));
        }
        conn.feed(&wire, &mut Vec::new());

        let body = vec![b'x'; DEFAULT_MAX_FRAME_SIZE * 2];
        for id in [1, 3] {
            conn.write_response(id, 200, &[], Some(&body), &mut Vec::new());
        }
        conn.feed(&initial_window(0), &mut Vec::new());
        assert!(conn.queued_streams.is_empty());
        conn.feed(
            &window_update(3, (DEFAULT_MAX_FRAME_SIZE * 2) as u32),
            &mut Vec::new(),
        );

        let mut flushed = Vec::new();
        conn.feed(
            &window_update(0, (DEFAULT_MAX_FRAME_SIZE * 4) as u32),
            &mut flushed,
        );
        assert_eq!(data_bytes(&flushed, 1).0, 0);
        assert_eq!(data_bytes(&flushed, 3), (DEFAULT_MAX_FRAME_SIZE * 2, true));

        let mut resumed = Vec::new();
        conn.feed(&initial_window(INITIAL_WINDOW_SIZE), &mut resumed);
        assert_eq!(data_bytes(&resumed, 1), (DEFAULT_MAX_FRAME_SIZE * 2, true));
        assert!(conn.queued_streams.is_empty());
    }

    #[test]
    fn rfc9218_repeated_priority_lines_combine() {
        let mut conn = ready_conn(H2Config::default());
        let mut wire = Vec::new();
        let lines: [(&str, &[u8]); 2] = [("priority", b"u=0"), ("priority", b"i")];
        headers_frame(&mut wire, 1, WHOLE, &get_block("/", &lines));
        conn.feed(&wire, &mut Vec::new());
        assert_eq!(
            conn.stream_priorities.get(&1),
            Some(&StreamPriority {
                urgency: 0,
                incremental: true
            })
        );
    }

    #[test]
    fn rfc9218_higher_urgency_stream_flushes_before_lower_urgency() {
        let mut conn = ready_conn(H2Config::default());
        // Exhaust connection window first so queued streams compete when credit arrives.
        conn.conn_send_window = 0;
        let mut wire = Vec::new();
        headers_frame(
            &mut wire,
            1,
            WHOLE,
            &get_block("/low", &[("priority", b"u=7")]),
        );
        headers_frame(
            &mut wire,
            3,
            WHOLE,
            &get_block("/high", &[("priority", b"u=0")]),
        );
        conn.feed(&wire, &mut Vec::new());

        let body = vec![b'a'; 20_000];
        let mut out = Vec::new();
        conn.write_response(1, 200, &[], Some(&body), &mut out);
        conn.write_response(3, 200, &[], Some(&body), &mut out);
        assert_eq!(data_bytes(&out, 1).0, 0);
        assert_eq!(data_bytes(&out, 3).0, 0);

        // Grant enough connection window for only one response: urgency 0 (stream 3) wins.
        let mut flushed = Vec::new();
        conn.feed(&window_update(0, 20_000), &mut flushed);
        assert_eq!(data_bytes(&flushed, 3), (20_000, true));
        assert_eq!(data_bytes(&flushed, 1), (0, false));

        // Next grant delivers the lower-urgency stream 1.
        let mut rest = Vec::new();
        conn.feed(&window_update(0, 20_000), &mut rest);
        assert_eq!(data_bytes(&rest, 1), (20_000, true));
    }

    #[test]
    fn rfc9218_incremental_streams_at_same_urgency_interleave_frames() {
        let mut conn = ready_conn(H2Config::default());
        conn.conn_send_window = 0;
        let mut wire = Vec::new();
        headers_frame(
            &mut wire,
            1,
            WHOLE,
            &get_block("/a", &[("priority", b"u=3, i")]),
        );
        headers_frame(
            &mut wire,
            3,
            WHOLE,
            &get_block("/b", &[("priority", b"u=3, i")]),
        );
        conn.feed(&wire, &mut Vec::new());

        // 2 full frames (32 KiB) per stream.
        let body = vec![b'x'; DEFAULT_MAX_FRAME_SIZE * 2];
        let mut out = Vec::new();
        conn.write_response(1, 200, &[], Some(&body), &mut out);
        conn.write_response(3, 200, &[], Some(&body), &mut out);

        // Grant enough window for 4 frames; frames should alternate 1, 3, 1, 3.
        let mut flushed = Vec::new();
        conn.feed(
            &window_update(0, (DEFAULT_MAX_FRAME_SIZE * 4) as u32),
            &mut flushed,
        );
        let order: Vec<u32> = frames(&flushed)
            .into_iter()
            .filter(|(ty, _, _, _)| *ty == FRAME_DATA)
            .map(|(_, _, sid, _)| sid)
            .collect();
        assert_eq!(order, vec![1, 3, 1, 3]);
    }

    #[test]
    fn rfc9218_incremental_rotation_resumes_after_connection_credit_runs_out() {
        let mut conn = ready_conn(H2Config::default());
        conn.conn_send_window = 0;
        let mut wire = Vec::new();
        for id in [1, 3] {
            headers_frame(&mut wire, id, WHOLE, &get_block("/", &[("priority", b"i")]));
        }
        conn.feed(&wire, &mut Vec::new());

        let body = vec![b'x'; DEFAULT_MAX_FRAME_SIZE * 2];
        for id in [1, 3] {
            conn.write_response(id, 200, &[], Some(&body), &mut Vec::new());
        }

        for id in [1, 3, 1, 3] {
            let mut flushed = Vec::new();
            conn.feed(
                &window_update(0, DEFAULT_MAX_FRAME_SIZE as u32),
                &mut flushed,
            );
            let data = frames(&flushed);
            assert_eq!(data.len(), 1);
            assert_eq!(data[0].0, FRAME_DATA);
            assert_eq!(data[0].2, id);
        }
    }

    fn priority_update_frame(stream: u32, prioritized: u32, value: &str) -> Vec<u8> {
        let mut payload = prioritized.to_be_bytes().to_vec();
        payload.extend_from_slice(value.as_bytes());
        frame(FRAME_PRIORITY_UPDATE, 0, stream, &payload)
    }

    fn data_order(wire: &[u8]) -> Vec<u32> {
        frames(wire)
            .into_iter()
            .filter(|(ty, _, _, _)| *ty == FRAME_DATA)
            .map(|(_, _, sid, _)| sid)
            .collect()
    }

    /// Streams 1.. queued behind a closed connection window, two frames each.
    fn queued(priorities: &[&str], before: &[u8]) -> H2Conn {
        let mut conn = ready_conn(H2Config::default());
        conn.conn_send_window = 0;
        let mut wire = before.to_vec();
        let ids: Vec<u32> = (0..priorities.len() as u32).map(|n| n * 2 + 1).collect();
        for (&id, priority) in ids.iter().zip(priorities) {
            let block = get_block("/", &[("priority", priority.as_bytes())]);
            headers_frame(&mut wire, id, WHOLE, &block);
        }
        conn.feed(&wire, &mut Vec::new());
        for &id in &ids {
            let body = vec![b'x'; DEFAULT_MAX_FRAME_SIZE * 2];
            conn.write_response(id, 200, &[], Some(&body), &mut Vec::new());
        }
        conn
    }

    fn grant_frames(conn: &mut H2Conn, count: usize) -> Vec<u32> {
        let mut out = Vec::new();
        let credit = (DEFAULT_MAX_FRAME_SIZE * count) as u32;
        conn.feed(&window_update(0, credit), &mut out);
        data_order(&out)
    }

    #[test]
    fn rfc9218_priority_update_reorders_a_queued_response() {
        let mut conn = queued(&["u=3", "u=3"], &[]);
        conn.feed(&priority_update_frame(0, 3, "u=0"), &mut Vec::new());
        assert_eq!(grant_frames(&mut conn, 4), vec![3, 3, 1, 1]);
        conn.feed(&priority_update_frame(0, 3, "u=0"), &mut Vec::new());
        assert!(conn.stream_priorities.is_empty());
    }

    #[test]
    fn rfc9218_priority_update_before_headers_outranks_the_header() {
        let early = priority_update_frame(0, 3, "u=3");
        let mut conn = queued(&["u=2", "u=0"], &early);
        assert!(conn.idle_priorities.is_empty());
        assert_eq!(grant_frames(&mut conn, 4), vec![1, 1, 3, 3]);
    }

    #[test]
    fn rfc9218_mixed_kinds_at_one_urgency_take_turns() {
        let mut conn = queued(&["u=3", "i"], &[]);
        assert_eq!(grant_frames(&mut conn, 4), vec![1, 3, 1, 3]);
        let mut conn = queued(&["u=3", "i"], &[]);
        for id in [1, 3, 1, 3] {
            assert_eq!(grant_frames(&mut conn, 1), vec![id]);
        }
    }

    #[test]
    fn rfc9218_priority_update_violations_close_the_connection() {
        for (bad, code) in [
            (priority_update_frame(1, 1, "u=0"), ERR_PROTOCOL_ERROR),
            (priority_update_frame(0, 0, "u=0"), ERR_PROTOCOL_ERROR),
            (priority_update_frame(0, 2, "u=0"), ERR_PROTOCOL_ERROR),
            (
                frame(FRAME_PRIORITY_UPDATE, 0, 0, &[0, 0, 1]),
                ERR_FRAME_SIZE_ERROR,
            ),
        ] {
            assert_eq!(goaway_for(&bad), Some(code));
        }
        let limit = H2Config::default().max_concurrent_streams;
        let mut flood: Vec<u8> = (0..limit)
            .flat_map(|n| priority_update_frame(0, n * 2 + 1, "u=0"))
            .collect();
        flood.extend(priority_update_frame(0, 1, "u=1"));
        assert_eq!(goaway_for(&flood), None);
        flood.extend(priority_update_frame(0, limit * 2 + 1, "u=0"));
        assert_eq!(goaway_for(&flood), Some(ERR_PROTOCOL_ERROR));
    }

    #[test]
    fn rfc9218_settings_disable_rfc7540_priorities() {
        let mut conn = H2Conn::new(H2Config::default());
        let mut out = Vec::new();
        conn.ensure_server_preface(&mut out);
        let settings = &frames(&out)[0].3;
        assert!(settings.chunks(6).any(|s| s == [0, 9, 0, 0, 0, 1]));
        let bad = frame(FRAME_SETTINGS, 0, 0, &[0, 9, 0, 0, 0, 2]);
        assert_eq!(goaway_for(&bad), Some(ERR_PROTOCOL_ERROR));
    }
}
