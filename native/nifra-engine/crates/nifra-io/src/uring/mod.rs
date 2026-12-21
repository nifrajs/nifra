//! Linux `io_uring` transport backend multiplexed inside Node.js's `uv_loop_t` via a single
//! registered `eventfd` watched by `uv_poll_t`, sharing `ConnCore` / `ConnSlab` with `epoll`
//! and falling back cleanly if the kernel restricts `io_uring_setup`.

#![cfg(target_os = "linux")]

mod events;

use std::cell::RefCell;
use std::ffi::c_void;
use std::io;
use std::os::fd::{AsRawFd, IntoRawFd, OwnedFd, RawFd};
use std::rc::Rc;
use std::sync::Arc;

use io_uring::{opcode, squeue, types, IoUring};
use nifra_tls::TlsStore;

use crate::sys::{
    alloc_handle, as_raw_sock, close_poll_handle, close_sock, free_boxed_poll_handle, free_handle,
    impl_reactor_server_common, init_timer_handle, into_raw_sock, is_valid_sock, set_tcp_nodelay,
    uv_api, ConnCore, ConnSlab, FlushAction, HasConnCore, OwnedSock, RawSock, ReactorCore,
    INVALID_SOCK, UV_READABLE,
};
use crate::uv::{UvCallbacks, WriteResult};
use crate::SocketConfig;
use events::{on_check_event, on_timer_event, on_uring_close, on_uring_event};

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

    #[inline]
    fn close_deferred_conn(&mut self, conn_id: u32) {
        self.remove_and_close_conn(conn_id);
        self.submit_ring();
    }

    #[inline]
    fn finish_write_action(
        &mut self,
        conn_id: u32,
        fa: FlushAction,
        overflow: bool,
    ) -> WriteResult {
        finish_uring_write_action(self, conn_id, fa, overflow)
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
