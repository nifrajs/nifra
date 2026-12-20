//! RFC 7692 `permessage-deflate` negotiation and bounded raw DEFLATE/INFLATE codec.

use std::cell::RefCell;

use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};

const TAIL: [u8; 4] = [0x00, 0x00, 0xFF, 0xFF];
const MAX_SCRATCH_CAP: usize = 64 * 1024;
/// Upper bound on compress calls per message, so a stalled encoder cannot spin the event loop.
const MAX_COMPRESS_ROUNDS: usize = 64;

/// Configuration for RFC 7692 `permessage-deflate` on WebSocket connections.
#[derive(Clone, Copy, Debug)]
pub struct WsDeflateConfig {
    pub enabled: bool,
    pub server_no_context_takeover: bool,
    pub client_no_context_takeover: bool,
    pub server_max_window_bits: u8,
    pub client_max_window_bits: u8,
    pub shared_compressor: bool,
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
            server_max_window_bits: 15,
            client_max_window_bits: 15,
            shared_compressor: true,
            threshold: 1024,
            max_decompressed_size: 16 * 1024 * 1024,
            level: 6,
        }
    }
}

struct SharedDeflate {
    level: u32,
    compress: Compress,
    scratch: Vec<u8>,
}

thread_local! {
    static SHARED_DEFLATE: RefCell<Option<SharedDeflate>> = const { RefCell::new(None) };
}

/// Negotiate `permessage-deflate` from a client's `Sec-WebSocket-Extensions` header.
/// Returns the response `Sec-WebSocket-Extensions` value if accepted.
pub fn negotiate_deflate(header_val: &str, cfg: &WsDeflateConfig) -> Option<String> {
    if !cfg.enabled {
        return None;
    }
    // Raw deflate encoder uses a 15-bit window; only accept default 15-bit server window.
    if cfg.server_max_window_bits != 15 || !(8..=15).contains(&cfg.client_max_window_bits) {
        return None;
    }
    let mut accepted = false;
    let mut client_mwb_response: Option<u8> = None;
    for offer in header_val.split(',') {
        let mut parts = offer.split(';');
        let Some(name) = parts.next() else {
            continue;
        };
        if !name.trim().eq_ignore_ascii_case("permessage-deflate") {
            continue;
        }
        let mut ok = true;
        let mut offer_client_mwb: Option<u8> = None;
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
                match v.and_then(|s| s.parse::<u8>().ok()) {
                    // Raw deflate encoder uses a 15-bit window; only accept if client allows 15.
                    Some(15) if cfg.server_max_window_bits == 15 => {}
                    _ => {
                        ok = false;
                        break;
                    }
                }
            } else if k.eq_ignore_ascii_case("client_max_window_bits") {
                match v {
                    None => {
                        offer_client_mwb = Some(cfg.client_max_window_bits);
                    }
                    Some(bits) => {
                        if let Ok(n) = bits.parse::<u8>() {
                            if (8..=15).contains(&n) {
                                let negotiated = n.min(cfg.client_max_window_bits);
                                if negotiated < n {
                                    offer_client_mwb = Some(negotiated);
                                } else {
                                    offer_client_mwb = None;
                                }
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
            client_mwb_response = offer_client_mwb;
            break;
        }
    }
    if !accepted {
        return None;
    }
    // Stateless per-message compression always signals no-context-takeover so every message
    // compresses/decompresses independently with zero per-connection sliding-window memory.
    let mut out =
        String::from("permessage-deflate; server_no_context_takeover; client_no_context_takeover");
    if let Some(bits) = client_mwb_response {
        out.push_str("; client_max_window_bits=");
        out.push_str(&bits.to_string());
    }
    Some(out)
}

/// Run `compress` over all of `payload` with sync flushes until the output ends with the empty
/// stored block (`00 00 FF FF`), without finalizing the stream (RFC 7692 7.2.1). Returns `false`
/// when the rounds ran out or the encoder failed.
fn sync_compress_all(compress: &mut Compress, payload: &[u8], out: &mut Vec<u8>) -> bool {
    let mut in_pos = 0usize;
    // Reserve once using deflate's worst-case stored-block expansion bound plus the flush tail.
    let est_bound = payload
        .len()
        .saturating_add(payload.len() / 16)
        .saturating_add(64);
    out.reserve(est_bound);
    for _ in 0..MAX_COMPRESS_ROUNDS {
        if out.capacity() - out.len() < 1024 {
            out.reserve(1024);
        }
        let before_in = compress.total_in() as usize;
        let before_out = compress.total_out() as usize;
        let Ok(status) = compress.compress_vec(&payload[in_pos..], out, FlushCompress::Sync) else {
            return false;
        };
        in_pos += (compress.total_in() as usize) - before_in;
        let delta_out = (compress.total_out() as usize) - before_out;
        // `BufError` is the backend's answer to a repeated flush with nothing left to emit.
        if in_pos >= payload.len()
            && delta_out == 0
            && matches!(status, Status::Ok | Status::StreamEnd | Status::BufError)
            && out.ends_with(&TAIL)
        {
            return true;
        }
    }
    false
}

/// Compress a WebSocket message payload with raw DEFLATE and strip the RFC 7692 trailing sync bytes.
pub fn compress_message(payload: &[u8], level: u32) -> Option<Vec<u8>> {
    let mut compress = Compress::new(Compression::new(level.min(9)), false);
    let mut out = Vec::with_capacity(payload.len() / 2 + 16);
    if !sync_compress_all(&mut compress, payload, &mut out) {
        return None;
    }
    out.truncate(out.len() - TAIL.len());
    Some(out)
}

/// Compress a WebSocket message using a thread-local reusable stateless raw DEFLATE compressor
/// (zero compressor allocation per message). Calls `f` with the compressed slice if smaller than `payload`.
pub fn with_compressed_message<R>(
    payload: &[u8],
    cfg: &WsDeflateConfig,
    f: impl FnOnce(&[u8]) -> R,
) -> Option<R> {
    if !cfg.shared_compressor {
        let comp = compress_message(payload, cfg.level)?;
        return (comp.len() < payload.len()).then(|| f(&comp));
    }
    let level = cfg.level.min(9);
    SHARED_DEFLATE.with(|cell| {
        let mut slot = cell.borrow_mut();
        let state = slot.get_or_insert_with(|| SharedDeflate {
            level,
            compress: Compress::new(Compression::new(level), false),
            scratch: Vec::with_capacity(4096),
        });
        if state.level != level {
            state.level = level;
            state.compress = Compress::new(Compression::new(level), false);
        } else {
            state.compress.reset();
        }
        state.scratch.clear();

        if !sync_compress_all(&mut state.compress, payload, &mut state.scratch) {
            state.scratch.clear();
            return None;
        }
        let new_len = state.scratch.len() - TAIL.len();
        state.scratch.truncate(new_len);
        let result = (state.scratch.len() < payload.len()).then(|| f(&state.scratch));
        state.scratch.clear();
        if state.scratch.capacity() > MAX_SCRATCH_CAP {
            state.scratch.shrink_to(MAX_SCRATCH_CAP);
        }
        result
    })
}

/// Decompress a raw DEFLATE WebSocket payload with a hard byte ceiling (`max_size`).
/// Returns `Err(1009)` if decompressed output exceeds `max_size`, or `Err(1007)` on corrupt deflate.
pub fn decompress_message(payload: &[u8], max_size: usize) -> Result<Vec<u8>, u16> {
    let mut with_tail = Vec::with_capacity(payload.len() + TAIL.len());
    with_tail.extend_from_slice(payload);
    with_tail.extend_from_slice(&TAIL);

    let mut dec = Decompress::new(false);
    let mut out = Vec::with_capacity(payload.len().saturating_mul(2).min(max_size));
    let mut buf = [0u8; 8192];
    let mut in_pos = 0usize;
    loop {
        let before_in = dec.total_in() as usize;
        let before_out = dec.total_out() as usize;
        let status = dec
            .decompress(&with_tail[in_pos..], &mut buf, FlushDecompress::Sync)
            .map_err(|_| 1007u16)?;
        let delta_in = (dec.total_in() as usize) - before_in;
        let delta_out = (dec.total_out() as usize) - before_out;
        in_pos += delta_in;
        if delta_out > 0 {
            if out.len().saturating_add(delta_out) > max_size {
                return Err(1009);
            }
            out.extend_from_slice(&buf[..delta_out]);
        }
        match status {
            Status::StreamEnd => {
                // RFC 7692 7.2.1: a message may hold several blocks, and a block with BFINAL=1 can be
                // followed by more. Messages share no context here, so a fresh inflater reads on.
                if in_pos >= payload.len() {
                    break;
                }
                dec.reset(false);
            }
            Status::Ok | Status::BufError => {
                if in_pos >= with_tail.len() && delta_out == 0 {
                    break;
                }
                if delta_in == 0 && delta_out == 0 {
                    return Err(1007);
                }
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    fn base64ish(seed: &mut u32, n: usize) -> Vec<u8> {
        (0..n)
            .map(|_| {
                *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                B64[((*seed >> 24) % 64) as usize]
            })
            .collect()
    }

    /// Output larger than the 4 KiB initial scratch, with a match reaching back across it.
    fn long_distance_sample() -> Vec<u8> {
        let mut seed = 12345;
        let block = base64ish(&mut seed, 4000);
        let mut v = block.clone();
        v.extend(std::iter::repeat_n(b'x', 50));
        v.extend(base64ish(&mut seed, 2667));
        v.extend(block);
        v
    }

    fn shared_roundtrip(data: &[u8]) -> Option<Vec<u8>> {
        let mut comp = Vec::new();
        with_compressed_message(data, &WsDeflateConfig::default(), |c| {
            comp.extend_from_slice(c)
        })?;
        Some(decompress_message(&comp, 1 << 24).expect("decodes"))
    }

    #[test]
    fn messages_with_several_final_blocks_decode_completely() {
        // "Hello" then "World", each in its own byte-aligned block with BFINAL=1.
        let wire: Vec<u8> = vec![
            0xf3, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00, 0x0b, 0xcf, 0x2f, 0xca, 0x49, 0x01, 0x00,
        ];
        assert_eq!(decompress_message(&wire, 1024).unwrap(), b"HelloWorld");
        assert_eq!(decompress_message(&wire, 9), Err(1009));
    }

    #[test]
    fn shared_compressor_keeps_messages_whose_output_outgrows_the_scratch() {
        let data = long_distance_sample();
        assert_eq!(shared_roundtrip(&data).as_deref(), Some(data.as_slice()));
    }

    #[test]
    fn shared_compressor_roundtrips_every_size_across_the_scratch_boundary() {
        let mut seed = 7;
        for n in [
            1usize, 15, 16, 17, 1023, 1024, 3000, 4095, 4096, 4097, 8192, 20_000, 70_000,
        ] {
            let data = base64ish(&mut seed, n);
            if let Some(out) = shared_roundtrip(&data) {
                assert_eq!(out, data, "size {n}");
            }
        }
    }

    #[test]
    fn unshared_compressor_keeps_long_distance_messages() {
        let data = long_distance_sample();
        let comp = compress_message(&data, 6).expect("compressed");
        assert_eq!(decompress_message(&comp, 1 << 24).expect("decodes"), data);
    }

    #[test]
    fn unshared_compression_keeps_the_sync_flush_boundary() {
        let payload = vec![b'a'; 1024];
        let unshared = compress_message(&payload, 6).expect("compresses");
        let shared = with_compressed_message(
            &payload,
            &WsDeflateConfig {
                shared_compressor: true,
                ..WsDeflateConfig::default()
            },
            <[u8]>::to_vec,
        )
        .expect("compresses");
        assert_eq!(
            unshared, shared,
            "both paths emit the same sync-flushed bytes"
        );
        assert!(
            !unshared.ends_with(&[0x03, 0x00]),
            "no final block may follow the flushed data"
        );
        let mut dec = Decompress::new(false);
        let mut wire = unshared.clone();
        wire.extend_from_slice(&TAIL);
        let mut out = vec![0u8; 2048];
        let status = dec
            .decompress(&wire, &mut out, FlushDecompress::Sync)
            .expect("valid stream");
        assert_eq!(
            status,
            Status::Ok,
            "the stream stays open after the message"
        );
        assert_eq!(&out[..dec.total_out() as usize], &payload[..]);
    }
}
