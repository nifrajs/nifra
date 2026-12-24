//! Inbound HTTP/1.1, HTTP/2, WebSocket, and CONNECT dispatch decomposed by protocol boundary.

use super::callbacks::HttpUvCallbacks;
use super::*;

impl HttpUvCallbacks {
    pub(super) fn on_data_body(
        &mut self,
        conn_id: u32,
        read_buf: &[u8],
        write_buf: &mut Vec<u8>,
    ) -> ConnAction {
        #[cfg(feature = "fault-injection")]
        assert!(!read_buf.starts_with(b"PANIC "), "injected fault");

        let mut consumed = 0usize;
        let mut resume = ChunkResume::default();
        let maybe_h2_preface = read_buf.first() == Some(&b'P')
            && (read_buf.len() == 1 || read_buf.get(1) == Some(&b'R'));

        let special_action = {
            let mut st = self.shared.borrow_mut();
            st.queued_write_at = None;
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
            if !check_special {
                return self.on_h1_data_locked(st, conn_id, read_buf, write_buf, consumed, resume);
            } else if st.conn_meta.get(conn_id).is_some_and(|s| s.refuse_input) {
                SpecialDispatch::Done(ConnAction::Continue {
                    consumed: read_buf.len(),
                })
            } else if st.conn_meta.get(conn_id).is_some_and(|s| s.ws.is_some()) {
                SpecialDispatch::Ws
            } else if let Some(tunnel_id) = st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h1_tunnel.as_ref().map(|t| t.id))
            {
                SpecialDispatch::H1Tunnel(tunnel_id)
            } else if st
                .conn_meta
                .get(conn_id)
                .is_some_and(|s| s.h1_connect_pending)
            {
                let max_head = st.limits.max_body_size.max(64 * 1024);
                let action = if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    let avail = max_head.saturating_sub(slot.h1_connect_head.len());
                    if read_buf.len() > avail {
                        ConnAction::CloseNow
                    } else {
                        slot.h1_connect_head.extend_from_slice(read_buf);
                        ConnAction::Continue {
                            consumed: read_buf.len(),
                        }
                    }
                } else {
                    ConnAction::Continue {
                        consumed: read_buf.len(),
                    }
                };
                SpecialDispatch::Done(action)
            } else {
                let h2_mode = if st.conn_meta.get(conn_id).is_some_and(|s| s.h2.is_some()) {
                    1u8
                } else if st.http2_enabled {
                    if read_buf.starts_with(CLIENT_PREFACE) {
                        let cfg = st.h2_cfg;
                        st.conn_meta.ensure(conn_id).h2 = Some(Box::new(H2Conn::new(cfg)));
                        1u8
                    } else if read_buf.len() < CLIENT_PREFACE.len()
                        && CLIENT_PREFACE.starts_with(read_buf)
                    {
                        2u8
                    } else {
                        0u8
                    }
                } else if read_buf.starts_with(b"PRI * HTTP/2.0") {
                    3u8
                } else {
                    0u8
                };
                match h2_mode {
                    1 => SpecialDispatch::H2,
                    2 => SpecialDispatch::Done(ConnAction::Continue { consumed: 0 }),
                    3 => {
                        // RFC 9113 section 3.3: prior-knowledge H2 disabled answers with 505.
                        write_buffered_response(
                            write_buf,
                            505,
                            &[("content-type", "text/plain"), ("connection", "close")],
                            Some(b"HTTP/2 is not enabled"),
                        );
                        SpecialDispatch::Done(ConnAction::CloseAfterWrite {
                            consumed: read_buf.len(),
                        })
                    }
                    _ => {
                        let has_body_stream = st
                            .conn_meta
                            .get(conn_id)
                            .is_some_and(|s| s.h1_body_stream.is_some());
                        if !has_body_stream {
                            if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                                if let Some(r) = slot.chunk_resume.take() {
                                    resume = *r;
                                }
                            }
                            return self.on_h1_data_locked(
                                st, conn_id, read_buf, write_buf, consumed, resume,
                            );
                        } else {
                            SpecialDispatch::H1BodyStream
                        }
                    }
                }
            }
        };

        match special_action {
            SpecialDispatch::Done(action) => action,
            SpecialDispatch::Ws => self.on_ws_data(conn_id, read_buf, write_buf),
            SpecialDispatch::H1Tunnel(tunnel_id) => {
                let (raw_env, data_ref) = {
                    let st = self.shared.borrow();
                    (st.raw_env, st.on_connect_data_ref)
                };
                // SAFETY: `self.shared` is unborrowed and `raw_env`/`data_ref` are live on the loop thread.
                unsafe { call_js_connect_data(raw_env, data_ref, tunnel_id, read_buf) };
                ConnAction::Continue {
                    consumed: read_buf.len(),
                }
            }
            SpecialDispatch::H2 => self.on_h2_data(conn_id, read_buf, write_buf),
            SpecialDispatch::H1BodyStream => {
                // Delivering the body calls into JS before anything is written for this read.
                self.shared.borrow_mut().queued_write_at = Some(write_buf.len());
                match deliver_h1_body_stream(&self.shared, conn_id, read_buf) {
                    Ok((step_consumed, done)) => {
                        consumed += step_consumed;
                        if !done {
                            return ConnAction::Continue { consumed };
                        }
                        let mut st = self.shared.borrow_mut();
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
                        self.on_h1_data_locked(st, conn_id, read_buf, write_buf, consumed, resume)
                    }
                    Err(_) => handle_h1_stream_body_error(
                        &self.shared,
                        conn_id,
                        write_buf,
                        read_buf.len(),
                    ),
                }
            }
        }
    }
}

enum SpecialDispatch {
    Done(ConnAction),
    Ws,
    H1Tunnel(u32),
    H2,
    H1BodyStream,
}
