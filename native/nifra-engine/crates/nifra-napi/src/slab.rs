#![allow(unsafe_op_in_unsafe_fn)]
//! Shared memory slab backing zero-copy JS TypedArrays/Buffers and raw N-API callback trampolines.

use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::ffi::c_void;
use std::sync::Arc;

use napi::bindgen_prelude::*;
use napi::sys;

use nifra_ws::WsEvent;

pub(crate) const DEFAULT_IN_SLOTS: usize = 256;
pub(crate) const DEFAULT_OUT_SLOTS: usize = 256;
pub(crate) const DEFAULT_IN_DATA_BYTES: usize = 2 * 1024 * 1024;
pub(crate) const DEFAULT_OUT_DATA_BYTES: usize = 2 * 1024 * 1024;

pub(crate) struct SharedSlab {
    pub(crate) ptr: *mut u8,
    pub(crate) len: usize,
    align: usize,
}

// The slab is memory shared with JS typed arrays, all on the event-loop thread: `Arc` only shares
// ownership with the external buffer's finalizer, and the `&mut` views below alias that memory by
// design - callers take one view at a time and never hold it across a call into JS.
impl SharedSlab {
    #[allow(clippy::arc_with_non_send_sync)] // Shared only on the single Node.js event-loop thread; `Arc` lets external JS buffers keep the slab alive
    pub(crate) fn new(len: usize, align: usize) -> Arc<Self> {
        #[allow(clippy::expect_used)] // sizes and alignments are engine constants
        // nifra-allow(noUnwrapOrExpectInProd): `len` and `align` are validated engine slab constants
        let layout = Layout::from_size_align(len, align).expect("valid slab layout");
        // SAFETY: `layout` has non-zero size and valid power-of-two alignment.
        let ptr = unsafe { alloc_zeroed(layout) };
        if ptr.is_null() {
            std::alloc::handle_alloc_error(layout);
        }
        Arc::new(Self { ptr, len, align })
    }

    #[inline]
    #[allow(clippy::mut_from_ref)] // Single-threaded slab interior mutability; callers guarantee exclusive access
    pub(crate) unsafe fn as_bytes_mut(&self) -> &mut [u8] {
        std::slice::from_raw_parts_mut(self.ptr, self.len)
    }

    #[inline]
    pub(crate) unsafe fn as_bytes(&self) -> &[u8] {
        std::slice::from_raw_parts(self.ptr, self.len)
    }

    #[inline]
    #[allow(clippy::mut_from_ref)] // Single-threaded slab interior mutability; callers guarantee exclusive access
    pub(crate) unsafe fn as_u32_mut(&self) -> &mut [u32] {
        std::slice::from_raw_parts_mut(self.ptr.cast::<u32>(), self.len / 4)
    }

    #[inline]
    pub(crate) unsafe fn as_u32(&self) -> &[u32] {
        std::slice::from_raw_parts(self.ptr.cast::<u32>(), self.len / 4)
    }
}

impl Drop for SharedSlab {
    fn drop(&mut self) {
        #[allow(clippy::expect_used)] // the layout `new` already built
        // nifra-allow(noUnwrapOrExpectInProd): matches the exact `Layout` already constructed in `SharedSlab::new`
        let layout = Layout::from_size_align(self.len, self.align).expect("valid slab layout");
        // SAFETY: `self.ptr` was allocated with `alloc_zeroed(layout)` and is no longer aliased in `Drop`.
        unsafe { dealloc(self.ptr, layout) };
    }
}

unsafe extern "C" fn finalize_shared_slab(
    _env: sys::napi_env,
    _finalize_data: *mut c_void,
    finalize_hint: *mut c_void,
) {
    if !finalize_hint.is_null() {
        drop(Arc::from_raw(finalize_hint as *const SharedSlab));
    }
}

pub(crate) fn external_buffer(env: &Env, slab: &Arc<SharedSlab>) -> Result<sys::napi_value> {
    let hint = Arc::into_raw(Arc::clone(slab)) as *mut c_void;
    let mut out = std::ptr::null_mut();
    // SAFETY: `slab.ptr` is valid for `slab.len` bytes and kept alive by `hint` until `finalize_shared_slab` runs.
    let status = unsafe {
        sys::napi_create_external_buffer(
            env.raw(),
            slab.len,
            slab.ptr.cast(),
            Some(finalize_shared_slab),
            hint,
            &mut out,
        )
    };
    if status != sys::Status::napi_ok {
        // SAFETY: Registration failed, so `finalize_shared_slab` will never run and we reclaim the `Arc` once.
        unsafe { drop(Arc::from_raw(hint as *const SharedSlab)) };
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_create_external_buffer failed: {status}"),
        ));
    }
    Ok(out)
}

pub(crate) fn external_u32_array(env: &Env, slab: &Arc<SharedSlab>) -> Result<sys::napi_value> {
    let hint = Arc::into_raw(Arc::clone(slab)) as *mut c_void;
    let mut ab = std::ptr::null_mut();
    // SAFETY: `slab.ptr` is valid for `slab.len` bytes and kept alive by `hint` until `finalize_shared_slab` runs.
    let status = unsafe {
        sys::napi_create_external_arraybuffer(
            env.raw(),
            slab.ptr.cast(),
            slab.len,
            Some(finalize_shared_slab),
            hint,
            &mut ab,
        )
    };
    if status != sys::Status::napi_ok {
        // SAFETY: Registration failed, so `finalize_shared_slab` will never run and we reclaim the `Arc` once.
        unsafe { drop(Arc::from_raw(hint as *const SharedSlab)) };
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_create_external_arraybuffer failed: {status}"),
        ));
    }
    let mut ta = std::ptr::null_mut();
    // SAFETY: `ab` is a valid `ArrayBuffer` of `slab.len` bytes on the current N-API env.
    let status = unsafe {
        sys::napi_create_typedarray(
            env.raw(),
            TypedArrayType::Uint32.into(),
            slab.len / 4,
            ab,
            0,
            &mut ta,
        )
    };
    if status != sys::Status::napi_ok {
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_create_typedarray failed: {status}"),
        ));
    }
    Ok(ta)
}

pub(crate) unsafe fn call_js(
    env: sys::napi_env,
    _receiver: sys::napi_value,
    callback: sys::napi_value,
    args: &[sys::napi_value],
) {
    // `napi_make_callback` wants an object receiver; the callbacks never read `this`.
    let mut receiver = std::ptr::null_mut();
    if sys::napi_get_global(env, &mut receiver) != sys::Status::napi_ok {
        return;
    }
    // `napi_make_callback`, not `napi_call_function`: it opens the callback scope that drains the
    // microtask and `process.nextTick` queues when the call returns. Called from a libuv callback with
    // no JS above it, a promise continuation would otherwise wait for the next unrelated wake-up.
    let status = sys::napi_make_callback(
        env,
        std::ptr::null_mut(),
        receiver,
        callback,
        args.len(),
        args.as_ptr(),
        std::ptr::null_mut(),
    );
    if status == sys::Status::napi_pending_exception {
        // There is no JS stack above the libuv callback to receive this exception.
        let mut exception = std::ptr::null_mut();
        if sys::napi_get_and_clear_last_exception(env, &mut exception) == sys::Status::napi_ok {
            let _ = sys::napi_fatal_exception(env, exception);
        }
    }
}

pub(crate) unsafe fn call_js_u32(raw_env: sys::napi_env, cb_ref: sys::napi_ref, value: u32) {
    if cb_ref.is_null() {
        return;
    }
    let mut scope = std::ptr::null_mut();
    if sys::napi_open_handle_scope(raw_env, &mut scope) != sys::Status::napi_ok {
        return;
    }
    let mut cb = std::ptr::null_mut();
    let mut arg0 = std::ptr::null_mut();
    if sys::napi_get_reference_value(raw_env, cb_ref, &mut cb) == sys::Status::napi_ok
        && sys::napi_create_uint32(raw_env, value, &mut arg0) == sys::Status::napi_ok
    {
        call_js(raw_env, std::ptr::null_mut(), cb, &[arg0]);
    }
    let _ = sys::napi_close_handle_scope(raw_env, scope);
}

#[inline(always)]
pub(crate) unsafe fn with_napi_callback_u32(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    id: u32,
    f: impl FnOnce(sys::napi_value, sys::napi_value, sys::napi_value),
) {
    if cb_ref.is_null() {
        return;
    }
    let mut scope = std::ptr::null_mut();
    if sys::napi_open_handle_scope(raw_env, &mut scope) != sys::Status::napi_ok {
        return;
    }
    let mut cb = std::ptr::null_mut();
    let mut undef = std::ptr::null_mut();
    let mut arg0 = std::ptr::null_mut();
    if sys::napi_get_reference_value(raw_env, cb_ref, &mut cb) == sys::Status::napi_ok
        && sys::napi_get_undefined(raw_env, &mut undef) == sys::Status::napi_ok
        && sys::napi_create_uint32(raw_env, id, &mut arg0) == sys::Status::napi_ok
    {
        f(undef, cb, arg0);
    }
    let _ = sys::napi_close_handle_scope(raw_env, scope);
}

pub(crate) unsafe fn call_js_ws_message(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    socket_id: u32,
    event: &WsEvent,
) {
    with_napi_callback_u32(raw_env, cb_ref, socket_id, |undef, cb, arg0| {
        let mut arg1 = std::ptr::null_mut();
        let ok_val = match event {
            WsEvent::Text(text) => {
                sys::napi_create_string_utf8(raw_env, text.as_ptr().cast(), text.len(), &mut arg1)
                    == sys::Status::napi_ok
            }
            WsEvent::Binary(bytes) => {
                let mut data_ptr = std::ptr::null_mut();
                if sys::napi_create_arraybuffer(raw_env, bytes.len(), &mut data_ptr, &mut arg1)
                    == sys::Status::napi_ok
                {
                    if !bytes.is_empty() && !data_ptr.is_null() {
                        std::ptr::copy_nonoverlapping(bytes.as_ptr(), data_ptr.cast(), bytes.len());
                    }
                    true
                } else {
                    false
                }
            }
            WsEvent::Close { .. } => false,
        };
        if ok_val {
            call_js(raw_env, undef, cb, &[arg0, arg1]);
        }
    });
}

pub(crate) unsafe fn call_js_ws_close(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    socket_id: u32,
    code: u16,
    reason: &str,
) {
    with_napi_callback_u32(raw_env, cb_ref, socket_id, |undef, cb, arg0| {
        let mut arg1 = std::ptr::null_mut();
        let mut arg2 = std::ptr::null_mut();
        if sys::napi_create_uint32(raw_env, code as u32, &mut arg1) == sys::Status::napi_ok
            && sys::napi_create_string_utf8(
                raw_env,
                reason.as_ptr().cast(),
                reason.len(),
                &mut arg2,
            ) == sys::Status::napi_ok
        {
            call_js(raw_env, undef, cb, &[arg0, arg1, arg2]);
        }
    });
}

pub(crate) unsafe fn call_js_req_body(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    req_id: u32,
    chunk: &[u8],
    end: bool,
) {
    with_napi_callback_u32(raw_env, cb_ref, req_id, |undef, cb, arg0| {
        let mut arg1 = std::ptr::null_mut();
        let mut arg2 = std::ptr::null_mut();
        let ok_buf = if chunk.is_empty() {
            sys::napi_get_null(raw_env, &mut arg1) == sys::Status::napi_ok
        } else {
            let mut ptr = std::ptr::null_mut();
            sys::napi_create_buffer_copy(
                raw_env,
                chunk.len(),
                chunk.as_ptr().cast(),
                &mut ptr,
                &mut arg1,
            ) == sys::Status::napi_ok
        };
        if ok_buf && sys::napi_get_boolean(raw_env, end, &mut arg2) == sys::Status::napi_ok {
            call_js(raw_env, undef, cb, &[arg0, arg1, arg2]);
        }
    });
}

pub(crate) unsafe fn call_js_connect_data(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    tunnel_id: u32,
    chunk: &[u8],
) {
    with_napi_callback_u32(raw_env, cb_ref, tunnel_id, |undef, cb, arg0| {
        let mut arg1 = std::ptr::null_mut();
        let mut ptr = std::ptr::null_mut();
        let buffer_status = if chunk.is_empty() {
            sys::napi_create_buffer(raw_env, 0, &mut ptr, &mut arg1)
        } else {
            sys::napi_create_buffer_copy(
                raw_env,
                chunk.len(),
                chunk.as_ptr().cast(),
                &mut ptr,
                &mut arg1,
            )
        };
        if buffer_status == sys::Status::napi_ok {
            call_js(raw_env, undef, cb, &[arg0, arg1]);
        }
    });
}
