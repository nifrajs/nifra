//! Pre-framed native responses for `staticResponse()` and `echoParam()` routes and prepared templates.

use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

use crate::{append_content_length_and_body, date, write_head_prefix};

type RouteMap = HashMap<String, StaticRoute, BuildHasherDefault<PathHasher>>;

/// FNV-1a. Only the app inserts keys, so a request path cannot build long collision chains and the
/// default hasher's flood resistance would be paid on every request for nothing.
struct PathHasher(u64);

impl Default for PathHasher {
    fn default() -> Self {
        Self(0xcbf2_9ce4_8422_2325)
    }
}

impl Hasher for PathHasher {
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0 ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
        }
    }

    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
}

/// Pre-framed native responses for `staticResponse()` and `echoParam()` routes (bypass JS completely).
#[derive(Default)]
pub struct FastRoutes {
    static_get: RouteMap,
    static_post: RouteMap,
    param_get: Vec<ParamRoute>,
}

/// A fixed reply, assembled once a second: only its `Date` ever changes.
struct StaticRoute {
    head: Vec<u8>,
    body: Vec<u8>,
    omit_body: bool,
    force_zero_cl: bool,
    cached_sec: u64,
    cached: Vec<u8>,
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
            cached: Vec::new(),
        }
    }

    #[inline]
    fn write_to(&mut self, out: &mut Vec<u8>) {
        let (sec, date) = date::now_cached();
        self.write_at(sec, &date, out);
    }

    #[inline]
    fn write_at(&mut self, sec: u64, date: &[u8; date::IMF_LEN], out: &mut Vec<u8>) {
        if self.cached_sec != sec {
            self.rebuild(sec, date);
        }
        out.extend_from_slice(&self.cached);
    }

    #[cold]
    fn rebuild(&mut self, sec: u64, date: &[u8; date::IMF_LEN]) {
        let frame = &mut self.cached;
        frame.clear();
        frame.extend_from_slice(&self.head);
        frame.extend_from_slice(b"date: ");
        frame.extend_from_slice(date);
        frame.extend_from_slice(b"\r\n");
        if !self.omit_body {
            let mut num = itoa::Buffer::new();
            frame.extend_from_slice(b"content-length: ");
            frame.extend_from_slice(num.format(self.body.len()).as_bytes());
            frame.extend_from_slice(b"\r\n\r\n");
            frame.extend_from_slice(&self.body);
        } else if self.force_zero_cl {
            frame.extend_from_slice(b"content-length: 0\r\n\r\n");
        } else {
            frame.extend_from_slice(b"\r\n");
        }
        self.cached_sec = sec;
    }
}

struct ParamRoute {
    prefix: String,
    suffix: String,
    head_prefix: Vec<u8>,
}

impl FastRoutes {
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
        self.static_get
            .insert(path, StaticRoute::new(status, headers, body));
    }

    pub fn add_static_post(
        &mut self,
        path: String,
        status: u16,
        headers: &[(&str, &str)],
        body: &[u8],
    ) {
        self.static_post
            .insert(path, StaticRoute::new(status, headers, body));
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
            prefix,
            suffix,
            head_prefix,
        });
    }

    #[inline]
    pub fn try_match_get(&mut self, path: &str, out: &mut Vec<u8>) -> bool {
        if let Some(route) = self.static_get.get_mut(path) {
            route.write_to(out);
            return true;
        }
        for route in &self.param_get {
            if let Some(rest) = path.strip_prefix(&route.prefix) {
                if let Some(seg) = rest.strip_suffix(&route.suffix) {
                    if !seg.is_empty() && !seg.as_bytes().contains(&b'/') {
                        out.extend_from_slice(&route.head_prefix);
                        append_content_length_and_body(out, seg.as_bytes());
                        return true;
                    }
                }
            }
        }
        false
    }

    #[inline]
    pub fn try_match_post(&mut self, path: &str, out: &mut Vec<u8>) -> bool {
        if let Some(route) = self.static_post.get_mut(path) {
            route.write_to(out);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_static_frame_is_rebuilt_when_the_second_changes() {
        let mut route = StaticRoute::new(200, &[], b"ok");
        let hit = |route: &mut StaticRoute, sec: u64| {
            let mut out = Vec::new();
            route.write_at(sec, &date::imf_fixdate(sec), &mut out);
            String::from_utf8(out).unwrap()
        };
        let first = hit(&mut route, 0);
        assert!(
            first.contains("date: Thu, 01 Jan 1970 00:00:00 GMT\r\n"),
            "{first}"
        );
        assert_eq!(hit(&mut route, 0), first);
        let later = hit(&mut route, 1);
        assert!(
            later.contains("date: Thu, 01 Jan 1970 00:00:01 GMT\r\n"),
            "{later}"
        );
        assert!(later.ends_with("content-length: 2\r\n\r\nok"), "{later}");
        assert_eq!(later.len(), first.len());
    }
}
