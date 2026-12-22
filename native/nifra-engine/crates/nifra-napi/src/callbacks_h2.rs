//! Inbound HTTP/2 frame processing, stream events, and flow-control notifications.

use super::callbacks::HttpUvCallbacks;
use super::*;

impl HttpUvCallbacks {
    /// Active HTTP/2 connection: feed frames, dispatch events, and notify writable streams.
    pub(super) fn on_h2_data(
        &self,
        conn_id: u32,
        read_buf: &[u8],
        write_buf: &mut Vec<u8>,
    ) -> ConnAction {
        let feed = {
            let mut st = self.shared.borrow_mut();
            let Some(h2) = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|s| s.h2.as_deref_mut())
            else {
                return ConnAction::CloseNow;
            };
            h2.feed(read_buf, write_buf)
        };
        for event in feed.events {
            match event {
                H2Event::Request(req) => self.on_h2_request(conn_id, req, write_buf),
                H2Event::StreamData {
                    stream_id,
                    data,
                    end_stream,
                } => self.on_h2_stream_data(conn_id, stream_id, data, end_stream, write_buf),
                H2Event::StreamTrailers {
                    stream_id,
                    trailers,
                } => self.on_h2_stream_trailers(conn_id, stream_id, trailers),
                H2Event::StreamReset(stream_id) => self.on_h2_stream_reset(conn_id, stream_id),
                H2Event::GoAway => {}
            }
        }
        self.notify_h2_writable(conn_id, feed.writable);
        if feed.close_after_write {
            // The peer may still be sending; closing over unread frames can lose the GOAWAY.
            self.shared
                .borrow_mut()
                .conn_meta
                .ensure(conn_id)
                .refuse_input = true;
            ConnAction::Refuse {
                consumed: feed.consumed,
            }
        } else {
            ConnAction::Continue {
                consumed: feed.consumed,
            }
        }
    }

    fn on_h2_request(&self, conn_id: u32, req: nifra_http::h2::H2Request, write_buf: &mut Vec<u8>) {
        let inline_body = !req.streaming_body
            && !req.is_ws_upgrade
            && req.body.len() <= nifra_http::abi::INLINE_BODY_MAX;
        let ct_len = h2_header(&req, "content-type").map_or(0, str::len);
        let host_len = h2_header(&req, "host").map_or(0, str::len);
        let needed = req.path.len()
            + req.query.len()
            + ct_len
            + host_len
            + if inline_body { req.body.len() } else { 0 };
        if !has_batch_room(&self.shared.borrow(), needed) {
            invoke_on_batch_unlocked(&self.shared);
        }
        let is_streaming = req.streaming_body;
        let stream_id = req.stream_id;
        let mut st = self.shared.borrow_mut();
        if !pack_h2_into_shared(&mut st, conn_id, req) {
            if let Some(conn) = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|s| s.h2.as_deref_mut())
            {
                // INTERNAL_ERROR: this request did not fit the bridge's batch.
                conn.reset_stream(stream_id, 0x2, write_buf);
            }
        } else if is_streaming {
            drop(st);
            invoke_on_batch_unlocked(&self.shared);
        }
    }

    fn on_h2_stream_data(
        &self,
        conn_id: u32,
        stream_id: u32,
        data: Vec<u8>,
        end_stream: bool,
        write_buf: &mut Vec<u8>,
    ) {
        // Ensure any RequestHead already packed for this stream has reached JS first.
        if self.shared.borrow().batch_count > 0 {
            invoke_on_batch_unlocked(&self.shared);
        }
        let ws_feed = {
            let mut st = self.shared.borrow_mut();
            let UvHttpShared {
                ref mut conn_meta,
                raw_env,
                on_ws_message_ref,
                on_ws_close_ref,
                ..
            } = *st;
            if let Some(slot) = conn_meta.get_mut(conn_id) {
                if let Some((socket_id, ws)) = slot.h2_ws.get_mut(&stream_id) {
                    let socket_id = *socket_id;
                    ws.awaiting_pong.set(false);
                    let mut out_ws = Vec::new();
                    let ws_res = ws.conn.feed_buffered(&data, &mut out_ws);
                    let mut cut = false;
                    if !out_ws.is_empty() {
                        if let Some(h2) = slot.h2.as_deref_mut() {
                            cut = !h2.write_reply(
                                stream_id,
                                &out_ws,
                                ws_res.close_after_write,
                                write_buf,
                            );
                        }
                    }
                    if ws_res
                        .events
                        .iter()
                        .any(|e| matches!(e, WsEvent::Close { .. }))
                    {
                        ws.close_emitted = true;
                    }
                    Some((
                        socket_id,
                        raw_env,
                        on_ws_message_ref,
                        on_ws_close_ref,
                        ws_res,
                        end_stream,
                        cut,
                    ))
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some((socket_id, raw_env, msg_ref, close_ref, ws_res, stream_end, cut)) = ws_feed {
            for ev in &ws_res.events {
                match ev {
                    // SAFETY: `self.shared` is unborrowed and `raw_env`/`msg_ref` are live on the loop thread.
                    WsEvent::Text(_) | WsEvent::Binary(_) => unsafe {
                        call_js_ws_message(raw_env, msg_ref, socket_id, ev);
                    },
                    // SAFETY: `self.shared` borrow ends before invoking JS with live `raw_env`/`close_ref`.
                    WsEvent::Close { code, reason } => unsafe {
                        let mut st = self.shared.borrow_mut();
                        let _ = remove_h2_ws_stream(&mut st, conn_id, stream_id, socket_id);
                        drop(st);
                        call_js_ws_close(raw_env, close_ref, socket_id, *code, reason);
                    },
                }
            }
            if cut || (stream_end && !ws_res.close_after_write) {
                let ungraceful = {
                    let mut st = self.shared.borrow_mut();
                    let ungraceful = remove_h2_ws_stream(&mut st, conn_id, stream_id, socket_id)
                        .is_some_and(|removed| !removed.close_emitted);
                    if ungraceful && !cut {
                        if let Some(h2) = st
                            .conn_meta
                            .get_mut(conn_id)
                            .and_then(|s| s.h2.as_deref_mut())
                        {
                            h2.write_stream_data(stream_id, &[], true, write_buf);
                        }
                    }
                    ungraceful
                };
                if ungraceful {
                    // SAFETY: `self.shared` is unborrowed and `raw_env`/`close_ref` are live on the loop thread.
                    unsafe {
                        call_js_ws_close(raw_env, close_ref, socket_id, 1006, "");
                    }
                }
            }
            return;
        }

        // The peer's END_STREAM closes only its sending direction.
        let tunnel_data = {
            let mut st = self.shared.borrow_mut();
            let active = st.conn_meta.get_mut(conn_id).and_then(|slot| {
                let tunnel = slot.h2_tunnels.get_mut(&stream_id)?;
                tunnel.peer_ended |= end_stream;
                let (id, ended) = (tunnel.id, tunnel.peer_ended && tunnel.local_ended);
                if ended {
                    slot.h2_tunnels.remove(&stream_id);
                }
                Some((id, ended))
            });
            if let Some((id, ended)) = active {
                if ended {
                    st.tunnel_map.remove(&id);
                }
                Some((id, st.raw_env, st.on_connect_data_ref))
            } else {
                let pending_head = st.conn_meta.pending_head(conn_id);
                let request = st
                    .pending
                    .iter_connection(pending_head)
                    .find(|(_, p)| p.is_connect() && p.h2_stream_id() == Some(stream_id))
                    .map(|(id, _)| id);
                if let Some(id) = request {
                    const MAX_PENDING_CONNECT_FRAMES: u16 = 64;
                    let cap = st.limits.max_body_size.max(64 * 1024);
                    if let Some(request) = st.pending.get_mut(id) {
                        let cold = request.cold.get_or_insert_with(Default::default);
                        cold.connect_peer_ended |= end_stream;
                        if !data.is_empty() {
                            cold.connect_pending_frames =
                                cold.connect_pending_frames.saturating_add(1);
                        }
                        let body = cold.body.get_or_insert_with(Vec::new);
                        if (!data.is_empty()
                            && cold.connect_pending_frames > MAX_PENDING_CONNECT_FRAMES)
                            || data.len() > cap.saturating_sub(body.len())
                        {
                            if let Some(h2) = st
                                .conn_meta
                                .get_mut(conn_id)
                                .and_then(|slot| slot.h2.as_mut())
                            {
                                h2.reset_stream(stream_id, 0xb, write_buf);
                            }
                            if st.batch_req_ids.contains(&id) {
                                st.reset_in_batch.push((id, conn_id, stream_id));
                            } else {
                                st.remove_pending(id);
                                drop(st);
                                notify_each(&self.shared, vec![id], |st| st.on_aborted_ref);
                            }
                        } else {
                            body.extend_from_slice(&data);
                        }
                    }
                    return;
                }
                None
            }
        };
        if let Some((id, env, data_ref)) = tunnel_data {
            if !data.is_empty() {
                // SAFETY: `self.shared` is unborrowed and `env`/`data_ref` are live on the loop thread.
                unsafe { call_js_connect_data(env, data_ref, id, &data) };
            }
            if end_stream {
                notify_tunnel_eof(&self.shared, id);
            }
            return;
        }

        // Regular HTTP/2 streaming request body chunk.
        let target = {
            let st = self.shared.borrow();
            let req_id = st
                .pending
                .iter_connection(st.conn_meta.pending_head(conn_id))
                .find(|(_, p)| p.h2_stream_id() == Some(stream_id))
                .map(|(id, _)| id);
            req_id.map(|id| (id, st.raw_env, st.on_req_body_ref))
        };
        if let Some((req_id, raw_env, body_ref)) = target {
            // SAFETY: `self.shared` is unborrowed and `raw_env`/`body_ref` are live on the loop thread.
            unsafe { call_js_req_body(raw_env, body_ref, req_id, &data, end_stream) };
        }
    }

    fn on_h2_stream_trailers(&self, conn_id: u32, stream_id: u32, trailers: Vec<(String, String)>) {
        if trailers.is_empty() {
            return;
        }
        let mut st = self.shared.borrow_mut();
        let pending_head = st.conn_meta.pending_head(conn_id);
        let req_id = st
            .pending
            .iter_connection(pending_head)
            .find(|(_, p)| p.h2_stream_id() == Some(stream_id))
            .map(|(id, _)| id);
        if let Some(req_id) = req_id {
            if let Some(pending) = st.pending.get_mut(req_id) {
                pending.cold.get_or_insert_with(Default::default).trailers = Some(trailers);
            }
        }
    }

    fn on_h2_stream_reset(&self, conn_id: u32, stream_id: u32) {
        let (aborted, ws_closed, tunnel_closed) = {
            let mut st = self.shared.borrow_mut();
            let ids: Vec<u32> = st
                .pending
                .iter()
                .filter(|(_, p)| p.conn_id == conn_id && p.h2_stream_id() == Some(stream_id))
                .map(|(id, _)| id)
                .collect();
            let mut aborted = Vec::with_capacity(ids.len());
            for id in ids {
                if st.batch_req_ids.contains(&id) {
                    st.reset_in_batch.push((id, conn_id, stream_id));
                } else {
                    st.remove_pending(id);
                    aborted.push(id);
                }
            }
            let ws_closed = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|s| s.h2_ws.remove(&stream_id))
                .and_then(|(socket_id, mut ws)| {
                    st.h2_ws_map.remove(&socket_id);
                    let topics = std::mem::take(&mut ws.topics);
                    unsubscribe_all_ws_topics(&mut st, socket_id, topics);
                    (!ws.close_emitted).then_some((socket_id, st.raw_env, st.on_ws_close_ref))
                });
            let tunnel_closed = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|s| s.h2_tunnels.remove(&stream_id))
                .map(|tunnel| {
                    st.tunnel_map.remove(&tunnel.id);
                    (tunnel.id, st.raw_env, st.on_connect_end_ref)
                });
            (aborted, ws_closed, tunnel_closed)
        };
        notify_each(&self.shared, aborted, |st| st.on_aborted_ref);
        if let Some((socket_id, raw_env, close_ref)) = ws_closed {
            // SAFETY: `self.shared` is unborrowed and `raw_env`/`close_ref` are live on the loop thread.
            unsafe { call_js_ws_close(raw_env, close_ref, socket_id, 1006, "") };
        }
        if let Some((tunnel_id, raw_env, end_ref)) = tunnel_closed {
            if !end_ref.is_null() {
                // SAFETY: `self.shared` is unborrowed and `raw_env`/`end_ref` are live on the loop thread.
                unsafe { call_js_u32(raw_env, end_ref, tunnel_id) };
            }
        }
    }

    fn notify_h2_writable(&self, conn_id: u32, writable: Vec<u32>) {
        for stream_id in writable {
            let (ids, drain_ws, drain_tunnel) = {
                let mut st = self.shared.borrow_mut();
                let ids: Vec<u32> = st
                    .pending
                    .iter()
                    .filter(|(_, p)| {
                        p.conn_id == conn_id && p.h2_stream_id() == Some(stream_id) && p.streaming()
                    })
                    .map(|(id, _)| id)
                    .collect();
                let drain_ws = st
                    .conn_meta
                    .get(conn_id)
                    .and_then(|s| s.h2_ws.get(&stream_id))
                    .map(|(socket_id, _)| (*socket_id, st.raw_env, st.on_ws_drain_ref));
                let drain_tunnel = st
                    .conn_meta
                    .get_mut(conn_id)
                    .and_then(|slot| slot.h2_tunnels.get_mut(&stream_id))
                    .and_then(|tunnel| {
                        let was_waiting = std::mem::take(&mut tunnel.waiting_window);
                        (was_waiting && !tunnel.waiting_socket).then_some(tunnel.id)
                    });
                (ids, drain_ws, drain_tunnel)
            };
            notify_each(&self.shared, ids, |st| st.on_writable_ref);
            if let Some((socket_id, raw_env, drain_ref)) = drain_ws {
                // SAFETY: `self.shared` is unborrowed and `raw_env`/`drain_ref` are live on the loop thread.
                unsafe { call_js_ws_drain(raw_env, drain_ref, socket_id) };
            }
            if let Some(id) = drain_tunnel {
                notify_each(&self.shared, vec![id], |st| st.on_connect_drain_ref);
            }
        }
    }
}
