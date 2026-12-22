//! Inbound HTTP/1.1 WebSocket frame decoding and JS event dispatch.

use super::callbacks::HttpUvCallbacks;
use super::*;

impl HttpUvCallbacks {
    /// Upgraded HTTP/1.1 WebSocket connection: decode RFC 6455 frames and emit JS events.
    pub(super) fn on_ws_data(
        &self,
        conn_id: u32,
        read_buf: &[u8],
        write_buf: &mut Vec<u8>,
    ) -> ConnAction {
        let feed = {
            let mut st = self.shared.borrow_mut();
            let Some(ws) = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|s| s.ws.as_deref_mut())
            else {
                return ConnAction::CloseNow;
            };
            ws.awaiting_pong.set(false);
            let feed = ws.conn.feed(read_buf, write_buf);
            if feed
                .events
                .iter()
                .any(|e| matches!(e, WsEvent::Close { .. }))
            {
                ws.close_emitted = true;
            }
            feed
        };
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
                        unsubscribe_all_ws_topics(&mut self.shared.borrow_mut(), conn_id, topics);
                    }
                    call_js_ws_close(raw_env, close_ref, conn_id, *code, reason);
                },
            }
        }
        if feed.close_after_write {
            ConnAction::CloseAfterWrite {
                consumed: feed.consumed,
            }
        } else {
            ConnAction::Continue {
                consumed: feed.consumed,
            }
        }
    }
}
