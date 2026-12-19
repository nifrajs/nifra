//! Minimal N-API callback invocation helpers for Node.js's main event-loop thread.

use napi::sys;

/// Invoke a JS callback `cb_ref(value: number)` inside a fresh handle scope using
/// `napi_make_callback` so microtasks and `process.nextTick` drain immediately on return.
///
/// # Safety
/// Must be called on the Node.js event-loop thread with live `raw_env` and `cb_ref`.
pub(crate) unsafe fn call_js_u32(raw_env: sys::napi_env, cb_ref: sys::napi_ref, value: u32) {
    if cb_ref.is_null() {
        return;
    }
    let mut scope = std::ptr::null_mut();
    // SAFETY: Caller guarantees valid `raw_env` on the JS thread.
    if unsafe { sys::napi_open_handle_scope(raw_env, &mut scope) } != sys::Status::napi_ok {
        return;
    }
    let mut cb = std::ptr::null_mut();
    let mut arg0 = std::ptr::null_mut();
    let mut global = std::ptr::null_mut();
    // SAFETY: All N-API handles live inside `scope`.
    let ready = unsafe {
        sys::napi_get_reference_value(raw_env, cb_ref, &mut cb) == sys::Status::napi_ok
            && sys::napi_create_uint32(raw_env, value, &mut arg0) == sys::Status::napi_ok
            && sys::napi_get_global(raw_env, &mut global) == sys::Status::napi_ok
    };
    if ready {
        let args = [arg0];
        // SAFETY: `global` is an object receiver and `cb` is a JS function.
        unsafe { invoke_and_forward_exception(raw_env, global, cb, &args) };
    }
    // SAFETY: Closes the handle scope opened above.
    let _ = unsafe { sys::napi_close_handle_scope(raw_env, scope) };
}

/// Invoke `onWsMessage(wsId, isBinary, payloadBuffer)` on Node's event-loop thread.
///
/// # Safety
/// Must be called on the Node.js event-loop thread with live `raw_env` and `cb_ref`.
pub(crate) unsafe fn call_js_ws_message(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    ws_id: u32,
    is_binary: bool,
    payload: &[u8],
) {
    if cb_ref.is_null() {
        return;
    }
    let mut scope = std::ptr::null_mut();
    // SAFETY: Valid `raw_env` on JS thread.
    if unsafe { sys::napi_open_handle_scope(raw_env, &mut scope) } != sys::Status::napi_ok {
        return;
    }
    let mut cb = std::ptr::null_mut();
    let mut global = std::ptr::null_mut();
    let mut a0 = std::ptr::null_mut();
    let mut a1 = std::ptr::null_mut();
    let mut a2 = std::ptr::null_mut();
    let mut buf_data = std::ptr::null_mut();
    // SAFETY: All N-API handles live inside `scope`.
    let ready = unsafe {
        sys::napi_get_reference_value(raw_env, cb_ref, &mut cb) == sys::Status::napi_ok
            && sys::napi_get_global(raw_env, &mut global) == sys::Status::napi_ok
            && sys::napi_create_uint32(raw_env, ws_id, &mut a0) == sys::Status::napi_ok
            && sys::napi_get_boolean(raw_env, is_binary, &mut a1) == sys::Status::napi_ok
            && sys::napi_create_buffer_copy(
                raw_env,
                payload.len(),
                payload.as_ptr().cast(),
                &mut buf_data,
                &mut a2,
            ) == sys::Status::napi_ok
    };
    if ready {
        let args = [a0, a1, a2];
        // SAFETY: `global` and `cb` are valid handles in `scope`.
        unsafe { invoke_and_forward_exception(raw_env, global, cb, &args) };
    }
    // SAFETY: Closes handle scope opened above.
    let _ = unsafe { sys::napi_close_handle_scope(raw_env, scope) };
}

/// Invoke `onWsClose(wsId, code, reason)` on Node's event-loop thread.
///
/// # Safety
/// Must be called on the Node.js event-loop thread with live `raw_env` and `cb_ref`.
pub(crate) unsafe fn call_js_ws_close(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    ws_id: u32,
    code: u16,
    reason: &str,
) {
    if cb_ref.is_null() {
        return;
    }
    let mut scope = std::ptr::null_mut();
    // SAFETY: Valid `raw_env` on JS thread.
    if unsafe { sys::napi_open_handle_scope(raw_env, &mut scope) } != sys::Status::napi_ok {
        return;
    }
    let mut cb = std::ptr::null_mut();
    let mut global = std::ptr::null_mut();
    let mut a0 = std::ptr::null_mut();
    let mut a1 = std::ptr::null_mut();
    let mut a2 = std::ptr::null_mut();
    // SAFETY: All N-API handles live inside `scope`.
    let ready = unsafe {
        sys::napi_get_reference_value(raw_env, cb_ref, &mut cb) == sys::Status::napi_ok
            && sys::napi_get_global(raw_env, &mut global) == sys::Status::napi_ok
            && sys::napi_create_uint32(raw_env, ws_id, &mut a0) == sys::Status::napi_ok
            && sys::napi_create_uint32(raw_env, u32::from(code), &mut a1) == sys::Status::napi_ok
            && sys::napi_create_string_utf8(raw_env, reason.as_ptr().cast(), reason.len(), &mut a2)
                == sys::Status::napi_ok
    };
    if ready {
        let args = [a0, a1, a2];
        // SAFETY: `global` and `cb` are valid handles in `scope`.
        unsafe { invoke_and_forward_exception(raw_env, global, cb, &args) };
    }
    // SAFETY: Closes handle scope opened above.
    let _ = unsafe { sys::napi_close_handle_scope(raw_env, scope) };
}

/// Invoke `onTunnelData(connId, chunkBuffer)` on Node's event-loop thread.
///
/// # Safety
/// Must be called on the Node.js event-loop thread with live `raw_env` and `cb_ref`.
pub(crate) unsafe fn call_js_tunnel_data(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    conn_id: u32,
    payload: &[u8],
) {
    if cb_ref.is_null() {
        return;
    }
    let mut scope = std::ptr::null_mut();
    // SAFETY: Valid `raw_env` on JS thread.
    if unsafe { sys::napi_open_handle_scope(raw_env, &mut scope) } != sys::Status::napi_ok {
        return;
    }
    let mut cb = std::ptr::null_mut();
    let mut global = std::ptr::null_mut();
    let mut a0 = std::ptr::null_mut();
    let mut a1 = std::ptr::null_mut();
    let mut buf_data = std::ptr::null_mut();
    // SAFETY: All N-API handles live inside `scope`.
    let ready = unsafe {
        sys::napi_get_reference_value(raw_env, cb_ref, &mut cb) == sys::Status::napi_ok
            && sys::napi_get_global(raw_env, &mut global) == sys::Status::napi_ok
            && sys::napi_create_uint32(raw_env, conn_id, &mut a0) == sys::Status::napi_ok
            && sys::napi_create_buffer_copy(
                raw_env,
                payload.len(),
                payload.as_ptr().cast(),
                &mut buf_data,
                &mut a1,
            ) == sys::Status::napi_ok
    };
    if ready {
        let args = [a0, a1];
        // SAFETY: `global` and `cb` are valid handles in `scope`.
        unsafe { invoke_and_forward_exception(raw_env, global, cb, &args) };
    }
    // SAFETY: Closes handle scope opened above.
    let _ = unsafe { sys::napi_close_handle_scope(raw_env, scope) };
}

unsafe fn invoke_and_forward_exception(
    raw_env: sys::napi_env,
    global: sys::napi_value,
    cb: sys::napi_value,
    args: &[sys::napi_value],
) {
    // SAFETY: Caller guarantees valid handles inside an open handle scope.
    let status = unsafe {
        sys::napi_make_callback(
            raw_env,
            std::ptr::null_mut(),
            global,
            cb,
            args.len(),
            args.as_ptr(),
            std::ptr::null_mut(),
        )
    };
    if status == sys::Status::napi_pending_exception {
        let mut exc = std::ptr::null_mut();
        // SAFETY: Forward uncaught exceptions out of libuv callbacks to Node.
        unsafe {
            if sys::napi_get_and_clear_last_exception(raw_env, &mut exc) == sys::Status::napi_ok {
                let _ = sys::napi_fatal_exception(raw_env, exc);
            }
        }
    }
}

pub(crate) fn delete_cb_ref(raw_env: sys::napi_env, slot: &mut sys::napi_ref) {
    if !slot.is_null() {
        let r = std::mem::replace(slot, std::ptr::null_mut());
        // SAFETY: Deleting a reference created in `raw_env`.
        unsafe {
            let _ = sys::napi_delete_reference(raw_env, r);
        }
    }
}

pub(crate) fn replace_cb_ref(
    env: napi::Env,
    slot: &mut sys::napi_ref,
    cb: Option<napi::JsFunction>,
) -> napi::Result<()> {
    use napi::NapiRaw;
    delete_cb_ref(env.raw(), slot);
    if let Some(func) = cb {
        let mut new_ref = std::ptr::null_mut();
        // SAFETY: Retaining a reference to `func` in `env`.
        let rc = unsafe { sys::napi_create_reference(env.raw(), func.raw(), 1, &mut new_ref) };
        if rc != sys::Status::napi_ok {
            return Err(napi::Error::from_reason("failed to ref stream callback"));
        }
        *slot = new_ref;
    }
    Ok(())
}
