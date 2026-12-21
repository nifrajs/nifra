//! N-API server startup options (`Engine2Options`, `CompressionOptions`, `WsDeflateOptions`) and config builders.

use napi_derive::napi;
use nifra_http2::compress::CompressionConfig;
use nifra_http2::h1::ParseLimits;
use nifra_http2::h2::H2Config;
use nifra_io2::SocketConfig;
use nifra_ws2::WsDeflateConfig;

use crate::tls::TlsServerOptions;

#[napi(object)]
#[derive(Default)]
pub struct CompressionOptions {
    pub enabled: Option<bool>,
    pub brotli: Option<bool>,
    pub zstd: Option<bool>,
    pub gzip: Option<bool>,
    pub deflate: Option<bool>,
    pub min_bytes: Option<u32>,
}

#[napi(object)]
#[derive(Default)]
pub struct WsDeflateOptions {
    pub enabled: Option<bool>,
    pub server_no_context_takeover: Option<bool>,
    pub client_no_context_takeover: Option<bool>,
    pub server_max_window_bits: Option<u32>,
    pub client_max_window_bits: Option<u32>,
    pub shared_compressor: Option<bool>,
    pub threshold: Option<u32>,
    pub max_decompressed_size: Option<u32>,
    pub level: Option<u32>,
}

impl WsDeflateOptions {
    /// Overlay the fields that are set onto `base`; an object that does not say `enabled: false`
    /// turns compression on.
    pub fn apply(&self, base: WsDeflateConfig) -> WsDeflateConfig {
        WsDeflateConfig {
            enabled: self.enabled.unwrap_or(true),
            server_no_context_takeover: self
                .server_no_context_takeover
                .unwrap_or(base.server_no_context_takeover),
            client_no_context_takeover: self
                .client_no_context_takeover
                .unwrap_or(base.client_no_context_takeover),
            server_max_window_bits: self
                .server_max_window_bits
                .map_or(base.server_max_window_bits, |v| v.min(255) as u8),
            client_max_window_bits: self
                .client_max_window_bits
                .map_or(base.client_max_window_bits, |v| v.min(255) as u8),
            shared_compressor: self.shared_compressor.unwrap_or(base.shared_compressor),
            threshold: self.threshold.map_or(base.threshold, |v| v as usize),
            max_decompressed_size: self
                .max_decompressed_size
                .map_or(base.max_decompressed_size, |v| v as usize),
            level: self.level.unwrap_or(base.level),
        }
    }
}

#[napi(object)]
#[derive(Default)]
pub struct Http2Options {
    pub max_concurrent_streams: Option<u32>,
    pub initial_window_size: Option<u32>,
    pub connection_window_size: Option<u32>,
    pub max_frame_size: Option<u32>,
    pub max_header_list_size: Option<u32>,
    pub header_table_size: Option<u32>,
    pub max_send_buffer: Option<u32>,
    pub ping_interval_ms: Option<u32>,
    pub ping_timeout_ms: Option<u32>,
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
    pub http2_options: Option<Http2Options>,
    pub reuse_port: Option<bool>,
    pub idle_timeout_ms: Option<u32>,
    pub request_timeout_ms: Option<u32>,
    pub headers_timeout_ms: Option<u32>,
    pub response_timeout_ms: Option<u32>,
    pub response_backpressure_limit: Option<u32>,
    pub max_pending_bytes: Option<u32>,
    pub write_high_water_mark: Option<u32>,
    pub ws_max_message_size: Option<u32>,
    pub ws_max_backpressure: Option<u32>,
    pub ws_close_on_backpressure_limit: Option<bool>,
    pub ws_max_lifetime_ms: Option<u32>,
    pub ws_deflate: Option<WsDeflateOptions>,
    pub stream_request_bodies: Option<bool>,
    pub unix_path: Option<String>,
    pub listener_fd: Option<i32>,
    pub compression: Option<CompressionOptions>,
    pub tls: Option<TlsServerOptions>,
}

impl Engine2Options {
    pub fn h2_config(&self) -> H2Config {
        let d = H2Config::default();
        let Some(ref o) = self.http2_options else {
            return d;
        };
        H2Config {
            max_concurrent_streams: o
                .max_concurrent_streams
                .map_or(d.max_concurrent_streams, |v| v as usize),
            initial_window_size: o.initial_window_size.unwrap_or(d.initial_window_size),
            connection_window_size: o.connection_window_size.unwrap_or(d.connection_window_size),
            max_frame_size: o.max_frame_size.map_or(d.max_frame_size, |v| v as usize),
            max_header_list_size: o
                .max_header_list_size
                .map_or(d.max_header_list_size, |v| v as usize),
            header_table_size: o
                .header_table_size
                .map_or(d.header_table_size, |v| v as usize),
            max_send_buffer: o.max_send_buffer.map_or(d.max_send_buffer, |v| v as usize),
            ping_interval_ms: o.ping_interval_ms.map_or(d.ping_interval_ms, u64::from),
            ping_timeout_ms: o.ping_timeout_ms.map_or(d.ping_timeout_ms, u64::from),
        }
    }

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
            stream_body: self.stream_request_bodies.unwrap_or(d.stream_body),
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
                    zstd: c.zstd.unwrap_or(d.zstd),
                    gzip: c.gzip.unwrap_or(d.gzip),
                    deflate: c.deflate.unwrap_or(d.deflate),
                    min_bytes: c.min_bytes.map_or(d.min_bytes, |v| v as usize),
                }
            })
    }

    pub fn ws_deflate_config(&self) -> WsDeflateConfig {
        let d = WsDeflateConfig::default();
        self.ws_deflate.as_ref().map_or(d, |c| c.apply(d))
    }

    pub fn socket_config(&self) -> SocketConfig {
        let d = SocketConfig::default();
        let max_write_buf_bytes = self
            .response_backpressure_limit
            .or(self.max_pending_bytes)
            .or(self.write_high_water_mark)
            .map_or(d.max_write_buf_bytes, |v| v as usize);
        SocketConfig {
            backlog: self
                .backlog
                .map_or(d.backlog, |v| v.min(i32::MAX as u32) as i32),
            max_connections: self
                .max_connections
                .map_or(d.max_connections, |v| v as usize),
            reuse_port: self.reuse_port.unwrap_or(d.reuse_port),
            idle_timeout_ms: self.idle_timeout_ms.map_or(d.idle_timeout_ms, u64::from),
            request_timeout_ms: self
                .request_timeout_ms
                .map_or(d.request_timeout_ms, u64::from),
            headers_timeout_ms: self
                .headers_timeout_ms
                .map_or(d.headers_timeout_ms, u64::from),
            response_timeout_ms: self
                .response_timeout_ms
                .map_or(d.response_timeout_ms, u64::from),
            max_write_buf_bytes,
        }
    }
}
