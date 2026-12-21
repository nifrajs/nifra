//! Zero-allocation HTTP/1.1 request parser with incremental body resume and smuggling guards.

use std::borrow::Cow;
use std::mem::MaybeUninit;

use super::chunked::{decode_chunked, ChunkResume, ChunkedStatus};
use super::smuggling::{
    absolute_form_parts, is_routable_target, is_valid_host, lines_end_in_crlf, method_to_idx,
    parse_trimmed_u64, trim_ows,
};

pub const MAX_HEADERS_INLINE: usize = 64;
const H2_PREFACE: &[u8] = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";

#[derive(Clone, Copy, Debug)]
pub struct ParseLimits {
    pub max_uri_size: usize,
    pub max_header_bytes: usize,
    pub max_headers: usize,
    pub max_body_size: usize,
    pub oversize_window: usize,
    pub stream_body: bool,
}

impl Default for ParseLimits {
    fn default() -> Self {
        Self {
            max_uri_size: 8 * 1024,
            max_header_bytes: 16 * 1024,
            max_headers: 100,
            max_body_size: 1024 * 1024,
            oversize_window: 64 * 1024,
            stream_body: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParseError {
    Malformed,
    UriTooLarge,
    HeadersTooLarge,
    MissingHost,
    DuplicateHost,
    ConflictingContentLength,
    ContentLengthWithTransferEncoding,
    Http2Preface,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamBodyKind {
    Fixed(u64),
    Chunked,
}

pub enum ParseStatus<'a> {
    Incomplete,
    /// Headers parsed with `Expect: 100-continue` and body still arriving; send `100 Continue`.
    ExpectContinue,
    /// Headers parsed in streaming-body mode; body bytes follow incrementally.
    HeadStream {
        req: ParsedRequest<'a>,
        kind: StreamBodyKind,
        expect_continue: bool,
    },
    Complete(ParsedRequest<'a>),
}

pub struct ParsedRequest<'a> {
    pub method_idx: u8,
    pub method: &'a str,
    pub path: &'a str,
    pub query: &'a str,
    pub host: Option<&'a str>,
    pub host_valid: bool,
    pub content_type: Option<&'a [u8]>,
    pub is_json_ct: bool,
    pub is_ws_upgrade: bool,
    pub is_chunked: bool,
    pub keep_alive: bool,
    pub http10: bool,
    pub over_max_body: bool,
    pub head_len: usize,
    pub total_bytes: usize,
    pub body: Cow<'a, [u8]>,
}

/// Returns `true` if `buf` starts with (or is a prefix of) the HTTP/2 connection preface.
#[inline]
pub fn is_h2_preface_prefix(buf: &[u8]) -> bool {
    let n = buf.len().min(H2_PREFACE.len());
    n > 0 && H2_PREFACE[..n] == buf[..n]
}

/// Zero-allocation HTTP/1.1 parser for buffered requests, resuming partial bodies via `resume`.
pub fn parse_http1_resume<'a>(
    buf: &'a [u8],
    limits: ParseLimits,
    resume: &mut ChunkResume,
) -> Result<ParseStatus<'a>, ParseError> {
    if resume.fixed_total.is_some_and(|total| buf.len() < total) {
        return Ok(ParseStatus::Incomplete);
    }
    if buf.len() >= H2_PREFACE.len() {
        if buf[0] == b'P' && buf.starts_with(H2_PREFACE) {
            return Err(ParseError::Http2Preface);
        }
    } else if !buf.is_empty() && buf[0] == b'P' && H2_PREFACE.starts_with(buf) {
        return Ok(ParseStatus::Incomplete);
    }

    let hard_cap = limits.max_body_size.saturating_add(limits.oversize_window);
    // Bounds buffered chunk framing (not the decoded body): a 1-byte chunk takes 6 wire bytes.
    let framing_cap = limits
        .max_header_bytes
        .saturating_add(hard_cap.saturating_mul(6));

    let resumed_chunked = if let Some(head_len) = resume.chunked_head_len {
        let Some(body) = buf.get(head_len..) else {
            return Ok(ParseStatus::Incomplete);
        };
        match decode_chunked(body, hard_cap, framing_cap, resume) {
            ChunkedStatus::Incomplete => return Ok(ParseStatus::Incomplete),
            ChunkedStatus::Malformed => return Err(ParseError::Malformed),
            ChunkedStatus::Complete {
                consumed,
                body,
                over_limit,
            } => Some((consumed, body, over_limit)),
        }
    } else {
        None
    };

    let mut headers_inline = [const { MaybeUninit::uninit() }; MAX_HEADERS_INLINE];
    let mut headers_heap: Vec<httparse::Header<'a>>;
    let mut req = httparse::Request::new(&mut []);
    let parsed = req.parse_with_uninit_headers(buf, &mut headers_inline);
    let parsed = if matches!(parsed, Err(httparse::Error::TooManyHeaders))
        && (limits.max_headers == 0 || limits.max_headers > MAX_HEADERS_INLINE)
    {
        let byte_cap = (limits.max_header_bytes / 4).max(MAX_HEADERS_INLINE + 1);
        let cap = if limits.max_headers > 0 {
            limits.max_headers.min(byte_cap)
        } else {
            byte_cap
        };
        headers_heap = vec![httparse::EMPTY_HEADER; cap];
        req = httparse::Request::new(&mut headers_heap);
        req.parse(buf)
    } else {
        parsed
    };
    let head_len = match parsed {
        Ok(httparse::Status::Complete(n)) => {
            if n > limits.max_header_bytes
                || (limits.max_headers > 0 && req.headers.len() > limits.max_headers)
            {
                return Err(ParseError::HeadersTooLarge);
            }
            let target_len = req.path.map_or(0, str::len);
            if limits.max_uri_size > 0 && target_len > limits.max_uri_size {
                return Err(ParseError::UriTooLarge);
            }
            let method = req.method.ok_or(ParseError::Malformed)?;
            if !lines_end_in_crlf(&buf[..n], method, req.headers) {
                return Err(ParseError::Malformed);
            }
            n
        }
        Ok(httparse::Status::Partial) => {
            if buf.len() > limits.max_header_bytes {
                return Err(ParseError::HeadersTooLarge);
            }
            return Ok(ParseStatus::Incomplete);
        }
        Err(httparse::Error::TooManyHeaders) => return Err(ParseError::HeadersTooLarge),
        Err(_) => return Err(ParseError::Malformed),
    };

    let method = req.method.ok_or(ParseError::Malformed)?;
    let raw_target = req.path.ok_or(ParseError::Malformed)?;
    let (abs_authority, raw_target) = match absolute_form_parts(method, raw_target) {
        Some((authority, path)) => (Some(authority), path),
        None => (None, raw_target),
    };
    if !is_routable_target(method, raw_target) {
        return Err(ParseError::Malformed);
    }
    let (path, query) = match memchr::memchr(b'?', raw_target.as_bytes()) {
        Some(pos) => (&raw_target[..pos], &raw_target[pos + 1..]),
        None => (raw_target, ""),
    };

    let mut host: Option<&'a str> = None;
    let mut content_length: Option<u64> = None;
    let mut is_json_ct: Option<bool> = None;
    let mut content_type: Option<&'a [u8]> = None;
    let mut is_chunked = false;
    let mut has_te = false;
    let mut is_ws_upgrade = false;
    let mut expect_continue = false;
    let mut close_seen = false;
    let mut keep_alive_seen = false;
    let http10 = req.version == Some(0);

    for h in req.headers.iter() {
        let name = h.name;
        match name.len() {
            4 if name.eq_ignore_ascii_case("host") => {
                if host.is_some() {
                    return Err(ParseError::DuplicateHost);
                }
                let text = std::str::from_utf8(h.value).map_err(|_| ParseError::Malformed)?;
                host = Some(text.trim_matches([' ', '\t']));
            }
            6 if name.eq_ignore_ascii_case("expect") => {
                if trim_ows(h.value).eq_ignore_ascii_case(b"100-continue") {
                    expect_continue = true;
                }
            }
            7 if name.eq_ignore_ascii_case("upgrade") => {
                if trim_ows(h.value).eq_ignore_ascii_case(b"websocket") {
                    is_ws_upgrade = true;
                }
            }
            10 if name.eq_ignore_ascii_case("connection") => {
                for tok in h.value.split(|&b| b == b',') {
                    let t = trim_ows(tok);
                    close_seen |= t.eq_ignore_ascii_case(b"close");
                    keep_alive_seen |= t.eq_ignore_ascii_case(b"keep-alive");
                }
            }
            12 if is_json_ct.is_none() && name.eq_ignore_ascii_case("content-type") => {
                let end = memchr::memchr(b';', h.value).unwrap_or(h.value.len());
                let essence = trim_ows(&h.value[..end]);
                is_json_ct = Some(essence.eq_ignore_ascii_case(b"application/json"));
                content_type = Some(trim_ows(h.value));
            }
            14 if name.eq_ignore_ascii_case("content-length") => {
                let text = std::str::from_utf8(h.value).map_err(|_| ParseError::Malformed)?;
                let parsed_cl = parse_trimmed_u64(text).ok_or(ParseError::Malformed)?;
                if let Some(prev) = content_length {
                    if prev != parsed_cl {
                        return Err(ParseError::ConflictingContentLength);
                    }
                }
                content_length = Some(parsed_cl);
            }
            17 if name.eq_ignore_ascii_case("transfer-encoding") => {
                if has_te {
                    return Err(ParseError::Malformed);
                }
                has_te = true;
                if trim_ows(h.value).eq_ignore_ascii_case(b"chunked") {
                    is_chunked = true;
                } else {
                    return Err(ParseError::Malformed);
                }
            }
            _ => {}
        }
    }

    if !http10 && host.is_none() {
        return Err(ParseError::MissingHost);
    }
    if has_te && content_length.is_some() {
        return Err(ParseError::ContentLengthWithTransferEncoding);
    }
    // RFC 9112 §3.2.2: when an absolute-form request-target is received, its authority takes
    // precedence over the Host header field.
    if let Some(authority) = abs_authority {
        host = Some(authority);
    }

    let mut keep_alive = !close_seen && !(http10 && has_te) && (keep_alive_seen || !http10);
    let host_valid = host.is_some_and(is_valid_host);

    if limits.stream_body && !is_ws_upgrade {
        let stream_kind = if is_chunked {
            Some(StreamBodyKind::Chunked)
        } else {
            content_length
                .filter(|&cl| cl > 0)
                .map(StreamBodyKind::Fixed)
        };
        if let Some(kind) = stream_kind {
            return Ok(ParseStatus::HeadStream {
                req: ParsedRequest {
                    method_idx: method_to_idx(method),
                    method,
                    path,
                    query,
                    host,
                    host_valid,
                    content_type,
                    is_json_ct: method != "CONNECT" && is_json_ct.unwrap_or(false),
                    is_ws_upgrade,
                    is_chunked,
                    keep_alive,
                    http10,
                    over_max_body: false,
                    head_len,
                    total_bytes: head_len,
                    body: Cow::Borrowed(&[][..]),
                },
                kind,
                expect_continue: expect_continue && !http10,
            });
        }
    }

    let (body, total_bytes, over_max_body) =
        if let Some((consumed, decoded, over)) = resumed_chunked {
            let over_body = over || decoded.len() > limits.max_body_size;
            (Cow::Owned(decoded), head_len + consumed, over_body)
        } else if is_chunked {
            resume.chunked_head_len = Some(head_len);
            match decode_chunked(&buf[head_len..], hard_cap, framing_cap, resume) {
                ChunkedStatus::Incomplete => {
                    if expect_continue && !http10 && !resume.expect_continue_sent {
                        resume.expect_continue_sent = true;
                        return Ok(ParseStatus::ExpectContinue);
                    }
                    return Ok(ParseStatus::Incomplete);
                }
                ChunkedStatus::Malformed => return Err(ParseError::Malformed),
                ChunkedStatus::Complete {
                    consumed,
                    body,
                    over_limit,
                } => {
                    let over_body = over_limit || body.len() > limits.max_body_size;
                    (Cow::Owned(body), head_len + consumed, over_body)
                }
            }
        } else if let Some(cl) = content_length {
            let cl_usize = usize::try_from(cl).unwrap_or(usize::MAX);
            let over_body = cl_usize > limits.max_body_size;
            let total = head_len.saturating_add(cl_usize);
            if over_body && (cl_usize > hard_cap || (expect_continue && !http10)) {
                // Reject immediately without buffering huge oversize payloads (or leaving
                // Expect: 100-continue clients stalled), and close the connection so unread
                // body bytes can never be parsed as new requests.
                keep_alive = false;
                resume.fixed_total = None;
                resume.expect_continue_sent = false;
                (Cow::Borrowed(&[][..]), buf.len(), true)
            } else if buf.len() < total {
                resume.fixed_total = Some(total);
                if expect_continue && !http10 && !over_body && !resume.expect_continue_sent {
                    resume.expect_continue_sent = true;
                    return Ok(ParseStatus::ExpectContinue);
                }
                return Ok(ParseStatus::Incomplete);
            } else {
                resume.fixed_total = None;
                resume.expect_continue_sent = false;
                (Cow::Borrowed(&buf[head_len..total]), total, over_body)
            }
        } else {
            resume.fixed_total = None;
            resume.expect_continue_sent = false;
            (Cow::Borrowed(&[][..]), head_len, false)
        };

    Ok(ParseStatus::Complete(ParsedRequest {
        method_idx: method_to_idx(method),
        method,
        path,
        query,
        host,
        host_valid,
        content_type,
        is_json_ct: method != "CONNECT" && is_json_ct.unwrap_or(false),
        is_ws_upgrade,
        is_chunked,
        keep_alive,
        http10,
        over_max_body,
        head_len,
        total_bytes,
        body,
    }))
}

#[inline]
fn for_each_header_line<'a>(raw_head: &'a [u8], mut f: impl FnMut(&'a [u8], &'a [u8]) -> bool) {
    let mut start = 0usize;
    while raw_head[start..].starts_with(b"\r\n") {
        start += 2;
    }
    let Some(first_nl) = memchr::memchr(b'\n', &raw_head[start..]) else {
        return;
    };
    let mut pos = start + first_nl + 1;
    while pos < raw_head.len() {
        let end = memchr::memchr(b'\n', &raw_head[pos..]).map_or(raw_head.len(), |r| pos + r);
        let line = raw_head[pos..end]
            .strip_suffix(b"\r")
            .unwrap_or(&raw_head[pos..end]);
        pos = end + 1;
        if line.is_empty() {
            break;
        }
        if let Some(colon) = memchr::memchr(b':', line) {
            if !f(&line[..colon], trim_ows(&line[colon + 1..])) {
                break;
            }
        }
    }
}

/// Find the first header value matching ASCII case-insensitive `target` in a validated raw head.
pub fn find_header_value<'a>(raw_head: &'a [u8], target: &str) -> Option<&'a [u8]> {
    let target_bytes = target.as_bytes();
    let mut found = None;
    for_each_header_line(raw_head, |name, value| {
        if name.eq_ignore_ascii_case(target_bytes) {
            found = Some(value);
            return false;
        }
        true
    });
    found
}

/// True when the head carries `Origin` or `Sec-Fetch-Site`, i.e. a browser sent it. One pass, no allocation.
pub fn has_browser_origin(raw_head: &[u8]) -> bool {
    let mut found = false;
    for_each_header_line(raw_head, |name, _| {
        let hit = match name.len() {
            6 => name.eq_ignore_ascii_case(b"origin"),
            14 => name.eq_ignore_ascii_case(b"sec-fetch-site"),
            _ => false,
        };
        found = hit;
        !hit
    });
    found
}

/// Collect all headers from a validated raw head as `name\0value\0...` latin-1 text.
pub fn collect_headers_block(raw_head: &[u8]) -> String {
    let mut out = String::with_capacity(raw_head.len());
    for_each_header_line(raw_head, |name, value| {
        for &b in name {
            out.push(char::from(b.to_ascii_lowercase()));
        }
        out.push('\0');
        for &b in value {
            out.push(char::from(b));
        }
        out.push('\0');
        true
    });
    out
}

#[cfg(test)]
#[path = "parse_tests.rs"]
mod tests;
