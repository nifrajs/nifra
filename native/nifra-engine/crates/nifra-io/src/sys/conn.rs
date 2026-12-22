//! Connection core state, TLS live-config helpers, and non-blocking read/write flush logic.

use std::mem::MaybeUninit;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use nifra_tls::{feed_ciphertext, ServerConnection, SniCertInput, TlsError, TlsInput, TlsStore};

use super::{
    last_recv_error, recv_nonblock, send_nonblock, shutdown_write, stash_body_buf, take_body_buf,
    RawSock, RecvErrKind, SendOutcome, MAX_READ_PER_EVENT, MAX_WRITE_BUF_BYTES, READ_SCRATCH_SIZE,
    SENT_PREFIX_COMPACT_BYTES, SHRINK_THRESHOLD, WRITE_PAUSE_BYTES, WS_PING_FRAME,
};
use crate::uv::WriteResult;
use crate::{ConnAction, SocketConfig};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HalfClose {
    None,
    Requested,
    /// The TLS `close_notify` is queued; the FIN follows it.
    Notified,
}

pub(crate) struct ConnCore {
    pub fd: RawSock,
    #[cfg(target_os = "linux")]
    pub incoming_cpu: i32,
    #[cfg(target_os = "linux")]
    pub recv_count: u32,
    pub peer_ip: Option<IpAddr>,
    pub tls: Option<ServerConnection>,
    pub read_buf: Vec<u8>,
    pub write_buf: Vec<u8>,
    pub write_pos: usize,
    pub writable_armed: bool,
    pub read_ended: bool,
    pub eof_at: Option<Instant>,
    pub dispatching: bool,
    pub close_after_write: bool,
    /// The close waits for the peer's EOF, for at most `LINGER`.
    pub linger: bool,
    /// A tunnel's sending side ending once the queued output has drained; reading goes on.
    pub half_close: HalfClose,
    pub last_activity: Instant,
    pub partial_since: Option<Instant>,
    /// When the connection is closed whether or not the peer has answered (a Close handshake's wait).
    pub close_deadline: Option<Instant>,
    pub accepted_at: Instant,
    /// Output is backed up far enough that the socket is not being read.
    pub read_paused: bool,
    /// Application-level read pause (e.g. streaming request body backpressure).
    pub app_read_paused: bool,
    /// Active `ws.cork()` nesting depth deferring socket flushes until the outer callback returns.
    pub cork_depth: u32,
    /// When unsent output last stopped making progress.
    pub stalled_since: Option<Instant>,
}

impl ConnCore {
    #[inline]
    pub fn new(
        fd: RawSock,
        peer_ip: Option<IpAddr>,
        tls: Option<ServerConnection>,
        now: Instant,
    ) -> Self {
        Self {
            fd,
            #[cfg(target_os = "linux")]
            incoming_cpu: -1,
            #[cfg(target_os = "linux")]
            recv_count: 0,
            peer_ip,
            tls,
            read_buf: Vec::new(),
            write_buf: Vec::new(),
            write_pos: 0,
            writable_armed: false,
            read_ended: false,
            eof_at: None,
            dispatching: false,
            close_after_write: false,
            linger: false,
            half_close: HalfClose::None,
            last_activity: now,
            partial_since: None,
            close_deadline: None,
            accepted_at: now,
            read_paused: false,
            app_read_paused: false,
            cork_depth: 0,
            stalled_since: None,
        }
    }

    #[inline]
    pub fn is_read_paused(&self) -> bool {
        self.read_paused || self.app_read_paused
    }

    #[inline]
    pub fn queued_bytes(&self) -> usize {
        self.write_buf.len().saturating_sub(self.write_pos)
    }

    pub fn queued_output(&self, deferred: usize, deferred_bp: bool, include_corked: bool) -> usize {
        if include_corked || self.cork_depth == 0 {
            return self.queued_bytes() + deferred;
        }
        let socket_backlog = if self.writable_armed {
            self.queued_bytes()
        } else {
            0
        };
        socket_backlog + if deferred_bp { deferred } else { 0 }
    }

    pub fn negotiated_h2(&self) -> bool {
        self.tls
            .as_ref()
            .is_some_and(|t| t.alpn_protocol() == Some(b"h2".as_slice()))
    }

    pub fn alpn_protocol(&self) -> Option<Vec<u8>> {
        self.tls
            .as_ref()
            .and_then(|t| t.alpn_protocol().map(|p| p.to_vec()))
    }

    pub fn peer_certs_der(&self) -> Option<Vec<Vec<u8>>> {
        self.tls
            .as_ref()?
            .peer_certificates()
            .filter(|certs| !certs.is_empty())
            .map(|certs| certs.iter().map(|c| c.as_ref().to_vec()).collect())
    }

    #[inline]
    pub fn remote_addr(&self) -> String {
        self.peer_ip.map_or_else(String::new, |ip| ip.to_string())
    }

    #[inline]
    pub fn has_read_ended(&self) -> bool {
        self.read_ended && !self.dispatching
    }

    #[inline]
    pub fn write_result(&self) -> WriteResult {
        if self.writable_armed {
            WriteResult::Backpressured
        } else {
            WriteResult::Written
        }
    }

    #[inline]
    pub fn write_direct_or_queue(
        &mut self,
        bytes: &[u8],
        now: Instant,
        max_write: usize,
        close_after: bool,
        close_if_read_ended: bool,
    ) -> (FlushAction, bool) {
        self.last_activity = now;
        let effective_close =
            close_after || (close_if_read_ended && self.read_ended && !self.dispatching);
        if self.queued_bytes() >= max_write && (self.cork_depth == 0 || self.writable_armed) {
            return (FlushAction::Close, true);
        }
        if effective_close {
            self.close_after_write = true;
        }
        let fa = write_bytes_or_queue(self, bytes, max_write);
        (fa, self.queued_bytes() > max_write)
    }

    #[inline]
    pub fn end_cork(&mut self) -> Option<FlushAction> {
        self.cork_depth = self.cork_depth.saturating_sub(1);
        if self.cork_depth > 0 || (self.queued_bytes() == 0 && !self.close_after_write) {
            return None;
        }
        Some(flush_write_buf_core(self))
    }

    #[inline]
    pub fn send_ws_ping(&mut self, now: Instant, max_write: usize) -> FlushAction {
        self.last_activity = now;
        write_bytes_or_queue(self, &WS_PING_FRAME, max_write)
    }

    #[inline]
    #[allow(clippy::too_many_arguments)] // Hot-path helper receives disjoint reactor fields directly to avoid borrow conflicts and extra wrapper structs
    pub unsafe fn apply_dispatch_output(
        &mut self,
        action: ConnAction,
        direct_len: usize,
        scratch: &[MaybeUninit<u8>],
        read_buf: Vec<u8>,
        cleartext_write: &[u8],
        max_write: usize,
        now: Instant,
        poll_writable: bool,
        deferred_bp: bool,
        mut on_flush: impl FnMut(&mut ConnCore, FlushAction),
    ) -> DispatchFlushResult {
        let direct_slice = (direct_len > 0)
            .then(|| std::slice::from_raw_parts(scratch.as_ptr().cast::<u8>(), direct_len));
        let mut remove = apply_conn_action(self, action, direct_slice, read_buf, now);
        let mut fire_writable = false;
        if !remove && !cleartext_write.is_empty() {
            let fa = write_bytes_or_queue(self, cleartext_write, max_write);
            if fa == FlushAction::Close || self.queued_bytes() > max_write {
                remove = true;
            } else if fa != FlushAction::None {
                if fa == FlushAction::DisarmWritable {
                    fire_writable = true;
                }
                on_flush(self, fa);
            }
        }
        if !remove
            && (self.close_after_write
                || self.half_close != HalfClose::None
                || self.write_pos < self.write_buf.len()
                || poll_writable)
        {
            let fa = flush_write_buf_core(self);
            if fa == FlushAction::Close {
                remove = true;
            } else {
                if fa == FlushAction::DisarmWritable {
                    fire_writable = true;
                }
                if fa != FlushAction::None {
                    on_flush(self, fa);
                }
            }
        }
        if !remove && deferred_bp && !self.writable_armed {
            fire_writable = true;
        }
        DispatchFlushResult {
            remove,
            fire_writable,
        }
    }
}

pub(crate) struct DispatchFlushResult {
    pub remove: bool,
    pub fire_writable: bool,
}

#[cfg(target_os = "linux")]
pub(crate) enum WriteStepOutcome {
    Deferred(WriteResult),
    Closed,
    Direct {
        result: WriteResult,
        read_ended: bool,
    },
    Finish {
        fa: FlushAction,
        overflow: bool,
        read_ended: bool,
    },
}

#[inline]
pub(crate) fn clone_live_tls(
    closed: bool,
    tls: &Option<Arc<TlsStore>>,
) -> Result<Option<Arc<TlsStore>>, TlsError> {
    if closed {
        return Err(TlsError::MissingMaterial);
    }
    Ok(tls.clone())
}

#[inline]
pub(crate) fn tls_reload(
    store: Result<Option<Arc<TlsStore>>, TlsError>,
    input: &TlsInput,
) -> Result<(), TlsError> {
    let Some(store) = store? else {
        return Err(TlsError::MissingMaterial);
    };
    store.reload_input(input)
}

#[inline]
pub(crate) fn tls_add_sni(
    store: Result<Option<Arc<TlsStore>>, TlsError>,
    entry: SniCertInput,
) -> Result<(), TlsError> {
    let Some(store) = store? else {
        return Err(TlsError::MissingMaterial);
    };
    store.add_server_name(entry)
}

#[inline]
pub(crate) fn tls_remove_sni(
    store: Result<Option<Arc<TlsStore>>, TlsError>,
    server_name: &str,
) -> Result<bool, TlsError> {
    let Some(store) = store? else {
        return Ok(false);
    };
    store.remove_server_name(server_name)
}

/// How long a refused peer has to read its answer and stop sending.
pub(crate) const LINGER: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FlushAction {
    /// No event mask update needed; connection stays open.
    None,
    /// Arm `WRITABLE` interest.
    ArmWritable,
    /// Disarm `WRITABLE` interest (and emit `on_writable`).
    DisarmWritable,
    /// Close connection cleanly (`close_after_write` or socket error).
    Close,
}

/// Drain `core.write_buf` starting at `write_pos` directly to `core.fd`.
/// The socket took less than was queued: arm writability, and stop or resume reading by how much
/// is left. `ArmWritable` also tells the caller to re-apply the poll mask.
fn backed_up(core: &mut ConnCore, progressed: bool) -> FlushAction {
    if progressed || core.stalled_since.is_none() {
        core.stalled_since = Some(Instant::now());
    }
    let pause = core.queued_bytes() > WRITE_PAUSE_BYTES;
    let changed = pause != core.read_paused;
    core.read_paused = pause;
    if !core.writable_armed || changed {
        core.writable_armed = true;
        return FlushAction::ArmWritable;
    }
    FlushAction::None
}

#[inline]
pub(crate) fn flush_write_buf_core(core: &mut ConnCore) -> FlushAction {
    let mut progressed = false;
    while core.write_pos < core.write_buf.len() {
        let slice = &core.write_buf[core.write_pos..];
        match send_nonblock(core.fd, slice) {
            SendOutcome::All => {
                core.write_pos = core.write_buf.len();
                break;
            }
            SendOutcome::Partial(n) => {
                core.write_pos += n;
                progressed = true;
            }
            SendOutcome::WouldBlock => return backed_up(core, progressed),
            SendOutcome::Closed => return FlushAction::Close,
        }
    }

    core.write_buf.clear();
    core.write_pos = 0;
    core.stalled_since = None;
    core.read_paused = false;
    if core.write_buf.capacity() > SHRINK_THRESHOLD {
        core.write_buf.shrink_to(READ_SCRATCH_SIZE);
    }
    if core.half_close != HalfClose::None {
        if core.half_close == HalfClose::Requested {
            if let Some(tls) = core.tls.as_mut() {
                if nifra_tls::encrypt_close_notify(tls, &mut core.write_buf).is_err() {
                    return FlushAction::Close;
                }
                core.half_close = HalfClose::Notified;
                return flush_write_buf_core(core);
            }
        }
        core.half_close = HalfClose::None;
        // SAFETY: `core.fd` is a live connected socket owned by this connection.
        unsafe { shutdown_write(core.fd) };
    }
    if core.close_after_write {
        if !core.linger || core.read_ended {
            return FlushAction::Close;
        }
        if core.close_deadline.is_none() {
            // SAFETY: `core.fd` is a live connected socket owned by this connection.
            unsafe { shutdown_write(core.fd) };
            core.close_deadline = Some(Instant::now() + LINGER);
        }
    }
    if core.writable_armed {
        core.writable_armed = false;
        FlushAction::DisarmWritable
    } else {
        FlushAction::None
    }
}

/// Drop the already-sent prefix of a partly drained queue before more is appended, so a stream that
/// always leaves a small tail does not keep every byte it ever sent.
#[inline]
fn compact_sent_prefix(core: &mut ConnCore) {
    if core.write_pos >= SENT_PREFIX_COMPACT_BYTES && core.write_pos * 2 >= core.write_buf.len() {
        core.write_buf.drain(..core.write_pos);
        core.write_pos = 0;
    }
}

/// Write `bytes` synchronously via `send_nonblock` when plaintext and queue-empty,
/// falling back to buffering the tail only on partial writes, backpressure, or TLS.
#[inline]
pub(crate) fn write_buf_limit(cfg: SocketConfig) -> usize {
    if cfg.max_write_buf_bytes > 0 {
        cfg.max_write_buf_bytes
    } else {
        MAX_WRITE_BUF_BYTES
    }
}

/// Write `bytes` synchronously via `send_nonblock` when plaintext and queue-empty,
/// falling back to buffering the tail only on partial writes, backpressure, or TLS.
#[inline]
pub(crate) fn write_bytes_or_queue(
    core: &mut ConnCore,
    bytes: &[u8],
    max_write: usize,
) -> FlushAction {
    let corked = core.cork_depth > 0;
    let queued = core.queued_bytes();
    let mut budget = max_write.saturating_sub(queued);
    let mut prior_action = FlushAction::None;
    if corked && bytes.len() > budget && queued > 0 {
        prior_action = flush_write_buf_core(core);
        if prior_action == FlushAction::Close {
            return FlushAction::Close;
        }
        budget = max_write.saturating_sub(core.queued_bytes());
    }
    if (!corked || bytes.len() > budget)
        && core.tls.is_none()
        && core.write_pos == core.write_buf.len()
        && !bytes.is_empty()
    {
        match send_nonblock(core.fd, bytes) {
            SendOutcome::All => {
                if core.close_after_write || core.writable_armed {
                    let action = flush_write_buf_core(core);
                    if action != FlushAction::None {
                        return action;
                    }
                }
                return prior_action;
            }
            SendOutcome::Partial(n) => {
                let tail = &bytes[n..];
                if tail.len() > budget {
                    return FlushAction::Close;
                }
                core.write_buf.clear();
                core.write_buf.extend_from_slice(tail);
                core.write_pos = 0;
                return backed_up(core, true);
            }
            SendOutcome::WouldBlock => {
                if bytes.len() > budget {
                    return FlushAction::Close;
                }
                core.write_buf.clear();
                core.write_buf.extend_from_slice(bytes);
                core.write_pos = 0;
                return backed_up(core, false);
            }
            SendOutcome::Closed => return FlushAction::Close,
        }
    }

    if bytes.len() > budget {
        return FlushAction::Close;
    }
    compact_sent_prefix(core);
    if let Some(ref mut tls_conn) = core.tls {
        if nifra_tls::encrypt_plaintext(tls_conn, bytes, &mut core.write_buf).is_err() {
            return FlushAction::Close;
        }
    } else {
        core.write_buf.extend_from_slice(bytes);
    }
    if corked && core.queued_bytes() <= max_write {
        return prior_action;
    }
    let action = flush_write_buf_core(core);
    if action == FlushAction::None {
        prior_action
    } else {
        action
    }
}

/// Outcome of draining a readable socket into either the direct scratch slice or `ConnCore::read_buf`.
#[derive(Default)]
pub(crate) struct ReadOutcome {
    pub direct_len: usize,
    pub has_buf_plaintext: bool,
    pub read_ended: bool,
    pub remove: bool,
}

impl ReadOutcome {
    #[inline]
    pub(crate) fn has_data(&self) -> bool {
        self.direct_len > 0 || self.has_buf_plaintext
    }
}

/// Read available bytes from `core.fd` into `scratch` (direct zero-copy path when plaintext and
/// `core.read_buf` is empty) or into `core.read_buf` (decrypting via `feed_ciphertext` when TLS is
/// active). `on_recv` runs on each non-empty recv (zero-cost no-op for `uv` and `io_uring`,
/// incoming-CPU tracking for `epoll`).
#[inline]
pub(crate) fn read_into_conn(
    core: &mut ConnCore,
    scratch: &mut [MaybeUninit<u8>],
    now: Instant,
    mut on_recv: impl FnMut(&mut ConnCore),
) -> ReadOutcome {
    let mut direct_len = 0usize;
    let mut has_buf_plaintext = false;
    let mut read_ended = false;
    let mut remove = false;

    if core.tls.is_none() && core.read_buf.is_empty() {
        loop {
            let n = recv_nonblock(core.fd, scratch.as_mut_ptr(), scratch.len());
            if n > 0 {
                let n = n as usize;
                core.last_activity = now;
                on_recv(core);
                if n < scratch.len() {
                    direct_len = n;
                    core.dispatching = true;
                } else {
                    let ptr = scratch.as_ptr().cast::<u8>();
                    // SAFETY: `recv_nonblock` initialized the first `n` bytes of `scratch`.
                    let filled = unsafe { std::slice::from_raw_parts(ptr, n) };
                    // A full scratch means the request is bigger than one read: start from a
                    // buffer that already has room, not one that doubles its way up.
                    if core.read_buf.capacity() < scratch.len() * 2 {
                        if let Some(parked) = take_body_buf() {
                            core.read_buf = parked;
                        }
                    }
                    core.read_buf.extend_from_slice(filled);
                    has_buf_plaintext = true;
                    let mut read_total = n;
                    while read_total < MAX_READ_PER_EVENT {
                        // The rest of a large request lands in `read_buf` itself when it already has
                        // room: a copy through `scratch` is a pass over every byte for nothing. A full
                        // buffer receives into `scratch` and grows only once bytes arrive, so a read
                        // that finds nothing leaves its capacity alone.
                        let direct =
                            core.read_buf.capacity() - core.read_buf.len() >= scratch.len();
                        let (m, room) = if direct {
                            let spare = core.read_buf.spare_capacity_mut();
                            let room = spare.len().min(MAX_READ_PER_EVENT - read_total);
                            (recv_nonblock(core.fd, spare.as_mut_ptr(), room), room)
                        } else {
                            let room = scratch.len().min(MAX_READ_PER_EVENT - read_total);
                            (recv_nonblock(core.fd, scratch.as_mut_ptr(), room), room)
                        };
                        if m > 0 {
                            let m = m as usize;
                            read_total += m;
                            if direct {
                                // SAFETY: `recv_nonblock` initialized `m` bytes of the spare capacity.
                                unsafe { core.read_buf.set_len(core.read_buf.len() + m) };
                            } else {
                                let ptr = scratch.as_ptr().cast::<u8>();
                                // SAFETY: `recv_nonblock` initialized the first `m` bytes of `scratch`.
                                core.read_buf.extend_from_slice(unsafe {
                                    std::slice::from_raw_parts(ptr, m)
                                });
                            }
                            if m < room {
                                break;
                            }
                        } else if m == 0 {
                            read_ended = true;
                            break;
                        } else {
                            match last_recv_error() {
                                RecvErrKind::WouldBlock => break,
                                RecvErrKind::Interrupted => continue,
                                RecvErrKind::Fatal => {
                                    remove = true;
                                    break;
                                }
                            }
                        }
                    }
                }
                break;
            } else if n == 0 {
                read_ended = true;
                break;
            } else {
                match last_recv_error() {
                    RecvErrKind::WouldBlock => break,
                    RecvErrKind::Interrupted => continue,
                    RecvErrKind::Fatal => {
                        remove = true;
                        break;
                    }
                }
            }
        }
    } else {
        let before_len = core.read_buf.len();
        let mut read_total = 0usize;
        while read_total < MAX_READ_PER_EVENT {
            let n = recv_nonblock(core.fd, scratch.as_mut_ptr(), scratch.len());
            if n > 0 {
                let n = n as usize;
                read_total += n;
                core.last_activity = now;
                on_recv(core);
                // SAFETY: `recv_nonblock` initialized the first `n` bytes of `scratch`.
                let chunk = unsafe { std::slice::from_raw_parts(scratch.as_ptr().cast::<u8>(), n) };
                if let Some(ref mut tls_conn) = core.tls {
                    match feed_ciphertext(tls_conn, chunk, &mut core.read_buf, &mut core.write_buf)
                    {
                        Ok(true) => {
                            read_ended = true;
                            break;
                        }
                        Ok(false) => {}
                        Err(_) => {
                            core.close_after_write = true;
                            break;
                        }
                    }
                } else {
                    core.read_buf.extend_from_slice(chunk);
                }
                if n < scratch.len() {
                    break;
                }
            } else if n == 0 {
                read_ended = true;
                break;
            } else {
                match last_recv_error() {
                    RecvErrKind::WouldBlock => break,
                    RecvErrKind::Interrupted => continue,
                    RecvErrKind::Fatal => {
                        remove = true;
                        break;
                    }
                }
            }
        }
        has_buf_plaintext = core.read_buf.len() > before_len;
    }

    if read_ended {
        core.read_ended = true;
        core.eof_at.get_or_insert(now);
    }

    ReadOutcome {
        direct_len,
        has_buf_plaintext,
        read_ended,
        remove,
    }
}

/// Apply a post-dispatch `ConnAction` to `core`, preserving any unconsumed bytes from either the
/// direct read scratch slice or the owned `read_buf`. Returns `true` if the connection must close
/// immediately (`ConnAction::CloseNow`).
#[inline]
pub(crate) fn apply_conn_action(
    core: &mut ConnCore,
    action: ConnAction,
    direct_slice: Option<&[u8]>,
    mut read_buf: Vec<u8>,
    now: Instant,
) -> bool {
    let mut remove = false;
    core.dispatching = false;
    core.linger |= matches!(action, ConnAction::Refuse { .. });
    if let Some(slice) = direct_slice {
        let direct_len = slice.len();
        let mut progressed = false;
        let leftover_start = match action {
            ConnAction::Continue { consumed } => {
                progressed = consumed > 0;
                consumed.min(direct_len)
            }
            ConnAction::CloseAfterWrite { consumed } | ConnAction::Refuse { consumed } => {
                core.close_after_write = true;
                progressed = consumed > 0;
                consumed.min(direct_len)
            }
            ConnAction::CloseNow => {
                remove = true;
                direct_len
            }
        };
        if !remove && leftover_start < direct_len {
            core.read_buf.extend_from_slice(&slice[leftover_start..]);
            if progressed || core.partial_since.is_none() {
                core.partial_since = Some(now);
            }
        } else {
            core.partial_since = None;
        }
    } else {
        let mut progressed = false;
        match action {
            ConnAction::Continue { consumed } => {
                if consumed > 0 {
                    read_buf.drain(..consumed);
                    progressed = true;
                }
            }
            ConnAction::CloseAfterWrite { consumed } | ConnAction::Refuse { consumed } => {
                if consumed > 0 {
                    read_buf.drain(..consumed);
                    progressed = true;
                }
                core.close_after_write = true;
            }
            ConnAction::CloseNow => {
                remove = true;
            }
        }
        if read_buf.is_empty() && read_buf.capacity() > SHRINK_THRESHOLD {
            read_buf = match stash_body_buf(read_buf) {
                Ok(()) => Vec::new(),
                Err(mut over) => {
                    over.shrink_to(READ_SCRATCH_SIZE);
                    over
                }
            };
        }
        if read_buf.is_empty() {
            core.partial_since = None;
        } else if progressed || core.partial_since.is_none() {
            core.partial_since = Some(now);
        }
        core.read_buf = read_buf;
    }
    remove
}
