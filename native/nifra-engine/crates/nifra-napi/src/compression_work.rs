//! Owns a response body until Node's worker pool has compressed it.
use std::ffi::c_void;
use std::ptr::{addr_of_mut, null_mut};

use napi::sys;
use nifra_http::compress::{compress_bytes, CompressionEncoding};

type Finished = Box<dyn FnOnce(Vec<u8>, Option<Vec<u8>>)>;

struct Payload {
    encoding: CompressionEncoding,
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
    payload.output = std::panic::catch_unwind(|| compress_bytes(payload.encoding, &payload.input))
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

/// The caller runs on `env`'s event loop. A successful queue transfers ownership to Node's
/// completion callback. On failure the caller still owns its original response.
pub(crate) fn queue(
    env: sys::napi_env,
    encoding: CompressionEncoding,
    input: &[u8],
    finished: impl FnOnce(Vec<u8>, Option<Vec<u8>>) + 'static,
) -> bool {
    let name = c"Nifra response compression";
    let mut resource = null_mut();
    // The handle scope belongs to the addon method that is currently on the event loop.
    unsafe {
        if sys::napi_create_string_utf8(env, name.as_ptr(), name.to_bytes().len(), &mut resource)
            != sys::Status::napi_ok
        {
            return false;
        }
        let mut work = Box::new(Work {
            payload: Payload {
                encoding,
                input: input.to_vec(),
                output: None,
            },
            complete: Box::new(finished),
            handle: null_mut(),
        });
        let data = (&mut *work as *mut Work).cast();
        if sys::napi_create_async_work(
            env,
            null_mut(),
            resource,
            Some(execute),
            Some(complete),
            data,
            &mut work.handle,
        ) != sys::Status::napi_ok
        {
            return false;
        }
        let handle = work.handle;
        let owned = Box::into_raw(work);
        if sys::napi_queue_async_work(env, handle) != sys::Status::napi_ok {
            let _ = sys::napi_delete_async_work(env, handle);
            drop(Box::from_raw(owned));
            return false;
        }
    }
    true
}
