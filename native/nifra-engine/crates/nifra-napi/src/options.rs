#![allow(unsafe_op_in_unsafe_fn)]
//! N-API option/result structs, capability probe, shared listener binding, and TLS config conversion.

use napi::bindgen_prelude::*;
use napi_derive::napi;

use nifra_io::{bind_tcp_listener, detect_transport, SocketConfig};
use nifra_tls::{SniCertInput, TlsInput};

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

pub(crate) fn to_sni_input(entry: &TlsSniEntry) -> SniCertInput {
    SniCertInput {
        server_name: entry.server_name.clone(),
        cert_pem: entry.cert.as_ref().map(|s| s.as_bytes().to_vec()),
        key_pem: entry.key.as_ref().map(|s| s.as_bytes().to_vec()),
        cert_file: entry.cert_file_name.clone(),
        key_file: entry.key_file_name.clone(),
    }
}

pub(crate) fn to_tls_input(opts: &TlsOptions, http2_enabled: bool) -> TlsInput {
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
