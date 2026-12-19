//! PEM certificate, CRL, and private key parsing using `rustls::pki_types::pem::PemObject`.

use std::io;
use std::sync::Arc;

use rustls::crypto::aws_lc_rs;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, CertificateRevocationListDer, PrivateKeyDer};
use rustls::sign::CertifiedKey;

/// Parse one or more PEM-encoded X.509 certificates.
pub fn parse_certs(pem: &[u8]) -> io::Result<Vec<CertificateDer<'static>>> {
    let mut certs = Vec::new();
    for item in CertificateDer::pem_slice_iter(pem) {
        let cert = item.map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        certs.push(cert);
    }
    if certs.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "no certificates found in PEM input",
        ));
    }
    Ok(certs)
}

/// Parse one or more PEM-encoded X.509 certificate revocation lists (CRLs).
pub fn parse_crls(pem: &[u8]) -> io::Result<Vec<CertificateRevocationListDer<'static>>> {
    let mut crls = Vec::new();
    for item in CertificateRevocationListDer::pem_slice_iter(pem) {
        let crl = item.map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        crls.push(crl);
    }
    if crls.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "no valid PEM CRL entries found",
        ));
    }
    Ok(crls)
}

/// Parse a PEM-encoded PKCS#8, PKCS#1 RSA, or SEC1 EC private key.
pub fn parse_private_key(pem: &[u8]) -> io::Result<PrivateKeyDer<'static>> {
    PrivateKeyDer::from_pem_slice(pem)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))
}

/// Build a `rustls::sign::CertifiedKey` from certificate chain PEM and private key PEM.
pub fn build_certified_key(cert_pem: &[u8], key_pem: &[u8]) -> io::Result<Arc<CertifiedKey>> {
    let certs = parse_certs(cert_pem)?;
    let key = parse_private_key(key_pem)?;
    let signing_key = aws_lc_rs::sign::any_supported_type(&key)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("invalid key: {e}")))?;
    let ck = CertifiedKey::new(certs, signing_key);
    ck.keys_match().map_err(|e| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("cert/key mismatch: {e}"),
        )
    })?;
    Ok(Arc::new(ck))
}
