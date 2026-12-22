//! WebSocket upgrade, send, batch, cork, pub/sub, close, and metadata methods.

use super::*;

impl UvHttpServer {
    pub(super) fn impl_upgrade_to_web_socket(
        &self,
        req_id: u32,
        deflate_override: Option<WsDeflateOptions>,
    ) -> i32 {
        enum UpgradeKind {
            H1 {
                accept: String,
                deflate: Option<nifra_ws::NegotiatedDeflate>,
            },
            H2 {
                stream_id: u32,
                deflate: Option<nifra_ws::NegotiatedDeflate>,
            },
        }

        let upgrade_kind = {
            let mut st = self.shared.borrow_mut();
            if !available_response(&st, req_id) {
                return -1;
            }
            let UvHttpShared {
                ref mut pending,
                ref batch_heads,
                mut ws_deflate_cfg,
                ..
            } = *st;
            if let Some(ov) = deflate_override {
                if ov.enabled == Some(false) {
                    ws_deflate_cfg.enabled = false;
                } else {
                    ws_deflate_cfg.enabled = true;
                    if let Some(v) = ov.server_no_context_takeover {
                        ws_deflate_cfg.server_no_context_takeover = v;
                    }
                    if let Some(v) = ov.client_no_context_takeover {
                        ws_deflate_cfg.client_no_context_takeover = v;
                    }
                    if let Some(v) = ov.server_max_window_bits {
                        if !(9..=15).contains(&v) {
                            return -1;
                        }
                        ws_deflate_cfg.server_max_window_bits = v as u8;
                    }
                    if let Some(v) = ov.client_max_window_bits {
                        ws_deflate_cfg.client_max_window_bits = (v as u8).clamp(8, 15);
                    }
                    if let Some(v) = ov.threshold {
                        ws_deflate_cfg.threshold = v as usize;
                    }
                    if let Some(v) = ov.max_decompressed_size {
                        ws_deflate_cfg.max_decompressed_size = v as usize;
                    }
                    if let Some(v) = ov.level {
                        ws_deflate_cfg.level = (v as u8).clamp(1, 9);
                    }
                    if let Some(v) = ov.shared_compressor {
                        ws_deflate_cfg.shared_compressor = v;
                    }
                }
            }
            let Some(pending) = pending.get_mut(req_id) else {
                return -1;
            };
            if let Some(stream_id) = pending.h2_stream_id() {
                let ext_hdr = pending.h2_headers().and_then(|hdrs| {
                    hdrs.iter()
                        .find(|(k, _)| &**k == "sec-websocket-extensions")
                        .map(|(_, v)| &**v)
                });
                let negotiated = negotiate_permessage_deflate(ext_hdr, ws_deflate_cfg);
                UpgradeKind::H2 {
                    stream_id,
                    deflate: negotiated,
                }
            } else {
                let head = pending.parsed_head(batch_heads);
                let conn_hdr = header_from_head(head, "connection");
                let upg_hdr = header_from_head(head, "upgrade");
                let ver_hdr = header_from_head(head, "sec-websocket-version");
                let key_hdr = header_from_head(head, "sec-websocket-key");
                let Some(key) = validate_upgrade_headers(
                    conn_hdr.as_deref(),
                    upg_hdr.as_deref(),
                    ver_hdr.as_deref(),
                    key_hdr.as_deref(),
                ) else {
                    return -1;
                };
                let ext_hdr = header_from_head(head, "sec-websocket-extensions");
                let negotiated = negotiate_permessage_deflate(ext_hdr.as_deref(), ws_deflate_cfg);
                UpgradeKind::H1 {
                    accept: compute_accept_key(key),
                    deflate: negotiated,
                }
            }
        };

        let (raw_env, open_ref, socket_id, h2_eof) = {
            let mut st = self.shared.borrow_mut();
            match upgrade_kind {
                UpgradeKind::H1 { accept, deflate } => {
                    // A response still owed to an earlier request would arrive inside the WebSocket stream
                    // once 101 is sent ahead of it: the upgrade is refused (answered in order by the caller).
                    let owed_earlier = st.pending.get(req_id).is_some_and(|p| {
                        st.conn_meta.get(p.conn_id).is_some_and(|slot| {
                            (slot.h1_head != 0 && slot.h1_head != req_id)
                                || slot
                                    .h1_overflow
                                    .as_ref()
                                    .is_some_and(|o| o.queue.iter().any(|&queued| queued != req_id))
                        })
                    });
                    if owed_earlier {
                        return -1;
                    }
                    let Some(mut pending) = st.remove_pending(req_id) else {
                        return -1;
                    };
                    let owned_head = pending.raw_head.into_owned(&st.batch_heads);
                    if let Some(slot) = st.conn_meta.get_mut(pending.conn_id) {
                        slot.h1_head = 0;
                        slot.h1_overflow = None;
                    }
                    st.scratch_frame.clear();
                    write_upgrade_response_with_extensions(
                        &accept,
                        deflate.as_ref().map(|n| n.header_value.as_str()),
                        &mut st.scratch_frame,
                    );
                    if self
                        .server
                        .write_to_conn(pending.conn_id, &st.scratch_frame, false)
                        == WriteResult::Closed
                    {
                        return -1;
                    }
                    if let Some(bits) = deflate.as_ref().and_then(|d| {
                        (!d.server_no_context_takeover).then_some(d.server_max_window_bits)
                    }) {
                        if let Some(pool) = st.ws_shared_pool.as_mut() {
                            let _ = pool.get_mut(bits);
                        }
                    }
                    let max_msg = st.ws_max_message_size;
                    let query = pending
                        .cold
                        .as_mut()
                        .and_then(|c| c.query.take())
                        .map(String::from)
                        .unwrap_or_default();
                    st.conn_meta.ensure(pending.conn_id).ws = Some(Box::new(WsConnState {
                        conn: WsConn::with_deflate(max_msg, deflate.as_ref()),
                        awaiting_pong: Default::default(),
                        raw_head: owned_head,
                        query,
                        close_emitted: false,
                        topics: Vec::new(),
                    }));
                    (st.raw_env, st.on_ws_open_ref, pending.conn_id, None)
                }
                UpgradeKind::H2 { stream_id, deflate } => {
                    let Some(mut pending) = st.remove_pending(req_id) else {
                        return -1;
                    };
                    let peer_ended = pending.cold.as_ref().is_some_and(|c| c.connect_peer_ended);
                    let conn_id = pending.conn_id;
                    let mut resp_hdrs: Vec<(&str, &str)> = Vec::new();
                    if let Some(ref d) = deflate {
                        resp_hdrs.push(("sec-websocket-extensions", d.header_value.as_str()));
                    }
                    st.scratch_frame.clear();
                    let ok = {
                        let UvHttpShared {
                            ref mut conn_meta,
                            ref mut scratch_frame,
                            ..
                        } = *st;
                        conn_meta
                            .get_mut(conn_id)
                            .and_then(|s| s.h2.as_deref_mut())
                            .is_some_and(|h2| {
                                h2.write_ws_connect_response(stream_id, &resp_hdrs, scratch_frame)
                            })
                    };
                    if !ok
                        || self.server.write_to_conn(conn_id, &st.scratch_frame, false)
                            == WriteResult::Closed
                    {
                        return -1;
                    }
                    let max_msg = st.ws_max_message_size;
                    let h2_headers = pending
                        .cold
                        .as_mut()
                        .and_then(|c| c.h2_headers.take())
                        .unwrap_or_default();
                    let mut raw_head = Vec::new();
                    for (k, v) in h2_headers {
                        raw_head.extend_from_slice(k.as_bytes());
                        raw_head.extend_from_slice(b": ");
                        nifra_http::push_latin1(&mut raw_head, &v);
                        raw_head.extend_from_slice(b"\r\n");
                    }
                    let mut serialized_head = b"GET / HTTP/1.1\r\n".to_vec();
                    serialized_head.extend_from_slice(&raw_head);
                    serialized_head.extend_from_slice(b"\r\n");
                    let query = pending
                        .cold
                        .as_mut()
                        .and_then(|c| c.query.take())
                        .map(String::from)
                        .unwrap_or_default();
                    st.h2_ws_seq = st.h2_ws_seq.wrapping_add(1).max(1) & 0x3FFF_FFFF;
                    let socket_id = H2_WS_ID_BIT | st.h2_ws_seq;
                    let conn = WsConn::with_deflate(max_msg, deflate.as_ref());
                    st.conn_meta.ensure(conn_id).h2_ws.insert(
                        stream_id,
                        (
                            socket_id,
                            Box::new(WsConnState {
                                conn,
                                awaiting_pong: Default::default(),
                                raw_head: serialized_head.into_boxed_slice(),
                                query,
                                close_emitted: false,
                                topics: Vec::new(),
                            }),
                        ),
                    );
                    st.h2_ws_map.insert(socket_id, (conn_id, stream_id));
                    (
                        st.raw_env,
                        st.on_ws_open_ref,
                        socket_id,
                        peer_ended.then_some((conn_id, stream_id)),
                    )
                }
            }
        };

        // SAFETY: `self.shared` borrow ended above and `raw_env`/`open_ref` are live on the loop thread.
        unsafe { call_js_u32(raw_env, open_ref, socket_id) };
        if let Some((conn_id, stream_id)) = h2_eof {
            let close_ref = {
                let mut st = self.shared.borrow_mut();
                let ungraceful = remove_h2_ws_stream(&mut st, conn_id, stream_id, socket_id)
                    .is_some_and(|removed| !removed.close_emitted);
                if ungraceful {
                    st.scratch_frame.clear();
                    let UvHttpShared {
                        ref mut conn_meta,
                        ref mut scratch_frame,
                        ..
                    } = *st;
                    if let Some(h2) = conn_meta.get_mut(conn_id).and_then(|s| s.h2.as_deref_mut()) {
                        h2.write_stream_data(stream_id, &[], true, scratch_frame);
                    }
                    if !st.scratch_frame.is_empty() {
                        let _ = self.server.write_to_conn(conn_id, &st.scratch_frame, false);
                    }
                    Some(st.on_ws_close_ref)
                } else {
                    None
                }
            };
            if let Some(close_ref) = close_ref {
                // SAFETY: `self.shared` borrow ended above and `raw_env`/`close_ref` are live on the loop thread.
                unsafe { call_js_ws_close(raw_env, close_ref, socket_id, 1006, "") };
            }
        }
        socket_id as i32
    }

    /// Send a binary or text WebSocket frame from a `Buffer`.
    pub(super) fn impl_ws_send(&self, socket_id: u32, payload: Buffer, is_binary: bool) -> bool {
        send_ws_frame(
            &self.server,
            &self.shared,
            socket_id,
            if is_binary {
                OPCODE_BINARY
            } else {
                OPCODE_TEXT
            },
            payload.as_ref(),
        ) != SendWsOutcome::Closed
    }

    /// Send a UTF-8 text WebSocket frame directly from a JS `string`.
    pub(super) fn impl_ws_send_text(&self, socket_id: u32, text: String) -> bool {
        send_ws_frame(
            &self.server,
            &self.shared,
            socket_id,
            OPCODE_TEXT,
            text.as_bytes(),
        ) != SendWsOutcome::Closed
    }

    /// Send multiple UTF-8 text WebSocket messages in a single N-API crossing.
    pub(super) fn impl_ws_send_batch(&self, socket_id: u32, messages: Vec<String>) -> u32 {
        let mut sent = 0u32;
        for msg in messages {
            match send_ws_frame(
                &self.server,
                &self.shared,
                socket_id,
                OPCODE_TEXT,
                msg.as_bytes(),
            ) {
                SendWsOutcome::Sent => sent += 1,
                SendWsOutcome::Backpressured => {
                    sent += 1;
                    break;
                }
                SendWsOutcome::Closed => break,
            }
        }
        sent
    }

    /// Current queued outbound bytes on the underlying TCP socket (or H2 stream) for a WebSocket.
    pub(super) fn impl_ws_get_buffered_amount(&self, socket_id: u32) -> u32 {
        let st = self.shared.borrow();
        if socket_id >= H2_WS_ID_BIT {
            let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                return 0;
            };
            let stream_queued = st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h2.as_deref())
                .map_or(0, |h2| h2.stream_queued_bytes(stream_id));
            return self
                .server
                .queued_bytes(conn_id)
                .saturating_add(stream_queued)
                .min(u32::MAX as usize) as u32;
        }
        let Some(conn_id) = ws_conn_id_for_socket(&st, socket_id) else {
            return 0;
        };
        self.server.queued_bytes(conn_id).min(u32::MAX as usize) as u32
    }

    /// Defer outbound TCP/TLS socket flushes on `socket_id`'s connection until `ws_cork_end`.
    pub(super) fn impl_ws_cork_begin(&self, socket_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(conn_id) = ws_conn_id_for_socket(&st, socket_id) else {
            return false;
        };
        if !self.server.cork_begin(conn_id) {
            return false;
        }
        if socket_id >= H2_WS_ID_BIT {
            let entry = st.h2_cork_conns.entry(socket_id).or_insert((conn_id, 0));
            entry.0 = conn_id;
            entry.1 = entry.1.saturating_add(1);
        }
        true
    }

    /// Flush deferred outbound writes when the outermost cork scope completes.
    pub(super) fn impl_ws_cork_end(&self, socket_id: u32) -> bool {
        let conn_id = {
            let mut st = self.shared.borrow_mut();
            if socket_id >= H2_WS_ID_BIT {
                if let Some((cid, depth)) = st.h2_cork_conns.get_mut(&socket_id) {
                    let out_cid = *cid;
                    *depth = depth.saturating_sub(1);
                    if *depth == 0 {
                        st.h2_cork_conns.remove(&socket_id);
                    }
                    out_cid
                } else {
                    return false;
                }
            } else {
                match ws_conn_id_for_socket(&st, socket_id) {
                    Some(cid) => cid,
                    None => return false,
                }
            }
        };
        self.server.cork_end(conn_id) != WriteResult::Closed
    }

    /// Subscribe `socket_id` to a native WebSocket topic for native fan-out.
    pub(super) fn impl_ws_subscribe(&self, socket_id: u32, topic: String) -> bool {
        let mut st = self.shared.borrow_mut();
        let existing_key = st
            .ws_topics
            .get_key_value(topic.as_str())
            .map(|(k, _)| Rc::clone(k));
        let key: Rc<str> = existing_key.unwrap_or_else(|| Rc::from(topic));
        let found = with_ws_state_mut(&mut st, socket_id, |ws| {
            if !ws.topics.iter().any(|t| t.as_ref() == key.as_ref()) {
                ws.topics.push(Rc::clone(&key));
            }
        });
        if !found {
            return false;
        }
        let subscribers = st.ws_topics.entry(key).or_default();
        if !subscribers.contains(&socket_id) {
            subscribers.push(socket_id);
        }
        true
    }

    /// Unsubscribe `socket_id` from a native WebSocket topic.
    pub(super) fn impl_ws_unsubscribe(&self, socket_id: u32, topic: String) -> bool {
        let mut st = self.shared.borrow_mut();
        if let Some(list) = st.ws_topics.get_mut(topic.as_str()) {
            list.retain(|&id| id != socket_id);
            if list.is_empty() {
                st.ws_topics.remove(topic.as_str());
            }
        }
        with_ws_state_mut(&mut st, socket_id, |ws| {
            ws.topics.retain(|t| t.as_ref() != topic.as_str());
        })
    }

    /// Broadcast a binary or text payload to all subscribers of `topic` (optionally skipping `exclude_socket_id`).
    pub(super) fn impl_ws_publish(
        &self,
        topic: String,
        payload: Buffer,
        is_binary: bool,
        exclude_socket_id: Option<u32>,
    ) -> u32 {
        publish_ws_topic(
            &self.server,
            &self.shared,
            &topic,
            if is_binary {
                OPCODE_BINARY
            } else {
                OPCODE_TEXT
            },
            payload.as_ref(),
            exclude_socket_id,
        )
    }

    /// Broadcast a UTF-8 text payload to all subscribers of `topic` (optionally skipping `exclude_socket_id`).
    pub(super) fn impl_ws_publish_text(
        &self,
        topic: String,
        text: String,
        exclude_socket_id: Option<u32>,
    ) -> u32 {
        publish_ws_topic(
            &self.server,
            &self.shared,
            &topic,
            OPCODE_TEXT,
            text.as_bytes(),
            exclude_socket_id,
        )
    }

    /// Send an RFC 6455 Close frame and close the WebSocket connection.
    pub(super) fn impl_ws_close(&self, socket_id: u32, code: u16, reason: Option<String>) -> bool {
        let reason_str = reason.unwrap_or_default();
        if socket_id >= H2_WS_ID_BIT {
            let immediate_close = {
                let mut st = self.shared.borrow_mut();
                let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                    return false;
                };
                st.scratch_frame.clear();
                let mut close_payload = Vec::new();
                write_close_frame(code, &reason_str, &mut close_payload);
                let closed = {
                    let UvHttpShared {
                        ref mut conn_meta,
                        ref mut scratch_frame,
                        ..
                    } = *st;
                    let Some(slot) = conn_meta.get_mut(conn_id) else {
                        return false;
                    };
                    if let Some((_, ws)) = slot.h2_ws.get_mut(&stream_id) {
                        ws.conn.mark_close_sent();
                    } else {
                        return false;
                    }
                    if let Some(h2) = slot.h2.as_deref_mut() {
                        h2.write_stream_data(stream_id, &close_payload, true, scratch_frame);
                        self.server.write_to_conn(conn_id, scratch_frame, false)
                            == WriteResult::Closed
                    } else {
                        true
                    }
                };
                if closed {
                    st.h2_ws_map.remove(&socket_id);
                    if let Some((_, mut ws)) = st
                        .conn_meta
                        .get_mut(conn_id)
                        .and_then(|s| s.h2_ws.remove(&stream_id))
                    {
                        let topics = std::mem::take(&mut ws.topics);
                        unsubscribe_all_ws_topics(&mut st, socket_id, topics);
                        (!ws.close_emitted).then_some((st.raw_env, st.on_ws_close_ref))
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            if let Some((raw_env, close_ref)) = immediate_close {
                // SAFETY: `self.shared` borrow ended above and `raw_env`/`close_ref` are live on the loop thread.
                unsafe { call_js_ws_close(raw_env, close_ref, socket_id, code, &reason_str) };
            }
            return true;
        }
        let immediate_close = {
            let mut st = self.shared.borrow_mut();
            let Some(ws) = st
                .conn_meta
                .get_mut(socket_id)
                .and_then(|s| s.ws.as_deref_mut())
            else {
                return false;
            };
            ws.conn.mark_close_sent();
            st.scratch_frame.clear();
            write_close_frame(code, &reason_str, &mut st.scratch_frame);
            // The socket stays open for the peer's own Close (RFC 6455 section 7.1.2); closing at
            // once could reset the connection over the frame just sent. A silent peer is cut off.
            let res = self
                .server
                .write_to_conn(socket_id, &st.scratch_frame, false);
            if res != WriteResult::Closed {
                self.server.close_within(socket_id, WS_CLOSE_WAIT);
            }
            if res == WriteResult::Closed {
                st.conn_meta
                    .get_mut(socket_id)
                    .and_then(|s| s.ws.take())
                    .and_then(|mut w| {
                        let topics = std::mem::take(&mut w.topics);
                        unsubscribe_all_ws_topics(&mut st, socket_id, topics);
                        (!w.close_emitted).then_some((st.raw_env, st.on_ws_close_ref))
                    })
            } else {
                None
            }
        };
        if let Some((raw_env, close_ref)) = immediate_close {
            // SAFETY: `self.shared` borrow ended above and `raw_env`/`close_ref` are live on the loop thread.
            unsafe { call_js_ws_close(raw_env, close_ref, socket_id, code, &reason_str) };
        }
        true
    }

    pub(super) fn impl_ws_get_headers(&self, socket_id: u32) -> Vec<String> {
        let st = self.shared.borrow();
        if socket_id >= H2_WS_ID_BIT {
            let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                return Vec::new();
            };
            let Some((_, ws)) = st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h2_ws.get(&stream_id))
            else {
                return Vec::new();
            };
            return collect_headers_in_head(&ws.raw_head);
        }
        let Some(ws) = st.conn_meta.get(socket_id).and_then(|s| s.ws.as_deref()) else {
            return Vec::new();
        };
        collect_headers_in_head(&ws.raw_head)
    }

    pub(super) fn impl_ws_get_query(&self, socket_id: u32) -> String {
        let st = self.shared.borrow();
        if socket_id >= H2_WS_ID_BIT {
            let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                return String::new();
            };
            return st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h2_ws.get(&stream_id))
                .map(|(_, ws)| ws.query.clone())
                .unwrap_or_default();
        }
        st.conn_meta
            .get(socket_id)
            .and_then(|s| s.ws.as_deref())
            .map(|ws| ws.query.clone())
            .unwrap_or_default()
    }

    pub(super) fn impl_ws_get_remote_address(&self, socket_id: u32) -> Option<String> {
        let st = self.shared.borrow();
        let conn_id = ws_conn_id_for_socket(&st, socket_id)?;
        let ip = self.server.remote_addr(conn_id)?;
        if ip.is_empty() {
            None
        } else {
            Some(ip)
        }
    }

    /// Return the DER-encoded mTLS client certificate chain (leaf first) for a WebSocket.
    pub(super) fn impl_ws_get_peer_certificates(&self, socket_id: u32) -> Vec<Buffer> {
        let st = self.shared.borrow();
        let Some(conn_id) = ws_conn_id_for_socket(&st, socket_id) else {
            return Vec::new();
        };
        self.server
            .peer_certs_der(conn_id)
            .map(|certs| certs.into_iter().map(Buffer::from).collect())
            .unwrap_or_default()
    }
}
