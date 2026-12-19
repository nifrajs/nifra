//! N-API `Engine2Server` exports bridging `@nifrajs/node-engine2` to `nifra-io2` + `nifra-http2`.

use std::cell::RefCell;
use std::rc::Rc;

use napi::bindgen_prelude::*;
use napi_derive::napi;
use nifra_http2::abi::{IN_SLOT_U32S, OUT_SLOT_U32S};
use nifra_http2::date;
use nifra_http2::h1::{collect_headers_block, find_header_value};
use nifra_io2::UvServer;

use crate::batch::SharedState;
use crate::callbacks::{call_js_u32, delete_cb_ref, replace_cb_ref};
use crate::connect::{tunnel_accept, tunnel_close, tunnel_write};
use crate::flush::{finish_block, finish_prepared, flush_batch};
use crate::slab_bridge::{set_raw_prop, slab_to_buffer_raw, slab_to_u32_array_raw};
use crate::stream::{
    send_informational, stream_abort, stream_end, stream_write_chunk, stream_write_head,
};
use crate::tls::{to_tls_input, TlsServerOptions, TlsSniOptions};
use crate::ws::{ws_close, ws_send, ws_upgrade};

#[napi]
pub struct Engine2Server {
    server: UvServer,
    shared: Rc<RefCell<SharedState>>,
}

impl Engine2Server {
    /// Tell JS about requests the engine aborted while handling its own write call.
    fn fire_deferred_aborts(&self) {
        let (env, aborted_ref, ids) = {
            let mut st = self.shared.borrow_mut();
            if st.deferred_aborts.is_empty() {
                return;
            }
            (
                st.raw_env,
                st.on_aborted_ref,
                std::mem::take(&mut st.deferred_aborts),
            )
        };
        if aborted_ref.is_null() {
            return;
        }
        for id in ids {
            // SAFETY: Event-loop thread with `shared` unborrowed.
            unsafe { call_js_u32(env, aborted_ref, id) };
        }
    }

    pub(crate) fn new(server: UvServer, shared: Rc<RefCell<SharedState>>) -> Self {
        Self { server, shared }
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
        let mut obj = env.create_object()?;
        set_raw_prop(
            env,
            &mut obj,
            "inMeta",
            slab_to_u32_array_raw(env, &st.in_meta)?,
        )?;
        set_raw_prop(
            env,
            &mut obj,
            "inData",
            slab_to_buffer_raw(env, &st.in_data)?,
        )?;
        set_raw_prop(
            env,
            &mut obj,
            "outMeta",
            slab_to_u32_array_raw(env, &st.out_meta)?,
        )?;
        set_raw_prop(
            env,
            &mut obj,
            "outData",
            slab_to_buffer_raw(env, &st.out_data)?,
        )?;
        obj.set_named_property("inSlotU32s", IN_SLOT_U32S as u32)?;
        obj.set_named_property("outSlotU32s", OUT_SLOT_U32S as u32)?;
        Ok(obj)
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
        replace_cb_ref(env, &mut st.on_aborted_ref, on_aborted)?;
        Ok(())
    }

    #[napi]
    pub fn set_ws_callbacks(
        &self,
        env: Env,
        on_message: Option<JsFunction>,
        on_close: Option<JsFunction>,
    ) -> Result<()> {
        let mut st = self.shared.borrow_mut();
        replace_cb_ref(env, &mut st.on_ws_message_ref, on_message)?;
        replace_cb_ref(env, &mut st.on_ws_close_ref, on_close)?;
        Ok(())
    }

    #[napi(catch_unwind)]
    pub fn ws_upgrade(
        &self,
        req_id: u32,
        protocol: Option<String>,
        flat_headers: Option<Vec<String>>,
    ) -> Option<u32> {
        let mut st = self.shared.borrow_mut();
        let hdrs = flat_headers.unwrap_or_default();
        ws_upgrade(&self.server, &mut st, req_id, protocol.as_deref(), &hdrs)
    }

    #[napi(catch_unwind)]
    pub fn ws_send(&self, ws_id: u32, is_binary: bool, payload: Buffer) -> bool {
        ws_send(
            &self.server,
            &mut self.shared.borrow_mut(),
            ws_id,
            is_binary,
            payload.as_ref(),
        )
    }

    #[napi(catch_unwind)]
    pub fn ws_close(&self, ws_id: u32, code: Option<u32>, reason: Option<String>) -> bool {
        let c = code.unwrap_or(1000) as u16;
        ws_close(
            &self.server,
            &mut self.shared.borrow_mut(),
            ws_id,
            c,
            reason.as_deref().unwrap_or(""),
        )
    }

    #[napi]
    pub fn set_tunnel_callbacks(
        &self,
        env: Env,
        on_data: Option<JsFunction>,
        on_close: Option<JsFunction>,
    ) -> Result<()> {
        let mut st = self.shared.borrow_mut();
        replace_cb_ref(env, &mut st.on_tunnel_data_ref, on_data)?;
        replace_cb_ref(env, &mut st.on_tunnel_close_ref, on_close)?;
        Ok(())
    }

    #[napi(catch_unwind)]
    pub fn tunnel_accept(&self, req_id: u32, send_established: bool) -> Option<u32> {
        tunnel_accept(
            &self.server,
            &mut self.shared.borrow_mut(),
            req_id,
            send_established,
        )
    }

    #[napi(catch_unwind)]
    pub fn tunnel_write(&self, conn_id: u32, data: Buffer) -> bool {
        tunnel_write(
            &self.server,
            &mut self.shared.borrow_mut(),
            conn_id,
            data.as_ref(),
        )
    }

    #[napi(catch_unwind)]
    pub fn tunnel_close(&self, conn_id: u32) -> bool {
        tunnel_close(&self.server, &mut self.shared.borrow_mut(), conn_id)
    }

    #[napi]
    pub fn register_template(&self, status: u32, headers: Vec<String>) -> u32 {
        let mut pairs = Vec::with_capacity(headers.len() / 2);
        for [k, v] in headers.as_chunks::<2>().0 {
            pairs.push((k.as_str(), v.as_str()));
        }
        self.shared
            .borrow_mut()
            .templates
            .register(status as u16, &pairs)
    }

    #[napi(catch_unwind)]
    pub fn flush_responses(&self, count: u32) {
        let mut st = self.shared.borrow_mut();
        flush_batch(&self.server, &mut st, count);
    }

    #[napi(catch_unwind)]
    pub fn respond_prepared(&self, req_id: u32, template_id: u32, body: Buffer) -> bool {
        let mut st = self.shared.borrow_mut();
        let mut frame = std::mem::take(&mut st.scratch_frame);
        let (sec, date_text) = date::now_cached();
        let ok = finish_prepared(
            &self.server,
            &mut st,
            req_id,
            template_id,
            body.as_ref(),
            sec,
            &date_text,
            &mut frame,
            None,
        );
        st.scratch_frame = frame;
        ok
    }

    #[napi(catch_unwind)]
    pub fn respond_block(&self, req_id: u32, status: u32, block: String, body: Buffer) -> bool {
        let mut st = self.shared.borrow_mut();
        let mut frame = std::mem::take(&mut st.scratch_frame);
        let (_, date_text) = date::now_cached();
        let ok = finish_block(
            &self.server,
            &mut st,
            req_id,
            status as u16,
            block.as_bytes(),
            body.as_ref(),
            &date_text,
            &mut frame,
            None,
        );
        st.scratch_frame = frame;
        ok
    }

    #[napi(catch_unwind)]
    pub fn write_head(
        &self,
        req_id: u32,
        status: u32,
        flat_headers: Option<Vec<String>>,
        content_length: Option<f64>,
    ) -> bool {
        let mut st = self.shared.borrow_mut();
        let hdrs = flat_headers.unwrap_or_default();
        let cl = content_length.and_then(|v| (v >= 0.0 && v.is_finite()).then_some(v as u64));
        stream_write_head(&self.server, &mut st, req_id, status as u16, &hdrs, cl)
    }

    #[napi(catch_unwind)]
    pub fn write(&self, req_id: u32, chunk: Buffer) -> bool {
        let ok = {
            let mut st = self.shared.borrow_mut();
            stream_write_chunk(&self.server, &mut st, req_id, chunk.as_ref())
        };
        self.fire_deferred_aborts();
        ok
    }

    #[napi(catch_unwind)]
    pub fn end(&self, req_id: u32, chunk: Option<Buffer>) -> bool {
        let ok = {
            let mut st = self.shared.borrow_mut();
            stream_end(&self.server, &mut st, req_id, chunk.as_deref())
        };
        self.fire_deferred_aborts();
        ok
    }

    #[napi(catch_unwind)]
    pub fn abort_stream(&self, req_id: u32) -> bool {
        let mut st = self.shared.borrow_mut();
        stream_abort(&self.server, &mut st, req_id)
    }

    #[napi(catch_unwind)]
    pub fn write_informational(
        &self,
        req_id: u32,
        status: u32,
        flat_headers: Option<Vec<String>>,
    ) -> bool {
        let mut st = self.shared.borrow_mut();
        let hdrs = flat_headers.unwrap_or_default();
        send_informational(&self.server, &mut st, req_id, status as u16, &hdrs)
    }

    #[napi]
    pub fn get_header(&self, req_id: u32, name: String) -> Option<String> {
        let st = self.shared.borrow();
        let pending = st.pending.get(req_id)?;
        let raw = pending.raw_head.as_bytes(&st.batch_heads);
        let val = find_header_value(raw, &name)?;
        Some(val.iter().map(|&b| char::from(b)).collect())
    }

    #[napi]
    pub fn get_headers(&self, req_id: u32) -> String {
        let st = self.shared.borrow();
        let Some(pending) = st.pending.get(req_id) else {
            return String::new();
        };
        collect_headers_block(pending.raw_head.as_bytes(&st.batch_heads))
    }

    #[napi]
    pub fn get_body(&self, req_id: u32) -> Option<Buffer> {
        let mut st = self.shared.borrow_mut();
        let body = st.pending.get_mut(req_id)?.cold.as_mut()?.body.take()?;
        Some(Buffer::from(body))
    }

    #[napi]
    pub fn get_method(&self, req_id: u32) -> Option<String> {
        let st = self.shared.borrow();
        let method = st
            .pending
            .get(req_id)?
            .cold
            .as_ref()?
            .custom_method
            .as_deref()?;
        Some(method.to_owned())
    }

    #[napi]
    pub fn get_peer_certs(&self, req_id: u32) -> Option<Vec<Buffer>> {
        let conn_id = self.shared.borrow().pending.get(req_id)?.conn_id;
        let chain = self.server.peer_certificates_der(conn_id)?;
        Some(chain.into_iter().map(Buffer::from).collect())
    }

    #[napi]
    pub fn reload_tls(&self, tls: TlsServerOptions) -> Result<()> {
        let holder = self
            .server
            .tls_holder()
            .ok_or_else(|| Error::from_reason("server is not running with TLS"))?;
        let alpn_h2 = self.shared.borrow().http2_enabled;
        holder
            .reload(&to_tls_input(&tls, alpn_h2))
            .map_err(|e| Error::from_reason(format!("TLS reload: {e}")))
    }

    #[napi]
    pub fn add_server_name(&self, entry: TlsSniOptions) -> Result<()> {
        let holder = self
            .server
            .tls_holder()
            .ok_or_else(|| Error::from_reason("server is not running with TLS"))?;
        holder
            .add_server_name(
                &entry.server_name,
                entry.cert_pem.as_ref(),
                entry.key_pem.as_ref(),
            )
            .map_err(|e| Error::from_reason(format!("TLS addServerName: {e}")))
    }

    #[napi]
    pub fn remove_server_name(&self, server_name: String) -> Result<bool> {
        let holder = self
            .server
            .tls_holder()
            .ok_or_else(|| Error::from_reason("server is not running with TLS"))?;
        Ok(holder.remove_server_name(&server_name))
    }

    #[napi]
    pub fn stop_listening(&self) {
        self.server.stop_listening();
    }

    #[napi]
    pub fn has_unsent_output(&self) -> bool {
        self.server.has_unsent_output()
    }

    #[napi]
    pub fn close(&self) {
        self.server.close_all();
        let mut st = self.shared.borrow_mut();
        st.pending.clear();
        st.conns.clear();
        st.batch_slice_pending = 0;
        let raw_env = st.raw_env;
        delete_cb_ref(raw_env, &mut st.on_batch_ref);
        delete_cb_ref(raw_env, &mut st.on_writable_ref);
        delete_cb_ref(raw_env, &mut st.on_aborted_ref);
        delete_cb_ref(raw_env, &mut st.on_ws_message_ref);
        delete_cb_ref(raw_env, &mut st.on_ws_close_ref);
        delete_cb_ref(raw_env, &mut st.on_tunnel_data_ref);
        delete_cb_ref(raw_env, &mut st.on_tunnel_close_ref);
    }
}
