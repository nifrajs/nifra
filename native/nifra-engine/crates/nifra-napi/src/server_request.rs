//! Lazy request metadata, header, body, trailer, and peer-certificate accessors.

use super::*;

impl UvHttpServer {
    pub(crate) fn impl_get_method(&self, req_id: u32) -> Option<String> {
        self.shared
            .borrow()
            .pending
            .get(req_id)?
            .custom_method()
            .map(str::to_owned)
    }

    /// Lazily look up a single header by case-insensitive name for an in-flight request.
    pub(crate) fn impl_get_header(&self, req_id: u32, name: String) -> Option<String> {
        let mut st = self.shared.borrow_mut();
        let UvHttpShared {
            ref mut pending,
            ref batch_heads,
            ..
        } = *st;
        let pending = pending.get_mut(req_id)?;
        if let Some(h2_hdrs) = pending.h2_headers() {
            let first_only = name.eq_ignore_ascii_case("content-type");
            let mut found: Option<String> = None;
            for (k, v) in h2_hdrs {
                if k.eq_ignore_ascii_case(&name) {
                    match &mut found {
                        None => {
                            if first_only {
                                return Some(v.to_string());
                            }
                            found = Some(v.to_string());
                        }
                        Some(existing) => {
                            existing.push_str(field_separator(&name));
                            existing.push_str(v);
                        }
                    }
                }
            }
            return found;
        }
        validated_header(pending.raw_head.as_bytes(batch_heads), &name)
    }

    /// Lazily return all request headers as one `name\nvalue\nname\nvalue...` string, names lowercase.
    pub(crate) fn impl_get_headers(&self, req_id: u32) -> String {
        let mut st = self.shared.borrow_mut();
        let UvHttpShared {
            ref mut pending,
            ref batch_heads,
            ..
        } = *st;
        let Some(pending) = pending.get_mut(req_id) else {
            return String::new();
        };
        if let Some(h2_hdrs) = pending.h2_headers() {
            let mut out = String::new();
            for (k, v) in h2_hdrs {
                if !out.is_empty() {
                    out.push('\n');
                }
                out.push_str(k);
                out.push('\n');
                out.push_str(v);
            }
            return out;
        }
        let headers = joined_validated_headers(pending.raw_head.as_bytes(batch_heads));
        #[cfg(feature = "fault-injection")]
        assert!(
            !headers.split('\n').any(|part| part == "x-nifra-panic"),
            "injected fault"
        );
        headers
    }

    /// Lazily return the complete request body (used for bodies > 64 KiB or chunked uploads).
    pub(crate) fn impl_get_body(&self, req_id: u32) -> Option<Buffer> {
        // Moved, not copied: the JS side caches what it is given, so it asks once.
        let mut st = self.shared.borrow_mut();
        let body = st.pending.get_mut(req_id)?.cold.as_mut()?.body.take()?;
        Some(Buffer::from(body))
    }

    /// Set the fields an HTTP/2 response ends with, as `[name, value, ...]`, before its body ends.
    /// `false` on HTTP/1, once the response is complete, or for a field that cannot be a trailer.
    pub(crate) fn impl_set_response_trailers(
        &self,
        req_id: u32,
        flat_trailers: Vec<String>,
    ) -> bool {
        let mut st = self.shared.borrow_mut();
        if !available_response(&st, req_id) {
            return false;
        }
        let Some((conn_id, stream_id)) = st
            .pending
            .get(req_id)
            .and_then(|p| Some((p.conn_id, p.h2_stream_id()?)))
        else {
            return false;
        };
        let pairs: Vec<(&str, &str)> = flat_trailers
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| (c[0].as_str(), c[1].as_str()))
            .collect();
        st.conn_meta
            .get_mut(conn_id)
            .and_then(|s| s.h2.as_deref_mut())
            .is_some_and(|h2| h2.set_response_trailers(stream_id, &pairs))
    }

    /// Return validated HTTP/1.1 chunked or HTTP/2 trailing headers as `[name, value, ...]`.
    pub(crate) fn impl_get_trailers(&self, req_id: u32) -> Vec<String> {
        let st = self.shared.borrow();
        let Some(trailers) = st
            .pending
            .get(req_id)
            .and_then(|p| p.cold.as_ref())
            .and_then(|c| c.trailers.as_ref())
        else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(trailers.len() * 2);
        for (name, value) in trailers {
            out.push(name.clone());
            out.push(value.clone());
        }
        out
    }

    /// Lazily return the socket peer IP address for an in-flight request.
    pub(crate) fn impl_get_remote_address(&self, req_id: u32) -> Option<String> {
        let conn_id = self.shared.borrow().pending.get(req_id)?.conn_id;
        let ip = self.server.remote_addr(conn_id)?;
        if ip.is_empty() {
            None
        } else {
            Some(ip)
        }
    }

    /// Register `CONNECT` tunnel data, end, and drain callbacks.
    pub(crate) fn impl_get_peer_certificates(&self, req_id: u32) -> Vec<Buffer> {
        let Some(conn_id) = self.shared.borrow().pending.get(req_id).map(|p| p.conn_id) else {
            return Vec::new();
        };
        self.server
            .peer_certs_der(conn_id)
            .map(|certs| certs.into_iter().map(Buffer::from).collect())
            .unwrap_or_default()
    }
}
