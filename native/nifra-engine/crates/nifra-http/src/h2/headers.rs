//! HTTP/2 request/response header validation, HPACK block encoding, and trailer handling.

use super::*;

/// RFC 3986 section 3.1.
pub(super) fn is_uri_scheme(value: &str) -> bool {
    value.starts_with(|c: char| c.is_ascii_alphabetic())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

/// A field name or value HTTP/2 refuses: upper-case or non-token names, NUL/CR/LF or leading/trailing
/// SP/HTAB in a value, or a connection-specific field (RFC 9113 sections 8.2, 8.2.1, and 8.2.2).
pub(super) fn has_edge_whitespace(val: &str) -> bool {
    matches!(val.as_bytes().first(), Some(b' ' | b'\t'))
        || matches!(val.as_bytes().last(), Some(b' ' | b'\t'))
}

pub(super) fn invalid_field(name: &str, val: &str) -> bool {
    name.bytes().any(|b| b.is_ascii_uppercase())
        // A UTF-8 lead byte of 0xC4 or more starts a character past U+00FF.
        || val.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n' | 0xc4..))
        || has_edge_whitespace(val)
        || !is_valid_header_name(name)
        || connection_specific(name, val)
}

/// A field HTTP/2 refuses in trailers (RFC 9113 §8.1, RFC 9110 §6.5.1): anything invalid as an
/// ordinary field, pseudo-headers, or message-framing/routing fields forbidden in trailers.
pub(super) fn invalid_trailer_field(name: &str, val: &str) -> bool {
    name.starts_with(':')
        || invalid_field(name, val)
        || matches!(name, "content-length" | "host" | "trailer" | "te")
}

pub(super) fn connection_specific(name: &str, val: &str) -> bool {
    matches!(
        name,
        "connection" | "keep-alive" | "transfer-encoding" | "upgrade" | "proxy-connection"
    ) || (name == "te" && !val.eq_ignore_ascii_case("trailers"))
}


impl H2Conn {
    pub(super) fn encode_response(
        &mut self,
        status: u16,
        headers: &[(&str, &str)],
        content_length: Option<&str>,
        out: &mut Vec<u8>,
    ) {
        self.encoder.begin(out);
        let mut digits = itoa::Buffer::new();
        self.encoder
            .field(":status", digits.format(status).as_bytes(), out);
        for &(name, value) in headers {
            let lower;
            let name = if name.bytes().any(|byte| byte.is_ascii_uppercase()) {
                lower = name.to_ascii_lowercase();
                lower.as_str()
            } else {
                name
            };
            if matches!(
                name,
                "connection"
                    | "keep-alive"
                    | "transfer-encoding"
                    | "upgrade"
                    | "proxy-connection"
                    | "te"
                    | "date"
            ) {
                continue;
            }
            crate::with_latin1(value, |wire| self.encoder.field(name, wire, out));
        }
        self.encoder.field("date", &crate::date::now(), out);
        if let Some(cl) = content_length {
            self.encoder.field("content-length", cl.as_bytes(), out);
        }
    }


    pub(super) fn handle_header_block(
        &mut self,
        stream_id: u32,
        end_stream: bool,
        block: &[u8],
        started: Instant,
        write_buf: &mut Vec<u8>,
        res: &mut H2FeedResult,
    ) -> Result<(), u32> {
        let decoded = self
            .hpack
            .decode(block)
            .map_err(|_| ERR_COMPRESSION_ERROR)?;
        if stream_id <= self.seen_stream_id && !self.active_streams.contains_key(&stream_id) {
            // Trailers in flight when the server cut a stream short still count for the HPACK
            // table, which is why they are decoded first. Anything else is a peer error (§5.1).
            let Some(at) = self.draining.iter().position(|&(id, _)| id == stream_id) else {
                if stream_id <= self.forgotten_drain_id {
                    return Ok(());
                }
                let (first, last) = self.skipped_ids;
                return Err(if (first..=last).contains(&stream_id) {
                    ERR_PROTOCOL_ERROR
                } else {
                    ERR_STREAM_CLOSED
                });
            };
            if end_stream {
                self.draining.remove(at);
            }
            return Ok(());
        }
        self.note_opened(stream_id);
        // Check if this is trailing headers on an already-open stream.
        if let Some(st) = self.active_streams.get_mut(&stream_id) {
            if st.headers_done && end_stream && !st.is_ws_connect && !st.is_connect_tunnel {
                // Trailers are ordinary fields: a pseudo-header, a malformed name or value, or a
                // connection-specific field fails this stream (the table above is already in step).
                let notify = st.streaming;
                if decoded
                    .iter()
                    .any(|(name, val)| invalid_trailer_field(name, val))
                {
                    self.reset_and_emit(stream_id, ERR_PROTOCOL_ERROR, notify, write_buf, res);
                    return Ok(());
                }
                self.paused_recv_streams.remove(&stream_id);
                if let Some(mut st) = self.active_streams.remove(&stream_id) {
                    if st.streaming {
                        if st.declared_cl.is_some_and(|cl| cl != st.received_len) {
                            self.reset_and_emit(
                                stream_id,
                                ERR_PROTOCOL_ERROR,
                                true,
                                write_buf,
                                res,
                            );
                        } else if self.request_expired(st.started) {
                            self.reset_and_emit(stream_id, ERR_CANCEL, true, write_buf, res);
                        } else {
                            if !decoded.is_empty() {
                                res.events.push(H2Event::StreamTrailers {
                                    stream_id,
                                    trailers: owned_fields(&decoded),
                                });
                            }
                            res.events.push(H2Event::StreamData {
                                stream_id,
                                data: Vec::new(),
                                end_stream: true,
                            });
                        }
                    } else if st.declared_cl.is_some_and(|cl| cl != st.body.len() as u64) {
                        self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                    } else {
                        st.trailers = owned_fields(&decoded);
                        self.finalize_request(stream_id, st, write_buf, res);
                    }
                }
                return Ok(());
            }
            let notify = st.streaming || st.is_ws_connect || st.is_connect_tunnel;
            self.reset_and_emit(stream_id, ERR_PROTOCOL_ERROR, notify, write_buf, res);
            return Ok(());
        }

        let reprioritized = self.take_idle_priority(stream_id);
        if self.goaway_sent {
            self.fault(stream_id, ERR_REFUSED_STREAM, write_buf);
            return Ok(());
        }
        if self.open_stream_count() as u32 >= self.cfg.max_concurrent_streams {
            self.fault(stream_id, ERR_REFUSED_STREAM, write_buf);
            return Ok(());
        }
        self.last_stream_id = stream_id;

        let mut method: Option<String> = None;
        let mut raw_path: Option<String> = None;
        let mut authority: Option<String> = None;
        let mut has_pseudo_authority = false;
        let mut protocol: Option<String> = None;
        let mut seen_regular = false;
        let mut seen_scheme = false;
        let mut headers = Vec::with_capacity(decoded.len());
        let mut is_json_ct = false;
        let mut seen_content_type = false;
        let mut declared_cl: Option<u64> = None;
        let mut has_host = false;
        // Repeated field lines form one Dictionary (RFC 8941 §3.2).
        let mut priority_field = String::new();

        for (name, val) in decoded {
            // RFC 9113 §8.2 / §8.2.1: header field names MUST be lowercase; values must not contain
            // NUL/CR/LF or leading/trailing SP/HTAB.
            if name.bytes().any(|b| b.is_ascii_uppercase())
                || val.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n'))
                || (!name.starts_with(':')
                    && (!is_valid_header_name(&name) || has_edge_whitespace(&val)))
            {
                self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                return Ok(());
            }
            if name.starts_with(':') {
                // A pseudo-header's value is UTF-8; a regular field's stays latin-1.
                let Some(val) = utf8_of(&val) else {
                    self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                    return Ok(());
                };
                if seen_regular {
                    self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                    return Ok(());
                }
                match &*name {
                    ":method" => {
                        if method.is_some() || !is_valid_header_name(&val) {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        method = Some(val);
                    }
                    ":path" => {
                        if raw_path.is_some()
                            || !(val.starts_with('/') || val == "*")
                            || val.bytes().any(|b| b <= b' ' || b == 0x7f || b == b'#')
                        {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        raw_path = Some(val);
                    }
                    ":authority" => {
                        if has_pseudo_authority {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        has_pseudo_authority = true;
                        authority = Some(val);
                    }
                    ":scheme" => {
                        if seen_scheme || !is_uri_scheme(&val) {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        seen_scheme = true;
                    }
                    ":protocol" => {
                        if !self.cfg.enable_connect_protocol || protocol.is_some() || val.is_empty()
                        {
                            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                            return Ok(());
                        }
                        protocol = Some(val);
                    }
                    _ => {
                        self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                        return Ok(());
                    }
                }
                continue;
            }
            seen_regular = true;
            // RFC 9113 §8.2.2: forbidden connection-specific headers.
            if connection_specific(&name, &val) {
                self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                return Ok(());
            }
            if &*name == "host" {
                if has_host {
                    self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                    return Ok(());
                }
                has_host = true;
                if authority.is_none() {
                    authority = Some(val.to_string());
                }
            } else if &*name == "content-type" {
                // First occurrence wins, matching the HTTP/1 parser.
                if !seen_content_type {
                    seen_content_type = true;
                    let essence = val.split_once(';').map_or(&*val, |(e, _)| e).trim();
                    is_json_ct = essence.eq_ignore_ascii_case("application/json");
                }
            } else if &*name == "content-length" {
                let digits = val.trim();
                let parsed = if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                    None
                } else {
                    digits.parse::<u64>().ok()
                };
                match parsed {
                    Some(n) if declared_cl.is_none_or(|prev| prev == n) => declared_cl = Some(n),
                    _ => {
                        self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
                        return Ok(());
                    }
                }
            } else if &*name == "priority" {
                if !priority_field.is_empty() {
                    priority_field.push(',');
                }
                priority_field.push_str(&val);
            }
            headers.push((name, val));
        }
        // A PRIORITY_UPDATE that came first outranks the header (RFC 9218 §7).
        let priority = reprioritized.unwrap_or_else(|| parse_priority_header(&priority_field));
        if priority != StreamPriority::default() {
            self.stream_priorities.insert(stream_id, priority);
        }

        let is_ws_connect = protocol
            .as_deref()
            .is_some_and(|p| p.eq_ignore_ascii_case("websocket"));
        let is_connect_tunnel = method.as_deref() == Some("CONNECT") && protocol.is_none();
        let valid_request = match method.as_deref() {
            None => false,
            Some("CONNECT") if protocol.is_none() => {
                raw_path.is_none()
                    && !seen_scheme
                    && has_pseudo_authority
                    && authority.as_deref().is_some_and(crate::is_authority_target)
                    && declared_cl.is_none()
            }
            Some("CONNECT") => {
                is_ws_connect
                    && raw_path.is_some()
                    && seen_scheme
                    && has_pseudo_authority
                    && !end_stream
                    && declared_cl.is_none()
            }
            _ => raw_path.is_some() && seen_scheme && protocol.is_none(),
        };
        if !valid_request {
            self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
            return Ok(());
        }
        let method = method.unwrap_or_default();
        let raw_target = raw_path.unwrap_or_else(|| "/".to_owned());
        if self.cfg.max_uri_size > 0 && raw_target.len() > self.cfg.max_uri_size {
            self.open_response_streams.insert(stream_id, ());
            self.write_response(stream_id, 414, &[], None, write_buf);
            return Ok(());
        }
        if self.cfg.max_headers > 0 && headers.len() > self.cfg.max_headers {
            self.open_response_streams.insert(stream_id, ());
            self.write_response(stream_id, 431, &[], None, write_buf);
            return Ok(());
        }
        if !has_host {
            if let Some(ref auth) = authority {
                headers.push(("host".into(), auth.as_str().into()));
            }
        }

        let hard_cap =
            (self.cfg.max_body_size as u64).saturating_add(self.cfg.oversize_window as u64);
        if !self.cfg.stream_request_bodies && !is_ws_connect && !is_connect_tunnel {
            if let Some(cl) = declared_cl {
                if cl > hard_cap {
                    self.open_response_streams.insert(stream_id, ());
                    self.write_response(stream_id, 413, &[], None, write_buf);
                    if !end_stream {
                        self.drain_stream(stream_id, true);
                    }
                    return Ok(());
                }
            }
        }

        let (path, query) = match raw_target.find('?') {
            Some(pos) => (
                raw_target[..pos].to_owned(),
                raw_target[pos + 1..].to_owned(),
            ),
            None => (raw_target, String::new()),
        };

        let streaming = self.cfg.stream_request_bodies
            && !is_ws_connect
            && !is_connect_tunnel
            && !end_stream
            && declared_cl.is_none_or(|cl| cl > 0);
        let mut st = InStream {
            method,
            path,
            query,
            authority,
            headers,
            trailers: Vec::new(),
            is_json_ct,
            body: Vec::new(),
            declared_cl,
            received_len: 0,
            headers_done: true,
            end_stream,
            streaming,
            is_ws_connect,
            is_connect_tunnel,
            started,
        };

        if end_stream && !is_connect_tunnel {
            // Nothing follows the headers, so a declared body that is not empty never arrives.
            if st.declared_cl.is_some_and(|cl| cl != 0) {
                self.fault(stream_id, ERR_PROTOCOL_ERROR, write_buf);
            } else {
                self.finalize_request(stream_id, st, write_buf, res);
            }
        } else if is_ws_connect || is_connect_tunnel || streaming {
            self.open_response_streams.insert(stream_id, ());
            let host_valid = st
                .headers
                .iter()
                .find(|(name, _)| &**name == "host")
                .is_some_and(|(_, value)| is_valid_host(value));
            let method_idx = if is_ws_connect {
                0
            } else {
                method_to_idx(&st.method)
            };
            res.events.push(H2Event::Request(H2Request {
                stream_id,
                method_idx,
                method: if is_ws_connect {
                    "GET".to_owned()
                } else {
                    std::mem::take(&mut st.method)
                },
                path: std::mem::take(&mut st.path),
                query: std::mem::take(&mut st.query),
                authority: st.authority.take(),
                host_valid,
                is_json_ct: st.is_json_ct,
                over_max_body: false,
                is_ws_upgrade: is_ws_connect,
                is_connect_tunnel,
                streaming_body: streaming,
                headers: std::mem::take(&mut st.headers),
                trailers: Vec::new(),
                body: Vec::new(),
            }));
            if end_stream {
                res.events.push(H2Event::StreamData {
                    stream_id,
                    data: Vec::new(),
                    end_stream: true,
                });
            } else {
                self.active_streams.insert(stream_id, st);
            }
        } else {
            // RFC 9110 §10.1.1: a buffered request waiting on its body must get 100 Continue so
            // the client does not stall before sending DATA.
            if st.declared_cl.is_none_or(|cl| cl > 0)
                && st.headers.iter().any(|(name, val)| {
                    &**name == "expect" && val.trim().eq_ignore_ascii_case("100-continue")
                })
            {
                let block = self.begin_status_block(100);
                write_header_frames(
                    stream_id,
                    FLAG_END_HEADERS,
                    &block,
                    self.peer_max_frame_size,
                    write_buf,
                );
            }
            self.active_streams.insert(stream_id, st);
        }
        Ok(())
    }


    /// Write an HTTP/2 `1xx` informational `HEADERS` frame (`100..=199`, excluding `101`)
    /// without `END_STREAM` before the final response headers are sent.
    #[inline(always)]
    pub(super) fn take_scratch_block(&mut self) -> Vec<u8> {
        let mut block = std::mem::take(&mut self.scratch_block);
        block.clear();
        block
    }

    #[inline(always)]
    pub(super) fn restore_scratch_block(&mut self, mut block: Vec<u8>) {
        block.clear();
        if block.capacity() > 4096 {
            block.shrink_to(128);
        }
        self.scratch_block = block;
    }

    #[inline(always)]
    pub(super) fn begin_status_block(&mut self, status: u16) -> Vec<u8> {
        let mut block = Vec::with_capacity(64);
        self.encoder.begin(&mut block);
        let mut digits = itoa::Buffer::new();
        self.encoder
            .field(":status", digits.format(status).as_bytes(), &mut block);
        block
    }

    #[inline(always)]
    pub(super) fn is_omitted_non_body_header(name: &str) -> bool {
        matches!(
            name,
            "connection"
                | "keep-alive"
                | "transfer-encoding"
                | "upgrade"
                | "proxy-connection"
                | "te"
                | "content-length"
        )
    }

    pub fn write_informational(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) -> bool {
        if !(100..=199).contains(&status) || status == 101 {
            return false;
        }
        if !self.open_response_streams.contains_key(&stream_id) {
            return false;
        }
        let headers: Vec<_> = headers
            .iter()
            .map(|&(name, value)| (name.to_ascii_lowercase(), value))
            .collect();
        if headers
            .iter()
            .any(|(name, value)| invalid_field(name, value))
        {
            return false;
        }
        let mut block = self.begin_status_block(status);
        for (name, value) in headers {
            if Self::is_omitted_non_body_header(name.as_str()) {
                continue;
            }
            crate::with_latin1(value, |v| self.encoder.field(&name, v, &mut block));
        }
        write_header_frames(
            stream_id,
            FLAG_END_HEADERS,
            &block,
            self.peer_max_frame_size,
            out,
        );
        true
    }

    /// Write a complete buffered HTTP/2 response (`HEADERS` + `DATA` frames) and finish the stream.
    pub fn write_response(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
        out: &mut Vec<u8>,
    ) {
        if self.open_response_streams.remove(&stream_id).is_none() {
            // The peer reset this stream (or it never existed): nothing is owed, and a body queued
            // behind a window that will never open would sit in memory until the connection ends.
            return;
        }
        let bodyless = matches!(status, 204 | 205 | 304);
        let body_bytes = if bodyless {
            &[][..]
        } else {
            body.unwrap_or(&[])
        };
        // Checked before the bytes are added, so one response of any size still goes out.
        if !body_bytes.is_empty() && self.queued_response_bytes() >= self.cfg.max_send_buffer {
            self.reset_stream(stream_id, ERR_ENHANCE_YOUR_CALM, out);
            return;
        }
        let mut block = self.take_scratch_block();
        let mut length_digits = itoa::Buffer::new();
        let cl_str = if !bodyless {
            let has_cl = headers
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("content-length"));
            if has_cl {
                None
            } else {
                Some(length_digits.format(body_bytes.len()))
            }
        } else {
            None
        };
        self.encode_response(status, headers, cl_str, &mut block);
        if bodyless {
            self.response_trailers.remove(&stream_id);
        }
        let has_trailers = self.response_trailers.contains_key(&stream_id);
        let end_on_headers = body_bytes.is_empty() && !has_trailers;
        let hflags = FLAG_END_HEADERS | if end_on_headers { FLAG_END_STREAM } else { 0 };
        write_header_frames(stream_id, hflags, &block, self.peer_max_frame_size, out);
        self.restore_scratch_block(block);
        if end_on_headers {
            self.early_credit.remove(&stream_id);
            self.stream_priorities.remove(&stream_id);
        } else {
            self.queue_data(stream_id, body_bytes, true, out);
        }
    }

    /// Write the opening `HEADERS` frame for a streamed HTTP/2 response.
    pub fn write_stream_head(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        content_length: Option<u64>,
        out: &mut Vec<u8>,
    ) {
        // The peer may have reset the stream: no frame is owed, and the encoder stays untouched.
        if !self.open_response_streams.contains_key(&stream_id) {
            return;
        }
        // A non-2xx answer to CONNECT rejects the tunnel: stop delivering inbound DATA.
        if !(200..=299).contains(&status)
            && self
                .active_streams
                .get(&stream_id)
                .is_some_and(|st| st.is_connect_tunnel)
        {
            self.active_streams.remove(&stream_id);
            self.paused_recv_streams.remove(&stream_id);
            self.drain_stream(stream_id, false);
        }
        let mut block = self.take_scratch_block();
        let mut length_digits = itoa::Buffer::new();
        let cl_str = content_length.map(|n| length_digits.format(n));
        self.encode_response(status, headers, cl_str, &mut block);
        write_header_frames(
            stream_id,
            FLAG_END_HEADERS,
            &block,
            self.peer_max_frame_size,
            out,
        );
        self.restore_scratch_block(block);
        if !self.out_streams.contains_key(&stream_id) {
            let os = self.new_out_stream(stream_id);
            self.out_streams.insert(stream_id, os);
        }
    }


    /// Accept an HTTP/2 `CONNECT` stream (RFC 9113 §8.5) with a `2xx` status without `END_STREAM`.
    pub fn write_connect_response(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) -> bool {
        if !(200..=299).contains(&status) || !self.open_response_streams.contains_key(&stream_id) {
            return false;
        }
        let mut block = self.begin_status_block(status);
        for &(k, v) in headers {
            let lower = k.to_ascii_lowercase();
            if Self::is_omitted_non_body_header(lower.as_str()) || invalid_field(&lower, v) {
                continue;
            }
            crate::with_latin1(v, |v| self.encoder.field(&lower, v, &mut block));
        }
        write_header_frames(
            stream_id,
            FLAG_END_HEADERS,
            &block,
            self.peer_max_frame_size,
            out,
        );
        if !self.out_streams.contains_key(&stream_id) {
            let os = self.new_out_stream(stream_id);
            self.out_streams.insert(stream_id, os);
        }
        true
    }

    /// Accept an RFC 8441 Extended CONNECT WebSocket tunnel with `:status 200` (without `END_STREAM`).
    pub fn write_ws_connect_response(
        &mut self,
        stream_id: u32,
        headers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) -> bool {
        if !self.open_response_streams.contains_key(&stream_id) {
            return false;
        }
        let mut block = self.take_scratch_block();
        self.encode_response(200, headers, None, &mut block);
        write_header_frames(
            stream_id,
            FLAG_END_HEADERS,
            &block,
            self.peer_max_frame_size,
            out,
        );
        self.restore_scratch_block(block);
        if !self.out_streams.contains_key(&stream_id) {
            let os = self.new_out_stream(stream_id);
            self.out_streams.insert(stream_id, os);
        }
        true
    }


    /// Fields to send after the response body on `stream_id`, set before the body ends. Returns
    /// `false` when the stream takes no response, or a field cannot be a trailer.
    pub fn set_response_trailers(&mut self, stream_id: u32, trailers: &[(&str, &str)]) -> bool {
        if !self.open_response_streams.contains_key(&stream_id) {
            return false;
        }
        let mut block = Vec::new();
        for &(name, value) in trailers {
            let name = name.to_ascii_lowercase();
            if invalid_trailer_field(&name, value) {
                return false;
            }
            crate::with_latin1(value, |v| encode_stateless(&name, v, &mut block));
        }
        if block.is_empty() {
            self.response_trailers.remove(&stream_id);
        } else {
            self.response_trailers.insert(stream_id, block);
        }
        true
    }

}
