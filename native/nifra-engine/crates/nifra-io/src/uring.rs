//! Linux `io_uring` transport backend multiplexed inside Node.js's `uv_loop_t` via a single
//! registered `eventfd` watched by `uv_poll_t`, sharing `ConnCore` / `ConnSlab` with `epoll`
//! and falling back cleanly if the kernel restricts `io_uring_setup`.

#![cfg(target_os = "linux")]

use std::cell::RefCell;
use std::ffi::{c_int, c_void};
use std::io;
use std::os::fd::{AsRawFd, IntoRawFd, OwnedFd, RawFd};
use std::rc::Rc;
use std::sync::Arc;

use io_uring::{opcode, squeue, types, IoUring};
use nifra_tls::TlsStore;

use crate::sys::{
    accept_next_client, alloc_handle, as_raw_sock, close_poll_handle, close_sock,
    flush_write_buf_core, free_boxed_poll_handle, free_handle, handle_ctx,
    impl_reactor_server_common, init_timer_handle, into_raw_sock, is_valid_sock, poll_handle_ctx,
    read_into_conn, restore_callbacks, set_tcp_nodelay, uv_api, write_buf_limit, ConnCore,
    ConnSlab, FlushAction, HasConnCore, OwnedSock, PreparedDispatch, RawSock, ReactorCore,
    INVALID_SOCK, UV_READABLE,
};
use crate::uv::{UvCallbacks, WriteResult};
use crate::SocketConfig;

const LISTENER_EVENT_ID: u64 = 0;
const LISTENER_CANCEL_EVENT_ID: u64 = 1;
const CANCEL_EVENT_ID: u64 = u64::MAX;

#[derive(Debug, Clone, Copy)]
pub struct UringConfig {
    pub ring_entries: u32,
    pub defer_taskrun: bool,
    pub single_issuer: bool,
}

impl Default for UringConfig {
    fn default() -> Self {
        Self {
            ring_entries: 4096,
            defer_taskrun: false,
            single_issuer: true,
        }
    }
}

fn build_ring(cfg: UringConfig, probe_only: bool) -> io::Result<IoUring> {
    let entries = if probe_only {
        cfg.ring_entries.min(64)
    } else {
        cfg.ring_entries.max(256)
    };
    let mut builder = IoUring::builder();
    if cfg.single_issuer {
        builder.setup_single_issuer();
    }
    if cfg.defer_taskrun {
        builder.setup_defer_taskrun();
    }
    match builder.build(entries) {
        Ok(ring) => Ok(ring),
        Err(_) => IoUring::new(entries.min(2048)),
    }
}

/// Probe whether the running Linux kernel supports `io_uring` + `eventfd` registration with the
/// same setup fallback policy used at server startup.
pub fn probe_uring_support(cfg: UringConfig) -> io::Result<bool> {
    Ok(init_uring_with_config(cfg).is_ok())
}

#[inline]
const fn poll_user_data(conn_id: u32, poll_seq: u32) -> u64 {
    ((poll_seq as u64) << 32) | (conn_id as u64)
}

#[inline]
fn desired_poll_mask(core: &ConnCore) -> u32 {
    let mut mask = 0u32;
    if !(core.read_ended || core.is_read_paused()) {
        mask |= libc::POLLIN as u32;
    }
    if core.writable_armed {
        mask |= libc::POLLOUT as u32;
    }
    mask
}

#[inline]
fn push_sqe(ring: &mut IoUring, entry: squeue::Entry) -> io::Result<()> {
    // SAFETY: PollAdd/PollRemove hold no user pointers that outlive CQ completion.
    if unsafe { ring.submission().push(&entry) }.is_err() {
        ring.submit()?;
        // SAFETY: PollAdd/PollRemove hold no user pointers that outlive CQ completion.
        if unsafe { ring.submission().push(&entry) }.is_err() {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "io_uring submission queue full",
            ));
        }
    }
    Ok(())
}

#[inline]
fn sync_conn_poll(
    ring: Option<&mut IoUring>,
    conn: &mut UringConn,
    conn_id: u32,
    force_rearm: bool,
) -> bool {
    let Some(ring) = ring else {
        return false;
    };
    let desired = desired_poll_mask(&conn.core);
    if !force_rearm && conn.armed_mask == desired {
        return true;
    }
    if conn.armed_mask != 0 {
        let old_ud = poll_user_data(conn_id, conn.poll_seq);
        if push_sqe(
            ring,
            opcode::PollRemove::new(old_ud)
                .build()
                .user_data(CANCEL_EVENT_ID),
        )
        .is_err()
        {
            return false;
        }
        conn.armed_mask = 0;
    }
    conn.poll_seq = conn.poll_seq.wrapping_add(1).max(1);
    if desired != 0 {
        let new_ud = poll_user_data(conn_id, conn.poll_seq);
        let entry = opcode::PollAdd::new(types::Fd(conn.core.fd), desired)
            .build()
            .user_data(new_ud);
        if push_sqe(ring, entry).is_err() {
            return false;
        }
        conn.armed_mask = desired;
    }
    true
}

pub(crate) struct UringConn {
    core: ConnCore,
    poll_seq: u32,
    armed_mask: u32,
}

impl HasConnCore for UringConn {
    #[inline]
    fn core(&self) -> &ConnCore {
        &self.core
    }

    #[inline]
    fn core_mut(&mut self) -> &mut ConnCore {
        &mut self.core
    }
}

struct UringCtx {
    state: Rc<RefCell<UringState>>,
    evfd: RawFd,
}

struct CheckCtx {
    state: Rc<RefCell<UringState>>,
}

struct TimerCtx {
    state: Rc<RefCell<UringState>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ListenerCancel {
    Unqueued,
    Queued,
    Submitted,
}

pub(crate) struct UringState {
    pub(crate) core: ReactorCore,
    ring: Option<IoUring>,
    evfd: RawFd,
    listener_fd: RawSock,
    listener_armed: bool,
    listener_stopping: bool,
    listener_cancel: ListenerCancel,
    uring_handle: *mut c_void,
    check_armed: bool,
    pub(crate) conns: ConnSlab<UringConn>,
    read_ended: Vec<u32>,
    pending_disconnects: Vec<u32>,
    in_poll_loop: bool,
    cqe_scratch: Vec<(u64, i32)>,
}

impl UringState {
    #[inline]
    fn arm_check(&mut self) {
        if !self.core.closed && !self.check_armed && !self.core.check_handle.is_null() {
            self.check_armed = true;
            // SAFETY: `check_handle` is a non-null, initialized libuv check handle on the loop thread.
            unsafe { (self.core.uv.check_start)(self.core.check_handle, on_check_event) };
        }
    }

    #[inline]
    fn submit_ring(&mut self) {
        // The event callback submits once after dispatch; push_sqe also submits
        // in the middle of a turn when it needs space in the queue.
        if self.in_poll_loop {
            return;
        }
        if let Some(ref mut ring) = self.ring {
            let _ = ring.submit();
        }
    }

    #[inline]
    fn arm_listener(&mut self) -> io::Result<()> {
        if !self.listener_stopping && is_valid_sock(self.listener_fd) && !self.listener_armed {
            let Some(ref mut ring) = self.ring else {
                return Err(io::Error::other("io_uring ring has already closed"));
            };
            let entry = opcode::PollAdd::new(types::Fd(self.listener_fd), libc::POLLIN as u32)
                .build()
                .user_data(LISTENER_EVENT_ID);
            push_sqe(ring, entry)?;
            self.listener_armed = true;
        }
        Ok(())
    }

    fn release_listener(&mut self) {
        if is_valid_sock(self.listener_fd) {
            // SAFETY: `self.listener_fd` is owned by this reactor and invalidated immediately below.
            unsafe { close_sock(self.listener_fd) };
            self.listener_fd = INVALID_SOCK;
        }
    }

    fn cancel_listener_poll(&mut self) {
        let Some(ring) = self.ring.as_mut().filter(|_| self.listener_armed) else {
            self.release_listener();
            return;
        };
        if self.listener_cancel == ListenerCancel::Unqueued {
            let entry = opcode::PollRemove::new(LISTENER_EVENT_ID)
                .build()
                .user_data(LISTENER_CANCEL_EVENT_ID);
            if push_sqe(ring, entry).is_err() {
                return;
            }
            self.listener_cancel = ListenerCancel::Queued;
        }
        // The timer retries after enqueue or submit failures. The original poll's completion
        // releases the fd because the kernel may still hold the socket after a successful submit.
        if self.listener_cancel == ListenerCancel::Queued
            && ring.submit().is_ok()
            && ring.submission().is_empty()
        {
            self.listener_cancel = ListenerCancel::Submitted;
        }
    }

    fn remove_and_close_conn(&mut self, conn_id: u32) -> bool {
        let Some(conn) = self.conns.remove(conn_id) else {
            return false;
        };
        if conn.armed_mask != 0 {
            if let Some(ref mut ring) = self.ring {
                let _ = push_sqe(
                    ring,
                    opcode::PollRemove::new(poll_user_data(conn_id, conn.poll_seq))
                        .build()
                        .user_data(CANCEL_EVENT_ID),
                );
                let _ = ring.submit();
            }
        }
        // SAFETY: `conn` was removed from `self.conns`, so this reactor owns and closes `conn.core.fd` once.
        unsafe { close_sock(conn.core.fd) };
        self.pending_disconnects.push(conn_id);
        if !self.in_poll_loop {
            self.arm_check();
        }
        true
    }
}

#[derive(Clone)]
pub struct UringServer {
    pub(crate) state: Rc<RefCell<UringState>>,
}

impl_reactor_server_common!(UringServer);

fn init_uring_with_config(cfg: UringConfig) -> io::Result<(IoUring, OwnedFd)> {
    use std::os::fd::FromRawFd;
    let ring = build_ring(cfg, false)?;
    // SAFETY: `eventfd` takes only integer flags and returns a new fd or `-1` on error.
    let raw_evfd = unsafe { libc::eventfd(0, libc::EFD_NONBLOCK | libc::EFD_CLOEXEC) };
    if raw_evfd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `eventfd` returned a fresh owned file descriptor.
    let evfd = unsafe { OwnedFd::from_raw_fd(raw_evfd) };
    ring.submitter().register_eventfd(evfd.as_raw_fd())?;
    Ok((ring, evfd))
}

/// Initialize the `IoUring` and registered `eventfd` before consuming the listener/callbacks so callers can cleanly fall back to `epoll`.
pub(crate) fn init_uring_ring() -> io::Result<(IoUring, OwnedFd)> {
    init_uring_with_config(UringConfig::default())
}

impl UringServer {
    /// # Safety
    /// `uv_loop` must point to the live `uv_loop_t` of the calling thread and outlive the server.
    #[allow(clippy::too_many_arguments)]
    pub(crate) unsafe fn start_fd_with_tls(
        uv_loop: *mut c_void,
        listener: OwnedSock,
        is_tcp: bool,
        unix_guard: Option<crate::UnixSocketGuard>,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        callbacks: Box<dyn UvCallbacks>,
        ring_and_evfd: Option<(IoUring, OwnedFd)>,
    ) -> io::Result<Self> {
        if uv_loop.is_null() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "null uv_loop_t pointer",
            ));
        }
        let uv = uv_api()?;
        let (ring, evfd_owned) = match ring_and_evfd {
            Some(pair) => pair,
            None => init_uring_ring()?,
        };
        let evfd_raw = evfd_owned.as_raw_fd();

        let uring_handle = alloc_handle(uv.poll_size);
        let rc = (uv.poll_init_socket)(uv_loop, uring_handle, evfd_raw);
        if rc != 0 {
            free_handle(uring_handle, uv.poll_size);
            return Err(io::Error::other(format!(
                "uv_poll_init_socket(eventfd) failed: {rc}"
            )));
        }

        let check_handle = alloc_handle(uv.check_size);
        let rc = (uv.check_init)(uv_loop, check_handle);
        if rc != 0 {
            free_handle(check_handle, uv.check_size);
            let ctx = Box::into_raw(Box::new(evfd_owned));
            (uv.handle_set_data)(uring_handle, ctx.cast());
            (uv.close)(uring_handle, free_boxed_poll_handle::<OwnedFd>);
            return Err(io::Error::other(format!("uv_check_init failed: {rc}")));
        }

        let listener_fd = as_raw_sock(&listener);
        if is_tcp && cfg.tcp_nodelay {
            set_tcp_nodelay(listener_fd);
        }
        let owned_listener = into_raw_sock(listener);
        let mut core = ReactorCore::new(uv, uv_loop, is_tcp, cfg, tls, unix_guard, callbacks);
        core.check_handle = check_handle;

        let state = Rc::new(RefCell::new(UringState {
            core,
            ring: Some(ring),
            evfd: evfd_raw,
            listener_fd: owned_listener,
            listener_armed: false,
            listener_stopping: false,
            listener_cancel: ListenerCancel::Unqueued,
            uring_handle,
            check_armed: false,
            conns: ConnSlab::with_capacity(256),
            read_ended: Vec::new(),
            pending_disconnects: Vec::new(),
            in_poll_loop: false,
            cqe_scratch: Vec::with_capacity(512),
        }));

        let u_ctx = Box::into_raw(Box::new(UringCtx {
            state: Rc::clone(&state),
            evfd: evfd_owned.into_raw_fd(),
        }));
        (uv.handle_set_data)(uring_handle, u_ctx.cast());

        let c_ctx = Box::into_raw(Box::new(CheckCtx {
            state: Rc::clone(&state),
        }));
        (uv.handle_set_data)(check_handle, c_ctx.cast());

        {
            let mut st = state.borrow_mut();
            if let Err(err) = st.arm_listener() {
                drop(st);
                Self {
                    state: Rc::clone(&state),
                }
                .close_all();
                return Err(err);
            }
            if let Some(ref mut r) = st.ring {
                if let Err(err) = r.submit() {
                    drop(st);
                    Self {
                        state: Rc::clone(&state),
                    }
                    .close_all();
                    return Err(err);
                }
            }
        }

        let timer_handle = init_timer_handle(
            uv,
            uv_loop,
            TimerCtx {
                state: Rc::clone(&state),
            },
            on_timer_event,
        );
        state.borrow_mut().core.timer_handle = timer_handle;

        let rc = (uv.poll_start)(uring_handle, UV_READABLE, on_uring_event);
        if rc != 0 {
            let srv = Self { state };
            srv.close_all();
            return Err(io::Error::other(format!(
                "uv_poll_start(eventfd) failed: {rc}"
            )));
        }

        Ok(Self { state })
    }

    pub fn write_to_conn(
        &self,
        conn_id: u32,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
    ) -> WriteResult {
        let mut st = self.state.borrow_mut();
        let st_ref = &mut *st;
        let now = st_ref.core.tick_now(st_ref.in_poll_loop);
        let max_write = write_buf_limit(st_ref.core.cfg);
        if let Some(res) = st_ref.core.try_queue_deferred_write(
            &st_ref.conns,
            conn_id,
            bytes,
            close_after,
            close_if_read_ended,
            max_write,
        ) {
            if res == WriteResult::Closed {
                st_ref.remove_and_close_conn(conn_id);
                st_ref.submit_ring();
            }
            return res;
        }
        let Some(conn) = st_ref.conns.get_mut(conn_id) else {
            return WriteResult::Closed;
        };
        let read_ended = conn.core.read_ended;
        let (fa, overflow) = conn.core.write_direct_or_queue(
            bytes,
            now,
            max_write,
            close_after,
            close_if_read_ended,
        );
        let result = finish_uring_write_action(st_ref, conn_id, fa, overflow);
        if result != WriteResult::Closed && read_ended {
            st_ref.core.turn_dirty = true;
            if !st_ref.in_poll_loop {
                st_ref.arm_check();
            }
        }
        result
    }

    pub fn close_conn(&self, conn_id: u32) -> bool {
        let mut st = self.state.borrow_mut();
        let closed = st.remove_and_close_conn(conn_id);
        if closed {
            st.submit_ring();
        }
        closed
    }

    pub fn cork_end(&self, conn_id: u32) -> WriteResult {
        let mut st = self.state.borrow_mut();
        let st_ref = &mut *st;
        let Some(conn) = st_ref.conns.get_mut(conn_id) else {
            return WriteResult::Closed;
        };
        let Some(fa) = conn.core.end_cork() else {
            return conn.core.write_result();
        };
        finish_uring_write_action(st_ref, conn_id, fa, false)
    }

    pub fn set_read_paused(&self, conn_id: u32, paused: bool) -> bool {
        let mut st = self.state.borrow_mut();
        let st_ref = &mut *st;
        let Some(conn) = st_ref.conns.get_mut(conn_id) else {
            return false;
        };
        if conn.core.app_read_paused == paused {
            return true;
        }
        conn.core.app_read_paused = paused;
        if !sync_conn_poll(st_ref.ring.as_mut(), conn, conn_id, false) {
            st_ref.remove_and_close_conn(conn_id);
            st_ref.submit_ring();
            return false;
        }
        st_ref.submit_ring();
        true
    }

    pub fn stop_listening(&self) {
        let mut st = self.state.borrow_mut();
        st.listener_stopping = true;
        st.cancel_listener_poll();
        st.core.cleanup_unix_guard();
    }

    pub fn close_all(&self) {
        self.stop_listening();
        let mut st = self.state.borrow_mut();
        if !st.core.begin_close() {
            return;
        }
        let uv = st.core.uv;
        let mut ring = st.ring.take();
        if let Some(ref mut r) = ring {
            for (conn_id, conn) in st.conns.iter() {
                if conn.armed_mask != 0 {
                    let _ = push_sqe(
                        r,
                        opcode::PollRemove::new(poll_user_data(conn_id, conn.poll_seq))
                            .build()
                            .user_data(CANCEL_EVENT_ID),
                    );
                }
            }
            let _ = r.submit();
        }
        let drained = st.conns.drain();
        st.read_ended.clear();
        for conn in drained {
            // SAFETY: Each drained connection is removed from `st.conns` and closed once.
            unsafe { close_sock(conn.core.fd) };
        }
        drop(ring);
        st.release_listener();
        st.evfd = -1;
        st.check_armed = false;
        let st_ref = &mut *st;
        // SAFETY: `uring_handle`, `check_handle`, `timer_handle`, and `spare_fd` are owned by this reactor.
        unsafe {
            close_poll_handle(uv, &mut st_ref.uring_handle, on_uring_close);
            st_ref.core.close_handles::<CheckCtx, TimerCtx>(true);
        }
    }
}

#[inline]
fn finish_uring_write_action(
    st: &mut UringState,
    conn_id: u32,
    fa: FlushAction,
    overflow: bool,
) -> WriteResult {
    if fa == FlushAction::Close || overflow {
        st.remove_and_close_conn(conn_id);
        st.submit_ring();
        return WriteResult::Closed;
    }
    let Some(conn) = st.conns.get_mut(conn_id) else {
        return WriteResult::Closed;
    };
    let result = conn.core.write_result();
    if fa != FlushAction::None {
        if !sync_conn_poll(st.ring.as_mut(), conn, conn_id, false) {
            st.remove_and_close_conn(conn_id);
            st.submit_ring();
            return WriteResult::Closed;
        }
        st.submit_ring();
    }
    if fa == FlushAction::DisarmWritable {
        st.core.pending_writable.push(conn_id);
        if !st.in_poll_loop {
            st.arm_check();
        }
    }
    result
}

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
    let mut read_ended = false;
    let mut direct_len = 0usize;
    let mut has_buf_plaintext = false;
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
                let outcome = read_into_conn(&mut conn.core, &mut scratch, now, |_| {});
                direct_len = outcome.direct_len;
                has_buf_plaintext = outcome.has_buf_plaintext;
                read_ended = outcome.read_ended;
                remove |= outcome.remove;
            }
        }
        if read_ended {
            st.read_ended.push(conn_id);
            st.core.turn_dirty = true;
        }

        if !remove && (direct_len > 0 || has_buf_plaintext) {
            let st_ref = &mut *st;
            if let Some(c) = st_ref.conns.get_mut(conn_id) {
                dispatch_state = Some(st_ref.core.prepare_dispatch(
                    &mut c.core,
                    direct_len,
                    conn_id,
                ));
            }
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

        if dispatch_state.is_none() {
            if remove {
                st.remove_and_close_conn(conn_id);
            }
            st.core.return_read_scratch(scratch);
            if remove {
                return;
            }
        }
    }

    if let Some(mut d) = dispatch_state {
        let action = d.invoke(conn_id, direct_len, &scratch);

        let mut st = state_rc.borrow_mut();
        let st_ref = &mut *st;
        let Some((action, deferred_bp)) = st_ref.core.complete_dispatch(&mut d, action) else {
            return;
        };
        let max_write = write_buf_limit(st_ref.core.cfg);
        if let Some(conn) = st_ref.conns.get_mut(conn_id) {
            let res = conn.core.apply_dispatch_output(
                action,
                direct_len,
                &scratch,
                d.read_buf,
                &d.cleartext_write,
                max_write,
                now,
                (revents & libc::POLLOUT as u32) != 0,
                deferred_bp,
                |_, _| {},
            );
            remove |= res.remove;
            fire_writable |= res.fire_writable;
            if !remove && !sync_conn_poll(st_ref.ring.as_mut(), conn, conn_id, true) {
                remove = true;
            }
        }
        st_ref
            .core
            .recycle_dispatch_buffers(d.cleartext_write, scratch);
        if remove {
            st_ref.remove_and_close_conn(conn_id);
        }
    }

    if fire_writable {
        let cb = state_rc.borrow_mut().core.callbacks.take();
        restore_callbacks(
            &state_rc,
            cb,
            |h| h.on_writable(conn_id),
            |s| s.core.closed,
            |s, h| s.core.callbacks = Some(h),
        );
    }
}

unsafe extern "C" fn on_uring_event(handle: *mut c_void, status: c_int, _events: c_int) {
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
        let read_ended = state_rc.borrow().read_ended.clone();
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

unsafe extern "C" fn on_check_event(handle: *mut c_void) {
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

unsafe extern "C" fn on_timer_event(handle: *mut c_void) {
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

unsafe extern "C" fn on_uring_close(handle: *mut c_void) {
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
