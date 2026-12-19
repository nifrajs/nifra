//! RFC 7692 `permessage-deflate` negotiation and bounded raw DEFLATE/INFLATE codec.

use std::io::{Read, Write};

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;

const TAIL: [u8; 4] = [0x00, 0x00, 0xFF, 0xFF];

/// Configuration for RFC 7692 `permessage-deflate` on WebSocket connections.
#[derive(Clone, Copy, Debug)]
pub struct WsDeflateConfig {
    pub enabled: bool,
    pub server_no_context_takeover: bool,
    pub client_no_context_takeover: bool,
    pub threshold: usize,
    pub max_decompressed_size: usize,
    pub level: u32,
}

impl Default for WsDeflateConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            server_no_context_takeover: true,
            client_no_context_takeover: true,
            threshold: 1024,
            max_decompressed_size: 16 * 1024 * 1024,
            level: 6,
        }
    }
}

/// Negotiate `permessage-deflate` from a client's `Sec-WebSocket-Extensions` header.
/// Returns the response `Sec-WebSocket-Extensions` value if accepted.
pub fn negotiate_deflate(header_val: &str, cfg: &WsDeflateConfig) -> Option<String> {
    if !cfg.enabled {
        return None;
    }
    let offered = header_val.split(',').any(|offer| {
        offer
            .split(';')
            .next()
            .is_some_and(|tok| tok.trim().eq_ignore_ascii_case("permessage-deflate"))
    });
    if !offered {
        return None;
    }
    // Always negotiate stateless no-context-takeover so each message compresses/decompresses
    // independently with zero per-connection sliding-window memory overhead.
    let mut out = String::from("permessage-deflate");
    if cfg.server_no_context_takeover {
        out.push_str("; server_no_context_takeover");
    }
    if cfg.client_no_context_takeover {
        out.push_str("; client_no_context_takeover");
    }
    Some(out)
}

/// Compress a WebSocket message payload with raw DEFLATE and strip the RFC 7692 trailing sync bytes.
pub fn compress_message(payload: &[u8], level: u32) -> Option<Vec<u8>> {
    let lvl = Compression::new(level.min(9));
    let mut enc = DeflateEncoder::new(Vec::with_capacity(payload.len() / 2 + 16), lvl);
    enc.write_all(payload).ok()?;
    enc.flush().ok()?;
    let mut out = enc.finish().ok()?;
    if out.ends_with(&TAIL) {
        out.truncate(out.len() - TAIL.len());
    }
    Some(out)
}

/// Decompress a raw DEFLATE WebSocket payload with a hard byte ceiling (`max_size`).
/// Returns `Err(1009)` if decompressed output exceeds `max_size`, or `Err(1007)` on corrupt deflate.
pub fn decompress_message(payload: &[u8], max_size: usize) -> Result<Vec<u8>, u16> {
    let mut with_tail = Vec::with_capacity(payload.len() + TAIL.len());
    with_tail.extend_from_slice(payload);
    with_tail.extend_from_slice(&TAIL);

    let mut dec = DeflateDecoder::new(&with_tail[..]);
    let mut out = Vec::with_capacity(payload.len().saturating_mul(2).min(max_size));
    let mut buf = [0u8; 8192];
    loop {
        let n = dec.read(&mut buf).map_err(|_| 1007u16)?;
        if n == 0 {
            break;
        }
        if out.len().saturating_add(n) > max_size {
            return Err(1009);
        }
        out.extend_from_slice(&buf[..n]);
    }
    Ok(out)
}
