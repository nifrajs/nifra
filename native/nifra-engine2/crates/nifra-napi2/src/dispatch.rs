//! HTTP/1.1 connection read dispatcher (`UvCallbacks` implementation).

use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::abi;
use nifra_http2::date;
use nifra_http2::h1::{parse_http1_resume, ChunkResume, ParseError, ParseStatus};
use nifra_io2::{ConnAction, UvCallbacks};

use crate::batch::{invoke_on_batch_unlocked, pack_h1_into_batch, SharedState};
use crate::dispatch_events::{handle_disconnect, handle_writable, refuse_h1};
use crate::slab::{HeadStorage, PendingCold, PendingReq};

const MAX_PIPELINED: usize = 1024;

pub(crate) struct H1Callbacks {
    pub shared: Rc<RefCell<SharedState>>,
}

impl H1Callbacks {
    fn read_h1(&mut self, conn_id: u32, read_buf: &[u8], write_buf: &mut Vec<u8>) -> ConnAction {
        #[cfg(feature = "fault-injection")]
        assert!(!read_buf.starts_with(b"PANIC "), "injected fault");

        let mut consumed = 0usize;
        let mut st = self.shared.borrow_mut();
        if let Some(conn) = st.conns.get_mut(conn_id) {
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
            if conn.pending_connect_req_id.is_some() {
                const MAX_PENDING_CONNECT_BYTES: usize = 256 * 1024;
                if !read_buf.is_empty() {
                    let head = conn.tunnel_head.get_or_insert_with(Vec::new);
                    if head.len().saturating_add(read_buf.len()) > MAX_PENDING_CONNECT_BYTES {
                        return ConnAction::CloseNow;
                    }
                    head.extend_from_slice(read_buf);
                }
                return ConnAction::Continue {
                    consumed: read_buf.len(),
                };
            }
            if conn.body_stream.is_some() {
                drop(st);
                match crate::req_body::feed_req_body(&self.shared, conn_id, read_buf) {
                    crate::req_body::BodyFeedOutcome::NeedMore { consumed: c } => {
                        return ConnAction::Continue { consumed: c };
                    }
                    crate::req_body::BodyFeedOutcome::Done {
                        consumed: c,
                        close_input,
                    } => {
                        if close_input {
                            return ConnAction::Continue {
                                consumed: read_buf.len(),
                            };
                        }
                        consumed = c;
                    }
                    crate::req_body::BodyFeedOutcome::Malformed => return ConnAction::CloseNow,
                }
                st = self.shared.borrow_mut();
                // A body callback may have closed the server; its state is gone, so stop parsing.
                if st.on_batch_ref.is_null() {
                    return ConnAction::CloseNow;
                }
            }
        }
        let mut resume = if let Some(conn) = st.conns.get_mut(conn_id) {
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

        while consumed < read_buf.len() {
            match parse_http1_resume(&read_buf[consumed..], limits, &mut resume) {
                Ok(ParseStatus::Incomplete) => break,
                Ok(ParseStatus::ExpectContinue) => {
                    emit_expect_continue(&mut st, conn_id, write_buf);
                    break;
                }
                Ok(ParseStatus::HeadStream {
                    req,
                    kind,
                    expect_continue,
                }) => {
                    let req_head = &read_buf[consumed..consumed + req.head_len];
                    let head_fresh = consumed > 0;
                    consumed += req.head_len;
                    if st
                        .conns
                        .get_mut(conn_id)
                        .is_some_and(|c| c.in_flight_len() >= MAX_PIPELINED)
                    {
                        return ConnAction::CloseNow;
                    }
                    st.conns.ensure(conn_id).body_head_fresh = head_fresh;
                    drop(st);
                    match crate::req_body::start_head_stream(
                        &self.shared,
                        conn_id,
                        &req,
                        req_head,
                        kind,
                        expect_continue,
                        &read_buf[consumed..],
                        write_buf,
                    ) {
                        crate::req_body::StartHeadOutcome::Overloaded => {
                            let mut st = self.shared.borrow_mut();
                            let tpl = st.overloaded_tpl;
                            return refuse_h1(
                                &mut st,
                                conn_id,
                                tpl,
                                b"Service Unavailable",
                                write_buf,
                                read_buf.len(),
                            );
                        }
                        crate::req_body::StartHeadOutcome::Closed => {
                            return ConnAction::CloseAfterWrite {
                                consumed: read_buf.len(),
                            }
                        }
                        crate::req_body::StartHeadOutcome::Failed => {
                            let mut st = self.shared.borrow_mut();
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
                        crate::req_body::StartHeadOutcome::Started(
                            crate::req_body::BodyFeedOutcome::NeedMore { consumed: c },
                        ) => {
                            return ConnAction::Continue {
                                consumed: consumed + c,
                            };
                        }
                        crate::req_body::StartHeadOutcome::Started(
                            crate::req_body::BodyFeedOutcome::Done {
                                consumed: c,
                                close_input,
                            },
                        ) => {
                            consumed += c;
                            if close_input {
                                return ConnAction::Continue {
                                    consumed: read_buf.len(),
                                };
                            }
                        }
                        crate::req_body::StartHeadOutcome::Started(
                            crate::req_body::BodyFeedOutcome::Malformed,
                        ) => {
                            return ConnAction::CloseNow;
                        }
                    }
                    st = self.shared.borrow_mut();
                    if st.on_batch_ref.is_null() {
                        return ConnAction::CloseNow;
                    }
                    if resume.is_active() {
                        resume = ChunkResume::default();
                    }
                }
                Ok(ParseStatus::Complete(req)) => {
                    let req_head = &read_buf[consumed..consumed + req.head_len];
                    consumed += req.total_bytes;

                    if !st.fast_routes.is_empty()
                        && !req.is_ws_upgrade
                        && req.host_valid
                        && !(req.method_idx == 1 && nifra_http2::h1::has_browser_origin(req_head))
                        && st.conns.get_mut(conn_id).is_none_or(|c| c.is_empty())
                    {
                        let (sec, date_text) = date::now_cached();
                        let SharedState {
                            ref fast_routes,
                            ref mut templates,
                            ..
                        } = *st;
                        if fast_routes.try_respond(
                            req.method_idx,
                            req.path,
                            req.query,
                            req.over_max_body,
                            templates,
                            sec,
                            &date_text,
                            write_buf,
                        ) {
                            if resume.is_active() {
                                resume = ChunkResume::default();
                            }
                            if !req.keep_alive {
                                let conn = st.conns.ensure(conn_id);
                                conn.h1_started = true;
                                conn.refuse_input = true;
                                return ConnAction::CloseAfterWrite { consumed };
                            }
                            st.conns.ensure(conn_id).h1_started = true;
                            continue;
                        }
                    }

                    if st
                        .conns
                        .get_mut(conn_id)
                        .is_some_and(|c| c.in_flight_len() >= MAX_PIPELINED)
                    {
                        return ConnAction::CloseNow;
                    }

                    let body_slice = req.body.as_ref();
                    let inline_body = body_slice.len() <= abi::INLINE_BODY_MAX;
                    let (inline_host, head_bytes) = batch_head_bytes(&req);
                    let needed = head_bytes + if inline_body { body_slice.len() } else { 0 };
                    if !st.has_batch_room(needed) {
                        stage_output(&mut st, conn_id, write_buf);
                        let existed = st.conns.get(conn_id).is_some();
                        drop(st);
                        invoke_on_batch_unlocked(&self.shared);
                        st = self.shared.borrow_mut();
                        if st.on_batch_ref.is_null() {
                            return ConnAction::CloseNow;
                        }
                        // Metadata is also dropped when a flushed response ends the connection,
                        // with output still queued: close after it, never discard it.
                        if existed && st.conns.get(conn_id).is_none() {
                            return ConnAction::CloseAfterWrite {
                                consumed: read_buf.len(),
                            };
                        }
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
                            ..Default::default()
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

                    let is_connect = req.method.eq_ignore_ascii_case("CONNECT");
                    if pack_h1_into_batch(&mut st, req_id, &req, inline_host, 0) {
                        st.batch_req_ids.push(req_id);
                        let conn = st.conns.ensure(conn_id);
                        conn.h1_started = true;
                        conn.push_req(req_id);
                        if is_connect {
                            conn.pending_connect_req_id = Some(req_id);
                            if consumed < read_buf.len() {
                                conn.tunnel_head = Some(read_buf[consumed..].to_vec());
                                consumed = read_buf.len();
                            }
                            if resume.is_active() {
                                resume = ChunkResume::default();
                            }
                            break;
                        }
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
                    if matches!(err, ParseError::Http2Preface)
                        && st.http2_enabled
                        && consumed == 0
                        && !st.conns.get(conn_id).is_some_and(|c| c.h1_started)
                    {
                        let limits = st.limits;
                        let h2_config = st.h2_config;
                        st.conns.ensure(conn_id).h2 =
                            Some(Box::new(crate::h2::H2State::new(limits, h2_config)));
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

    /// Output staged ahead of a mid-read JS dispatch sits first in the connection FIFO so a
    /// synchronous JS reply cannot overtake it; once the read ends, everything now ready is
    /// appended to `write_buf` in wire order.
    #[cold]
    fn release_staged_output(
        &mut self,
        conn_id: u32,
        write_buf: &mut Vec<u8>,
        action: ConnAction,
    ) -> ConnAction {
        let mut st = self.shared.borrow_mut();
        st.output_staged = false;
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return action;
        };
        if conn.head_req_id != 0 {
            return action;
        }
        let mut should_close = false;
        conn.finish_head(write_buf, &mut should_close);
        let promoted = conn.head_req_id;
        if promoted != 0 && !should_close {
            // A promoted head that was waiting to write its response head is told once the
            // staged bytes ahead of it have gone out (`on_turn_end` runs after the write).
            let waiting = st
                .pending
                .get(promoted)
                .and_then(|p| p.cold.as_ref())
                .is_some_and(|c| c.waiting_head);
            if waiting {
                st.pending_writable.push(promoted);
            }
        }
        match action {
            ConnAction::Continue { consumed } if should_close => {
                if let Some(conn) = st.conns.get_mut(conn_id) {
                    conn.refuse_input = true;
                }
                ConnAction::CloseAfterWrite { consumed }
            }
            other => other,
        }
    }
}

impl UvCallbacks for H1Callbacks {
    fn on_data(&mut self, conn_id: u32, read_buf: &[u8], write_buf: &mut Vec<u8>) -> ConnAction {
        let action = self.read_h1(conn_id, read_buf, write_buf);
        if self.shared.borrow().output_staged {
            return self.release_staged_output(conn_id, write_buf, action);
        }
        action
    }

    fn on_turn_end(&mut self) {
        invoke_on_batch_unlocked(&self.shared);
        let (resumed, drained_tunnels, drained_ws) = {
            let mut st = self.shared.borrow_mut();
            let resumed = if st.pending_writable.is_empty() {
                Vec::new()
            } else {
                std::mem::take(&mut st.pending_writable)
            };
            let tunnels = if st.pending_tunnel_drain.is_empty() {
                Vec::new()
            } else {
                std::mem::take(&mut st.pending_tunnel_drain)
            };
            let ws = if st.pending_ws_drain.is_empty() {
                Vec::new()
            } else {
                std::mem::take(&mut st.pending_ws_drain)
            };
            (resumed, tunnels, ws)
        };
        for req_id in resumed {
            let (env, cb_ref) = {
                let st = self.shared.borrow();
                (st.raw_env, st.on_writable_ref)
            };
            if cb_ref.is_null() {
                break;
            }
            // SAFETY: Event-loop thread with `shared` unborrowed; callback ref reacquired per iteration.
            unsafe { crate::callbacks::call_js_u32(env, cb_ref, req_id) };
        }
        for tid in drained_tunnels {
            let (env, drain_ref) = {
                let st = self.shared.borrow();
                (st.raw_env, st.on_tunnel_drain_ref)
            };
            if drain_ref.is_null() {
                break;
            }
            // SAFETY: Event-loop thread with `shared` unborrowed; callback ref reacquired per iteration.
            unsafe { crate::callbacks::call_js_u32(env, drain_ref, tid) };
        }
        for ws_id in drained_ws {
            let (env, drain_ref) = {
                let st = self.shared.borrow();
                (st.raw_env, st.on_ws_drain_ref)
            };
            if drain_ref.is_null() {
                break;
            }
            // SAFETY: Event-loop thread with `shared` unborrowed; callback ref reacquired per iteration.
            unsafe { crate::callbacks::call_js_u32(env, drain_ref, ws_id) };
        }
        crate::server_ops::fire_deferred_ws_closes(&self.shared);
    }

    fn on_eof(&mut self, conn_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return true;
        };
        if let Some(ref h2) = conn.h2 {
            let h2_busy = !h2.active_streams.is_empty()
                || !h2.tunnel_streams.is_empty()
                || !h2.ws_streams.is_empty();
            return !h2_busy;
        }
        if conn.tunnel {
            // The peer's FIN ends only its sending side; the handler may still reply.
            let (env, eof_ref) = (st.raw_env, st.on_tunnel_eof_ref);
            drop(st);
            if !eof_ref.is_null() {
                // SAFETY: Event-loop thread with `shared` unborrowed.
                unsafe { crate::callbacks::call_js_u32(env, eof_ref, conn_id) };
            }
            return false;
        }
        if conn.pending_connect_req_id.is_some() {
            // Replayed as end-of-input once the handler accepts the tunnel.
            conn.eof_close = true;
            return false;
        }
        if conn.is_empty() || conn.body_stream.is_some() {
            true
        } else {
            conn.eof_close = true;
            false
        }
    }

    fn on_writable(&mut self, conn_id: u32) {
        handle_writable(&self.shared, conn_id);
    }

    fn is_conn_idle(&mut self, conn_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        st.conns.get_mut(conn_id).is_none_or(|c| {
            let h2_idle = c.h2.as_ref().is_none_or(|h2| {
                h2.active_streams.is_empty()
                    && h2.tunnel_streams.is_empty()
                    && h2.ws_streams.is_empty()
                    && h2.conn.receiving_len() == 0
                    && h2.conn.queued_output_bytes() == 0
            });
            c.is_empty() && c.ws.is_none() && h2_idle && c.body_stream.is_none() && !c.tunnel
        })
    }

    fn is_awaiting_response(&mut self, conn_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        st.conns.get_mut(conn_id).is_some_and(|c| {
            !c.tunnel
                && c.ws.is_none()
                && (!c.is_empty()
                    || c.body_stream.is_some()
                    || c.h2.as_ref().is_some_and(|h2| {
                        !h2.active_streams.is_empty() || h2.conn.queued_output_bytes() > 0
                    }))
        })
    }

    fn body_receiving_id(&mut self, conn_id: u32) -> Option<u32> {
        let mut st = self.shared.borrow_mut();
        st.conns
            .get_mut(conn_id)
            .and_then(|c| c.body_stream.as_ref().map(|bs| bs.req_id))
    }

    fn body_head_fresh(&mut self, conn_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        st.conns.get_mut(conn_id).is_some_and(|c| c.body_head_fresh)
    }

    fn is_header_complete(&mut self, conn_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        st.conns.get_mut(conn_id).is_some_and(|c| {
            c.resume.is_active()
                || c.body_stream.is_some()
                || c.h2.as_ref().is_some_and(|h2| h2.conn.receiving_len() > 0)
        })
    }

    fn expire_h2_streams(
        &mut self,
        conn_id: u32,
        now_ms: u64,
        req_ms: u64,
        header_ms: u64,
        out_reply: &mut Vec<u8>,
        out_aborted: &mut Vec<u32>,
    ) -> bool {
        {
            let mut st = self.shared.borrow_mut();
            let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
                return false;
            };
            h2.conn.set_cached_now_ms(now_ms);
            if header_ms > 0
                && h2
                    .header_block_since
                    .is_some_and(|since| now_ms.saturating_sub(since) >= header_ms)
            {
                return true;
            }
            if req_ms == 0 || h2.conn.receiving_len() == 0 {
                if h2.conn.receiving_len() == 0 {
                    h2.receiving_since.clear();
                }
                return false;
            }
            h2.receiving_since
                .retain(|&sid, _| h2.conn.is_receiving_stream(sid));
            let mut expired = Vec::new();
            for sid in h2.conn.receiving_stream_ids_iter() {
                let since = *h2.receiving_since.entry(sid).or_insert(now_ms);
                if now_ms.saturating_sub(since) >= req_ms {
                    expired.push(sid);
                }
            }
            let mut expired_req_ids = Vec::new();
            for sid in expired {
                h2.receiving_since.remove(&sid);
                h2.conn.reset_timed_out_stream(sid, out_reply);
                h2.flow_blocked.remove(&sid);
                h2.pending_connect_events.remove(&sid);
                if let Some(req_id) = h2.active_streams.remove(&sid) {
                    expired_req_ids.push(req_id);
                }
            }
            for req_id in expired_req_ids {
                crate::dispatch_events::invalidate_batch_req(&mut st, req_id);
                if st.remove_pending(req_id).is_some() {
                    out_aborted.push(req_id);
                }
            }
        }
        false
    }

    fn notify_aborted(&mut self, req_id: u32) {
        let (env, aborted_ref) = {
            let st = self.shared.borrow();
            (st.raw_env, st.on_aborted_ref)
        };
        if aborted_ref.is_null() {
            return;
        }
        // SAFETY: Event-loop thread with `shared` and the poll state unborrowed.
        unsafe { crate::callbacks::call_js_u32(env, aborted_ref, req_id) };
    }

    fn on_conn_tick_blocked(
        &mut self,
        conn_id: u32,
        now_ms: u64,
        last_active_ms: u64,
        stalled_ms: u64,
        idle_ms: u64,
        out_reply: &mut Vec<u8>,
    ) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(conn) = tick_conn_mut(
            &mut st,
            conn_id,
            now_ms,
            last_active_ms,
            idle_ms,
            true,
            out_reply,
        ) else {
            return false;
        };
        if let Some(h2) = conn.h2.as_mut() {
            return h2.conn.expire_ping(now_ms, stalled_ms, out_reply);
        }
        conn.ws.as_mut().is_some_and(|ws| {
            ws.tick_lifetime(now_ms, last_active_ms, out_reply);
            ws.tick_closing(now_ms, idle_ms)
        })
    }

    fn on_conn_tick(
        &mut self,
        conn_id: u32,
        now_ms: u64,
        last_active_ms: u64,
        idle_ms: u64,
        out_reply: &mut Vec<u8>,
    ) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(conn) = tick_conn_mut(
            &mut st,
            conn_id,
            now_ms,
            last_active_ms,
            idle_ms,
            false,
            out_reply,
        ) else {
            return false;
        };
        if let Some(ref mut h2) = conn.h2 {
            return h2.conn.tick_keepalive(now_ms, last_active_ms, out_reply);
        }
        if let Some(ref mut ws) = conn.ws {
            return ws.tick_idle(now_ms, last_active_ms, idle_ms, out_reply);
        }
        false
    }

    fn on_disconnect(&mut self, conn_id: u32) {
        handle_disconnect(&self.shared, conn_id);
    }
}

fn tick_conn_mut<'a>(
    st: &'a mut SharedState,
    conn_id: u32,
    now_ms: u64,
    last_active_ms: u64,
    idle_ms: u64,
    closing_only: bool,
    out_reply: &mut Vec<u8>,
) -> Option<&'a mut crate::slab::ConnH1State> {
    let SharedState {
        ref mut conns,
        ref mut h2_ws,
        ref mut ws_pubsub,
        ref mut deferred_ws_closes,
        ..
    } = *st;
    let conn = conns.get_mut(conn_id)?;
    if let Some(ref mut h2) = conn.h2 {
        let mut expired = Vec::new();
        let mut overflowed = Vec::new();
        let mut ws_reply = Vec::new();
        for (&sid, (wid, ws)) in &mut h2.ws_streams {
            ws_reply.clear();
            let is_expired = if closing_only {
                ws.tick_lifetime(now_ms, last_active_ms, &mut ws_reply);
                ws.tick_closing(now_ms, idle_ms)
            } else {
                ws.tick_idle(now_ms, last_active_ms, idle_ms, &mut ws_reply)
            };
            if !is_expired
                && !ws_reply.is_empty()
                && h2.conn.encode_data(sid, &ws_reply, false, out_reply)
                    == nifra_http2::h2::DataOutcome::Overflow
            {
                overflowed.push((sid, *wid));
            }
            if is_expired {
                expired.push((sid, *wid));
            }
        }
        for (sid, wid) in overflowed {
            h2.ws_streams.remove(&sid);
            h2.flow_blocked.remove(&sid);
            h2_ws.remove(&wid);
            ws_pubsub.unsubscribe_all(wid);
            deferred_ws_closes.push((wid, 1006, String::new()));
        }
        for (sid, wid) in expired {
            h2.ws_streams.remove(&sid);
            h2.flow_blocked.remove(&sid);
            h2.conn.encode_rst(sid, out_reply);
            h2_ws.remove(&wid);
            ws_pubsub.unsubscribe_all(wid);
            deferred_ws_closes.push((wid, 1001, String::new()));
        }
    }
    Some(conn)
}

/// Move output already staged in `write_buf` into the connection FIFO before JS runs mid-read,
/// so a synchronous JS response is written after it.
pub(crate) fn stage_output(st: &mut SharedState, conn_id: u32, write_buf: &mut Vec<u8>) {
    if write_buf.is_empty() {
        return;
    }
    let staged = std::mem::take(write_buf);
    let conn = st.conns.ensure(conn_id);
    if conn.head_req_id != 0 {
        // Requests admitted after this output already occupy the FIFO: it belongs in front of them.
        conn.preface.extend_from_slice(&staged);
        return;
    }
    conn.push_parked(staged, false);
    st.output_staged = true;
}

pub(crate) fn emit_expect_continue(st: &mut SharedState, conn_id: u32, write_buf: &mut Vec<u8>) {
    let has_earlier = st.conns.get_mut(conn_id).is_some_and(|c| !c.is_empty());
    if has_earlier {
        st.conns
            .ensure(conn_id)
            .push_parked(b"HTTP/1.1 100 Continue\r\n\r\n".to_vec(), false);
    } else {
        write_buf.extend_from_slice(b"HTTP/1.1 100 Continue\r\n\r\n");
    }
}

pub(crate) fn batch_head_bytes<'a>(
    req: &nifra_http2::h1::ParsedRequest<'a>,
) -> (Option<&'a str>, usize) {
    let inline_host = req.host.filter(|h| req.host_valid || h.is_ascii());
    let needed = req.path.len()
        + req.query.len()
        + req.content_type.map_or(0, <[u8]>::len)
        + inline_host.map_or(0, str::len);
    (inline_host, needed)
}
