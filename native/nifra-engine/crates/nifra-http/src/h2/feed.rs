//! HTTP/2 per-frame dispatch handlers extracted from `H2Conn::feed`.

use super::*;

impl H2Conn {
    /// Returns `false` when the connection must close after writing `write_buf`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_settings_frame(
        &mut self,
        stream_id: u32,
        flags: u8,
        payload: &[u8],
        pos: usize,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> bool {
        if stream_id != 0 {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if (flags & FLAG_ACK) != 0 {
            if !payload.is_empty() {
                self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            }
            // Blocks sent before this may still use the default table.
            if self.server_settings_sent {
                self.hpack.limit_table(self.cfg.header_table_size);
            }
        } else {
            if !payload.len().is_multiple_of(6) {
                self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            }
            if self.ctrl_flood.bump((self.clock)()) {
                self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            }
            let mut window_opened = false;
            for chunk in payload.as_chunks::<6>().0 {
                let id = u16::from_be_bytes([chunk[0], chunk[1]]);
                let val = u32::from_be_bytes([chunk[2], chunk[3], chunk[4], chunk[5]]);
                match id {
                    4 => {
                        // INITIAL_WINDOW_SIZE: moves every open stream's send window.
                        if i64::from(val) > MAX_WINDOW {
                            self.send_goaway_internal(
                                ERR_FLOW_CONTROL_ERROR,
                                write_buf,
                            );
                            res.consumed = pos;
                            res.close_after_write = true;
                            return false;
                        }
                        let delta = i64::from(val) - self.peer_initial_window;
                        self.peer_initial_window = i64::from(val);
                        let mut overflow = false;
                        for (&id, os) in &mut self.out_streams {
                            let was_open = os.window > 0;
                            os.window += delta;
                            overflow |= os.window > MAX_WINDOW;
                            if was_open != (os.window > 0) && os.backlog() > 0 {
                                let key = os.priority.key(id);
                                if was_open {
                                    self.queued_streams.remove(&key);
                                } else {
                                    self.queued_streams.insert(key);
                                }
                            }
                        }
                        overflow |= self.early_credit.values().any(|credit| {
                            self.peer_initial_window + credit > MAX_WINDOW
                        });
                        if overflow {
                            self.send_goaway_internal(
                                ERR_FLOW_CONTROL_ERROR,
                                write_buf,
                            );
                            res.consumed = pos;
                            res.close_after_write = true;
                            return false;
                        }
                        window_opened = true;
                    }
                    5 => {
                        // MAX_FRAME_SIZE
                        if (val as usize) < DEFAULT_MAX_FRAME_SIZE
                            || (val as usize) > MAX_ALLOWED_FRAME_SIZE
                        {
                            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                            res.consumed = pos;
                            res.close_after_write = true;
                            return false;
                        }
                        self.peer_max_frame_size = val as usize;
                    }
                    // HEADER_TABLE_SIZE: how much the peer's decoder will hold.
                    1 => self.encoder.set_peer_max(val as usize),
                    // ENABLE_PUSH (RFC 9113 §6.5.2) and NO_RFC7540_PRIORITIES
                    // (RFC 9218 §2.1) are 0 or 1.
                    2 | 9 if val > 1 => {
                        self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                        res.consumed = pos;
                        res.close_after_write = true;
                        return false;
                    }
                    _ => {}
                }
            }
            write_frame(FRAME_SETTINGS, FLAG_ACK, 0, &[], write_buf);
            if window_opened {
                self.flush_all(write_buf, &mut res.writable);
            }
        }
        true
    }

    /// Returns `false` when the connection must close after writing `write_buf`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_ping_frame(
        &mut self,
        stream_id: u32,
        flags: u8,
        payload: &[u8],
        pos: usize,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> bool {
        if stream_id != 0 || payload.len() != 8 {
            self.send_goaway_internal(
                if stream_id != 0 {
                    ERR_PROTOCOL_ERROR
                } else {
                    ERR_FRAME_SIZE_ERROR
                },
                write_buf,
            );
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if (flags & FLAG_ACK) == 0 {
            if self.ctrl_flood.bump((self.clock)()) {
                self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            }
            write_frame(FRAME_PING, FLAG_ACK, 0, payload, write_buf);
        } else if payload == PING_KEEPALIVE {
            self.ping_sent = None;
        } else if payload == PING_SHUTDOWN && self.shutdown_since.is_some() {
            // Whatever the peer sent before seeing the first GOAWAY has arrived.
            self.send_goaway_internal(ERR_NO_ERROR, write_buf);
            if self.is_idle_connection() {
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            }
        }
        true
    }

    /// Returns `false` when the connection must close after writing `write_buf`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_window_update_frame(
        &mut self,
        stream_id: u32,
        payload: &[u8],
        pos: usize,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> bool {
        if payload.len() != 4 {
            self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if stream_id != 0 && self.is_idle(stream_id) {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        let inc =
            u32::from_be_bytes([payload[0] & 0x7F, payload[1], payload[2], payload[3]]);
        if inc == 0 {
            if stream_id == 0 {
                self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            } else {
                self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                res.events.push(H2Event::StreamReset(stream_id));
            }
            return true;
        }
        if inc < 64 && self.queued_bytes == 0 && self.ctrl_flood.bump((self.clock)()) {
            self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if stream_id == 0 {
            self.conn_send_window += i64::from(inc);
            if self.conn_send_window > MAX_WINDOW {
                self.send_goaway_internal(ERR_FLOW_CONTROL_ERROR, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            }
            self.flush_all(write_buf, &mut res.writable);
        } else if let Some(os) = self.out_streams.get_mut(&stream_id) {
            os.window += i64::from(inc);
            if os.window > MAX_WINDOW {
                self.fault(stream_id, ERR_FLOW_CONTROL_ERROR, write_buf);
                res.events.push(H2Event::StreamReset(stream_id));
            } else {
                self.flush_stream(stream_id, write_buf, &mut res.writable);
            }
        } else if self.active_streams.contains_key(&stream_id)
            || self.open_response_streams.contains_key(&stream_id)
        {
            let credit = self.early_credit.entry(stream_id).or_insert(0);
            *credit += i64::from(inc);
            if self.peer_initial_window + *credit > MAX_WINDOW {
                self.fault(stream_id, ERR_FLOW_CONTROL_ERROR, write_buf);
                res.events.push(H2Event::StreamReset(stream_id));
            }
        }
        true
    }

    /// Returns `false` when the connection must close after writing `write_buf`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_priority_frame(
        &mut self,
        stream_id: u32,
        payload: &[u8],
        pos: usize,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> bool {
        if stream_id == 0 || payload.len() != 5 {
            self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if depends_on(payload, stream_id) {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if self.ctrl_flood.bump((self.clock)()) {
            self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        true
    }

    /// Returns `false` when the connection must close after writing `write_buf`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_priority_update_frame(
        &mut self,
        stream_id: u32,
        payload: &[u8],
        pos: usize,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> bool {
        if let Err(code) = self.priority_update(stream_id, payload) {
            self.send_goaway_internal(code, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if self.ctrl_flood.bump((self.clock)()) {
            self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        true
    }

    /// Returns `false` when the connection must close after writing `write_buf`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_rst_stream_frame(
        &mut self,
        stream_id: u32,
        payload: &[u8],
        pos: usize,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> bool {
        if stream_id == 0 || payload.len() != 4 {
            self.send_goaway_internal(ERR_FRAME_SIZE_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if self.is_idle(stream_id) {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        let flooding = self.count_reset();
        self.draining.retain(|&(id, _)| id != stream_id);
        self.active_streams.remove(&stream_id);
        self.open_response_streams.remove(&stream_id);
        self.remove_out_stream(stream_id);
        self.response_trailers.remove(&stream_id);
        self.stream_priorities.remove(&stream_id);
        self.early_credit.remove(&stream_id);
        self.paused_recv_streams.remove(&stream_id);
        res.events.push(H2Event::StreamReset(stream_id));
        // Rapid-reset DoS protection (CVE-2023-44487).
        if flooding {
            self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        true
    }

    /// Returns `false` when the connection must close after writing `write_buf`.
    pub(super) fn handle_goaway_frame(
        &mut self,
        pos: usize,
        res: &mut H2FeedResult,
    ) -> bool {
        res.events.push(H2Event::GoAway);
        if self.active_response_streams() == 0 && self.active_streams.is_empty() {
            self.closed = true;
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        true
    }

    /// Returns `false` when the connection must close after writing `write_buf`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_headers_frame(
        &mut self,
        stream_id: u32,
        flags: u8,
        payload: &[u8],
        pos: usize,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> bool {
        if stream_id == 0 || (stream_id & 1) == 0 {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        let Some(frag) = strip_headers_padding_and_priority(payload, flags, stream_id)
        else {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        };
        let end_stream = (flags & FLAG_END_STREAM) != 0;
        let end_headers = (flags & FLAG_END_HEADERS) != 0;
        let started = (self.clock)();
        if !end_headers {
            self.continuation = Some(HeaderContinuation {
                stream_id,
                end_stream,
                block: frag.to_vec(),
                started: self
                    .active_streams
                    .get(&stream_id)
                    .map_or(started, |stream| stream.started),
                frames: 0,
            });
        } else if let Err(conn_err) = self.handle_header_block(
            stream_id, end_stream, frag, started, write_buf, res,
        ) {
            self.send_goaway_internal(conn_err, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        } else {
            self.drain_if_refused(stream_id, end_stream);
        }
        true
    }

    /// Returns `false` when the connection must close after writing `write_buf`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_continuation_frame(
        &mut self,
        stream_id: u32,
        flags: u8,
        payload: &[u8],
        pos: usize,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> bool {
        let Some(mut cont) = self.continuation.take() else {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        };
        if cont.stream_id != stream_id || self.request_expired(cont.started) {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        cont.frames += 1;
        if cont.frames > MAX_CONTINUATION_FRAMES
            || cont.block.len() + payload.len() > self.cfg.max_header_list_size * 2
        {
            self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if payload.is_empty() && (flags & FLAG_END_HEADERS) == 0 {
            self.empty_frame_count += 1;
            if self.empty_frame_count > self.cfg.max_empty_frames {
                self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            }
        }
        cont.block.extend_from_slice(payload);
        if (flags & FLAG_END_HEADERS) != 0 {
            if let Err(conn_err) = self.handle_header_block(
                cont.stream_id,
                cont.end_stream,
                &cont.block,
                cont.started,
                write_buf,
                res,
            ) {
                self.send_goaway_internal(conn_err, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            }
            self.drain_if_refused(cont.stream_id, cont.end_stream);
        } else {
            self.continuation = Some(cont);
        }
        true
    }

    /// Returns `false` when the connection must close after writing `write_buf`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_data_frame(
        &mut self,
        stream_id: u32,
        flags: u8,
        payload: &[u8],
        pos: usize,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> bool {
        if stream_id == 0 {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        if self.is_idle(stream_id) {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        }
        let Some(data) = strip_padding(payload, flags) else {
            self.send_goaway_internal(ERR_PROTOCOL_ERROR, write_buf);
            res.consumed = pos;
            res.close_after_write = true;
            return false;
        };
        let end_stream = (flags & FLAG_END_STREAM) != 0;
        if data.is_empty() && !end_stream {
            self.empty_frame_count += 1;
            if self.empty_frame_count > self.cfg.max_empty_frames {
                self.send_goaway_internal(ERR_ENHANCE_YOUR_CALM, write_buf);
                res.consumed = pos;
                res.close_after_write = true;
                return false;
            }
        }
        // Do not grant flow-control credit on a closed stream; keep draining streams' connection
        // window open so in-flight bytes do not stall sibling streams.
        if !self.active_streams.contains_key(&stream_id)
            && !self.draining.iter().any(|&(id, _)| id == stream_id)
        {
            self.stray_data(stream_id, end_stream, write_buf, res);
            return true;
        }
        // Replenish connection + stream flow-control windows (respecting stream recv pause).
        if !payload.is_empty() {
            let inc = payload.len() as u32;
            write_frame(FRAME_WINDOW_UPDATE, 0, 0, &inc.to_be_bytes(), write_buf);
            if self.overruns(stream_id, inc)
                && self.active_streams.contains_key(&stream_id)
            {
                self.reset_and_emit(
                    stream_id,
                    ERR_FLOW_CONTROL_ERROR,
                    true,
                    write_buf,
                    res,
                );
                return true;
            }
            if !end_stream && self.active_streams.contains_key(&stream_id) {
                if let Some(held) = self.paused_recv_streams.get_mut(&stream_id) {
                    *held = held.saturating_add(inc);
                } else {
                    write_frame(
                        FRAME_WINDOW_UPDATE,
                        0,
                        stream_id,
                        &inc.to_be_bytes(),
                        write_buf,
                    );
                }
            }
        }
        let hard_cap = self
            .cfg
            .max_body_size
            .saturating_add(self.cfg.oversize_window);
        let buffered: usize =
            self.active_streams.values().map(|st| st.body.len()).sum();
        if self.active_streams.get(&stream_id).is_some_and(|st| {
            !st.streaming && !st.is_ws_connect && !st.is_connect_tunnel
        }) && buffered.saturating_add(data.len()) > hard_cap.max(CONN_BODY_LIMIT)
        {
            self.fault(stream_id, ERR_ENHANCE_YOUR_CALM, write_buf);
            if !end_stream {
                self.drain_stream(stream_id, false);
            }
            return true;
        }
        let mut remove_stream = false;
        let mut too_large = false;
        let mut streamed_chunk: Option<(Vec<u8>, bool)> = None;
        if let Some(st) = self.active_streams.get_mut(&stream_id) {
            if st.streaming || st.is_ws_connect || st.is_connect_tunnel {
                let next_len = st.received_len.saturating_add(data.len() as u64);
                if !st.is_ws_connect
                    && !st.is_connect_tunnel
                    && st.declared_cl.is_some_and(|cl| next_len > cl)
                {
                    self.reset_and_emit(
                        stream_id,
                        ERR_PROTOCOL_ERROR,
                        true,
                        write_buf,
                        res,
                    );
                    if !end_stream {
                        self.drain_stream(stream_id, false);
                    }
                    return true;
                }
                st.received_len = next_len;
                if end_stream {
                    st.end_stream = true;
                    remove_stream = true;
                }
                if !data.is_empty() || end_stream {
                    streamed_chunk = Some((data.to_vec(), end_stream));
                }
            } else if st.body.len().saturating_add(data.len()) > hard_cap {
                too_large = true;
                remove_stream = true;
            } else if st
                .declared_cl
                .is_some_and(|cl| (st.body.len() + data.len()) as u64 > cl)
            {
                // More body than content-length declared (RFC 9113 §8.1.1).
                self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                if !end_stream {
                    self.drain_stream(stream_id, false);
                }
                return true;
            } else {
                st.body.extend_from_slice(data);
                st.received_len = st.body.len() as u64;
                if end_stream {
                    st.end_stream = true;
                    remove_stream = true;
                }
            }
        } else {
            self.stray_data(stream_id, end_stream, write_buf, res);
            return true;
        }
        if let Some((chunk, is_end)) = streamed_chunk {
            let (invalid_short, expired, notify_reset) = if remove_stream {
                self.paused_recv_streams.remove(&stream_id);
                self.active_streams.remove(&stream_id).map_or(
                    (false, false, false),
                    |st| {
                        let short = !st.is_ws_connect
                            && !st.is_connect_tunnel
                            && st.declared_cl.is_some_and(|cl| cl != st.received_len);
                        let exp = !st.is_ws_connect
                            && !st.is_connect_tunnel
                            && self.request_expired(st.started);
                        (
                            short,
                            exp,
                            st.streaming || st.is_ws_connect || st.is_connect_tunnel,
                        )
                    },
                )
            } else {
                (false, false, false)
            };
            if invalid_short {
                self.reset_and_emit(
                    stream_id,
                    ERR_PROTOCOL_ERROR,
                    notify_reset,
                    write_buf,
                    res,
                );
            } else if expired {
                self.reset_and_emit(
                    stream_id,
                    ERR_CANCEL,
                    notify_reset,
                    write_buf,
                    res,
                );
            } else {
                res.events.push(H2Event::StreamData {
                    stream_id,
                    data: chunk,
                    end_stream: is_end,
                });
            }
        } else if too_large {
            self.active_streams.remove(&stream_id);
            self.open_response_streams.insert(stream_id, ());
            self.write_response(stream_id, 413, &[], None, write_buf);
            if !end_stream {
                self.drain_stream(stream_id, true);
            }
        } else if remove_stream {
            if let Some(st) = self.active_streams.remove(&stream_id) {
                if st.declared_cl.is_some_and(|cl| cl != st.body.len() as u64) {
                    self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                } else {
                    self.finalize_request(stream_id, st, write_buf, res);
                }
            }
        }
        true
    }
}
