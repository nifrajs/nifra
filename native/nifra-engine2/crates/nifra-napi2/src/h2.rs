//! HTTP/2 connection & stream bridge for `nifra-napi2`.
//! Zero allocations on HTTP/1.1 connections (`ConnH1State::h2` stays `None`).

use std::borrow::Cow;
use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::abi;
use nifra_http2::date;
use nifra_http2::h1::{ParseLimits, ParsedRequest};
use nifra_http2::h2::{DataOutcome, H2Config, H2Conn, H2Event, H2Request, U32Map, U32Set};
use nifra_io2::{ConnAction, UvServer, WriteResult};

use crate::batch::{invoke_on_batch_unlocked, pack_h1_into_batch, SharedState};
use crate::dispatch_events::{abort_conn_siblings, invalidate_batch_req};
use crate::slab::{ConnMetaTable, HeadStorage, PendingCold, PendingReq};

/// Bounded early input for a pending HTTP/2 CONNECT stream not yet accepted by JS.
#[derive(Default)]
pub(crate) struct PendingConnectBuffer {
    pub chunks: Vec<Vec<u8>>,
    pub eof: bool,
}

const MAX_PENDING_CONNECT_EVENTS: usize = 64;
const MAX_EVENTS_SCRATCH_CAP: usize = 256;

/// Boxed per-connection HTTP/2 state allocated strictly on demand.
pub(crate) struct H2State {
    pub conn: H2Conn,
    pub active_streams: U32Map<u32>,
    pub tunnel_streams: U32Map<u32>,
    /// Active RFC 8441 HTTP/2 WebSocket streams keyed by H2 `stream_id` -> `(ws_id, WsConn)`.
    pub ws_streams: U32Map<(u32, Box<nifra_ws2::WsConn>)>,
    /// Bounded early events for CONNECT streams received before JS calls `tunnelAccept` or `wsUpgrade`.
    pub pending_connect_events: U32Map<PendingConnectBuffer>,
    /// Streams currently paused on HTTP/2 flow-control capacity (skip on socket drain).
    pub flow_blocked: U32Set,
    /// CONNECT tunnels whose local half already ended; the peer's END_STREAM then closes them.
    pub tunnel_local_done: U32Set,
    /// Start timestamp (`monotonic_ms`) for incomplete inbound HTTP/2 streams.
    pub receiving_since: U32Map<u64>,
    /// When the open header block began; it sits in the connection, not in the transport buffer.
    pub header_block_since: Option<u64>,
    /// Reusable per-connection event buffer for `on_h2_data`.
    pub events_scratch: Vec<H2Event>,
    /// Connection reply bytes (e.g. server SETTINGS preface) held across a mid-read batch flush.
    pub pending_reply: Vec<u8>,
}

impl H2State {
    pub fn new(limits: ParseLimits, config: H2Config) -> Self {
        Self {
            conn: H2Conn::with_config(limits, config),
            active_streams: U32Map::default(),
            tunnel_streams: U32Map::default(),
            ws_streams: U32Map::default(),
            pending_connect_events: U32Map::default(),
            flow_blocked: U32Set::default(),
            tunnel_local_done: U32Set::default(),
            receiving_since: U32Map::default(),
            header_block_since: None,
            events_scratch: Vec::with_capacity(8),
            pending_reply: Vec::new(),
        }
    }

    /// The only way bytes leave an HTTP/2 connection: reply bytes staged from the current read
    /// (server SETTINGS and acknowledgements) go first, so nothing a callback writes can overtake
    /// them. Callers that already prefixed the staged bytes into `frame` pay nothing extra.
    pub(crate) fn emit(&mut self, server: &UvServer, conn_id: u32, frame: &[u8]) -> WriteResult {
        if !self.pending_reply.is_empty() {
            let staged = server.write_to_conn(conn_id, &self.pending_reply, false);
            self.pending_reply.clear();
            if staged == WriteResult::Closed {
                return staged;
            }
        }
        server.write_to_conn(conn_id, frame, false)
    }
}

impl H2State {
    /// Put an automatic WebSocket reply (Pong, Close answer) on its stream. Nothing follows our own
    /// Close, which carried END_STREAM, so the reply is dropped then. `true` means the send buffer
    /// overflowed and the stream was reset: the caller must retire the socket.
    pub(crate) fn encode_ws_reply(
        &mut self,
        stream_id: u32,
        was_open: bool,
        reply: &[u8],
        fin: bool,
        out: &mut Vec<u8>,
    ) -> bool {
        if !was_open {
            return false;
        }
        if reply.is_empty() && !fin {
            return false;
        }
        match self.conn.encode_data(stream_id, reply, fin, out) {
            DataOutcome::Overflow => true,
            DataOutcome::Backpressured => {
                self.flow_blocked.insert(stream_id);
                false
            }
            _ => false,
        }
    }
}

/// `H2State::emit` for call sites that hold the connection table rather than the state.
pub(crate) fn emit_on_conn(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    frame: &[u8],
) -> WriteResult {
    match st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
        Some(h2) => h2.emit(server, conn_id, frame),
        None => server.write_to_conn(conn_id, frame, false),
    }
}

/// The clock the connection's receive deadlines run on: the sweep's value once there is one,
/// otherwise the loop's, which is the same clock.
fn h2_now_ms(h2: &H2State) -> u64 {
    let cached = h2.conn.cached_now_ms();
    if cached != 0 {
        return cached;
    }
    #[cfg(unix)]
    {
        nifra_io2::loop_now_ms()
    }
    #[cfg(not(unix))]
    {
        h2.conn.now_ms()
    }
}

/// Inbound data dispatcher for HTTP/2 connections.
pub(crate) fn on_h2_data(
    shared: &Rc<RefCell<SharedState>>,
    conn_id: u32,
    read_buf: &[u8],
    write_buf: &mut Vec<u8>,
) -> ConnAction {
    let (mut events, consumed, should_close) = {
        let mut st = shared.borrow_mut();
        let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
            return ConnAction::CloseNow;
        };
        let mut events = std::mem::take(&mut h2.events_scratch);
        events.clear();
        h2.conn.set_dispatched_open(h2.active_streams.len());
        let (consumed, should_close) = h2.conn.feed(read_buf, &mut events, write_buf);
        if h2.conn.receiving_len() == 0 {
            if !h2.receiving_since.is_empty() {
                h2.receiving_since.clear();
            }
        } else {
            let now_ms = h2_now_ms(h2);
            // Streams that finished in an earlier read must not pile up when the timeout sweep is off.
            h2.receiving_since
                .retain(|&sid, _| h2.conn.is_receiving_stream(sid));
            for sid in h2.conn.receiving_stream_ids_iter() {
                h2.receiving_since.entry(sid).or_insert(now_ms);
            }
        }
        if h2.conn.pending_header_block().is_some() {
            if h2.header_block_since.is_none() {
                h2.header_block_since = Some(h2_now_ms(h2));
            }
        } else {
            h2.header_block_since = None;
        }
        (events, consumed, should_close)
    };

    let mut aborted = Vec::new();
    let mut tunnel_closed = Vec::new();
    let mut tunnel_eofs = Vec::new();
    let mut ws_closed = Vec::new();
    if events.iter().any(|e| matches!(e, H2Event::Reset(_))) {
        let mut reset_ids = U32Set::default();
        for ev in &events {
            if let H2Event::Reset(sid) = *ev {
                reset_ids.insert(sid);
            }
        }
        events.retain(|ev| match ev {
            H2Event::Request(req) | H2Event::HeadStream(req) => !reset_ids.contains(&req.stream_id),
            H2Event::BodyChunk { stream_id, .. } | H2Event::BodyTrailers { stream_id, .. } => {
                !reset_ids.contains(stream_id)
            }
            _ => true,
        });
    }
    for ev in events.drain(..) {
        match ev {
            H2Event::Reset(stream_id) => {
                let mut st = shared.borrow_mut();
                let (req_id, tun_id, ws_id) = st
                    .conns
                    .get_mut(conn_id)
                    .and_then(|c| c.h2.as_mut())
                    .map_or((None, None, None), |h2| {
                        h2.flow_blocked.remove(&stream_id);
                        h2.tunnel_local_done.remove(&stream_id);
                        h2.pending_connect_events.remove(&stream_id);
                        (
                            h2.active_streams.remove(&stream_id),
                            h2.tunnel_streams.remove(&stream_id),
                            h2.ws_streams.remove(&stream_id).map(|(wid, _)| wid),
                        )
                    });
                if let Some(id) = req_id {
                    invalidate_batch_req(&mut st, id);
                    if st.remove_pending(id).is_some() {
                        aborted.push(id);
                    }
                }
                if let Some(tid) = tun_id {
                    st.h2_tunnels.remove(&tid);
                    tunnel_closed.push(tid);
                }
                if let Some(wid) = ws_id {
                    st.h2_ws.remove(&wid);
                    st.ws_pubsub.unsubscribe_all(wid);
                    ws_closed.push(wid);
                }
            }
            H2Event::ConnectData(stream_id, data) => {
                let ws_dispatch = {
                    let mut st = shared.borrow_mut();
                    let mut reply = Vec::new();
                    let mut ws_events = Vec::new();
                    let out = st
                        .conns
                        .get_mut(conn_id)
                        .and_then(|c| c.h2.as_mut())
                        .and_then(|h2| {
                            let (wid, ws) = h2.ws_streams.get_mut(&stream_id)?;
                            let ws_id = *wid;
                            let was_open = !ws.close_sent();
                            let (_c, should_close) =
                                ws.feed_buffered(&data, &mut ws_events, &mut reply);
                            let overflowed = h2.encode_ws_reply(
                                stream_id,
                                was_open,
                                &reply,
                                should_close,
                                write_buf,
                            );
                            if should_close {
                                h2.ws_streams.remove(&stream_id);
                                h2.flow_blocked.remove(&stream_id);
                            }
                            Some((ws_id, was_open, should_close, overflowed))
                        });
                    if let Some((ws_id, _, true, _)) = out {
                        st.h2_ws.remove(&ws_id);
                        st.ws_pubsub.unsubscribe_all(ws_id);
                    }
                    if let Some((ws_id, _, _, true)) = out {
                        crate::ws::retire_overflowed_h2_ws(
                            &mut st, ws_id, conn_id, stream_id, &ws_events,
                        );
                    }
                    out.map(|(ws_id, was_open, should_close, _)| {
                        (ws_id, was_open, should_close, ws_events)
                    })
                };
                if let Some((ws_id, was_open, should_close, ws_events)) = ws_dispatch {
                    // A message handler can write synchronously: bytes already queued stay first.
                    stash_h2_reply(shared, conn_id, write_buf);
                    crate::ws::dispatch_ws_events(shared, ws_id, was_open, should_close, ws_events);
                    restore_h2_reply(shared, conn_id, write_buf);
                    continue;
                }
                let (env, data_ref, tid, live_data) = {
                    let mut st = shared.borrow_mut();
                    let mut live = None;
                    let mut overflow_req = None;
                    let tid = st
                        .conns
                        .get_mut(conn_id)
                        .and_then(|c| c.h2.as_mut())
                        .and_then(|h2| {
                            if let Some(&tid) = h2.tunnel_streams.get(&stream_id) {
                                live = Some(data);
                                Some(tid)
                            } else if h2.active_streams.contains_key(&stream_id) {
                                let buf = h2.pending_connect_events.entry(stream_id).or_default();
                                if buf.chunks.len() < MAX_PENDING_CONNECT_EVENTS {
                                    buf.chunks.push(data);
                                } else {
                                    h2.pending_connect_events.remove(&stream_id);
                                    h2.flow_blocked.remove(&stream_id);
                                    overflow_req = h2.active_streams.remove(&stream_id);
                                    h2.conn.encode_rst(stream_id, write_buf);
                                }
                                None
                            } else {
                                h2.pending_connect_events.remove(&stream_id);
                                None
                            }
                        });
                    if let Some(id) = overflow_req {
                        invalidate_batch_req(&mut st, id);
                        if st.remove_pending(id).is_some() {
                            aborted.push(id);
                        }
                    }
                    (st.raw_env, st.on_tunnel_data_ref, tid, live)
                };
                if let (Some(tid), Some(data)) = (tid, live_data) {
                    if !data_ref.is_null() && !data.is_empty() {
                        // The callback may write tunnel bytes directly; bytes already queued in
                        // `write_buf` must reach the wire first.
                        stash_h2_reply(shared, conn_id, write_buf);
                        // SAFETY: Event-loop thread with `shared` unborrowed.
                        unsafe { crate::callbacks::call_js_tunnel_data(env, data_ref, tid, &data) };
                        restore_h2_reply(shared, conn_id, write_buf);
                    }
                }
            }
            H2Event::ConnectClose(stream_id) => {
                let mut st = shared.borrow_mut();
                let (tid, closed_ws_id, finished_tid) = st
                    .conns
                    .get_mut(conn_id)
                    .and_then(|c| c.h2.as_mut())
                    .map_or((None, None, None), |h2| {
                        if let Some((wid, ws)) = h2.ws_streams.remove(&stream_id) {
                            h2.flow_blocked.remove(&stream_id);
                            h2.pending_connect_events.remove(&stream_id);
                            if !ws.close_sent() {
                                h2.conn.encode_data(stream_id, &[], true, write_buf);
                            }
                            (None, Some(wid), None)
                        } else if let Some(&tid) = h2.tunnel_streams.get(&stream_id) {
                            if h2.tunnel_local_done.remove(&stream_id) {
                                // Both halves are finished: release the tunnel even if the
                                // handler never reads.
                                h2.tunnel_streams.remove(&stream_id);
                                (None, None, Some(tid))
                            } else {
                                (Some(tid), None, None)
                            }
                        } else if h2.active_streams.contains_key(&stream_id) {
                            h2.pending_connect_events.entry(stream_id).or_default().eof = true;
                            (None, None, None)
                        } else {
                            h2.pending_connect_events.remove(&stream_id);
                            (None, None, None)
                        }
                    });
                if let Some(tid) = tid {
                    tunnel_eofs.push(tid);
                }
                if let Some(tid) = finished_tid {
                    st.h2_tunnels.remove(&tid);
                    tunnel_closed.push(tid);
                }
                if let Some(wid) = closed_ws_id {
                    st.h2_ws.remove(&wid);
                    st.ws_pubsub.unsubscribe_all(wid);
                    ws_closed.push(wid);
                }
            }
            H2Event::Request(req) => {
                enqueue_h2_request(shared, conn_id, req, abi::FLAG_IS_H2, write_buf);
            }
            H2Event::HeadStream(req) => {
                enqueue_h2_request(
                    shared,
                    conn_id,
                    req,
                    abi::FLAG_IS_H2 | abi::FLAG_STREAM_BODY,
                    write_buf,
                );
            }
            H2Event::BodyTrailers {
                stream_id,
                trailers,
            } => {
                let mut st = shared.borrow_mut();
                let req_id = st
                    .conns
                    .get(conn_id)
                    .and_then(|c| c.h2.as_ref())
                    .and_then(|h2| h2.active_streams.get(&stream_id).copied());
                if let Some(rid) = req_id {
                    if let Some(pending) = st.pending.get_mut(rid) {
                        pending
                            .cold
                            .get_or_insert_with(Default::default)
                            .req_trailers = Some(trailers);
                    }
                }
            }
            H2Event::BodyChunk {
                stream_id,
                data,
                end_stream,
            } => {
                let need_flush = shared.borrow().batch_count > 0;
                if need_flush {
                    flush_batch_preserving_h2_reply(shared, conn_id, write_buf);
                }
                let (env, body_ref, req_id) = {
                    let st = shared.borrow();
                    let req_id = st
                        .conns
                        .get(conn_id)
                        .and_then(|c| c.h2.as_ref())
                        .and_then(|h2| h2.active_streams.get(&stream_id).copied());
                    (st.raw_env, st.on_req_body_ref, req_id)
                };
                if let Some(rid) = req_id {
                    if !body_ref.is_null() {
                        with_h2_reply_staged(shared, conn_id, write_buf, || {
                            // SAFETY: Event-loop thread with `shared` unborrowed.
                            unsafe {
                                crate::callbacks::call_js_req_body(
                                    env, body_ref, rid, &data, end_stream,
                                );
                            }
                        });
                    }
                }
            }
        }
    }

    for req_id in aborted {
        let (env, aborted_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_aborted_ref)
        };
        if aborted_ref.is_null() {
            break;
        }
        with_h2_reply_staged(shared, conn_id, write_buf, || {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_u32(env, aborted_ref, req_id) };
        });
    }
    for tid in tunnel_eofs {
        let (env, eof_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_tunnel_eof_ref)
        };
        if eof_ref.is_null() {
            break;
        }
        with_h2_reply_staged(shared, conn_id, write_buf, || {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_u32(env, eof_ref, tid) };
        });
    }
    for tid in tunnel_closed {
        let (env, close_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_tunnel_close_ref)
        };
        if close_ref.is_null() {
            break;
        }
        with_h2_reply_staged(shared, conn_id, write_buf, || {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_u32(env, close_ref, tid) };
        });
    }
    for wid in ws_closed {
        let (env, close_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_ws_close_ref)
        };
        if close_ref.is_null() {
            break;
        }
        with_h2_reply_staged(shared, conn_id, write_buf, || {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_ws_close(env, close_ref, wid, 1006, "") };
        });
    }

    // Return scratch buffer and defer drain notifications until turn end (after reply bytes flush).
    {
        let mut st = shared.borrow_mut();
        let SharedState {
            ref mut conns,
            ref mut pending_writable,
            ref mut pending_tunnel_drain,
            ref mut pending_ws_drain,
            ..
        } = *st;
        if let Some(h2) = conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
            if events.capacity() <= MAX_EVENTS_SCRATCH_CAP {
                h2.events_scratch = events;
            }
            if h2.conn.has_drained_or_completed() {
                for sid in h2.conn.take_drained() {
                    // A write in this read can re-block a stream whose drain record is still queued;
                    // its next drain pushes a fresh record.
                    if h2.conn.has_queued_data(sid) {
                        continue;
                    }
                    h2.flow_blocked.remove(&sid);
                    if let Some(&rid) = h2.active_streams.get(&sid) {
                        pending_writable.push(rid);
                    } else if let Some(&tid) = h2.tunnel_streams.get(&sid) {
                        pending_tunnel_drain.push(tid);
                    } else if let Some(&(wid, _)) = h2.ws_streams.get(&sid) {
                        pending_ws_drain.push(wid);
                    }
                }
            }
        }
    }

    if should_close {
        ConnAction::CloseAfterWrite { consumed }
    } else {
        ConnAction::Continue { consumed }
    }
}

fn enqueue_h2_request(
    shared: &Rc<RefCell<SharedState>>,
    conn_id: u32,
    req: H2Request,
    flags: u32,
    write_buf: &mut Vec<u8>,
) {
    let mut st = shared.borrow_mut();
    let inline_body = req.body.len() <= abi::INLINE_BODY_MAX;
    let inline_host = req
        .host
        .as_deref()
        .filter(|h| req.host_valid || h.is_ascii());
    let raw_ct = nifra_http2::h1::find_header_value(&req.raw_head, "content-type");
    let needed = req.path.len()
        + req.query.len()
        + raw_ct.map_or(0, <[u8]>::len)
        + inline_host.map_or(0, str::len)
        + if inline_body { req.body.len() } else { 0 };
    if !st.has_batch_room(needed) {
        drop(st);
        flush_batch_preserving_h2_reply(shared, conn_id, write_buf);
        st = shared.borrow_mut();
    }
    // An earlier event of this read can have removed the connection (a failed synchronous write
    // aborts its siblings): a request for a vanished connection must not allocate a pending row.
    if !st.conns.get(conn_id).is_some_and(|c| c.h2.is_some()) {
        return;
    }

    let is_json_ct = raw_ct
        .is_some_and(|ct| ct.len() >= 16 && ct[..16].eq_ignore_ascii_case(b"application/json"));
    let is_ws_upgrade = req.method == "CONNECT"
        && req
            .protocol
            .as_deref()
            .is_some_and(|p| p.eq_ignore_ascii_case("websocket"))
        && nifra_http2::h1::find_header_value(&req.raw_head, "sec-websocket-version")
            .is_some_and(|v| v == b"13");
    let parsed = ParsedRequest {
        method: &req.method,
        method_idx: req.method_idx,
        path: &req.path,
        query: &req.query,
        host: req.host.as_deref(),
        host_valid: req.host_valid,
        content_type: raw_ct,
        is_json_ct,
        is_ws_upgrade,
        is_chunked: false,
        keep_alive: true,
        http10: false,
        over_max_body: req.over_max_body,
        head_len: req.raw_head.len(),
        total_bytes: req.raw_head.len() + req.body.len(),
        body: Cow::Borrowed(&req.body),
    };

    let stream_id = req.stream_id;
    let Some(req_id) = st.insert_pending(PendingReq {
        conn_id,
        keep_alive: true,
        raw_head: HeadStorage::Owned(Vec::new()),
        cold: None,
    }) else {
        if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
            h2.conn.encode_refused(stream_id, write_buf);
        }
        return;
    };

    if pack_h1_into_batch(&mut st, req_id, &parsed, inline_host, flags) {
        // `parsed` and `inline_host` are no longer live; move owned buffers out of `req` directly.
        let saved_body = (!inline_body && !req.body.is_empty()).then_some(req.body);
        let custom_method = (req.method_idx >= 7).then(|| req.method.into_boxed_str());
        let req_trailers = (!req.trailers.is_empty()).then_some(req.trailers);
        if let Some(pending) = st.pending.get_mut(req_id) {
            pending.raw_head = HeadStorage::Owned(req.raw_head);
            pending.cold = Some(Box::new(PendingCold {
                custom_method,
                body: saved_body,
                h2_stream_id: Some(stream_id),
                req_trailers,
                ..Default::default()
            }));
        }
        st.batch_req_ids.push(req_id);
        if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
            h2.active_streams.insert(stream_id, req_id);
        }
    } else {
        st.remove_pending(req_id);
        if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
            h2.conn.encode_refused(stream_id, write_buf);
        }
    }
}

/// Outcome of writing a single HTTP/2 response block without holding all of `SharedState`.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum H2BlockWrite {
    Written,
    Reset,
    Closed,
    Missing,
}

/// Encode and write a complete HTTP/2 response from an HTTP/1.1 header block (`name: val\r\n`)
/// with zero per-header heap allocations.
#[allow(clippy::too_many_arguments)]
pub(crate) fn finish_h2_block_on_conns(
    server: &UvServer,
    conns: &mut ConnMetaTable,
    conn_id: u32,
    stream_id: u32,
    status: u16,
    block: &[u8],
    body: &[u8],
    trailers: &[(String, String)],
    date_text: &[u8; date::IMF_LEN],
    frame: &mut Vec<u8>,
) -> H2BlockWrite {
    let Some(h2) = release_h2_stream_on_conns(conns, conn_id, stream_id) else {
        return H2BlockWrite::Missing;
    };
    frame.clear();
    if !h2.pending_reply.is_empty() {
        frame.extend_from_slice(&h2.pending_reply);
        h2.pending_reply.clear();
    }
    let ok = if trailers.is_empty() {
        h2.conn.encode_response_block_with_trailers(
            stream_id,
            status,
            block,
            date_text,
            body,
            &[],
            frame,
        )
    } else {
        let trailer_pairs: Vec<(&str, &str)> = trailers
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        h2.conn.encode_response_block_with_trailers(
            stream_id,
            status,
            block,
            date_text,
            body,
            &trailer_pairs,
            frame,
        )
    };
    if h2.emit(server, conn_id, frame) == WriteResult::Closed {
        H2BlockWrite::Closed
    } else if !ok {
        H2BlockWrite::Reset
    } else {
        H2BlockWrite::Written
    }
}

const STACK_HEADER_PAIRS: usize = 16;

fn stash_h2_reply(shared: &Rc<RefCell<SharedState>>, conn_id: u32, write_buf: &mut Vec<u8>) {
    if write_buf.is_empty() {
        return;
    }
    let mut st = shared.borrow_mut();
    if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
        if h2.pending_reply.is_empty() {
            h2.pending_reply = std::mem::take(write_buf);
        } else {
            h2.pending_reply.extend_from_slice(write_buf);
            write_buf.clear();
        }
    }
}

fn restore_h2_reply(shared: &Rc<RefCell<SharedState>>, conn_id: u32, write_buf: &mut Vec<u8>) {
    let mut st = shared.borrow_mut();
    if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
        if !h2.pending_reply.is_empty() {
            let mut restored = std::mem::take(&mut h2.pending_reply);
            restored.extend_from_slice(write_buf);
            *write_buf = restored;
        }
    }
}

/// Run a JS callback with the reply bytes already queued for this connection held back, so
/// output the callback produces cannot overtake them (server SETTINGS must lead the stream).
fn with_h2_reply_staged<R>(
    shared: &Rc<RefCell<SharedState>>,
    conn_id: u32,
    write_buf: &mut Vec<u8>,
    callback: impl FnOnce() -> R,
) -> R {
    if write_buf.is_empty() {
        return callback();
    }
    stash_h2_reply(shared, conn_id, write_buf);
    let out = callback();
    restore_h2_reply(shared, conn_id, write_buf);
    out
}

fn flush_batch_preserving_h2_reply(
    shared: &Rc<RefCell<SharedState>>,
    conn_id: u32,
    write_buf: &mut Vec<u8>,
) {
    stash_h2_reply(shared, conn_id, write_buf);
    invoke_on_batch_unlocked(shared);
    restore_h2_reply(shared, conn_id, write_buf);
}

fn take_pending_reply_into(h2: &mut H2State, frame: &mut Vec<u8>) {
    frame.clear();
    if !h2.pending_reply.is_empty() {
        frame.extend_from_slice(&h2.pending_reply);
        h2.pending_reply.clear();
    }
}

/// Encode and write HTTP/2 streaming `HEADERS` frame.
#[cold]
pub(crate) fn h2_write_head(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    stream_id: u32,
    status: u16,
    flat_headers: &[String],
    content_length: Option<u64>,
) -> bool {
    let mut frame = std::mem::take(&mut st.scratch_frame);
    let write_res = {
        let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
            st.restore_scratch_frame(frame);
            return false;
        };
        let chunks = flat_headers.as_chunks::<2>().0;
        let is_info = (100..=199).contains(&status);
        let date_text;
        let date_str = if is_info {
            ""
        } else {
            (_, date_text) = date::now_cached();
            std::str::from_utf8(&date_text).unwrap_or("")
        };
        let mut cl_buf = itoa::Buffer::new();
        let cl_str = if is_info {
            None
        } else {
            content_length.map(|cl| cl_buf.format(cl))
        };
        let total =
            chunks.len() + usize::from(!date_str.is_empty()) + usize::from(cl_str.is_some());
        take_pending_reply_into(h2, &mut frame);
        if total <= STACK_HEADER_PAIRS {
            let mut stack_pairs = [("", ""); STACK_HEADER_PAIRS];
            let mut n = 0;
            for [k, v] in chunks {
                stack_pairs[n] = (k.as_str(), v.as_str());
                n += 1;
            }
            if !date_str.is_empty() {
                stack_pairs[n] = ("date", date_str);
                n += 1;
            }
            if let Some(cl) = cl_str {
                stack_pairs[n] = ("content-length", cl);
                n += 1;
            }
            h2.conn
                .encode_head(stream_id, status, &stack_pairs[..n], false, &mut frame);
        } else {
            let mut pairs = Vec::with_capacity(total);
            for [k, v] in chunks {
                pairs.push((k.as_str(), v.as_str()));
            }
            if !date_str.is_empty() {
                pairs.push(("date", date_str));
            }
            if let Some(cl) = cl_str {
                pairs.push(("content-length", cl));
            }
            h2.conn
                .encode_head(stream_id, status, &pairs, false, &mut frame);
        }
        h2.emit(server, conn_id, &frame)
    };
    st.restore_scratch_frame(frame);
    if write_res == WriteResult::Closed {
        abort_conn_siblings(st, conn_id);
        return false;
    }
    true
}

/// Encode and write an HTTP/2 `DATA` frame (with optional `END_STREAM` and response trailers).
#[cold]
pub(crate) fn h2_write_data(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    stream_id: u32,
    chunk: &[u8],
    end_stream: bool,
    trailers: &[(String, String)],
) -> bool {
    let mut frame = std::mem::take(&mut st.scratch_frame);
    let (res, outcome, overflowed, removed_req, aborted_req) = {
        let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
            st.restore_scratch_frame(frame);
            return false;
        };
        let removed_req = if end_stream {
            h2.flow_blocked.remove(&stream_id);
            h2.pending_connect_events.remove(&stream_id);
            h2.active_streams.remove(&stream_id)
        } else {
            None
        };
        let has_trailers = end_stream && !trailers.is_empty();
        take_pending_reply_into(h2, &mut frame);
        let outcome = if chunk.is_empty() && has_trailers && !h2.conn.has_queued_data(stream_id) {
            DataOutcome::Sent
        } else {
            h2.conn
                .encode_data(stream_id, chunk, end_stream && !has_trailers, &mut frame)
        };
        if outcome == DataOutcome::Backpressured && !end_stream {
            h2.flow_blocked.insert(stream_id);
        }
        if has_trailers {
            if outcome == DataOutcome::Sent {
                let pairs: Vec<(&str, &str)> = trailers
                    .iter()
                    .map(|(k, v)| (k.as_str(), v.as_str()))
                    .collect();
                h2.conn.encode_trailers(stream_id, &pairs, &mut frame);
            } else if outcome == DataOutcome::Backpressured {
                h2.conn.queue_trailers(stream_id, trailers.to_vec());
            }
        }
        let overflowed = outcome == DataOutcome::Overflow;
        let aborted_req = if overflowed {
            h2.flow_blocked.remove(&stream_id);
            removed_req.or_else(|| h2.active_streams.remove(&stream_id))
        } else {
            None
        };
        let res = h2.emit(server, conn_id, &frame);
        (res, outcome, overflowed, removed_req, aborted_req)
    };
    st.restore_scratch_frame(frame);
    if res == WriteResult::Closed {
        abort_conn_siblings(st, conn_id);
        if let Some(req_id) = removed_req.or(aborted_req) {
            st.remove_pending(req_id);
            st.deferred_aborts.push(req_id);
        }
        return false;
    }
    if overflowed {
        // The stream was reset (backlog limit). Queue abort so the writer is notified.
        if let Some(req_id) = aborted_req {
            st.remove_pending(req_id);
            st.deferred_aborts.push(req_id);
        }
        return false;
    }
    if end_stream {
        true
    } else {
        outcome == DataOutcome::Sent && res != WriteResult::Backpressured
    }
}

/// Write HTTP/2 CONNECT tunnel DATA, returning `0` (closed), `1` (accepted), or `2` (backpressured).
#[cold]
pub(crate) fn h2_write_tunnel_data(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    stream_id: u32,
    chunk: &[u8],
) -> u32 {
    let mut frame = std::mem::take(&mut st.scratch_frame);
    let (res, outcome, overflowed, overflow_tid) = {
        let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
            st.restore_scratch_frame(frame);
            return 0;
        };
        take_pending_reply_into(h2, &mut frame);
        let outcome = h2.conn.encode_data(stream_id, chunk, false, &mut frame);
        if outcome == DataOutcome::Backpressured {
            h2.flow_blocked.insert(stream_id);
        }
        let overflowed = outcome == DataOutcome::Overflow;
        let overflow_tid = if overflowed {
            h2.flow_blocked.remove(&stream_id);
            h2.tunnel_streams.remove(&stream_id)
        } else {
            None
        };
        let res = h2.emit(server, conn_id, &frame);
        (res, outcome, overflowed, overflow_tid)
    };
    st.restore_scratch_frame(frame);
    if res == WriteResult::Closed {
        if let Some(tid) = overflow_tid {
            st.h2_tunnels.remove(&tid);
        }
        abort_conn_siblings(st, conn_id);
        return 0;
    }
    if overflowed {
        if let Some(tid) = overflow_tid {
            st.h2_tunnels.remove(&tid);
        }
        return 0;
    }
    if outcome == DataOutcome::Backpressured || res == WriteResult::Backpressured {
        2
    } else {
        1
    }
}

/// Send `RST_STREAM` for an aborted HTTP/2 stream without closing the whole H2 connection.
#[cold]
pub(crate) fn h2_abort_stream(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    stream_id: u32,
) -> bool {
    let mut frame = std::mem::take(&mut st.scratch_frame);
    let alive = {
        let Some(h2) = release_h2_stream_on_conns(&mut st.conns, conn_id, stream_id) else {
            st.restore_scratch_frame(frame);
            return false;
        };
        take_pending_reply_into(h2, &mut frame);
        h2.conn.encode_rst(stream_id, &mut frame);
        h2.emit(server, conn_id, &frame) != WriteResult::Closed
    };
    st.restore_scratch_frame(frame);
    if !alive {
        abort_conn_siblings(st, conn_id);
    }
    alive
}

/// Pause inbound `WINDOW_UPDATE` replenishment for a streaming HTTP/2 request body.
pub(crate) fn h2_pause_stream_body(st: &mut SharedState, conn_id: u32, stream_id: u32) -> bool {
    let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
        return false;
    };
    h2.conn.pause_stream_body(stream_id)
}

/// Resume inbound `WINDOW_UPDATE` replenishment for a streaming HTTP/2 request body.
pub(crate) fn h2_resume_stream_body(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    stream_id: u32,
) -> bool {
    let mut frame = std::mem::take(&mut st.scratch_frame);
    let (resumed, closed) = {
        let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
            st.restore_scratch_frame(frame);
            return false;
        };
        take_pending_reply_into(h2, &mut frame);
        let resumed = h2.conn.resume_stream_body(stream_id, &mut frame);
        let closed = !frame.is_empty() && h2.emit(server, conn_id, &frame) == WriteResult::Closed;
        (resumed, closed)
    };
    st.restore_scratch_frame(frame);
    if closed {
        abort_conn_siblings(st, conn_id);
        return false;
    }
    resumed
}

fn release_h2_stream_on_conns(
    conns: &mut ConnMetaTable,
    conn_id: u32,
    stream_id: u32,
) -> Option<&mut H2State> {
    let h2 = conns.get_mut(conn_id).and_then(|c| c.h2.as_mut())?;
    h2.active_streams.remove(&stream_id);
    h2.flow_blocked.remove(&stream_id);
    h2.pending_connect_events.remove(&stream_id);
    Some(h2)
}

#[cfg(test)]
mod tests {
    use nifra_http2::h2::hpack::{encode_response_header_block, HpackDecoder};

    #[test]
    fn parse_header_block_preserves_latin1_bytes_and_skips_forbidden() {
        let block = b"x-latin1: caf\xE9\r\nconnection: keep-alive\r\nx-ok: 1\r\n";
        let mut hpack = Vec::new();
        encode_response_header_block(200, block, b"", 0, &mut hpack);
        let mut dec = HpackDecoder::new(4096);
        let decoded = dec.decode(&hpack, 64, 4096).expect("valid hpack");
        assert_eq!(
            decoded,
            vec![
                (":status".to_owned(), "200".to_owned()),
                ("x-latin1".to_owned(), "caf\u{00E9}".to_owned()),
                ("x-ok".to_owned(), "1".to_owned()),
                ("content-length".to_owned(), "0".to_owned()),
            ]
        );
    }

    #[test]
    fn head_response_preserves_content_length_without_duplicate() {
        let block = b"content-length: 0\r\nx-mode: head\r\n";
        let mut hpack = Vec::new();
        encode_response_header_block(200, block, b"", 0, &mut hpack);
        let mut dec = HpackDecoder::new(4096);
        let decoded = dec.decode(&hpack, 64, 4096).expect("valid hpack");
        let cl_values: Vec<&str> = decoded
            .iter()
            .filter(|(k, _)| k == "content-length")
            .map(|(_, v)| v.as_str())
            .collect();
        assert_eq!(cl_values, vec!["0"]);
    }
}
