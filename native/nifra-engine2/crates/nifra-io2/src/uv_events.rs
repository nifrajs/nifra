//! `libuv` event and handle-close callbacks for `UvServer`.

#![cfg(unix)]

use std::cell::{Cell, RefCell};
use std::ffi::{c_int, c_void};
use std::os::fd::AsRawFd;
use std::rc::Rc;
use std::time::{SystemTime, UNIX_EPOCH};

use nifra_http2::date;

use crate::conn::{ConnCore, FlushAction, ReadOutcome};
use crate::listener::accept_nonblocking;
use crate::uv::{ClientConn, ConnAction, UvPollState};
use crate::uv_close::close_client_handle;

/// How long a closing connection may sit on output its peer is not reading when no response
/// timeout is configured.
const CLOSING_STALL_MS: u64 = 5_000;
use crate::uv_ffi::{alloc_handle, free_handle, uv_api, UvApi, UV_READABLE, UV_WRITABLE};

/// Whether a streamed body that just became active starts a new header deadline. It continues the
/// running one only when its head spilled over from the previous read and began there, not after
/// bytes of an earlier request in the read that finished it.
fn restarts_header_deadline(
    was_streaming: bool,
    head_carried_over: bool,
    head_fresh: bool,
    has_deadline: bool,
) -> bool {
    was_streaming || !head_carried_over || head_fresh || !has_deadline
}

thread_local! {
    static LOOP: Cell<*mut c_void> = const { Cell::new(std::ptr::null_mut()) };
}

/// Remember this thread's loop so `loop_now_ms` can read its clock outside a connection callback.
pub(crate) fn bind_loop(uv_loop: *mut c_void) {
    LOOP.with(|l| l.set(uv_loop));
}

/// Loop time in milliseconds: the one clock every connection timestamp and deadline uses, so
/// values from different call sites always compare. `0` before a loop is bound.
#[inline]
pub fn loop_now_ms() -> u64 {
    let uv_loop = LOOP.with(Cell::get);
    match uv_api() {
        // SAFETY: a bound loop outlives the server on this thread, and `uv_now` only reads it.
        Ok(uv) if !uv_loop.is_null() => unsafe { (uv.now)(uv_loop) },
        _ => 0,
    }
}

pub(crate) struct ClientCtx {
    pub state: Rc<RefCell<UvPollState>>,
    pub conn_id: u32,
}

pub(crate) fn sync_poll_mask(uv: &UvApi, conn: &ClientConn) {
    let mut mask = 0;
    if !conn.core.read_ended && !conn.core.read_paused {
        mask |= UV_READABLE;
    }
    if conn.core.writable_armed {
        mask |= UV_WRITABLE;
    }
    // SAFETY: `conn.poll_handle` is an active poll handle on this loop.
    unsafe {
        if mask == 0 {
            (uv.poll_stop)(conn.poll_handle);
        } else {
            (uv.poll_start)(conn.poll_handle, mask, on_client_event);
        }
    }
}

/// Clone the `Rc<RefCell<UvPollState>>` stored in a libuv handle's data pointer.
///
/// # Safety
/// `handle` must be an initialized libuv handle whose data pointer is null or a leaked `Box<Rc<RefCell<UvPollState>>>`.
unsafe fn clone_poll_state(uv: &UvApi, handle: *mut c_void) -> Option<Rc<RefCell<UvPollState>>> {
    // SAFETY: Caller guarantees `handle` data is null or a live `Rc<RefCell<UvPollState>>` pointer.
    unsafe {
        let ptr = (uv.handle_get_data)(handle).cast::<Rc<RefCell<UvPollState>>>();
        (!ptr.is_null()).then(|| Rc::clone(&*ptr))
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
    let Some(state) = (unsafe { clone_poll_state(uv, handle) }) else {
        return;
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
                    // SAFETY: `listener_poll` and `timer_handle` are active handles on this loop.
                    unsafe {
                        (uv.poll_stop)(st.listener_poll);
                        if !st.timer_handle.is_null() {
                            (uv.ref_)(st.timer_handle);
                        }
                    }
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
        // SAFETY: `st.uv_loop` is valid on this thread.
        let now = unsafe { (uv.now)(st.uv_loop) };
        let Some(conn_id) = st.conns.insert(ClientConn {
            core,
            poll_handle,
            last_active_ms: now,
            req_start_ms: None,
            headers_partial: false,
            req_stream_id: None,
            write_stall_since_ms: None,
            was_busy: false,
            accepted_ms: now,
            progress_seen: 0,
            resp_ref_ms: None,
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
            let uv_loop = st.uv_loop;
            if let Some(conn) = st.conns.get_mut(conn_id) {
                let before = conn.core.pending_write_bytes();
                let act = conn.core.flush_queued();
                let after = conn.core.pending_write_bytes();
                if after == 0 {
                    conn.write_stall_since_ms = None;
                } else if after < before || conn.write_stall_since_ms.is_none() {
                    // SAFETY: `uv_loop` is valid on this thread.
                    conn.write_stall_since_ms = Some(unsafe { (uv.now)(uv_loop) });
                }
                match act {
                    FlushAction::Close | FlushAction::CloseDropped => close_now = true,
                    FlushAction::DisarmWritable => {
                        sync_poll_mask(uv, conn);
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
    let (outcome, mut cbs, read_buf_snap, mut reply_bytes) = {
        let mut st = state.borrow_mut();
        let UvPollState {
            ref mut conns,
            ref mut read_scratch,
            ref mut reply_scratch,
            ref mut tls_out_scratch,
            ref mut callbacks,
            ..
        } = *st;
        let Some(conn) = conns.get_mut(conn_id) else {
            return;
        };
        let outcome = conn.core.read_nonblocking(read_scratch, tls_out_scratch);
        if conn.core.writable_armed && outcome != ReadOutcome::Error {
            sync_poll_mask(uv, conn);
        }
        match outcome {
            ReadOutcome::Data => {
                let buf = std::mem::take(&mut conn.core.read_buf);
                let mut reply = std::mem::take(reply_scratch);
                reply.clear();
                (outcome, callbacks.take(), buf, reply)
            }
            ReadOutcome::Eof => {
                sync_poll_mask(uv, conn);
                (outcome, callbacks.take(), Vec::new(), Vec::new())
            }
            ReadOutcome::WouldBlock | ReadOutcome::Error | ReadOutcome::Closing => {
                (outcome, None, Vec::new(), Vec::new())
            }
        }
    };
    match outcome {
        ReadOutcome::Error => {
            remove_and_notify_disconnect(state, conn_id);
            return;
        }
        ReadOutcome::Eof => {
            finish_eof(state, conn_id, cbs);
            return;
        }
        ReadOutcome::WouldBlock | ReadOutcome::Closing => return,
        ReadOutcome::Data => {}
    }
    let action = if let Some(ref mut cb) = cbs {
        cb.on_data(conn_id, &read_buf_snap, &mut reply_bytes)
    } else {
        ConnAction::CloseNow
    };
    let body_req_id = cbs.as_mut().and_then(|cb| cb.body_receiving_id(conn_id));
    let head_fresh =
        body_req_id.is_some() && cbs.as_mut().is_some_and(|cb| cb.body_head_fresh(conn_id));
    let mut close_now = false;
    let mut eof_after_data = false;
    {
        let mut st = state.borrow_mut();
        st.callbacks = cbs;
        st.turn_dirty = true;
        let has_to = st.cfg.idle_timeout_ms > 0
            || st.cfg.request_timeout_ms > 0
            || st.cfg.headers_timeout_ms > 0
            || st.cfg.response_timeout_ms > 0;
        // SAFETY: `st.uv_loop` is valid on this thread.
        let now = unsafe { (uv.now)(st.uv_loop) };
        let max_write = st.cfg.max_write_buf_bytes;
        let UvPollState {
            ref mut conns,
            ref mut tls_enc_scratch,
            ..
        } = *st;
        if let Some(conn) = conns.get_mut(conn_id) {
            conn.core.read_buf = read_buf_snap;
            match action {
                ConnAction::Continue { consumed } | ConnAction::RefusePending { consumed } => {
                    if matches!(action, ConnAction::RefusePending { .. }) {
                        conn.core.drain_before_close = true;
                    }
                    conn.core.consume_read(consumed);
                    conn.last_active_ms = now;
                    // Armed by the first read of a response's request only: later input must not
                    // push the response deadline back.
                    conn.resp_ref_ms.get_or_insert(now);
                    let head_carried_over = std::mem::replace(
                        &mut conn.headers_partial,
                        body_req_id.is_none() && !conn.core.read_buf.is_empty(),
                    );
                    if has_to {
                        if conn.core.read_buf.is_empty() && body_req_id.is_none() {
                            conn.req_start_ms = None;
                            conn.req_stream_id = None;
                        } else if body_req_id.is_some() {
                            if conn.req_stream_id != body_req_id {
                                let was_streaming = conn.req_stream_id.is_some();
                                conn.req_stream_id = body_req_id;
                                if restarts_header_deadline(
                                    was_streaming,
                                    head_carried_over,
                                    head_fresh,
                                    conn.req_start_ms.is_some(),
                                ) {
                                    conn.req_start_ms = Some(now);
                                }
                            } else if conn.req_start_ms.is_none() {
                                conn.req_start_ms = Some(now);
                            }
                        } else {
                            if conn.req_stream_id.is_some()
                                || consumed > 0
                                || conn.req_start_ms.is_none()
                            {
                                conn.req_stream_id = None;
                                conn.req_start_ms = Some(now);
                            }
                        }
                    }
                    if !reply_bytes.is_empty() {
                        close_now = write_reply_and_track_stall(
                            uv,
                            conn,
                            &reply_bytes,
                            false,
                            tls_enc_scratch,
                            max_write,
                            now,
                        );
                    }
                    if !close_now && conn.core.read_ended {
                        sync_poll_mask(uv, conn);
                        eof_after_data = true;
                    }
                }
                ConnAction::CloseAfterWrite { consumed }
                | ConnAction::RefuseAfterWrite { consumed } => {
                    if matches!(action, ConnAction::RefuseAfterWrite { .. }) {
                        conn.core.drain_before_close = true;
                    }
                    conn.core.consume_read(consumed);
                    close_now = write_reply_and_track_stall(
                        uv,
                        conn,
                        &reply_bytes,
                        true,
                        tls_enc_scratch,
                        max_write,
                        now,
                    );
                }
                ConnAction::CloseNow => close_now = true,
            }
        }
        reply_bytes.clear();
        if reply_bytes.capacity() > crate::conn::SHRINK_THRESHOLD {
            reply_bytes.shrink_to(4096);
        }
        st.reply_scratch = reply_bytes;
    }
    if close_now {
        remove_and_notify_disconnect(state, conn_id);
        return;
    }
    if eof_after_data {
        let cbs = state.borrow_mut().callbacks.take();
        finish_eof(state, conn_id, cbs);
    }
}

fn write_reply_and_track_stall(
    uv: &UvApi,
    conn: &mut ClientConn,
    reply_bytes: &[u8],
    close_after: bool,
    tls_enc_scratch: &mut Vec<u8>,
    max_write: usize,
    now: u64,
) -> bool {
    let mut close_now = false;
    match conn
        .core
        .write_direct_or_queue(reply_bytes, close_after, tls_enc_scratch, max_write)
    {
        FlushAction::Close | FlushAction::CloseDropped => close_now = true,
        FlushAction::ArmWritable => {
            if conn.write_stall_since_ms.is_none() {
                conn.write_stall_since_ms = Some(now);
            }
            sync_poll_mask(uv, conn);
        }
        _ => {}
    }
    if conn.core.pending_write_bytes() == 0 {
        conn.write_stall_since_ms = None;
    } else if conn.write_stall_since_ms.is_none() {
        conn.write_stall_since_ms = Some(now);
    }
    close_now
}

fn finish_eof(
    state: &Rc<RefCell<UvPollState>>,
    conn_id: u32,
    mut cbs: Option<Box<dyn crate::uv::UvCallbacks>>,
) {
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
}

fn resume_listener_if_paused(st: &mut UvPollState) {
    if st.listener_paused && !st.closed && !st.listener_poll.is_null() {
        st.listener_paused = false;
        // SAFETY: `listener_poll` was stopped by `on_listener_event` and is still open.
        unsafe {
            (st.uv.poll_start)(st.listener_poll, UV_READABLE, on_listener_event);
            if !st.timer_handle.is_null() {
                (st.uv.unref)(st.timer_handle);
            }
        }
    }
}

fn remove_and_notify_disconnect(state: &Rc<RefCell<UvPollState>>, conn_id: u32) {
    let mut cbs = {
        let mut st = state.borrow_mut();
        let uv = st.uv;
        if let Some(mut c) = st.conns.remove(conn_id) {
            if c.core.drain_before_close {
                c.core.drain_unread_and_shutdown();
            }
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
    let Some(state) = (unsafe { clone_poll_state(uv, handle) }) else {
        return;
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
    let wall_now = now_ms();
    date::set_cached_secs(wall_now / 1000);
    let Ok(uv) = uv_api() else { return };
    // SAFETY: `handle` data holds a leaked `Box<Rc<RefCell<UvPollState>>>`.
    let Some(state) = (unsafe { clone_poll_state(uv, handle) }) else {
        return;
    };
    let mut aborted: Vec<u32> = Vec::new();
    let expired = {
        let mut st = state.borrow_mut();
        // SAFETY: `st.uv_loop` is valid on this thread.
        let now = unsafe { (uv.now)(st.uv_loop) };
        st.cached_now_ms = now;
        resume_listener_if_paused(&mut st);
        let idle_ms = st.cfg.idle_timeout_ms;
        let req_ms = st.cfg.request_timeout_ms;
        let hdr_ms = st.cfg.headers_timeout_ms;
        let resp_ms = st.cfg.response_timeout_ms;
        if st.closed {
            return;
        }
        let partial_limit = match (req_ms, hdr_ms) {
            (0, h) => h,
            (r, 0) => r,
            (r, h) => r.min(h),
        };
        let max_write = st.cfg.max_write_buf_bytes;
        let mut cbs = st.callbacks.take();
        let UvPollState {
            ref mut conns,
            ref mut tls_enc_scratch,
            ..
        } = *st;
        let mut ids = Vec::new();
        let mut tick_reply = Vec::new();
        for (id, conn) in conns.iter_mut() {
            if let Some(ref mut cb) = cbs {
                tick_reply.clear();
                if (req_ms > 0 || partial_limit > 0)
                    && cb.expire_h2_streams(
                        id,
                        now,
                        req_ms,
                        partial_limit,
                        &mut tick_reply,
                        &mut aborted,
                    )
                {
                    ids.push(id);
                    continue;
                }
                let tick_close = if conn.core.pending_write_bytes() == 0 {
                    cb.on_conn_tick(id, now, conn.last_active_ms, idle_ms, &mut tick_reply)
                } else {
                    let stalled = conn
                        .write_stall_since_ms
                        .map_or(0, |s| now.saturating_sub(s));
                    cb.on_conn_tick_blocked(
                        id,
                        now,
                        conn.last_active_ms,
                        stalled,
                        idle_ms,
                        &mut tick_reply,
                    )
                };
                if !tick_reply.is_empty() || tick_close {
                    match conn.core.write_direct_or_queue(
                        &tick_reply,
                        tick_close,
                        tls_enc_scratch,
                        max_write,
                    ) {
                        FlushAction::Close | FlushAction::CloseDropped => {
                            ids.push(id);
                            continue;
                        }
                        FlushAction::ArmWritable => {
                            if conn.write_stall_since_ms.is_none() {
                                conn.write_stall_since_ms = Some(now);
                            }
                            sync_poll_mask(uv, conn);
                        }
                        _ => {}
                    }
                    if tick_close {
                        // A closing connection whose peer stopped reading still owes a stall deadline,
                        // even with the response timeout off.
                        if conn.core.pending_write_bytes() > 0 {
                            let limit = if resp_ms > 0 {
                                resp_ms
                            } else {
                                CLOSING_STALL_MS
                            };
                            let since = *conn.write_stall_since_ms.get_or_insert(now);
                            if now.saturating_sub(since) >= limit {
                                ids.push(id);
                            }
                        }
                        continue;
                    }
                }
            }
            if idle_ms == 0 && req_ms == 0 && hdr_ms == 0 && resp_ms == 0 && !conn.core.tls_failed {
                continue;
            }
            let has_pending_output = conn.core.pending_write_bytes() > 0;
            if has_pending_output {
                let stall_since = *conn.write_stall_since_ms.get_or_insert(now);
                // A session that failed owes only its alert: a peer that does not read it is not
                // waited on, even with the response timeout off.
                let limit = match (resp_ms, conn.core.tls_failed) {
                    (0, true) => CLOSING_STALL_MS,
                    (ms, _) => ms,
                };
                if limit > 0 && now.saturating_sub(stall_since) >= limit {
                    ids.push(id);
                    continue;
                }
            } else {
                conn.write_stall_since_ms = None;
            }
            // A handshake that never completes gets the shorter enabled receive budget from accept,
            // even when the idle timeout is off; completed handshakes are not affected.
            if partial_limit > 0
                && now.saturating_sub(conn.accepted_ms) >= partial_limit
                && conn.core.tls.as_ref().is_some_and(|t| t.is_handshaking())
            {
                ids.push(id);
                continue;
            }
            let body_receiving = cbs
                .as_mut()
                .is_some_and(|cb| cb.body_receiving_id(id).is_some());
            let partial =
                conn.req_start_ms.is_some() && (!conn.core.read_buf.is_empty() || body_receiving);
            if partial {
                let hdr_done =
                    body_receiving || cbs.as_mut().is_some_and(|cb| cb.is_header_complete(id));
                let limit = if hdr_done { req_ms } else { partial_limit };
                if limit > 0 && now.saturating_sub(conn.req_start_ms.unwrap_or(now)) >= limit {
                    ids.push(id);
                    continue;
                }
            }
            if conn.core.written_total != conn.progress_seen {
                // Response bytes left since the last sweep: the deadline runs from that progress.
                conn.progress_seen = conn.core.written_total;
                conn.last_active_ms = now;
                conn.resp_ref_ms = Some(now);
            }
            if !has_pending_output {
                let elapsed = now.saturating_sub(conn.last_active_ms);
                let idle = cbs.as_mut().is_none_or(|cb| cb.is_conn_idle(id));
                if !idle {
                    conn.was_busy = true;
                } else {
                    conn.resp_ref_ms = None;
                    if conn.was_busy {
                        // The response just finished: the keep-alive idle window starts now, not at the read.
                        conn.was_busy = false;
                        conn.last_active_ms = now;
                        continue;
                    }
                }
                if (!partial && idle && idle_ms > 0 && elapsed >= idle_ms)
                    || (!idle
                        && resp_ms > 0
                        && now.saturating_sub(conn.resp_ref_ms.unwrap_or(conn.last_active_ms))
                            >= resp_ms
                        && cbs.as_mut().is_some_and(|cb| cb.is_awaiting_response(id)))
                {
                    ids.push(id);
                }
            }
        }
        st.callbacks = cbs;
        // Timer callbacks can queue notifications for JS (expired HTTP/2 WebSockets); the check
        // handle delivers them only on a dirty turn.
        st.turn_dirty = true;
        ids
    };
    if !aborted.is_empty() {
        let mut cbs = state.borrow_mut().callbacks.take();
        if let Some(ref mut cb) = cbs {
            for req_id in aborted {
                cb.notify_aborted(req_id);
            }
        }
        state.borrow_mut().callbacks = cbs;
    }
    for id in expired {
        remove_and_notify_disconnect(&state, id);
    }
}

#[cfg(test)]
mod tests {
    use super::restarts_header_deadline;

    #[test]
    fn header_deadline_survives_only_the_requests_own_head() {
        assert!(!restarts_header_deadline(false, true, false, true));
        assert!(restarts_header_deadline(false, true, true, true));
        assert!(restarts_header_deadline(false, false, false, true));
        assert!(restarts_header_deadline(true, true, false, true));
        assert!(restarts_header_deadline(false, true, false, false));
    }
}
