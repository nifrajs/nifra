//! N-API server startup options (`Engine2Options`, `CompressionOptions`) and config builders.

use napi_derive::napi;
use nifra_http2::compress::CompressionConfig;
use nifra_http2::h1::ParseLimits;
use nifra_io2::SocketConfig;

use crate::tls::TlsServerOptions;

#[napi(object)]
#[derive(Default)]
pub struct CompressionOptions {
    pub enabled: Option<bool>,
    pub brotli: Option<bool>,
    pub gzip: Option<bool>,
    pub deflate: Option<bool>,
    pub min_bytes: Option<u32>,
}

#[napi(object)]
#[derive(Default)]
pub struct Engine2Options {
    pub backlog: Option<u32>,
    pub max_connections: Option<u32>,
    pub max_uri_size: Option<u32>,
    pub max_header_bytes: Option<u32>,
    pub max_headers: Option<u32>,
    pub max_body_size: Option<u32>,
    pub oversize_window: Option<u32>,
    pub http2: Option<bool>,
    pub reuse_port: Option<bool>,
    pub idle_timeout_ms: Option<u32>,
    pub request_timeout_ms: Option<u32>,
    pub ws_max_message_size: Option<u32>,
    pub compression: Option<CompressionOptions>,
    pub tls: Option<TlsServerOptions>,
}

impl Engine2Options {
    pub fn parse_limits(&self) -> ParseLimits {
        let d = ParseLimits::default();
        ParseLimits {
            max_uri_size: self.max_uri_size.map_or(d.max_uri_size, |v| v as usize),
            max_header_bytes: self
                .max_header_bytes
                .map_or(d.max_header_bytes, |v| v as usize),
            max_headers: self.max_headers.map_or(d.max_headers, |v| v as usize),
            max_body_size: self.max_body_size.map_or(d.max_body_size, |v| v as usize),
            oversize_window: self
                .oversize_window
                .map_or(d.oversize_window, |v| v as usize),
        }
    }

    pub fn compression_config(&self) -> CompressionConfig {
        self.compression
            .as_ref()
            .map_or_else(CompressionConfig::default, |c| {
                let d = CompressionConfig::default();
                CompressionConfig {
                    enabled: c.enabled.unwrap_or(true),
                    brotli: c.brotli.unwrap_or(d.brotli),
                    gzip: c.gzip.unwrap_or(d.gzip),
                    deflate: c.deflate.unwrap_or(d.deflate),
                    min_bytes: c.min_bytes.map_or(d.min_bytes, |v| v as usize),
                }
            })
    }

    pub fn socket_config(&self) -> SocketConfig {
        let d = SocketConfig::default();
        SocketConfig {
            backlog: self.backlog.map_or(d.backlog, |v| v as i32),
            max_connections: self
                .max_connections
                .map_or(d.max_connections, |v| v as usize),
            reuse_port: self.reuse_port.unwrap_or(d.reuse_port),
            idle_timeout_ms: self.idle_timeout_ms.map_or(d.idle_timeout_ms, u64::from),
            request_timeout_ms: self
                .request_timeout_ms
                .map_or(d.request_timeout_ms, u64::from),
        }
    }
}
