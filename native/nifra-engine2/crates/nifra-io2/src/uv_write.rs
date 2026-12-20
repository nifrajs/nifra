//! Batched and direct write/close helpers for `UvServer`.

#![cfg(unix)]

use crate::conn::{FlushAction, WriteResult};
use crate::uv::UvPollState;
use crate::uv_close::close_client_handle;
use crate::uv_events::sync_poll_mask;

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
        conn.write_stall_since_ms = Some(crate::uv_events::monotonic_ms());
    }
    match action {
        FlushAction::Close => {
            if let Some(c) = conns.remove(conn_id) {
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
            sync_poll_mask(uv, conn);
            WriteResult::Backpressured
        }
        FlushAction::DisarmWritable => {
            sync_poll_mask(uv, conn);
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
