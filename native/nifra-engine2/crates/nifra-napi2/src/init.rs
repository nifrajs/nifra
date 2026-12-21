//! Server construction entrypoint (`create_engine2_server`).

use std::cell::RefCell;
use std::rc::Rc;

use napi::bindgen_prelude::*;
use napi::{sys, NapiRaw};
use napi_derive::napi;
use nifra_http2::abi::{
    DEFAULT_IN_DATA_BYTES, DEFAULT_IN_SLOTS, DEFAULT_OUT_DATA_BYTES, DEFAULT_OUT_SLOTS,
    IN_SLOT_U32S, OUT_SLOT_U32S,
};
use nifra_http2::h1::PreparedTemplates;
use nifra_io2::{ListenerSource, UvServer};

use crate::batch::SharedState;
use crate::dispatch::H1Callbacks;
use crate::options::Engine2Options;
use crate::server::Engine2Server;
use crate::slab::{ConnMetaTable, PendingSlab, SharedSlab};
use crate::tls::build_tls_holder;

#[napi]
pub fn create_engine2_server(
    env: Env,
    host: String,
    port: u32,
    on_batch: JsFunction,
    options: Option<Engine2Options>,
) -> Result<Engine2Server> {
    let port_u16 = u16::try_from(port)
        .map_err(|_| Error::from_reason(format!("port out of range (0..=65535): {port}")))?;
    let opts = options.unwrap_or_default();
    let http2_enabled = opts.http2.unwrap_or(false);
    let tls_holder = build_tls_holder(opts.tls.as_ref(), http2_enabled)?;

    let mut uv_loop: *mut sys::uv_loop_s = std::ptr::null_mut();
    // SAFETY: Retrieve Node's active `uv_loop_t*` for this environment.
    let rc = unsafe { sys::napi_get_uv_event_loop(env.raw(), &mut uv_loop) };
    if rc != sys::Status::napi_ok || uv_loop.is_null() {
        return Err(Error::from_reason("failed to acquire Node uv_loop"));
    }

    let mut on_batch_ref = std::ptr::null_mut();
    // SAFETY: Retain a strong reference to `on_batch` until `close()`.
    let rc = unsafe { sys::napi_create_reference(env.raw(), on_batch.raw(), 1, &mut on_batch_ref) };
    if rc != sys::Status::napi_ok {
        return Err(Error::from_reason("failed to ref onBatch callback"));
    }

    let mut templates = PreparedTemplates::default();
    let plain = [("content-type", "text/plain; charset=utf-8")];
    let bad_req_tpl = templates.register(400, &plain);
    let uri_too_large_tpl = templates.register(414, &plain);
    let headers_too_large_tpl = templates.register(431, &plain);
    let h2_unsupported_tpl = templates.register(505, &plain);
    let overloaded_tpl = templates.register(503, &plain);

    let ws_max_message_size = opts.ws_max_message_size.unwrap_or(16 * 1024 * 1024) as usize;
    let ws_max_backpressure = opts.ws_max_backpressure.unwrap_or(0) as usize;
    let ws_close_on_backpressure_limit = opts.ws_close_on_backpressure_limit.unwrap_or(false);
    let ws_max_lifetime_ms = opts.ws_max_lifetime_ms.map_or(0, u64::from);
    let ws_deflate = opts.ws_deflate_config();
    let shared = Rc::new(RefCell::new(SharedState {
        raw_env: env.raw(),
        on_batch_ref,
        on_writable_ref: std::ptr::null_mut(),
        on_aborted_ref: std::ptr::null_mut(),
        on_ws_message_ref: std::ptr::null_mut(),
        on_ws_close_ref: std::ptr::null_mut(),
        on_ws_drain_ref: std::ptr::null_mut(),
        on_tunnel_data_ref: std::ptr::null_mut(),
        on_tunnel_close_ref: std::ptr::null_mut(),
        on_tunnel_drain_ref: std::ptr::null_mut(),
        on_tunnel_eof_ref: std::ptr::null_mut(),
        on_req_body_ref: std::ptr::null_mut(),
        ws_max_message_size,
        ws_max_backpressure,
        ws_close_on_backpressure_limit,
        ws_max_lifetime_ms,
        ws_deflate,
        ws_pubsub: crate::ws_pubsub::WsPubSub::default(),
        http2_enabled,
        h2_config: opts.h2_config(),
        limits: opts.parse_limits(),
        compression: opts.compression_config(),
        templates,
        fast_routes: nifra_http2::h1::FastRouteTable::default(),
        bad_req_tpl,
        uri_too_large_tpl,
        headers_too_large_tpl,
        h2_unsupported_tpl,
        overloaded_tpl,
        in_meta: SharedSlab::new(DEFAULT_IN_SLOTS * IN_SLOT_U32S * 4, 16),
        in_data: SharedSlab::new(DEFAULT_IN_DATA_BYTES, 16),
        out_meta: SharedSlab::new(DEFAULT_OUT_SLOTS * OUT_SLOT_U32S * 4, 16),
        out_data: SharedSlab::new(DEFAULT_OUT_DATA_BYTES, 16),
        batch_count: 0,
        dispatching_batch_count: 0,
        batch_data_pos: 0,
        batch_heads: Vec::with_capacity(64 * 1024),
        batch_req_ids: Vec::with_capacity(DEFAULT_IN_SLOTS),
        batch_slice_pending: 0,
        output_staged: false,
        pending: PendingSlab::with_capacity(256),
        conns: ConnMetaTable::with_capacity(256),
        scratch_frame: Vec::with_capacity(4096),
        deferred_aborts: Vec::new(),
        deferred_ws_closes: Vec::new(),
        deferred_tunnel_closes: Vec::new(),
        deferred_writables: Vec::new(),
        pending_writable: Vec::new(),
        pending_tunnel_drain: Vec::new(),
        pending_ws_drain: Vec::new(),
        h2_tunnels: std::collections::HashMap::new(),
        next_h2_tunnel_id: 0x8000_0001,
        h2_ws: nifra_http2::h2::U32Map::default(),
        next_h2_ws_id: 0x8000_0001,
    }));

    let callbacks = Box::new(H1Callbacks {
        shared: Rc::clone(&shared),
    });
    let source = if let Some(fd) = opts.listener_fd {
        ListenerSource::InheritedFd(fd)
    } else if let Some(ref path) = opts.unix_path {
        ListenerSource::Unix(path.as_str())
    } else {
        ListenerSource::Tcp {
            host: &host,
            port: port_u16,
        }
    };
    // SAFETY: `uv_loop` is live on this Node.js thread.
    let server = unsafe {
        UvServer::start_with_source(
            uv_loop.cast(),
            source,
            opts.socket_config(),
            tls_holder,
            callbacks,
        )
    }
    .map_err(|e| {
        // SAFETY: Clean up `on_batch_ref` on bind failure.
        unsafe {
            let _ = sys::napi_delete_reference(env.raw(), on_batch_ref);
        }
        Error::from_reason(e.to_string())
    })?;

    Ok(Engine2Server::new(server, shared))
}
