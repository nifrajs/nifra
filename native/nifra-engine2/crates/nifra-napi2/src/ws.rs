//! WebSocket upgrade, send, corking, backpressure, close, and inbound frame dispatch for `nifra-napi2`.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::h1::find_header_value;
use nifra_io2::{ConnAction, UvServer, WriteResult};
use nifra_ws2::{
    compute_accept_key, encode_close, negotiate_deflate, write_upgrade_response, WsConn, WsEvent,
    OP_BINARY, OP_TEXT,
};

use crate::batch::SharedState;
use crate::callbacks::{call_js_ws_close, call_js_ws_message};

/// Upgrade an in-flight HTTP/1.1 request to WebSocket. Returns the socket `ws_id` (`conn_id`).
pub(crate) fn ws_upgrade(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    protocol: Option<&str>,
    flat_headers: &[String],
) -> Option<u32> {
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
            .and_then(|v| negotiate_deflate(v, &st.ws_deflate));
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
    let deflate_active = negotiated_ext.is_some();
    if let Some(ext_val) = negotiated_ext {
        extra.push(("sec-websocket-extensions".to_owned(), ext_val));
    }

    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    write_upgrade_response(&accept, protocol, &extra, &mut frame);
    let res = server.write_to_conn(conn_id, &frame, false);
    st.restore_scratch_frame(frame);
    if res == WriteResult::Closed {
        st.conns.remove(conn_id);
        return None;
    }

    let max_msg = st.ws_max_message_size;
    let deflate_cfg = deflate_active.then_some(st.ws_deflate);
    let conn = st.conns.ensure(conn_id);
    conn.head_req_id = 0;
    conn.queue.clear();
    conn.ws = Some(Box::new(WsConn::new(max_msg).with_deflate(deflate_cfg)));
    Some(conn_id)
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
        let Some(ws) = st.conns.get_mut(ws_id).and_then(|c| c.ws.as_ref()) else {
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
    ok
}

pub(crate) fn ws_cork_begin(st: &mut SharedState, ws_id: u32) -> bool {
    let Some(ws) = st.conns.get_mut(ws_id).and_then(|c| c.ws.as_mut()) else {
        return false;
    };
    ws.cork_begin();
    true
}

pub(crate) fn ws_cork_end(server: &UvServer, st: &mut SharedState, ws_id: u32) -> bool {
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

/// Cold-path inbound data handler for upgraded WebSocket connections.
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

    let mut saw_close_event = false;
    for ev in events {
        let (raw_env, msg_ref, close_ref, ws_open) = {
            let mut st = shared.borrow_mut();
            let open = was_open_before_feed
                && !saw_close_event
                && (should_close
                    || st
                        .conns
                        .get_mut(conn_id)
                        .and_then(|c| c.ws.as_ref())
                        .is_some_and(|w| !w.close_sent()));
            (st.raw_env, st.on_ws_message_ref, st.on_ws_close_ref, open)
        };
        match ev {
            WsEvent::Text(data) => {
                if ws_open && !msg_ref.is_null() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { call_js_ws_message(raw_env, msg_ref, conn_id, false, &data) };
                }
            }
            WsEvent::Binary(data) => {
                if ws_open && !msg_ref.is_null() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { call_js_ws_message(raw_env, msg_ref, conn_id, true, &data) };
                }
            }
            WsEvent::Close(code, reason) => {
                saw_close_event = true;
                if !close_ref.is_null() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { call_js_ws_close(raw_env, close_ref, conn_id, code, &reason) };
                }
            }
            WsEvent::ProtocolError(code) => {
                saw_close_event = true;
                if !close_ref.is_null() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { call_js_ws_close(raw_env, close_ref, conn_id, code, "") };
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

fn is_valid_ws_upgrade_headers(raw_head: &[u8]) -> bool {
    let first_line_end = raw_head
        .windows(2)
        .position(|w| w == b"\r\n")
        .unwrap_or(raw_head.len());
    let req_line = &raw_head[..first_line_end];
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

fn is_valid_ws_key(key: &[u8]) -> bool {
    key.len() == 24
        && key[22] == b'='
        && key[23] == b'='
        && key[..22]
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/')
}
