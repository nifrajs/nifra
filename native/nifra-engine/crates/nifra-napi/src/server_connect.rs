//! HTTP/1.1 & HTTP/2 CONNECT tunnel lifecycle and flow-control methods.

use super::*;

impl UvHttpServer {
    pub(super) fn impl_take_connect_head(&self, req_id: u32) -> Buffer {
        let mut st = self.shared.borrow_mut();
        let Some(pending) = st.pending.get_mut(req_id).filter(|req| req.is_connect()) else {
            return Buffer::from(Vec::new());
        };
        let head = if pending.h2_stream_id().is_some() {
            pending
                .cold
                .as_mut()
                .and_then(|cold| cold.body.take())
                .unwrap_or_default()
        } else {
            let conn_id = pending.conn_id;
            st.conn_meta
                .get_mut(conn_id)
                .map(|slot| std::mem::take(&mut slot.h1_connect_head))
                .unwrap_or_default()
        };
        Buffer::from(head)
    }

    /// Accept a pending HTTP/1.1 or HTTP/2 `CONNECT` request as a bidirectional byte tunnel.
    ///
    /// Passing `status = Some(0)` for an HTTP/1.1 tunnel skips emitting the default status line so
    /// a handler that writes its own `HTTP/1.x ...` response head does not produce two status lines.
    pub(super) fn impl_accept_connect(
        &self,
        req_id: u32,
        status: Option<u16>,
        flat_headers: Option<Vec<String>>,
    ) -> Option<ConnectAcceptResult> {
        let skip_h1_head = status == Some(0);
        let code = status.unwrap_or(200);
        if !skip_h1_head && !(200..=299).contains(&code) {
            return None;
        }
        let hdr_vec = flat_headers.unwrap_or_default();
        if !hdr_vec.len().is_multiple_of(2) {
            return None;
        }
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return None;
        }
        let (conn_id, h2_stream_id, is_connect) = {
            let p = st.pending.get(req_id)?;
            (p.conn_id, p.h2_stream_id(), p.is_connect())
        };
        if !is_connect || (skip_h1_head && h2_stream_id.is_some()) {
            return None;
        }
        if h2_stream_id.is_none() {
            let owed_earlier = st.conn_meta.get(conn_id).is_some_and(|slot| {
                (slot.h1_head != 0 && slot.h1_head != req_id)
                    || slot
                        .h1_overflow
                        .as_ref()
                        .is_some_and(|o| o.queue.iter().any(|&queued| queued != req_id))
            });
            if owed_earlier {
                return None;
            }
        }
        let accepted = if skip_h1_head {
            true
        } else {
            let mut frame = std::mem::take(&mut st.scratch_frame);
            frame.clear();
            let written = with_flat_header_pairs(&hdr_vec, |pairs| match h2_stream_id {
                Some(stream_id) => st
                    .conn_meta
                    .get_mut(conn_id)
                    .and_then(|slot| slot.h2.as_mut())
                    .is_some_and(|h2| {
                        h2.write_connect_response(stream_id, code, pairs, &mut frame)
                    }),
                None => nifra_http::write_connect_response_head(&mut frame, code, pairs),
            });
            let ok =
                written && self.server.write_to_conn(conn_id, &frame, false) != WriteResult::Closed;
            st.scratch_frame = frame;
            ok
        };
        if !accepted {
            return None;
        }

        let h1_head = if h2_stream_id.is_none() {
            st.conn_meta
                .get_mut(conn_id)
                .map(|slot| std::mem::take(&mut slot.h1_connect_head))
        } else {
            None
        };
        let mut pending = st.remove_pending(req_id)?;
        st.tunnel_seq = st.tunnel_seq.wrapping_add(1).max(1);
        let tunnel_id = st.tunnel_seq;
        let slot = st.conn_meta.get_mut(conn_id)?;
        let (head, peer_ended, loc) = if let Some(stream_id) = h2_stream_id {
            let head = pending
                .cold
                .as_mut()
                .and_then(|cold| cold.body.take())
                .unwrap_or_default();
            let peer_ended = pending
                .cold
                .as_ref()
                .is_some_and(|cold| cold.connect_peer_ended);
            slot.h2_tunnels.insert(
                stream_id,
                ConnectTunnel {
                    id: tunnel_id,
                    peer_ended,
                    ..Default::default()
                },
            );
            (head, peer_ended, TunnelLoc::H2 { conn_id, stream_id })
        } else {
            let peer_ended = self.server.has_read_ended(conn_id);
            slot.h1_head = 0;
            slot.h1_overflow = None;
            slot.h1_tunnel = Some(ConnectTunnel {
                id: tunnel_id,
                peer_ended,
                ..Default::default()
            });
            self.server.set_read_paused(conn_id, false);
            (
                h1_head.unwrap_or_default(),
                peer_ended,
                TunnelLoc::H1 { conn_id },
            )
        };
        st.tunnel_map.insert(tunnel_id, loc);
        Some(ConnectAcceptResult {
            tunnel_id,
            head: Buffer::from(head),
            peer_ended,
        })
    }

    /// Write raw bytes to an accepted `CONNECT` tunnel (`1` written, `0` backpressured, `-1` closed).
    pub(super) fn impl_tunnel_write(&self, tunnel_id: u32, chunk: Buffer) -> i32 {
        let mut st = self.shared.borrow_mut();
        let Some(&loc) = st.tunnel_map.get(&tunnel_id) else {
            return -1;
        };
        match loc {
            TunnelLoc::H1 { conn_id } => match self.server.write_to_conn(conn_id, &chunk, false) {
                WriteResult::Written => 1,
                WriteResult::Backpressured => 0,
                WriteResult::Closed => -1,
            },
            TunnelLoc::H2 { conn_id, stream_id } => {
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                let Some((h2, tunnel)) = st.conn_meta.get_mut(conn_id).and_then(|slot| {
                    Some((slot.h2.as_mut()?, slot.h2_tunnels.get_mut(&stream_id)?))
                }) else {
                    st.scratch_frame = frame;
                    return -1;
                };
                let room = h2.write_stream_data(stream_id, &chunk, false, &mut frame);
                let res = self.server.write_to_conn(conn_id, &frame, false);
                tunnel.waiting_window = !room;
                tunnel.waiting_socket = res == WriteResult::Backpressured;
                st.scratch_frame = frame;
                match res {
                    WriteResult::Closed => -1,
                    WriteResult::Backpressured => 0,
                    WriteResult::Written => i32::from(room),
                }
            }
        }
    }

    /// Half-close / finish writing on an accepted `CONNECT` tunnel.
    pub(super) fn impl_tunnel_end(&self, tunnel_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(loc) = st.tunnel_map.get(&tunnel_id).copied() else {
            return false;
        };
        match loc {
            TunnelLoc::H1 { conn_id } => {
                let peer_open = st
                    .conn_meta
                    .get_mut(conn_id)
                    .and_then(|slot| slot.h1_tunnel.as_mut())
                    .is_some_and(|tunnel| {
                        tunnel.local_ended = true;
                        !tunnel.peer_ended
                    });
                if peer_open {
                    // The peer may still be sending: end only our side.
                    self.server.half_close(conn_id);
                } else {
                    // `Closed` here is the clean finish of an already drained connection.
                    let _ = self.server.write_to_conn(conn_id, &[], true);
                }
                true
            }
            TunnelLoc::H2 { conn_id, stream_id } => {
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                let mut retire = false;
                if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    if let Some(tunnel) = slot.h2_tunnels.get_mut(&stream_id) {
                        tunnel.local_ended = true;
                        retire = tunnel.peer_ended;
                    }
                    if let Some(h2) = slot.h2.as_mut() {
                        h2.write_stream_data(stream_id, &[], true, &mut frame);
                    }
                    if retire {
                        slot.h2_tunnels.remove(&stream_id);
                    }
                }
                if retire {
                    st.tunnel_map.remove(&tunnel_id);
                }
                let result = self.server.write_to_conn(conn_id, &frame, false);
                st.scratch_frame = frame;
                result != WriteResult::Closed
            }
        }
    }

    /// Abruptly close / reset an accepted `CONNECT` tunnel.
    pub(super) fn impl_tunnel_destroy(&self, tunnel_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(loc) = st.tunnel_map.remove(&tunnel_id) else {
            return false;
        };
        match loc {
            TunnelLoc::H1 { conn_id } => {
                if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    slot.h1_tunnel = None;
                }
                self.server.close_conn(conn_id);
                true
            }
            TunnelLoc::H2 { conn_id, stream_id } => {
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    slot.h2_tunnels.remove(&stream_id);
                    if let Some(h2) = slot.h2.as_deref_mut() {
                        h2.reset_stream(stream_id, 0x8, &mut frame);
                        let _ = self.server.write_to_conn(conn_id, &frame, false);
                    }
                }
                st.scratch_frame = frame;
                true
            }
        }
    }

    pub(super) fn impl_tunnel_pause(&self, tunnel_id: u32) -> bool {
        self.set_tunnel_paused(tunnel_id, true)
    }

    pub(super) fn impl_tunnel_resume(&self, tunnel_id: u32) -> bool {
        self.set_tunnel_paused(tunnel_id, false)
    }
}
