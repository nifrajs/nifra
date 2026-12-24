//! Shared server state, batch dispatch, header helpers, and streaming body delivery.

use super::*;

pub(crate) const H2_WS_ID_BIT: u32 = 1 << 30;

#[derive(Clone, Copy)]
pub(crate) struct CompressionCfg {
    pub(crate) enabled: bool,
    pub(crate) zstd: bool,
    pub(crate) brotli: bool,
    pub(crate) gzip: bool,
    pub(crate) deflate: bool,
    pub(crate) min_bytes: usize,
}

impl Default for CompressionCfg {
    fn default() -> Self {
        Self {
            enabled: false,
            zstd: true,
            brotli: true,
            gzip: true,
            deflate: true,
            min_bytes: 1024,
        }
    }
}

pub(crate) struct WsConnState {
    pub(crate) conn: WsConn,
    /// A Ping from the idle sweep that nothing has been heard since.
    pub(crate) awaiting_pong: std::cell::Cell<bool>,
    pub(crate) raw_head: Box<[u8]>,
    pub(crate) query: String,
    pub(crate) close_emitted: bool,
    pub(crate) topics: Vec<Rc<str>>,
}

pub(crate) type SharedHeaders = Rc<[(Box<str>, Box<str>)]>;

pub(crate) struct UvHttpShared {
    pub(crate) raw_env: sys::napi_env,
    /// Set when this read has called into JS: the write buffer's length at that first call. Replies
    /// JS queued on the connection go there, ahead of anything written natively afterwards.
    pub(crate) queued_write_at: Option<usize>,
    /// The request whose `100 Continue` waits for its dispatch in this read; 0 for none.
    pub(crate) continue_owed: u32,
    pub(crate) on_batch_ref: sys::napi_ref,
    pub(crate) on_writable_ref: sys::napi_ref,
    pub(crate) on_aborted_ref: sys::napi_ref,
    pub(crate) on_req_body_ref: sys::napi_ref,
    pub(crate) on_ws_open_ref: sys::napi_ref,
    pub(crate) on_ws_message_ref: sys::napi_ref,
    pub(crate) on_ws_close_ref: sys::napi_ref,
    pub(crate) on_ws_drain_ref: sys::napi_ref,
    pub(crate) on_connect_data_ref: sys::napi_ref,
    pub(crate) on_connect_end_ref: sys::napi_ref,
    pub(crate) on_connect_drain_ref: sys::napi_ref,
    pub(crate) ws_max_message_size: usize,
    pub(crate) ws_max_backpressure: usize,
    pub(crate) ws_close_on_backpressure_limit: bool,
    pub(crate) ws_deflate_cfg: WsDeflateConfig,
    pub(crate) ws_shared_pool: Option<SharedCompressorPool>,
    pub(crate) ws_topics: HashMap<Rc<str>, Vec<u32>>,
    pub(crate) h2_ws_map: HashMap<u32, (u32, u32)>,
    pub(crate) tunnel_map: HashMap<u32, TunnelLoc>,
    pub(crate) h2_cork_conns: HashMap<u32, (u32, u32)>,
    pub(crate) pending_aborted: Vec<u32>,
    pub(crate) h2_ws_seq: u32,
    pub(crate) tunnel_seq: u32,
    pub(crate) compression: CompressionCfg,
    pub(crate) compression_jobs: usize,
    pub(crate) compression_bytes: usize,
    pub(crate) compression_ticket: u64,
    /// Admitted bodies waiting for the borrow to end before they reach the worker pool.
    pub(crate) compression_staged: VecDeque<CompressionJob>,
    pub(crate) http2_enabled: bool,
    pub(crate) h2_cfg: H2Config,
    pub(crate) routes: FastRoutes,
    pub(crate) templates: PreparedTemplates,
    pub(crate) template_meta: Vec<(u16, SharedHeaders)>,
    pub(crate) bad_req_tpl: u32,
    pub(crate) too_large_tpl: u32,
    pub(crate) uri_too_large_tpl: u32,
    pub(crate) headers_too_large_tpl: u32,
    pub(crate) max_held_bytes: usize,
    pub(crate) limits: ParseLimits,
    pub(crate) in_meta: Arc<SharedSlab>,
    pub(crate) in_data: Arc<SharedSlab>,
    pub(crate) out_meta: Arc<SharedSlab>,
    pub(crate) out_data: Arc<SharedSlab>,
    pub(crate) batch_count: usize,
    pub(crate) batch_data_pos: usize,
    pub(crate) batch_heads: Vec<u8>,
    pub(crate) batch_req_ids: Vec<u32>,
    /// Requests (id, connection, stream) whose stream was reset before the batch carrying them
    /// reached JS: their ids stay held until after it, so no later request reuses one in that batch.
    pub(crate) reset_in_batch: Vec<(u32, u32, u32)>,
    pub(crate) pending: PendingSlab,
    pub(crate) conn_meta: ConnMetaTable,
    /// The last id given to a finished answer parked behind an earlier request.
    pub(crate) placeholder_seq: u32,
    pub(crate) h1_stream_seq: u64,
    pub(crate) scratch_frame: Vec<u8>,
    /// A latin-1 header block decoded for the writers that take its fields.
    pub(crate) scratch_text: String,
}

impl UvHttpShared {
    #[inline]
    pub(crate) fn insert_pending(&mut self, req: PendingReq) -> u32 {
        self.pending.insert(&mut self.conn_meta, req)
    }

    #[inline]
    pub(crate) fn remove_pending_inner(
        &mut self,
        req_id: u32,
        clear_h1_head: bool,
    ) -> Option<(PendingReq, bool)> {
        let (req, direct_h1) =
            self.pending
                .remove_with_h1_head(&mut self.conn_meta, req_id, clear_h1_head)?;
        if req.is_connect() && req.h2_stream_id().is_none() {
            if let Some(slot) = self
                .conn_meta
                .get_mut(req.conn_id)
                .filter(|s| s.h1_connect_req_id == req_id)
            {
                slot.h1_connect_pending = false;
                slot.h1_connect_req_id = 0;
                slot.h1_connect_head.clear();
            }
        }
        Some((req, direct_h1))
    }

    #[inline]
    pub(crate) fn remove_pending(&mut self, req_id: u32) -> Option<PendingReq> {
        self.remove_pending_inner(req_id, false).map(|(r, _)| r)
    }

    #[inline]
    pub(crate) fn remove_pending_h1(&mut self, req_id: u32) -> Option<(PendingReq, bool)> {
        self.remove_pending_inner(req_id, true)
    }

    pub(crate) fn disconnect_pending(&mut self, conn_id: u32) -> Vec<u32> {
        self.pending.remove_connection(&mut self.conn_meta, conn_id)
    }
}

#[inline]
pub(crate) fn with_flat_header_pairs<R>(
    hdr_vec: &[String],
    f: impl FnOnce(&[(&str, &str)]) -> R,
) -> R {
    let count = hdr_vec.len() / 2;
    if count <= 16 {
        let mut stack = [("", ""); 16];
        for (i, c) in hdr_vec.as_chunks::<2>().0.iter().enumerate() {
            stack[i] = (c[0].as_str(), c[1].as_str());
        }
        f(&stack[..count])
    } else {
        let pairs: Vec<(&str, &str)> = hdr_vec
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| (c[0].as_str(), c[1].as_str()))
            .collect();
        f(&pairs)
    }
}

#[inline]
pub(crate) fn with_tuple_header_pairs<S: AsRef<str>, R>(
    hdrs: &[(S, S)],
    f: impl FnOnce(&[(&str, &str)]) -> R,
) -> R {
    let count = hdrs.len();
    if count <= 16 {
        let mut stack = [("", ""); 16];
        for (i, (k, v)) in hdrs.iter().enumerate() {
            stack[i] = (k.as_ref(), v.as_ref());
        }
        f(&stack[..count])
    } else {
        let pairs: Vec<(&str, &str)> = hdrs.iter().map(|(k, v)| (k.as_ref(), v.as_ref())).collect();
        f(&pairs)
    }
}

/// Call a registered callback once per id, resolving it each time: a handler may delete it.
pub(crate) fn notify_each(
    shared: &Rc<RefCell<UvHttpShared>>,
    ids: Vec<u32>,
    pick: fn(&UvHttpShared) -> sys::napi_ref,
) {
    for id in ids {
        let (raw_env, cb_ref) = {
            let st = shared.borrow();
            (st.raw_env, pick(&st))
        };
        // SAFETY: Called on the Node.js event-loop thread with `shared` unborrowed and live `raw_env`/`cb_ref`.
        unsafe { call_js_u32(raw_env, cb_ref, id) };
    }
}

pub(crate) fn invoke_on_batch_unlocked(shared: &Rc<RefCell<UvHttpShared>>) {
    let (raw_env, on_batch_ref, count) = {
        let mut st = shared.borrow_mut();
        let c = st.batch_count;
        if c == 0 || st.on_batch_ref.is_null() {
            return;
        }
        st.batch_count = 0;
        st.batch_data_pos = 0;
        (st.raw_env, st.on_batch_ref, c)
    };
    // SAFETY: Called on the Node.js event-loop thread with `shared` unborrowed and live `raw_env`/`on_batch_ref`.
    unsafe { call_js_u32(raw_env, on_batch_ref, count as u32) };

    // A stream reset while its request was still in that batch is aborted now, once JS has it.
    let mut st = shared.borrow_mut();
    if !st.reset_in_batch.is_empty() {
        let resets = std::mem::take(&mut st.reset_in_batch);
        let mut aborted = Vec::with_capacity(resets.len());
        for (id, conn_id, stream_id) in resets {
            let same = st
                .pending
                .get(id)
                .is_some_and(|p| p.conn_id == conn_id && p.h2_stream_id() == Some(stream_id));
            if same {
                st.remove_pending(id);
                aborted.push(id);
            }
        }
        drop(st);
        notify_each(shared, aborted, |st| st.on_aborted_ref);
        st = shared.borrow_mut();
    }

    // Promote any request that stayed async past `onBatch` out of the per-batch head arena.
    let UvHttpShared {
        ref mut pending,
        ref mut batch_heads,
        ref mut batch_req_ids,
        ..
    } = *st;
    if !pending.is_empty() {
        for &req_id in batch_req_ids.iter() {
            if let Some(req) = pending.get_mut(req_id) {
                if let HeadStorage::BatchSlice { off, len } = req.raw_head {
                    let start = off as usize;
                    let end = start + (len as usize);
                    let owned: Box<[u8]> = batch_heads.get(start..end).unwrap_or(&[]).into();
                    req.raw_head = HeadStorage::Owned(owned);
                }
            }
        }
    }
    batch_req_ids.clear();
    batch_heads.clear();
    if batch_heads.capacity() > 256 * 1024 {
        batch_heads.shrink_to(64 * 1024);
    }
}

pub(crate) unsafe fn call_js_ws_drain(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    socket_id: u32,
) {
    call_js_u32(raw_env, cb_ref, socket_id);
}

pub(crate) fn negotiate_pending_encoding(
    compression: CompressionCfg,
    pending: &mut PendingReq,
    batch_heads: &[u8],
) -> (Option<nifra_http::compress::CompressionEncoding>, bool) {
    if let Some(hdrs) = pending.h2_headers() {
        return nifra_http::compress::negotiate_representation_iter(
            hdrs.iter()
                .filter(|(name, _)| &**name == "accept-encoding")
                .map(|(_, v)| &**v),
            compression.brotli,
            compression.gzip,
            compression.deflate,
            compression.zstd,
        );
    }
    let raw_head = pending.raw_head.as_bytes(batch_heads);
    let mut non_utf8 = false;
    let res = nifra_http::compress::negotiate_representation_iter(
        validated_headers(raw_head)
            .filter(|(name, _)| name.eq_ignore_ascii_case(b"accept-encoding"))
            .filter_map(|(_, val)| match std::str::from_utf8(val) {
                Ok(s) => Some(s),
                Err(_) => {
                    non_utf8 = true;
                    None
                }
            }),
        compression.brotli,
        compression.gzip,
        compression.deflate,
        compression.zstd,
    );
    if !non_utf8 {
        return res;
    }
    let ae = validated_header(raw_head, "accept-encoding");
    nifra_http::compress::negotiate_representation(
        ae.as_deref(),
        compression.brotli,
        compression.gzip,
        compression.deflate,
        compression.zstd,
    )
}

pub(crate) fn unsubscribe_all_ws_topics(
    st: &mut UvHttpShared,
    socket_id: u32,
    topics: Vec<Rc<str>>,
) {
    for topic in topics {
        if let Some(list) = st.ws_topics.get_mut(&topic) {
            list.retain(|&id| id != socket_id);
            if list.is_empty() {
                st.ws_topics.remove(&topic);
            }
        }
    }
}

pub(crate) fn ws_conn_id_for_socket(st: &UvHttpShared, socket_id: u32) -> Option<u32> {
    if socket_id >= H2_WS_ID_BIT {
        st.h2_ws_map.get(&socket_id).map(|&(cid, _)| cid)
    } else if st.conn_meta.get(socket_id).is_some_and(|s| s.ws.is_some()) {
        Some(socket_id)
    } else {
        None
    }
}

pub(crate) fn deliver_h1_body_stream(
    shared: &Rc<RefCell<UvHttpShared>>,
    conn_id: u32,
    buf: &[u8],
) -> std::result::Result<(usize, bool), nifra_http::ParseError> {
    let mut consumed = 0usize;
    loop {
        let step_out = {
            let mut st = shared.borrow_mut();
            let raw_env = st.raw_env;
            let body_ref = st.on_req_body_ref;
            let Some(stream) = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|s| s.h1_body_stream.as_mut())
            else {
                return Ok((consumed, true));
            };
            let req_id = stream.req_id;
            let token = stream.token;
            let step = stream.decoder.feed(&buf[consumed..])?;
            consumed += step.consumed;
            let chunk = if step.chunk.is_empty() {
                None
            } else {
                Some(step.chunk.to_vec())
            };
            let done = step.done;
            let advanced = step.consumed > 0;
            let done_trailers = if done {
                stream.decoder.take_trailers()
            } else {
                Vec::new()
            };
            if done {
                let last = stream.last;
                if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    slot.h1_body_stream = None;
                    slot.refuse_input |= last;
                }
                if !done_trailers.is_empty() {
                    if let Some(pending) = st
                        .pending
                        .get_mut(req_id)
                        .filter(|p| p.stream_token == token)
                    {
                        pending.cold.get_or_insert_with(Default::default).trailers =
                            Some(done_trailers);
                    }
                }
            }
            let deliver = (chunk.is_some() || done)
                && !body_ref.is_null()
                && st
                    .pending
                    .get(req_id)
                    .is_some_and(|p| p.stream_token == token);
            if deliver {
                // An earlier call in this read already set it. Otherwise nothing is written yet.
                st.queued_write_at.get_or_insert(0);
            }
            (raw_env, body_ref, req_id, chunk, done, advanced, deliver)
        };
        let (raw_env, body_ref, req_id, chunk, done, advanced, deliver) = step_out;
        if deliver {
            // SAFETY: Called on the Node.js event-loop thread with `shared` unborrowed and live N-API refs.
            unsafe {
                call_js_req_body(
                    raw_env,
                    body_ref,
                    req_id,
                    chunk.as_deref().unwrap_or(&[]),
                    done,
                );
            }
        }
        if done {
            return Ok((consumed, true));
        }
        if !advanced || consumed >= buf.len() {
            return Ok((consumed, false));
        }
    }
}

pub(crate) fn handle_h1_stream_body_error(
    shared: &Rc<RefCell<UvHttpShared>>,
    conn_id: u32,
    write_buf: &mut Vec<u8>,
    read_len: usize,
) -> ConnAction {
    let mut st = shared.borrow_mut();
    let broken = st.conn_meta.ensure(conn_id).h1_body_stream.take();
    if let Some(stream) = broken {
        if st
            .pending
            .get(stream.req_id)
            .is_some_and(|p| p.stream_token == stream.token)
        {
            if let Some(pending) = st.remove_pending(stream.req_id) {
                let was_streaming = pending.streaming();
                let raw_env = st.raw_env;
                let abort_ref = st.on_aborted_ref;
                let mut still_pending = false;
                if !was_streaming {
                    let tpl = st.bad_req_tpl;
                    let mut frame = Vec::new();
                    st.templates.write_prepared(tpl, b"Bad Request", &mut frame);
                    let taken = st
                        .conn_meta
                        .get_mut(conn_id)
                        .and_then(|s| s.h1_overflow.take());
                    if let Some(mut order) = taken {
                        if order.queue.front() == Some(&stream.req_id) {
                            order.queue.pop_front();
                            write_buf.extend_from_slice(&frame);
                            while let Some(&next) = order.queue.front() {
                                let Some(held) = order.held.get_mut(&next) else {
                                    break;
                                };
                                let chunk = std::mem::take(&mut held.bytes);
                                order.held_bytes -= chunk.len();
                                if !held.done {
                                    write_buf.extend_from_slice(&chunk);
                                    break;
                                }
                                let keep = held.keep_alive;
                                order.held.remove(&next);
                                order.queue.pop_front();
                                write_buf.extend_from_slice(&chunk);
                                if !keep {
                                    order.queue.clear();
                                    order.held.clear();
                                    break;
                                }
                            }
                        } else if order.queue.contains(&stream.req_id) {
                            let held = order.held.entry(stream.req_id).or_default();
                            held.bytes.extend_from_slice(&frame);
                            held.done = true;
                            held.keep_alive = false;
                            order.held_bytes += frame.len();
                            let own = next_placeholder(&mut st);
                            if let Some(h) = order.held.remove(&stream.req_id) {
                                order.held.insert(own, h);
                            }
                            if let Some(id) =
                                order.queue.iter_mut().find(|id| **id == stream.req_id)
                            {
                                *id = own;
                            }
                        }
                        still_pending = !order.queue.is_empty();
                        if still_pending {
                            if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                                slot.h1_overflow = Some(order);
                            }
                        }
                    } else {
                        if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                            if slot.h1_head == stream.req_id {
                                slot.h1_head = 0;
                            }
                        }
                        write_buf.extend_from_slice(&frame);
                    }
                }
                st.conn_meta.ensure(conn_id).refuse_input = true;
                drop(st);
                if !abort_ref.is_null() {
                    // SAFETY: `st` was dropped above and `raw_env`/`abort_ref` are live on the loop thread.
                    unsafe { call_js_u32(raw_env, abort_ref, stream.req_id) };
                }
                return if was_streaming {
                    ConnAction::CloseNow
                } else if still_pending {
                    ConnAction::Continue { consumed: read_len }
                } else {
                    ConnAction::CloseAfterWrite { consumed: read_len }
                };
            }
        }
    }
    let template = st.bad_req_tpl;
    refuse_request(
        &mut st,
        conn_id,
        template,
        b"Bad Request",
        write_buf,
        read_len,
    )
}

pub(crate) fn notify_tunnel_eof(shared: &Rc<RefCell<UvHttpShared>>, tunnel_id: u32) {
    let (env, data_ref) = {
        let st = shared.borrow();
        (st.raw_env, st.on_connect_data_ref)
    };
    // SAFETY: Called on the Node.js event-loop thread with `shared` unborrowed and live N-API refs.
    unsafe { call_js_connect_data(env, data_ref, tunnel_id, &[]) };
}
