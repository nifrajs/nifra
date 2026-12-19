//! `libuv` event and handle-close callbacks for `UvServer`.

#![cfg(unix)]

use std::cell::RefCell;
use std::ffi::{c_int, c_void};
use std::os::fd::AsRawFd;
use std::rc::Rc;
use std::time::{SystemTime, UNIX_EPOCH};

use nifra_http2::date;

use crate::conn::{ConnCore, FlushAction, ReadOutcome};
use crate::listener::accept_nonblocking;
use crate::uv::{ClientConn, ConnAction, UvPollState};
use crate::uv_ffi::{alloc_handle, free_handle, uv_api, UvApi, UV_READABLE, UV_WRITABLE};

struct ClientCtx {
    state: Rc<RefCell<UvPollState>>,
    conn_id: u32,
}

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

pub(crate) unsafe extern "C" fn on_listener_event(
    handle: *mut c_void,
    status: c_int,
    _events: c_int,
) {
    if status < 0 {
        return;
    }
    let Ok(uv) = uv_api() else { return };
    // SAFETY: `handle` data holds a leaked `Box<Rc<RefCell<UvPollState>>>`.
    let state = unsafe {
        let ptr = (uv.handle_get_data)(handle).cast::<Rc<RefCell<UvPollState>>>();
        if ptr.is_null() {
            return;
        }
        Rc::clone(&*ptr)
    };
    let mut st = state.borrow_mut();
    if st.closed {
        return;
    }
    while let Some(lfd) = st.listener_fd.as_ref() {
        let client_fd = match accept_nonblocking(lfd) {
            Ok(Some(fd)) => fd,
            Ok(None) => break,
            Err(e) if matches!(e.raw_os_error(), Some(libc::EMFILE | libc::ENFILE)) => {
                // Pause level-triggered listener polling until an fd closes or the timer ticks.
                if !st.listener_poll.is_null() && !st.listener_paused {
                    // SAFETY: `listener_poll` is the active listener handle on this loop.
                    unsafe { (uv.poll_stop)(st.listener_poll) };
                    st.listener_paused = true;
                }
                break;
            }
            Err(_) => break,
        };
        if st.conns.len() >= st.cfg.max_connections {
            drop(client_fd);
            continue;
        }
        let Ok(poll_handle) = alloc_handle(uv.poll_size) else {
            drop(client_fd);
            break;
        };
        let mut core = ConnCore::new(client_fd);
        if let Some(ref holder) = st.tls {
            match nifra_tls2::TlsSession::new(holder.current_config()) {
                Ok(sess) => core.tls = Some(Box::new(sess)),
                Err(_) => {
                    // SAFETY: Handle was just allocated and never initialized with libuv.
                    unsafe { free_handle(poll_handle, uv.poll_size) };
                    continue;
                }
            }
        }
        let raw_fd = core.fd.as_raw_fd();
        let now = st.cached_now_ms;
        let Some(conn_id) = st.conns.insert(ClientConn {
            core,
            poll_handle,
            last_active_ms: now,
            req_start_ms: None,
        }) else {
            // SAFETY: Handle was just allocated and never initialized with libuv.
            unsafe { free_handle(poll_handle, uv.poll_size) };
            break;
        };
        // SAFETY: `uv_loop` and `raw_fd` are valid on this thread.
        unsafe {
            if (uv.poll_init_socket)(st.uv_loop, poll_handle, raw_fd) != 0 {
                st.conns.remove(conn_id);
                free_handle(poll_handle, uv.poll_size);
                continue;
            }
            let ctx = Box::into_raw(Box::new(ClientCtx {
                state: Rc::clone(&state),
                conn_id,
            }));
            (uv.handle_set_data)(poll_handle, ctx.cast());
            (uv.poll_start)(poll_handle, UV_READABLE, on_client_event);
        }
    }
}

pub(crate) unsafe extern "C" fn on_client_event(handle: *mut c_void, status: c_int, events: c_int) {
    let Ok(uv) = uv_api() else { return };
    // SAFETY: `handle` data holds a leaked `Box<ClientCtx>`.
    let (state, conn_id) = unsafe {
        let ptr = (uv.handle_get_data)(handle).cast::<ClientCtx>();
        if ptr.is_null() {
            return;
        }
        (Rc::clone(&(*ptr).state), (*ptr).conn_id)
    };
    if status < 0 {
        remove_and_notify_disconnect(&state, conn_id);
        return;
    }
    if (events & UV_WRITABLE) != 0 {
        let mut close_now = false;
        let mut notify_writable = false;
        {
            let mut st = state.borrow_mut();
            if let Some(conn) = st.conns.get_mut(conn_id) {
                match conn.core.flush_queued() {
                    FlushAction::Close => close_now = true,
                    FlushAction::DisarmWritable => {
                        let ph = conn.poll_handle;
                        let read_ended = conn.core.read_ended;
                        // SAFETY: `ph` is active on this loop.
                        unsafe {
                            if read_ended {
                                (uv.poll_stop)(ph);
                            } else {
                                (uv.poll_start)(ph, UV_READABLE, on_client_event);
                            }
                        }
                        notify_writable = true;
                    }
                    _ => {}
                }
            }
        }
        if close_now {
            remove_and_notify_disconnect(&state, conn_id);
            return;
        }
        if notify_writable {
            let mut cbs = state.borrow_mut().callbacks.take();
            if let Some(ref mut cb) = cbs {
                cb.on_writable(conn_id);
            }
            state.borrow_mut().callbacks = cbs;
        }
    }
    if (events & UV_READABLE) != 0 {
        handle_readable(&state, uv, conn_id);
    }
}

fn handle_readable(state: &Rc<RefCell<UvPollState>>, uv: &UvApi, conn_id: u32) {
    let (outcome, mut cbs, read_buf_snap) = {
        let mut st = state.borrow_mut();
        let UvPollState {
            ref mut conns,
            ref mut read_scratch,
            ref mut callbacks,
            ..
        } = *st;
        let Some(conn) = conns.get_mut(conn_id) else {
            return;
        };
        let outcome = conn.core.read_nonblocking(read_scratch);
        if conn.core.writable_armed && outcome != ReadOutcome::Error {
            let ph = conn.poll_handle;
            let mask = if conn.core.read_ended {
                UV_WRITABLE
            } else {
                UV_READABLE | UV_WRITABLE
            };
            // SAFETY: `ph` is an active poll handle on this loop.
            unsafe { (uv.poll_start)(ph, mask, on_client_event) };
        }
        match outcome {
            ReadOutcome::Data => {
                let buf = std::mem::take(&mut conn.core.read_buf);
                (outcome, callbacks.take(), buf)
            }
            ReadOutcome::Eof => {
                let ph = conn.poll_handle;
                let armed_w = conn.core.writable_armed;
                // SAFETY: `ph` is an active poll handle on this loop.
                unsafe {
                    if armed_w {
                        (uv.poll_start)(ph, UV_WRITABLE, on_client_event);
                    } else {
                        (uv.poll_stop)(ph);
                    }
                }
                (outcome, callbacks.take(), Vec::new())
            }
            ReadOutcome::WouldBlock | ReadOutcome::Error => (outcome, None, Vec::new()),
        }
    };
    match outcome {
        ReadOutcome::Error => {
            remove_and_notify_disconnect(state, conn_id);
            return;
        }
        ReadOutcome::Eof => {
            let can_close = cbs.as_mut().is_none_or(|cb| cb.on_eof(conn_id));
            state.borrow_mut().callbacks = cbs;
            let has_pending_write = state
                .borrow_mut()
                .conns
                .get_mut(conn_id)
                .is_some_and(|c| c.core.pending_write_bytes() > 0);
            if can_close && !has_pending_write {
                remove_and_notify_disconnect(state, conn_id);
            } else if can_close {
                if let Some(conn) = state.borrow_mut().conns.get_mut(conn_id) {
                    conn.core.close_after_write = true;
                }
            }
            return;
        }
        ReadOutcome::WouldBlock => return,
        ReadOutcome::Data => {}
    }
    let mut reply_bytes = Vec::new();
    let action = if let Some(ref mut cb) = cbs {
        cb.on_data(conn_id, &read_buf_snap, &mut reply_bytes)
    } else {
        ConnAction::CloseNow
    };
    let mut close_now = false;
    {
        let mut st = state.borrow_mut();
        st.callbacks = cbs;
        st.turn_dirty = true;
        let has_to = st.cfg.idle_timeout_ms > 0 || st.cfg.request_timeout_ms > 0;
        let now = st.cached_now_ms;
        if let Some(conn) = st.conns.get_mut(conn_id) {
            conn.core.read_buf = read_buf_snap;
            match action {
                ConnAction::Continue { consumed } => {
                    conn.core.consume_read(consumed);
                    if has_to {
                        conn.last_active_ms = now;
                        if conn.core.read_buf.is_empty() {
                            conn.req_start_ms = None;
                        } else if conn.req_start_ms.is_none() {
                            conn.req_start_ms = Some(now);
                        }
                    }
                    if !reply_bytes.is_empty()
                        && conn.core.write_direct_or_queue(&reply_bytes, false)
                            == FlushAction::Close
                    {
                        close_now = true;
                    }
                }
                ConnAction::CloseAfterWrite { consumed } => {
                    conn.core.consume_read(consumed);
                    match conn.core.write_direct_or_queue(&reply_bytes, true) {
                        FlushAction::Close => close_now = true,
                        FlushAction::ArmWritable => {
                            let ph = conn.poll_handle;
                            // SAFETY: `ph` is active on this loop.
                            unsafe {
                                (uv.poll_start)(ph, UV_READABLE | UV_WRITABLE, on_client_event);
                            }
                        }
                        _ => {}
                    }
                }
                ConnAction::CloseNow => close_now = true,
            }
        }
    }
    if close_now {
        remove_and_notify_disconnect(state, conn_id);
    }
}

fn resume_listener_if_paused(st: &mut UvPollState) {
    if st.listener_paused && !st.closed && !st.listener_poll.is_null() {
        st.listener_paused = false;
        // SAFETY: `listener_poll` was stopped by `on_listener_event` and is still open.
        unsafe { (st.uv.poll_start)(st.listener_poll, UV_READABLE, on_listener_event) };
    }
}

fn remove_and_notify_disconnect(state: &Rc<RefCell<UvPollState>>, conn_id: u32) {
    let mut cbs = {
        let mut st = state.borrow_mut();
        let uv = st.uv;
        if let Some(c) = st.conns.remove(conn_id) {
            close_client_handle(uv, c.poll_handle);
            resume_listener_if_paused(&mut st);
        }
        st.callbacks.take()
    };
    if let Some(ref mut cb) = cbs {
        cb.on_disconnect(conn_id);
    }
    state.borrow_mut().callbacks = cbs;
}

pub(crate) unsafe extern "C" fn on_check_event(handle: *mut c_void) {
    let Ok(uv) = uv_api() else { return };
    // SAFETY: `handle` data holds a leaked `Box<Rc<RefCell<UvPollState>>>`.
    let state = unsafe {
        let ptr = (uv.handle_get_data)(handle).cast::<Rc<RefCell<UvPollState>>>();
        if ptr.is_null() {
            return;
        }
        Rc::clone(&*ptr)
    };
    let mut cbs = {
        let mut st = state.borrow_mut();
        if !st.turn_dirty || st.closed {
            return;
        }
        st.turn_dirty = false;
        st.callbacks.take()
    };
    if let Some(ref mut cb) = cbs {
        cb.on_turn_end();
    }
    state.borrow_mut().callbacks = cbs;
}

#[inline]
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

pub(crate) unsafe extern "C" fn on_timer_event(handle: *mut c_void) {
    let now = now_ms();
    date::set_cached_secs(now / 1000);
    let Ok(uv) = uv_api() else { return };
    // SAFETY: `handle` data holds a leaked `Box<Rc<RefCell<UvPollState>>>`.
    let state = unsafe {
        let ptr = (uv.handle_get_data)(handle).cast::<Rc<RefCell<UvPollState>>>();
        if ptr.is_null() {
            return;
        }
        Rc::clone(&*ptr)
    };
    let expired = {
        let mut st = state.borrow_mut();
        st.cached_now_ms = now;
        resume_listener_if_paused(&mut st);
        if st.closed || (st.cfg.idle_timeout_ms == 0 && st.cfg.request_timeout_ms == 0) {
            return;
        }
        let idle_ms = st.cfg.idle_timeout_ms;
        let req_ms = st.cfg.request_timeout_ms;
        let mut cbs = st.callbacks.take();
        let mut ids = Vec::new();
        for (id, conn) in st.conns.iter() {
            let partial = conn.req_start_ms.is_some() && !conn.core.read_buf.is_empty();
            if req_ms > 0
                && partial
                && now.saturating_sub(conn.req_start_ms.unwrap_or(now)) >= req_ms
            {
                ids.push(id);
                continue;
            }
            if idle_ms > 0
                && !partial
                && now.saturating_sub(conn.last_active_ms) >= idle_ms
                && cbs.as_mut().is_none_or(|cb| cb.is_conn_idle(id))
            {
                ids.push(id);
            }
        }
        st.callbacks = cbs;
        ids
    };
    for id in expired {
        remove_and_notify_disconnect(&state, id);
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
        unsafe {
            free_state_handle(h, uv.poll_size);
        }
    }
}
pub(crate) unsafe extern "C" fn on_check_handle_close(h: *mut c_void) {
    if let Ok(uv) = uv_api() {
        unsafe {
            free_state_handle(h, uv.check_size);
        }
    }
}
pub(crate) unsafe extern "C" fn on_timer_handle_close(h: *mut c_void) {
    if let Ok(uv) = uv_api() {
        unsafe {
            free_state_handle(h, uv.timer_size);
        }
    }
}
