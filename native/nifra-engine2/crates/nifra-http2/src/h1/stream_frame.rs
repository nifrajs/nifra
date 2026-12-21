//! HTTP/1.1 streaming response head, chunked body framing, and `1xx` informational frames.

use crate::date::IMF_LEN;
use crate::h1::reason_phrase;

fn write_header_value_latin1(out: &mut Vec<u8>, val: &str) {
    if val.is_ascii() {
        out.extend_from_slice(val.as_bytes());
    } else {
        out.reserve(val.chars().count());
        for c in val.chars() {
            out.push(c as u8);
        }
    }
}

/// Write a streaming HTTP/1.1 response head. Uses `content-length` when known, `chunked` for
/// HTTP/1.1 unknown length, or close-delimited raw bytes for HTTP/1.0 unknown length.
pub fn write_stream_head(
    out: &mut Vec<u8>,
    status: u16,
    headers: &[(&str, &str)],
    content_length: Option<u64>,
    date_text: &[u8; IMF_LEN],
    close_after: bool,
) {
    write_stream_head_versioned(
        out,
        status,
        headers,
        content_length,
        date_text,
        close_after,
        false,
    );
}

/// Version-aware variant of `write_stream_head` (`http10` uses close-delimited raw bytes when
/// `content_length` is unknown).
pub fn write_stream_head_versioned(
    out: &mut Vec<u8>,
    status: u16,
    headers: &[(&str, &str)],
    content_length: Option<u64>,
    date_text: &[u8; IMF_LEN],
    close_after: bool,
    http10: bool,
) {
    let mut status_buf = itoa::Buffer::new();
    let status_s = status_buf.format(status);
    let reason = reason_phrase(status);
    out.extend_from_slice(b"HTTP/1.1 ");
    out.extend_from_slice(status_s.as_bytes());
    out.push(b' ');
    out.extend_from_slice(reason.as_bytes());
    out.extend_from_slice(b"\r\ndate: ");
    out.extend_from_slice(date_text);
    out.extend_from_slice(b"\r\n");

    for &(name, val) in headers {
        if name.eq_ignore_ascii_case("date")
            || name.eq_ignore_ascii_case("content-length")
            || name.eq_ignore_ascii_case("transfer-encoding")
        {
            continue;
        }
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(b": ");
        write_header_value_latin1(out, val);
        out.extend_from_slice(b"\r\n");
    }

    let bodyless = matches!(status, 100..=199 | 204 | 304);
    if status == 205 {
        // 205 ends at the header boundary only when it declares an empty body (RFC 9110 15.3.6).
        out.extend_from_slice(b"content-length: 0\r\n");
    } else if !bodyless {
        if let Some(len) = content_length {
            let mut len_buf = itoa::Buffer::new();
            out.extend_from_slice(b"content-length: ");
            out.extend_from_slice(len_buf.format(len).as_bytes());
            out.extend_from_slice(b"\r\n");
        } else if !http10 {
            out.extend_from_slice(b"transfer-encoding: chunked\r\n");
        }
    }

    if close_after || (http10 && content_length.is_none() && !bodyless) {
        out.extend_from_slice(b"connection: close\r\n");
    }
    out.extend_from_slice(b"\r\n");
}

/// Append one HTTP/1.1 chunked-transfer frame (`<hex>\r\n<bytes>\r\n`).
#[inline]
pub fn write_chunk(out: &mut Vec<u8>, chunk: &[u8]) {
    if chunk.is_empty() {
        return;
    }
    let mut hex_buf = [0u8; 16];
    let hex = format_hex_usize(chunk.len(), &mut hex_buf);
    out.reserve(hex.len() + 2 + chunk.len() + 2);
    out.extend_from_slice(hex);
    out.extend_from_slice(b"\r\n");
    out.extend_from_slice(chunk);
    out.extend_from_slice(b"\r\n");
}

/// Append the terminating zero-length chunk (`0\r\n\r\n`).
#[inline]
pub fn write_final_chunk(out: &mut Vec<u8>) {
    out.extend_from_slice(b"0\r\n\r\n");
}

/// Write a `1xx` informational response (e.g. `100 Continue`, `103 Early Hints`).
pub fn write_informational_frame(out: &mut Vec<u8>, status: u16, headers: &[(&str, &str)]) -> bool {
    if !(100..=199).contains(&status) || status == 101 {
        return false;
    }
    let mut status_buf = itoa::Buffer::new();
    out.extend_from_slice(b"HTTP/1.1 ");
    out.extend_from_slice(status_buf.format(status).as_bytes());
    out.push(b' ');
    out.extend_from_slice(reason_phrase(status).as_bytes());
    out.extend_from_slice(b"\r\n");
    for &(name, val) in headers {
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(b": ");
        write_header_value_latin1(out, val);
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"\r\n");
    true
}

fn format_hex_usize(mut n: usize, buf: &mut [u8; 16]) -> &[u8] {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut i = buf.len();
    loop {
        i -= 1;
        buf[i] = HEX[n & 0xf];
        n >>= 4;
        if n == 0 {
            break;
        }
    }
    &buf[i..]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_chunked_stream_and_early_hints() {
        let mut out = Vec::new();
        let date = *b"Thu, 01 Jan 1970 00:00:00 GMT";
        assert!(write_informational_frame(
            &mut out,
            103,
            &[("link", "</app.css>; rel=preload; as=style")]
        ));
        write_stream_head(
            &mut out,
            200,
            &[("content-type", "text/plain")],
            None,
            &date,
            false,
        );
        write_chunk(&mut out, b"hello ");
        write_chunk(&mut out, b"world");
        write_final_chunk(&mut out);
        let text = String::from_utf8(out).unwrap();
        assert!(text.starts_with(
            "HTTP/1.1 103 Early Hints\r\nlink: </app.css>; rel=preload; as=style\r\n\r\n"
        ));
        assert!(text
            .contains("transfer-encoding: chunked\r\n\r\n6\r\nhello \r\n5\r\nworld\r\n0\r\n\r\n"));
    }

    #[test]
    fn http10_unknown_length_uses_close_delimited_head() {
        let mut out = Vec::new();
        let date = *b"Thu, 01 Jan 1970 00:00:00 GMT";
        write_stream_head_versioned(
            &mut out,
            200,
            &[("content-type", "text/plain")],
            None,
            &date,
            false,
            true,
        );
        let text = String::from_utf8(out).unwrap();
        assert!(!text.contains("transfer-encoding: chunked"));
        assert!(text.contains("connection: close\r\n"));
    }

    #[test]
    fn empty_205_declares_zero_length_while_204_and_304_stay_headerless() {
        let date = *b"Thu, 01 Jan 1970 00:00:00 GMT";
        for (status, wants_length) in [(205u16, true), (204, false), (304, false)] {
            let mut out = Vec::new();
            write_stream_head(&mut out, status, &[], Some(0), &date, false);
            let text = String::from_utf8(out).unwrap();
            assert_eq!(
                text.contains("content-length: 0\r\n"),
                wants_length,
                "{status}"
            );
            assert!(!text.contains("transfer-encoding"), "{status}");
        }
    }
}
