//! N-API `Engine2Server` exports bridging `@nifrajs/node-engine2` to `nifra-io2` + `nifra-http2`.

use std::cell::RefCell;
use std::rc::Rc;

use napi::bindgen_prelude::*;
use napi_derive::napi;
use nifra_http2::date;
use nifra_io2::UvServer;

use crate::batch::SharedState;
use crate::callbacks::{replace_cb_ref, EnvCleanupHook};
use crate::connect::{tunnel_accept, tunnel_close, tunnel_write};
use crate::flush::{finish_block, finish_prepared, flush_batch, FlushStamp};
use crate::server_ops as ops;
use crate::slab_bridge::build_shared_buffers_obj;
use crate::stream::{
    send_informational, stream_abort, stream_end, stream_write_chunk, stream_write_head,
};
use crate::tls::{TlsServerOptions, TlsSniOptions};
use crate::ws::{
    ws_close, ws_cork_begin, ws_cork_end, ws_get_buffered_amount, ws_send, ws_upgrade,
};
use crate::ws_pubsub::ws_publish;

#[napi]
pub struct Engine2Server {
    server: UvServer,
    shared: Rc<RefCell<SharedState>>,
    cleanup: RefCell<EnvCleanupHook>,
}

impl Engine2Server {
    pub(crate) fn new(server: UvServer, shared: Rc<RefCell<SharedState>>) -> Self {
        let raw_env = shared.borrow().raw_env;
        let cleanup = RefCell::new(EnvCleanupHook::register(raw_env, &server));
        Self {
            server,
            shared,
            cleanup,
        }
    }

    /// Runs one request-scoped native step. A panic leaves the request half-finished with no
    /// response coming, so the connection is closed and its other requests are aborted.
    fn contain_request<R>(
        &self,
        req_id: u32,
        on_panic: R,
        step: impl FnOnce(&mut SharedState) -> R,
    ) -> R {
        let conn_id = self.shared.borrow().pending.get(req_id).map(|p| p.conn_id);
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            step(&mut self.shared.borrow_mut())
        }));
        match outcome {
            Ok(value) => value,
            Err(_) => {
                let mut st = self.shared.borrow_mut();
                let failed = conn_id.or_else(|| st.remove_pending(req_id).map(|p| p.conn_id));
                if let Some(cid) = failed {
                    self.server.close_conn(cid);
                    crate::dispatch_events::abort_conn_siblings(&mut st, cid);
                }
                on_panic
            }
        }
    }

    fn with_flush_stamp(
        &self,
        st: &mut SharedState,
        f: impl FnOnce(&UvServer, &mut SharedState, &mut FlushStamp<'_>) -> bool,
    ) -> bool {
        let mut frame = std::mem::take(&mut st.scratch_frame);
        let (sec, date_text) = date::now_cached();
        let mut stamp = FlushStamp {
            sec,
            date_text: &date_text,
            frame: &mut frame,
            out_conn_id: None,
            shared: &self.shared,
        };
        let ok = f(&self.server, st, &mut stamp);
        st.restore_scratch_frame(frame);
        ok
    }
}

#[napi]
impl Engine2Server {
    #[napi(getter)]
    pub fn port(&self) -> u32 {
        u32::from(self.server.port())
    }

    #[napi]
    pub fn shared_buffers(&self, env: Env) -> Result<Object> {
        let st = self.shared.borrow();
        build_shared_buffers_obj(env, &st.in_meta, &st.in_data, &st.out_meta, &st.out_data)
    }

    #[napi]
    pub fn set_stream_callbacks(
        &self,
        env: Env,
        on_writable: Option<JsFunction>,
        on_aborted: Option<JsFunction>,
    ) -> Result<()> {
        let mut st = self.shared.borrow_mut();
        replace_cb_ref(env, &mut st.on_writable_ref, on_writable)?;
        replace_cb_ref(env, &mut st.on_aborted_ref, on_aborted)
    }

    #[napi]
    pub fn set_req_body_callback(&self, env: Env, on_req_body: Option<JsFunction>) -> Result<()> {
        replace_cb_ref(
            env,
            &mut self.shared.borrow_mut().on_req_body_ref,
            on_req_body,
        )
    }

    fn pending_conn_h2(st: &SharedState, req_id: u32) -> Option<(u32, Option<u32>)> {
        st.pending
            .get(req_id)
            .map(|p| (p.conn_id, p.h2_stream_id()))
    }

    #[napi(catch_unwind)]
    pub fn pause_request_body(&self, req_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        let Some((conn_id, h2_sid)) = Self::pending_conn_h2(&st, req_id) else {
            return false;
        };
        if let Some(sid) = h2_sid {
            crate::h2::h2_pause_stream_body(&mut st, conn_id, sid)
        } else {
            self.server.pause_read(conn_id)
        }
    }

    #[napi(catch_unwind)]
    pub fn resume_request_body(&self, req_id: u32) -> bool {
        let ok = {
            let mut st = self.shared.borrow_mut();
            let Some((conn_id, h2_sid)) = Self::pending_conn_h2(&st, req_id) else {
                return false;
            };
            if let Some(sid) = h2_sid {
                crate::h2::h2_resume_stream_body(&self.server, &mut st, conn_id, sid)
            } else {
                self.server.resume_read(conn_id)
            }
        };
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi]
    pub fn set_ws_callbacks(
        &self,
        env: Env,
        on_message: Option<JsFunction>,
        on_close: Option<JsFunction>,
        on_drain: Option<JsFunction>,
    ) -> Result<()> {
        let mut st = self.shared.borrow_mut();
        replace_cb_ref(env, &mut st.on_ws_message_ref, on_message)?;
        replace_cb_ref(env, &mut st.on_ws_close_ref, on_close)?;
        replace_cb_ref(env, &mut st.on_ws_drain_ref, on_drain)
    }

    #[napi(catch_unwind)]
    pub fn ws_upgrade(
        &self,
        req_id: u32,
        protocol: Option<String>,
        flat_headers: Option<Vec<String>>,
        deflate: Option<crate::options::WsDeflateOptions>,
    ) -> Option<u32> {
        let hdrs = flat_headers.unwrap_or_default();
        let base = self.shared.borrow().ws_deflate;
        let res = ws_upgrade(
            &self.server,
            &mut self.shared.borrow_mut(),
            req_id,
            protocol.as_deref(),
            &hdrs,
            deflate.map(|o| o.apply(base)),
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        if let Some(ws_id) = res {
            if crate::ws::is_h2_ws_id(ws_id) {
                crate::ws::flush_pending_h2_ws_events(&self.server, &self.shared, ws_id);
                ops::fire_deferred_aborts(&self.shared);
                ops::fire_deferred_tunnel_closes(&self.shared);
                ops::fire_deferred_ws_closes(&self.shared);
            }
        }
        res
    }

    #[napi(catch_unwind)]
    pub fn ws_send(&self, ws_id: u32, is_binary: bool, payload: Buffer) -> bool {
        let ok = ws_send(
            &self.server,
            &mut self.shared.borrow_mut(),
            ws_id,
            is_binary,
            payload.as_ref(),
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi(catch_unwind)]
    pub fn ws_send_text(&self, ws_id: u32, payload: String) -> bool {
        let ok = ws_send(
            &self.server,
            &mut self.shared.borrow_mut(),
            ws_id,
            false,
            payload.as_bytes(),
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi(catch_unwind)]
    pub fn ws_send_batch(&self, ws_id: u32, is_binary: bool, payloads: Vec<Buffer>) -> u32 {
        let mut sent = 0u32;
        {
            let mut st = self.shared.borrow_mut();
            let _ = ws_cork_begin(&mut st, ws_id);
            for p in &payloads {
                if ws_send(&self.server, &mut st, ws_id, is_binary, p.as_ref()) {
                    sent = sent.saturating_add(1);
                } else {
                    break;
                }
            }
            if !ws_cork_end(&self.server, &mut st, ws_id) {
                sent = 0;
            }
        }
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        sent
    }

    #[napi(catch_unwind)]
    pub fn ws_cork_begin(&self, ws_id: u32) -> bool {
        ws_cork_begin(&mut self.shared.borrow_mut(), ws_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_cork_end(&self, ws_id: u32) -> bool {
        let ok = ws_cork_end(&self.server, &mut self.shared.borrow_mut(), ws_id);
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi(catch_unwind)]
    pub fn ws_get_buffered_amount(&self, ws_id: u32) -> u32 {
        ws_get_buffered_amount(&self.server, &mut self.shared.borrow_mut(), ws_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_subscribe(&self, ws_id: u32, topic: String) -> bool {
        let mut st = self.shared.borrow_mut();
        if !crate::ws::ws_is_open(&st, ws_id) {
            return false;
        }
        st.ws_pubsub.subscribe(ws_id, &topic);
        true
    }

    #[napi(catch_unwind)]
    pub fn ws_unsubscribe(&self, ws_id: u32, topic: String) -> bool {
        self.shared
            .borrow_mut()
            .ws_pubsub
            .unsubscribe(ws_id, &topic);
        true
    }

    #[napi(catch_unwind)]
    pub fn ws_publish(
        &self,
        topic: String,
        is_binary: bool,
        payload: Buffer,
        exclude_id: Option<u32>,
    ) -> u32 {
        let count = ws_publish(
            &self.server,
            &mut self.shared.borrow_mut(),
            &topic,
            is_binary,
            payload.as_ref(),
            exclude_id,
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        count
    }

    #[napi(catch_unwind)]
    pub fn ws_publish_text(&self, topic: String, payload: String, exclude_id: Option<u32>) -> u32 {
        let count = ws_publish(
            &self.server,
            &mut self.shared.borrow_mut(),
            &topic,
            false,
            payload.as_bytes(),
            exclude_id,
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        count
    }

    #[napi]
    pub fn ws_get_remote_address(&self, ws_id: u32) -> Option<String> {
        ops::ws_get_remote_address(&self.server, &mut self.shared.borrow_mut(), ws_id)
    }

    #[napi]
    pub fn ws_get_peer_certificates(&self, ws_id: u32) -> Option<Vec<Buffer>> {
        ops::ws_get_peer_certs(&self.server, &mut self.shared.borrow_mut(), ws_id)
    }

    #[napi(catch_unwind)]
    pub fn ws_close(&self, ws_id: u32, code: Option<u32>, reason: Option<String>) -> bool {
        let ok = ws_close(
            &self.server,
            &mut self.shared.borrow_mut(),
            ws_id,
            code.unwrap_or(1000) as u16,
            reason.as_deref().unwrap_or(""),
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi]
    pub fn set_tunnel_callbacks(
        &self,
        env: Env,
        on_data: Option<JsFunction>,
        on_close: Option<JsFunction>,
        on_drain: Option<JsFunction>,
        on_eof: Option<JsFunction>,
    ) -> Result<()> {
        let mut st = self.shared.borrow_mut();
        replace_cb_ref(env, &mut st.on_tunnel_data_ref, on_data)?;
        replace_cb_ref(env, &mut st.on_tunnel_close_ref, on_close)?;
        replace_cb_ref(env, &mut st.on_tunnel_drain_ref, on_drain)?;
        replace_cb_ref(env, &mut st.on_tunnel_eof_ref, on_eof)
    }

    #[napi(catch_unwind)]
    pub fn tunnel_pause_read(&self, tunnel_id: u32) -> bool {
        if tunnel_id & 0x8000_0000 != 0 {
            let mut st = self.shared.borrow_mut();
            let Some(&(conn_id, stream_id)) = st.h2_tunnels.get(&tunnel_id) else {
                return false;
            };
            let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) else {
                return false;
            };
            return h2.conn.pause_connect_stream(stream_id);
        }
        self.server.pause_read(tunnel_id)
    }

    #[napi(catch_unwind)]
    pub fn tunnel_resume_read(&self, tunnel_id: u32) -> bool {
        if tunnel_id & 0x8000_0000 != 0 {
            let (resumed, closed) = {
                let mut st = self.shared.borrow_mut();
                let Some(&(conn_id, stream_id)) = st.h2_tunnels.get(&tunnel_id) else {
                    return false;
                };
                let mut frame = std::mem::take(&mut st.scratch_frame);
                frame.clear();
                let (resumed, closed) =
                    if let Some(h2) = st.conns.get_mut(conn_id).and_then(|c| c.h2.as_mut()) {
                        let ok = h2.conn.resume_connect_stream(stream_id, &mut frame);
                        let closed = !frame.is_empty()
                            && self.server.write_to_conn(conn_id, &frame, false)
                                == nifra_io2::WriteResult::Closed;
                        (ok, closed)
                    } else {
                        (false, false)
                    };
                st.restore_scratch_frame(frame);
                if closed {
                    crate::dispatch_events::abort_conn_siblings(&mut st, conn_id);
                }
                (resumed, closed)
            };
            ops::fire_deferred_aborts(&self.shared);
            ops::fire_deferred_tunnel_closes(&self.shared);
            ops::fire_deferred_ws_closes(&self.shared);
            return resumed && !closed;
        }
        self.server.resume_read(tunnel_id)
    }

    #[napi(catch_unwind)]
    pub fn tunnel_take_head(&self, req_id: u32) -> Option<Buffer> {
        let mut st = self.shared.borrow_mut();
        let conn_id = st.pending.get(req_id)?.conn_id;
        let head = st.conns.get_mut(conn_id)?.tunnel_head.take()?;
        Some(Buffer::from(head))
    }

    #[napi(catch_unwind)]
    pub fn tunnel_accept(&self, req_id: u32, send_established: bool) -> Option<u32> {
        let res = tunnel_accept(
            &self.server,
            &mut self.shared.borrow_mut(),
            req_id,
            send_established,
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        if let Some(tid) = res {
            crate::connect::flush_pending_connect_events(&self.shared, tid);
        }
        res
    }

    #[napi(catch_unwind)]
    pub fn tunnel_write(&self, conn_id: u32, data: Buffer) -> u32 {
        let status = tunnel_write(
            &self.server,
            &mut self.shared.borrow_mut(),
            conn_id,
            data.as_ref(),
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        status
    }

    #[napi(catch_unwind)]
    pub fn tunnel_close(&self, conn_id: u32, graceful: Option<bool>) -> bool {
        let ok = tunnel_close(
            &self.server,
            &mut self.shared.borrow_mut(),
            conn_id,
            graceful.unwrap_or(false),
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi(catch_unwind)]
    pub fn register_template(&self, status: u32, headers: Vec<String>) -> u32 {
        #[cfg(feature = "fault-injection")]
        assert_ne!(status, 299, "injected fault");
        ops::register_template(&mut self.shared.borrow_mut(), status, &headers)
    }

    #[napi]
    pub fn set_static_route(
        &self,
        path: String,
        status: u32,
        flat_headers: Vec<String>,
        body: Buffer,
    ) {
        let mut st = self.shared.borrow_mut();
        let tpl = ops::register_template(&mut st, status, &flat_headers);
        st.fast_routes.set_static_get(path, tpl, body.to_vec());
    }

    #[napi]
    pub fn set_static_post_route(
        &self,
        path: String,
        status: u32,
        flat_headers: Vec<String>,
        body: Buffer,
    ) {
        let mut st = self.shared.borrow_mut();
        let tpl = ops::register_template(&mut st, status, &flat_headers);
        st.fast_routes.set_static_post(path, tpl, body.to_vec());
    }

    #[napi]
    pub fn set_param_route(
        &self,
        prefix: String,
        suffix: String,
        status: u32,
        flat_headers: Vec<String>,
    ) {
        let mut st = self.shared.borrow_mut();
        let tpl = ops::register_template(&mut st, status, &flat_headers);
        st.fast_routes.set_param_get(prefix, suffix, tpl);
    }

    #[napi(catch_unwind)]
    pub fn flush_responses(&self, count: u32) {
        flush_batch(
            &self.server,
            &self.shared,
            &mut self.shared.borrow_mut(),
            count,
        );
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ops::fire_deferred_writables(&self.shared);
    }

    #[napi(catch_unwind)]
    pub fn respond_prepared(&self, req_id: u32, template_id: u32, body: Buffer) -> bool {
        let ok = self.contain_request(req_id, false, |st| {
            self.with_flush_stamp(st, |server, st, stamp| {
                finish_prepared(server, st, req_id, template_id, body.as_ref(), stamp)
            })
        });
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ops::fire_deferred_writables(&self.shared);
        ok
    }

    #[napi(catch_unwind)]
    pub fn respond_block(
        &self,
        req_id: u32,
        status: u32,
        block: String,
        body: Buffer,
    ) -> Result<bool> {
        let mut block_bytes = Vec::with_capacity(block.len());
        for c in block.chars() {
            if c as u32 > 0xFF {
                return Err(Error::from_reason(
                    "header block contains non-Latin-1 character",
                ));
            }
            block_bytes.push(c as u8);
        }
        let ok = self.contain_request(req_id, false, |st| {
            self.with_flush_stamp(st, |server, st, stamp| {
                finish_block(
                    server,
                    st,
                    req_id,
                    status as u16,
                    &block_bytes,
                    body.as_ref(),
                    stamp,
                )
            })
        });
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ops::fire_deferred_writables(&self.shared);
        Ok(ok)
    }

    #[napi(catch_unwind)]
    pub fn write_head(
        &self,
        req_id: u32,
        status: u32,
        flat_headers: Option<Vec<String>>,
        content_length: Option<f64>,
    ) -> u32 {
        let hdrs = flat_headers.unwrap_or_default();
        let cl = content_length.and_then(|v| (v >= 0.0 && v.is_finite()).then_some(v as u64));
        let ok = self.contain_request(req_id, 0, |st| {
            stream_write_head(&self.server, st, req_id, status as u16, &hdrs, cl)
        });
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi(catch_unwind)]
    pub fn write(&self, req_id: u32, chunk: Buffer) -> bool {
        let ok = self.contain_request(req_id, false, |st| {
            stream_write_chunk(&self.server, st, req_id, chunk.as_ref())
        });
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi(catch_unwind)]
    pub fn end(&self, req_id: u32, chunk: Option<Buffer>) -> bool {
        let ok = self.contain_request(req_id, false, |st| {
            stream_end(&self.server, st, req_id, chunk.as_deref())
        });
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ops::fire_deferred_writables(&self.shared);
        ok
    }

    #[napi(catch_unwind)]
    pub fn abort_stream(&self, req_id: u32) -> bool {
        let ok = self.contain_request(req_id, false, |st| stream_abort(&self.server, st, req_id));
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi(catch_unwind)]
    pub fn write_informational(
        &self,
        req_id: u32,
        status: u32,
        flat_headers: Option<Vec<String>>,
    ) -> bool {
        let hdrs = flat_headers.unwrap_or_default();
        let ok = self.contain_request(req_id, false, |st| {
            send_informational(&self.server, st, req_id, status as u16, &hdrs)
        });
        ops::fire_deferred_aborts(&self.shared);
        ops::fire_deferred_tunnel_closes(&self.shared);
        ops::fire_deferred_ws_closes(&self.shared);
        ok
    }

    #[napi]
    pub fn get_header(&self, req_id: u32, name: String) -> Option<String> {
        ops::get_header(&self.shared.borrow(), req_id, &name)
    }

    #[napi(catch_unwind)]
    pub fn get_headers(&self, req_id: u32) -> String {
        let headers = ops::get_headers(&self.shared.borrow(), req_id);
        #[cfg(feature = "fault-injection")]
        assert!(
            !headers
                .split('\0')
                .step_by(2)
                .any(|name| name == "x-nifra-panic"),
            "injected fault"
        );
        headers
    }

    #[napi]
    pub fn get_body(&self, req_id: u32) -> Option<Buffer> {
        ops::get_body(&mut self.shared.borrow_mut(), req_id)
    }

    #[napi]
    pub fn get_trailers(&self, req_id: u32) -> Vec<String> {
        ops::get_trailers(&self.shared.borrow(), req_id)
    }

    #[napi]
    pub fn set_response_trailers(&self, req_id: u32, flat_trailers: Vec<String>) -> bool {
        ops::set_response_trailers(&mut self.shared.borrow_mut(), req_id, &flat_trailers)
    }

    #[napi]
    pub fn get_method(&self, req_id: u32) -> Option<String> {
        ops::get_method(&self.shared.borrow(), req_id)
    }

    #[napi]
    pub fn get_peer_certs(&self, req_id: u32) -> Option<Vec<Buffer>> {
        ops::get_peer_certs(&self.server, &self.shared.borrow(), req_id)
    }

    #[napi]
    pub fn get_remote_address(&self, req_id: u32) -> Option<String> {
        ops::get_remote_address(&self.server, &self.shared.borrow(), req_id)
    }

    #[napi]
    pub fn reload_tls(&self, tls: TlsServerOptions) -> Result<()> {
        ops::reload_tls(&self.server, &self.shared.borrow(), &tls)
    }

    #[napi]
    pub fn add_server_name(&self, entry: TlsSniOptions) -> Result<()> {
        ops::add_server_name(&self.server, &entry)
    }

    #[napi]
    pub fn remove_server_name(&self, server_name: String) -> Result<bool> {
        ops::remove_server_name(&self.server, &server_name)
    }

    #[napi]
    pub fn stop_listening(&self) {
        self.server.stop_listening();
    }

    #[napi]
    pub fn has_unsent_output(&self) -> bool {
        if self.server.has_unsent_output() {
            return true;
        }
        self.shared.borrow().conns.iter().any(|c| {
            c.h2.as_ref()
                .is_some_and(|h2| h2.conn.queued_output_bytes() > 0)
        })
    }

    #[napi]
    pub fn close(&self) {
        self.cleanup.borrow_mut().disarm();
        self.server.close_all();
        ops::close_server_state(&mut self.shared.borrow_mut());
    }
}
