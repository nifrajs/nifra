//! Linux `io_uring` accept loop, CQE event driver, turn draining, and timer/libuv callbacks.

use std::cell::RefCell;
use std::ffi::{c_int, c_void};
use std::rc::Rc;

use crate::sys::{
    accept_next_client, close_sock, flush_write_buf_core, free_handle, handle_ctx, is_valid_sock,
    notify_writable, poll_handle_ctx, read_into_conn, restore_callbacks, uv_api, ConnCore,
    FlushAction, PreparedDispatch, ReadOutcome,
};

use super::{
    sync_conn_poll, CheckCtx, ListenerCancel, TimerCtx, UringConn, UringCtx, UringServer,
    UringState, CANCEL_EVENT_ID, LISTENER_CANCEL_EVENT_ID, LISTENER_EVENT_ID,
};

unsafe fn accept_ready_uring(state_rc: &Rc<RefCell<UringState>>, now: std::time::Instant) {
    let mut st = state_rc.borrow_mut();
    if st.core.closed || !is_valid_sock(st.listener_fd) {
        return;
    }
    let nodelay = st.core.is_tcp && st.core.cfg.tcp_nodelay;
    while let Some(accepted) = {
        let live_conns = st.conns.len();
        let max_conns = st.core.cfg.max_connections;
        let st_ref = &mut *st;
        accept_next_client(
            st_ref.listener_fd,
            &mut st_ref.core.spare_fd,
            live_conns,
            max_conns,
            &st_ref.core.tls,
            nodelay,
        )
    } {
        let Some(conn_id) = st.conns.alloc_with(|_| UringConn {
            core: ConnCore::new(accepted.sock, accepted.peer_ip, accepted.tls, now),
            poll_seq: 1,
            armed_mask: 0,
        }) else {
            close_sock(accepted.sock);
            continue;
        };
        let st_ref = &mut *st;
        let armed = st_ref
            .conns
            .get_mut(conn_id)
            .is_some_and(|conn| sync_conn_poll(st_ref.ring.as_mut(), conn, conn_id, true));
        if !armed {
            st_ref.remove_and_close_conn(conn_id);
        }
    }
    let _ = st.arm_listener();
}

unsafe fn drive_uring_conn(
    state_rc: &Rc<RefCell<UringState>>,
    conn_id: u32,
    revents: u32,
    now: std::time::Instant,
) {
    let mut remove = (revents & (libc::POLLERR as u32 | libc::POLLNVAL as u32)) != 0;
    let mut read = ReadOutcome::default();
    let mut scratch;
    let mut fire_writable = false;
    let mut dispatch_state: Option<PreparedDispatch> = None;

    {
        let mut st = state_rc.borrow_mut();
        if st.core.closed {
            return;
        }
        scratch = st.core.take_read_scratch();

        let want_read = (revents & (libc::POLLIN as u32 | libc::POLLHUP as u32)) != 0;
        if !remove && want_read {
            if let Some(conn) = st.conns.get_mut(conn_id) {
                read = read_into_conn(&mut conn.core, &mut scratch, now, |_| {});
                remove |= read.remove;
            }
        }
        if read.read_ended {
            st.read_ended.push(conn_id);
            st.core.turn_dirty = true;
        }

        if !remove && read.has_data() {
            let st_ref = &mut *st;
            dispatch_state = st_ref
                .core
                .prepare_read_dispatch(&mut st_ref.conns, &read, conn_id);
        } else if !remove {
            let st_ref = &mut *st;
            if let Some(conn) = st_ref.conns.get_mut(conn_id) {
                if conn.core.close_after_write
                    || conn.core.write_pos < conn.core.write_buf.len()
                    || (revents & libc::POLLOUT as u32) != 0
                {
                    let fa = flush_write_buf_core(&mut conn.core);
                    if fa == FlushAction::Close {
                        remove = true;
                    } else {
                        if fa == FlushAction::DisarmWritable {
                            fire_writable = true;
                        }
                        sync_conn_poll(st_ref.ring.as_mut(), conn, conn_id, true);
                    }
                } else {
                    sync_conn_poll(st_ref.ring.as_mut(), conn, conn_id, true);
                }
            }
        }

        if dispatch_state.is_none() && remove {
            st.remove_and_close_conn(conn_id);
            st.core.return_read_scratch(scratch);
            return;
        }
    }

    if let Some(mut d) = dispatch_state {
        let (action, run) = d.invoke_run(
            conn_id,
            read.direct_len,
            scratch,
            now,
            (revents & libc::POLLOUT as u32) != 0,
        );
        let mut st = state_rc.borrow_mut();
        let st_ref = &mut *st;
        let Some(res) = st_ref.core.finish_conn_dispatch(
            d,
            action,
            run,
            st_ref.conns.get_mut(conn_id).map(|c| &mut c.core),
            |_, _| {},
        ) else {
            return;
        };
        if let Some(res) = res {
            remove |= res.remove;
            fire_writable |= res.fire_writable;
            if !remove {
                if let Some(conn) = st_ref.conns.get_mut(conn_id) {
                    if !sync_conn_poll(st_ref.ring.as_mut(), conn, conn_id, true) {
                        remove = true;
                    }
                }
            }
        }
        if remove {
            st_ref.remove_and_close_conn(conn_id);
        }
    } else {
        state_rc.borrow_mut().core.return_read_scratch(scratch);
    }

    if fire_writable {
        notify_writable(state_rc, conn_id, |s| &s.core, |s| &mut s.core);
    }
}

pub(super) unsafe extern "C" fn on_uring_event(handle: *mut c_void, status: c_int, _events: c_int) {
    let Some((_uv, ctx)) = poll_handle_ctx::<UringCtx>(handle, status) else {
        return;
    };
    let state_rc = Rc::clone(&ctx.state);
    let evfd = ctx.evfd;

    let mut counter: u64 = 0;
    loop {
        let n = libc::read(evfd, (&mut counter as *mut u64).cast(), 8);
        if n <= 0 {
            break;
        }
    }

    let now = {
        let mut st = state_rc.borrow_mut();
        if st.core.closed {
            return;
        }
        st.in_poll_loop = true;
        let now = st.core.tick_now(false);
        let mut cqe_scratch = std::mem::take(&mut st.cqe_scratch);
        cqe_scratch.clear();
        if let Some(ref mut ring) = st.ring {
            let _ = ring.submit();
            let cq = ring.completion();
            for entry in cq {
                cqe_scratch.push((entry.user_data(), entry.result()));
            }
        }
        st.cqe_scratch = cqe_scratch;
        now
    };

    let count = state_rc.borrow().cqe_scratch.len();
    for idx in 0..count {
        let (ud, res) = state_rc.borrow().cqe_scratch[idx];
        if ud == CANCEL_EVENT_ID {
            continue;
        }
        if ud == LISTENER_CANCEL_EVENT_ID {
            if res < 0 {
                state_rc.borrow_mut().listener_cancel = ListenerCancel::Unqueued;
            }
            continue;
        }
        if ud == LISTENER_EVENT_ID {
            let mut st = state_rc.borrow_mut();
            st.listener_armed = false;
            if st.listener_stopping {
                st.release_listener();
            } else if res < 0 {
                let _ = st.arm_listener();
            } else {
                drop(st);
                accept_ready_uring(&state_rc, now);
            }
            continue;
        }
        let conn_id = (ud & 0xffff_ffff) as u32;
        let seq = (ud >> 32) as u32;
        let matches = state_rc
            .borrow()
            .conns
            .get(conn_id)
            .is_some_and(|c| c.poll_seq == seq);
        if !matches {
            continue;
        }
        {
            let mut st = state_rc.borrow_mut();
            if let Some(conn) = st.conns.get_mut(conn_id) {
                conn.armed_mask = 0;
            }
        }
        let revents = if res < 0 {
            libc::POLLERR as u32
        } else {
            res as u32
        };
        drive_uring_conn(&state_rc, conn_id, revents, now);
    }

    flush_turn_end(&state_rc);
    let mut st = state_rc.borrow_mut();
    st.in_poll_loop = false;
    if !st.core.closed {
        st.submit_ring();
    }
}

fn flush_turn_end(state_rc: &Rc<RefCell<UringState>>) {
    let (cb, disconnects, writable, turn_dirty) = {
        let mut st = state_rc.borrow_mut();
        if st.core.closed {
            return;
        }
        let turn_dirty = st.core.turn_dirty;
        st.core.turn_dirty = false;
        let disconnects = std::mem::take(&mut st.pending_disconnects);
        let writable = std::mem::take(&mut st.core.pending_writable);
        let cb = if turn_dirty || !disconnects.is_empty() || !writable.is_empty() {
            st.core.callbacks.take()
        } else {
            None
        };
        (cb, disconnects, writable, turn_dirty)
    };
    let Some(mut handler) = cb else {
        return;
    };
    for conn_id in disconnects {
        handler.on_disconnect(conn_id);
    }
    if turn_dirty {
        handler.on_turn_end();
        let read_ended = {
            let st = state_rc.borrow();
            if st.read_ended.is_empty() {
                Vec::new()
            } else {
                st.read_ended.clone()
            }
        };
        for id in read_ended {
            handler.on_read_end(id);
        }
    }
    for conn_id in writable {
        if state_rc.borrow().conns.get(conn_id).is_some() {
            handler.on_writable(conn_id);
        }
    }
    let mut st = state_rc.borrow_mut();
    if !st.core.closed {
        let mut i = 0;
        while i < st.read_ended.len() {
            let id = st.read_ended[i];
            if !handler.has_pending_requests(id) {
                st.read_ended.swap_remove(i);
                let st_ref = &mut *st;
                if let Some(conn) = st_ref.conns.get_mut(id) {
                    conn.core.close_after_write = true;
                    let fa = flush_write_buf_core(&mut conn.core);
                    if fa == FlushAction::Close
                        || (fa != FlushAction::None
                            && !sync_conn_poll(st_ref.ring.as_mut(), conn, id, false))
                    {
                        st_ref.remove_and_close_conn(id);
                    }
                }
            } else {
                i += 1;
            }
        }
        if !st.pending_disconnects.is_empty() {
            st.arm_check();
        }
        st.core.callbacks = Some(handler);
        st.submit_ring();
    }
}

pub(super) unsafe extern "C" fn on_check_event(handle: *mut c_void) {
    let Some((uv, ctx)) = handle_ctx::<CheckCtx>(handle) else {
        return;
    };
    let state_rc = Rc::clone(&ctx.state);
    {
        let mut st = state_rc.borrow_mut();
        st.check_armed = false;
        if !st.core.closed {
            let _ = (uv.check_stop)(handle);
        }
    }
    flush_turn_end(&state_rc);
}

pub(super) unsafe extern "C" fn on_timer_event(handle: *mut c_void) {
    let Some((_uv, ctx)) = handle_ctx::<TimerCtx>(handle) else {
        return;
    };
    let state_rc = Rc::clone(&ctx.state);

    let (replies, cb) = {
        let mut st = state_rc.borrow_mut();
        if st.core.closed {
            return;
        }
        if st.listener_stopping && st.listener_armed {
            st.cancel_listener_poll();
        }
        let Some(now) = st.core.on_timer_tick() else {
            return;
        };
        let st = &mut *st;
        let ring = &mut st.ring;
        let (close, replies) = st.conns.run_timeout_sweep(
            now,
            st.core.cfg,
            st.core.callbacks.as_deref_mut(),
            |conn, id, fa| {
                fa == FlushAction::None || sync_conn_poll(ring.as_mut(), conn, id, false)
            },
        );
        for id in close {
            st.remove_and_close_conn(id);
        }
        st.submit_ring();
        (replies, st.core.callbacks.take())
    };
    restore_callbacks(
        &state_rc,
        cb,
        |h| h.flush_aborted(),
        |s| s.core.closed,
        |s, h| s.core.callbacks = Some(h),
    );
    let srv = UringServer {
        state: Rc::clone(&state_rc),
    };
    for (id, reply) in replies {
        srv.write_to_conn(id, &reply, false, false);
    }
    flush_turn_end(&state_rc);
}

pub(super) unsafe extern "C" fn on_uring_close(handle: *mut c_void) {
    if let Ok(uv) = uv_api() {
        let data = (uv.handle_get_data)(handle);
        if !data.is_null() {
            let ctx = Box::from_raw(data as *mut UringCtx);
            if ctx.evfd >= 0 {
                libc::close(ctx.evfd);
            }
            drop(ctx);
        }
        free_handle(handle, uv.poll_size);
    }
}
