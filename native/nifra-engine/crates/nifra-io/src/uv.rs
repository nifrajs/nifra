//! Zero-hop `libuv` (`uv_poll_t` + `uv_check_t`) driver and Linux `epoll` facade running on
//! Node.js's main event loop, with optional sans-I/O `rustls` TLS termination and hot reload.

#![cfg(any(unix, windows))]

use std::cell::RefCell;
use std::collections::HashSet;
use std::ffi::{c_int, c_void};
use std::io;
use std::net::TcpListener as StdTcpListener;
use std::rc::Rc;
use std::sync::Arc;

use nifra_tls::{TlsError, TlsInput, TlsStore};

#[cfg(target_os = "linux")]
use crate::epoll::EpollServer;
use crate::sys::{
    accept_next_client, alloc_handle, as_raw_sock, clone_live_tls, close_poll_handle, close_sock,
    flush_write_buf_core, free_handle, free_raw_poll_handle, handle_ctx, init_timer_handle,
    into_raw_sock, is_valid_sock, notify_writable, poll_handle_ctx, read_into_conn,
    restore_callbacks, set_tcp_nodelay, tcp_into_owned_sock, tls_add_sni, tls_reload,
    tls_remove_sni, to_uv_os_sock, uv_api, write_buf_limit, ConnCore, ConnSlab, FlushAction,
    HasConnCore, OwnedSock, PreparedDispatch, RawSock, ReactorCore, UvApi, INVALID_SOCK,
    UV_READABLE, UV_WRITABLE,
};
#[cfg(target_os = "linux")]
use crate::uring::UringServer;
use crate::{ConnAction, SocketConfig};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteResult {
    Written,
    Backpressured,
    Closed,
}

/// Callback hooks invoked synchronously on Node's main V8/libuv thread.
pub trait UvCallbacks {
    /// The connection's TLS handshake chose HTTP/2. Called ahead of `on_data`, possibly more than
    /// once, so that a bad preface is answered as HTTP/2 and not parsed as HTTP/1.
    fn on_h2_negotiated(&mut self, _conn_id: u32) {}
    fn on_data(&mut self, conn_id: u32, read_buf: &[u8], write_buf: &mut Vec<u8>) -> ConnAction;
    fn on_turn_end(&mut self);
    fn has_pending_requests(&self, conn_id: u32) -> bool;
    /// Drop from `ids` every connection that still owes a response. The idle sweep uses it so a
    /// handler that outlasts the idle timeout is not cut off mid-request.
    fn without_pending(&self, ids: Vec<u32>) -> Vec<u32> {
        ids.into_iter()
            .filter(|id| !self.has_pending_requests(*id))
            .collect()
    }
    /// Whether `conn_id` owes responses and has started none of them. A peer that ended its sending
    /// side and still waits on such a connection past `HALF_CLOSE_GRACE` is treated as gone, as
    /// `node:http` does: the requests are aborted rather than held for a handler that may never finish.
    fn unanswered_only(&self, conn_id: u32) -> bool {
        self.has_pending_requests(conn_id)
    }
    /// Cancel expired protocol requests and append any reply bytes. Returns true if the
    /// connection must close. Runs while the transport is borrowed, so this cannot call JS.
    fn expire_requests(
        &mut self,
        _conn_id: u32,
        _now: std::time::Instant,
        _out: &mut Vec<u8>,
    ) -> bool {
        false
    }
    /// Whether `conn_id` is still speaking HTTP/1.1, so unread bytes are a request.
    fn reads_http1(&self, _conn_id: u32) -> bool {
        true
    }
    /// When a header block that is still arriving began, for protocols that parse it as it comes.
    fn oldest_incomplete_head(&self, _conn_id: u32) -> Option<std::time::Instant> {
        None
    }
    /// Since when response bytes held above the socket (HTTP/2 flow control) have not moved.
    fn output_stalled_since(&self, _conn_id: u32) -> Option<std::time::Instant> {
        None
    }
    /// A protocol that has nothing more to send: the sweep closes it once its output is written.
    fn finished(&self, _conn_id: u32) -> bool {
        false
    }
    /// An idle connection about to be closed. `true` sends it a Ping and gives it another window.
    fn probe_idle(&self, _conn_id: u32) -> bool {
        false
    }
    fn is_websocket(&self, _conn_id: u32) -> bool {
        false
    }
    /// Deliver request-abort notifications queued during `expire_requests` after releasing the
    /// transport `RefCell` borrow.
    fn flush_aborted(&mut self) {}
    fn on_read_end(&mut self, _conn_id: u32) {}
    fn on_writable(&mut self, conn_id: u32);
    fn on_disconnect(&mut self, conn_id: u32);
}

#[derive(Clone)]
enum ServerBackend {
    Uv(Rc<RefCell<UvPollState>>),
    #[cfg(target_os = "linux")]
    Epoll(EpollServer),
    #[cfg(target_os = "linux")]
    Uring(UringServer),
}

/// Zero-hop HTTP/HTTPS server handle attached directly to Node.js's `uv_loop_t`.
#[derive(Clone)]
pub struct UvServer {
    backend: ServerBackend,
}

impl UvServer {
    /// # Safety
    /// `uv_loop` must point to the live `uv_loop_t` of the calling thread and outlive the server.
    pub unsafe fn start(
        uv_loop: *mut c_void,
        listener: StdTcpListener,
        cfg: SocketConfig,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Self> {
        Self::start_with_tls(uv_loop, listener, cfg, None, callbacks)
    }

    /// # Safety
    /// `uv_loop` must point to the live `uv_loop_t` of the calling thread and outlive the server.
    pub unsafe fn start_with_tls(
        uv_loop: *mut c_void,
        listener: StdTcpListener,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Self> {
        listener.set_nonblocking(true)?;
        Self::start_sock_with_tls(
            uv_loop,
            tcp_into_owned_sock(listener),
            true,
            None,
            cfg,
            tls,
            callbacks,
        )
    }

    /// Start on a non-blocking Unix domain socket listener.
    ///
    /// # Safety
    /// `uv_loop` must point to the live `uv_loop_t` of the calling thread and outlive the server.
    #[cfg(unix)]
    pub unsafe fn start_unix_with_tls(
        uv_loop: *mut c_void,
        bound: crate::BoundUnixSocket,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Self> {
        bound.listener.set_nonblocking(true)?;
        Self::start_sock_with_tls(
            uv_loop,
            std::os::fd::OwnedFd::from(bound.listener),
            false,
            Some(bound.guard),
            cfg,
            tls,
            callbacks,
        )
    }

    /// Start on a duplicated listener descriptor and return its TCP port (0 for a Unix socket).
    ///
    /// # Safety
    /// `uv_loop` must point to the live `uv_loop_t` of the calling thread and outlive the server.
    #[cfg(unix)]
    pub unsafe fn start_from_raw_fd_with_tls(
        uv_loop: *mut c_void,
        raw_fd: i32,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<(Self, u16)> {
        let sock = crate::sys::dup_listener_sock(raw_fd)?;
        if !crate::sys::is_sock_nonblocking(as_raw_sock(&sock))? {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "listenerFd must refer to a non-blocking socket",
            ));
        }
        let addr = socket2::SockRef::from(&sock).local_addr()?;
        let tcp = addr.as_socket();
        let server =
            Self::start_sock_with_tls(uv_loop, sock, tcp.is_some(), None, cfg, tls, callbacks)?;
        Ok((server, tcp.map_or(0, |addr| addr.port())))
    }

    unsafe fn start_sock_with_tls(
        uv_loop: *mut c_void,
        listener: OwnedSock,
        is_tcp: bool,
        unix_guard: Option<crate::UnixSocketGuard>,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Self> {
        let callbacks: Box<dyn UvCallbacks> = Box::new(crate::contain::Contained(callbacks));
        #[cfg(target_os = "linux")]
        {
            let transport = std::env::var_os("NIFRA_ENGINE_TRANSPORT");
            if transport.as_deref() == Some(std::ffi::OsStr::new("uring")) {
                if let Ok(ring_pair) = crate::uring::init_uring_ring() {
                    return Ok(Self {
                        backend: ServerBackend::Uring(UringServer::start_fd_with_tls(
                            uv_loop,
                            listener,
                            is_tcp,
                            unix_guard,
                            cfg,
                            tls,
                            callbacks,
                            Some(ring_pair),
                        )?),
                    });
                }
            }
            if transport.as_deref() != Some(std::ffi::OsStr::new("uv")) {
                return Ok(Self {
                    backend: ServerBackend::Epoll(EpollServer::start_fd_with_tls(
                        uv_loop, listener, is_tcp, unix_guard, cfg, tls, callbacks,
                    )?),
                });
            }
        }
        Ok(Self {
            backend: ServerBackend::Uv(UvPollState::start_sock_with_tls(
                uv_loop, listener, is_tcp, unix_guard, cfg, tls, callbacks,
            )?),
        })
    }

    /// Atomically replace the TLS certificate/key for all future handshakes without dropping open
    /// connections. Returns an error if the server was started without TLS or material is invalid.
    pub fn reload_tls(&self, input: &TlsInput) -> Result<(), TlsError> {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::reload_tls(state, input),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.reload_tls(input),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.reload_tls(input),
        }
    }

    pub fn add_server_name(&self, entry: nifra_tls::SniCertInput) -> Result<(), TlsError> {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::add_server_name(state, entry),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.add_server_name(entry),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.add_server_name(entry),
        }
    }

    pub fn remove_server_name(&self, server_name: &str) -> Result<bool, TlsError> {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::remove_server_name(state, server_name),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.remove_server_name(server_name),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.remove_server_name(server_name),
        }
    }

    pub fn remote_addr(&self, conn_id: u32) -> Option<String> {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::remote_addr(state, conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.remote_addr(conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.remote_addr(conn_id),
        }
    }

    pub fn has_read_ended(&self, conn_id: u32) -> bool {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::has_read_ended(state, conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.has_read_ended(conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.has_read_ended(conn_id),
        }
    }

    /// Return the negotiated TLS ALPN protocol (e.g. `b"h2"` or `b"http/1.1"`) if TLS is active.
    pub fn alpn_protocol(&self, conn_id: u32) -> Option<Vec<u8>> {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::alpn_protocol(state, conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.alpn_protocol(conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.alpn_protocol(conn_id),
        }
    }

    /// Return the DER-encoded client certificate chain (leaf first) if mTLS presented one.
    pub fn peer_certs_der(&self, conn_id: u32) -> Option<Vec<Vec<u8>>> {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::peer_certs_der(state, conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.peer_certs_der(conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.peer_certs_der(conn_id),
        }
    }

    /// Queue plaintext HTTP/WS/H2 bytes to write to `conn_id` (encrypted automatically when TLS is active).
    pub fn write_to_conn(&self, conn_id: u32, bytes: &[u8], close_after: bool) -> WriteResult {
        match &self.backend {
            ServerBackend::Uv(state) => {
                UvPollState::write_to_conn(state, conn_id, bytes, close_after, false)
            }
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.write_to_conn(conn_id, bytes, close_after, false),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.write_to_conn(conn_id, bytes, close_after, false),
        }
    }

    /// Refresh and return the reactor's cached monotonic timestamp once for a batch of writes.
    pub fn tick_now(&self) -> Option<std::time::Instant> {
        match &self.backend {
            ServerBackend::Uv(state) => Some(state.borrow_mut().core.tick_now(false)),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => Some(ep.tick_now()),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => Some(ur.tick_now()),
        }
    }

    /// HTTP/1.1 hot-path write that checks half-closed `read_ended` in the same connection lookup
    /// when `close_if_read_ended` is true, avoiding a separate `has_read_ended` lock/lookup.
    pub fn write_to_conn_h1(
        &self,
        conn_id: u32,
        bytes: &[u8],
        force_close: bool,
        close_if_read_ended: bool,
    ) -> WriteResult {
        self.write_to_conn_h1_at(conn_id, bytes, force_close, close_if_read_ended, None)
    }

    /// Like [`Self::write_to_conn_h1`], reusing a batch-level timestamp `now` when supplied.
    pub fn write_to_conn_h1_at(
        &self,
        conn_id: u32,
        bytes: &[u8],
        force_close: bool,
        close_if_read_ended: bool,
        now: Option<std::time::Instant>,
    ) -> WriteResult {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::write_to_conn_at(
                state,
                conn_id,
                bytes,
                force_close,
                close_if_read_ended,
                now,
            ),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => {
                ep.write_to_conn_at(conn_id, bytes, force_close, close_if_read_ended, now)
            }
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => {
                ur.write_to_conn_at(conn_id, bytes, force_close, close_if_read_ended, now)
            }
        }
    }

    pub fn close_conn(&self, conn_id: u32) -> bool {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::close_conn(state, conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.close_conn(conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.close_conn(conn_id),
        }
    }

    /// Close `conn_id` after `wait` whether or not the peer has finished with it.
    pub fn close_within(&self, conn_id: u32, wait: std::time::Duration) {
        match &self.backend {
            ServerBackend::Uv(state) => {
                let mut st = state.borrow_mut();
                let at = st.core.clock.now() + wait;
                st.conns.close_within(conn_id, at);
            }
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.close_within(conn_id, wait),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.close_within(conn_id, wait),
        }
    }

    /// Whether any connection still holds response bytes it has not yet written to its socket.
    pub fn any_queued(&self) -> bool {
        match &self.backend {
            ServerBackend::Uv(state) => {
                let st = state.borrow();
                st.conns.any_queued(&st.core.deferred)
            }
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.any_queued(),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.any_queued(),
        }
    }

    /// Queued outbound bytes buffered for `conn_id`.
    pub fn queued_bytes(&self, conn_id: u32) -> usize {
        self.queued_bytes_for(conn_id, true)
    }

    /// Queued outbound bytes subject to backpressure limits, excluding writes only held by corking.
    pub fn backpressured_bytes(&self, conn_id: u32) -> usize {
        self.queued_bytes_for(conn_id, false)
    }

    fn queued_bytes_for(&self, conn_id: u32, include_corked: bool) -> usize {
        match &self.backend {
            ServerBackend::Uv(state) => {
                let st = state.borrow();
                st.conns.queued_bytes_for(
                    conn_id,
                    st.core.dispatching,
                    &st.core.deferred,
                    include_corked,
                )
            }
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.queued_bytes_for(conn_id, include_corked),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.queued_bytes_for(conn_id, include_corked),
        }
    }

    /// Pause or resume socket read polling for `conn_id` (independent of write backpressure).
    pub fn set_read_paused(&self, conn_id: u32, paused: bool) -> bool {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::set_read_paused(state, conn_id, paused),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.set_read_paused(conn_id, paused),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.set_read_paused(conn_id, paused),
        }
    }

    /// Increment `cork_depth` on `conn_id` so subsequent writes buffer until `cork_end`.
    pub fn cork_begin(&self, conn_id: u32) -> bool {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::cork_begin(state, conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.cork_begin(conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.cork_begin(conn_id),
        }
    }

    /// Decrement `cork_depth` on `conn_id` and flush buffered writes once depth returns to zero.
    pub fn cork_end(&self, conn_id: u32) -> WriteResult {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::cork_end(state, conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.cork_end(conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.cork_end(conn_id),
        }
    }

    pub fn stop_listening(&self) {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::stop_listening(state),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.stop_listening(),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.stop_listening(),
        }
    }

    pub fn close_all(&self) {
        match &self.backend {
            ServerBackend::Uv(state) => UvPollState::close_all(state),
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.close_all(),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.close_all(),
        }
    }
}

struct UvConn {
    core: ConnCore,
    poll_handle: *mut c_void,
}

impl HasConnCore for UvConn {
    #[inline]
    fn core(&self) -> &ConnCore {
        &self.core
    }

    #[inline]
    fn core_mut(&mut self) -> &mut ConnCore {
        &mut self.core
    }
}

struct ListenerCtx {
    state: Rc<RefCell<UvPollState>>,
    fd: RawSock,
}

struct ClientCtx {
    state: Rc<RefCell<UvPollState>>,
    conn_id: u32,
    fd: RawSock,
}

struct CheckCtx {
    state: Rc<RefCell<UvPollState>>,
}

struct TimerCtx {
    state: Rc<RefCell<UvPollState>>,
}

struct UvPollState {
    core: ReactorCore,
    listener_handle: *mut c_void,
    conns: ConnSlab<UvConn>,
    read_ended: HashSet<u32>,
}

impl UvPollState {
    unsafe fn start_sock_with_tls(
        uv_loop: *mut c_void,
        listener: OwnedSock,
        is_tcp: bool,
        unix_guard: Option<crate::UnixSocketGuard>,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Rc<RefCell<Self>>> {
        if uv_loop.is_null() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "null uv_loop_t pointer",
            ));
        }
        let uv = uv_api()?;
        let listener_fd = as_raw_sock(&listener);
        if is_tcp && cfg.tcp_nodelay {
            set_tcp_nodelay(listener_fd);
        }

        let core = ReactorCore::new(uv, uv_loop, is_tcp, cfg, tls, unix_guard, callbacks);
        let state = Rc::new(RefCell::new(Self {
            core,
            listener_handle: std::ptr::null_mut(),
            conns: ConnSlab::with_capacity(256),
            read_ended: HashSet::new(),
        }));

        let poll_handle = alloc_handle(uv.poll_size);
        let rc = (uv.poll_init_socket)(uv_loop, poll_handle, to_uv_os_sock(listener_fd));
        if rc != 0 {
            free_handle(poll_handle, uv.poll_size);
            close_spare_fd(&state);
            return Err(io::Error::other(format!(
                "uv_poll_init_socket failed: {rc}"
            )));
        }

        let check_handle = alloc_handle(uv.check_size);
        let rc = (uv.check_init)(uv_loop, check_handle);
        if rc != 0 {
            free_handle(check_handle, uv.check_size);
            (uv.close)(poll_handle, free_raw_poll_handle);
            close_spare_fd(&state);
            return Err(io::Error::other(format!("uv_check_init failed: {rc}")));
        }

        let timer_handle = init_timer_handle(
            uv,
            uv_loop,
            TimerCtx {
                state: Rc::clone(&state),
            },
            on_timer_event,
        );

        let fd_owned = into_raw_sock(listener);
        let l_ctx = Box::into_raw(Box::new(ListenerCtx {
            state: Rc::clone(&state),
            fd: fd_owned,
        }));
        (uv.handle_set_data)(poll_handle, l_ctx.cast());

        let c_ctx = Box::into_raw(Box::new(CheckCtx {
            state: Rc::clone(&state),
        }));
        (uv.handle_set_data)(check_handle, c_ctx.cast());

        {
            let mut st = state.borrow_mut();
            st.listener_handle = poll_handle;
            st.core.check_handle = check_handle;
            st.core.timer_handle = timer_handle;
        }

        let rc = (uv.poll_start)(poll_handle, UV_READABLE, on_listener_event);
        if rc != 0 {
            Self::close_all(&state);
            return Err(io::Error::other(format!(
                "uv_poll_start(listener) failed: {rc}"
            )));
        }
        let rc = (uv.check_start)(check_handle, on_check_event);
        if rc != 0 {
            Self::close_all(&state);
            return Err(io::Error::other(format!("uv_check_start failed: {rc}")));
        }

        Ok(state)
    }

    fn reload_tls(state: &Rc<RefCell<Self>>, input: &TlsInput) -> Result<(), TlsError> {
        let store = {
            let st = state.borrow();
            clone_live_tls(st.core.closed, &st.core.tls)
        };
        tls_reload(store, input)
    }

    fn add_server_name(
        state: &Rc<RefCell<Self>>,
        entry: nifra_tls::SniCertInput,
    ) -> Result<(), TlsError> {
        let store = {
            let st = state.borrow();
            clone_live_tls(st.core.closed, &st.core.tls)
        };
        tls_add_sni(store, entry)
    }

    fn remove_server_name(state: &Rc<RefCell<Self>>, server_name: &str) -> Result<bool, TlsError> {
        let store = {
            let st = state.borrow();
            clone_live_tls(st.core.closed, &st.core.tls)
        };
        tls_remove_sni(store, server_name)
    }

    fn remote_addr(state: &Rc<RefCell<Self>>, conn_id: u32) -> Option<String> {
        state.borrow().conns.remote_addr(conn_id)
    }

    fn has_read_ended(state: &Rc<RefCell<Self>>, conn_id: u32) -> bool {
        state.borrow().conns.has_read_ended(conn_id)
    }

    fn alpn_protocol(state: &Rc<RefCell<Self>>, conn_id: u32) -> Option<Vec<u8>> {
        state.borrow().conns.alpn_protocol(conn_id)
    }

    fn peer_certs_der(state: &Rc<RefCell<Self>>, conn_id: u32) -> Option<Vec<Vec<u8>>> {
        state.borrow().conns.peer_certs_der(conn_id)
    }

    fn write_to_conn(
        state: &Rc<RefCell<Self>>,
        conn_id: u32,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
    ) -> WriteResult {
        Self::write_to_conn_at(
            state,
            conn_id,
            bytes,
            close_after,
            close_if_read_ended,
            None,
        )
    }

    fn write_to_conn_at(
        state: &Rc<RefCell<Self>>,
        conn_id: u32,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
        now: Option<std::time::Instant>,
    ) -> WriteResult {
        let mut st = state.borrow_mut();
        let st_ref = &mut *st;
        let uv = st_ref.core.uv;
        let now = now.unwrap_or_else(|| st_ref.core.tick_now(false));
        if !st_ref.read_ended.is_empty() && st_ref.read_ended.contains(&conn_id) {
            st_ref.core.turn_dirty = true;
        }
        let max_write = write_buf_limit(st_ref.core.cfg);
        if st_ref.core.dispatching == Some(conn_id) {
            if let Some(res) = st_ref.core.try_queue_deferred_write(
                &st_ref.conns,
                conn_id,
                bytes,
                close_after,
                close_if_read_ended,
                max_write,
            ) {
                if res == WriteResult::Closed {
                    if let Some(c) = st_ref.conns.remove(conn_id) {
                        close_client_handle(uv, c.poll_handle);
                    }
                }
                return res;
            }
        }
        let Some(conn) = st_ref.conns.get_mut(conn_id) else {
            return WriteResult::Closed;
        };
        let (action, overflow) = conn.core.write_direct_or_queue(
            bytes,
            now,
            max_write,
            close_after,
            close_if_read_ended,
        );
        if action == FlushAction::Close || overflow {
            if let Some(c) = st_ref.conns.remove(conn_id) {
                close_client_handle(uv, c.poll_handle);
            }
            return WriteResult::Closed;
        }
        let result = conn.core.write_result();
        if action != FlushAction::None {
            let poll_handle = conn.poll_handle;
            let no_read = conn.core.read_ended || conn.core.is_read_paused();
            apply_uv_flush_action(uv, poll_handle, no_read, action);
            if action == FlushAction::DisarmWritable {
                // A producer waiting for the queue to drain is woken at the turn's end.
                st_ref.core.pending_writable.push(conn_id);
                st_ref.core.turn_dirty = true;
            }
        }
        result
    }

    fn set_read_paused(state: &Rc<RefCell<Self>>, conn_id: u32, paused: bool) -> bool {
        let mut st = state.borrow_mut();
        let uv = st.core.uv;
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return false;
        };
        if conn.core.app_read_paused == paused {
            return true;
        }
        conn.core.app_read_paused = paused;
        let events = if conn.core.writable_armed {
            UV_WRITABLE
        } else {
            0
        } | if conn.core.read_ended || conn.core.is_read_paused() {
            0
        } else {
            UV_READABLE
        };
        // SAFETY: `conn.poll_handle` is a live initialized libuv poll handle on the loop thread.
        unsafe {
            if events == 0 {
                (uv.poll_stop)(conn.poll_handle);
            } else {
                (uv.poll_start)(conn.poll_handle, events, on_client_event);
            }
        }
        true
    }

    fn close_conn(state: &Rc<RefCell<Self>>, conn_id: u32) -> bool {
        let mut st = state.borrow_mut();
        let uv = st.core.uv;
        if let Some(c) = st.conns.remove(conn_id) {
            close_client_handle(uv, c.poll_handle);
            return true;
        }
        false
    }

    fn cork_begin(state: &Rc<RefCell<Self>>, conn_id: u32) -> bool {
        state.borrow_mut().conns.cork_begin(conn_id)
    }

    fn cork_end(state: &Rc<RefCell<Self>>, conn_id: u32) -> WriteResult {
        let mut st = state.borrow_mut();
        let uv = st.core.uv;
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return WriteResult::Closed;
        };
        let Some(fa) = conn.core.end_cork() else {
            return conn.core.write_result();
        };
        finish_uv_write_action(&mut st, conn_id, uv, fa, false)
    }

    fn stop_listening(state: &Rc<RefCell<Self>>) {
        let mut st = state.borrow_mut();
        let uv = st.core.uv;
        // SAFETY: `listener_handle` is an initialized libuv poll handle owned by this reactor.
        unsafe { close_poll_handle(uv, &mut st.listener_handle, on_listener_close) };
        st.core.cleanup_unix_guard();
    }

    fn close_all(state: &Rc<RefCell<Self>>) {
        Self::stop_listening(state);
        let mut st = state.borrow_mut();
        if !st.core.begin_close() {
            return;
        }
        let uv = st.core.uv;
        let drained = st.conns.drain();
        st.read_ended.clear();
        for c in drained {
            close_client_handle(uv, c.poll_handle);
        }
        // SAFETY: `check_handle`, `timer_handle`, and `spare_fd` are owned by this reactor.
        unsafe { st.core.close_handles::<CheckCtx, TimerCtx>(true) };
    }
}

#[inline(always)]
fn finish_uv_write_action(
    st: &mut UvPollState,
    conn_id: u32,
    uv: &UvApi,
    action: FlushAction,
    overflow: bool,
) -> WriteResult {
    if action == FlushAction::Close || overflow {
        if let Some(c) = st.conns.remove(conn_id) {
            close_client_handle(uv, c.poll_handle);
        }
        return WriteResult::Closed;
    }
    let Some(conn) = st.conns.get(conn_id) else {
        return WriteResult::Closed;
    };
    let result = conn.core.write_result();
    let poll_handle = conn.poll_handle;
    let no_read = conn.core.read_ended || conn.core.is_read_paused();
    apply_uv_flush_action(uv, poll_handle, no_read, action);
    if action == FlushAction::DisarmWritable {
        // A producer waiting for the queue to drain is woken at the turn's end.
        st.core.pending_writable.push(conn_id);
        st.core.turn_dirty = true;
    }
    result
}

#[inline(always)]
fn flush_uv_poll_write(
    uv: &UvApi,
    conn: &mut UvConn,
    events: c_int,
    remove: &mut bool,
    fire_writable: &mut bool,
) {
    if conn.core.close_after_write
        || conn.core.write_pos < conn.core.write_buf.len()
        || (events & UV_WRITABLE) != 0
    {
        let fa = flush_write_buf_core(&mut conn.core);
        if fa == FlushAction::Close {
            *remove = true;
        } else {
            if fa == FlushAction::DisarmWritable {
                *fire_writable = true;
            }
            apply_uv_flush_action(
                uv,
                conn.poll_handle,
                conn.core.read_ended || conn.core.is_read_paused(),
                fa,
            );
        }
    }
}

#[inline]
fn apply_uv_flush_action(uv: &UvApi, handle: *mut c_void, no_read: bool, action: FlushAction) {
    // SAFETY: `handle` is a live initialized libuv poll handle on the loop thread.
    unsafe {
        match action {
            FlushAction::ArmWritable => {
                let events = UV_WRITABLE | if no_read { 0 } else { UV_READABLE };
                (uv.poll_start)(handle, events, on_client_event);
            }
            FlushAction::DisarmWritable => {
                if no_read {
                    (uv.poll_stop)(handle);
                } else {
                    (uv.poll_start)(handle, UV_READABLE, on_client_event);
                }
            }
            FlushAction::None | FlushAction::Close => {}
        }
    }
}

fn close_spare_fd(state: &Rc<RefCell<UvPollState>>) {
    let mut st = state.borrow_mut();
    if is_valid_sock(st.core.spare_fd) {
        // SAFETY: `st.core.spare_fd` is owned by this reactor and invalidated immediately below.
        unsafe { close_sock(st.core.spare_fd) };
        st.core.spare_fd = INVALID_SOCK;
    }
}

fn close_client_handle(uv: &UvApi, handle: *mut c_void) {
    // SAFETY: Nullity and closing state are checked before calling libuv poll_stop/close on the loop thread.
    unsafe {
        if !handle.is_null() && (uv.is_closing)(handle) == 0 {
            (uv.poll_stop)(handle);
            (uv.close)(handle, on_client_close);
        }
    }
}

unsafe extern "C" fn on_listener_event(handle: *mut c_void, status: c_int, _events: c_int) {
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

unsafe extern "C" fn on_client_event(handle: *mut c_void, status: c_int, events: c_int) {
    let Some((uv, ctx)) = handle_ctx::<ClientCtx>(handle) else {
        return;
    };
    let conn_id = ctx.conn_id;
    let state_rc = Rc::clone(&ctx.state);

    let mut remove = status < 0;
    let mut read_ended = false;
    let mut direct_len = 0usize;
    let mut has_buf_plaintext = false;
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
                let outcome = read_into_conn(&mut conn.core, &mut scratch, now, |_| {});
                direct_len = outcome.direct_len;
                has_buf_plaintext = outcome.has_buf_plaintext;
                read_ended = outcome.read_ended;
                remove |= outcome.remove;

                if read_ended {
                    if conn.core.writable_armed {
                        (uv.poll_start)(conn.poll_handle, UV_WRITABLE, on_client_event);
                    } else {
                        (uv.poll_stop)(conn.poll_handle);
                    }
                }
            }
        }
        if read_ended {
            st.read_ended.insert(conn_id);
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
        let action = d.invoke(conn_id, direct_len, &scratch);

        let mut st = state_rc.borrow_mut();
        let st_ref = &mut *st;
        let Some((action, deferred_bp)) = st_ref.core.complete_dispatch(&mut d, action) else {
            return;
        };
        let max_write = write_buf_limit(st_ref.core.cfg);
        if let Some(conn) = st_ref.conns.get_mut(conn_id) {
            let poll_handle = conn.poll_handle;
            let res = conn.core.apply_dispatch_output(
                action,
                direct_len,
                &scratch,
                d.read_buf,
                &d.cleartext_write,
                max_write,
                now,
                (events & UV_WRITABLE) != 0,
                deferred_bp,
                |c, fa| {
                    apply_uv_flush_action(uv, poll_handle, c.read_ended || c.is_read_paused(), fa);
                },
            );
            remove |= res.remove;
            fire_writable |= res.fire_writable;
        }
        st_ref
            .core
            .recycle_dispatch_buffers(d.cleartext_write, scratch);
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

unsafe extern "C" fn on_check_event(handle: *mut c_void) {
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

unsafe extern "C" fn on_listener_close(handle: *mut c_void) {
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

unsafe extern "C" fn on_client_close(handle: *mut c_void) {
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

unsafe extern "C" fn on_timer_event(handle: *mut c_void) {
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
