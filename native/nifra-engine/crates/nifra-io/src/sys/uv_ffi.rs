//! Dynamically resolved libuv FFI symbols and safe handle allocation/lifecycle helpers.

use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::ffi::{c_int, c_void};
use std::io;
use std::sync::OnceLock;
#[cfg(windows)]
use windows_sys::Win32::System::LibraryLoader::{
    GetModuleHandleA, GetModuleHandleW, GetProcAddress,
};

use crate::uv::UvCallbacks;
use super::{
    close_sock, is_valid_sock, DATE_TICK_INTERVAL_MS, HANDLE_ALIGN, INVALID_SOCK, RawSock,
    UV_CHECK, UV_POLL, UV_TIMER, UvCheckCb, UvCloseCb, UvOsSock, UvPollCb, UvTimerCb,
};

pub(crate) struct UvApi {
    pub handle_get_data: unsafe extern "C" fn(*const c_void) -> *mut c_void,
    pub handle_set_data: unsafe extern "C" fn(*mut c_void, *mut c_void),
    #[allow(dead_code)] // Used by Linux epoll/io_uring backends (`cfg(target_os = "linux")`)
    pub poll_init: unsafe extern "C" fn(*mut c_void, *mut c_void, c_int) -> c_int,
    pub poll_init_socket: unsafe extern "C" fn(*mut c_void, *mut c_void, UvOsSock) -> c_int,
    pub poll_start: unsafe extern "C" fn(*mut c_void, c_int, UvPollCb) -> c_int,
    pub poll_stop: unsafe extern "C" fn(*mut c_void) -> c_int,
    pub check_init: unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int,
    pub check_start: unsafe extern "C" fn(*mut c_void, UvCheckCb) -> c_int,
    pub check_stop: unsafe extern "C" fn(*mut c_void) -> c_int,
    pub timer_init: unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int,
    pub timer_start: unsafe extern "C" fn(*mut c_void, UvTimerCb, u64, u64) -> c_int,
    pub timer_stop: unsafe extern "C" fn(*mut c_void) -> c_int,
    pub now: unsafe extern "C" fn(*const c_void) -> u64,
    pub unref: unsafe extern "C" fn(*mut c_void),
    pub close: unsafe extern "C" fn(*mut c_void, UvCloseCb),
    pub is_closing: unsafe extern "C" fn(*const c_void) -> c_int,
    pub poll_size: usize,
    pub check_size: usize,
    pub timer_size: usize,
}

// SAFETY: `UvApi` holds only immutable function pointers and handle-size integers resolved once.
unsafe impl Send for UvApi {}
// SAFETY: `UvApi` holds only immutable function pointers and handle-size integers resolved once.
unsafe impl Sync for UvApi {}

static UV_API: OnceLock<Result<UvApi, String>> = OnceLock::new();

unsafe fn resolve_sym<T>(name: &'static [u8]) -> Result<T, String> {
    #[cfg(unix)]
    let ptr = libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr().cast());
    #[cfg(windows)]
    let ptr = {
        let candidates: [*const u8; 4] = [
            std::ptr::null(),
            b"libnode.dll\0".as_ptr(),
            b"node.dll\0".as_ptr(),
            b"libuv.dll\0".as_ptr(),
        ];
        let mut found: *mut c_void = std::ptr::null_mut();
        for mod_name in candidates {
            let hmod = if mod_name.is_null() {
                GetModuleHandleW(std::ptr::null())
            } else {
                GetModuleHandleA(mod_name)
            };
            if hmod != 0 {
                if let Some(sym) = GetProcAddress(hmod, name.as_ptr()) {
                    found = sym as *mut c_void;
                    break;
                }
            }
        }
        found
    };
    if ptr.is_null() {
        let s = std::str::from_utf8(&name[..name.len() - 1]).unwrap_or("unknown");
        return Err(format!("libuv symbol `{s}` not found in host process"));
    }
    Ok(std::mem::transmute_copy(&ptr))
}

pub(crate) fn uv_api() -> io::Result<&'static UvApi> {
    // SAFETY: Each resolved symbol matches the C ABI signature of the host Node.js libuv export.
    let res = UV_API.get_or_init(|| unsafe {
        let handle_size: unsafe extern "C" fn(c_int) -> usize = resolve_sym(b"uv_handle_size\0")?;
        let poll_size = handle_size(UV_POLL);
        let check_size = handle_size(UV_CHECK);
        let timer_size = handle_size(UV_TIMER);
        if poll_size == 0 || check_size == 0 || timer_size == 0 {
            return Err("uv_handle_size returned 0".into());
        }
        Ok(UvApi {
            handle_get_data: resolve_sym(b"uv_handle_get_data\0")?,
            handle_set_data: resolve_sym(b"uv_handle_set_data\0")?,
            poll_init: resolve_sym(b"uv_poll_init\0")?,
            poll_init_socket: resolve_sym(b"uv_poll_init_socket\0")?,
            poll_start: resolve_sym(b"uv_poll_start\0")?,
            poll_stop: resolve_sym(b"uv_poll_stop\0")?,
            check_init: resolve_sym(b"uv_check_init\0")?,
            check_start: resolve_sym(b"uv_check_start\0")?,
            check_stop: resolve_sym(b"uv_check_stop\0")?,
            timer_init: resolve_sym(b"uv_timer_init\0")?,
            timer_start: resolve_sym(b"uv_timer_start\0")?,
            timer_stop: resolve_sym(b"uv_timer_stop\0")?,
            now: resolve_sym(b"uv_now\0")?,
            unref: resolve_sym(b"uv_unref\0")?,
            close: resolve_sym(b"uv_close\0")?,
            is_closing: resolve_sym(b"uv_is_closing\0")?,
            poll_size,
            check_size,
            timer_size,
        })
    });
    match res {
        Ok(api) => Ok(api),
        Err(msg) => Err(io::Error::new(io::ErrorKind::Unsupported, msg.clone())),
    }
}

pub(crate) unsafe fn alloc_handle(size: usize) -> *mut c_void {
    #[allow(clippy::expect_used)] // `size` is libuv's own handle size
    // nifra-allow(noUnwrapOrExpectInProd): `size` comes from `uv_handle_size` and `HANDLE_ALIGN` is a power-of-two constant
    let layout = Layout::from_size_align(size, HANDLE_ALIGN).expect("valid handle layout");
    let ptr = alloc_zeroed(layout);
    if ptr.is_null() {
        std::alloc::handle_alloc_error(layout);
    }
    ptr.cast()
}

pub(crate) unsafe fn free_handle(ptr: *mut c_void, size: usize) {
    #[allow(clippy::expect_used)] // `size` is libuv's own handle size
    // nifra-allow(noUnwrapOrExpectInProd): `size` comes from `uv_handle_size` and `HANDLE_ALIGN` is a power-of-two constant
    let layout = Layout::from_size_align(size, HANDLE_ALIGN).expect("valid handle layout");
    dealloc(ptr.cast(), layout);
}

/// Allocate, initialize, unref, and start the periodic loop timer handle.
pub(crate) unsafe fn init_timer_handle<T>(
    uv: &UvApi,
    uv_loop: *mut c_void,
    ctx: T,
    cb: UvTimerCb,
) -> *mut c_void {
    let th = alloc_handle(uv.timer_size);
    if (uv.timer_init)(uv_loop, th) == 0 {
        let t_ctx = Box::into_raw(Box::new(ctx));
        (uv.handle_set_data)(th, t_ctx.cast());
        (uv.unref)(th);
        let _ = (uv.timer_start)(th, cb, DATE_TICK_INTERVAL_MS, DATE_TICK_INTERVAL_MS);
        th
    } else {
        free_handle(th, uv.timer_size);
        std::ptr::null_mut()
    }
}

#[inline]
pub(crate) unsafe fn close_poll_handle(uv: &UvApi, handle: &mut *mut c_void, close_cb: UvCloseCb) {
    if !handle.is_null() {
        let h = *handle;
        *handle = std::ptr::null_mut();
        if (uv.is_closing)(h) == 0 {
            (uv.poll_stop)(h);
            (uv.close)(h, close_cb);
        }
    }
}

#[inline]
unsafe fn close_check_handle(
    uv: &UvApi,
    handle: &mut *mut c_void,
    stop: bool,
    close_cb: UvCloseCb,
) {
    if !handle.is_null() {
        let h = *handle;
        *handle = std::ptr::null_mut();
        if (uv.is_closing)(h) == 0 {
            if stop {
                (uv.check_stop)(h);
            }
            (uv.close)(h, close_cb);
        }
    }
}

#[inline]
unsafe fn close_timer_handle(uv: &UvApi, handle: &mut *mut c_void, close_cb: UvCloseCb) {
    if !handle.is_null() {
        let h = *handle;
        *handle = std::ptr::null_mut();
        if (uv.is_closing)(h) == 0 {
            (uv.timer_stop)(h);
            (uv.close)(h, close_cb);
        }
    }
}

pub(crate) unsafe extern "C" fn free_raw_poll_handle(handle: *mut c_void) {
    if let Ok(uv) = uv_api() {
        free_handle(handle, uv.poll_size);
    }
}

#[inline]
unsafe fn free_boxed_handle<T>(handle: *mut c_void, size_of: impl FnOnce(&UvApi) -> usize) {
    if let Ok(uv) = uv_api() {
        let data = (uv.handle_get_data)(handle);
        if !data.is_null() {
            drop(Box::from_raw(data as *mut T));
        }
        free_handle(handle, size_of(uv));
    }
}

#[allow(dead_code)] // Used by Linux `io_uring` backend (`cfg(target_os = "linux")`)
pub(crate) unsafe extern "C" fn free_boxed_poll_handle<T>(handle: *mut c_void) {
    free_boxed_handle::<T>(handle, |uv| uv.poll_size);
}

unsafe extern "C" fn free_boxed_check_handle<T>(handle: *mut c_void) {
    free_boxed_handle::<T>(handle, |uv| uv.check_size);
}

unsafe extern "C" fn free_boxed_timer_handle<T>(handle: *mut c_void) {
    free_boxed_handle::<T>(handle, |uv| uv.timer_size);
}

#[inline]
pub(super) unsafe fn close_shared_handles<CheckT, TimerT>(
    uv: &UvApi,
    check_handle: &mut *mut c_void,
    stop_check: bool,
    timer_handle: &mut *mut c_void,
    callbacks: &mut Option<Box<dyn UvCallbacks>>,
    spare_fd: &mut RawSock,
) {
    close_check_handle(
        uv,
        check_handle,
        stop_check,
        free_boxed_check_handle::<CheckT>,
    );
    close_timer_handle(uv, timer_handle, free_boxed_timer_handle::<TimerT>);
    *callbacks = None;
    if is_valid_sock(*spare_fd) {
        close_sock(*spare_fd);
        *spare_fd = INVALID_SOCK;
    }
}

#[inline]
pub(crate) unsafe fn handle_ctx<'a, T>(handle: *mut c_void) -> Option<(&'static UvApi, &'a T)> {
    let uv = uv_api().ok()?;
    let data = (uv.handle_get_data)(handle);
    if data.is_null() {
        return None;
    }
    Some((uv, &*(data as *const T)))
}

#[inline]
pub(crate) unsafe fn poll_handle_ctx<'a, T>(
    handle: *mut c_void,
    status: c_int,
) -> Option<(&'static UvApi, &'a T)> {
    if status < 0 {
        return None;
    }
    handle_ctx(handle)
}

