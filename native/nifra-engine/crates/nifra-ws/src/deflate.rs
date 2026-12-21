//! RFC 7692 `permessage-deflate` negotiation, shared compressor pool, and bounded DEFLATE/INFLATE codec.

use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};

use crate::{NegotiatedDeflate, WsDeflateConfig};

const DEFLATE_TAIL: [u8; 4] = [0x00, 0x00, 0xff, 0xff];
/// For stateless (`client_no_context_takeover`) messages, follow the sync tail with an empty
/// final stored block so a payload that stops mid-block cannot decode as complete.
const DEFLATE_STRICT_TAIL: [u8; 9] = [0x00, 0x00, 0xff, 0xff, 0x01, 0x00, 0x00, 0xff, 0xff];

fn parse_window_bits(raw: &str) -> Option<u8> {
    let trimmed = raw.trim();
    let unquoted = trimmed
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(trimmed);
    let val: u8 = unquoted.parse().ok()?;
    (8..=15).contains(&val).then_some(val)
}

/// Negotiate an RFC 7692 `permessage-deflate` offer from `Sec-WebSocket-Extensions`.
pub fn negotiate_permessage_deflate(
    header: Option<&str>,
    cfg: WsDeflateConfig,
) -> Option<NegotiatedDeflate> {
    if !cfg.enabled {
        return None;
    }
    let header = header?;
    // Raw deflate in zlib/flate2 cannot compress with an 8-bit (256-byte) window; floor to 9.
    let cfg_server_bits = cfg.server_max_window_bits.clamp(9, 15);
    let cfg_client_bits = cfg.client_max_window_bits.clamp(8, 15);

    for offer in header.split(',') {
        let mut parts = offer.split(';').map(str::trim).filter(|s| !s.is_empty());
        let Some(name) = parts.next() else {
            continue;
        };
        if !name.eq_ignore_ascii_case("permessage-deflate") {
            continue;
        }

        let mut seen_snc = false;
        let mut seen_cnc = false;
        let mut seen_smwb = false;
        let mut seen_cmwb = false;
        let mut req_smwb: Option<u8> = None;
        let mut req_cmwb: Option<Option<u8>> = None;
        let mut valid = true;

        for param in parts {
            let (k, v) = match param.split_once('=') {
                Some((k, v)) => (k.trim(), Some(v.trim())),
                None => (param, None),
            };
            if k.eq_ignore_ascii_case("server_no_context_takeover") {
                if seen_snc || v.is_some() {
                    valid = false;
                    break;
                }
                seen_snc = true;
            } else if k.eq_ignore_ascii_case("client_no_context_takeover") {
                if seen_cnc || v.is_some() {
                    valid = false;
                    break;
                }
                seen_cnc = true;
            } else if k.eq_ignore_ascii_case("server_max_window_bits") {
                if seen_smwb {
                    valid = false;
                    break;
                }
                let Some(bits) = v.and_then(parse_window_bits) else {
                    valid = false;
                    break;
                };
                seen_smwb = true;
                req_smwb = Some(bits);
            } else if k.eq_ignore_ascii_case("client_max_window_bits") {
                if seen_cmwb {
                    valid = false;
                    break;
                }
                seen_cmwb = true;
                match v {
                    None => req_cmwb = Some(None),
                    Some(raw) => {
                        let Some(bits) = parse_window_bits(raw) else {
                            valid = false;
                            break;
                        };
                        req_cmwb = Some(Some(bits));
                    }
                }
            } else {
                valid = false;
                break;
            }
        }
        if !valid {
            continue;
        }

        // RFC 7692 §7.1.2.2: server cannot limit client window bits below 15 unless the client
        // explicitly included `client_max_window_bits` in its offer.
        let client_bits = match req_cmwb {
            None => {
                if cfg_client_bits < 15 {
                    continue;
                }
                15
            }
            Some(None) => cfg_client_bits,
            Some(Some(bits)) => cfg_client_bits.min(bits),
        };
        let server_bits = match req_smwb {
            // The server cannot honor a 256-byte compression window with raw deflate; decline.
            Some(bits) if bits < 9 => continue,
            Some(bits) => cfg_server_bits.min(bits),
            None => cfg_server_bits,
        };
        let snc = seen_snc || cfg.server_no_context_takeover || cfg.shared_compressor;
        let cnc = seen_cnc || cfg.client_no_context_takeover;

        let mut header_value = String::from("permessage-deflate");
        if snc {
            header_value.push_str("; server_no_context_takeover");
        }
        if cnc {
            header_value.push_str("; client_no_context_takeover");
        }
        if server_bits < 15 || req_smwb.is_some() {
            header_value.push_str(&format!("; server_max_window_bits={server_bits}"));
        }
        if matches!(req_cmwb, Some(Some(_))) || (matches!(req_cmwb, Some(None)) && client_bits < 15)
        {
            header_value.push_str(&format!("; client_max_window_bits={client_bits}"));
        }

        return Some(NegotiatedDeflate {
            header_value,
            server_no_context_takeover: snc,
            client_no_context_takeover: cnc,
            server_max_window_bits: server_bits,
            client_max_window_bits: client_bits,
            threshold: cfg.threshold,
            max_decompressed_size: cfg.max_decompressed_size,
            level: cfg.level.clamp(1, 9),
            shared_compressor: cfg.shared_compressor,
        });
    }
    None
}


pub struct WsDeflateState {
    pub(crate) compress: Option<Compress>,
    pub(crate) decompress: Decompress,
    pub(crate) server_max_window_bits: u8,
    pub(crate) server_no_context_takeover: bool,
    pub(crate) client_no_context_takeover: bool,
    pub(crate) threshold: usize,
    pub(crate) max_decompressed_size: usize,
    pub(crate) shared_compressor: bool,
}

impl std::fmt::Debug for WsDeflateState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WsDeflateState")
            .field("server_max_window_bits", &self.server_max_window_bits)
            .field(
                "server_no_context_takeover",
                &self.server_no_context_takeover,
            )
            .field(
                "client_no_context_takeover",
                &self.client_no_context_takeover,
            )
            .field("threshold", &self.threshold)
            .field("max_decompressed_size", &self.max_decompressed_size)
            .field("shared_compressor", &self.shared_compressor)
            .finish_non_exhaustive()
    }
}

/// Pool of shared stateless raw-deflate compressors keyed by negotiated `server_max_window_bits`
/// (`9..=15`) so connections lowering the window never receive back-references past their limit.
pub struct SharedCompressorPool {
    level: u8,
    slots: [Option<Compress>; 7],
}

impl SharedCompressorPool {
    pub fn new(level: u8) -> Self {
        Self {
            level: level.clamp(1, 9),
            slots: std::array::from_fn(|_| None),
        }
    }

    pub fn get_mut(&mut self, window_bits: u8) -> &mut Compress {
        let bits = window_bits.clamp(9, 15);
        let idx = usize::from(bits - 9);
        self.slots[idx].get_or_insert_with(|| new_shared_compressor(self.level, bits))
    }
}

/// Create a raw-deflate compressor configured for shared stateless PMCE reuse (`window_bits` 9..=15).
pub fn new_shared_compressor(level: u8, window_bits: u8) -> Compress {
    Compress::new_with_window_bits(
        Compression::new(u32::from(level.clamp(1, 9))),
        false,
        window_bits.clamp(9, 15),
    )
}

/// Compress `payload` with RFC 7692 `Z_SYNC_FLUSH`, removing the trailing `0x00 0x00 0xff 0xff`.
pub fn compress_deflate_payload(compress: &mut Compress, payload: &[u8], out: &mut Vec<u8>) {
    let mut off = 0usize;
    let mut tmp = [0u8; 4096];
    let start_len = out.len();
    loop {
        let before_in = compress.total_in();
        let before_out = compress.total_out();
        let status = compress.compress(&payload[off..], &mut tmp, FlushCompress::Sync);
        let in_delta = (compress.total_in() - before_in) as usize;
        let out_delta = (compress.total_out() - before_out) as usize;
        off += in_delta;
        if out_delta > 0 {
            out.extend_from_slice(&tmp[..out_delta]);
        }
        match status {
            Ok(Status::Ok) | Ok(Status::BufError) => {
                if off >= payload.len() && out_delta < tmp.len() {
                    break;
                }
                if in_delta == 0 && out_delta == 0 {
                    break;
                }
            }
            Ok(Status::StreamEnd) | Err(_) => break,
        }
    }
    let written = out.len() - start_len;
    if written >= 4 && out[out.len() - 4..] == DEFLATE_TAIL {
        out.truncate(out.len() - 4);
    }
    if out.len() == start_len {
        // After a completed Sync flush under context takeover, an empty slice yields no new
        // output bytes; emit the RFC 7692 empty stored-block header so RSV1 frames stay aligned.
        out.push(0x00);
    }
}

/// Charged per mid-message `BFINAL=1` restart on top of the history it copies back, so restarts
/// that add no output are bounded too.
const DEFLATE_RESTART_COST: usize = 1024;
const DEFLATE_MIN_RESTART_BUDGET: usize = 1024 * 1024;

pub(crate) fn decompress_deflate_payload(
    decompress: &mut Decompress,
    payload: &[u8],
    max_out: usize,
    strict_end: bool,
) -> Result<Vec<u8>, u16> {
    let mut out = Vec::with_capacity(payload.len().saturating_mul(2).min(max_out).min(64 * 1024));
    let mut tmp = [0u8; 8192];
    let mut stream_ended = false;
    // Without a budget a few wire bytes per block buy a 32 KiB history copy on the event loop.
    let mut restart_budget = max_out.max(DEFLATE_MIN_RESTART_BUDGET);
    let tail: &[u8] = if strict_end {
        &DEFLATE_STRICT_TAIL
    } else {
        &DEFLATE_TAIL
    };

    for &(seg, flush) in &[
        (payload, FlushDecompress::None),
        (tail, FlushDecompress::Sync),
    ] {
        let mut off = 0usize;
        loop {
            let before_in = decompress.total_in();
            let before_out = decompress.total_out();
            let avail = max_out.saturating_sub(out.len());
            // Leave room for at least 1 byte so output exceeding `max_out` is caught before OOM.
            let slice_cap = if avail == 0 { 1 } else { avail.min(tmp.len()) };
            let status = decompress
                .decompress(&seg[off..], &mut tmp[..slice_cap], flush)
                .map_err(|_| if strict_end { 1007u16 } else { 1002u16 })?;
            let in_delta = (decompress.total_in() - before_in) as usize;
            let out_delta = (decompress.total_out() - before_out) as usize;
            off += in_delta;

            if out.len().saturating_add(out_delta) > max_out {
                return Err(1009);
            }
            if out_delta > 0 {
                out.extend_from_slice(&tmp[..out_delta]);
            }
            match status {
                Status::StreamEnd => {
                    if off < seg.len() {
                        // RFC 7692 §7.2.2 permits another DEFLATE block after an internal BFINAL=1
                        // block; preserve up to 32 KiB of decoded history as its raw dictionary.
                        let dict_start = out.len().saturating_sub(32 * 1024);
                        restart_budget = restart_budget
                            .checked_sub(out.len() - dict_start + DEFLATE_RESTART_COST)
                            .ok_or(1009u16)?;
                        decompress.reset(false);
                        if !out.is_empty() {
                            decompress
                                .set_dictionary(&out[dict_start..])
                                .map_err(|_| 1002u16)?;
                        }
                        stream_ended = false;
                        continue;
                    }
                    stream_ended = true;
                    break;
                }
                Status::Ok | Status::BufError => {
                    if off >= seg.len() && out_delta < slice_cap {
                        break;
                    }
                    if in_delta == 0 && out_delta == 0 {
                        break;
                    }
                }
            }
        }
        if stream_ended {
            break;
        }
    }
    if strict_end && !stream_ended {
        decompress.reset(false);
        return Err(1007);
    }
    if stream_ended {
        decompress.reset(false);
    }
    Ok(out)
}
