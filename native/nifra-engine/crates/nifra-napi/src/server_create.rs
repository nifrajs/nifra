//! `create_uv_server` factory: TLS, H2, WebSocket, and io backend initialization.

use super::*;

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
        queued_write_at: None,
        continue_owed: 0,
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
