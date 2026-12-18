#![no_main]

use libfuzzer_sys::fuzz_target;
use nifra_http::{parse_http1, H1BodyDecoder, ParseLimits, ParseStatus};

fn feed_incremental<F>(input: &[u8], chunk_step: usize, mut step: F)
where
    F: FnMut(&[u8]) -> (usize, bool),
{
    let mut buf = Vec::with_capacity(input.len());
    let mut offset = 0usize;
    let stride = if chunk_step == 0 {
        input.len().max(1)
    } else {
        chunk_step
    };

    while offset < input.len() {
        let end = (offset + stride).min(input.len());
        buf.extend_from_slice(&input[offset..end]);
        offset = end;

        loop {
            if buf.is_empty() {
                break;
            }
            let (consumed, keep_going) = step(&buf);
            if !keep_going {
                return;
            }
            if consumed == 0 {
                break;
            }
            let drain_len = consumed.min(buf.len());
            buf.drain(..drain_len);
        }
    }
}

fuzz_target!(|data: &[u8]| {
    if data.len() < 6 {
        return;
    }

    let limits = ParseLimits {
        max_body_size: (data[0] as usize) << 4,
        oversize_window: (data[1] as usize) << 4,
        max_header_bytes: 64 + ((data[2] as usize) << 4),
        max_headers: (data[3] & 0x1f) as usize,
        max_uri_size: data[4] as usize,
        stream_request_bodies: (data[5] & 1) == 0,
    };
    let chunk_step = ((data[5] >> 1) & 0x1f) as usize;
    let payload = &data[6..];

    feed_incremental(payload, chunk_step, |buffer| match parse_http1(buffer, limits) {
        Ok(ParseStatus::Complete(request)) => (request.total_bytes, true),
        Ok(_) => (0, true),
        Err(_) => (0, false),
    });

    let fixed_len = ((data[0] as u64) << 4) | ((data[1] as u64) & 0x0f);
    for mut decoder in [H1BodyDecoder::chunked(), H1BodyDecoder::fixed(fixed_len)] {
        feed_incremental(payload, chunk_step, |buffer| match decoder.feed(buffer) {
            Ok(step) => (step.consumed, !step.done),
            Err(_) => (0, false),
        });
    }
});
