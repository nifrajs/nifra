//! N-API bindings for Nifra native HTTP engine v2 (`nifra-napi2`).

mod batch;
mod callbacks;
mod connect;
mod dispatch;
mod flush;
mod h2;
mod init;
mod options;
mod server;
mod slab;
mod slab_bridge;
mod stream;
mod tls;
mod ws;

use napi_derive::napi;

pub use init::create_engine2_server;
pub use options::{CompressionOptions, Engine2Options};
pub use server::Engine2Server;
pub use tls::{TlsServerOptions, TlsSniOptions};

/// Returns the engine v2 ABI version string for diagnostics and parity checks.
#[napi]
pub fn engine2_version() -> String {
    format!("nifra-engine2-abi-{}", nifra_http2::ABI_VERSION)
}

#[cfg(test)]
mod tests {
    #[test]
    fn abi_version_matches_http2_crate() {
        assert_eq!(nifra_http2::ABI_VERSION, 2);
    }
}
