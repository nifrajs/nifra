//! WebSocket upgrade, send, corking, backpressure, close, and inbound frame dispatch for `nifra-napi2`.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::h1::find_header_value;
use nifra_http2::h2::{DataOutcome, U32Map};
use nifra_io2::{ConnAction, UvServer, WriteResult};
use nifra_ws2::{
    compute_accept_key, encode_close, negotiate_deflate_params, write_upgrade_response, WsConn,
    WsDeflateConfig, WsEvent, OP_BINARY, OP_TEXT,
};

use crate::batch::SharedState;
use crate::callbacks::{call_js_ws_close, call_js_ws_message};
use crate::dispatch_events::abort_conn_siblings;

/// High bit tagging RFC 8441 HTTP/2 WebSocket stream IDs so they never collide with H1 `conn_id`s.
pub(crate) const H2_WS_BIT: u32 = 0x8000_0000;

#[inline]
pub(crate) fn is_h2_ws_id(ws_id: u32) -> bool {
    ws_id & H2_WS_BIT != 0
}

fn alloc_h2_ws_id_from(next: &mut u32, active: &U32Map<(u32, u32)>) -> Option<u32> {
    let start = (*next & !H2_WS_BIT).max(1);
    let mut candidate = start;
    for _ in 0..1024 {
        let id = H2_WS_BIT | candidate;
        candidate = if candidate == 0x7FFF_FFFF {
            1
        } else {
            candidate + 1
        };
        if !active.contains_key(&id) {
            *next = H2_WS_BIT | candidate;
            return Some(id);
        }
    }
    None
}

fn alloc_h2_ws_id(st: &mut SharedState) -> Option<u32> {
    alloc_h2_ws_id_from(&mut st.next_h2_ws_id, &st.h2_ws)
}

pub(crate) fn ws_conn_ref(st: &SharedState, ws_id: u32) -> Option<&WsConn> {
    if is_h2_ws_id(ws_id) {
        let &(conn_id, stream_id) = st.h2_ws.get(&ws_id)?;
        let h2 = st.conns.get(conn_id)?.h2.as_ref()?;
        return h2.ws_streams.get(&stream_id).map(|(_, ws)| ws.as_ref());
    }
    st.conns.get(ws_id)?.ws.as_deref()
}

pub(crate) fn ws_conn_mut(st: &mut SharedState, ws_id: u32) -> Option<&mut WsConn> {
    if is_h2_ws_id(ws_id) {
        let &(conn_id, stream_id) = st.h2_ws.get(&ws_id)?;
        let h2 = st.conns.get_mut(conn_id)?.h2.as_mut()?;
        return h2.ws_streams.get_mut(&stream_id).map(|(_, ws)| ws.as_mut());
    }
    st.conns.get_mut(ws_id)?.ws.as_deref_mut()
}

pub(crate) fn ws_is_open(st: &SharedState, ws_id: u32) -> bool {
    ws_conn_ref(st, ws_id).is_some()
}

fn is_forbidden_h2_ws_header(name: &str) -> bool {
    name.starts_with(':')
        || name.eq_ignore_ascii_case("connection")
        || name.eq_ignore_ascii_case("upgrade")
        || name.eq_ignore_ascii_case("keep-alive")
        || name.eq_ignore_ascii_case("proxy-connection")
        || name.eq_ignore_ascii_case("transfer-encoding")
}

/// Upgrade an in-flight HTTP/1.1 or HTTP/2 Extended CONNECT (RFC 8441) request to WebSocket.
pub(crate) fn ws_upgrade(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    protocol: Option<&str>,
    flat_headers: &[String],
    deflate_override: Option<WsDeflateConfig>,
) -> Option<u32> {
    let deflate_cfg = deflate_override.unwrap_or(st.ws_deflate);
    let h2_stream_id = st.pending.get(req_id)?.h2_stream_id();
    if let Some(stream_id) = h2_stream_id {
        return ws_upgrade_h2(
            server,
            st,
            (req_id, stream_id),
            protocol,
            flat_headers,
            deflate_cfg,
        );
    }

    let (accept, negotiated_ext) = {
        let pending = st.pending.get_mut(req_id)?;
        let cid = pending.conn_id;
        if st
            .conns
            .get_mut(cid)
            .is_some_and(|c| c.h2.is_some() || c.in_flight_len() > 1)
        {
            return None;
        }
        let raw_head = pending.raw_head.as_bytes(&st.batch_heads);
        if !is_valid_ws_upgrade_headers(raw_head) {
            return None;
        }
        let key_bytes = find_header_value(raw_head, "sec-websocket-key")?;
        let key = std::str::from_utf8(key_bytes).ok()?.trim();
        if !is_valid_ws_key(key.as_bytes()) {
            return None;
        }
        let ext = find_header_value(raw_head, "sec-websocket-extensions")
            .and_then(|b| std::str::from_utf8(b).ok())
            .and_then(|v| negotiate_deflate_params(v, &deflate_cfg));
        (compute_accept_key(key), ext)
    };
    let pending = st.remove_pending(req_id)?;
    let conn_id = pending.conn_id;
    let mut extra: Vec<(String, String)> = flat_headers
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[k, v]| (k.clone(), v.clone()))
        .collect();
    let negotiated_params = negotiated_ext.map(|(ext_val, params)| {
        extra.push(("sec-websocket-extensions".to_owned(), ext_val));
        params
    });

    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    // Output staged before this request leaves first, as for any response to the head request.
    if let Some(conn) = st.conns.get_mut(conn_id) {
        conn.take_preface_into(&mut frame);
    }
    write_upgrade_response(&accept, protocol, &extra, &mut frame);
    let res = server.write_to_conn(conn_id, &frame, false);
    st.restore_scratch_frame(frame);
    if res == WriteResult::Closed {
        st.conns.remove(conn_id);
        // The transport drops this socket without a disconnect callback, so the request that asked
        // for the upgrade is told here.
        st.deferred_aborts.push(req_id);
        return None;
    }

    let max_msg = st.ws_max_message_size;
    let max_lifetime = st.ws_max_lifetime_ms;
    let mut ws = WsConn::new(max_msg).with_max_lifetime_ms(max_lifetime);
    if let Some(params) = negotiated_params {
        ws = ws.with_negotiated_deflate(deflate_cfg, params);
    }
    let conn = st.conns.ensure(conn_id);
    conn.head_req_id = 0;
    conn.queue.clear();
    conn.ws = Some(Box::new(ws));
    Some(conn_id)
}

#[cold]
fn ws_upgrade_h2(
    server: &UvServer,
    st: &mut SharedState,
    (req_id, stream_id): (u32, u32),
    protocol: Option<&str>,
    flat_headers: &[String],
    deflate_cfg: WsDeflateConfig,
) -> Option<u32> {
    let (conn_id, negotiated_ext) = {
        let pending = st.pending.get(req_id)?;
        let raw_head = pending.raw_head.as_bytes(&st.batch_heads);
        if !is_valid_h2_ws_upgrade_headers(raw_head) {
            return None;
        }
        let ext = find_header_value(raw_head, "sec-websocket-extensions")
            .and_then(|b| std::str::from_utf8(b).ok())
            .and_then(|v| negotiate_deflate_params(v, &deflate_cfg));
        (pending.conn_id, ext)
    };
    if !st.conns.get(conn_id).is_some_and(|c| c.h2.is_some()) {
        return None;
    }
    let ws_id = alloc_h2_ws_id(st)?;

    let mut h2_flat_headers: Vec<String> = Vec::with_capacity(flat_headers.len() + 4);
    for [k, v] in flat_headers.as_chunks::<2>().0 {
        if !is_forbidden_h2_ws_header(k) {
            h2_flat_headers.push(k.to_ascii_lowercase());
            h2_flat_headers.push(v.clone());
        }
    }
    if let Some(proto) = protocol {
        if !proto.is_empty() {
            h2_flat_headers.push("sec-websocket-protocol".to_owned());
            h2_flat_headers.push(proto.to_owned());
        }
    }
    let negotiated_params = negotiated_ext.map(|(ext_val, params)| {
        h2_flat_headers.push("sec-websocket-extensions".to_owned());
        h2_flat_headers.push(ext_val);
        params
    });

    if !crate::h2::h2_write_head(server, st, conn_id, stream_id, 200, &h2_flat_headers, None) {
        return None;
    }
    st.remove_pending(req_id)?;

    let max_msg = st.ws_max_message_size;
    let max_lifetime = st.ws_max_lifetime_ms;
    let mut ws = WsConn::new(max_msg).with_max_lifetime_ms(max_lifetime);
    if let Some(params) = negotiated_params {
        ws = ws.with_negotiated_deflate(deflate_cfg, params);
    }
    let h2 = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut())?;
    h2.active_streams.remove(&stream_id);
    h2.ws_streams.insert(stream_id, (ws_id, Box::new(ws)));
    st.h2_ws.insert(ws_id, (conn_id, stream_id));
    Some(ws_id)
}

#[cold]
/// A send-buffer overflow reset the stream: drop every registration and report one abnormal close.
pub(crate) fn retire_overflowed_h2_ws(
    st: &mut SharedState,
    ws_id: u32,
    conn_id: u32,
    stream_id: u32,
    events: &[WsEvent],
) {
    remove_h2_ws_stream(st, ws_id, conn_id, stream_id);
    if !has_terminal_event(events) {
        st.deferred_ws_closes.push((ws_id, 1006, String::new()));
    }
}

/// A close already carried by the events about to be dispatched is the one notification.
fn has_terminal_event(events: &[WsEvent]) -> bool {
    events
        .iter()
        .any(|e| matches!(e, WsEvent::Close(..) | WsEvent::ProtocolError(_)))
}

fn remove_h2_ws_stream(st: &mut SharedState, ws_id: u32, conn_id: u32, stream_id: u32) {
    st.h2_ws.remove(&ws_id);
    st.ws_pubsub.unsubscribe_all(ws_id);
    if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
        h2.ws_streams.remove(&stream_id);
        h2.flow_blocked.remove(&stream_id);
        h2.pending_connect_events.remove(&stream_id);
    }
}

/// Write pre-encoded WebSocket frame bytes to `ws_id`, honoring corking and backpressure limits.
pub(crate) fn write_ws_bytes(
    server: &UvServer,
    st: &mut SharedState,
    ws_id: u32,
    bytes: &[u8],
) -> bool {
    let max_bp = st.ws_max_backpressure;
    let close_on_bp = st.ws_close_on_backpressure_limit;
    if is_h2_ws_id(ws_id) {
        return write_h2_ws_bytes(server, st, ws_id, bytes, max_bp, close_on_bp);
    }
    let Some(conn) = st.conns.get_mut(ws_id) else {
        return false;
    };
    let Some(ws) = conn.ws.as_mut() else {
        return false;
    };
    if ws.close_sent() {
        return false;
    }
    if max_bp > 0 {
        let queued = server.pending_write_bytes(ws_id) + ws.cork_buffered_len();
        if queued + bytes.len() > max_bp {
            if close_on_bp {
                ws.mark_close_sent();
                let mut close_frame = Vec::with_capacity(8);
                encode_close(1008, "backpressure limit exceeded", &mut close_frame);
                let res = server.write_to_conn(ws_id, &close_frame, true);
                st.ws_pubsub.unsubscribe_all(ws_id);
                if res == WriteResult::Closed {
                    st.conns.remove(ws_id);
                    st.deferred_ws_closes.push((
                        ws_id,
                        1008,
                        "backpressure limit exceeded".to_owned(),
                    ));
                }
            }
            return false;
        }
    }
    if ws.push_corked(bytes) {
        return true;
    }
    let res = server.write_to_conn(ws_id, bytes, false);
    if res == WriteResult::Closed {
        st.conns.remove(ws_id);
        st.ws_pubsub.unsubscribe_all(ws_id);
        st.deferred_ws_closes.push((ws_id, 1006, String::new()));
        return false;
    }
    true
}

fn encode_or_cork_h2_ws(
    server: &UvServer,
    h2: &mut crate::h2::H2State,
    _ws_id: u32,
    conn_id: u32,
    stream_id: u32,
    bytes: &[u8],
    frame: &mut Vec<u8>,
) -> (WriteResult, bool, bool, bool) {
    if let Some((_, ws)) = h2.ws_streams.get_mut(&stream_id) {
        if ws.push_corked(bytes) {
            return (WriteResult::Written, false, false, true);
        }
    }
    let outcome = h2.conn.encode_data(stream_id, bytes, false, frame);
    if outcome == DataOutcome::Backpressured {
        h2.flow_blocked.insert(stream_id);
    }
    let res = h2.emit(server, conn_id, frame);
    (res, outcome == DataOutcome::Overflow, false, false)
}

#[cold]
fn write_h2_ws_bytes(
    server: &UvServer,
    st: &mut SharedState,
    ws_id: u32,
    bytes: &[u8],
    max_bp: usize,
    close_on_bp: bool,
) -> bool {
    let Some(&(conn_id, stream_id)) = st.h2_ws.get(&ws_id) else {
        return false;
    };
    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    let (res, overflowed, bp_closed, corked) = {
        let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
            st.restore_scratch_frame(frame);
            return false;
        };
        let queued_h2 = h2.conn.stream_queued_output_bytes(stream_id);
        let (close_sent, cork_len) = {
            let Some((_, ws)) = h2.ws_streams.get(&stream_id) else {
                st.restore_scratch_frame(frame);
                return false;
            };
            (ws.close_sent(), ws.cork_buffered_len())
        };
        if close_sent {
            st.restore_scratch_frame(frame);
            return false;
        }
        if max_bp > 0 {
            let queued = server.pending_write_bytes(conn_id) + queued_h2 + cork_len;
            if queued + bytes.len() > max_bp {
                if close_on_bp {
                    if let Some((_, ws)) = h2.ws_streams.get_mut(&stream_id) {
                        ws.mark_close_sent();
                    }
                    let mut close_frame = Vec::with_capacity(8);
                    encode_close(1008, "backpressure limit exceeded", &mut close_frame);
                    let outcome = h2
                        .conn
                        .encode_data(stream_id, &close_frame, true, &mut frame);
                    let res = h2.emit(server, conn_id, &frame);
                    (res, outcome == DataOutcome::Overflow, true, false)
                } else {
                    st.restore_scratch_frame(frame);
                    return false;
                }
            } else {
                encode_or_cork_h2_ws(server, h2, ws_id, conn_id, stream_id, bytes, &mut frame)
            }
        } else {
            encode_or_cork_h2_ws(server, h2, ws_id, conn_id, stream_id, bytes, &mut frame)
        }
    };
    st.restore_scratch_frame(frame);
    if corked {
        return true;
    }
    if res == WriteResult::Closed {
        abort_conn_siblings(st, conn_id);
        return false;
    }
    if bp_closed {
        st.ws_pubsub.unsubscribe_all(ws_id);
        if overflowed {
            remove_h2_ws_stream(st, ws_id, conn_id, stream_id);
            st.deferred_ws_closes
                .push((ws_id, 1008, "backpressure limit exceeded".to_owned()));
        }
        return false;
    }
    if overflowed {
        remove_h2_ws_stream(st, ws_id, conn_id, stream_id);
        st.deferred_ws_closes.push((ws_id, 1006, String::new()));
        return false;
    }
    true
}

/// Send a text or binary WebSocket message to `ws_id`.
pub(crate) fn ws_send(
    server: &UvServer,
    st: &mut SharedState,
    ws_id: u32,
    is_binary: bool,
    payload: &[u8],
) -> bool {
    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    let opcode = if is_binary { OP_BINARY } else { OP_TEXT };
    {
        let Some(ws) = ws_conn_mut(st, ws_id) else {
            st.restore_scratch_frame(frame);
            return false;
        };
        if ws.close_sent() {
            st.restore_scratch_frame(frame);
            return false;
        }
        ws.encode_outbound(opcode, payload, &mut frame);
    }
    let ok = write_ws_bytes(server, st, ws_id, &frame);
    st.restore_scratch_frame(frame);
    if !ok {
        // The compressed frame was dropped after it entered the compression history.
        if let Some(ws) = ws_conn_mut(st, ws_id) {
            ws.reset_compression();
        }
    }
    ok
}

pub(crate) fn ws_cork_begin(st: &mut SharedState, ws_id: u32) -> bool {
    let Some(ws) = ws_conn_mut(st, ws_id) else {
        return false;
    };
    ws.cork_begin();
    true
}

pub(crate) fn ws_cork_end(server: &UvServer, st: &mut SharedState, ws_id: u32) -> bool {
    if is_h2_ws_id(ws_id) {
        let Some(&(conn_id, stream_id)) = st.h2_ws.get(&ws_id) else {
            return true;
        };
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        let (closing, res, overflowed) = {
            let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
                st.restore_scratch_frame(frame);
                return true;
            };
            let Some((_, ws)) = h2.ws_streams.get_mut(&stream_id) else {
                st.restore_scratch_frame(frame);
                return true;
            };
            let closing = ws.close_sent();
            let Some(buf) = ws.cork_end() else {
                st.restore_scratch_frame(frame);
                return true;
            };
            if closing {
                (true, WriteResult::Written, false)
            } else {
                let outcome = h2.conn.encode_data(stream_id, &buf, false, &mut frame);
                if outcome == DataOutcome::Backpressured {
                    h2.flow_blocked.insert(stream_id);
                }
                let res = h2.emit(server, conn_id, &frame);
                (false, res, outcome == DataOutcome::Overflow)
            }
        };
        st.restore_scratch_frame(frame);
        if closing {
            return false;
        }
        if res == WriteResult::Closed {
            abort_conn_siblings(st, conn_id);
            return false;
        }
        if overflowed {
            remove_h2_ws_stream(st, ws_id, conn_id, stream_id);
            st.deferred_ws_closes.push((ws_id, 1006, String::new()));
            return false;
        }
        return true;
    }

    let Some((buf, closing)) = st
        .conns
        .get_mut(ws_id)
        .and_then(|c| c.ws.as_mut())
        .and_then(|w| {
            let closing = w.close_sent();
            w.cork_end().map(|b| (b, closing))
        })
    else {
        return true;
    };
    if closing {
        // RFC 6455 5.5.1: nothing follows a Close frame, so buffered data is dropped.
        return false;
    }
    let res = server.write_to_conn(ws_id, &buf, false);
    if res == WriteResult::Closed {
        st.conns.remove(ws_id);
        st.ws_pubsub.unsubscribe_all(ws_id);
        st.deferred_ws_closes.push((ws_id, 1006, String::new()));
        return false;
    }
    true
}

pub(crate) fn ws_get_buffered_amount(server: &UvServer, st: &mut SharedState, ws_id: u32) -> u32 {
    if is_h2_ws_id(ws_id) {
        let Some(&(conn_id, stream_id)) = st.h2_ws.get(&ws_id) else {
            return 0;
        };
        let (h2_queued, corked) =
            st.conns
                .get(conn_id)
                .and_then(|c| c.h2.as_ref())
                .map_or((0, 0), |h2| {
                    let c = h2
                        .ws_streams
                        .get(&stream_id)
                        .map_or(0, |(_, w)| w.cork_buffered_len());
                    (h2.conn.stream_queued_output_bytes(stream_id), c)
                });
        let queued = server.pending_write_bytes(conn_id);
        return (queued + h2_queued + corked).min(u32::MAX as usize) as u32;
    }
    let corked = st
        .conns
        .get_mut(ws_id)
        .and_then(|c| c.ws.as_ref())
        .map_or(0, |w| w.cork_buffered_len());
    let queued = server.pending_write_bytes(ws_id);
    (queued + corked).min(u32::MAX as usize) as u32
}

/// Send a WebSocket Close frame and wait for the peer's Close response (RFC 6455 closing handshake).
pub(crate) fn ws_close(
    server: &UvServer,
    st: &mut SharedState,
    ws_id: u32,
    code: u16,
    reason: &str,
) -> bool {
    if is_h2_ws_id(ws_id) {
        let Some(&(conn_id, stream_id)) = st.h2_ws.get(&ws_id) else {
            return false;
        };
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        let (already_closing, res, overflowed) = {
            let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
                st.restore_scratch_frame(frame);
                return false;
            };
            let Some((_, ws)) = h2.ws_streams.get_mut(&stream_id) else {
                st.restore_scratch_frame(frame);
                return false;
            };
            if ws.close_sent() {
                (true, WriteResult::Written, false)
            } else {
                ws.mark_close_sent();
                let mut payload = Vec::with_capacity(8 + reason.len());
                if let Some(corked) = ws.cork_end() {
                    payload.extend_from_slice(&corked);
                }
                encode_close(code, reason, &mut payload);
                let outcome = h2.conn.encode_data(stream_id, &payload, true, &mut frame);
                let res = h2.emit(server, conn_id, &frame);
                (false, res, outcome == DataOutcome::Overflow)
            }
        };
        st.restore_scratch_frame(frame);
        if already_closing {
            return true;
        }
        st.ws_pubsub.unsubscribe_all(ws_id);
        if res == WriteResult::Closed {
            abort_conn_siblings(st, conn_id);
            return true;
        }
        if overflowed {
            remove_h2_ws_stream(st, ws_id, conn_id, stream_id);
            st.deferred_ws_closes.push((ws_id, code, reason.to_owned()));
        }
        return true;
    }

    let Some(conn) = st.conns.get_mut(ws_id) else {
        return false;
    };
    let Some(ws) = conn.ws.as_mut() else {
        return false;
    };
    if ws.close_sent() {
        return true;
    }
    ws.mark_close_sent();
    st.ws_pubsub.unsubscribe_all(ws_id);
    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    if let Some(corked) = ws.cork_end() {
        frame.extend_from_slice(&corked);
    }
    encode_close(code, reason, &mut frame);
    let res = server.write_to_conn(ws_id, &frame, false);
    st.restore_scratch_frame(frame);
    if res == WriteResult::Closed {
        st.conns.remove(ws_id);
        st.deferred_ws_closes.push((ws_id, code, reason.to_owned()));
    }
    true
}

/// Dispatch decoded WebSocket events to JS callbacks without holding a `RefCell` borrow.
pub(crate) fn dispatch_ws_events(
    shared: &Rc<RefCell<SharedState>>,
    ws_id: u32,
    was_open_before_feed: bool,
    should_close: bool,
    events: Vec<WsEvent>,
) {
    let mut saw_close_event = false;
    for ev in events {
        let (raw_env, msg_ref, close_ref, ws_open) = {
            let st = shared.borrow();
            let open = was_open_before_feed
                && !saw_close_event
                && (should_close || ws_conn_ref(&st, ws_id).is_some_and(|w| !w.close_sent()));
            (st.raw_env, st.on_ws_message_ref, st.on_ws_close_ref, open)
        };
        match ev {
            WsEvent::Text(data) => {
                if ws_open && !msg_ref.is_null() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { call_js_ws_message(raw_env, msg_ref, ws_id, false, &data) };
                }
            }
            WsEvent::Binary(data) => {
                if ws_open && !msg_ref.is_null() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { call_js_ws_message(raw_env, msg_ref, ws_id, true, &data) };
                }
            }
            WsEvent::Close(code, reason) => {
                saw_close_event = true;
                if !close_ref.is_null() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { call_js_ws_close(raw_env, close_ref, ws_id, code, &reason) };
                }
            }
            WsEvent::ProtocolError(code) => {
                saw_close_event = true;
                if !close_ref.is_null() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { call_js_ws_close(raw_env, close_ref, ws_id, code, "") };
                }
            }
        }
    }
}

/// Replay any HTTP/2 `DATA` or `END_STREAM` frames buffered before `ws_upgrade` completed.
#[cold]
pub(crate) fn flush_pending_h2_ws_events(
    server: &UvServer,
    shared: &Rc<RefCell<SharedState>>,
    ws_id: u32,
) {
    let (conn_id, stream_id, buf) = {
        let mut st = shared.borrow_mut();
        let Some(&(conn_id, stream_id)) = st.h2_ws.get(&ws_id) else {
            return;
        };
        let Some(buf) = st
            .conns
            .get_mut(conn_id)
            .and_then(|c| c.h2.as_mut())
            .and_then(|h2| h2.pending_connect_events.remove(&stream_id))
        else {
            return;
        };
        (conn_id, stream_id, buf)
    };

    for chunk in buf.chunks {
        let (was_open, events, should_close, closed_tcp) = {
            let mut st = shared.borrow_mut();
            let mut frame = std::mem::take(&mut st.scratch_frame);
            frame.clear();
            let mut reply = Vec::new();
            let mut events = Vec::new();
            let (was_open, should_close, found, overflowed) = {
                let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
                    st.restore_scratch_frame(frame);
                    return;
                };
                let Some((_, ws)) = h2.ws_streams.get_mut(&stream_id) else {
                    st.restore_scratch_frame(frame);
                    return;
                };
                let was_open = !ws.close_sent();
                let (_consumed, should_close) = ws.feed_buffered(&chunk, &mut events, &mut reply);
                let overflowed =
                    h2.encode_ws_reply(stream_id, was_open, &reply, should_close, &mut frame);
                (was_open, should_close, true, overflowed)
            };
            let closed_tcp = !frame.is_empty()
                && crate::h2::emit_on_conn(server, &mut st, conn_id, &frame) == WriteResult::Closed;
            st.restore_scratch_frame(frame);
            if closed_tcp {
                abort_conn_siblings(&mut st, conn_id);
            } else if overflowed {
                retire_overflowed_h2_ws(&mut st, ws_id, conn_id, stream_id, &events);
            } else if should_close && found {
                remove_h2_ws_stream(&mut st, ws_id, conn_id, stream_id);
            }
            (was_open, events, should_close, closed_tcp || overflowed)
        };
        dispatch_ws_events(shared, ws_id, was_open, should_close, events);
        if closed_tcp || should_close {
            return;
        }
    }

    if buf.eof {
        let mut st = shared.borrow_mut();
        let mut tcp_closed = false;
        let should_fire = {
            let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
                return;
            };
            if let Some((_, ws)) = h2.ws_streams.remove(&stream_id) {
                h2.flow_blocked.remove(&stream_id);
                if !ws.close_sent() {
                    let mut frame = Vec::new();
                    h2.conn.encode_data(stream_id, &[], true, &mut frame);
                    tcp_closed = !frame.is_empty()
                        && h2.emit(server, conn_id, &frame) == WriteResult::Closed;
                }
                true
            } else {
                false
            }
        };
        // The stream is already out of `ws_streams`, so sibling cleanup cannot find this socket:
        // its own mapping, subscriptions and close notification are finished here either way.
        if tcp_closed {
            abort_conn_siblings(&mut st, conn_id);
        }
        if should_fire {
            st.h2_ws.remove(&ws_id);
            st.ws_pubsub.unsubscribe_all(ws_id);
            st.deferred_ws_closes.push((ws_id, 1006, String::new()));
        }
    }
}

/// Cold-path inbound data handler for upgraded HTTP/1.1 WebSocket connections.
#[cold]
pub(crate) fn on_ws_data(
    shared: &Rc<RefCell<SharedState>>,
    conn_id: u32,
    read_buf: &[u8],
    write_buf: &mut Vec<u8>,
) -> ConnAction {
    let mut st = shared.borrow_mut();
    let Some(ws) = st.conns.get_mut(conn_id).and_then(|c| c.ws.as_mut()) else {
        return ConnAction::CloseNow;
    };
    let was_open_before_feed = !ws.close_sent();
    let mut events = Vec::new();
    let (consumed, should_close) = ws.feed(read_buf, &mut events, write_buf);
    if should_close {
        if let Some(conn) = st.conns.get_mut(conn_id) {
            conn.ws = None;
        }
        st.ws_pubsub.unsubscribe_all(conn_id);
    }
    drop(st);

    dispatch_ws_events(shared, conn_id, was_open_before_feed, should_close, events);

    if should_close {
        ConnAction::CloseAfterWrite { consumed }
    } else {
        ConnAction::Continue { consumed }
    }
}

fn is_valid_ws_upgrade_headers(raw_head: &[u8]) -> bool {
    let req_line = crate::stream::request_line(raw_head);
    if !req_line.starts_with(b"GET ") || !req_line.ends_with(b" HTTP/1.1") {
        return false;
    }
    let upgrade_ok = find_header_value(raw_head, "upgrade")
        .is_some_and(|v| v.eq_ignore_ascii_case(b"websocket"));
    let conn_ok = find_header_value(raw_head, "connection").is_some_and(|v| {
        v.split(|&b| b == b',')
            .any(|tok| tok.trim_ascii().eq_ignore_ascii_case(b"upgrade"))
    });
    let ver_ok = find_header_value(raw_head, "sec-websocket-version").is_some_and(|v| v == b"13");
    upgrade_ok && conn_ok && ver_ok
}

fn is_valid_h2_ws_upgrade_headers(raw_head: &[u8]) -> bool {
    let proto_ok = raw_head.split(|&b| b == b'\n').any(|line| {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        line.len() > 10
            && line[..10].eq_ignore_ascii_case(b":protocol:")
            && line[10..].trim_ascii().eq_ignore_ascii_case(b"websocket")
    });
    let ver_ok = find_header_value(raw_head, "sec-websocket-version").is_some_and(|v| v == b"13");
    proto_ok && ver_ok
}

fn is_valid_ws_key(key: &[u8]) -> bool {
    key.len() == 24
        && key[22] == b'='
        && key[23] == b'='
        && key[..22]
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_close_or_protocol_error_event_is_terminal() {
        assert!(!has_terminal_event(&[]));
        assert!(!has_terminal_event(&[WsEvent::Text(Vec::new())]));
        assert!(has_terminal_event(&[
            WsEvent::Text(Vec::new()),
            WsEvent::Close(1000, String::new())
        ]));
        assert!(has_terminal_event(&[WsEvent::ProtocolError(1002)]));
    }

    #[test]
    fn alloc_h2_ws_id_sets_high_bit_skips_active_and_wraps() {
        let mut active = U32Map::default();
        active.insert(H2_WS_BIT | 1, (10, 1));
        active.insert(H2_WS_BIT | 2, (10, 3));
        let mut next = H2_WS_BIT | 1;
        let id = alloc_h2_ws_id_from(&mut next, &active).expect("free id");
        assert_eq!(id, H2_WS_BIT | 3);
        assert!(is_h2_ws_id(id));

        let mut wrap_next = u32::MAX;
        let wrapped = alloc_h2_ws_id_from(&mut wrap_next, &U32Map::default()).expect("wrap id");
        assert_eq!(wrapped, u32::MAX);
        assert_eq!(wrap_next, H2_WS_BIT | 1);
    }

    #[test]
    fn h2_ws_upgrade_header_validation() {
        assert!(is_valid_h2_ws_upgrade_headers(
            b"CONNECT /chat HTTP/2.0\r\n:protocol: websocket\r\nsec-websocket-version: 13\r\n\r\n"
        ));
        assert!(is_valid_h2_ws_upgrade_headers(
            b"CONNECT /chat HTTP/2.0\r\n:protocol: WebSocket\r\nsec-websocket-version: 13\r\n\r\n"
        ));
        assert!(!is_valid_h2_ws_upgrade_headers(
            b"CONNECT /chat HTTP/2.0\r\nsec-websocket-version: 13\r\n\r\n"
        ));
        assert!(!is_valid_h2_ws_upgrade_headers(
            b"CONNECT /chat HTTP/2.0\r\n:protocol: websocket\r\nsec-websocket-version: 12\r\n\r\n"
        ));
        assert!(!is_valid_h2_ws_upgrade_headers(
            b"CONNECT /chat HTTP/2.0\r\n:protocol: h2c\r\nsec-websocket-version: 13\r\n\r\n"
        ));
    }
}
