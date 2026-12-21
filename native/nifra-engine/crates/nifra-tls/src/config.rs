//! TLS policy resolution, PEM/CRL parsing, and `rustls::ServerConfig` construction.

use std::collections::HashMap;
use std::sync::Arc;

use aws_lc_rs::digest::{Context, SHA256};
use rustls::crypto::{aws_lc_rs as tls_aws_lc_rs, CryptoProvider, SupportedKxGroup};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, CertificateRevocationListDer, PrivateKeyDer};
use rustls::server::danger::ClientCertVerifier;
use rustls::server::{ProducesTickets, WebPkiClientVerifier};
use rustls::sign::CertifiedKey;
use rustls::version::{TLS12, TLS13};
use rustls::{
    CipherSuite, ProtocolVersion, RootCertStore, ServerConfig, SignatureScheme,
    SupportedCipherSuite, SupportedProtocolVersion,
};

use crate::{ResolvedMaterial, SniCertResolver, TlsError, TlsInput};

fn feed_opt_bytes(ctx: &mut Context, bytes: Option<&[u8]>) {
    match bytes {
        Some(slice) => {
            ctx.update(&[1]);
            ctx.update(&(slice.len() as u64).to_be_bytes());
            ctx.update(slice);
        }
        None => ctx.update(&[0]),
    }
}

/// Deterministic SHA-256 digest of TLS authentication & security policy (excludes leaf cert/key and
/// `ticket_keys` so cert-only renewals and ticket-key rotations preserve sessions under equal policy).
pub(crate) fn policy_digest(input: &TlsInput, mat: &ResolvedMaterial) -> [u8; 32] {
    let mut ctx = Context::new(&SHA256);
    ctx.update(b"nifra-tls-policy-v1");
    feed_opt_bytes(&mut ctx, mat.ca.as_deref());
    feed_opt_bytes(&mut ctx, mat.crl.as_deref());
    ctx.update(&[
        u8::from(input.request_cert),
        u8::from(input.reject_unauthorized),
    ]);
    feed_opt_bytes(&mut ctx, input.min_version.as_deref().map(str::as_bytes));
    feed_opt_bytes(&mut ctx, input.max_version.as_deref().map(str::as_bytes));
    feed_opt_bytes(&mut ctx, input.ciphers.as_deref().map(str::as_bytes));
    feed_opt_bytes(&mut ctx, input.ciphersuites.as_deref().map(str::as_bytes));
    feed_opt_bytes(&mut ctx, input.ecdh_curve.as_deref().map(str::as_bytes));
    let digest = ctx.finish();
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_ref());
    out
}

fn parse_tls_version(raw: &str) -> Result<u8, TlsError> {
    match raw.trim() {
        "TLSv1.2" | "1.2" => Ok(12),
        "TLSv1.3" | "1.3" => Ok(13),
        other => Err(TlsError::InvalidProtocolVersion(other.to_owned())),
    }
}

pub(crate) fn resolve_protocol_versions(
    min_version: Option<&str>,
    max_version: Option<&str>,
) -> Result<Vec<&'static SupportedProtocolVersion>, TlsError> {
    let min = min_version
        .map(parse_tls_version)
        .transpose()?
        .unwrap_or(12);
    let max = max_version
        .map(parse_tls_version)
        .transpose()?
        .unwrap_or(13);
    if min > max {
        return Err(TlsError::InvalidProtocolVersion(format!(
            "minVersion TLSv1.{} > maxVersion TLSv1.{}",
            min - 10,
            max - 10
        )));
    }
    let mut out = Vec::with_capacity(2);
    if max >= 13 && min <= 13 {
        out.push(&TLS13);
    }
    if min <= 12 && max >= 12 {
        out.push(&TLS12);
    }
    Ok(out)
}

fn match_cipher_suite(token: &str) -> Option<SupportedCipherSuite> {
    let u = token.trim().to_ascii_uppercase();
    match u.as_str() {
        "TLS_AES_256_GCM_SHA384" | "TLS13_AES_256_GCM_SHA384" => {
            Some(tls_aws_lc_rs::cipher_suite::TLS13_AES_256_GCM_SHA384)
        }
        "TLS_AES_128_GCM_SHA256" | "TLS13_AES_128_GCM_SHA256" => {
            Some(tls_aws_lc_rs::cipher_suite::TLS13_AES_128_GCM_SHA256)
        }
        "TLS_CHACHA20_POLY1305_SHA256" | "TLS13_CHACHA20_POLY1305_SHA256" => {
            Some(tls_aws_lc_rs::cipher_suite::TLS13_CHACHA20_POLY1305_SHA256)
        }
        "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384" | "ECDHE-ECDSA-AES256-GCM-SHA384" => {
            Some(tls_aws_lc_rs::cipher_suite::TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384)
        }
        "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256" | "ECDHE-ECDSA-AES128-GCM-SHA256" => {
            Some(tls_aws_lc_rs::cipher_suite::TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256)
        }
        "TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256" | "ECDHE-ECDSA-CHACHA20-POLY1305" => {
            Some(tls_aws_lc_rs::cipher_suite::TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256)
        }
        "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384" | "ECDHE-RSA-AES256-GCM-SHA384" => {
            Some(tls_aws_lc_rs::cipher_suite::TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384)
        }
        "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256" | "ECDHE-RSA-AES128-GCM-SHA256" => {
            Some(tls_aws_lc_rs::cipher_suite::TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256)
        }
        "TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256" | "ECDHE-RSA-CHACHA20-POLY1305" => {
            Some(tls_aws_lc_rs::cipher_suite::TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256)
        }
        _ => None,
    }
}

fn push_unique_suite(out: &mut Vec<SupportedCipherSuite>, suite: SupportedCipherSuite) {
    if !out.contains(&suite) {
        out.push(suite);
    }
}

pub(crate) fn expand_cipher_selector(
    token: &str,
    out: &mut Vec<SupportedCipherSuite>,
) -> Result<(), TlsError> {
    if token.eq_ignore_ascii_case("HIGH") || token.eq_ignore_ascii_case("DEFAULT") {
        for &suite in tls_aws_lc_rs::DEFAULT_CIPHER_SUITES {
            push_unique_suite(out, suite);
        }
        return Ok(());
    }
    if token.eq_ignore_ascii_case("TLSv1.3") {
        for suite in [
            tls_aws_lc_rs::cipher_suite::TLS13_AES_256_GCM_SHA384,
            tls_aws_lc_rs::cipher_suite::TLS13_AES_128_GCM_SHA256,
            tls_aws_lc_rs::cipher_suite::TLS13_CHACHA20_POLY1305_SHA256,
        ] {
            push_unique_suite(out, suite);
        }
        return Ok(());
    }
    if token.eq_ignore_ascii_case("TLSv1.2") {
        for suite in [
            tls_aws_lc_rs::cipher_suite::TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
            tls_aws_lc_rs::cipher_suite::TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,
            tls_aws_lc_rs::cipher_suite::TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256,
            tls_aws_lc_rs::cipher_suite::TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
            tls_aws_lc_rs::cipher_suite::TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
            tls_aws_lc_rs::cipher_suite::TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
        ] {
            push_unique_suite(out, suite);
        }
        return Ok(());
    }
    let suite =
        match_cipher_suite(token).ok_or_else(|| TlsError::InvalidCipherSuite(token.to_owned()))?;
    push_unique_suite(out, suite);
    Ok(())
}

pub(crate) fn resolve_cipher_suites(
    ciphers: Option<&str>,
    ciphersuites: Option<&str>,
) -> Result<Option<Vec<SupportedCipherSuite>>, TlsError> {
    if ciphers.is_none() && ciphersuites.is_none() {
        return Ok(None);
    }
    let mut selected = Vec::new();
    let mut excluded = Vec::new();
    let mut saw_positive = false;

    for raw in [ciphers, ciphersuites].into_iter().flatten() {
        for part in raw.split([':', ',', ' ', '\t']) {
            let token = part.trim();
            if token.is_empty() {
                continue;
            }
            if let Some(neg) = token.strip_prefix('!') {
                if neg.is_empty() {
                    return Err(TlsError::InvalidCipherSuite(token.to_owned()));
                }
                expand_cipher_selector(neg, &mut excluded)
                    .map_err(|_| TlsError::InvalidCipherSuite(token.to_owned()))?;
                continue;
            }
            saw_positive = true;
            expand_cipher_selector(token, &mut selected)?;
        }
    }

    if !saw_positive {
        selected.extend_from_slice(tls_aws_lc_rs::DEFAULT_CIPHER_SUITES);
    }
    selected.retain(|s| !excluded.contains(s));
    if selected.is_empty() {
        return Err(TlsError::InvalidCipherSuite(
            "no supported TLS cipher suites remain".to_owned(),
        ));
    }
    Ok(Some(selected))
}

fn match_kx_group(token: &str) -> Option<&'static dyn SupportedKxGroup> {
    match token.trim().to_ascii_uppercase().as_str() {
        "X25519" => Some(tls_aws_lc_rs::kx_group::X25519),
        "P-256" | "PRIME256V1" | "SECP256R1" => Some(tls_aws_lc_rs::kx_group::SECP256R1),
        "P-384" | "SECP384R1" => Some(tls_aws_lc_rs::kx_group::SECP384R1),
        "X25519MLKEM768" => Some(tls_aws_lc_rs::kx_group::X25519MLKEM768),
        "SECP256R1MLKEM768" => Some(tls_aws_lc_rs::kx_group::SECP256R1MLKEM768),
        "MLKEM768" => Some(tls_aws_lc_rs::kx_group::MLKEM768),
        "MLKEM1024" => Some(tls_aws_lc_rs::kx_group::MLKEM1024),
        _ => None,
    }
}

pub(crate) fn resolve_kx_groups(
    curve: Option<&str>,
) -> Result<Option<Vec<&'static dyn SupportedKxGroup>>, TlsError> {
    let Some(raw) = curve else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("auto") {
        return Ok(Some(tls_aws_lc_rs::ALL_KX_GROUPS.to_vec()));
    }
    let mut selected: Vec<&'static dyn SupportedKxGroup> = Vec::new();
    for part in trimmed.split([':', ',', ' ', '\t']) {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        let group =
            match_kx_group(token).ok_or_else(|| TlsError::InvalidEcdhCurve(token.to_owned()))?;
        if !selected.iter().any(|g| g.name() == group.name()) {
            selected.push(group);
        }
    }
    if selected.is_empty() {
        return Err(TlsError::InvalidEcdhCurve(
            "ecdhCurve must name at least one curve".to_owned(),
        ));
    }
    Ok(Some(selected))
}

pub(crate) fn parse_cert_pem<F>(
    pem: &[u8],
    on_error: F,
) -> Result<Vec<CertificateDer<'static>>, TlsError>
where
    F: Fn() -> TlsError,
{
    let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(pem)
        .collect::<Result<_, _>>()
        .map_err(|_| on_error())?;
    if certs.is_empty() {
        return Err(on_error());
    }
    Ok(certs)
}

pub(crate) fn parse_ca_store(ca_pem: &[u8]) -> Result<RootCertStore, TlsError> {
    let certs = parse_cert_pem(ca_pem, || TlsError::InvalidCaCerts)?;
    let mut roots = RootCertStore::empty();
    for cert in certs {
        roots.add(cert).map_err(|_| TlsError::InvalidCaCerts)?;
    }
    Ok(roots)
}

pub(crate) fn parse_private_key(key_pem: &[u8]) -> Result<PrivateKeyDer<'static>, TlsError> {
    PrivateKeyDer::from_pem_slice(key_pem).map_err(|_| TlsError::InvalidPrivateKey)
}

pub(crate) fn parse_crls(
    crl_pem: &[u8],
) -> Result<Vec<CertificateRevocationListDer<'static>>, TlsError> {
    let crls: Vec<CertificateRevocationListDer<'static>> =
        CertificateRevocationListDer::pem_slice_iter(crl_pem)
            .collect::<Result<_, _>>()
            .map_err(|_| TlsError::InvalidCrl)?;
    if crls.is_empty() {
        return Err(TlsError::InvalidCrl);
    }
    Ok(crls)
}

fn build_client_verifier(
    mat: &ResolvedMaterial,
    request_cert: bool,
    reject_unauthorized: bool,
    provider: &Arc<CryptoProvider>,
) -> Result<Option<Arc<dyn ClientCertVerifier>>, TlsError> {
    if !request_cert {
        return Ok(None);
    }
    let parsed_crls = match &mat.crl {
        Some(pem) => Some(parse_crls(pem)?),
        None => None,
    };
    let roots = match &mat.ca {
        Some(pem) => Arc::new(parse_ca_store(pem)?),
        None => return Err(TlsError::MissingCaForClientAuth),
    };
    let mut builder = WebPkiClientVerifier::builder_with_provider(roots, Arc::clone(provider));
    if let Some(crls) = parsed_crls {
        builder = builder.with_crls(crls);
    }
    if !reject_unauthorized {
        builder = builder.allow_unauthenticated();
    }
    let verifier = builder
        .build()
        .map_err(|e| TlsError::InvalidClientVerifier(e.to_string()))?;
    Ok(Some(verifier))
}

pub(crate) fn allowed_signature_schemes(
    versions: &[&'static SupportedProtocolVersion],
    suites: &[SupportedCipherSuite],
) -> Vec<SignatureScheme> {
    let mut out = Vec::with_capacity(14);
    let mut push = |scheme: SignatureScheme| {
        if !out.contains(&scheme) {
            out.push(scheme);
        }
    };
    let has_tls13 = versions
        .iter()
        .any(|v| v.version == ProtocolVersion::TLSv1_3)
        && suites
            .iter()
            .any(|s| matches!(s, SupportedCipherSuite::Tls13(_)));
    if has_tls13 {
        for s in [
            SignatureScheme::RSA_PSS_SHA256,
            SignatureScheme::RSA_PSS_SHA384,
            SignatureScheme::RSA_PSS_SHA512,
            SignatureScheme::ECDSA_NISTP256_SHA256,
            SignatureScheme::ECDSA_NISTP384_SHA384,
            SignatureScheme::ECDSA_NISTP521_SHA512,
            SignatureScheme::ED25519,
            SignatureScheme::ED448,
            SignatureScheme::ML_DSA_44,
            SignatureScheme::ML_DSA_65,
            SignatureScheme::ML_DSA_87,
        ] {
            push(s);
        }
    }
    if versions
        .iter()
        .any(|v| v.version == ProtocolVersion::TLSv1_2)
    {
        let mut has_rsa = false;
        let mut has_ecdsa = false;
        for suite in suites {
            if let SupportedCipherSuite::Tls12(s) = suite {
                match s.common.suite {
                    CipherSuite::TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384
                    | CipherSuite::TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256
                    | CipherSuite::TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256 => has_rsa = true,
                    CipherSuite::TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384
                    | CipherSuite::TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256
                    | CipherSuite::TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256 => {
                        has_ecdsa = true
                    }
                    _ => {}
                }
            }
        }
        if has_rsa {
            for s in [
                SignatureScheme::RSA_PSS_SHA256,
                SignatureScheme::RSA_PSS_SHA384,
                SignatureScheme::RSA_PSS_SHA512,
                SignatureScheme::RSA_PKCS1_SHA256,
                SignatureScheme::RSA_PKCS1_SHA384,
                SignatureScheme::RSA_PKCS1_SHA512,
            ] {
                push(s);
            }
        }
        if has_ecdsa {
            for s in [
                SignatureScheme::ECDSA_NISTP256_SHA256,
                SignatureScheme::ECDSA_NISTP384_SHA384,
                SignatureScheme::ECDSA_NISTP521_SHA512,
                SignatureScheme::ED25519,
                SignatureScheme::ED448,
            ] {
                push(s);
            }
        }
    }
    out
}

fn validate_certified_key_schemes(
    ck: &CertifiedKey,
    allowed: &[SignatureScheme],
) -> Result<(), TlsError> {
    if allowed.is_empty() || ck.key.choose_scheme(allowed).is_none() {
        return Err(TlsError::IncompatibleCertKey);
    }
    Ok(())
}

pub(crate) fn build_config(
    input: &TlsInput,
    mat: &ResolvedMaterial,
    ticketer: Arc<dyn ProducesTickets>,
) -> Result<ServerConfig, TlsError> {
    let certs = parse_cert_pem(&mat.cert, || TlsError::InvalidCertChain)?;
    let key = parse_private_key(&mat.key)?;

    let mut versions =
        resolve_protocol_versions(input.min_version.as_deref(), input.max_version.as_deref())?;
    let mut provider = tls_aws_lc_rs::default_provider();
    if let Some(suites) =
        resolve_cipher_suites(input.ciphers.as_deref(), input.ciphersuites.as_deref())?
    {
        provider.cipher_suites = suites;
    }
    if let Some(groups) = resolve_kx_groups(input.ecdh_curve.as_deref())? {
        provider.kx_groups = groups;
    }
    // A version negotiates only with a suite and a key-exchange group that both belong to it.
    versions.retain(|v| {
        provider
            .cipher_suites
            .iter()
            .any(|suite| suite.version().version == v.version)
            && provider
                .kx_groups
                .iter()
                .any(|g| g.usable_for_version(v.version))
    });
    if versions.is_empty() {
        return Err(TlsError::InvalidProtocolVersion(
            "no enabled TLS version has both a configured cipher suite and a usable ECDH/KEM curve"
                .to_owned(),
        ));
    }
    let allowed_schemes = allowed_signature_schemes(&versions, &provider.cipher_suites);
    let provider = Arc::new(provider);
    let client_verifier = build_client_verifier(
        mat,
        input.request_cert,
        input.reject_unauthorized,
        &provider,
    )?;

    let wants_verifier = ServerConfig::builder_with_provider(Arc::clone(&provider))
        .with_protocol_versions(&versions)
        .map_err(TlsError::Rustls)?;
    let wants_cert = match client_verifier {
        Some(verifier) => wants_verifier.with_client_cert_verifier(verifier),
        None => wants_verifier.with_no_client_auth(),
    };
    let mut cfg = if mat.sni.is_empty() {
        let checked = CertifiedKey::from_der(certs.clone(), key.clone_key(), &provider)
            .map_err(TlsError::Rustls)?;
        validate_certified_key_schemes(&checked, &allowed_schemes)?;
        wants_cert
            .with_single_cert(certs, key)
            .map_err(TlsError::Rustls)?
    } else {
        let default =
            Arc::new(CertifiedKey::from_der(certs, key, &provider).map_err(TlsError::Rustls)?);
        validate_certified_key_schemes(&default, &allowed_schemes)?;
        let mut exact = HashMap::new();
        let mut wildcards = HashMap::new();
        for entry in &mat.sni {
            let sc = parse_cert_pem(&entry.cert, || TlsError::InvalidCertChain)?;
            let sk = parse_private_key(&entry.key)?;
            let ck = Arc::new(CertifiedKey::from_der(sc, sk, &provider).map_err(TlsError::Rustls)?);
            validate_certified_key_schemes(&ck, &allowed_schemes)?;
            if let Some(suffix) = entry.server_name.strip_prefix("*.") {
                wildcards.insert(suffix.to_owned(), ck);
            } else {
                exact.insert(entry.server_name.clone(), ck);
            }
        }
        wants_cert.with_cert_resolver(Arc::new(SniCertResolver {
            default,
            exact,
            wildcards,
        }))
    };
    cfg.alpn_protocols = input.alpn_protocols.clone();
    cfg.ticketer = ticketer;
    Ok(cfg)
}
