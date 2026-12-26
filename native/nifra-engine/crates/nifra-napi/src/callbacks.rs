//! `UvCallbacks` event-loop driver implementation for HTTP/1.1, HTTP/2, WebSocket, and CONNECT.

use super::*;

pub(crate) struct HttpUvCallbacks {
    pub(crate) shared: Rc<RefCell<UvHttpShared>>,
}

impl UvCallbacks for HttpUvCallbacks {
    fn on_h2_negotiated(&mut self, conn_id: u32) {
        let mut st = self.shared.borrow_mut();
        if st.http2_enabled {
            let cfg = st.h2_cfg;
            st.conn_meta
                .ensure(conn_id)
                .h2
                .get_or_insert_with(|| Box::new(H2Conn::new(cfg)));
        }
    }

    fn try_static(&mut self, conn_id: u32, bytes: &[u8], out: &mut Vec<u8>) -> bool {
        self.try_static_h1(conn_id, bytes, out)
    }

    fn on_data(&mut self, conn_id: u32, read_buf: &[u8], write_buf: &mut Vec<u8>) -> ConnAction {
        self.on_data_body(conn_id, read_buf, write_buf)
    }

    #[inline]
    fn has_turn_work(&self) -> bool {
        self.shared.borrow().batch_count > 0
    }

    fn take_queued_write_at(&mut self) -> Option<usize> {
        self.shared.borrow_mut().queued_write_at.take()
    }

    fn on_turn_end(&mut self) {
        invoke_on_batch_unlocked(&self.shared);
    }

    fn expire_requests(
        &mut self,
        conn_id: u32,
        now: std::time::Instant,
        out: &mut Vec<u8>,
    ) -> bool {
        let (close_conn, expired_streams) = {
            let mut st = self.shared.borrow_mut();
            // A streamed HTTP/1.1 body consumes each read, so the transport's own clock for an
            // unfinished request never runs; HTTP/2 times its streams itself, below.
            if let (Some(limit), Some(body)) = (
                st.h2_cfg.request_timeout,
                st.conn_meta
                    .get(conn_id)
                    .and_then(|slot| slot.h1_body_stream.as_ref()),
            ) {
                if now.saturating_duration_since(body.started) >= limit {
                    return true;
                }
            }
            let Some(h2) = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|slot| slot.h2.as_deref_mut())
            else {
                return false;
            };
            let (close_conn, expired_streams) = h2.drain_expired_streams(now, out);
            (h2.tick(now, out) || close_conn, expired_streams)
        };
        if !expired_streams.is_empty() {
            let mut st = self.shared.borrow_mut();
            for stream_id in expired_streams {
                let matching: Vec<u32> = st
                    .pending
                    .iter_connection(st.conn_meta.pending_head(conn_id))
                    .filter(|(_, p)| p.h2_stream_id() == Some(stream_id))
                    .map(|(id, _)| id)
                    .collect();
                for id in matching {
                    if st.remove_pending(id).is_some() {
                        st.pending_aborted.push(id);
                    }
                }
            }
        }
        close_conn
    }

    fn flush_aborted(&mut self) {
        let aborted = std::mem::take(&mut self.shared.borrow_mut().pending_aborted);
        if !aborted.is_empty() {
            notify_each(&self.shared, aborted, |st| st.on_aborted_ref);
        }
    }

    fn finished(&self, conn_id: u32) -> bool {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .and_then(|s| s.h2.as_deref())
            .is_some_and(H2Conn::shutdown_complete)
    }

    fn oldest_incomplete_head(&self, conn_id: u32) -> Option<std::time::Instant> {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .and_then(|s| s.h2.as_deref())
            .and_then(H2Conn::oldest_incomplete_head)
    }

    fn reads_http1(&self, conn_id: u32) -> bool {
        !self
            .shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .is_some_and(|s| s.ws.is_some() || s.h2.is_some() || s.h1_tunnel.is_some())
    }

    fn output_stalled_since(&self, conn_id: u32) -> Option<std::time::Instant> {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .and_then(|s| s.h2.as_deref())
            .and_then(H2Conn::output_stalled_since)
    }

    fn probe_idle(&self, conn_id: u32) -> bool {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .and_then(|s| s.ws.as_deref())
            .is_some_and(|ws| !ws.conn.close_sent() && !ws.awaiting_pong.replace(true))
    }

    fn unanswered_only(&self, conn_id: u32) -> bool {
        let st = self.shared.borrow();
        let mut any = false;
        for (_, request) in st.pending.iter() {
            if request.conn_id != conn_id {
                continue;
            }
            // A reply out with the worker pool was supplied: the grace limit is for handlers.
            let compressing = request
                .cold
                .as_ref()
                .is_some_and(|cold| cold.compression_ticket != 0);
            if request.streaming() || compressing {
                return false;
            }
            any = true;
        }
        any && !st.conn_meta.get(conn_id).is_some_and(|s| s.h2.is_some())
    }

    fn has_pending_requests(&self, conn_id: u32) -> bool {
        let st = self.shared.borrow();
        st.conn_meta.get(conn_id).is_some_and(conn_has_pending)
    }

    fn is_websocket(&self, conn_id: u32) -> bool {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .is_some_and(|s| s.ws.is_some() || s.h1_tunnel.is_some())
    }

    fn without_pending(&self, ids: Vec<u32>) -> Vec<u32> {
        let st = self.shared.borrow();
        ids.into_iter()
            .filter(|&id| !st.conn_meta.get(id).is_some_and(conn_has_pending))
            .collect()
    }

    fn on_read_end(&mut self, conn_id: u32) {
        let tunnel_id = self
            .shared
            .borrow_mut()
            .conn_meta
            .get_mut(conn_id)
            .and_then(|slot| {
                let tunnel = slot.h1_tunnel.as_mut()?;
                if std::mem::replace(&mut tunnel.peer_ended, true) {
                    return None;
                }
                Some(tunnel.id)
            });
        if let Some(id) = tunnel_id {
            notify_tunnel_eof(&self.shared, id);
        }
    }

    fn on_writable(&mut self, conn_id: u32) {
        let (mut req_ids, ws_drain, tunnel_drains) = {
            let mut st = self.shared.borrow_mut();
            let req_ids: Vec<u32> = if st.on_writable_ref.is_null() {
                Vec::new()
            } else {
                st.pending
                    .iter_connection(st.conn_meta.pending_head(conn_id))
                    .filter(|(_, p)| p.streaming())
                    .map(|(id, _)| id)
                    .collect()
            };
            let ws_drain = if !st.on_ws_drain_ref.is_null()
                && st.conn_meta.get(conn_id).is_some_and(|s| s.ws_sendable())
            {
                Some((st.raw_env, st.on_ws_drain_ref))
            } else {
                None
            };
            let mut tunnel_drains = Vec::new();
            if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                if let Some(tunnel) = slot.h1_tunnel.as_ref() {
                    tunnel_drains.push(tunnel.id);
                }
                for tunnel in slot.h2_tunnels.values_mut() {
                    let waiting = std::mem::take(&mut tunnel.waiting_socket);
                    if waiting && !tunnel.waiting_window {
                        tunnel_drains.push(tunnel.id);
                    }
                }
            }
            (req_ids, ws_drain, tunnel_drains)
        };
        req_ids.sort_unstable();
        notify_each(&self.shared, req_ids, |st| st.on_writable_ref);
        if let Some((raw_env, drain_ref)) = ws_drain {
            // SAFETY: `self.shared` is unborrowed and `raw_env`/`drain_ref` are live on the loop thread.
            unsafe { call_js_ws_drain(raw_env, drain_ref, conn_id) };
        }
        notify_each(&self.shared, tunnel_drains, |st| st.on_connect_drain_ref);
    }

    fn on_disconnect(&mut self, conn_id: u32) {
        let (aborted_ids, ws_closes, tunnel_ends) = {
            let mut st = self.shared.borrow_mut();
            let ids = st.disconnect_pending(conn_id);
            let (ws_h1, ws_h2, tunnels) = st.conn_meta.clear_conn(conn_id);
            for tid in &tunnels {
                st.tunnel_map.remove(tid);
            }
            let mut closes = Vec::new();
            if let Some(mut ws) = ws_h1 {
                let topics = std::mem::take(&mut ws.topics);
                unsubscribe_all_ws_topics(&mut st, conn_id, topics);
                if !ws.close_emitted {
                    // No Close came back, whatever this side had sent (RFC 6455 section 7.1.5).
                    closes.push((conn_id, 1006u16, String::new()));
                }
            }
            for (socket_id, mut ws) in ws_h2 {
                st.h2_ws_map.remove(&socket_id);
                let topics = std::mem::take(&mut ws.topics);
                unsubscribe_all_ws_topics(&mut st, socket_id, topics);
                if !ws.close_emitted {
                    closes.push((socket_id, 1006u16, String::new()));
                }
            }
            st.h2_cork_conns.retain(|_, (cid, _)| *cid != conn_id);
            (ids, closes, tunnels)
        };
        notify_each(&self.shared, aborted_ids, |st| st.on_aborted_ref);
        for (socket_id, code, reason) in ws_closes {
            // Read after those calls: a handler may have stopped the server and dropped it.
            let (raw_env, ws_close_ref) = {
                let st = self.shared.borrow();
                (st.raw_env, st.on_ws_close_ref)
            };
            // SAFETY: `self.shared` is unborrowed and `raw_env`/`ws_close_ref` are live on the loop thread.
            unsafe { call_js_ws_close(raw_env, ws_close_ref, socket_id, code, &reason) };
        }
        for tunnel_id in tunnel_ends {
            let (raw_env, end_ref) = {
                let st = self.shared.borrow();
                (st.raw_env, st.on_connect_end_ref)
            };
            if !end_ref.is_null() {
                // SAFETY: `self.shared` is unborrowed and `raw_env`/`end_ref` are live on the loop thread.
                unsafe { call_js_u32(raw_env, end_ref, tunnel_id) };
            }
        }
    }
}
