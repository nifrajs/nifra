//! `libuv` handle close and cleanup callbacks for `UvServer`.

#![cfg(unix)]

use std::cell::RefCell;
use std::ffi::c_void;
use std::rc::Rc;

use crate::uv::UvPollState;
use crate::uv_events::ClientCtx;
use crate::uv_ffi::{free_handle, uv_api, UvApi};

pub(crate) fn close_client_handle(uv: &UvApi, handle: *mut c_void) {
    if handle.is_null() {
        return;
    }
    // SAFETY: `handle` is an initialized `uv_poll_t` owned by this server.
    unsafe {
        if (uv.is_closing)(handle) == 0 {
            (uv.poll_stop)(handle);
            (uv.close)(handle, on_client_close);
        }
    }
}

unsafe extern "C" fn on_client_close(handle: *mut c_void) {
    let Ok(uv) = uv_api() else { return };
    // SAFETY: Handle is closed; reclaim `ClientCtx` and handle memory once.
    unsafe {
        let ptr = (uv.handle_get_data)(handle).cast::<ClientCtx>();
        if !ptr.is_null() {
            drop(Box::from_raw(ptr));
        }
        free_handle(handle, uv.poll_size);
    }
}

unsafe fn free_state_handle(handle: *mut c_void, size: usize) {
    let Ok(uv) = uv_api() else { return };
    // SAFETY: Handle is closed; reclaim `Rc` box and handle memory once.
    unsafe {
        let ptr = (uv.handle_get_data)(handle).cast::<Rc<RefCell<UvPollState>>>();
        if !ptr.is_null() {
            drop(Box::from_raw(ptr));
        }
        free_handle(handle, size);
    }
}

pub(crate) unsafe extern "C" fn on_state_handle_close(h: *mut c_void) {
    if let Ok(uv) = uv_api() {
        // SAFETY: `h` is a closed `uv_poll_t` allocated with `uv.poll_size`.
        unsafe { free_state_handle(h, uv.poll_size) };
    }
}

pub(crate) unsafe extern "C" fn on_check_handle_close(h: *mut c_void) {
    if let Ok(uv) = uv_api() {
        // SAFETY: `h` is a closed `uv_check_t` allocated with `uv.check_size`.
        unsafe { free_state_handle(h, uv.check_size) };
    }
}

pub(crate) unsafe extern "C" fn on_timer_handle_close(h: *mut c_void) {
    if let Ok(uv) = uv_api() {
        // SAFETY: `h` is a closed `uv_timer_t` allocated with `uv.timer_size`.
        unsafe { free_state_handle(h, uv.timer_size) };
    }
}
