//! Linux dedicated `epoll` driver multiplexed inside Node.js's `uv_loop_t` via a single
//! `uv_poll_t` watcher on the `epoll` file descriptor.
//!
//! Compared to one `uv_poll_t` per socket + `uv_check_t`, this eliminates libuv watcher churn,
//! uses `accept4(SOCK_NONBLOCK | SOCK_CLOEXEC)` and `send(..., MSG_DONTWAIT | MSG_NOSIGNAL)`,
//! runs `on_turn_end()` synchronously inside the poll callback with zero `uv_check` round-trips,
//! and keeps socket structures hot in L1/L2 cache.

#![cfg(target_os = "linux")]

use std::cell::RefCell;
use std::ffi::{c_int, c_void};
use std::io;
use std::net::TcpListener as StdTcpListener;
use std::os::fd::{AsRawFd, IntoRawFd, OwnedFd, RawFd};
use std::rc::Rc;
use std::sync::Arc;

use nifra_tls::TlsStore;

use crate::sys::{
    alloc_handle, flush_write_buf_core, free_handle, free_raw_poll_handle, handle_ctx,
    impl_reactor_server_common, init_timer_handle, open_spare_fd, peer_ip_from_storage,
    poll_handle_ctx, read_into_conn, restore_callbacks, set_tcp_nodelay, socket_incoming_cpu,
    uv_api, write_buf_limit, ConnCore, ConnSlab, FlushAction, PreparedDispatch, ReactorCore,
    UV_READABLE,
};
use crate::uv::{UvCallbacks, WriteResult};
use crate::SocketConfig;

const LISTENER_EVENT_ID: u64 = 0;
const MAX_EPOLL_EVENTS: usize = 512;
const DEFAULT_FLUSH_CHUNK: usize = 16;
const DEFAULT_DRAIN_ROUNDS: usize = 4;
const DEFAULT_CPU_FLUSH_MIN: usize = 1;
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
    let cpu_order = std::env::var("NIFRA_EPOLL_CPU_ORDER").ok().as_deref() != Some("0");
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
            }
            return res;
        }
        let Some(conn) = st_ref.conns.get_mut(conn_id) else {
            return WriteResult::Closed;
        };
        let read_ended = conn.read_ended;
        let (fa, overflow) =
            conn.write_direct_or_queue(bytes, now, max_write, close_after, close_if_read_ended);
        let result = finish_epoll_write_action(st_ref, conn_id, fa, overflow);
        if result != WriteResult::Closed && read_ended {
            st_ref.core.turn_dirty = true;
            if !st_ref.in_poll_loop {
                st_ref.arm_check();
            }
        }
        result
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
        let incoming_cpu = socket_incoming_cpu(client_fd);
        if incoming_cpu >= 0 {
            let cpus = (incoming_cpu as u32)
                .saturating_add(1)
                .min(MAX_INCOMING_CPUS);
            if cpus > st.max_incoming_cpus {
                st.max_incoming_cpus = cpus;
            }
        }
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
        let mut max_cpus = st_ref.max_incoming_cpus;
        if let Some(conn) = st_ref.conns.get_mut(conn_id) {
            let outcome = read_into_conn(conn, &mut scratch, now, |c| {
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
            let read_ended = state_rc.borrow().read_ended.clone();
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

unsafe extern "C" fn on_epoll_event(handle: *mut c_void, status: c_int, _events: c_int) {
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

unsafe extern "C" fn on_epoll_check(handle: *mut c_void) {
    let Some((_, ctx)) = handle_ctx::<CheckCtx>(handle) else {
        return;
    };
    let state_rc = Rc::clone(&ctx.state);
    drain_turn_and_side_effects(&state_rc);
}

unsafe extern "C" fn on_epoll_handle_close(handle: *mut c_void) {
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

unsafe extern "C" fn on_timer_event(handle: *mut c_void) {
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
