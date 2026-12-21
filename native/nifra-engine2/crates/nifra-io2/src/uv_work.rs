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

/// Queue `work` on libuv's worker thread pool and run `after` back on the event-loop thread,
/// with `None` if the work did not produce a result.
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
    A: FnOnce(Option<T>) + 'static,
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

/// # Safety
/// `req` must be a live `uv_work_t*` initialized by `queue_uv_work`.
unsafe fn work_data<T, W, A>(req: *mut c_void) -> Option<(&'static UvApi, *mut WorkBox<T, W, A>)>
where
    T: Send + 'static,
    W: FnOnce() -> T + Send + 'static,
    A: FnOnce(Option<T>) + 'static,
{
    let uv = crate::uv_ffi::uv_api().ok()?;
    // SAFETY: Caller guarantees `req` is a valid `uv_work_t*` set in `queue_uv_work`.
    let ptr = unsafe { (uv.req_get_data)(req) }.cast::<WorkBox<T, W, A>>();
    Some((uv, ptr))
}

unsafe extern "C" fn on_work<T, W, A>(req: *mut c_void)
where
    T: Send + 'static,
    W: FnOnce() -> T + Send + 'static,
    A: FnOnce(Option<T>) + 'static,
{
    // SAFETY: Runs on libuv worker thread; `req` was set by `queue_uv_work`.
    let Some((_uv, ptr)) = (unsafe { work_data::<T, W, A>(req) }) else {
        return;
    };
    if ptr.is_null() {
        return;
    }
    // SAFETY: Runs exclusively on libuv worker thread while the loop holds no borrow of `WorkBox`.
    let wb = unsafe { &mut *ptr };
    if let Some(f) = wb.work.take() {
        wb.result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).ok();
    }
}

unsafe extern "C" fn on_after_work<T, W, A>(req: *mut c_void, status: c_int)
where
    T: Send + 'static,
    W: FnOnce() -> T + Send + 'static,
    A: FnOnce(Option<T>) + 'static,
{
    // SAFETY: Runs on the main event-loop thread; `req` was set by `queue_uv_work`.
    let Some((uv, ptr)) = (unsafe { work_data::<T, W, A>(req) }) else {
        return;
    };
    // SAFETY: libuv has finished with `req` and we allocated it with `uv.work_req_size`.
    unsafe { free_handle(req, uv.work_req_size) };
    if ptr.is_null() {
        return;
    }
    // SAFETY: Worker finished and `on_after_work` runs once on the event-loop thread, reclaiming `Box`.
    let mut wb = unsafe { Box::from_raw(ptr) };
    let _ = wb.uv;
    // `after` always runs once, with `None` when the worker panicked or libuv cancelled the request,
    // so the caller can undo its accounting and answer the waiting request.
    let result = if status == 0 { wb.result.take() } else { None };
    if let Some(after) = wb.after.take() {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| after(result)));
    }
}
