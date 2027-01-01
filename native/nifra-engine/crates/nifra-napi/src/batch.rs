//! Zero-copy batch slot staging and packing into shared `inMeta`/`inData` buffers.

use std::cell::OnceCell;

use nifra_http::abi::IN_SLOT_U32S;
use nifra_http::h2::H2Request;
use nifra_http::ParsedStreamHead;

use crate::{
    unsubscribe_all_ws_topics, ConnMetaSlot, HeadStorage, PendingCold, PendingReq, UvHttpShared,
    WsConnState, PENDING_CONNECT,
};

#[inline]
pub(crate) fn has_batch_room(st: &UvHttpShared, needed_data: usize) -> bool {
    let slot_base = st.batch_count * IN_SLOT_U32S;
    let max_u32s = st.in_meta.len / 4;
    slot_base + IN_SLOT_U32S <= max_u32s && st.batch_data_pos + needed_data <= st.in_data.len
}

#[inline(always)]
pub(crate) fn conn_has_pending(s: &ConnMetaSlot) -> bool {
    s.pending_head != 0
        || s.has_h1_pending()
        // Once this side has ended, a quiet peer is idle like any other connection.
        || s.h1_tunnel.as_ref().is_some_and(|tunnel| !tunnel.local_ended)
        || !s.h2_tunnels.is_empty()
        || s.h2
            .as_ref()
            .is_some_and(|conn| conn.active_response_streams() > 0)
}

#[inline(always)]
pub(crate) fn remove_h2_ws_stream(
    st: &mut UvHttpShared,
    conn_id: u32,
    stream_id: u32,
    socket_id: u32,
) -> Option<Box<WsConnState>> {
    let (_, mut removed) = st
        .conn_meta
        .get_mut(conn_id)
        .and_then(|s| s.h2_ws.remove(&stream_id))?;
    st.h2_ws_map.remove(&socket_id);
    let topics = std::mem::take(&mut removed.topics);
    unsubscribe_all_ws_topics(st, socket_id, topics);
    Some(removed)
}

#[inline(always)]
pub(crate) fn batch_slot_if_fits(st: &UvHttpShared, needed: usize) -> Option<usize> {
    let slot_base = st.batch_count * IN_SLOT_U32S;
    let max_u32s = st.in_meta.len / 4;
    if slot_base + IN_SLOT_U32S > max_u32s || st.batch_data_pos + needed > st.in_data.len {
        return None;
    }
    Some(slot_base)
}

#[inline(always)]
pub(crate) fn push_batch_bytes(data: &mut [u8], pos: &mut usize, bytes: &[u8]) -> (u32, u32) {
    let off = *pos as u32;
    data[*pos..*pos + bytes.len()].copy_from_slice(bytes);
    *pos += bytes.len();
    (off, bytes.len() as u32)
}

pub(crate) struct StagedBatchFields {
    slot_base: usize,
    path: (u32, u32),
    query: (u32, u32),
    ct: (u32, u32),
    host: (u32, u32),
    body: (u32, u32),
    inline_body: bool,
}

#[inline(always)]
pub(crate) fn stage_batch_fields(
    st: &mut UvHttpShared,
    path_bytes: &[u8],
    query_bytes: &[u8],
    ct_bytes: &[u8],
    host_bytes: &[u8],
    body_slice: Option<&[u8]>,
) -> Option<StagedBatchFields> {
    let inline_body = body_slice.is_some_and(|b| b.len() <= nifra_http::abi::INLINE_BODY_MAX);
    let body_needed = match body_slice {
        Some(b) if inline_body => b.len(),
        _ => 0,
    };
    let needed =
        path_bytes.len() + query_bytes.len() + ct_bytes.len() + host_bytes.len() + body_needed;
    let slot_base = batch_slot_if_fits(st, needed)?;
    // SAFETY: Single-threaded event loop; Rust holds exclusive access to `in_data` while staging a batch.
    let data = unsafe { st.in_data.as_bytes_mut() };
    let path = push_batch_bytes(data, &mut st.batch_data_pos, path_bytes);
    let query = if query_bytes.is_empty() {
        (0, 0)
    } else {
        push_batch_bytes(data, &mut st.batch_data_pos, query_bytes)
    };
    let ct = if ct_bytes.is_empty() {
        (0, 0)
    } else {
        push_batch_bytes(data, &mut st.batch_data_pos, ct_bytes)
    };
    let host = if host_bytes.is_empty() {
        (0, 0)
    } else {
        push_batch_bytes(data, &mut st.batch_data_pos, host_bytes)
    };
    let body = match body_slice {
        Some(b) if inline_body => {
            if b.is_empty() {
                (0, 0)
            } else {
                push_batch_bytes(data, &mut st.batch_data_pos, b)
            }
        }
        Some(b) => (nifra_http::abi::LARGE_BODY_SENTINEL, b.len() as u32),
        None => (0, 0),
    };
    Some(StagedBatchFields {
        slot_base,
        path,
        query,
        ct,
        host,
        body,
        inline_body,
    })
}

#[inline(always)]
pub(crate) fn commit_in_meta_slot(
    st: &mut UvHttpShared,
    staged: &StagedBatchFields,
    req_id: u32,
    flags: u32,
    body_override: Option<(u32, u32)>,
) {
    // SAFETY: Single-threaded event loop; Rust holds exclusive access to `in_meta` while staging a batch.
    let meta = unsafe { st.in_meta.as_u32_mut() };
    let slot_base = staged.slot_base;
    let body = body_override.unwrap_or(staged.body);
    meta[slot_base] = req_id;
    meta[slot_base + 1] = flags;
    meta[slot_base + 2] = staged.path.0;
    meta[slot_base + 3] = staged.path.1;
    meta[slot_base + 4] = staged.query.0;
    meta[slot_base + 5] = staged.query.1;
    meta[slot_base + 6] = body.0;
    meta[slot_base + 7] = body.1;
    meta[slot_base + 8] = staged.ct.0;
    meta[slot_base + 9] = staged.ct.1;
    meta[slot_base + 10] = staged.host.0;
    meta[slot_base + 11] = staged.host.1;
    st.batch_count += 1;
}

#[inline]
pub(crate) fn batch_common_flags(
    body_slice: &[u8],
    inline_body: bool,
    host_valid: bool,
    over_max_body: bool,
    is_json_ct: bool,
    has_ct: bool,
) -> u32 {
    let mut flags = 0u32;
    if !body_slice.is_empty() {
        flags |= nifra_http::abi::FLAG_HAS_BODY;
        // Only an inline body is decoded from the batch, so only that one is worth scanning.
        if inline_body && body_slice.is_ascii() {
            flags |= nifra_http::abi::FLAG_IS_ASCII_BODY;
        }
    }
    if host_valid {
        flags |= nifra_http::abi::FLAG_HOST_VALID;
    }
    if over_max_body {
        flags |= nifra_http::abi::FLAG_OVER_MAX_BODY;
    }
    if !inline_body {
        flags |= nifra_http::abi::FLAG_LARGE_BODY;
    }
    if is_json_ct {
        flags |= nifra_http::abi::FLAG_CT_JSON;
    }
    if has_ct {
        flags |= nifra_http::abi::FLAG_HAS_CT;
    }
    flags
}

pub(crate) fn pack_into_shared(
    st: &mut UvHttpShared,
    req_id: u32,
    req: &nifra_http::ParsedRequest<'_>,
) -> bool {
    let body_slice = req.body.as_ref();
    let inline_host = req.host.filter(|h| h.is_ascii());
    let Some(staged) = stage_batch_fields(
        st,
        req.path.as_bytes(),
        req.query.as_bytes(),
        req.content_type.unwrap_or_default(),
        inline_host.map_or(&[], str::as_bytes),
        Some(body_slice),
    ) else {
        return false;
    };

    let mut flags = ((req.method_idx as u32) & nifra_http::abi::METHOD_MASK)
        | batch_common_flags(
            body_slice,
            staged.inline_body,
            req.host_valid,
            req.over_max_body,
            req.is_json_ct,
            req.content_type.is_some(),
        );
    if req.is_ws_upgrade {
        flags |= nifra_http::abi::FLAG_IS_WS_UPGRADE;
    }
    if req.is_chunked {
        flags |= nifra_http::abi::FLAG_CHUNKED;
    }
    if !req.method_override {
        flags |= nifra_http::abi::FLAG_NO_METHOD_OVERRIDE;
    }
    if inline_host.is_some() {
        flags |= nifra_http::abi::FLAG_HAS_HOST;
    }
    if req.has_query {
        flags |= nifra_http::abi::FLAG_HAS_QUERY;
    }

    commit_in_meta_slot(st, &staged, req_id, flags, None);
    true
}

/// First value of a named HTTP/2 request header, as the header lookup would return it.
pub(crate) fn h2_header<'a>(req: &'a H2Request, target: &str) -> Option<&'a str> {
    req.headers
        .iter()
        .find(|(name, _)| &**name == target)
        .map(|(_, value)| &**value)
}

pub(crate) fn pack_h2_into_shared(st: &mut UvHttpShared, conn_id: u32, req: H2Request) -> bool {
    let content_type = h2_header(&req, "content-type");
    // Only inline ASCII Host values; non-ASCII latin-1 falls back to `getHeader` in JS.
    let inline_host = h2_header(&req, "host").filter(|v| v.is_ascii());
    // Header values were widened from latin-1, and the batch carries the bytes as sent.
    // Pure-ASCII values (essentially all Content-Type headers) need no re-encoding or allocation.
    let mut ct_stack = [0u8; 128];
    let ct_heap: Vec<u8>;
    let ct_bytes: &[u8] = match content_type {
        None => &[],
        Some(v) if v.is_ascii() => v.as_bytes(),
        Some(v) => {
            let mut n = 0usize;
            let mut overflow = false;
            for c in v.chars() {
                if n < ct_stack.len() {
                    ct_stack[n] = c as u8;
                    n += 1;
                } else {
                    overflow = true;
                    break;
                }
            }
            if !overflow {
                &ct_stack[..n]
            } else {
                ct_heap = v.chars().map(|c| c as u8).collect();
                &ct_heap
            }
        }
    };
    let body_slice = req.body.as_slice();
    let Some(staged) = stage_batch_fields(
        st,
        req.path.as_bytes(),
        req.query.as_bytes(),
        ct_bytes,
        inline_host.map_or(&[], str::as_bytes),
        Some(body_slice),
    ) else {
        return false;
    };

    let mut flags = ((req.method_idx as u32) & nifra_http::abi::METHOD_MASK)
        | nifra_http::abi::FLAG_IS_H2
        | batch_common_flags(
            body_slice,
            staged.inline_body,
            req.host_valid,
            req.over_max_body,
            req.is_json_ct,
            content_type.is_some(),
        );
    if inline_host.is_some() {
        flags |= nifra_http::abi::FLAG_HAS_HOST;
    }
    if req.has_query {
        flags |= nifra_http::abi::FLAG_HAS_QUERY;
    }
    if req.is_ws_upgrade {
        flags |= nifra_http::abi::FLAG_IS_WS_UPGRADE;
    }
    if req.streaming_body {
        flags |= nifra_http::abi::FLAG_HAS_BODY | nifra_http::abi::FLAG_STREAM_BODY;
    }
    if !req
        .headers
        .iter()
        .any(|(name, _)| nifra_http::is_method_override_header(name))
    {
        flags |= nifra_http::abi::FLAG_NO_METHOD_OVERRIDE;
    }

    let is_connect = req.is_connect_tunnel || (req.is_ws_upgrade && req.method == "CONNECT");
    let cold = Box::new(PendingCold {
        compression_ticket: 0,
        parsed_head: OnceCell::new(),
        custom_method: (req.method_idx >= 7).then(|| req.method.into_boxed_str()),
        h2_stream_id: Some(req.stream_id),
        h2_headers: Some(req.headers),
        trailers: (!req.trailers.is_empty()).then_some(req.trailers),
        query: (req.is_ws_upgrade && !req.query.is_empty()).then(|| Box::<str>::from(req.query)),
        body: (!staged.inline_body && !req.streaming_body && !req.is_ws_upgrade)
            .then_some(req.body),
        connect_peer_ended: false,
        connect_pending_frames: 0,
    });
    let mut pending = PendingReq::new(conn_id, true, HeadStorage::Empty, Some(cold));
    if is_connect {
        pending.flags |= PENDING_CONNECT;
    }
    let req_id = st.insert_pending(pending);
    commit_in_meta_slot(st, &staged, req_id, flags, None);
    st.batch_req_ids.push(req_id);
    true
}

pub(crate) fn pack_stream_head_into_shared(
    st: &mut UvHttpShared,
    req_id: u32,
    head: &ParsedStreamHead<'_>,
) -> bool {
    let inline_host = head.host.filter(|h| h.is_ascii());
    let Some(staged) = stage_batch_fields(
        st,
        head.path.as_bytes(),
        head.query.as_bytes(),
        head.content_type.unwrap_or_default(),
        inline_host.map_or(&[], str::as_bytes),
        None,
    ) else {
        return false;
    };

    let mut flags = ((head.method_idx as u32) & nifra_http::abi::METHOD_MASK)
        | nifra_http::abi::FLAG_HAS_BODY
        | nifra_http::abi::FLAG_STREAM_BODY;
    if head.is_ws_upgrade {
        flags |= nifra_http::abi::FLAG_IS_WS_UPGRADE;
    }
    if head.host_valid {
        flags |= nifra_http::abi::FLAG_HOST_VALID;
    }
    if head.is_json_ct {
        flags |= nifra_http::abi::FLAG_CT_JSON;
    }
    if head.content_type.is_some() {
        flags |= nifra_http::abi::FLAG_HAS_CT;
    }
    if head.is_chunked {
        flags |= nifra_http::abi::FLAG_CHUNKED;
    }
    if !head.method_override {
        flags |= nifra_http::abi::FLAG_NO_METHOD_OVERRIDE;
    }
    if inline_host.is_some() {
        flags |= nifra_http::abi::FLAG_HAS_HOST;
    }
    if head.has_query {
        flags |= nifra_http::abi::FLAG_HAS_QUERY;
    }

    let body = (
        0,
        head.content_length.unwrap_or(0).min(u32::MAX as u64) as u32,
    );
    commit_in_meta_slot(st, &staged, req_id, flags, Some(body));
    true
}
