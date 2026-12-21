//! Connection state and direct-write/queue logic (with zero-alloc optional TLS).

#![cfg(unix)]

use std::io;
use std::os::fd::{AsRawFd, OwnedFd};

use nifra_tls2::TlsSession;

pub use crate::slab::{ConnSlab, SLOT_BITS, SLOT_MASK};

pub(crate) const SHRINK_THRESHOLD: usize = 64 * 1024;
/// Most input discarded before closing a refused connection.
const MAX_REFUSAL_DRAIN: usize = 64 * 1024;
const READ_DIRECT_CHUNK: usize = 16 * 1024;
const MAX_WRITE_BUF_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteResult {
    Written,
    Backpressured,
    /// All bytes were written (or queued) and the connection closed as requested.
    ClosedAfterWrite,
    /// Delivery failed, was dropped by the write queue limit, or the connection was missing.
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlushAction {
    None,
    ArmWritable,
    DisarmWritable,
    Close,
    /// Close because a write failed or exceeded the write buffer limit (bytes were dropped).
    CloseDropped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadOutcome {
    Data,
    WouldBlock,
    Eof,
    Error,
    /// The session failed and its closing alert is still queued behind a full socket: keep the
    /// connection until the queue drains, then close.
    Closing,
}

/// Per-connection socket and read/write buffers.
pub struct ConnCore {
    pub fd: OwnedFd,
    pub read_buf: Vec<u8>,
    pub write_buf: Vec<u8>,
    pub write_pos: usize,
    pub read_ended: bool,
    pub read_paused: bool,
    pub close_after_write: bool,
    /// Send FIN (keep reading) once the queued output has drained; set by `shutdown_write`.
    pub shutdown_after_drain: bool,
    /// Read and discard what the peer already sent before closing, so the close does not reset a
    /// refusal the peer has not read yet.
    pub drain_before_close: bool,
    pub writable_armed: bool,
    /// The TLS session failed and only its queued alert remains to be written.
    pub tls_failed: bool,
    /// Bytes accepted by the socket so far; a counter, so write progress costs no clock read.
    pub written_total: u64,
    /// Boxed on-demand TLS session (`None` on plaintext connections: zero extra allocation).
    pub tls: Option<Box<TlsSession>>,
}

impl ConnCore {
    pub fn new(fd: OwnedFd) -> Self {
        Self {
            fd,
            read_buf: Vec::with_capacity(4096),
            write_buf: Vec::new(),
            write_pos: 0,
            read_ended: false,
            read_paused: false,
            close_after_write: false,
            shutdown_after_drain: false,
            drain_before_close: false,
            writable_armed: false,
            tls_failed: false,
            written_total: 0,
            tls: None,
        }
    }

    #[inline]
    pub fn pending_write_bytes(&self) -> usize {
        self.write_buf.len().saturating_sub(self.write_pos)
    }

    #[inline]
    pub fn consume_read(&mut self, n: usize) {
        if n == 0 {
            return;
        }
        if n >= self.read_buf.len() {
            self.read_buf.clear();
            if self.read_buf.capacity() > SHRINK_THRESHOLD {
                self.read_buf.shrink_to(4096);
            }
        } else {
            self.read_buf.copy_within(n.., 0);
            self.read_buf.truncate(self.read_buf.len() - n);
        }
    }

    /// Non-blocking read directly into `self.read_buf` spare capacity (using `scratch` + `tls_out` only for TLS).
    pub fn read_nonblocking(&mut self, scratch: &mut [u8], tls_out: &mut Vec<u8>) -> ReadOutcome {
        if self.tls.is_some() {
            return self.read_nonblocking_tls(scratch, tls_out);
        }
        let fd = self.fd.as_raw_fd();
        let mut got_any = false;
        loop {
            let len = self.read_buf.len();
            if self.read_buf.capacity() - len < 4096 {
                self.read_buf.reserve(READ_DIRECT_CHUNK);
            }
            let avail = self.read_buf.capacity() - len;
            // SAFETY: `fd` is an open non-blocking socket, `reserve` guarantees `avail >= READ_DIRECT_CHUNK`
            // writable bytes starting at `as_mut_ptr().add(len)`, and `set_len` only exposes initialized bytes read.
            let n = unsafe { libc::read(fd, self.read_buf.as_mut_ptr().add(len).cast(), avail) };
            if n > 0 {
                let got = n as usize;
                // SAFETY: Kernel initialized exactly `got <= avail` bytes at `read_buf[len..len + got]`.
                unsafe { self.read_buf.set_len(len + got) };
                got_any = true;
                if got < avail || self.read_buf.len() >= 256 * 1024 {
                    return ReadOutcome::Data;
                }
                continue;
            }
            if n == 0 {
                self.read_ended = true;
                return if got_any {
                    ReadOutcome::Data
                } else {
                    ReadOutcome::Eof
                };
            }
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            if err.kind() == io::ErrorKind::WouldBlock {
                return if got_any {
                    ReadOutcome::Data
                } else {
                    ReadOutcome::WouldBlock
                };
            }
            return ReadOutcome::Error;
        }
    }

    #[cold]
    fn read_nonblocking_tls(&mut self, scratch: &mut [u8], tls_out: &mut Vec<u8>) -> ReadOutcome {
        let fd = self.fd.as_raw_fd();
        let before_plain = self.read_buf.len();
        tls_out.clear();
        let mut eof = false;
        let mut failed = false;
        let mut alert_queued = false;
        loop {
            // SAFETY: `fd` is an open non-blocking socket and `scratch` is valid writable memory.
            let n = unsafe { libc::read(fd, scratch.as_mut_ptr().cast(), scratch.len()) };
            if n > 0 {
                let Some(ref mut tls) = self.tls else {
                    failed = true;
                    break;
                };
                match tls.read_ciphertext(&scratch[..n as usize], &mut self.read_buf, tls_out) {
                    Ok(peer_closed) => {
                        if peer_closed {
                            self.read_ended = true;
                            eof = true;
                            break;
                        }
                    }
                    Err(_) => {
                        if !tls_out.is_empty() {
                            let action =
                                self.write_raw_direct_or_queue(tls_out, true, MAX_WRITE_BUF_BYTES);
                            alert_queued =
                                !matches!(action, FlushAction::Close | FlushAction::CloseDropped)
                                    && self.pending_write_bytes() > 0;
                        }
                        failed = true;
                        break;
                    }
                }
                if (n as usize) < scratch.len() || self.read_buf.len() >= 256 * 1024 {
                    break;
                }
                continue;
            }
            if n == 0 {
                self.read_ended = true;
                eof = true;
                break;
            }
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            if err.kind() == io::ErrorKind::WouldBlock {
                break;
            }
            failed = true;
            break;
        }
        let flush_err = !failed
            && !tls_out.is_empty()
            && matches!(
                self.write_raw_direct_or_queue(tls_out, false, MAX_WRITE_BUF_BYTES),
                FlushAction::Close | FlushAction::CloseDropped
            );
        tls_out.clear();
        if tls_out.capacity() > SHRINK_THRESHOLD {
            tls_out.shrink_to(4096);
        }
        if failed && alert_queued {
            // Nothing more is read from a failed session; the writable event flushes the alert and
            // closes, because `close_after_write` is set.
            self.read_paused = true;
            self.tls_failed = true;
            ReadOutcome::Closing
        } else if failed || flush_err {
            ReadOutcome::Error
        } else if self.read_buf.len() > before_plain {
            ReadOutcome::Data
        } else if eof {
            ReadOutcome::Eof
        } else {
            ReadOutcome::WouldBlock
        }
    }

    /// Attempt a direct non-blocking write (encrypting via TLS into `tls_enc` when active); otherwise queue.
    pub fn write_direct_or_queue(
        &mut self,
        bytes: &[u8],
        close_after: bool,
        tls_enc: &mut Vec<u8>,
        max_write_buf_bytes: usize,
    ) -> FlushAction {
        if self.tls.is_some() {
            return self.write_tls_direct_or_queue(
                bytes,
                close_after,
                tls_enc,
                max_write_buf_bytes,
            );
        }
        self.write_raw_direct_or_queue(bytes, close_after, max_write_buf_bytes)
    }

    #[cold]
    fn write_tls_direct_or_queue(
        &mut self,
        bytes: &[u8],
        close_after: bool,
        encrypted: &mut Vec<u8>,
        max_write_buf_bytes: usize,
    ) -> FlushAction {
        encrypted.clear();
        encrypted.reserve(bytes.len() + 64);
        let Some(ref mut tls) = self.tls else {
            return FlushAction::Close;
        };
        if tls.encrypt_plaintext(bytes, encrypted).is_err() {
            // Nothing of `bytes` was sent: report a failed write, not a finished one.
            encrypted.clear();
            return FlushAction::CloseDropped;
        }
        if close_after {
            let _ = tls.send_close_notify(encrypted);
        }
        let action = self.write_raw_direct_or_queue(encrypted, close_after, max_write_buf_bytes);
        encrypted.clear();
        if encrypted.capacity() > SHRINK_THRESHOLD {
            encrypted.shrink_to(4096);
        }
        action
    }

    fn write_raw_direct_or_queue(
        &mut self,
        bytes: &[u8],
        close_after: bool,
        max_write_buf_bytes: usize,
    ) -> FlushAction {
        if close_after {
            self.close_after_write = true;
        }
        let fd = self.fd.as_raw_fd();
        let mut slice = bytes;
        if self.pending_write_bytes() == 0 && !slice.is_empty() {
            loop {
                // SAFETY: `fd` is an open non-blocking socket and `slice` is valid readable memory.
                let n = unsafe { libc::write(fd, slice.as_ptr().cast(), slice.len()) };
                if n > 0 {
                    self.written_total += n as u64;
                    slice = &slice[n as usize..];
                    if slice.is_empty() {
                        return if self.close_after_write {
                            FlushAction::Close
                        } else {
                            FlushAction::None
                        };
                    }
                    continue;
                }
                if n == 0 {
                    return FlushAction::CloseDropped;
                }
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                if err.kind() == io::ErrorKind::WouldBlock {
                    break;
                }
                return FlushAction::CloseDropped;
            }
        }
        if !slice.is_empty() {
            let limit = if max_write_buf_bytes > 0 {
                max_write_buf_bytes
            } else {
                MAX_WRITE_BUF_BYTES
            };
            if self.pending_write_bytes().saturating_add(slice.len()) > limit {
                return FlushAction::CloseDropped;
            }
            self.write_buf.extend_from_slice(slice);
        }
        if self.pending_write_bytes() == 0 {
            return if self.close_after_write {
                FlushAction::Close
            } else {
                FlushAction::None
            };
        }
        if !self.writable_armed {
            self.writable_armed = true;
            FlushAction::ArmWritable
        } else {
            FlushAction::None
        }
    }

    /// Discard the bytes the peer already sent and end our side. Closing a socket with unread input
    /// makes the kernel send a reset, which can destroy the response the peer has not read.
    #[cold]
    pub fn drain_unread_and_shutdown(&mut self) {
        let fd = self.fd.as_raw_fd();
        let mut buf = [0u8; 4096];
        let mut total = 0usize;
        while total < MAX_REFUSAL_DRAIN {
            // SAFETY: `fd` is an open non-blocking socket and `buf` is valid writable memory.
            let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
            if n <= 0 {
                break;
            }
            total += n as usize;
        }
        // SAFETY: `fd` is an open socket.
        unsafe { libc::shutdown(fd, libc::SHUT_WR) };
    }

    /// Half-close: end the sending side (TLS `close_notify`, then FIN once queued output has
    /// drained) while the receiving side keeps working.
    #[cold]
    pub fn shutdown_write(
        &mut self,
        tls_enc: &mut Vec<u8>,
        max_write_buf_bytes: usize,
    ) -> FlushAction {
        let mut action = FlushAction::None;
        if let Some(ref mut tls) = self.tls {
            tls_enc.clear();
            if tls.send_close_notify(tls_enc).is_err() {
                return FlushAction::Close;
            }
            action = self.write_raw_direct_or_queue(tls_enc, false, max_write_buf_bytes);
            tls_enc.clear();
        }
        if matches!(action, FlushAction::Close | FlushAction::CloseDropped) {
            return action;
        }
        if self.pending_write_bytes() == 0 {
            self.send_fin();
        } else {
            self.shutdown_after_drain = true;
        }
        action
    }

    fn send_fin(&self) {
        // SAFETY: `fd` is an open socket owned by this connection; shutting down the sending half
        // is safe even if the peer already closed.
        unsafe { libc::shutdown(self.fd.as_raw_fd(), libc::SHUT_WR) };
    }

    /// Flush queued bytes when the socket becomes writable.
    pub fn flush_queued(&mut self) -> FlushAction {
        let fd = self.fd.as_raw_fd();
        while self.write_pos < self.write_buf.len() {
            let slice = &self.write_buf[self.write_pos..];
            // SAFETY: `fd` is an open non-blocking socket and `slice` is valid readable memory.
            let n = unsafe { libc::write(fd, slice.as_ptr().cast(), slice.len()) };
            if n > 0 {
                self.written_total += n as u64;
                self.write_pos += n as usize;
                continue;
            }
            if n == 0 {
                return FlushAction::Close;
            }
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            if err.kind() == io::ErrorKind::WouldBlock {
                if self.write_pos >= SHRINK_THRESHOLD {
                    let rem = self.write_buf.len() - self.write_pos;
                    self.write_buf.copy_within(self.write_pos.., 0);
                    self.write_buf.truncate(rem);
                    self.write_pos = 0;
                }
                return FlushAction::None;
            }
            return FlushAction::Close;
        }
        self.write_buf.clear();
        self.write_pos = 0;
        if self.write_buf.capacity() > SHRINK_THRESHOLD {
            self.write_buf.shrink_to(4096);
        }
        if self.close_after_write {
            return FlushAction::Close;
        }
        if self.shutdown_after_drain {
            self.shutdown_after_drain = false;
            self.send_fin();
        }
        if self.writable_armed {
            self.writable_armed = false;
            FlushAction::DisarmWritable
        } else {
            FlushAction::None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::os::fd::OwnedFd;

    fn pair() -> (ConnCore, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let client = TcpStream::connect(listener.local_addr().expect("addr")).expect("connect");
        let (server, _) = listener.accept().expect("accept");
        server.set_nonblocking(true).expect("nonblocking");
        (ConnCore::new(OwnedFd::from(server)), client)
    }

    fn wait_for_input(core: &ConnCore) {
        let mut byte = 0u8;
        loop {
            // SAFETY: the fd is an open socket and `byte` is valid writable memory.
            let n = unsafe {
                libc::recv(
                    core.fd.as_raw_fd(),
                    (&mut byte as *mut u8).cast(),
                    1,
                    libc::MSG_PEEK | libc::MSG_DONTWAIT,
                )
            };
            if n > 0 {
                return;
            }
            std::thread::yield_now();
        }
    }

    #[test]
    fn draining_before_the_close_lets_the_peer_read_a_refusal() {
        let (mut core, mut client) = pair();
        client.write_all(&[7u8; 4096]).expect("send body");
        wait_for_input(&core);
        let mut scratch = Vec::new();
        assert_eq!(
            core.write_direct_or_queue(b"HTTP/1.1 503 x\r\n\r\n", true, &mut scratch, 0),
            FlushAction::Close
        );
        core.drain_unread_and_shutdown();
        drop(core);
        let mut got = Vec::new();
        client
            .read_to_end(&mut got)
            .expect("the refusal is not reset away");
        assert_eq!(got, b"HTTP/1.1 503 x\r\n\r\n");
    }
}
