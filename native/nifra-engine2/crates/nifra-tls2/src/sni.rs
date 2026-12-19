//! Dynamic SNI certificate resolver supporting exact hostnames and single-level wildcards.

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;

/// Normalise an SNI hostname to lowercase ASCII without trailing dot.
fn normalize_name(name: &str) -> String {
    name.trim().trim_end_matches('.').to_ascii_lowercase()
}

/// Runtime-mutable SNI resolver with exact match, single-level `*.domain` wildcard, and fallback.
#[derive(Debug)]
pub struct SniResolver {
    default: RwLock<Arc<CertifiedKey>>,
    exact: RwLock<HashMap<String, Arc<CertifiedKey>>>,
    wildcard: RwLock<HashMap<String, Arc<CertifiedKey>>>,
}

impl SniResolver {
    pub fn new(default: Arc<CertifiedKey>) -> Self {
        Self {
            default: RwLock::new(default),
            exact: RwLock::new(HashMap::new()),
            wildcard: RwLock::new(HashMap::new()),
        }
    }

    pub fn set_default(&self, key: Arc<CertifiedKey>) {
        if let Ok(mut guard) = self.default.write() {
            *guard = key;
        }
    }

    /// Add or replace an SNI entry (`example.com` or `*.example.com`).
    pub fn add_server_name(&self, server_name: &str, key: Arc<CertifiedKey>) -> bool {
        let norm = normalize_name(server_name);
        if let Some(suffix) = norm.strip_prefix("*.") {
            if suffix.is_empty() {
                return false;
            }
            if let Ok(mut map) = self.wildcard.write() {
                map.insert(suffix.to_owned(), key);
                return true;
            }
            false
        } else if !norm.is_empty() {
            if let Ok(mut map) = self.exact.write() {
                map.insert(norm, key);
                return true;
            }
            false
        } else {
            false
        }
    }

    /// Remove an SNI entry (`example.com` or `*.example.com`). Returns `true` if removed.
    pub fn remove_server_name(&self, server_name: &str) -> bool {
        let norm = normalize_name(server_name);
        if let Some(suffix) = norm.strip_prefix("*.") {
            self.wildcard
                .write()
                .ok()
                .and_then(|mut map| map.remove(suffix))
                .is_some()
        } else {
            self.exact
                .write()
                .ok()
                .and_then(|mut map| map.remove(&norm))
                .is_some()
        }
    }

    /// Clear all SNI overrides (used during full `reloadTls` replacement).
    pub fn clear_server_names(&self) {
        if let Ok(mut map) = self.exact.write() {
            map.clear();
        }
        if let Ok(mut map) = self.wildcard.write() {
            map.clear();
        }
    }

    pub fn lookup(&self, server_name: Option<&str>) -> Option<Arc<CertifiedKey>> {
        if let Some(raw) = server_name {
            let norm = normalize_name(raw);
            if let Ok(map) = self.exact.read() {
                if let Some(hit) = map.get(&norm) {
                    return Some(Arc::clone(hit));
                }
            }
            // Single-level wildcard match: `a.example.com` matches `*.example.com` (suffix `example.com`).
            if let Some((_, suffix)) = norm.split_once('.') {
                if !suffix.is_empty() {
                    if let Ok(map) = self.wildcard.read() {
                        if let Some(hit) = map.get(suffix) {
                            return Some(Arc::clone(hit));
                        }
                    }
                }
            }
        }
        self.default.read().ok().map(|g| Arc::clone(&g))
    }
}

impl ResolvesServerCert for SniResolver {
    fn resolve(&self, client_hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        self.lookup(client_hello.server_name())
    }
}
