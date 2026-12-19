//! HTTP/2 stream request assembly and response encoding helpers.

use crate::h1::is_valid_host;

use super::frame::{ERR_FRAME_SIZE_ERROR, ERR_PROTOCOL_ERROR, FLAG_PADDED};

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
}

#[derive(Debug)]
// nifra-allow(unjustifiedAllow): H2Event::Request is the dominant variant; boxing adds a heap alloc per request.
#[allow(clippy::large_enum_variant)]
pub enum H2Event {
    Request(H2Request),
    ConnectData(u32, Vec<u8>),
    ConnectClose(u32),
    Reset(u32),
}

pub(crate) type PartialStream = H2Request;

/// Original octets of a decoded HPACK string (decoding maps every octet to the `char` of the same value).
fn latin1_bytes(s: &str) -> Vec<u8> {
    s.chars().map(|c| c as u8).collect()
}

/// The octets of `s` as UTF-8 text, or `None` when they are not valid UTF-8.
fn latin1_to_utf8(s: &str) -> Option<String> {
    String::from_utf8(latin1_bytes(s)).ok()
}

fn has_field_delimiter(s: &str) -> bool {
    s.bytes().any(|b| matches!(b, b'\r' | b'\n' | b'\0'))
        || s.chars().any(|c| matches!(c, '\r' | '\n' | '\0'))
}

pub(crate) fn build_partial_stream(
    headers: &[(String, String)],
    max_uri_size: usize,
) -> Result<PartialStream, u32> {
    let mut method = String::new();
    let mut raw_target = String::new();
    let mut authority: Option<String> = None;
    let mut protocol: Option<String> = None;
    let mut host_hdr: Option<String> = None;
    let mut content_type: Option<String> = None;
    let mut declared_content_length: Option<u64> = None;
    let mut cookies: Vec<String> = Vec::new();
    let mut raw_head = Vec::with_capacity(256);

    for (k, v) in headers {
        if has_field_delimiter(k) || has_field_delimiter(v) {
            return Err(ERR_PROTOCOL_ERROR);
        }
        match k.as_str() {
            ":method" => method = v.clone(),
            ":path" => raw_target = v.clone(),
            ":authority" => authority = Some(v.clone()),
            ":protocol" => protocol = Some(v.clone()),
            ":scheme" => {}
            _ if k.starts_with(':') => return Err(ERR_PROTOCOL_ERROR),
            _ => {
                if k == "host" {
                    host_hdr = Some(v.clone());
                } else if k == "content-type" {
                    content_type = Some(v.clone());
                } else if k == "cookie" {
                    cookies.push(v.clone());
                } else if k == "content-length" {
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
            }
        }
    }
    let is_connect = method == "CONNECT";
    if method.is_empty() {
        return Err(ERR_PROTOCOL_ERROR);
    }
    if protocol.is_some() && !is_connect {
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

    let raw_target_bytes = latin1_bytes(&raw_target);
    if max_uri_size > 0 && raw_target_bytes.len() > max_uri_size {
        return Err(ERR_PROTOCOL_ERROR);
    }

    // Synthesize an HTTP/1.1-compatible raw_head (original octets) for `getHeader`/`getHeaders`.
    raw_head.extend_from_slice(method.as_bytes());
    raw_head.push(b' ');
    raw_head.extend_from_slice(&raw_target_bytes);
    raw_head.extend_from_slice(b" HTTP/2.0\r\n");
    let effective_host = authority.or(host_hdr);
    if let Some(ref h) = effective_host {
        raw_head.extend_from_slice(b"host: ");
        raw_head.extend_from_slice(&latin1_bytes(h));
        raw_head.extend_from_slice(b"\r\n");
    }
    if let Some(ref proto) = protocol {
        raw_head.extend_from_slice(b":protocol: ");
        raw_head.extend_from_slice(&latin1_bytes(proto));
        raw_head.extend_from_slice(b"\r\n");
    }
    for (k, v) in headers {
        if k.starts_with(':') || k == "host" || k == "cookie" {
            continue;
        }
        raw_head.extend_from_slice(&latin1_bytes(k));
        raw_head.extend_from_slice(b": ");
        raw_head.extend_from_slice(&latin1_bytes(v));
        raw_head.extend_from_slice(b"\r\n");
    }
    if !cookies.is_empty() {
        raw_head.extend_from_slice(b"cookie: ");
        for (i, c) in cookies.iter().enumerate() {
            if i > 0 {
                raw_head.extend_from_slice(b"; ");
            }
            raw_head.extend_from_slice(&latin1_bytes(c));
        }
        raw_head.extend_from_slice(b"\r\n");
    }
    raw_head.extend_from_slice(b"\r\n");

    let target = String::from_utf8(raw_target_bytes).map_err(|_| ERR_PROTOCOL_ERROR)?;
    let (path, query) = match target.find('?') {
        Some(idx) => (target[..idx].to_owned(), target[idx + 1..].to_owned()),
        None => (target, String::new()),
    };
    let host_valid = effective_host.as_deref().is_none_or(is_valid_host);
    let effective_host = effective_host.and_then(|h| latin1_to_utf8(&h));
    let content_type = content_type.and_then(|ct| latin1_to_utf8(&ct));
    let protocol = protocol.and_then(|p| latin1_to_utf8(&p));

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
    })
}

pub(crate) fn append_trailers(
    stream: &mut PartialStream,
    headers: &[(String, String)],
) -> Result<(), u32> {
    for (k, v) in headers {
        if k.starts_with(':') || has_field_delimiter(k) || has_field_delimiter(v) {
            return Err(ERR_PROTOCOL_ERROR);
        }
        let name = latin1_to_utf8(k).ok_or(ERR_PROTOCOL_ERROR)?;
        let value = latin1_to_utf8(v).ok_or(ERR_PROTOCOL_ERROR)?;
        stream.trailers.push((name, value));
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

    fn latin1(bytes: &[u8]) -> String {
        bytes.iter().map(|&b| char::from(b)).collect()
    }

    #[test]
    fn non_ascii_octets_survive_into_the_head_and_the_path() {
        let headers = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":path".to_owned(), latin1("/caf\u{e9}?q=\u{e9}".as_bytes())),
            ("x-name".to_owned(), latin1(&[b'J', 0xc3, 0xa9])),
        ];
        let partial = build_partial_stream(&headers, 0).expect("valid request");
        assert_eq!(partial.path, "/caf\u{e9}");
        assert_eq!(partial.query, "q=\u{e9}");
        assert!(partial
            .raw_head
            .windows(5)
            .any(|w| w == [b'J', 0xc3, 0xa9, b'\r', b'\n']));
    }

    #[test]
    fn a_path_that_is_not_utf8_is_a_protocol_error() {
        let headers = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":path".to_owned(), latin1(&[b'/', 0xff, 0xfe])),
        ];
        assert_eq!(
            build_partial_stream(&headers, 0).err(),
            Some(ERR_PROTOCOL_ERROR)
        );
    }

    #[test]
    fn rejects_crlf_and_nul_in_headers_and_pseudoheaders() {
        let bad = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":path".to_owned(), "/".to_owned()),
            ("x-note".to_owned(), "ok\r\nx-extra: yes".to_owned()),
        ];
        assert_eq!(
            build_partial_stream(&bad, 0).err(),
            Some(ERR_PROTOCOL_ERROR)
        );

        let bad_nul = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":path".to_owned(), "/a\0b".to_owned()),
        ];
        assert_eq!(
            build_partial_stream(&bad_nul, 0).err(),
            Some(ERR_PROTOCOL_ERROR)
        );
    }

    #[test]
    fn joins_multiple_cookie_headers_and_enforces_max_uri_size() {
        let headers = vec![
            (":method".to_owned(), "GET".to_owned()),
            (":path".to_owned(), "/1234".to_owned()),
            ("cookie".to_owned(), "a=1".to_owned()),
            ("cookie".to_owned(), "b=2".to_owned()),
        ];
        let partial = build_partial_stream(&headers, 5).expect("fits max_uri_size");
        let head = String::from_utf8(partial.raw_head).expect("utf8 head");
        assert!(head.contains("cookie: a=1; b=2\r\n"));
        assert_eq!(
            build_partial_stream(&headers, 4).err(),
            Some(ERR_PROTOCOL_ERROR)
        );
    }

    #[test]
    fn retains_and_validates_content_length() {
        let headers = vec![
            (":method".to_owned(), "POST".to_owned()),
            (":path".to_owned(), "/".to_owned()),
            ("content-length".to_owned(), "1".to_owned()),
        ];
        let partial = build_partial_stream(&headers, 0).expect("valid header");
        assert_eq!(partial.declared_content_length, Some(1));
        assert_eq!(validate_content_length(&partial), Err(ERR_PROTOCOL_ERROR));
    }
}
