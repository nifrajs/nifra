//! Outbound HTTP/2 connection and per-stream flow-control windowing (RFC 9113 §5.2) with
//! RFC 9218 extensible priority scheduling (8 urgency buckets + incremental round-robin).

use std::collections::VecDeque;

use super::frame::{
    write_data_frames, write_rst_stream, StreamPriority, DEFAULT_MAX_FRAME_SIZE,
    ERR_ENHANCE_YOUR_CALM, ERR_FLOW_CONTROL_ERROR,
};
use super::U32Map;

const INITIAL_WINDOW_SIZE: i64 = 65_535;
const MAX_FLOW_WINDOW: i64 = 0x7FFF_FFFF;
/// Largest backlog one stream may park behind a closed window before it is reset.
const MAX_STREAM_QUEUE_BYTES: usize = 16 * 1024 * 1024;
/// Default per-connection queued outbound response budget before resetting with ENHANCE_YOUR_CALM.
pub const DEFAULT_MAX_SEND_BUFFER: usize = 16 * 1024 * 1024;
/// Streams tracked at once; `WINDOW_UPDATE` for unseen ids is ignored beyond this so a peer cannot
/// grow the map (and the per-update scan) without bound.
pub(super) const MAX_TRACKED_STREAMS: usize = 1024;

struct StreamTx {
    window: i64,
    queue: VecDeque<u8>,
    end_stream: bool,
    /// Trailing headers waiting for queued DATA to drain before emitting END_STREAM.
    trailers: Option<Vec<(String, String)>>,
    /// The caller was told to stop writing; it is woken once the queue empties.
    blocked: bool,
    /// RFC 9218 stream priority (`u=0..=7`, `i`).
    priority: StreamPriority,
    /// True while this stream ID is currently present in `priority_queues[priority.urgency]`.
    queued_in_sched: bool,
}

impl StreamTx {
    fn new(window: i64, priority: StreamPriority) -> Self {
        Self {
            window,
            queue: VecDeque::new(),
            end_stream: false,
            trailers: None,
            blocked: false,
            priority,
            queued_in_sched: false,
        }
    }
}

/// Result of queueing response bytes for a stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DataOutcome {
    /// Everything left immediately or is parked within limits and the caller may keep writing.
    Sent,
    /// Bytes are parked behind a closed window; stop writing until the stream is reported drained.
    Backpressured,
    /// The backlog limit was exceeded: the stream was reset and its bytes dropped.
    Overflow,
}

/// Manages outbound HTTP/2 connection-level and stream-level flow-control windows.
pub(crate) struct FlowControl {
    conn_window: i64,
    initial_window: i64,
    max_send_buffer: usize,
    streams: U32Map<StreamTx>,
    /// RFC 9218 urgency buckets (`0` = highest priority, `7` = lowest).
    priority_queues: [VecDeque<u32>; 8],
    queued_total: usize,
    drained: Vec<u32>,
    completed: Vec<u32>,
    ready_trailers: Vec<(u32, Vec<(String, String)>)>,
}

impl Default for FlowControl {
    fn default() -> Self {
        Self {
            conn_window: INITIAL_WINDOW_SIZE,
            initial_window: INITIAL_WINDOW_SIZE,
            max_send_buffer: DEFAULT_MAX_SEND_BUFFER,
            streams: U32Map::default(),
            priority_queues: std::array::from_fn(|_| VecDeque::new()),
            queued_total: 0,
            drained: Vec::new(),
            completed: Vec::new(),
            ready_trailers: Vec::new(),
        }
    }
}

impl FlowControl {
    #[inline]
    pub fn has_pending_events(&self) -> bool {
        !self.drained.is_empty() || !self.completed.is_empty()
    }

    #[inline]
    pub fn has_ready_trailers(&self) -> bool {
        !self.ready_trailers.is_empty()
    }

    /// Streams whose parked backlog emptied since the last call (their writer may resume).
    pub fn take_drained(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.drained)
    }

    /// Streams whose final DATA with `END_STREAM` left the queue since the last call.
    pub fn take_completed(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.completed)
    }

    /// Streams whose queued DATA finished and whose trailing HEADERS are now ready to emit.
    pub fn take_ready_trailers(&mut self) -> Vec<(u32, Vec<(String, String)>)> {
        std::mem::take(&mut self.ready_trailers)
    }

    pub fn set_trailers(&mut self, stream_id: u32, trailers: Vec<(String, String)>) {
        if let Some(st) = self.streams.get_mut(&stream_id) {
            st.trailers = Some(trailers);
        }
    }

    pub fn queued_bytes(&self) -> usize {
        self.queued_total
    }

    /// Bytes this stream alone has parked behind flow control.
    #[inline]
    pub fn stream_queued_bytes(&self, stream_id: u32) -> usize {
        self.streams.get(&stream_id).map_or(0, |s| s.queue.len())
    }

    #[inline]
    pub fn has_queued_data(&self, stream_id: u32) -> bool {
        self.streams
            .get(&stream_id)
            .is_some_and(|s| !s.queue.is_empty())
    }

    pub fn set_max_send_buffer(&mut self, max_bytes: usize) {
        self.max_send_buffer = max_bytes.max(16 * 1024);
    }

    #[cfg(test)]
    pub fn register_stream(&mut self, stream_id: u32) {
        self.register_stream_with_priority(stream_id, StreamPriority::default());
    }

    pub fn register_stream_with_priority(&mut self, stream_id: u32, priority: StreamPriority) {
        if !self.streams.contains_key(&stream_id) && self.streams.len() < MAX_TRACKED_STREAMS {
            self.streams
                .insert(stream_id, StreamTx::new(self.initial_window, priority));
        }
    }

    /// Update RFC 9218 priority for an already-tracked stream. Unseen stream IDs are ignored
    /// so `PRIORITY_UPDATE` frames cannot grow the stream table without bound.
    pub fn set_stream_priority(&mut self, stream_id: u32, priority: StreamPriority) {
        let Some(st) = self.streams.get_mut(&stream_id) else {
            return;
        };
        let old_urgency = (st.priority.urgency & 7) as usize;
        let new_urgency = (priority.urgency & 7) as usize;
        st.priority = priority;
        if st.queued_in_sched && old_urgency != new_urgency {
            self.priority_queues[old_urgency].retain(|&id| id != stream_id);
            self.priority_queues[new_urgency].push_back(stream_id);
        } else if !st.queued_in_sched && (!st.queue.is_empty() || st.end_stream) {
            st.queued_in_sched = true;
            self.priority_queues[new_urgency].push_back(stream_id);
        }
    }

    /// The initial stream window currently in force.
    pub fn initial_window(&self) -> i64 {
        self.initial_window
    }

    /// Apply one `SETTINGS_INITIAL_WINDOW_SIZE` value to every stream, sending nothing. A SETTINGS
    /// frame may carry several and only the last one holds when the frame ends, so the caller
    /// drains once afterwards instead of between entries.
    pub fn set_initial_window(&mut self, new_initial: u32) -> Result<(), u32> {
        let new_val = i64::from(new_initial);
        let delta = new_val - self.initial_window;
        for st in self.streams.values() {
            let next = st.window.saturating_add(delta);
            if next > MAX_FLOW_WINDOW {
                return Err(ERR_FLOW_CONTROL_ERROR);
            }
        }
        self.initial_window = new_val;
        for st in self.streams.values_mut() {
            st.window = st.window.saturating_add(delta);
        }
        Ok(())
    }

    /// Send whatever the current windows allow.
    pub fn drain_ready(&mut self, max_frame_size: usize, out: &mut Vec<u8>) {
        self.flush_all(max_frame_size, out);
    }

    pub fn remove_stream(&mut self, stream_id: u32) {
        if let Some(st) = self.streams.remove(&stream_id) {
            self.queued_total -= st.queue.len();
            if st.queued_in_sched {
                let bucket = (st.priority.urgency & 7) as usize;
                self.priority_queues[bucket].retain(|&id| id != stream_id);
            }
        }
    }

    pub fn on_window_update(
        &mut self,
        stream_id: u32,
        inc: u32,
        max_frame_size: usize,
        out: &mut Vec<u8>,
    ) -> Result<bool, u32> {
        let delta = i64::from(inc);
        if stream_id == 0 {
            if self.conn_window + delta > MAX_FLOW_WINDOW {
                return Err(ERR_FLOW_CONTROL_ERROR);
            }
            self.conn_window += delta;
            self.flush_all(max_frame_size, out);
            Ok(true)
        } else {
            let Some(st) = self.streams.get_mut(&stream_id) else {
                return Ok(true);
            };
            if st.window + delta > MAX_FLOW_WINDOW {
                return Ok(false);
            }
            st.window += delta;
            self.flush_stream(stream_id, usize::MAX, max_frame_size, out);
            Ok(true)
        }
    }

    pub fn write_data(
        &mut self,
        stream_id: u32,
        data: &[u8],
        end_stream: bool,
        max_frame_size: usize,
        out: &mut Vec<u8>,
    ) -> DataOutcome {
        if !self.streams.contains_key(&stream_id) {
            if self.streams.len() >= MAX_TRACKED_STREAMS {
                write_rst_stream(out, stream_id, ERR_ENHANCE_YOUR_CALM);
                return DataOutcome::Overflow;
            }
            self.streams.insert(
                stream_id,
                StreamTx::new(self.initial_window, StreamPriority::default()),
            );
        }
        let has_queued = self
            .streams
            .get(&stream_id)
            .is_some_and(|s| !s.queue.is_empty());

        if has_queued {
            return self.park(stream_id, data, end_stream, max_frame_size, out);
        }

        let Some(st) = self.streams.get_mut(&stream_id) else {
            return DataOutcome::Sent;
        };
        let allow = self.conn_window.min(st.window).max(0) as usize;
        let send_len = data.len().min(allow);
        let done_now = end_stream && send_len == data.len();
        if send_len > 0 || done_now {
            write_data_frames(out, stream_id, &data[..send_len], done_now, max_frame_size);
            self.conn_window -= send_len as i64;
            st.window -= send_len as i64;
        }
        if done_now {
            self.remove_stream(stream_id);
            return DataOutcome::Sent;
        }
        if send_len < data.len() {
            return self.park(
                stream_id,
                &data[send_len..],
                end_stream,
                max_frame_size,
                out,
            );
        }
        if end_stream {
            st.end_stream = true;
            if !st.queued_in_sched {
                st.queued_in_sched = true;
                let bucket = (st.priority.urgency & 7) as usize;
                self.priority_queues[bucket].push_back(stream_id);
            }
        }
        DataOutcome::Sent
    }

    /// Queue `data` behind a closed window, resetting the stream if a backlog limit is exceeded.
    fn park(
        &mut self,
        stream_id: u32,
        data: &[u8],
        end_stream: bool,
        max_frame_size: usize,
        out: &mut Vec<u8>,
    ) -> DataOutcome {
        let Some(st) = self.streams.get_mut(&stream_id) else {
            return DataOutcome::Sent;
        };
        let stream_cap = MAX_STREAM_QUEUE_BYTES.min(self.max_send_buffer);
        if st.queue.len().saturating_add(data.len()) > stream_cap
            || self.queued_total.saturating_add(data.len()) > self.max_send_buffer
        {
            self.remove_stream(stream_id);
            write_rst_stream(out, stream_id, ERR_ENHANCE_YOUR_CALM);
            return DataOutcome::Overflow;
        }
        st.queue.extend(data);
        self.queued_total += data.len();
        if end_stream {
            st.end_stream = true;
        }
        self.flush_stream(stream_id, usize::MAX, max_frame_size, out);
        match self.streams.get_mut(&stream_id) {
            Some(st) if !st.queue.is_empty() => {
                st.blocked = true;
                if !st.queued_in_sched {
                    st.queued_in_sched = true;
                    let bucket = (st.priority.urgency & 7) as usize;
                    self.priority_queues[bucket].push_back(stream_id);
                }
                DataOutcome::Backpressured
            }
            Some(st) if st.end_stream => {
                if !st.queued_in_sched {
                    st.queued_in_sched = true;
                    let bucket = (st.priority.urgency & 7) as usize;
                    self.priority_queues[bucket].push_back(stream_id);
                }
                DataOutcome::Sent
            }
            _ => DataOutcome::Sent,
        }
    }

    /// Drain parked streams in RFC 9218 order: urgency `0` through `7`, serving non-incremental
    /// streams sequentially and interleaving incremental streams in one-frame quanta.
    fn flush_all(&mut self, max_frame_size: usize, out: &mut Vec<u8>) {
        if self.conn_window <= 0 {
            return;
        }
        let quantum = max_frame_size.max(DEFAULT_MAX_FRAME_SIZE);
        for urgency in 0..8 {
            let mut stalled = 0usize;
            while self.conn_window > 0 && stalled < self.priority_queues[urgency].len() {
                let Some(sid) = self.priority_queues[urgency].pop_front() else {
                    break;
                };
                let Some(st) = self.streams.get_mut(&sid) else {
                    continue;
                };
                st.queued_in_sched = false;
                if st.queue.is_empty() && !st.end_stream {
                    continue;
                }
                if st.window <= 0 && !st.queue.is_empty() {
                    // Blocked on its own stream window; re-park without stalling sibling streams.
                    st.queued_in_sched = true;
                    self.priority_queues[urgency].push_back(sid);
                    stalled += 1;
                    continue;
                }
                let limit = if st.priority.incremental {
                    quantum
                } else {
                    usize::MAX
                };
                self.flush_stream(sid, limit, max_frame_size, out);
                stalled = 0;
                if let Some(st) = self.streams.get_mut(&sid) {
                    if !st.queue.is_empty() || st.end_stream {
                        let bucket = (st.priority.urgency & 7) as usize;
                        if !st.queued_in_sched {
                            st.queued_in_sched = true;
                            self.priority_queues[bucket].push_back(sid);
                        }
                    }
                }
            }
            if self.conn_window <= 0 {
                break;
            }
        }
    }

    fn flush_stream(
        &mut self,
        stream_id: u32,
        max_bytes: usize,
        max_frame_size: usize,
        out: &mut Vec<u8>,
    ) {
        let mut remove = false;
        let mut remove_bucket: Option<usize> = None;
        if let Some(st) = self.streams.get_mut(&stream_id) {
            let allow = (self.conn_window.min(st.window).max(0) as usize).min(max_bytes);
            let send_len = st.queue.len().min(allow);
            let done_now = st.end_stream && send_len == st.queue.len();
            if send_len > 0 {
                let mut chunk = Vec::with_capacity(send_len);
                chunk.extend(st.queue.drain(..send_len));
                write_data_frames(out, stream_id, &chunk, done_now, max_frame_size);
                self.conn_window -= send_len as i64;
                st.window -= send_len as i64;
                self.queued_total -= send_len;
            } else if done_now {
                write_data_frames(out, stream_id, &[], true, max_frame_size);
            }
            let mut emit_trailers = false;
            if st.queue.is_empty() && st.trailers.is_some() {
                if let Some(trailers) = st.trailers.take() {
                    self.ready_trailers.push((stream_id, trailers));
                    emit_trailers = true;
                    remove = true;
                }
            }
            if st.queue.is_empty() && st.blocked {
                st.blocked = false;
                if !done_now && !emit_trailers {
                    self.drained.push(stream_id);
                }
            }
            if st.queue.is_empty() && st.queue.capacity() > 65_536 {
                st.queue = VecDeque::new();
            }
            if done_now {
                self.completed.push(stream_id);
                remove = true;
            }
            if remove && st.queued_in_sched {
                st.queued_in_sched = false;
                remove_bucket = Some((st.priority.urgency & 7) as usize);
            }
        }
        if let Some(bucket) = remove_bucket {
            self.priority_queues[bucket].retain(|&id| id != stream_id);
        }
        if remove {
            self.streams.remove(&stream_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::h2::frame::{FrameHeader, FRAME_HEADER_LEN, TYPE_DATA};

    const FRAME: usize = 16_384;

    fn data_stream_order(wire: &[u8]) -> Vec<(u32, usize)> {
        let mut out = Vec::new();
        let mut pos = 0;
        while pos + FRAME_HEADER_LEN <= wire.len() {
            let hdr = FrameHeader::parse(&wire[pos..]).unwrap();
            if hdr.frame_type == TYPE_DATA {
                out.push((hdr.stream_id, hdr.length));
            }
            pos += FRAME_HEADER_LEN + hdr.length;
        }
        out
    }

    #[test]
    fn a_closed_window_backpressures_then_reports_the_drain() {
        let mut flow = FlowControl::default();
        let mut out = Vec::new();
        let data = vec![7u8; 200_000];
        flow.register_stream(1);
        assert_eq!(
            flow.write_data(1, &data, false, FRAME, &mut out),
            DataOutcome::Backpressured
        );
        assert!(flow.take_drained().is_empty());
        assert_eq!(flow.on_window_update(1, 300_000, FRAME, &mut out), Ok(true));
        assert_eq!(flow.on_window_update(0, 300_000, FRAME, &mut out), Ok(true));
        assert_eq!(flow.take_drained(), vec![1]);
        assert_eq!(flow.queued_total, 0);
    }

    #[test]
    fn a_backlog_beyond_the_limit_resets_the_stream_instead_of_growing() {
        let mut flow = FlowControl::default();
        let mut out = Vec::new();
        let chunk = vec![0u8; 1024 * 1024];
        let mut outcome = DataOutcome::Sent;
        for _ in 0..(MAX_STREAM_QUEUE_BYTES / chunk.len() + 2) {
            outcome = flow.write_data(1, &chunk, false, FRAME, &mut out);
            if outcome == DataOutcome::Overflow {
                break;
            }
        }
        assert_eq!(outcome, DataOutcome::Overflow);
        assert_eq!(flow.queued_total, 0);
        assert!(flow.streams.is_empty());
    }

    #[test]
    fn window_updates_for_unseen_streams_cannot_grow_the_map_without_bound() {
        let mut flow = FlowControl::default();
        let mut out = Vec::new();
        for i in 0..(MAX_TRACKED_STREAMS as u32 * 4) {
            assert_eq!(
                flow.on_window_update(2 * i + 1, 1, FRAME, &mut out),
                Ok(true)
            );
        }
        assert!(flow.streams.len() <= MAX_TRACKED_STREAMS);
    }

    #[test]
    fn rfc9218_urgency_orders_lower_urgency_number_first_and_incremental_interleaves() {
        let mut flow = FlowControl::default();
        let mut out = Vec::new();
        // Exhaust connection window (65_535) so subsequent writes park in flow control.
        flow.register_stream(1);
        assert_eq!(
            flow.write_data(1, &vec![0u8; 65_535], true, FRAME, &mut out),
            DataOutcome::Sent
        );
        out.clear();

        // Stream 3: urgency 6 (low), non-incremental.
        // Stream 5: urgency 1 (high), non-incremental.
        // Stream 7 & 9: urgency 3 (default), incremental = true (32 KiB each).
        flow.register_stream_with_priority(
            3,
            StreamPriority {
                urgency: 6,
                incremental: false,
            },
        );
        flow.register_stream_with_priority(
            5,
            StreamPriority {
                urgency: 1,
                incremental: false,
            },
        );
        flow.register_stream_with_priority(
            7,
            StreamPriority {
                urgency: 3,
                incremental: true,
            },
        );
        flow.register_stream_with_priority(
            9,
            StreamPriority {
                urgency: 3,
                incremental: true,
            },
        );

        assert_eq!(
            flow.write_data(3, &vec![b'3'; 16_384], true, FRAME, &mut out),
            DataOutcome::Backpressured
        );
        assert_eq!(
            flow.write_data(5, &vec![b'5'; 16_384], true, FRAME, &mut out),
            DataOutcome::Backpressured
        );
        assert_eq!(
            flow.write_data(7, &vec![b'7'; 32_768], true, FRAME, &mut out),
            DataOutcome::Backpressured
        );
        assert_eq!(
            flow.write_data(9, &vec![b'9'; 32_768], true, FRAME, &mut out),
            DataOutcome::Backpressured
        );
        assert!(out.is_empty());

        // Grant enough connection window for all 4 streams (98_304 bytes).
        assert_eq!(flow.on_window_update(0, 100_000, FRAME, &mut out), Ok(true));
        let order = data_stream_order(&out);
        // Urgency 1 (stream 5) first, then urgency 3 incremental (7, 9, 7, 9), then urgency 6 (stream 3).
        assert_eq!(
            order,
            vec![
                (5, 16_384),
                (7, 16_384),
                (9, 16_384),
                (7, 16_384),
                (9, 16_384),
                (3, 16_384),
            ]
        );
        assert_eq!(flow.queued_total, 0);
    }

    #[test]
    fn priority_update_reorders_already_parked_stream_and_ignores_unseen_streams() {
        let mut flow = FlowControl::default();
        let mut out = Vec::new();
        flow.register_stream(1);
        flow.write_data(1, &vec![0u8; 65_535], true, FRAME, &mut out);
        out.clear();

        flow.register_stream_with_priority(
            3,
            StreamPriority {
                urgency: 5,
                incremental: false,
            },
        );
        flow.register_stream_with_priority(
            5,
            StreamPriority {
                urgency: 2,
                incremental: false,
            },
        );
        flow.write_data(3, &vec![b'3'; 16_384], true, FRAME, &mut out);
        flow.write_data(5, &vec![b'5'; 16_384], true, FRAME, &mut out);

        // Promote stream 3 to urgency 0 and spam unseen streams (must not grow map or queues).
        flow.set_stream_priority(
            3,
            StreamPriority {
                urgency: 0,
                incremental: false,
            },
        );
        for i in 0..5000u32 {
            flow.set_stream_priority(
                100 + i * 2 + 1,
                StreamPriority {
                    urgency: 0,
                    incremental: true,
                },
            );
        }
        assert_eq!(flow.streams.len(), 2);

        assert_eq!(flow.on_window_update(0, 40_000, FRAME, &mut out), Ok(true));
        let order = data_stream_order(&out);
        assert_eq!(order, vec![(3, 16_384), (5, 16_384)]);
    }
}
