#![no_main]

use libfuzzer_sys::fuzz_target;
use nifra_ws::{NegotiatedDeflate, WsConn};

fuzz_target!(|data: &[u8]| {
    if data.len() < 4 {
        return;
    }

    let use_deflate = (data[0] & 1) == 0;
    let negotiated = NegotiatedDeflate {
        header_value: String::new(),
        server_no_context_takeover: (data[0] & 2) != 0,
        client_no_context_takeover: (data[0] & 4) != 0,
        server_max_window_bits: 9 + (data[1] % 7),
        client_max_window_bits: 9 + ((data[1] >> 4) % 7),
        threshold: (data[2] & 0x3f) as usize,
        max_decompressed_size: (data[2] as usize) << 3,
        level: 1 + (data[3] % 9),
        shared_compressor: false,
    };
    let max_message_size = 64 + ((data[3] as usize) << 4);
    let chunk_step = ((data[0] >> 3) & 0x1f) as usize;
    let payload = &data[4..];

    let deflate = use_deflate.then_some(&negotiated);
    let mut conn = WsConn::with_deflate(max_message_size, deflate);
    let mut out = Vec::new();
    let mut buf = Vec::with_capacity(payload.len());
    let stride = if chunk_step == 0 {
        payload.len().max(1)
    } else {
        chunk_step
    };

    let mut offset = 0usize;
    'feed: while offset < payload.len() {
        let end = (offset + stride).min(payload.len());
        buf.extend_from_slice(&payload[offset..end]);
        offset = end;

        loop {
            if buf.is_empty() {
                break;
            }
            let result = conn.feed(&buf, &mut out);
            out.clear();
            if result.close_after_write {
                break 'feed;
            }
            if result.consumed == 0 {
                break;
            }
            let drain_len = result.consumed.min(buf.len());
            buf.drain(..drain_len);
        }
    }
});
