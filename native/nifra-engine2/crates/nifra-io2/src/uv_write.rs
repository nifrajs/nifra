//! Batched and direct write/close helpers for `UvServer`.

#![cfg(unix)]

use crate::conn::{FlushAction, WriteResult};
use crate::slab::ConnSlab;
use crate::uv::{ClientConn, UvPollState};
use crate::uv_close::close_client_handle;
use crate::uv_events::sync_poll_mask;
use crate::uv_ffi::UvApi;

/// Scoped writer holding a single `RefCell` borrow of `UvPollState` for a response batch.
pub struct UvBatchWriter<'a> {
    pub(crate) st: &'a mut UvPollState,
}

impl UvBatchWriter<'_> {
    #[inline]
    pub fn write_conn(&mut self, conn_id: u32, bytes: &[u8], close_after: bool) -> WriteResult {
        write_to_state(self.st, conn_id, bytes, close_after)
    }

    #[inline]
    pub fn close_conn(&mut self, conn_id: u32) -> bool {
        close_conn_in_state(self.st, conn_id)
    }
}

#[inline]
pub(crate) fn close_conn_in_state(st: &mut UvPollState, conn_id: u32) -> bool {
    let uv = st.uv;
    if let Some(c) = st.conns.remove(conn_id) {
        close_client_handle(uv, c.poll_handle);
        return true;
    }
    false
}

/// Half-close a connection's sending side; see `ConnCore::shutdown_write`.
#[cold]
pub(crate) fn shutdown_write_in_state(st: &mut UvPollState, conn_id: u32) -> WriteResult {
    let max_write = st.cfg.max_write_buf_bytes;
    let Some(conn) = st.conns.get_mut(conn_id) else {
        return WriteResult::Closed;
    };
    let action = conn.core.shutdown_write(&mut st.tls_enc_scratch, max_write);
    let pending = conn.core.pending_write_bytes();
    settle_flush(st.uv, &mut st.conns, conn_id, action, pending)
}

#[inline]
pub(crate) fn write_to_state(
    st: &mut UvPollState,
    conn_id: u32,
    bytes: &[u8],
    close_after: bool,
) -> WriteResult {
    let max_write = st.cfg.max_write_buf_bytes;
    let UvPollState {
        uv,
        ref mut conns,
        ref mut tls_enc_scratch,
        ..
    } = *st;
    let Some(conn) = conns.get_mut(conn_id) else {
        return WriteResult::Closed;
    };
    let action = conn
        .core
        .write_direct_or_queue(bytes, close_after, tls_enc_scratch, max_write);
    let pending = conn.core.pending_write_bytes();
    if pending == 0 {
        conn.write_stall_since_ms = None;
    } else if conn.write_stall_since_ms.is_none() {
        // SAFETY: `st.uv_loop` is valid on this thread.
        conn.write_stall_since_ms = Some(unsafe { (uv.now)(st.uv_loop) });
    }
    settle_flush(uv, conns, conn_id, action, pending)
}

/// Map a write's `FlushAction` to the caller's `WriteResult`, closing or re-arming the socket.
#[inline]
fn settle_flush(
    uv: &'static UvApi,
    conns: &mut ConnSlab<ClientConn>,
    conn_id: u32,
    action: FlushAction,
    pending: usize,
) -> WriteResult {
    match action {
        FlushAction::Close => {
            if let Some(mut c) = conns.remove(conn_id) {
                if c.core.drain_before_close {
                    c.core.drain_unread_and_shutdown();
                }
                close_client_handle(uv, c.poll_handle);
            }
            WriteResult::ClosedAfterWrite
        }
        FlushAction::CloseDropped => {
            if let Some(c) = conns.remove(conn_id) {
                close_client_handle(uv, c.poll_handle);
            }
            WriteResult::Closed
        }
        FlushAction::ArmWritable => {
            if let Some(c) = conns.get_mut(conn_id) {
                sync_poll_mask(uv, c);
            }
            WriteResult::Backpressured
        }
        FlushAction::DisarmWritable => {
            if let Some(c) = conns.get_mut(conn_id) {
                sync_poll_mask(uv, c);
            }
            WriteResult::Written
        }
        FlushAction::None => {
            if pending > 0 {
                WriteResult::Backpressured
            } else {
                WriteResult::Written
            }
        }
    }
}
