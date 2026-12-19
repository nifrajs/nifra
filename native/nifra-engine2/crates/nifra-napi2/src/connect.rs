//! Cold-path HTTP `CONNECT` tunnel bridge for `nifra-napi2`.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_io2::{ConnAction, UvServer, WriteResult};

use crate::batch::SharedState;
use crate::callbacks::call_js_tunnel_data;

/// Accept an in-flight `CONNECT` request as a raw byte tunnel. Returns `conn_id`.
#[cold]
pub(crate) fn tunnel_accept(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    send_established: bool,
) -> Option<u32> {
    let conn_id = {
        let pending = st.pending.get_mut(req_id)?;
        let cid = pending.conn_id;
        if st.conns.get_mut(cid).is_some_and(|c| c.h2.is_some() || c.in_flight_len() > 1) {
            return None;
        }
        cid
    };
    st.remove_pending(req_id)?;
    if send_established {
        let res = server.write_to_conn(
            conn_id,
            b"HTTP/1.1 200 Connection Established\r\n\r\n",
            false,
        );
        if res == WriteResult::Closed {
            st.conns.remove(conn_id);
            return None;
        }
    }
    let conn = st.conns.ensure(conn_id);
    conn.head_req_id = 0;
    conn.queue.clear();
    conn.tunnel = true;
    Some(conn_id)
}

/// Write raw bytes to an accepted `CONNECT` tunnel.
#[cold]
pub(crate) fn tunnel_write(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    data: &[u8],
) -> bool {
    let Some(conn) = st.conns.get_mut(conn_id) else {
        return false;
    };
    if !conn.tunnel {
        return false;
    }
    let res = server.write_to_conn(conn_id, data, false);
    if res == WriteResult::Closed {
        st.conns.remove(conn_id);
        return false;
    }
    res != WriteResult::Closed
}

/// Close an accepted `CONNECT` tunnel.
#[cold]
pub(crate) fn tunnel_close(server: &UvServer, st: &mut SharedState, conn_id: u32) -> bool {
    let Some(conn) = st.conns.get_mut(conn_id) else {
        return false;
    };
    if !conn.tunnel {
        return false;
    }
    conn.tunnel = false;
    server.close_conn(conn_id);
    st.conns.remove(conn_id);
    true
}

/// Cold-path inbound byte dispatcher for active `CONNECT` tunnels.
#[cold]
pub(crate) fn on_tunnel_data(
    shared: &Rc<RefCell<SharedState>>,
    conn_id: u32,
    read_buf: &[u8],
) -> ConnAction {
    let (raw_env, data_ref) = {
        let st = shared.borrow();
        (st.raw_env, st.on_tunnel_data_ref)
    };
    if !data_ref.is_null() && !read_buf.is_empty() {
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { call_js_tunnel_data(raw_env, data_ref, conn_id, read_buf) };
    }
    ConnAction::Continue {
        consumed: read_buf.len(),
    }
}
