//! HTTP/1.1 streaming response (`writeHead`/`write`/`end`/`abortStream`), `1xx` informational
//! frames, and response compression helpers for `nifra-napi2`.

use nifra_http2::compress::{negotiate_encoding, CompressionConfig, ContentEncoding};
use nifra_http2::date;
use nifra_http2::h1::{
    find_header_value, write_chunk, write_final_chunk, write_informational_frame,
};
use nifra_io2::{UvServer, WriteResult};

use crate::batch::SharedState;
use crate::slab::{PendingCold, StreamState};

/// Write a streaming HTTP/1.1 head.
/// Returns `0` (closed/failed), `1` (accepted), or `2` (live request waiting for FIFO head).
pub(crate) fn stream_write_head(
    server: &UvServer,
    st: &mut SharedState,
    req_id: u32,
    status: u16,
    flat_headers: &[String],
    content_length: Option<u64>,
) -> u32 {
    let Some(pending) = st.pending.get(req_id) else {
        return 0;
    };
    let conn_id = pending.conn_id;
    let keep_alive = pending.keep_alive;
    let h2_stream = pending.h2_stream_id();
    let http10 = h2_stream.is_none() && is_http10_head(pending.raw_head.as_bytes(&st.batch_heads));
    let close_delimited =
        http10 && content_length.is_none() && !matches!(status, 100..=199 | 204 | 205 | 304);
    let chunked =
        !http10 && content_length.is_none() && !matches!(status, 100..=199 | 204 | 205 | 304);
    if pending
        .cold
        .as_ref()
        .and_then(|c| c.stream)
        .is_some_and(|s| s.head_written)
    {
        return 0;
    }
    if let Some(stream_id) = h2_stream {
        if let Some(p) = st.pending.get_mut(req_id) {
            p.cold
                .get_or_insert_with(Box::<PendingCold>::default)
                .stream = Some(StreamState {
                chunked: false,
                head_written: true,
                close_delimited: false,
            });
        }
        return u32::from(crate::h2::h2_write_head(
            server,
            st,
            conn_id,
            stream_id,
            status,
            flat_headers,
            content_length,
        ));
    }
    if !st.conns.get_mut(conn_id).is_some_and(|c| c.is_head(req_id)) {
        if let Some(p) = st.pending.get_mut(req_id) {
            p.cold
                .get_or_insert_with(Box::<PendingCold>::default)
                .waiting_head = true;
        }
        return 2;
    }
    if let Some(c) = st.pending.get_mut(req_id).and_then(|p| p.cold.as_mut()) {
        c.waiting_head = false;
    }
    let Some(res) =
        write_h1_head_frame(server, st, conn_id, req_id, flat_headers, |frame, pairs| {
            let (_, date_text) = date::now_cached();
            nifra_http2::h1::write_stream_head_versioned(
                frame,
                status,
                pairs,
                content_length,
                &date_text,
                !keep_alive,
                http10,
            );
            true
        })
    else {
        return 0;
    };
    if res == WriteResult::Closed {
        st.remove_pending(req_id);
        st.deferred_aborts.push(req_id);
        crate::dispatch_events::abort_conn_siblings(st, conn_id);
        return 0;
    }
    if let Some(p) = st.pending.get_mut(req_id) {
        p.cold
            .get_or_insert_with(Box::<PendingCold>::default)
            .stream = Some(StreamState {
            chunked,
            head_written: true,
            close_delimited,
        });
    }
    1
}

/// The request line of a stored head, past any empty lines a client sent before it (RFC 9112 2.2).
pub(crate) fn request_line(raw_head: &[u8]) -> &[u8] {
    let mut rest = raw_head;
    while let Some(after) = rest.strip_prefix(b"\r\n") {
        rest = after;
    }
    let end = rest
        .windows(2)
        .position(|w| w == b"\r\n")
        .unwrap_or(rest.len());
    &rest[..end]
}

fn is_http10_head(raw_head: &[u8]) -> bool {
    request_line(raw_head).ends_with(b" HTTP/1.0")
}

#[cfg(test)]
mod request_line_tests {
    use super::*;

    #[test]
    fn leading_empty_lines_do_not_hide_the_request_line() {
        assert!(is_http10_head(b"\r\n\r\nGET / HTTP/1.0\r\nHost: x\r\n\r\n"));
        assert!(!is_http10_head(b"\r\nGET / HTTP/1.1\r\nHost: x\r\n\r\n"));
        assert_eq!(request_line(b"GET / HTTP/1.1\r\n"), b"GET / HTTP/1.1");
    }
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
        st.restore_scratch_frame(frame);
        r
    } else {
        server.write_to_conn(conn_id, chunk, false)
    };
    if res == WriteResult::Closed {
        st.remove_pending(req_id);
        st.deferred_aborts.push(req_id);
        crate::dispatch_events::abort_conn_siblings(st, conn_id);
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
    let Some(stream) = st
        .pending
        .get(req_id)
        .and_then(|p| p.cold.as_ref())
        .and_then(|c| c.stream)
    else {
        return false;
    };
    let Some(mut pending) = st.remove_pending(req_id) else {
        return false;
    };
    let conn_id = pending.conn_id;
    if let Some(stream_id) = pending.h2_stream_id() {
        let trailers = pending.take_res_trailers();
        let ok = crate::h2::h2_write_data(
            server,
            st,
            conn_id,
            stream_id,
            final_chunk.unwrap_or(&[]),
            true,
            &trailers,
        );
        return ok;
    }
    let mut should_close = !pending.keep_alive || stream.close_delimited;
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

    crate::flush::complete_h1_head(st, conn_id, req_id, &mut frame, &mut should_close);
    let res = server.write_to_conn(conn_id, &frame, should_close);
    st.restore_scratch_frame(frame);
    if res == WriteResult::Closed {
        st.deferred_aborts.push(req_id);
        crate::dispatch_events::abort_conn_siblings(st, conn_id);
        return false;
    }
    if res == WriteResult::ClosedAfterWrite || should_close {
        crate::dispatch_events::abort_conn_siblings(st, conn_id);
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
    crate::dispatch_events::abort_conn_siblings(st, conn_id);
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
    let Some(res) =
        write_h1_head_frame(server, st, conn_id, req_id, flat_headers, |frame, pairs| {
            write_informational_frame(frame, status, pairs)
        })
    else {
        return false;
    };
    if res == WriteResult::Closed {
        crate::dispatch_events::abort_conn_siblings(st, conn_id);
        return false;
    }
    true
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
    let chunks = flat_headers.as_chunks::<2>().0;
    let mut frame = std::mem::take(&mut st.scratch_frame);
    frame.clear();
    if let Some(conn) = st.conns.get_mut(conn_id) {
        frame.extend_from_slice(&conn.preface);
        conn.preface.clear();
    }
    let ok = if chunks.len() <= 16 {
        let mut stack_pairs = [("", ""); 16];
        for (slot, [k, v]) in stack_pairs.iter_mut().zip(chunks.iter()) {
            *slot = (k.as_str(), v.as_str());
        }
        encode(&mut frame, &stack_pairs[..chunks.len()])
    } else {
        let pairs: Vec<(&str, &str)> = chunks
            .iter()
            .map(|[k, v]| (k.as_str(), v.as_str()))
            .collect();
        encode(&mut frame, &pairs)
    };
    let res = ok.then(|| server.write_to_conn(conn_id, &frame, false));
    st.restore_scratch_frame(frame);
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
    if block_has_header(existing_headers_block, b"content-encoding") {
        return None;
    }
    let ae = find_header_value(raw_head, "accept-encoding")?;
    let enc = negotiate_encoding(ae, cfg);
    (enc != ContentEncoding::Identity).then_some(enc)
}

fn block_has_header(block: &[u8], name: &[u8]) -> bool {
    let mut rest = block;
    while !rest.is_empty() {
        let line_end = rest
            .windows(2)
            .position(|w| w == b"\r\n")
            .unwrap_or(rest.len());
        let line = &rest[..line_end];
        if let Some(colon) = line.iter().position(|&b| b == b':') {
            if line[..colon].eq_ignore_ascii_case(name) {
                return true;
            }
        }
        rest = if line_end + 2 <= rest.len() {
            &rest[line_end + 2..]
        } else {
            &[]
        };
    }
    false
}

#[cfg(test)]
mod tests {
    use super::block_has_header;

    #[test]
    fn block_has_header_matches_name_only_case_insensitively() {
        assert!(block_has_header(
            b"Content-Type: text/plain\r\nContent-Encoding: gzip\r\n",
            b"content-encoding"
        ));
        assert!(!block_has_header(
            b"X-Note: content-encoding\r\nVary: Accept-Encoding\r\n",
            b"content-encoding"
        ));
    }
}
