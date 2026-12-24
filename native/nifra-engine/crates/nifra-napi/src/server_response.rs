//! Buffered, prepared, and batched HTTP response flushing and async compression dispatch.

use super::*;

impl UvHttpServer {
    /// Answer a reply that negotiation applies to: on the worker pool when it can wait there, else now.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn finish_planned(
        &self,
        st: &mut UvHttpShared,
        req_id: u32,
        status: u16,
        pairs: &[(&str, &str)],
        body: &[u8],
        plan: CompressionPlan,
        frame: &mut Vec<u8>,
    ) -> bool {
        let mut output = None;
        if let Some(encoding) = plan.encoding {
            // Pipelined HTTP/1.1 replies queue behind this one and count against `max_pending_bytes`
            // for as long as it waits, so with others in flight it is encoded here.
            let pipelined = st.pending.get(req_id).is_some_and(|pending| {
                pending.h2_stream_id().is_none()
                    && st
                        .conn_meta
                        .get(pending.conn_id)
                        .is_some_and(|slot| slot.h1_len() > 1)
            });
            if pipelined {
                output = nifra_http::compress::compress_for(encoding, plan.identity_allowed, body);
            } else if st.compression_jobs < MAX_COMPRESSION_JOBS
                && body.len() <= MAX_COMPRESSION_BYTES - st.compression_bytes
            {
                st.compression_ticket = st.compression_ticket.wrapping_add(1).max(1);
                let ticket = st.compression_ticket;
                let Some(pending) = st.pending.get_mut(req_id) else {
                    return false;
                };
                pending
                    .cold
                    .get_or_insert_with(Default::default)
                    .compression_ticket = ticket;
                st.compression_jobs += 1;
                st.compression_bytes += body.len();
                // A request read now would be answered first and held against `max_pending_bytes`
                // behind this reply. One still reading its own body is left to its handler.
                let paused_conn = st
                    .pending
                    .get(req_id)
                    .filter(|pending| pending.h2_stream_id().is_none())
                    .map(|pending| pending.conn_id)
                    .filter(|&conn_id| {
                        st.conn_meta
                            .get(conn_id)
                            .is_some_and(|slot| slot.h1_body_stream.is_none())
                            && self.server.set_read_paused(conn_id, true)
                    });
                st.compression_staged.push_back(CompressionJob {
                    req_id,
                    ticket,
                    status,
                    headers: pairs
                        .iter()
                        .map(|&(k, v)| (k.to_owned(), v.to_owned()))
                        .collect(),
                    plan,
                    body: body.to_vec(),
                    paused_conn,
                });
                return true;
            }
        }
        let Some(pending) = st.remove_pending(req_id) else {
            return false;
        };
        write_negotiated(
            &self.server,
            st,
            pending,
            req_id,
            status,
            pairs,
            Some(body),
            Some(plan),
            output.as_deref(),
            frame,
        )
    }

    /// Hand staged bodies to the worker pool. Called with no borrow held.
    pub(super) fn submit_compression(&self) {
        loop {
            let (env, mut job) = {
                let mut st = self.shared.borrow_mut();
                let Some(job) = st.compression_staged.pop_front() else {
                    return;
                };
                (st.raw_env, job)
            };
            let Some(encoding) = job.plan.encoding else {
                continue;
            };
            let identity_allowed = job.plan.identity_allowed;
            let body = std::mem::take(&mut job.body);
            let shared = Rc::downgrade(&self.shared);
            let server = self.server.clone();
            compression_work::queue(
                env,
                encoding,
                identity_allowed,
                body,
                move |body, output| {
                    job.body = body;
                    complete_compression(&server, &shared, job, output);
                },
            );
        }
    }

    pub(super) fn finish_buffered(
        &self,
        st: &mut UvHttpShared,
        req_id: u32,
        status: u16,
        pairs: &[(&str, &str)],
        body: Option<&[u8]>,
        frame: &mut Vec<u8>,
    ) -> bool {
        if st.compression.enabled && !available_response(st, req_id) {
            return false;
        }
        if let Some(body) = body {
            let plan = st.pending.get_mut(req_id).and_then(|pending| {
                compression_plan(
                    st.compression,
                    &st.batch_heads,
                    pending,
                    status,
                    pairs,
                    body.len(),
                )
            });
            if let Some(plan) = plan {
                return self.finish_planned(st, req_id, status, pairs, body, plan, frame);
            }
        }
        let Some(pending) = st.remove_pending(req_id) else {
            return false;
        };
        write_response(
            &self.server,
            st,
            pending,
            req_id,
            status,
            pairs,
            body,
            None,
            frame,
        )
    }

    #[allow(clippy::too_many_arguments)] // Hot-path prepared-response writer; avoids an intermediate struct on every flushed slot
    pub(super) fn finish_prepared(
        &self,
        st: &mut UvHttpShared,
        req_id: u32,
        template_id: u32,
        body: &[u8],
        sec: u64,
        date_text: &[u8; nifra_http::date::IMF_LEN],
        now: Option<std::time::Instant>,
        frame: &mut Vec<u8>,
        out_conn_id: Option<&mut Option<u32>>,
    ) -> bool {
        #[cfg(feature = "fault-injection")]
        assert!(
            !st.template_meta
                .get(template_id as usize)
                .is_some_and(|(_, headers)| headers
                    .iter()
                    .any(|(name, _)| &**name == "x-nifra-panic-flush")),
            "injected fault"
        );
        if st.compression.enabled && !available_response(st, req_id) {
            return false;
        }
        let plan = if st.compression.enabled {
            st.template_meta
                .get(template_id as usize)
                .and_then(|(status, headers)| {
                    let pending = st.pending.get_mut(req_id)?;
                    with_tuple_header_pairs(headers, |pairs| {
                        compression_plan(
                            st.compression,
                            &st.batch_heads,
                            pending,
                            *status,
                            pairs,
                            body.len(),
                        )
                    })
                    .map(|plan| (*status, plan))
                })
        } else {
            None
        };
        if let Some((status, plan)) = plan {
            let Some((_, headers)) = st.template_meta.get(template_id as usize) else {
                return false;
            };
            let headers = headers.clone();
            return with_tuple_header_pairs(&headers, |pairs| {
                self.finish_planned(st, req_id, status, pairs, body, plan, frame)
            });
        }
        let Some((pending, direct_h1)) = st.remove_pending_h1(req_id) else {
            return false;
        };
        if let Some(slot_conn) = out_conn_id {
            *slot_conn = Some(pending.conn_id);
        }
        frame.clear();
        if let Some(stream_id) = pending.h2_stream_id() {
            let (Some((status, headers)), Some(h2)) = (
                st.template_meta.get(template_id as usize),
                st.conn_meta
                    .get_mut(pending.conn_id)
                    .and_then(|s| s.h2.as_deref_mut()),
            ) else {
                return false;
            };
            with_tuple_header_pairs(headers, |pairs| {
                h2.write_response(stream_id, *status, pairs, Some(body), frame);
            });
            return self.server.write_to_conn(pending.conn_id, frame, false) != WriteResult::Closed;
        }
        if !st
            .templates
            .write_prepared_at(template_id, sec, date_text, body, frame)
        {
            return false;
        }
        if direct_h1 {
            send_owed_continue(&self.server, st, pending.conn_id, req_id);
            return self.server.write_to_conn_h1_at(
                pending.conn_id,
                frame,
                !pending.keep_alive(),
                true,
                now,
            ) != WriteResult::Closed;
        }
        h1_send_at(
            &self.server,
            st,
            pending.conn_id,
            req_id,
            frame,
            true,
            pending.keep_alive(),
            now,
        ) != WriteResult::Closed
    }

    /// Write the response in out-slab slot `i`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn flush_slot(
        &self,
        st: &mut UvHttpShared,
        i: usize,
        meta: &[u32],
        data: &[u8],
        sec: u64,
        date_text: &[u8; nifra_http::date::IMF_LEN],
        now: Option<std::time::Instant>,
        frame: &mut Vec<u8>,
        decoded: &mut String,
        out_conn_id: &mut Option<u32>,
    ) {
        let base = i * OUT_SLOT_U32S;
        let req_id = meta[base];
        let template_id = meta[base + 1];
        let body_off = meta[base + 2] as usize;
        let body_len = meta[base + 3] as usize;
        // Non-zero: that many bytes of header lines precede the body, and the template field
        // carries the status instead.
        let block_len = meta[base + 4] as usize;
        let Some((block, body)) = data
            .get(body_off..)
            .and_then(|bytes| bytes.split_at_checked(block_len))
            .and_then(|(block, bytes)| Some((block, bytes.get(..body_len)?)))
        else {
            st.remove_pending(req_id);
            return;
        };
        if block_len == 0 {
            self.finish_prepared(
                st,
                req_id,
                template_id,
                body,
                sec,
                date_text,
                now,
                frame,
                Some(out_conn_id),
            );
            return;
        }

        let status = template_id as u16;
        let Some(pending) = st.pending.get(req_id) else {
            return;
        };
        *out_conn_id = Some(pending.conn_id);
        if pending.h2_stream_id().is_some()
            || st.compression.enabled
            || cfg!(feature = "fault-injection")
        {
            let text = nifra_http::latin1_text_into(block, decoded);
            // A validated name holds no ':' and a value no CR or LF, so this splits exactly.
            let pairs: Vec<(&str, &str)> = text
                .split_terminator("\r\n")
                .filter_map(|line| line.split_once(": "))
                .collect();
            #[cfg(feature = "fault-injection")]
            assert!(
                !pairs.iter().any(|(name, _)| *name == "x-nifra-panic-flush"),
                "injected fault"
            );
            self.finish_buffered(st, req_id, status, &pairs, Some(body), frame);
        } else if let Some((pending, direct_h1)) = st.remove_pending_h1(req_id) {
            frame.clear();
            write_block_response(frame, status, block, body);
            if direct_h1 {
                send_owed_continue(&self.server, st, pending.conn_id, req_id);
                let _ = self.server.write_to_conn_h1_at(
                    pending.conn_id,
                    frame,
                    !pending.keep_alive(),
                    true,
                    now,
                );
            } else {
                let _ = h1_send_at(
                    &self.server,
                    st,
                    pending.conn_id,
                    req_id,
                    frame,
                    true,
                    pending.keep_alive(),
                    now,
                );
            }
        }
    }
}
