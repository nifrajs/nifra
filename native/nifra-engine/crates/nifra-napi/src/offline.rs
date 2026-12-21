#![allow(unsafe_op_in_unsafe_fn)]
//! Offline/standalone N-API batch engine and blocking echo server.

use napi::bindgen_prelude::*;
use napi_derive::napi;

use nifra_http::abi::{IN_SLOT_U32S, OUT_SLOT_U32S};
use nifra_http::{parse_http1, BatchPacker, FastRoutes, ParseLimits, ParseStatus, PreparedTemplates};
use nifra_io::{bind_tcp_listener, run_mio_loop, ConnAction, SocketConfig};

use crate::slab::{
    DEFAULT_IN_DATA_BYTES, DEFAULT_IN_SLOTS, DEFAULT_OUT_DATA_BYTES, DEFAULT_OUT_SLOTS,
};
use crate::with_flat_header_pairs;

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
