//! HTTP/1.1 response writers, informational/CONNECT/stream heads, chunk framing, and reason phrases.

use crate::{date, is_valid_header_name, push_latin1};

#[inline(always)]
fn write_status_line(out: &mut Vec<u8>, status: u16, reason: &[u8]) {
    let mut num = itoa::Buffer::new();
    out.extend_from_slice(b"HTTP/1.1 ");
    out.extend_from_slice(num.format(status).as_bytes());
    out.push(b' ');
    out.extend_from_slice(reason);
    out.extend_from_slice(b"\r\n");
}

pub fn write_buffered_response(
    out: &mut Vec<u8>,
    status: u16,
    headers: &[(&str, &str)],
    body: Option<&[u8]>,
) {
    write_status_line(out, status, reason_phrase(status).as_bytes());
    let mut num = itoa::Buffer::new();

    let mut has_cl = false;
    for &(k, v) in headers {
        if k.eq_ignore_ascii_case("transfer-encoding") || k.eq_ignore_ascii_case("date") {
            continue;
        }
        if k.eq_ignore_ascii_case("content-length") {
            // A 205 has no body whatever the caller declared; its length is written below.
            if status == 205 {
                continue;
            }
            has_cl = true;
        }
        out.extend_from_slice(k.as_bytes());
        out.extend_from_slice(b": ");
        push_latin1(out, v);
        out.extend_from_slice(b"\r\n");
    }

    date::append_header(out);
    let bodyless = matches!(status, 204 | 205 | 304);
    if status == 205 {
        // Unlike 204 and 304, a 205 is not delimited by the end of its head: an explicit zero length
        // lets a client on a persistent connection finish instead of waiting for EOF.
        out.extend_from_slice(b"content-length: 0\r\n");
    } else if !bodyless && !has_cl {
        let len = body.map_or(0, |b| b.len());
        out.extend_from_slice(b"content-length: ");
        out.extend_from_slice(num.format(len).as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"\r\n");
    if !bodyless {
        if let Some(b) = body {
            out.extend_from_slice(b);
        }
    }
}

/// [`write_buffered_response`] for header lines the caller already serialized and validated: each
/// ends in CRLF and none is `date`, `content-length` or `transfer-encoding`. Not for bodyless statuses.
pub fn write_block_response(out: &mut Vec<u8>, status: u16, block: &[u8], body: &[u8]) {
    write_status_line(out, status, reason_phrase(status).as_bytes());
    let mut num = itoa::Buffer::new();
    out.extend_from_slice(block);
    date::append_header(out);
    out.extend_from_slice(b"content-length: ");
    out.extend_from_slice(num.format(body.len()).as_bytes());
    out.extend_from_slice(b"\r\n\r\n");
    out.extend_from_slice(body);
}

fn valid_response_field(name: &str, value: &str) -> bool {
    // A UTF-8 lead byte of 0xC4 or more starts a character past U+00FF.
    is_valid_header_name(name)
        && !value
            .bytes()
            .any(|b| matches!(b, b'\r' | b'\n' | 0 | 0xc4..))
}

/// Write an HTTP/1.1 `1xx` informational response (`100..=199`, excluding `101 Switching Protocols`).
/// Returns `false` if `status` is invalid or any header contains CR/LF/NUL or is empty.
pub fn write_informational_response(
    out: &mut Vec<u8>,
    status: u16,
    headers: &[(&str, &str)],
) -> bool {
    if !(100..=199).contains(&status) || status == 101 {
        return false;
    }
    if headers
        .iter()
        .any(|&(name, value)| !valid_response_field(name, value))
    {
        return false;
    }
    write_status_line(out, status, reason_phrase(status).as_bytes());
    for &(k, v) in headers {
        if k.eq_ignore_ascii_case("content-length")
            || k.eq_ignore_ascii_case("transfer-encoding")
            || k.eq_ignore_ascii_case("connection")
        {
            continue;
        }
        out.extend_from_slice(k.as_bytes());
        out.extend_from_slice(b": ");
        push_latin1(out, v);
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"\r\n");
    true
}

/// Write an HTTP/1.1 `2xx` CONNECT tunnel established head (`200 Connection Established\r\n...\r\n`).
pub fn write_connect_response_head(
    out: &mut Vec<u8>,
    status: u16,
    headers: &[(&str, &str)],
) -> bool {
    if !(200..=299).contains(&status)
        || headers
            .iter()
            .any(|&(name, value)| !valid_response_field(name, value))
    {
        return false;
    }
    let reason = if status == 200 {
        b"Connection Established".as_slice()
    } else {
        reason_phrase(status).as_bytes()
    };
    write_status_line(out, status, reason);
    for &(k, v) in headers {
        if k.eq_ignore_ascii_case("content-length") || k.eq_ignore_ascii_case("transfer-encoding") {
            continue;
        }
        out.extend_from_slice(k.as_bytes());
        out.extend_from_slice(b": ");
        push_latin1(out, v);
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"\r\n");
    true
}

/// Write the HTTP/1.1 head for a streamed response (`Transfer-Encoding: chunked` unless
/// `content_length` is declared).
pub fn write_stream_head(
    out: &mut Vec<u8>,
    status: u16,
    headers: &[(&str, &str)],
    content_length: Option<u64>,
) {
    write_stream_fields(out, status, headers);
    if let Some(cl) = content_length {
        let mut num = itoa::Buffer::new();
        out.extend_from_slice(b"content-length: ");
        out.extend_from_slice(num.format(cl).as_bytes());
        out.extend_from_slice(b"\r\n\r\n");
    } else {
        out.extend_from_slice(b"transfer-encoding: chunked\r\n\r\n");
    }
}

/// Write the head of a streamed response that ends when the connection closes, for an HTTP/1.0
/// peer that knows no chunked framing.
pub fn write_close_delimited_head(out: &mut Vec<u8>, status: u16, headers: &[(&str, &str)]) {
    write_stream_fields(out, status, headers);
    out.extend_from_slice(b"connection: close\r\n\r\n");
}

fn write_stream_fields(out: &mut Vec<u8>, status: u16, headers: &[(&str, &str)]) {
    write_status_line(out, status, reason_phrase(status).as_bytes());

    for &(k, v) in headers {
        if k.eq_ignore_ascii_case("transfer-encoding")
            || k.eq_ignore_ascii_case("content-length")
            || k.eq_ignore_ascii_case("date")
        {
            continue;
        }
        out.extend_from_slice(k.as_bytes());
        out.extend_from_slice(b": ");
        push_latin1(out, v);
        out.extend_from_slice(b"\r\n");
    }

    date::append_header(out);
}

/// Append one HTTP/1.1 chunk (`<hex>\r\n<bytes>\r\n`).
#[inline]
pub fn write_chunk(out: &mut Vec<u8>, chunk: &[u8]) {
    if chunk.is_empty() {
        return;
    }
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut buf = [0u8; 18];
    let mut pos = 16;
    buf[16] = b'\r';
    buf[17] = b'\n';
    let mut n = chunk.len();
    while n > 0 {
        pos -= 1;
        buf[pos] = HEX[n & 0xf];
        n >>= 4;
    }
    out.extend_from_slice(&buf[pos..]);
    out.extend_from_slice(chunk);
    out.extend_from_slice(b"\r\n");
}

/// Append the final HTTP/1.1 zero-length chunk terminator (`0\r\n\r\n`).
#[inline]
pub fn write_chunk_terminator(out: &mut Vec<u8>) {
    out.extend_from_slice(b"0\r\n\r\n");
}

pub fn write_head_prefix(out: &mut Vec<u8>, status: u16, headers: &[(&str, &str)]) {
    write_status_line(out, status, reason_phrase(status).as_bytes());
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("date") {
            continue;
        }
        out.extend_from_slice(k.as_bytes());
        out.extend_from_slice(b": ");
        push_latin1(out, v);
        out.extend_from_slice(b"\r\n");
    }
}

#[inline]
pub fn append_content_length_and_body(out: &mut Vec<u8>, body: &[u8]) {
    let mut num = itoa::Buffer::new();
    date::append_header(out);
    out.extend_from_slice(b"content-length: ");
    out.extend_from_slice(num.format(body.len()).as_bytes());
    out.extend_from_slice(b"\r\n\r\n");
    out.extend_from_slice(body);
}

#[allow(clippy::match_overlapping_arm)] // the class fallbacks follow the assigned codes on purpose
pub fn reason_phrase(status: u16) -> &'static str {
    match status {
        100 => "Continue",
        101 => "Switching Protocols",
        102 => "Processing",
        103 => "Early Hints",
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        203 => "Non-Authoritative Information",
        204 => "No Content",
        205 => "Reset Content",
        206 => "Partial Content",
        207 => "Multi-Status",
        208 => "Already Reported",
        226 => "IM Used",
        300 => "Multiple Choices",
        301 => "Moved Permanently",
        302 => "Found",
        303 => "See Other",
        304 => "Not Modified",
        305 => "Use Proxy",
        307 => "Temporary Redirect",
        308 => "Permanent Redirect",
        400 => "Bad Request",
        401 => "Unauthorized",
        402 => "Payment Required",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        406 => "Not Acceptable",
        407 => "Proxy Authentication Required",
        408 => "Request Timeout",
        409 => "Conflict",
        410 => "Gone",
        411 => "Length Required",
        412 => "Precondition Failed",
        413 => "Payload Too Large",
        414 => "URI Too Long",
        415 => "Unsupported Media Type",
        416 => "Range Not Satisfiable",
        417 => "Expectation Failed",
        418 => "I'm a Teapot",
        421 => "Misdirected Request",
        422 => "Unprocessable Content",
        423 => "Locked",
        424 => "Failed Dependency",
        425 => "Too Early",
        426 => "Upgrade Required",
        428 => "Precondition Required",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        451 => "Unavailable For Legal Reasons",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        505 => "HTTP Version Not Supported",
        506 => "Variant Also Negotiates",
        507 => "Insufficient Storage",
        508 => "Loop Detected",
        510 => "Not Extended",
        511 => "Network Authentication Required",
        // A status with no assigned phrase still gets one that matches its class, never a wrong one.
        100..=199 => "Informational",
        200..=299 => "Success",
        300..=399 => "Redirection",
        400..=499 => "Client Error",
        500..=599 => "Server Error",
        _ => "Unknown",
    }
}
