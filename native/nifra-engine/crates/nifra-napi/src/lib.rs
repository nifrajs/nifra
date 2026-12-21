// Legacy N-API C-FFI bridge crate; workspace enforces `unsafe_op_in_unsafe_fn` on all non-FFI
// and new UI crates.
#![allow(unsafe_op_in_unsafe_fn)]
//! Thin NAPI-RS bridge exposing Nifra's zero-hop `libuv` HTTP/1.1 server, zero-copy batched
//! shared-memory ABI, lazy header/body accessors, and streaming responses.

mod compression_work;
mod offline;
mod options;
mod slab;
mod batch;
mod compress;
mod ws_send;
mod callbacks;
mod env_refs;
mod h1_send;
mod pending;
use batch::{conn_has_pending, h2_header, has_batch_room, pack_h2_into_shared, pack_into_shared, pack_stream_head_into_shared, remove_h2_ws_stream};
use compress::{available_response, complete_compression, compression_plan, write_negotiated, write_response, CompressionJob, CompressionPlan, MAX_COMPRESSION_BYTES, MAX_COMPRESSION_JOBS};
use ws_send::{publish_ws_topic, send_ws_frame, SendWsOutcome};

pub use offline::{serve_echo_blocking, BatchBuffers, NifraEngine};
pub use options::{
    bind_shared_listener, dup_listener_fd, probe, BoundSharedListener, CompressionOptions,
    ConnectAcceptResult, EngineCapabilities, ProbeResult, TlsOptions, TlsSniEntry,
    UvServerOptions, WsDeflateOptions,
};

use options::{to_sni_input, to_tls_input};
use slab::{
    call_js_connect_data, call_js_req_body, call_js_u32, call_js_ws_close, call_js_ws_message,
    external_buffer, external_u32_array, SharedSlab, DEFAULT_IN_DATA_BYTES, DEFAULT_IN_SLOTS,
    DEFAULT_OUT_DATA_BYTES, DEFAULT_OUT_SLOTS,
};

use std::cell::{Cell, OnceCell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::rc::Rc;
use std::sync::Arc;

use napi::bindgen_prelude::*;
use napi::{sys, NapiRaw};
use napi_derive::napi;

use nifra_http::abi::{IN_SLOT_U32S, OUT_SLOT_U32S};
use nifra_http::h2::{
    H2Config, H2Conn, H2Event, HeaderStr, CLIENT_PREFACE, ERR_INTERNAL_ERROR,
};
use nifra_http::{
    awaits_continue, collect_headers_in_head, latin1_text, parse_http1_resume, validated_headers,
    write_block_response, write_buffered_response, write_chunk, write_chunk_terminator,
    write_close_delimited_head, write_stream_head, ChunkResume, FastRoutes, H1BodyDecoder,
    ParseLimits, ParseStatus, PreparedTemplates,
};
use nifra_io::conn_slot;
use nifra_io::{bind_tcp_listener, ConnAction, SocketConfig};
#[cfg(unix)]
use nifra_io::{bind_unix_listener, BoundUnixSocket};

use nifra_io::uv::{UvCallbacks, UvServer, WriteResult};
use nifra_tls::TlsStore;
use nifra_ws::{
    compute_accept_key, negotiate_permessage_deflate, validate_upgrade_headers, write_close_frame,
    write_upgrade_response_with_extensions, SharedCompressorPool, WsConfig, WsConn,
    WsDeflateConfig, WsEvent, OPCODE_BINARY, OPCODE_TEXT,
};



pub(crate) use callbacks::HttpUvCallbacks;
pub(crate) use env_refs::{
    clear_napi_ref, on_env_cleanup, replace_napi_ref, shutdown_uv_server, with_ws_state_mut,
    EnvCleanupContext,
};
pub(crate) use h1_send::{h1_send, h1_send_at, next_placeholder, park_behind_pending, refuse_request, MAX_PIPELINED};
pub(crate) use pending::{
    field_separator, header_from_head, joined_validated_headers, validated_header,
    ConnectTunnel, ConnMetaSlot, ConnMetaTable, H1Order, H1StreamBody, HeadStorage, Held,
    PendingCold, PendingReq, PendingSlab, TunnelLoc, MAX_HELD_BYTES, PENDING_CONNECT, PENDING_HTTP10,
};

const WS_CLOSE_WAIT: std::time::Duration = std::time::Duration::from_secs(5);


const H2_WS_ID_BIT: u32 = 1 << 30;

#[derive(Clone, Copy)]
struct CompressionCfg {
    enabled: bool,
    zstd: bool,
    brotli: bool,
    gzip: bool,
    deflate: bool,
    min_bytes: usize,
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

struct WsConnState {
    conn: WsConn,
    /// A Ping from the idle sweep that nothing has been heard since.
    awaiting_pong: std::cell::Cell<bool>,
    raw_head: Box<[u8]>,
    query: String,
    close_emitted: bool,
    topics: Vec<String>,
}

type SharedHeaders = Rc<[(Box<str>, Box<str>)]>;

struct UvHttpShared {
    raw_env: sys::napi_env,
    on_batch_ref: sys::napi_ref,
    on_writable_ref: sys::napi_ref,
    on_aborted_ref: sys::napi_ref,
    on_req_body_ref: sys::napi_ref,
    on_ws_open_ref: sys::napi_ref,
    on_ws_message_ref: sys::napi_ref,
    on_ws_close_ref: sys::napi_ref,
    on_ws_drain_ref: sys::napi_ref,
    on_connect_data_ref: sys::napi_ref,
    on_connect_end_ref: sys::napi_ref,
    on_connect_drain_ref: sys::napi_ref,
    ws_max_message_size: usize,
    ws_max_backpressure: usize,
    ws_close_on_backpressure_limit: bool,
    ws_deflate_cfg: WsDeflateConfig,
    ws_shared_pool: Option<SharedCompressorPool>,
    ws_topics: HashMap<String, Vec<u32>>,
    h2_ws_map: HashMap<u32, (u32, u32)>,
    tunnel_map: HashMap<u32, TunnelLoc>,
    h2_cork_conns: HashMap<u32, (u32, u32)>,
    pending_aborted: Vec<u32>,
    h2_ws_seq: u32,
    tunnel_seq: u32,
    compression: CompressionCfg,
    compression_jobs: usize,
    compression_bytes: usize,
    compression_ticket: u64,
    /// Admitted bodies waiting for the borrow to end before they reach the worker pool.
    compression_staged: VecDeque<CompressionJob>,
    http2_enabled: bool,
    h2_cfg: H2Config,
    routes: FastRoutes,
    templates: PreparedTemplates,
    template_meta: Vec<(u16, SharedHeaders)>,
    bad_req_tpl: u32,
    too_large_tpl: u32,
    uri_too_large_tpl: u32,
    headers_too_large_tpl: u32,
    max_held_bytes: usize,
    limits: ParseLimits,
    in_meta: Arc<SharedSlab>,
    in_data: Arc<SharedSlab>,
    out_meta: Arc<SharedSlab>,
    out_data: Arc<SharedSlab>,
    batch_count: usize,
    batch_data_pos: usize,
    batch_heads: Vec<u8>,
    batch_req_ids: Vec<u32>,
    /// Requests (id, connection, stream) whose stream was reset before the batch carrying them
    /// reached JS: their ids stay held until after it, so no later request reuses one in that batch.
    reset_in_batch: Vec<(u32, u32, u32)>,
    pending: PendingSlab,
    conn_meta: ConnMetaTable,
    /// The last id given to a finished answer parked behind an earlier request.
    placeholder_seq: u32,
    h1_stream_seq: u64,
    scratch_frame: Vec<u8>,
    /// A latin-1 header block decoded for the writers that take its fields.
    scratch_text: String,
}

impl UvHttpShared {
    #[inline]
    fn insert_pending(&mut self, req: PendingReq) -> u32 {
        self.pending.insert(&mut self.conn_meta, req)
    }

    #[inline]
    fn remove_pending_inner(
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
    fn remove_pending(&mut self, req_id: u32) -> Option<PendingReq> {
        self.remove_pending_inner(req_id, false).map(|(r, _)| r)
    }

    #[inline]
    fn remove_pending_h1(&mut self, req_id: u32) -> Option<(PendingReq, bool)> {
        self.remove_pending_inner(req_id, true)
    }

    fn disconnect_pending(&mut self, conn_id: u32) -> Vec<u32> {
        self.pending.remove_connection(&mut self.conn_meta, conn_id)
    }
}

#[inline]
fn with_flat_header_pairs<R>(hdr_vec: &[String], f: impl FnOnce(&[(&str, &str)]) -> R) -> R {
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
fn with_tuple_header_pairs<S: AsRef<str>, R>(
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
fn notify_each(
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

fn invoke_on_batch_unlocked(shared: &Rc<RefCell<UvHttpShared>>) {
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

unsafe fn call_js_ws_drain(raw_env: sys::napi_env, cb_ref: sys::napi_ref, socket_id: u32) {
    call_js_u32(raw_env, cb_ref, socket_id);
}

fn negotiate_pending_encoding(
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

fn unsubscribe_all_ws_topics(st: &mut UvHttpShared, socket_id: u32, topics: Vec<String>) {
    for topic in topics {
        if let Some(list) = st.ws_topics.get_mut(&topic) {
            list.retain(|&id| id != socket_id);
            if list.is_empty() {
                st.ws_topics.remove(&topic);
            }
        }
    }
}

fn ws_conn_id_for_socket(st: &UvHttpShared, socket_id: u32) -> Option<u32> {
    if socket_id >= H2_WS_ID_BIT {
        st.h2_ws_map.get(&socket_id).map(|&(cid, _)| cid)
    } else if st.conn_meta.get(socket_id).is_some_and(|s| s.ws.is_some()) {
        Some(socket_id)
    } else {
        None
    }
}

fn deliver_h1_body_stream(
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

fn handle_h1_stream_body_error(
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

fn notify_tunnel_eof(shared: &Rc<RefCell<UvHttpShared>>, tunnel_id: u32) {
    let (env, data_ref) = {
        let st = shared.borrow();
        (st.raw_env, st.on_connect_data_ref)
    };
    // SAFETY: Called on the Node.js event-loop thread with `shared` unborrowed and live N-API refs.
    unsafe { call_js_connect_data(env, data_ref, tunnel_id, &[]) };
}



#[napi]
pub struct UvHttpServer {
    port: u16,
    server: UvServer,
    shared: Rc<RefCell<UvHttpShared>>,
    out_meta: Arc<SharedSlab>,
    out_data: Arc<SharedSlab>,
    closed: Rc<Cell<bool>>,
    cleanup_raw_env: sys::napi_env,
    cleanup_slot: Rc<Cell<*mut EnvCleanupContext>>,
}

#[napi]
impl UvHttpServer {
    #[napi(getter, catch_unwind)]
    pub fn port(&self) -> u32 {
        self.port as u32
    }

    /// Register optional `onWritable(reqId)` and `onAborted(reqId)` streaming callbacks.
    #[inline(always)]
    fn set_request_body_paused(&self, req_id: u32, paused: bool) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(pending) = st.pending.get(req_id) else {
            return false;
        };
        let conn_id = pending.conn_id;
        if let Some(stream_id) = pending.h2_stream_id() {
            let UvHttpShared {
                ref mut conn_meta,
                ref mut scratch_frame,
                ..
            } = *st;
            let Some(h2) = conn_meta.get_mut(conn_id).and_then(|s| s.h2.as_deref_mut()) else {
                return false;
            };
            scratch_frame.clear();
            h2.set_stream_recv_paused(stream_id, paused, scratch_frame);
            if !paused && !scratch_frame.is_empty() {
                return self.server.write_to_conn(conn_id, scratch_frame, false)
                    != WriteResult::Closed;
            }
            return true;
        }
        self.server.set_read_paused(conn_id, paused)
    }

    #[inline(always)]
    fn set_tunnel_paused(&self, tunnel_id: u32, paused: bool) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(&loc) = st.tunnel_map.get(&tunnel_id) else {
            return false;
        };
        match loc {
            TunnelLoc::H1 { conn_id } => self.server.set_read_paused(conn_id, paused),
            TunnelLoc::H2 { conn_id, stream_id } => {
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                if let Some(h2) = st
                    .conn_meta
                    .get_mut(conn_id)
                    .and_then(|s| s.h2.as_deref_mut())
                {
                    h2.set_stream_recv_paused(stream_id, paused, &mut frame);
                    if !paused && !frame.is_empty() {
                        let _ = self.server.write_to_conn(conn_id, &frame, false);
                    }
                }
                st.scratch_frame = frame;
                true
            }
        }
    }

    #[inline(always)]
    fn send_h2_header_frame(
        &self,
        st: &mut UvHttpShared,
        conn_id: u32,
        build: impl FnOnce(&mut H2Conn, &mut Vec<u8>) -> bool,
    ) -> bool {
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        let Some(h2) = st
            .conn_meta
            .get_mut(conn_id)
            .and_then(|s| s.h2.as_deref_mut())
        else {
            st.scratch_frame = frame;
            return false;
        };
        let sent = if build(h2, &mut frame) {
            self.server.write_to_conn(conn_id, &frame, false) != WriteResult::Closed
        } else {
            false
        };
        st.scratch_frame = frame;
        sent
    }

    #[napi(catch_unwind)]
    pub fn set_stream_callbacks(
        &self,
        env: Env,
        on_writable: Option<JsFunction>,
        on_aborted: Option<JsFunction>,
    ) -> Result<()> {
        let mut st = self.shared.borrow_mut();
        let raw_env = st.raw_env;
        clear_napi_ref(raw_env, &mut st.on_writable_ref);
        clear_napi_ref(raw_env, &mut st.on_aborted_ref);
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_writable_ref,
            on_writable,
            "failed to ref onWritable",
        )?;
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_aborted_ref,
            on_aborted,
            "failed to ref onAborted",
        )?;
        Ok(())
    }

    /// Register optional incremental request-body callback: `onReqBody(reqId, chunk, isLast)`.
    #[napi(catch_unwind)]
    pub fn set_req_body_callback(&self, env: Env, on_req_body: Option<JsFunction>) -> Result<()> {
        let mut st = self.shared.borrow_mut();
        let raw_env = st.raw_env;
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_req_body_ref,
            on_req_body,
            "failed to ref onReqBody",
        )
    }

    /// Pause reading incoming request body bytes for `reqId` (HTTP/1.1 socket read or HTTP/2 `WINDOW_UPDATE`).
    #[napi(catch_unwind)]
    pub fn pause_request_body(&self, req_id: u32) -> bool {
        self.set_request_body_paused(req_id, true)
    }

    /// Resume reading incoming request body bytes for `reqId`.
    #[napi(catch_unwind)]
    pub fn resume_request_body(&self, req_id: u32) -> bool {
        self.set_request_body_paused(req_id, false)
    }

    /// Return zero-copy JS views (`Uint32Array` & `Buffer`) backed directly by Rust's ring slabs.
    #[napi(catch_unwind)]
    pub fn get_batch_buffers(&self, env: Env) -> Result<Object> {
        let st = self.shared.borrow();
        let mut obj = env.create_object()?;
        let in_meta = external_u32_array(&env, &st.in_meta)?;
        let in_data = external_buffer(&env, &st.in_data)?;
        let out_meta = external_u32_array(&env, &st.out_meta)?;
        let out_data = external_buffer(&env, &st.out_data)?;
        // SAFETY: All four `napi_value`s were just created on `env` by `external_u32_array` / `external_buffer`.
        unsafe {
            obj.set_named_property("inMeta", Unknown::from_napi_value(env.raw(), in_meta)?)?;
            obj.set_named_property("inData", Unknown::from_napi_value(env.raw(), in_data)?)?;
            obj.set_named_property("outMeta", Unknown::from_napi_value(env.raw(), out_meta)?)?;
            obj.set_named_property("outData", Unknown::from_napi_value(env.raw(), out_data)?)?;
        }
        obj.set_named_property("inSlotU32s", IN_SLOT_U32S as u32)?;
        obj.set_named_property("outSlotU32s", OUT_SLOT_U32S as u32)?;
        Ok(obj)
    }

    /// Return the raw HTTP method string for non-standard verbs (`methodIdx >= 7`, e.g. `PROPFIND`).
    #[napi(catch_unwind)]
    pub fn get_method(&self, req_id: u32) -> Option<String> {
        self.shared
            .borrow()
            .pending
            .get(req_id)?
            .custom_method()
            .map(str::to_owned)
    }

    /// Lazily look up a single header by case-insensitive name for an in-flight request.
    #[napi(catch_unwind)]
    pub fn get_header(&self, req_id: u32, name: String) -> Option<String> {
        let mut st = self.shared.borrow_mut();
        let UvHttpShared {
            ref mut pending,
            ref batch_heads,
            ..
        } = *st;
        let pending = pending.get_mut(req_id)?;
        if let Some(h2_hdrs) = pending.h2_headers() {
            let first_only = name.eq_ignore_ascii_case("content-type");
            let mut found: Option<String> = None;
            for (k, v) in h2_hdrs {
                if k.eq_ignore_ascii_case(&name) {
                    match &mut found {
                        None => {
                            if first_only {
                                return Some(v.to_string());
                            }
                            found = Some(v.to_string());
                        }
                        Some(existing) => {
                            existing.push_str(field_separator(&name));
                            existing.push_str(v);
                        }
                    }
                }
            }
            return found;
        }
        validated_header(pending.raw_head.as_bytes(batch_heads), &name)
    }

    /// Lazily return all request headers as one `name\nvalue\nname\nvalue...` string, names lowercase.
    #[napi(catch_unwind)]
    pub fn get_headers(&self, req_id: u32) -> String {
        let mut st = self.shared.borrow_mut();
        let UvHttpShared {
            ref mut pending,
            ref batch_heads,
            ..
        } = *st;
        let Some(pending) = pending.get_mut(req_id) else {
            return String::new();
        };
        if let Some(h2_hdrs) = pending.h2_headers() {
            let mut out = String::new();
            for (k, v) in h2_hdrs {
                if !out.is_empty() {
                    out.push('\n');
                }
                out.push_str(k);
                out.push('\n');
                out.push_str(v);
            }
            return out;
        }
        let headers = joined_validated_headers(pending.raw_head.as_bytes(batch_heads));
        #[cfg(feature = "fault-injection")]
        assert!(
            !headers.split('\n').any(|part| part == "x-nifra-panic"),
            "injected fault"
        );
        headers
    }

    /// Lazily return the complete request body (used for bodies > 64 KiB or chunked uploads).
    #[napi(catch_unwind)]
    pub fn get_body(&self, req_id: u32) -> Option<Buffer> {
        // Moved, not copied: the JS side caches what it is given, so it asks once.
        let mut st = self.shared.borrow_mut();
        let body = st.pending.get_mut(req_id)?.cold.as_mut()?.body.take()?;
        Some(Buffer::from(body))
    }

    /// Set the fields an HTTP/2 response ends with, as `[name, value, ...]`, before its body ends.
    /// `false` on HTTP/1, once the response is complete, or for a field that cannot be a trailer.
    #[napi(catch_unwind)]
    pub fn set_response_trailers(&self, req_id: u32, flat_trailers: Vec<String>) -> bool {
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some((conn_id, stream_id)) = st
            .pending
            .get(req_id)
            .and_then(|p| Some((p.conn_id, p.h2_stream_id()?)))
        else {
            return false;
        };
        let pairs: Vec<(&str, &str)> = flat_trailers
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| (c[0].as_str(), c[1].as_str()))
            .collect();
        st.conn_meta
            .get_mut(conn_id)
            .and_then(|s| s.h2.as_deref_mut())
            .is_some_and(|h2| h2.set_response_trailers(stream_id, &pairs))
    }

    /// Return validated HTTP/1.1 chunked or HTTP/2 trailing headers as `[name, value, ...]`.
    #[napi(catch_unwind)]
    pub fn get_trailers(&self, req_id: u32) -> Vec<String> {
        let st = self.shared.borrow();
        let Some(trailers) = st
            .pending
            .get(req_id)
            .and_then(|p| p.cold.as_ref())
            .and_then(|c| c.trailers.as_ref())
        else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(trailers.len() * 2);
        for (name, value) in trailers {
            out.push(name.clone());
            out.push(value.clone());
        }
        out
    }

    /// Lazily return the socket peer IP address for an in-flight request.
    #[napi(catch_unwind)]
    pub fn get_remote_address(&self, req_id: u32) -> Option<String> {
        let conn_id = self.shared.borrow().pending.get(req_id)?.conn_id;
        let ip = self.server.remote_addr(conn_id)?;
        if ip.is_empty() {
            None
        } else {
            Some(ip)
        }
    }

    /// Register `CONNECT` tunnel data, end, and drain callbacks.
    #[napi(catch_unwind)]
    pub fn set_connect_callbacks(
        &self,
        env: Env,
        on_data: Option<JsFunction>,
        on_end: Option<JsFunction>,
        on_drain: Option<JsFunction>,
    ) -> Result<()> {
        let mut st = self.shared.borrow_mut();
        let raw_env = st.raw_env;
        clear_napi_ref(raw_env, &mut st.on_connect_data_ref);
        clear_napi_ref(raw_env, &mut st.on_connect_end_ref);
        clear_napi_ref(raw_env, &mut st.on_connect_drain_ref);
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_connect_data_ref,
            on_data,
            "failed to ref onConnectData",
        )?;
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_connect_end_ref,
            on_end,
            "failed to ref onConnectEnd",
        )?;
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_connect_drain_ref,
            on_drain,
            "failed to ref onConnectDrain",
        )?;
        Ok(())
    }

    /// Take the bytes already received after the CONNECT head without accepting the tunnel.
    #[napi(catch_unwind)]
    pub fn take_connect_head(&self, req_id: u32) -> Buffer {
        let mut st = self.shared.borrow_mut();
        let Some(pending) = st.pending.get_mut(req_id).filter(|req| req.is_connect()) else {
            return Buffer::from(Vec::new());
        };
        let head = if pending.h2_stream_id().is_some() {
            pending
                .cold
                .as_mut()
                .and_then(|cold| cold.body.take())
                .unwrap_or_default()
        } else {
            let conn_id = pending.conn_id;
            st.conn_meta
                .get_mut(conn_id)
                .map(|slot| std::mem::take(&mut slot.h1_connect_head))
                .unwrap_or_default()
        };
        Buffer::from(head)
    }

    /// Accept a pending HTTP/1.1 or HTTP/2 `CONNECT` request as a bidirectional byte tunnel.
    #[napi(catch_unwind)]
    pub fn accept_connect(
        &self,
        req_id: u32,
        status: Option<u16>,
        flat_headers: Option<Vec<String>>,
    ) -> Option<ConnectAcceptResult> {
        let code = status.unwrap_or(200);
        if !(200..=299).contains(&code) {
            return None;
        }
        let hdr_vec = flat_headers.unwrap_or_default();
        if !hdr_vec.len().is_multiple_of(2) {
            return None;
        }
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return None;
        }
        let (conn_id, h2_stream_id, is_connect) = {
            let p = st.pending.get(req_id)?;
            (p.conn_id, p.h2_stream_id(), p.is_connect())
        };
        if !is_connect {
            return None;
        }
        if h2_stream_id.is_none() {
            let owed_earlier = st.conn_meta.get(conn_id).is_some_and(|slot| {
                (slot.h1_head != 0 && slot.h1_head != req_id)
                    || slot
                        .h1_overflow
                        .as_ref()
                        .is_some_and(|o| o.queue.iter().any(|&queued| queued != req_id))
            });
            if owed_earlier {
                return None;
            }
        }
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        let written = with_flat_header_pairs(&hdr_vec, |pairs| match h2_stream_id {
            Some(stream_id) => st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|slot| slot.h2.as_mut())
                .is_some_and(|h2| h2.write_connect_response(stream_id, code, pairs, &mut frame)),
            None => nifra_http::write_connect_response_head(&mut frame, code, pairs),
        });
        let accepted =
            written && self.server.write_to_conn(conn_id, &frame, false) != WriteResult::Closed;
        st.scratch_frame = frame;
        if !accepted {
            return None;
        }

        let h1_head = if h2_stream_id.is_none() {
            st.conn_meta
                .get_mut(conn_id)
                .map(|slot| std::mem::take(&mut slot.h1_connect_head))
        } else {
            None
        };
        let mut pending = st.remove_pending(req_id)?;
        st.tunnel_seq = st.tunnel_seq.wrapping_add(1).max(1);
        let tunnel_id = st.tunnel_seq;
        let slot = st.conn_meta.get_mut(conn_id)?;
        let (head, peer_ended, loc) = if let Some(stream_id) = h2_stream_id {
            let head = pending
                .cold
                .as_mut()
                .and_then(|cold| cold.body.take())
                .unwrap_or_default();
            let peer_ended = pending
                .cold
                .as_ref()
                .is_some_and(|cold| cold.connect_peer_ended);
            slot.h2_tunnels.insert(
                stream_id,
                ConnectTunnel {
                    id: tunnel_id,
                    peer_ended,
                    ..Default::default()
                },
            );
            (head, peer_ended, TunnelLoc::H2 { conn_id, stream_id })
        } else {
            let peer_ended = self.server.has_read_ended(conn_id);
            slot.h1_head = 0;
            slot.h1_overflow = None;
            slot.h1_tunnel = Some(ConnectTunnel {
                id: tunnel_id,
                peer_ended,
                ..Default::default()
            });
            self.server.set_read_paused(conn_id, false);
            (
                h1_head.unwrap_or_default(),
                peer_ended,
                TunnelLoc::H1 { conn_id },
            )
        };
        st.tunnel_map.insert(tunnel_id, loc);
        Some(ConnectAcceptResult {
            tunnel_id,
            head: Buffer::from(head),
            peer_ended,
        })
    }

    /// Write raw bytes to an accepted `CONNECT` tunnel (`1` written, `0` backpressured, `-1` closed).
    #[napi(catch_unwind)]
    pub fn tunnel_write(&self, tunnel_id: u32, chunk: Buffer) -> i32 {
        let mut st = self.shared.borrow_mut();
        let Some(&loc) = st.tunnel_map.get(&tunnel_id) else {
            return -1;
        };
        match loc {
            TunnelLoc::H1 { conn_id } => match self.server.write_to_conn(conn_id, &chunk, false) {
                WriteResult::Written => 1,
                WriteResult::Backpressured => 0,
                WriteResult::Closed => -1,
            },
            TunnelLoc::H2 { conn_id, stream_id } => {
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                let Some((h2, tunnel)) = st.conn_meta.get_mut(conn_id).and_then(|slot| {
                    Some((slot.h2.as_mut()?, slot.h2_tunnels.get_mut(&stream_id)?))
                }) else {
                    st.scratch_frame = frame;
                    return -1;
                };
                let room = h2.write_stream_data(stream_id, &chunk, false, &mut frame);
                let res = self.server.write_to_conn(conn_id, &frame, false);
                tunnel.waiting_window = !room;
                tunnel.waiting_socket = res == WriteResult::Backpressured;
                st.scratch_frame = frame;
                match res {
                    WriteResult::Closed => -1,
                    WriteResult::Backpressured => 0,
                    WriteResult::Written => i32::from(room),
                }
            }
        }
    }

    /// Half-close / finish writing on an accepted `CONNECT` tunnel.
    #[napi(catch_unwind)]
    pub fn tunnel_end(&self, tunnel_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(loc) = st.tunnel_map.get(&tunnel_id).copied() else {
            return false;
        };
        match loc {
            TunnelLoc::H1 { conn_id } => {
                self.server.write_to_conn(conn_id, &[], true) != WriteResult::Closed
            }
            TunnelLoc::H2 { conn_id, stream_id } => {
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                let mut retire = false;
                if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    if let Some(tunnel) = slot.h2_tunnels.get_mut(&stream_id) {
                        tunnel.local_ended = true;
                        retire = tunnel.peer_ended;
                    }
                    if let Some(h2) = slot.h2.as_mut() {
                        h2.write_stream_data(stream_id, &[], true, &mut frame);
                    }
                    if retire {
                        slot.h2_tunnels.remove(&stream_id);
                    }
                }
                if retire {
                    st.tunnel_map.remove(&tunnel_id);
                }
                let result = self.server.write_to_conn(conn_id, &frame, false);
                st.scratch_frame = frame;
                result != WriteResult::Closed
            }
        }
    }

    /// Abruptly close / reset an accepted `CONNECT` tunnel.
    #[napi(catch_unwind)]
    pub fn tunnel_destroy(&self, tunnel_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(loc) = st.tunnel_map.remove(&tunnel_id) else {
            return false;
        };
        match loc {
            TunnelLoc::H1 { conn_id } => {
                if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    slot.h1_tunnel = None;
                }
                self.server.close_conn(conn_id);
                true
            }
            TunnelLoc::H2 { conn_id, stream_id } => {
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    slot.h2_tunnels.remove(&stream_id);
                    if let Some(h2) = slot.h2.as_deref_mut() {
                        h2.reset_stream(stream_id, 0x8, &mut frame);
                        let _ = self.server.write_to_conn(conn_id, &frame, false);
                    }
                }
                st.scratch_frame = frame;
                true
            }
        }
    }

    #[napi(catch_unwind)]
    pub fn tunnel_pause(&self, tunnel_id: u32) -> bool {
        self.set_tunnel_paused(tunnel_id, true)
    }

    #[napi(catch_unwind)]
    pub fn tunnel_resume(&self, tunnel_id: u32) -> bool {
        self.set_tunnel_paused(tunnel_id, false)
    }

    /// Return the DER-encoded mTLS client certificate chain (leaf first) for `req_id`.
    #[napi(catch_unwind)]
    pub fn get_peer_certificates(&self, req_id: u32) -> Vec<Buffer> {
        let Some(conn_id) = self.shared.borrow().pending.get(req_id).map(|p| p.conn_id) else {
            return Vec::new();
        };
        self.server
            .peer_certs_der(conn_id)
            .map(|certs| certs.into_iter().map(Buffer::from).collect())
            .unwrap_or_default()
    }

    #[napi(catch_unwind)]
    pub fn set_static_route(
        &self,
        path: String,
        status: u16,
        flat_headers: Vec<String>,
        body: Buffer,
    ) {
        with_flat_header_pairs(&flat_headers, |pairs| {
            self.shared
                .borrow_mut()
                .routes
                .add_static_get(path, status, pairs, body.as_ref());
        });
    }

    #[napi(catch_unwind)]
    pub fn set_static_post_route(
        &self,
        path: String,
        status: u16,
        flat_headers: Vec<String>,
        body: Buffer,
    ) {
        with_flat_header_pairs(&flat_headers, |pairs| {
            self.shared
                .borrow_mut()
                .routes
                .add_static_post(path, status, pairs, body.as_ref());
        });
    }

    #[napi(catch_unwind)]
    pub fn set_param_route(
        &self,
        prefix: String,
        suffix: String,
        status: u16,
        flat_headers: Vec<String>,
    ) {
        with_flat_header_pairs(&flat_headers, |pairs| {
            self.shared
                .borrow_mut()
                .routes
                .add_param_get(prefix, suffix, status, pairs);
        });
    }

    #[napi(catch_unwind)]
    pub fn prepare_response(&self, status: u16, flat_headers: Vec<String>) -> u32 {
        #[cfg(feature = "fault-injection")]
        assert_ne!(status, 299, "injected fault");
        let (id, owned) = with_flat_header_pairs(&flat_headers, |pairs| {
            let owned: Rc<[(Box<str>, Box<str>)]> = pairs
                .iter()
                .map(|&(k, v)| (Box::<str>::from(k), Box::<str>::from(v)))
                .collect();
            let id = self.shared.borrow_mut().templates.register(status, pairs);
            (id, owned)
        });
        let mut st = self.shared.borrow_mut();
        if st.template_meta.len() <= id as usize {
            st.template_meta
                .resize_with(id as usize + 1, || (200, Rc::from([])));
        }
        st.template_meta[id as usize] = (status, owned);
        id
    }

    /// Flush `count` synchronous responses written by JS into `outMeta` + `outData`.
    #[napi(catch_unwind)]
    pub fn flush_responses(&self, count: u32) {
        let mut st = self.shared.borrow_mut();
        // SAFETY: Single-threaded event loop; JS does not mutate `out_meta` while Rust is inside `flush_responses`.
        let meta = unsafe { self.out_meta.as_u32() };
        // SAFETY: Single-threaded event loop; JS does not mutate `out_data` while Rust is inside `flush_responses`.
        let data = unsafe { self.out_data.as_bytes() };
        let n = (count as usize).min(meta.len() / OUT_SLOT_U32S);
        if n == 0 {
            return;
        }
        let (sec, date_text) = nifra_http::date::now_cached();
        let now = self.server.tick_now();
        let mut frame = std::mem::take(&mut st.scratch_frame);
        let mut decoded = std::mem::take(&mut st.scratch_text);
        let mut i = 0usize;
        while i < n {
            let mut slot_conn_id = None;
            // The other slots are other requests' answers; a panic costs only this one.
            let flushed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                while i < n {
                    slot_conn_id = None;
                    self.flush_slot(
                        &mut st,
                        i,
                        meta,
                        data,
                        sec,
                        &date_text,
                        now,
                        &mut frame,
                        &mut decoded,
                        &mut slot_conn_id,
                    );
                    i += 1;
                }
            }));
            if flushed.is_err() {
                let req_id = meta[i * OUT_SLOT_U32S];
                let removed_conn_id = st.remove_pending(req_id).map(|p| p.conn_id);
                if let Some(conn_id) = slot_conn_id.or(removed_conn_id) {
                    self.server.close_conn(conn_id);
                }
                i += 1;
            }
        }
        st.scratch_frame = frame;
        st.scratch_text = decoded;
        let has_compression = !st.compression_staged.is_empty();
        drop(st);
        if has_compression {
            self.submit_compression();
        }
    }

    /// Respond to a single request using a prepared template.
    #[napi(catch_unwind)]
    pub fn respond_prepared(&self, req_id: u32, template_id: u32, body: Buffer) -> bool {
        let mut st = self.shared.borrow_mut();
        let mut frame = std::mem::take(&mut st.scratch_frame);
        let (sec, date_text) = nifra_http::date::now_cached();
        let sent = self.finish_prepared(
            &mut st,
            req_id,
            template_id,
            body.as_ref(),
            sec,
            &date_text,
            None,
            &mut frame,
            None,
        );
        st.scratch_frame = frame;
        let has_compression = !st.compression_staged.is_empty();
        drop(st);
        if has_compression {
            self.submit_compression();
        }
        sent
    }

    /// Respond with arbitrary status, flat headers (`[name, value, ...]`), and optional body.
    #[napi(catch_unwind)]
    pub fn respond(
        &self,
        req_id: u32,
        status: u16,
        flat_headers: Option<Vec<String>>,
        body: Option<Buffer>,
    ) -> bool {
        let mut st = self.shared.borrow_mut();
        let hdr_vec = flat_headers.unwrap_or_default();
        let mut frame = std::mem::take(&mut st.scratch_frame);
        let sent = with_flat_header_pairs(&hdr_vec, |pairs| {
            self.finish_buffered(&mut st, req_id, status, pairs, body.as_deref(), &mut frame)
        });
        st.scratch_frame = frame;
        drop(st);
        self.submit_compression();
        sent
    }

    /// Write a `1xx` informational response (`100..=199`, excluding `101`) before the final
    /// response head is sent (supports HTTP/1.1 including pipelining, and HTTP/2 `HEADERS`).
    #[napi(catch_unwind)]
    pub fn write_informational(
        &self,
        req_id: u32,
        status: u16,
        flat_headers: Option<Vec<String>>,
    ) -> bool {
        if !(100..=199).contains(&status) || status == 101 {
            return false;
        }
        let hdr_vec = flat_headers.unwrap_or_default();
        if !hdr_vec.len().is_multiple_of(2) {
            return false;
        }
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some(pending) = st.pending.get(req_id) else {
            return false;
        };
        if pending.streaming() {
            return false;
        }
        let conn_id = pending.conn_id;
        let h2_stream_id = pending.h2_stream_id();
        if h2_stream_id.is_none() && (pending.flags & PENDING_HTTP10) != 0 {
            return false;
        }
        let keep_alive = pending.keep_alive();
        if let Some(stream_id) = h2_stream_id {
            return self.send_h2_header_frame(&mut st, conn_id, |h2, frame| {
                with_flat_header_pairs(&hdr_vec, |pairs| {
                    h2.write_informational(stream_id, status, pairs, frame)
                })
            });
        }
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        let mut valid = true;
        with_flat_header_pairs(&hdr_vec, |pairs| {
            valid = nifra_http::write_informational_response(&mut frame, status, pairs);
        });
        if !valid {
            st.scratch_frame = frame;
            return false;
        }
        let sent = h1_send(
            &self.server,
            &mut st,
            conn_id,
            req_id,
            &frame,
            false,
            keep_alive,
        ) != WriteResult::Closed;
        st.scratch_frame = frame;
        sent
    }

    /// Begin a streamed response (`Transfer-Encoding: chunked` unless `contentLength` is passed).
    #[napi(catch_unwind)]
    pub fn write_head(
        &self,
        req_id: u32,
        status: u16,
        flat_headers: Option<Vec<String>>,
        content_length: Option<f64>,
    ) -> bool {
        let parsed_cl = match content_length {
            Some(n) => {
                if !n.is_finite() || n < 0.0 || n > 9_007_199_254_740_991.0 || n.fract() != 0.0 {
                    return false;
                }
                Some(n as u64)
            }
            None => None,
        };
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some(pending) = st.pending.get_mut(req_id) else {
            return false;
        };
        let conn_id = pending.conn_id;
        let h2_stream_id = pending.h2_stream_id();
        let keep_alive = pending.keep_alive();
        let close_delimited =
            h2_stream_id.is_none() && parsed_cl.is_none() && (pending.flags & PENDING_HTTP10) != 0;
        if close_delimited {
            pending.close_delimits();
        }
        let keep_alive = keep_alive && !close_delimited;
        pending.set_streaming();
        pending.set_chunked(parsed_cl.is_none() && !close_delimited);

        let hdr_vec = flat_headers.unwrap_or_default();
        if let Some(stream_id) = h2_stream_id {
            return self.send_h2_header_frame(&mut st, conn_id, |h2, frame| {
                with_flat_header_pairs(&hdr_vec, |pairs| {
                    h2.write_stream_head(stream_id, status, pairs, parsed_cl, frame);
                });
                true
            });
        }
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        with_flat_header_pairs(&hdr_vec, |pairs| {
            if close_delimited {
                write_close_delimited_head(&mut frame, status, pairs);
            } else {
                write_stream_head(&mut frame, status, pairs, parsed_cl);
            }
        });
        let sent = h1_send(
            &self.server,
            &mut st,
            conn_id,
            req_id,
            &frame,
            false,
            keep_alive,
        ) != WriteResult::Closed;
        st.scratch_frame = frame;
        sent
    }

    /// Write a streaming body chunk. Returns `false` if socket send buffer is backpressured
    /// (caller should wait for `onWritable(reqId)`).
    #[napi(catch_unwind)]
    pub fn write(&self, req_id: u32, chunk: Buffer) -> bool {
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some(pending) = st.pending.get(req_id) else {
            return false;
        };
        let conn_id = pending.conn_id;
        let chunked = pending.chunked();
        let keep_alive = pending.keep_alive();
        let h2_stream_id = pending.h2_stream_id();
        if let Some(stream_id) = h2_stream_id {
            let UvHttpShared {
                ref mut conn_meta,
                ref mut scratch_frame,
                ..
            } = *st;
            let Some(h2) = conn_meta.get_mut(conn_id).and_then(|s| s.h2.as_deref_mut()) else {
                return false;
            };
            scratch_frame.clear();
            let room = h2.write_stream_data(stream_id, chunk.as_ref(), false, scratch_frame);
            return self.server.write_to_conn(conn_id, scratch_frame, false)
                == WriteResult::Written
                && room;
        }
        let res = if chunked {
            let mut frame = std::mem::take(&mut st.scratch_frame);
            frame.clear();
            write_chunk(&mut frame, chunk.as_ref());
            let res = h1_send(
                &self.server,
                &mut st,
                conn_id,
                req_id,
                &frame,
                false,
                keep_alive,
            );
            st.scratch_frame = frame;
            res
        } else {
            h1_send(
                &self.server,
                &mut st,
                conn_id,
                req_id,
                chunk.as_ref(),
                false,
                keep_alive,
            )
        };
        res == WriteResult::Written
    }

    /// Finish a streamed response, optionally writing a final chunk and the `0\r\n\r\n` terminator.
    #[napi(catch_unwind)]
    pub fn end(&self, req_id: u32, chunk: Option<Buffer>) -> bool {
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some(pending) = st.remove_pending(req_id) else {
            return false;
        };
        let mut frame = std::mem::take(&mut st.scratch_frame);
        frame.clear();
        if let Some(stream_id) = pending.h2_stream_id() {
            let Some(h2) = st
                .conn_meta
                .get_mut(pending.conn_id)
                .and_then(|s| s.h2.as_deref_mut())
            else {
                st.scratch_frame = frame;
                return false;
            };
            let bytes = chunk.as_ref().map_or(&[][..], |c| c.as_ref());
            h2.write_stream_data(stream_id, bytes, true, &mut frame);
            let sent =
                self.server.write_to_conn(pending.conn_id, &frame, false) != WriteResult::Closed;
            st.scratch_frame = frame;
            return sent;
        }
        if let Some(c) = chunk {
            if pending.chunked() {
                write_chunk(&mut frame, c.as_ref());
            } else {
                frame.extend_from_slice(c.as_ref());
            }
        }
        if pending.chunked() {
            write_chunk_terminator(&mut frame);
        }
        let sent = h1_send(
            &self.server,
            &mut st,
            pending.conn_id,
            req_id,
            &frame,
            true,
            pending.keep_alive(),
        ) != WriteResult::Closed;
        st.scratch_frame = frame;
        sent
    }

    /// Cut an in-progress streamed response immediately: sends `RST_STREAM(INTERNAL_ERROR)` on
    /// HTTP/2 (leaving sibling streams untouched) or closes the TCP socket on HTTP/1.1.
    #[napi(catch_unwind)]
    pub fn abort_stream(&self, req_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(pending) = st.remove_pending(req_id) else {
            return false;
        };
        if let Some(stream_id) = pending.h2_stream_id() {
            let UvHttpShared {
                ref mut conn_meta,
                ref mut scratch_frame,
                ..
            } = *st;
            if let Some(h2) = conn_meta
                .get_mut(pending.conn_id)
                .and_then(|s| s.h2.as_deref_mut())
            {
                scratch_frame.clear();
                h2.reset_stream(stream_id, ERR_INTERNAL_ERROR, scratch_frame);
                return self
                    .server
                    .write_to_conn(pending.conn_id, scratch_frame, false)
                    != WriteResult::Closed;
            }
            return false;
        }
        self.server.close_conn(pending.conn_id)
    }

    /// Register optional WebSocket callbacks: `onWsOpen(id)`, `onWsMessage(id, data)`, `onWsClose(id, code, reason)`, `onWsDrain(id)`.
    #[napi(catch_unwind)]
    pub fn set_ws_callbacks(
        &self,
        env: Env,
        on_open: Option<JsFunction>,
        on_message: Option<JsFunction>,
        on_close: Option<JsFunction>,
        on_drain: Option<JsFunction>,
    ) -> Result<()> {
        let mut st = self.shared.borrow_mut();
        let raw_env = st.raw_env;
        clear_napi_ref(raw_env, &mut st.on_ws_open_ref);
        clear_napi_ref(raw_env, &mut st.on_ws_message_ref);
        clear_napi_ref(raw_env, &mut st.on_ws_close_ref);
        clear_napi_ref(raw_env, &mut st.on_ws_drain_ref);
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_ws_open_ref,
            on_open,
            "failed to ref onWsOpen",
        )?;
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_ws_message_ref,
            on_message,
            "failed to ref onWsMessage",
        )?;
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_ws_close_ref,
            on_close,
            "failed to ref onWsClose",
        )?;
        replace_napi_ref(
            &env,
            raw_env,
            &mut st.on_ws_drain_ref,
            on_drain,
            "failed to ref onWsDrain",
        )?;
        Ok(())
    }

    /// Upgrade an in-flight HTTP/1.1 (`101`) or HTTP/2 Extended CONNECT (`200`, RFC 8441) request to WebSocket.
    /// Returns the positive socket id (firing `onWsOpen` synchronously), or `-1` if the handshake is invalid.
    #[napi(catch_unwind)]
    pub fn upgrade_to_web_socket(
        &self,
        req_id: u32,
        deflate_override: Option<WsDeflateOptions>,
    ) -> i32 {
        enum UpgradeKind {
            H1 {
                accept: String,
                deflate: Option<nifra_ws::NegotiatedDeflate>,
            },
            H2 {
                stream_id: u32,
                deflate: Option<nifra_ws::NegotiatedDeflate>,
            },
        }

        let upgrade_kind = {
            let mut st = self.shared.borrow_mut();
            if !available_response(&st, req_id) {
                return -1;
            }
            let UvHttpShared {
                ref mut pending,
                ref batch_heads,
                mut ws_deflate_cfg,
                ..
            } = *st;
            if let Some(ov) = deflate_override {
                if ov.enabled == Some(false) {
                    ws_deflate_cfg.enabled = false;
                } else {
                    ws_deflate_cfg.enabled = true;
                    if let Some(v) = ov.server_no_context_takeover {
                        ws_deflate_cfg.server_no_context_takeover = v;
                    }
                    if let Some(v) = ov.client_no_context_takeover {
                        ws_deflate_cfg.client_no_context_takeover = v;
                    }
                    if let Some(v) = ov.server_max_window_bits {
                        if !(9..=15).contains(&v) {
                            return -1;
                        }
                        ws_deflate_cfg.server_max_window_bits = v as u8;
                    }
                    if let Some(v) = ov.client_max_window_bits {
                        ws_deflate_cfg.client_max_window_bits = (v as u8).clamp(8, 15);
                    }
                    if let Some(v) = ov.threshold {
                        ws_deflate_cfg.threshold = v as usize;
                    }
                    if let Some(v) = ov.max_decompressed_size {
                        ws_deflate_cfg.max_decompressed_size = v as usize;
                    }
                    if let Some(v) = ov.level {
                        ws_deflate_cfg.level = (v as u8).clamp(1, 9);
                    }
                    if let Some(v) = ov.shared_compressor {
                        ws_deflate_cfg.shared_compressor = v;
                    }
                }
            }
            let Some(pending) = pending.get_mut(req_id) else {
                return -1;
            };
            if let Some(stream_id) = pending.h2_stream_id() {
                let ext_hdr = pending.h2_headers().and_then(|hdrs| {
                    hdrs.iter()
                        .find(|(k, _)| &**k == "sec-websocket-extensions")
                        .map(|(_, v)| &**v)
                });
                let negotiated = negotiate_permessage_deflate(ext_hdr, ws_deflate_cfg);
                UpgradeKind::H2 {
                    stream_id,
                    deflate: negotiated,
                }
            } else {
                let head = pending.parsed_head(batch_heads);
                let conn_hdr = header_from_head(head, "connection");
                let upg_hdr = header_from_head(head, "upgrade");
                let ver_hdr = header_from_head(head, "sec-websocket-version");
                let key_hdr = header_from_head(head, "sec-websocket-key");
                let Some(key) = validate_upgrade_headers(
                    conn_hdr.as_deref(),
                    upg_hdr.as_deref(),
                    ver_hdr.as_deref(),
                    key_hdr.as_deref(),
                ) else {
                    return -1;
                };
                let ext_hdr = header_from_head(head, "sec-websocket-extensions");
                let negotiated = negotiate_permessage_deflate(ext_hdr.as_deref(), ws_deflate_cfg);
                UpgradeKind::H1 {
                    accept: compute_accept_key(key),
                    deflate: negotiated,
                }
            }
        };

        let (raw_env, open_ref, socket_id) = {
            let mut st = self.shared.borrow_mut();
            match upgrade_kind {
                UpgradeKind::H1 { accept, deflate } => {
                    // A response still owed to an earlier request would arrive inside the WebSocket stream
                    // once 101 is sent ahead of it: the upgrade is refused (answered in order by the caller).
                    let owed_earlier = st.pending.get(req_id).is_some_and(|p| {
                        st.conn_meta.get(p.conn_id).is_some_and(|slot| {
                            (slot.h1_head != 0 && slot.h1_head != req_id)
                                || slot
                                    .h1_overflow
                                    .as_ref()
                                    .is_some_and(|o| o.queue.iter().any(|&queued| queued != req_id))
                        })
                    });
                    if owed_earlier {
                        return -1;
                    }
                    let Some(mut pending) = st.remove_pending(req_id) else {
                        return -1;
                    };
                    let owned_head = pending.raw_head.into_owned(&st.batch_heads);
                    if let Some(slot) = st.conn_meta.get_mut(pending.conn_id) {
                        slot.h1_head = 0;
                        slot.h1_overflow = None;
                    }
                    st.scratch_frame.clear();
                    write_upgrade_response_with_extensions(
                        &accept,
                        deflate.as_ref().map(|n| n.header_value.as_str()),
                        &mut st.scratch_frame,
                    );
                    if self
                        .server
                        .write_to_conn(pending.conn_id, &st.scratch_frame, false)
                        == WriteResult::Closed
                    {
                        return -1;
                    }
                    if let Some(bits) = deflate.as_ref().and_then(|d| {
                        (!d.server_no_context_takeover).then_some(d.server_max_window_bits)
                    }) {
                        if let Some(pool) = st.ws_shared_pool.as_mut() {
                            let _ = pool.get_mut(bits);
                        }
                    }
                    let max_msg = st.ws_max_message_size;
                    let query = pending
                        .cold
                        .as_mut()
                        .and_then(|c| c.query.take())
                        .map(String::from)
                        .unwrap_or_default();
                    st.conn_meta.ensure(pending.conn_id).ws = Some(Box::new(WsConnState {
                        conn: WsConn::with_deflate(max_msg, deflate.as_ref()),
                        awaiting_pong: Default::default(),
                        raw_head: owned_head,
                        query,
                        close_emitted: false,
                        topics: Vec::new(),
                    }));
                    (st.raw_env, st.on_ws_open_ref, pending.conn_id)
                }
                UpgradeKind::H2 { stream_id, deflate } => {
                    let Some(mut pending) = st.remove_pending(req_id) else {
                        return -1;
                    };
                    let conn_id = pending.conn_id;
                    let mut resp_hdrs: Vec<(&str, &str)> = Vec::new();
                    if let Some(ref d) = deflate {
                        resp_hdrs.push(("sec-websocket-extensions", d.header_value.as_str()));
                    }
                    st.scratch_frame.clear();
                    let ok = {
                        let UvHttpShared {
                            ref mut conn_meta,
                            ref mut scratch_frame,
                            ..
                        } = *st;
                        conn_meta
                            .get_mut(conn_id)
                            .and_then(|s| s.h2.as_deref_mut())
                            .is_some_and(|h2| {
                                h2.write_ws_connect_response(stream_id, &resp_hdrs, scratch_frame)
                            })
                    };
                    if !ok
                        || self.server.write_to_conn(conn_id, &st.scratch_frame, false)
                            == WriteResult::Closed
                    {
                        return -1;
                    }
                    let max_msg = st.ws_max_message_size;
                    let h2_headers = pending
                        .cold
                        .as_mut()
                        .and_then(|c| c.h2_headers.take())
                        .unwrap_or_default();
                    let mut raw_head = Vec::new();
                    for (k, v) in h2_headers {
                        raw_head.extend_from_slice(k.as_bytes());
                        raw_head.extend_from_slice(b": ");
                        nifra_http::push_latin1(&mut raw_head, &v);
                        raw_head.extend_from_slice(b"\r\n");
                    }
                    let mut serialized_head = b"GET / HTTP/1.1\r\n".to_vec();
                    serialized_head.extend_from_slice(&raw_head);
                    serialized_head.extend_from_slice(b"\r\n");
                    let query = pending
                        .cold
                        .as_mut()
                        .and_then(|c| c.query.take())
                        .map(String::from)
                        .unwrap_or_default();
                    st.h2_ws_seq = st.h2_ws_seq.wrapping_add(1).max(1) & 0x3FFF_FFFF;
                    let socket_id = H2_WS_ID_BIT | st.h2_ws_seq;
                    let conn = WsConn::with_deflate(max_msg, deflate.as_ref());
                    st.conn_meta.ensure(conn_id).h2_ws.insert(
                        stream_id,
                        (
                            socket_id,
                            Box::new(WsConnState {
                                conn,
                                awaiting_pong: Default::default(),
                                raw_head: serialized_head.into_boxed_slice(),
                                query,
                                close_emitted: false,
                                topics: Vec::new(),
                            }),
                        ),
                    );
                    st.h2_ws_map.insert(socket_id, (conn_id, stream_id));
                    (st.raw_env, st.on_ws_open_ref, socket_id)
                }
            }
        };

        // SAFETY: `self.shared` borrow ended above and `raw_env`/`open_ref` are live on the loop thread.
        unsafe { call_js_u32(raw_env, open_ref, socket_id) };
        socket_id as i32
    }

    /// Send a binary or text WebSocket frame from a `Buffer`.
    #[napi(catch_unwind)]
    pub fn ws_send(&self, socket_id: u32, payload: Buffer, is_binary: bool) -> bool {
        send_ws_frame(
            &self.server,
            &self.shared,
            socket_id,
            if is_binary {
                OPCODE_BINARY
            } else {
                OPCODE_TEXT
            },
            payload.as_ref(),
        ) != SendWsOutcome::Closed
    }

    /// Send a UTF-8 text WebSocket frame directly from a JS `string`.
    #[napi(catch_unwind)]
    pub fn ws_send_text(&self, socket_id: u32, text: String) -> bool {
        send_ws_frame(
            &self.server,
            &self.shared,
            socket_id,
            OPCODE_TEXT,
            text.as_bytes(),
        ) != SendWsOutcome::Closed
    }

    /// Send multiple UTF-8 text WebSocket messages in a single N-API crossing.
    #[napi(catch_unwind)]
    pub fn ws_send_batch(&self, socket_id: u32, messages: Vec<String>) -> u32 {
        let mut sent = 0u32;
        for msg in messages {
            match send_ws_frame(
                &self.server,
                &self.shared,
                socket_id,
                OPCODE_TEXT,
                msg.as_bytes(),
            ) {
                SendWsOutcome::Sent => sent += 1,
                SendWsOutcome::Backpressured => {
                    sent += 1;
                    break;
                }
                SendWsOutcome::Closed => break,
            }
        }
        sent
    }

    /// Current queued outbound bytes on the underlying TCP socket (or H2 stream) for a WebSocket.
    #[napi(catch_unwind)]
    pub fn ws_get_buffered_amount(&self, socket_id: u32) -> u32 {
        let st = self.shared.borrow();
        if socket_id >= H2_WS_ID_BIT {
            let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                return 0;
            };
            let stream_queued = st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h2.as_deref())
                .map_or(0, |h2| h2.stream_queued_bytes(stream_id));
            return self
                .server
                .queued_bytes(conn_id)
                .saturating_add(stream_queued)
                .min(u32::MAX as usize) as u32;
        }
        let Some(conn_id) = ws_conn_id_for_socket(&st, socket_id) else {
            return 0;
        };
        self.server.queued_bytes(conn_id).min(u32::MAX as usize) as u32
    }

    /// Defer outbound TCP/TLS socket flushes on `socket_id`'s connection until `ws_cork_end`.
    #[napi(catch_unwind)]
    pub fn ws_cork_begin(&self, socket_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some(conn_id) = ws_conn_id_for_socket(&st, socket_id) else {
            return false;
        };
        if !self.server.cork_begin(conn_id) {
            return false;
        }
        if socket_id >= H2_WS_ID_BIT {
            let entry = st.h2_cork_conns.entry(socket_id).or_insert((conn_id, 0));
            entry.0 = conn_id;
            entry.1 = entry.1.saturating_add(1);
        }
        true
    }

    /// Flush deferred outbound writes when the outermost cork scope completes.
    #[napi(catch_unwind)]
    pub fn ws_cork_end(&self, socket_id: u32) -> bool {
        let conn_id = {
            let mut st = self.shared.borrow_mut();
            if socket_id >= H2_WS_ID_BIT {
                if let Some((cid, depth)) = st.h2_cork_conns.get_mut(&socket_id) {
                    let out_cid = *cid;
                    *depth = depth.saturating_sub(1);
                    if *depth == 0 {
                        st.h2_cork_conns.remove(&socket_id);
                    }
                    out_cid
                } else {
                    return false;
                }
            } else {
                match ws_conn_id_for_socket(&st, socket_id) {
                    Some(cid) => cid,
                    None => return false,
                }
            }
        };
        self.server.cork_end(conn_id) != WriteResult::Closed
    }

    /// Subscribe `socket_id` to a native WebSocket topic for native fan-out.
    #[napi(catch_unwind)]
    pub fn ws_subscribe(&self, socket_id: u32, topic: String) -> bool {
        let mut st = self.shared.borrow_mut();
        let found = with_ws_state_mut(&mut st, socket_id, |ws| {
            if !ws.topics.contains(&topic) {
                ws.topics.push(topic.clone());
            }
        });
        if !found {
            return false;
        }
        let subscribers = st.ws_topics.entry(topic).or_default();
        if !subscribers.contains(&socket_id) {
            subscribers.push(socket_id);
        }
        true
    }

    /// Unsubscribe `socket_id` from a native WebSocket topic.
    #[napi(catch_unwind)]
    pub fn ws_unsubscribe(&self, socket_id: u32, topic: String) -> bool {
        let mut st = self.shared.borrow_mut();
        if let Some(list) = st.ws_topics.get_mut(&topic) {
            list.retain(|&id| id != socket_id);
            if list.is_empty() {
                st.ws_topics.remove(&topic);
            }
        }
        with_ws_state_mut(&mut st, socket_id, |ws| {
            ws.topics.retain(|t| t != &topic);
        })
    }

    /// Broadcast a binary or text payload to all subscribers of `topic` (optionally skipping `exclude_socket_id`).
    #[napi(catch_unwind)]
    pub fn ws_publish(
        &self,
        topic: String,
        payload: Buffer,
        is_binary: bool,
        exclude_socket_id: Option<u32>,
    ) -> u32 {
        publish_ws_topic(
            &self.server,
            &self.shared,
            &topic,
            if is_binary {
                OPCODE_BINARY
            } else {
                OPCODE_TEXT
            },
            payload.as_ref(),
            exclude_socket_id,
        )
    }

    /// Broadcast a UTF-8 text payload to all subscribers of `topic` (optionally skipping `exclude_socket_id`).
    #[napi(catch_unwind)]
    pub fn ws_publish_text(
        &self,
        topic: String,
        text: String,
        exclude_socket_id: Option<u32>,
    ) -> u32 {
        publish_ws_topic(
            &self.server,
            &self.shared,
            &topic,
            OPCODE_TEXT,
            text.as_bytes(),
            exclude_socket_id,
        )
    }

    /// Send an RFC 6455 Close frame and close the WebSocket connection.
    #[napi(catch_unwind)]
    pub fn ws_close(&self, socket_id: u32, code: u16, reason: Option<String>) -> bool {
        let reason_str = reason.unwrap_or_default();
        if socket_id >= H2_WS_ID_BIT {
            let immediate_close = {
                let mut st = self.shared.borrow_mut();
                let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                    return false;
                };
                st.scratch_frame.clear();
                let mut close_payload = Vec::new();
                write_close_frame(code, &reason_str, &mut close_payload);
                let closed = {
                    let UvHttpShared {
                        ref mut conn_meta,
                        ref mut scratch_frame,
                        ..
                    } = *st;
                    let Some(slot) = conn_meta.get_mut(conn_id) else {
                        return false;
                    };
                    if let Some((_, ws)) = slot.h2_ws.get_mut(&stream_id) {
                        ws.conn.mark_close_sent();
                    } else {
                        return false;
                    }
                    if let Some(h2) = slot.h2.as_deref_mut() {
                        h2.write_stream_data(stream_id, &close_payload, true, scratch_frame);
                        self.server.write_to_conn(conn_id, scratch_frame, false)
                            == WriteResult::Closed
                    } else {
                        true
                    }
                };
                if closed {
                    st.h2_ws_map.remove(&socket_id);
                    if let Some((_, mut ws)) = st
                        .conn_meta
                        .get_mut(conn_id)
                        .and_then(|s| s.h2_ws.remove(&stream_id))
                    {
                        let topics = std::mem::take(&mut ws.topics);
                        unsubscribe_all_ws_topics(&mut st, socket_id, topics);
                        (!ws.close_emitted).then_some((st.raw_env, st.on_ws_close_ref))
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            if let Some((raw_env, close_ref)) = immediate_close {
                // SAFETY: `self.shared` borrow ended above and `raw_env`/`close_ref` are live on the loop thread.
                unsafe { call_js_ws_close(raw_env, close_ref, socket_id, code, &reason_str) };
            }
            return true;
        }
        let immediate_close = {
            let mut st = self.shared.borrow_mut();
            let Some(ws) = st
                .conn_meta
                .get_mut(socket_id)
                .and_then(|s| s.ws.as_deref_mut())
            else {
                return false;
            };
            ws.conn.mark_close_sent();
            st.scratch_frame.clear();
            write_close_frame(code, &reason_str, &mut st.scratch_frame);
            // The socket stays open for the peer's own Close (RFC 6455 section 7.1.2); closing at
            // once could reset the connection over the frame just sent. A silent peer is cut off.
            let res = self
                .server
                .write_to_conn(socket_id, &st.scratch_frame, false);
            if res != WriteResult::Closed {
                self.server.close_within(socket_id, WS_CLOSE_WAIT);
            }
            if res == WriteResult::Closed {
                st.conn_meta
                    .get_mut(socket_id)
                    .and_then(|s| s.ws.take())
                    .and_then(|mut w| {
                        let topics = std::mem::take(&mut w.topics);
                        unsubscribe_all_ws_topics(&mut st, socket_id, topics);
                        (!w.close_emitted).then_some((st.raw_env, st.on_ws_close_ref))
                    })
            } else {
                None
            }
        };
        if let Some((raw_env, close_ref)) = immediate_close {
            // SAFETY: `self.shared` borrow ended above and `raw_env`/`close_ref` are live on the loop thread.
            unsafe { call_js_ws_close(raw_env, close_ref, socket_id, code, &reason_str) };
        }
        true
    }

    #[napi(catch_unwind)]
    pub fn ws_get_headers(&self, socket_id: u32) -> Vec<String> {
        let st = self.shared.borrow();
        if socket_id >= H2_WS_ID_BIT {
            let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                return Vec::new();
            };
            let Some((_, ws)) = st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h2_ws.get(&stream_id))
            else {
                return Vec::new();
            };
            return collect_headers_in_head(&ws.raw_head);
        }
        let Some(ws) = st.conn_meta.get(socket_id).and_then(|s| s.ws.as_deref()) else {
            return Vec::new();
        };
        collect_headers_in_head(&ws.raw_head)
    }

    #[napi(catch_unwind)]
    pub fn ws_get_query(&self, socket_id: u32) -> String {
        let st = self.shared.borrow();
        if socket_id >= H2_WS_ID_BIT {
            let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                return String::new();
            };
            return st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h2_ws.get(&stream_id))
                .map(|(_, ws)| ws.query.clone())
                .unwrap_or_default();
        }
        st.conn_meta
            .get(socket_id)
            .and_then(|s| s.ws.as_deref())
            .map(|ws| ws.query.clone())
            .unwrap_or_default()
    }

    #[napi(catch_unwind)]
    pub fn ws_get_remote_address(&self, socket_id: u32) -> Option<String> {
        let st = self.shared.borrow();
        let conn_id = ws_conn_id_for_socket(&st, socket_id)?;
        let ip = self.server.remote_addr(conn_id)?;
        if ip.is_empty() {
            None
        } else {
            Some(ip)
        }
    }

    /// Return the DER-encoded mTLS client certificate chain (leaf first) for a WebSocket.
    #[napi(catch_unwind)]
    pub fn ws_get_peer_certificates(&self, socket_id: u32) -> Vec<Buffer> {
        let st = self.shared.borrow();
        let Some(conn_id) = ws_conn_id_for_socket(&st, socket_id) else {
            return Vec::new();
        };
        self.server
            .peer_certs_der(conn_id)
            .map(|certs| certs.into_iter().map(Buffer::from).collect())
            .unwrap_or_default()
    }

    /// Add or replace an SNI certificate/key entry at runtime.
    #[napi(catch_unwind)]
    pub fn add_server_name(&self, entry: TlsSniEntry) -> Result<()> {
        self.server
            .add_server_name(to_sni_input(&entry))
            .map_err(|e| Error::new(Status::InvalidArg, e.to_string()))
    }

    /// Remove an SNI certificate entry at runtime. Returns `true` if one was removed.
    #[napi(catch_unwind)]
    pub fn remove_server_name(&self, server_name: String) -> Result<bool> {
        self.server
            .remove_server_name(&server_name)
            .map_err(|e| Error::new(Status::InvalidArg, e.to_string()))
    }

    /// Atomically replace the TLS certificate/key for all new handshakes (preserving session tickets).
    #[napi(catch_unwind)]
    pub fn reload_tls(&self, tls: TlsOptions) -> Result<()> {
        let http2_enabled = self.shared.borrow().http2_enabled;
        self.server
            .reload_tls(&to_tls_input(&tls, http2_enabled))
            .map_err(|e| Error::new(Status::InvalidArg, e.to_string()))
    }

    /// Whether response bytes are still held for a client: queued on a socket the peer is not
    /// reading, or behind an HTTP/2 flow-control window. A graceful stop waits for this to clear.
    #[napi(catch_unwind)]
    pub fn has_unsent_output(&self) -> bool {
        if self.server.any_queued() {
            return true;
        }
        let st = self.shared.borrow();
        // A disconnect removes the request, so only a live reply is waited for.
        let compressing = st.compression_jobs > 0
            && st.pending.iter().any(|(_, pending)| {
                pending
                    .cold
                    .as_ref()
                    .is_some_and(|cold| cold.compression_ticket != 0)
            });
        compressing
            || st.conn_meta.slots.iter().any(|s| {
                s.h2.as_ref()
                    .is_some_and(|h| h.active_response_streams() > 0 || h.shutdown_pending())
            })
    }

    #[napi(catch_unwind)]
    pub fn stop_listening(&self) {
        self.server.stop_listening();
        // HTTP/2 sessions finish their in-flight streams and close; requests crossing this are served.
        let mut st = self.shared.borrow_mut();
        let UvHttpShared {
            ref mut conn_meta,
            ref mut scratch_frame,
            ..
        } = *st;
        let conn_ids: Vec<u32> = conn_meta
            .slots
            .iter()
            .filter_map(|s| (s.gen_id != 0 && s.h2.is_some()).then_some(s.gen_id))
            .collect();
        for cid in conn_ids {
            if let Some(h2) = conn_meta.get_mut(cid).and_then(|s| s.h2.as_deref_mut()) {
                scratch_frame.clear();
                h2.begin_shutdown(scratch_frame);
                let _ = self.server.write_to_conn(cid, scratch_frame, false);
            }
        }
    }

    #[napi(catch_unwind)]
    pub fn close(&mut self) {
        let hook = self.cleanup_slot.replace(std::ptr::null_mut());
        if !hook.is_null() {
            // SAFETY: `hook` was registered on `cleanup_raw_env` via `Box::into_raw`; reclaiming it only if removal succeeds prevents double-free.
            unsafe {
                let status = sys::napi_remove_env_cleanup_hook(
                    self.cleanup_raw_env,
                    Some(on_env_cleanup),
                    hook.cast(),
                );
                if status == sys::Status::napi_ok {
                    drop(Box::from_raw(hook));
                }
            }
        }
        shutdown_uv_server(&self.server, &self.shared, &self.closed);
    }
}

impl UvHttpServer {
    /// Answer a reply that negotiation applies to: on the worker pool when it can wait there, else now.
    #[allow(clippy::too_many_arguments)]
    fn finish_planned(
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
    fn submit_compression(&self) {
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

    fn finish_buffered(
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
    fn finish_prepared(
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
    fn flush_slot(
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

impl Drop for UvHttpServer {
    fn drop(&mut self) {
        self.close();
    }
}

/// Start a zero-hop HTTP/1.1 + HTTP/2 + WebSocket server directly on Node's `libuv` event loop.
#[napi(catch_unwind)]
pub fn create_uv_server(
    env: Env,
    host: String,
    port: u16,
    on_batch: JsFunction,
    options: Option<UvServerOptions>,
) -> Result<UvHttpServer> {
    let mut uv_loop: *mut sys::uv_loop_s = std::ptr::null_mut();
    // SAFETY: `env` is the active Node.js N-API environment and `uv_loop` is a valid out-pointer.
    let status = unsafe { sys::napi_get_uv_event_loop(env.raw(), &mut uv_loop) };
    if status != sys::Status::napi_ok || uv_loop.is_null() {
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_get_uv_event_loop failed: {status}"),
        ));
    }

    let mut limits = ParseLimits::default();
    let mut ws_max_message_size = WsConfig::default().max_message_size;
    let mut ws_max_backpressure = 0usize;
    let mut ws_close_on_backpressure_limit = false;
    let mut ws_deflate_cfg = WsDeflateConfig::default();
    let mut compression = CompressionCfg::default();
    let mut max_held_bytes = MAX_HELD_BYTES;
    let mut http2_enabled = false;
    let mut h2_cfg = H2Config::default();
    let mut sock_cfg = SocketConfig::default();
    let mut tls_store: Option<Arc<TlsStore>> = None;
    let mut unix_path: Option<String> = None;
    let mut listener_fd: Option<i32> = None;
    if let Some(opts) = options {
        if let Some(v) = opts.max_body_size {
            limits.max_body_size = v as usize;
            h2_cfg.max_body_size = v as usize;
        }
        if let Some(v) = opts.oversize_window {
            limits.oversize_window = v as usize;
            h2_cfg.oversize_window = v as usize;
        }
        if let Some(v) = opts.max_header_bytes {
            limits.max_header_bytes = v as usize;
            h2_cfg.max_header_list_size = v as usize;
        }
        if let Some(v) = opts.max_headers {
            limits.max_headers = (v as usize).max(1);
            h2_cfg.max_headers = (v as usize).max(1);
        }
        if let Some(v) = opts.max_uri_size {
            limits.max_uri_size = v as usize;
            h2_cfg.max_uri_size = v as usize;
        }
        if let Some(v) = opts.max_pending_bytes {
            if v > 0 {
                max_held_bytes = v as usize;
            }
        }
        if let Some(v) = opts.idle_timeout_ms {
            sock_cfg.idle_timeout_ms = v as u64;
        }
        if let Some(v) = opts.response_timeout_ms {
            sock_cfg.response_timeout_ms = Some(v as u64);
        }
        if let Some(v) = opts.response_backpressure_limit {
            if v > 0 {
                sock_cfg.max_write_buf_bytes = v as usize;
            }
        }
        if let Some(v) = opts.backlog {
            if v > 0 {
                sock_cfg.backlog = (v as i32).max(1);
            }
        }
        if let Some(v) = opts.max_connections {
            sock_cfg.max_connections = v as usize;
        }
        if let Some(v) = opts.request_timeout_ms {
            sock_cfg.request_timeout_ms = v as u64;
        }
        if let Some(v) = opts.headers_timeout_ms {
            sock_cfg.headers_timeout_ms = v as u64;
        }
        if let Some(v) = opts.ws_max_message_size {
            ws_max_message_size = v as usize;
        }
        if let Some(v) = opts.ws_max_lifetime_ms {
            sock_cfg.ws_max_lifetime_ms = v as u64;
        }
        if let Some(v) = opts.ws_max_backpressure {
            ws_max_backpressure = v as usize;
        }
        if let Some(v) = opts.ws_close_on_backpressure_limit {
            ws_close_on_backpressure_limit = v;
        }
        if let Some(v) = opts.stream_request_bodies {
            limits.stream_request_bodies = v;
            h2_cfg.stream_request_bodies = v;
        }
        if let Some(comp) = opts.compression {
            compression.enabled = comp.enabled.unwrap_or(true);
            if let Some(v) = comp.zstd {
                compression.zstd = v;
            }
            if let Some(v) = comp.brotli {
                compression.brotli = v;
            }
            if let Some(v) = comp.gzip {
                compression.gzip = v;
            }
            if let Some(v) = comp.deflate {
                compression.deflate = v;
            }
            if let Some(v) = comp.min_bytes {
                compression.min_bytes = v as usize;
            }
        }
        if let Some(p) = opts.unix_path {
            unix_path = Some(p);
        }
        if let Some(fd) = opts.listener_fd {
            listener_fd = Some(fd);
        }
        if let Some(def) = opts.ws_deflate {
            ws_deflate_cfg.enabled = true;
            if let Some(v) = def.server_no_context_takeover {
                ws_deflate_cfg.server_no_context_takeover = v;
            }
            if let Some(v) = def.client_no_context_takeover {
                ws_deflate_cfg.client_no_context_takeover = v;
            }
            if let Some(v) = def.server_max_window_bits {
                if !(9..=15).contains(&v) {
                    return Err(Error::new(
                        Status::InvalidArg,
                        "wsDeflate.serverMaxWindowBits must be an integer 9..15",
                    ));
                }
                ws_deflate_cfg.server_max_window_bits = v as u8;
            }
            if let Some(v) = def.client_max_window_bits {
                ws_deflate_cfg.client_max_window_bits = (v as u8).clamp(8, 15);
            }
            if let Some(v) = def.threshold {
                ws_deflate_cfg.threshold = v as usize;
            }
            if let Some(v) = def.max_decompressed_size {
                ws_deflate_cfg.max_decompressed_size = v as usize;
            }
            if let Some(v) = def.level {
                ws_deflate_cfg.level = (v as u8).clamp(1, 9);
            }
            if let Some(v) = def.shared_compressor {
                ws_deflate_cfg.shared_compressor = v;
            }
        }
        if let Some(h2) = opts.http2 {
            http2_enabled = h2;
        }
        // Out-of-range values are clamped to what the protocol allows; the adapter refuses them.
        if let Some(v) = opts.http2_initial_window_size {
            h2_cfg.initial_window_size = v.min(0x7FFF_FFFF);
        }
        if let Some(v) = opts.http2_connection_window_size {
            h2_cfg.connection_window_size = v.clamp(65_535, 0x7FFF_FFFF);
        }
        if let Some(v) = opts.http2_max_frame_size {
            h2_cfg.max_frame_size = (v as usize).clamp(16_384, 16_777_215);
        }
        if let Some(v) = opts.http2_header_table_size {
            h2_cfg.header_table_size = (v as usize).min(65_536);
        }
        if let Some(v) = opts.http2_max_send_buffer {
            h2_cfg.max_send_buffer = (v as usize).max(1);
        }
        let millis = |v: u32| std::time::Duration::from_millis(u64::from(v));
        h2_cfg.ping_interval = opts.http2_ping_interval_ms.filter(|&v| v > 0).map(millis);
        if let Some(v) = opts.http2_ping_timeout_ms.filter(|&v| v > 0) {
            h2_cfg.ping_timeout = millis(v);
        }
        if let Some(mcs) = opts.http2_max_concurrent_streams {
            h2_cfg.max_concurrent_streams = mcs.max(1);
        }
        if let Some(rp) = opts.reuse_port {
            sock_cfg.reuse_port = rp;
        }
        if let Some(ref tls_opts) = opts.tls {
            let store = TlsStore::from_input(&to_tls_input(tls_opts, http2_enabled))
                .map_err(|e| Error::new(Status::InvalidArg, e.to_string()))?;
            tls_store = Some(Arc::new(store));
        }
    }

    h2_cfg.enable_connect_protocol = http2_enabled;
    h2_cfg.request_timeout = (sock_cfg.request_timeout_ms > 0)
        .then(|| std::time::Duration::from_millis(sock_cfg.request_timeout_ms));

    let ws_shared_pool = (ws_deflate_cfg.enabled && ws_deflate_cfg.shared_compressor).then(|| {
        let mut pool = SharedCompressorPool::new(ws_deflate_cfg.level);
        let _ = pool.get_mut(ws_deflate_cfg.server_max_window_bits);
        pool
    });

    enum BoundListener {
        Tcp(std::net::TcpListener, u16),
        #[cfg(unix)]
        Unix(BoundUnixSocket),
        #[cfg(unix)]
        Fd(i32),
    }

    let bound = if let Some(ref path) = unix_path {
        #[cfg(unix)]
        {
            let socket = bind_unix_listener(path, sock_cfg)
                .map_err(|e| Error::new(Status::GenericFailure, e.to_string()))?;
            BoundListener::Unix(socket)
        }
        #[cfg(not(unix))]
        {
            let _ = path;
            return Err(Error::new(
                Status::InvalidArg,
                "Unix domain socket listeners are only supported on Unix",
            ));
        }
    } else if let Some(fd) = listener_fd {
        #[cfg(unix)]
        {
            BoundListener::Fd(fd)
        }
        #[cfg(not(unix))]
        {
            let _ = fd;
            return Err(Error::new(
                Status::InvalidArg,
                "listenerFd is only supported on Unix",
            ));
        }
    } else {
        let (listener, local_addr) = bind_tcp_listener(&host, port, sock_cfg)
            .map_err(|e| Error::new(Status::GenericFailure, e.to_string()))?;
        BoundListener::Tcp(listener, local_addr.port())
    };
    // Taken only once the options are valid and the port/path is bound, so a failed start holds no callback.
    let mut cb_ref: sys::napi_ref = std::ptr::null_mut();
    // SAFETY: `env` and `on_batch` are valid N-API handles for the current JS call.
    let status = unsafe { sys::napi_create_reference(env.raw(), on_batch.raw(), 1, &mut cb_ref) };
    if status != sys::Status::napi_ok {
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_create_reference failed: {status}"),
        ));
    }

    let mut templates = PreparedTemplates::default();
    let bad_req_tpl = templates.register(400, &[("content-type", "text/plain; charset=utf-8")]);
    let too_large_tpl = templates.register(413, &[]);
    let uri_too_large_tpl =
        templates.register(414, &[("content-type", "text/plain; charset=utf-8")]);
    let headers_too_large_tpl =
        templates.register(431, &[("content-type", "text/plain; charset=utf-8")]);
    let text_plain_headers: Rc<[(Box<str>, Box<str>)]> =
        Rc::from([("content-type".into(), "text/plain; charset=utf-8".into())]);
    let template_meta = vec![
        (400, Rc::clone(&text_plain_headers)),
        (413, Rc::from([])),
        (414, Rc::clone(&text_plain_headers)),
        (431, text_plain_headers),
    ];

    let shared = Rc::new(RefCell::new(UvHttpShared {
        raw_env: env.raw(),
        on_batch_ref: cb_ref,
        on_writable_ref: std::ptr::null_mut(),
        on_aborted_ref: std::ptr::null_mut(),
        on_req_body_ref: std::ptr::null_mut(),
        on_ws_open_ref: std::ptr::null_mut(),
        on_ws_message_ref: std::ptr::null_mut(),
        on_ws_close_ref: std::ptr::null_mut(),
        on_ws_drain_ref: std::ptr::null_mut(),
        on_connect_data_ref: std::ptr::null_mut(),
        on_connect_end_ref: std::ptr::null_mut(),
        on_connect_drain_ref: std::ptr::null_mut(),
        ws_max_message_size,
        ws_max_backpressure,
        ws_close_on_backpressure_limit,
        ws_deflate_cfg,
        ws_shared_pool,
        ws_topics: HashMap::new(),
        h2_ws_map: HashMap::new(),
        tunnel_map: HashMap::new(),
        h2_cork_conns: HashMap::new(),
        pending_aborted: Vec::new(),
        h2_ws_seq: 0,
        tunnel_seq: 0,
        compression,
        compression_jobs: 0,
        compression_bytes: 0,
        compression_ticket: 0,
        compression_staged: VecDeque::new(),
        http2_enabled,
        h2_cfg,
        routes: FastRoutes::default(),
        templates,
        template_meta,
        bad_req_tpl,
        too_large_tpl,
        uri_too_large_tpl,
        headers_too_large_tpl,
        max_held_bytes,
        limits,
        in_meta: SharedSlab::new(DEFAULT_IN_SLOTS * IN_SLOT_U32S * 4, 16),
        in_data: SharedSlab::new(DEFAULT_IN_DATA_BYTES, 16),
        out_meta: SharedSlab::new(DEFAULT_OUT_SLOTS * OUT_SLOT_U32S * 4, 16),
        out_data: SharedSlab::new(DEFAULT_OUT_DATA_BYTES, 16),
        batch_count: 0,
        batch_data_pos: 0,
        batch_heads: Vec::with_capacity(64 * 1024),
        batch_req_ids: Vec::with_capacity(DEFAULT_IN_SLOTS),
        reset_in_batch: Vec::new(),
        pending: PendingSlab::with_capacity(256),
        conn_meta: ConnMetaTable::with_capacity(256),
        placeholder_seq: 0,
        h1_stream_seq: 0,
        scratch_frame: Vec::with_capacity(4096),
        scratch_text: String::new(),
    }));
    let (out_meta, out_data) = {
        let st = shared.borrow();
        (Arc::clone(&st.out_meta), Arc::clone(&st.out_data))
    };

    let callbacks = Box::new(HttpUvCallbacks {
        shared: Rc::clone(&shared),
    });

    // SAFETY: `uv_loop` came from `napi_get_uv_event_loop` for this thread's environment just above.
    let (server, bound_port) = unsafe {
        match bound {
            BoundListener::Tcp(listener, port) => {
                UvServer::start_with_tls(uv_loop.cast(), listener, sock_cfg, tls_store, callbacks)
                    .map(|server| (server, port))
            }
            #[cfg(unix)]
            BoundListener::Unix(bound_unix) => UvServer::start_unix_with_tls(
                uv_loop.cast(),
                bound_unix,
                sock_cfg,
                tls_store,
                callbacks,
            )
            .map(|server| (server, 0)),
            #[cfg(unix)]
            BoundListener::Fd(fd) => UvServer::start_from_raw_fd_with_tls(
                uv_loop.cast(),
                fd,
                sock_cfg,
                tls_store,
                callbacks,
            ),
        }
    }
    .map_err(|e| {
        // SAFETY: `cb_ref` was created on `env` above and is not stored anywhere because startup failed.
        unsafe { sys::napi_delete_reference(env.raw(), cb_ref) };
        Error::new(Status::GenericFailure, e.to_string())
    })?;

    let closed = Rc::new(Cell::new(false));
    let cleanup_slot = Rc::new(Cell::new(std::ptr::null_mut()));
    let ctx_ptr = Box::into_raw(Box::new(EnvCleanupContext {
        server: server.clone(),
        shared: Rc::clone(&shared),
        closed: Rc::clone(&closed),
        cleanup_slot: Rc::clone(&cleanup_slot),
    }));
    let hook_status = {
        // SAFETY: `ctx_ptr` was allocated with `Box::into_raw` and is freed either by `on_env_cleanup` or `UvHttpServer::close`.
        unsafe { sys::napi_add_env_cleanup_hook(env.raw(), Some(on_env_cleanup), ctx_ptr.cast()) }
    };
    if hook_status == sys::Status::napi_ok {
        cleanup_slot.set(ctx_ptr);
    } else {
        // SAFETY: Hook registration failed, so we immediately reclaim `ctx_ptr` once.
        unsafe { drop(Box::from_raw(ctx_ptr)) };
    }

    Ok(UvHttpServer {
        port: bound_port,
        server,
        shared,
        out_meta,
        out_data,
        closed,
        cleanup_raw_env: env.raw(),
        cleanup_slot,
    })
}

