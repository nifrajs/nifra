//! HTTP/1.1 streaming response (`writeHead`/`write`/`end`/`abortStream`), `1xx` informational
//! frames, and response compression helpers for `nifra-napi2`.

use nifra_http2::compress::{negotiate_encoding, CompressionConfig, ContentEncoding};
use nifra_http2::date;
use nifra_http2::h1::{
    find_header_value, write_chunk, write_final_chunk, write_informational_frame, write_stream_head,
};
use nifra_io2::{UvServer, WriteResult};

use crate::batch::SharedState;
use crate::slab::{PendingCold, StreamState};

/// Write a streaming HTTP/1.1 head. Returns `false` if the request is gone or connection closed.
pub(crate) fn stream_write_head(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    status: u16,
    flat_headers: &[String],
    content_length: Option<u64>,
) -> bool {
    let Some(pending) = st.pending.get_mut(req_id) else {
        return false;
    };
    let conn_id = pending.conn_id;
    let keep_alive = pending.keep_alive;
    let h2_stream = pending.h2_stream_id();
    let chunked = content_length.is_none() && !matches!(status, 100..=199 | 204 | 205 | 304);
    let cold = pending.cold.get_or_insert_with(Box::<PendingCold>::default);
    if cold.stream.as_ref().is_some_and(|s| s.head_written) {
        return false;
    }
    cold.stream = Some(StreamState {
        chunked,
        head_written: true,
    });
    if let Some(stream_id) = h2_stream {
        return crate::h2::h2_write_head(
            server,
            st,
            conn_id,
            stream_id,
            status,
            flat_headers,
            content_length,
        );
    }
    let Some(res) =
        write_h1_head_frame(server, st, conn_id, req_id, flat_headers, |frame, pairs| {
            let (_, date_text) = date::now_cached();
            write_stream_head(
                frame,
                status,
                pairs,
                content_length,
                &date_text,
                !keep_alive,
            );
            true
        })
    else {
        return false;
    };
    if res == WriteResult::Closed {
        st.remove_pending(req_id);
        st.conns.remove(conn_id);
        return false;
    }
    true
}

/// Write a streaming chunk. Returns `true` when socket is ready for more, `false` on backpressure.
pub(crate) fn stream_write_chunk(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    chunk: &[u8],
) -> bool {
    let Some(pending) = st.pending.get(req_id) else {
        return false;
    };
    let Some(stream) = pending.cold.as_ref().and_then(|c| c.stream) else {
        return false;
    };
    if !stream.head_written {
        return false;
    }
    let conn_id = pending.conn_id;
    if let Some(stream_id) = pending.h2_stream_id() {
        return chunk.is_empty()
            || crate::h2::h2_write_data(server, st, conn_id, stream_id, chunk, false, &[]);
    }
    if !st.conns.get_mut(conn_id).is_some_and(|c| c.is_head(req_id)) {
        return false;
    }
    if chunk.is_empty() {
        return true;
    }
    let res = if stream.chunked {
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        write_chunk(&mut frame, chunk);
        let r = server.write_to_conn(conn_id, &frame, false);
        st.scratch_frame = frame;
        r
    } else {
        server.write_to_conn(conn_id, chunk, false)
    };
    if res == WriteResult::Closed {
        st.remove_pending(req_id);
        st.conns.remove(conn_id);
        return false;
    }
    res == WriteResult::Written
}

/// Finish a streaming HTTP/1.1 response, optionally writing one final chunk.
pub(crate) fn stream_end(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    final_chunk: Option<&[u8]>,
) -> bool {
    let Some(mut pending) = st.remove_pending(req_id) else {
        return false;
    };
    let Some(stream) = pending.cold.as_ref().and_then(|c| c.stream) else {
        return false;
    };
    let conn_id = pending.conn_id;
    if let Some(stream_id) = pending.h2_stream_id() {
        let trailers = pending.take_res_trailers();
        crate::h2::h2_write_data(
            server,
            st,
            conn_id,
            stream_id,
            final_chunk.unwrap_or(&[]),
            true,
            &trailers,
        );
        return true;
    }
    let mut should_close = !pending.keep_alive;
    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    if let Some(bytes) = final_chunk {
        if !bytes.is_empty() {
            if stream.chunked {
                write_chunk(&mut frame, bytes);
            } else {
                frame.extend_from_slice(bytes);
            }
        }
    }
    if stream.chunked {
        write_final_chunk(&mut frame);
    }

    if let Some(conn) = st.conns.get_mut(conn_id) {
        if conn.is_head(req_id) {
            conn.finish_head(&mut frame, &mut should_close);
        }
        if !should_close && conn.eof_close && conn.is_empty() {
            should_close = true;
        }
    }
    let res = server.write_to_conn(conn_id, &frame, should_close);
    st.scratch_frame = frame;
    if should_close || res == WriteResult::Closed {
        st.conns.remove(conn_id);
    }
    true
}

/// Abort an in-flight stream by immediately closing the underlying TCP connection.
pub(crate) fn stream_abort(server: &UvServer, st: &mut SharedState, req_id: u32) -> bool {
    let Some(pending) = st.remove_pending(req_id) else {
        return false;
    };
    let conn_id = pending.conn_id;
    if let Some(stream_id) = pending.h2_stream_id() {
        return crate::h2::h2_abort_stream(server, st, conn_id, stream_id);
    }
    server.close_conn(conn_id);
    if let Some(mut conn) = st.conns.remove(conn_id) {
        let mut ids = Vec::new();
        conn.drain_req_ids(&mut ids);
        for id in ids {
            st.remove_pending(id);
        }
    }
    true
}

/// Send an HTTP `1xx` informational frame (e.g. `103 Early Hints`) before the final head.
pub(crate) fn send_informational(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    status: u16,
    flat_headers: &[String],
) -> bool {
    let Some(pending) = st.pending.get(req_id) else {
        return false;
    };
    if pending
        .cold
        .as_ref()
        .and_then(|c| c.stream)
        .is_some_and(|s| s.head_written)
    {
        return false;
    }
    let conn_id = pending.conn_id;
    if let Some(stream_id) = pending.h2_stream_id() {
        return crate::h2::h2_write_head(
            server,
            st,
            conn_id,
            stream_id,
            status,
            flat_headers,
            None,
        );
    }
    // Only send 1xx when this request is at the head of the HTTP/1.1 pipeline.
    write_h1_head_frame(server, st, conn_id, req_id, flat_headers, |frame, pairs| {
        write_informational_frame(frame, status, pairs)
    })
    .is_some_and(|res| res != WriteResult::Closed)
}

fn write_h1_head_frame(
    server: &UvServer,
    st: &mut SharedState,
    conn_id: u32,
    req_id: u32,
    flat_headers: &[String],
    encode: impl FnOnce(&mut Vec<u8>, &[(&str, &str)]) -> bool,
) -> Option<WriteResult> {
    if !st.conns.get_mut(conn_id).is_some_and(|c| c.is_head(req_id)) {
        return None;
    }
    let pairs: Vec<(&str, &str)> = flat_headers
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[k, v]| (k.as_str(), v.as_str()))
        .collect();
    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    let res = encode(&mut frame, &pairs).then(|| server.write_to_conn(conn_id, &frame, false));
    st.scratch_frame = frame;
    res
}

/// Negotiate response `ContentEncoding` when compression is enabled and not already set.
pub(crate) fn negotiate_response_encoding(
    raw_head: &[u8],
    existing_headers_block: &[u8],
    body_len: usize,
    cfg: &CompressionConfig,
) -> Option<ContentEncoding> {
    if !cfg.enabled || body_len < cfg.min_bytes {
        return None;
    }
    if existing_headers_block
        .windows(16)
        .any(|w| w.eq_ignore_ascii_case(b"content-encoding"))
    {
        return None;
    }
    let ae = find_header_value(raw_head, "accept-encoding")?;
    let enc = negotiate_encoding(ae, cfg);
    (enc != ContentEncoding::Identity).then_some(enc)
}
