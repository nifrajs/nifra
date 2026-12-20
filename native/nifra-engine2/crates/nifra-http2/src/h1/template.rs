//! Prepared HTTP/1.1 response templates and zero-alloc wire serialization.

use crate::date;

struct TemplateEntry {
    status: u16,
    headers_block: Vec<u8>,
    prefix: Vec<u8>,
    cached_sec: u64,
    cached_head: Vec<u8>,
}

/// Pre-encoded status line + static headers, rebuilt at most once per second for `date:`.
#[derive(Default)]
pub struct PreparedTemplates {
    entries: Vec<TemplateEntry>,
}

impl PreparedTemplates {
    pub fn register(&mut self, status: u16, headers: &[(&str, &str)]) -> u32 {
        let mut prefix = Vec::with_capacity(96);
        write_status_line(&mut prefix, status);
        let hdr_start = prefix.len();
        for &(name, val) in headers {
            prefix.extend_from_slice(name.as_bytes());
            prefix.extend_from_slice(b": ");
            if val.is_ascii() {
                prefix.extend_from_slice(val.as_bytes());
            } else {
                for c in val.chars() {
                    prefix.push(c as u8);
                }
            }
            prefix.extend_from_slice(b"\r\n");
        }
        let headers_block = prefix[hdr_start..].to_vec();
        let id = self.entries.len() as u32;
        self.entries.push(TemplateEntry {
            status,
            headers_block,
            prefix,
            cached_sec: u64::MAX,
            cached_head: Vec::with_capacity(160),
        });
        id
    }

    #[inline]
    pub fn meta(&self, template_id: u32) -> Option<(u16, &[u8])> {
        let e = self.entries.get(template_id as usize)?;
        Some((e.status, &e.headers_block))
    }

    /// Serialize a prepared template + body into `out` with zero heap allocations when `out` has capacity.
    #[inline]
    pub fn write_prepared_at(
        &mut self,
        template_id: u32,
        sec: u64,
        date_text: &[u8; date::IMF_LEN],
        body: &[u8],
        out: &mut Vec<u8>,
    ) -> bool {
        let Some(entry) = self.entries.get_mut(template_id as usize) else {
            return false;
        };
        let omit_cl = matches!(entry.status, 100..=199 | 204 | 304);
        if entry.cached_sec != sec {
            entry.cached_head.clear();
            entry
                .cached_head
                .reserve(entry.prefix.len() + 6 + date::IMF_LEN + 2 + 18);
            entry.cached_head.extend_from_slice(&entry.prefix);
            entry.cached_head.extend_from_slice(b"date: ");
            entry.cached_head.extend_from_slice(date_text);
            if omit_cl {
                entry.cached_head.extend_from_slice(b"\r\n\r\n");
            } else {
                entry.cached_head.extend_from_slice(b"\r\ncontent-length: ");
            }
            entry.cached_sec = sec;
        }
        if omit_cl {
            out.extend_from_slice(&entry.cached_head);
            return true;
        }
        let mut num = itoa::Buffer::new();
        let len_bytes = num.format(body.len()).as_bytes();
        let h_len = entry.cached_head.len();
        let l_len = len_bytes.len();
        let b_len = body.len();
        let old_len = out.len();
        out.reserve(h_len + l_len + 4 + b_len);
        // SAFETY: `reserve` guaranteed capacity for all written bytes and slices are disjoint from `out`.
        unsafe {
            let dst = out.as_mut_ptr().add(old_len);
            std::ptr::copy_nonoverlapping(entry.cached_head.as_ptr(), dst, h_len);
            std::ptr::copy_nonoverlapping(len_bytes.as_ptr(), dst.add(h_len), l_len);
            std::ptr::copy_nonoverlapping(b"\r\n\r\n".as_ptr(), dst.add(h_len + l_len), 4);
            if b_len > 0 {
                std::ptr::copy_nonoverlapping(body.as_ptr(), dst.add(h_len + l_len + 4), b_len);
            }
            out.set_len(old_len + h_len + l_len + 4 + b_len);
        }
        true
    }
}

/// Write a response with a pre-formatted `name: value\r\n` header block + `date:` + `content-length:`.
#[inline]
pub fn write_block_response_at(
    out: &mut Vec<u8>,
    status: u16,
    block: &[u8],
    date_text: &[u8; date::IMF_LEN],
    body: &[u8],
) {
    let omit_cl_flag = (status & 0x8000) != 0;
    let status = status & 0x7FFF;
    let omit_cl = omit_cl_flag
        || matches!(status, 100..=199 | 204 | 304)
        || (body.is_empty() && has_content_length_header(block));
    let mut num = itoa::Buffer::new();
    let len_bytes = num.format(body.len()).as_bytes();
    out.reserve(64 + block.len() + date::IMF_LEN + len_bytes.len() + body.len());
    write_status_line(out, status);
    out.extend_from_slice(block);
    out.extend_from_slice(b"date: ");
    out.extend_from_slice(date_text);
    if omit_cl {
        out.extend_from_slice(b"\r\n\r\n");
    } else {
        out.extend_from_slice(b"\r\ncontent-length: ");
        out.extend_from_slice(len_bytes);
        out.extend_from_slice(b"\r\n\r\n");
        out.extend_from_slice(body);
    }
}

#[inline]
fn has_content_length_header(block: &[u8]) -> bool {
    let mut pos = 0usize;
    while pos < block.len() {
        let end = block[pos..]
            .windows(2)
            .position(|w| w == b"\r\n")
            .map_or(block.len(), |r| pos + r);
        let line = &block[pos..end];
        if line.len() >= 15 && line[..15].eq_ignore_ascii_case(b"content-length:") {
            return true;
        }
        pos = (end + 2).min(block.len());
    }
    false
}

#[inline]
fn write_status_line(out: &mut Vec<u8>, status: u16) {
    let mut num = itoa::Buffer::new();
    out.extend_from_slice(b"HTTP/1.1 ");
    out.extend_from_slice(num.format(status).as_bytes());
    out.push(b' ');
    out.extend_from_slice(reason_phrase(status).as_bytes());
    out.extend_from_slice(b"\r\n");
}

#[inline]
pub fn reason_phrase(status: u16) -> &'static str {
    match status {
        100 => "Continue",
        101 => "Switching Protocols",
        102 => "Processing",
        103 => "Early Hints",
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        206 => "Partial Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        307 => "Temporary Redirect",
        308 => "Permanent Redirect",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        409 => "Conflict",
        413 => "Payload Too Large",
        414 => "URI Too Long",
        415 => "Unsupported Media Type",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        505 => "HTTP Version Not Supported",
        _ => "OK",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepared_template_formats_valid_http11_response() {
        let mut tpls = PreparedTemplates::default();
        let id = tpls.register(200, &[("content-type", "application/json")]);
        let date = date::imf_fixdate(784_111_777);
        let mut out = Vec::with_capacity(256);
        assert!(tpls.write_prepared_at(id, 784_111_777, &date, b"{\"ok\":true}", &mut out));
        let expected = b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ndate: Sun, 06 Nov 1994 08:49:37 GMT\r\ncontent-length: 11\r\n\r\n{\"ok\":true}";
        assert_eq!(out.as_slice(), expected);
    }

    #[test]
    fn write_block_response_preserves_head_content_length() {
        let date = date::imf_fixdate(784_111_777);
        let mut out = Vec::new();
        write_block_response_at(
            &mut out,
            200,
            b"content-type: text/plain\r\ncontent-length: 42\r\n",
            &date,
            b"",
        );
        let wire = String::from_utf8(out).unwrap();
        assert!(wire.contains("content-length: 42\r\n"));
        assert_eq!(wire.matches("content-length:").count(), 1);
    }
}
