//! Safe `uv_queue_work` thread-pool offload onto libuv's worker pool.

#![cfg(unix)]

use std::ffi::{c_int, c_void};
use std::io;

use crate::uv_ffi::{alloc_handle, free_handle, UvApi};

struct WorkBox<T, W, A> {
    uv: &'static UvApi,
    work: Option<W>,
    after: Option<A>,
    result: Option<T>,
}

/// Queue `work` on libuv's worker thread pool and run `after` back on the event-loop thread.
///
/// # Safety
/// `uv_loop` must be a live `uv_loop_t*` on the current thread.
pub(crate) unsafe fn queue_uv_work<T, W, A>(
    uv: &'static UvApi,
    uv_loop: *mut c_void,
    work: W,
    after: A,
) -> io::Result<()>
where
    T: Send + 'static,
    W: FnOnce() -> T + Send + 'static,
    A: FnOnce(T) + 'static,
{
    let req = alloc_handle(uv.work_req_size)?;
    let boxed = Box::into_raw(Box::new(WorkBox::<T, W, A> {
        uv,
        work: Some(work),
        after: Some(after),
        result: None,
    }));
    // SAFETY: `req` is freshly allocated and `boxed` lives until `on_after_work` frees it.
    unsafe {
        (uv.req_set_data)(req, boxed.cast());
        let rc = (uv.queue_work)(uv_loop, req, on_work::<T, W, A>, on_after_work::<T, W, A>);
        if rc != 0 {
            let _ = Box::from_raw(boxed);
            free_handle(req, uv.work_req_size);
            return Err(io::Error::other(format!("uv_queue_work failed: {rc}")));
        }
    }
    Ok(())
}

unsafe extern "C" fn on_work<T, W, A>(req: *mut c_void)
where
    T: Send + 'static,
    W: FnOnce() -> T + Send + 'static,
    A: FnOnce(T) + 'static,
{
    // SAFETY: Runs on libuv worker thread; only touches `work` (Send) and `result` (Send).
    let uv = match crate::uv_ffi::uv_api() {
        Ok(api) => api,
        Err(_) => return,
    };
    let ptr = unsafe { (uv.req_get_data)(req) }.cast::<WorkBox<T, W, A>>();
    if ptr.is_null() {
        return;
    }
    let wb = unsafe { &mut *ptr };
    if let Some(f) = wb.work.take() {
        wb.result = Some(f());
    }
}

unsafe extern "C" fn on_after_work<T, W, A>(req: *mut c_void, status: c_int)
where
    T: Send + 'static,
    W: FnOnce() -> T + Send + 'static,
    A: FnOnce(T) + 'static,
{
    // SAFETY: Runs on the main event-loop thread; owns and frees both `WorkBox` and `req`.
    let uv = match crate::uv_ffi::uv_api() {
        Ok(api) => api,
        Err(_) => return,
    };
    let ptr = unsafe { (uv.req_get_data)(req) }.cast::<WorkBox<T, W, A>>();
    unsafe { free_handle(req, uv.work_req_size) };
    if ptr.is_null() {
        return;
    }
    let mut wb = unsafe { Box::from_raw(ptr) };
    let _ = wb.uv;
    if status == 0 {
        if let (Some(after), Some(res)) = (wb.after.take(), wb.result.take()) {
            after(res);
        }
    }
}
