//! Linux `epoll` accept loop, client I/O dispatch, turn draining, and timer/libuv callbacks.

use std::cell::RefCell;
use std::ffi::{c_int, c_void};
use std::io;
use std::os::fd::RawFd;
use std::rc::Rc;

use crate::sys::{
    flush_write_buf_core, free_handle, handle_ctx, open_spare_fd, peer_ip_from_storage,
    poll_handle_ctx, read_into_conn, restore_callbacks, set_tcp_nodelay, socket_incoming_cpu,
    uv_api, write_buf_limit, write_bytes_or_queue, ConnCore, FlushAction, HalfClose,
    PreparedDispatch,
};

use super::{
    apply_epoll_flush_action, epoll_ctl_mod, flush_epoll_if_needed, CheckCtx, EpollCtx,
    EpollServer, EpollState, ReadyEvent, TimerCtx, LISTENER_EVENT_ID, MAX_EPOLL_EVENTS,
    MAX_INCOMING_CPUS,
};

unsafe fn accept_pending(st: &mut EpollState, now: std::time::Instant) {
    let lfd = st.listener_fd;
    if lfd < 0 || st.epfd < 0 {
        return;
    }
    let nodelay = st.core.is_tcp && st.core.cfg.tcp_nodelay && !st.listener_tcp_nodelay_inherited;

    loop {
        let mut storage: libc::sockaddr_storage = std::mem::zeroed();
        let mut addr_len = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
        let client_fd = libc::accept4(
            lfd,
            (&mut storage as *mut libc::sockaddr_storage).cast(),
            &mut addr_len,
            libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC,
        );
        if client_fd < 0 {
            let err = io::Error::last_os_error();
            match err.raw_os_error() {
                Some(libc::EMFILE | libc::ENFILE) if st.core.spare_fd >= 0 => {
                    libc::close(st.core.spare_fd);
                    let shed = libc::accept4(
                        lfd,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC,
                    );
                    if shed >= 0 {
                        libc::close(shed);
                    }
                    st.core.spare_fd = open_spare_fd();
                    continue;
                }
                Some(libc::ECONNABORTED | libc::EPROTO | libc::EINTR) => continue,
                _ => break,
            }
        }
        if st.core.cfg.max_connections > 0 && st.conns.len() >= st.core.cfg.max_connections {
            libc::close(client_fd);
            continue;
        }

        let tls_conn = match &st.core.tls {
            Some(store) => match store.new_connection() {
                Ok(c) => Some(c),
                Err(_) => {
                    libc::close(client_fd);
                    continue;
                }
            },
            None => None,
        };
        let incoming_cpu = if st.cpu_order {
            let cpu = socket_incoming_cpu(client_fd);
            if cpu >= 0 {
                let cpus = (cpu as u32).saturating_add(1).min(MAX_INCOMING_CPUS);
                if cpus > st.max_incoming_cpus {
                    st.max_incoming_cpus = cpus;
                }
            }
            cpu
        } else {
            -1
        };
        let peer_ip = peer_ip_from_storage(&storage);
        if nodelay {
            set_tcp_nodelay(client_fd);
        }

        let Some(conn_id) = st.conns.alloc_with(|_| {
            let mut core = ConnCore::new(client_fd, peer_ip, tls_conn, now);
            core.incoming_cpu = incoming_cpu;
            core
        }) else {
            libc::close(client_fd);
            continue;
        };

        let mut ev = libc::epoll_event {
            events: libc::EPOLLIN as u32,
            u64: u64::from(conn_id),
        };
        if libc::epoll_ctl(st.epfd, libc::EPOLL_CTL_ADD, client_fd, &mut ev) != 0 {
            st.conns.remove(conn_id);
            libc::close(client_fd);
        }
    }
}

unsafe fn handle_client_readable(
    state_rc: &Rc<RefCell<EpollState>>,
    conn_id: u32,
    events: u32,
    now: std::time::Instant,
) -> bool {
    let mut remove = false;
    let mut read_ended = false;
    let mut direct_len = 0usize;
    let mut scratch;
    let mut dispatch_state: Option<PreparedDispatch> = None;

    {
        let mut st = state_rc.borrow_mut();
        if st.core.closed {
            return false;
        }
        scratch = st.core.take_read_scratch();

        let st_ref = &mut *st;
        let epfd = st_ref.epfd;
        let cpu_order = st_ref.cpu_order;
        let mut max_cpus = st_ref.max_incoming_cpus;
        if let Some(conn) = st_ref.conns.get_mut(conn_id) {
            let outcome = read_into_conn(conn, &mut scratch, now, |c| {
                if cpu_order {
                    c.recv_count = c.recv_count.wrapping_add(1);
                    if c.incoming_cpu < 0 || (c.recv_count & 0x3ff) == 0 {
                        // SAFETY: `c.fd` is a valid open socket owned by this epoll reactor.
                        let cpu = unsafe { socket_incoming_cpu(c.fd) };
                        if cpu >= 0 {
                            c.incoming_cpu = cpu;
                            max_cpus =
                                max_cpus.max((cpu as u32).saturating_add(1).min(MAX_INCOMING_CPUS));
                        }
                    }
                }
            });
            direct_len = outcome.direct_len;
            read_ended = outcome.read_ended;
            remove = outcome.remove;

            if read_ended {
                if conn.writable_armed {
                    if !epoll_ctl_mod(epfd, conn.fd, conn_id, libc::EPOLLOUT as u32) {
                        conn.close_deadline = Some(now);
                    }
                } else {
                    libc::epoll_ctl(epfd, libc::EPOLL_CTL_DEL, conn.fd, std::ptr::null_mut());
                }
            }

            if !remove
                && !read_ended
                && direct_len > 0
                && events & libc::EPOLLOUT as u32 == 0
                && conn.write_buf.is_empty()
                && !conn.writable_armed
                && !conn.close_after_write
                && conn.cork_depth == 0
                && conn.half_close == HalfClose::None
                && st_ref.core.deferred.bytes.is_empty()
            {
                if let Some(callbacks) = st_ref.core.callbacks.as_mut() {
                    // SAFETY: `recv_nonblock` initialized the first `direct_len` bytes.
                    let bytes =
                        std::slice::from_raw_parts(scratch.as_ptr().cast::<u8>(), direct_len);
                    let out = &mut st_ref.core.scratch_write;
                    out.clear();
                    if callbacks.try_static(conn_id, bytes, out) {
                        conn.dispatching = false;
                        conn.partial_since = None;
                        let max_write = write_buf_limit(st_ref.core.cfg);
                        let fa = write_bytes_or_queue(conn, out, max_write);
                        if fa == FlushAction::Close || conn.queued_bytes() > max_write {
                            remove = true;
                        } else if fa != FlushAction::None {
                            apply_epoll_flush_action(epfd, conn, conn_id, fa);
                        }
                        direct_len = 0;
                    }
                }
            }

            if !remove && (direct_len > 0 || outcome.has_buf_plaintext) {
                dispatch_state = Some(st_ref.core.prepare_dispatch(conn, direct_len, conn_id));
            } else if !remove {
                remove = flush_epoll_if_needed(
                    epfd,
                    conn,
                    conn_id,
                    events,
                    &mut st_ref.core.pending_writable,
                );
            }
        }
        st_ref.max_incoming_cpus = max_cpus;
        if read_ended {
            if !st_ref.read_ended.contains(&conn_id) {
                st_ref.read_ended.push(conn_id);
            }
            st_ref.core.turn_dirty = true;
        }
        if dispatch_state.is_none() {
            if remove {
                st_ref.remove_and_close_conn(conn_id);
            }
            st_ref.core.return_read_scratch(scratch);
            return read_ended;
        }
    }

    let Some(mut d) = dispatch_state else {
        return read_ended;
    };
    let action = d.invoke(conn_id, direct_len, &scratch);

    let mut st = state_rc.borrow_mut();
    let st_ref = &mut *st;
    let Some((action, deferred_bp)) = st_ref.core.complete_dispatch(&mut d, action) else {
        return false;
    };

    let epfd = st_ref.epfd;
    let max_write = write_buf_limit(st_ref.core.cfg);
    let mut drained_from_bp = false;
    if let Some(conn) = st_ref.conns.get_mut(conn_id) {
        let res = conn.apply_dispatch_output(
            action,
            direct_len,
            &scratch,
            d.read_buf,
            &d.cleartext_write,
            max_write,
            now,
            (events & libc::EPOLLOUT as u32) != 0,
            deferred_bp,
            |c, fa| apply_epoll_flush_action(epfd, c, conn_id, fa),
        );
        remove |= res.remove;
        drained_from_bp |= res.fire_writable;
    }
    if drained_from_bp {
        st_ref.core.pending_writable.push(conn_id);
    }
    if remove {
        st_ref.remove_and_close_conn(conn_id);
    }
    st_ref
        .core
        .recycle_dispatch_buffers(d.cleartext_write, scratch);

    true
}

unsafe fn drain_turn_and_side_effects(state_rc: &Rc<RefCell<EpollState>>) {
    loop {
        let (writable_ids, run_turn, disconnect_ids, mut cb) = {
            let mut st = state_rc.borrow_mut();
            if st.core.closed {
                return;
            }
            let writable = std::mem::take(&mut st.core.pending_writable);
            let run_turn = st.core.turn_dirty;
            st.core.turn_dirty = false;
            let disconnects = std::mem::take(&mut st.pending_disconnects);
            if writable.is_empty() && !run_turn && disconnects.is_empty() {
                st.disarm_check_if_idle();
                return;
            }
            let Some(cb) = st.core.callbacks.take() else {
                st.core.pending_writable = writable;
                if run_turn {
                    st.core.turn_dirty = true;
                }
                st.pending_disconnects = disconnects;
                return;
            };
            (writable, run_turn, disconnects, cb)
        };

        for id in writable_ids {
            cb.on_writable(id);
        }
        if run_turn {
            cb.on_turn_end();
            let read_ended = {
                let st = state_rc.borrow();
                if st.read_ended.is_empty() {
                    Vec::new()
                } else {
                    st.read_ended.clone()
                }
            };
            for id in read_ended {
                cb.on_read_end(id);
            }
        }
        for id in disconnect_ids {
            cb.on_disconnect(id);
        }

        let mut st = state_rc.borrow_mut();
        if st.core.closed {
            return;
        }
        if run_turn && !st.read_ended.is_empty() {
            let epfd = st.epfd;
            let mut idx = 0usize;
            while idx < st.read_ended.len() {
                let id = st.read_ended[idx];
                if !cb.has_pending_requests(id) {
                    st.read_ended.swap_remove(idx);
                    if let Some(conn) = st.conns.get_mut(id) {
                        conn.close_after_write = true;
                        let fa = flush_write_buf_core(conn);
                        if fa == FlushAction::Close {
                            st.remove_and_close_conn(id);
                        } else if fa != FlushAction::None {
                            apply_epoll_flush_action(epfd, conn, id, fa);
                        }
                    }
                } else {
                    idx += 1;
                }
            }
        }
        st.core.callbacks = Some(cb);
        if st.core.pending_writable.is_empty()
            && !st.core.turn_dirty
            && st.pending_disconnects.is_empty()
        {
            st.disarm_check_if_idle();
            return;
        }
    }
}

#[inline]
unsafe fn dispatch_epoll_client_event(
    state_rc: &Rc<RefCell<EpollState>>,
    epfd: RawFd,
    conn_id: u32,
    mask: u32,
    now: std::time::Instant,
) -> bool {
    if (mask & libc::EPOLLIN as u32) != 0 {
        return handle_client_readable(state_rc, conn_id, mask, now);
    }
    let mut st = state_rc.borrow_mut();
    if st.core.closed {
        return false;
    }
    if (mask & libc::EPOLLERR as u32) != 0 && (mask & (libc::EPOLLIN | libc::EPOLLOUT) as u32) == 0
    {
        st.remove_and_close_conn(conn_id);
    } else {
        let st_ref = &mut *st;
        if let Some(conn) = st_ref.conns.get_mut(conn_id) {
            if flush_epoll_if_needed(epfd, conn, conn_id, mask, &mut st_ref.core.pending_writable) {
                st_ref.remove_and_close_conn(conn_id);
            }
        }
    }
    false
}

pub(super) unsafe extern "C" fn on_epoll_event(handle: *mut c_void, status: c_int, _events: c_int) {
    let Some((uv, ctx)) = poll_handle_ctx::<EpollCtx>(handle, status) else {
        return;
    };
    let state_rc = Rc::clone(&ctx.state);
    let epfd = ctx.epfd;

    let (max_rounds, flush_chunk, cpu_order, cpu_flush_min, now) = {
        let mut st = state_rc.borrow_mut();
        if st.core.closed {
            return;
        }
        st.in_poll_loop = true;
        let uv_ms = (uv.now)(st.core.uv_loop);
        let now = st.core.clock.tick(uv_ms);
        (
            st.max_drain_rounds,
            st.flush_chunk,
            st.cpu_order,
            st.cpu_flush_min,
            now,
        )
    };

    for _round in 0..max_rounds {
        let mut events_buf = {
            let mut st = state_rc.borrow_mut();
            if st.core.closed {
                st.in_poll_loop = false;
                return;
            }
            let mut buf = std::mem::take(&mut st.events_scratch);
            if buf.len() < MAX_EPOLL_EVENTS {
                buf.resize(MAX_EPOLL_EVENTS, libc::epoll_event { events: 0, u64: 0 });
            }
            buf
        };

        let nevents = libc::epoll_wait(epfd, events_buf.as_mut_ptr(), MAX_EPOLL_EVENTS as c_int, 0);
        if nevents <= 0 {
            let mut st = state_rc.borrow_mut();
            if st.events_scratch.is_empty() {
                st.events_scratch = events_buf;
            }
            break;
        }
        let count = nevents as usize;
        let mut since_flush = 0usize;

        if cpu_order && count > 1 {
            let mut ready = {
                let mut st = state_rc.borrow_mut();
                if st.core.closed {
                    if st.events_scratch.is_empty() {
                        st.events_scratch = events_buf;
                    }
                    break;
                }
                let mut ready = std::mem::take(&mut st.ready_scratch);
                ready.clear();
                let mod_cpus = st.max_incoming_cpus.max(1);
                let pivot = st.cpu_round % mod_cpus;
                st.cpu_round = st.cpu_round.wrapping_add(1);

                for ev in &events_buf[..count] {
                    if ev.u64 == LISTENER_EVENT_ID {
                        accept_pending(&mut st, now);
                        continue;
                    }
                    let conn_id = ev.u64 as u32;
                    let cpu = st.conns.get(conn_id).map_or(-1, |c| c.incoming_cpu);
                    let bucket = if cpu >= 0 {
                        let c = (cpu as u32).min(mod_cpus - 1);
                        if c >= pivot {
                            c - pivot
                        } else {
                            c + mod_cpus - pivot
                        }
                    } else {
                        mod_cpus
                    };
                    let sort_key = ((bucket as u64) << 32) | u64::from(conn_id);
                    ready.push(ReadyEvent {
                        sort_key,
                        cpu_group: cpu,
                        events: ev.events,
                        conn_id,
                    });
                }
                if st.events_scratch.is_empty() {
                    st.events_scratch = events_buf;
                }
                ready
            };

            if ready.len() > 1 {
                ready.sort_unstable_by_key(|r| r.sort_key);
            }

            let mut cur_cpu: Option<i32> = None;
            for ev in &ready {
                if st_is_closed(&state_rc) {
                    break;
                }
                if cpu_flush_min > 0
                    && since_flush >= cpu_flush_min
                    && ev.cpu_group >= 0
                    && cur_cpu.is_some_and(|c| c != ev.cpu_group)
                {
                    since_flush = 0;
                    drain_turn_and_side_effects(&state_rc);
                }
                if ev.cpu_group >= 0 {
                    cur_cpu = Some(ev.cpu_group);
                }
                if dispatch_epoll_client_event(&state_rc, epfd, ev.conn_id, ev.events, now) {
                    since_flush += 1;
                }
                if since_flush >= flush_chunk {
                    since_flush = 0;
                    drain_turn_and_side_effects(&state_rc);
                }
            }

            {
                let mut st = state_rc.borrow_mut();
                ready.clear();
                if st.ready_scratch.is_empty() {
                    st.ready_scratch = ready;
                }
            }
            drain_turn_and_side_effects(&state_rc);
        } else {
            for ev in &events_buf[..count] {
                if ev.u64 == LISTENER_EVENT_ID {
                    let mut st = state_rc.borrow_mut();
                    if st.core.closed {
                        break;
                    }
                    accept_pending(&mut st, now);
                    continue;
                }
                if st_is_closed(&state_rc) {
                    break;
                }
                if dispatch_epoll_client_event(&state_rc, epfd, ev.u64 as u32, ev.events, now) {
                    since_flush += 1;
                }
                if since_flush >= flush_chunk {
                    since_flush = 0;
                    drain_turn_and_side_effects(&state_rc);
                }
            }

            {
                let mut st = state_rc.borrow_mut();
                if st.events_scratch.is_empty() {
                    st.events_scratch = events_buf;
                }
            }
            drain_turn_and_side_effects(&state_rc);
        }

        if count < 16 || st_is_closed(&state_rc) {
            break;
        }
    }

    let mut st = state_rc.borrow_mut();
    st.in_poll_loop = false;
    st.disarm_check_if_idle();
}

#[inline]
fn st_is_closed(state_rc: &Rc<RefCell<EpollState>>) -> bool {
    state_rc.borrow().core.closed
}

pub(super) unsafe extern "C" fn on_epoll_check(handle: *mut c_void) {
    let Some((_, ctx)) = handle_ctx::<CheckCtx>(handle) else {
        return;
    };
    let state_rc = Rc::clone(&ctx.state);
    drain_turn_and_side_effects(&state_rc);
}

pub(super) unsafe extern "C" fn on_epoll_handle_close(handle: *mut c_void) {
    if let Ok(uv) = uv_api() {
        let data = (uv.handle_get_data)(handle);
        if !data.is_null() {
            let ctx = Box::from_raw(data as *mut EpollCtx);
            if ctx.epfd >= 0 {
                libc::close(ctx.epfd);
            }
            drop(ctx);
        }
        free_handle(handle, uv.poll_size);
    }
}

pub(super) unsafe extern "C" fn on_timer_event(handle: *mut c_void) {
    let Some((_, ctx)) = handle_ctx::<TimerCtx>(handle) else {
        return;
    };
    let state_rc = Rc::clone(&ctx.state);

    let (replies, cb) = {
        let mut st = state_rc.borrow_mut();
        let Some(now) = st.core.on_timer_tick() else {
            return;
        };
        let st = &mut *st;
        let epfd = st.epfd;
        let (close, replies) = st.conns.run_timeout_sweep(
            now,
            st.core.cfg,
            st.core.callbacks.as_deref_mut(),
            |conn, id, fa| {
                apply_epoll_flush_action(epfd, conn, id, fa);
                true
            },
        );
        for id in close {
            st.remove_and_close_conn(id);
        }
        (replies, st.core.callbacks.take())
    };

    restore_callbacks(
        &state_rc,
        cb,
        |h| h.flush_aborted(),
        |s| s.core.closed,
        |s, h| s.core.callbacks = Some(h),
    );
    let server = EpollServer {
        state: Rc::clone(&state_rc),
    };
    for (id, reply) in replies {
        server.write_to_conn(id, &reply, false, false);
    }
    if !state_rc.borrow().pending_disconnects.is_empty() {
        drain_turn_and_side_effects(&state_rc);
    }
}
