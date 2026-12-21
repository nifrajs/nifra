//! `UvCallbacks` event-loop driver implementation for HTTP/1.1, HTTP/2, WebSocket, and CONNECT.

use super::*;

pub(crate) struct HttpUvCallbacks {
    pub(crate) shared: Rc<RefCell<UvHttpShared>>,
}

impl HttpUvCallbacks {
    fn on_data_body(
        &mut self,
        conn_id: u32,
        read_buf: &[u8],
        write_buf: &mut Vec<u8>,
    ) -> ConnAction {
        #[cfg(feature = "fault-injection")]
        assert!(!read_buf.starts_with(b"PANIC "), "injected fault");
        let mut st = self.shared.borrow_mut();
        let mut consumed = 0usize;
        let mut resume = ChunkResume::default();
        let maybe_h2_preface = read_buf.first() == Some(&b'P')
            && (read_buf.len() == 1 || read_buf.get(1) == Some(&b'R'));
        let check_special = match st.conn_meta.get_mut(conn_id) {
            Some(slot) => {
                if slot.is_special_mode() || maybe_h2_preface {
                    true
                } else {
                    if let Some(r) = slot.chunk_resume.take() {
                        resume = *r;
                    }
                    false
                }
            }
            None => maybe_h2_preface,
        };

        if check_special {
            if st.conn_meta.get(conn_id).is_some_and(|s| s.refuse_input) {
                return ConnAction::Continue {
                    consumed: read_buf.len(),
                };
            }

            // If this connection has already upgraded to WebSocket, decode RFC 6455 frames directly.
            if let Some(ws) = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|s| s.ws.as_deref_mut())
            {
                ws.awaiting_pong.set(false);
                let feed = ws.conn.feed(read_buf, write_buf);
                let has_close = feed
                    .events
                    .iter()
                    .any(|e| matches!(e, WsEvent::Close { .. }));
                if has_close {
                    ws.close_emitted = true;
                }
                drop(st);
                for event in &feed.events {
                    let (raw_env, msg_ref, close_ref) = {
                        let st = self.shared.borrow();
                        (st.raw_env, st.on_ws_message_ref, st.on_ws_close_ref)
                    };
                    match event {
                        // SAFETY: `self.shared` is unborrowed and `raw_env`/`msg_ref` are live on the loop thread.
                        WsEvent::Text(_) | WsEvent::Binary(_) => unsafe {
                            call_js_ws_message(raw_env, msg_ref, conn_id, event);
                        },
                        // SAFETY: `self.shared` borrow ends before invoking JS with live `raw_env`/`close_ref`.
                        WsEvent::Close { code, reason } => unsafe {
                            let topics = {
                                let mut st = self.shared.borrow_mut();
                                st.conn_meta
                                    .get_mut(conn_id)
                                    .and_then(|s| s.ws.as_deref_mut())
                                    .map(|w| std::mem::take(&mut w.topics))
                                    .unwrap_or_default()
                            };
                            if !topics.is_empty() {
                                unsubscribe_all_ws_topics(
                                    &mut self.shared.borrow_mut(),
                                    conn_id,
                                    topics,
                                );
                            }
                            call_js_ws_close(raw_env, close_ref, conn_id, *code, reason);
                        },
                    }
                }
                return if feed.close_after_write {
                    ConnAction::CloseAfterWrite {
                        consumed: feed.consumed,
                    }
                } else {
                    ConnAction::Continue {
                        consumed: feed.consumed,
                    }
                };
            }

            // Active HTTP/1.1 CONNECT tunnel: forward raw socket bytes directly to JS.
            if let Some(tunnel_id) = st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h1_tunnel.as_ref().map(|t| t.id))
            {
                let raw_env = st.raw_env;
                let data_ref = st.on_connect_data_ref;
                drop(st);
                // SAFETY: `st` was dropped above and `raw_env`/`data_ref` are live on the loop thread.
                unsafe { call_js_connect_data(raw_env, data_ref, tunnel_id, read_buf) };
                return ConnAction::Continue {
                    consumed: read_buf.len(),
                };
            }

            // Pending HTTP/1.1 CONNECT awaiting JS accept/reject: hold extra tunnel bytes instead of parsing HTTP.
            if st
                .conn_meta
                .get(conn_id)
                .is_some_and(|s| s.h1_connect_pending)
            {
                let max_head = st.limits.max_body_size.max(64 * 1024);
                if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    let avail = max_head.saturating_sub(slot.h1_connect_head.len());
                    if read_buf.len() > avail {
                        return ConnAction::CloseNow;
                    }
                    slot.h1_connect_head.extend_from_slice(read_buf);
                }
                return ConnAction::Continue {
                    consumed: read_buf.len(),
                };
            }

            // Check HTTP/2 (existing H2 connection or incoming client preface when http2 is enabled).
            let h2_mode = if st.conn_meta.get(conn_id).is_some_and(|s| s.h2.is_some()) {
                1u8 // active H2
            } else if st.http2_enabled {
                if read_buf.starts_with(CLIENT_PREFACE) {
                    let cfg = st.h2_cfg;
                    st.conn_meta.ensure(conn_id).h2 = Some(Box::new(H2Conn::new(cfg)));
                    1u8
                } else if read_buf.len() < CLIENT_PREFACE.len()
                    && CLIENT_PREFACE.starts_with(read_buf)
                {
                    2u8 // partial H2 preface, wait for more bytes
                } else {
                    0u8
                }
            } else if read_buf.starts_with(b"PRI * HTTP/2.0") {
                3u8 // H2 disabled: refuse H2 preface immediately
            } else {
                0u8
            };
            if h2_mode == 2 {
                return ConnAction::Continue { consumed: 0 };
            }
            if h2_mode == 3 {
                // RFC 9113 section 3.3: a server without prior-knowledge HTTP/2 answers the preface as the
                // HTTP/1.1 request it looks like, with a 505, so the client sees a refusal and not a hang-up.
                write_buffered_response(
                    write_buf,
                    505,
                    &[("content-type", "text/plain"), ("connection", "close")],
                    Some(b"HTTP/2 is not enabled"),
                );
                return ConnAction::CloseAfterWrite {
                    consumed: read_buf.len(),
                };
            }
            if h2_mode == 1 {
                let Some(h2) = st
                    .conn_meta
                    .get_mut(conn_id)
                    .and_then(|s| s.h2.as_deref_mut())
                else {
                    return ConnAction::CloseNow;
                };
                let feed = h2.feed(read_buf, write_buf);
                drop(st);
                for event in feed.events {
                    match event {
                        H2Event::Request(req) => {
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
                        H2Event::StreamData {
                            stream_id,
                            data,
                            end_stream,
                        } => {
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
                                        let ws_res = ws.conn.feed(&data, &mut out_ws);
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
                            if let Some((
                                socket_id,
                                raw_env,
                                msg_ref,
                                close_ref,
                                ws_res,
                                stream_end,
                                cut,
                            )) = ws_feed
                            {
                                for ev in &ws_res.events {
                                    match ev {
                                        // SAFETY: `self.shared` is unborrowed and `raw_env`/`msg_ref` are live on the loop thread.
                                        WsEvent::Text(_) | WsEvent::Binary(_) => unsafe {
                                            call_js_ws_message(raw_env, msg_ref, socket_id, ev);
                                        },
                                        // SAFETY: `self.shared` borrow ends before invoking JS with live `raw_env`/`close_ref`.
                                        WsEvent::Close { code, reason } => unsafe {
                                            let mut st = self.shared.borrow_mut();
                                            let _ = remove_h2_ws_stream(
                                                &mut st, conn_id, stream_id, socket_id,
                                            );
                                            drop(st);
                                            call_js_ws_close(
                                                raw_env, close_ref, socket_id, *code, reason,
                                            );
                                        },
                                    }
                                }
                                if cut || (stream_end && !ws_res.close_after_write) {
                                    let ungraceful = {
                                        let mut st = self.shared.borrow_mut();
                                        remove_h2_ws_stream(&mut st, conn_id, stream_id, socket_id)
                                            .is_some_and(|removed| !removed.close_emitted)
                                    };
                                    if ungraceful {
                                        // SAFETY: `self.shared` is unborrowed and `raw_env`/`close_ref` are live on the loop thread.
                                        unsafe {
                                            call_js_ws_close(
                                                raw_env, close_ref, socket_id, 1006, "",
                                            );
                                        }
                                    }
                                }
                                continue;
                            }

                            // The peer's END_STREAM closes only its sending direction.
                            let tunnel_data = {
                                let mut st = self.shared.borrow_mut();
                                let active = st.conn_meta.get_mut(conn_id).and_then(|slot| {
                                    let tunnel = slot.h2_tunnels.get_mut(&stream_id)?;
                                    tunnel.peer_ended |= end_stream;
                                    let (id, ended) =
                                        (tunnel.id, tunnel.peer_ended && tunnel.local_ended);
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
                                        .find(|(_, p)| {
                                            p.is_connect() && p.h2_stream_id() == Some(stream_id)
                                        })
                                        .map(|(id, _)| id);
                                    if let Some(id) = request {
                                        let cap = st.limits.max_body_size.max(64 * 1024);
                                        if let Some(request) = st.pending.get_mut(id) {
                                            let cold =
                                                request.cold.get_or_insert_with(Default::default);
                                            cold.connect_peer_ended |= end_stream;
                                            let body = cold.body.get_or_insert_with(Vec::new);
                                            if data.len() > cap.saturating_sub(body.len()) {
                                                if let Some(h2) = st
                                                    .conn_meta
                                                    .get_mut(conn_id)
                                                    .and_then(|slot| slot.h2.as_mut())
                                                {
                                                    h2.reset_stream(stream_id, 0xb, write_buf);
                                                }
                                                if st.batch_req_ids.contains(&id) {
                                                    st.reset_in_batch
                                                        .push((id, conn_id, stream_id));
                                                } else {
                                                    st.remove_pending(id);
                                                    drop(st);
                                                    notify_each(&self.shared, vec![id], |st| {
                                                        st.on_aborted_ref
                                                    });
                                                }
                                            } else {
                                                body.extend_from_slice(&data);
                                            }
                                        }
                                        continue;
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
                                continue;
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
                                unsafe {
                                    call_js_req_body(raw_env, body_ref, req_id, &data, end_stream)
                                };
                            }
                        }
                        H2Event::StreamTrailers {
                            stream_id,
                            trailers,
                        } => {
                            if !trailers.is_empty() {
                                let mut st = self.shared.borrow_mut();
                                let pending_head = st.conn_meta.pending_head(conn_id);
                                let req_id = st
                                    .pending
                                    .iter_connection(pending_head)
                                    .find(|(_, p)| p.h2_stream_id() == Some(stream_id))
                                    .map(|(id, _)| id);
                                if let Some(req_id) = req_id {
                                    if let Some(pending) = st.pending.get_mut(req_id) {
                                        pending
                                            .cold
                                            .get_or_insert_with(Default::default)
                                            .trailers = Some(trailers);
                                    }
                                }
                            }
                        }
                        H2Event::StreamReset(stream_id) => {
                            let (aborted, ws_closed, tunnel_closed) = {
                                let mut st = self.shared.borrow_mut();
                                let ids: Vec<u32> = st
                                    .pending
                                    .iter()
                                    .filter(|(_, p)| {
                                        p.conn_id == conn_id && p.h2_stream_id() == Some(stream_id)
                                    })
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
                                        (!ws.close_emitted).then_some((
                                            socket_id,
                                            st.raw_env,
                                            st.on_ws_close_ref,
                                        ))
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
                                unsafe {
                                    call_js_ws_close(raw_env, close_ref, socket_id, 1006, "")
                                };
                            }
                            if let Some((tunnel_id, raw_env, end_ref)) = tunnel_closed {
                                if !end_ref.is_null() {
                                    // SAFETY: `self.shared` is unborrowed and `raw_env`/`end_ref` are live on the loop thread.
                                    unsafe { call_js_u32(raw_env, end_ref, tunnel_id) };
                                }
                            }
                        }
                        H2Event::GoAway => {}
                    }
                }
                // Streams whose response backlog drained after a WINDOW_UPDATE may write again.
                for stream_id in feed.writable {
                    let (ids, drain_ws, drain_tunnel) = {
                        let mut st = self.shared.borrow_mut();
                        let ids: Vec<u32> = st
                            .pending
                            .iter()
                            .filter(|(_, p)| {
                                p.conn_id == conn_id
                                    && p.h2_stream_id() == Some(stream_id)
                                    && p.streaming()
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
                return if feed.close_after_write {
                    // The peer may still be sending; closing over unread frames resets the connection
                    // and can lose the GOAWAY.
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
                };
            }

            let mut has_body_stream = false;
            if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                has_body_stream = slot.h1_body_stream.is_some();
                if !has_body_stream {
                    if let Some(r) = slot.chunk_resume.take() {
                        resume = *r;
                    }
                }
            }
            if has_body_stream {
                drop(st);
                match deliver_h1_body_stream(&self.shared, conn_id, read_buf) {
                    Ok((step_consumed, done)) => {
                        consumed += step_consumed;
                        if !done {
                            return ConnAction::Continue { consumed };
                        }
                        st = self.shared.borrow_mut();
                        if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                            if slot.refuse_input {
                                return ConnAction::Continue {
                                    consumed: read_buf.len(),
                                };
                            }
                            if let Some(r) = slot.chunk_resume.take() {
                                resume = *r;
                            }
                        }
                    }
                    Err(_) => {
                        return handle_h1_stream_body_error(
                            &self.shared,
                            conn_id,
                            write_buf,
                            read_buf.len(),
                        );
                    }
                }
            }
        }

        let mut close_after = false;
        let limits = st.limits;

        loop {
            if consumed >= read_buf.len() {
                break;
            }
            match parse_http1_resume(&read_buf[consumed..], limits, &mut resume) {
                Ok(ParseStatus::Complete(req)) => {
                    let has_h1_pending = if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                        if slot.continue_checked {
                            slot.continue_checked = false;
                        }
                        slot.has_h1_pending()
                    } else {
                        false
                    };
                    let req_head = &read_buf[consumed..consumed + req.head_len];
                    consumed += req.total_bytes;

                    // 1) Try native fast-path routes (zero JS crossing). A POST with browser origin
                    // metadata goes to the JS router so cross-site form checks run identically.
                    let mut parked = false;
                    let mut over_held = false;
                    let can_fast_get = !st.routes.is_empty()
                        && req.method_idx == 0
                        && !req.is_ws_upgrade
                        && !req.over_max_body;
                    let can_fast_post = !st.routes.is_empty()
                        && req.method_idx == 1
                        && !req.is_ws_upgrade
                        && !req.over_max_body
                        && req.body.is_empty()
                        && !req.browser_origin;
                    let fast_hit = if !can_fast_get && !can_fast_post {
                        false
                    } else if has_h1_pending {
                        let mut frame = Vec::new();
                        let matched = if can_fast_get {
                            st.routes.try_match_get(req.path, &mut frame)
                        } else {
                            st.routes.try_match_post(req.path, &mut frame)
                        };
                        if matched {
                            over_held =
                                park_behind_pending(&mut st, conn_id, frame, req.keep_alive);
                            parked = true;
                            true
                        } else {
                            false
                        }
                    } else if can_fast_get {
                        st.routes.try_match_get(req.path, write_buf)
                    } else {
                        st.routes.try_match_post(req.path, write_buf)
                    };
                    if over_held {
                        return ConnAction::CloseNow;
                    }
                    if fast_hit {
                        if resume.is_active() {
                            resume = ChunkResume::default();
                        }
                        if !req.keep_alive {
                            st.conn_meta.ensure(conn_id).refuse_input = true;
                            close_after = !parked;
                            break;
                        }
                        continue;
                    }

                    let body_slice = req.body.as_ref();
                    let inline_body = body_slice.len() <= nifra_http::abi::INLINE_BODY_MAX;
                    let needed = req.path.len()
                        + req.query.len()
                        + req.content_type.map_or(0, <[u8]>::len)
                        + req.host.filter(|h| h.is_ascii()).map_or(0, str::len)
                        + if inline_body { body_slice.len() } else { 0 };
                    if !has_batch_room(&st, needed) {
                        drop(st);
                        invoke_on_batch_unlocked(&self.shared);
                        st = self.shared.borrow_mut();
                    }

                    // Inline bodies live directly in `inData` (zero heap alloc); only spill > 64 KiB.
                    let saved_body = if inline_body || body_slice.is_empty() {
                        None
                    } else {
                        Some(body_slice.to_vec())
                    };
                    let saved_query = if req.is_ws_upgrade && !req.query.is_empty() {
                        Some(req.query.into())
                    } else {
                        None
                    };
                    let custom_method = if req.method_idx >= 7 {
                        Some(req.method.into())
                    } else {
                        None
                    };
                    let saved_trailers = if req.trailers.is_empty() {
                        None
                    } else {
                        Some(req.trailers.clone())
                    };
                    let cold = if saved_body.is_some()
                        || saved_query.is_some()
                        || custom_method.is_some()
                        || saved_trailers.is_some()
                    {
                        Some(Box::new(PendingCold {
                            compression_ticket: 0,
                            parsed_head: OnceCell::new(),
                            custom_method,
                            h2_stream_id: None,
                            h2_headers: None,
                            trailers: saved_trailers,
                            query: saved_query,
                            body: saved_body,
                            connect_peer_ended: false,
                        }))
                    } else {
                        None
                    };

                    // 2) Pack into zero-copy `inMeta` + `inData` and bump-allocate raw_head in `batch_heads`.
                    if st
                        .conn_meta
                        .get(conn_id)
                        .is_some_and(|s| s.h1_len() >= MAX_PIPELINED)
                    {
                        // A client that stacks this many unanswered requests is not reading.
                        return ConnAction::CloseNow;
                    }
                    let head_off = st.batch_heads.len() as u32;
                    st.batch_heads.extend_from_slice(req_head);
                    let raw_head = HeadStorage::BatchSlice {
                        off: head_off,
                        len: req_head.len() as u32,
                    };
                    let is_h1_connect = req.method == "CONNECT";
                    let mut pending =
                        PendingReq::new(conn_id, req.keep_alive && !is_h1_connect, raw_head, cold);
                    if req.http10 {
                        pending.flags |= PENDING_HTTP10;
                    }
                    if is_h1_connect {
                        pending.flags |= PENDING_CONNECT;
                    }
                    let req_id = st.insert_pending(pending);
                    if pack_into_shared(&mut st, req_id, &req) {
                        st.batch_req_ids.push(req_id);
                        st.conn_meta.ensure(conn_id).push_h1(req_id);
                    } else {
                        st.remove_pending(req_id);
                        st.batch_heads.truncate(head_off as usize);
                        let template = st.headers_too_large_tpl;
                        return refuse_request(
                            &mut st,
                            conn_id,
                            template,
                            b"Request Header Fields Too Large",
                            write_buf,
                            read_buf.len(),
                        );
                    }

                    if resume.is_active() {
                        resume = ChunkResume::default();
                    }
                    if is_h1_connect {
                        let max_head = st.limits.max_body_size.max(64 * 1024);
                        let slot = st.conn_meta.ensure(conn_id);
                        slot.h1_connect_pending = true;
                        slot.h1_connect_req_id = req_id;
                        if consumed < read_buf.len() {
                            let avail = max_head.saturating_sub(slot.h1_connect_head.len());
                            if read_buf.len() - consumed > avail {
                                return ConnAction::CloseNow;
                            }
                            slot.h1_connect_head
                                .extend_from_slice(&read_buf[consumed..]);
                            consumed = read_buf.len();
                        }
                        break;
                    }
                    if !req.keep_alive {
                        st.conn_meta.ensure(conn_id).refuse_input = true;
                        break;
                    }
                }
                Ok(ParseStatus::StreamHead(head)) => {
                    if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                        slot.continue_checked = false;
                    }
                    let req_head = &read_buf[consumed..consumed + head.head_len];
                    consumed += head.head_len;

                    if st
                        .conn_meta
                        .get(conn_id)
                        .is_some_and(|s| s.h1_len() >= MAX_PIPELINED)
                    {
                        return ConnAction::CloseNow;
                    }
                    let needed = head.path.len()
                        + head.query.len()
                        + head.content_type.map_or(0, <[u8]>::len)
                        + head.host.filter(|h| h.is_ascii()).map_or(0, str::len);
                    if !has_batch_room(&st, needed) {
                        drop(st);
                        invoke_on_batch_unlocked(&self.shared);
                        st = self.shared.borrow_mut();
                    }
                    let head_off = st.batch_heads.len() as u32;
                    st.batch_heads.extend_from_slice(req_head);
                    let raw_head = HeadStorage::BatchSlice {
                        off: head_off,
                        len: req_head.len() as u32,
                    };
                    let custom_method =
                        (head.method_idx >= 7).then(|| Box::<str>::from(head.method));
                    let cold = custom_method.map(|cm| {
                        Box::new(PendingCold {
                            custom_method: Some(cm),
                            ..PendingCold::default()
                        })
                    });
                    st.h1_stream_seq = st.h1_stream_seq.wrapping_add(1).max(1);
                    let stream_token = st.h1_stream_seq;
                    let mut pending = PendingReq::new(conn_id, head.keep_alive, raw_head, cold);
                    pending.stream_token = stream_token;
                    if head.http10 {
                        pending.flags |= PENDING_HTTP10;
                    }
                    let req_id = st.insert_pending(pending);
                    let keep_alive = head.keep_alive;
                    let is_chunked = head.is_chunked;
                    let cl = head.content_length;
                    if !pack_stream_head_into_shared(&mut st, req_id, &head) {
                        st.remove_pending(req_id);
                        st.batch_heads.truncate(head_off as usize);
                        let template = st.headers_too_large_tpl;
                        return refuse_request(
                            &mut st,
                            conn_id,
                            template,
                            b"Request Header Fields Too Large",
                            write_buf,
                            read_buf.len(),
                        );
                    }
                    if read_buf.len() == consumed {
                        if let Some(true) = awaits_continue(req_head) {
                            const CONTINUE: &[u8] = b"HTTP/1.1 100 Continue\r\n\r\n";
                            let slot = st.conn_meta.ensure(conn_id);
                            slot.continue_checked = true;
                            if !slot.has_h1_pending() {
                                write_buf.extend_from_slice(CONTINUE);
                            } else if park_behind_pending(&mut st, conn_id, CONTINUE.to_vec(), true)
                            {
                                st.remove_pending(req_id);
                                return ConnAction::CloseNow;
                            }
                        }
                    }
                    st.batch_req_ids.push(req_id);
                    st.conn_meta.ensure(conn_id).push_h1(req_id);
                    let decoder = if is_chunked {
                        H1BodyDecoder::chunked()
                    } else {
                        H1BodyDecoder::fixed(cl.unwrap_or(0))
                    };
                    st.conn_meta.ensure(conn_id).h1_body_stream = Some(H1StreamBody {
                        req_id,
                        token: stream_token,
                        decoder,
                        last: !keep_alive,
                        started: std::time::Instant::now(),
                    });
                    drop(st);
                    invoke_on_batch_unlocked(&self.shared);
                    match deliver_h1_body_stream(&self.shared, conn_id, &read_buf[consumed..]) {
                        Ok((step_consumed, done)) => {
                            consumed += step_consumed;
                            st = self.shared.borrow_mut();
                            if !done {
                                break;
                            }
                            if !keep_alive {
                                st.conn_meta.ensure(conn_id).refuse_input = true;
                                break;
                            }
                        }
                        Err(_) => {
                            return handle_h1_stream_body_error(
                                &self.shared,
                                conn_id,
                                write_buf,
                                read_buf.len(),
                            );
                        }
                    }
                }
                Ok(ParseStatus::Incomplete) => {
                    if resume.is_active() {
                        st.conn_meta.ensure(conn_id).chunk_resume = Some(Box::new(resume));
                    }
                    let slot = st.conn_meta.ensure(conn_id);
                    if !slot.continue_checked {
                        if let Some(expects) = awaits_continue(&read_buf[consumed..]) {
                            slot.continue_checked = true;
                            if expects {
                                const CONTINUE: &[u8] = b"HTTP/1.1 100 Continue\r\n\r\n";
                                // Behind an earlier request still unanswered, it queues like a reply.
                                if !slot.has_h1_pending() {
                                    write_buf.extend_from_slice(CONTINUE);
                                } else if park_behind_pending(
                                    &mut st,
                                    conn_id,
                                    CONTINUE.to_vec(),
                                    true,
                                ) {
                                    return ConnAction::CloseNow;
                                }
                            }
                        }
                    }
                    break;
                }
                Err(nifra_http::ParseError::PayloadTooLarge) => {
                    let template = st.too_large_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"",
                        write_buf,
                        read_buf.len(),
                    );
                }
                Err(nifra_http::ParseError::UriTooLarge) => {
                    let template = st.uri_too_large_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"URI Too Long",
                        write_buf,
                        read_buf.len(),
                    );
                }
                Err(nifra_http::ParseError::HeadersTooLarge) => {
                    let template = st.headers_too_large_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"Request Header Fields Too Large",
                        write_buf,
                        read_buf.len(),
                    );
                }
                Err(_) => {
                    let template = st.bad_req_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"Bad Request",
                        write_buf,
                        read_buf.len(),
                    );
                }
            }
        }

        if close_after {
            ConnAction::CloseAfterWrite { consumed }
        } else {
            ConnAction::Continue { consumed }
        }
    }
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

    fn on_data(&mut self, conn_id: u32, read_buf: &[u8], write_buf: &mut Vec<u8>) -> ConnAction {
        self.on_data_body(conn_id, read_buf, write_buf)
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

