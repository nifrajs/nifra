//! Zero-allocation HTTP/1.1 parser (including chunked transfer-encoding), request-smuggling
//! guards, native fast-path routes, prepared response templates, streaming/chunked framing,
//! and the batched shared-memory ABI layout for Nifra.

mod batch;
mod chunked;
pub mod compress;
pub mod date;
mod fast_routes;
pub mod h2;
mod hpack_encoder;
mod response;

pub use batch::BatchPacker;
pub use chunked::{ChunkResume, H1BodyDecoder, H1BodyStep};
pub use fast_routes::{FastRoutes, PreparedTemplates};
pub use response::{
    append_content_length_and_body, reason_phrase, write_block_response, write_buffered_response,
    write_chunk, write_chunk_terminator, write_close_delimited_head, write_connect_response_head,
    write_head_prefix, write_informational_response, write_stream_head,
};

use chunked::{decode_chunked, ChunkedStatus};
#[cfg(test)]
use chunked::{MAX_CHUNK_LINE, MAX_CHUNK_TRAILERS};
use std::borrow::Cow;
use std::mem::MaybeUninit;

/// Header fields parsed without allocating.
pub const MAX_HEADERS: usize = 64;
/// Most header fields a request may carry; past [`MAX_HEADERS`] they are parsed on the heap.
const MAX_HEADERS_HEAVY: usize = 1024;
/// A head that arrives past this is not re-parsed until its blank line is in.
const REPARSE_LIMIT: usize = 4096;

/// Header bytes as latin-1, one char per byte, which is how Node, Bun and Deno read them.
pub(crate) fn latin1(bytes: &[u8]) -> String {
    latin1_text(bytes).into_owned()
}

/// Latin-1 `bytes` as text, borrowed when ASCII.
#[inline]
pub fn latin1_text(bytes: &[u8]) -> Cow<'_, str> {
    match std::str::from_utf8(bytes) {
        Ok(text) if text.is_ascii() => Cow::Borrowed(text),
        _ => Cow::Owned(bytes.iter().map(|&b| char::from(b)).collect()),
    }
}

/// [`latin1_text`] decoding into `scratch`, which a caller keeps to allocate only while it grows.
#[inline]
pub fn latin1_text_into<'a>(bytes: &'a [u8], scratch: &'a mut String) -> &'a str {
    match std::str::from_utf8(bytes) {
        Ok(text) if text.is_ascii() => text,
        _ => {
            scratch.clear();
            scratch.reserve(bytes.len() * 2);
            scratch.extend(bytes.iter().map(|&b| char::from(b)));
            scratch
        }
    }
}

/// Field text goes on the wire as latin-1, as request fields are read. `?` stands in for a wider
/// character, so none can turn into CR or LF.
fn latin1_byte(c: char) -> u8 {
    u8::try_from(c).unwrap_or(b'?')
}

/// Append `text` to `out` as latin-1.
#[inline]
pub fn push_latin1(out: &mut Vec<u8>, text: &str) {
    if text.is_ascii() {
        out.extend_from_slice(text.as_bytes());
    } else {
        out.reserve(text.len());
        out.extend(text.chars().map(latin1_byte));
    }
}

/// Call `f` with `text` as latin-1, for a writer that takes a slice. `f` must not call this again.
#[inline]
pub(crate) fn with_latin1<R>(text: &str, f: impl FnOnce(&[u8]) -> R) -> R {
    thread_local! {
        static WIRE: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
    }
    if text.is_ascii() {
        return f(text.as_bytes());
    }
    WIRE.with_borrow_mut(|wire| {
        wire.clear();
        push_latin1(wire, text);
        f(wire)
    })
}

fn trim_ows(mut bytes: &[u8]) -> &[u8] {
    while let [b' ' | b'\t', rest @ ..] = bytes {
        bytes = rest;
    }
    while let [rest @ .., b' ' | b'\t'] = bytes {
        bytes = rest;
    }
    bytes
}

/// Whether every line feed in a request head follows a carriage return. A bare LF ends a line for
/// some parsers and not others, which is a request-smuggling gap behind a proxy (RFC 9112 §2.2).
///
/// `head`, `method` and `headers` are one complete `httparse` result, so a line feed can only be an
/// empty line before the request line, the one ahead of a field name, or one of the last two. Those
/// places are checked without scanning the head again.
#[inline(always)]
fn lines_end_in_crlf(head: &[u8], method: &str, headers: &[httparse::Header<'_>]) -> bool {
    let base = head.as_ptr() as usize;
    let offset = |part: &str| part.as_ptr() as usize - base;
    let m_off = offset(method);
    head.ends_with(b"\r\n\r\n")
        && (m_off == 0 || head[..m_off].chunks(2).all(|line| line == b"\r\n"))
        && headers
            .iter()
            .all(|header| head[..offset(header.name)].ends_with(b"\r\n"))
}

/// Validate an authority-form request target (`host:port`, RFC 9110 §9.3.6 `CONNECT`).
pub fn is_authority_target(target: &str) -> bool {
    if target.is_empty()
        || target
            .bytes()
            .any(|b| b <= b' ' || b == 0x7f || matches!(b, b'/' | b'?' | b'#' | b'@'))
    {
        return false;
    }
    let Some((host, port)) = target.rsplit_once(':') else {
        return false;
    };
    if host.is_empty()
        || port.is_empty()
        || port.len() > 5
        || !port.bytes().all(|b| b.is_ascii_digit())
    {
        return false;
    }
    if !port.parse::<u16>().is_ok_and(|p| p > 0) {
        return false;
    }
    if host.starts_with('[') {
        host.strip_prefix('[')
            .and_then(|host| host.strip_suffix(']'))
            .is_some_and(|host| host.parse::<std::net::Ipv6Addr>().is_ok())
    } else {
        !host.contains(':') && !host.contains('[') && !host.contains(']')
    }
}

/// Extract the authority from an absolute-form target (`scheme://authority...`), rejecting empty
/// authority or userinfo (`@`, RFC 9112 §3.2.2 / RFC 9110 §4.2.4).
#[inline]
fn absolute_form_authority(target: &str) -> Option<&str> {
    let (_, rest) = target.split_once("://")?;
    let end = memchr::memchr3(b'/', b'?', b'#', rest.as_bytes()).unwrap_or(rest.len());
    let auth = &rest[..end];
    if auth.is_empty() || auth.as_bytes().contains(&b'@') {
        return None;
    }
    Some(auth)
}

/// An origin-form or absolute-form target, authority-form for `CONNECT`, or `*` for `OPTIONS` (RFC 9112 §3.2).
#[inline(always)]
fn is_routable_target(method: &str, target: &str) -> bool {
    if target.as_bytes().first() == Some(&b'/') {
        return method != "CONNECT";
    }
    if method == "CONNECT" {
        return is_authority_target(target);
    }
    if target == "*" {
        return method == "OPTIONS";
    }
    target.split_once("://").is_some_and(|(scheme, _)| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
    })
}

/// Parse a request head, on the stack up to [`MAX_HEADERS`] fields and on the heap past that.
#[inline(always)]
fn parse_head<'h, 'b>(
    buf: &'b [u8],
    inline: &'h mut [MaybeUninit<httparse::Header<'b>>; MAX_HEADERS],
    heavy: &'h mut Vec<MaybeUninit<httparse::Header<'b>>>,
) -> (httparse::Request<'h, 'b>, httparse::Result<usize>) {
    let mut req = httparse::Request::new(&mut []);
    let mut parsed = req.parse_with_uninit_headers(buf, inline);
    if parsed == Err(httparse::Error::TooManyHeaders) {
        heavy.resize_with(MAX_HEADERS_HEAVY, MaybeUninit::uninit);
        req = httparse::Request::new(&mut []);
        parsed = req.parse_with_uninit_headers(buf, heavy);
    }
    (req, parsed)
}

/// A long head with no blank line yet is not worth reparsing on every read.
fn head_surely_partial(buf: &[u8]) -> bool {
    buf.len() > REPARSE_LIMIT && !buf.windows(4).any(|w| w == b"\r\n\r\n")
}

/// Whether a request whose body has not all arrived asked for `100 Continue` before sending it;
/// `None` while its head is still arriving.
pub fn awaits_continue(buf: &[u8]) -> Option<bool> {
    if head_surely_partial(buf) {
        return None;
    }
    let mut inline = [const { MaybeUninit::uninit() }; MAX_HEADERS];
    let mut heavy = Vec::new();
    let (req, parsed) = parse_head(buf, &mut inline, &mut heavy);
    let Ok(httparse::Status::Complete(_)) = parsed else {
        return None;
    };
    Some(
        req.version == Some(1)
            && req.headers.iter().any(|h| {
                h.name.eq_ignore_ascii_case("expect")
                    && trim_ows(h.value).eq_ignore_ascii_case(b"100-continue")
            }),
    )
}

/// Bitflags and slot constants shared verbatim between Rust and JS (`packages/node-engine`).
pub mod abi {
    /// 12 x u32 (48 bytes) per inbound request in `inMeta`.
    pub const IN_SLOT_U32S: usize = 12;
    /// 5 x u32 (20 bytes) per outbound response in `outMeta`.
    pub const OUT_SLOT_U32S: usize = 5;

    pub const METHOD_MASK: u32 = 0x0F;
    pub const FLAG_HAS_BODY: u32 = 1 << 4;
    pub const FLAG_IS_ASCII_BODY: u32 = 1 << 5;
    pub const FLAG_IS_WS_UPGRADE: u32 = 1 << 6;
    pub const FLAG_IS_H2: u32 = 1 << 7;
    pub const FLAG_HOST_VALID: u32 = 1 << 8;
    pub const FLAG_OVER_MAX_BODY: u32 = 1 << 9;
    pub const FLAG_LARGE_BODY: u32 = 1 << 10;
    pub const FLAG_CT_JSON: u32 = 1 << 11;
    pub const FLAG_CHUNKED: u32 = 1 << 12;
    /// The request carried a `Content-Type`; its first value is in the batch at slot words 8 and 9
    /// (offset, length), so the adapter reads it without a call into the engine.
    pub const FLAG_HAS_CT: u32 = 1 << 13;
    /// Request body streams incrementally via `onReqBody(reqId, chunk, end)` after head dispatch.
    pub const FLAG_STREAM_BODY: u32 = 1 << 14;
    /// The request carried a `Host` (or `:authority`); its value is in the batch at slot words 10
    /// and 11 (offset, length), avoiding a per-request N-API header lookup.
    pub const FLAG_HAS_HOST: u32 = 1 << 15;
    pub const FLAG_HAS_QUERY: u32 = 1 << 16;
    /// No method-override field was on the request. Set for the negative, so an engine that does not
    /// report it leaves the adapter looking the fields up.
    pub const FLAG_NO_METHOD_OVERRIDE: u32 = 1 << 17;

    /// Sentinel offset indicating the body exceeds the inline slab and must be read via `getBody(id)`.
    pub const LARGE_BODY_SENTINEL: u32 = u32::MAX;
    pub const INLINE_BODY_MAX: usize = 64 * 1024;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParseError {
    Malformed,
    DuplicateHost,
    MissingHost,
    ConflictingContentLength,
    ContentLengthWithTransferEncoding,
    DuplicateTransferEncoding,
    PayloadTooLarge,
    HeadersTooLarge,
    UriTooLarge,
}

#[derive(Debug, Clone, Copy)]
pub struct ParseLimits {
    pub max_body_size: usize,
    pub oversize_window: usize,
    pub max_header_bytes: usize,
    /// Maximum number of headers allowed on one request (`0` = default 64, capped conservatively).
    pub max_headers: usize,
    /// Maximum length in bytes of the request target (`path` + `?query`); `0` = bounded only by `max_header_bytes`.
    pub max_uri_size: usize,
    /// Emit `ParseStatus::StreamHead` for non-empty incomplete or oversized bodies so JS can stream uploads.
    pub stream_request_bodies: bool,
}

impl Default for ParseLimits {
    fn default() -> Self {
        Self {
            max_body_size: 1_048_576,
            oversize_window: 1_048_576,
            max_header_bytes: 16 * 1024,
            max_headers: 0,
            max_uri_size: 0,
            stream_request_bodies: false,
        }
    }
}

/// Whether `name` is one of the fields that ask a server to treat the request as another method.
#[inline]
pub fn is_method_override_header(name: &str) -> bool {
    [
        "x-http-method-override",
        "x-method-override",
        "x-http-method",
    ]
    .iter()
    .any(|field| name.eq_ignore_ascii_case(field))
}

#[derive(Debug)]
pub struct RequestHead<'a> {
    pub method_idx: u8,
    pub method: &'a str,
    pub path: &'a str,
    pub query: &'a str,
    pub has_query: bool,
    pub host: Option<&'a str>,
    pub host_valid: bool,
    pub is_json_ct: bool,
    /// First `Content-Type` value, trimmed, as sent.
    pub content_type: Option<&'a [u8]>,
    pub http10: bool,
    pub is_chunked: bool,
    pub is_ws_upgrade: bool,
    pub keep_alive: bool,
    /// A method-override field is present, whatever its value.
    pub method_override: bool,
    pub head_len: usize,
}

#[derive(Debug)]
pub struct ParsedRequest<'a> {
    pub head: RequestHead<'a>,
    /// The request carries `Origin` or `Sec-Fetch-Site`, so a browser sent it.
    pub browser_origin: bool,
    pub over_max_body: bool,
    pub body: Cow<'a, [u8]>,
    pub trailers: Vec<(String, String)>,
    pub total_bytes: usize,
}

impl<'a> std::ops::Deref for ParsedRequest<'a> {
    type Target = RequestHead<'a>;
    #[inline]
    fn deref(&self) -> &Self::Target {
        &self.head
    }
}

#[derive(Debug)]
pub struct ParsedStreamHead<'a> {
    pub head: RequestHead<'a>,
    pub content_length: Option<u64>,
}

impl<'a> std::ops::Deref for ParsedStreamHead<'a> {
    type Target = RequestHead<'a>;
    #[inline]
    fn deref(&self) -> &Self::Target {
        &self.head
    }
}

#[derive(Debug)]
pub enum ParseStatus<'a> {
    Incomplete,
    Complete(ParsedRequest<'a>),
    StreamHead(ParsedStreamHead<'a>),
}

#[inline]
pub fn method_to_idx(method: &str) -> u8 {
    match method {
        "GET" => 0,
        "POST" => 1,
        "PUT" => 2,
        "DELETE" => 3,
        "PATCH" => 4,
        "HEAD" => 5,
        "OPTIONS" => 6,
        _ => 7,
    }
}

/// Fast RFC 9110 Host syntax check (rejects spaces, `@`, `/`, control chars, invalid port).
#[inline]
pub fn is_valid_host(host: &str) -> bool {
    let bytes = host.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    if bytes[0] == b'[' {
        let Some(end) = memchr::memchr(b']', &bytes[1..]) else {
            return false;
        };
        let address = &host[1..1 + end];
        if address.parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        let suffix = &bytes[2 + end..];
        if suffix.is_empty() {
            return true;
        }
        return suffix[0] == b':' && is_valid_port_bytes(&suffix[1..]);
    }

    let mut idx = 0usize;
    while idx < bytes.len() {
        let b = bytes[idx];
        if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_') {
            idx += 1;
            continue;
        }
        if b == b':' {
            return idx > 0 && is_valid_port_bytes(&bytes[idx + 1..]);
        }
        return false;
    }
    true
}

#[inline]
fn is_valid_port_bytes(port: &[u8]) -> bool {
    if port.is_empty() || port.len() > 5 {
        return false;
    }
    let mut val = 0u32;
    for &b in port {
        if !b.is_ascii_digit() {
            return false;
        }
        val = val * 10 + u32::from(b - b'0');
    }
    val <= u32::from(u16::MAX)
}

/// Validate an RFC 9110 HTTP header name (tchar token).
#[inline]
pub fn is_valid_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'!' | b'#'
                        | b'$'
                        | b'%'
                        | b'&'
                        | b'\''
                        | b'*'
                        | b'+'
                        | b'-'
                        | b'.'
                        | b'^'
                        | b'_'
                        | b'`'
                        | b'|'
                        | b'~'
                )
        })
}

/// Validate an RFC 9110 HTTP header value (no CR, LF, NUL, or control chars other than HTAB).
#[inline]
pub fn is_valid_header_value(val: &str) -> bool {
    val.bytes()
        .all(|b| b == b'\t' || (0x20..=0x7e).contains(&b) || b >= 0x80)
}

/// Parse one complete HTTP/1.1 request (Content-Length or chunked) with strict smuggling guards.
pub fn parse_http1<'a>(buf: &'a [u8], limits: ParseLimits) -> Result<ParseStatus<'a>, ParseError> {
    parse_http1_resume(buf, limits, &mut ChunkResume::default())
}

#[inline]
fn parse_trimmed_u64(raw: &str) -> Result<u64, ParseError> {
    let mut bytes = raw.as_bytes();
    while let Some((&b, rest)) = bytes.split_first() {
        if b.is_ascii_whitespace() {
            bytes = rest;
        } else {
            break;
        }
    }
    while let Some((&b, rest)) = bytes.split_last() {
        if b.is_ascii_whitespace() {
            bytes = rest;
        } else {
            break;
        }
    }
    if bytes.is_empty() {
        return Err(ParseError::Malformed);
    }
    let mut acc = 0u64;
    for &b in bytes {
        if !b.is_ascii_digit() {
            return Err(ParseError::Malformed);
        }
        acc = acc
            .checked_mul(10)
            .and_then(|v| v.checked_add(u64::from(b - b'0')))
            .ok_or(ParseError::Malformed)?;
    }
    Ok(acc)
}

#[inline]
fn partial_request_target_len(buf: &[u8]) -> Option<usize> {
    let first_line = match memchr::memchr(b'\n', buf) {
        Some(pos) => &buf[..pos],
        None => buf,
    };
    let line = first_line.strip_suffix(b"\r").unwrap_or(first_line);
    let sp1 = memchr::memchr(b' ', line)?;
    let after_method = &line[sp1 + 1..];
    match memchr::memchr(b' ', after_method) {
        Some(sp2) => Some(sp2),
        None => Some(after_method.len()),
    }
}

/// [`parse_http1`] that continues a partly decoded chunked body from `resume` instead of restarting.
///
/// Pass the same `resume` with a buffer that starts at the same request on every call until it returns
/// `Complete` or an error; discard it then. Keep the same limits across calls.
/// `resume.is_active()` after `Incomplete` means keep it.
pub fn parse_http1_resume<'a>(
    buf: &'a [u8],
    limits: ParseLimits,
    resume: &mut ChunkResume,
) -> Result<ParseStatus<'a>, ParseError> {
    if resume.fixed_total.is_some_and(|total| buf.len() < total) {
        return Ok(ParseStatus::Incomplete);
    }
    let hard_cap = limits.max_body_size.saturating_add(limits.oversize_window);
    let framing_cap = limits.max_header_bytes.saturating_add(hard_cap / 8);
    // The previous call already validated this head with the same limits. Reparse its
    // borrowed fields only once a complete body is ready for dispatch.
    let resumed_body = if let Some(head_len) = resume.chunked_head_len {
        let Some(body) = buf.get(head_len..) else {
            return Ok(ParseStatus::Incomplete);
        };
        match decode_chunked(body, hard_cap, framing_cap, resume)? {
            ChunkedStatus::Incomplete => return Ok(ParseStatus::Incomplete),
            complete => Some(complete),
        }
    } else {
        None
    };
    if head_surely_partial(buf) {
        return check_partial_head_limits(buf, limits);
    }
    let mut inline = [const { MaybeUninit::uninit() }; MAX_HEADERS];
    let mut heavy = Vec::new();
    let (req, parsed) = parse_head(buf, &mut inline, &mut heavy);
    let head_len = match parsed {
        Ok(httparse::Status::Complete(n)) => {
            let target_len = req.path.map_or(0, str::len);
            if limits.max_uri_size > 0 && target_len > limits.max_uri_size {
                return Err(ParseError::UriTooLarge);
            }
            if n > limits.max_header_bytes
                || (limits.max_headers > 0 && req.headers.len() > limits.max_headers)
            {
                return Err(ParseError::HeadersTooLarge);
            }
            let method = req.method.ok_or(ParseError::Malformed)?;
            if !lines_end_in_crlf(&buf[..n], method, req.headers) {
                return Err(ParseError::Malformed);
            }
            n
        }
        Ok(httparse::Status::Partial) => return check_partial_head_limits(buf, limits),
        Err(httparse::Error::TooManyHeaders) => return Err(ParseError::HeadersTooLarge),
        Err(_) => return Err(ParseError::Malformed),
    };

    let method = req.method.ok_or(ParseError::Malformed)?;
    let raw_target = req.path.ok_or(ParseError::Malformed)?;
    if !is_routable_target(method, raw_target) {
        return Err(ParseError::Malformed);
    }
    // RFC 9112 §3.2 / RFC 9110 §7.1: fragments (`#`) are not valid in a request-target.
    let raw_bytes = raw_target.as_bytes();
    let (path, query, has_query) = match memchr::memchr2(b'?', b'#', raw_bytes) {
        Some(pos) if raw_bytes[pos] == b'#' => return Err(ParseError::Malformed),
        Some(pos) => {
            let query = &raw_target[pos + 1..];
            if memchr::memchr(b'#', query.as_bytes()).is_some() {
                return Err(ParseError::Malformed);
            }
            (&raw_target[..pos], query, true)
        }
        None => (raw_target, "", false),
    };

    let mut host: Option<&'a str> = None;
    let mut content_length: Option<u64> = None;
    let mut is_json_ct = None;
    let mut content_type: Option<&'a [u8]> = None;
    let mut is_chunked = false;
    let mut has_te = false;
    let mut is_ws_upgrade = false;
    let mut browser_origin = false;
    let mut method_override = false;
    let default_keep_alive = req.version.unwrap_or(1) == 1;
    let mut close_seen = false;
    let mut keep_alive_seen = false;

    for h in req.headers.iter() {
        let name = h.name;
        // `httparse` already rejects all control bytes except HTAB via `HEADER_VALUE_MAP`.
        // A field that frames or routes the request must be text; any other may be any bytes.
        // Only spaces and tabs surround a value (RFC 9110 section 5.6.3); `str::trim` would also
        // drop Unicode spaces a proxy ahead may keep.
        match name.len() {
            4 if name.eq_ignore_ascii_case("host") => {
                if host.is_some() {
                    return Err(ParseError::DuplicateHost);
                }
                let text = std::str::from_utf8(h.value).map_err(|_| ParseError::Malformed)?;
                host = Some(text.trim_matches([' ', '\t']));
            }
            7 if name.eq_ignore_ascii_case("upgrade") => {
                if trim_ows(h.value).eq_ignore_ascii_case(b"websocket") {
                    is_ws_upgrade = true;
                }
            }
            10 if name.eq_ignore_ascii_case("connection") => {
                // A token list across every `Connection` field: `close` wins over `keep-alive`.
                for token in h.value.split(|&b| b == b',') {
                    let token = trim_ows(token);
                    close_seen |= token.eq_ignore_ascii_case(b"close");
                    keep_alive_seen |= token.eq_ignore_ascii_case(b"keep-alive");
                }
            }
            12 if is_json_ct.is_none() && name.eq_ignore_ascii_case("content-type") => {
                let end = memchr::memchr(b';', h.value).unwrap_or(h.value.len());
                let essence = trim_ows(&h.value[..end]);
                is_json_ct = Some(essence.eq_ignore_ascii_case(b"application/json"));
                content_type = Some(trim_ows(h.value));
            }
            6 if name.eq_ignore_ascii_case("origin") => browser_origin = true,
            14 if name.eq_ignore_ascii_case("sec-fetch-site") => browser_origin = true,
            14 if name.eq_ignore_ascii_case("content-length") => {
                let text = std::str::from_utf8(h.value).map_err(|_| ParseError::Malformed)?;
                let parsed = parse_trimmed_u64(text)?;
                if let Some(prev) = content_length {
                    if prev != parsed {
                        return Err(ParseError::ConflictingContentLength);
                    }
                }
                content_length = Some(parsed);
            }
            17 if name.eq_ignore_ascii_case("transfer-encoding") => {
                if has_te {
                    return Err(ParseError::DuplicateTransferEncoding);
                }
                has_te = true;
                if trim_ows(h.value).eq_ignore_ascii_case(b"chunked") {
                    is_chunked = true;
                } else {
                    return Err(ParseError::Malformed);
                }
            }
            13 | 17 | 22 if is_method_override_header(name) => method_override = true,
            _ => {}
        }
    }

    let http10 = req.version == Some(0);
    if !http10 && host.is_none() {
        return Err(ParseError::MissingHost);
    }
    if has_te && content_length.is_some() {
        return Err(ParseError::ContentLengthWithTransferEncoding);
    }
    // RFC 9112 §3.2.2: on an absolute-form target, the target authority replaces `Host`.
    if method != "CONNECT" && !raw_target.starts_with('/') && raw_target != "*" {
        let Some(auth) = absolute_form_authority(raw_target) else {
            return Err(ParseError::Malformed);
        };
        host = Some(auth);
    }

    // HTTP/1.0 has no transfer codings, so its framing is suspect and the connection ends with this
    // request (RFC 9112 section 6.1).
    let keep_alive = !close_seen && !(http10 && has_te) && (keep_alive_seen || default_keep_alive);
    let host_valid = host.is_some_and(is_valid_host);

    let parsed_head = RequestHead {
        method_idx: method_to_idx(method),
        method,
        path,
        query,
        has_query,
        host,
        host_valid,
        is_json_ct: method != "CONNECT" && is_json_ct.unwrap_or(false),
        content_type,
        http10,
        is_chunked: method != "CONNECT" && is_chunked,
        is_ws_upgrade: method != "CONNECT" && is_ws_upgrade,
        keep_alive,
        method_override,
        head_len,
    };

    if method == "CONNECT" {
        if has_te || content_length.is_some_and(|cl| cl != 0) {
            return Err(ParseError::Malformed);
        }
        return Ok(ParseStatus::Complete(ParsedRequest {
            head: parsed_head,
            browser_origin,
            body: Cow::Borrowed(&[]),
            trailers: Vec::new(),
            over_max_body: false,
            total_bytes: head_len,
        }));
    }

    if limits.stream_request_bodies && !is_ws_upgrade && !resume.is_active() {
        let should_stream = if is_chunked {
            true
        } else {
            let cl = content_length.unwrap_or(0);
            cl > limits.max_body_size as u64
                || (cl > 0 && (buf.len() as u64) < (head_len as u64).saturating_add(cl))
        };
        if should_stream {
            return Ok(ParseStatus::StreamHead(ParsedStreamHead {
                head: parsed_head,
                content_length,
            }));
        }
    }

    let (body, trailers, total_bytes) = if is_chunked {
        let decoded = match resumed_body {
            Some(complete) => complete,
            None => decode_chunked(&buf[head_len..], hard_cap, framing_cap, resume)?,
        };
        match decoded {
            ChunkedStatus::Incomplete => {
                resume.chunked_head_len = Some(head_len);
                return Ok(ParseStatus::Incomplete);
            }
            ChunkedStatus::Complete {
                body,
                consumed,
                trailers,
            } => {
                let total = head_len
                    .checked_add(consumed)
                    .ok_or(ParseError::PayloadTooLarge)?;
                (Cow::Owned(body), trailers, total)
            }
        }
    } else {
        let body_len_u64 = content_length.unwrap_or(0);
        if body_len_u64 > hard_cap as u64 {
            return Err(ParseError::PayloadTooLarge);
        }
        let body_len = body_len_u64 as usize;
        let total = head_len
            .checked_add(body_len)
            .ok_or(ParseError::PayloadTooLarge)?;
        if buf.len() < total {
            resume.fixed_total = Some(total);
            return Ok(ParseStatus::Incomplete);
        }
        (Cow::Borrowed(&buf[head_len..total]), Vec::new(), total)
    };

    let over_max_body = body.len() > limits.max_body_size;

    Ok(ParseStatus::Complete(ParsedRequest {
        head: parsed_head,
        browser_origin,
        over_max_body,
        body,
        trailers,
        total_bytes,
    }))
}

/// Borrow fields from a complete head that has already passed the HTTP/1 parser.
pub fn validated_headers(head: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    head.split(|&b| b == b'\n')
        .skip_while(|&line| line == b"\r")
        .skip(1)
        .take_while(|&line| !line.is_empty() && line != b"\r")
        .filter_map(|line| {
            let line = line.strip_suffix(b"\r")?;
            let at = memchr::memchr(b':', line)?;
            Some((&line[..at], trim_ows(&line[at + 1..])))
        })
}

/// Lazily collect all headers from a saved raw HTTP/1.1 head as `[lowercase_name, value, ...]`.
pub fn collect_headers_in_head(raw_head: &[u8]) -> Vec<String> {
    let mut inline = [const { MaybeUninit::uninit() }; MAX_HEADERS];
    let mut heavy = Vec::new();
    let (req, parsed) = parse_head(raw_head, &mut inline, &mut heavy);
    let Ok(httparse::Status::Complete(_)) = parsed else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(req.headers.len() * 2);
    for h in req.headers.iter() {
        out.push(h.name.to_ascii_lowercase());
        out.push(latin1(trim_ows(h.value)));
    }
    out
}

#[inline(always)]
fn check_partial_head_limits<'a>(
    buf: &[u8],
    limits: ParseLimits,
) -> Result<ParseStatus<'a>, ParseError> {
    if limits.max_uri_size > 0
        && partial_request_target_len(buf).is_some_and(|len| len > limits.max_uri_size)
    {
        return Err(ParseError::UriTooLarge);
    }
    if buf.len() > limits.max_header_bytes {
        return Err(ParseError::HeadersTooLarge);
    }
    Ok(ParseStatus::Incomplete)
}

#[cfg(test)]
mod tests;
