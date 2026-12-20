//! `rustls` server configuration builder, policy validation, shared session tickets,
//! and lock-free `ArcSwap` hot-reload holder.

use std::io;
use std::sync::{Arc, Mutex};

use arc_swap::ArcSwap;
use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use aws_lc_rs::digest::{Context, SHA256};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use rustls::crypto::{aws_lc_rs as tls_aws_lc_rs, SupportedKxGroup};
use rustls::server::{ProducesTickets, WebPkiClientVerifier};
use rustls::sign::CertifiedKey;
use rustls::version::{TLS12, TLS13};
use rustls::{
    CipherSuite, ProtocolVersion, RootCertStore, ServerConfig, SignatureScheme,
    SupportedCipherSuite, SupportedProtocolVersion,
};

use crate::pem::{build_certified_key, parse_certs, parse_crls};
use crate::sni::SniResolver;

const TICKET_LIFETIME_SECS: u32 = 6 * 60 * 60;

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
    pub crl_pem: Option<Vec<u8>>,
    pub request_cert: bool,
    pub reject_unauthorized: bool,
    pub min_version: Option<String>,
    pub max_version: Option<String>,
    pub ciphers: Option<String>,
    pub ciphersuites: Option<String>,
    pub ecdh_curve: Option<String>,
    pub ticket_keys: Option<Vec<u8>>,
    pub alpn_h2: bool,
    pub sni: Vec<TlsSniInput>,
}

struct TicketState {
    ticketer: Arc<dyn ProducesTickets>,
    policy_digest: [u8; 32],
    shared_keys: Option<Vec<u8>>,
    allowed_schemes: Vec<SignatureScheme>,
}

struct TicketKey {
    name: [u8; 16],
    aead: LessSafeKey,
}

/// Cross-worker TLS session ticketer backed by AES-256-GCM (`aws-lc-rs`) using shared keys.
///
/// Key material consists of one or more 48-byte entries (`16B key_name || 32B AES-256-GCM key`),
/// newest first. The first entry seals new tickets; every entry opens them so keys can rotate
/// cleanly across cluster workers. Tickets bind both `key_name` and the TLS security `policy_digest`
/// in AEAD AAD and enforce a 6-hour lifetime stamp inside the sealed payload.
struct SharedKeyTicketer {
    keys: Vec<TicketKey>,
    policy_digest: [u8; 32],
    rng: SystemRandom,
}

impl std::fmt::Debug for SharedKeyTicketer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SharedKeyTicketer").finish_non_exhaustive()
    }
}

fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

#[inline]
fn ticket_aad(key_name: &[u8; 16], policy_digest: &[u8; 32]) -> [u8; 48] {
    let mut aad = [0u8; 48];
    aad[..16].copy_from_slice(key_name);
    aad[16..].copy_from_slice(policy_digest);
    aad
}

impl SharedKeyTicketer {
    fn from_bytes_with_policy(raw: &[u8], policy_digest: [u8; 32]) -> io::Result<Self> {
        if raw.is_empty() || !raw.len().is_multiple_of(48) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "TLS ticket keys must be one or more 48-byte entries (16-byte name + 32-byte key)",
            ));
        }
        let mut keys: Vec<TicketKey> = Vec::with_capacity(raw.len() / 48);
        for entry in raw.as_chunks::<48>().0 {
            let mut name = [0u8; 16];
            name.copy_from_slice(&entry[..16]);
            if keys.iter().any(|k| k.name == name) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "duplicate TLS ticket key name",
                ));
            }
            let unbound = UnboundKey::new(&AES_256_GCM, &entry[16..]).map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidInput, "invalid TLS ticket key")
            })?;
            keys.push(TicketKey {
                name,
                aead: LessSafeKey::new(unbound),
            });
        }
        Ok(Self {
            keys,
            policy_digest,
            rng: SystemRandom::new(),
        })
    }

    fn seal(&self, issued: u64, plain: &[u8]) -> Option<Vec<u8>> {
        let key = self.keys.first()?;
        let mut nonce_bytes = [0u8; 12];
        self.rng.fill(&mut nonce_bytes).ok()?;
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);
        let mut in_out = Vec::with_capacity(8 + plain.len() + 16);
        in_out.extend_from_slice(&issued.to_be_bytes());
        in_out.extend_from_slice(plain);
        let aad = ticket_aad(&key.name, &self.policy_digest);
        key.aead
            .seal_in_place_append_tag(nonce, Aad::from(&aad), &mut in_out)
            .ok()?;
        let mut ticket = Vec::with_capacity(16 + 12 + in_out.len());
        ticket.extend_from_slice(&key.name);
        ticket.extend_from_slice(&nonce_bytes);
        ticket.extend_from_slice(&in_out);
        Some(ticket)
    }
}

impl ProducesTickets for SharedKeyTicketer {
    fn enabled(&self) -> bool {
        true
    }

    fn lifetime(&self) -> u32 {
        TICKET_LIFETIME_SECS
    }

    fn encrypt(&self, plain: &[u8]) -> Option<Vec<u8>> {
        self.seal(unix_secs(), plain)
    }

    fn decrypt(&self, cipher: &[u8]) -> Option<Vec<u8>> {
        if cipher.len() < 16 + 12 + 16 {
            return None;
        }
        let key = self.keys.iter().find(|k| cipher[..16] == k.name)?;
        let mut nonce_bytes = [0u8; 12];
        nonce_bytes.copy_from_slice(&cipher[16..28]);
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);
        let mut buf = cipher[28..].to_vec();
        let aad = ticket_aad(&key.name, &self.policy_digest);
        let plain = key
            .aead
            .open_in_place(nonce, Aad::from(&aad), &mut buf)
            .ok()?;
        let (issued, rest) = plain.split_first_chunk::<8>()?;
        let age = unix_secs().saturating_sub(u64::from_be_bytes(*issued));
        (age <= u64::from(TICKET_LIFETIME_SECS)).then(|| rest.to_vec())
    }
}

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
fn policy_digest(input: &TlsConfigInput) -> [u8; 32] {
    let mut ctx = Context::new(&SHA256);
    ctx.update(b"nifra-tls2-policy-v1");
    feed_opt_bytes(&mut ctx, input.ca_pem.as_deref());
    feed_opt_bytes(&mut ctx, input.crl_pem.as_deref());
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

/// Lock-free holder for the active `rustls::ServerConfig` and runtime-mutable `SniResolver`.
pub struct TlsHolder {
    config: ArcSwap<ServerConfig>,
    sni: ArcSwap<SniResolver>,
    ticket_state: Mutex<TicketState>,
}

impl TlsHolder {
    pub fn new(input: &TlsConfigInput) -> io::Result<Self> {
        let fp = policy_digest(input);
        let (ticketer, shared_keys): (Arc<dyn ProducesTickets>, Option<Vec<u8>>) =
            match &input.ticket_keys {
                Some(bytes) => (
                    Arc::new(SharedKeyTicketer::from_bytes_with_policy(bytes, fp)?),
                    Some(bytes.clone()),
                ),
                None => (
                    tls_aws_lc_rs::Ticketer::new().map_err(|e| io::Error::other(e.to_string()))?,
                    None,
                ),
            };
        let (cfg, sni, allowed_schemes) = build_bundle(input, Arc::clone(&ticketer))?;
        Ok(Self {
            config: ArcSwap::from_pointee(cfg),
            sni: ArcSwap::from(sni),
            ticket_state: Mutex::new(TicketState {
                ticketer,
                policy_digest: fp,
                shared_keys,
                allowed_schemes,
            }),
        })
    }

    /// Snapshot the current `ServerConfig` for a newly accepted TCP connection.
    #[inline]
    pub fn current_config(&self) -> Arc<ServerConfig> {
        self.config.load_full()
    }

    /// Atomically replace the active TLS config and certificates without dropping live connections.
    /// Session tickets survive cert/key rotation when security policy is unchanged; any change to
    /// mTLS/CRL, protocol bounds, cipher suites, or curves rotates the ticketer.
    pub fn reload(&self, input: &TlsConfigInput) -> io::Result<()> {
        let fp = policy_digest(input);
        let mut guard = self.ticket_state.lock().unwrap_or_else(|e| e.into_inner());
        let (next_ticketer, next_shared): (Arc<dyn ProducesTickets>, Option<Vec<u8>>) =
            match &input.ticket_keys {
                Some(bytes) => {
                    if guard.policy_digest == fp
                        && guard.shared_keys.as_deref() == Some(bytes.as_slice())
                    {
                        (Arc::clone(&guard.ticketer), Some(bytes.clone()))
                    } else {
                        (
                            Arc::new(SharedKeyTicketer::from_bytes_with_policy(bytes, fp)?),
                            Some(bytes.clone()),
                        )
                    }
                }
                None => {
                    if guard.shared_keys.is_none() && guard.policy_digest == fp {
                        (Arc::clone(&guard.ticketer), None)
                    } else {
                        (
                            tls_aws_lc_rs::Ticketer::new()
                                .map_err(|e| io::Error::other(e.to_string()))?,
                            None,
                        )
                    }
                }
            };
        let (cfg, sni, allowed_schemes) = build_bundle(input, Arc::clone(&next_ticketer))?;
        self.sni.store(sni);
        self.config.store(Arc::new(cfg));
        guard.ticketer = next_ticketer;
        guard.policy_digest = fp;
        guard.shared_keys = next_shared;
        guard.allowed_schemes = allowed_schemes;
        Ok(())
    }

    pub fn add_server_name(
        &self,
        server_name: &str,
        cert_pem: &[u8],
        key_pem: &[u8],
    ) -> io::Result<()> {
        let ck = build_certified_key(cert_pem, key_pem)?;
        let guard = self.ticket_state.lock().unwrap_or_else(|e| e.into_inner());
        validate_certified_key_schemes(&ck, &guard.allowed_schemes)?;
        if !self.sni.load().add_server_name(server_name, ck) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("invalid SNI serverName: {server_name}"),
            ));
        }
        Ok(())
    }

    pub fn remove_server_name(&self, server_name: &str) -> bool {
        self.sni.load().remove_server_name(server_name)
    }
}

fn allowed_signature_schemes(
    versions: &[&'static SupportedProtocolVersion],
    suites: &[SupportedCipherSuite],
) -> Vec<SignatureScheme> {
    let mut out = Vec::with_capacity(11);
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
) -> io::Result<()> {
    if allowed.is_empty() || ck.key.choose_scheme(allowed).is_none() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "TLS certificate signing key is incompatible with configured protocol versions and cipher suites",
        ));
    }
    Ok(())
}

fn build_bundle(
    input: &TlsConfigInput,
    ticketer: Arc<dyn ProducesTickets>,
) -> io::Result<(ServerConfig, Arc<SniResolver>, Vec<SignatureScheme>)> {
    let mut provider = tls_aws_lc_rs::default_provider();
    if let Some(suites) =
        resolve_cipher_suites(input.ciphers.as_deref(), input.ciphersuites.as_deref())?
    {
        provider.cipher_suites = suites;
    }
    if let Some(groups) = resolve_kx_groups(input.ecdh_curve.as_deref())? {
        provider.kx_groups = groups;
    }
    let mut versions = select_versions(input.min_version.as_deref(), input.max_version.as_deref())?;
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
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "no enabled TLS version has both a configured cipher suite and a usable ECDH/KEM curve",
        ));
    }
    let allowed_schemes = allowed_signature_schemes(&versions, &provider.cipher_suites);

    let default_key = build_certified_key(&input.cert_pem, &input.key_pem)?;
    validate_certified_key_schemes(&default_key, &allowed_schemes)?;
    let sni = Arc::new(SniResolver::new(default_key));
    for entry in &input.sni {
        let ck = build_certified_key(&entry.cert_pem, &entry.key_pem)?;
        validate_certified_key_schemes(&ck, &allowed_schemes)?;
        if !sni.add_server_name(&entry.server_name, ck) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("invalid SNI serverName: {}", entry.server_name),
            ));
        }
    }
    let cfg = build_server_config(
        input,
        Arc::new(provider),
        &versions,
        Arc::clone(&sni),
        ticketer,
    )?;
    Ok((cfg, sni, allowed_schemes))
}

fn select_versions(
    min_ver: Option<&str>,
    max_ver: Option<&str>,
) -> io::Result<Vec<&'static SupportedProtocolVersion>> {
    let parse_ver = |v: &str| -> io::Result<u8> {
        match v.trim() {
            "TLSv1.2" | "1.2" => Ok(12),
            "TLSv1.3" | "1.3" => Ok(13),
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

fn expand_cipher_selector(token: &str, out: &mut Vec<SupportedCipherSuite>) -> io::Result<()> {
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
    let suite = match_cipher_suite(token).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("unsupported TLS cipher suite: {token}"),
        )
    })?;
    push_unique_suite(out, suite);
    Ok(())
}

fn resolve_cipher_suites(
    ciphers: Option<&str>,
    ciphersuites: Option<&str>,
) -> io::Result<Option<Vec<SupportedCipherSuite>>> {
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
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidInput,
                        format!("unsupported TLS cipher suite: {token}"),
                    ));
                }
                expand_cipher_selector(neg, &mut excluded).map_err(|_| {
                    io::Error::new(
                        io::ErrorKind::InvalidInput,
                        format!("unsupported TLS cipher suite: {token}"),
                    )
                })?;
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
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "no supported TLS cipher suites remain",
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

fn resolve_kx_groups(
    curve: Option<&str>,
) -> io::Result<Option<Vec<&'static dyn SupportedKxGroup>>> {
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
        let group = match_kx_group(token).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("unsupported ECDH/KEM curve: {token}"),
            )
        })?;
        if !selected.iter().any(|g| g.name() == group.name()) {
            selected.push(group);
        }
    }
    if selected.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "ecdhCurve must name at least one curve",
        ));
    }
    Ok(Some(selected))
}

fn build_server_config(
    input: &TlsConfigInput,
    provider: Arc<rustls::crypto::CryptoProvider>,
    versions: &[&'static SupportedProtocolVersion],
    sni: Arc<SniResolver>,
    ticketer: Arc<dyn ProducesTickets>,
) -> io::Result<ServerConfig> {
    let builder = ServerConfig::builder_with_provider(Arc::clone(&provider))
        .with_protocol_versions(versions)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e.to_string()))?;

    let mut cfg = if input.request_cert {
        let parsed_crls = input.crl_pem.as_deref().map(parse_crls).transpose()?;
        let ca_certs = input
            .ca_pem
            .as_deref()
            .map(parse_certs)
            .transpose()?
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "requestCert requires ca or ca_file_name trust anchors",
                )
            })?;
        let mut roots = RootCertStore::empty();
        for cert in ca_certs {
            roots
                .add(cert)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        }
        let mut verifier_builder =
            WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider);
        if let Some(crls) = parsed_crls {
            verifier_builder = verifier_builder.with_crls(crls);
        }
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
    cfg.ticketer = ticketer;
    Ok(cfg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sni::normalize_server_name;

    #[test]
    fn shared_ticket_keys_round_trip_and_reject_tampering_or_expiry() {
        let key = [0x42u8; 48];
        let a = SharedKeyTicketer::from_bytes_with_policy(&key, [0x01; 32]).unwrap();
        let b = SharedKeyTicketer::from_bytes_with_policy(&key, [0x01; 32]).unwrap();
        let other_policy = SharedKeyTicketer::from_bytes_with_policy(&key, [0x02; 32]).unwrap();

        let mut ticket = a.encrypt(b"session-state").unwrap();
        assert_eq!(b.decrypt(&ticket).as_deref(), Some(&b"session-state"[..]));
        assert!(other_policy.decrypt(&ticket).is_none());

        let last = ticket.len() - 1;
        ticket[last] ^= 0xff;
        assert!(b.decrypt(&ticket).is_none());

        let now = unix_secs();
        let lifetime = u64::from(TICKET_LIFETIME_SECS);
        let stale = a.seal(now.saturating_sub(lifetime + 5), b"old").unwrap();
        assert!(a.decrypt(&stale).is_none());
    }

    #[test]
    fn rotated_ticket_keys_and_malformed_material() {
        let old = [0x11u8; 48];
        let new = [0x22u8; 48];
        let before = SharedKeyTicketer::from_bytes_with_policy(&old, [0; 32]).unwrap();
        let ticket = before.encrypt(b"resume").unwrap();

        let ring = [new.as_slice(), old.as_slice()].concat();
        let rotating = SharedKeyTicketer::from_bytes_with_policy(&ring, [0; 32]).unwrap();
        assert_eq!(rotating.decrypt(&ticket).as_deref(), Some(&b"resume"[..]));
        let fresh = rotating.encrypt(b"fresh").unwrap();
        assert_eq!(&fresh[..16], &new[..16]);

        let retired = SharedKeyTicketer::from_bytes_with_policy(&new, [0; 32]).unwrap();
        assert!(retired.decrypt(&ticket).is_none());
        assert_eq!(retired.decrypt(&fresh).as_deref(), Some(&b"fresh"[..]));

        for bad in [vec![], vec![1u8; 47], vec![1u8; 49], vec![1u8; 96]] {
            assert!(SharedKeyTicketer::from_bytes_with_policy(&bad, [0; 32]).is_err());
        }
    }

    #[test]
    fn policy_validation_for_versions_ciphers_curves_crls_and_sni() {
        assert!(select_versions(Some("TLSv1.3"), Some("TLSv1.2")).is_err());
        assert!(select_versions(Some("SSLv3"), None).is_err());
        assert_eq!(select_versions(Some("1.2"), Some("1.3")).unwrap().len(), 2);

        assert!(resolve_cipher_suites(Some("RC4-MD5"), None).is_err());
        let tls13 = resolve_cipher_suites(Some("TLSv1.3:TLSv1.2:!TLSv1.2"), None)
            .unwrap()
            .unwrap();
        assert_eq!(tls13.len(), 3);
        assert!(resolve_cipher_suites(Some("DEFAULT:!UNKNOWN"), None).is_err());

        assert!(resolve_kx_groups(Some("secp192r1")).is_err());
        assert_eq!(
            resolve_kx_groups(Some("X25519:P-256"))
                .unwrap()
                .unwrap()
                .len(),
            2
        );
        assert!(resolve_kx_groups(Some("auto")).unwrap().is_some());

        let mixed = b"-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n\
-----BEGIN X509 CRL-----\nBAUG\n-----END X509 CRL-----\n";
        let crls = parse_crls(mixed).unwrap();
        assert_eq!(crls.len(), 1);
        assert_eq!(crls[0].as_ref(), &[4, 5, 6]);
        assert!(parse_crls(b"not a crl").is_err());

        assert_eq!(
            normalize_server_name("Example.COM.").as_deref(),
            Some("example.com")
        );
        assert_eq!(
            normalize_server_name("*.Example.com").as_deref(),
            Some("*.example.com")
        );
        assert!(normalize_server_name("*.localhost").is_none());
        assert!(normalize_server_name("*.*.example.com").is_none());
        assert!(normalize_server_name("foo..bar").is_none());
    }
}
