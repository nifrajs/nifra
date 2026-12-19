//! `rustls` server configuration builder and lock-free `ArcSwap` hot-reload holder.

use std::io;
use std::sync::Arc;

use arc_swap::ArcSwap;
use rustls::crypto::aws_lc_rs;
use rustls::server::WebPkiClientVerifier;
use rustls::version::{TLS12, TLS13};
use rustls::{RootCertStore, ServerConfig, SupportedProtocolVersion};

use crate::pem::{build_certified_key, parse_certs};
use crate::sni::SniResolver;

#[derive(Clone, Debug)]
pub struct TlsSniInput {
    pub server_name: String,
    pub cert_pem: Vec<u8>,
    pub key_pem: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct TlsConfigInput {
    pub cert_pem: Vec<u8>,
    pub key_pem: Vec<u8>,
    pub ca_pem: Option<Vec<u8>>,
    pub request_cert: bool,
    pub reject_unauthorized: bool,
    pub min_version: Option<String>,
    pub max_version: Option<String>,
    pub alpn_h2: bool,
    pub sni: Vec<TlsSniInput>,
}

/// Lock-free holder for the active `rustls::ServerConfig` and runtime-mutable `SniResolver`.
pub struct TlsHolder {
    config: ArcSwap<ServerConfig>,
    sni: ArcSwap<SniResolver>,
}

impl TlsHolder {
    pub fn new(input: &TlsConfigInput) -> io::Result<Self> {
        let (cfg, sni) = build_bundle(input)?;
        Ok(Self {
            config: ArcSwap::from_pointee(cfg),
            sni: ArcSwap::from(sni),
        })
    }

    /// Snapshot the current `ServerConfig` for a newly accepted TCP connection.
    #[inline]
    pub fn current_config(&self) -> Arc<ServerConfig> {
        self.config.load_full()
    }

    /// Atomically replace the active TLS config and certificates without dropping live connections.
    /// Builds a fresh `SniResolver` so connections accepted under the previous config keep its
    /// resolver alongside its protocol policy.
    pub fn reload(&self, input: &TlsConfigInput) -> io::Result<()> {
        let (cfg, sni) = build_bundle(input)?;
        self.sni.store(sni);
        self.config.store(Arc::new(cfg));
        Ok(())
    }

    pub fn add_server_name(
        &self,
        server_name: &str,
        cert_pem: &[u8],
        key_pem: &[u8],
    ) -> io::Result<()> {
        let ck = build_certified_key(cert_pem, key_pem)?;
        if !self.sni.load().add_server_name(server_name, ck) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "serverName cannot be empty",
            ));
        }
        Ok(())
    }

    pub fn remove_server_name(&self, server_name: &str) -> bool {
        self.sni.load().remove_server_name(server_name)
    }
}

fn build_bundle(input: &TlsConfigInput) -> io::Result<(ServerConfig, Arc<SniResolver>)> {
    let default_key = build_certified_key(&input.cert_pem, &input.key_pem)?;
    let sni = Arc::new(SniResolver::new(default_key));
    for entry in &input.sni {
        let ck = build_certified_key(&entry.cert_pem, &entry.key_pem)?;
        if !sni.add_server_name(&entry.server_name, ck) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "SNI serverName cannot be empty",
            ));
        }
    }
    let cfg = build_server_config(input, Arc::clone(&sni))?;
    Ok((cfg, sni))
}

fn select_versions(
    min_ver: Option<&str>,
    max_ver: Option<&str>,
) -> io::Result<Vec<&'static SupportedProtocolVersion>> {
    let parse_ver = |v: &str| -> io::Result<u8> {
        match v {
            "TLSv1.2" => Ok(12),
            "TLSv1.3" => Ok(13),
            other => Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("unsupported TLS version: {other}"),
            )),
        }
    };
    let lo = min_ver.map(parse_ver).transpose()?.unwrap_or(12);
    let hi = max_ver.map(parse_ver).transpose()?.unwrap_or(13);
    if lo > hi {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "minVersion cannot exceed maxVersion",
        ));
    }
    let mut out = Vec::with_capacity(2);
    if hi >= 13 && lo <= 13 {
        out.push(&TLS13);
    }
    if lo <= 12 && hi >= 12 {
        out.push(&TLS12);
    }
    Ok(out)
}

fn build_server_config(input: &TlsConfigInput, sni: Arc<SniResolver>) -> io::Result<ServerConfig> {
    let provider = Arc::new(aws_lc_rs::default_provider());
    let versions = select_versions(input.min_version.as_deref(), input.max_version.as_deref())?;
    let builder = ServerConfig::builder_with_provider(Arc::clone(&provider))
        .with_protocol_versions(&versions)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e.to_string()))?;

    let mut cfg = if input.request_cert {
        let mut roots = RootCertStore::empty();
        if let Some(ca_pem) = input.ca_pem.as_deref() {
            for cert in parse_certs(ca_pem)? {
                roots
                    .add(cert)
                    .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
            }
        }
        let verifier_builder =
            WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider);
        let verifier = if input.reject_unauthorized {
            verifier_builder.build()
        } else {
            verifier_builder.allow_unauthenticated().build()
        }
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e.to_string()))?;
        builder
            .with_client_cert_verifier(verifier)
            .with_cert_resolver(sni)
    } else {
        builder.with_no_client_auth().with_cert_resolver(sni)
    };

    cfg.alpn_protocols = if input.alpn_h2 {
        vec![b"h2".to_vec(), b"http/1.1".to_vec()]
    } else {
        vec![b"http/1.1".to_vec()]
    };
    Ok(cfg)
}
