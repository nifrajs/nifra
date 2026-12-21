//! Minimal N-API callback invocation helpers for Node.js's main event-loop thread.

use napi::sys;

/// Open a fresh handle scope, resolve `cb_ref` and `global`, build `N` JS args via `build_args`,
/// invoke the callback with `napi_make_callback`, and close the scope.
///
/// # Safety
/// Must be called on the Node.js event-loop thread with live `raw_env` and `cb_ref`.
unsafe fn call_js_with_args<const N: usize>(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    build_args: impl FnOnce(sys::napi_env) -> Option<[sys::napi_value; N]>,
) {
    if cb_ref.is_null() {
        return;
    }
    let mut scope = std::ptr::null_mut();
    // SAFETY: Caller guarantees valid `raw_env` on the JS thread.
    if unsafe { sys::napi_open_handle_scope(raw_env, &mut scope) } != sys::Status::napi_ok {
        return;
    }
    let mut cb = std::ptr::null_mut();
    let mut global = std::ptr::null_mut();
    // SAFETY: All N-API handles live inside `scope`.
    let ready = unsafe {
        sys::napi_get_reference_value(raw_env, cb_ref, &mut cb) == sys::Status::napi_ok
            && sys::napi_get_global(raw_env, &mut global) == sys::Status::napi_ok
    };
    if ready {
        if let Some(args) = build_args(raw_env) {
            // SAFETY: `global` is an object receiver and `cb` is a JS function in `scope`.
            unsafe { invoke_and_forward_exception(raw_env, global, cb, &args) };
        }
    }
    // SAFETY: Closes the handle scope opened above.
    let _ = unsafe { sys::napi_close_handle_scope(raw_env, scope) };
}

/// Invoke a JS callback `cb_ref(value: number)` inside a fresh handle scope.
///
/// # Safety
/// Must be called on the Node.js event-loop thread with live `raw_env` and `cb_ref`.
pub(crate) unsafe fn call_js_u32(raw_env: sys::napi_env, cb_ref: sys::napi_ref, value: u32) {
    // SAFETY: Caller guarantees valid `raw_env` and `cb_ref` on the JS thread.
    unsafe {
        call_js_with_args(raw_env, cb_ref, |env| {
            let mut a0 = std::ptr::null_mut();
            (sys::napi_create_uint32(env, value, &mut a0) == sys::Status::napi_ok).then_some([a0])
        });
    }
}

unsafe fn napi_u32(env: sys::napi_env, v: u32) -> Option<sys::napi_value> {
    let mut out = std::ptr::null_mut();
    // SAFETY: Caller guarantees valid `env` inside an open handle scope.
    (unsafe { sys::napi_create_uint32(env, v, &mut out) } == sys::Status::napi_ok).then_some(out)
}

unsafe fn napi_bool(env: sys::napi_env, v: bool) -> Option<sys::napi_value> {
    let mut out = std::ptr::null_mut();
    // SAFETY: Caller guarantees valid `env` inside an open handle scope.
    (unsafe { sys::napi_get_boolean(env, v, &mut out) } == sys::Status::napi_ok).then_some(out)
}

unsafe fn napi_buf(env: sys::napi_env, bytes: &[u8]) -> Option<sys::napi_value> {
    let mut out = std::ptr::null_mut();
    let mut data = std::ptr::null_mut();
    // SAFETY: Caller guarantees valid `env` inside an open handle scope; `bytes` is readable.
    let rc = unsafe {
        sys::napi_create_buffer_copy(env, bytes.len(), bytes.as_ptr().cast(), &mut data, &mut out)
    };
    (rc == sys::Status::napi_ok).then_some(out)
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
    // SAFETY: Caller guarantees valid `raw_env` and `cb_ref` on the JS thread.
    unsafe {
        call_js_with_args(raw_env, cb_ref, |env| {
            Some([
                napi_u32(env, ws_id)?,
                napi_bool(env, is_binary)?,
                napi_buf(env, payload)?,
            ])
        });
    }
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
    // SAFETY: Caller guarantees valid `raw_env` and `cb_ref` on the JS thread.
    unsafe {
        call_js_with_args(raw_env, cb_ref, |env| {
            let mut a2 = std::ptr::null_mut();
            let rc =
                sys::napi_create_string_utf8(env, reason.as_ptr().cast(), reason.len(), &mut a2);
            (rc == sys::Status::napi_ok).then_some(())?;
            Some([napi_u32(env, ws_id)?, napi_u32(env, u32::from(code))?, a2])
        });
    }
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
    // SAFETY: Caller guarantees valid `raw_env` and `cb_ref` on the JS thread.
    unsafe {
        call_js_with_args(raw_env, cb_ref, |env| {
            Some([napi_u32(env, conn_id)?, napi_buf(env, payload)?])
        });
    }
}

/// Invoke `onReqBody(reqId, chunkBuffer, isLast)` on Node's event-loop thread.
///
/// # Safety
/// Must be called on the Node.js event-loop thread with live `raw_env` and `cb_ref`.
pub(crate) unsafe fn call_js_req_body(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    req_id: u32,
    chunk: &[u8],
    is_last: bool,
) {
    // SAFETY: Caller guarantees valid `raw_env` and `cb_ref` on the JS thread.
    unsafe {
        call_js_with_args(raw_env, cb_ref, |env| {
            Some([
                napi_u32(env, req_id)?,
                napi_buf(env, chunk)?,
                napi_bool(env, is_last)?,
            ])
        });
    }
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

type CleanupPayload = (nifra_io2::UvServer, std::rc::Rc<std::cell::Cell<bool>>);

/// N-API environment cleanup hook ensuring libuv handles are closed if Node exits
/// or a Worker terminates without calling `Engine2Server::close()`.
pub(crate) struct EnvCleanupHook {
    raw_env: sys::napi_env,
    arg: *mut std::ffi::c_void,
    fired: std::rc::Rc<std::cell::Cell<bool>>,
}

impl EnvCleanupHook {
    pub(crate) fn register(raw_env: sys::napi_env, server: &nifra_io2::UvServer) -> Self {
        let fired = std::rc::Rc::new(std::cell::Cell::new(false));
        let payload: CleanupPayload = (server.clone(), std::rc::Rc::clone(&fired));
        let arg = Box::into_raw(Box::new(payload)).cast::<std::ffi::c_void>();
        // SAFETY: Registers `on_env_cleanup` on `raw_env` with a heap-owned `CleanupPayload`.
        let status = unsafe { sys::napi_add_env_cleanup_hook(raw_env, Some(on_env_cleanup), arg) };
        if status != sys::Status::napi_ok {
            // SAFETY: Hook registration failed; reclaim `arg` immediately.
            unsafe { drop(Box::from_raw(arg.cast::<CleanupPayload>())) };
            return Self {
                raw_env,
                arg: std::ptr::null_mut(),
                fired,
            };
        }
        Self {
            raw_env,
            arg,
            fired,
        }
    }

    pub(crate) fn disarm(&mut self) {
        if self.arg.is_null() {
            return;
        }
        let arg = std::mem::replace(&mut self.arg, std::ptr::null_mut());
        if self.fired.get() {
            return;
        }
        // SAFETY: Hook has not fired; remove it and reclaim `CleanupPayload`.
        unsafe {
            let _ = sys::napi_remove_env_cleanup_hook(self.raw_env, Some(on_env_cleanup), arg);
            drop(Box::from_raw(arg.cast::<CleanupPayload>()));
        }
    }
}

impl Drop for EnvCleanupHook {
    fn drop(&mut self) {
        self.disarm();
    }
}

unsafe extern "C" fn on_env_cleanup(arg: *mut std::ffi::c_void) {
    if arg.is_null() {
        return;
    }
    // SAFETY: `arg` was created by `EnvCleanupHook::register` and is reclaimed once here.
    let (server, fired) = *unsafe { Box::from_raw(arg.cast::<CleanupPayload>()) };
    fired.set(true);
    server.close_all();
}
