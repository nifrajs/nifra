#![no_main]

use libfuzzer_sys::fuzz_target;
use nifra_http2::h1::{
    parse_http1_resume, ChunkResume, ParseLimits, ParseStatus, StreamChunkDecoder, StreamChunkStep,
};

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
        stream_body: (data[5] & 1) == 0,
    };
    let chunk_step = ((data[5] >> 1) & 0x1f) as usize;
    let payload = &data[6..];

    let mut resume = ChunkResume::default();
    feed_incremental(payload, chunk_step, |buffer| {
        match parse_http1_resume(buffer, limits, &mut resume) {
            Ok(ParseStatus::Complete(request)) => {
                resume = ChunkResume::default();
                (request.total_bytes, true)
            }
            Ok(ParseStatus::HeadStream { req, .. }) => {
                resume = ChunkResume::default();
                (req.head_len, false)
            }
            Ok(_) => (0, true),
            Err(_) => (0, false),
        }
    });

    let mut decoder = StreamChunkDecoder::default();
    let mut out = Vec::new();
    feed_incremental(payload, chunk_step, |buffer| {
        out.clear();
        let (consumed, step) = decoder.feed(buffer, &mut out);
        (consumed, step == StreamChunkStep::NeedMore)
    });
});
