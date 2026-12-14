//! Owns a response body until Node's worker pool has compressed it.
use std::ffi::c_void;
use std::ptr::{addr_of_mut, null_mut};

use napi::sys;
use nifra_http::compress::{compress_for, CompressionEncoding};

type Finished = Box<dyn FnOnce(Vec<u8>, Option<Vec<u8>>)>;

struct Payload {
    encoding: CompressionEncoding,
    identity_allowed: bool,
    input: Vec<u8>,
    output: Option<Vec<u8>>,
}

struct Work {
    payload: Payload,
    complete: Finished,
    handle: sys::napi_async_work,
}

unsafe extern "C" fn execute(_: sys::napi_env, data: *mut c_void) {
    // Only this Send field crosses into the worker. The non-Send completion and native
    // handle stay on the event loop. Node joins execute before calling complete.
    let payload = &mut *addr_of_mut!((*data.cast::<Work>()).payload);
    payload.output = std::panic::catch_unwind(|| {
        compress_for(payload.encoding, payload.identity_allowed, &payload.input)
    })
    .ok()
    .flatten();
}

unsafe extern "C" fn complete(env: sys::napi_env, status: sys::napi_status, data: *mut c_void) {
    let Work {
        payload: Payload { input, output, .. },
        complete,
        handle,
    } = *Box::from_raw(data.cast::<Work>());
    let _ = sys::napi_delete_async_work(env, handle);
    let output = if status == sys::Status::napi_ok {
        output
    } else {
        None
    };
    // The caller contains framing failures to the affected connection. An unexpected panic
    // must also stop here, before crossing Node's C callback boundary.
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| complete(input, output)));
}

/// The caller runs on `env`'s event loop and holds no borrow of its server: creating the work runs
/// `async_hooks` `init` callbacks, which may call back into it. `finished` is called exactly once,
/// at once and with no output when the work cannot be queued.
pub(crate) fn queue(
    env: sys::napi_env,
    encoding: CompressionEncoding,
    identity_allowed: bool,
    input: Vec<u8>,
    finished: impl FnOnce(Vec<u8>, Option<Vec<u8>>) + 'static,
) {
    let name = c"Nifra response compression";
    let mut resource = null_mut();
    // SAFETY: The handle scope belongs to the addon method currently on the event loop,
    // `name` is a static NUL-terminated C string, and `resource` is a valid out-pointer.
    unsafe {
        if sys::napi_create_string_utf8(env, name.as_ptr(), name.to_bytes().len(), &mut resource)
            != sys::Status::napi_ok
        {
            return finished(input, None);
        }
        let work = Box::into_raw(Box::new(Work {
            payload: Payload {
                encoding,
                identity_allowed,
                input,
                output: None,
            },
            complete: Box::new(finished),
            handle: null_mut(),
        }));
        let created = sys::napi_create_async_work(
            env,
            null_mut(),
            resource,
            Some(execute),
            Some(complete),
            work.cast(),
            addr_of_mut!((*work).handle),
        ) == sys::Status::napi_ok;
        if created && sys::napi_queue_async_work(env, (*work).handle) == sys::Status::napi_ok {
            return;
        }
        if created {
            let _ = sys::napi_delete_async_work(env, (*work).handle);
        }
        let Work {
            payload, complete, ..
        } = *Box::from_raw(work);
        complete(payload.input, None);
    }
}
