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
    let mut accepted = false;
    let mut client_max_window_bits = false;
    for offer in header_val.split(',') {
        let mut parts = offer.split(';');
        let Some(name) = parts.next() else {
            continue;
        };
        if !name.trim().eq_ignore_ascii_case("permessage-deflate") {
            continue;
        }
        let mut ok = true;
        let mut saw_client_mwb = false;
        for param in parts {
            let param = param.trim();
            if param.is_empty() {
                continue;
            }
            let (k, v) = match param.split_once('=') {
                Some((k, v)) => (k.trim(), Some(v.trim().trim_matches('"'))),
                None => (param, None),
            };
            if k.eq_ignore_ascii_case("server_no_context_takeover")
                || k.eq_ignore_ascii_case("client_no_context_takeover")
            {
                if v.is_some() {
                    ok = false;
                    break;
                }
            } else if k.eq_ignore_ascii_case("server_max_window_bits") {
                match v {
                    Some("15") => {}
                    _ => {
                        ok = false;
                        break;
                    }
                }
            } else if k.eq_ignore_ascii_case("client_max_window_bits") {
                match v {
                    None => saw_client_mwb = true,
                    Some(bits) => {
                        if let Ok(n) = bits.parse::<u8>() {
                            if (8..=15).contains(&n) {
                                saw_client_mwb = false;
                            } else {
                                ok = false;
                                break;
                            }
                        } else {
                            ok = false;
                            break;
                        }
                    }
                }
            } else {
                ok = false;
                break;
            }
        }
        if ok {
            accepted = true;
            client_max_window_bits = saw_client_mwb;
            break;
        }
    }
    if !accepted {
        return None;
    }
    // Always negotiate stateless no-context-takeover so each message compresses/decompresses
    // independently with zero per-connection sliding-window memory overhead.
    let mut out =
        String::from("permessage-deflate; server_no_context_takeover; client_no_context_takeover");
    if client_max_window_bits {
        out.push_str("; client_max_window_bits=15");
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
