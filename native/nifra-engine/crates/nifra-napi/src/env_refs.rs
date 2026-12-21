//! N-API reference lifecycle, environment cleanup callback, and server shutdown helpers.

use super::*;

pub(crate) struct EnvCleanupContext {
    pub(crate) server: UvServer,
    pub(crate) shared: Rc<RefCell<UvHttpShared>>,
    pub(crate) closed: Rc<Cell<bool>>,
    pub(crate) cleanup_slot: Rc<Cell<*mut EnvCleanupContext>>,
}

#[inline(always)]
pub(crate) fn clear_napi_ref(raw_env: sys::napi_env, slot: &mut sys::napi_ref) {
    let r = std::mem::replace(slot, std::ptr::null_mut());
    if !r.is_null() {
        // SAFETY: `r` was created via `napi_create_reference` on `raw_env` and nulled out above.
        unsafe {
            let _ = sys::napi_delete_reference(raw_env, r);
        }
    }
}

#[inline(always)]
pub(crate) fn replace_napi_ref(
    env: &Env,
    raw_env: sys::napi_env,
    slot: &mut sys::napi_ref,
    cb: Option<JsFunction>,
    err_msg: &str,
) -> Result<()> {
    clear_napi_ref(raw_env, slot);
    if let Some(cb) = cb {
        let mut r = std::ptr::null_mut();
        // SAFETY: `env` and `cb` are valid N-API handles for the current JS call.
        if unsafe { sys::napi_create_reference(env.raw(), cb.raw(), 1, &mut r) }
            != sys::Status::napi_ok
        {
            return Err(Error::new(Status::GenericFailure, err_msg));
        }
        *slot = r;
    }
    Ok(())
}

#[inline(always)]
pub(crate) fn with_ws_state_mut(
    st: &mut UvHttpShared,
    socket_id: u32,
    f: impl FnOnce(&mut WsConnState),
) -> bool {
    if socket_id >= H2_WS_ID_BIT {
        let Some(&(cid, sid)) = st.h2_ws_map.get(&socket_id) else {
            return false;
        };
        let Some((_, ws)) = st
            .conn_meta
            .get_mut(cid)
            .and_then(|s| s.h2_ws.get_mut(&sid))
        else {
            return false;
        };
        f(ws);
        true
    } else if let Some(ws) = st
        .conn_meta
        .get_mut(socket_id)
        .and_then(|s| s.ws.as_deref_mut())
    {
        f(ws);
        true
    } else {
        false
    }
}

pub(crate) fn shutdown_uv_server(
    server: &UvServer,
    shared: &Rc<RefCell<UvHttpShared>>,
    closed: &Cell<bool>,
) {
    if closed.get() {
        return;
    }
    closed.set(true);
    server.close_all();
    let mut st = shared.borrow_mut();
    let st = &mut *st;
    let raw_env = st.raw_env;
    for slot in [
        &mut st.on_batch_ref,
        &mut st.on_writable_ref,
        &mut st.on_aborted_ref,
        &mut st.on_req_body_ref,
        &mut st.on_ws_open_ref,
        &mut st.on_ws_message_ref,
        &mut st.on_ws_close_ref,
        &mut st.on_ws_drain_ref,
        &mut st.on_connect_data_ref,
        &mut st.on_connect_end_ref,
        &mut st.on_connect_drain_ref,
    ] {
        clear_napi_ref(raw_env, slot);
    }
    st.ws_topics.clear();
    st.h2_ws_map.clear();
    st.tunnel_map.clear();
    st.pending.clear();
    st.conn_meta.clear_all();
}

pub(crate) unsafe extern "C" fn on_env_cleanup(arg: *mut c_void) {
    if arg.is_null() {
        return;
    }
    let ctx = Box::from_raw(arg as *mut EnvCleanupContext);
    ctx.cleanup_slot.set(std::ptr::null_mut());
    shutdown_uv_server(&ctx.server, &ctx.shared, &ctx.closed);
}
