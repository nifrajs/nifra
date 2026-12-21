//! Shared-key TLS session ticket encryption and rotation.

use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use rustls::server::ProducesTickets;

use crate::{TlsError, TlsInput};

pub(crate) struct TicketState {
    pub(crate) ticketer: std::sync::Arc<dyn ProducesTickets>,
    pub(crate) policy_digest: [u8; 32],
    pub(crate) shared_keys: Option<Vec<u8>>,
    pub(crate) active_input: TlsInput,
}

impl std::fmt::Debug for TicketState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TicketState")
            .field("policy_digest", &self.policy_digest)
            .field("has_shared_keys", &self.shared_keys.is_some())
            .finish_non_exhaustive()
    }
}

/// Cross-worker TLS session ticketer backed by AES-256-GCM (`aws-lc-rs`) using shared keys.
pub(crate) struct SharedKeyTicketer {
    /// Newest first; the first seals, all open.
    keys: Vec<TicketKey>,
    /// Deterministic SHA-256 digest of TLS authentication & security policy (bound via AEAD AAD).
    pub(crate) policy_digest: [u8; 32],
    rng: SystemRandom,
}

pub(crate) const TICKET_LIFETIME_SECS: u32 = 6 * 60 * 60;

pub(crate) fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

struct TicketKey {
    name: [u8; 16],
    aead: LessSafeKey,
}

impl std::fmt::Debug for SharedKeyTicketer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SharedKeyTicketer").finish_non_exhaustive()
    }
}

#[inline]
fn ticket_aad(key_name: &[u8; 16], policy_digest: &[u8; 32]) -> [u8; 48] {
    let mut aad = [0u8; 48];
    aad[..16].copy_from_slice(key_name);
    aad[16..].copy_from_slice(policy_digest);
    aad
}

impl SharedKeyTicketer {
    /// Seal `plain` under the newest key, stamped with the time it was issued.
    ///
    /// The stamp rides inside the sealed bytes, so a key that stays in the list past the advertised
    /// lifetime still cannot resume a ticket older than it.
    pub(crate) fn seal(&self, issued: u64, plain: &[u8]) -> Option<Vec<u8>> {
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

    pub(crate) fn from_bytes_with_policy(
        raw: &[u8],
        policy_digest: [u8; 32],
    ) -> Result<Self, TlsError> {
        if raw.is_empty() || !raw.len().is_multiple_of(48) {
            return Err(TlsError::InvalidTicketKeys);
        }
        let mut keys: Vec<TicketKey> = Vec::with_capacity(raw.len() / 48);
        for entry in raw.as_chunks::<48>().0 {
            let mut name = [0u8; 16];
            name.copy_from_slice(&entry[..16]);
            // Two keys under one name could not be told apart when a ticket comes back.
            if keys.iter().any(|key| key.name == name) {
                return Err(TlsError::InvalidTicketKeys);
            }
            let unbound = UnboundKey::new(&AES_256_GCM, &entry[16..])
                .map_err(|_| TlsError::InvalidTicketKeys)?;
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

    #[cfg(test)]
    pub(crate) fn from_bytes(raw: &[u8]) -> Result<Self, TlsError> {
        Self::from_bytes_with_policy(raw, [0u8; 32])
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
        let key = self.keys.iter().find(|key| cipher[..16] == key.name)?;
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
