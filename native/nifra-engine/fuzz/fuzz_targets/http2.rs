#![no_main]

use libfuzzer_sys::fuzz_target;
use nifra_http::h2::{H2Config, H2Conn, CLIENT_PREFACE};

// Empty client SETTINGS frame (type=4, flags=0, stream=0, length=0).
const EMPTY_SETTINGS_FRAME: [u8; 9] = [0, 0, 0, 4, 0, 0, 0, 0, 0];

fuzz_target!(|data: &[u8]| {
    if data.len() < 2 {
        return;
    }

    let prepend_preface = (data[0] & 1) == 0;
    let chunk_step = ((data[0] >> 1) & 0x1f) as usize;
    let payload = &data[2..];

    let mut input = Vec::with_capacity(
        payload.len()
            + if prepend_preface {
                CLIENT_PREFACE.len() + EMPTY_SETTINGS_FRAME.len()
            } else {
                0
            },
    );
    if prepend_preface {
        input.extend_from_slice(CLIENT_PREFACE);
        input.extend_from_slice(&EMPTY_SETTINGS_FRAME);
    }
    input.extend_from_slice(payload);

    let mut conn = H2Conn::new(H2Config::default());
    let mut out = Vec::new();
    let mut buf = Vec::with_capacity(input.len());
    let stride = if chunk_step == 0 {
        input.len().max(1)
    } else {
        chunk_step
    };

    let mut offset = 0usize;
    'feed: while offset < input.len() {
        let end = (offset + stride).min(input.len());
        buf.extend_from_slice(&input[offset..end]);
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

    for stream in [1, 3, 5, 7] {
        conn.write_response(stream, 200, &[("x-a", "1")], Some(b"ok"), &mut out);
        conn.reset_stream(stream, 8, &mut out);
        out.clear();
    }
    conn.expire_requests(std::time::Instant::now(), &mut out);
    conn.send_goaway(0, &mut out);
});
