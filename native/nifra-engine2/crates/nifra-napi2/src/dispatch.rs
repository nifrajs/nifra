//! HTTP/1.1 connection read dispatcher (`UvCallbacks` implementation).

use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::abi;
use nifra_http2::date;
use nifra_http2::h1::{parse_http1_resume, ChunkResume, ParseError, ParseStatus};
use nifra_io2::{ConnAction, UvCallbacks};

use crate::batch::{invoke_on_batch_unlocked, pack_h1_into_batch, SharedState};
use crate::slab::{HeadStorage, PendingCold, PendingReq};

const MAX_PIPELINED: usize = 1024;

pub(crate) struct H1Callbacks {
    pub shared: Rc<RefCell<SharedState>>,
}

impl UvCallbacks for H1Callbacks {
    fn on_data(&mut self, conn_id: u32, read_buf: &[u8], write_buf: &mut Vec<u8>) -> ConnAction {
        let mut st = self.shared.borrow_mut();
        let mut resume = if let Some(conn) = st.conns.get_mut(conn_id) {
            if conn.h2.is_some() {
                drop(st);
                return crate::h2::on_h2_data(&self.shared, conn_id, read_buf, write_buf);
            }
            if conn.ws.is_some() {
                drop(st);
                return crate::ws::on_ws_data(&self.shared, conn_id, read_buf, write_buf);
            }
            if conn.tunnel {
                drop(st);
                return crate::connect::on_tunnel_data(&self.shared, conn_id, read_buf);
            }
            if conn.refuse_input {
                return ConnAction::Continue {
                    consumed: read_buf.len(),
                };
            }
            std::mem::take(&mut conn.resume)
        } else {
            ChunkResume::default()
        };
        let limits = st.limits;
        let mut consumed = 0usize;

        while consumed < read_buf.len() {
            match parse_http1_resume(&read_buf[consumed..], limits, &mut resume) {
                Ok(ParseStatus::Incomplete) => break,
                Ok(ParseStatus::Complete(req)) => {
                    let req_head = &read_buf[consumed..consumed + req.head_len];
                    consumed += req.total_bytes;

                    if st
                        .conns
                        .get_mut(conn_id)
                        .is_some_and(|c| c.in_flight_len() >= MAX_PIPELINED)
                    {
                        return ConnAction::CloseNow;
                    }

                    let body_slice = req.body.as_ref();
                    let inline_body = body_slice.len() <= abi::INLINE_BODY_MAX;
                    let inline_host = req.host.filter(|h| req.host_valid || h.is_ascii());
                    let needed = req.path.len()
                        + req.query.len()
                        + req.content_type.map_or(0, <[u8]>::len)
                        + inline_host.map_or(0, str::len)
                        + if inline_body { body_slice.len() } else { 0 };
                    if !st.has_batch_room(needed) {
                        drop(st);
                        invoke_on_batch_unlocked(&self.shared);
                        st = self.shared.borrow_mut();
                    }

                    let saved_body = if inline_body || body_slice.is_empty() {
                        None
                    } else {
                        Some(body_slice.to_vec())
                    };
                    let custom_method = (req.method_idx >= 7).then(|| Box::<str>::from(req.method));
                    let cold = (saved_body.is_some() || custom_method.is_some()).then(|| {
                        Box::new(PendingCold {
                            custom_method,
                            body: saved_body,
                            stream: None,
                            h2_stream_id: None,
                        })
                    });

                    let head_off = st.batch_heads.len() as u32;
                    let head_len = req_head.len();
                    st.batch_heads.reserve(head_len);
                    // SAFETY: `reserve(head_len)` guarantees spare capacity; `req_head` does not alias `batch_heads`.
                    unsafe {
                        let dst = st.batch_heads.as_mut_ptr().add(head_off as usize);
                        std::ptr::copy_nonoverlapping(req_head.as_ptr(), dst, head_len);
                        st.batch_heads.set_len(head_off as usize + head_len);
                    }
                    let raw_head = HeadStorage::BatchSlice {
                        off: head_off,
                        len: head_len as u32,
                    };
                    let keep_alive = req.keep_alive;
                    let Some(req_id) = st.insert_pending(PendingReq {
                        conn_id,
                        keep_alive,
                        raw_head,
                        cold,
                    }) else {
                        st.batch_heads.truncate(head_off as usize);
                        let tpl = st.overloaded_tpl;
                        return refuse_h1(
                            &mut st,
                            conn_id,
                            tpl,
                            b"Service Unavailable",
                            write_buf,
                            read_buf.len(),
                        );
                    };

                    if pack_h1_into_batch(&mut st, req_id, &req, inline_host) {
                        st.batch_req_ids.push(req_id);
                        let conn = st.conns.ensure(conn_id);
                        conn.push_req(req_id);
                        if !keep_alive {
                            conn.refuse_input = true;
                            if resume.is_active() {
                                resume = ChunkResume::default();
                            }
                            break;
                        }
                    } else {
                        st.remove_pending(req_id);
                        st.batch_heads.truncate(head_off as usize);
                        let tpl = st.headers_too_large_tpl;
                        return refuse_h1(
                            &mut st,
                            conn_id,
                            tpl,
                            b"Request Header Fields Too Large",
                            write_buf,
                            read_buf.len(),
                        );
                    }

                    if resume.is_active() {
                        resume = ChunkResume::default();
                    }
                }
                Err(err) => {
                    if matches!(err, ParseError::Http2Preface) && st.http2_enabled && consumed == 0
                    {
                        let limits = st.limits;
                        st.conns.ensure(conn_id).h2 =
                            Some(Box::new(crate::h2::H2State::new(limits)));
                        drop(st);
                        return crate::h2::on_h2_data(&self.shared, conn_id, read_buf, write_buf);
                    }
                    let (tpl, body): (u32, &[u8]) = match err {
                        ParseError::Http2Preface if !st.http2_enabled => {
                            (st.h2_unsupported_tpl, b"HTTP Version Not Supported")
                        }
                        ParseError::UriTooLarge => (st.uri_too_large_tpl, b"URI Too Long"),
                        ParseError::HeadersTooLarge => {
                            (st.headers_too_large_tpl, b"Request Header Fields Too Large")
                        }
                        _ => (st.bad_req_tpl, b"Bad Request"),
                    };
                    return refuse_h1(&mut st, conn_id, tpl, body, write_buf, read_buf.len());
                }
            }
        }

        if resume.is_active() {
            st.conns.ensure(conn_id).resume = resume;
        }
        ConnAction::Continue { consumed }
    }

    fn on_turn_end(&mut self) {
        invoke_on_batch_unlocked(&self.shared);
        let (env, cb_ref, resumed) = {
            let mut st = self.shared.borrow_mut();
            if st.pending_writable.is_empty() {
                return;
            }
            (
                st.raw_env,
                st.on_writable_ref,
                std::mem::take(&mut st.pending_writable),
            )
        };
        if cb_ref.is_null() {
            return;
        }
        for req_id in resumed {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_u32(env, cb_ref, req_id) };
        }
    }

    fn on_eof(&mut self, conn_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return true;
        };
        if conn.is_empty() {
            true
        } else {
            conn.eof_close = true;
            false
        }
    }

    fn on_writable(&mut self, conn_id: u32) {
        let (env, cb_ref, req_ids) = {
            let mut st = self.shared.borrow_mut();
            let (env, cb_ref) = (st.raw_env, st.on_writable_ref);
            let mut ids = Vec::new();
            if !cb_ref.is_null() {
                if let Some(conn) = st.conns.get_mut(conn_id) {
                    if let Some(h2) = conn.h2.as_ref() {
                        // Any stream may be waiting on the socket; spurious wakeups are harmless.
                        ids.extend(h2.active_streams.values().copied());
                    } else if let Some(id) = conn.front_req_id() {
                        ids.push(id);
                    }
                }
            }
            (env, cb_ref, ids)
        };
        for req_id in req_ids {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_u32(env, cb_ref, req_id) };
        }
    }

    fn is_conn_idle(&mut self, conn_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        st.conns
            .get_mut(conn_id)
            .is_none_or(|c| c.is_empty() && c.ws.is_none() && c.h2.is_none() && !c.tunnel)
    }

    fn on_disconnect(&mut self, conn_id: u32) {
        let (env, aborted_ref, aborted_ids, ws_close_ref, tunnel_close_ref) = {
            let mut st = self.shared.borrow_mut();
            let mut ids = Vec::new();
            let mut had_ws = false;
            let mut had_tunnel = false;
            if let Some(mut conn) = st.conns.remove(conn_id) {
                had_ws = conn.ws.is_some();
                had_tunnel = conn.tunnel;
                let mut req_ids = Vec::new();
                conn.drain_req_ids(&mut req_ids);
                if let Some(h2) = conn.h2.take() {
                    req_ids.extend(h2.active_streams.into_values());
                }
                for req_id in req_ids {
                    if st.remove_pending(req_id).is_some() {
                        ids.push(req_id);
                    }
                }
            }
            let ws_ref = if had_ws {
                st.on_ws_close_ref
            } else {
                std::ptr::null_mut()
            };
            let tun_ref = if had_tunnel {
                st.on_tunnel_close_ref
            } else {
                std::ptr::null_mut()
            };
            (st.raw_env, st.on_aborted_ref, ids, ws_ref, tun_ref)
        };
        if !aborted_ref.is_null() {
            for req_id in aborted_ids {
                // SAFETY: Event-loop thread with `shared` unborrowed.
                unsafe { crate::callbacks::call_js_u32(env, aborted_ref, req_id) };
            }
        }
        if !ws_close_ref.is_null() {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_ws_close(env, ws_close_ref, conn_id, 1006, "") };
        }
        if !tunnel_close_ref.is_null() {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { crate::callbacks::call_js_u32(env, tunnel_close_ref, conn_id) };
        }
    }
}

fn refuse_h1(
    st: &mut SharedState,
    conn_id: u32,
    tpl: u32,
    body: &[u8],
    write_buf: &mut Vec<u8>,
    consumed: usize,
) -> ConnAction {
    let (sec, date_text) = date::now_cached();
    let has_pending = st.conns.get_mut(conn_id).is_some_and(|c| !c.is_empty());
    if has_pending {
        // Park behind earlier unanswered pipelined requests to preserve FIFO order.
        let mut frame = Vec::with_capacity(160 + body.len());
        st.templates
            .write_prepared_at(tpl, sec, &date_text, body, &mut frame);
        let conn = st.conns.ensure(conn_id);
        conn.refuse_input = true;
        conn.push_parked(frame, true);
        ConnAction::Continue { consumed }
    } else {
        st.templates
            .write_prepared_at(tpl, sec, &date_text, body, write_buf);
        st.conns.ensure(conn_id).refuse_input = true;
        ConnAction::CloseAfterWrite { consumed }
    }
}
