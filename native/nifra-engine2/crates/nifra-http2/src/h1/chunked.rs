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
    pub(crate) expect_continue_sent: bool,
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
            let line_len = rest
                .len()
                .saturating_sub(usize::from(rest.ends_with(b"\r")));
            if line_len > MAX_CHUNK_LINE || buf.len() > framing_cap {
                return ChunkedStatus::Malformed;
            }
            resume.pos = pos;
            return ChunkedStatus::Incomplete;
        };
        if crlf > MAX_CHUNK_LINE {
            return ChunkedStatus::Malformed;
        }
        let Some(chunk_len) = parse_size_line(&rest[..crlf]) else {
            return ChunkedStatus::Malformed;
        };
        let data_start = pos + crlf + 2;
        if chunk_len == 0 {
            // Expect terminating CRLF (or trailers ending in CRLFCRLF).
            let tail = &buf[data_start..];
            if tail.len() < 2 {
                if buf.len() > framing_cap {
                    return ChunkedStatus::Malformed;
                }
                resume.pos = pos;
                return ChunkedStatus::Incomplete;
            }
            let consumed = if tail.starts_with(b"\r\n") {
                data_start + 2
            } else {
                // Trailers present: scan for `\r\n\r\n`.
                let Some(end_trailers) = find_crlf_crlf(tail) else {
                    if tail.len() > MAX_CHUNK_LINE * 4 || buf.len() > framing_cap {
                        return ChunkedStatus::Malformed;
                    }
                    resume.pos = pos;
                    return ChunkedStatus::Incomplete;
                };
                if end_trailers + 4 > MAX_CHUNK_LINE * 4 {
                    return ChunkedStatus::Malformed;
                }
                data_start + end_trailers + 4
            };
            // Only this request's bytes count: pipelined input after it is not framing.
            if consumed > framing_cap {
                return ChunkedStatus::Malformed;
            }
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
        if after_crlf > framing_cap {
            return ChunkedStatus::Malformed;
        }
        if buf.len() < after_crlf {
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

/// A chunk-size line ends at the first CRLF, so a CR or LF left inside it is a bare line break in
/// the extensions (RFC 9112 §7.1.1): reject it before the extensions are discarded.
#[inline]
fn parse_size_line(line: &[u8]) -> Option<usize> {
    if memchr::memchr2(b'\r', b'\n', line).is_some() {
        return None;
    }
    let size_part = memchr::memchr(b';', line).map_or(line, |i| &line[..i]);
    parse_hex_size(size_part)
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

#[derive(Clone, Copy, Debug)]
enum StreamChunkPhase {
    SizeLine,
    Data(usize),
    DataCrlf,
    Trailers,
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamChunkStep {
    NeedMore,
    Done,
    Malformed,
}

/// Incremental zero-buffering chunked decoder for streaming request bodies.
#[derive(Clone, Debug)]
pub struct StreamChunkDecoder {
    phase: StreamChunkPhase,
}

impl Default for StreamChunkDecoder {
    fn default() -> Self {
        Self {
            phase: StreamChunkPhase::SizeLine,
        }
    }
}

impl StreamChunkDecoder {
    pub fn feed(&mut self, buf: &[u8], out: &mut Vec<u8>) -> (usize, StreamChunkStep) {
        let mut pos = 0usize;
        loop {
            let rest = &buf[pos..];
            match self.phase {
                StreamChunkPhase::SizeLine => {
                    let Some(crlf) = find_crlf(rest) else {
                        let line_len = rest
                            .len()
                            .saturating_sub(usize::from(rest.ends_with(b"\r")));
                        return if line_len > MAX_CHUNK_LINE {
                            (pos, StreamChunkStep::Malformed)
                        } else {
                            (pos, StreamChunkStep::NeedMore)
                        };
                    };
                    if crlf > MAX_CHUNK_LINE {
                        return (pos, StreamChunkStep::Malformed);
                    }
                    let Some(len) = parse_size_line(&rest[..crlf]) else {
                        return (pos, StreamChunkStep::Malformed);
                    };
                    pos += crlf + 2;
                    self.phase = if len == 0 {
                        StreamChunkPhase::Trailers
                    } else {
                        StreamChunkPhase::Data(len)
                    };
                }
                StreamChunkPhase::Data(rem) => {
                    if rest.is_empty() {
                        return (pos, StreamChunkStep::NeedMore);
                    }
                    let take = rem.min(rest.len());
                    out.extend_from_slice(&rest[..take]);
                    pos += take;
                    self.phase = if take == rem {
                        StreamChunkPhase::DataCrlf
                    } else {
                        StreamChunkPhase::Data(rem - take)
                    };
                }
                StreamChunkPhase::DataCrlf => {
                    if rest.len() < 2 {
                        return (pos, StreamChunkStep::NeedMore);
                    }
                    if &rest[..2] != b"\r\n" {
                        return (pos, StreamChunkStep::Malformed);
                    }
                    pos += 2;
                    self.phase = StreamChunkPhase::SizeLine;
                }
                StreamChunkPhase::Trailers => {
                    if rest.len() < 2 {
                        return (pos, StreamChunkStep::NeedMore);
                    }
                    if rest.starts_with(b"\r\n") {
                        pos += 2;
                        self.phase = StreamChunkPhase::Done;
                        return (pos, StreamChunkStep::Done);
                    }
                    if let Some(end) = find_crlf_crlf(rest) {
                        if end + 4 > MAX_CHUNK_LINE * 4 {
                            return (pos, StreamChunkStep::Malformed);
                        }
                        pos += end + 4;
                        self.phase = StreamChunkPhase::Done;
                        return (pos, StreamChunkStep::Done);
                    }
                    return if rest.len() > MAX_CHUNK_LINE * 4 {
                        (pos, StreamChunkStep::Malformed)
                    } else {
                        (pos, StreamChunkStep::NeedMore)
                    };
                }
                StreamChunkPhase::Done => return (pos, StreamChunkStep::Done),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_terminal_chunk_and_trailers_count_against_the_framing_cap() {
        let mut wire = b"0;x=".to_vec();
        wire.extend_from_slice(&[b'a'; 200]);
        wire.extend_from_slice(b"\r\n\r\n");
        let mut r = ChunkResume::default();
        assert!(matches!(
            decode_chunked(&wire, 1, 134, &mut r),
            ChunkedStatus::Malformed
        ));
        let mut r = ChunkResume::default();
        assert!(matches!(
            decode_chunked(&wire, 1, 4096, &mut r),
            ChunkedStatus::Complete { .. }
        ));
        let mut r = ChunkResume::default();
        assert!(matches!(
            decode_chunked(b"0\r\nx: ", 1, 4, &mut r),
            ChunkedStatus::Malformed
        ));
    }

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

    #[test]
    fn a_bare_line_break_inside_a_chunk_extension_is_malformed_in_both_decoders() {
        for wire in [
            &b"1;x=\nignored\r\na\r\n0\r\n\r\n"[..],
            &b"1;x=\rignored\r\na\r\n0\r\n\r\n"[..],
        ] {
            let mut r = ChunkResume::default();
            assert!(matches!(
                decode_chunked(wire, 1024, 4096, &mut r),
                ChunkedStatus::Malformed
            ));
            let mut dec = StreamChunkDecoder::default();
            let mut out = Vec::new();
            assert_eq!(dec.feed(wire, &mut out).1, StreamChunkStep::Malformed);
        }
        let ok = b"1;x=1;y=\"a\"\r\na\r\n0\r\n\r\n";
        let mut r = ChunkResume::default();
        assert!(matches!(
            decode_chunked(ok, 1024, 4096, &mut r),
            ChunkedStatus::Complete { .. }
        ));
        let mut dec = StreamChunkDecoder::default();
        let mut out = Vec::new();
        assert_eq!(dec.feed(ok, &mut out).1, StreamChunkStep::Done);
    }

    #[test]
    fn rejects_oversized_chunked_trailers_in_both_decoders() {
        let mut wire = b"0\r\nX-Pad: ".to_vec();
        wire.extend(std::iter::repeat_n(b'a', MAX_CHUNK_LINE * 4));
        wire.extend_from_slice(b"\r\n\r\n");

        let mut r = ChunkResume::default();
        assert!(matches!(
            decode_chunked(&wire, 1024, wire.len() + 64, &mut r),
            ChunkedStatus::Malformed
        ));

        let mut stream_dec = StreamChunkDecoder::default();
        let mut out = Vec::new();
        let (_, step) = stream_dec.feed(&wire, &mut out);
        assert_eq!(step, StreamChunkStep::Malformed);
    }
}
