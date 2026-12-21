//! Cold-path HTTP/1.1 & HTTP/2 `CONNECT` tunnel bridge for `nifra-napi2`.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_io2::{ConnAction, UvServer, WriteResult};

use crate::batch::SharedState;
use crate::callbacks::call_js_tunnel_data;
use crate::h2::{h2_write_data, h2_write_head, h2_write_tunnel_data, PendingConnectBuffer};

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

    // Output staged before this request leaves first, whether or not the 200 follows it.
    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    if let Some(conn) = st.conns.get_mut(conn_id) {
        conn.take_preface_into(&mut frame);
    }
    if send_established {
        frame.extend_from_slice(b"HTTP/1.1 200 Connection Established\r\n\r\n");
    }
    let res = (!frame.is_empty()).then(|| server.write_to_conn(conn_id, &frame, false));
    st.restore_scratch_frame(frame);
    if res == Some(WriteResult::Closed) {
        st.conns.remove(conn_id);
        return None;
    }
    let conn = st.conns.ensure(conn_id);
    conn.head_req_id = 0;
    conn.queue.clear();
    conn.pending_connect_req_id = None;
    conn.tunnel = true;
    Some(conn_id)
}

/// Flush any early CONNECT DATA/EOF buffered before JS accepted the tunnel (HTTP/1.1 or HTTP/2).
#[cold]
pub(crate) fn flush_pending_connect_events(shared: &Rc<RefCell<SharedState>>, tunnel_id: u32) {
    let buf = {
        let mut st = shared.borrow_mut();
        let buf = if let Some(&(conn_id, stream_id)) = st.h2_tunnels.get(&tunnel_id) {
            st.conns
                .get_mut(conn_id)
                .and_then(|c| c.h2.as_mut())
                .and_then(|h2| h2.pending_connect_events.remove(&stream_id))
                .unwrap_or_default()
        } else {
            let (extra, eof) = st
                .conns
                .get_mut(tunnel_id)
                .map_or((None, false), |c| (c.tunnel_head.take(), c.eof_close));
            let mut b = PendingConnectBuffer::default();
            if let Some(bytes) = extra {
                if !bytes.is_empty() {
                    b.chunks.push(bytes);
                }
            }
            b.eof = eof;
            b
        };
        buf
    };
    // A callback can close the tunnel or the server, which frees the references: take them anew
    // before every event and stop once the tunnel is gone.
    let live_refs = || {
        let st = shared.borrow();
        let open = st.h2_tunnels.contains_key(&tunnel_id)
            || st.conns.get(tunnel_id).is_some_and(|c| c.tunnel);
        open.then(|| (st.raw_env, st.on_tunnel_data_ref, st.on_tunnel_eof_ref))
    };
    for data in buf.chunks {
        if data.is_empty() {
            continue;
        }
        let Some((env, data_ref, _)) = live_refs() else {
            return;
        };
        // An absent DATA callback skips the chunk; EOF below does not depend on it.
        if data_ref.is_null() {
            continue;
        }
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { call_js_tunnel_data(env, data_ref, tunnel_id, &data) };
    }
    if buf.eof {
        if let Some((env, _, eof_ref)) = live_refs() {
            if !eof_ref.is_null() {
                // SAFETY: Event-loop thread with `shared` unborrowed.
                unsafe { crate::callbacks::call_js_u32(env, eof_ref, tunnel_id) };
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
        WriteResult::Closed | WriteResult::ClosedAfterWrite => {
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
    if let Some(&(conn_id, stream_id)) = st.h2_tunnels.get(&tunnel_id) {
        let peer_still_open = st
            .conns
            .get(conn_id)
            .and_then(|c| c.h2.as_ref())
            .is_some_and(|h2| h2.conn.is_connect_stream(stream_id));
        if graceful && peer_still_open {
            let ok = h2_write_data(server, st, conn_id, stream_id, &[], true, &[]);
            if ok {
                if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
                    h2.tunnel_local_done.insert(stream_id);
                }
            }
            return ok;
        }
        st.h2_tunnels.remove(&tunnel_id);
        if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
            h2.tunnel_local_done.remove(&stream_id);
            h2.tunnel_streams.remove(&stream_id);
            h2.pending_connect_events.remove(&stream_id);
            if !graceful {
                h2.flow_blocked.remove(&stream_id);
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                h2.conn.encode_rst(stream_id, &mut frame);
                let res = h2.emit(server, conn_id, &frame);
                st.restore_scratch_frame(frame);
                if res == WriteResult::Closed {
                    crate::dispatch_events::abort_conn_siblings(st, conn_id);
                    return false;
                }
                return true;
            }
        }
        return h2_write_data(server, st, conn_id, stream_id, &[], true, &[]);
    }
    let Some(conn) = st.conns.get_mut(tunnel_id) else {
        return false;
    };
    if !conn.tunnel {
        return false;
    }
    if graceful {
        // The handler finished writing; the peer may still send, and its EOF ends the tunnel.
        if server.shutdown_write(tunnel_id) == WriteResult::Closed {
            st.conns.remove(tunnel_id);
            return false;
        }
        return true;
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
