//! RFC 9110 / RFC 9112 request-smuggling guards and zero-alloc syntax validators.

/// Trim optional HTTP whitespace (SP / HTAB only, RFC 9110 §5.6.3).
#[inline]
pub fn trim_ows(mut bytes: &[u8]) -> &[u8] {
    while let [b' ' | b'\t', rest @ ..] = bytes {
        bytes = rest;
    }
    while let [rest @ .., b' ' | b'\t'] = bytes {
        bytes = rest;
    }
    bytes
}

/// Map standard HTTP method names to their 3-bit ABI index (`7` = custom).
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

/// Whether every line feed in a parsed request head follows a carriage return (RFC 9112 §2.2).
/// Prevents bare-LF request-smuggling discrepancies behind proxies without rescanning bytes.
#[inline]
pub fn lines_end_in_crlf(head: &[u8], method: &str, headers: &[httparse::Header<'_>]) -> bool {
    let offset = |part: &str| part.as_ptr() as usize - head.as_ptr() as usize;
    head.ends_with(b"\r\n\r\n")
        && head[..offset(method)].chunks(2).all(|line| line == b"\r\n")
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
            .and_then(|h| h.strip_suffix(']'))
            .is_some_and(|h| h.parse::<std::net::Ipv6Addr>().is_ok())
    } else {
        !host.contains(':') && !host.contains('[') && !host.contains(']')
    }
}

/// RFC 9112 3.2.2: for an absolute-form target (`http://host/path?query`) return
/// `(authority, origin_form_path)`. `None` when the target is not absolute-form or its authority
/// is not a plain host.
#[inline]
pub fn absolute_form_parts<'a>(method: &str, target: &'a str) -> Option<(&'a str, &'a str)> {
    if method == "CONNECT" || target.starts_with('/') {
        return None;
    }
    let bytes = target.as_bytes();
    let rest = if bytes.len() > 7 && bytes[..7].eq_ignore_ascii_case(b"http://") {
        &target[7..]
    } else if bytes.len() > 8 && bytes[..8].eq_ignore_ascii_case(b"https://") {
        &target[8..]
    } else {
        return None;
    };
    let split = rest.find(['/', '?', '#'])?;
    let (authority, path) = rest.split_at(split);
    if !path.starts_with('/') || authority.contains('@') || !is_valid_host(authority) {
        return None;
    }
    Some((authority, path))
}

/// RFC 9112 3.2.2: for an absolute-form target (`http://host/path?query`) return the origin-form
/// remainder. `None` when the target is not absolute-form or its authority is not a plain host.
#[inline]
pub fn absolute_form_path<'a>(method: &str, target: &'a str) -> Option<&'a str> {
    absolute_form_parts(method, target).map(|(_, path)| path)
}

/// Validate request-target form against the method (origin-form, asterisk-form, authority-form).
#[inline]
pub fn is_routable_target(method: &str, target: &str) -> bool {
    if method == "CONNECT" {
        return is_authority_target(target);
    }
    if target.starts_with('/') {
        return true;
    }
    if method == "OPTIONS" && target == "*" {
        return true;
    }
    false
}

/// Bytes a request-target never carries: controls, SP and the fragment delimiter (RFC 9112 3.2).
/// HTTP/1's parser rejects them already; HTTP/2 has no such parser, so it asks here.
#[inline]
pub fn has_forbidden_target_byte(target: &str) -> bool {
    target.bytes().any(|b| b <= b' ' || b == 0x7f || b == b'#')
}

/// `is_routable_target` for a target no HTTP/1 parser has looked at.
#[inline]
pub fn is_valid_request_target(method: &str, target: &str) -> bool {
    is_routable_target(method, target) && !has_forbidden_target_byte(target)
}

/// Fast RFC 9110 `Host` syntax check. Guaranteed to return `true` only for pure ASCII values.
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
        if host[1..1 + end].parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        let suffix = &bytes[2 + end..];
        return suffix.is_empty() || (suffix[0] == b':' && is_valid_port_bytes(&suffix[1..]));
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_') {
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

/// Parse an unsigned decimal integer surrounded by optional SP/HTAB.
#[inline]
pub fn parse_trimmed_u64(raw: &str) -> Option<u64> {
    let bytes = trim_ows(raw.as_bytes());
    if bytes.is_empty() {
        return None;
    }
    let mut acc = 0u64;
    for &b in bytes {
        if !b.is_ascii_digit() {
            return None;
        }
        acc = acc.checked_mul(10)?.checked_add(u64::from(b - b'0'))?;
    }
    Some(acc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_validator_accepts_valid_and_rejects_delimiters() {
        assert!(is_valid_host("localhost"));
        assert!(is_valid_host("LOCALHOST:08080"));
        assert!(is_valid_host("[::1]:3000"));
        assert!(!is_valid_host(""));
        assert!(!is_valid_host("host-a/admin"));
        assert!(!is_valid_host("user@host-a"));
        assert!(!is_valid_host("host:99999"));
    }

    #[test]
    fn trimmed_u64_rejects_signs_and_overflow() {
        assert_eq!(parse_trimmed_u64(" 42\t"), Some(42));
        assert_eq!(parse_trimmed_u64("0"), Some(0));
        assert_eq!(parse_trimmed_u64("-1"), None);
        assert_eq!(parse_trimmed_u64("+1"), None);
        assert_eq!(parse_trimmed_u64(""), None);
    }
}
