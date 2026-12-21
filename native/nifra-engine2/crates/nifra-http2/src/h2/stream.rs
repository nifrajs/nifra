//! HTTP/2 stream request assembly and response encoding helpers.

use crate::h1::is_valid_host;
use crate::h1::smuggling::is_valid_request_target;

use super::frame::{
    apply_priority_field_value, StreamPriority, ERR_FRAME_SIZE_ERROR, ERR_PROTOCOL_ERROR,
    FLAG_PADDED,
};

/// Complete HTTP/2 request ready to pack into the engine batch slab.
#[derive(Debug)]
pub struct H2Request {
    pub stream_id: u32,
    pub method: String,
    pub method_idx: u8,
    pub path: String,
    pub query: String,
    pub host: Option<String>,
    pub host_valid: bool,
    pub content_type: Option<String>,
    pub raw_head: Vec<u8>,
    pub body: Vec<u8>,
    pub trailers: Vec<(String, String)>,
    pub over_max_body: bool,
    pub protocol: Option<String>,
    pub declared_content_length: Option<u64>,
    pub priority: StreamPriority,
    /// The request asked for an interim `100 Continue` before its body (`Expect: 100-continue`).
    pub expect_continue: bool,
}

#[derive(Debug)]
// nifra-allow(unjustifiedAllow): H2Event::Request is the dominant variant; boxing adds a heap alloc per request.
#[allow(clippy::large_enum_variant)]
pub enum H2Event {
    Request(H2Request),
    HeadStream(H2Request),
    BodyChunk {
        stream_id: u32,
        data: Vec<u8>,
        end_stream: bool,
    },
    BodyTrailers {
        stream_id: u32,
        trailers: Vec<(String, String)>,
    },
    ConnectData(u32, Vec<u8>),
    ConnectClose(u32),
    Reset(u32),
}

pub(crate) type PartialStream = H2Request;

/// Appends the original octets of a decoded HPACK string straight into `out` without allocating.
#[inline]
fn push_latin1(out: &mut Vec<u8>, s: &str) {
    if s.is_ascii() {
        out.extend_from_slice(s.as_bytes());
    } else {
        out.reserve(s.chars().count());
        for c in s.chars() {
            out.push(c as u8);
        }
    }
}

/// Converts a decoded HPACK string into UTF-8 text, reusing the buffer without allocating on ASCII.
#[inline]
fn latin1_to_utf8_owned(s: String) -> Option<String> {
    if s.is_ascii() {
        Some(s)
    } else {
        let bytes: Vec<u8> = s.chars().map(|c| c as u8).collect();
        String::from_utf8(bytes).ok()
    }
}

#[inline]
fn has_field_delimiter(s: &str) -> bool {
    memchr::memchr3(b'\r', b'\n', 0, s.as_bytes()).is_some()
}

/// RFC 9113 §8.2.1: a field value holds no CR, LF or NUL and neither starts nor ends with SP or
/// HTAB. It is rejected, never trimmed, so what the peer sent is what the handler sees.
#[inline]
fn is_malformed_field_value(v: &str) -> bool {
    let edge = |b: Option<&u8>| matches!(b, Some(b' ' | b'\t'));
    has_field_delimiter(v) || edge(v.as_bytes().first()) || edge(v.as_bytes().last())
}

/// RFC 9113 section 8.2.1: field names are lowercase tokens. Anything else is malformed, never normalized.
fn is_valid_field_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|b| {
            b.is_ascii_lowercase()
                || b.is_ascii_digit()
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

/// RFC 9110 5.6.2 token: the form a request method must take.
fn is_method_token(s: &str) -> bool {
    !s.is_empty()
        && s.bytes().all(|b| {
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

fn is_valid_scheme(s: &str) -> bool {
    let bytes = s.as_bytes();
    let Some((&first, rest)) = bytes.split_first() else {
        return false;
    };
    first.is_ascii_alphabetic()
        && rest
            .iter()
            .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

fn is_connection_specific(name: &str) -> bool {
    matches!(
        name,
        "connection" | "keep-alive" | "proxy-connection" | "transfer-encoding" | "upgrade"
    )
}

pub(crate) fn validate_trailers(headers: &[(String, String)]) -> Result<(), u32> {
    for (k, v) in headers {
        if k.starts_with(':')
            || !is_valid_field_name(k)
            || is_malformed_field_value(v)
            || is_connection_specific(k)
            || (k == "te" && !v.trim().eq_ignore_ascii_case("trailers"))
        {
            return Err(ERR_PROTOCOL_ERROR);
        }
    }
    Ok(())
}

pub(crate) fn build_partial_stream(
    headers: &mut [(String, String)],
    max_uri_size: usize,
) -> Result<PartialStream, u32> {
    let mut method = String::new();
    let mut raw_target = String::new();
    let mut authority: Option<String> = None;
    let mut protocol: Option<String> = None;
    let mut scheme: Option<&str> = None;
    let mut seen_method = false;
    let mut seen_path = false;
    let mut seen_authority = false;
    let mut seen_protocol = false;
    let mut seen_scheme = false;
    let mut saw_regular = false;
    let mut host_hdr: Option<String> = None;
    let mut content_type_idx: Option<usize> = None;
    let mut declared_content_length: Option<u64> = None;
    let mut priority = StreamPriority::default();
    let mut has_cookie = false;
    let mut expect_continue = false;
    let mut raw_head = Vec::with_capacity(256);

    for (i, (k, v)) in headers.iter_mut().enumerate() {
        if has_field_delimiter(k) || is_malformed_field_value(v) {
            return Err(ERR_PROTOCOL_ERROR);
        }
        if k.starts_with(':') {
            if saw_regular {
                return Err(ERR_PROTOCOL_ERROR);
            }
            match k.as_str() {
                ":method" => {
                    if seen_method {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                    seen_method = true;
                    method = std::mem::take(v);
                }
                ":path" => {
                    if seen_path {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                    seen_path = true;
                    raw_target = std::mem::take(v);
                }
                ":authority" => {
                    if seen_authority {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                    seen_authority = true;
                    authority = Some(std::mem::take(v));
                }
                ":protocol" => {
                    if seen_protocol {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                    seen_protocol = true;
                    protocol = Some(std::mem::take(v));
                }
                ":scheme" => {
                    if seen_scheme {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                    seen_scheme = true;
                    if !is_valid_scheme(v) {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                    scheme = Some(v.as_str());
                }
                _ => return Err(ERR_PROTOCOL_ERROR),
            }
        } else {
            if !is_valid_field_name(k) {
                return Err(ERR_PROTOCOL_ERROR);
            }
            saw_regular = true;
            if is_connection_specific(k) {
                return Err(ERR_PROTOCOL_ERROR);
            }
            match k.as_str() {
                "te" => {
                    if !v.trim().eq_ignore_ascii_case("trailers") {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                }
                "host" => host_hdr = Some(std::mem::take(v)),
                "content-type" => content_type_idx = Some(i),
                "cookie" => has_cookie = true,
                "expect" => expect_continue = v.trim().eq_ignore_ascii_case("100-continue"),
                "content-length" => {
                    let cl_str = v.trim();
                    let cl = cl_str.parse::<u64>().map_err(|_| ERR_PROTOCOL_ERROR)?;
                    if let Some(prev) = declared_content_length {
                        if prev != cl {
                            return Err(ERR_PROTOCOL_ERROR);
                        }
                    } else {
                        declared_content_length = Some(cl);
                    }
                }
                "priority" => {
                    apply_priority_field_value(&mut priority, v.as_bytes());
                }
                _ => {}
            }
        }
    }
    let is_connect = method == "CONNECT";
    if !is_method_token(&method) {
        return Err(ERR_PROTOCOL_ERROR);
    }
    if protocol.is_some() && !is_connect {
        return Err(ERR_PROTOCOL_ERROR);
    }
    if (!is_connect || protocol.is_some()) && scheme.is_none() {
        return Err(ERR_PROTOCOL_ERROR);
    }
    // Plain and extended CONNECT (RFC 9113 8.5, RFC 8441 4) both name their target in :authority.
    if is_connect && authority.as_deref().is_none_or(str::is_empty) {
        return Err(ERR_PROTOCOL_ERROR);
    }
    // A plain CONNECT names its target only in :authority; :scheme and :path are for RFC 8441.
    if is_connect && protocol.is_none() && (scheme.is_some() || !raw_target.is_empty()) {
        return Err(ERR_PROTOCOL_ERROR);
    }
    if raw_target.is_empty() {
        if is_connect && protocol.is_none() {
            // RFC 9113 §8.5 standard CONNECT omits :path and requires :authority.
            raw_target = authority.clone().ok_or(ERR_PROTOCOL_ERROR)?;
        } else {
            return Err(ERR_PROTOCOL_ERROR);
        }
    }

    // A plain CONNECT names an authority; every other request, extended CONNECT included, an
    // origin-form target. No parser has looked at these bytes, so check them before they are
    // serialised into the head.
    let form = match (is_connect, protocol.is_some()) {
        (true, false) => "CONNECT",
        (true, true) => "GET",
        _ => method.as_str(),
    };
    if !is_valid_request_target(form, &raw_target) {
        return Err(ERR_PROTOCOL_ERROR);
    }

    // Synthesize an HTTP/1.1-compatible raw_head (original octets) for `getHeader`/`getHeaders`.
    let mut target = if raw_target.is_ascii() {
        if max_uri_size > 0 && raw_target.len() > max_uri_size {
            return Err(ERR_PROTOCOL_ERROR);
        }
        raw_head.extend_from_slice(method.as_bytes());
        raw_head.push(b' ');
        raw_head.extend_from_slice(raw_target.as_bytes());
        raw_head.extend_from_slice(b" HTTP/2.0\r\n");
        raw_target
    } else {
        let raw_target_bytes: Vec<u8> = raw_target.chars().map(|c| c as u8).collect();
        if max_uri_size > 0 && raw_target_bytes.len() > max_uri_size {
            return Err(ERR_PROTOCOL_ERROR);
        }
        raw_head.extend_from_slice(method.as_bytes());
        raw_head.push(b' ');
        raw_head.extend_from_slice(&raw_target_bytes);
        raw_head.extend_from_slice(b" HTTP/2.0\r\n");
        String::from_utf8(raw_target_bytes).map_err(|_| ERR_PROTOCOL_ERROR)?
    };

    let effective_host = authority.or(host_hdr);
    if let Some(ref h) = effective_host {
        raw_head.extend_from_slice(b"host: ");
        push_latin1(&mut raw_head, h);
        raw_head.extend_from_slice(b"\r\n");
    }
    if let Some(ref proto) = protocol {
        raw_head.extend_from_slice(b":protocol: ");
        push_latin1(&mut raw_head, proto);
        raw_head.extend_from_slice(b"\r\n");
    }
    for (k, v) in headers.iter() {
        if k.starts_with(':') || k == "host" || k == "cookie" {
            continue;
        }
        push_latin1(&mut raw_head, k);
        raw_head.extend_from_slice(b": ");
        push_latin1(&mut raw_head, v);
        raw_head.extend_from_slice(b"\r\n");
    }
    if has_cookie {
        raw_head.extend_from_slice(b"cookie: ");
        let mut first = true;
        for (k, v) in headers.iter() {
            if k == "cookie" {
                if !first {
                    raw_head.extend_from_slice(b"; ");
                }
                first = false;
                push_latin1(&mut raw_head, v);
            }
        }
        raw_head.extend_from_slice(b"\r\n");
    }
    raw_head.extend_from_slice(b"\r\n");

    let (path, query) = match target.find('?') {
        Some(idx) => {
            let query = target[idx + 1..].to_owned();
            target.truncate(idx);
            (target, query)
        }
        None => (target, String::new()),
    };
    let host_valid = effective_host.as_deref().is_none_or(is_valid_host);
    let effective_host = effective_host.and_then(latin1_to_utf8_owned);
    let content_type = content_type_idx
        .map(|i| std::mem::take(&mut headers[i].1))
        .and_then(latin1_to_utf8_owned);
    let protocol = protocol.and_then(latin1_to_utf8_owned);

    Ok(H2Request {
        stream_id: 0,
        method,
        method_idx: 7,
        path,
        query,
        host: effective_host,
        host_valid,
        content_type,
        raw_head,
        body: Vec::new(),
        trailers: Vec::new(),
        over_max_body: false,
        protocol,
        declared_content_length,
        priority,
        expect_continue,
    })
}

pub(crate) fn append_trailers(
    stream: &mut PartialStream,
    headers: &mut [(String, String)],
) -> Result<(), u32> {
    validate_trailers(headers)?;
    stream.trailers.reserve(headers.len());
    for (k, v) in headers.iter_mut() {
        stream.trailers.push((std::mem::take(k), std::mem::take(v)));
    }
    Ok(())
}

pub(crate) fn validate_content_length(stream: &PartialStream) -> Result<(), u32> {
    if stream.over_max_body {
        return Ok(());
    }
    if let Some(declared) = stream.declared_content_length {
        if declared != stream.body.len() as u64 {
            return Err(ERR_PROTOCOL_ERROR);
        }
    }
    Ok(())
}

pub(crate) fn into_h2_request(stream_id: u32, mut req: PartialStream) -> H2Request {
    req.stream_id = stream_id;
    req.method_idx = match req.method.as_str() {
        "GET" => 0,
        "POST" => 1,
        "PUT" => 2,
        "DELETE" => 3,
        "PATCH" => 4,
        "HEAD" => 5,
        "OPTIONS" => 6,
        _ => 7,
    };
    req
}

pub(crate) fn strip_padding(payload: &[u8], flags: u8) -> Result<&[u8], u32> {
    if (flags & FLAG_PADDED) == 0 {
        return Ok(payload);
    }
    let Some((&pad_len, rest)) = payload.split_first() else {
        return Err(ERR_FRAME_SIZE_ERROR);
    };
    let pad = pad_len as usize;
    if pad > rest.len() {
        return Err(ERR_PROTOCOL_ERROR);
    }
    Ok(&rest[..rest.len() - pad])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request_with(extra: (&str, &str)) -> Vec<(String, String)> {
        vec![
            (":method".to_owned(), "GET".to_owned()),
            (":scheme".to_owned(), "https".to_owned()),
            (":path".to_owned(), "/".to_owned()),
            (extra.0.to_owned(), extra.1.to_owned()),
        ]
    }

    #[test]
    fn uppercase_or_malformed_field_names_are_rejected_not_normalized() {
        for bad in ["Content-Length", "x y", "x:y", "", "caf\u{e9}", "x\"y"] {
            let mut headers = request_with((bad, "1"));
            assert!(
                build_partial_stream(&mut headers, 1024).is_err(),
                "{bad:?} must be refused"
            );
        }
        let mut ok = request_with(("x-token_1.~", "1"));
        assert!(build_partial_stream(&mut ok, 1024).is_ok());
    }

    #[test]
    fn the_target_must_be_a_clean_origin_form_authority_or_asterisk() {
        let with = |method: &str, path: &str| {
            let mut headers = vec![
                (":method".to_owned(), method.to_owned()),
                (":scheme".to_owned(), "https".to_owned()),
                (":path".to_owned(), path.to_owned()),
            ];
            build_partial_stream(&mut headers, 1024)
        };
        for bad in [
            "/a\tb",
            "/a b",
            "/a\u{7f}b",
            "/a#frag",
            "not-origin-form",
            "*",
            "/a\nb",
        ] {
            assert!(with("GET", bad).is_err(), "{bad:?} must be refused");
        }
        // The octets of a UTF-8 "e acute" (C3 A9), as HPACK hands them over.
        for good in ["/", "/ok?q=1&r=%20", "/caf\u{c3}\u{a9}"] {
            assert!(with("GET", good).is_ok(), "{good:?} must be accepted");
        }
        assert!(with("OPTIONS", "*").is_ok());

        let mut extended = vec![
            (":method".to_owned(), "CONNECT".to_owned()),
            (":protocol".to_owned(), "websocket".to_owned()),
            (":scheme".to_owned(), "https".to_owned()),
            (":authority".to_owned(), "example.test".to_owned()),
            (":path".to_owned(), "/chat".to_owned()),
        ];
        assert!(build_partial_stream(&mut extended, 1024).is_ok());
        let mut plain = vec![
            (":method".to_owned(), "CONNECT".to_owned()),
            (":authority".to_owned(), "example.test:443".to_owned()),
        ];
        assert!(build_partial_stream(&mut plain, 1024).is_ok());
    }

    #[test]
    fn a_method_must_be_a_token_but_extension_methods_stay_valid() {
        let with_method = |m: &str| {
            let mut headers = request_with(("x-a", "1"));
            headers[0].1 = m.to_owned();
            build_partial_stream(&mut headers, 1024)
        };
        for bad in ["G ET", "GE\tT", "G(ET)", "G@T", ""] {
            assert!(with_method(bad).is_err(), "{bad:?} must be refused");
        }
        for good in ["GET", "PURGE", "M-SEARCH", "X.custom_1"] {
            assert!(with_method(good).is_ok(), "{good:?} must be accepted");
        }
    }

    #[test]
    fn trailers_restrict_te_to_the_trailers_value() {
        let te = |v: &str| vec![("te".to_owned(), v.to_owned())];
        assert!(validate_trailers(&te("gzip")).is_err());
        assert!(validate_trailers(&te("trailers, gzip")).is_err());
        assert!(validate_trailers(&te("trailers")).is_ok());
    }

    #[test]
    fn trailers_with_uppercase_or_malformed_names_are_rejected() {
        let bad = vec![("Content-Length".to_owned(), "1".to_owned())];
        assert!(validate_trailers(&bad).is_err());
        let good = vec![("x-trailer".to_owned(), "1".to_owned())];
        assert!(validate_trailers(&good).is_ok());
    }

    #[test]
    fn field_values_with_edge_whitespace_are_rejected_in_headers_and_trailers() {
        for v in [" value", "value ", "value\t", "\tvalue", " "] {
            let t = vec![("x-t".to_owned(), v.to_owned())];
            assert!(validate_trailers(&t).is_err(), "trailer {v:?}");
            let mut h = vec![
                (":method".to_owned(), "GET".to_owned()),
                (":path".to_owned(), "/".to_owned()),
                ("x-h".to_owned(), v.to_owned()),
            ];
            assert!(build_partial_stream(&mut h, 1024).is_err(), "header {v:?}");
        }
        for v in ["", "a b", "a\tb"] {
            let t = vec![("x-t".to_owned(), v.to_owned())];
            assert!(validate_trailers(&t).is_ok(), "trailer {v:?}");
        }
    }

    #[test]
    fn connection_specific_trailers_are_rejected() {
        for name in [
            "connection",
            "keep-alive",
            "proxy-connection",
            "transfer-encoding",
            "upgrade",
        ] {
            let bad = vec![(name.to_owned(), "x".to_owned())];
            assert!(validate_trailers(&bad).is_err(), "{name}");
        }
    }

    fn latin1(bytes: &[u8]) -> String {
        bytes.iter().map(|&b| char::from(b)).collect()
    }

    #[test]
    fn non_ascii_octets_survive_into_the_head_and_the_path() {
        let mut headers = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":scheme".to_owned(), "http".to_owned()),
            (":path".to_owned(), latin1("/caf\u{e9}?q=\u{e9}".as_bytes())),
            ("x-name".to_owned(), latin1(&[b'J', 0xc3, 0xa9])),
        ];
        let partial = build_partial_stream(&mut headers, 0).expect("valid request");
        assert_eq!(partial.path, "/caf\u{e9}");
        assert_eq!(partial.query, "q=\u{e9}");
        assert!(partial
            .raw_head
            .windows(5)
            .any(|w| w == [b'J', 0xc3, 0xa9, b'\r', b'\n']));
    }

    #[test]
    fn a_path_that_is_not_utf8_is_a_protocol_error() {
        let mut headers = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":scheme".to_owned(), "http".to_owned()),
            (":path".to_owned(), latin1(&[b'/', 0xff, 0xfe])),
        ];
        assert_eq!(
            build_partial_stream(&mut headers, 0).err(),
            Some(ERR_PROTOCOL_ERROR)
        );
    }

    #[test]
    fn rejects_crlf_and_nul_in_headers_and_pseudoheaders() {
        let mut bad = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":scheme".to_owned(), "http".to_owned()),
            (":path".to_owned(), "/".to_owned()),
            ("x-note".to_owned(), "ok\r\nx-extra: yes".to_owned()),
        ];
        assert_eq!(
            build_partial_stream(&mut bad, 0).err(),
            Some(ERR_PROTOCOL_ERROR)
        );

        let mut bad_nul = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":scheme".to_owned(), "http".to_owned()),
            (":path".to_owned(), "/a\0b".to_owned()),
        ];
        assert_eq!(
            build_partial_stream(&mut bad_nul, 0).err(),
            Some(ERR_PROTOCOL_ERROR)
        );
    }

    #[test]
    fn joins_multiple_cookie_headers_and_enforces_max_uri_size() {
        let mut headers = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":scheme".to_owned(), "http".to_owned()),
            (":path".to_owned(), "/1234".to_owned()),
            ("cookie".to_owned(), "a=1".to_owned()),
            ("cookie".to_owned(), "b=2".to_owned()),
        ];
        let partial = build_partial_stream(&mut headers, 5).expect("fits max_uri_size");
        let head = String::from_utf8(partial.raw_head).expect("utf8 head");
        assert!(head.contains("cookie: a=1; b=2\r\n"));

        let mut headers2 = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":scheme".to_owned(), "http".to_owned()),
            (":path".to_owned(), "/1234".to_owned()),
            ("cookie".to_owned(), "a=1".to_owned()),
            ("cookie".to_owned(), "b=2".to_owned()),
        ];
        assert_eq!(
            build_partial_stream(&mut headers2, 4).err(),
            Some(ERR_PROTOCOL_ERROR)
        );
    }

    #[test]
    fn retains_and_validates_content_length() {
        let mut headers = vec![
            (":method".to_owned(), "POST".to_owned()),
            (":scheme".to_owned(), "http".to_owned()),
            (":path".to_owned(), "/".to_owned()),
            ("content-length".to_owned(), "1".to_owned()),
        ];
        let partial = build_partial_stream(&mut headers, 0).expect("valid header");
        assert_eq!(partial.declared_content_length, Some(1));
        assert_eq!(validate_content_length(&partial), Err(ERR_PROTOCOL_ERROR));
    }

    #[test]
    fn joins_three_duplicate_cookies_including_non_ascii_without_extra_cookie_lines() {
        let mut headers = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":scheme".to_owned(), "http".to_owned()),
            (":path".to_owned(), "/items".to_owned()),
            ("cookie".to_owned(), "a=1".to_owned()),
            ("x-custom".to_owned(), latin1(b"caf\xE9")),
            ("cookie".to_owned(), "b=2".to_owned()),
            ("cookie".to_owned(), latin1(b"c=\xE9")),
        ];
        let partial = build_partial_stream(&mut headers, 0).expect("valid request");
        assert!(partial
            .raw_head
            .windows(b"cookie: a=1; b=2; c=\xE9\r\n".len())
            .any(|w| w == b"cookie: a=1; b=2; c=\xE9\r\n"));
        assert!(partial
            .raw_head
            .windows(b"x-custom: caf\xE9\r\n".len())
            .any(|w| w == b"x-custom: caf\xE9\r\n"));
        let cookie_headers = partial
            .raw_head
            .windows(b"cookie: ".len())
            .filter(|w| *w == b"cookie: ")
            .count();
        assert_eq!(cookie_headers, 1);
    }

    #[test]
    fn extended_connect_websocket_preserves_protocol_and_requires_scheme_and_path() {
        let mut headers = vec![
            (":method".to_owned(), "CONNECT".to_owned()),
            (":protocol".to_owned(), "websocket".to_owned()),
            (":scheme".to_owned(), "https".to_owned()),
            (":authority".to_owned(), "example.com".to_owned()),
            (":path".to_owned(), "/chat".to_owned()),
            ("sec-websocket-version".to_owned(), "13".to_owned()),
        ];
        let partial = build_partial_stream(&mut headers, 1024).expect("valid RFC 8441 request");
        assert_eq!(partial.method, "CONNECT");
        assert_eq!(partial.protocol.as_deref(), Some("websocket"));
        assert_eq!(partial.path, "/chat");
        let head = String::from_utf8(partial.raw_head).expect("utf8 head");
        assert!(head.contains(":protocol: websocket\r\n"));
        assert!(head.contains("sec-websocket-version: 13\r\n"));

        let mut missing_scheme = vec![
            (":method".to_owned(), "CONNECT".to_owned()),
            (":protocol".to_owned(), "websocket".to_owned()),
            (":authority".to_owned(), "example.com".to_owned()),
            (":path".to_owned(), "/chat".to_owned()),
        ];
        assert_eq!(
            build_partial_stream(&mut missing_scheme, 1024).err(),
            Some(ERR_PROTOCOL_ERROR)
        );

        let mut missing_path = vec![
            (":method".to_owned(), "CONNECT".to_owned()),
            (":protocol".to_owned(), "websocket".to_owned()),
            (":scheme".to_owned(), "https".to_owned()),
            (":authority".to_owned(), "example.com".to_owned()),
        ];
        assert_eq!(
            build_partial_stream(&mut missing_path, 1024).err(),
            Some(ERR_PROTOCOL_ERROR)
        );
    }
}
