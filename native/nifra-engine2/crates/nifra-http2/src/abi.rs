//! Shared-memory batch ABI layout between `nifra-napi2` (Rust) and `@nifrajs/node-engine2` (JS).

/// Inbound metadata slot width in `u32` words.
/// Layout: `[req_id, flags, path_off, path_len, query_off, query_len, body_off, body_len, ct_off, ct_len, host_off, host_len]`
pub const IN_SLOT_U32S: usize = 12;

/// Outbound metadata slot width in `u32` words.
/// Layout: `[req_id, template_id_or_status, data_off, body_len, block_len]`
pub const OUT_SLOT_U32S: usize = 5;

/// Default batch slot capacities.
pub const DEFAULT_IN_SLOTS: usize = 256;
pub const DEFAULT_OUT_SLOTS: usize = 256;
pub const DEFAULT_IN_DATA_BYTES: usize = 512 * 1024;
pub const DEFAULT_OUT_DATA_BYTES: usize = 512 * 1024;

/// Maximum inline request body size copied directly into `inData`.
pub const INLINE_BODY_MAX: usize = 64 * 1024;

/// Sentinel `body_off` when the request body spilled past `INLINE_BODY_MAX`.
pub const LARGE_BODY_SENTINEL: u32 = u32::MAX;

/// Low 3 bits of `flags` encode the HTTP method index (`0..=6`, `7` = custom).
pub const METHOD_MASK: u32 = 0x7;

pub const FLAG_HAS_BODY: u32 = 1 << 3;
pub const FLAG_IS_WS_UPGRADE: u32 = 1 << 4;
pub const FLAG_HOST_VALID: u32 = 1 << 5;
pub const FLAG_OVER_MAX_BODY: u32 = 1 << 6;
pub const FLAG_LARGE_BODY: u32 = 1 << 7;
pub const FLAG_CT_JSON: u32 = 1 << 8;
pub const FLAG_IS_ASCII_BODY: u32 = 1 << 9;
pub const FLAG_STREAM_BODY: u32 = 1 << 10;
pub const FLAG_CHUNKED: u32 = 1 << 11;
pub const FLAG_HAS_CT: u32 = 1 << 12;
pub const FLAG_HAS_HOST: u32 = 1 << 13;
pub const FLAG_IS_H2: u32 = 1 << 14;
