//! Content-encoding negotiation, compression header planning, and buffered response writing.

use std::cell::RefCell;
use std::rc::Weak;

use nifra_http::write_buffered_response;
use nifra_io::uv::{UvServer, WriteResult};

use crate::{
    h1_send, negotiate_pending_encoding, with_tuple_header_pairs, CompressionCfg, PendingReq,
    UvHttpShared,
};

#[derive(Clone, Copy)]
pub(crate) struct CompressionPlan {
    pub(crate) encoding: Option<nifra_http::compress::CompressionEncoding>,
    append_vary: bool,
    pub(crate) identity_allowed: bool,
}

pub(crate) fn header_needs_vary_ae(pairs: &[(&str, &str)]) -> bool {
    for &(k, v) in pairs {
        if k.eq_ignore_ascii_case("vary")
            && v.split(',').any(|tok| {
                let t = tok.trim();
                t == "*" || t.eq_ignore_ascii_case("accept-encoding")
            })
        {
            return false;
        }
    }
    true
}

pub(crate) fn compression_plan(
    compression: CompressionCfg,
    batch_heads: &[u8],
    pending: &mut PendingReq,
    status: u16,
    pairs: &[(&str, &str)],
    body_len: usize,
) -> Option<CompressionPlan> {
    if !compression.enabled || status < 200 || matches!(status, 204 | 205 | 304) {
        return None;
    }
    if body_len == 0 {
        return None;
    }
    // Most small replies leave here, before either side's headers are walked. A reply sent unencoded
    // on size or type has no `Vary: Accept-Encoding`, though a client refusing identity is given a
    // coding for the same resource: adding it would build a new header list for every such reply.
    let small = body_len < compression.min_bytes;
    if small
        && pending.h2_headers().is_none()
        && !nifra_http::compress::may_weigh_zero(pending.raw_head.as_bytes(batch_heads))
    {
        return None;
    }
    let mut has_ce = false;
    let mut no_transform = false;
    let mut content_type: Option<&str> = None;
    for &(k, v) in pairs {
        if k.eq_ignore_ascii_case("content-encoding") {
            has_ce = true;
            break;
        }
        if k.eq_ignore_ascii_case("cache-control")
            && v.split(',')
                .any(|dir| dir.trim().eq_ignore_ascii_case("no-transform"))
        {
            no_transform = true;
            break;
        }
        if content_type.is_none() && k.eq_ignore_ascii_case("content-type") {
            content_type = Some(v);
        }
    }
    if has_ce || no_transform {
        return None;
    }
    // Size and media type only say whether a coding is worth it; a client that refuses identity has
    // asked for one regardless.
    let worthwhile = !small && nifra_http::compress::is_compressible_content_type(content_type);
    // A small one was screened above.
    if !small
        && !worthwhile
        && pending.h2_headers().is_none()
        && !nifra_http::compress::may_weigh_zero(pending.raw_head.as_bytes(batch_heads))
    {
        return None;
    }
    let (encoding, identity_allowed) =
        negotiate_pending_encoding(compression, pending, batch_heads);
    if !worthwhile && identity_allowed {
        return None;
    }
    let append_vary = header_needs_vary_ae(pairs);
    (encoding.is_some() || append_vary || !identity_allowed).then_some(CompressionPlan {
        encoding,
        append_vary,
        identity_allowed,
    })
}

pub(crate) fn with_compression_headers<R>(
    pairs: &[(&str, &str)],
    plan: Option<CompressionPlan>,
    f: impl FnOnce(&[(&str, &str)]) -> R,
) -> R {
    let Some(comp) = plan.filter(|c| c.encoding.is_some() || c.append_vary) else {
        return f(pairs);
    };
    let mut extended = Vec::with_capacity(pairs.len() + 2);
    let mut existing_vary: Option<String> = None;
    if comp.append_vary {
        let mut parts: Vec<&str> = Vec::new();
        for &(k, v) in pairs {
            if k.eq_ignore_ascii_case("vary") {
                parts.push(v);
            } else {
                extended.push((k, v));
            }
        }
        if !parts.is_empty() {
            parts.push("accept-encoding");
            existing_vary = Some(parts.join(", "));
        }
    } else {
        extended.extend_from_slice(pairs);
    }
    if let Some(enc) = comp.encoding {
        extended.push(("content-encoding", enc.header_value()));
    }
    if let Some(ref merged) = existing_vary {
        extended.push(("vary", merged.as_str()));
    } else if comp.append_vary {
        extended.push(("vary", "accept-encoding"));
    }
    f(&extended)
}

impl CompressionPlan {
    fn identity(self) -> Option<Self> {
        self.append_vary.then_some(Self {
            encoding: None,
            append_vary: true,
            identity_allowed: true,
        })
    }
}

pub(crate) fn available_response(st: &UvHttpShared, req_id: u32) -> bool {
    st.pending.get(req_id).is_some_and(|pending| {
        pending
            .cold
            .as_ref()
            .is_none_or(|cold| cold.compression_ticket == 0)
    })
}

pub(crate) const COMPRESSION_UNAVAILABLE: &[(&str, &str)] = &[
    ("cache-control", "no-store"),
    ("retry-after", "1"),
    ("vary", "accept-encoding"),
];

pub(crate) const NOT_ACCEPTABLE: &[(&str, &str)] =
    &[("cache-control", "no-store"), ("vary", "accept-encoding")];

// Bound queued work even when the shared Node pool is busy with other native I/O.
pub(crate) const MAX_COMPRESSION_JOBS: usize = 16;
pub(crate) const MAX_COMPRESSION_BYTES: usize = 32 * 1024 * 1024;

pub(crate) struct CompressionJob {
    pub(crate) req_id: u32,
    pub(crate) ticket: u64,
    pub(crate) status: u16,
    pub(crate) headers: Vec<(String, String)>,
    pub(crate) plan: CompressionPlan,
    pub(crate) body: Vec<u8>,
    /// The HTTP/1.1 connection whose reading waits for this reply.
    pub(crate) paused_conn: Option<u32>,
}

/// Write a reply under its negotiated `plan`: `output` encoded, else identity where the client
/// takes it, else a refusal.
#[allow(clippy::too_many_arguments)]
pub(crate) fn write_negotiated(
    server: &UvServer,
    st: &mut UvHttpShared,
    pending: PendingReq,
    req_id: u32,
    status: u16,
    pairs: &[(&str, &str)],
    body: Option<&[u8]>,
    plan: Option<CompressionPlan>,
    output: Option<&[u8]>,
    frame: &mut Vec<u8>,
) -> bool {
    let (status, pairs, body, plan) = match plan {
        None => (status, pairs, body, None),
        Some(plan) if output.is_some() => (status, pairs, output, Some(plan)),
        Some(plan) if plan.identity_allowed => (status, pairs, body, plan.identity()),
        // Nothing the client takes is on offer, as against a coding that could not run just now.
        Some(plan) if plan.encoding.is_none() => (406, NOT_ACCEPTABLE, None, None),
        Some(_) => (503, COMPRESSION_UNAVAILABLE, None, None),
    };
    write_response(
        server, st, pending, req_id, status, pairs, body, plan, frame,
    )
}

pub(crate) fn complete_compression(
    server: &UvServer,
    shared: &Weak<RefCell<UvHttpShared>>,
    job: CompressionJob,
    output: Option<Vec<u8>>,
) {
    let Some(shared) = shared.upgrade() else {
        return;
    };
    let mut st = shared.borrow_mut();
    st.compression_jobs -= 1;
    st.compression_bytes -= job.body.len();
    // Before the write, which may close the connection; reading restarts on a later loop turn.
    if let Some(conn_id) = job.paused_conn {
        server.set_read_paused(conn_id, false);
    }
    // Disconnect/RST_STREAM can recycle the slab id before a worker finishes.
    let current = st.pending.get(job.req_id).is_some_and(|pending| {
        pending
            .cold
            .as_ref()
            .is_some_and(|cold| cold.compression_ticket == job.ticket)
    });
    if !current {
        return;
    }
    let Some(pending) = st.remove_pending(job.req_id) else {
        return;
    };
    let conn_id = pending.conn_id;
    let mut frame = std::mem::take(&mut st.scratch_frame);
    let finished = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        with_tuple_header_pairs(&job.headers, |pairs| {
            write_negotiated(
                server,
                &mut st,
                pending,
                job.req_id,
                job.status,
                pairs,
                Some(&job.body),
                Some(job.plan),
                output.as_deref(),
                &mut frame,
            );
        });
    }));
    st.scratch_frame = frame;
    if finished.is_err() {
        server.close_conn(conn_id);
    }
}

#[allow(clippy::too_many_arguments)] // Hot-path response writer; passing borrowed slices directly avoids an intermediate wrapper struct
pub(crate) fn write_response(
    server: &UvServer,
    st: &mut UvHttpShared,
    pending: PendingReq,
    req_id: u32,
    status: u16,
    pairs: &[(&str, &str)],
    body: Option<&[u8]>,
    plan: Option<CompressionPlan>,
    frame: &mut Vec<u8>,
) -> bool {
    frame.clear();
    if let Some(stream_id) = pending.h2_stream_id() {
        let Some(h2) = st
            .conn_meta
            .get_mut(pending.conn_id)
            .and_then(|s| s.h2.as_deref_mut())
        else {
            return false;
        };
        with_compression_headers(pairs, plan, |out| {
            h2.write_response(stream_id, status, out, body, frame);
        });
        return server.write_to_conn(pending.conn_id, frame, false) != WriteResult::Closed;
    }
    with_compression_headers(pairs, plan, |out| {
        write_buffered_response(frame, status, out, body);
    });
    h1_send(
        server,
        st,
        pending.conn_id,
        req_id,
        frame,
        true,
        pending.keep_alive(),
    ) != WriteResult::Closed
}
