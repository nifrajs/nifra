//! N-API TLS options, SNI management, hot reload, and mTLS peer certificate extraction.

use std::sync::Arc;

use napi::bindgen_prelude::*;
use napi_derive::napi;
use nifra_tls2::{TlsConfigInput, TlsHolder, TlsSniInput};

#[napi(object)]
#[derive(Default)]
pub struct TlsSniOptions {
    pub server_name: String,
    pub cert_pem: Buffer,
    pub key_pem: Buffer,
}

#[napi(object)]
#[derive(Default)]
pub struct TlsServerOptions {
    pub cert_pem: Buffer,
    pub key_pem: Buffer,
    pub ca_pem: Option<Buffer>,
    pub crl_pem: Option<Buffer>,
    pub request_cert: Option<bool>,
    pub reject_unauthorized: Option<bool>,
    pub min_version: Option<String>,
    pub max_version: Option<String>,
    pub ciphers: Option<String>,
    pub ciphersuites: Option<String>,
    pub ecdh_curve: Option<String>,
    pub ticket_keys: Option<Buffer>,
    pub sni: Option<Vec<TlsSniOptions>>,
}

pub(crate) fn to_tls_input(opts: &TlsServerOptions, alpn_h2: bool) -> TlsConfigInput {
    let request_cert = opts.request_cert.unwrap_or(false);
    let reject_unauthorized = opts.reject_unauthorized.unwrap_or(request_cert);
    let sni = opts
        .sni
        .as_ref()
        .map(|entries| {
            entries
                .iter()
                .map(|e| TlsSniInput {
                    server_name: e.server_name.clone(),
                    cert_pem: e.cert_pem.as_ref().to_vec(),
                    key_pem: e.key_pem.as_ref().to_vec(),
                })
                .collect()
        })
        .unwrap_or_default();
    TlsConfigInput {
        cert_pem: opts.cert_pem.as_ref().to_vec(),
        key_pem: opts.key_pem.as_ref().to_vec(),
        ca_pem: opts.ca_pem.as_ref().map(|b| b.as_ref().to_vec()),
        crl_pem: opts.crl_pem.as_ref().map(|b| b.as_ref().to_vec()),
        request_cert,
        reject_unauthorized,
        min_version: opts.min_version.clone(),
        max_version: opts.max_version.clone(),
        ciphers: opts.ciphers.clone(),
        ciphersuites: opts.ciphersuites.clone(),
        ecdh_curve: opts.ecdh_curve.clone(),
        ticket_keys: opts.ticket_keys.as_ref().map(|b| b.as_ref().to_vec()),
        alpn_h2,
        sni,
    }
}

pub(crate) fn build_tls_holder(
    opts: Option<&TlsServerOptions>,
    alpn_h2: bool,
) -> Result<Option<Arc<TlsHolder>>> {
    let Some(o) = opts else {
        return Ok(None);
    };
    let input = to_tls_input(o, alpn_h2);
    let holder =
        TlsHolder::new(&input).map_err(|e| Error::from_reason(format!("TLS init: {e}")))?;
    Ok(Some(Arc::new(holder)))
}
