//! RFC 9218 extensible HTTP/2 stream priority parsing and updates.

use super::*;

/// RFC 9218 extensible stream priority: lower `urgency` (0..=7, default 3) goes first,
/// and `incremental` streams at the same urgency interleave frames round-robin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct StreamPriority {
    pub(super) urgency: u8,
    pub(super) incremental: bool,
}

impl StreamPriority {
    /// Send order: urgency, then non-incremental before incremental, then stream id.
    pub(super) fn key(self, stream_id: u32) -> (u8, bool, u32) {
        (self.urgency, self.incremental, stream_id)
    }
}

impl Default for StreamPriority {
    fn default() -> Self {
        Self {
            urgency: 3,
            incremental: false,
        }
    }
}

/// An sf-integer in 0..=7. It allows `00` and `-0` but no `+`, which `parse` would accept.
pub(super) fn urgency_value(val: &str) -> Option<u8> {
    if val.starts_with('+') {
        return None;
    }
    val.parse::<u8>()
        .ok()
        .or_else(|| {
            let digits = val.strip_prefix('-')?;
            (!digits.is_empty() && digits.bytes().all(|b| b == b'0')).then_some(0)
        })
        .filter(|urgency| *urgency <= 7)
}

/// Parse an RFC 9218 `Priority` dictionary field (`u=0..7`, `i` / `i=?1` / `i=?0`).
/// Unknown parameters and malformed members are ignored per RFC 9218 §4.
pub(super) fn parse_priority_header(value: &str) -> StreamPriority {
    let mut parser = PriorityParser::default();
    parser.push(value);
    parser.finish()
}

/// Stateful RFC 9218 `Priority` dictionary parser that carries quote/escape state across
/// repeated field lines (RFC 9110 §5.3 / RFC 8941 §3.2) with zero allocations.
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct PriorityParser {
    prio: StreamPriority,
    quoted: bool,
    escaped: bool,
}

impl PriorityParser {
    pub(super) fn push(&mut self, value: &str) {
        let mut continuing = self.quoted;
        if self.quoted {
            // Joining field lines with `", "` consumes any trailing backslash escape on `,`.
            self.escaped = false;
        }
        // A comma inside a quoted string does not end a Dictionary member.
        let member_end = |c: char| {
            if self.escaped {
                self.escaped = false;
            } else if self.quoted && c == '\\' {
                self.escaped = true;
            } else if c == '"' {
                self.quoted = !self.quoted;
            } else {
                return c == ',' && !self.quoted;
            }
            false
        };
        for raw_member in value.split(member_end) {
            if continuing {
                continuing = false;
                continue;
            }
            let member = raw_member.trim();
            if member.is_empty() {
                continue;
            }
            // Strip optional Structured Fields parameters (`;foo=bar`).
            let core = member.split(';').next().unwrap_or("").trim();
            // A bare key is Boolean true.
            let (key, val) = core
                .split_once('=')
                .map_or((core, "?1"), |(k, v)| (k.trim(), v.trim()));
            // The last value of a key replaces earlier ones, even when it is then unusable.
            match key {
                "u" => {
                    self.prio.urgency =
                        urgency_value(val).unwrap_or(StreamPriority::default().urgency);
                }
                "i" => self.prio.incremental = val == "?1",
                _ => {}
            }
        }
    }

    pub(super) fn finish(self) -> StreamPriority {
        self.prio
    }
}

impl H2Conn {
    /// RFC 9218 §7.1. `Err` is the connection error code.
    pub(super) fn priority_update(&mut self, stream_id: u32, payload: &[u8]) -> Result<(), u32> {
        if stream_id != 0 {
            return Err(ERR_PROTOCOL_ERROR);
        }
        let Some((id, value)) = payload.split_first_chunk::<4>() else {
            return Err(ERR_FRAME_SIZE_ERROR);
        };
        let id = u32::from_be_bytes(*id) & 0x7FFF_FFFF;
        // Nothing is ever pushed, so an even id names an idle push stream.
        if id & 1 == 0 {
            return Err(ERR_PROTOCOL_ERROR);
        }
        let Ok(value) = std::str::from_utf8(value) else {
            return Ok(());
        };
        let priority = parse_priority_header(value);
        if id > self.seen_stream_id {
            if !self.idle_priorities.contains_key(&id)
                && self.open_stream_count() + self.idle_priorities.len()
                    >= self.cfg.max_concurrent_streams as usize
            {
                return Err(ERR_PROTOCOL_ERROR);
            }
            self.idle_priorities.insert(id, priority);
        } else if let Some(os) = self.out_streams.get_mut(&id) {
            if self.queued_streams.remove(&os.priority.key(id)) {
                self.queued_streams.insert(priority.key(id));
            }
            os.priority = priority;
        } else if self.open_response_streams.contains_key(&id)
            || self
                .active_streams
                .get(&id)
                .is_some_and(|st| !(st.streaming || st.is_ws_connect || st.is_connect_tunnel))
        {
            // Kept only while a response is still to come, so nothing is left behind.
            self.stream_priorities.insert(id, priority);
        }
        Ok(())
    }

    /// The buffered priority of a stream being opened. Lower ids can no longer open.
    pub(super) fn take_idle_priority(&mut self, stream_id: u32) -> Option<StreamPriority> {
        let later = self.idle_priorities.split_off(&(stream_id + 1));
        std::mem::replace(&mut self.idle_priorities, later).remove(&stream_id)
    }
}
