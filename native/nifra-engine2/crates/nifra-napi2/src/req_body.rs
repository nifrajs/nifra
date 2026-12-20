//! Incremental HTTP/1.1 streaming request body bridge (`FLAG_STREAM_BODY`).
//! Allocated strictly on demand (`ConnH1State::body_stream: Option<Box<ReqBodyStream>>`).

use std::cell::RefCell;
use std::rc::Rc;

use nifra_http2::h1::{StreamBodyKind, StreamChunkDecoder, StreamChunkStep};

use crate::batch::SharedState;
use crate::callbacks::call_js_req_body;

pub(crate) enum ReqBodyMode {
    Fixed { remaining: u64 },
    Chunked(StreamChunkDecoder),
}

pub(crate) struct ReqBodyStream {
    pub req_id: u32,
    pub mode: ReqBodyMode,
    pub close_after_body: bool,
}

impl ReqBodyStream {
    pub fn new(req_id: u32, kind: StreamBodyKind, close_after_body: bool) -> Self {
        let mode = match kind {
            StreamBodyKind::Fixed(remaining) => ReqBodyMode::Fixed { remaining },
            StreamBodyKind::Chunked => ReqBodyMode::Chunked(StreamChunkDecoder::default()),
        };
        Self {
            req_id,
            mode,
            close_after_body,
        }
    }
}

pub(crate) enum BodyFeedOutcome {
    NeedMore { consumed: usize },
    Done { consumed: usize, close_input: bool },
    Malformed,
}

/// Feed `input` bytes into an active `ReqBodyStream`, invoking `onReqBody(reqId, chunk, isLast)`
/// with `shared` unborrowed.
#[cold]
pub(crate) fn feed_req_body(
    shared: &Rc<RefCell<SharedState>>,
    conn_id: u32,
    input: &[u8],
) -> BodyFeedOutcome {
    let (env, cb_ref, req_id, chunk, is_last, consumed, close_input, malformed) = {
        let mut st = shared.borrow_mut();
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return BodyFeedOutcome::Done {
                consumed: input.len(),
                close_input: true,
            };
        };
        let Some(bs) = conn.body_stream.as_mut() else {
            // The stream is gone: either its body completed (what follows is the next request) or a
            // response was written without reading it, which refuses the rest of the input. The
            // unread body must not be parsed as requests.
            return BodyFeedOutcome::Done {
                consumed: 0,
                close_input: conn.refuse_input,
            };
        };
        let req_id = bs.req_id;
        let close_after = bs.close_after_body;
        let mut out = Vec::new();
        let (consumed, is_last, malformed) = match &mut bs.mode {
            ReqBodyMode::Fixed { remaining } => {
                let take = (*remaining).min(input.len() as u64) as usize;
                out.extend_from_slice(&input[..take]);
                *remaining -= take as u64;
                (take, *remaining == 0, false)
            }
            ReqBodyMode::Chunked(dec) => {
                let (c, step) = dec.feed(input, &mut out);
                match step {
                    StreamChunkStep::NeedMore => (c, false, false),
                    StreamChunkStep::Done => (c, true, false),
                    StreamChunkStep::Malformed => (c, false, true),
                }
            }
        };
        if is_last {
            conn.body_stream = None;
            if close_after {
                conn.refuse_input = true;
            }
        }
        (
            st.raw_env,
            st.on_req_body_ref,
            req_id,
            out,
            is_last,
            consumed,
            close_after,
            malformed,
        )
    };

    if malformed {
        return BodyFeedOutcome::Malformed;
    }
    if (!chunk.is_empty() || is_last) && !cb_ref.is_null() {
        // SAFETY: Event-loop thread with `shared` unborrowed.
        unsafe { call_js_req_body(env, cb_ref, req_id, &chunk, is_last) };
    }
    // The callback may have aborted the stream: its transport is closed and nothing after this
    // body may be parsed from the same read.
    if is_last && shared.borrow().conns.get(conn_id).is_none() {
        return BodyFeedOutcome::Done {
            consumed,
            close_input: true,
        };
    }
    if is_last {
        BodyFeedOutcome::Done {
            consumed,
            close_input,
        }
    } else {
        BodyFeedOutcome::NeedMore { consumed }
    }
}

pub(crate) enum StartHeadOutcome {
    Started(BodyFeedOutcome),
    Overloaded,
    Failed,
    /// The connection went away while the batch was flushed.
    Closed,
}

/// Start streaming a parsed HTTP/1.1 request head, flush the batch so JS registers the stream,
/// and immediately feed any trailing body bytes already present in `trailing`.
#[cold]
#[allow(clippy::too_many_arguments)]
pub(crate) fn start_head_stream(
    shared: &Rc<RefCell<SharedState>>,
    conn_id: u32,
    req: &nifra_http2::h1::ParsedRequest<'_>,
    req_head: &[u8],
    kind: StreamBodyKind,
    expect_continue: bool,
    trailing: &[u8],
    write_buf: &mut Vec<u8>,
) -> StartHeadOutcome {
    let mut st = shared.borrow_mut();
    let (inline_host, needed) = crate::dispatch::batch_head_bytes(req);
    crate::dispatch::stage_output(&mut st, conn_id, write_buf);
    if !st.has_batch_room(needed) {
        let existed = st.conns.get(conn_id).is_some();
        drop(st);
        crate::batch::invoke_on_batch_unlocked(shared);
        st = shared.borrow_mut();
        if st.on_batch_ref.is_null() {
            return StartHeadOutcome::Failed;
        }
        if existed && st.conns.get(conn_id).is_none() {
            return StartHeadOutcome::Closed;
        }
    }
    let custom_method = (req.method_idx >= 7).then(|| Box::<str>::from(req.method));
    let cold = custom_method.map(|m| {
        Box::new(crate::slab::PendingCold {
            custom_method: Some(m),
            ..Default::default()
        })
    });
    let keep_alive = req.keep_alive;
    let Some(req_id) = st.insert_pending(crate::slab::PendingReq {
        conn_id,
        keep_alive,
        raw_head: crate::slab::HeadStorage::Owned(req_head.into()),
        cold,
    }) else {
        return StartHeadOutcome::Overloaded;
    };
    if !crate::batch::pack_h1_into_batch(
        &mut st,
        req_id,
        req,
        inline_host,
        nifra_http2::abi::FLAG_STREAM_BODY,
    ) {
        st.remove_pending(req_id);
        return StartHeadOutcome::Failed;
    }
    // A body already arriving makes the interim response pointless; otherwise it joins the FIFO
    // ahead of the request, so any final response is written after it.
    if expect_continue && trailing.is_empty() {
        crate::dispatch::emit_expect_continue(&mut st, conn_id, write_buf);
        crate::dispatch::stage_output(&mut st, conn_id, write_buf);
    }
    st.batch_req_ids.push(req_id);
    let conn = st.conns.ensure(conn_id);
    conn.h1_started = true;
    conn.push_req(req_id);
    conn.body_stream = Some(Box::new(ReqBodyStream::new(req_id, kind, !keep_alive)));
    drop(st);
    crate::batch::invoke_on_batch_unlocked(shared);
    if trailing.is_empty() {
        StartHeadOutcome::Started(BodyFeedOutcome::NeedMore { consumed: 0 })
    } else {
        StartHeadOutcome::Started(feed_req_body(shared, conn_id, trailing))
    }
}
