//! Native declarative fast routes (`GET` static, `POST` static, `GET` param-echo) answered in Rust.

use std::collections::HashMap;

use crate::date::IMF_LEN;
use crate::h1::PreparedTemplates;

struct ParamRoute {
    prefix: String,
    suffix: String,
    template_id: u32,
}

/// Zero-JS-call route table for static and parameter-echo routes.
#[derive(Default)]
pub struct FastRouteTable {
    static_get: HashMap<String, (u32, Vec<u8>)>,
    static_post: HashMap<String, (u32, Vec<u8>)>,
    param_get: Vec<ParamRoute>,
}

impl FastRouteTable {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.static_get.is_empty() && self.static_post.is_empty() && self.param_get.is_empty()
    }

    pub fn set_static_get(&mut self, path: String, template_id: u32, body: Vec<u8>) {
        self.static_get.insert(path, (template_id, body));
    }

    pub fn set_static_post(&mut self, path: String, template_id: u32, body: Vec<u8>) {
        self.static_post.insert(path, (template_id, body));
    }

    pub fn set_param_get(&mut self, prefix: String, suffix: String, template_id: u32) {
        self.param_get.push(ParamRoute {
            prefix,
            suffix,
            template_id,
        });
    }

    /// Attempt to match and write a complete HTTP/1.1 response directly into `out`.
    #[allow(clippy::too_many_arguments)]
    pub fn try_respond(
        &self,
        method_idx: u8,
        path: &str,
        query: &str,
        over_max_body: bool,
        templates: &mut PreparedTemplates,
        sec: u64,
        date_text: &[u8; IMF_LEN],
        out: &mut Vec<u8>,
    ) -> bool {
        if over_max_body {
            return false;
        }
        if method_idx == 0 {
            if !query.is_empty() {
                return false;
            }
            if let Some((tpl, body)) = self.static_get.get(path) {
                return templates.write_prepared_at(*tpl, sec, date_text, body, out);
            }
            for route in &self.param_get {
                if let Some(rest) = path.strip_prefix(route.prefix.as_str()) {
                    if let Some(param) = rest.strip_suffix(route.suffix.as_str()) {
                        if !param.is_empty() && !param.contains('/') {
                            return templates.write_prepared_at(
                                route.template_id,
                                sec,
                                date_text,
                                param.as_bytes(),
                                out,
                            );
                        }
                    }
                }
            }
            return false;
        }
        if method_idx == 1 && !over_max_body {
            if let Some((tpl, body)) = self.static_post.get(path) {
                return templates.write_prepared_at(*tpl, sec, date_text, body, out);
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::date;

    #[test]
    fn matches_static_get_post_and_param_routes() {
        let mut templates = PreparedTemplates::default();
        let tpl = templates.register(200, &[("content-type", "text/plain; charset=utf-8")]);
        let mut table = FastRouteTable::default();
        table.set_static_get("/ping".into(), tpl, b"pong".to_vec());
        table.set_static_post("/echo".into(), tpl, b"ok".to_vec());
        table.set_param_get("/users/".into(), String::new(), tpl);

        let (sec, date_text) = date::now_cached();
        let mut out = Vec::new();
        assert!(table.try_respond(
            0,
            "/ping",
            "",
            false,
            &mut templates,
            sec,
            &date_text,
            &mut out
        ));
        assert!(out.ends_with(b"\r\n\r\npong"));

        out.clear();
        assert!(table.try_respond(
            0,
            "/users/42",
            "",
            false,
            &mut templates,
            sec,
            &date_text,
            &mut out
        ));
        assert!(out.ends_with(b"\r\n\r\n42"));

        out.clear();
        assert!(!table.try_respond(
            0,
            "/users/42/extra",
            "",
            false,
            &mut templates,
            sec,
            &date_text,
            &mut out
        ));

        out.clear();
        assert!(table.try_respond(
            1,
            "/echo",
            "",
            false,
            &mut templates,
            sec,
            &date_text,
            &mut out
        ));
        assert!(out.ends_with(b"\r\n\r\nok"));
    }

    #[test]
    fn oversized_body_bypasses_static_and_param_get_routes() {
        let mut templates = PreparedTemplates::default();
        let tpl = templates.register(200, &[("content-type", "text/plain")]);
        let mut table = FastRouteTable::default();
        table.set_static_get("/ping".into(), tpl, b"pong".to_vec());
        table.set_param_get("/users/".into(), String::new(), tpl);

        let (sec, date_text) = date::now_cached();
        let mut out = Vec::new();
        assert!(!table.try_respond(
            0,
            "/ping",
            "",
            true,
            &mut templates,
            sec,
            &date_text,
            &mut out
        ));
        assert!(!table.try_respond(
            0,
            "/users/42",
            "",
            true,
            &mut templates,
            sec,
            &date_text,
            &mut out
        ));
        assert!(out.is_empty());
    }
}
