//! Incremental HTTP/1.1 chunked transfer-coding decoder (RFC 9112 §7.1).

/// Maximum length of a single chunk-size line (size + extensions) to bound DoS framing.
const MAX_CHUNK_LINE: usize = 4096;

/// Incremental resume state for partially received chunked or fixed bodies.
#[derive(Default, Clone, Debug)]
pub struct ChunkResume {
    pub(crate) fixed_total: Option<usize>,
    pub(crate) chunked_head_len: Option<usize>,
    pub(crate) pos: usize,
    pub(crate) decoded: Vec<u8>,
    pub(crate) over_limit: bool,
}

impl ChunkResume {
    #[inline]
    pub fn is_active(&self) -> bool {
        self.fixed_total.is_some() || self.chunked_head_len.is_some()
    }
}

pub(crate) enum ChunkedStatus {
    Incomplete,
    Complete {
        consumed: usize,
        body: Vec<u8>,
        over_limit: bool,
    },
    Malformed,
}

/// Incrementally decode chunked framing starting at `buf[resume.pos..]`.
pub(crate) fn decode_chunked(
    buf: &[u8],
    hard_cap: usize,
    framing_cap: usize,
    resume: &mut ChunkResume,
) -> ChunkedStatus {
    let mut pos = resume.pos;
    loop {
        let rest = &buf[pos..];
        let Some(crlf) = find_crlf(rest) else {
            if rest.len() > MAX_CHUNK_LINE || buf.len() > framing_cap {
                return ChunkedStatus::Malformed;
            }
            resume.pos = pos;
            return ChunkedStatus::Incomplete;
        };
        if crlf > MAX_CHUNK_LINE {
            return ChunkedStatus::Malformed;
        }
        let line = &rest[..crlf];
        let size_part = match memchr::memchr(b';', line) {
            Some(semi) => &line[..semi],
            None => line,
        };
        let Some(chunk_len) = parse_hex_size(size_part) else {
            return ChunkedStatus::Malformed;
        };
        let data_start = pos + crlf + 2;
        if chunk_len == 0 {
            // Expect terminating CRLF (or trailers ending in CRLFCRLF).
            let tail = &buf[data_start..];
            if tail.len() < 2 {
                resume.pos = pos;
                return ChunkedStatus::Incomplete;
            }
            if tail.starts_with(b"\r\n") {
                let consumed = data_start + 2;
                let body = std::mem::take(&mut resume.decoded);
                let over_limit = resume.over_limit;
                *resume = ChunkResume::default();
                return ChunkedStatus::Complete {
                    consumed,
                    body,
                    over_limit,
                };
            }
            // Trailers present: scan for `\r\n\r\n`.
            let Some(end_trailers) = find_crlf_crlf(tail) else {
                if tail.len() > MAX_CHUNK_LINE * 4 {
                    return ChunkedStatus::Malformed;
                }
                resume.pos = pos;
                return ChunkedStatus::Incomplete;
            };
            let consumed = data_start + end_trailers + 4;
            let body = std::mem::take(&mut resume.decoded);
            let over_limit = resume.over_limit;
            *resume = ChunkResume::default();
            return ChunkedStatus::Complete {
                consumed,
                body,
                over_limit,
            };
        }

        let Some(data_end) = data_start.checked_add(chunk_len) else {
            return ChunkedStatus::Malformed;
        };
        let Some(after_crlf) = data_end.checked_add(2) else {
            return ChunkedStatus::Malformed;
        };
        if buf.len() < after_crlf {
            if after_crlf > framing_cap {
                return ChunkedStatus::Malformed;
            }
            resume.pos = pos;
            return ChunkedStatus::Incomplete;
        }
        if &buf[data_end..after_crlf] != b"\r\n" {
            return ChunkedStatus::Malformed;
        }
        if !resume.over_limit {
            if resume.decoded.len().saturating_add(chunk_len) > hard_cap {
                resume.over_limit = true;
                resume.decoded.clear();
            } else {
                resume.decoded.extend_from_slice(&buf[data_start..data_end]);
            }
        }
        pos = after_crlf;
    }
}

#[inline]
fn find_crlf(buf: &[u8]) -> Option<usize> {
    let mut i = 0;
    while let Some(rel) = memchr::memchr(b'\r', &buf[i..]) {
        let pos = i + rel;
        if pos + 1 < buf.len() && buf[pos + 1] == b'\n' {
            return Some(pos);
        }
        i = pos + 1;
    }
    None
}

#[inline]
fn find_crlf_crlf(buf: &[u8]) -> Option<usize> {
    let mut i = 0;
    while let Some(rel) = memchr::memchr(b'\r', &buf[i..]) {
        let pos = i + rel;
        if pos + 3 < buf.len() && &buf[pos..pos + 4] == b"\r\n\r\n" {
            return Some(pos);
        }
        i = pos + 1;
    }
    None
}

#[inline]
fn parse_hex_size(raw: &[u8]) -> Option<usize> {
    let trimmed = super::smuggling::trim_ows(raw);
    if trimmed.is_empty() || trimmed.len() > 16 {
        return None;
    }
    let mut acc = 0usize;
    for &b in trimmed {
        let digit = match b {
            b'0'..=b'9' => (b - b'0') as usize,
            b'a'..=b'f' => (b - b'a' + 10) as usize,
            b'A'..=b'F' => (b - b'A' + 10) as usize,
            _ => return None,
        };
        acc = acc.checked_mul(16)?.checked_add(digit)?;
    }
    Some(acc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_incremental_chunks_and_rejects_bad_hex() {
        let mut r = ChunkResume::default();
        let data = b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        assert!(matches!(
            decode_chunked(&data[..7], 1024, 4096, &mut r),
            ChunkedStatus::Incomplete
        ));
        match decode_chunked(data, 1024, 4096, &mut r) {
            ChunkedStatus::Complete {
                consumed,
                body,
                over_limit,
            } => {
                assert_eq!(consumed, data.len());
                assert_eq!(body, b"hello world");
                assert!(!over_limit);
            }
            _ => panic!("expected complete chunked body"),
        }

        let mut bad = ChunkResume::default();
        assert!(matches!(
            decode_chunked(b"ZZZ\r\nabc\r\n0\r\n\r\n", 1024, 4096, &mut bad),
            ChunkedStatus::Malformed
        ));
    }
}
