//! HTTP/2 outbound flow-control windows, buffering, and RFC 9218 fair flushing.

use super::*;

/// A response body still owed to the peer: sent as its flow-control windows open.
pub(super) struct OutStream {
    pub(super) window: i64,
    pub(super) buf: Vec<u8>,
    pub(super) sent: usize,
    pub(super) end: bool,
    pub(super) blocked: bool,
    pub(super) priority: StreamPriority,
    /// Encoded trailer block that closes the stream once `buf` has gone.
    pub(super) trailers: Option<Vec<u8>>,
}

impl OutStream {
    pub(super) fn new(window: i64, priority: StreamPriority) -> Self {
        Self {
            window,
            buf: Vec::new(),
            sent: 0,
            end: false,
            blocked: false,
            priority,
            trailers: None,
        }
    }

    pub(super) fn backlog(&self) -> usize {
        self.buf.len() - self.sent
    }
}

impl H2Conn {
    pub(super) fn remove_out_stream(&mut self, stream_id: u32) {
        if let Some(stream) = self.out_streams.remove(&stream_id) {
            self.queued_bytes -= stream.backlog();
            self.queued_streams.remove(&stream.priority.key(stream_id));
        }
    }

    pub(super) fn new_out_stream(&mut self, stream_id: u32) -> OutStream {
        let credit = self.early_credit.remove(&stream_id).unwrap_or(0);
        let priority = self
            .stream_priorities
            .remove(&stream_id)
            .unwrap_or_default();
        OutStream::new(self.peer_initial_window + credit, priority)
    }

    /// Write `DATA` for a streamed HTTP/2 response, as far as the peer's flow-control windows allow;
    /// the rest waits for its `WINDOW_UPDATE`. Returns `false` when too much is waiting, and the
    /// writer should pause until the stream shows up in [`H2FeedResult::writable`].
    pub fn write_stream_data(
        &mut self,
        stream_id: u32,
        chunk: &[u8],
        end_stream: bool,
        out: &mut Vec<u8>,
    ) -> bool {
        if !self.open_response_streams.contains_key(&stream_id) {
            return true;
        }
        if end_stream {
            self.open_response_streams.remove(&stream_id);
        }
        self.queue_data(stream_id, chunk, end_stream, out);
        let crowded = self.queued_response_bytes() > self.cfg.max_send_buffer;
        match self.out_streams.get_mut(&stream_id) {
            Some(os) if os.backlog() > STREAM_BACKLOG_LIMIT || (crowded && os.backlog() > 0) => {
                os.blocked = true;
                false
            }
            _ => true,
        }
    }

    /// Queue a reply the peer's own traffic provoked, such as a WebSocket pong. No writer waits on
    /// it to slow down, so a stream that leaves more than `max_send_buffer` held is reset: `false`
    /// then. What the peer's windows take at once is not held.
    pub fn write_reply(
        &mut self,
        stream_id: u32,
        data: &[u8],
        end_stream: bool,
        out: &mut Vec<u8>,
    ) -> bool {
        self.write_stream_data(stream_id, data, end_stream, out);
        if self.queued_response_bytes() > self.cfg.max_send_buffer
            && self.stream_queued_bytes(stream_id) > 0
        {
            self.fault(stream_id, ERR_ENHANCE_YOUR_CALM, out);
            return false;
        }
        true
    }

    /// Queue `data` for a response stream and send what the windows allow.
    pub(super) fn queue_data(
        &mut self,
        stream_id: u32,
        data: &[u8],
        end_stream: bool,
        out: &mut Vec<u8>,
    ) {
        if data.is_empty() && !end_stream {
            return;
        }
        if !self.out_streams.contains_key(&stream_id) {
            // A whole body that fits the open windows needs no bookkeeping.
            let credit = self.early_credit.get(&stream_id).copied().unwrap_or(0);
            let room = (self.peer_initial_window + credit)
                .min(self.conn_send_window)
                .max(0) as usize;
            if end_stream && data.len() <= room {
                self.early_credit.remove(&stream_id);
                self.stream_priorities.remove(&stream_id);
                let trailers = self.response_trailers.remove(&stream_id);
                if !data.is_empty() || trailers.is_none() {
                    let end = trailers.is_none();
                    write_data_frames(stream_id, data, end, self.peer_max_frame_size, out);
                    self.conn_send_window -= data.len() as i64;
                    self.conn_send_deficit =
                        self.conn_send_deficit.saturating_add(data.len() as u64);
                }
                if let Some(block) = trailers {
                    let max_frame = self.peer_max_frame_size;
                    write_trailers(&mut self.encoder, stream_id, &block, max_frame, out);
                }
                return;
            }
            let os = self.new_out_stream(stream_id);
            self.out_streams.insert(stream_id, os);
        }
        if self.queued_response_bytes() == 0 {
            self.out_progress = None;
        }
        if let Some(os) = self.out_streams.get_mut(&stream_id) {
            // Streamed chunks that fit the open windows can be framed from the caller's slice.
            if !end_stream && !os.blocked && os.backlog() == 0 {
                let room = os.window.min(self.conn_send_window).max(0) as usize;
                if data.len() <= room {
                    write_data_frames(stream_id, data, false, self.peer_max_frame_size, out);
                    os.window -= data.len() as i64;
                    self.conn_send_window -= data.len() as i64;
                    self.conn_send_deficit =
                        self.conn_send_deficit.saturating_add(data.len() as u64);
                    if self.queued_bytes > 0 {
                        self.out_progress = Some((self.clock)());
                    }
                    return;
                }
            }
            os.buf.extend_from_slice(data);
            self.queued_bytes += data.len();
            os.end |= end_stream;
            if end_stream {
                os.trailers = self.response_trailers.remove(&stream_id);
            }
        }
        self.flush_stream(stream_id, out, &mut Vec::new());
    }

    /// Send as much of one stream's queued response as the windows allow.
    pub(super) fn flush_stream(
        &mut self,
        stream_id: u32,
        out: &mut Vec<u8>,
        writable: &mut Vec<u32>,
    ) {
        self.flush_stream_limit(stream_id, None, out, writable);
    }

    /// Send up to `max_frames` (or all available when `None`) of one stream's queued response.
    pub(super) fn flush_stream_limit(
        &mut self,
        stream_id: u32,
        max_frames: Option<usize>,
        out: &mut Vec<u8>,
        writable: &mut Vec<u32>,
    ) {
        let max_frame = self.peer_max_frame_size;
        let now = (self.clock)();
        let Some(os) = self.out_streams.get_mut(&stream_id) else {
            return;
        };
        let key = os.priority.key(stream_id);
        let mut finished = false;
        let mut frames_sent = 0usize;
        // Progress restarts the stall clock; a backlog that cannot move leaves it running.
        if os.backlog() > 0 {
            if os.window.min(self.conn_send_window) > 0 {
                self.out_progress = Some(now);
            } else {
                self.out_progress.get_or_insert(now);
            }
        }
        while os.backlog() > 0 && max_frames.is_none_or(|limit| frames_sent < limit) {
            let room = os.window.min(self.conn_send_window).max(0) as usize;
            if room == 0 {
                break;
            }
            let n = os.backlog().min(room).min(max_frame);
            let last = os.end && n == os.backlog() && os.trailers.is_none();
            write_frame(
                FRAME_DATA,
                if last { FLAG_END_STREAM } else { 0 },
                stream_id,
                &os.buf[os.sent..os.sent + n],
                out,
            );
            os.sent += n;
            self.queued_bytes -= n;
            os.window -= n as i64;
            self.conn_send_window -= n as i64;
            self.conn_send_deficit = self.conn_send_deficit.saturating_add(n as u64);
            frames_sent += 1;
            finished = last;
        }
        if os.backlog() == 0 {
            if os.end && !finished {
                match os.trailers.take() {
                    Some(block) => {
                        write_trailers(&mut self.encoder, stream_id, &block, max_frame, out);
                    }
                    None => write_frame(FRAME_DATA, FLAG_END_STREAM, stream_id, &[], out),
                }
                finished = true;
            }
            os.buf.clear();
            os.sent = 0;
        } else if os.sent >= 64 * 1024 && os.sent * 2 >= os.buf.len() {
            os.buf.drain(..os.sent);
            os.sent = 0;
        }
        if finished {
            self.remove_out_stream(stream_id);
            return;
        }
        if os.backlog() > 0 && os.window > 0 {
            self.queued_streams.insert(key);
        } else {
            self.queued_streams.remove(&key);
        }
        if os.blocked && os.backlog() <= STREAM_BACKLOG_LIMIT / 2 {
            os.blocked = false;
            writable.push(stream_id);
        }
    }

    /// Send waiting streams by RFC 9218 priority, lowest urgency first. At one urgency,
    /// non-incremental streams go in id order and incremental ones round-robin; with both kinds
    /// waiting they take turns a frame at a time, so neither starves (§10).
    pub(super) fn flush_all(&mut self, out: &mut Vec<u8>, writable: &mut Vec<u32>) {
        for urgency in 0..=7u8 {
            let level = usize::from(urgency);
            while self.conn_send_window > 0 {
                let first = self.queued_after(urgency, false, 0).next();
                let last = self.last_incremental_stream[level];
                let shared = self
                    .queued_after(urgency, true, last)
                    .next()
                    .or_else(|| self.queued_after(urgency, true, 0).next());
                let incremental = match (first, shared) {
                    (None, None) => break,
                    (Some(_), Some(_)) => {
                        let turn = self.incremental_turn[level];
                        self.incremental_turn[level] = !turn;
                        turn
                    }
                    (first, _) => first.is_none(),
                };
                if let Some(id) = shared.filter(|_| incremental) {
                    self.last_incremental_stream[level] = id;
                    self.flush_stream_limit(id, Some(1), out, writable);
                } else if let Some(id) = first {
                    self.flush_stream_limit(id, shared.map(|_| 1), out, writable);
                }
            }
        }
    }

    /// Queued stream ids above `id` in one priority class.
    pub(super) fn queued_after(
        &self,
        urgency: u8,
        incremental: bool,
        id: u32,
    ) -> impl Iterator<Item = u32> + '_ {
        self.queued_streams
            .range((
                Excluded((urgency, incremental, id)),
                Included((urgency, incremental, u32::MAX)),
            ))
            .map(|&(_, _, id)| id)
    }

    /// Pause or resume per-stream `WINDOW_UPDATE` credits for streaming uploads / WebSockets.
    pub fn set_stream_recv_paused(&mut self, stream_id: u32, paused: bool, out: &mut Vec<u8>) {
        if paused {
            self.paused_recv_streams.entry(stream_id).or_insert(0);
        } else if let Some(held) = self.paused_recv_streams.remove(&stream_id) {
            if held > 0 && self.active_streams.contains_key(&stream_id) {
                write_frame(FRAME_WINDOW_UPDATE, 0, stream_id, &held.to_be_bytes(), out);
            }
        }
    }
}
