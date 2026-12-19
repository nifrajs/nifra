//! Connection writable, disconnect, and HTTP/1.1 refusal helpers for `H1Callbacks`.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::date;
use nifra_io2::ConnAction;

use crate::batch::SharedState;

pub(crate) fn handle_writable(shared: &Rc<RefCell<SharedState>>, conn_id: u32) {
    let (env, cb_ref, ws_drain_ref, req_ids) = {
        let mut st = shared.borrow_mut();
        let (env, cb_ref) = (st.raw_env, st.on_writable_ref);
        let mut ws_drain = std::ptr::null_mut();
        let mut ids = Vec::new();
        if let Some(conn) = st.conns.get_mut(conn_id) {
            if conn.ws.is_some() {
                ws_drain = st.on_ws_drain_ref;
            } else if !cb_ref.is_null() {
                if let Some(h2) = conn.h2.as_ref() {
                    // Any stream may be waiting on the socket; spurious wakeups are harmless.
                    ids.extend(h2.active_streams.values().copied());
                } else if let Some(id) = conn.front_req_id() {
                    ids.push(id);
                }
            }
        }
        (env, cb_ref, ws_drain, ids)
    };
    if !ws_drain_ref.is_null() {
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, ws_drain_ref, conn_id) };
    }
    for req_id in req_ids {
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, cb_ref, req_id) };
    }
}

pub(crate) fn handle_disconnect(shared: &Rc<RefCell<SharedState>>, conn_id: u32) {
    let (env, aborted_ref, aborted_ids, ws_close_ref, tunnel_close_ref, h2_tunnel_ids) = {
        let mut st = shared.borrow_mut();
        let mut ids = Vec::new();
        let mut h2_tuns = Vec::new();
        let mut had_ws = false;
        let mut had_tunnel = false;
        if let Some(mut conn) = st.conns.remove(conn_id) {
            had_ws = conn.ws.is_some();
            if had_ws {
                st.ws_pubsub.unsubscribe_all(conn_id);
            }
            had_tunnel = conn.tunnel;
            let mut req_ids = Vec::new();
            conn.drain_req_ids(&mut req_ids);
            if let Some(h2) = conn.h2.take() {
                req_ids.extend(h2.active_streams.into_values());
                for tid in h2.tunnel_streams.into_values() {
                    st.h2_tunnels.remove(&tid);
                    h2_tuns.push(tid);
                }
            }
            for req_id in req_ids {
                if st.remove_pending(req_id).is_some() {
                    ids.push(req_id);
                }
            }
        }
        let ws_ref = if had_ws {
            st.on_ws_close_ref
        } else {
            std::ptr::null_mut()
        };
        let tun_ref = if had_tunnel || !h2_tuns.is_empty() {
            st.on_tunnel_close_ref
        } else {
            std::ptr::null_mut()
        };
        (st.raw_env, st.on_aborted_ref, ids, ws_ref, tun_ref, h2_tuns)
    };
    if !aborted_ref.is_null() {
        for req_id in aborted_ids {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_u32(env, aborted_ref, req_id) };
        }
    }
    if !ws_close_ref.is_null() {
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_ws_close(env, ws_close_ref, conn_id, 1006, "") };
    }
    if !tunnel_close_ref.is_null() {
        if h2_tunnel_ids.is_empty() {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_u32(env, tunnel_close_ref, conn_id) };
        } else {
            for tid in h2_tunnel_ids {
                // SAFETY: Event-loop thread with `shared` unborrowed.
                unsafe { crate::callbacks::call_js_u32(env, tunnel_close_ref, tid) };
            }
        }
    }
}

pub(crate) fn refuse_h1(
    st: &mut SharedState,
    conn_id: u32,
    tpl: u32,
    body: &[u8],
    write_buf: &mut Vec<u8>,
    consumed: usize,
) -> ConnAction {
    let (sec, date_text) = date::now_cached();
    let has_pending = st.conns.get_mut(conn_id).is_some_and(|c| !c.is_empty());
    if has_pending {
        // Park behind earlier unanswered pipelined requests to preserve FIFO order.
        let mut frame = Vec::with_capacity(160 + body.len());
        st.templates
            .write_prepared_at(tpl, sec, &date_text, body, &mut frame);
        let conn = st.conns.ensure(conn_id);
        conn.refuse_input = true;
        conn.push_parked(frame, true);
        ConnAction::Continue { consumed }
    } else {
        st.templates
            .write_prepared_at(tpl, sec, &date_text, body, write_buf);
        st.conns.ensure(conn_id).refuse_input = true;
        ConnAction::CloseAfterWrite { consumed }
    }
}
