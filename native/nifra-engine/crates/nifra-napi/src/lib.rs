// Legacy N-API C-FFI bridge crate; workspace enforces `unsafe_op_in_unsafe_fn` on all non-FFI
// and new UI crates.
#![allow(unsafe_op_in_unsafe_fn)]
//! Thin NAPI-RS bridge exposing Nifra's zero-hop `libuv` HTTP/1.1 server, zero-copy batched
//! shared-memory ABI, lazy header/body accessors, and streaming responses.

mod compression_work;

use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::rc::{Rc, Weak};
use std::sync::Arc;

use napi::bindgen_prelude::*;
use napi::{sys, NapiRaw, TypedArrayType};
use napi_derive::napi;

use nifra_http::abi::{IN_SLOT_U32S, OUT_SLOT_U32S};
use nifra_http::h2::{
    H2Config, H2Conn, H2Event, H2Request, HeaderStr, CLIENT_PREFACE, ERR_INTERNAL_ERROR,
};
use nifra_http::{
    awaits_continue, collect_headers_in_head, latin1_text, parse_http1, parse_http1_resume,
    validated_headers, write_block_response, write_buffered_response, write_chunk,
    write_chunk_terminator, write_close_delimited_head, write_stream_head, BatchPacker,
    ChunkResume, FastRoutes, H1BodyDecoder, ParseLimits, ParseStatus, ParsedStreamHead,
    PreparedTemplates,
};
use nifra_io::conn_slot;
use nifra_io::{bind_tcp_listener, detect_transport, run_mio_loop, ConnAction, SocketConfig};
#[cfg(unix)]
use nifra_io::{bind_unix_listener, BoundUnixSocket};

use nifra_io::uv::{UvCallbacks, UvServer, WriteResult};
use nifra_tls::{SniCertInput, TlsInput, TlsStore};
use nifra_ws::{
    compute_accept_key, negotiate_permessage_deflate, validate_upgrade_headers, write_close_frame,
    write_server_frame, write_upgrade_response_with_extensions, SharedCompressorPool, WsConfig,
    WsConn, WsDeflateConfig, WsEvent, OPCODE_BINARY, OPCODE_TEXT,
};

const DEFAULT_IN_SLOTS: usize = 256;
const DEFAULT_OUT_SLOTS: usize = 256;
const DEFAULT_IN_DATA_BYTES: usize = 2 * 1024 * 1024;
const DEFAULT_OUT_DATA_BYTES: usize = 2 * 1024 * 1024;

struct SharedSlab {
    ptr: *mut u8,
    len: usize,
    align: usize,
}

// The slab is memory shared with JS typed arrays, all on the event-loop thread: `Arc` only shares
// ownership with the external buffer's finalizer, and the `&mut` views below alias that memory by
// design - callers take one view at a time and never hold it across a call into JS.
impl SharedSlab {
    #[allow(clippy::arc_with_non_send_sync)] // Shared only on the single Node.js event-loop thread; `Arc` lets external JS buffers keep the slab alive
    fn new(len: usize, align: usize) -> Arc<Self> {
        #[allow(clippy::expect_used)] // sizes and alignments are engine constants
        // nifra-allow(noUnwrapOrExpectInProd): `len` and `align` are validated engine slab constants
        let layout = Layout::from_size_align(len, align).expect("valid slab layout");
        // SAFETY: `layout` has non-zero size and valid power-of-two alignment.
        let ptr = unsafe { alloc_zeroed(layout) };
        if ptr.is_null() {
            std::alloc::handle_alloc_error(layout);
        }
        Arc::new(Self { ptr, len, align })
    }

    #[inline]
    #[allow(clippy::mut_from_ref)] // Single-threaded slab interior mutability; callers guarantee exclusive access
    unsafe fn as_bytes_mut(&self) -> &mut [u8] {
        std::slice::from_raw_parts_mut(self.ptr, self.len)
    }

    #[inline]
    unsafe fn as_bytes(&self) -> &[u8] {
        std::slice::from_raw_parts(self.ptr, self.len)
    }

    #[inline]
    #[allow(clippy::mut_from_ref)] // Single-threaded slab interior mutability; callers guarantee exclusive access
    unsafe fn as_u32_mut(&self) -> &mut [u32] {
        std::slice::from_raw_parts_mut(self.ptr.cast::<u32>(), self.len / 4)
    }

    #[inline]
    unsafe fn as_u32(&self) -> &[u32] {
        std::slice::from_raw_parts(self.ptr.cast::<u32>(), self.len / 4)
    }
}

impl Drop for SharedSlab {
    fn drop(&mut self) {
        #[allow(clippy::expect_used)] // the layout `new` already built
        // nifra-allow(noUnwrapOrExpectInProd): matches the exact `Layout` already constructed in `SharedSlab::new`
        let layout = Layout::from_size_align(self.len, self.align).expect("valid slab layout");
        // SAFETY: `self.ptr` was allocated with `alloc_zeroed(layout)` and is no longer aliased in `Drop`.
        unsafe { dealloc(self.ptr, layout) };
    }
}

unsafe extern "C" fn finalize_shared_slab(
    _env: sys::napi_env,
    _finalize_data: *mut c_void,
    finalize_hint: *mut c_void,
) {
    if !finalize_hint.is_null() {
        drop(Arc::from_raw(finalize_hint as *const SharedSlab));
    }
}

fn external_buffer(env: &Env, slab: &Arc<SharedSlab>) -> Result<sys::napi_value> {
    let hint = Arc::into_raw(Arc::clone(slab)) as *mut c_void;
    let mut out = std::ptr::null_mut();
    // SAFETY: `slab.ptr` is valid for `slab.len` bytes and kept alive by `hint` until `finalize_shared_slab` runs.
    let status = unsafe {
        sys::napi_create_external_buffer(
            env.raw(),
            slab.len,
            slab.ptr.cast(),
            Some(finalize_shared_slab),
            hint,
            &mut out,
        )
    };
    if status != sys::Status::napi_ok {
        // SAFETY: Registration failed, so `finalize_shared_slab` will never run and we reclaim the `Arc` once.
        unsafe { drop(Arc::from_raw(hint as *const SharedSlab)) };
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_create_external_buffer failed: {status}"),
        ));
    }
    Ok(out)
}

fn external_u32_array(env: &Env, slab: &Arc<SharedSlab>) -> Result<sys::napi_value> {
    let hint = Arc::into_raw(Arc::clone(slab)) as *mut c_void;
    let mut ab = std::ptr::null_mut();
    // SAFETY: `slab.ptr` is valid for `slab.len` bytes and kept alive by `hint` until `finalize_shared_slab` runs.
    let status = unsafe {
        sys::napi_create_external_arraybuffer(
            env.raw(),
            slab.ptr.cast(),
            slab.len,
            Some(finalize_shared_slab),
            hint,
            &mut ab,
        )
    };
    if status != sys::Status::napi_ok {
        // SAFETY: Registration failed, so `finalize_shared_slab` will never run and we reclaim the `Arc` once.
        unsafe { drop(Arc::from_raw(hint as *const SharedSlab)) };
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_create_external_arraybuffer failed: {status}"),
        ));
    }
    let mut ta = std::ptr::null_mut();
    // SAFETY: `ab` is a valid `ArrayBuffer` of `slab.len` bytes on the current N-API env.
    let status = unsafe {
        sys::napi_create_typedarray(
            env.raw(),
            TypedArrayType::Uint32.into(),
            slab.len / 4,
            ab,
            0,
            &mut ta,
        )
    };
    if status != sys::Status::napi_ok {
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_create_typedarray failed: {status}"),
        ));
    }
    Ok(ta)
}

unsafe fn call_js(
    env: sys::napi_env,
    _receiver: sys::napi_value,
    callback: sys::napi_value,
    args: &[sys::napi_value],
) {
    // `napi_make_callback` wants an object receiver; the callbacks never read `this`.
    let mut receiver = std::ptr::null_mut();
    if sys::napi_get_global(env, &mut receiver) != sys::Status::napi_ok {
        return;
    }
    // `napi_make_callback`, not `napi_call_function`: it opens the callback scope that drains the
    // microtask and `process.nextTick` queues when the call returns. Called from a libuv callback with
    // no JS above it, a promise continuation would otherwise wait for the next unrelated wake-up.
    let status = sys::napi_make_callback(
        env,
        std::ptr::null_mut(),
        receiver,
        callback,
        args.len(),
        args.as_ptr(),
        std::ptr::null_mut(),
    );
    if status == sys::Status::napi_pending_exception {
        // There is no JS stack above the libuv callback to receive this exception.
        let mut exception = std::ptr::null_mut();
        if sys::napi_get_and_clear_last_exception(env, &mut exception) == sys::Status::napi_ok {
            let _ = sys::napi_fatal_exception(env, exception);
        }
    }
}

unsafe fn call_js_u32(raw_env: sys::napi_env, cb_ref: sys::napi_ref, value: u32) {
    if cb_ref.is_null() {
        return;
    }
    let mut scope = std::ptr::null_mut();
    if sys::napi_open_handle_scope(raw_env, &mut scope) != sys::Status::napi_ok {
        return;
    }
    let mut cb = std::ptr::null_mut();
    let mut arg0 = std::ptr::null_mut();
    if sys::napi_get_reference_value(raw_env, cb_ref, &mut cb) == sys::Status::napi_ok
        && sys::napi_create_uint32(raw_env, value, &mut arg0) == sys::Status::napi_ok
    {
        call_js(raw_env, std::ptr::null_mut(), cb, &[arg0]);
    }
    let _ = sys::napi_close_handle_scope(raw_env, scope);
}

#[inline(always)]
unsafe fn with_napi_callback_u32(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    id: u32,
    f: impl FnOnce(sys::napi_value, sys::napi_value, sys::napi_value),
) {
    if cb_ref.is_null() {
        return;
    }
    let mut scope = std::ptr::null_mut();
    if sys::napi_open_handle_scope(raw_env, &mut scope) != sys::Status::napi_ok {
        return;
    }
    let mut cb = std::ptr::null_mut();
    let mut undef = std::ptr::null_mut();
    let mut arg0 = std::ptr::null_mut();
    if sys::napi_get_reference_value(raw_env, cb_ref, &mut cb) == sys::Status::napi_ok
        && sys::napi_get_undefined(raw_env, &mut undef) == sys::Status::napi_ok
        && sys::napi_create_uint32(raw_env, id, &mut arg0) == sys::Status::napi_ok
    {
        f(undef, cb, arg0);
    }
    let _ = sys::napi_close_handle_scope(raw_env, scope);
}

unsafe fn call_js_ws_message(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    socket_id: u32,
    event: &WsEvent,
) {
    with_napi_callback_u32(raw_env, cb_ref, socket_id, |undef, cb, arg0| {
        let mut arg1 = std::ptr::null_mut();
        let ok_val = match event {
            WsEvent::Text(text) => {
                sys::napi_create_string_utf8(raw_env, text.as_ptr().cast(), text.len(), &mut arg1)
                    == sys::Status::napi_ok
            }
            WsEvent::Binary(bytes) => {
                let mut data_ptr = std::ptr::null_mut();
                if sys::napi_create_arraybuffer(raw_env, bytes.len(), &mut data_ptr, &mut arg1)
                    == sys::Status::napi_ok
                {
                    if !bytes.is_empty() && !data_ptr.is_null() {
                        std::ptr::copy_nonoverlapping(bytes.as_ptr(), data_ptr.cast(), bytes.len());
                    }
                    true
                } else {
                    false
                }
            }
            WsEvent::Close { .. } => false,
        };
        if ok_val {
            call_js(raw_env, undef, cb, &[arg0, arg1]);
        }
    });
}

unsafe fn call_js_ws_close(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    socket_id: u32,
    code: u16,
    reason: &str,
) {
    with_napi_callback_u32(raw_env, cb_ref, socket_id, |undef, cb, arg0| {
        let mut arg1 = std::ptr::null_mut();
        let mut arg2 = std::ptr::null_mut();
        if sys::napi_create_uint32(raw_env, code as u32, &mut arg1) == sys::Status::napi_ok
            && sys::napi_create_string_utf8(
                raw_env,
                reason.as_ptr().cast(),
                reason.len(),
                &mut arg2,
            ) == sys::Status::napi_ok
        {
            call_js(raw_env, undef, cb, &[arg0, arg1, arg2]);
        }
    });
}

unsafe fn call_js_req_body(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    req_id: u32,
    chunk: &[u8],
    end: bool,
) {
    with_napi_callback_u32(raw_env, cb_ref, req_id, |undef, cb, arg0| {
        let mut arg1 = std::ptr::null_mut();
        let mut arg2 = std::ptr::null_mut();
        let ok_buf = if chunk.is_empty() {
            sys::napi_get_null(raw_env, &mut arg1) == sys::Status::napi_ok
        } else {
            let mut ptr = std::ptr::null_mut();
            sys::napi_create_buffer_copy(
                raw_env,
                chunk.len(),
                chunk.as_ptr().cast(),
                &mut ptr,
                &mut arg1,
            ) == sys::Status::napi_ok
        };
        if ok_buf && sys::napi_get_boolean(raw_env, end, &mut arg2) == sys::Status::napi_ok {
            call_js(raw_env, undef, cb, &[arg0, arg1, arg2]);
        }
    });
}

unsafe fn call_js_connect_data(
    raw_env: sys::napi_env,
    cb_ref: sys::napi_ref,
    tunnel_id: u32,
    chunk: &[u8],
) {
    with_napi_callback_u32(raw_env, cb_ref, tunnel_id, |undef, cb, arg0| {
        let mut arg1 = std::ptr::null_mut();
        let mut ptr = std::ptr::null_mut();
        let buffer_status = if chunk.is_empty() {
            sys::napi_create_buffer(raw_env, 0, &mut ptr, &mut arg1)
        } else {
            sys::napi_create_buffer_copy(
                raw_env,
                chunk.len(),
                chunk.as_ptr().cast(),
                &mut ptr,
                &mut arg1,
            )
        };
        if buffer_status == sys::Status::napi_ok {
            call_js(raw_env, undef, cb, &[arg0, arg1]);
        }
    });
}

#[napi(object)]
pub struct ConnectAcceptResult {
    pub tunnel_id: u32,
    pub head: Buffer,
    pub peer_ended: bool,
}

#[napi(object)]
pub struct EngineCapabilities {
    pub http2: bool,
    pub tls_reload: bool,
    pub tls_sni: bool,
    pub websocket: bool,
    pub ws_pubsub: bool,
    pub ws_backpressure: bool,
    pub ws_over_http2: bool,
    pub static_routes: bool,
    pub param_routes: bool,
    pub batched_ring: bool,
    pub zero_hop_libuv: bool,
    pub tls: bool,
    pub tls_crl: bool,
    pub tls_policy: bool,
    pub mtls: bool,
    pub ws_per_message_deflate: bool,
    pub streaming_request_bodies: bool,
    pub response_compression: bool,
    pub unix_socket: bool,
    pub response_limits: bool,
    pub idle_spares_draining_response: bool,
    pub env_cleanup_hook: bool,
}

#[napi(object)]
pub struct ProbeResult {
    pub ok: bool,
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub transport: String,
    pub capabilities: EngineCapabilities,
}

#[napi(catch_unwind)]
pub fn probe() -> ProbeResult {
    ProbeResult {
        ok: true,
        version: env!("CARGO_PKG_VERSION").to_owned(),
        platform: std::env::consts::OS.to_owned(),
        arch: std::env::consts::ARCH.to_owned(),
        transport: detect_transport().as_str().to_owned(),
        capabilities: EngineCapabilities {
            http2: true,
            tls_reload: true,
            tls_sni: true,
            websocket: true,
            ws_pubsub: true,
            ws_backpressure: true,
            ws_over_http2: true,
            static_routes: true,
            param_routes: true,
            batched_ring: true,
            zero_hop_libuv: true,
            tls: true,
            tls_crl: true,
            tls_policy: true,
            mtls: true,
            ws_per_message_deflate: true,
            streaming_request_bodies: true,
            response_compression: true,
            unix_socket: cfg!(unix),
            response_limits: true,
            idle_spares_draining_response: true,
            env_cleanup_hook: true,
        },
    }
}

#[napi(object)]
pub struct BoundSharedListener {
    pub fd: i32,
    pub port: u32,
}

/// Bind a non-blocking TCP listener socket without registering an accept loop on `uv_loop`,
/// for passing a primary-owned listener across cluster workers over IPC.
#[napi(catch_unwind)]
pub fn bind_shared_listener(
    host: Option<String>,
    port: u32,
    backlog: Option<u32>,
) -> Result<BoundSharedListener> {
    if port > u16::MAX as u32 {
        return Err(napi::Error::new(
            Status::InvalidArg,
            format!("invalid listener port {port}"),
        ));
    }
    #[cfg(unix)]
    {
        use std::os::fd::IntoRawFd;
        let mut cfg = SocketConfig::default();
        if let Some(backlog) = backlog {
            cfg.backlog = backlog.clamp(1, i32::MAX as u32) as i32;
        }
        let host = host.as_deref().unwrap_or("127.0.0.1");
        let (listener, addr) = bind_tcp_listener(host, port as u16, cfg)
            .map_err(|err| napi::Error::new(Status::GenericFailure, err.to_string()))?;
        let fd = listener.into_raw_fd();
        Ok(BoundSharedListener {
            fd,
            port: u32::from(addr.port()),
        })
    }
    #[cfg(not(unix))]
    {
        let _ = (host, backlog);
        Err(napi::Error::new(
            Status::GenericFailure,
            "shared listener descriptor binding is unsupported on this platform",
        ))
    }
}

/// Duplicate a listener descriptor (`F_DUPFD_CLOEXEC`) so IPC wrappers can be closed immediately.
#[napi(catch_unwind)]
pub fn dup_listener_fd(fd: i32) -> Result<i32> {
    #[cfg(unix)]
    {
        use std::os::fd::IntoRawFd;
        let duped = nifra_io::sys::dup_listener_sock(fd)
            .map_err(|err| napi::Error::new(Status::GenericFailure, err.to_string()))?;
        Ok(duped.into_raw_fd())
    }
    #[cfg(not(unix))]
    {
        let _ = fd;
        Err(napi::Error::new(
            Status::GenericFailure,
            "shared listener descriptor duplication is unsupported on this platform",
        ))
    }
}

#[napi(object)]
pub struct TlsSniEntry {
    pub server_name: String,
    pub cert: Option<String>,
    pub key: Option<String>,
    pub cert_file_name: Option<String>,
    pub key_file_name: Option<String>,
}

#[napi(object)]
pub struct TlsOptions {
    pub cert: Option<String>,
    pub key: Option<String>,
    pub cert_file_name: Option<String>,
    pub key_file_name: Option<String>,
    pub ca: Option<String>,
    pub ca_file_name: Option<String>,
    pub crl: Option<String>,
    pub crl_file_name: Option<String>,
    pub request_cert: Option<bool>,
    pub reject_unauthorized: Option<bool>,
    pub min_version: Option<String>,
    pub max_version: Option<String>,
    pub ciphers: Option<String>,
    pub ciphersuites: Option<String>,
    pub ecdh_curve: Option<String>,
    pub server_names: Option<Vec<TlsSniEntry>>,
    pub ticket_keys: Option<Buffer>,
}

fn to_sni_input(entry: &TlsSniEntry) -> SniCertInput {
    SniCertInput {
        server_name: entry.server_name.clone(),
        cert_pem: entry.cert.as_ref().map(|s| s.as_bytes().to_vec()),
        key_pem: entry.key.as_ref().map(|s| s.as_bytes().to_vec()),
        cert_file: entry.cert_file_name.clone(),
        key_file: entry.key_file_name.clone(),
    }
}

fn to_tls_input(opts: &TlsOptions, http2_enabled: bool) -> TlsInput {
    let alpn_protocols = if http2_enabled {
        vec![b"h2".to_vec(), b"http/1.1".to_vec()]
    } else {
        vec![b"http/1.1".to_vec()]
    };
    let request_cert = opts.request_cert.unwrap_or(false);
    TlsInput {
        cert_pem: opts.cert.as_ref().map(|s| s.as_bytes().to_vec()),
        key_pem: opts.key.as_ref().map(|s| s.as_bytes().to_vec()),
        cert_file: opts.cert_file_name.clone(),
        key_file: opts.key_file_name.clone(),
        ca_pem: opts.ca.as_ref().map(|s| s.as_bytes().to_vec()),
        ca_file: opts.ca_file_name.clone(),
        crl_pem: opts.crl.as_ref().map(|s| s.as_bytes().to_vec()),
        crl_file: opts.crl_file_name.clone(),
        request_cert,
        reject_unauthorized: opts.reject_unauthorized.unwrap_or(request_cert),
        min_version: opts.min_version.clone(),
        max_version: opts.max_version.clone(),
        ciphers: opts.ciphers.clone(),
        ciphersuites: opts.ciphersuites.clone(),
        ecdh_curve: opts.ecdh_curve.clone(),
        alpn_protocols,
        sni_certs: opts
            .server_names
            .as_ref()
            .map(|entries| entries.iter().map(to_sni_input).collect())
            .unwrap_or_default(),
        ticket_keys: opts.ticket_keys.as_ref().map(|b| b.as_ref().to_vec()),
    }
}

#[napi(object)]
pub struct WsDeflateOptions {
    pub enabled: Option<bool>,
    pub server_no_context_takeover: Option<bool>,
    pub client_no_context_takeover: Option<bool>,
    pub server_max_window_bits: Option<u32>,
    pub client_max_window_bits: Option<u32>,
    pub threshold: Option<u32>,
    pub max_decompressed_size: Option<u32>,
    pub level: Option<u32>,
    pub shared_compressor: Option<bool>,
}

#[napi(object)]
pub struct CompressionOptions {
    pub enabled: Option<bool>,
    pub zstd: Option<bool>,
    pub brotli: Option<bool>,
    pub gzip: Option<bool>,
    pub deflate: Option<bool>,
    pub min_bytes: Option<u32>,
}

#[napi(object)]
pub struct UvServerOptions {
    pub max_body_size: Option<u32>,
    pub oversize_window: Option<u32>,
    pub max_header_bytes: Option<u32>,
    pub max_headers: Option<u32>,
    pub max_uri_size: Option<u32>,
    pub max_pending_bytes: Option<u32>,
    pub idle_timeout_ms: Option<u32>,
    pub response_timeout_ms: Option<u32>,
    pub response_backpressure_limit: Option<u32>,
    pub backlog: Option<u32>,
    pub max_connections: Option<u32>,
    pub request_timeout_ms: Option<u32>,
    pub headers_timeout_ms: Option<u32>,
    pub ws_max_message_size: Option<u32>,
    pub ws_max_lifetime_ms: Option<u32>,
    pub ws_max_backpressure: Option<u32>,
    pub ws_close_on_backpressure_limit: Option<bool>,
    pub ws_deflate: Option<WsDeflateOptions>,
    pub http2: Option<bool>,
    pub http2_max_concurrent_streams: Option<u32>,
    pub http2_initial_window_size: Option<u32>,
    pub http2_connection_window_size: Option<u32>,
    pub http2_max_frame_size: Option<u32>,
    pub http2_header_table_size: Option<u32>,
    pub http2_max_send_buffer: Option<u32>,
    pub http2_ping_interval_ms: Option<u32>,
    pub http2_ping_timeout_ms: Option<u32>,
    pub stream_request_bodies: Option<bool>,
    pub compression: Option<CompressionOptions>,
    pub unix_path: Option<String>,
    pub listener_fd: Option<i32>,
    pub reuse_port: Option<bool>,
    pub tls: Option<TlsOptions>,
}

enum HeadStorage {
    Empty,
    /// Zero-alloc slice into `UvHttpShared::batch_heads` for the duration of the current batch.
    /// Automatically promoted to `Owned` if the request remains in-flight after `onBatch` returns.
    BatchSlice {
        off: u32,
        len: u32,
    },
    Owned(Box<[u8]>),
}

impl HeadStorage {
    #[inline]
    fn as_bytes<'a>(&'a self, arena: &'a [u8]) -> &'a [u8] {
        match self {
            Self::Empty => &[],
            Self::BatchSlice { off, len } => {
                let start = *off as usize;
                let end = start + (*len as usize);
                arena.get(start..end).unwrap_or(&[])
            }
            Self::Owned(b) => b,
        }
    }

    fn into_owned(self, arena: &[u8]) -> Box<[u8]> {
        match self {
            Self::Empty => Box::new([]),
            Self::BatchSlice { off, len } => {
                let start = off as usize;
                let end = start + (len as usize);
                arena.get(start..end).unwrap_or(&[]).into()
            }
            Self::Owned(b) => b,
        }
    }
}

const PENDING_KEEP_ALIVE: u8 = 1 << 0;
const PENDING_STREAMING: u8 = 1 << 1;
const PENDING_CHUNKED: u8 = 1 << 2;
const PENDING_H2: u8 = 1 << 3;
/// The request was HTTP/1.0, which has no chunked framing to answer with.
const PENDING_HTTP10: u8 = 1 << 4;
const PENDING_CONNECT: u8 = 1 << 5;

#[derive(Default)]
struct PendingCold {
    compression_ticket: u64,
    parsed_head: OnceCell<Vec<String>>,
    custom_method: Option<Box<str>>,
    h2_stream_id: Option<u32>,
    h2_headers: Option<Vec<(HeaderStr, HeaderStr)>>,
    trailers: Option<Vec<(String, String)>>,
    query: Option<Box<str>>,
    body: Option<Vec<u8>>,
    connect_peer_ended: bool,
}

struct PendingReq {
    conn_id: u32,
    prev_on_conn: u32,
    next_on_conn: u32,
    stream_token: u64,
    flags: u8,
    raw_head: HeadStorage,
    cold: Option<Box<PendingCold>>,
}

impl PendingReq {
    #[inline]
    fn new(
        conn_id: u32,
        keep_alive: bool,
        raw_head: HeadStorage,
        cold: Option<Box<PendingCold>>,
    ) -> Self {
        let mut flags = if keep_alive { PENDING_KEEP_ALIVE } else { 0 };
        if cold.as_ref().is_some_and(|c| c.h2_stream_id.is_some()) {
            flags |= PENDING_H2;
        }
        Self {
            conn_id,
            prev_on_conn: 0,
            next_on_conn: 0,
            stream_token: 0,
            flags,
            raw_head,
            cold,
        }
    }

    #[inline]
    fn keep_alive(&self) -> bool {
        (self.flags & PENDING_KEEP_ALIVE) != 0
    }

    /// A streamed HTTP/1.0 response of unknown length ends where the connection does.
    fn close_delimits(&mut self) {
        self.flags &= !PENDING_KEEP_ALIVE;
    }

    #[inline]
    fn streaming(&self) -> bool {
        (self.flags & PENDING_STREAMING) != 0
    }

    #[inline]
    fn set_streaming(&mut self) {
        self.flags |= PENDING_STREAMING;
    }

    #[inline]
    fn chunked(&self) -> bool {
        (self.flags & PENDING_CHUNKED) != 0
    }

    #[inline]
    fn set_chunked(&mut self, chunked: bool) {
        if chunked {
            self.flags |= PENDING_CHUNKED;
        } else {
            self.flags &= !PENDING_CHUNKED;
        }
    }

    #[inline]
    fn h2_stream_id(&self) -> Option<u32> {
        if (self.flags & PENDING_H2) == 0 {
            return None;
        }
        self.cold.as_ref().and_then(|c| c.h2_stream_id)
    }

    #[inline]
    fn is_connect(&self) -> bool {
        (self.flags & PENDING_CONNECT) != 0
    }

    #[inline]
    fn h2_headers(&self) -> Option<&Vec<(HeaderStr, HeaderStr)>> {
        self.cold.as_ref().and_then(|c| c.h2_headers.as_ref())
    }

    #[inline]
    fn custom_method(&self) -> Option<&str> {
        self.cold.as_ref().and_then(|c| c.custom_method.as_deref())
    }

    fn parsed_head(&mut self, arena: &[u8]) -> &[String] {
        let raw = &self.raw_head;
        let cold = self.cold.get_or_insert_with(Default::default);
        cold.parsed_head
            .get_or_init(|| collect_validated_headers(raw.as_bytes(arena)))
    }
}

fn collect_validated_headers(head: &[u8]) -> Vec<String> {
    validated_headers(head)
        .flat_map(|(name, value)| {
            [
                latin1_text(name).to_ascii_lowercase(),
                latin1_text(value).into_owned(),
            ]
        })
        .collect()
}

/// Every validated field as `name\nvalue\nname\nvalue...`, names lowercased. A validated field holds no
/// LF, so one string crosses the boundary where a `Vec<String>` makes a JS string per element.
fn joined_validated_headers(head: &[u8]) -> String {
    let mut out = String::with_capacity(head.len());
    for (name, value) in validated_headers(head) {
        if !out.is_empty() {
            out.push('\n');
        }
        out.extend(name.iter().map(|b| b.to_ascii_lowercase() as char));
        out.push('\n');
        out.push_str(&latin1_text(value));
    }
    out
}

fn validated_header(head: &[u8], name: &str) -> Option<String> {
    let mut values = validated_headers(head)
        .filter(|(key, _)| key.eq_ignore_ascii_case(name.as_bytes()))
        .map(|(_, value)| latin1_text(value));
    let mut value = values.next()?.into_owned();
    if !name.eq_ignore_ascii_case("content-type") {
        for next in values {
            value.push_str(field_separator(name));
            value.push_str(&next);
        }
    }
    Some(value)
}

/// What joins a repeated field: cookie pairs split on `;` (RFC 9113 section 8.2.3), the rest on `,`.
fn field_separator(name: &str) -> &'static str {
    if name.eq_ignore_ascii_case("cookie") {
        "; "
    } else {
        ", "
    }
}

type ClearedConn = (
    Option<Box<WsConnState>>,
    Vec<(u32, Box<WsConnState>)>,
    Vec<u32>,
);

fn header_from_head(fields: &[String], name: &str) -> Option<String> {
    let mut values = fields
        .as_chunks::<2>()
        .0
        .iter()
        .filter(|pair| pair[0].eq_ignore_ascii_case(name))
        .map(|pair| pair[1].as_str());
    let mut value = values.next()?.to_owned();
    if !name.eq_ignore_ascii_case("content-type") {
        for next in values {
            value.push_str(field_separator(name));
            value.push_str(next);
        }
    }
    Some(value)
}

/// One response that is waiting its turn behind an earlier request on the same connection.
#[derive(Default)]
struct Held {
    bytes: Vec<u8>,
    done: bool,
    keep_alive: bool,
}

/// The requests an HTTP/1.1 connection owes responses to, in the order they must be answered.
///
/// A handler can finish out of order (async, or a native route next to a JS one), but a client matches
/// responses to requests by position, so an answer that finishes early waits in `held`.
#[derive(Default)]
struct H1Order {
    queue: VecDeque<u32>,
    held: HashMap<u32, Held>,
    held_bytes: usize,
}

/// O(1) direct-indexed per-connection metadata indexed by `nifra_io::conn_slot(conn_id)`.
/// Keeps non-pipelined HTTP/1.1 keep-alive requests completely free of heap allocations and hashing.
struct H1StreamBody {
    req_id: u32,
    token: u64,
    decoder: H1BodyDecoder,
    /// The request ends its connection: nothing after its body is another request.
    last: bool,
    /// When the head was dispatched: the request deadline for a body still arriving.
    started: std::time::Instant,
}

#[derive(Default)]
struct ConnectTunnel {
    id: u32,
    peer_ended: bool,
    local_ended: bool,
    waiting_window: bool,
    waiting_socket: bool,
}

#[derive(Clone, Copy)]
enum TunnelLoc {
    H1 { conn_id: u32 },
    H2 { conn_id: u32, stream_id: u32 },
}

#[derive(Default)]
struct ConnMetaSlot {
    gen_id: u32,
    pending_head: u32,
    h1_head: u32,
    h1_overflow: Option<Box<H1Order>>,
    chunk_resume: Option<Box<ChunkResume>>,
    h1_body_stream: Option<H1StreamBody>,
    h1_connect_pending: bool,
    h1_connect_req_id: u32,
    h1_connect_head: Vec<u8>,
    h1_tunnel: Option<ConnectTunnel>,
    ws: Option<Box<WsConnState>>,
    h2: Option<Box<H2Conn>>,
    h2_ws: HashMap<u32, (u32, Box<WsConnState>)>,
    h2_tunnels: HashMap<u32, ConnectTunnel>,
    /// A terminal parse error is queued behind earlier answers: whatever the peer sends next is dropped.
    refuse_input: bool,
    /// The request being received was already looked at for `Expect: 100-continue`.
    continue_checked: bool,
}

impl ConnMetaSlot {
    #[inline(always)]
    fn is_special_mode(&self) -> bool {
        self.refuse_input
            || self.ws.is_some()
            || self.h1_tunnel.is_some()
            || self.h1_connect_pending
            || self.h2.is_some()
            || self.h1_body_stream.is_some()
    }

    #[inline]
    fn clear_for(&mut self, new_gen_id: u32) {
        self.gen_id = new_gen_id;
        self.pending_head = 0;
        self.h1_head = 0;
        self.h1_overflow = None;
        self.chunk_resume = None;
        self.h1_body_stream = None;
        self.h1_connect_pending = false;
        self.h1_connect_req_id = 0;
        self.h1_connect_head.clear();
        self.h1_tunnel = None;
        self.ws = None;
        self.h2 = None;
        self.h2_ws.clear();
        self.h2_tunnels.clear();
        self.refuse_input = false;
        self.continue_checked = false;
    }

    fn take_tunnel_ids(&mut self) -> Vec<u32> {
        let mut tunnels: Vec<_> = self.h2_tunnels.drain().map(|(_, t)| t.id).collect();
        if let Some(tunnel) = self.h1_tunnel.take() {
            tunnels.push(tunnel.id);
        }
        tunnels
    }

    /// An open WebSocket that has not sent its Close.
    fn ws_sendable(&self) -> bool {
        self.ws.as_ref().is_some_and(|ws| !ws.conn.close_sent())
    }

    #[inline]
    fn has_h1_pending(&self) -> bool {
        self.h1_head != 0
            || self
                .h1_overflow
                .as_ref()
                .is_some_and(|o| !o.queue.is_empty())
    }

    #[inline]
    fn h1_len(&self) -> usize {
        if let Some(ref o) = self.h1_overflow {
            o.queue.len()
        } else if self.h1_head != 0 {
            1
        } else {
            0
        }
    }

    #[inline]
    fn push_h1(&mut self, req_id: u32) {
        if let Some(ref mut order) = self.h1_overflow {
            order.queue.push_back(req_id);
        } else if self.h1_head == 0 {
            self.h1_head = req_id;
        } else {
            let mut order = Box::new(H1Order::default());
            order.queue.push_back(self.h1_head);
            order.queue.push_back(req_id);
            self.h1_head = 0;
            self.h1_overflow = Some(order);
        }
    }
}

#[derive(Default)]
struct ConnMetaTable {
    slots: Vec<ConnMetaSlot>,
    // A driver can reuse a connection slot before delivering its old disconnect callback.
    retired_pending: HashMap<u32, u32>,
    retired_tunnels: HashMap<u32, Vec<u32>>,
}

impl ConnMetaTable {
    fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
            retired_pending: HashMap::new(),
            retired_tunnels: HashMap::new(),
        }
    }

    #[inline]
    fn ensure(&mut self, conn_id: u32) -> &mut ConnMetaSlot {
        let idx = conn_slot(conn_id);
        if idx >= self.slots.len() {
            self.slots.resize_with(idx + 1, ConnMetaSlot::default);
        }
        let slot = &mut self.slots[idx];
        if slot.gen_id != conn_id {
            if slot.pending_head != 0 {
                self.retired_pending.insert(slot.gen_id, slot.pending_head);
            }
            if slot.h1_tunnel.is_some() || !slot.h2_tunnels.is_empty() {
                self.retired_tunnels
                    .insert(slot.gen_id, slot.take_tunnel_ids());
            }
            slot.clear_for(conn_id);
        }
        slot
    }

    #[inline]
    fn get(&self, conn_id: u32) -> Option<&ConnMetaSlot> {
        let slot = self.slots.get(conn_slot(conn_id))?;
        (slot.gen_id == conn_id).then_some(slot)
    }

    #[inline]
    fn get_mut(&mut self, conn_id: u32) -> Option<&mut ConnMetaSlot> {
        let slot = self.slots.get_mut(conn_slot(conn_id))?;
        (slot.gen_id == conn_id).then_some(slot)
    }

    fn pending_head(&self, conn_id: u32) -> u32 {
        match self.get(conn_id) {
            Some(slot) => slot.pending_head,
            None => self.retired_pending.get(&conn_id).copied().unwrap_or(0),
        }
    }

    fn set_pending_head_and_clear_h1(
        &mut self,
        conn_id: u32,
        head: u32,
        clear_h1_req_id: Option<u32>,
    ) -> bool {
        if let Some(slot) = self.get_mut(conn_id) {
            slot.pending_head = head;
            if clear_h1_req_id == Some(slot.h1_head)
                && slot.h1_head != 0
                && slot.h1_overflow.is_none()
            {
                slot.h1_head = 0;
                return true;
            }
        } else if head == 0 {
            self.retired_pending.remove(&conn_id);
        } else {
            self.retired_pending.insert(conn_id, head);
        }
        false
    }

    fn clear_conn(&mut self, conn_id: u32) -> ClearedConn {
        let Some(slot) = self.slots.get_mut(conn_slot(conn_id)) else {
            return (None, Vec::new(), Vec::new());
        };
        if slot.gen_id != conn_id {
            return (
                None,
                Vec::new(),
                self.retired_tunnels.remove(&conn_id).unwrap_or_default(),
            );
        }
        slot.gen_id = 0;
        slot.pending_head = 0;
        slot.h1_head = 0;
        slot.h1_overflow = None;
        slot.chunk_resume = None;
        slot.h1_body_stream = None;
        slot.h1_connect_pending = false;
        slot.h1_connect_req_id = 0;
        slot.h1_connect_head.clear();
        slot.h2 = None;
        let h2_ws: Vec<(u32, Box<WsConnState>)> = slot.h2_ws.drain().map(|(_, v)| v).collect();
        let tunnels = slot.take_tunnel_ids();
        (slot.ws.take(), h2_ws, tunnels)
    }

    fn clear_all(&mut self) {
        self.slots.clear();
        self.retired_pending.clear();
        self.retired_tunnels.clear();
    }
}

/// Most bytes one connection may park behind an unanswered earlier request before it is closed.
const MAX_HELD_BYTES: usize = 8 * 1024 * 1024;
/// How long a server-initiated WebSocket close waits for the peer's Close before the socket is cut.
const WS_CLOSE_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// Most unanswered pipelined requests one HTTP/1.1 connection may have in flight.
const MAX_PIPELINED: usize = 1024;

/// Write to an HTTP/1.1 connection. While the connection is inside `on_data`, `write_to_conn` parks
/// the bytes and appends them after what the handler already queued.
#[inline]
fn h1_write(
    server: &UvServer,
    _st: &mut UvHttpShared,
    conn_id: u32,
    bytes: &[u8],
    close: bool,
) -> WriteResult {
    server.write_to_conn(conn_id, bytes, close)
}

/// Send `bytes` of request `req_id`'s HTTP/1.1 response in request order. `finish` marks the response
/// complete; `keep_alive` is the request's own keep-alive. Returns `Closed` once the socket is gone.
#[allow(clippy::too_many_arguments)] // Hot-path HTTP/1.1 response sender; avoids wrapping disjoint borrow arguments per flush
fn h1_send(
    server: &UvServer,
    st: &mut UvHttpShared,
    conn_id: u32,
    req_id: u32,
    bytes: &[u8],
    finish: bool,
    keep_alive: bool,
) -> WriteResult {
    h1_send_at(server, st, conn_id, req_id, bytes, finish, keep_alive, None)
}

// nifra-allow(unjustifiedAllow): one more argument than `h1_send`, the batch clock; a parameter struct would add a copy per reply
#[allow(clippy::too_many_arguments)]
fn h1_send_at(
    server: &UvServer,
    st: &mut UvHttpShared,
    conn_id: u32,
    req_id: u32,
    bytes: &[u8],
    finish: bool,
    keep_alive: bool,
    now: Option<std::time::Instant>,
) -> WriteResult {
    let mut taken_order = {
        let Some(slot) = st.conn_meta.get_mut(conn_id) else {
            return server.write_to_conn_h1_at(conn_id, bytes, finish && !keep_alive, finish, now);
        };
        if let Some(order) = slot.h1_overflow.take() {
            order
        } else if slot.h1_head == req_id {
            if finish {
                slot.h1_head = 0;
                return server.write_to_conn_h1_at(conn_id, bytes, !keep_alive, true, now);
            }
            return server.write_to_conn(conn_id, bytes, false);
        } else {
            return server.write_to_conn_h1_at(conn_id, bytes, finish && !keep_alive, finish, now);
        }
    };

    let ended = finish && server.has_read_ended(conn_id);
    let result = 'send: {
        if taken_order.queue.front() != Some(&req_id) {
            if !taken_order.queue.contains(&req_id) {
                break 'send h1_write(server, st, conn_id, bytes, finish && (!keep_alive || ended));
            }
            let held = taken_order.held.entry(req_id).or_default();
            held.bytes.extend_from_slice(bytes);
            held.done |= finish;
            held.keep_alive = keep_alive;
            taken_order.held_bytes += bytes.len();
            if finish {
                // The request id returns to the slab now: the queue keeps the answer under its own.
                let own = next_placeholder(st);
                if let Some(held) = taken_order.held.remove(&req_id) {
                    taken_order.held.insert(own, held);
                }
                if let Some(id) = taken_order.queue.iter_mut().find(|id| **id == req_id) {
                    *id = own;
                }
            }
            if taken_order.held_bytes > st.max_held_bytes {
                server.close_conn(conn_id);
                return WriteResult::Closed;
            }
            break 'send WriteResult::Written;
        }
        if finish {
            taken_order.queue.pop_front();
        }
        let close = finish && (!keep_alive || (ended && taken_order.queue.is_empty()));
        let mut result = h1_write(server, st, conn_id, bytes, close);
        if finish && !close {
            // Answers that finished (or started) while this one held the socket go out now.
            while result != WriteResult::Closed {
                let Some(&next) = taken_order.queue.front() else {
                    break;
                };
                let Some(held) = taken_order.held.get_mut(&next) else {
                    break;
                };
                let chunk = std::mem::take(&mut held.bytes);
                taken_order.held_bytes -= chunk.len();
                if !held.done {
                    // It is the head now: what it has so far goes out, the rest streams live.
                    if !chunk.is_empty() {
                        result = h1_write(server, st, conn_id, &chunk, false);
                    }
                    break;
                }
                let keep = held.keep_alive;
                taken_order.held.remove(&next);
                taken_order.queue.pop_front();
                let close = !keep || (ended && taken_order.queue.is_empty());
                result = h1_write(server, st, conn_id, &chunk, close);
                if close {
                    break;
                }
            }
        }
        result
    };
    if result != WriteResult::Closed && !taken_order.queue.is_empty() {
        if let Some(slot) = st.conn_meta.get_mut(conn_id) {
            slot.h1_overflow = Some(taken_order);
        }
    }
    result
}

/// Set on every queued-answer id: slab ids count the requests in flight and never reach it.
const PLACEHOLDER_BIT: u32 = 1 << 31;

/// An id for a queued answer that no request owns.
fn next_placeholder(st: &mut UvHttpShared) -> u32 {
    st.placeholder_seq = st.placeholder_seq.wrapping_add(1);
    PLACEHOLDER_BIT | st.placeholder_seq
}

/// Queue a finished answer behind the connection's earlier unanswered requests, so it leaves in
/// request order. Returns `true` when more than `MAX_HELD_BYTES` now wait on this connection.
fn park_behind_pending(
    st: &mut UvHttpShared,
    conn_id: u32,
    frame: Vec<u8>,
    keep_alive: bool,
) -> bool {
    let id = next_placeholder(st);
    let slot = st.conn_meta.ensure(conn_id);
    if slot.h1_overflow.is_none() {
        let mut order = Box::new(H1Order::default());
        if slot.h1_head != 0 {
            order.queue.push_back(slot.h1_head);
            slot.h1_head = 0;
        }
        slot.h1_overflow = Some(order);
    }
    let Some(order) = slot.h1_overflow.as_deref_mut() else {
        return false;
    };
    order.queue.push_back(id);
    order.held_bytes += frame.len();
    let over = order.held_bytes > st.max_held_bytes;
    order.held.insert(
        id,
        Held {
            bytes: frame,
            done: true,
            keep_alive,
        },
    );
    over
}

/// Answer a request the parser refused and end the connection. A request still being handled on the
/// connection owns the next bytes the client reads, so the error waits its turn behind it.
fn refuse_request(
    st: &mut UvHttpShared,
    conn_id: u32,
    template: u32,
    body: &[u8],
    write_buf: &mut Vec<u8>,
    consumed: usize,
) -> ConnAction {
    if st
        .conn_meta
        .get(conn_id)
        .is_some_and(|s| s.has_h1_pending())
    {
        let mut frame = Vec::new();
        st.templates.write_prepared(template, body, &mut frame);
        if park_behind_pending(st, conn_id, frame, false) {
            return ConnAction::CloseNow;
        }
        st.conn_meta.ensure(conn_id).refuse_input = true;
        return ConnAction::Continue { consumed };
    }
    st.templates.write_prepared(template, body, write_buf);
    // What the peer sends from here on is not another request.
    st.conn_meta.ensure(conn_id).refuse_input = true;
    ConnAction::Refuse { consumed }
}

/// Direct-indexed O(1) free-list slab replacing `HashMap<u32, PendingReq>` on the hot path.
struct PendingSlab {
    slots: Vec<Option<PendingReq>>,
    free: Vec<u32>,
}

impl PendingSlab {
    fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
            free: Vec::with_capacity(cap),
        }
    }

    #[cfg(test)]
    fn is_empty(&self) -> bool {
        self.slots.len() == self.free.len()
    }

    #[inline]
    fn insert(&mut self, conn_meta: &mut ConnMetaTable, mut req: PendingReq) -> u32 {
        let slot = conn_meta.ensure(req.conn_id);
        req.next_on_conn = slot.pending_head;
        let id = if let Some(idx) = self.free.pop() {
            self.slots[idx as usize] = Some(req);
            idx + 1
        } else {
            let idx = self.slots.len() as u32;
            self.slots.push(Some(req));
            idx + 1
        };
        if let Some(previous_head) = self.get_mut(slot.pending_head) {
            previous_head.prev_on_conn = id;
        }
        slot.pending_head = id;
        id
    }

    #[inline]
    fn get(&self, id: u32) -> Option<&PendingReq> {
        if id == 0 {
            return None;
        }
        self.slots.get((id - 1) as usize)?.as_ref()
    }

    #[inline]
    fn get_mut(&mut self, id: u32) -> Option<&mut PendingReq> {
        if id == 0 {
            return None;
        }
        self.slots.get_mut((id - 1) as usize)?.as_mut()
    }

    #[inline]
    fn remove(&mut self, conn_meta: &mut ConnMetaTable, id: u32) -> Option<PendingReq> {
        self.remove_with_h1_head(conn_meta, id, false)
            .map(|(v, _)| v)
    }

    /// Remove `id` and, when `clear_h1_head` is true, also clear `slot.h1_head` in the same
    /// `conn_meta` lookup when this request is the sole in-flight HTTP/1.1 head on its connection.
    #[inline]
    fn remove_with_h1_head(
        &mut self,
        conn_meta: &mut ConnMetaTable,
        id: u32,
        clear_h1_head: bool,
    ) -> Option<(PendingReq, bool)> {
        if id == 0 {
            return None;
        }
        let idx = (id - 1) as usize;
        let slot = self.slots.get_mut(idx)?;
        let val = slot.take()?;
        let clear_h1 = (clear_h1_head && val.h2_stream_id().is_none()).then_some(id);
        let direct_h1 = if let Some(prev) = self.get_mut(val.prev_on_conn) {
            prev.next_on_conn = val.next_on_conn;
            clear_h1.is_some_and(|req_id| {
                conn_meta.get_mut(val.conn_id).is_some_and(|meta| {
                    if meta.h1_overflow.is_none() && meta.h1_head == req_id {
                        meta.h1_head = 0;
                        true
                    } else {
                        false
                    }
                })
            })
        } else {
            conn_meta.set_pending_head_and_clear_h1(val.conn_id, val.next_on_conn, clear_h1)
        };
        if let Some(next) = self.get_mut(val.next_on_conn) {
            next.prev_on_conn = val.prev_on_conn;
        }
        self.free.push(idx as u32);
        Some((val, direct_h1))
    }

    fn remove_connection(&mut self, conn_meta: &mut ConnMetaTable, conn_id: u32) -> Vec<u32> {
        let mut ids = Vec::new();
        let mut id = conn_meta.pending_head(conn_id);
        while let Some(req) = self.remove(conn_meta, id) {
            ids.push(id);
            id = req.next_on_conn;
        }
        // Preserve the slab order used to deliver abort notifications.
        ids.sort_unstable();
        ids
    }

    fn iter_connection(&self, mut id: u32) -> impl Iterator<Item = (u32, &PendingReq)> {
        std::iter::from_fn(move || {
            let request = self.get(id)?;
            let entry = (id, request);
            id = request.next_on_conn;
            Some(entry)
        })
    }

    fn iter(&self) -> impl Iterator<Item = (u32, &PendingReq)> {
        self.slots
            .iter()
            .enumerate()
            .filter_map(|(i, s)| s.as_ref().map(|r| ((i as u32) + 1, r)))
    }

    fn clear(&mut self) {
        self.slots.clear();
        self.free.clear();
    }
}

#[cfg(test)]
mod pending_tests {
    use super::*;

    #[test]
    fn disconnect_drains_only_the_retired_generation() {
        let retired = 0x40005;
        let replacement = 0x80005;
        assert_eq!(conn_slot(retired), conn_slot(replacement));
        let mut connections = ConnMetaTable::default();
        let mut pending = PendingSlab::with_capacity(4);
        let request = |conn_id| PendingReq::new(conn_id, true, HeadStorage::Empty, None);

        let first = pending.insert(&mut connections, request(retired));
        let finished = pending.insert(&mut connections, request(retired));
        let last = pending.insert(&mut connections, request(retired));
        assert!(pending.remove(&mut connections, finished).is_some());
        let current = pending.insert(&mut connections, request(replacement));
        assert_eq!(current, finished);
        assert!(connections.get(retired).is_none());

        let aborted = pending.remove_connection(&mut connections, retired);
        connections.clear_conn(retired);
        assert_eq!(aborted, vec![first, last]);
        assert!(pending.get(first).is_none());
        assert!(pending.get(last).is_none());
        assert_eq!(connections.pending_head(retired), 0);
        assert_eq!(connections.pending_head(replacement), current);
        assert_eq!(pending.get(current).unwrap().conn_id, replacement);
        assert_eq!(
            pending.remove_connection(&mut connections, replacement),
            vec![current]
        );
        assert!(pending.is_empty());
    }
}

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
    /// Number of currently pending requests whose `raw_head` is still a `HeadStorage::BatchSlice`.
    batch_slice_pending: usize,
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
        if matches!(req.raw_head, HeadStorage::BatchSlice { .. }) {
            self.batch_slice_pending += 1;
        }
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
        if matches!(req.raw_head, HeadStorage::BatchSlice { .. }) {
            self.batch_slice_pending = self.batch_slice_pending.saturating_sub(1);
        }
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
        ref mut batch_slice_pending,
        ..
    } = *st;
    if *batch_slice_pending > 0 {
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
        *batch_slice_pending = 0;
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

struct HttpUvCallbacks {
    shared: Rc<RefCell<UvHttpShared>>,
}

impl HttpUvCallbacks {
    fn on_data_body(
        &mut self,
        conn_id: u32,
        read_buf: &[u8],
        write_buf: &mut Vec<u8>,
    ) -> ConnAction {
        #[cfg(feature = "fault-injection")]
        assert!(!read_buf.starts_with(b"PANIC "), "injected fault");
        let mut st = self.shared.borrow_mut();
        let mut consumed = 0usize;
        let mut resume = ChunkResume::default();
        let maybe_h2_preface = read_buf.first() == Some(&b'P')
            && (read_buf.len() == 1 || read_buf.get(1) == Some(&b'R'));
        let check_special = match st.conn_meta.get_mut(conn_id) {
            Some(slot) => {
                if slot.is_special_mode() || maybe_h2_preface {
                    true
                } else {
                    if let Some(r) = slot.chunk_resume.take() {
                        resume = *r;
                    }
                    false
                }
            }
            None => maybe_h2_preface,
        };

        if check_special {
            if st.conn_meta.get(conn_id).is_some_and(|s| s.refuse_input) {
                return ConnAction::Continue {
                    consumed: read_buf.len(),
                };
            }

            // If this connection has already upgraded to WebSocket, decode RFC 6455 frames directly.
            if let Some(ws) = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|s| s.ws.as_deref_mut())
            {
                ws.awaiting_pong.set(false);
                let feed = ws.conn.feed(read_buf, write_buf);
                let has_close = feed
                    .events
                    .iter()
                    .any(|e| matches!(e, WsEvent::Close { .. }));
                if has_close {
                    ws.close_emitted = true;
                }
                drop(st);
                for event in &feed.events {
                    let (raw_env, msg_ref, close_ref) = {
                        let st = self.shared.borrow();
                        (st.raw_env, st.on_ws_message_ref, st.on_ws_close_ref)
                    };
                    match event {
                        // SAFETY: `self.shared` is unborrowed and `raw_env`/`msg_ref` are live on the loop thread.
                        WsEvent::Text(_) | WsEvent::Binary(_) => unsafe {
                            call_js_ws_message(raw_env, msg_ref, conn_id, event);
                        },
                        // SAFETY: `self.shared` borrow ends before invoking JS with live `raw_env`/`close_ref`.
                        WsEvent::Close { code, reason } => unsafe {
                            let topics = {
                                let mut st = self.shared.borrow_mut();
                                st.conn_meta
                                    .get_mut(conn_id)
                                    .and_then(|s| s.ws.as_deref_mut())
                                    .map(|w| std::mem::take(&mut w.topics))
                                    .unwrap_or_default()
                            };
                            if !topics.is_empty() {
                                unsubscribe_all_ws_topics(
                                    &mut self.shared.borrow_mut(),
                                    conn_id,
                                    topics,
                                );
                            }
                            call_js_ws_close(raw_env, close_ref, conn_id, *code, reason);
                        },
                    }
                }
                return if feed.close_after_write {
                    ConnAction::CloseAfterWrite {
                        consumed: feed.consumed,
                    }
                } else {
                    ConnAction::Continue {
                        consumed: feed.consumed,
                    }
                };
            }

            // Active HTTP/1.1 CONNECT tunnel: forward raw socket bytes directly to JS.
            if let Some(tunnel_id) = st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h1_tunnel.as_ref().map(|t| t.id))
            {
                let raw_env = st.raw_env;
                let data_ref = st.on_connect_data_ref;
                drop(st);
                // SAFETY: `st` was dropped above and `raw_env`/`data_ref` are live on the loop thread.
                unsafe { call_js_connect_data(raw_env, data_ref, tunnel_id, read_buf) };
                return ConnAction::Continue {
                    consumed: read_buf.len(),
                };
            }

            // Pending HTTP/1.1 CONNECT awaiting JS accept/reject: hold extra tunnel bytes instead of parsing HTTP.
            if st
                .conn_meta
                .get(conn_id)
                .is_some_and(|s| s.h1_connect_pending)
            {
                let max_head = st.limits.max_body_size.max(64 * 1024);
                if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                    let avail = max_head.saturating_sub(slot.h1_connect_head.len());
                    if read_buf.len() > avail {
                        return ConnAction::CloseNow;
                    }
                    slot.h1_connect_head.extend_from_slice(read_buf);
                }
                return ConnAction::Continue {
                    consumed: read_buf.len(),
                };
            }

            // Check HTTP/2 (existing H2 connection or incoming client preface when http2 is enabled).
            let h2_mode = if st.conn_meta.get(conn_id).is_some_and(|s| s.h2.is_some()) {
                1u8 // active H2
            } else if st.http2_enabled {
                if read_buf.starts_with(CLIENT_PREFACE) {
                    let cfg = st.h2_cfg;
                    st.conn_meta.ensure(conn_id).h2 = Some(Box::new(H2Conn::new(cfg)));
                    1u8
                } else if read_buf.len() < CLIENT_PREFACE.len()
                    && CLIENT_PREFACE.starts_with(read_buf)
                {
                    2u8 // partial H2 preface, wait for more bytes
                } else {
                    0u8
                }
            } else if read_buf.starts_with(b"PRI * HTTP/2.0") {
                3u8 // H2 disabled: refuse H2 preface immediately
            } else {
                0u8
            };
            if h2_mode == 2 {
                return ConnAction::Continue { consumed: 0 };
            }
            if h2_mode == 3 {
                // RFC 9113 section 3.3: a server without prior-knowledge HTTP/2 answers the preface as the
                // HTTP/1.1 request it looks like, with a 505, so the client sees a refusal and not a hang-up.
                write_buffered_response(
                    write_buf,
                    505,
                    &[("content-type", "text/plain"), ("connection", "close")],
                    Some(b"HTTP/2 is not enabled"),
                );
                return ConnAction::CloseAfterWrite {
                    consumed: read_buf.len(),
                };
            }
            if h2_mode == 1 {
                let Some(h2) = st
                    .conn_meta
                    .get_mut(conn_id)
                    .and_then(|s| s.h2.as_deref_mut())
                else {
                    return ConnAction::CloseNow;
                };
                let feed = h2.feed(read_buf, write_buf);
                drop(st);
                for event in feed.events {
                    match event {
                        H2Event::Request(req) => {
                            let inline_body = !req.streaming_body
                                && !req.is_ws_upgrade
                                && req.body.len() <= nifra_http::abi::INLINE_BODY_MAX;
                            let ct_len = h2_header(&req, "content-type").map_or(0, str::len);
                            let host_len = h2_header(&req, "host").map_or(0, str::len);
                            let needed = req.path.len()
                                + req.query.len()
                                + ct_len
                                + host_len
                                + if inline_body { req.body.len() } else { 0 };
                            if !has_batch_room(&self.shared.borrow(), needed) {
                                invoke_on_batch_unlocked(&self.shared);
                            }
                            let is_streaming = req.streaming_body;
                            let stream_id = req.stream_id;
                            let mut st = self.shared.borrow_mut();
                            if !pack_h2_into_shared(&mut st, conn_id, req) {
                                if let Some(conn) = st
                                    .conn_meta
                                    .get_mut(conn_id)
                                    .and_then(|s| s.h2.as_deref_mut())
                                {
                                    // INTERNAL_ERROR: this request did not fit the bridge's batch.
                                    conn.reset_stream(stream_id, 0x2, write_buf);
                                }
                            } else if is_streaming {
                                drop(st);
                                invoke_on_batch_unlocked(&self.shared);
                            }
                        }
                        H2Event::StreamData {
                            stream_id,
                            data,
                            end_stream,
                        } => {
                            // Ensure any RequestHead already packed for this stream has reached JS first.
                            if self.shared.borrow().batch_count > 0 {
                                invoke_on_batch_unlocked(&self.shared);
                            }
                            let ws_feed = {
                                let mut st = self.shared.borrow_mut();
                                let UvHttpShared {
                                    ref mut conn_meta,
                                    raw_env,
                                    on_ws_message_ref,
                                    on_ws_close_ref,
                                    ..
                                } = *st;
                                if let Some(slot) = conn_meta.get_mut(conn_id) {
                                    if let Some((socket_id, ws)) = slot.h2_ws.get_mut(&stream_id) {
                                        let socket_id = *socket_id;
                                        ws.awaiting_pong.set(false);
                                        let mut out_ws = Vec::new();
                                        let ws_res = ws.conn.feed(&data, &mut out_ws);
                                        let mut cut = false;
                                        if !out_ws.is_empty() {
                                            if let Some(h2) = slot.h2.as_deref_mut() {
                                                cut = !h2.write_reply(
                                                    stream_id,
                                                    &out_ws,
                                                    ws_res.close_after_write,
                                                    write_buf,
                                                );
                                            }
                                        }
                                        if ws_res
                                            .events
                                            .iter()
                                            .any(|e| matches!(e, WsEvent::Close { .. }))
                                        {
                                            ws.close_emitted = true;
                                        }
                                        Some((
                                            socket_id,
                                            raw_env,
                                            on_ws_message_ref,
                                            on_ws_close_ref,
                                            ws_res,
                                            end_stream,
                                            cut,
                                        ))
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                }
                            };
                            if let Some((
                                socket_id,
                                raw_env,
                                msg_ref,
                                close_ref,
                                ws_res,
                                stream_end,
                                cut,
                            )) = ws_feed
                            {
                                for ev in &ws_res.events {
                                    match ev {
                                        // SAFETY: `self.shared` is unborrowed and `raw_env`/`msg_ref` are live on the loop thread.
                                        WsEvent::Text(_) | WsEvent::Binary(_) => unsafe {
                                            call_js_ws_message(raw_env, msg_ref, socket_id, ev);
                                        },
                                        // SAFETY: `self.shared` borrow ends before invoking JS with live `raw_env`/`close_ref`.
                                        WsEvent::Close { code, reason } => unsafe {
                                            let mut st = self.shared.borrow_mut();
                                            let _ = remove_h2_ws_stream(
                                                &mut st, conn_id, stream_id, socket_id,
                                            );
                                            drop(st);
                                            call_js_ws_close(
                                                raw_env, close_ref, socket_id, *code, reason,
                                            );
                                        },
                                    }
                                }
                                if cut || (stream_end && !ws_res.close_after_write) {
                                    let ungraceful = {
                                        let mut st = self.shared.borrow_mut();
                                        remove_h2_ws_stream(&mut st, conn_id, stream_id, socket_id)
                                            .is_some_and(|removed| !removed.close_emitted)
                                    };
                                    if ungraceful {
                                        // SAFETY: `self.shared` is unborrowed and `raw_env`/`close_ref` are live on the loop thread.
                                        unsafe {
                                            call_js_ws_close(
                                                raw_env, close_ref, socket_id, 1006, "",
                                            );
                                        }
                                    }
                                }
                                continue;
                            }

                            // The peer's END_STREAM closes only its sending direction.
                            let tunnel_data = {
                                let mut st = self.shared.borrow_mut();
                                let active = st.conn_meta.get_mut(conn_id).and_then(|slot| {
                                    let tunnel = slot.h2_tunnels.get_mut(&stream_id)?;
                                    tunnel.peer_ended |= end_stream;
                                    let (id, ended) =
                                        (tunnel.id, tunnel.peer_ended && tunnel.local_ended);
                                    if ended {
                                        slot.h2_tunnels.remove(&stream_id);
                                    }
                                    Some((id, ended))
                                });
                                if let Some((id, ended)) = active {
                                    if ended {
                                        st.tunnel_map.remove(&id);
                                    }
                                    Some((id, st.raw_env, st.on_connect_data_ref))
                                } else {
                                    let pending_head = st.conn_meta.pending_head(conn_id);
                                    let request = st
                                        .pending
                                        .iter_connection(pending_head)
                                        .find(|(_, p)| {
                                            p.is_connect() && p.h2_stream_id() == Some(stream_id)
                                        })
                                        .map(|(id, _)| id);
                                    if let Some(id) = request {
                                        let cap = st.limits.max_body_size.max(64 * 1024);
                                        if let Some(request) = st.pending.get_mut(id) {
                                            let cold =
                                                request.cold.get_or_insert_with(Default::default);
                                            cold.connect_peer_ended |= end_stream;
                                            let body = cold.body.get_or_insert_with(Vec::new);
                                            if data.len() > cap.saturating_sub(body.len()) {
                                                if let Some(h2) = st
                                                    .conn_meta
                                                    .get_mut(conn_id)
                                                    .and_then(|slot| slot.h2.as_mut())
                                                {
                                                    h2.reset_stream(stream_id, 0xb, write_buf);
                                                }
                                                if st.batch_req_ids.contains(&id) {
                                                    st.reset_in_batch
                                                        .push((id, conn_id, stream_id));
                                                } else {
                                                    st.remove_pending(id);
                                                    drop(st);
                                                    notify_each(&self.shared, vec![id], |st| {
                                                        st.on_aborted_ref
                                                    });
                                                }
                                            } else {
                                                body.extend_from_slice(&data);
                                            }
                                        }
                                        continue;
                                    }
                                    None
                                }
                            };
                            if let Some((id, env, data_ref)) = tunnel_data {
                                if !data.is_empty() {
                                    // SAFETY: `self.shared` is unborrowed and `env`/`data_ref` are live on the loop thread.
                                    unsafe { call_js_connect_data(env, data_ref, id, &data) };
                                }
                                if end_stream {
                                    notify_tunnel_eof(&self.shared, id);
                                }
                                continue;
                            }

                            // Regular HTTP/2 streaming request body chunk.
                            let target = {
                                let st = self.shared.borrow();
                                let req_id = st
                                    .pending
                                    .iter_connection(st.conn_meta.pending_head(conn_id))
                                    .find(|(_, p)| p.h2_stream_id() == Some(stream_id))
                                    .map(|(id, _)| id);
                                req_id.map(|id| (id, st.raw_env, st.on_req_body_ref))
                            };
                            if let Some((req_id, raw_env, body_ref)) = target {
                                // SAFETY: `self.shared` is unborrowed and `raw_env`/`body_ref` are live on the loop thread.
                                unsafe {
                                    call_js_req_body(raw_env, body_ref, req_id, &data, end_stream)
                                };
                            }
                        }
                        H2Event::StreamTrailers {
                            stream_id,
                            trailers,
                        } => {
                            if !trailers.is_empty() {
                                let mut st = self.shared.borrow_mut();
                                let pending_head = st.conn_meta.pending_head(conn_id);
                                let req_id = st
                                    .pending
                                    .iter_connection(pending_head)
                                    .find(|(_, p)| p.h2_stream_id() == Some(stream_id))
                                    .map(|(id, _)| id);
                                if let Some(req_id) = req_id {
                                    if let Some(pending) = st.pending.get_mut(req_id) {
                                        pending
                                            .cold
                                            .get_or_insert_with(Default::default)
                                            .trailers = Some(trailers);
                                    }
                                }
                            }
                        }
                        H2Event::StreamReset(stream_id) => {
                            let (aborted, ws_closed, tunnel_closed) = {
                                let mut st = self.shared.borrow_mut();
                                let ids: Vec<u32> = st
                                    .pending
                                    .iter()
                                    .filter(|(_, p)| {
                                        p.conn_id == conn_id && p.h2_stream_id() == Some(stream_id)
                                    })
                                    .map(|(id, _)| id)
                                    .collect();
                                let mut aborted = Vec::with_capacity(ids.len());
                                for id in ids {
                                    if st.batch_req_ids.contains(&id) {
                                        st.reset_in_batch.push((id, conn_id, stream_id));
                                    } else {
                                        st.remove_pending(id);
                                        aborted.push(id);
                                    }
                                }
                                let ws_closed = st
                                    .conn_meta
                                    .get_mut(conn_id)
                                    .and_then(|s| s.h2_ws.remove(&stream_id))
                                    .and_then(|(socket_id, mut ws)| {
                                        st.h2_ws_map.remove(&socket_id);
                                        let topics = std::mem::take(&mut ws.topics);
                                        unsubscribe_all_ws_topics(&mut st, socket_id, topics);
                                        (!ws.close_emitted).then_some((
                                            socket_id,
                                            st.raw_env,
                                            st.on_ws_close_ref,
                                        ))
                                    });
                                let tunnel_closed = st
                                    .conn_meta
                                    .get_mut(conn_id)
                                    .and_then(|s| s.h2_tunnels.remove(&stream_id))
                                    .map(|tunnel| {
                                        st.tunnel_map.remove(&tunnel.id);
                                        (tunnel.id, st.raw_env, st.on_connect_end_ref)
                                    });
                                (aborted, ws_closed, tunnel_closed)
                            };
                            notify_each(&self.shared, aborted, |st| st.on_aborted_ref);
                            if let Some((socket_id, raw_env, close_ref)) = ws_closed {
                                // SAFETY: `self.shared` is unborrowed and `raw_env`/`close_ref` are live on the loop thread.
                                unsafe {
                                    call_js_ws_close(raw_env, close_ref, socket_id, 1006, "")
                                };
                            }
                            if let Some((tunnel_id, raw_env, end_ref)) = tunnel_closed {
                                if !end_ref.is_null() {
                                    // SAFETY: `self.shared` is unborrowed and `raw_env`/`end_ref` are live on the loop thread.
                                    unsafe { call_js_u32(raw_env, end_ref, tunnel_id) };
                                }
                            }
                        }
                        H2Event::GoAway => {}
                    }
                }
                // Streams whose response backlog drained after a WINDOW_UPDATE may write again.
                for stream_id in feed.writable {
                    let (ids, drain_ws, drain_tunnel) = {
                        let mut st = self.shared.borrow_mut();
                        let ids: Vec<u32> = st
                            .pending
                            .iter()
                            .filter(|(_, p)| {
                                p.conn_id == conn_id
                                    && p.h2_stream_id() == Some(stream_id)
                                    && p.streaming()
                            })
                            .map(|(id, _)| id)
                            .collect();
                        let drain_ws = st
                            .conn_meta
                            .get(conn_id)
                            .and_then(|s| s.h2_ws.get(&stream_id))
                            .map(|(socket_id, _)| (*socket_id, st.raw_env, st.on_ws_drain_ref));
                        let drain_tunnel = st
                            .conn_meta
                            .get_mut(conn_id)
                            .and_then(|slot| slot.h2_tunnels.get_mut(&stream_id))
                            .and_then(|tunnel| {
                                let was_waiting = std::mem::take(&mut tunnel.waiting_window);
                                (was_waiting && !tunnel.waiting_socket).then_some(tunnel.id)
                            });
                        (ids, drain_ws, drain_tunnel)
                    };
                    notify_each(&self.shared, ids, |st| st.on_writable_ref);
                    if let Some((socket_id, raw_env, drain_ref)) = drain_ws {
                        // SAFETY: `self.shared` is unborrowed and `raw_env`/`drain_ref` are live on the loop thread.
                        unsafe { call_js_ws_drain(raw_env, drain_ref, socket_id) };
                    }
                    if let Some(id) = drain_tunnel {
                        notify_each(&self.shared, vec![id], |st| st.on_connect_drain_ref);
                    }
                }
                return if feed.close_after_write {
                    // The peer may still be sending; closing over unread frames resets the connection
                    // and can lose the GOAWAY.
                    self.shared
                        .borrow_mut()
                        .conn_meta
                        .ensure(conn_id)
                        .refuse_input = true;
                    ConnAction::Refuse {
                        consumed: feed.consumed,
                    }
                } else {
                    ConnAction::Continue {
                        consumed: feed.consumed,
                    }
                };
            }

            let mut has_body_stream = false;
            if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                has_body_stream = slot.h1_body_stream.is_some();
                if !has_body_stream {
                    if let Some(r) = slot.chunk_resume.take() {
                        resume = *r;
                    }
                }
            }
            if has_body_stream {
                drop(st);
                match deliver_h1_body_stream(&self.shared, conn_id, read_buf) {
                    Ok((step_consumed, done)) => {
                        consumed += step_consumed;
                        if !done {
                            return ConnAction::Continue { consumed };
                        }
                        st = self.shared.borrow_mut();
                        if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                            if slot.refuse_input {
                                return ConnAction::Continue {
                                    consumed: read_buf.len(),
                                };
                            }
                            if let Some(r) = slot.chunk_resume.take() {
                                resume = *r;
                            }
                        }
                    }
                    Err(_) => {
                        return handle_h1_stream_body_error(
                            &self.shared,
                            conn_id,
                            write_buf,
                            read_buf.len(),
                        );
                    }
                }
            }
        }

        let mut close_after = false;
        let limits = st.limits;

        loop {
            if consumed >= read_buf.len() {
                break;
            }
            match parse_http1_resume(&read_buf[consumed..], limits, &mut resume) {
                Ok(ParseStatus::Complete(req)) => {
                    let has_h1_pending = if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                        if slot.continue_checked {
                            slot.continue_checked = false;
                        }
                        slot.has_h1_pending()
                    } else {
                        false
                    };
                    let req_head = &read_buf[consumed..consumed + req.head_len];
                    consumed += req.total_bytes;

                    // 1) Try native fast-path routes (zero JS crossing). A POST with browser origin
                    // metadata goes to the JS router so cross-site form checks run identically.
                    let mut parked = false;
                    let mut over_held = false;
                    let can_fast_get = !st.routes.is_empty()
                        && req.method_idx == 0
                        && !req.is_ws_upgrade
                        && !req.over_max_body;
                    let can_fast_post = !st.routes.is_empty()
                        && req.method_idx == 1
                        && !req.is_ws_upgrade
                        && !req.over_max_body
                        && req.body.is_empty()
                        && !req.browser_origin;
                    let fast_hit = if !can_fast_get && !can_fast_post {
                        false
                    } else if has_h1_pending {
                        let mut frame = Vec::new();
                        let matched = if can_fast_get {
                            st.routes.try_match_get(req.path, &mut frame)
                        } else {
                            st.routes.try_match_post(req.path, &mut frame)
                        };
                        if matched {
                            over_held =
                                park_behind_pending(&mut st, conn_id, frame, req.keep_alive);
                            parked = true;
                            true
                        } else {
                            false
                        }
                    } else if can_fast_get {
                        st.routes.try_match_get(req.path, write_buf)
                    } else {
                        st.routes.try_match_post(req.path, write_buf)
                    };
                    if over_held {
                        return ConnAction::CloseNow;
                    }
                    if fast_hit {
                        if resume.is_active() {
                            resume = ChunkResume::default();
                        }
                        if !req.keep_alive {
                            st.conn_meta.ensure(conn_id).refuse_input = true;
                            close_after = !parked;
                            break;
                        }
                        continue;
                    }

                    let body_slice = req.body.as_ref();
                    let inline_body = body_slice.len() <= nifra_http::abi::INLINE_BODY_MAX;
                    let inline_host = req.host.filter(|h| req.host_valid || h.is_ascii());
                    let needed = req.path.len()
                        + req.query.len()
                        + req.content_type.map_or(0, <[u8]>::len)
                        + inline_host.map_or(0, str::len)
                        + if inline_body { body_slice.len() } else { 0 };
                    if !has_batch_room(&st, needed) {
                        drop(st);
                        invoke_on_batch_unlocked(&self.shared);
                        st = self.shared.borrow_mut();
                    }

                    // Inline bodies live directly in `inData` (zero heap alloc); only spill > 64 KiB.
                    let saved_body = if inline_body || body_slice.is_empty() {
                        None
                    } else {
                        Some(body_slice.to_vec())
                    };
                    let saved_query = if req.is_ws_upgrade && !req.query.is_empty() {
                        Some(req.query.into())
                    } else {
                        None
                    };
                    let custom_method = if req.method_idx >= 7 {
                        Some(req.method.into())
                    } else {
                        None
                    };
                    let saved_trailers = if req.trailers.is_empty() {
                        None
                    } else {
                        Some(req.trailers.clone())
                    };
                    let cold = if saved_body.is_some()
                        || saved_query.is_some()
                        || custom_method.is_some()
                        || saved_trailers.is_some()
                    {
                        Some(Box::new(PendingCold {
                            compression_ticket: 0,
                            parsed_head: OnceCell::new(),
                            custom_method,
                            h2_stream_id: None,
                            h2_headers: None,
                            trailers: saved_trailers,
                            query: saved_query,
                            body: saved_body,
                            connect_peer_ended: false,
                        }))
                    } else {
                        None
                    };

                    // 2) Pack into zero-copy `inMeta` + `inData` and bump-allocate raw_head in `batch_heads`.
                    if st
                        .conn_meta
                        .get(conn_id)
                        .is_some_and(|s| s.h1_len() >= MAX_PIPELINED)
                    {
                        // A client that stacks this many unanswered requests is not reading.
                        return ConnAction::CloseNow;
                    }
                    let head_off = st.batch_heads.len() as u32;
                    st.batch_heads.extend_from_slice(req_head);
                    let raw_head = HeadStorage::BatchSlice {
                        off: head_off,
                        len: req_head.len() as u32,
                    };
                    let is_h1_connect = req.method == "CONNECT";
                    let mut pending =
                        PendingReq::new(conn_id, req.keep_alive && !is_h1_connect, raw_head, cold);
                    if req.http10 {
                        pending.flags |= PENDING_HTTP10;
                    }
                    if is_h1_connect {
                        pending.flags |= PENDING_CONNECT;
                    }
                    let req_id = st.insert_pending(pending);
                    if pack_into_shared(&mut st, req_id, &req, inline_host) {
                        st.batch_req_ids.push(req_id);
                        st.conn_meta.ensure(conn_id).push_h1(req_id);
                    } else {
                        st.remove_pending(req_id);
                        st.batch_heads.truncate(head_off as usize);
                        let template = st.headers_too_large_tpl;
                        return refuse_request(
                            &mut st,
                            conn_id,
                            template,
                            b"Request Header Fields Too Large",
                            write_buf,
                            read_buf.len(),
                        );
                    }

                    if resume.is_active() {
                        resume = ChunkResume::default();
                    }
                    if is_h1_connect {
                        let max_head = st.limits.max_body_size.max(64 * 1024);
                        let slot = st.conn_meta.ensure(conn_id);
                        slot.h1_connect_pending = true;
                        slot.h1_connect_req_id = req_id;
                        if consumed < read_buf.len() {
                            let avail = max_head.saturating_sub(slot.h1_connect_head.len());
                            if read_buf.len() - consumed > avail {
                                return ConnAction::CloseNow;
                            }
                            slot.h1_connect_head
                                .extend_from_slice(&read_buf[consumed..]);
                            consumed = read_buf.len();
                        }
                        break;
                    }
                    if !req.keep_alive {
                        st.conn_meta.ensure(conn_id).refuse_input = true;
                        break;
                    }
                }
                Ok(ParseStatus::StreamHead(head)) => {
                    if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                        slot.continue_checked = false;
                    }
                    let req_head = &read_buf[consumed..consumed + head.head_len];
                    consumed += head.head_len;

                    if st
                        .conn_meta
                        .get(conn_id)
                        .is_some_and(|s| s.h1_len() >= MAX_PIPELINED)
                    {
                        return ConnAction::CloseNow;
                    }
                    let inline_host = head.host.filter(|h| head.host_valid || h.is_ascii());
                    let needed = head.path.len()
                        + head.query.len()
                        + head.content_type.map_or(0, <[u8]>::len)
                        + inline_host.map_or(0, str::len);
                    if !has_batch_room(&st, needed) {
                        drop(st);
                        invoke_on_batch_unlocked(&self.shared);
                        st = self.shared.borrow_mut();
                    }
                    let head_off = st.batch_heads.len() as u32;
                    st.batch_heads.extend_from_slice(req_head);
                    let raw_head = HeadStorage::BatchSlice {
                        off: head_off,
                        len: req_head.len() as u32,
                    };
                    let custom_method =
                        (head.method_idx >= 7).then(|| Box::<str>::from(head.method));
                    let cold = custom_method.map(|cm| {
                        Box::new(PendingCold {
                            custom_method: Some(cm),
                            ..PendingCold::default()
                        })
                    });
                    st.h1_stream_seq = st.h1_stream_seq.wrapping_add(1).max(1);
                    let stream_token = st.h1_stream_seq;
                    let mut pending = PendingReq::new(conn_id, head.keep_alive, raw_head, cold);
                    pending.stream_token = stream_token;
                    if head.http10 {
                        pending.flags |= PENDING_HTTP10;
                    }
                    let req_id = st.insert_pending(pending);
                    let keep_alive = head.keep_alive;
                    let is_chunked = head.is_chunked;
                    let cl = head.content_length;
                    if !pack_stream_head_into_shared(&mut st, req_id, &head, inline_host) {
                        st.remove_pending(req_id);
                        st.batch_heads.truncate(head_off as usize);
                        let template = st.headers_too_large_tpl;
                        return refuse_request(
                            &mut st,
                            conn_id,
                            template,
                            b"Request Header Fields Too Large",
                            write_buf,
                            read_buf.len(),
                        );
                    }
                    if read_buf.len() == consumed {
                        if let Some(true) = awaits_continue(req_head) {
                            const CONTINUE: &[u8] = b"HTTP/1.1 100 Continue\r\n\r\n";
                            let slot = st.conn_meta.ensure(conn_id);
                            slot.continue_checked = true;
                            if !slot.has_h1_pending() {
                                write_buf.extend_from_slice(CONTINUE);
                            } else if park_behind_pending(&mut st, conn_id, CONTINUE.to_vec(), true)
                            {
                                st.remove_pending(req_id);
                                return ConnAction::CloseNow;
                            }
                        }
                    }
                    st.batch_req_ids.push(req_id);
                    st.conn_meta.ensure(conn_id).push_h1(req_id);
                    let decoder = if is_chunked {
                        H1BodyDecoder::chunked()
                    } else {
                        H1BodyDecoder::fixed(cl.unwrap_or(0))
                    };
                    st.conn_meta.ensure(conn_id).h1_body_stream = Some(H1StreamBody {
                        req_id,
                        token: stream_token,
                        decoder,
                        last: !keep_alive,
                        started: std::time::Instant::now(),
                    });
                    drop(st);
                    invoke_on_batch_unlocked(&self.shared);
                    match deliver_h1_body_stream(&self.shared, conn_id, &read_buf[consumed..]) {
                        Ok((step_consumed, done)) => {
                            consumed += step_consumed;
                            st = self.shared.borrow_mut();
                            if !done {
                                break;
                            }
                            if !keep_alive {
                                st.conn_meta.ensure(conn_id).refuse_input = true;
                                break;
                            }
                        }
                        Err(_) => {
                            return handle_h1_stream_body_error(
                                &self.shared,
                                conn_id,
                                write_buf,
                                read_buf.len(),
                            );
                        }
                    }
                }
                Ok(ParseStatus::Incomplete) => {
                    if resume.is_active() {
                        st.conn_meta.ensure(conn_id).chunk_resume = Some(Box::new(resume));
                    }
                    let slot = st.conn_meta.ensure(conn_id);
                    if !slot.continue_checked {
                        if let Some(expects) = awaits_continue(&read_buf[consumed..]) {
                            slot.continue_checked = true;
                            if expects {
                                const CONTINUE: &[u8] = b"HTTP/1.1 100 Continue\r\n\r\n";
                                // Behind an earlier request still unanswered, it queues like a reply.
                                if !slot.has_h1_pending() {
                                    write_buf.extend_from_slice(CONTINUE);
                                } else if park_behind_pending(
                                    &mut st,
                                    conn_id,
                                    CONTINUE.to_vec(),
                                    true,
                                ) {
                                    return ConnAction::CloseNow;
                                }
                            }
                        }
                    }
                    break;
                }
                Err(nifra_http::ParseError::PayloadTooLarge) => {
                    let template = st.too_large_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"",
                        write_buf,
                        read_buf.len(),
                    );
                }
                Err(nifra_http::ParseError::UriTooLarge) => {
                    let template = st.uri_too_large_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"URI Too Long",
                        write_buf,
                        read_buf.len(),
                    );
                }
                Err(nifra_http::ParseError::HeadersTooLarge) => {
                    let template = st.headers_too_large_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"Request Header Fields Too Large",
                        write_buf,
                        read_buf.len(),
                    );
                }
                Err(_) => {
                    let template = st.bad_req_tpl;
                    return refuse_request(
                        &mut st,
                        conn_id,
                        template,
                        b"Bad Request",
                        write_buf,
                        read_buf.len(),
                    );
                }
            }
        }

        if close_after {
            ConnAction::CloseAfterWrite { consumed }
        } else {
            ConnAction::Continue { consumed }
        }
    }
}

impl UvCallbacks for HttpUvCallbacks {
    fn on_h2_negotiated(&mut self, conn_id: u32) {
        let mut st = self.shared.borrow_mut();
        if st.http2_enabled {
            let cfg = st.h2_cfg;
            st.conn_meta
                .ensure(conn_id)
                .h2
                .get_or_insert_with(|| Box::new(H2Conn::new(cfg)));
        }
    }

    fn on_data(&mut self, conn_id: u32, read_buf: &[u8], write_buf: &mut Vec<u8>) -> ConnAction {
        self.on_data_body(conn_id, read_buf, write_buf)
    }

    fn on_turn_end(&mut self) {
        invoke_on_batch_unlocked(&self.shared);
    }

    fn expire_requests(
        &mut self,
        conn_id: u32,
        now: std::time::Instant,
        out: &mut Vec<u8>,
    ) -> bool {
        let (close_conn, expired_streams) = {
            let mut st = self.shared.borrow_mut();
            // A streamed HTTP/1.1 body consumes each read, so the transport's own clock for an
            // unfinished request never runs; HTTP/2 times its streams itself, below.
            if let (Some(limit), Some(body)) = (
                st.h2_cfg.request_timeout,
                st.conn_meta
                    .get(conn_id)
                    .and_then(|slot| slot.h1_body_stream.as_ref()),
            ) {
                if now.saturating_duration_since(body.started) >= limit {
                    return true;
                }
            }
            let Some(h2) = st
                .conn_meta
                .get_mut(conn_id)
                .and_then(|slot| slot.h2.as_deref_mut())
            else {
                return false;
            };
            let (close_conn, expired_streams) = h2.drain_expired_streams(now, out);
            (h2.tick(now, out) || close_conn, expired_streams)
        };
        if !expired_streams.is_empty() {
            let mut st = self.shared.borrow_mut();
            for stream_id in expired_streams {
                let matching: Vec<u32> = st
                    .pending
                    .iter_connection(st.conn_meta.pending_head(conn_id))
                    .filter(|(_, p)| p.h2_stream_id() == Some(stream_id))
                    .map(|(id, _)| id)
                    .collect();
                for id in matching {
                    if st.remove_pending(id).is_some() {
                        st.pending_aborted.push(id);
                    }
                }
            }
        }
        close_conn
    }

    fn flush_aborted(&mut self) {
        let aborted = std::mem::take(&mut self.shared.borrow_mut().pending_aborted);
        if !aborted.is_empty() {
            notify_each(&self.shared, aborted, |st| st.on_aborted_ref);
        }
    }

    fn finished(&self, conn_id: u32) -> bool {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .and_then(|s| s.h2.as_deref())
            .is_some_and(H2Conn::shutdown_complete)
    }

    fn oldest_incomplete_head(&self, conn_id: u32) -> Option<std::time::Instant> {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .and_then(|s| s.h2.as_deref())
            .and_then(H2Conn::oldest_incomplete_head)
    }

    fn reads_http1(&self, conn_id: u32) -> bool {
        !self
            .shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .is_some_and(|s| s.ws.is_some() || s.h2.is_some() || s.h1_tunnel.is_some())
    }

    fn output_stalled_since(&self, conn_id: u32) -> Option<std::time::Instant> {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .and_then(|s| s.h2.as_deref())
            .and_then(H2Conn::output_stalled_since)
    }

    fn probe_idle(&self, conn_id: u32) -> bool {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .and_then(|s| s.ws.as_deref())
            .is_some_and(|ws| !ws.conn.close_sent() && !ws.awaiting_pong.replace(true))
    }

    fn unanswered_only(&self, conn_id: u32) -> bool {
        let st = self.shared.borrow();
        let mut any = false;
        for (_, request) in st.pending.iter() {
            if request.conn_id != conn_id {
                continue;
            }
            // A reply out with the worker pool was supplied: the grace limit is for handlers.
            let compressing = request
                .cold
                .as_ref()
                .is_some_and(|cold| cold.compression_ticket != 0);
            if request.streaming() || compressing {
                return false;
            }
            any = true;
        }
        any && !st.conn_meta.get(conn_id).is_some_and(|s| s.h2.is_some())
    }

    fn has_pending_requests(&self, conn_id: u32) -> bool {
        let st = self.shared.borrow();
        st.conn_meta.get(conn_id).is_some_and(conn_has_pending)
    }

    fn is_websocket(&self, conn_id: u32) -> bool {
        self.shared
            .borrow()
            .conn_meta
            .get(conn_id)
            .is_some_and(|s| s.ws.is_some() || s.h1_tunnel.is_some())
    }

    fn without_pending(&self, ids: Vec<u32>) -> Vec<u32> {
        let st = self.shared.borrow();
        ids.into_iter()
            .filter(|&id| !st.conn_meta.get(id).is_some_and(conn_has_pending))
            .collect()
    }

    fn on_read_end(&mut self, conn_id: u32) {
        let tunnel_id = self
            .shared
            .borrow_mut()
            .conn_meta
            .get_mut(conn_id)
            .and_then(|slot| {
                let tunnel = slot.h1_tunnel.as_mut()?;
                if std::mem::replace(&mut tunnel.peer_ended, true) {
                    return None;
                }
                Some(tunnel.id)
            });
        if let Some(id) = tunnel_id {
            notify_tunnel_eof(&self.shared, id);
        }
    }

    fn on_writable(&mut self, conn_id: u32) {
        let (mut req_ids, ws_drain, tunnel_drains) = {
            let mut st = self.shared.borrow_mut();
            let req_ids: Vec<u32> = if st.on_writable_ref.is_null() {
                Vec::new()
            } else {
                st.pending
                    .iter_connection(st.conn_meta.pending_head(conn_id))
                    .filter(|(_, p)| p.streaming())
                    .map(|(id, _)| id)
                    .collect()
            };
            let ws_drain = if !st.on_ws_drain_ref.is_null()
                && st.conn_meta.get(conn_id).is_some_and(|s| s.ws_sendable())
            {
                Some((st.raw_env, st.on_ws_drain_ref))
            } else {
                None
            };
            let mut tunnel_drains = Vec::new();
            if let Some(slot) = st.conn_meta.get_mut(conn_id) {
                if let Some(tunnel) = slot.h1_tunnel.as_ref() {
                    tunnel_drains.push(tunnel.id);
                }
                for tunnel in slot.h2_tunnels.values_mut() {
                    let waiting = std::mem::take(&mut tunnel.waiting_socket);
                    if waiting && !tunnel.waiting_window {
                        tunnel_drains.push(tunnel.id);
                    }
                }
            }
            (req_ids, ws_drain, tunnel_drains)
        };
        req_ids.sort_unstable();
        notify_each(&self.shared, req_ids, |st| st.on_writable_ref);
        if let Some((raw_env, drain_ref)) = ws_drain {
            // SAFETY: `self.shared` is unborrowed and `raw_env`/`drain_ref` are live on the loop thread.
            unsafe { call_js_ws_drain(raw_env, drain_ref, conn_id) };
        }
        notify_each(&self.shared, tunnel_drains, |st| st.on_connect_drain_ref);
    }

    fn on_disconnect(&mut self, conn_id: u32) {
        let (aborted_ids, ws_closes, tunnel_ends) = {
            let mut st = self.shared.borrow_mut();
            let ids = st.disconnect_pending(conn_id);
            let (ws_h1, ws_h2, tunnels) = st.conn_meta.clear_conn(conn_id);
            for tid in &tunnels {
                st.tunnel_map.remove(tid);
            }
            let mut closes = Vec::new();
            if let Some(mut ws) = ws_h1 {
                let topics = std::mem::take(&mut ws.topics);
                unsubscribe_all_ws_topics(&mut st, conn_id, topics);
                if !ws.close_emitted {
                    // No Close came back, whatever this side had sent (RFC 6455 section 7.1.5).
                    closes.push((conn_id, 1006u16, String::new()));
                }
            }
            for (socket_id, mut ws) in ws_h2 {
                st.h2_ws_map.remove(&socket_id);
                let topics = std::mem::take(&mut ws.topics);
                unsubscribe_all_ws_topics(&mut st, socket_id, topics);
                if !ws.close_emitted {
                    closes.push((socket_id, 1006u16, String::new()));
                }
            }
            st.h2_cork_conns.retain(|_, (cid, _)| *cid != conn_id);
            (ids, closes, tunnels)
        };
        notify_each(&self.shared, aborted_ids, |st| st.on_aborted_ref);
        for (socket_id, code, reason) in ws_closes {
            // Read after those calls: a handler may have stopped the server and dropped it.
            let (raw_env, ws_close_ref) = {
                let st = self.shared.borrow();
                (st.raw_env, st.on_ws_close_ref)
            };
            // SAFETY: `self.shared` is unborrowed and `raw_env`/`ws_close_ref` are live on the loop thread.
            unsafe { call_js_ws_close(raw_env, ws_close_ref, socket_id, code, &reason) };
        }
        for tunnel_id in tunnel_ends {
            let (raw_env, end_ref) = {
                let st = self.shared.borrow();
                (st.raw_env, st.on_connect_end_ref)
            };
            if !end_ref.is_null() {
                // SAFETY: `self.shared` is unborrowed and `raw_env`/`end_ref` are live on the loop thread.
                unsafe { call_js_u32(raw_env, end_ref, tunnel_id) };
            }
        }
    }
}

#[inline]
fn has_batch_room(st: &UvHttpShared, needed_data: usize) -> bool {
    let slot_base = st.batch_count * IN_SLOT_U32S;
    let max_u32s = st.in_meta.len / 4;
    slot_base + IN_SLOT_U32S <= max_u32s && st.batch_data_pos + needed_data <= st.in_data.len
}

#[inline(always)]
fn conn_has_pending(s: &ConnMetaSlot) -> bool {
    s.pending_head != 0
        || s.has_h1_pending()
        || s.h1_tunnel.is_some()
        || !s.h2_tunnels.is_empty()
        || s.h2
            .as_ref()
            .is_some_and(|conn| conn.active_response_streams() > 0)
}

#[inline(always)]
fn remove_h2_ws_stream(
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
fn batch_slot_if_fits(st: &UvHttpShared, needed: usize) -> Option<usize> {
    let slot_base = st.batch_count * IN_SLOT_U32S;
    let max_u32s = st.in_meta.len / 4;
    if slot_base + IN_SLOT_U32S > max_u32s || st.batch_data_pos + needed > st.in_data.len {
        return None;
    }
    Some(slot_base)
}

#[inline(always)]
fn push_batch_bytes(data: &mut [u8], pos: &mut usize, bytes: &[u8]) -> (u32, u32) {
    let off = *pos as u32;
    data[*pos..*pos + bytes.len()].copy_from_slice(bytes);
    *pos += bytes.len();
    (off, bytes.len() as u32)
}

struct StagedBatchFields {
    slot_base: usize,
    path: (u32, u32),
    query: (u32, u32),
    ct: (u32, u32),
    host: (u32, u32),
    body: (u32, u32),
    inline_body: bool,
}

#[inline(always)]
fn stage_batch_fields(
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
fn commit_in_meta_slot(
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
fn batch_common_flags(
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
        if body_slice.is_ascii() {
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

fn pack_into_shared(
    st: &mut UvHttpShared,
    req_id: u32,
    req: &nifra_http::ParsedRequest<'_>,
    inline_host: Option<&str>,
) -> bool {
    let body_slice = req.body.as_ref();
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
    if inline_host.is_some() {
        flags |= nifra_http::abi::FLAG_HAS_HOST;
    }

    commit_in_meta_slot(st, &staged, req_id, flags, None);
    true
}

/// First value of a named HTTP/2 request header, as the header lookup would return it.
fn h2_header<'a>(req: &'a H2Request, target: &str) -> Option<&'a str> {
    req.headers
        .iter()
        .find(|(name, _)| &**name == target)
        .map(|(_, value)| &**value)
}

fn pack_h2_into_shared(st: &mut UvHttpShared, conn_id: u32, req: H2Request) -> bool {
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
    if req.is_ws_upgrade {
        flags |= nifra_http::abi::FLAG_IS_WS_UPGRADE;
    }
    if req.streaming_body {
        flags |= nifra_http::abi::FLAG_HAS_BODY | nifra_http::abi::FLAG_STREAM_BODY;
    }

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
    });
    let mut pending = PendingReq::new(conn_id, true, HeadStorage::Empty, Some(cold));
    if req.is_connect_tunnel {
        pending.flags |= PENDING_CONNECT;
    }
    let req_id = st.insert_pending(pending);
    commit_in_meta_slot(st, &staged, req_id, flags, None);
    st.batch_req_ids.push(req_id);
    true
}

fn pack_stream_head_into_shared(
    st: &mut UvHttpShared,
    req_id: u32,
    head: &ParsedStreamHead<'_>,
    inline_host: Option<&str>,
) -> bool {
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
    if inline_host.is_some() {
        flags |= nifra_http::abi::FLAG_HAS_HOST;
    }

    let body = (
        0,
        head.content_length.unwrap_or(0).min(u32::MAX as u64) as u32,
    );
    commit_in_meta_slot(st, &staged, req_id, flags, Some(body));
    true
}

#[derive(Clone, Copy)]
struct CompressionPlan {
    encoding: Option<nifra_http::compress::CompressionEncoding>,
    append_vary: bool,
    identity_allowed: bool,
}

fn header_needs_vary_ae(pairs: &[(&str, &str)]) -> bool {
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

fn compression_plan(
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
    if body_len == 0 || body_len < compression.min_bytes {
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
    if has_ce || no_transform || !nifra_http::compress::is_compressible_content_type(content_type) {
        return None;
    }
    let append_vary = header_needs_vary_ae(pairs);
    let (encoding, identity_allowed) =
        negotiate_pending_encoding(compression, pending, batch_heads);
    (encoding.is_some() || append_vary || !identity_allowed).then_some(CompressionPlan {
        encoding,
        append_vary,
        identity_allowed,
    })
}

fn with_compression_headers<R>(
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

fn available_response(st: &UvHttpShared, req_id: u32) -> bool {
    st.pending.get(req_id).is_some_and(|pending| {
        pending
            .cold
            .as_ref()
            .is_none_or(|cold| cold.compression_ticket == 0)
    })
}

const COMPRESSION_UNAVAILABLE: &[(&str, &str)] = &[
    ("cache-control", "no-store"),
    ("retry-after", "1"),
    ("vary", "accept-encoding"),
];

const NOT_ACCEPTABLE: &[(&str, &str)] =
    &[("cache-control", "no-store"), ("vary", "accept-encoding")];

// Bound queued work even when the shared Node pool is busy with other native I/O.
const MAX_COMPRESSION_JOBS: usize = 16;
const MAX_COMPRESSION_BYTES: usize = 32 * 1024 * 1024;

struct CompressionJob {
    req_id: u32,
    ticket: u64,
    status: u16,
    headers: Vec<(String, String)>,
    plan: CompressionPlan,
    body: Vec<u8>,
    /// The HTTP/1.1 connection whose reading waits for this reply.
    paused_conn: Option<u32>,
}

/// Write a reply under its negotiated `plan`: `output` encoded, else identity where the client
/// takes it, else a refusal.
#[allow(clippy::too_many_arguments)]
fn write_negotiated(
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

fn complete_compression(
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
fn write_response(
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

/// Zero-hop HTTP/1.1 + HTTP/2 + WebSocket server running directly on Node.js's main `libuv` event loop.
struct EnvCleanupContext {
    server: UvServer,
    shared: Rc<RefCell<UvHttpShared>>,
    closed: Rc<Cell<bool>>,
    cleanup_slot: Rc<Cell<*mut EnvCleanupContext>>,
}

#[inline(always)]
fn clear_napi_ref(raw_env: sys::napi_env, slot: &mut sys::napi_ref) {
    let r = std::mem::replace(slot, std::ptr::null_mut());
    if !r.is_null() {
        // SAFETY: `r` was created via `napi_create_reference` on `raw_env` and nulled out above.
        unsafe {
            let _ = sys::napi_delete_reference(raw_env, r);
        }
    }
}

#[inline(always)]
fn replace_napi_ref(
    env: &Env,
    raw_env: sys::napi_env,
    slot: &mut sys::napi_ref,
    cb: Option<JsFunction>,
    err_msg: &str,
) -> Result<()> {
    clear_napi_ref(raw_env, slot);
    if let Some(cb) = cb {
        let mut r = std::ptr::null_mut();
        // SAFETY: `env` and `cb` are valid N-API handles for the current JS call.
        if unsafe { sys::napi_create_reference(env.raw(), cb.raw(), 1, &mut r) }
            != sys::Status::napi_ok
        {
            return Err(Error::new(Status::GenericFailure, err_msg));
        }
        *slot = r;
    }
    Ok(())
}

#[inline(always)]
fn with_ws_state_mut(
    st: &mut UvHttpShared,
    socket_id: u32,
    f: impl FnOnce(&mut WsConnState),
) -> bool {
    if socket_id >= H2_WS_ID_BIT {
        let Some(&(cid, sid)) = st.h2_ws_map.get(&socket_id) else {
            return false;
        };
        let Some((_, ws)) = st
            .conn_meta
            .get_mut(cid)
            .and_then(|s| s.h2_ws.get_mut(&sid))
        else {
            return false;
        };
        f(ws);
        true
    } else if let Some(ws) = st
        .conn_meta
        .get_mut(socket_id)
        .and_then(|s| s.ws.as_deref_mut())
    {
        f(ws);
        true
    } else {
        false
    }
}

fn shutdown_uv_server(server: &UvServer, shared: &Rc<RefCell<UvHttpShared>>, closed: &Cell<bool>) {
    if closed.get() {
        return;
    }
    closed.set(true);
    server.close_all();
    let mut st = shared.borrow_mut();
    let st = &mut *st;
    let raw_env = st.raw_env;
    for slot in [
        &mut st.on_batch_ref,
        &mut st.on_writable_ref,
        &mut st.on_aborted_ref,
        &mut st.on_req_body_ref,
        &mut st.on_ws_open_ref,
        &mut st.on_ws_message_ref,
        &mut st.on_ws_close_ref,
        &mut st.on_ws_drain_ref,
        &mut st.on_connect_data_ref,
        &mut st.on_connect_end_ref,
        &mut st.on_connect_drain_ref,
    ] {
        clear_napi_ref(raw_env, slot);
    }
    st.ws_topics.clear();
    st.h2_ws_map.clear();
    st.tunnel_map.clear();
    st.pending.clear();
    st.batch_slice_pending = 0;
    st.conn_meta.clear_all();
}

unsafe extern "C" fn on_env_cleanup(arg: *mut c_void) {
    if arg.is_null() {
        return;
    }
    let ctx = Box::from_raw(arg as *mut EnvCleanupContext);
    ctx.cleanup_slot.set(std::ptr::null_mut());
    shutdown_uv_server(&ctx.server, &ctx.shared, &ctx.closed);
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum SendWsOutcome {
    Sent,
    Backpressured,
    Closed,
}

fn close_h2_ws_stream_on_bp(
    server: &UvServer,
    shared: &Rc<RefCell<UvHttpShared>>,
    conn_id: u32,
    stream_id: u32,
    socket_id: u32,
) {
    let close_notify = {
        let mut st = shared.borrow_mut();
        let UvHttpShared {
            ref mut conn_meta,
            ref mut h2_ws_map,
            ref mut ws_topics,
            ref mut scratch_frame,
            raw_env,
            on_ws_close_ref,
            ..
        } = *st;
        h2_ws_map.remove(&socket_id);
        let removed = conn_meta
            .get_mut(conn_id)
            .and_then(|s| s.h2_ws.remove(&stream_id));
        if let Some(slot) = conn_meta.get_mut(conn_id) {
            if let Some(h2) = slot.h2.as_deref_mut() {
                scratch_frame.clear();
                h2.reset_stream(stream_id, 0x8, scratch_frame);
                let _ = server.write_to_conn(conn_id, scratch_frame, false);
            }
        }
        if let Some((_, mut ws)) = removed {
            for topic in std::mem::take(&mut ws.topics) {
                if let Some(list) = ws_topics.get_mut(&topic) {
                    list.retain(|&id| id != socket_id);
                    if list.is_empty() {
                        ws_topics.remove(&topic);
                    }
                }
            }
            if !ws.close_emitted && !on_ws_close_ref.is_null() {
                Some((raw_env, on_ws_close_ref))
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some((raw_env, close_ref)) = close_notify {
        // SAFETY: `shared` borrow ended above and `raw_env`/`close_ref` are live on the loop thread.
        unsafe { call_js_ws_close(raw_env, close_ref, socket_id, 1006, "") };
    }
}

type PublishedFrames = [Option<Vec<u8>>; 8];

fn published_deflate_frame<'a>(
    frames: &'a mut PublishedFrames,
    ws: &mut WsConnState,
    pool: &mut Option<SharedCompressorPool>,
    opcode: u8,
    bytes: &[u8],
) -> Option<&'a [u8]> {
    let bits = ws.conn.shared_deflate_window(bytes.len())?;
    let frame = frames.get_mut(usize::from(bits.checked_sub(8)?))?;
    Some(frame.get_or_insert_with(|| {
        let mut encoded = Vec::new();
        ws.conn.encode_server_message(
            opcode,
            bytes,
            pool.as_mut().map(|pool| pool.get_mut(bits)),
            &mut encoded,
        );
        encoded
    }))
}

fn send_ws_frame(
    server: &UvServer,
    shared: &Rc<RefCell<UvHttpShared>>,
    socket_id: u32,
    opcode: u8,
    bytes: &[u8],
) -> SendWsOutcome {
    send_ws_frame_with_cache(server, shared, socket_id, opcode, bytes, None)
}

fn send_ws_frame_with_cache(
    server: &UvServer,
    shared: &Rc<RefCell<UvHttpShared>>,
    socket_id: u32,
    opcode: u8,
    bytes: &[u8],
    frames: Option<&mut PublishedFrames>,
) -> SendWsOutcome {
    let mut close_h2_stream: Option<(u32, u32)> = None;
    let outcome = {
        let mut st = shared.borrow_mut();
        let max_bp = st.ws_max_backpressure;
        let close_on_bp = st.ws_close_on_backpressure_limit;
        if socket_id >= H2_WS_ID_BIT {
            let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                return SendWsOutcome::Closed;
            };
            let stream_queued = st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h2.as_deref())
                .map_or(0, |h2| h2.stream_queued_bytes(stream_id));
            if max_bp > 0
                && (stream_queued >= max_bp || server.backpressured_bytes(conn_id) >= max_bp)
            {
                if close_on_bp {
                    close_h2_stream = Some((conn_id, stream_id));
                }
                SendWsOutcome::Closed
            } else {
                let UvHttpShared {
                    ref mut conn_meta,
                    ref mut ws_shared_pool,
                    ref mut scratch_frame,
                    ..
                } = *st;
                let Some(slot) = conn_meta.get_mut(conn_id) else {
                    return SendWsOutcome::Closed;
                };
                let mut encoded = Vec::new();
                let Some((_, ws)) = slot.h2_ws.get_mut(&stream_id) else {
                    return SendWsOutcome::Closed;
                };
                let cached = frames.and_then(|frames| {
                    published_deflate_frame(frames, ws, ws_shared_pool, opcode, bytes)
                });
                let frame = match cached {
                    Some(frame) => frame,
                    None => {
                        let shared_comp = ws.conn.deflate_server_window_bits().and_then(|bits| {
                            ws_shared_pool.as_mut().map(|pool| pool.get_mut(bits))
                        });
                        ws.conn
                            .encode_server_message(opcode, bytes, shared_comp, &mut encoded);
                        &encoded
                    }
                };
                let Some(h2) = slot.h2.as_deref_mut() else {
                    return SendWsOutcome::Closed;
                };
                scratch_frame.clear();
                let room = h2.write_stream_data(stream_id, frame, false, scratch_frame);
                let after_stream = h2.stream_queued_bytes(stream_id);
                let res = server.write_to_conn(conn_id, scratch_frame, false);
                let hit_bp = !room
                    || res == WriteResult::Backpressured
                    || (max_bp > 0 && after_stream > max_bp);
                if res == WriteResult::Closed {
                    SendWsOutcome::Closed
                } else if hit_bp {
                    if close_on_bp {
                        close_h2_stream = Some((conn_id, stream_id));
                        SendWsOutcome::Closed
                    } else {
                        SendWsOutcome::Backpressured
                    }
                } else {
                    SendWsOutcome::Sent
                }
            }
        } else if max_bp > 0 && server.backpressured_bytes(socket_id) >= max_bp {
            if close_on_bp {
                server.close_conn(socket_id);
            }
            SendWsOutcome::Closed
        } else {
            let UvHttpShared {
                ref mut conn_meta,
                ref mut ws_shared_pool,
                ref mut scratch_frame,
                ..
            } = *st;
            let Some(ws) = conn_meta
                .get_mut(socket_id)
                .filter(|s| s.ws_sendable())
                .and_then(|s| s.ws.as_deref_mut())
            else {
                return SendWsOutcome::Closed;
            };
            let shared_comp = ws
                .conn
                .deflate_server_window_bits()
                .and_then(|bits| ws_shared_pool.as_mut().map(|pool| pool.get_mut(bits)));
            scratch_frame.clear();
            ws.conn
                .encode_server_message(opcode, bytes, shared_comp, scratch_frame);
            let res = server.write_to_conn(socket_id, scratch_frame, false);
            match res {
                WriteResult::Written => SendWsOutcome::Sent,
                WriteResult::Backpressured => {
                    if close_on_bp {
                        server.close_conn(socket_id);
                        SendWsOutcome::Closed
                    } else {
                        SendWsOutcome::Backpressured
                    }
                }
                WriteResult::Closed => SendWsOutcome::Closed,
            }
        }
    };
    if let Some((conn_id, stream_id)) = close_h2_stream {
        close_h2_ws_stream_on_bp(server, shared, conn_id, stream_id, socket_id);
    }
    outcome
}

fn publish_ws_topic(
    server: &UvServer,
    shared: &Rc<RefCell<UvHttpShared>>,
    topic: &str,
    opcode: u8,
    bytes: &[u8],
    exclude_socket_id: Option<u32>,
) -> u32 {
    let targets: Vec<u32> = {
        let st = shared.borrow();
        let Some(list) = st.ws_topics.get(topic) else {
            return 0;
        };
        list.iter()
            .copied()
            .filter(|&id| Some(id) != exclude_socket_id)
            .collect()
    };
    if targets.is_empty() {
        return 0;
    }

    let mut delivered = 0u32;
    let mut frames: PublishedFrames = Default::default();
    for socket_id in targets {
        let st = shared.borrow_mut();
        let max_bp = st.ws_max_backpressure;
        let close_on_bp = st.ws_close_on_backpressure_limit;
        if socket_id >= H2_WS_ID_BIT {
            drop(st);
            if send_ws_frame_with_cache(server, shared, socket_id, opcode, bytes, Some(&mut frames))
                != SendWsOutcome::Closed
            {
                delivered += 1;
            }
            continue;
        }
        let mut st = st;
        if max_bp > 0 && server.backpressured_bytes(socket_id) >= max_bp {
            if close_on_bp {
                server.close_conn(socket_id);
            }
            continue;
        }
        let UvHttpShared {
            ref mut conn_meta,
            ref mut ws_shared_pool,
            ..
        } = *st;
        let Some(ws) = conn_meta
            .get_mut(socket_id)
            .filter(|s| s.ws_sendable())
            .and_then(|s| s.ws.as_deref_mut())
        else {
            continue;
        };
        let frame_slice =
            match published_deflate_frame(&mut frames, ws, ws_shared_pool, opcode, bytes) {
                Some(frame) => frame,
                None => frames[0].get_or_insert_with(|| {
                    let mut frame = Vec::new();
                    write_server_frame(opcode, bytes, &mut frame);
                    frame
                }),
            };
        let res = server.write_to_conn(socket_id, frame_slice, false);
        if res == WriteResult::Backpressured && close_on_bp {
            server.close_conn(socket_id);
        } else if res != WriteResult::Closed {
            delivered += 1;
        }
    }
    delivered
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
        batch_slice_pending: 0,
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

#[napi(object)]
pub struct BatchBuffers {
    pub in_meta: Uint32Array,
    pub in_data: Buffer,
    pub out_meta: Uint32Array,
    pub out_data: Buffer,
    pub in_slot_u32s: u32,
    pub out_slot_u32s: u32,
}

/// Offline / unit-test batch harness for exercising `parseHttp1Batch` without sockets.
#[napi]
pub struct NifraEngine {
    templates: PreparedTemplates,
    limits: ParseLimits,
    in_meta: Vec<u32>,
    in_data: Vec<u8>,
    out_meta: Vec<u32>,
    out_data: Vec<u8>,
}

#[napi]
impl NifraEngine {
    #[napi(constructor, catch_unwind)]
    pub fn new(max_body_size: Option<u32>, oversize_window: Option<u32>) -> Self {
        let mut limits = ParseLimits::default();
        if let Some(v) = max_body_size {
            limits.max_body_size = v as usize;
        }
        if let Some(v) = oversize_window {
            limits.oversize_window = v as usize;
        }
        Self {
            templates: PreparedTemplates::default(),
            limits,
            in_meta: vec![0u32; DEFAULT_IN_SLOTS * IN_SLOT_U32S],
            in_data: vec![0u8; DEFAULT_IN_DATA_BYTES],
            out_meta: vec![0u32; DEFAULT_OUT_SLOTS * OUT_SLOT_U32S],
            out_data: vec![0u8; DEFAULT_OUT_DATA_BYTES],
        }
    }

    #[napi(catch_unwind)]
    pub fn prepare_response(&mut self, status: u16, flat_headers: Vec<String>) -> u32 {
        with_flat_header_pairs(&flat_headers, |pairs| {
            self.templates.register(status, pairs)
        })
    }

    #[napi(catch_unwind)]
    pub fn parse_http1_batch(&mut self, raw: Buffer) -> Result<u32> {
        let slice = raw.as_ref();
        let mut offset = 0usize;
        let mut req_id = 1u32;
        let mut packer = BatchPacker::new(&mut self.in_meta, &mut self.in_data);
        while offset < slice.len() {
            match parse_http1(&slice[offset..], self.limits) {
                Ok(ParseStatus::Complete(parsed)) => {
                    if !packer.push(req_id, &parsed) {
                        break;
                    }
                    offset += parsed.total_bytes;
                    req_id += 1;
                }
                Ok(ParseStatus::Incomplete) | Ok(ParseStatus::StreamHead(_)) => break,
                Err(err) => {
                    return Err(Error::new(
                        Status::InvalidArg,
                        format!("HTTP/1.1 parse error: {err:?}"),
                    ));
                }
            }
        }
        Ok(packer.count() as u32)
    }

    #[napi(catch_unwind)]
    pub fn get_batch_buffers(&self) -> BatchBuffers {
        BatchBuffers {
            in_meta: Uint32Array::new(self.in_meta.clone()),
            in_data: Buffer::from(self.in_data.as_slice()),
            out_meta: Uint32Array::new(self.out_meta.clone()),
            out_data: Buffer::from(self.out_data.as_slice()),
            in_slot_u32s: IN_SLOT_U32S as u32,
            out_slot_u32s: OUT_SLOT_U32S as u32,
        }
    }
}

/// Standalone blocking mio HTTP/1.1 echo benchmark runner.
#[napi(catch_unwind)]
pub fn serve_echo_blocking(host: String, port: u16) -> Result<()> {
    let mut routes = FastRoutes::default();
    routes.add_static_get(
        "/health".into(),
        200,
        &[("content-type", "application/json")],
        br#"{"ok":true}"#,
    );
    routes.add_param_get(
        "/user/".into(),
        "".into(),
        200,
        &[("content-type", "text/plain; charset=utf-8")],
    );

    let mut templates = PreparedTemplates::default();
    let json_ok = templates.register(200, &[("content-type", "application/json")]);
    let not_found = templates.register(404, &[("content-type", "text/plain; charset=utf-8")]);
    let bad_req = templates.register(400, &[("content-type", "text/plain; charset=utf-8")]);

    let cfg = SocketConfig::default();
    let (listener, _addr) = bind_tcp_listener(&host, port, cfg)
        .map_err(|e| Error::new(Status::GenericFailure, e.to_string()))?;
    let limits = ParseLimits::default();

    run_mio_loop(listener, cfg, |read_buf, write_buf| {
        let mut consumed = 0usize;
        let mut close_after = false;
        while consumed < read_buf.len() {
            match parse_http1(&read_buf[consumed..], limits) {
                Ok(ParseStatus::Complete(req)) => {
                    consumed += req.total_bytes;
                    if req.method_idx == 0 && routes.try_match_get(req.path, write_buf) {
                        // Native fast-path hit.
                    } else if req.method_idx == 1 && req.path == "/users" {
                        templates.write_prepared(json_ok, req.body.as_ref(), write_buf);
                    } else {
                        templates.write_prepared(not_found, b"Not Found", write_buf);
                    }
                    if !req.keep_alive {
                        close_after = true;
                        break;
                    }
                }
                Ok(ParseStatus::Incomplete) | Ok(ParseStatus::StreamHead(_)) => break,
                Err(_) => {
                    templates.write_prepared(bad_req, b"Bad Request", write_buf);
                    return ConnAction::CloseAfterWrite {
                        consumed: read_buf.len(),
                    };
                }
            }
        }
        if close_after {
            ConnAction::CloseAfterWrite { consumed }
        } else {
            ConnAction::Continue { consumed }
        }
    })
    .map_err(|e| Error::new(Status::GenericFailure, e.to_string()))
}
