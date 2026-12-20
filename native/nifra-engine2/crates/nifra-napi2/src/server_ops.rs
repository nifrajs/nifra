//! Extracted request-inspection, template/route registration, TLS, and shutdown helpers for `Engine2Server`.

use std::cell::RefCell;
use std::rc::Rc;

use napi::bindgen_prelude::*;
use nifra_http2::h1::{collect_headers_block, find_header_value};
use nifra_io2::UvServer;

use crate::batch::SharedState;
use crate::callbacks::{call_js_u32, delete_cb_ref};
use crate::tls::{to_tls_input, TlsServerOptions, TlsSniOptions};

pub(crate) fn fire_deferred_aborts(shared: &Rc<RefCell<SharedState>>) {
    let ids = {
        let mut st = shared.borrow_mut();
        if st.deferred_aborts.is_empty() {
            return;
        }
        std::mem::take(&mut st.deferred_aborts)
    };
    for id in ids {
        let (env, aborted_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_aborted_ref)
        };
        if aborted_ref.is_null() {
            return;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { call_js_u32(env, aborted_ref, id) };
    }
}

pub(crate) fn fire_deferred_ws_closes(shared: &Rc<RefCell<SharedState>>) {
    let closes = {
        let mut st = shared.borrow_mut();
        if st.deferred_ws_closes.is_empty() {
            return;
        }
        std::mem::take(&mut st.deferred_ws_closes)
    };
    for (ws_id, code, reason) in closes {
        let (env, close_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_ws_close_ref)
        };
        if close_ref.is_null() {
            return;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { crate::callbacks::call_js_ws_close(env, close_ref, ws_id, code, &reason) };
    }
}

pub(crate) fn fire_deferred_tunnel_closes(shared: &Rc<RefCell<SharedState>>) {
    let ids = {
        let mut st = shared.borrow_mut();
        if st.deferred_tunnel_closes.is_empty() {
            return;
        }
        std::mem::take(&mut st.deferred_tunnel_closes)
    };
    for tid in ids {
        let (env, close_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_tunnel_close_ref)
        };
        if close_ref.is_null() {
            return;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { call_js_u32(env, close_ref, tid) };
    }
}

pub(crate) fn fire_deferred_writables(shared: &Rc<RefCell<SharedState>>) {
    let ids = {
        let mut st = shared.borrow_mut();
        if st.deferred_writables.is_empty() {
            return;
        }
        std::mem::take(&mut st.deferred_writables)
    };
    for id in ids {
        let (env, writable_ref) = {
            let st = shared.borrow();
            (st.raw_env, st.on_writable_ref)
        };
        if writable_ref.is_null() {
            return;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { call_js_u32(env, writable_ref, id) };
    }
}

pub(crate) fn register_template(st: &mut SharedState, status: u32, headers: &[String]) -> u32 {
    let mut pairs = Vec::with_capacity(headers.len() / 2);
    for [k, v] in headers.as_chunks::<2>().0 {
        pairs.push((k.as_str(), v.as_str()));
    }
    st.templates.register(status as u16, &pairs)
}

pub(crate) fn get_header(st: &SharedState, req_id: u32, name: &str) -> Option<String> {
    let pending = st.pending.get(req_id)?;
    let raw = pending.raw_head.as_bytes(&st.batch_heads);
    let val = find_header_value(raw, name)?;
    Some(val.iter().map(|&b| char::from(b)).collect())
}

pub(crate) fn get_headers(st: &SharedState, req_id: u32) -> String {
    let Some(pending) = st.pending.get(req_id) else {
        return String::new();
    };
    collect_headers_block(pending.raw_head.as_bytes(&st.batch_heads))
}

pub(crate) fn get_body(st: &mut SharedState, req_id: u32) -> Option<Buffer> {
    let body = st.pending.get_mut(req_id)?.cold.as_mut()?.body.take()?;
    Some(Buffer::from(body))
}

pub(crate) fn get_trailers(st: &SharedState, req_id: u32) -> Vec<String> {
    let Some(trailers) = st
        .pending
        .get(req_id)
        .and_then(|p| p.cold.as_ref())
        .and_then(|c| c.req_trailers.as_ref())
    else {
        return Vec::new();
    };
    let mut flat = Vec::with_capacity(trailers.len() * 2);
    for (k, v) in trailers {
        flat.push(k.clone());
        flat.push(v.clone());
    }
    flat
}

pub(crate) fn set_response_trailers(
    st: &mut SharedState,
    req_id: u32,
    flat_trailers: &[String],
) -> bool {
    let Some(pending) = st.pending.get_mut(req_id) else {
        return false;
    };
    if pending.h2_stream_id().is_none() {
        return false;
    }
    let mut pairs = Vec::with_capacity(flat_trailers.len() / 2);
    for [k, v] in flat_trailers.as_chunks::<2>().0 {
        let name = k.to_ascii_lowercase();
        if !name.is_empty() && !name.starts_with(':') {
            pairs.push((name, v.clone()));
        }
    }
    if let Some(cold) = pending.cold.as_mut() {
        cold.res_trailers = Some(pairs);
        true
    } else {
        false
    }
}

pub(crate) fn get_method(st: &SharedState, req_id: u32) -> Option<String> {
    st.pending
        .get(req_id)?
        .cold
        .as_ref()?
        .custom_method
        .as_deref()
        .map(str::to_owned)
}

pub(crate) fn get_peer_certs(
    server: &UvServer,
    st: &SharedState,
    req_id: u32,
) -> Option<Vec<Buffer>> {
    let conn_id = st.pending.get(req_id)?.conn_id;
    let chain = server.peer_certificates_der(conn_id)?;
    Some(chain.into_iter().map(Buffer::from).collect())
}

pub(crate) fn get_remote_address(
    server: &UvServer,
    st: &SharedState,
    req_id: u32,
) -> Option<String> {
    let conn_id = st.pending.get(req_id)?.conn_id;
    server.peer_addr(conn_id)
}

pub(crate) fn ws_get_peer_certs(
    server: &UvServer,
    st: &mut SharedState,
    ws_id: u32,
) -> Option<Vec<Buffer>> {
    let conn_id = if crate::ws::is_h2_ws_id(ws_id) {
        st.h2_ws.get(&ws_id)?.0
    } else {
        st.conns.get_mut(ws_id)?.ws.as_ref()?;
        ws_id
    };
    let chain = server.peer_certificates_der(conn_id)?;
    Some(chain.into_iter().map(Buffer::from).collect())
}

pub(crate) fn ws_get_remote_address(
    server: &UvServer,
    st: &mut SharedState,
    ws_id: u32,
) -> Option<String> {
    let conn_id = if crate::ws::is_h2_ws_id(ws_id) {
        st.h2_ws.get(&ws_id)?.0
    } else {
        st.conns.get_mut(ws_id)?.ws.as_ref()?;
        ws_id
    };
    server.peer_addr(conn_id)
}

pub(crate) fn reload_tls(
    server: &UvServer,
    st: &SharedState,
    tls: &TlsServerOptions,
) -> Result<()> {
    let holder = server
        .tls_holder()
        .ok_or_else(|| Error::from_reason("server is not running with TLS"))?;
    holder
        .reload(&to_tls_input(tls, st.http2_enabled))
        .map_err(|e| Error::from_reason(format!("TLS reload: {e}")))
}

pub(crate) fn add_server_name(server: &UvServer, entry: &TlsSniOptions) -> Result<()> {
    let holder = server
        .tls_holder()
        .ok_or_else(|| Error::from_reason("server is not running with TLS"))?;
    holder
        .add_server_name(
            &entry.server_name,
            entry.cert_pem.as_ref(),
            entry.key_pem.as_ref(),
        )
        .map_err(|e| Error::from_reason(format!("TLS addServerName: {e}")))
}

pub(crate) fn remove_server_name(server: &UvServer, server_name: &str) -> Result<bool> {
    let holder = server
        .tls_holder()
        .ok_or_else(|| Error::from_reason("server is not running with TLS"))?;
    Ok(holder.remove_server_name(server_name))
}

pub(crate) fn close_server_state(st: &mut SharedState) {
    st.pending.clear();
    st.conns.clear();
    st.ws_pubsub = crate::ws_pubsub::WsPubSub::default();
    st.h2_tunnels.clear();
    st.h2_ws.clear();
    st.pending_ws_drain.clear();
    st.batch_slice_pending = 0;
    let raw_env = st.raw_env;
    delete_cb_ref(raw_env, &mut st.on_batch_ref);
    delete_cb_ref(raw_env, &mut st.on_writable_ref);
    delete_cb_ref(raw_env, &mut st.on_aborted_ref);
    delete_cb_ref(raw_env, &mut st.on_ws_message_ref);
    delete_cb_ref(raw_env, &mut st.on_ws_close_ref);
    delete_cb_ref(raw_env, &mut st.on_ws_drain_ref);
    delete_cb_ref(raw_env, &mut st.on_tunnel_data_ref);
    delete_cb_ref(raw_env, &mut st.on_tunnel_close_ref);
    delete_cb_ref(raw_env, &mut st.on_tunnel_drain_ref);
    delete_cb_ref(raw_env, &mut st.on_tunnel_eof_ref);
    delete_cb_ref(raw_env, &mut st.on_req_body_ref);
}
