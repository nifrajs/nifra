//! Cold-path HTTP/1.1 & HTTP/2 `CONNECT` tunnel bridge for `nifra-napi2`.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_io2::{ConnAction, UvServer, WriteResult};

use crate::batch::SharedState;
use crate::callbacks::call_js_tunnel_data;
use crate::h2::{h2_write_data, h2_write_head, h2_write_tunnel_data, PendingConnectEvent};

/// High-bit tag separating HTTP/2 tunnel IDs from HTTP/1.1 `conn_id` tunnel IDs.
const H2_TUNNEL_BIT: u32 = 0x8000_0000;

/// Allocate a unique HTTP/2 tunnel ID with the high bit set, independent of pending request IDs.
fn alloc_h2_tunnel_id(st: &mut SharedState) -> u32 {
    alloc_h2_tunnel_id_from(&mut st.next_h2_tunnel_id, &st.h2_tunnels)
}

fn alloc_h2_tunnel_id_from(
    next_h2_tunnel_id: &mut u32,
    h2_tunnels: &std::collections::HashMap<u32, (u32, u32)>,
) -> u32 {
    loop {
        let id = *next_h2_tunnel_id | H2_TUNNEL_BIT;
        *next_h2_tunnel_id = next_h2_tunnel_id.wrapping_add(1) | H2_TUNNEL_BIT;
        if id == H2_TUNNEL_BIT {
            continue;
        }
        if !h2_tunnels.contains_key(&id) {
            return id;
        }
    }
}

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
            if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
                h2.pending_connect_events.remove(&stream_id);
            }
            return None;
        }
        let tunnel_id = alloc_h2_tunnel_id(st);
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

/// Flush any early HTTP/2 CONNECT DATA/Close events buffered before JS accepted the tunnel.
#[cold]
pub(crate) fn flush_pending_connect_events(shared: &Rc<RefCell<SharedState>>, tunnel_id: u32) {
    let (events, raw_env, data_ref, close_ref) = {
        let mut st = shared.borrow_mut();
        let Some(&(conn_id, stream_id)) = st.h2_tunnels.get(&tunnel_id) else {
            return;
        };
        let events = st
            .conns
            .get_mut(conn_id)
            .and_then(|c| c.h2.as_mut())
            .and_then(|h2| h2.pending_connect_events.remove(&stream_id))
            .unwrap_or_default();
        (
            events,
            st.raw_env,
            st.on_tunnel_data_ref,
            st.on_tunnel_close_ref,
        )
    };
    for ev in events {
        match ev {
            PendingConnectEvent::Data(data) => {
                if !data_ref.is_null() && !data.is_empty() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { call_js_tunnel_data(raw_env, data_ref, tunnel_id, &data) };
                }
            }
            PendingConnectEvent::Close => {
                let mut st = shared.borrow_mut();
                if let Some((cid, sid)) = st.h2_tunnels.remove(&tunnel_id) {
                    if let Some(h2) = st.conns.get_mut(cid).and_then(|c| c.h2.as_mut()) {
                        h2.tunnel_streams.remove(&sid);
                    }
                }
                drop(st);
                if !close_ref.is_null() {
                    // SAFETY: Event-loop thread with `shared` unborrowed.
                    unsafe { crate::callbacks::call_js_u32(raw_env, close_ref, tunnel_id) };
                }
                break;
            }
        }
    }
}

/// Write raw bytes to an accepted `CONNECT` tunnel (HTTP/1.1 or HTTP/2).
/// Returns `0` (closed), `1` (accepted), or `2` (backpressured).
#[cold]
pub(crate) fn tunnel_write(
    server: &UvServer,
    st: &mut SharedState,
    tunnel_id: u32,
    data: &[u8],
) -> u32 {
    if let Some(&(conn_id, stream_id)) = st.h2_tunnels.get(&tunnel_id) {
        return h2_write_tunnel_data(server, st, conn_id, stream_id, data);
    }
    let Some(conn) = st.conns.get_mut(tunnel_id) else {
        return 0;
    };
    if !conn.tunnel {
        return 0;
    }
    let res = server.write_to_conn(tunnel_id, data, false);
    match res {
        WriteResult::Closed => {
            st.conns.remove(tunnel_id);
            0
        }
        WriteResult::Backpressured => 2,
        WriteResult::Written => 1,
    }
}

/// Close an accepted `CONNECT` tunnel (HTTP/1.1 or HTTP/2).
/// When `graceful` is true, queued output is drained before closing the socket.
#[cold]
pub(crate) fn tunnel_close(
    server: &UvServer,
    st: &mut SharedState,
    tunnel_id: u32,
    graceful: bool,
) -> bool {
    if let Some((conn_id, stream_id)) = st.h2_tunnels.remove(&tunnel_id) {
        if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
            h2.tunnel_streams.remove(&stream_id);
            h2.pending_connect_events.remove(&stream_id);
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
    if graceful && server.pending_write_bytes(tunnel_id) > 0 {
        let _ = server.write_to_conn(tunnel_id, &[], true);
    } else {
        server.close_conn(tunnel_id);
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn alloc_h2_tunnel_id_is_unique_sets_high_bit_and_skips_active_ids() {
        let mut next_h2_tunnel_id = H2_TUNNEL_BIT;
        let mut h2_tunnels: HashMap<u32, (u32, u32)> = HashMap::new();

        let id1 = alloc_h2_tunnel_id_from(&mut next_h2_tunnel_id, &h2_tunnels);
        assert_eq!(id1, H2_TUNNEL_BIT | 1);
        h2_tunnels.insert(id1, (1, 1));

        let id2 = alloc_h2_tunnel_id_from(&mut next_h2_tunnel_id, &h2_tunnels);
        assert_eq!(id2, H2_TUNNEL_BIT | 2);
        h2_tunnels.insert(id2, (1, 3));

        next_h2_tunnel_id = u32::MAX;
        let id_max = alloc_h2_tunnel_id_from(&mut next_h2_tunnel_id, &h2_tunnels);
        assert_eq!(id_max, u32::MAX);
        h2_tunnels.insert(id_max, (2, 1));

        let id_wrapped = alloc_h2_tunnel_id_from(&mut next_h2_tunnel_id, &h2_tunnels);
        assert_eq!(id_wrapped, H2_TUNNEL_BIT | 3);
        assert_ne!(id_wrapped, H2_TUNNEL_BIT);
        assert!(!h2_tunnels.contains_key(&id_wrapped));
    }
}
