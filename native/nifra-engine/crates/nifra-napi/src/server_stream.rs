//! Response template preparation, batched slab flushing, buffered writes, and streaming I/O.

use super::*;

impl UvHttpServer {
    #[inline(always)]
    fn send_h2_header_frame(
        &self,
        st: &mut UvHttpShared,
        conn_id: u32,
        build: impl FnOnce(&mut H2Conn, &mut Vec<u8>) -> bool,
    ) -> bool {
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        let Some(h2) = st
            .conn_meta
            .get_mut(conn_id)
            .and_then(|s| s.h2.as_deref_mut())
        else {
            st.scratch_frame = frame;
            return false;
        };
        let sent = if build(h2, &mut frame) {
            self.server.write_to_conn(conn_id, &frame, false) != WriteResult::Closed
        } else {
            false
        };
        st.scratch_frame = frame;
        sent
    }

    pub(crate) fn impl_prepare_response(&self, status: u16, flat_headers: Vec<String>) -> u32 {
        #[cfg(feature = "fault-injection")]
        assert_ne!(status, 299, "injected fault");
        let (id, owned) = with_flat_header_pairs(&flat_headers, |pairs| {
            let owned: Rc<[(Box<str>, Box<str>)]> = pairs
                .iter()
                .map(|&(k, v)| (Box::<str>::from(k), Box::<str>::from(v)))
                .collect();
            let id = self.shared.borrow_mut().templates.register(status, pairs);
            (id, owned)
        });
        let mut st = self.shared.borrow_mut();
        if st.template_meta.len() <= id as usize {
            st.template_meta
                .resize_with(id as usize + 1, || (200, Rc::from([])));
        }
        st.template_meta[id as usize] = (status, owned);
        id
    }

    /// Flush `count` synchronous responses written by JS into `outMeta` + `outData`.
    pub(crate) fn impl_flush_responses(&self, count: u32) {
        let mut st = self.shared.borrow_mut();
        // SAFETY: Single-threaded event loop; JS does not mutate `out_meta` while Rust is inside `flush_responses`.
        let meta = unsafe { self.out_meta.as_u32() };
        // SAFETY: Single-threaded event loop; JS does not mutate `out_data` while Rust is inside `flush_responses`.
        let data = unsafe { self.out_data.as_bytes() };
        let n = (count as usize).min(meta.len() / OUT_SLOT_U32S);
        if n == 0 {
            return;
        }
        let (sec, date_text) = nifra_http::date::now_cached();
        let now = self.server.tick_now();
        let mut frame = std::mem::take(&mut st.scratch_frame);
        let mut decoded = std::mem::take(&mut st.scratch_text);
        let mut i = 0usize;
        while i < n {
            let mut slot_conn_id = None;
            // The other slots are other requests' answers; a panic costs only this one.
            let flushed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                while i < n {
                    slot_conn_id = None;
                    self.flush_slot(
                        &mut st,
                        i,
                        meta,
                        data,
                        sec,
                        &date_text,
                        now,
                        &mut frame,
                        &mut decoded,
                        &mut slot_conn_id,
                    );
                    i += 1;
                }
            }));
            if flushed.is_err() {
                let req_id = meta[i * OUT_SLOT_U32S];
                let removed_conn_id = st.remove_pending(req_id).map(|p| p.conn_id);
                if let Some(conn_id) = slot_conn_id.or(removed_conn_id) {
                    self.server.close_conn(conn_id);
                }
                i += 1;
            }
        }
        st.scratch_frame = frame;
        st.scratch_text = decoded;
        let has_compression = !st.compression_staged.is_empty();
        drop(st);
        if has_compression {
            self.submit_compression();
        }
    }

    /// Respond to a single request using a prepared template.
    pub(crate) fn impl_respond_prepared(
        &self,
        req_id: u32,
        template_id: u32,
        body: Buffer,
    ) -> bool {
        let mut st = self.shared.borrow_mut();
        let mut frame = std::mem::take(&mut st.scratch_frame);
        let (sec, date_text) = nifra_http::date::now_cached();
        let sent = self.finish_prepared(
            &mut st,
            req_id,
            template_id,
            body.as_ref(),
            sec,
            &date_text,
            None,
            &mut frame,
            None,
        );
        st.scratch_frame = frame;
        let has_compression = !st.compression_staged.is_empty();
        drop(st);
        if has_compression {
            self.submit_compression();
        }
        sent
    }

    /// Respond with arbitrary status, flat headers (`[name, value, ...]`), and optional body.
    pub(crate) fn impl_respond(
        &self,
        req_id: u32,
        status: u16,
        flat_headers: Option<Vec<String>>,
        body: Option<Buffer>,
    ) -> bool {
        let mut st = self.shared.borrow_mut();
        let hdr_vec = flat_headers.unwrap_or_default();
        let mut frame = std::mem::take(&mut st.scratch_frame);
        let sent = with_flat_header_pairs(&hdr_vec, |pairs| {
            self.finish_buffered(&mut st, req_id, status, pairs, body.as_deref(), &mut frame)
        });
        st.scratch_frame = frame;
        drop(st);
        self.submit_compression();
        sent
    }

    /// Write a `1xx` informational response (`100..=199`, excluding `101`) before the final
    /// response head is sent (supports HTTP/1.1 including pipelining, and HTTP/2 `HEADERS`).
    pub(crate) fn impl_write_informational(
        &self,
        req_id: u32,
        status: u16,
        flat_headers: Option<Vec<String>>,
    ) -> bool {
        if !(100..=199).contains(&status) || status == 101 {
            return false;
        }
        let hdr_vec = flat_headers.unwrap_or_default();
        if !hdr_vec.len().is_multiple_of(2) {
            return false;
        }
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some(pending) = st.pending.get(req_id) else {
            return false;
        };
        if pending.streaming() {
            return false;
        }
        let conn_id = pending.conn_id;
        let h2_stream_id = pending.h2_stream_id();
        if h2_stream_id.is_none() && (pending.flags & PENDING_HTTP10) != 0 {
            return false;
        }
        let keep_alive = pending.keep_alive();
        if let Some(stream_id) = h2_stream_id {
            return self.send_h2_header_frame(&mut st, conn_id, |h2, frame| {
                with_flat_header_pairs(&hdr_vec, |pairs| {
                    h2.write_informational(stream_id, status, pairs, frame)
                })
            });
        }
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        let mut valid = true;
        with_flat_header_pairs(&hdr_vec, |pairs| {
            valid = nifra_http::write_informational_response(&mut frame, status, pairs);
        });
        if !valid {
            st.scratch_frame = frame;
            return false;
        }
        let sent = h1_send(
            &self.server,
            &mut st,
            conn_id,
            req_id,
            &frame,
            false,
            keep_alive,
        ) != WriteResult::Closed;
        st.scratch_frame = frame;
        sent
    }

    /// Begin a streamed response (`Transfer-Encoding: chunked` unless `contentLength` is passed).
    pub(crate) fn impl_write_head(
        &self,
        req_id: u32,
        status: u16,
        flat_headers: Option<Vec<String>>,
        content_length: Option<f64>,
    ) -> bool {
        let parsed_cl = match content_length {
            Some(n) => {
                if !n.is_finite() || n < 0.0 || n > 9_007_199_254_740_991.0 || n.fract() != 0.0 {
                    return false;
                }
                Some(n as u64)
            }
            None => None,
        };
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some(pending) = st.pending.get_mut(req_id) else {
            return false;
        };
        let conn_id = pending.conn_id;
        let h2_stream_id = pending.h2_stream_id();
        let keep_alive = pending.keep_alive();
        let close_delimited =
            h2_stream_id.is_none() && parsed_cl.is_none() && (pending.flags & PENDING_HTTP10) != 0;
        if close_delimited {
            pending.close_delimits();
        }
        let keep_alive = keep_alive && !close_delimited;
        pending.set_streaming();
        pending.set_chunked(parsed_cl.is_none() && !close_delimited);

        let hdr_vec = flat_headers.unwrap_or_default();
        if let Some(stream_id) = h2_stream_id {
            return self.send_h2_header_frame(&mut st, conn_id, |h2, frame| {
                with_flat_header_pairs(&hdr_vec, |pairs| {
                    h2.write_stream_head(stream_id, status, pairs, parsed_cl, frame);
                });
                true
            });
        }
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        with_flat_header_pairs(&hdr_vec, |pairs| {
            if close_delimited {
                write_close_delimited_head(&mut frame, status, pairs);
            } else {
                write_stream_head(&mut frame, status, pairs, parsed_cl);
            }
        });
        let sent = h1_send(
            &self.server,
            &mut st,
            conn_id,
            req_id,
            &frame,
            false,
            keep_alive,
        ) != WriteResult::Closed;
        st.scratch_frame = frame;
        sent
    }

    /// Write a streaming body chunk. Returns `false` if socket send buffer is backpressured
    /// (caller should wait for `onWritable(reqId)`).
    pub(crate) fn impl_write(&self, req_id: u32, chunk: Buffer) -> bool {
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some(pending) = st.pending.get(req_id) else {
            return false;
        };
        let conn_id = pending.conn_id;
        let chunked = pending.chunked();
        let keep_alive = pending.keep_alive();
        let h2_stream_id = pending.h2_stream_id();
        if let Some(stream_id) = h2_stream_id {
            let UvHttpShared {
                ref mut conn_meta,
                ref mut scratch_frame,
                ..
            } = *st;
            let Some(h2) = conn_meta.get_mut(conn_id).and_then(|s| s.h2.as_deref_mut()) else {
                return false;
            };
            scratch_frame.clear();
            let room = h2.write_stream_data(stream_id, chunk.as_ref(), false, scratch_frame);
            return self.server.write_to_conn(conn_id, scratch_frame, false)
                == WriteResult::Written
                && room;
        }
        let res = if chunked {
            let mut frame = std::mem::take(&mut st.scratch_frame);
            frame.clear();
            write_chunk(&mut frame, chunk.as_ref());
            let res = h1_send(
                &self.server,
                &mut st,
                conn_id,
                req_id,
                &frame,
                false,
                keep_alive,
            );
            st.scratch_frame = frame;
            res
        } else {
            h1_send(
                &self.server,
                &mut st,
                conn_id,
                req_id,
                chunk.as_ref(),
                false,
                keep_alive,
            )
        };
        res == WriteResult::Written
    }

    /// Finish a streamed response, optionally writing a final chunk and the `0\r\n\r\n` terminator.
    pub(crate) fn impl_end(&self, req_id: u32, chunk: Option<Buffer>) -> bool {
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some(pending) = st.remove_pending(req_id) else {
            return false;
        };
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        if let Some(stream_id) = pending.h2_stream_id() {
            let Some(h2) = st
                .conn_meta
                .get_mut(pending.conn_id)
                .and_then(|s| s.h2.as_deref_mut())
            else {
                st.scratch_frame = frame;
                return false;
            };
            let bytes = chunk.as_ref().map_or(&[][..], |c| c.as_ref());
            h2.write_stream_data(stream_id, bytes, true, &mut frame);
            let sent =
                self.server.write_to_conn(pending.conn_id, &frame, false) != WriteResult::Closed;
            st.scratch_frame = frame;
            return sent;
        }
        if let Some(c) = chunk {
            if pending.chunked() {
                write_chunk(&mut frame, c.as_ref());
            } else {
                frame.extend_from_slice(c.as_ref());
            }
        }
        if pending.chunked() {
            write_chunk_terminator(&mut frame);
        }
        let sent = h1_send(
            &self.server,
            &mut st,
            pending.conn_id,
            req_id,
            &frame,
            true,
            pending.keep_alive(),
        ) != WriteResult::Closed;
        st.scratch_frame = frame;
        sent
    }

    /// Cut an in-progress streamed response immediately: sends `RST_STREAM(INTERNAL_ERROR)` on
    /// HTTP/2 (leaving sibling streams untouched) or closes the TCP socket on HTTP/1.1.
    pub(crate) fn impl_abort_stream(&self, req_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(pending) = st.remove_pending(req_id) else {
            return false;
        };
        if let Some(stream_id) = pending.h2_stream_id() {
            let UvHttpShared {
                ref mut conn_meta,
                ref mut scratch_frame,
                ..
            } = *st;
            if let Some(h2) = conn_meta
                .get_mut(pending.conn_id)
                .and_then(|s| s.h2.as_deref_mut())
            {
                scratch_frame.clear();
                h2.reset_stream(stream_id, ERR_INTERNAL_ERROR, scratch_frame);
                return self
                    .server
                    .write_to_conn(pending.conn_id, scratch_frame, false)
                    != WriteResult::Closed;
            }
            return false;
        }
        self.server.close_conn(pending.conn_id)
    }
}
