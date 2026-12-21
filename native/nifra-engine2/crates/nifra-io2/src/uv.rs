//! Zero-hop `libuv` (`uv_poll_t` + `uv_check_t` + `uv_timer_t`) server running on Node's loop.

#![cfg(unix)]

use std::cell::RefCell;
use std::ffi::c_void;
use std::io;
use std::os::fd::{AsRawFd, OwnedFd};
use std::rc::Rc;
use std::sync::Arc;

use nifra_http2::date::ClockLeaseGuard;
use nifra_tls2::TlsHolder;

use crate::conn::{ConnCore, ConnSlab, WriteResult};
use crate::listener::{open_listener, remove_owned_unix_socket, ListenerSource, UnixSocketCleanup};
use crate::uv_close::{
    close_client_handle, on_check_handle_close, on_state_handle_close, on_timer_handle_close,
};
use crate::uv_events::{on_check_event, on_listener_event, on_timer_event, sync_poll_mask};
use crate::uv_ffi::{alloc_handle, free_handle, uv_api, UvApi, UV_READABLE};
pub use crate::uv_write::UvBatchWriter;
use crate::uv_write::{close_conn_in_state, write_to_state};

const READ_SCRATCH_SIZE: usize = 64 * 1024;
const DATE_TICK_MS: u64 = 250;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnAction {
    Continue {
        consumed: usize,
    },
    CloseAfterWrite {
        consumed: usize,
    },
    /// Like `CloseAfterWrite`, for a refusal: unread input is discarded before the close.
    RefuseAfterWrite {
        consumed: usize,
    },
    /// Keep the connection for now but commit it to a refusal: the close that eventually sends the
    /// parked refusal discards unread input first, whichever path performs it.
    RefusePending {
        consumed: usize,
    },
    CloseNow,
}

#[derive(Clone, Copy, Debug)]
pub struct SocketConfig {
    pub backlog: i32,
    pub max_connections: usize,
    pub reuse_port: bool,
    pub idle_timeout_ms: u64,
    pub request_timeout_ms: u64,
    pub headers_timeout_ms: u64,
    pub response_timeout_ms: u64,
    pub max_write_buf_bytes: usize,
}

impl Default for SocketConfig {
    fn default() -> Self {
        Self {
            backlog: 511,
            max_connections: 10_000,
            reuse_port: false,
            idle_timeout_ms: 60_000,
            request_timeout_ms: 30_000,
            headers_timeout_ms: 60_000,
            response_timeout_ms: 0,
            max_write_buf_bytes: 16 * 1024 * 1024,
        }
    }
}

/// Callback hooks invoked synchronously on Node's main V8/libuv thread.
pub trait UvCallbacks {
    fn on_data(&mut self, conn_id: u32, read_buf: &[u8], write_buf: &mut Vec<u8>) -> ConnAction;
    fn on_turn_end(&mut self);
    /// Peer sent TCP FIN (read EOF). Return `true` to close immediately, `false` to keep open for in-flight replies.
    fn on_eof(&mut self, conn_id: u32) -> bool;
    /// Queued write buffer drained below backpressure threshold.
    fn on_writable(&mut self, _conn_id: u32) {}
    /// Returns `true` when the connection has no active in-flight requests or upgraded protocol.
    fn is_conn_idle(&mut self, _conn_id: u32) -> bool {
        true
    }
    /// Returns `true` while the connection owes the peer an HTTP response: not an upgraded
    /// protocol, not idle. The response deadline applies only to these, so a callback set that
    /// does not override this never arms it.
    fn is_awaiting_response(&mut self, _conn_id: u32) -> bool {
        false
    }
    /// Returns the active streamed request ID while an HTTP/1 request body is still arriving.
    fn body_receiving_id(&mut self, _conn_id: u32) -> Option<u32> {
        None
    }
    /// Whether the active streamed body's request head began in the read that delivered it, after
    /// bytes of an earlier request, so it cannot share that request's header deadline.
    fn body_head_fresh(&mut self, _conn_id: u32) -> bool {
        false
    }
    /// Returns `true` when headers for the current partial request have already finished parsing.
    fn is_header_complete(&mut self, _conn_id: u32) -> bool {
        false
    }
    /// Expire incomplete HTTP/2 streams that exceeded `req_ms`, writing `RST_STREAM` frames to
    /// `out_reply` and the request ids that need a JS abort to `out_aborted`. A header block left
    /// open past `header_ms` cannot be reset stream by stream (its HPACK state is shared), so the
    /// return value asks for the connection to close. It must not call into JS: the poll state is
    /// borrowed, so notifications go through `notify_aborted` afterwards.
    fn expire_h2_streams(
        &mut self,
        _conn_id: u32,
        _now_ms: u64,
        _req_ms: u64,
        _header_ms: u64,
        _out_reply: &mut Vec<u8>,
        _out_aborted: &mut Vec<u32>,
    ) -> bool {
        false
    }
    /// Deliver the abort for a request `expire_h2_streams` removed, with the poll state released.
    fn notify_aborted(&mut self, _req_id: u32) {}
    /// Periodic per-connection protocol maintenance (H2 PING keepalive, WS idle ping).
    /// Returns `true` if the connection should close after writing `out_reply`.
    fn on_conn_tick(
        &mut self,
        _conn_id: u32,
        _now_ms: u64,
        _last_active_ms: u64,
        _idle_ms: u64,
        _out_reply: &mut Vec<u8>,
    ) -> bool {
        false
    }
    /// Tick for a connection that still has queued output: only deadlines on frames already sent
    /// may fire, nothing new is generated. `stalled_ms` is how long output has been queued.
    /// Returns `true` to close after writing `out_reply`.
    fn on_conn_tick_blocked(
        &mut self,
        _conn_id: u32,
        _now_ms: u64,
        _last_active_ms: u64,
        _stalled_ms: u64,
        _idle_ms: u64,
        _out_reply: &mut Vec<u8>,
    ) -> bool {
        false
    }
    fn on_disconnect(&mut self, conn_id: u32);
}

pub(crate) struct ClientConn {
    pub core: ConnCore,
    pub poll_handle: *mut c_void,
    pub last_active_ms: u64,
    pub req_start_ms: Option<u64>,
    /// The previous read ended inside a request head, so a body that starts now belongs to it.
    pub headers_partial: bool,
    pub req_stream_id: Option<u32>,
    pub write_stall_since_ms: Option<u64>,
    /// Set while a request is being served so the idle clock restarts when the response finishes.
    pub was_busy: bool,
    /// Monotonic accept time; bounds a TLS handshake that never completes.
    pub accepted_ms: u64,
    /// `written_total` as of the last sweep: a difference means the response made progress.
    pub progress_seen: u64,
    /// Where the response deadline counts from: the read that began the response, then each
    /// write progress. Reads never renew it, so pipelined input cannot postpone expiry.
    pub resp_ref_ms: Option<u64>,
}

pub(crate) struct UvPollState {
    pub uv: &'static UvApi,
    pub uv_loop: *mut c_void,
    pub listener_fd: Option<OwnedFd>,
    pub unix_path: Option<UnixSocketCleanup>,
    pub listener_poll: *mut c_void,
    pub listener_paused: bool,
    pub check_handle: *mut c_void,
    pub timer_handle: *mut c_void,
    pub conns: ConnSlab<ClientConn>,
    pub callbacks: Option<Box<dyn UvCallbacks>>,
    pub tls: Option<Arc<TlsHolder>>,
    pub cfg: SocketConfig,
    pub read_scratch: Vec<u8>,
    pub reply_scratch: Vec<u8>,
    pub tls_out_scratch: Vec<u8>,
    pub tls_enc_scratch: Vec<u8>,
    pub cached_now_ms: u64,
    pub pending_work: usize,
    pub turn_dirty: bool,
    pub closed: bool,
    clock_lease: Option<ClockLeaseGuard>,
}

/// Zero-hop HTTP/1.1 + HTTP/2 + TLS server handle attached directly to Node.js's `uv_loop_t`.
#[derive(Clone)]
pub struct UvServer {
    state: Rc<RefCell<UvPollState>>,
    port: u16,
}

impl UvServer {
    /// Start listening on `host:port` attached to Node's `uv_loop`.
    ///
    /// # Safety
    /// `uv_loop` must be a valid `uv_loop_t*` on the current thread.
    pub unsafe fn start(
        uv_loop: *mut c_void,
        host: &str,
        port: u16,
        cfg: SocketConfig,
        tls: Option<Arc<TlsHolder>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Self> {
        // SAFETY: Forwarded from caller.
        unsafe {
            Self::start_with_source(
                uv_loop,
                ListenerSource::Tcp { host, port },
                cfg,
                tls,
                callbacks,
            )
        }
    }

    /// Start listening from a TCP, Unix domain socket, or inherited fd source.
    ///
    /// # Safety
    /// `uv_loop` must be a valid `uv_loop_t*` on the current thread.
    pub unsafe fn start_with_source(
        uv_loop: *mut c_void,
        source: ListenerSource<'_>,
        cfg: SocketConfig,
        tls: Option<Arc<TlsHolder>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Self> {
        let uv = uv_api()?;
        let (listener_fd, actual_port, unix_path) =
            open_listener(source, cfg.backlog, cfg.reuse_port)?;
        let listener_poll = alloc_handle(uv.poll_size)?;
        let check_handle = alloc_handle(uv.check_size)?;
        let timer_handle = alloc_handle(uv.timer_size)?;
        crate::uv_events::bind_loop(uv_loop);
        // SAFETY: `uv_loop` is the live loop this server was started on.
        let initial_now_ms = unsafe { (uv.now)(uv_loop) };

        let lfd = listener_fd.as_raw_fd();
        let state = Rc::new(RefCell::new(UvPollState {
            uv,
            uv_loop,
            listener_fd: Some(listener_fd),
            unix_path,
            listener_poll,
            listener_paused: false,
            check_handle,
            timer_handle,
            conns: ConnSlab::with_capacity(256),
            callbacks: Some(Box::new(crate::contain::Contained(callbacks))),
            tls,
            cfg,
            read_scratch: vec![0u8; READ_SCRATCH_SIZE],
            reply_scratch: Vec::new(),
            tls_out_scratch: Vec::new(),
            tls_enc_scratch: Vec::new(),
            cached_now_ms: initial_now_ms,
            pending_work: 0,
            turn_dirty: false,
            closed: false,
            clock_lease: Some(ClockLeaseGuard::new()),
        }));

        // SAFETY: Handles are freshly allocated and `uv_loop` is live on this thread.
        unsafe {
            if (uv.poll_init_socket)(uv_loop, listener_poll, lfd) != 0 {
                free_handle(listener_poll, uv.poll_size);
                free_handle(check_handle, uv.check_size);
                free_handle(timer_handle, uv.timer_size);
                return Err(io::Error::other("uv_poll_init_socket(listener) failed"));
            }
            let lctx = Box::into_raw(Box::new(Rc::clone(&state)));
            (uv.handle_set_data)(listener_poll, lctx.cast());
            (uv.poll_start)(listener_poll, UV_READABLE, on_listener_event);

            (uv.check_init)(uv_loop, check_handle);
            let cctx = Box::into_raw(Box::new(Rc::clone(&state)));
            (uv.handle_set_data)(check_handle, cctx.cast());
            (uv.check_start)(check_handle, on_check_event);
            (uv.unref)(check_handle);

            (uv.timer_init)(uv_loop, timer_handle);
            let tctx = Box::into_raw(Box::new(Rc::clone(&state)));
            (uv.handle_set_data)(timer_handle, tctx.cast());
            let mut tick_ms = DATE_TICK_MS;
            for timeout in [
                cfg.idle_timeout_ms,
                cfg.request_timeout_ms,
                cfg.headers_timeout_ms,
                cfg.response_timeout_ms,
            ] {
                if timeout > 0 {
                    tick_ms = tick_ms.min((timeout / 2).max(25));
                }
            }
            (uv.timer_start)(timer_handle, on_timer_event, tick_ms, tick_ms);
            (uv.unref)(timer_handle);
        }

        Ok(Self {
            state,
            port: actual_port,
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn tls_holder(&self) -> Option<Arc<TlsHolder>> {
        self.state.borrow().tls.clone()
    }

    pub fn alpn_protocol(&self, conn_id: u32) -> Option<Vec<u8>> {
        let mut st = self.state.borrow_mut();
        st.conns
            .get_mut(conn_id)?
            .core
            .tls
            .as_deref()
            .and_then(|t| t.alpn_protocol().map(<[u8]>::to_vec))
    }

    pub fn peer_certificates_der(&self, conn_id: u32) -> Option<Vec<Vec<u8>>> {
        let mut st = self.state.borrow_mut();
        st.conns
            .get_mut(conn_id)?
            .core
            .tls
            .as_deref()
            .and_then(|t| t.peer_certificates_der())
    }

    /// Lazily query the connected peer's IP address via `getpeername` (zero cost on accept).
    pub fn peer_addr(&self, conn_id: u32) -> Option<String> {
        let mut st = self.state.borrow_mut();
        let fd = st.conns.get_mut(conn_id)?.core.fd.as_raw_fd();
        // SAFETY: `sockaddr_storage` is a plain C POD struct valid when zero-initialized.
        let mut storage: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
        let mut len = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
        // SAFETY: `fd` is an open socket and `storage` is a valid buffer of size `len`.
        if unsafe { libc::getpeername(fd, (&raw mut storage).cast(), &raw mut len) } != 0 {
            return None;
        }
        match i32::from(storage.ss_family) {
            libc::AF_INET => {
                let addr: libc::sockaddr_in =
                    // SAFETY: `ss_family == AF_INET` guarantees `storage` holds a `sockaddr_in`.
                    unsafe { std::ptr::read_unaligned((&raw const storage).cast()) };
                Some(std::net::Ipv4Addr::from(u32::from_be(addr.sin_addr.s_addr)).to_string())
            }
            libc::AF_INET6 => {
                let addr: libc::sockaddr_in6 =
                    // SAFETY: `ss_family == AF_INET6` guarantees `storage` holds a `sockaddr_in6`.
                    unsafe { std::ptr::read_unaligned((&raw const storage).cast()) };
                Some(std::net::Ipv6Addr::from(addr.sin6_addr.s6_addr).to_string())
            }
            _ => None,
        }
    }

    /// Execute `f` with a single `RefCell` borrow of the poll state for batched response writes.
    #[inline]
    pub fn with_batch_writer<R>(&self, f: impl FnOnce(UvBatchWriter<'_>) -> R) -> R {
        let mut st = self.state.borrow_mut();
        f(UvBatchWriter { st: &mut st })
    }

    pub fn write_to_conn(&self, conn_id: u32, bytes: &[u8], close_after: bool) -> WriteResult {
        let mut st = self.state.borrow_mut();
        write_to_state(&mut st, conn_id, bytes, close_after)
    }

    /// Send FIN once queued output has drained, keeping the receiving side open.
    pub fn shutdown_write(&self, conn_id: u32) -> WriteResult {
        let mut st = self.state.borrow_mut();
        crate::uv_write::shutdown_write_in_state(&mut st, conn_id)
    }

    pub fn close_conn(&self, conn_id: u32) -> bool {
        let mut st = self.state.borrow_mut();
        close_conn_in_state(&mut st, conn_id)
    }

    pub fn pause_read(&self, conn_id: u32) -> bool {
        let mut st = self.state.borrow_mut();
        let uv = st.uv;
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return false;
        };
        if !conn.core.read_paused {
            conn.core.read_paused = true;
            sync_poll_mask(uv, conn);
        }
        true
    }

    pub fn resume_read(&self, conn_id: u32) -> bool {
        let mut st = self.state.borrow_mut();
        let uv = st.uv;
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return false;
        };
        if conn.core.read_paused {
            conn.core.read_paused = false;
            sync_poll_mask(uv, conn);
        }
        true
    }

    pub fn pending_write_bytes(&self, conn_id: u32) -> usize {
        let mut st = self.state.borrow_mut();
        st.conns
            .get_mut(conn_id)
            .map_or(0, |c| c.core.pending_write_bytes())
    }

    /// Offload CPU-bound work onto libuv's worker pool, delivering the result on the event loop.
    /// `after` gets `None` when the worker panicked, so a caller never waits on a lost result.
    pub fn queue_work<T, W, A>(&self, work: W, after: A) -> io::Result<()>
    where
        T: Send + 'static,
        W: FnOnce() -> T + Send + 'static,
        A: FnOnce(Option<T>) + 'static,
    {
        let (uv, uv_loop, closed) = {
            let mut st = self.state.borrow_mut();
            if st.closed {
                return Err(io::Error::other("server closed"));
            }
            st.pending_work = st.pending_work.saturating_add(1);
            (st.uv, st.uv_loop, st.closed)
        };
        let _ = closed;
        let state = Rc::clone(&self.state);
        // SAFETY: `uv_loop` is live on this Node.js event-loop thread.
        let res = unsafe {
            crate::uv_work::queue_uv_work(uv, uv_loop, work, move |val: Option<T>| {
                {
                    let mut st = state.borrow_mut();
                    st.pending_work = st.pending_work.saturating_sub(1);
                }
                after(val);
            })
        };
        if res.is_err() {
            let mut st = self.state.borrow_mut();
            st.pending_work = st.pending_work.saturating_sub(1);
        }
        res
    }

    /// Stop accepting new connections while letting existing ones drain.
    pub fn stop_listening(&self) {
        let (uv, lp, th, was_paused, lfd, unix_path) = {
            let mut st = self.state.borrow_mut();
            let lp = std::mem::replace(&mut st.listener_poll, std::ptr::null_mut());
            let was_paused = st.listener_paused;
            st.listener_paused = false;
            let th = st.timer_handle;
            let lfd = st.listener_fd.take();
            let unix_path = st.unix_path.take();
            (st.uv, lp, th, was_paused, lfd, unix_path)
        };
        // SAFETY: Stop and close poll handle before closing listener fd.
        unsafe {
            if !lp.is_null() && (uv.is_closing)(lp) == 0 {
                (uv.poll_stop)(lp);
                (uv.close)(lp, on_state_handle_close);
            }
            if was_paused && !th.is_null() && (uv.is_closing)(th) == 0 {
                (uv.unref)(th);
            }
        }
        drop(lfd);
        if let Some(cleanup) = unix_path {
            remove_owned_unix_socket(cleanup);
        }
    }

    /// Returns `true` if any active connection still has queued unsent bytes or offloaded work.
    pub fn has_unsent_output(&self) -> bool {
        let st = self.state.borrow();
        st.pending_work > 0 || st.conns.any(|c| c.core.pending_write_bytes() > 0)
    }

    pub fn close_all(&self) {
        let (uv, drained, cbs, lp, ch, th, lfd, unix_path, clock_lease) = {
            let mut st = self.state.borrow_mut();
            if st.closed {
                return;
            }
            st.closed = true;
            st.listener_paused = false;
            let drained = st.conns.drain_all();
            let cbs = st.callbacks.take();
            let lp = std::mem::replace(&mut st.listener_poll, std::ptr::null_mut());
            let ch = std::mem::replace(&mut st.check_handle, std::ptr::null_mut());
            let th = std::mem::replace(&mut st.timer_handle, std::ptr::null_mut());
            let lfd = st.listener_fd.take();
            let unix_path = st.unix_path.take();
            let clock_lease = st.clock_lease.take();
            (st.uv, drained, cbs, lp, ch, th, lfd, unix_path, clock_lease)
        };
        // Stop and close poll handles BEFORE dropping OS file descriptors (required on kqueue).
        for (_, conn) in &drained {
            close_client_handle(uv, conn.poll_handle);
        }
        // SAFETY: Handles belong to this server and are closed once.
        unsafe {
            if !lp.is_null() && (uv.is_closing)(lp) == 0 {
                (uv.poll_stop)(lp);
                (uv.close)(lp, on_state_handle_close);
            }
            if !ch.is_null() && (uv.is_closing)(ch) == 0 {
                (uv.check_stop)(ch);
                (uv.close)(ch, on_check_handle_close);
            }
            if !th.is_null() && (uv.is_closing)(th) == 0 {
                (uv.timer_stop)(th);
                (uv.close)(th, on_timer_handle_close);
            }
        }
        drop(drained);
        drop(lfd);
        if let Some(cleanup) = unix_path {
            remove_owned_unix_socket(cleanup);
        }
        drop(cbs);
        drop(clock_lease);
    }
}
