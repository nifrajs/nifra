//! Connection writable, disconnect, and HTTP/1.1 refusal helpers for `H1Callbacks`.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::date;
use nifra_io2::ConnAction;

use crate::batch::SharedState;

pub(crate) fn handle_writable(shared: &Rc<RefCell<SharedState>>, conn_id: u32) {
    let (env, ws_drain_ref, tunnel_drain_ref, h2_ws_ids, h2_tunnel_ids, req_ids) = {
        let mut st = shared.borrow_mut();
        let (env, cb_ref, ws_drain_cb, tun_drain_cb) = (
            st.raw_env,
            st.on_writable_ref,
            st.on_ws_drain_ref,
            st.on_tunnel_drain_ref,
        );
        let mut ws_drain = std::ptr::null_mut();
        let mut tun_drain = std::ptr::null_mut();
        let mut h2_ws = Vec::new();
        let mut h2_tuns = Vec::new();
        let mut ids = Vec::new();
        if let Some(conn) = st.conns.get_mut(conn_id) {
            if conn.ws.is_some() {
                ws_drain = ws_drain_cb;
            } else if conn.tunnel {
                tun_drain = tun_drain_cb;
            } else if let Some(h2) = conn.h2.as_ref() {
                // Skip streams blocked on HTTP/2 flow-control windows; they wake on take_drained().
                if !cb_ref.is_null() {
                    ids.extend(
                        h2.active_streams
                            .iter()
                            .filter(|(sid, _)| !h2.flow_blocked.contains(*sid))
                            .map(|(_, &rid)| rid),
                    );
                }
                if !ws_drain_cb.is_null() {
                    h2_ws.extend(
                        h2.ws_streams
                            .iter()
                            .filter(|(sid, _)| !h2.flow_blocked.contains(*sid))
                            .map(|(_, &(ws_id, _))| ws_id),
                    );
                }
                if !tun_drain_cb.is_null() {
                    h2_tuns.extend(
                        h2.tunnel_streams
                            .iter()
                            .filter(|(sid, _)| !h2.flow_blocked.contains(*sid))
                            .map(|(_, &tid)| tid),
                    );
                }
            } else if !cb_ref.is_null() {
                if let Some(id) = conn.front_req_id() {
                    ids.push(id);
                }
            }
        }
        (env, ws_drain, tun_drain, h2_ws, h2_tuns, ids)
    };
    if !ws_drain_ref.is_null() {
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, ws_drain_ref, conn_id) };
    }
    for ws_id in h2_ws_ids {
        let (env, drain_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_ws_drain_ref)
        };
        if drain_ref.is_null() {
            break;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, drain_ref, ws_id) };
    }
    if !tunnel_drain_ref.is_null() {
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, tunnel_drain_ref, conn_id) };
    }
    for tid in h2_tunnel_ids {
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
    for req_id in req_ids {
        let (env, cb_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_writable_ref)
        };
        if cb_ref.is_null() {
            break;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, cb_ref, req_id) };
    }
}

fn remove_conn_and_drain(
    st: &mut SharedState,
    conn_id: u32,
) -> (bool, bool, Vec<u32>, Vec<u32>, Vec<u32>) {
    let mut aborted = Vec::new();
    let mut h2_tuns = Vec::new();
    let mut h2_ws_ids = Vec::new();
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
            for (ws_id, _) in h2.ws_streams.into_values() {
                st.h2_ws.remove(&ws_id);
                st.ws_pubsub.unsubscribe_all(ws_id);
                h2_ws_ids.push(ws_id);
            }
        }
        for req_id in req_ids {
            invalidate_batch_req(st, req_id);
            if st.remove_pending(req_id).is_some() {
                aborted.push(req_id);
            }
        }
    }
    (had_ws, had_tunnel, aborted, h2_tuns, h2_ws_ids)
}

/// Remove a connection's metadata and queue abort notifications for any still-pending sibling
/// requests (and invalidate any undispatched batch rows for them) plus closed H2 tunnels/WS.
pub(crate) fn abort_conn_siblings(st: &mut SharedState, conn_id: u32) {
    let (_, _, aborted, h2_tuns, h2_ws_ids) = remove_conn_and_drain(st, conn_id);
    st.deferred_aborts.extend(aborted);
    st.deferred_tunnel_closes.extend(h2_tuns);
    for ws_id in h2_ws_ids {
        st.deferred_ws_closes.push((ws_id, 1006, String::new()));
    }
}

/// Zero out an undispatched inbound batch row's `req_id` if it has not been handed to JS yet.
pub(crate) fn invalidate_batch_req(st: &mut SharedState, req_id: u32) {
    let count = st.batch_count.max(st.dispatching_batch_count);
    if count == 0 {
        return;
    }
    // SAFETY: Single-threaded event loop; `count` is bounded by `in_meta` capacity.
    unsafe {
        let meta = st.in_meta.as_u32_mut();
        for i in 0..count {
            let base = i * nifra_http2::abi::IN_SLOT_U32S;
            if meta[base] == req_id {
                meta[base] = 0;
            }
        }
    }
}

pub(crate) fn handle_disconnect(shared: &Rc<RefCell<SharedState>>, conn_id: u32) {
    let (had_ws, had_tunnel, aborted_ids, h2_tunnel_ids, h2_ws_ids) =
        remove_conn_and_drain(&mut shared.borrow_mut(), conn_id);
    for req_id in aborted_ids {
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
    if had_ws {
        let (env, ws_close_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_ws_close_ref)
        };
        if !ws_close_ref.is_null() {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_ws_close(env, ws_close_ref, conn_id, 1006, "") };
        }
    }
    for ws_id in h2_ws_ids {
        let (env, ws_close_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_ws_close_ref)
        };
        if ws_close_ref.is_null() {
            break;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_ws_close(env, ws_close_ref, ws_id, 1006, "") };
    }
    if had_tunnel || !h2_tunnel_ids.is_empty() {
        if h2_tunnel_ids.is_empty() {
            let (env, tunnel_close_ref) = {
                let st = shared.borrow();
                (st.raw_env, st.on_tunnel_close_ref)
            };
            if !tunnel_close_ref.is_null() {
                // SAFETY: Event-loop thread with `shared` unborrowed.
                unsafe { crate::callbacks::call_js_u32(env, tunnel_close_ref, conn_id) };
            }
        } else {
            for tid in h2_tunnel_ids {
                let (env, tunnel_close_ref) = {
                    let st = shared.borrow();
                    (st.raw_env, st.on_tunnel_close_ref)
                };
                if tunnel_close_ref.is_null() {
                    break;
                }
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
        ConnAction::RefusePending { consumed }
    } else {
        st.templates
            .write_prepared_at(tpl, sec, &date_text, body, write_buf);
        st.conns.ensure(conn_id).refuse_input = true;
        ConnAction::RefuseAfterWrite { consumed }
    }
}
