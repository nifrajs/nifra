//! Native WebSocket topic pub/sub registry for `nifra-napi2`.

use std::collections::{HashMap, HashSet};

use nifra_io2::UvServer;
use nifra_ws2::{encode_frame, OP_BINARY, OP_TEXT};

use crate::batch::SharedState;
use crate::ws::write_ws_bytes;

#[derive(Default)]
pub(crate) struct WsPubSub {
    /// topic -> set of subscribed `conn_id`s
    topics: HashMap<String, HashSet<u32>>,
    /// `conn_id` -> set of subscribed topic names (for O(topics_per_conn) cleanup on disconnect)
    by_conn: HashMap<u32, HashSet<String>>,
}

impl WsPubSub {
    pub fn subscribe(&mut self, conn_id: u32, topic: &str) {
        let added = self
            .by_conn
            .entry(conn_id)
            .or_default()
            .insert(topic.to_owned());
        if added {
            self.topics
                .entry(topic.to_owned())
                .or_default()
                .insert(conn_id);
        }
    }

    pub fn unsubscribe(&mut self, conn_id: u32, topic: &str) {
        if let Some(conn_topics) = self.by_conn.get_mut(&conn_id) {
            conn_topics.remove(topic);
            if conn_topics.is_empty() {
                self.by_conn.remove(&conn_id);
            }
        }
        if let Some(subs) = self.topics.get_mut(topic) {
            subs.remove(&conn_id);
            if subs.is_empty() {
                self.topics.remove(topic);
            }
        }
    }

    pub fn unsubscribe_all(&mut self, conn_id: u32) {
        let Some(conn_topics) = self.by_conn.remove(&conn_id) else {
            return;
        };
        for topic in conn_topics {
            if let Some(subs) = self.topics.get_mut(&topic) {
                subs.remove(&conn_id);
                if subs.is_empty() {
                    self.topics.remove(&topic);
                }
            }
        }
    }

    pub fn subscribers(&self, topic: &str, exclude: Option<u32>) -> Vec<u32> {
        let Some(subs) = self.topics.get(topic) else {
            return Vec::new();
        };
        subs.iter()
            .copied()
            .filter(|&id| exclude != Some(id))
            .collect()
    }
}

/// Publish a single WebSocket payload to all subscribers of `topic`.
/// Encodes the plain frame once for all non-deflate sockets and returns the count delivered.
pub(crate) fn ws_publish(
    server: &UvServer,
    st: &mut SharedState,
    topic: &str,
    is_binary: bool,
    payload: &[u8],
    exclude_id: Option<u32>,
) -> u32 {
    let targets = st.ws_pubsub.subscribers(topic, exclude_id);
    if targets.is_empty() {
        return 0;
    }
    let opcode = if is_binary { OP_BINARY } else { OP_TEXT };
    let mut plain_frame = Vec::with_capacity(payload.len() + 10);
    encode_frame(opcode, payload, true, &mut plain_frame);

    let mut delivered = 0u32;
    for ws_id in targets {
        let use_deflate = crate::ws::ws_conn_ref(st, ws_id)
            .is_some_and(|w| !w.close_sent() && w.deflate_enabled());
        let ok = if use_deflate {
            let mut frame = std::mem::take(&mut st.scratch_frame);
            frame.clear();
            if let Some(ws) = crate::ws::ws_conn_mut(st, ws_id) {
                ws.encode_outbound(opcode, payload, &mut frame);
            }
            let sent = write_ws_bytes(server, st, ws_id, &frame);
            st.restore_scratch_frame(frame);
            if !sent {
                if let Some(ws) = crate::ws::ws_conn_mut(st, ws_id) {
                    ws.reset_compression();
                }
            }
            sent
        } else {
            write_ws_bytes(server, st, ws_id, &plain_frame)
        };
        if ok {
            delivered += 1;
        }
    }
    delivered
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_empty_topic_subscription() {
        let mut ps = WsPubSub::default();
        ps.subscribe(7, "");
        assert_eq!(ps.subscribers("", None), vec![7]);
        ps.unsubscribe(7, "");
        assert!(ps.subscribers("", None).is_empty());
    }
}
