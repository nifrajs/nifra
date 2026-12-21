//! Raw libuv C poll/check/close/timer callbacks.

use super::poll_state::{
    apply_uv_flush_action, close_client_handle, flush_uv_poll_write, CheckCtx, ClientCtx,
    ListenerCtx, TimerCtx, UvConn, UvPollState,
};
use super::*;

pub(super) unsafe extern "C" fn on_listener_event(
    handle: *mut c_void,
    status: c_int,
    _events: c_int,
) {
    let Some((uv, ctx)) = poll_handle_ctx::<ListenerCtx>(handle, status) else {
        return;
    };
    let mut st = ctx.state.borrow_mut();
    if st.core.closed {
        return;
    }
    let uv_loop = st.core.uv_loop;
    let nodelay = st.core.is_tcp && st.core.cfg.tcp_nodelay;
    let now = st.core.tick_now(false);

    while let Some(accepted) = {
        let live_conns = st.conns.len();
        let max_conns = st.core.cfg.max_connections;
        let st_ref = &mut *st;
        accept_next_client(
            ctx.fd,
            &mut st_ref.core.spare_fd,
            live_conns,
            max_conns,
            &st_ref.core.tls,
            nodelay,
        )
    } {
        let client_fd = accepted.sock;
        // The slot is taken before libuv is handed the handle: a full slab then frees an
        // uninitialised handle, which libuv does not yet own.
        let poll_handle = alloc_handle(uv.poll_size);
        let Some(conn_id) = st.conns.alloc_with(|_| UvConn {
            core: ConnCore::new(client_fd, accepted.peer_ip, accepted.tls, now),
            poll_handle,
        }) else {
            free_handle(poll_handle, uv.poll_size);
            close_sock(client_fd);
            continue;
        };
        if (uv.poll_init_socket)(uv_loop, poll_handle, to_uv_os_sock(client_fd)) != 0 {
            st.conns.remove(conn_id);
            free_handle(poll_handle, uv.poll_size);
            close_sock(client_fd);
            continue;
        }

        let c_ctx = Box::into_raw(Box::new(ClientCtx {
            state: Rc::clone(&ctx.state),
            conn_id,
            fd: client_fd,
        }));
        (uv.handle_set_data)(poll_handle, c_ctx.cast());

        if (uv.poll_start)(poll_handle, UV_READABLE, on_client_event) != 0 {
            st.conns.remove(conn_id);
            (uv.close)(poll_handle, on_client_close);
            continue;
        }
    }
}

pub(super) unsafe extern "C" fn on_client_event(handle: *mut c_void, status: c_int, events: c_int) {
    let Some((uv, ctx)) = handle_ctx::<ClientCtx>(handle) else {
        return;
    };
    let conn_id = ctx.conn_id;
    let state_rc = Rc::clone(&ctx.state);

    let mut remove = status < 0;
    let mut read = ReadOutcome::default();
    let mut scratch;
    let now;
    let mut fire_writable = false;
    let mut dispatch_state: Option<PreparedDispatch> = None;

    {
        let mut st = state_rc.borrow_mut();
        if st.core.closed {
            return;
        }
        now = st.core.tick_now(false);
        scratch = st.core.take_read_scratch();

        if !remove && (events & UV_READABLE) != 0 {
            if let Some(conn) = st.conns.get_mut(conn_id) {
                read = read_into_conn(&mut conn.core, &mut scratch, now, |_| {});
                remove |= read.remove;

                if read.read_ended {
                    if conn.core.writable_armed {
                        (uv.poll_start)(conn.poll_handle, UV_WRITABLE, on_client_event);
                    } else {
                        (uv.poll_stop)(conn.poll_handle);
                    }
                }
            }
        }
        if read.read_ended {
            st.read_ended.insert(conn_id);
            st.core.turn_dirty = true;
        }

        if !remove && read.has_data() {
            let st_ref = &mut *st;
            dispatch_state = st_ref
                .core
                .prepare_read_dispatch(&mut st_ref.conns, &read, conn_id);
        } else if !remove {
            if let Some(conn) = st.conns.get_mut(conn_id) {
                flush_uv_poll_write(uv, conn, events, &mut remove, &mut fire_writable);
            }
        }

        if dispatch_state.is_none() && remove {
            if let Some(conn) = st.conns.remove(conn_id) {
                close_client_handle(uv, conn.poll_handle);
            }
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
            (events & UV_WRITABLE) != 0,
        );
        let mut st = state_rc.borrow_mut();
        let st_ref = &mut *st;
        let (poll_handle, conn_core) = match st_ref.conns.get_mut(conn_id) {
            Some(c) => (c.poll_handle, Some(&mut c.core)),
            None => (std::ptr::null_mut(), None),
        };
        let Some(res) = st_ref
            .core
            .finish_conn_dispatch(d, action, run, conn_core, |c, fa| {
                apply_uv_flush_action(uv, poll_handle, c.read_ended || c.is_read_paused(), fa);
            })
        else {
            return;
        };
        if let Some(res) = res {
            remove |= res.remove;
            fire_writable |= res.fire_writable;
        }
        if remove {
            if let Some(conn) = st_ref.conns.remove(conn_id) {
                close_client_handle(uv, conn.poll_handle);
            }
            return;
        }
    } else {
        state_rc.borrow_mut().core.return_read_scratch(scratch);
    }

    if fire_writable {
        notify_writable(&state_rc, conn_id, |s| &s.core, |s| &mut s.core);
    }
}

pub(super) unsafe extern "C" fn on_check_event(handle: *mut c_void) {
    let Some((uv, ctx)) = handle_ctx::<CheckCtx>(handle) else {
        return;
    };
    let state_rc = Rc::clone(&ctx.state);

    let cb = {
        let mut st = state_rc.borrow_mut();
        if st.core.closed || !st.core.turn_dirty {
            return;
        }
        st.core.turn_dirty = false;
        st.core.callbacks.take()
    };

    if let Some(mut handler) = cb {
        handler.on_turn_end();
        let writable = {
            let mut st = state_rc.borrow_mut();
            if st.core.pending_writable.is_empty() && st.read_ended.is_empty() {
                if !st.core.closed {
                    st.core.callbacks = Some(handler);
                }
                return;
            }
            std::mem::take(&mut st.core.pending_writable)
        };
        for id in writable {
            if state_rc.borrow().conns.get(id).is_some() {
                handler.on_writable(id);
            }
        }
        let read_ended: Vec<u32> = {
            let st = state_rc.borrow();
            if st.read_ended.is_empty() {
                Vec::new()
            } else {
                st.read_ended.iter().copied().collect()
            }
        };
        for id in read_ended {
            handler.on_read_end(id);
        }
        let mut st = state_rc.borrow_mut();
        if !st.core.closed {
            let finished: Vec<u32> = st
                .read_ended
                .iter()
                .copied()
                .filter(|id| !handler.has_pending_requests(*id))
                .collect();
            for id in finished {
                st.read_ended.remove(&id);
                if let Some(conn) = st.conns.get_mut(id) {
                    conn.core.close_after_write = true;
                    let fa = flush_write_buf_core(&mut conn.core);
                    if fa == FlushAction::Close {
                        if let Some(conn) = st.conns.remove(id) {
                            close_client_handle(uv, conn.poll_handle);
                        }
                    } else if fa != FlushAction::None {
                        apply_uv_flush_action(
                            uv,
                            conn.poll_handle,
                            conn.core.read_ended || conn.core.is_read_paused(),
                            fa,
                        );
                    }
                }
            }
            st.core.callbacks = Some(handler);
        }
    }
}

pub(super) unsafe extern "C" fn on_listener_close(handle: *mut c_void) {
    if let Ok(uv) = uv_api() {
        let data = (uv.handle_get_data)(handle);
        if !data.is_null() {
            let ctx = Box::from_raw(data as *mut ListenerCtx);
            close_sock(ctx.fd);
            drop(ctx);
        }
        free_handle(handle, uv.poll_size);
    }
}

pub(super) unsafe extern "C" fn on_client_close(handle: *mut c_void) {
    if let Ok(uv) = uv_api() {
        let data = (uv.handle_get_data)(handle);
        if !data.is_null() {
            let ctx = Box::from_raw(data as *mut ClientCtx);
            close_sock(ctx.fd);
            let callbacks = {
                let mut st = ctx.state.borrow_mut();
                st.read_ended.remove(&ctx.conn_id);
                st.core.callbacks.take()
            };
            if let Some(mut callbacks) = callbacks {
                callbacks.on_disconnect(ctx.conn_id);
                let mut st = ctx.state.borrow_mut();
                if !st.core.closed {
                    st.core.callbacks = Some(callbacks);
                }
            }
        }
        free_handle(handle, uv.poll_size);
    }
}

pub(super) unsafe extern "C" fn on_timer_event(handle: *mut c_void) {
    let Some((uv, ctx)) = handle_ctx::<TimerCtx>(handle) else {
        return;
    };
    let state_rc = Rc::clone(&ctx.state);

    let mut st = state_rc.borrow_mut();
    let Some(now) = st.core.on_timer_tick() else {
        return;
    };
    let st_ref = &mut *st;
    let (close, replies) = st_ref.conns.run_timeout_sweep(
        now,
        st_ref.core.cfg,
        st_ref.core.callbacks.as_deref_mut(),
        |conn, _id, fa| {
            let no_read = conn.core.read_ended || conn.core.is_read_paused();
            apply_uv_flush_action(uv, conn.poll_handle, no_read, fa);
            true
        },
    );
    for id in close {
        if let Some(conn) = st_ref.conns.remove(id) {
            close_client_handle(uv, conn.poll_handle);
        }
    }
    let cb = st_ref.core.callbacks.take();
    drop(st);
    restore_callbacks(
        &state_rc,
        cb,
        |h| h.flush_aborted(),
        |s| s.core.closed,
        |s, h| s.core.callbacks = Some(h),
    );
    for (id, reply) in replies {
        UvPollState::write_to_conn(&state_rc, id, &reply, false, false);
    }
}
