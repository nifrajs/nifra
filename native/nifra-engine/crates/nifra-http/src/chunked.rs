//! Chunked transfer-encoding decoder, trailer validation, and streaming HTTP/1.1 body decoder.

use crate::{latin1, trim_ows, ParseError};

pub(crate) enum ChunkedStatus {
    Incomplete,
    Complete {
        body: Vec<u8>,
        consumed: usize,
        trailers: Vec<(String, String)>,
    },
}

/// Longest chunk-size line (hex size plus extensions) a request may carry.
pub(crate) const MAX_CHUNK_LINE: usize = 4096;
/// Longest trailer section a chunked request may carry.
pub(crate) const MAX_CHUNK_TRAILERS: usize = 16 * 1024;

fn push_trailer_line(line: &[u8], out: &mut Vec<(String, String)>) -> Result<(), ParseError> {
    let Some(colon) = memchr::memchr(b':', line) else {
        return Err(ParseError::Malformed);
    };
    let name_bytes = &line[..colon];
    if name_bytes.is_empty()
        || !name_bytes
            .iter()
            .all(|&b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
    {
        return Err(ParseError::Malformed);
    }
    let val_bytes = trim_ows(&line[colon + 1..]);
    if !val_bytes
        .iter()
        .all(|&b| b == b'\t' || (0x20..=0x7e).contains(&b) || b >= 0x80)
    {
        return Err(ParseError::Malformed);
    }
    let name = std::str::from_utf8(name_bytes)
        .map_err(|_| ParseError::Malformed)?
        .to_ascii_lowercase();
    if matches!(
        name.as_str(),
        "transfer-encoding"
            | "content-length"
            | "host"
            | "trailer"
            | "te"
            | "connection"
            | "upgrade"
    ) {
        return Err(ParseError::Malformed);
    }
    out.push((name, latin1(val_bytes)));
    Ok(())
}

/// Where a chunked body decode stopped, so the next read continues instead of starting over.
///
/// The caller keeps one per connection while a request is `Incomplete` and passes it back with the
/// same buffer start. Without it every arriving segment re-decodes the whole body, which is quadratic
/// for a client that sends many small chunks.
#[derive(Debug, Default)]
pub struct ChunkResume {
    pub(crate) chunked_head_len: Option<usize>,
    pub(crate) fixed_total: Option<usize>,
    /// Offset, from the end of the head, of the next chunk-size line.
    pos: usize,
    body: Vec<u8>,
    trailers: Vec<(String, String)>,
    /// Wire bytes spent on size lines, extensions, CRLFs and trailers rather than payload.
    framing: usize,
    examined: u64,
    /// Once the zero-size chunk is read: where the trailers stand, so a short read resumes inside
    /// them instead of at the size line.
    trailer: Option<TrailerScan>,
}

#[derive(Debug, Clone, Copy)]
struct TrailerScan {
    /// Where the trailer section begins.
    start: usize,
    /// Where the line being read begins.
    line_start: usize,
    /// How many bytes of that line were already searched for its end.
    searched: usize,
    /// Length of the zero-size chunk line.
    size_line: usize,
}

impl ChunkResume {
    /// Whether a validated head is waiting for the rest of its body.
    pub fn is_active(&self) -> bool {
        self.chunked_head_len.is_some() || self.fixed_total.is_some()
    }

    /// Wire bytes the decoder has looked at so far; a work gauge for tests.
    pub fn examined(&self) -> u64 {
        self.examined
    }
}

/// Strict RFC 9112 §7.1 chunk-size line: `1*HEXDIG [ BWS ";" ext ]`, with no sign or stray whitespace.
#[inline(always)]
fn parse_chunk_size(line: &[u8]) -> Result<usize, ParseError> {
    let value = parse_chunk_size_u64(line)?;
    usize::try_from(value).map_err(|_| ParseError::Malformed)
}

/// Incrementally decode an RFC 9112 §7.1 `Transfer-Encoding: chunked` body up to `hard_cap`,
/// resuming from `resume` and refusing more than `framing_cap` bytes of non-payload framing.
pub(crate) fn decode_chunked(
    buf: &[u8],
    hard_cap: usize,
    framing_cap: usize,
    resume: &mut ChunkResume,
) -> Result<ChunkedStatus, ParseError> {
    if let Some(scan) = resume.trailer {
        return scan_trailers(buf, scan, framing_cap, resume);
    }
    let mut pos = resume.pos;

    loop {
        let rest = &buf[pos.min(buf.len())..];
        let Some(rel_lf) = memchr::memchr(b'\n', rest) else {
            resume.examined += rest.len() as u64;
            if rest.len() > MAX_CHUNK_LINE {
                return Err(ParseError::Malformed);
            }
            resume.pos = pos;
            return Ok(ChunkedStatus::Incomplete);
        };
        resume.examined += rel_lf as u64 + 1;
        if rel_lf == 0 || rel_lf > MAX_CHUNK_LINE || rest[rel_lf - 1] != b'\r' {
            return Err(ParseError::Malformed);
        }
        let chunk_len = parse_chunk_size(&rest[..rel_lf - 1])?;
        let line_total = rel_lf + 1;

        if chunk_len == 0 {
            // Trailer lines end at an empty line; the whole section is bounded.
            let start = pos + line_total;
            let scan = TrailerScan {
                start,
                line_start: start,
                searched: 0,
                size_line: line_total,
            };
            return scan_trailers(buf, scan, framing_cap, resume);
        }

        let new_len = resume
            .body
            .len()
            .checked_add(chunk_len)
            .ok_or(ParseError::PayloadTooLarge)?;
        if new_len > hard_cap {
            return Err(ParseError::PayloadTooLarge);
        }

        let data_start = pos + line_total;
        let data_end = data_start
            .checked_add(chunk_len)
            .ok_or(ParseError::PayloadTooLarge)?;
        let chunk_end = data_end.checked_add(2).ok_or(ParseError::PayloadTooLarge)?;
        if buf.len() < chunk_end {
            resume.pos = pos;
            return Ok(ChunkedStatus::Incomplete);
        }
        if &buf[data_end..chunk_end] != b"\r\n" {
            return Err(ParseError::Malformed);
        }
        resume.framing = resume.framing.saturating_add(line_total + 2);
        if resume.framing > framing_cap {
            return Err(ParseError::PayloadTooLarge);
        }
        resume.examined += chunk_len as u64 + 2;
        resume.body.extend_from_slice(&buf[data_start..data_end]);
        pos = chunk_end;
        resume.pos = pos;
    }
}

/// The trailer section after a zero-size chunk, bounded as a whole and resumed where a short read stopped.
fn scan_trailers(
    buf: &[u8],
    mut scan: TrailerScan,
    framing_cap: usize,
    resume: &mut ChunkResume,
) -> Result<ChunkedStatus, ParseError> {
    loop {
        let tail = &buf[scan.line_start.min(buf.len())..];
        if tail.len() >= 2 && &tail[..2] == b"\r\n" {
            resume.examined += 2;
            let consumed = scan.line_start + 2;
            let framing = resume
                .framing
                .saturating_add(scan.size_line)
                .saturating_add(consumed - scan.start);
            if framing > framing_cap {
                return Err(ParseError::PayloadTooLarge);
            }
            resume.trailer = None;
            return Ok(ChunkedStatus::Complete {
                body: std::mem::take(&mut resume.body),
                consumed,
                trailers: std::mem::take(&mut resume.trailers),
            });
        }
        let from = scan.searched.min(tail.len());
        let Some(rel) = memchr::memchr(b'\n', &tail[from..]) else {
            resume.examined += (tail.len() - from) as u64;
            if scan.line_start - scan.start + tail.len() > MAX_CHUNK_TRAILERS {
                return Err(ParseError::Malformed);
            }
            scan.searched = tail.len();
            resume.trailer = Some(scan);
            return Ok(ChunkedStatus::Incomplete);
        };
        let t_lf = from + rel;
        resume.examined += rel as u64 + 1;
        if t_lf == 0 || tail[t_lf - 1] != b'\r' {
            return Err(ParseError::Malformed);
        }
        push_trailer_line(&tail[..t_lf - 1], &mut resume.trailers)?;
        scan.line_start += t_lf + 1;
        scan.searched = 0;
        if scan.line_start - scan.start > MAX_CHUNK_TRAILERS {
            return Err(ParseError::Malformed);
        }
    }
}

/// Decoded step emitted by [`H1BodyDecoder::feed`].
#[derive(Debug)]
pub struct H1BodyStep<'a> {
    pub consumed: usize,
    pub chunk: &'a [u8],
    pub done: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChunkStreamPhase {
    SizeLine,
    Data(u64),
    DataCrlf,
    Trailers(usize),
    Done,
}

/// Incremental sans-I/O decoder for streaming HTTP/1.1 request bodies (fixed `Content-Length` up to
/// 64-bit sizes, or `Transfer-Encoding: chunked`).
#[derive(Debug)]
pub struct H1BodyDecoder(H1BodyDecoderInner);

#[derive(Debug)]
enum H1BodyDecoderInner {
    Fixed {
        remaining: u64,
    },
    Chunked {
        phase: ChunkStreamPhase,
        trailers: Vec<(String, String)>,
    },
}

impl H1BodyDecoder {
    pub fn fixed(content_length: u64) -> Self {
        Self(H1BodyDecoderInner::Fixed {
            remaining: content_length,
        })
    }

    pub fn chunked() -> Self {
        Self(H1BodyDecoderInner::Chunked {
            phase: ChunkStreamPhase::SizeLine,
            trailers: Vec::new(),
        })
    }

    pub fn is_done(&self) -> bool {
        match &self.0 {
            H1BodyDecoderInner::Fixed { remaining } => *remaining == 0,
            H1BodyDecoderInner::Chunked { phase, .. } => *phase == ChunkStreamPhase::Done,
        }
    }

    pub fn take_trailers(&mut self) -> Vec<(String, String)> {
        match &mut self.0 {
            H1BodyDecoderInner::Fixed { .. } => Vec::new(),
            H1BodyDecoderInner::Chunked { trailers, .. } => std::mem::take(trailers),
        }
    }

    /// Decode at most one contiguous payload slice from `buf`. Callers loop while
    /// `step.consumed > 0 && !step.done` to drain a read buffer completely.
    pub fn feed<'a>(&mut self, buf: &'a [u8]) -> Result<H1BodyStep<'a>, ParseError> {
        match &mut self.0 {
            H1BodyDecoderInner::Fixed { remaining } => {
                if *remaining == 0 {
                    return Ok(H1BodyStep {
                        consumed: 0,
                        chunk: &[],
                        done: true,
                    });
                }
                let take = (*remaining).min(buf.len() as u64) as usize;
                *remaining -= take as u64;
                Ok(H1BodyStep {
                    consumed: take,
                    chunk: &buf[..take],
                    done: *remaining == 0,
                })
            }
            H1BodyDecoderInner::Chunked { phase, trailers } => {
                let mut pos = 0usize;
                loop {
                    match *phase {
                        ChunkStreamPhase::Done => {
                            return Ok(H1BodyStep {
                                consumed: pos,
                                chunk: &[],
                                done: true,
                            });
                        }
                        ChunkStreamPhase::SizeLine => {
                            let rest = &buf[pos..];
                            let Some(rel_lf) = memchr::memchr(b'\n', rest) else {
                                if rest.len() > MAX_CHUNK_LINE {
                                    return Err(ParseError::Malformed);
                                }
                                return Ok(H1BodyStep {
                                    consumed: pos,
                                    chunk: &[],
                                    done: false,
                                });
                            };
                            if rel_lf == 0 || rel_lf > MAX_CHUNK_LINE || rest[rel_lf - 1] != b'\r' {
                                return Err(ParseError::Malformed);
                            }
                            let len = parse_chunk_size_u64(&rest[..rel_lf - 1])?;
                            pos += rel_lf + 1;
                            *phase = if len == 0 {
                                ChunkStreamPhase::Trailers(0)
                            } else {
                                ChunkStreamPhase::Data(len)
                            };
                        }
                        ChunkStreamPhase::Data(rem) => {
                            if pos >= buf.len() {
                                return Ok(H1BodyStep {
                                    consumed: pos,
                                    chunk: &[],
                                    done: false,
                                });
                            }
                            let take = rem.min((buf.len() - pos) as u64) as usize;
                            let start = pos;
                            pos += take;
                            let left = rem - take as u64;
                            *phase = if left == 0 {
                                ChunkStreamPhase::DataCrlf
                            } else {
                                ChunkStreamPhase::Data(left)
                            };
                            return Ok(H1BodyStep {
                                consumed: pos,
                                chunk: &buf[start..pos],
                                done: false,
                            });
                        }
                        ChunkStreamPhase::DataCrlf => {
                            let rest = &buf[pos..];
                            if rest.len() < 2 {
                                return Ok(H1BodyStep {
                                    consumed: pos,
                                    chunk: &[],
                                    done: false,
                                });
                            }
                            if &rest[..2] != b"\r\n" {
                                return Err(ParseError::Malformed);
                            }
                            pos += 2;
                            *phase = ChunkStreamPhase::SizeLine;
                        }
                        ChunkStreamPhase::Trailers(ref mut used) => {
                            let rest = &buf[pos..];
                            if rest.len() >= 2 && &rest[..2] == b"\r\n" {
                                pos += 2;
                                *phase = ChunkStreamPhase::Done;
                                return Ok(H1BodyStep {
                                    consumed: pos,
                                    chunk: &[],
                                    done: true,
                                });
                            }
                            let Some(rel_lf) = memchr::memchr(b'\n', rest) else {
                                if rest != b"\r"
                                    && used.saturating_add(rest.len()) > MAX_CHUNK_TRAILERS
                                {
                                    return Err(ParseError::Malformed);
                                }
                                if rest == b"\r" && used.saturating_add(1) > MAX_CHUNK_TRAILERS + 1
                                {
                                    return Err(ParseError::Malformed);
                                }
                                return Ok(H1BodyStep {
                                    consumed: pos,
                                    chunk: &[],
                                    done: false,
                                });
                            };
                            if rel_lf == 0 || rest[rel_lf - 1] != b'\r' {
                                return Err(ParseError::Malformed);
                            }
                            *used = used.saturating_add(rel_lf + 1);
                            if *used > MAX_CHUNK_TRAILERS {
                                return Err(ParseError::Malformed);
                            }
                            push_trailer_line(&rest[..rel_lf - 1], trailers)?;
                            pos += rel_lf + 1;
                        }
                    }
                }
            }
        }
    }
}

fn parse_chunk_size_u64(line: &[u8]) -> Result<u64, ParseError> {
    if line.iter().any(|&b| b == b'\r' || b == 0) {
        return Err(ParseError::Malformed);
    }
    let size = match memchr::memchr(b';', line) {
        Some(semi) => {
            let mut end = semi;
            while end > 0 && matches!(line[end - 1], b' ' | b'\t') {
                end -= 1;
            }
            &line[..end]
        }
        None => line,
    };
    if size.is_empty() || size.len() > 16 || !size.iter().all(u8::is_ascii_hexdigit) {
        return Err(ParseError::Malformed);
    }
    let text = std::str::from_utf8(size).map_err(|_| ParseError::Malformed)?;
    u64::from_str_radix(text, 16).map_err(|_| ParseError::Malformed)
}
