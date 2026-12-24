//! Linux dedicated `epoll` driver multiplexed inside Node.js's `uv_loop_t` via a single
//! `uv_poll_t` watcher on the `epoll` file descriptor.
//!
//! Compared to one `uv_poll_t` per socket + `uv_check_t`, this eliminates libuv watcher churn,
//! uses `accept4(SOCK_NONBLOCK | SOCK_CLOEXEC)` and `send(..., MSG_DONTWAIT | MSG_NOSIGNAL)`,
//! runs `on_turn_end()` synchronously inside the poll callback with zero `uv_check` round-trips,
//! and keeps socket structures hot in L1/L2 cache.

#![cfg(target_os = "linux")]

mod events;

use std::cell::RefCell;
use std::ffi::c_void;
use std::io;
use std::net::TcpListener as StdTcpListener;
use std::os::fd::{AsRawFd, IntoRawFd, OwnedFd, RawFd};
use std::rc::Rc;
use std::sync::Arc;

use nifra_tls::TlsStore;

use crate::sys::{
    alloc_handle, flush_write_buf_core, free_handle, free_raw_poll_handle,
    impl_reactor_server_common, init_timer_handle, set_tcp_nodelay, uv_api, ConnCore, ConnSlab,
    FlushAction, ReactorCore, UV_READABLE,
};
use crate::uv::{UvCallbacks, WriteResult};
use crate::SocketConfig;
use events::{on_epoll_check, on_epoll_event, on_epoll_handle_close, on_timer_event};

const LISTENER_EVENT_ID: u64 = 0;
const MAX_EPOLL_EVENTS: usize = 512;
const DEFAULT_FLUSH_CHUNK: usize = 64;
const DEFAULT_DRAIN_ROUNDS: usize = 4;
const DEFAULT_CPU_FLUSH_MIN: usize = 16;
const MAX_INCOMING_CPUS: u32 = 4096;

#[derive(Clone, Copy)]
struct ReadyEvent {
    sort_key: u64,
    cpu_group: i32,
    events: u32,
    conn_id: u32,
}

fn epoll_tuning() -> (usize, usize, bool, usize) {
    let chunk = std::env::var("NIFRA_EPOLL_CHUNK")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_FLUSH_CHUNK);
    let rounds = std::env::var("NIFRA_EPOLL_ROUNDS")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_DRAIN_ROUNDS);
    let cpu_order = std::env::var("NIFRA_EPOLL_CPU_ORDER").ok().as_deref() == Some("1");
    let cpu_flush_min = std::env::var("NIFRA_EPOLL_CPU_FLUSH")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(DEFAULT_CPU_FLUSH_MIN);
    (chunk, rounds, cpu_order, cpu_flush_min)
}

#[inline]
unsafe fn epoll_ctl_mod(epfd: RawFd, fd: RawFd, conn_id: u32, events: u32) -> bool {
    let mut ev = libc::epoll_event {
        events,
        u64: u64::from(conn_id),
    };
    // A connection whose read side ended and queue drained was taken out of the set: re-add it.
    if libc::epoll_ctl(epfd, libc::EPOLL_CTL_MOD, fd, &mut ev) == 0 {
        return true;
    }
    *libc::__errno_location() == libc::ENOENT
        && libc::epoll_ctl(epfd, libc::EPOLL_CTL_ADD, fd, &mut ev) == 0
}

#[inline]
unsafe fn epoll_ctl_del_and_close(epfd: RawFd, fd: RawFd) {
    if epfd >= 0 {
        libc::epoll_ctl(epfd, libc::EPOLL_CTL_DEL, fd, std::ptr::null_mut());
    }
    libc::close(fd);
}

#[inline]
fn apply_epoll_flush_action(epfd: RawFd, core: &mut ConnCore, conn_id: u32, action: FlushAction) {
    // SAFETY: `epfd` and `core.fd` are valid open descriptors owned by this epoll reactor.
    unsafe {
        match action {
            FlushAction::ArmWritable => {
                let events = (libc::EPOLLOUT as u32)
                    | if core.read_ended || core.is_read_paused() {
                        0
                    } else {
                        libc::EPOLLIN as u32
                    };
                if !epoll_ctl_mod(epfd, core.fd, conn_id, events) {
                    // No event will ever drain it: the timeout sweep closes it.
                    core.close_deadline = Some(std::time::Instant::now());
                }
            }
            FlushAction::DisarmWritable => {
                if core.read_ended || core.is_read_paused() {
                    libc::epoll_ctl(epfd, libc::EPOLL_CTL_DEL, core.fd, std::ptr::null_mut());
                } else {
                    epoll_ctl_mod(epfd, core.fd, conn_id, libc::EPOLLIN as u32);
                }
            }
            FlushAction::None | FlushAction::Close => {}
        }
    }
}

struct EpollCtx {
    state: Rc<RefCell<EpollState>>,
    epfd: RawFd,
}

struct CheckCtx {
    state: Rc<RefCell<EpollState>>,
}

struct TimerCtx {
    state: Rc<RefCell<EpollState>>,
}

pub(crate) struct EpollState {
    pub(crate) core: ReactorCore,
    epfd: RawFd,
    listener_fd: RawFd,
    epoll_handle: *mut c_void,
    check_armed: bool,
    pub(crate) conns: ConnSlab<ConnCore>,
    read_ended: Vec<u32>,
    pending_disconnects: Vec<u32>,
    in_poll_loop: bool,
    listener_tcp_nodelay_inherited: bool,
    events_scratch: Vec<libc::epoll_event>,
    ready_scratch: Vec<ReadyEvent>,
    flush_chunk: usize,
    max_drain_rounds: usize,
    cpu_order: bool,
    cpu_flush_min: usize,
    cpu_round: u32,
    max_incoming_cpus: u32,
}

impl EpollState {
    fn queue_disconnect(&mut self, conn_id: u32) {
        self.pending_disconnects.push(conn_id);
        if !self.in_poll_loop {
            self.arm_check();
        }
    }

    fn arm_check(&mut self) {
        if !self.check_armed && !self.core.closed && !self.core.check_handle.is_null() {
            // SAFETY: `check_handle` is a non-null, initialized libuv check handle on the loop thread.
            unsafe {
                if (self.core.uv.check_start)(self.core.check_handle, on_epoll_check) == 0 {
                    self.check_armed = true;
                }
            }
        }
    }

    fn disarm_check_if_idle(&mut self) {
        if self.check_armed
            && !self.core.turn_dirty
            && self.pending_disconnects.is_empty()
            && self.core.pending_writable.is_empty()
            && !self.core.check_handle.is_null()
        {
            // SAFETY: `check_handle` is a non-null, initialized libuv check handle on the loop thread.
            unsafe {
                (self.core.uv.check_stop)(self.core.check_handle);
            }
            self.check_armed = false;
        }
    }

    fn remove_and_close_conn(&mut self, conn_id: u32) -> bool {
        let Some(conn) = self.conns.remove(conn_id) else {
            return false;
        };
        // SAFETY: `conn` was just removed from `self.conns`, so this reactor owns and closes `conn.fd` once.
        unsafe { epoll_ctl_del_and_close(self.epfd, conn.fd) };
        if conn.read_ended {
            if let Some(pos) = self.read_ended.iter().position(|&id| id == conn_id) {
                self.read_ended.swap_remove(pos);
            }
        }
        self.queue_disconnect(conn_id);
        true
    }

    #[inline]
    fn close_deferred_conn(&mut self, conn_id: u32) {
        self.remove_and_close_conn(conn_id);
    }

    #[inline]
    fn finish_write_action(
        &mut self,
        conn_id: u32,
        fa: FlushAction,
        overflow: bool,
    ) -> WriteResult {
        finish_epoll_write_action(self, conn_id, fa, overflow)
    }
}

/// Linux `epoll`-backed server handle matching `UvServer` method signatures.
#[derive(Clone)]
pub struct EpollServer {
    pub(crate) state: Rc<RefCell<EpollState>>,
}

impl_reactor_server_common!(EpollServer);

impl EpollServer {
    /// # Safety
    /// `uv_loop` must point to the live `uv_loop_t` of the calling thread and outlive the server.
    pub unsafe fn start_with_tls(
        uv_loop: *mut c_void,
        listener: StdTcpListener,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Self> {
        // `accept4(SOCK_NONBLOCK)` only makes accepted sockets nonblocking: a blocking listener
        // would stall Node's thread once the backlog is empty.
        listener.set_nonblocking(true)?;
        Self::start_fd_with_tls(
            uv_loop,
            OwnedFd::from(listener),
            true,
            None,
            cfg,
            tls,
            callbacks,
        )
    }

    /// # Safety
    /// `uv_loop` must point to the live `uv_loop_t` of the calling thread and outlive the server.
    pub(crate) unsafe fn start_fd_with_tls(
        uv_loop: *mut c_void,
        listener: OwnedFd,
        is_tcp: bool,
        unix_guard: Option<crate::UnixSocketGuard>,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Self> {
        if uv_loop.is_null() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "null uv_loop_t pointer",
            ));
        }
        let uv = uv_api()?;
        let epfd = libc::epoll_create1(libc::EPOLL_CLOEXEC);
        if epfd < 0 {
            return Err(io::Error::last_os_error());
        }

        let listener_fd = listener.as_raw_fd();
        let nodelay_inherited = if is_tcp && cfg.tcp_nodelay {
            set_tcp_nodelay(listener_fd)
        } else {
            true
        };

        let mut lev = libc::epoll_event {
            events: libc::EPOLLIN as u32,
            u64: LISTENER_EVENT_ID,
        };
        if libc::epoll_ctl(epfd, libc::EPOLL_CTL_ADD, listener_fd, &mut lev) != 0 {
            let err = io::Error::last_os_error();
            libc::close(epfd);
            return Err(err);
        }

        let epoll_handle = alloc_handle(uv.poll_size);
        let rc = (uv.poll_init)(uv_loop, epoll_handle, epfd);
        if rc != 0 {
            free_handle(epoll_handle, uv.poll_size);
            libc::close(epfd);
            return Err(io::Error::other(format!("uv_poll_init(epfd) failed: {rc}")));
        }

        let check_handle = alloc_handle(uv.check_size);
        let rc = (uv.check_init)(uv_loop, check_handle);
        if rc != 0 {
            free_handle(check_handle, uv.check_size);
            (uv.close)(epoll_handle, free_raw_poll_handle);
            libc::close(epfd);
            return Err(io::Error::other(format!("uv_check_init failed: {rc}")));
        }

        let (flush_chunk, max_drain_rounds, cpu_order, cpu_flush_min) = epoll_tuning();
        let owned_listener_fd = listener.into_raw_fd();
        let mut core = ReactorCore::new(uv, uv_loop, is_tcp, cfg, tls, unix_guard, callbacks);
        core.check_handle = check_handle;

        let state = Rc::new(RefCell::new(EpollState {
            core,
            epfd,
            listener_fd: owned_listener_fd,
            epoll_handle,
            check_armed: false,
            conns: ConnSlab::with_capacity(256),
            read_ended: Vec::new(),
            pending_disconnects: Vec::new(),
            in_poll_loop: false,
            listener_tcp_nodelay_inherited: nodelay_inherited,
            events_scratch: vec![libc::epoll_event { events: 0, u64: 0 }; MAX_EPOLL_EVENTS],
            ready_scratch: Vec::with_capacity(MAX_EPOLL_EVENTS),
            flush_chunk,
            max_drain_rounds,
            cpu_order,
            cpu_flush_min,
            cpu_round: 0,
            max_incoming_cpus: 1,
        }));

        let timer_handle = init_timer_handle(
            uv,
            uv_loop,
            TimerCtx {
                state: Rc::clone(&state),
            },
            on_timer_event,
        );
        state.borrow_mut().core.timer_handle = timer_handle;

        let e_ctx = Box::into_raw(Box::new(EpollCtx {
            state: Rc::clone(&state),
            epfd,
        }));
        (uv.handle_set_data)(epoll_handle, e_ctx.cast());

        let c_ctx = Box::into_raw(Box::new(CheckCtx {
            state: Rc::clone(&state),
        }));
        (uv.handle_set_data)(check_handle, c_ctx.cast());

        let rc = (uv.poll_start)(epoll_handle, UV_READABLE, on_epoll_event);
        if rc != 0 {
            let srv = Self { state };
            srv.close_all();
            return Err(io::Error::other(format!(
                "uv_poll_start(epfd) failed: {rc}"
            )));
        }

        Ok(Self { state })
    }

    pub fn close_conn(&self, conn_id: u32) -> bool {
        self.state.borrow_mut().remove_and_close_conn(conn_id)
    }

    pub fn cork_end(&self, conn_id: u32) -> WriteResult {
        let mut st = self.state.borrow_mut();
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return WriteResult::Closed;
        };
        let Some(fa) = conn.end_cork() else {
            return conn.write_result();
        };
        finish_epoll_write_action(&mut st, conn_id, fa, false)
    }

    pub fn set_read_paused(&self, conn_id: u32, paused: bool) -> bool {
        let mut st = self.state.borrow_mut();
        let epfd = st.epfd;
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return false;
        };
        if conn.app_read_paused == paused {
            return true;
        }
        // The mask below reads the flag, so it has to hold the new value already.
        conn.app_read_paused = paused;
        let events = (if conn.writable_armed {
            libc::EPOLLOUT as u32
        } else {
            0
        }) | (if conn.read_ended || conn.is_read_paused() {
            0
        } else {
            libc::EPOLLIN as u32
        });
        // SAFETY: `epfd` and `conn.fd` are valid open descriptors owned by this epoll reactor.
        let applied = unsafe {
            if events == 0 {
                if epfd >= 0 {
                    libc::epoll_ctl(epfd, libc::EPOLL_CTL_DEL, conn.fd, std::ptr::null_mut());
                    true
                } else {
                    false
                }
            } else {
                epoll_ctl_mod(epfd, conn.fd, conn_id, events)
            }
        };
        if !applied {
            conn.app_read_paused = !paused;
        }
        applied
    }

    pub fn stop_listening(&self) {
        let mut st = self.state.borrow_mut();
        if st.listener_fd >= 0 {
            let lfd = st.listener_fd;
            st.listener_fd = -1;
            // SAFETY: `lfd` was owned by this reactor and cleared to `-1` before closing.
            unsafe { epoll_ctl_del_and_close(st.epfd, lfd) };
        }
        st.core.cleanup_unix_guard();
    }

    pub fn close_all(&self) {
        self.stop_listening();
        let mut st = self.state.borrow_mut();
        if !st.core.begin_close() {
            return;
        }
        let uv = st.core.uv;
        let epfd = st.epfd;
        let drained = st.conns.drain();
        for c in drained {
            // SAFETY: Each drained connection is removed from `st.conns` and closed once.
            unsafe { epoll_ctl_del_and_close(epfd, c.fd) };
        }
        st.read_ended.clear();
        st.pending_disconnects.clear();
        st.core.pending_writable.clear();
        st.epfd = -1;

        if !st.epoll_handle.is_null() {
            let h = st.epoll_handle;
            st.epoll_handle = std::ptr::null_mut();
            // SAFETY: `h` is an initialized libuv poll handle owned by this reactor and nulled out above.
            unsafe {
                if (uv.is_closing)(h) == 0 {
                    (uv.poll_stop)(h);
                    (uv.close)(h, on_epoll_handle_close);
                }
            }
        } else if epfd >= 0 {
            // SAFETY: `epfd` is owned by this reactor and no poll handle remains to close it.
            unsafe { libc::close(epfd) };
        }

        let stop_check = st.check_armed;
        st.check_armed = false;
        // SAFETY: `check_handle`, `timer_handle`, and `spare_fd` are owned by this reactor.
        unsafe { st.core.close_handles::<CheckCtx, TimerCtx>(stop_check) };
    }
}

#[inline]
fn finish_epoll_write_action(
    st: &mut EpollState,
    conn_id: u32,
    fa: FlushAction,
    overflow: bool,
) -> WriteResult {
    if fa == FlushAction::Close || overflow {
        st.remove_and_close_conn(conn_id);
        return WriteResult::Closed;
    }
    let epfd = st.epfd;
    let Some(conn) = st.conns.get_mut(conn_id) else {
        return WriteResult::Closed;
    };
    let result = conn.write_result();
    apply_epoll_flush_action(epfd, conn, conn_id, fa);
    if fa == FlushAction::DisarmWritable {
        st.core.pending_writable.push(conn_id);
        if !st.in_poll_loop {
            st.arm_check();
        }
    }
    result
}

#[inline]
fn flush_epoll_if_needed(
    epfd: RawFd,
    conn: &mut ConnCore,
    conn_id: u32,
    events: u32,
    pending_writable: &mut Vec<u32>,
) -> bool {
    if conn.close_after_write
        || conn.write_pos < conn.write_buf.len()
        || (events & libc::EPOLLOUT as u32) != 0
    {
        let fa = flush_write_buf_core(conn);
        if fa == FlushAction::Close {
            return true;
        }
        apply_epoll_flush_action(epfd, conn, conn_id, fa);
        if fa == FlushAction::DisarmWritable {
            pending_writable.push(conn_id);
        }
    }
    false
}
