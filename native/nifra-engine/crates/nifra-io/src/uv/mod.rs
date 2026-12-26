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
    HasConnCore, OwnedSock, PreparedDispatch, RawSock, ReactorCore, ReadOutcome, UvApi,
    INVALID_SOCK, UV_READABLE, UV_WRITABLE,
};
#[cfg(target_os = "linux")]
use crate::uring::UringServer;
use crate::{ConnAction, SocketConfig};

mod callbacks;
mod poll_state;

use poll_state::UvPollState;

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
    /// Answers `bytes` when they are exactly one request for a static route on a connection with
    /// nothing else in flight. `false` leaves the bytes for `on_data` and the connection untouched.
    fn try_static(&mut self, _conn_id: u32, _bytes: &[u8], _out: &mut Vec<u8>) -> bool {
        false
    }
    /// Whether `on_turn_end` has queued work (e.g. a non-empty JS request batch) to flush.
    /// Returning `false` lets the reactor skip `on_turn_end` on pure native fast-route turns.
    fn has_turn_work(&self) -> bool {
        true
    }
    /// Where in the last `on_data`'s write buffer the bytes queued through the server during that
    /// call belong, when that is not its end.
    fn take_queued_write_at(&mut self) -> Option<usize> {
        None
    }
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

    /// Send FIN after the queued output, keeping the read side open.
    pub fn half_close(&self, conn_id: u32) {
        match &self.backend {
            ServerBackend::Uv(state) => {
                let mut st = state.borrow_mut();
                let st_ref = &mut *st;
                st_ref.core.request_half_close(&mut st_ref.conns, conn_id);
            }
            #[cfg(target_os = "linux")]
            ServerBackend::Epoll(ep) => ep.request_half_close(conn_id),
            #[cfg(target_os = "linux")]
            ServerBackend::Uring(ur) => ur.request_half_close(conn_id),
        }
        // The flush after the queued output (or after the running dispatch's) sends the FIN.
        let _ = self.write_to_conn(conn_id, &[], false);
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
