#![no_main]

use libfuzzer_sys::fuzz_target;
use nifra_ws2::{WsConn, WsDeflateConfig};

fuzz_target!(|data: &[u8]| {
    if data.len() < 4 {
        return;
    }

    let use_deflate = (data[0] & 1) == 0;
    let deflate = use_deflate.then(|| WsDeflateConfig {
        enabled: true,
        threshold: (data[2] & 0x3f) as usize,
        max_decompressed_size: 64 + ((data[2] as usize) << 3),
        level: u32::from(1 + (data[3] % 9)),
        ..Default::default()
    });
    let max_message_size = 64 + ((data[3] as usize) << 4);
    let chunk_step = ((data[0] >> 3) & 0x1f) as usize;
    let payload = &data[4..];

    let mut conn = WsConn::new(max_message_size).with_deflate(deflate);
    let mut out = Vec::new();
    let mut events = Vec::new();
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
            events.clear();
            let (consumed, close) = conn.feed(&buf, &mut events, &mut out);
            out.clear();
            if close {
                break 'feed;
            }
            if consumed == 0 {
                break;
            }
            let drain_len = consumed.min(buf.len());
            buf.drain(..drain_len);
        }
    }
});
