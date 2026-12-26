//! Inbound HTTP/1.1 request parsing, native fast-route matching, and batch dispatch.

use super::callbacks::HttpUvCallbacks;
use super::*;

impl HttpUvCallbacks {
    pub(super) fn try_static_h1(&mut self, conn_id: u32, bytes: &[u8], out: &mut Vec<u8>) -> bool {
        let (post, target) = if let Some(rest) = bytes.strip_prefix(b"GET ") {
            (false, rest)
        } else if let Some(rest) = bytes.strip_prefix(b"POST ") {
            (true, rest)
        } else {
            return false;
        };
        let Some(end) = target.iter().position(|&b| b == b' ' || b == b'?') else {
            return false;
        };
        let mut st = self.shared.borrow_mut();
        // Looked up ahead of the parse, so that other routes are not parsed twice.
        if !st.routes.has_static(post, &target[..end]) {
            return false;
        }
        if st.conn_meta.get_mut(conn_id).is_some_and(|slot| {
            slot.is_special_mode() || slot.chunk_resume.is_some() || slot.has_h1_pending()
        }) {
            return false;
        }
        let Ok(ParseStatus::Complete(req)) =
            parse_http1_resume(bytes, st.limits, &mut ChunkResume::default())
        else {
            return false;
        };
        if req.total_bytes != bytes.len()
            || !req.keep_alive
            || req.is_ws_upgrade
            || req.over_max_body
            || req.method_idx != u32::from(post) as _
            || (post && (!req.body.is_empty() || req.browser_origin))
        {
            return false;
        }
        st.queued_write_at = None;
        st.continue_owed = 0;
        if let Some(slot) = st.conn_meta.get_mut(conn_id) {
            slot.continue_checked = false;
        }
        let (sec, date_text) = nifra_http::date::now_cached();
        if post {
            st.routes.try_match_post_at(req.path, sec, &date_text, out)
        } else {
            st.routes.try_match_get_at(req.path, sec, &date_text, out)
        }
    }

    /// HTTP/1.1 request parsing and fast-route/batch dispatch loop with `st` already borrowed.
    pub(super) fn on_h1_data_locked<'a>(
        &'a self,
        mut st: std::cell::RefMut<'a, UvHttpShared>,
        conn_id: u32,
        read_buf: &[u8],
        write_buf: &mut Vec<u8>,
        mut consumed: usize,
        mut resume: ChunkResume,
    ) -> ConnAction {
        let mut close_after = false;
        let limits = st.limits;
        let mut cached_date = None;

        loop {
            if consumed >= read_buf.len() {
                break;
            }
            match parse_http1_resume(&read_buf[consumed..], limits, &mut resume) {
                Ok(ParseStatus::Complete(mut req)) => {
                    let has_h1_pending = if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                        if slot.continue_checked {
                            slot.continue_checked = false;
                        }
                        slot.has_h1_pending()
                    } else {
                        false
                    };
                    let req_head = &read_buf[consumed..consumed + req.head_len];
                    consumed += req.total_bytes;

                    // 1) Try native fast-path routes (zero JS crossing).
                    let mut parked = false;
                    let mut over_held = false;
                    // Behind a call into JS, a native reply written now could leave ahead of one JS has
                    // queued, so the request goes to JS. A parked reply keeps its place.
                    // That call can register the first route, so the table is asked on every request.
                    let fast_date = (!st.routes.is_empty()
                        && (has_h1_pending || st.queued_write_at.is_none()))
                    .then(|| *cached_date.get_or_insert_with(nifra_http::date::now_cached));
                    let fast_hit = if let Some((sec, ref date_text)) = fast_date {
                        let can_fast_get =
                            req.method_idx == 0 && !req.is_ws_upgrade && !req.over_max_body;
                        let can_fast_post = req.method_idx == 1
                            && !req.is_ws_upgrade
                            && !req.over_max_body
                            && req.body.is_empty()
                            && !req.browser_origin;
                        if !can_fast_get && !can_fast_post {
                            false
                        } else if has_h1_pending {
                            let mut frame = Vec::new();
                            let matched = if can_fast_get {
                                st.routes
                                    .try_match_get_at(req.path, sec, date_text, &mut frame)
                            } else {
                                st.routes
                                    .try_match_post_at(req.path, sec, date_text, &mut frame)
                            };
                            if matched {
                                over_held =
                                    park_behind_pending(&mut st, conn_id, frame, req.keep_alive);
                                parked = true;
                                true
                            } else {
                                false
                            }
                        } else if can_fast_get {
                            st.routes
                                .try_match_get_at(req.path, sec, date_text, write_buf)
                        } else {
                            st.routes
                                .try_match_post_at(req.path, sec, date_text, write_buf)
                        }
                    } else {
                        false
                    };
                    if over_held {
                        return ConnAction::CloseNow;
                    }
                    if fast_hit {
                        if resume.is_active() {
                            resume = ChunkResume::default();
                        }
                        if !req.keep_alive {
                            st.conn_meta.ensure(conn_id).refuse_input = true;
                            close_after = !parked;
                            break;
                        }
                        continue;
                    }

                    let body_slice = req.body.as_ref();
                    let inline_body = body_slice.len() <= nifra_http::abi::INLINE_BODY_MAX;
                    let needed = req.path.len()
                        + req.query.len()
                        + req.content_type.map_or(0, <[u8]>::len)
                        + req.host.filter(|h| h.is_ascii()).map_or(0, str::len)
                        + if inline_body { body_slice.len() } else { 0 };
                    if !has_batch_room(&st, needed) {
                        st.queued_write_at.get_or_insert(write_buf.len());
                        drop(st);
                        invoke_on_batch_unlocked(&self.shared);
                        cached_date = None;
                        st = self.shared.borrow_mut();
                    }

                    if st
                        .conn_meta
                        .get(conn_id)
                        .is_some_and(|s| s.h1_len() >= MAX_PIPELINED)
                    {
                        return ConnAction::CloseNow;
                    }
                    let saved_body = if inline_body || body_slice.is_empty() {
                        None
                    } else {
                        Some(body_slice.to_vec())
                    };
                    let saved_query =
                        (req.is_ws_upgrade && !req.query.is_empty()).then(|| req.query.into());
                    let custom_method = (req.method_idx >= 7).then(|| req.method.into());
                    let saved_trailers =
                        (!req.trailers.is_empty()).then(|| std::mem::take(&mut req.trailers));
                    let cold = if saved_body.is_some()
                        || saved_query.is_some()
                        || custom_method.is_some()
                        || saved_trailers.is_some()
                    {
                        Some(Box::new(PendingCold {
                            compression_ticket: 0,
                            parsed_head: OnceCell::new(),
                            custom_method,
                            h2_stream_id: None,
                            h2_headers: None,
                            trailers: saved_trailers,
                            query: saved_query,
                            body: saved_body,
                            connect_peer_ended: false,
                            connect_pending_frames: 0,
                        }))
                    } else {
                        None
                    };

                    let head_off = st.batch_heads.len() as u32;
                    st.batch_heads.extend_from_slice(req_head);
                    let raw_head = HeadStorage::BatchSlice {
                        off: head_off,
                        len: req_head.len() as u32,
                    };
                    let is_h1_connect = req.method == "CONNECT";
                    let mut pending =
                        PendingReq::new(conn_id, req.keep_alive && !is_h1_connect, raw_head, cold);
                    if req.http10 {
                        pending.flags |= PENDING_HTTP10;
                    }
                    if is_h1_connect {
                        pending.flags |= PENDING_CONNECT;
                    }
                    let req_id = st.insert_pending(pending);
                    if pack_into_shared(&mut st, req_id, &req) {
                        st.batch_req_ids.push(req_id);
                        st.conn_meta.ensure(conn_id).push_h1(req_id);
                    } else {
                        st.remove_pending(req_id);
                        st.batch_heads.truncate(head_off as usize);
                        let template = st.headers_too_large_tpl;
                        return refuse_request(
                            &mut st,
                            conn_id,
                            template,
                            b"Request Header Fields Too Large",
                            write_buf,
                            read_buf.len(),
                        );
                    }

                    if resume.is_active() {
                        resume = ChunkResume::default();
                    }
                    if is_h1_connect {
                        let max_head = st.limits.max_body_size.max(64 * 1024);
                        let slot = st.conn_meta.ensure(conn_id);
                        slot.h1_connect_pending = true;
                        slot.h1_connect_req_id = req_id;
                        if consumed < read_buf.len() {
                            let avail = max_head.saturating_sub(slot.h1_connect_head.len());
                            if read_buf.len() - consumed > avail {
                                return ConnAction::CloseNow;
                            }
                            slot.h1_connect_head
                                .extend_from_slice(&read_buf[consumed..]);
                            consumed = read_buf.len();
                        }
                        break;
                    }
                    if !req.keep_alive {
                        st.conn_meta.ensure(conn_id).refuse_input = true;
                        break;
                    }
                }
                Ok(ParseStatus::StreamHead(head)) => {
                    if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                        slot.continue_checked = false;
                    }
                    let req_head = &read_buf[consumed..consumed + head.head_len];
                    consumed += head.head_len;

                    if st
                        .conn_meta
                        .get(conn_id)
                        .is_some_and(|s| s.h1_len() >= MAX_PIPELINED)
                    {
                        return ConnAction::CloseNow;
                    }
                    let needed = head.path.len()
                        + head.query.len()
                        + head.content_type.map_or(0, <[u8]>::len)
                        + head.host.filter(|h| h.is_ascii()).map_or(0, str::len);
                    if !has_batch_room(&st, needed) {
                        st.queued_write_at.get_or_insert(write_buf.len());
                        drop(st);
                        invoke_on_batch_unlocked(&self.shared);
                        st = self.shared.borrow_mut();
                    }
                    let head_off = st.batch_heads.len() as u32;
                    st.batch_heads.extend_from_slice(req_head);
                    let raw_head = HeadStorage::BatchSlice {
                        off: head_off,
                        len: req_head.len() as u32,
                    };
                    let custom_method =
                        (head.method_idx >= 7).then(|| Box::<str>::from(head.method));
                    let cold = custom_method.map(|cm| {
                        let mut cold = PendingCold::default();
                        cold.custom_method = Some(cm);
                        Box::new(cold)
                    });
                    st.h1_stream_seq = st.h1_stream_seq.wrapping_add(1).max(1);
                    let stream_token = st.h1_stream_seq;
                    let mut pending = PendingReq::new(conn_id, head.keep_alive, raw_head, cold);
                    pending.stream_token = stream_token;
                    if head.http10 {
                        pending.flags |= PENDING_HTTP10;
                    }
                    let req_id = st.insert_pending(pending);
                    let keep_alive = head.keep_alive;
                    let is_chunked = head.is_chunked;
                    let cl = head.content_length;
                    if !pack_stream_head_into_shared(&mut st, req_id, &head) {
                        st.remove_pending(req_id);
                        st.batch_heads.truncate(head_off as usize);
                        let template = st.headers_too_large_tpl;
                        return refuse_request(
                            &mut st,
                            conn_id,
                            template,
                            b"Request Header Fields Too Large",
                            write_buf,
                            read_buf.len(),
                        );
                    }
                    if read_buf.len() == consumed {
                        if let Some(true) = awaits_continue(req_head) {
                            let js_ran = st.queued_write_at.is_some();
                            let slot = st.conn_meta.ensure(conn_id);
                            slot.continue_checked = true;
                            if slot.has_h1_pending() {
                                if park_behind_pending(&mut st, conn_id, CONTINUE.to_vec(), true) {
                                    st.remove_pending(req_id);
                                    return ConnAction::CloseNow;
                                }
                            } else if js_ran {
                                // Written here it would leave ahead of the replies JS has queued.
                                st.continue_owed = req_id;
                            } else {
                                write_buf.extend_from_slice(CONTINUE);
                            }
                        }
                    }
                    st.batch_req_ids.push(req_id);
                    st.conn_meta.ensure(conn_id).push_h1(req_id);
                    let decoder = if is_chunked {
                        H1BodyDecoder::chunked()
                    } else {
                        H1BodyDecoder::fixed(cl.unwrap_or(0))
                    };
                    st.conn_meta.ensure(conn_id).h1_body_stream = Some(H1StreamBody {
                        req_id,
                        token: stream_token,
                        decoder,
                        last: !keep_alive,
                        started: std::time::Instant::now(),
                    });
                    st.queued_write_at.get_or_insert(write_buf.len());
                    drop(st);
                    invoke_on_batch_unlocked(&self.shared);
                    cached_date = None;
                    match deliver_h1_body_stream(&self.shared, conn_id, &read_buf[consumed..]) {
                        Ok((step_consumed, done)) => {
                            consumed += step_consumed;
                            st = self.shared.borrow_mut();
                            // Still owed: nothing of the response has left.
                            if std::mem::take(&mut st.continue_owed) != 0 {
                                write_buf.extend_from_slice(CONTINUE);
                            }
                            if !done {
                                break;
                            }
                            if !keep_alive {
                                st.conn_meta.ensure(conn_id).refuse_input = true;
                                break;
                            }
                        }
                        Err(_) => {
                            return handle_h1_stream_body_error(
                                &self.shared,
                                conn_id,
                                write_buf,
                                read_buf.len(),
                            );
                        }
                    }
                }
                Ok(ParseStatus::Incomplete) => {
                    if let Some(action) = self.handle_h1_incomplete(
                        &mut st,
                        conn_id,
                        &read_buf[consumed..],
                        write_buf,
                        resume,
                    ) {
                        return action;
                    }
                    break;
                }
                Err(nifra_http::ParseError::PayloadTooLarge) => {
                    let template = st.too_large_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"",
                        write_buf,
                        read_buf.len(),
                    );
                }
                Err(nifra_http::ParseError::UriTooLarge) => {
                    let template = st.uri_too_large_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"URI Too Long",
                        write_buf,
                        read_buf.len(),
                    );
                }
                Err(nifra_http::ParseError::HeadersTooLarge) => {
                    let template = st.headers_too_large_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"Request Header Fields Too Large",
                        write_buf,
                        read_buf.len(),
                    );
                }
                Err(_) => {
                    let template = st.bad_req_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"Bad Request",
                        write_buf,
                        read_buf.len(),
                    );
                }
            }
        }

        if close_after {
            ConnAction::CloseAfterWrite { consumed }
        } else {
            ConnAction::Continue { consumed }
        }
    }

    fn handle_h1_incomplete(
        &self,
        st: &mut std::cell::RefMut<'_, UvHttpShared>,
        conn_id: u32,
        remaining: &[u8],
        write_buf: &mut Vec<u8>,
        resume: ChunkResume,
    ) -> Option<ConnAction> {
        if resume.is_active() {
            st.conn_meta.ensure(conn_id).chunk_resume = Some(Box::new(resume));
        }
        let slot = st.conn_meta.ensure(conn_id);
        if !slot.continue_checked {
            if let Some(expects) = awaits_continue(remaining) {
                slot.continue_checked = true;
                if expects {
                    const CONTINUE: &[u8] = b"HTTP/1.1 100 Continue\r\n\r\n";
                    if !slot.has_h1_pending() {
                        write_buf.extend_from_slice(CONTINUE);
                    } else if park_behind_pending(st, conn_id, CONTINUE.to_vec(), true) {
                        return Some(ConnAction::CloseNow);
                    }
                }
            }
        }
        None
    }
}
