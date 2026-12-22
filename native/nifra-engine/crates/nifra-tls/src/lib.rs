//! Sans-I/O `rustls` + `aws-lc-rs` TLS termination with lock-free hot certificate reload
//! and session-ticket preservation across reloads.

mod config;
#[cfg(test)]
mod tests;
mod ticket;

use std::collections::HashMap;
use std::fs;
use std::io::{self, Cursor, Read, Write};
use std::sync::{Arc, Mutex};

use arc_swap::ArcSwap;
use rustls::crypto::aws_lc_rs as tls_aws_lc_rs;
use rustls::server::{ClientHello, ProducesTickets, ResolvesServerCert};
use rustls::sign::CertifiedKey;
pub use rustls::{ServerConfig, ServerConnection};

use config::{build_config, policy_digest};
use ticket::{SharedKeyTicketer, TicketState};

#[derive(Debug)]
pub enum TlsError {
    MissingMaterial,
    Io(io::Error),
    InvalidCertChain,
    IncompatibleCertKey,
    InvalidPrivateKey,
    InvalidServerName(String),
    InvalidTicketKeys,
    InvalidCaCerts,
    InvalidCrl,
    MissingCaForClientAuth,
    InvalidClientVerifier(String),
    InvalidProtocolVersion(String),
    InvalidCipherSuite(String),
    InvalidEcdhCurve(String),
    Rustls(rustls::Error),
}

impl std::fmt::Display for TlsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::MissingMaterial => write!(
                f,
                "TLS requires cert/key PEM or cert_file_name/key_file_name"
            ),
            Self::Io(err) => write!(f, "TLS file I/O error: {err}"),
            Self::InvalidCertChain => write!(f, "no valid PEM certificates found"),
            Self::IncompatibleCertKey => write!(
                f,
                "TLS certificate signing key is incompatible with configured protocol versions and cipher suites"
            ),
            Self::InvalidPrivateKey => write!(f, "no valid PEM private key found"),
            Self::InvalidTicketKeys => write!(
                f,
                "TLS ticket keys must be one or more 48-byte entries (16-byte name + 32-byte key)"
            ),
            Self::InvalidCaCerts => write!(f, "no valid PEM CA certificates found"),
            Self::InvalidCrl => write!(f, "no valid PEM CRL entries found"),
            Self::MissingCaForClientAuth => {
                write!(f, "requestCert requires ca or ca_file_name trust anchors")
            }
            Self::InvalidClientVerifier(msg) => {
                write!(f, "invalid client certificate verifier: {msg}")
            }
            Self::InvalidProtocolVersion(v) => write!(f, "unsupported TLS protocol version: {v}"),
            Self::InvalidCipherSuite(c) => write!(f, "unsupported TLS cipher suite: {c}"),
            Self::InvalidEcdhCurve(c) => write!(f, "unsupported ECDH/KEM curve: {c}"),
            Self::InvalidServerName(s) => write!(f, "invalid SNI server name: {s}"),
            Self::Rustls(err) => write!(f, "rustls error: {err}"),
        }
    }
}

impl std::error::Error for TlsError {}

/// SNI virtual-host certificate & private key pair (exact hostname or `*.domain` wildcard).
#[derive(Debug, Clone, Default)]
pub struct SniCertInput {
    pub server_name: String,
    pub cert_pem: Option<Vec<u8>>,
    pub key_pem: Option<Vec<u8>>,
    pub cert_file: Option<String>,
    pub key_file: Option<String>,
}

/// TLS configuration material accepted by `TlsStore` (inline PEM or file paths, plus mTLS & policy).
#[derive(Debug, Clone, Default)]
pub struct TlsInput {
    pub cert_pem: Option<Vec<u8>>,
    pub key_pem: Option<Vec<u8>>,
    pub cert_file: Option<String>,
    pub key_file: Option<String>,
    pub ca_pem: Option<Vec<u8>>,
    pub ca_file: Option<String>,
    pub crl_pem: Option<Vec<u8>>,
    pub crl_file: Option<String>,
    pub request_cert: bool,
    pub reject_unauthorized: bool,
    pub min_version: Option<String>,
    pub max_version: Option<String>,
    pub ciphers: Option<String>,
    pub ciphersuites: Option<String>,
    pub ecdh_curve: Option<String>,
    pub alpn_protocols: Vec<Vec<u8>>,
    /// Optional SNI certificates matched against the TLS ClientHello `server_name` extension.
    pub sni_certs: Vec<SniCertInput>,
    /// Optional shared session ticket key material for cross-worker TLS session resumption in cluster
    /// mode: one or more 48-byte entries (`16B key_name || 32B AES-256-GCM key`), newest first. The
    /// first entry seals new tickets; every entry opens them, so a key can be rotated in ahead of the
    /// one it replaces and retired once its tickets have expired.
    pub ticket_keys: Option<Vec<u8>>,
}

struct ResolvedSniMaterial {
    server_name: String,
    cert: Vec<u8>,
    key: Vec<u8>,
}

struct ResolvedMaterial {
    cert: Vec<u8>,
    key: Vec<u8>,
    ca: Option<Vec<u8>>,
    crl: Option<Vec<u8>>,
    sni: Vec<ResolvedSniMaterial>,
}

fn read_cert_key(
    cert_pem: &Option<Vec<u8>>,
    cert_file: &Option<String>,
    key_pem: &Option<Vec<u8>>,
    key_file: &Option<String>,
) -> Result<(Vec<u8>, Vec<u8>), TlsError> {
    let cert = match (cert_pem, cert_file) {
        (Some(bytes), _) => bytes.clone(),
        (None, Some(path)) => fs::read(path).map_err(TlsError::Io)?,
        (None, None) => return Err(TlsError::MissingMaterial),
    };
    let key = match (key_pem, key_file) {
        (Some(bytes), _) => bytes.clone(),
        (None, Some(path)) => fs::read(path).map_err(TlsError::Io)?,
        (None, None) => return Err(TlsError::MissingMaterial),
    };
    Ok((cert, key))
}

impl TlsInput {
    fn resolve_pem(&self) -> Result<ResolvedMaterial, TlsError> {
        let (cert, key) = read_cert_key(
            &self.cert_pem,
            &self.cert_file,
            &self.key_pem,
            &self.key_file,
        )?;
        let ca = match (&self.ca_pem, &self.ca_file) {
            (Some(bytes), _) => Some(bytes.clone()),
            (None, Some(path)) => Some(fs::read(path).map_err(TlsError::Io)?),
            (None, None) => None,
        };
        let crl = match (&self.crl_pem, &self.crl_file) {
            (Some(bytes), _) => Some(bytes.clone()),
            (None, Some(path)) => Some(fs::read(path).map_err(TlsError::Io)?),
            (None, None) => None,
        };
        let mut sni = Vec::with_capacity(self.sni_certs.len());
        for entry in &self.sni_certs {
            let normalized = normalize_server_name(&entry.server_name)?;
            let (sc, sk) = read_cert_key(
                &entry.cert_pem,
                &entry.cert_file,
                &entry.key_pem,
                &entry.key_file,
            )?;
            sni.push(ResolvedSniMaterial {
                server_name: normalized,
                cert: sc,
                key: sk,
            });
        }
        Ok(ResolvedMaterial {
            cert,
            key,
            ca,
            crl,
            sni,
        })
    }
}

/// Lock-free certificate store supporting live `reloadTls()` while preserving session tickets when
/// the TLS policy is unchanged (and rotating the ticketer whenever security policy changes).
#[derive(Debug)]
pub struct TlsStore {
    config: ArcSwap<ServerConfig>,
    ticket_state: Mutex<TicketState>,
    update_lock: Mutex<()>,
}

impl TlsStore {
    pub fn from_input(input: &TlsInput) -> Result<Self, TlsError> {
        let mat = input.resolve_pem()?;
        let fp = policy_digest(input, &mat);
        let (ticketer, shared_keys): (Arc<dyn ProducesTickets>, Option<Vec<u8>>) =
            match &input.ticket_keys {
                Some(bytes) => (
                    Arc::new(SharedKeyTicketer::from_bytes_with_policy(bytes, fp)?),
                    Some(bytes.clone()),
                ),
                None => (
                    tls_aws_lc_rs::Ticketer::new().map_err(TlsError::Rustls)?,
                    None,
                ),
            };
        let cfg = build_config(input, &mat, Arc::clone(&ticketer))?;
        Ok(Self {
            config: ArcSwap::from_pointee(cfg),
            ticket_state: Mutex::new(TicketState {
                ticketer,
                policy_digest: fp,
                shared_keys,
                active_input: input.clone(),
            }),
            update_lock: Mutex::new(()),
        })
    }

    pub fn from_pem(
        cert_pem: &[u8],
        key_pem: &[u8],
        alpn_protocols: Vec<Vec<u8>>,
    ) -> Result<Self, TlsError> {
        Self::from_input(&TlsInput {
            cert_pem: Some(cert_pem.to_vec()),
            key_pem: Some(key_pem.to_vec()),
            alpn_protocols,
            ..Default::default()
        })
    }

    /// Atomically swap the TLS certificate/key and policy for all future handshakes. Session
    /// tickets survive cert/key rotation when security policy is unchanged; any change to mTLS,
    /// protocol bounds, cipher suites, or curves rotates an ephemeral ticketer so stale tickets
    /// cannot resume under loosened assumptions. Leaves the previous config intact on any error.
    pub fn reload_input(&self, input: &TlsInput) -> Result<(), TlsError> {
        let _update = self.update_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.reload_input_locked(input)
    }

    fn reload_input_locked(&self, input: &TlsInput) -> Result<(), TlsError> {
        let mat = input.resolve_pem()?;
        let fp = policy_digest(input, &mat);
        let mut guard = self.ticket_state.lock().unwrap_or_else(|e| e.into_inner());

        // Validate/construct replacement ticketer before storing `ServerConfig` so failures leave
        // both the active config and active ticketer untouched.
        let (next_ticketer, next_shared) = match &input.ticket_keys {
            Some(bytes) => {
                if guard.policy_digest == fp
                    && guard.shared_keys.as_deref() == Some(bytes.as_slice())
                {
                    (Arc::clone(&guard.ticketer), Some(bytes.clone()))
                } else {
                    (
                        Arc::new(SharedKeyTicketer::from_bytes_with_policy(bytes, fp)?)
                            as Arc<dyn ProducesTickets>,
                        Some(bytes.clone()),
                    )
                }
            }
            None => {
                if guard.shared_keys.is_none() && guard.policy_digest == fp {
                    (Arc::clone(&guard.ticketer), None)
                } else {
                    (
                        tls_aws_lc_rs::Ticketer::new().map_err(TlsError::Rustls)?,
                        None,
                    )
                }
            }
        };

        let cfg = build_config(input, &mat, Arc::clone(&next_ticketer))?;
        self.config.store(Arc::new(cfg));
        guard.ticketer = next_ticketer;
        guard.policy_digest = fp;
        guard.shared_keys = next_shared;
        guard.active_input = input.clone();
        Ok(())
    }

    pub fn reload_pem(
        &self,
        cert_pem: &[u8],
        key_pem: &[u8],
        alpn_protocols: Vec<Vec<u8>>,
    ) -> Result<(), TlsError> {
        let _update = self.update_lock.lock().unwrap_or_else(|e| e.into_inner());
        let next = {
            let guard = self.ticket_state.lock().unwrap_or_else(|e| e.into_inner());
            input_with_pem_override(&guard.active_input, cert_pem, key_pem, alpn_protocols)
        };
        self.reload_input_locked(&next)
    }

    fn update_sni_certs(
        &self,
        server_name: &str,
        replacement: Option<SniCertInput>,
    ) -> Result<bool, TlsError> {
        let normalized = normalize_server_name(server_name)?;
        let _update = self.update_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = {
            let guard = self.ticket_state.lock().unwrap_or_else(|e| e.into_inner());
            guard.active_input.clone()
        };
        let before = next.sni_certs.len();
        next.sni_certs.retain(|existing| {
            normalize_server_name(&existing.server_name).ok().as_deref()
                != Some(normalized.as_str())
        });
        let removed = next.sni_certs.len() != before;
        if let Some(mut entry) = replacement {
            entry.server_name = normalized;
            next.sni_certs.push(entry);
            self.reload_input_locked(&next)?;
            return Ok(true);
        }
        if !removed {
            return Ok(false);
        }
        self.reload_input_locked(&next)?;
        Ok(true)
    }

    /// Add or replace an SNI certificate entry and atomically reload the store (preserving tickets).
    pub fn add_server_name(&self, entry: SniCertInput) -> Result<(), TlsError> {
        let name = entry.server_name.clone();
        self.update_sni_certs(&name, Some(entry)).map(|_| ())
    }

    /// Remove an SNI certificate entry and atomically reload the store. Returns `true` if removed.
    pub fn remove_server_name(&self, server_name: &str) -> Result<bool, TlsError> {
        self.update_sni_certs(server_name, None)
    }

    /// Create a sans-I/O `ServerConnection` for a newly accepted socket.
    pub fn new_connection(&self) -> Result<ServerConnection, TlsError> {
        let cfg = self.config.load_full();
        ServerConnection::new(cfg).map_err(TlsError::Rustls)
    }
}

fn normalize_server_name(raw: &str) -> Result<String, TlsError> {
    let trimmed = raw.trim();
    let trimmed = trimmed
        .strip_suffix('.')
        .unwrap_or(trimmed)
        .to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_control() || b == b' ') {
        return Err(TlsError::InvalidServerName(raw.to_owned()));
    }
    let labels = if let Some(rest) = trimmed.strip_prefix("*.") {
        if rest.is_empty() || rest.contains('*') || !rest.contains('.') {
            return Err(TlsError::InvalidServerName(raw.to_owned()));
        }
        rest
    } else if trimmed.contains('*') {
        return Err(TlsError::InvalidServerName(raw.to_owned()));
    } else {
        trimmed.as_str()
    };
    if labels.split('.').any(str::is_empty) || rustls::pki_types::DnsName::try_from(labels).is_err()
    {
        return Err(TlsError::InvalidServerName(raw.to_owned()));
    }
    Ok(trimmed)
}

#[derive(Debug)]
struct SniCertResolver {
    default: Arc<CertifiedKey>,
    exact: HashMap<String, Arc<CertifiedKey>>,
    wildcards: HashMap<String, Arc<CertifiedKey>>,
}

impl SniCertResolver {
    fn resolve_for_name(&self, server_name: Option<&str>) -> Arc<CertifiedKey> {
        if let Some(name) = server_name {
            let clean = name.trim_end_matches('.').to_ascii_lowercase();
            if let Some(cert) = self.exact.get(&clean) {
                return Arc::clone(cert);
            }
            if let Some((_, suffix)) = clean.split_once('.') {
                if let Some(cert) = self.wildcards.get(suffix) {
                    return Arc::clone(cert);
                }
            }
        }
        Arc::clone(&self.default)
    }
}

impl ResolvesServerCert for SniCertResolver {
    fn resolve(&self, client_hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        Some(self.resolve_for_name(client_hello.server_name()))
    }
}

fn input_with_pem_override(
    base: &TlsInput,
    cert_pem: &[u8],
    key_pem: &[u8],
    alpn_protocols: Vec<Vec<u8>>,
) -> TlsInput {
    let mut next = base.clone();
    next.cert_pem = Some(cert_pem.to_vec());
    next.key_pem = Some(key_pem.to_vec());
    next.cert_file = None;
    next.key_file = None;
    next.alpn_protocols = alpn_protocols;
    next
}

/// Sans-I/O TLS receive step: feeds incoming ciphertext into `conn`, appends decrypted application
/// bytes into `plaintext_out`, and appends any handshake/alert TLS records into `ciphertext_out`.
///
/// Returns `Ok(true)` if the peer sent a TLS `close_notify` EOF.
pub fn feed_ciphertext(
    conn: &mut ServerConnection,
    ciphertext: &[u8],
    plaintext_out: &mut Vec<u8>,
    ciphertext_out: &mut Vec<u8>,
) -> Result<bool, rustls::Error> {
    let mut cursor = Cursor::new(ciphertext);
    let mut peer_closed = false;

    while (cursor.position() as usize) < ciphertext.len() {
        let before = cursor.position();
        match conn.read_tls(&mut cursor) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => break,
        }
        let state = match conn.process_new_packets() {
            Ok(s) => s,
            Err(err) => {
                // Flush any TLS alert generated for the peer before returning the error.
                while conn.wants_write() {
                    if conn.write_tls(ciphertext_out).unwrap_or(0) == 0 {
                        break;
                    }
                }
                return Err(err);
            }
        };
        if state.peer_has_closed() {
            peer_closed = true;
        }
        if state.plaintext_bytes_to_read() > 0 {
            let mut tmp = [0u8; 16 * 1024];
            loop {
                match conn.reader().read(&mut tmp) {
                    Ok(0) => break,
                    Ok(n) => plaintext_out.extend_from_slice(&tmp[..n]),
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                    Err(_) => break,
                }
            }
        }
        while conn.wants_write() {
            if conn.write_tls(ciphertext_out).unwrap_or(0) == 0 {
                break;
            }
        }
        if cursor.position() == before {
            break;
        }
    }

    Ok(peer_closed)
}

/// Append the `close_notify` alert, which tells the peer the stream ended rather than was cut.
pub fn encrypt_close_notify(
    conn: &mut ServerConnection,
    ciphertext_out: &mut Vec<u8>,
) -> io::Result<()> {
    conn.send_close_notify();
    while conn.wants_write() {
        if conn.write_tls(ciphertext_out)? == 0 {
            break;
        }
    }
    Ok(())
}

/// Sans-I/O TLS send step: encrypts `plaintext` into TLS records appended to `ciphertext_out`.
pub fn encrypt_plaintext(
    conn: &mut ServerConnection,
    plaintext: &[u8],
    ciphertext_out: &mut Vec<u8>,
) -> io::Result<()> {
    // rustls holds a bounded amount of unsent records, so a large write alternates with draining.
    let mut rest = plaintext;
    loop {
        let taken = conn.writer().write(rest)?;
        rest = &rest[taken..];
        let mut drained = 0;
        while conn.wants_write() {
            let n = conn.write_tls(ciphertext_out)?;
            if n == 0 {
                break;
            }
            drained += n;
        }
        if rest.is_empty() {
            return Ok(());
        }
        if taken == 0 && drained == 0 {
            return Err(io::ErrorKind::WriteZero.into());
        }
    }
}
