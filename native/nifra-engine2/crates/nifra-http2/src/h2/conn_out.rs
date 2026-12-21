//! Outbound HTTP/2 response, trailer, DATA, RST_STREAM encoders, and SETTINGS handler for `H2Conn`.

use super::conn::H2Conn;
use super::flow::DataOutcome;
use super::frame::{
    write_headers_block, write_rst_stream, write_settings_ack, FrameHeader, DEFAULT_MAX_FRAME_SIZE,
    ERR_FLOW_CONTROL_ERROR, ERR_FRAME_SIZE_ERROR, ERR_NO_ERROR, ERR_PROTOCOL_ERROR,
    ERR_REFUSED_STREAM, FLAG_ACK, MAX_ALLOWED_FRAME_SIZE, SETTINGS_ENABLE_PUSH,
    SETTINGS_HEADER_TABLE_SIZE, SETTINGS_INITIAL_WINDOW_SIZE, SETTINGS_MAX_FRAME_SIZE,
};

impl H2Conn {
    /// Encode a complete HTTP/2 response (HEADERS + optional DATA + optional trailing HEADERS).
    pub fn encode_response(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        body: &[u8],
        out: &mut Vec<u8>,
    ) {
        self.encode_response_with_trailers(stream_id, status, headers, body, &[], out);
    }

    /// Encode a complete HTTP/2 response with optional trailing HEADERS frame.
    pub fn encode_response_with_trailers(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        body: &[u8],
        trailers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) {
        self.settle_connect_status(stream_id, status);
        let has_trailers = !trailers.is_empty();
        self.encode_head(
            stream_id,
            status,
            headers,
            body.is_empty() && !has_trailers,
            out,
        );
        // A head that ended the response has already credited it.
        if !body.is_empty() || has_trailers {
            self.finish_response_body_and_trailers(stream_id, body, trailers, out);
        }
    }

    /// Encode a complete HTTP/2 response directly from an HTTP/1.1 header block (`name: val\r\n`)
    /// with zero per-header heap allocations. Returns `false` if the stream was reset on overflow.
    #[allow(clippy::too_many_arguments)]
    pub fn encode_response_block_with_trailers(
        &mut self,
        stream_id: u32,
        status: u16,
        block: &[u8],
        date_text: &[u8],
        body: &[u8],
        trailers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) -> bool {
        self.settle_connect_status(stream_id, status);
        let has_trailers = !trailers.is_empty();
        let end_head = body.is_empty() && !has_trailers;
        self.hpack_scratch.clear();
        self.encoder.encode_response_header_block(
            status,
            block,
            date_text,
            body.len(),
            &mut self.hpack_scratch,
        );
        write_headers_block(
            out,
            stream_id,
            &self.hpack_scratch,
            end_head,
            self.peer_max_frame_size,
        );
        if end_head {
            self.flow.remove_stream(stream_id);
            self.finish_local_send(stream_id);
            self.on_response_complete();
            return true;
        }
        self.finish_response_body_and_trailers(stream_id, body, trailers, out)
    }

    fn finish_response_body_and_trailers(
        &mut self,
        stream_id: u32,
        body: &[u8],
        trailers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) -> bool {
        let has_trailers = !trailers.is_empty();
        if !body.is_empty() {
            let outcome = self.flow.write_data(
                stream_id,
                body,
                !has_trailers,
                self.peer_max_frame_size,
                out,
            );
            if has_trailers {
                if outcome == DataOutcome::Sent {
                    self.encode_trailers(stream_id, trailers, out);
                } else if outcome == DataOutcome::Backpressured {
                    let owned = trailers
                        .iter()
                        .map(|&(k, v)| (k.to_owned(), v.to_owned()))
                        .collect();
                    self.flow.set_trailers(stream_id, owned);
                } else if outcome == DataOutcome::Overflow {
                    self.protocol_open.remove(&stream_id);
                    self.retire_receive_state(stream_id);
                    return false;
                }
            } else if outcome == DataOutcome::Sent {
                self.finish_local_send(stream_id);
                self.on_response_complete();
            } else if outcome == DataOutcome::Overflow {
                self.protocol_open.remove(&stream_id);
                self.retire_receive_state(stream_id);
                return false;
            }
        } else if has_trailers {
            self.encode_trailers(stream_id, trailers, out);
        } else {
            self.flow.remove_stream(stream_id);
            self.finish_local_send(stream_id);
            self.on_response_complete();
        }
        true
    }

    /// Encode HTTP/2 response HEADERS frame (for streaming or 1xx informational).
    pub fn encode_head(
        &mut self,
        stream_id: u32,
        status: u16,
        headers: &[(&str, &str)],
        end_stream: bool,
        out: &mut Vec<u8>,
    ) {
        self.settle_connect_status(stream_id, status);
        self.hpack_scratch.clear();
        self.encoder
            .encode_response_headers(status, headers, &mut self.hpack_scratch);
        write_headers_block(
            out,
            stream_id,
            &self.hpack_scratch,
            end_stream,
            self.peer_max_frame_size,
        );
        if end_stream {
            self.flow.remove_stream(stream_id);
            self.finish_local_send(stream_id);
            self.on_response_complete();
        }
    }

    /// Encode trailing HTTP/2 HEADERS frame with `END_STREAM | END_HEADERS`.
    pub fn encode_trailers(
        &mut self,
        stream_id: u32,
        trailers: &[(&str, &str)],
        out: &mut Vec<u8>,
    ) {
        self.hpack_scratch.clear();
        self.encoder
            .encode_trailers(trailers, &mut self.hpack_scratch);
        write_headers_block(
            out,
            stream_id,
            &self.hpack_scratch,
            true,
            self.peer_max_frame_size,
        );
        self.flow.remove_stream(stream_id);
        self.finish_local_send(stream_id);
        self.on_response_complete();
    }

    /// Queue trailing headers behind flow-blocked DATA until the queue drains.
    pub fn queue_trailers(&mut self, stream_id: u32, trailers: Vec<(String, String)>) {
        self.flow.set_trailers(stream_id, trailers);
    }

    pub fn encode_data(
        &mut self,
        stream_id: u32,
        chunk: &[u8],
        end_stream: bool,
        out: &mut Vec<u8>,
    ) -> DataOutcome {
        let outcome =
            self.flow
                .write_data(stream_id, chunk, end_stream, self.peer_max_frame_size, out);
        if outcome == DataOutcome::Overflow {
            self.protocol_open.remove(&stream_id);
            self.retire_receive_state(stream_id);
        } else if end_stream && outcome == DataOutcome::Sent {
            self.finish_local_send(stream_id);
            self.on_response_complete();
        }
        outcome
    }

    /// Refuse a stream the application cannot take (`REFUSED_STREAM`: safe for the peer to retry).
    pub fn encode_refused(&mut self, stream_id: u32, out: &mut Vec<u8>) {
        self.flow.remove_stream(stream_id);
        self.protocol_open.remove(&stream_id);
        self.retire_receive_state(stream_id);
        write_rst_stream(out, stream_id, ERR_REFUSED_STREAM);
    }

    pub fn encode_rst(&mut self, stream_id: u32, out: &mut Vec<u8>) {
        self.flow.remove_stream(stream_id);
        self.protocol_open.remove(&stream_id);
        self.retire_receive_state(stream_id);
        write_rst_stream(out, stream_id, ERR_NO_ERROR);
    }

    pub(super) fn handle_settings(
        &mut self,
        hdr: FrameHeader,
        payload: &[u8],
        out_reply: &mut Vec<u8>,
    ) -> Result<(), u32> {
        if hdr.stream_id != 0 {
            return Err(ERR_PROTOCOL_ERROR);
        }
        if (hdr.flags & FLAG_ACK) != 0 {
            if !payload.is_empty() {
                return Err(ERR_FRAME_SIZE_ERROR);
            }
            self.on_local_settings_acked();
            return Ok(());
        }
        if !payload.len().is_multiple_of(6) {
            return Err(ERR_FRAME_SIZE_ERROR);
        }
        let mut window_updates = Vec::new();
        for chunk in payload.as_chunks::<6>().0 {
            let id = u16::from_be_bytes([chunk[0], chunk[1]]);
            let val = u32::from_be_bytes([chunk[2], chunk[3], chunk[4], chunk[5]]);
            match id {
                SETTINGS_HEADER_TABLE_SIZE => self.encoder.set_peer_max_size(val as usize),
                SETTINGS_MAX_FRAME_SIZE => {
                    let sz = val as usize;
                    if !(DEFAULT_MAX_FRAME_SIZE..=MAX_ALLOWED_FRAME_SIZE).contains(&sz) {
                        return Err(ERR_PROTOCOL_ERROR);
                    }
                    self.peer_max_frame_size = sz;
                }
                SETTINGS_INITIAL_WINDOW_SIZE => {
                    if val > 0x7FFF_FFFF {
                        return Err(ERR_FLOW_CONTROL_ERROR);
                    }
                    window_updates.push(val);
                }
                // RFC 9113 6.5.2: the only legal values are 0 and 1.
                SETTINGS_ENABLE_PUSH if val > 1 => return Err(ERR_PROTOCOL_ERROR),
                _ => {}
            }
        }
        let mut staged = Vec::new();
        let initial_before = self.flow.initial_window();
        for val in window_updates {
            self.flow.set_initial_window(val)?;
        }
        if self.flow.initial_window() > initial_before {
            self.flow.drain_ready(self.peer_max_frame_size, &mut staged);
        }
        write_settings_ack(out_reply);
        if !staged.is_empty() {
            out_reply.extend_from_slice(&staged);
        }
        self.flush_ready_trailers(out_reply);
        self.reap_completed();
        Ok(())
    }
}
