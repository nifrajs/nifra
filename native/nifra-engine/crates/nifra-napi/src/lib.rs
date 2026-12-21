// Legacy N-API C-FFI bridge crate; workspace enforces `unsafe_op_in_unsafe_fn` on all non-FFI
// and new UI crates.
#![allow(unsafe_op_in_unsafe_fn)]
//! Thin NAPI-RS bridge exposing Nifra's zero-hop `libuv` HTTP/1.1 server, zero-copy batched
//! shared-memory ABI, lazy header/body accessors, and streaming responses.

mod batch;
mod callbacks;
mod callbacks_data;
mod compress;
mod compression_work;
mod dispatch;
mod env_refs;
mod h1_send;
mod offline;
mod options;
mod pending;
mod server_connect;
mod server_create;
mod server_response;
mod server_ws;
mod slab;
mod ws_send;
use batch::{
    conn_has_pending, h2_header, has_batch_room, pack_h2_into_shared, pack_into_shared,
    pack_stream_head_into_shared, remove_h2_ws_stream,
};
use compress::{
    available_response, complete_compression, compression_plan, write_negotiated, write_response,
    CompressionJob, CompressionPlan, MAX_COMPRESSION_BYTES, MAX_COMPRESSION_JOBS,
};
use ws_send::{publish_ws_topic, send_ws_frame, SendWsOutcome};

pub use offline::{serve_echo_blocking, BatchBuffers, NifraEngine};
pub use options::{
    bind_shared_listener, dup_listener_fd, probe, BoundSharedListener, CompressionOptions,
    ConnectAcceptResult, EngineCapabilities, ProbeResult, TlsOptions, TlsSniEntry, UvServerOptions,
    WsDeflateOptions,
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
use nifra_http::h2::{H2Config, H2Conn, H2Event, HeaderStr, CLIENT_PREFACE, ERR_INTERNAL_ERROR};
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
pub(crate) use h1_send::{
    h1_send, h1_send_at, next_placeholder, park_behind_pending, refuse_request, MAX_PIPELINED,
};
pub(crate) use pending::{
    field_separator, header_from_head, joined_validated_headers, validated_header, ConnMetaSlot,
    ConnMetaTable, ConnectTunnel, H1Order, H1StreamBody, HeadStorage, Held, PendingCold,
    PendingReq, PendingSlab, TunnelLoc, MAX_HELD_BYTES, PENDING_CONNECT, PENDING_HTTP10,
};

const WS_CLOSE_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

pub(crate) use dispatch::{
    call_js_ws_drain, deliver_h1_body_stream, handle_h1_stream_body_error,
    invoke_on_batch_unlocked, negotiate_pending_encoding, notify_each, notify_tunnel_eof,
    unsubscribe_all_ws_topics, with_flat_header_pairs, with_tuple_header_pairs,
    ws_conn_id_for_socket, CompressionCfg, UvHttpShared, WsConnState, H2_WS_ID_BIT,
};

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
        self.impl_take_connect_head(req_id)
    }

    #[napi(catch_unwind)]
    pub fn accept_connect(
        &self,
        req_id: u32,
        status: Option<u16>,
        flat_headers: Option<Vec<String>>,
    ) -> Option<ConnectAcceptResult> {
        self.impl_accept_connect(req_id, status, flat_headers)
    }

    #[napi(catch_unwind)]
    pub fn tunnel_write(&self, tunnel_id: u32, chunk: Buffer) -> i32 {
        self.impl_tunnel_write(tunnel_id, chunk)
    }

    #[napi(catch_unwind)]
    pub fn tunnel_end(&self, tunnel_id: u32) -> bool {
        self.impl_tunnel_end(tunnel_id)
    }

    #[napi(catch_unwind)]
    pub fn tunnel_destroy(&self, tunnel_id: u32) -> bool {
        self.impl_tunnel_destroy(tunnel_id)
    }

    #[napi(catch_unwind)]
    pub fn tunnel_pause(&self, tunnel_id: u32) -> bool {
        self.impl_tunnel_pause(tunnel_id)
    }

    #[napi(catch_unwind)]
    pub fn tunnel_resume(&self, tunnel_id: u32) -> bool {
        self.impl_tunnel_resume(tunnel_id)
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
        self.impl_upgrade_to_web_socket(req_id, deflate_override)
    }

    #[napi(catch_unwind)]
    pub fn ws_send(&self, socket_id: u32, payload: Buffer, is_binary: bool) -> bool {
        self.impl_ws_send(socket_id, payload, is_binary)
    }

    #[napi(catch_unwind)]
    pub fn ws_send_text(&self, socket_id: u32, text: String) -> bool {
        self.impl_ws_send_text(socket_id, text)
    }

    #[napi(catch_unwind)]
    pub fn ws_send_batch(&self, socket_id: u32, messages: Vec<String>) -> u32 {
        self.impl_ws_send_batch(socket_id, messages)
    }

    #[napi(catch_unwind)]
    pub fn ws_get_buffered_amount(&self, socket_id: u32) -> u32 {
        self.impl_ws_get_buffered_amount(socket_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_cork_begin(&self, socket_id: u32) -> bool {
        self.impl_ws_cork_begin(socket_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_cork_end(&self, socket_id: u32) -> bool {
        self.impl_ws_cork_end(socket_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_subscribe(&self, socket_id: u32, topic: String) -> bool {
        self.impl_ws_subscribe(socket_id, topic)
    }

    #[napi(catch_unwind)]
    pub fn ws_unsubscribe(&self, socket_id: u32, topic: String) -> bool {
        self.impl_ws_unsubscribe(socket_id, topic)
    }

    #[napi(catch_unwind)]
    pub fn ws_publish(
        &self,
        topic: String,
        payload: Buffer,
        is_binary: bool,
        exclude_socket_id: Option<u32>,
    ) -> u32 {
        self.impl_ws_publish(topic, payload, is_binary, exclude_socket_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_publish_text(
        &self,
        topic: String,
        text: String,
        exclude_socket_id: Option<u32>,
    ) -> u32 {
        self.impl_ws_publish_text(topic, text, exclude_socket_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_close(&self, socket_id: u32, code: u16, reason: Option<String>) -> bool {
        self.impl_ws_close(socket_id, code, reason)
    }

    #[napi(catch_unwind)]
    pub fn ws_get_headers(&self, socket_id: u32) -> Vec<String> {
        self.impl_ws_get_headers(socket_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_get_query(&self, socket_id: u32) -> String {
        self.impl_ws_get_query(socket_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_get_remote_address(&self, socket_id: u32) -> Option<String> {
        self.impl_ws_get_remote_address(socket_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_get_peer_certificates(&self, socket_id: u32) -> Vec<Buffer> {
        self.impl_ws_get_peer_certificates(socket_id)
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

impl Drop for UvHttpServer {
    fn drop(&mut self) {
        self.close();
    }
}

pub use server_create::create_uv_server;
