//! HTTP/2 connection & stream bridge for `nifra-napi2`.
//! Zero allocations on HTTP/1.1 connections (`ConnH1State::h2` stays `None`).

use std::borrow::Cow;
use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::abi;
use nifra_http2::date;
use nifra_http2::h1::{ParseLimits, ParsedRequest};
use nifra_http2::h2::{DataOutcome, H2Conn, H2Event, H2Request, U32Map, U32Set};
use nifra_io2::{ConnAction, UvServer, WriteResult};

use crate::batch::{invoke_on_batch_unlocked, pack_h1_into_batch, SharedState};
use crate::dispatch_events::{abort_conn_siblings, invalidate_batch_req};
use crate::slab::{ConnMetaTable, HeadStorage, PendingCold, PendingReq};

/// Buffered event for a pending HTTP/2 CONNECT stream not yet accepted by JS.
pub(crate) enum PendingConnectEvent {
    Data(Vec<u8>),
    Close,
}

const MAX_PENDING_CONNECT_EVENTS: usize = 64;
const MAX_EVENTS_SCRATCH_CAP: usize = 256;

/// Boxed per-connection HTTP/2 state allocated strictly on demand.
pub(crate) struct H2State {
    pub conn: H2Conn,
    pub active_streams: U32Map<u32>,
    pub tunnel_streams: U32Map<u32>,
    /// Bounded early events for CONNECT streams received before JS calls `tunnelAccept`.
    pub pending_connect_events: U32Map<Vec<PendingConnectEvent>>,
    /// Streams currently paused on HTTP/2 flow-control capacity (skip on socket drain).
    pub flow_blocked: U32Set,
    /// Start timestamp (`monotonic_ms`) for incomplete inbound HTTP/2 streams.
    pub receiving_since: U32Map<u64>,
    /// Reusable per-connection event buffer for `on_h2_data`.
    pub events_scratch: Vec<H2Event>,
}

impl H2State {
    pub fn new(limits: ParseLimits) -> Self {
        Self {
            conn: H2Conn::new(limits),
            active_streams: U32Map::default(),
            tunnel_streams: U32Map::default(),
            pending_connect_events: U32Map::default(),
            flow_blocked: U32Set::default(),
            receiving_since: U32Map::default(),
            events_scratch: Vec::with_capacity(8),
        }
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
        (events, consumed, should_close)
    };

    let mut aborted = Vec::new();
    let mut tunnel_closed = Vec::new();
    for ev in events.drain(..) {
        match ev {
            H2Event::Reset(stream_id) => {
                let mut st = shared.borrow_mut();
                let (req_id, tun_id) = st
                    .conns
                    .get_mut(conn_id)
                    .and_then(|c| c.h2.as_mut())
                    .map_or((None, None), |h2| {
                        h2.flow_blocked.remove(&stream_id);
                        h2.pending_connect_events.remove(&stream_id);
                        (
                            h2.active_streams.remove(&stream_id),
                            h2.tunnel_streams.remove(&stream_id),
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
            }
            H2Event::ConnectData(stream_id, data) => {
                let (env, data_ref, tid) = {
                    let mut st = shared.borrow_mut();
                    let tid = st
                        .conns
                        .get_mut(conn_id)
                        .and_then(|c| c.h2.as_mut())
                        .and_then(|h2| {
                            if let Some(&tid) = h2.tunnel_streams.get(&stream_id) {
                                Some(tid)
                            } else {
                                let q = h2.pending_connect_events.entry(stream_id).or_default();
                                if q.len() < MAX_PENDING_CONNECT_EVENTS {
                                    q.push(PendingConnectEvent::Data(data.clone()));
                                }
                                None
                            }
                        });
                    (st.raw_env, st.on_tunnel_data_ref, tid)
                };
                if let Some(tid) = tid {
                    if !data_ref.is_null() && !data.is_empty() {
                        // SAFETY: Event-loop thread with `shared` unborrowed.
                        unsafe { crate::callbacks::call_js_tunnel_data(env, data_ref, tid, &data) };
                    }
                }
            }
            H2Event::ConnectClose(stream_id) => {
                let mut st = shared.borrow_mut();
                let tid = st
                    .conns
                    .get_mut(conn_id)
                    .and_then(|c| c.h2.as_mut())
                    .and_then(|h2| {
                        if let Some(tid) = h2.tunnel_streams.remove(&stream_id) {
                            Some(tid)
                        } else {
                            let q = h2.pending_connect_events.entry(stream_id).or_default();
                            if q.len() < MAX_PENDING_CONNECT_EVENTS {
                                q.push(PendingConnectEvent::Close);
                            }
                            None
                        }
                    });
                if let Some(tid) = tid {
                    st.h2_tunnels.remove(&tid);
                    tunnel_closed.push(tid);
                }
            }
            H2Event::Request(req) => enqueue_h2_request(shared, conn_id, req, write_buf),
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
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, aborted_ref, req_id) };
    }
    for tid in tunnel_closed {
        let (env, close_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_tunnel_close_ref)
        };
        if close_ref.is_null() {
            break;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, close_ref, tid) };
    }

    // Return scratch buffer and collect streams whose parked response bytes just drained.
    let mut drained_tunnels = Vec::new();
    {
        let mut st = shared.borrow_mut();
        let SharedState {
            ref mut conns,
            ref mut pending_writable,
            ..
        } = *st;
        if let Some(h2) = conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
            if events.capacity() <= MAX_EVENTS_SCRATCH_CAP {
                h2.events_scratch = events;
            }
            if h2.conn.has_drained_or_completed() {
                for sid in h2.conn.take_drained() {
                    h2.flow_blocked.remove(&sid);
                    if let Some(&rid) = h2.active_streams.get(&sid) {
                        pending_writable.push(rid);
                    } else if let Some(&tid) = h2.tunnel_streams.get(&sid) {
                        drained_tunnels.push(tid);
                    }
                }
            }
        }
    }
    for tid in drained_tunnels {
        let (env, drain_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_tunnel_drain_ref)
        };
        if drain_ref.is_null() {
            break;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, drain_ref, tid) };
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
        invoke_on_batch_unlocked(shared);
        st = shared.borrow_mut();
    }

    let is_json_ct = raw_ct
        .is_some_and(|ct| ct.len() >= 16 && ct[..16].eq_ignore_ascii_case(b"application/json"));
    let parsed = ParsedRequest {
        method: &req.method,
        method_idx: req.method_idx,
        path: &req.path,
        query: &req.query,
        host: req.host.as_deref(),
        host_valid: req.host_valid,
        content_type: raw_ct,
        is_json_ct,
        is_ws_upgrade: false,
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

    if pack_h1_into_batch(&mut st, req_id, &parsed, inline_host, abi::FLAG_IS_H2) {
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
    if trailers.is_empty() {
        h2.conn.encode_response_block_with_trailers(
            stream_id,
            status,
            block,
            date_text,
            body,
            &[],
            frame,
        );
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
        );
    }
    if server.write_to_conn(conn_id, frame, false) == WriteResult::Closed {
        H2BlockWrite::Closed
    } else {
        H2BlockWrite::Written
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
    let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
        return false;
    };
    let mut pairs = Vec::with_capacity(flat_headers.len() / 2 + 2);
    for [k, v] in flat_headers.as_chunks::<2>().0 {
        pairs.push((k.as_str(), v.as_str()));
    }
    let (_, date_text) = date::now_cached();
    let date_str = std::str::from_utf8(&date_text).unwrap_or("");
    if !date_str.is_empty() {
        pairs.push(("date", date_str));
    }
    let mut cl_buf = itoa::Buffer::new();
    if let Some(cl) = content_length {
        pairs.push(("content-length", cl_buf.format(cl)));
    }
    let mut frame = Vec::with_capacity(256);
    h2.conn
        .encode_head(stream_id, status, &pairs, false, &mut frame);
    let res = server.write_to_conn(conn_id, &frame, false);
    if res == WriteResult::Closed {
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
    let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
        return false;
    };
    let removed_req = if end_stream {
        h2.flow_blocked.remove(&stream_id);
        h2.active_streams.remove(&stream_id)
    } else {
        None
    };
    let has_trailers = end_stream && !trailers.is_empty();
    let mut frame = Vec::with_capacity(chunk.len() + 64);
    let outcome = if chunk.is_empty() && has_trailers {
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
    let res = server.write_to_conn(conn_id, &frame, false);
    if res == WriteResult::Closed {
        abort_conn_siblings(st, conn_id);
        if let Some(req_id) = removed_req {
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
        return !end_stream;
    }
    outcome == DataOutcome::Sent && res != WriteResult::Backpressured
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
    let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
        return 0;
    };
    let mut frame = Vec::with_capacity(chunk.len() + 64);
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
    let res = server.write_to_conn(conn_id, &frame, false);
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
    let Some(h2) = release_h2_stream_on_conns(&mut st.conns, conn_id, stream_id) else {
        return false;
    };
    let mut frame = Vec::with_capacity(16);
    h2.conn.encode_rst(stream_id, &mut frame);
    let alive = server.write_to_conn(conn_id, &frame, false) != WriteResult::Closed;
    if !alive {
        abort_conn_siblings(st, conn_id);
    }
    alive
}

fn release_h2_stream_on_conns(
    conns: &mut ConnMetaTable,
    conn_id: u32,
    stream_id: u32,
) -> Option<&mut H2State> {
    let h2 = conns.get_mut(conn_id).and_then(|c| c.h2.as_mut())?;
    h2.active_streams.remove(&stream_id);
    h2.flow_blocked.remove(&stream_id);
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
