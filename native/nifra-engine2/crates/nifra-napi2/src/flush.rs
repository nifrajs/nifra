//! Batched and single-request HTTP/1.1 response flushing with strict FIFO pipeline ordering.

use nifra_http2::abi::OUT_SLOT_U32S;
use nifra_http2::date;
use nifra_http2::h1::write_block_response_at;
use nifra_io2::UvServer;

use crate::batch::SharedState;

/// Flush `count` synchronous responses from `outMeta` + `outData` with per-slot panic isolation.
pub(crate) fn flush_batch(server: &UvServer, st: &mut SharedState, count: u32) {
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
        let mut slot_conn_id = None;
        let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            while i < n {
                slot_conn_id = None;
                let base = i * OUT_SLOT_U32S;
                let req_id = meta[base];
                let tpl_or_status = meta[base + 1];
                let data_off = meta[base + 2] as usize;
                let body_len = meta[base + 3] as usize;
                let block_len = meta[base + 4] as usize;

                if block_len == 0 {
                    let body = data.get(data_off..data_off + body_len).unwrap_or(&[]);
                    finish_prepared(
                        server,
                        st,
                        req_id,
                        tpl_or_status,
                        body,
                        sec,
                        &date_text,
                        &mut frame,
                        Some(&mut slot_conn_id),
                    );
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
                        &date_text,
                        &mut frame,
                        Some(&mut slot_conn_id),
                    );
                }
                i += 1;
            }
        }));
        if res.is_err() {
            let req_id = meta[i * OUT_SLOT_U32S];
            let conn_id = slot_conn_id.or_else(|| st.remove_pending(req_id).map(|p| p.conn_id));
            if let Some(cid) = conn_id {
                server.close_conn(cid);
                st.conns.remove(cid);
            }
            i += 1;
        }
    }

    st.scratch_frame = frame;
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn finish_prepared(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    template_id: u32,
    body: &[u8],
    sec: u64,
    date_text: &[u8; date::IMF_LEN],
    frame: &mut Vec<u8>,
    out_conn_id: Option<&mut Option<u32>>,
) -> bool {
    let Some(pending) = st.remove_pending(req_id) else {
        return false;
    };
    if let Some(slot) = out_conn_id {
        *slot = Some(pending.conn_id);
    }
    if let Some(stream_id) = pending.h2_stream_id() {
        let Some((status, tpl_headers)) = st.templates.meta(template_id) else {
            return false;
        };
        let hdr_copy = tpl_headers.to_vec();
        return crate::h2::finish_h2_block(
            server,
            st,
            pending.conn_id,
            stream_id,
            status,
            &hdr_copy,
            body,
            date_text,
            frame,
        );
    }
    frame.clear();
    if !body.is_empty() && st.compression.enabled && body.len() >= st.compression.min_bytes {
        if let Some((status, tpl_headers)) = st.templates.meta(template_id) {
            let raw_head = pending.raw_head.as_bytes(&st.batch_heads);
            if let Some((enc, compressed)) =
                crate::stream::maybe_compress_body(raw_head, tpl_headers, body, &st.compression)
            {
                let mut ext_block = Vec::with_capacity(tpl_headers.len() + 64);
                ext_block.extend_from_slice(tpl_headers);
                ext_block.extend_from_slice(b"content-encoding: ");
                ext_block.extend_from_slice(enc.as_bytes());
                ext_block.extend_from_slice(b"\r\nvary: accept-encoding\r\n");
                write_block_response_at(frame, status, &ext_block, date_text, &compressed);
                deliver_h1_frame(
                    server,
                    st,
                    pending.conn_id,
                    req_id,
                    frame,
                    !pending.keep_alive,
                );
                return true;
            }
        }
    }
    if !st
        .templates
        .write_prepared_at(template_id, sec, date_text, body, frame)
    {
        return false;
    }
    deliver_h1_frame(
        server,
        st,
        pending.conn_id,
        req_id,
        frame,
        !pending.keep_alive,
    );
    true
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn finish_block(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    status: u16,
    block: &[u8],
    body: &[u8],
    date_text: &[u8; date::IMF_LEN],
    frame: &mut Vec<u8>,
    out_conn_id: Option<&mut Option<u32>>,
) -> bool {
    let Some(pending) = st.remove_pending(req_id) else {
        return false;
    };
    if let Some(slot) = out_conn_id {
        *slot = Some(pending.conn_id);
    }
    if let Some(stream_id) = pending.h2_stream_id() {
        return crate::h2::finish_h2_block(
            server,
            st,
            pending.conn_id,
            stream_id,
            status,
            block,
            body,
            date_text,
            frame,
        );
    }
    frame.clear();
    if !body.is_empty() && st.compression.enabled && body.len() >= st.compression.min_bytes {
        let raw_head = pending.raw_head.as_bytes(&st.batch_heads);
        if let Some((enc, compressed)) =
            crate::stream::maybe_compress_body(raw_head, block, body, &st.compression)
        {
            let mut ext_block = Vec::with_capacity(block.len() + 64);
            ext_block.extend_from_slice(block);
            ext_block.extend_from_slice(b"content-encoding: ");
            ext_block.extend_from_slice(enc.as_bytes());
            ext_block.extend_from_slice(b"\r\nvary: accept-encoding\r\n");
            write_block_response_at(frame, status, &ext_block, date_text, &compressed);
            deliver_h1_frame(
                server,
                st,
                pending.conn_id,
                req_id,
                frame,
                !pending.keep_alive,
            );
            return true;
        }
    }
    write_block_response_at(frame, status, block, date_text, body);
    deliver_h1_frame(
        server,
        st,
        pending.conn_id,
        req_id,
        frame,
        !pending.keep_alive,
    );
    true
}

fn deliver_h1_frame(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    req_id: u32,
    frame: &mut Vec<u8>,
    close_after: bool,
) {
    let Some(conn) = st.conns.get_mut(conn_id) else {
        return;
    };
    if !conn.is_head(req_id) {
        // Out-of-order pipelined response: park until it reaches the front of the FIFO queue.
        conn.park_frame(req_id, frame.clone(), close_after);
        return;
    }
    let mut should_close = close_after;
    conn.finish_head(frame, &mut should_close);
    if !should_close && conn.eof_close && conn.is_empty() {
        should_close = true;
    }
    let res = server.write_to_conn(conn_id, frame, should_close);
    if should_close || res == nifra_io2::WriteResult::Closed {
        st.conns.remove(conn_id);
    }
}
