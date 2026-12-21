//! Dynamic `libuv` symbol resolution and aligned handle allocation for Node.js's `uv_loop_t`.

#![cfg(unix)]

use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::ffi::{c_int, c_void};
use std::io;
use std::sync::OnceLock;

pub(crate) const UV_CHECK: c_int = 2;
pub(crate) const UV_POLL: c_int = 8;
pub(crate) const UV_TIMER: c_int = 13;
pub(crate) const UV_WORK_REQ: c_int = 7;

pub(crate) const UV_READABLE: c_int = 1;
pub(crate) const UV_WRITABLE: c_int = 2;
const HANDLE_ALIGN: usize = 16;

pub(crate) type UvPollCb = unsafe extern "C" fn(handle: *mut c_void, status: c_int, events: c_int);
pub(crate) type UvCheckCb = unsafe extern "C" fn(handle: *mut c_void);
pub(crate) type UvTimerCb = unsafe extern "C" fn(handle: *mut c_void);
pub(crate) type UvCloseCb = unsafe extern "C" fn(handle: *mut c_void);
pub(crate) type UvWorkCb = unsafe extern "C" fn(req: *mut c_void);
pub(crate) type UvAfterWorkCb = unsafe extern "C" fn(req: *mut c_void, status: c_int);

pub(crate) struct UvApi {
    pub handle_get_data: unsafe extern "C" fn(*const c_void) -> *mut c_void,
    pub handle_set_data: unsafe extern "C" fn(*mut c_void, *mut c_void),
    pub poll_init_socket: unsafe extern "C" fn(*mut c_void, *mut c_void, c_int) -> c_int,
    pub poll_start: unsafe extern "C" fn(*mut c_void, c_int, UvPollCb) -> c_int,
    pub poll_stop: unsafe extern "C" fn(*mut c_void) -> c_int,
    pub check_init: unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int,
    pub check_start: unsafe extern "C" fn(*mut c_void, UvCheckCb) -> c_int,
    pub check_stop: unsafe extern "C" fn(*mut c_void) -> c_int,
    pub timer_init: unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int,
    pub timer_start: unsafe extern "C" fn(*mut c_void, UvTimerCb, u64, u64) -> c_int,
    pub timer_stop: unsafe extern "C" fn(*mut c_void) -> c_int,
    pub ref_: unsafe extern "C" fn(*mut c_void),
    pub unref: unsafe extern "C" fn(*mut c_void),
    pub close: unsafe extern "C" fn(*mut c_void, UvCloseCb),
    pub is_closing: unsafe extern "C" fn(*const c_void) -> c_int,
    pub req_get_data: unsafe extern "C" fn(*const c_void) -> *mut c_void,
    pub req_set_data: unsafe extern "C" fn(*mut c_void, *mut c_void),
    pub queue_work:
        unsafe extern "C" fn(*mut c_void, *mut c_void, UvWorkCb, UvAfterWorkCb) -> c_int,
    pub now: unsafe extern "C" fn(*const c_void) -> u64,
    pub poll_size: usize,
    pub check_size: usize,
    pub timer_size: usize,
    pub work_req_size: usize,
}

// SAFETY: `UvApi` holds only immutable function pointers and handle sizes resolved once.
unsafe impl Send for UvApi {}
// SAFETY: `UvApi` holds only immutable function pointers and handle sizes resolved once.
unsafe impl Sync for UvApi {}

static UV_API: OnceLock<Result<UvApi, String>> = OnceLock::new();

/// Resolve a `libuv` symbol from the host Node.js process.
unsafe fn resolve_sym<T>(name: &'static [u8]) -> Result<T, String> {
    // SAFETY: `name` is a static NUL-terminated C string.
    let ptr = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr().cast()) };
    if ptr.is_null() {
        let label = std::str::from_utf8(&name[..name.len() - 1]).unwrap_or("?");
        return Err(format!("missing libuv symbol: {label}"));
    }
    // SAFETY: `T` is a C function pointer matching libuv's ABI and `ptr` is non-null.
    Ok(unsafe { std::mem::transmute_copy::<*mut c_void, T>(&ptr) })
}

pub(crate) fn uv_api() -> io::Result<&'static UvApi> {
    let res = UV_API.get_or_init(|| {
        // SAFETY: Resolving standard libuv C API symbols exposed by Node.js.
        unsafe {
            let handle_size: unsafe extern "C" fn(c_int) -> usize =
                resolve_sym(b"uv_handle_size\0")?;
            let req_size: unsafe extern "C" fn(c_int) -> usize = resolve_sym(b"uv_req_size\0")?;
            let poll_size = handle_size(UV_POLL);
            let check_size = handle_size(UV_CHECK);
            let timer_size = handle_size(UV_TIMER);
            let work_req_size = req_size(UV_WORK_REQ);
            if poll_size == 0 || check_size == 0 || timer_size == 0 || work_req_size == 0 {
                return Err("uv_handle_size/uv_req_size returned 0".into());
            }
            Ok(UvApi {
                handle_get_data: resolve_sym(b"uv_handle_get_data\0")?,
                handle_set_data: resolve_sym(b"uv_handle_set_data\0")?,
                poll_init_socket: resolve_sym(b"uv_poll_init_socket\0")?,
                poll_start: resolve_sym(b"uv_poll_start\0")?,
                poll_stop: resolve_sym(b"uv_poll_stop\0")?,
                check_init: resolve_sym(b"uv_check_init\0")?,
                check_start: resolve_sym(b"uv_check_start\0")?,
                check_stop: resolve_sym(b"uv_check_stop\0")?,
                timer_init: resolve_sym(b"uv_timer_init\0")?,
                timer_start: resolve_sym(b"uv_timer_start\0")?,
                timer_stop: resolve_sym(b"uv_timer_stop\0")?,
                ref_: resolve_sym(b"uv_ref\0")?,
                unref: resolve_sym(b"uv_unref\0")?,
                close: resolve_sym(b"uv_close\0")?,
                is_closing: resolve_sym(b"uv_is_closing\0")?,
                req_get_data: resolve_sym(b"uv_req_get_data\0")?,
                req_set_data: resolve_sym(b"uv_req_set_data\0")?,
                queue_work: resolve_sym(b"uv_queue_work\0")?,
                now: resolve_sym(b"uv_now\0")?,
                poll_size,
                check_size,
                timer_size,
                work_req_size,
            })
        }
    });
    res.as_ref().map_err(|msg| io::Error::other(msg.clone()))
}

pub(crate) fn alloc_handle(size: usize) -> io::Result<*mut c_void> {
    let layout =
        Layout::from_size_align(size, HANDLE_ALIGN).map_err(|_| io::Error::other("bad layout"))?;
    // SAFETY: `layout` has non-zero size and power-of-two alignment.
    let ptr = unsafe { alloc_zeroed(layout) };
    if ptr.is_null() {
        return Err(io::Error::other("oom allocating uv handle"));
    }
    Ok(ptr.cast())
}

pub(crate) unsafe fn free_handle(ptr: *mut c_void, size: usize) {
    if ptr.is_null() {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(size, HANDLE_ALIGN) {
        // SAFETY: `ptr` was allocated by `alloc_handle(size)` and is no longer referenced.
        unsafe { dealloc(ptr.cast(), layout) };
    }
}
