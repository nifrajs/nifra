//! Shared OS/libuv primitives, O(1) generational connection slab, loop-synced clock,
//! and zero-copy read/write helpers for `uv` and Linux `epoll` backends.

#![cfg(any(unix, windows))]

mod conn;
mod slab;
mod sock;
mod uv_ffi;

#[cfg(any(test, target_os = "linux"))]
pub(crate) use conn::write_bytes_or_queue;
#[cfg(target_os = "linux")]
pub(crate) use conn::WriteStepOutcome;
pub(crate) use conn::{
    clone_live_tls, flush_write_buf_core, read_into_conn, tls_add_sni, tls_reload, tls_remove_sni,
    write_buf_limit, ConnCore, DispatchFlushResult, FlushAction, HalfClose, ReadOutcome,
};
pub(crate) use slab::{
    alloc_read_scratch, ensure_read_scratch, stash_body_buf, take_body_buf, ConnSlab, HasConnCore,
    LoopClock,
};
pub use slab::{conn_slot, SLOT_BITS, SLOT_MASK};
#[cfg(test)]
use slab::{BODY_BUFS_MAX_BYTES, BODY_BUF_MAX, MAX_GEN};
pub use sock::dup_listener_sock;
#[cfg(target_os = "linux")]
pub(crate) use sock::peer_ip_from_storage;
#[cfg(target_os = "linux")]
pub(crate) use sock::socket_incoming_cpu;
pub(crate) use sock::{
    accept_next_client, as_raw_sock, close_sock, into_raw_sock, is_sock_nonblocking, is_valid_sock,
    last_recv_error, open_spare_fd, recv_nonblock, send_nonblock, set_tcp_nodelay, shutdown_write,
    tcp_into_owned_sock, to_uv_os_sock, OwnedSock, RawSock, RecvErrKind, SendOutcome, UvOsSock,
    INVALID_SOCK,
};
use uv_ffi::close_shared_handles;
#[cfg(target_os = "linux")]
pub(crate) use uv_ffi::free_boxed_poll_handle;
pub(crate) use uv_ffi::{
    alloc_handle, close_poll_handle, free_handle, free_raw_poll_handle, handle_ctx,
    init_timer_handle, poll_handle_ctx, uv_api, UvApi,
};

use std::ffi::{c_int, c_void};
use std::mem::MaybeUninit;
use std::sync::Arc;
use std::time::{Duration, Instant};

use nifra_tls::TlsStore;

use crate::uv::{UvCallbacks, WriteResult};
use crate::{ConnAction, SocketConfig};

pub(crate) const UV_CHECK: c_int = 2;
pub(crate) const UV_POLL: c_int = 8;
pub(crate) const UV_TIMER: c_int = 13;

pub(crate) const UV_READABLE: c_int = 1;
pub(crate) const UV_WRITABLE: c_int = 2;

pub(crate) const READ_SCRATCH_SIZE: usize = 64 * 1024;
pub(crate) const SHRINK_THRESHOLD: usize = 64 * 1024;
pub(crate) const MAX_WRITE_BUF_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const MAX_READ_PER_EVENT: usize = 256 * 1024;
pub(crate) const DATE_TICK_INTERVAL_MS: u64 = 250;
pub(crate) const IDLE_SWEEP_INTERVAL_MS: u64 = 1_000;
pub(crate) const HALF_CLOSE_GRACE: Duration = Duration::from_millis(250);
pub(crate) const HANDLE_ALIGN: usize = 16;
const SENT_PREFIX_COMPACT_BYTES: usize = 64 * 1024;
/// Unsent output past this stops the connection being read, so a peer that does not read cannot
/// make the server answer (and hold) more.
const WRITE_PAUSE_BYTES: usize = 1024 * 1024;
/// An unmasked, empty RFC 6455 Ping.
pub(crate) const WS_PING_FRAME: [u8; 2] = [0x89, 0x00];

pub(crate) type UvPollCb = unsafe extern "C" fn(handle: *mut c_void, status: c_int, events: c_int);
pub(crate) type UvCheckCb = unsafe extern "C" fn(handle: *mut c_void);
pub(crate) type UvTimerCb = unsafe extern "C" fn(handle: *mut c_void);
pub(crate) type UvCloseCb = unsafe extern "C" fn(handle: *mut c_void);

#[cfg(target_os = "linux")]
macro_rules! impl_reactor_server_common {
    ($server:ty) => {
        impl $server {
            pub fn reload_tls(
                &self,
                input: &nifra_tls::TlsInput,
            ) -> Result<(), nifra_tls::TlsError> {
                let store = {
                    let st = self.state.borrow();
                    $crate::sys::clone_live_tls(st.core.closed, &st.core.tls)
                };
                $crate::sys::tls_reload(store, input)
            }

            pub fn add_server_name(
                &self,
                entry: nifra_tls::SniCertInput,
            ) -> Result<(), nifra_tls::TlsError> {
                let store = {
                    let st = self.state.borrow();
                    $crate::sys::clone_live_tls(st.core.closed, &st.core.tls)
                };
                $crate::sys::tls_add_sni(store, entry)
            }

            pub fn remove_server_name(
                &self,
                server_name: &str,
            ) -> Result<bool, nifra_tls::TlsError> {
                let store = {
                    let st = self.state.borrow();
                    $crate::sys::clone_live_tls(st.core.closed, &st.core.tls)
                };
                $crate::sys::tls_remove_sni(store, server_name)
            }

            pub fn remote_addr(&self, conn_id: u32) -> Option<String> {
                self.state.borrow().conns.remote_addr(conn_id)
            }

            pub fn has_read_ended(&self, conn_id: u32) -> bool {
                self.state.borrow().conns.has_read_ended(conn_id)
            }

            pub fn alpn_protocol(&self, conn_id: u32) -> Option<Vec<u8>> {
                self.state.borrow().conns.alpn_protocol(conn_id)
            }

            pub fn peer_certs_der(&self, conn_id: u32) -> Option<Vec<Vec<u8>>> {
                self.state.borrow().conns.peer_certs_der(conn_id)
            }

            pub fn cork_begin(&self, conn_id: u32) -> bool {
                self.state.borrow_mut().conns.cork_begin(conn_id)
            }

            pub fn close_within(&self, conn_id: u32, wait: std::time::Duration) {
                let mut st = self.state.borrow_mut();
                let at = st.core.clock.now() + wait;
                st.conns.close_within(conn_id, at);
            }

            pub fn any_queued(&self) -> bool {
                let st = self.state.borrow();
                st.conns.any_queued(&st.core.deferred)
            }

            pub fn queued_bytes(&self, conn_id: u32) -> usize {
                self.queued_bytes_for(conn_id, true)
            }

            pub(crate) fn queued_bytes_for(&self, conn_id: u32, include_corked: bool) -> usize {
                let st = self.state.borrow();
                st.conns.queued_bytes_for(
                    conn_id,
                    st.core.dispatching,
                    &st.core.deferred,
                    include_corked,
                )
            }

            pub fn request_half_close(&self, conn_id: u32) {
                let mut st = self.state.borrow_mut();
                let st_ref = &mut *st;
                st_ref.core.request_half_close(&mut st_ref.conns, conn_id);
            }

            pub fn tick_now(&self) -> std::time::Instant {
                let mut st = self.state.borrow_mut();
                let in_poll = st.in_poll_loop;
                st.core.tick_now(in_poll)
            }

            pub fn write_to_conn(
                &self,
                conn_id: u32,
                bytes: &[u8],
                close_after: bool,
                close_if_read_ended: bool,
            ) -> $crate::uv::WriteResult {
                self.write_to_conn_at(conn_id, bytes, close_after, close_if_read_ended, None)
            }

            pub fn write_to_conn_at(
                &self,
                conn_id: u32,
                bytes: &[u8],
                close_after: bool,
                close_if_read_ended: bool,
                now: Option<std::time::Instant>,
            ) -> $crate::uv::WriteResult {
                let mut st = self.state.borrow_mut();
                let st_ref = &mut *st;
                let (result, read_ended) = match st_ref.core.write_to_conn_step(
                    &mut st_ref.conns,
                    conn_id,
                    bytes,
                    close_after,
                    close_if_read_ended,
                    now,
                    st_ref.in_poll_loop,
                ) {
                    $crate::sys::WriteStepOutcome::Deferred(res) => {
                        if res == $crate::uv::WriteResult::Closed {
                            st_ref.close_deferred_conn(conn_id);
                        }
                        return res;
                    }
                    $crate::sys::WriteStepOutcome::Closed => {
                        return $crate::uv::WriteResult::Closed;
                    }
                    $crate::sys::WriteStepOutcome::Direct { result, read_ended } => {
                        (result, read_ended)
                    }
                    $crate::sys::WriteStepOutcome::Finish {
                        fa,
                        overflow,
                        read_ended,
                    } => (
                        st_ref.finish_write_action(conn_id, fa, overflow),
                        read_ended,
                    ),
                };
                if result != $crate::uv::WriteResult::Closed && read_ended {
                    st_ref.core.turn_dirty = true;
                    if !st_ref.in_poll_loop {
                        st_ref.arm_check();
                    }
                }
                result
            }
        }
    };
}

#[cfg(target_os = "linux")]
pub(crate) use impl_reactor_server_common;

#[derive(Default)]
pub(crate) struct DeferredBuf {
    pub bytes: Vec<u8>,
    pub close: bool,
    pub backpressured: bool,
}

impl DeferredBuf {
    #[inline]
    pub fn queue_for_write(
        &mut self,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
        read_ended: bool,
        max_write: usize,
    ) -> WriteResult {
        let effective_close = close_after || (close_if_read_ended && read_ended);
        let next_len = self.bytes.len().saturating_add(bytes.len());
        if next_len > max_write.max(MAX_WRITE_BUF_BYTES) {
            return WriteResult::Closed;
        }
        self.bytes.extend_from_slice(bytes);
        self.close |= effective_close;
        if next_len > (max_write / 2).max(1) {
            self.backpressured = true;
            return WriteResult::Backpressured;
        }
        WriteResult::Written
    }

    #[inline]
    pub fn clear(&mut self) {
        self.bytes.clear();
        self.close = false;
        self.backpressured = false;
    }

    #[inline]
    pub fn drain_into_dispatch(
        &mut self,
        action: ConnAction,
        cleartext_write: &mut Vec<u8>,
        at: Option<usize>,
    ) -> (ConnAction, bool) {
        match at {
            Some(at) if at < cleartext_write.len() => {
                cleartext_write.splice(at..at, self.bytes.drain(..));
            }
            _ => cleartext_write.append(&mut self.bytes),
        }
        let close = std::mem::take(&mut self.close);
        let bp = std::mem::take(&mut self.backpressured);
        let action = match action {
            ConnAction::Continue { consumed } if close => ConnAction::CloseAfterWrite { consumed },
            other => other,
        };
        (action, bp)
    }
}

pub(crate) struct PreparedDispatch {
    pub callbacks: Option<Box<dyn UvCallbacks>>,
    pub read_buf: Vec<u8>,
    pub cleartext_write: Vec<u8>,
    pub negotiated_h2: bool,
}

impl PreparedDispatch {
    #[inline]
    pub unsafe fn invoke(
        &mut self,
        conn_id: u32,
        direct_len: usize,
        scratch: &[MaybeUninit<u8>],
    ) -> ConnAction {
        if let Some(ref mut handler) = self.callbacks {
            let input_slice = if direct_len > 0 {
                std::slice::from_raw_parts(scratch.as_ptr().cast::<u8>(), direct_len)
            } else {
                &self.read_buf
            };
            if self.negotiated_h2 {
                handler.on_h2_negotiated(conn_id);
            }
            handler.on_data(conn_id, input_slice, &mut self.cleartext_write)
        } else {
            ConnAction::CloseNow
        }
    }
}

/// Shared backend-agnostic reactor state embedded inline inside `EpollState`, `UringState`, and `UvPollState`.
pub(crate) struct ReactorCore {
    pub uv: &'static UvApi,
    pub uv_loop: *mut c_void,
    pub is_tcp: bool,
    pub cfg: SocketConfig,
    pub tls: Option<Arc<TlsStore>>,
    pub clock: LoopClock,
    pub unix_guard: Option<crate::UnixSocketGuard>,
    pub check_handle: *mut c_void,
    pub timer_handle: *mut c_void,
    pub pending_writable: Vec<u32>,
    pub turn_dirty: bool,
    pub closed: bool,
    pub read_scratch: Vec<MaybeUninit<u8>>,
    pub scratch_write: Vec<u8>,
    pub spare_fd: RawSock,
    pub dispatching: Option<u32>,
    pub deferred: DeferredBuf,
    pub callbacks: Option<Box<dyn UvCallbacks>>,
}

impl ReactorCore {
    /// # Safety
    /// `uv_loop` must point to the live `uv_loop_t` of the calling thread and outlive this reactor.
    pub unsafe fn new(
        uv: &'static UvApi,
        uv_loop: *mut c_void,
        is_tcp: bool,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        unix_guard: Option<crate::UnixSocketGuard>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> Self {
        let initial_uv_ms = (uv.now)(uv_loop);
        Self {
            uv,
            uv_loop,
            is_tcp,
            cfg,
            tls,
            clock: LoopClock::new(initial_uv_ms),
            unix_guard,
            check_handle: std::ptr::null_mut(),
            timer_handle: std::ptr::null_mut(),
            pending_writable: Vec::new(),
            turn_dirty: false,
            closed: false,
            read_scratch: alloc_read_scratch(),
            scratch_write: Vec::with_capacity(16 * 1024),
            spare_fd: open_spare_fd(),
            dispatching: None,
            deferred: DeferredBuf::default(),
            callbacks: Some(callbacks),
        }
    }

    #[inline]
    pub fn tick_now(&mut self, in_poll_loop: bool) -> Instant {
        if in_poll_loop {
            self.clock.now()
        } else {
            // SAFETY: `ReactorCore` is only constructed with a live `uv_loop_t` pointer on the loop thread.
            let uv_ms = unsafe { (self.uv.now)(self.uv_loop) };
            self.clock.tick(uv_ms)
        }
    }

    #[inline]
    pub fn on_timer_tick(&mut self) -> Option<Instant> {
        if self.closed {
            return None;
        }
        // SAFETY: `ReactorCore` is only constructed with a live `uv_loop_t` pointer on the loop thread.
        let uv_ms = unsafe { (self.uv.now)(self.uv_loop) };
        if !self.clock.on_timer_tick(uv_ms) {
            return None;
        }
        Some(self.clock.now())
    }

    #[inline]
    pub fn try_queue_deferred_write<T: HasConnCore>(
        &mut self,
        conns: &ConnSlab<T>,
        conn_id: u32,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
        max_write: usize,
    ) -> Option<WriteResult> {
        if self.dispatching != Some(conn_id) {
            return None;
        }
        let read_ended = conns.get(conn_id)?.core().has_read_ended();
        Some(self.deferred.queue_for_write(
            bytes,
            close_after,
            close_if_read_ended,
            read_ended,
            max_write,
        ))
    }

    pub fn request_half_close<T: HasConnCore>(&self, conns: &mut ConnSlab<T>, conn_id: u32) {
        if let Some(conn) = conns.get_mut(conn_id) {
            conn.core_mut().half_close = HalfClose::Requested;
        }
    }

    #[cfg(target_os = "linux")]
    #[inline]
    #[allow(clippy::too_many_arguments)] // Shared reactor write step across epoll and io_uring backends
    pub fn write_to_conn_step<T: HasConnCore>(
        &mut self,
        conns: &mut ConnSlab<T>,
        conn_id: u32,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
        now: Option<Instant>,
        in_poll_loop: bool,
    ) -> WriteStepOutcome {
        let now = now.unwrap_or_else(|| self.tick_now(in_poll_loop));
        let max_write = write_buf_limit(self.cfg);
        if self.dispatching == Some(conn_id) {
            if let Some(res) = self.try_queue_deferred_write(
                conns,
                conn_id,
                bytes,
                close_after,
                close_if_read_ended,
                max_write,
            ) {
                return WriteStepOutcome::Deferred(res);
            }
        }
        let Some(conn) = conns.get_mut(conn_id) else {
            return WriteStepOutcome::Closed;
        };
        let core = conn.core_mut();
        let read_ended = core.read_ended;
        let (fa, overflow) =
            core.write_direct_or_queue(bytes, now, max_write, close_after, close_if_read_ended);
        if fa == FlushAction::None && !overflow {
            WriteStepOutcome::Direct {
                result: core.write_result(),
                read_ended,
            }
        } else {
            WriteStepOutcome::Finish {
                fa,
                overflow,
                read_ended,
            }
        }
    }

    #[inline]
    pub fn take_read_scratch(&mut self) -> Vec<MaybeUninit<u8>> {
        let mut scratch = std::mem::take(&mut self.read_scratch);
        ensure_read_scratch(&mut scratch);
        scratch
    }

    #[inline]
    pub fn return_read_scratch(&mut self, scratch: Vec<MaybeUninit<u8>>) {
        if self.read_scratch.is_empty() {
            self.read_scratch = scratch;
        }
    }

    #[inline]
    pub fn prepare_dispatch(
        &mut self,
        core: &mut ConnCore,
        direct_len: usize,
        conn_id: u32,
    ) -> PreparedDispatch {
        core.dispatching = true;
        let negotiated_h2 = core.negotiated_h2();
        let read_buf = if direct_len > 0 {
            Vec::new()
        } else {
            std::mem::take(&mut core.read_buf)
        };
        let mut cleartext_write = std::mem::take(&mut self.scratch_write);
        cleartext_write.clear();
        let cb = self.callbacks.take();
        self.dispatching = Some(conn_id);
        PreparedDispatch {
            callbacks: cb,
            read_buf,
            cleartext_write,
            negotiated_h2,
        }
    }

    #[inline]
    pub fn complete_dispatch(
        &mut self,
        d: &mut PreparedDispatch,
        action: ConnAction,
    ) -> Option<(ConnAction, bool)> {
        self.dispatching = None;
        if self.closed {
            self.deferred.clear();
            return None;
        }
        let queued_at = if self.deferred.bytes.is_empty() {
            None
        } else {
            d.callbacks
                .as_deref_mut()
                .and_then(UvCallbacks::take_queued_write_at)
        };
        let out = self
            .deferred
            .drain_into_dispatch(action, &mut d.cleartext_write, queued_at);
        let needs_turn = d
            .callbacks
            .as_deref()
            .is_none_or(UvCallbacks::has_turn_work);
        self.callbacks = d.callbacks.take();
        if needs_turn {
            self.turn_dirty = true;
        }
        Some(out)
    }

    #[inline]
    pub fn recycle_dispatch_buffers(
        &mut self,
        mut cleartext_write: Vec<u8>,
        scratch: Vec<MaybeUninit<u8>>,
    ) {
        cleartext_write.clear();
        if cleartext_write.capacity() > SHRINK_THRESHOLD {
            cleartext_write.shrink_to(READ_SCRATCH_SIZE);
        }
        self.scratch_write = cleartext_write;
        self.read_scratch = scratch;
    }

    #[inline]
    pub(crate) fn prepare_read_dispatch<C: HasConnCore>(
        &mut self,
        conns: &mut ConnSlab<C>,
        read: &ReadOutcome,
        conn_id: u32,
    ) -> Option<PreparedDispatch> {
        if !read.has_data() {
            return None;
        }
        conns
            .get_mut(conn_id)
            .map(|c| self.prepare_dispatch(c.core_mut(), read.direct_len, conn_id))
    }

    /// Complete a dispatch, apply its output to `conn` (when still live), and recycle the
    /// scratch/write buffers. Returns `None` if the server closed during the callback.
    #[inline]
    pub(crate) unsafe fn finish_conn_dispatch(
        &mut self,
        mut d: PreparedDispatch,
        action: ConnAction,
        run: DispatchRun,
        conn: Option<&mut ConnCore>,
        on_flush: impl FnMut(&mut ConnCore, FlushAction),
    ) -> Option<Option<DispatchFlushResult>> {
        let (action, deferred_bp) = self.complete_dispatch(&mut d, action)?;
        let max_write = write_buf_limit(self.cfg);
        let res = conn.map(|c| {
            c.apply_dispatch_output(
                action,
                run.direct_len,
                &run.scratch,
                d.read_buf,
                &d.cleartext_write,
                max_write,
                run.now,
                run.poll_writable,
                deferred_bp,
                on_flush,
            )
        });
        self.recycle_dispatch_buffers(d.cleartext_write, run.scratch);
        Some(res)
    }
}

pub(crate) struct DispatchRun {
    pub direct_len: usize,
    pub scratch: Vec<MaybeUninit<u8>>,
    pub now: Instant,
    pub poll_writable: bool,
}

impl PreparedDispatch {
    #[inline]
    pub(crate) unsafe fn invoke_run(
        &mut self,
        conn_id: u32,
        direct_len: usize,
        scratch: Vec<MaybeUninit<u8>>,
        now: Instant,
        poll_writable: bool,
    ) -> (ConnAction, DispatchRun) {
        let action = self.invoke(conn_id, direct_len, &scratch);
        (
            action,
            DispatchRun {
                direct_len,
                scratch,
                now,
                poll_writable,
            },
        )
    }
}

impl ReactorCore {
    #[inline]
    pub fn cleanup_unix_guard(&mut self) {
        if let Some(mut guard) = self.unix_guard.take() {
            guard.cleanup_now();
        }
    }

    #[inline]
    pub fn begin_close(&mut self) -> bool {
        if self.closed {
            return false;
        }
        self.closed = true;
        self.clock.release_date_lease();
        true
    }

    /// # Safety
    /// `check_handle`, `timer_handle`, and `spare_fd` must be owned by this reactor on the loop thread.
    #[inline]
    pub unsafe fn close_handles<CheckT, TimerT>(&mut self, stop_check: bool) {
        close_shared_handles::<CheckT, TimerT>(
            self.uv,
            &mut self.check_handle,
            stop_check,
            &mut self.timer_handle,
            &mut self.callbacks,
            &mut self.spare_fd,
        );
    }
}

#[inline]
pub(crate) fn restore_callbacks<S>(
    state: &std::cell::RefCell<S>,
    cb: Option<Box<dyn UvCallbacks>>,
    f: impl FnOnce(&mut dyn UvCallbacks),
    is_closed: impl FnOnce(&S) -> bool,
    put: impl FnOnce(&mut S, Box<dyn UvCallbacks>),
) {
    if let Some(mut handler) = cb {
        f(&mut *handler);
        let mut st = state.borrow_mut();
        if !is_closed(&st) {
            put(&mut st, handler);
        }
    }
}

#[inline]
pub(crate) fn notify_writable<S>(
    state: &std::cell::RefCell<S>,
    conn_id: u32,
    core_ref: impl FnOnce(&S) -> &ReactorCore,
    core_mut: impl Fn(&mut S) -> &mut ReactorCore,
) {
    let cb = core_mut(&mut state.borrow_mut()).callbacks.take();
    restore_callbacks(
        state,
        cb,
        |h| h.on_writable(conn_id),
        |s| core_ref(s).closed,
        |s, h| core_mut(s).callbacks = Some(h),
    );
}

#[cfg(all(test, unix))]
mod write_tests {
    use super::*;

    #[test]
    fn live_connections_survive_swap_remove_and_slot_reuse() {
        let mut slab = ConnSlab::with_capacity(3);
        let first = slab.alloc_with(|_| "first").unwrap();
        let second = slab.alloc_with(|_| "second").unwrap();
        let third = slab.alloc_with(|_| "third").unwrap();
        assert_eq!(slab.remove(first), Some("first"));
        assert_eq!(slab.remove(third), Some("third"));
        let reused = slab.alloc_with(|_| "reused").unwrap();
        assert_eq!(
            slab.iter().collect::<Vec<_>>(),
            [(second, &"second"), (reused, &"reused")]
        );
        assert_eq!(slab.get(third), None);
        assert_eq!(slab.drain(), ["second", "reused"]);
        assert_eq!(slab.iter().count(), 0);
        assert_eq!(slab.get(reused), None);
    }

    use std::io::Read;
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixStream;

    #[test]
    fn cork_overflow_preserves_the_drain_action_after_a_direct_write() {
        let (sender, mut receiver) = UnixStream::pair().unwrap();
        let mut core = ConnCore::new(sender.as_raw_fd(), None, None, Instant::now());
        core.cork_depth = 1;
        core.writable_armed = true;
        core.write_buf.extend_from_slice(b"queued");

        let action = write_bytes_or_queue(&mut core, b"direct write", 8);
        assert_eq!(action, FlushAction::DisarmWritable);
        assert_eq!(core.queued_bytes(), 0);
        let mut output = [0; 18];
        receiver.read_exact(&mut output).unwrap();
        assert_eq!(&output, b"queueddirect write");
    }
}

/// What one idle sweep decided.
#[derive(Default)]
pub(crate) struct Sweep {
    pub close: Vec<u32>,
    /// Quiet WebSockets to probe before judging them.
    pub ping: Vec<u32>,
    pub replies: Vec<(u32, Vec<u8>)>,
}

fn collect_timeouts<'a>(
    conns: impl Iterator<Item = (u32, &'a ConnCore)>,
    now: Instant,
    cfg: SocketConfig,
    mut callbacks: Option<&mut (dyn UvCallbacks + 'static)>,
) -> Sweep {
    let limit = |ms: u64| (ms > 0).then(|| Duration::from_millis(ms));
    let idle_limit = limit(cfg.idle_timeout_ms);
    let response_limit = limit(cfg.response_timeout_ms.unwrap_or(cfg.idle_timeout_ms));
    let ws_lifetime_limit = limit(cfg.ws_max_lifetime_ms);
    let request_limit = limit(cfg.request_timeout_ms);
    // A request head (and a TLS handshake before it) gets the shorter of the two budgets.
    let head_limit = limit(cfg.headers_timeout_ms)
        .into_iter()
        .chain(request_limit)
        .min();
    let past = |since: Instant, limit: Option<Duration>| {
        limit.is_some_and(|l| now.saturating_duration_since(since) >= l)
    };

    let mut idle = Vec::new();
    let mut overdue = Vec::new();
    let mut abandoned = Vec::new();
    let mut replies = Vec::new();
    let mut reply = Vec::new();

    for (id, c) in conns {
        if past(c.accepted_at, ws_lifetime_limit)
            && callbacks.as_deref().is_some_and(|cb| cb.is_websocket(id))
        {
            overdue.push(id);
        }
        if c.queued_bytes() == 0 && past(c.last_activity, idle_limit) {
            idle.push(id);
        }
        if c.partial_since.is_some_and(|at| past(at, request_limit))
            || callbacks
                .as_deref_mut()
                .is_some_and(|cb| cb.expire_requests(id, now, &mut reply))
        {
            overdue.push(id);
            reply.clear();
        } else if !reply.is_empty() {
            replies.push((id, std::mem::take(&mut reply)));
        } else if c.queued_bytes() == 0 && callbacks.as_deref().is_some_and(|cb| cb.finished(id)) {
            overdue.push(id);
        }
        if c.tls.as_ref().is_some_and(|tls| tls.is_handshaking()) && past(c.accepted_at, head_limit)
        {
            overdue.push(id);
        }
        let head_pending = c.partial_since.is_some_and(|at| past(at, head_limit))
            && callbacks.as_deref().is_some_and(|cb| cb.reads_http1(id))
            && !c.read_buf.windows(4).any(|w| w == b"\r\n\r\n");
        if head_pending
            || callbacks
                .as_deref()
                .and_then(|cb| cb.oldest_incomplete_head(id))
                .is_some_and(|at| past(at, head_limit))
        {
            overdue.push(id);
        }
        // A peer that takes none of what it asked for is gone, whatever is still owed to it.
        let stalled = [
            c.stalled_since,
            callbacks
                .as_deref()
                .and_then(|cb| cb.output_stalled_since(id)),
        ];
        if stalled
            .into_iter()
            .flatten()
            .any(|at| past(at, response_limit))
        {
            overdue.push(id);
        }
        if c.close_deadline.is_some_and(|d| now >= d) {
            overdue.push(id);
        }
        if past_grace(c.eof_at, now) {
            abandoned.push(id);
        }
    }

    let close = match callbacks.as_deref() {
        Some(cb) if !idle.is_empty() => cb.without_pending(idle),
        _ => idle,
    };
    let mut sweep = Sweep {
        close,
        ping: Vec::new(),
        replies,
    };
    if let Some(cb) = callbacks {
        sweep.close.retain(|&id| {
            let probe = cb.probe_idle(id);
            if probe {
                sweep.ping.push(id);
            }
            !probe
        });
        for id in abandoned {
            if cb.unanswered_only(id) {
                overdue.push(id);
            }
        }
    }
    sweep.close.extend(overdue);
    sweep.close.sort_unstable();
    sweep.close.dedup();
    sweep
        .ping
        .retain(|id| sweep.close.binary_search(id).is_err());
    sweep
        .replies
        .retain(|(id, _)| sweep.close.binary_search(id).is_err());
    sweep
}

fn past_grace(eof_at: Option<Instant>, now: Instant) -> bool {
    eof_at.is_some_and(|at| now.duration_since(at) >= HALF_CLOSE_GRACE)
}

#[cfg(test)]
mod body_buf_tests {
    use super::*;

    #[test]
    fn parked_buffers_are_reused_and_bounded() {
        assert!(take_body_buf().is_none());
        let mut big = Vec::with_capacity(256 * 1024);
        big.extend_from_slice(b"stale");
        assert!(stash_body_buf(big).is_ok());
        let again = take_body_buf().expect("the parked buffer comes back");
        assert!(again.is_empty() && again.capacity() >= 256 * 1024);
        assert!(take_body_buf().is_none());

        let huge = Vec::with_capacity(BODY_BUF_MAX + 1);
        assert!(stash_body_buf(huge).is_err());

        let mut parked = 0;
        while stash_body_buf(Vec::with_capacity(BODY_BUF_MAX)).is_ok() {
            parked += 1;
        }
        assert_eq!(parked, BODY_BUFS_MAX_BYTES / BODY_BUF_MAX);
        while take_body_buf().is_some() {}
    }

    #[test]
    fn conn_slab_wraps_generation_and_recycles_slot_past_max_gen() {
        let mut slab: ConnSlab<u32> = ConnSlab::with_capacity(1);
        let mut prev_id = 0u32;
        let mut first_slot = 0u32;
        for cycle in 1..=u32::from(MAX_GEN) + 1 {
            let id = slab
                .alloc_with(|_| cycle)
                .expect("slot must remain recyclable");
            if cycle == 1 {
                first_slot = conn_slot(id) as u32;
            }
            let expected_gen = ((cycle - 1) % u32::from(MAX_GEN)) + 1;
            assert_eq!(id >> SLOT_BITS, expected_gen, "cycle {cycle}");
            if cycle == u32::from(MAX_GEN) + 1 {
                assert_ne!(
                    conn_slot(id) as u32,
                    first_slot,
                    "spent-generation slot must be retired until ID space is exhausted"
                );
            }
            if prev_id != 0 {
                assert!(slab.get(prev_id).is_none());
            }
            assert_eq!(slab.remove(id), Some(cycle));
            prev_id = id;
        }
    }
}
