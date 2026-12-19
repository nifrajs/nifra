//! Cold-path HTTP/1.1 & HTTP/2 `CONNECT` tunnel bridge for `nifra-napi2`.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_io2::{ConnAction, UvServer, WriteResult};

use crate::batch::SharedState;
use crate::callbacks::call_js_tunnel_data;
use crate::h2::{h2_write_data, h2_write_head};

/// High-bit tag separating HTTP/2 tunnel IDs from HTTP/1.1 `conn_id` tunnel IDs.
const H2_TUNNEL_BIT: u32 = 0x8000_0000;

/// Accept an in-flight `CONNECT` request (HTTP/1.1 or HTTP/2) as a raw byte tunnel.
#[cold]
pub(crate) fn tunnel_accept(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    send_established: bool,
) -> Option<u32> {
    let (conn_id, h2_stream) = {
        let pending = st.pending.get_mut(req_id)?;
        let cid = pending.conn_id;
        let sid = pending.h2_stream_id();
        if sid.is_none()
            && st
                .conns
                .get_mut(cid)
                .is_some_and(|c| c.h2.is_some() || c.in_flight_len() > 1)
        {
            return None;
        }
        (cid, sid)
    };
    st.remove_pending(req_id)?;

    if let Some(stream_id) = h2_stream {
        if send_established && !h2_write_head(server, st, conn_id, stream_id, 200, &[], None) {
            return None;
        }
        let tunnel_id = H2_TUNNEL_BIT | (req_id & !H2_TUNNEL_BIT);
        st.h2_tunnels.insert(tunnel_id, (conn_id, stream_id));
        if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
            h2.active_streams.remove(&stream_id);
            h2.tunnel_streams.insert(stream_id, tunnel_id);
        }
        return Some(tunnel_id);
    }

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

/// Write raw bytes to an accepted `CONNECT` tunnel (HTTP/1.1 or HTTP/2).
#[cold]
pub(crate) fn tunnel_write(
    server: &UvServer,
    st: &mut SharedState,
    tunnel_id: u32,
    data: &[u8],
) -> bool {
    if let Some(&(conn_id, stream_id)) = st.h2_tunnels.get(&tunnel_id) {
        return h2_write_data(server, st, conn_id, stream_id, data, false, &[]);
    }
    let Some(conn) = st.conns.get_mut(tunnel_id) else {
        return false;
    };
    if !conn.tunnel {
        return false;
    }
    let res = server.write_to_conn(tunnel_id, data, false);
    if res == WriteResult::Closed {
        st.conns.remove(tunnel_id);
        return false;
    }
    true
}

/// Close an accepted `CONNECT` tunnel (HTTP/1.1 or HTTP/2).
#[cold]
pub(crate) fn tunnel_close(server: &UvServer, st: &mut SharedState, tunnel_id: u32) -> bool {
    if let Some((conn_id, stream_id)) = st.h2_tunnels.remove(&tunnel_id) {
        if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
            h2.tunnel_streams.remove(&stream_id);
        }
        return h2_write_data(server, st, conn_id, stream_id, &[], true, &[]);
    }
    let Some(conn) = st.conns.get_mut(tunnel_id) else {
        return false;
    };
    if !conn.tunnel {
        return false;
    }
    conn.tunnel = false;
    server.close_conn(tunnel_id);
    st.conns.remove(tunnel_id);
    true
}

/// Cold-path inbound byte dispatcher for active HTTP/1.1 `CONNECT` tunnels.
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
