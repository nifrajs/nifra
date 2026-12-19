//! Batched and single-request HTTP/1.1 response flushing with strict FIFO pipeline ordering.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::abi::OUT_SLOT_U32S;
use nifra_http2::compress::compress_bytes;
use nifra_http2::date;
use nifra_http2::h1::write_block_response_at;
use nifra_io2::{UvBatchWriter, UvServer};

use crate::batch::SharedState;
use crate::slab::PendingReq;

/// Payloads at or above 64 KiB are compressed on libuv's worker pool to keep the event loop snappy.
const OFFLOAD_COMPRESS_BYTES: usize = 64 * 1024;
const COALESCE_FLUSH_BYTES: usize = 64 * 1024;

/// Cached HTTP date stamp + reusable frame scratch buffer for response flushing.
pub(crate) struct FlushStamp<'a> {
    pub sec: u64,
    pub date_text: &'a [u8; date::IMF_LEN],
    pub frame: &'a mut Vec<u8>,
    pub out_conn_id: Option<&'a mut Option<u32>>,
    pub shared: &'a Rc<RefCell<SharedState>>,
}

/// Flush `count` synchronous responses from `outMeta` + `outData` with per-slot panic isolation.
pub(crate) fn flush_batch(
    server: &UvServer,
    shared: &Rc<RefCell<SharedState>>,
    st: &mut SharedState,
    count: u32,
) {
    // SAFETY: `SharedSlab` heap memory lives inside `st` for the entire call and is immutable here.
    let meta = unsafe {
        std::slice::from_raw_parts(
            st.out_meta.as_mut_ptr().cast::<u32>(),
            st.out_meta.len() / 4,
        )
    };
    // SAFETY: Same lifetime invariant as `meta`; JS does not mutate `out_data` during flush.
    let data = unsafe { std::slice::from_raw_parts(st.out_data.as_mut_ptr(), st.out_data.len()) };
    let n = (count as usize).min(meta.len() / OUT_SLOT_U32S);
    if n == 0 {
        return;
    }

    let (sec, date_text) = date::now_cached();
    let mut frame = std::mem::take(&mut st.scratch_frame);
    let mut i = 0usize;

    while i < n {
        let mut fallback = false;
        let mut slot_conn_id = None;
        let mut run_conn_id: Option<u32> = None;
        let mut run_valid_len = 0usize;
        let panicked = server.with_batch_writer(|mut writer| {
            let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                while i < n {
                    slot_conn_id = None;
                    let (req_id, tpl_or_status, data_off, body_len, block_len) =
                        read_out_slot(meta, i);
                    if block_len != 0 {
                        fallback = true;
                        break;
                    }
                    let body = data.get(data_off..data_off + body_len).unwrap_or(&[]);
                    let mut stamp = FlushStamp {
                        sec,
                        date_text: &date_text,
                        frame: &mut frame,
                        out_conn_id: Some(&mut slot_conn_id),
                        shared,
                    };
                    if !finish_h1_fast_batched(
                        &mut writer,
                        st,
                        req_id,
                        tpl_or_status,
                        body,
                        &mut stamp,
                        &mut run_conn_id,
                        &mut run_valid_len,
                    ) {
                        fallback = true;
                        break;
                    }
                    i += 1;
                }
                if let Some(prev_cid) = run_conn_id.take() {
                    frame.truncate(run_valid_len);
                    flush_coalesced_run(&mut writer, st, prev_cid, &mut frame, false);
                    run_valid_len = 0;
                }
            }));
            if res.is_err() {
                let req_id = meta[i * OUT_SLOT_U32S];
                let conn_id = slot_conn_id.or_else(|| st.remove_pending(req_id).map(|p| p.conn_id));
                if let Some(prev_cid) = run_conn_id.take() {
                    if conn_id != Some(prev_cid) {
                        frame.truncate(run_valid_len);
                        flush_coalesced_run(&mut writer, st, prev_cid, &mut frame, false);
                    }
                }
                frame.clear();
                run_valid_len = 0;
                if let Some(cid) = conn_id {
                    writer.close_conn(cid);
                    crate::dispatch_events::abort_conn_siblings(st, cid);
                }
                return true;
            }
            false
        });
        if panicked {
            i += 1;
            continue;
        }
        if fallback {
            let mut fb_conn_id = None;
            let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let (req_id, tpl_or_status, data_off, body_len, block_len) = read_out_slot(meta, i);
                let mut stamp = FlushStamp {
                    sec,
                    date_text: &date_text,
                    frame: &mut frame,
                    out_conn_id: Some(&mut fb_conn_id),
                    shared,
                };
                if block_len == 0 {
                    let body = data.get(data_off..data_off + body_len).unwrap_or(&[]);
                    finish_prepared(server, st, req_id, tpl_or_status, body, &mut stamp);
                } else {
                    let block = data.get(data_off..data_off + block_len).unwrap_or(&[]);
                    let body_off = data_off + block_len;
                    let body = data.get(body_off..body_off + body_len).unwrap_or(&[]);
                    finish_block(
                        server,
                        st,
                        req_id,
                        tpl_or_status as u16,
                        block,
                        body,
                        &mut stamp,
                    );
                }
            }));
            if res.is_err() {
                let req_id = meta[i * OUT_SLOT_U32S];
                let conn_id = fb_conn_id.or_else(|| st.remove_pending(req_id).map(|p| p.conn_id));
                if let Some(cid) = conn_id {
                    server.close_conn(cid);
                    crate::dispatch_events::abort_conn_siblings(st, cid);
                }
            }
            i += 1;
        }
    }

    frame.clear();
    if frame.capacity() > COALESCE_FLUSH_BYTES {
        frame.shrink_to(4096);
    }
    st.scratch_frame = frame;
}

pub(crate) enum FlushKind<'a> {
    Prepared(u32),
    Block(u16, &'a [u8]),
}

pub(crate) fn finish_prepared(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    template_id: u32,
    body: &[u8],
    stamp: &mut FlushStamp<'_>,
) -> bool {
    finish_response(
        server,
        st,
        req_id,
        FlushKind::Prepared(template_id),
        body,
        stamp,
    )
}

pub(crate) fn finish_block(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    status: u16,
    block: &[u8],
    body: &[u8],
    stamp: &mut FlushStamp<'_>,
) -> bool {
    finish_response(
        server,
        st,
        req_id,
        FlushKind::Block(status, block),
        body,
        stamp,
    )
}

fn finish_response(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    kind: FlushKind<'_>,
    body: &[u8],
    stamp: &mut FlushStamp<'_>,
) -> bool {
    if let FlushKind::Prepared(tpl) = kind {
        if st.templates.meta(tpl).is_none() {
            return false;
        }
    }
    let Some(mut pending) = take_pending(st, req_id, &mut stamp.out_conn_id) else {
        return false;
    };
    #[cfg(feature = "fault-injection")]
    {
        let raw = pending.raw_head.as_bytes(&st.batch_heads);
        assert!(
            !raw.windows(b"x-nifra-panic-flush".len())
                .any(|w| w.eq_ignore_ascii_case(b"x-nifra-panic-flush")),
            "injected fault"
        );
    }
    if let Some(stream_id) = pending.h2_stream_id() {
        let trailers = pending.take_res_trailers();
        let outcome = match kind {
            FlushKind::Prepared(tpl) => {
                let SharedState {
                    ref templates,
                    ref mut conns,
                    ..
                } = *st;
                let Some((status, hdrs)) = templates.meta(tpl) else {
                    return false;
                };
                crate::h2::finish_h2_block_on_conns(
                    server,
                    conns,
                    pending.conn_id,
                    stream_id,
                    status,
                    hdrs,
                    body,
                    &trailers,
                    stamp.date_text,
                    stamp.frame,
                )
            }
            FlushKind::Block(status, block) => crate::h2::finish_h2_block_on_conns(
                server,
                &mut st.conns,
                pending.conn_id,
                stream_id,
                status,
                block,
                body,
                &trailers,
                stamp.date_text,
                stamp.frame,
            ),
        };
        if outcome == crate::h2::H2BlockWrite::Closed {
            crate::dispatch_events::abort_conn_siblings(st, pending.conn_id);
        }
        return outcome == crate::h2::H2BlockWrite::Written;
    }
    stamp.frame.clear();
    let try_comp =
        !body.is_empty() && st.compression.enabled && body.len() >= st.compression.min_bytes;
    match kind {
        FlushKind::Prepared(tpl) => {
            if try_comp {
                if let Some((status, hdrs)) = st.templates.meta(tpl) {
                    let copy = hdrs.to_vec();
                    if try_deliver_compressed_h1(
                        server,
                        st,
                        (&pending, req_id),
                        (status, &copy, body),
                        stamp,
                    ) {
                        return true;
                    }
                }
            }
            if !st
                .templates
                .write_prepared_at(tpl, stamp.sec, stamp.date_text, body, stamp.frame)
            {
                return false;
            }
        }
        FlushKind::Block(status, block) => {
            if try_comp
                && try_deliver_compressed_h1(
                    server,
                    st,
                    (&pending, req_id),
                    (status, block, body),
                    stamp,
                )
            {
                return true;
            }
            write_block_response_at(stamp.frame, status, block, stamp.date_text, body);
        }
    }
    deliver_h1_frame(
        server,
        st,
        pending.conn_id,
        req_id,
        stamp.frame,
        !pending.keep_alive,
    )
}

#[inline]
fn take_pending(
    st: &mut SharedState,
    req_id: u32,
    out_conn_id: &mut Option<&mut Option<u32>>,
) -> Option<PendingReq> {
    let pending = st.remove_pending(req_id)?;
    if let Some(slot) = out_conn_id.as_deref_mut() {
        *slot = Some(pending.conn_id);
    }
    Some(pending)
}

fn build_compressed_headers(headers_block: &[u8], enc_header: &str) -> Vec<u8> {
    let mut ext_block = Vec::with_capacity(headers_block.len() + 64);
    ext_block.extend_from_slice(headers_block);
    ext_block.extend_from_slice(b"content-encoding: ");
    ext_block.extend_from_slice(enc_header.as_bytes());
    ext_block.extend_from_slice(b"\r\nvary: accept-encoding\r\n");
    ext_block
}

fn try_deliver_compressed_h1(
    server: &UvServer,
    st: &mut SharedState,
    (pending, req_id): (&PendingReq, u32),
    (status, headers_block, body): (u16, &[u8], &[u8]),
    stamp: &mut FlushStamp<'_>,
) -> bool {
    let raw_head = pending.raw_head.as_bytes(&st.batch_heads);
    let Some(enc) = crate::stream::negotiate_response_encoding(
        raw_head,
        headers_block,
        body.len(),
        &st.compression,
    ) else {
        return false;
    };
    let Some(enc_hdr) = enc.header_value() else {
        return false;
    };

    if body.len() >= OFFLOAD_COMPRESS_BYTES {
        let body_owned = body.to_vec();
        let headers_owned = headers_block.to_vec();
        let conn_id = pending.conn_id;
        let close_after = !pending.keep_alive;
        let server_cb = server.clone();
        let shared_cb = Rc::clone(stamp.shared);
        let queued = server.queue_work(
            move || {
                let compressed = compress_bytes(enc, &body_owned);
                (body_owned, compressed)
            },
            move |(orig_body, compressed)| {
                let mut st = shared_cb.borrow_mut();
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                let (_, date_text) = date::now_cached();
                if let Some(comp) = compressed {
                    let ext_block = build_compressed_headers(&headers_owned, enc_hdr);
                    write_block_response_at(&mut frame, status, &ext_block, &date_text, &comp);
                } else {
                    write_block_response_at(
                        &mut frame,
                        status,
                        &headers_owned,
                        &date_text,
                        &orig_body,
                    );
                }
                deliver_h1_frame(
                    &server_cb,
                    &mut st,
                    conn_id,
                    req_id,
                    &mut frame,
                    close_after,
                );
                st.scratch_frame = frame;
                drop(st);
                crate::server_ops::fire_deferred_aborts(&shared_cb);
                crate::server_ops::fire_deferred_tunnel_closes(&shared_cb);
                crate::server_ops::fire_deferred_writables(&shared_cb);
            },
        );
        if queued.is_ok() {
            return true;
        }
    }

    let Some(compressed) = compress_bytes(enc, body) else {
        return false;
    };
    let ext_block = build_compressed_headers(headers_block, enc_hdr);
    write_block_response_at(
        stamp.frame,
        status,
        &ext_block,
        stamp.date_text,
        &compressed,
    );
    deliver_h1_frame(
        server,
        st,
        pending.conn_id,
        req_id,
        stamp.frame,
        !pending.keep_alive,
    )
}

#[inline]
fn flush_coalesced_run(
    writer: &mut UvBatchWriter<'_>,
    st: &mut SharedState,
    conn_id: u32,
    frame: &mut Vec<u8>,
    should_close: bool,
) {
    if frame.is_empty() && !should_close {
        return;
    }
    let res = writer.write_conn(conn_id, frame, should_close);
    frame.clear();
    if should_close || res == nifra_io2::WriteResult::Closed {
        crate::dispatch_events::abort_conn_siblings(st, conn_id);
    }
}

/// Fast path for uncompressed prepared HTTP/1.1 replies inside `flush_batch`, reusing `writer`
/// and coalescing consecutive in-order writes for the same `conn_id` into `stamp.frame`.
/// Returns `false` to fall back to the general path (H2, compression, missing template/pending).
#[allow(clippy::too_many_arguments)]
fn finish_h1_fast_batched(
    writer: &mut UvBatchWriter<'_>,
    st: &mut SharedState,
    req_id: u32,
    template_id: u32,
    body: &[u8],
    stamp: &mut FlushStamp<'_>,
    run_conn_id: &mut Option<u32>,
    run_valid_len: &mut usize,
) -> bool {
    if !body.is_empty() && st.compression.enabled && body.len() >= st.compression.min_bytes {
        return false;
    }
    if st.templates.meta(template_id).is_none() {
        return false;
    }
    let Some(pending) = st.pending.get(req_id) else {
        return false;
    };
    if pending.h2_stream_id().is_some() {
        return false;
    }
    let Some(pending) = take_pending(st, req_id, &mut stamp.out_conn_id) else {
        return false;
    };
    #[cfg(feature = "fault-injection")]
    {
        let raw = pending.raw_head.as_bytes(&st.batch_heads);
        assert!(
            !raw.windows(b"x-nifra-panic-flush".len())
                .any(|w| w.eq_ignore_ascii_case(b"x-nifra-panic-flush")),
            "injected fault"
        );
    }
    let conn_id = pending.conn_id;
    let close_after = !pending.keep_alive;
    let is_head = st.conns.get_mut(conn_id).is_some_and(|c| c.is_head(req_id));
    if !is_head {
        let mut parked = Vec::with_capacity(128 + body.len());
        if st.templates.write_prepared_at(
            template_id,
            stamp.sec,
            stamp.date_text,
            body,
            &mut parked,
        ) {
            if let Some(conn) = st.conns.get_mut(conn_id) {
                let mut park_close = close_after;
                if conn.pending_connect_req_id == Some(req_id) {
                    conn.pending_connect_req_id = None;
                    conn.tunnel_head = None;
                    conn.refuse_input = true;
                    park_close = true;
                }
                conn.park_frame(req_id, parked, park_close);
            }
        }
        return true;
    }
    if let Some(prev_cid) = *run_conn_id {
        if prev_cid != conn_id {
            stamp.frame.truncate(*run_valid_len);
            flush_coalesced_run(writer, st, prev_cid, stamp.frame, false);
            *run_conn_id = None;
            *run_valid_len = 0;
        }
    } else {
        stamp.frame.clear();
        *run_valid_len = 0;
    }
    let before = stamp.frame.len();
    if !st
        .templates
        .write_prepared_at(template_id, stamp.sec, stamp.date_text, body, stamp.frame)
    {
        stamp.frame.truncate(before);
        return true;
    }
    let mut should_close = close_after;
    let mut promoted = None;
    if let Some(conn) = st.conns.get_mut(conn_id) {
        if conn
            .body_stream
            .as_ref()
            .is_some_and(|bs| bs.req_id == req_id)
        {
            conn.body_stream = None;
            conn.refuse_input = true;
            should_close = true;
        }
        if conn.pending_connect_req_id == Some(req_id) {
            conn.pending_connect_req_id = None;
            conn.tunnel_head = None;
            conn.refuse_input = true;
            should_close = true;
        }
        conn.finish_head(stamp.frame, &mut should_close);
        promoted = (conn.head_req_id != 0).then_some(conn.head_req_id);
        if !should_close && conn.eof_close && conn.is_empty() {
            should_close = true;
        }
    }
    if !should_close {
        if let Some(next_id) = promoted {
            if st
                .pending
                .get(next_id)
                .and_then(|p| p.cold.as_ref())
                .is_some_and(|c| c.waiting_head)
            {
                st.deferred_writables.push(next_id);
            }
        }
    }
    *run_valid_len = stamp.frame.len();
    if should_close || stamp.frame.len() >= COALESCE_FLUSH_BYTES {
        flush_coalesced_run(writer, st, conn_id, stamp.frame, should_close);
        *run_conn_id = None;
        *run_valid_len = 0;
    } else {
        *run_conn_id = Some(conn_id);
    }
    true
}

fn deliver_h1_frame(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    req_id: u32,
    frame: &mut Vec<u8>,
    close_after: bool,
) -> bool {
    deliver_h1_frame_with(
        |cid, bytes, close| server.write_to_conn(cid, bytes, close),
        st,
        conn_id,
        req_id,
        frame,
        close_after,
    )
}

fn deliver_h1_frame_with(
    mut write_fn: impl FnMut(u32, &[u8], bool) -> nifra_io2::WriteResult,
    st: &mut SharedState,
    conn_id: u32,
    req_id: u32,
    frame: &mut Vec<u8>,
    close_after: bool,
) -> bool {
    let Some(conn) = st.conns.get_mut(conn_id) else {
        return false;
    };
    if !conn.is_head(req_id) {
        // Out-of-order pipelined response: park until it reaches the front of the FIFO queue.
        let mut park_close = close_after;
        if conn.pending_connect_req_id == Some(req_id) {
            conn.pending_connect_req_id = None;
            conn.tunnel_head = None;
            conn.refuse_input = true;
            park_close = true;
        }
        conn.park_frame(req_id, frame.clone(), park_close);
        return true;
    }
    let mut should_close = close_after;
    if conn
        .body_stream
        .as_ref()
        .is_some_and(|bs| bs.req_id == req_id)
    {
        conn.body_stream = None;
        conn.refuse_input = true;
        should_close = true;
    }
    if conn.pending_connect_req_id == Some(req_id) {
        conn.pending_connect_req_id = None;
        conn.tunnel_head = None;
        conn.refuse_input = true;
        should_close = true;
    }
    conn.finish_head(frame, &mut should_close);
    let promoted = (conn.head_req_id != 0).then_some(conn.head_req_id);
    if !should_close && conn.eof_close && conn.is_empty() {
        should_close = true;
    }
    if !should_close {
        if let Some(next_id) = promoted {
            if st
                .pending
                .get(next_id)
                .and_then(|p| p.cold.as_ref())
                .is_some_and(|c| c.waiting_head)
            {
                st.deferred_writables.push(next_id);
            }
        }
    }
    let res = write_fn(conn_id, frame, should_close);
    if res == nifra_io2::WriteResult::Closed {
        crate::dispatch_events::abort_conn_siblings(st, conn_id);
        return should_close;
    }
    if should_close {
        crate::dispatch_events::abort_conn_siblings(st, conn_id);
    }
    true
}

#[inline]
fn read_out_slot(meta: &[u32], i: usize) -> (u32, u32, usize, usize, usize) {
    let base = i * OUT_SLOT_U32S;
    (
        meta[base],
        meta[base + 1],
        meta[base + 2] as usize,
        meta[base + 3] as usize,
        meta[base + 4] as usize,
    )
}
