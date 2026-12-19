//! Shared server state, HTTP/1.1 batch packing, and `onBatch` dispatch + `BatchSlice` promotion.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;

use napi::sys;
use nifra_http2::abi;
use nifra_http2::h1::{ParseLimits, ParsedRequest, PreparedTemplates};

use crate::callbacks::call_js_u32;
use crate::slab::{ConnMetaTable, HeadStorage, PendingReq, PendingSlab, SharedSlab};

pub(crate) struct SharedState {
    pub raw_env: sys::napi_env,
    pub on_batch_ref: sys::napi_ref,
    pub on_writable_ref: sys::napi_ref,
    pub on_aborted_ref: sys::napi_ref,
    pub on_ws_message_ref: sys::napi_ref,
    pub on_ws_close_ref: sys::napi_ref,
    pub on_tunnel_data_ref: sys::napi_ref,
    pub on_tunnel_close_ref: sys::napi_ref,
    pub ws_max_message_size: usize,
    pub http2_enabled: bool,
    pub limits: ParseLimits,
    pub compression: nifra_http2::compress::CompressionConfig,
    pub templates: PreparedTemplates,
    pub bad_req_tpl: u32,
    pub uri_too_large_tpl: u32,
    pub headers_too_large_tpl: u32,
    pub h2_unsupported_tpl: u32,
    pub overloaded_tpl: u32,
    pub in_meta: Arc<SharedSlab>,
    pub in_data: Arc<SharedSlab>,
    pub out_meta: Arc<SharedSlab>,
    pub out_data: Arc<SharedSlab>,
    pub batch_count: usize,
    pub batch_data_pos: usize,
    pub batch_heads: Vec<u8>,
    pub batch_req_ids: Vec<u32>,
    /// Number of currently pending requests whose `raw_head` is still a `HeadStorage::BatchSlice`.
    pub batch_slice_pending: usize,
    pub pending: PendingSlab,
    pub conns: ConnMetaTable,
    pub scratch_frame: Vec<u8>,
    /// Requests aborted by the engine during a JS-initiated write; JS is told once the borrow ends.
    pub deferred_aborts: Vec<u32>,
    /// Requests whose HTTP/2 writer may resume; woken at the end of the loop turn, after this
    /// read's own reply bytes are on the wire, so resumed data cannot overtake queued frames.
    pub pending_writable: Vec<u32>,
}

impl SharedState {
    #[inline]
    pub fn insert_pending(&mut self, req: PendingReq) -> Option<u32> {
        let batch_slice = matches!(req.raw_head, HeadStorage::BatchSlice { .. });
        let id = self.pending.insert(req)?;
        if batch_slice {
            self.batch_slice_pending += 1;
        }
        Some(id)
    }

    #[inline]
    pub fn remove_pending(&mut self, req_id: u32) -> Option<PendingReq> {
        let req = self.pending.remove(req_id)?;
        if matches!(req.raw_head, HeadStorage::BatchSlice { .. }) {
            self.batch_slice_pending = self.batch_slice_pending.saturating_sub(1);
        }
        Some(req)
    }

    #[inline]
    pub fn has_batch_room(&self, needed_bytes: usize) -> bool {
        let max_slots = self.in_meta.len() / (abi::IN_SLOT_U32S * 4);
        self.batch_count < max_slots && self.batch_data_pos + needed_bytes <= self.in_data.len()
    }
}

/// Pack one parsed HTTP/1.1 request into `in_meta` + `in_data`.
pub(crate) fn pack_h1_into_batch(
    st: &mut SharedState,
    req_id: u32,
    req: &ParsedRequest<'_>,
    inline_host: Option<&str>,
) -> bool {
    let path_b = req.path.as_bytes();
    let query_b = req.query.as_bytes();
    let ct_b = req.content_type.unwrap_or_default();
    let host_b = inline_host.map_or(&[][..], str::as_bytes);
    let body_b = req.body.as_ref();
    let inline_body = body_b.len() <= abi::INLINE_BODY_MAX;
    let needed = path_b.len()
        + query_b.len()
        + ct_b.len()
        + host_b.len()
        + if inline_body { body_b.len() } else { 0 };
    if !st.has_batch_room(needed) {
        return false;
    }

    // SAFETY: Single-threaded event loop; JS is not running while Rust packs `in_data`/`in_meta`.
    // `has_batch_room(needed)` verified `pos + needed <= data.len()` and `slot < max_slots`.
    let mut pos = st.batch_data_pos;
    let data_ptr = unsafe { st.in_data.as_bytes_mut().as_mut_ptr() };

    let path_off = pos as u32;
    let path_len = path_b.len();
    if path_len != 0 {
        unsafe { std::ptr::copy_nonoverlapping(path_b.as_ptr(), data_ptr.add(pos), path_len) };
        pos += path_len;
    }

    let query_off = pos as u32;
    let query_len = query_b.len();
    if query_len != 0 {
        unsafe { std::ptr::copy_nonoverlapping(query_b.as_ptr(), data_ptr.add(pos), query_len) };
        pos += query_len;
    }

    let ct_off = pos as u32;
    let ct_len = ct_b.len();
    if ct_len != 0 {
        unsafe { std::ptr::copy_nonoverlapping(ct_b.as_ptr(), data_ptr.add(pos), ct_len) };
        pos += ct_len;
    }

    let host_off = pos as u32;
    let host_len = host_b.len();
    if host_len != 0 {
        unsafe { std::ptr::copy_nonoverlapping(host_b.as_ptr(), data_ptr.add(pos), host_len) };
        pos += host_len;
    }

    let (body_off, body_len) = if inline_body {
        let off = pos as u32;
        let len = body_b.len();
        if len != 0 {
            unsafe { std::ptr::copy_nonoverlapping(body_b.as_ptr(), data_ptr.add(pos), len) };
            pos += len;
        }
        (off, len as u32)
    } else {
        (abi::LARGE_BODY_SENTINEL, body_b.len() as u32)
    };
    st.batch_data_pos = pos;

    let mut flags = u32::from(req.method_idx) & abi::METHOD_MASK;
    if !body_b.is_empty() {
        flags |= abi::FLAG_HAS_BODY;
        if body_b.is_ascii() {
            flags |= abi::FLAG_IS_ASCII_BODY;
        }
    }
    if req.is_ws_upgrade {
        flags |= abi::FLAG_IS_WS_UPGRADE;
    }
    if req.host_valid {
        flags |= abi::FLAG_HOST_VALID;
    }
    if req.over_max_body {
        flags |= abi::FLAG_OVER_MAX_BODY;
    }
    if !inline_body {
        flags |= abi::FLAG_LARGE_BODY;
    }
    if req.is_json_ct {
        flags |= abi::FLAG_CT_JSON;
    }
    if req.is_chunked {
        flags |= abi::FLAG_CHUNKED;
    }
    if req.content_type.is_some() {
        flags |= abi::FLAG_HAS_CT;
    }
    if inline_host.is_some() {
        flags |= abi::FLAG_HAS_HOST;
    }

    // SAFETY: Single-threaded event loop; slot index is bounds-checked by `has_batch_room`.
    let b = st.batch_count * abi::IN_SLOT_U32S;
    unsafe {
        let m = st.in_meta.as_u32_mut().as_mut_ptr().add(b);
        m.write(req_id);
        m.add(1).write(flags);
        m.add(2).write(path_off);
        m.add(3).write(path_len as u32);
        m.add(4).write(query_off);
        m.add(5).write(query_len as u32);
        m.add(6).write(body_off);
        m.add(7).write(body_len);
        m.add(8).write(ct_off);
        m.add(9).write(ct_len as u32);
        m.add(10).write(host_off);
        m.add(11).write(host_len as u32);
    }
    st.batch_count += 1;
    true
}

/// Dispatch the current inbound batch to JS and promote any surviving async `BatchSlice` heads.
pub(crate) fn invoke_on_batch_unlocked(shared: &Rc<RefCell<SharedState>>) {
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

    // SAFETY: Called on Node's event-loop thread with `shared` unborrowed.
    unsafe { call_js_u32(raw_env, on_batch_ref, count as u32) };

    let mut st = shared.borrow_mut();
    let SharedState {
        ref mut pending,
        ref mut batch_heads,
        ref mut batch_req_ids,
        ref mut batch_slice_pending,
        ..
    } = *st;
    if *batch_slice_pending > 0 {
        for &req_id in batch_req_ids.iter() {
            if let Some(req) = pending.get_mut(req_id) {
                if let HeadStorage::BatchSlice { off, len } = req.raw_head {
                    let start = off as usize;
                    let end = start + len as usize;
                    let owned: Box<[u8]> = batch_heads.get(start..end).unwrap_or(&[]).into();
                    req.raw_head = HeadStorage::Owned(owned);
                }
            }
        }
        *batch_slice_pending = 0;
    }
    batch_req_ids.clear();
    batch_heads.clear();
    if batch_heads.capacity() > 256 * 1024 {
        batch_heads.shrink_to(64 * 1024);
    }
}
