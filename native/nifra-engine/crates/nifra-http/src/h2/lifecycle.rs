//! HTTP/2 stream lifecycle: expiry, draining, reset/DoS accounting, keepalive, and graceful shutdown.

use super::*;

impl H2Conn {
    /// Cancel expired uploads and return `(close_conn, expired_stream_ids)`.
    /// An incomplete HPACK block requires closing the connection.
    pub fn drain_expired_streams(&mut self, now: Instant, out: &mut Vec<u8>) -> (bool, Vec<u32>) {
        let Some(timeout) = self.cfg.request_timeout else {
            return (false, Vec::new());
        };
        if self
            .continuation
            .as_ref()
            .is_some_and(|cont| now.saturating_duration_since(cont.started) >= timeout)
        {
            return (true, Vec::new());
        }
        let expired: Vec<u32> = self
            .active_streams
            .iter()
            .filter(|(_, stream)| {
                !stream.is_ws_connect
                    && !stream.is_connect_tunnel
                    && now.saturating_duration_since(stream.started) >= timeout
            })
            .map(|(&id, _)| id)
            .collect();
        for &id in &expired {
            self.reset_stream(id, ERR_CANCEL, out);
        }
        (false, expired)
    }

    /// Cancel expired uploads. An incomplete HPACK block requires closing the connection.
    pub fn expire_requests(&mut self, now: Instant, out: &mut Vec<u8>) -> bool {
        self.drain_expired_streams(now, out).0
    }

    /// Queued outbound HTTP/2 DATA bytes waiting on flow control for `stream_id`.
    pub fn stream_queued_bytes(&self, stream_id: u32) -> usize {
        self.out_streams
            .get(&stream_id)
            .map_or(0, OutStream::backlog)
    }

    pub(super) fn request_expired(&self, started: Instant) -> bool {
        self.cfg
            .request_timeout
            .is_some_and(|timeout| (self.clock)().saturating_duration_since(started) >= timeout)
    }

    /// When the oldest header block still arriving began: a partly received `HEADERS` frame, or one
    /// waiting for its `CONTINUATION` frames.
    pub fn oldest_incomplete_head(&self) -> Option<Instant> {
        let waiting = self.continuation.as_ref().map(|cont| cont.started);
        [waiting, self.partial_head].into_iter().flatten().min()
    }

    /// `rest` is what a read left unparsed. A frame too short to show its type may be a header frame.
    pub(super) fn note_partial_head(&mut self, rest: &[u8], advanced: bool) {
        let may_be_head = !rest.is_empty() && rest.get(3).is_none_or(|&t| t == FRAME_HEADERS);
        if !may_be_head {
            self.partial_head = None;
        } else if advanced || self.partial_head.is_none() {
            self.partial_head = Some((self.clock)());
        }
    }

    /// After a header block: a request neither being received nor already answered was refused.
    pub(super) fn drain_if_refused(&mut self, stream_id: u32, end_stream: bool) {
        if !end_stream
            && !self.active_streams.contains_key(&stream_id)
            && !self.draining.iter().any(|&(id, _)| id == stream_id)
        {
            self.drain_stream(stream_id, false);
        }
    }

    /// A stream nobody has opened. The server never pushes, so every even id stays idle.
    pub(super) fn is_idle(&self, stream_id: u32) -> bool {
        stream_id & 1 == 0 || stream_id > self.seen_stream_id
    }

    pub(super) fn note_opened(&mut self, stream_id: u32) {
        let next = if self.seen_stream_id == 0 {
            1
        } else {
            self.seen_stream_id + 2
        };
        if stream_id > next {
            self.skipped_ids = (next, stream_id - 2);
        }
        self.seen_stream_id = self.seen_stream_id.max(stream_id);
    }

    pub(super) fn drain_stream(&mut self, stream_id: u32, rst_owed: bool) {
        if let Some(entry) = self.draining.iter_mut().find(|(id, _)| *id == stream_id) {
            entry.1 |= rst_owed;
            return;
        }
        if self.draining.len() >= DRAINING_LIMIT {
            let (forgotten, _) = self.draining.remove(0);
            self.forgotten_drain_id = self.forgotten_drain_id.max(forgotten);
        }
        self.draining.push((stream_id, rst_owed));
    }

    /// `DATA` for a stream that takes none. The peer may still be sending what was in flight when the
    /// server cut the stream short; anything else makes the server reset, and counts as such.
    pub(super) fn stray_data(
        &mut self,
        stream_id: u32,
        end_stream: bool,
        out: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) {
        if let Some(at) = self.draining.iter().position(|&(id, _)| id == stream_id) {
            if std::mem::take(&mut self.draining[at].1) {
                write_rst_stream(stream_id, ERR_STREAM_CLOSED, out);
            }
            if end_stream {
                self.draining.remove(at);
            }
            return;
        }
        let owed = self.open_response_streams.contains_key(&stream_id)
            || self.out_streams.contains_key(&stream_id);
        self.fault(stream_id, ERR_STREAM_CLOSED, out);
        if owed {
            res.events.push(H2Event::StreamReset(stream_id));
        }
    }

    /// Whether `len` more bytes exceed what a paused stream was allowed to send. A paused stream
    /// gets no credit, so everything since the pause counts against one window.
    pub(super) fn overruns(&self, stream_id: u32, len: u32) -> bool {
        // The protocol's default applies until the peer has seen a smaller setting.
        let window = self.cfg.initial_window_size.max(INITIAL_WINDOW_SIZE as u32);
        self.paused_recv_streams
            .get(&stream_id)
            .is_some_and(|held| held.saturating_add(len) > window)
    }

    /// Since when response bytes held by the peer's flow-control windows have not moved.
    pub fn output_stalled_since(&self) -> Option<Instant> {
        self.out_progress
            .filter(|_| self.queued_response_bytes() > 0)
    }

    /// Whether the peer has caused more stream resets than the window allows, counting this one.
    pub(super) fn count_reset(&mut self) -> bool {
        let now = (self.clock)();
        match self.rst_window_start {
            Some(start) if now.saturating_duration_since(start) < RST_WINDOW => {
                self.rst_count += 1;
            }
            _ => {
                self.rst_window_start = Some(now);
                self.rst_count = 1;
            }
        }
        self.rst_count > self.cfg.max_rst_streams
    }

    /// Reset a stream the peer broke. Counted with its own `RST_STREAM`s: a peer that makes the
    /// server reset is as costly as one that resets (CVE-2025-8671).
    pub(super) fn fault(&mut self, stream_id: u32, error_code: u32, out: &mut Vec<u8>) {
        self.reset_stream(stream_id, error_code, out);
        let _ = self.count_reset();
    }

    pub(super) fn reset_and_emit(
        &mut self,
        stream_id: u32,
        error_code: u32,
        notify: bool,
        out: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) {
        self.fault(stream_id, error_code, out);
        if notify {
            res.events.push(H2Event::StreamReset(stream_id));
        }
    }


    /// Reset a single HTTP/2 stream (leaving the connection and sibling streams intact).
    pub fn reset_stream(&mut self, stream_id: u32, error_code: u32, out: &mut Vec<u8>) {
        // The peer may have frames in flight; they are not a violation.
        if self.active_streams.remove(&stream_id).is_some() {
            self.drain_stream(stream_id, false);
        }
        self.open_response_streams.remove(&stream_id);
        self.remove_out_stream(stream_id);
        self.response_trailers.remove(&stream_id);
        self.stream_priorities.remove(&stream_id);
        self.early_credit.remove(&stream_id);
        self.paused_recv_streams.remove(&stream_id);
        write_rst_stream(stream_id, error_code, out);
    }

    pub(super) fn is_idle_connection(&self) -> bool {
        self.active_streams.is_empty()
            && self.active_response_streams() == 0
            && self.out_streams.is_empty()
    }

    /// Start a graceful shutdown (RFC 9113 section 6.8): a first `GOAWAY` that refuses nothing, and a
    /// `PING` whose acknowledgement brings the final one. Requests crossing it are still served.
    pub fn begin_shutdown(&mut self, out: &mut Vec<u8>) {
        if self.goaway_sent || self.shutdown_since.is_some() {
            return;
        }
        self.ensure_server_preface(out);
        self.shutdown_since = Some((self.clock)());
        let mut payload = [0u8; 8];
        payload[..4].copy_from_slice(&MAX_STREAM_ID.to_be_bytes());
        write_frame(FRAME_GOAWAY, 0, 0, &payload, out);
        write_frame(FRAME_PING, 0, 0, PING_SHUTDOWN, out);
    }

    /// A graceful shutdown still waiting to send its final `GOAWAY`.
    pub fn shutdown_pending(&self) -> bool {
        self.shutdown_since.is_some() && !self.goaway_sent
    }

    /// A graceful shutdown with nothing left to send: close once the output has left.
    pub fn shutdown_complete(&self) -> bool {
        self.shutdown_since.is_some() && self.goaway_sent && self.is_idle_connection()
    }

    /// Timers of the connection itself. Returns `true` when it must close now, unsent output or not.
    pub fn tick(&mut self, now: Instant, out: &mut Vec<u8>) -> bool {
        if let Some(since) = self.shutdown_since {
            if !self.goaway_sent {
                if now.saturating_duration_since(since) >= SHUTDOWN_PING_WAIT {
                    self.send_goaway_internal(ERR_NO_ERROR, out);
                }
                return false;
            }
        }
        let Some(interval) = self.cfg.ping_interval else {
            return false;
        };
        if let Some(sent) = self.ping_sent {
            let since = self
                .output_stalled_since()
                .map_or(sent, |stalled| stalled.max(sent));
            return now.saturating_duration_since(since) >= self.cfg.ping_timeout;
        }
        let heard = *self.last_heard.get_or_insert(now);
        if now.saturating_duration_since(heard) >= interval {
            self.ensure_server_preface(out);
            write_frame(FRAME_PING, 0, 0, PING_KEEPALIVE, out);
            self.ping_sent = Some(now);
        }
        false
    }

    /// Send `GOAWAY(NO_ERROR)` at once.
    pub fn send_goaway(&mut self, error_code: u32, out: &mut Vec<u8>) {
        self.send_goaway_internal(error_code, out);
    }

    pub(super) fn send_goaway_internal(&mut self, error_code: u32, out: &mut Vec<u8>) {
        if self.goaway_sent {
            return;
        }
        self.goaway_sent = true;
        let mut payload = [0u8; 8];
        payload[0..4].copy_from_slice(&(self.last_stream_id & 0x7FFF_FFFF).to_be_bytes());
        payload[4..8].copy_from_slice(&error_code.to_be_bytes());
        write_frame(FRAME_GOAWAY, 0, 0, &payload, out);
        if error_code != ERR_NO_ERROR {
            self.closed = true;
        }
    }
}
