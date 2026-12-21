//! RFC 7692 `permessage-deflate` negotiation and bounded raw DEFLATE/INFLATE codec.

use std::cell::RefCell;

use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};

const TAIL: [u8; 4] = [0x00, 0x00, 0xFF, 0xFF];
const STRICT_TAIL: [u8; 9] = [0x00, 0x00, 0xFF, 0xFF, 0x01, 0x00, 0x00, 0xFF, 0xFF];
const MAX_SCRATCH_CAP: usize = 64 * 1024;
/// Largest DEFLATE window, and so the most history a later block can refer to.
const HISTORY_WINDOW: usize = 32 * 1024;
/// Blocks with BFINAL=1 a single message may restart the decoder with. Each restart restores up to
/// `HISTORY_WINDOW` bytes, so the count, not the byte ceiling, bounds that work.
const MAX_STREAM_RESTARTS: usize = 64;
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

/// Negotiated per-connection RFC 7692 parameters.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NegotiatedDeflate {
    pub server_no_context_takeover: bool,
    pub client_no_context_takeover: bool,
    pub server_max_window_bits: u8,
    pub client_max_window_bits: u8,
}

impl NegotiatedDeflate {
    pub fn from_config(cfg: &WsDeflateConfig) -> Self {
        Self {
            server_no_context_takeover: cfg.server_no_context_takeover,
            client_no_context_takeover: cfg.client_no_context_takeover,
            server_max_window_bits: cfg.server_max_window_bits.clamp(9, 15),
            client_max_window_bits: cfg.client_max_window_bits.clamp(8, 15),
        }
    }
}

/// Per-connection RFC 7692 deflate/inflate state (stateless or stateful context takeover).
pub struct DeflateContext {
    cfg: WsDeflateConfig,
    negotiated: NegotiatedDeflate,
    encoder: Option<Compress>,
    decoder: Option<Decompress>,
    /// Tail of the messages decoded so far, kept only for context takeover.
    history: Vec<u8>,
    scratch: Vec<u8>,
}

impl DeflateContext {
    pub fn new(cfg: WsDeflateConfig, negotiated: NegotiatedDeflate) -> Self {
        let level = cfg.level.min(9);
        let encoder = (!negotiated.server_no_context_takeover).then(|| {
            Compress::new_with_window_bits(
                Compression::new(level),
                false,
                negotiated.server_max_window_bits.clamp(9, 15),
            )
        });
        let decoder = (!negotiated.client_no_context_takeover).then(|| {
            Decompress::new_with_window_bits(false, negotiated.client_max_window_bits.clamp(9, 15))
        });
        Self {
            cfg,
            negotiated,
            encoder,
            decoder,
            history: Vec::new(),
            scratch: Vec::new(),
        }
    }

    /// Drop the encoder's history (no-op without context takeover).
    pub fn reset_encoder(&mut self) {
        if let Some(ref mut enc) = self.encoder {
            enc.reset();
        }
    }

    pub fn max_decompressed_size(&self) -> usize {
        self.cfg.max_decompressed_size
    }

    /// When `server_no_context_takeover` is negotiated, returns `(server_max_window_bits, level, threshold)`
    /// so pub/sub broadcasts can compress once per window/level instead of once per subscriber.
    pub fn stateless_cache_key(&self) -> Option<(u8, u32, usize)> {
        self.encoder.is_none().then_some((
            self.negotiated.server_max_window_bits.clamp(9, 15),
            self.cfg.level.min(9),
            self.cfg.threshold,
        ))
    }

    /// Compress `payload` if it meets `threshold`, invoking `f` with the raw RFC 7692 bytes.
    /// Returns `true` if `f` was invoked (compressed frame emitted), `false` to send uncompressed.
    pub fn compress_into(&mut self, payload: &[u8], f: impl FnOnce(&[u8])) -> bool {
        if payload.len() < self.cfg.threshold {
            return false;
        }
        if let Some(ref mut enc) = self.encoder {
            // Stateful context takeover: once `payload` enters the persistent sliding window,
            // the compressed bytes MUST be emitted so encoder and peer decoder stay synchronized.
            self.scratch.clear();
            if !sync_compress_all(enc, payload, &mut self.scratch) {
                self.scratch.clear();
                return false;
            }
            let new_len = self.scratch.len() - TAIL.len();
            self.scratch.truncate(new_len);
            f(&self.scratch);
            self.scratch.clear();
            if self.scratch.capacity() > MAX_SCRATCH_CAP {
                self.scratch.shrink_to(MAX_SCRATCH_CAP);
            }
            return true;
        }
        with_compressed_message_window(
            payload,
            &self.cfg,
            self.negotiated.server_max_window_bits,
            f,
        )
        .is_some()
    }

    /// Decompress an inbound RFC 7692 payload with a hard byte ceiling.
    pub fn decompress(&mut self, payload: &[u8], max_size: usize) -> Result<Vec<u8>, u16> {
        let cap = self.cfg.max_decompressed_size.min(max_size);
        if let Some(ref mut dec) = self.decoder {
            let out = decompress_with(dec, payload, cap, false, &self.history)?;
            if out.len() >= HISTORY_WINDOW {
                // Only the last window can serve as a dictionary: never copy a whole large message.
                self.history.clear();
                self.history
                    .extend_from_slice(&out[out.len() - HISTORY_WINDOW..]);
            } else {
                self.history.extend_from_slice(&out);
                if self.history.len() > 2 * HISTORY_WINDOW {
                    let drop_to = self.history.len() - HISTORY_WINDOW;
                    self.history.drain(..drop_to);
                }
            }
            Ok(out)
        } else {
            decompress_message_with_window(payload, cap, self.negotiated.client_max_window_bits)
        }
    }
}

struct SharedDeflate {
    level: u32,
    window_bits: u8,
    compress: Compress,
    scratch: Vec<u8>,
}

thread_local! {
    static SHARED_DEFLATE: RefCell<Option<SharedDeflate>> = const { RefCell::new(None) };
}

/// Negotiate `permessage-deflate` from a client's `Sec-WebSocket-Extensions` header.
/// Returns the response `Sec-WebSocket-Extensions` header value and negotiated parameters.
pub fn negotiate_deflate_params(
    header_val: &str,
    cfg: &WsDeflateConfig,
) -> Option<(String, NegotiatedDeflate)> {
    if !cfg.enabled {
        return None;
    }
    if !(8..=15).contains(&cfg.server_max_window_bits)
        || !(8..=15).contains(&cfg.client_max_window_bits)
    {
        return None;
    }
    // zlib raw deflate requires window_bits >= 9.
    let cfg_server_bits = cfg.server_max_window_bits.clamp(9, 15);
    let cfg_client_bits = cfg.client_max_window_bits.clamp(8, 15);

    let mut accepted: Option<(NegotiatedDeflate, bool, Option<u8>)> = None;
    for offer in header_val.split(',') {
        let mut parts = offer.split(';');
        let Some(name) = parts.next() else {
            continue;
        };
        if !name.trim().eq_ignore_ascii_case("permessage-deflate") {
            continue;
        }
        let mut ok = true;
        let mut seen_snc = false;
        let mut seen_cnc = false;
        let mut seen_smwb = false;
        let mut seen_cmwb = false;
        let mut offer_snc = false;
        let mut offer_cnc = false;
        let mut offer_smwb: Option<u8> = None;
        let mut offer_client_bits = 15u8;
        let mut offer_client_mwb_resp: Option<u8> = None;

        for param in parts {
            let param = param.trim();
            if param.is_empty() {
                continue;
            }
            let (k, v) = match param.split_once('=') {
                Some((k, v)) => (k.trim(), Some(v.trim().trim_matches('"'))),
                None => (param, None),
            };
            if k.eq_ignore_ascii_case("server_no_context_takeover") {
                if seen_snc || v.is_some() {
                    ok = false;
                    break;
                }
                seen_snc = true;
                offer_snc = true;
            } else if k.eq_ignore_ascii_case("client_no_context_takeover") {
                if seen_cnc || v.is_some() {
                    ok = false;
                    break;
                }
                seen_cnc = true;
                offer_cnc = true;
            } else if k.eq_ignore_ascii_case("server_max_window_bits") {
                if seen_smwb {
                    ok = false;
                    break;
                }
                seen_smwb = true;
                match v.and_then(|s| s.parse::<u8>().ok()) {
                    // Reject 8 (zlib raw deflate minimum is 9) and out-of-range values.
                    Some(n) if (9..=15).contains(&n) => {
                        offer_smwb = Some(n);
                    }
                    _ => {
                        ok = false;
                        break;
                    }
                }
            } else if k.eq_ignore_ascii_case("client_max_window_bits") {
                if seen_cmwb {
                    ok = false;
                    break;
                }
                seen_cmwb = true;
                match v {
                    None => {
                        offer_client_bits = cfg_client_bits;
                        offer_client_mwb_resp = Some(cfg_client_bits);
                    }
                    Some(bits) => {
                        if let Ok(n) = bits.parse::<u8>() {
                            if (8..=15).contains(&n) {
                                let negotiated = n.min(cfg_client_bits);
                                offer_client_bits = negotiated;
                                // Without the parameter in the response the client may use a
                                // full window, so the decoder's size must be stated.
                                offer_client_mwb_resp = Some(negotiated);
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
            let negotiated = NegotiatedDeflate {
                server_no_context_takeover: cfg.server_no_context_takeover || offer_snc,
                client_no_context_takeover: cfg.client_no_context_takeover || offer_cnc,
                server_max_window_bits: offer_smwb
                    .map_or(cfg_server_bits, |n| n.min(cfg_server_bits)),
                client_max_window_bits: offer_client_bits,
            };
            accepted = Some((negotiated, offer_smwb.is_some(), offer_client_mwb_resp));
            break;
        }
    }
    let (negotiated, client_offered_smwb, client_mwb_response) = accepted?;

    let mut out = String::from("permessage-deflate");
    if negotiated.server_no_context_takeover {
        out.push_str("; server_no_context_takeover");
    }
    if negotiated.client_no_context_takeover {
        out.push_str("; client_no_context_takeover");
    }
    if client_offered_smwb || negotiated.server_max_window_bits < 15 {
        out.push_str("; server_max_window_bits=");
        out.push_str(&negotiated.server_max_window_bits.to_string());
    }
    if let Some(bits) = client_mwb_response {
        out.push_str("; client_max_window_bits=");
        out.push_str(&bits.to_string());
    }
    Some((out, negotiated))
}

/// Negotiate `permessage-deflate` from a client's `Sec-WebSocket-Extensions` header.
/// Returns the response `Sec-WebSocket-Extensions` value if accepted.
pub fn negotiate_deflate(header_val: &str, cfg: &WsDeflateConfig) -> Option<String> {
    negotiate_deflate_params(header_val, cfg).map(|(header, _)| header)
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
    compress_message_with_window(payload, level, 15)
}

/// Compress a WebSocket message payload with a specific raw DEFLATE window size (`9..=15`).
pub fn compress_message_with_window(
    payload: &[u8],
    level: u32,
    window_bits: u8,
) -> Option<Vec<u8>> {
    let mut compress = Compress::new_with_window_bits(
        Compression::new(level.min(9)),
        false,
        window_bits.clamp(9, 15),
    );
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
    with_compressed_message_window(payload, cfg, cfg.server_max_window_bits, f)
}

fn with_compressed_message_window<R>(
    payload: &[u8],
    cfg: &WsDeflateConfig,
    window_bits: u8,
    f: impl FnOnce(&[u8]) -> R,
) -> Option<R> {
    let bits = window_bits.clamp(9, 15);
    if !cfg.shared_compressor {
        let comp = compress_message_with_window(payload, cfg.level, bits)?;
        return (comp.len() < payload.len()).then(|| f(&comp));
    }
    let level = cfg.level.min(9);
    SHARED_DEFLATE.with(|cell| {
        let mut slot = cell.borrow_mut();
        let state = slot.get_or_insert_with(|| SharedDeflate {
            level,
            window_bits: bits,
            compress: Compress::new_with_window_bits(Compression::new(level), false, bits),
            scratch: Vec::with_capacity(4096),
        });
        if state.level != level || state.window_bits != bits {
            state.level = level;
            state.window_bits = bits;
            state.compress = Compress::new_with_window_bits(Compression::new(level), false, bits);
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

/// `strict_end` is for contexts that share nothing between messages: the sync tail is followed by an
/// empty final block, so a payload that stops inside a block cannot decode as a complete message.
fn decompress_with(
    dec: &mut Decompress,
    payload: &[u8],
    max_size: usize,
    strict_end: bool,
    history: &[u8],
) -> Result<Vec<u8>, u16> {
    let tail: &[u8] = if strict_end { &STRICT_TAIL } else { &TAIL };
    let mut out = Vec::with_capacity(payload.len().saturating_mul(2).min(max_size));
    let mut buf = [0u8; 8192];
    let mut in_pos = 0usize;
    let mut tail_pos = 0usize;
    let mut restarts = 0usize;
    loop {
        let feeding_payload = in_pos < payload.len();
        let slice = if feeding_payload {
            &payload[in_pos..]
        } else {
            &tail[tail_pos..]
        };
        let before_in = dec.total_in() as usize;
        let before_out = dec.total_out() as usize;
        let status = dec
            .decompress(slice, &mut buf, FlushDecompress::Sync)
            .map_err(|_| 1007u16)?;
        let delta_in = (dec.total_in() as usize) - before_in;
        let delta_out = (dec.total_out() as usize) - before_out;
        if feeding_payload {
            in_pos += delta_in;
        } else {
            tail_pos += delta_in;
        }
        if delta_out > 0 {
            if out.len().saturating_add(delta_out) > max_size {
                return Err(1009);
            }
            out.extend_from_slice(&buf[..delta_out]);
        }
        match status {
            Status::StreamEnd => {
                // RFC 7692 7.2.1: a message may hold several blocks, and a block with BFINAL=1 can
                // be followed by more.
                if in_pos >= payload.len() {
                    break;
                }
                restarts += 1;
                if restarts > MAX_STREAM_RESTARTS {
                    return Err(1008);
                }
                dec.reset(false);
                // A reset forgets the window; give the next block what it may refer to.
                let from_out = out.len().min(HISTORY_WINDOW);
                let from_history = (HISTORY_WINDOW - from_out).min(history.len());
                let mut window = Vec::with_capacity(from_history + from_out);
                window.extend_from_slice(&history[history.len() - from_history..]);
                window.extend_from_slice(&out[out.len() - from_out..]);
                if !window.is_empty() {
                    dec.set_dictionary(&window).map_err(|_| 1007u16)?;
                }
            }
            Status::Ok | Status::BufError => {
                if in_pos >= payload.len() && tail_pos >= tail.len() && delta_out == 0 {
                    if strict_end {
                        return Err(1007);
                    }
                    break;
                }
                if delta_in == 0 && delta_out == 0 {
                    if feeding_payload {
                        // Finished payload bytes without draining; transition to TAIL if all consumed,
                        // otherwise stream stalled on corrupt input.
                        if in_pos < payload.len() {
                            return Err(1007);
                        }
                    } else {
                        return Err(1007);
                    }
                }
            }
        }
    }
    Ok(out)
}

/// Decompress a raw DEFLATE WebSocket payload with a hard byte ceiling (`max_size`).
/// Returns `Err(1009)` if decompressed output exceeds `max_size`, or `Err(1007)` on corrupt deflate.
pub fn decompress_message(payload: &[u8], max_size: usize) -> Result<Vec<u8>, u16> {
    decompress_message_with_window(payload, max_size, 15)
}

/// Decompress a raw DEFLATE WebSocket payload with a specific window size (`9..=15`) and byte ceiling.
pub fn decompress_message_with_window(
    payload: &[u8],
    max_size: usize,
    window_bits: u8,
) -> Result<Vec<u8>, u16> {
    let mut dec = Decompress::new_with_window_bits(false, window_bits.clamp(9, 15));
    decompress_with(&mut dec, payload, max_size, true, &[])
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
    fn a_payload_that_stops_inside_a_block_is_not_a_complete_message() {
        assert_eq!(decompress_message(&[0xf2], 1024), Err(1007));
        let whole: Vec<u8> = vec![0xf2, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00];
        assert!(decompress_message(&whole[..whole.len() - 2], 1024).is_err());
    }

    #[test]
    fn a_final_block_inside_a_takeover_message_keeps_the_window_for_the_next_message() {
        let cfg = WsDeflateConfig {
            enabled: true,
            client_no_context_takeover: false,
            ..WsDeflateConfig::default()
        };
        let mut ctx = DeflateContext::new(cfg, NegotiatedDeflate::from_config(&cfg));
        let first = hex(&[0xf3, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00, 0x00]);
        assert_eq!(ctx.decompress(&first, 1024).unwrap(), b"Hello");
        // A match of length 5 at distance 5 reaches back into the previous message.
        let second = hex(&[0xf2, 0x00, 0x11, 0x00, 0x00]);
        assert_eq!(ctx.decompress(&second, 1024).unwrap(), b"Hello");
    }

    #[test]
    fn a_large_message_does_not_leave_a_message_sized_history() {
        let cfg = WsDeflateConfig {
            enabled: true,
            client_no_context_takeover: false,
            max_decompressed_size: 8 << 20,
            ..WsDeflateConfig::default()
        };
        let mut ctx = DeflateContext::new(cfg, NegotiatedDeflate::from_config(&cfg));
        let mut wire = Vec::new();
        for _ in 0..20 {
            wire.push(0x00);
            wire.extend_from_slice(&60_000u16.to_le_bytes());
            wire.extend_from_slice(&(!60_000u16).to_le_bytes());
            wire.extend_from_slice(&[7u8; 60_000]);
        }
        assert_eq!(ctx.decompress(&wire, 8 << 20).unwrap().len(), 1_200_000);
        assert_eq!(ctx.history.len(), HISTORY_WINDOW);
        assert!(ctx.history.capacity() < 2 * HISTORY_WINDOW);
    }

    fn hex(bytes: &[u8]) -> Vec<u8> {
        bytes.to_vec()
    }

    #[test]
    fn a_message_of_many_empty_final_blocks_is_refused() {
        let blocks = |n: usize| [0x03u8, 0x00].repeat(n);
        assert_eq!(decompress_message(&blocks(8), 1 << 20).unwrap(), b"");
        assert_eq!(decompress_message(&blocks(5_000), 1 << 20), Err(1008));
    }

    #[test]
    fn an_offered_client_window_width_is_stated_in_the_response() {
        let cfg = WsDeflateConfig {
            enabled: true,
            ..WsDeflateConfig::default()
        };
        let (header, negotiated) =
            negotiate_deflate_params("permessage-deflate; client_max_window_bits=12", &cfg)
                .expect("accepted");
        assert_eq!(negotiated.client_max_window_bits, 12);
        assert!(header.contains("client_max_window_bits=12"), "{header}");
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
