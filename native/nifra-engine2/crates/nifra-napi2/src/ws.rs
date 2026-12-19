//! WebSocket upgrade, send, close, and inbound frame dispatch for `nifra-napi2`.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::h1::find_header_value;
use nifra_io2::{ConnAction, UvServer, WriteResult};
use nifra_ws2::{
    compute_accept_key, encode_close, encode_frame, write_upgrade_response, WsConn, WsEvent,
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
    let accept = {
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
        compute_accept_key(key)
    };
    let pending = st.remove_pending(req_id)?;
    let conn_id = pending.conn_id;
    let extra: Vec<(String, String)> = flat_headers
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[k, v]| (k.clone(), v.clone()))
        .collect();

    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    write_upgrade_response(&accept, protocol, &extra, &mut frame);
    let res = server.write_to_conn(conn_id, &frame, false);
    st.scratch_frame = frame;
    if res == WriteResult::Closed {
        st.conns.remove(conn_id);
        return None;
    }

    let max_msg = st.ws_max_message_size;
    let conn = st.conns.ensure(conn_id);
    conn.head_req_id = 0;
    conn.queue.clear();
    conn.ws = Some(Box::new(WsConn::new(max_msg)));
    Some(conn_id)
}

/// Send a text or binary WebSocket message to `ws_id`.
pub(crate) fn ws_send(
    server: &UvServer,
    st: &mut SharedState,
    ws_id: u32,
    is_binary: bool,
    payload: &[u8],
) -> bool {
    let Some(conn) = st.conns.get_mut(ws_id) else {
        return false;
    };
    if conn.ws.as_ref().is_none_or(|w| w.close_sent()) {
        return false;
    }
    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    let opcode = if is_binary { OP_BINARY } else { OP_TEXT };
    encode_frame(opcode, payload, true, &mut frame);
    let res = server.write_to_conn(ws_id, &frame, false);
    st.scratch_frame = frame;
    if res == WriteResult::Closed {
        st.conns.remove(ws_id);
        return false;
    }
    true
}

/// Send a WebSocket Close frame and close the connection after flushing.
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
    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    encode_close(code, reason, &mut frame);
    let res = server.write_to_conn(ws_id, &frame, true);
    st.scratch_frame = frame;
    if res == WriteResult::Closed {
        st.conns.remove(ws_id);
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
    let mut events = Vec::new();
    let (consumed, should_close, raw_env, msg_ref, close_ref) = {
        let mut st = shared.borrow_mut();
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return ConnAction::CloseNow;
        };
        let Some(ws) = conn.ws.as_mut() else {
            return ConnAction::CloseNow;
        };
        let (c, sc) = ws.feed(read_buf, &mut events, write_buf);
        if sc {
            conn.ws = None;
        }
        (c, sc, st.raw_env, st.on_ws_message_ref, st.on_ws_close_ref)
    };

    for ev in events {
        match ev {
            WsEvent::Text(data) => {
                // SAFETY: Event-loop thread with `shared` unborrowed.
                unsafe { call_js_ws_message(raw_env, msg_ref, conn_id, false, &data) };
            }
            WsEvent::Binary(data) => {
                // SAFETY: Event-loop thread with `shared` unborrowed.
                unsafe { call_js_ws_message(raw_env, msg_ref, conn_id, true, &data) };
            }
            WsEvent::Close(code, reason) => {
                // SAFETY: Event-loop thread with `shared` unborrowed.
                unsafe { call_js_ws_close(raw_env, close_ref, conn_id, code, &reason) };
            }
            WsEvent::ProtocolError(code) => {
                // SAFETY: Event-loop thread with `shared` unborrowed.
                unsafe { call_js_ws_close(raw_env, close_ref, conn_id, code, "") };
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
