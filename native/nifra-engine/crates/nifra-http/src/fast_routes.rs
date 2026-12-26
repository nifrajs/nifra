//! Pre-framed native responses for `staticResponse()` and `echoParam()` routes and prepared templates.

use crate::{append_content_length_and_body, date, write_head_prefix};

/// Pre-framed native responses for `staticResponse()` and `echoParam()` routes (bypass JS completely).
/// Static tables are sorted by (length, bytes): a lookup hashes nothing and stays logarithmic.
#[derive(Default)]
pub struct FastRoutes {
    static_get: StaticTable,
    static_post: StaticTable,
    param_get: Vec<ParamRoute>,
}

/// A fixed reply: the invariant head and the body, joined with the current `Date` once per second
/// into a single contiguous wire buffer so each hit is one `memcpy`.
struct StaticRoute {
    head: Vec<u8>,
    body: Vec<u8>,
    omit_body: bool,
    force_zero_cl: bool,
    cached_sec: u64,
    cached_wire: Vec<u8>,
}

impl StaticRoute {
    fn new(status: u16, headers: &[(&str, &str)], body: &[u8]) -> Self {
        let mut head = Vec::with_capacity(128);
        let omit_body = status < 200 || matches!(status, 204 | 205 | 304);
        if omit_body {
            let filtered: Vec<(&str, &str)> = headers
                .iter()
                .copied()
                .filter(|&(k, _)| !k.eq_ignore_ascii_case("content-length"))
                .collect();
            write_head_prefix(&mut head, status, &filtered);
        } else {
            write_head_prefix(&mut head, status, headers);
        }
        Self {
            head,
            body: if omit_body { Vec::new() } else { body.to_vec() },
            omit_body,
            force_zero_cl: status == 205,
            cached_sec: u64::MAX,
            cached_wire: Vec::new(),
        }
    }

    #[inline]
    fn write_to(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.head);
        if self.omit_body {
            date::append_header(out);
            if self.force_zero_cl {
                out.extend_from_slice(b"content-length: 0\r\n\r\n");
            } else {
                out.extend_from_slice(b"\r\n");
            }
        } else {
            append_content_length_and_body(out, &self.body);
        }
    }

    #[inline]
    fn write_to_at(&mut self, sec: u64, date_text: &[u8; date::IMF_LEN], out: &mut Vec<u8>) {
        if self.cached_sec != sec {
            self.cached_wire.clear();
            let mut num = itoa::Buffer::new();
            let len_bytes = if self.omit_body {
                &[][..]
            } else {
                num.format(self.body.len()).as_bytes()
            };
            self.cached_wire
                .reserve(self.head.len() + 6 + date::IMF_LEN + 2 + 24 + self.body.len());
            self.cached_wire.extend_from_slice(&self.head);
            self.cached_wire.extend_from_slice(b"date: ");
            self.cached_wire.extend_from_slice(date_text);
            self.cached_wire.extend_from_slice(b"\r\n");
            if self.omit_body {
                if self.force_zero_cl {
                    self.cached_wire
                        .extend_from_slice(b"content-length: 0\r\n\r\n");
                } else {
                    self.cached_wire.extend_from_slice(b"\r\n");
                }
            } else {
                self.cached_wire.extend_from_slice(b"content-length: ");
                self.cached_wire.extend_from_slice(len_bytes);
                self.cached_wire.extend_from_slice(b"\r\n\r\n");
                if !self.body.is_empty() {
                    self.cached_wire.extend_from_slice(&self.body);
                }
            }
            self.cached_sec = sec;
        }
        out.extend_from_slice(&self.cached_wire);
    }
}

struct ParamRoute {
    prefix: Box<[u8]>,
    suffix: Box<[u8]>,
    head_prefix: Vec<u8>,
    cached_sec: u64,
    cached_head: Vec<u8>,
}

impl ParamRoute {
    /// The one non-empty path segment between this route's prefix and suffix.
    #[inline]
    fn segment<'p>(&self, path: &'p [u8]) -> Option<&'p [u8]> {
        let seg = path
            .strip_prefix(&*self.prefix)?
            .strip_suffix(&*self.suffix)?;
        (!seg.is_empty() && !seg.contains(&b'/')).then_some(seg)
    }

    #[inline]
    fn write_seg_at(
        &mut self,
        seg: &[u8],
        sec: u64,
        date_text: &[u8; date::IMF_LEN],
        out: &mut Vec<u8>,
    ) {
        if self.cached_sec != sec {
            self.cached_head.clear();
            self.cached_head
                .reserve(self.head_prefix.len() + 6 + date::IMF_LEN + 2 + 16);
            self.cached_head.extend_from_slice(&self.head_prefix);
            self.cached_head.extend_from_slice(b"date: ");
            self.cached_head.extend_from_slice(date_text);
            self.cached_head.extend_from_slice(b"\r\ncontent-length: ");
            self.cached_sec = sec;
        }
        let mut num = itoa::Buffer::new();
        let len_bytes = num.format(seg.len()).as_bytes();
        out.reserve(self.cached_head.len() + len_bytes.len() + 4 + seg.len());
        out.extend_from_slice(&self.cached_head);
        out.extend_from_slice(len_bytes);
        out.extend_from_slice(b"\r\n\r\n");
        out.extend_from_slice(seg);
    }
}

type StaticTable = Vec<(Box<[u8]>, StaticRoute)>;

#[inline]
fn find_static(table: &StaticTable, path: &[u8]) -> Result<usize, usize> {
    table.binary_search_by(|(key, _)| key.len().cmp(&path.len()).then_with(|| key[..].cmp(path)))
}

fn upsert_static(table: &mut StaticTable, path: String, route: StaticRoute) {
    let key = path.into_bytes().into_boxed_slice();
    match find_static(table, &key) {
        Ok(at) => table[at].1 = route,
        Err(at) => table.insert(at, (key, route)),
    }
}

impl FastRoutes {
    #[inline]
    pub fn has_static(&self, post: bool, path: &[u8]) -> bool {
        let table = if post {
            &self.static_post
        } else {
            &self.static_get
        };
        find_static(table, path).is_ok()
    }
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.static_get.is_empty() && self.static_post.is_empty() && self.param_get.is_empty()
    }
    pub fn add_static_get(
        &mut self,
        path: String,
        status: u16,
        headers: &[(&str, &str)],
        body: &[u8],
    ) {
        upsert_static(
            &mut self.static_get,
            path,
            StaticRoute::new(status, headers, body),
        );
    }

    pub fn add_static_post(
        &mut self,
        path: String,
        status: u16,
        headers: &[(&str, &str)],
        body: &[u8],
    ) {
        upsert_static(
            &mut self.static_post,
            path,
            StaticRoute::new(status, headers, body),
        );
    }

    pub fn add_param_get(
        &mut self,
        prefix: String,
        suffix: String,
        status: u16,
        headers: &[(&str, &str)],
    ) {
        let mut head_prefix = Vec::with_capacity(128);
        write_head_prefix(&mut head_prefix, status, headers);
        self.param_get.push(ParamRoute {
            prefix: prefix.into_bytes().into_boxed_slice(),
            suffix: suffix.into_bytes().into_boxed_slice(),
            head_prefix,
            cached_sec: u64::MAX,
            cached_head: Vec::new(),
        });
    }

    #[inline]
    pub fn try_match_get(&self, path: &str, out: &mut Vec<u8>) -> bool {
        let p = path.as_bytes();
        if let Ok(at) = find_static(&self.static_get, p) {
            self.static_get[at].1.write_to(out);
            return true;
        }
        for route in &self.param_get {
            if let Some(seg) = route.segment(p) {
                out.extend_from_slice(&route.head_prefix);
                append_content_length_and_body(out, seg);

                return true;
            }
        }
        false
    }

    /// Hot-path GET matcher reusing a caller-supplied `(sec, date_text)` pair and per-second
    /// pre-baked wire/header buffers.
    #[inline]
    pub fn try_match_get_at(
        &mut self,
        path: &str,
        sec: u64,
        date_text: &[u8; date::IMF_LEN],
        out: &mut Vec<u8>,
    ) -> bool {
        let p = path.as_bytes();
        if let Ok(at) = find_static(&self.static_get, p) {
            self.static_get[at].1.write_to_at(sec, date_text, out);
            return true;
        }
        for route in &mut self.param_get {
            if let Some(seg) = route.segment(p) {
                route.write_seg_at(seg, sec, date_text, out);

                return true;
            }
        }
        false
    }

    #[inline]
    pub fn try_match_post(&self, path: &str, out: &mut Vec<u8>) -> bool {
        let p = path.as_bytes();
        if let Ok(at) = find_static(&self.static_post, p) {
            self.static_post[at].1.write_to(out);
            return true;
        }
        false
    }

    /// Hot-path POST matcher reusing a caller-supplied `(sec, date_text)` pair and per-second
    /// pre-baked wire buffers.
    #[inline]
    pub fn try_match_post_at(
        &mut self,
        path: &str,
        sec: u64,
        date_text: &[u8; date::IMF_LEN],
        out: &mut Vec<u8>,
    ) -> bool {
        let p = path.as_bytes();
        if let Ok(at) = find_static(&self.static_post, p) {
            self.static_post[at].1.write_to_at(sec, date_text, out);
            return true;
        }
        false
    }
}

#[derive(Default)]
struct TemplateEntry {
    prefix: Vec<u8>,
    cached_sec: u64,
    cached_head: Vec<u8>,
}

/// Prepared response templates (`prepareResponse` / `respondPrepared`).
#[derive(Default)]
pub struct PreparedTemplates {
    entries: Vec<TemplateEntry>,
}

impl PreparedTemplates {
    pub fn register(&mut self, status: u16, headers: &[(&str, &str)]) -> u32 {
        let mut prefix = Vec::with_capacity(128);
        write_head_prefix(&mut prefix, status, headers);
        let id = self.entries.len() as u32;
        self.entries.push(TemplateEntry {
            prefix,
            cached_sec: u64::MAX,
            cached_head: Vec::new(),
        });
        id
    }

    #[inline]
    pub fn write_prepared(&self, template_id: u32, body: &[u8], out: &mut Vec<u8>) -> bool {
        let Some(entry) = self.entries.get(template_id as usize) else {
            return false;
        };
        out.extend_from_slice(&entry.prefix);
        append_content_length_and_body(out, body);
        true
    }

    /// Write a prepared response reusing the pre-baked `prefix + date + content-length: ` header block
    /// whenever `sec` matches the template's cached second.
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
        if entry.cached_sec != sec {
            entry.cached_head.clear();
            entry
                .cached_head
                .reserve(entry.prefix.len() + 6 + date::IMF_LEN + 2 + 16);
            entry.cached_head.extend_from_slice(&entry.prefix);
            entry.cached_head.extend_from_slice(b"date: ");
            entry.cached_head.extend_from_slice(date_text);
            entry.cached_head.extend_from_slice(b"\r\ncontent-length: ");
            entry.cached_sec = sec;
        }
        let mut num = itoa::Buffer::new();
        let len_bytes = num.format(body.len()).as_bytes();
        out.reserve(entry.cached_head.len() + len_bytes.len() + 4 + body.len());
        out.extend_from_slice(&entry.cached_head);
        out.extend_from_slice(len_bytes);
        out.extend_from_slice(b"\r\n\r\n");
        if !body.is_empty() {
            out.extend_from_slice(body);
        }
        true
    }
}
