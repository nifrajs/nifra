//! N-API bindings for Nifra native HTTP engine v2 (`nifra-napi2`).

mod batch;
mod callbacks;
mod connect;
mod dispatch;
mod dispatch_events;
mod flush;
mod h2;
mod init;
mod options;
mod req_body;
mod server;
mod server_ops;
mod slab;
mod slab_bridge;
mod stream;
mod tls;
mod ws;
mod ws_pubsub;

use std::collections::HashMap;

use napi_derive::napi;

pub use init::create_engine2_server;
pub use options::{CompressionOptions, Engine2Options, Http2Options, WsDeflateOptions};
pub use server::Engine2Server;
pub use tls::{TlsServerOptions, TlsSniOptions};

/// Native engine probe payload matching `@nifrajs/node-engine` `ProbeResult`.
#[napi(object)]
pub struct ProbeResult {
    pub ok: bool,
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub transport: String,
    pub capabilities: HashMap<String, bool>,
}

/// Returns the engine v2 ABI version string for diagnostics and parity checks.
#[napi]
pub fn engine2_version() -> String {
    format!("nifra-engine2-abi-{}", nifra_http2::ABI_VERSION)
}

/// Bound shared listener descriptor returned by `bindSharedListener`.
#[napi(object)]
pub struct SharedListenerResult {
    pub fd: i32,
    pub port: u32,
}

/// Bind a passive TCP listener socket without starting a libuv accept loop in the primary.
#[napi]
pub fn bind_shared_listener(
    host: Option<String>,
    port: Option<u32>,
    backlog: Option<u32>,
) -> napi::Result<SharedListenerResult> {
    let bind_host = host.as_deref().unwrap_or("127.0.0.1");
    let bind_port = u16::try_from(port.unwrap_or(0))
        .map_err(|_| napi::Error::from_reason("port must be between 0 and 65535"))?;
    let bind_backlog = backlog.unwrap_or(511).clamp(1, i32::MAX as u32) as i32;
    let (fd, actual_port) = nifra_io2::bind_shared_listener(bind_host, bind_port, bind_backlog)
        .map_err(|e| napi::Error::from_reason(e.to_string()))?;
    Ok(SharedListenerResult {
        fd,
        port: u32::from(actual_port),
    })
}

/// Duplicate a listener descriptor (`F_DUPFD_CLOEXEC`) for cluster IPC handoff.
#[napi]
pub fn dup_listener_fd(fd: i32) -> napi::Result<i32> {
    nifra_io2::dup_listener_fd(fd).map_err(|e| napi::Error::from_reason(e.to_string()))
}

/// Probe native engine availability, platform/arch, transport, and capabilities.
#[napi]
pub fn probe() -> ProbeResult {
    let mut capabilities = HashMap::new();
    capabilities.insert("http1".into(), true);
    capabilities.insert("http2".into(), true);
    capabilities.insert("tls".into(), true);
    capabilities.insert("sni".into(), true);
    capabilities.insert("mtls".into(), true);
    capabilities.insert("websocket".into(), true);
    capabilities.insert("connect".into(), true);
    capabilities.insert("compression".into(), true);
    capabilities.insert("informational".into(), true);
    capabilities.insert("expectContinue".into(), true);
    capabilities.insert("unixSocket".into(), true);
    capabilities.insert("sharedListenerFd".into(), true);
    capabilities.insert("streamRequestBodies".into(), true);
    capabilities.insert("h2Trailers".into(), true);
    capabilities.insert("wsDeflate".into(), true);
    capabilities.insert("wsPubSub".into(), true);
    capabilities.insert("panicContainment".into(), true);
    capabilities.insert("zstd".into(), true);
    capabilities.insert("tlsCrl".into(), true);
    capabilities.insert("tlsPolicy".into(), true);
    capabilities.insert(
        "ioUringAvailable".into(),
        nifra_io2::probe_uring_available(),
    );
    ProbeResult {
        ok: true,
        version: engine2_version(),
        platform: std::env::consts::OS.to_owned(),
        arch: std::env::consts::ARCH.to_owned(),
        transport: nifra_io2::detect_transport().as_str().to_owned(),
        capabilities,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn abi_version_matches_http2_crate() {
        assert_eq!(nifra_http2::ABI_VERSION, 2);
    }

    #[test]
    fn bind_shared_listener_rejects_port_above_u16_max() {
        let Err(err) = super::bind_shared_listener(Some("127.0.0.1".into()), Some(65_536), None)
        else {
            panic!("expected out-of-range port error");
        };
        assert!(err.reason.contains("65535"));
    }
}
