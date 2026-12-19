//! RFC 9113 HTTP/2 + RFC 7541 HPACK implementation for `nifra-http2`.

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};

pub mod conn;
mod conn_out;
mod flow;
pub mod frame;
pub mod hpack;
mod hpack_table;
pub mod stream;

pub use conn::{H2Config, H2Conn, MAX_CONCURRENT_STREAMS};
pub use flow::DataOutcome;
pub use frame::CLIENT_PREFACE;
pub use hpack::{
    encode_response_header_block, encode_response_headers, HpackDecoder, HpackEncoder,
};
pub use stream::{H2Event, H2Request};

/// Fast non-cryptographic multiply-shift hasher for bounded `u32` HTTP/2 stream IDs
/// (`MAX_CONCURRENT_STREAMS = 128`).
#[derive(Default)]
pub struct U32Hasher(u64);

impl Hasher for U32Hasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }

    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = self
                .0
                .wrapping_mul(0x517c_c1b7_2722_0a95)
                .wrapping_add(u64::from(b));
        }
    }

    #[inline]
    fn write_u32(&mut self, i: u32) {
        let h = u64::from(i).wrapping_mul(0x517c_c1b7_2722_0a95);
        self.0 = h ^ (h >> 32);
    }
}

pub type U32BuildHasher = BuildHasherDefault<U32Hasher>;
pub type U32Map<V> = HashMap<u32, V, U32BuildHasher>;
pub type U32Set = HashSet<u32, U32BuildHasher>;

#[cfg(test)]
mod tests {
    use super::frame::{
        write_frame_header, write_settings, FrameHeader, CLIENT_PREFACE, FLAG_END_HEADERS,
        FLAG_END_STREAM, TYPE_HEADERS, TYPE_SETTINGS,
    };
    use super::{H2Conn, H2Event, HpackDecoder};
    use crate::h1::ParseLimits;

    #[test]
    fn hpack_decodes_huffman_and_dynamic_entries() {
        let mut dec = HpackDecoder::new(4096);
        // RFC 7541 C.4.1: :method GET (0x82), :scheme http (0x86), :path / (0x84),
        // :authority www.example.com (Huffman: 0x41 0x8c 0xf1e3c2e5f23a6ba0ab90f4ff)
        let block = [
            0x82, 0x86, 0x84, 0x41, 0x8c, 0xf1, 0xe3, 0xc2, 0xe5, 0xf2, 0x3a, 0x6b, 0xa0, 0xab,
            0x90, 0xf4, 0xff,
        ];
        let hdrs = dec.decode(&block, 64, 16 * 1024).expect("decode C.4.1");
        assert_eq!(hdrs[0], (":method".into(), "GET".into()));
        assert_eq!(hdrs[3], (":authority".into(), "www.example.com".into()));
    }

    #[test]
    fn h2_conn_parses_preface_and_get_stream() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut wire = Vec::new();
        wire.extend_from_slice(CLIENT_PREFACE);
        write_settings(&mut wire, &[]);
        // Stream 1 GET / with END_STREAM | END_HEADERS
        let hpack = [0x82u8, 0x86, 0x84];
        write_frame_header(
            &mut wire,
            hpack.len(),
            TYPE_HEADERS,
            FLAG_END_STREAM | FLAG_END_HEADERS,
            1,
        );
        wire.extend_from_slice(&hpack);

        let mut events = Vec::new();
        let mut reply = Vec::new();
        let (consumed, close) = conn.feed(&wire, &mut events, &mut reply);
        assert_eq!(consumed, wire.len());
        assert!(!close);
        assert_eq!(events.len(), 1);
        let H2Event::Request(req) = &events[0] else {
            panic!("expected request event");
        };
        assert_eq!(req.stream_id, 1);
        assert_eq!(req.method, "GET");
        assert_eq!(req.path, "/");
        // First reply frame must be server SETTINGS
        let first = FrameHeader::parse(&reply).expect("server settings frame");
        assert_eq!(first.frame_type, TYPE_SETTINGS);
    }

    use super::frame::{ERR_REFUSED_STREAM, TYPE_RST_STREAM};
    use super::MAX_CONCURRENT_STREAMS;

    fn preface_and_settings(settings: &[(u16, u32)]) -> Vec<u8> {
        let mut wire = Vec::new();
        wire.extend_from_slice(CLIENT_PREFACE);
        write_settings(&mut wire, settings);
        wire
    }

    fn get_headers(wire: &mut Vec<u8>, stream_id: u32, block: &[u8]) {
        write_frame_header(
            wire,
            block.len(),
            TYPE_HEADERS,
            FLAG_END_STREAM | FLAG_END_HEADERS,
            stream_id,
        );
        wire.extend_from_slice(block);
    }

    fn frames(buf: &[u8]) -> Vec<(FrameHeader, &[u8])> {
        let mut out = Vec::new();
        let mut pos = 0;
        while let Some(h) = FrameHeader::parse(&buf[pos..]) {
            let end = pos + 9 + h.length;
            out.push((h, &buf[pos + 9..end]));
            pos = end;
        }
        out
    }

    #[test]
    fn streams_beyond_the_advertised_limit_are_refused_not_dispatched() {
        // Generated across how many requests are already being answered x how many arrive at once.
        for already_open in [0usize, 1, 100, MAX_CONCURRENT_STREAMS] {
            let mut conn = H2Conn::new(ParseLimits::default());
            conn.set_dispatched_open(already_open);
            let mut wire = preface_and_settings(&[]);
            for i in 0..(MAX_CONCURRENT_STREAMS as u32 * 3) {
                get_headers(&mut wire, 2 * i + 1, &[0x82, 0x86, 0x84]);
            }
            let (mut events, mut reply) = (Vec::new(), Vec::new());
            let (_, close) = conn.feed(&wire, &mut events, &mut reply);
            assert!(!close, "refusing a stream must not end the connection");
            assert_eq!(
                events.len(),
                MAX_CONCURRENT_STREAMS - already_open,
                "already_open={already_open}"
            );
            let refused = frames(&reply)
                .into_iter()
                .filter(|(h, p)| {
                    h.frame_type == TYPE_RST_STREAM
                        && u32::from_be_bytes([p[0], p[1], p[2], p[3]]) == ERR_REFUSED_STREAM
                })
                .count();
            assert_eq!(refused, MAX_CONCURRENT_STREAMS * 3 - events.len());
        }
    }

    #[test]
    fn a_peer_header_table_size_of_zero_does_not_break_our_decoder() {
        // SETTINGS_HEADER_TABLE_SIZE limits our (never-indexing) encoder, not the table the peer
        // still uses when encoding requests to us.
        for table_size in [0u32, 128, 4096, 65_536] {
            let mut conn = H2Conn::new(ParseLimits::default());
            let mut wire = preface_and_settings(&[(1, table_size)]);
            // :authority "x" literal with incremental indexing, then the same via dynamic index 62.
            get_headers(&mut wire, 1, &[0x82, 0x86, 0x84, 0x41, 0x01, b'x']);
            get_headers(&mut wire, 3, &[0x82, 0x86, 0x84, 0xbe]);
            let (mut events, mut reply) = (Vec::new(), Vec::new());
            let (_, close) = conn.feed(&wire, &mut events, &mut reply);
            assert!(!close, "table_size={table_size}");
            assert_eq!(events.len(), 2, "table_size={table_size}");
        }
    }

    #[test]
    fn the_first_response_block_after_a_table_size_setting_opens_with_a_size_update() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let wire = preface_and_settings(&[(1, 0)]);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        conn.feed(&wire, &mut events, &mut reply);
        let block_of = |out: &[u8]| {
            let (h, payload) = frames(out).into_iter().next().expect("one frame");
            assert_eq!(h.frame_type, TYPE_HEADERS);
            payload.to_vec()
        };
        let mut first = Vec::new();
        conn.encode_head(1, 200, &[], true, &mut first);
        assert_eq!(
            block_of(&first)[0],
            0x20,
            "table size update to 0 comes first"
        );
        let mut second = Vec::new();
        conn.encode_head(3, 200, &[], true, &mut second);
        assert_eq!(
            block_of(&second),
            vec![0x88],
            "only the first block carries it"
        );
    }

    #[test]
    fn h2_applies_table_size_update_to_trailer_block() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let wire = preface_and_settings(&[(1, 0)]);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        conn.feed(&wire, &mut events, &mut reply);
        let mut out = Vec::new();
        conn.encode_trailers(1, &[("x-done", "1")], &mut out);
        let (h, payload) = frames(&out).into_iter().next().expect("trailer frame");
        assert_eq!(h.frame_type, TYPE_HEADERS);
        assert_eq!(
            payload[0], 0x20,
            "trailer block must emit table size update"
        );
    }

    #[test]
    fn h2_tracks_terminal_completion_separately_from_drain() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut wire = preface_and_settings(&[]);
        get_headers(&mut wire, 1, &[0x82, 0x86, 0x84]);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        conn.feed(&wire, &mut events, &mut reply);
        assert_eq!(events.len(), 1);
        let mut out = Vec::new();
        conn.encode_head(1, 200, &[], false, &mut out);
        let big = vec![b'x'; 80_000];
        assert_eq!(
            conn.encode_data(1, &big, false, &mut out),
            super::DataOutcome::Backpressured
        );
        let mut wu = Vec::new();
        for sid in [0u32, 1u32] {
            write_frame_header(&mut wu, 4, super::frame::TYPE_WINDOW_UPDATE, 0, sid);
            wu.extend_from_slice(&200_000u32.to_be_bytes());
        }
        events.clear();
        reply.clear();
        conn.feed(&wu, &mut events, &mut reply);
        assert_eq!(conn.take_drained(), vec![1]);
        let mut flood = Vec::new();
        for i in 1..=(MAX_CONCURRENT_STREAMS as u32) {
            get_headers(&mut flood, 2 * i + 1, &[0x82, 0x86, 0x84]);
        }
        events.clear();
        reply.clear();
        conn.feed(&flood, &mut events, &mut reply);
        assert_eq!(events.len(), MAX_CONCURRENT_STREAMS - 1);
    }

    #[test]
    fn h2_registers_protocol_open_after_request_trailers_and_preserves_non_utf8() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut wire = preface_and_settings(&[]);
        write_frame_header(&mut wire, 3, TYPE_HEADERS, FLAG_END_HEADERS, 1);
        wire.extend_from_slice(&[0x83, 0x86, 0x84]);
        let trailer_block = [0x00u8, 0x05, b'x', b'-', b's', b'i', b'g', 0x01, 0xE9];
        write_frame_header(
            &mut wire,
            trailer_block.len(),
            TYPE_HEADERS,
            FLAG_END_STREAM | FLAG_END_HEADERS,
            1,
        );
        wire.extend_from_slice(&trailer_block);

        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);
        assert_eq!(events.len(), 1);
        let H2Event::Request(req) = &events[0] else {
            panic!("expected request");
        };
        assert_eq!(
            req.trailers,
            vec![("x-sig".to_owned(), "\u{00E9}".to_owned())]
        );

        let mut flood = Vec::new();
        for i in 1..=(MAX_CONCURRENT_STREAMS as u32) {
            get_headers(&mut flood, 2 * i + 1, &[0x82, 0x86, 0x84]);
        }
        events.clear();
        reply.clear();
        conn.feed(&flood, &mut events, &mut reply);
        assert_eq!(events.len(), MAX_CONCURRENT_STREAMS - 1);
    }

    #[test]
    fn h2_resets_malformed_content_length_stream_without_closing_conn() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut wire = preface_and_settings(&[]);
        let bad_block = [0x83u8, 0x86, 0x84, 0x0f, 0x0d, 0x01, b'5'];
        get_headers(&mut wire, 1, &bad_block);
        get_headers(&mut wire, 3, &[0x82, 0x86, 0x84]);

        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let (_, close) = conn.feed(&wire, &mut events, &mut reply);
        assert!(!close);
        assert!(frames(&reply)
            .iter()
            .any(|(h, _)| h.frame_type == TYPE_RST_STREAM && h.stream_id == 1));
        assert!(events
            .iter()
            .any(|ev| matches!(ev, H2Event::Request(r) if r.stream_id == 3)));
    }

    #[test]
    fn h2_reset_stream_releases_slot_before_next_frame_and_end_stream_stays_counted() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let mut wire = preface_and_settings(&[]);
        for i in 0..(MAX_CONCURRENT_STREAMS as u32) {
            get_headers(&mut wire, 2 * i + 1, &[0x82, 0x86, 0x84]);
        }
        write_frame_header(&mut wire, 4, TYPE_RST_STREAM, 0, 1);
        wire.extend_from_slice(&0u32.to_be_bytes());
        let extra_sid = 2 * (MAX_CONCURRENT_STREAMS as u32) + 1;
        get_headers(&mut wire, extra_sid, &[0x82, 0x86, 0x84]);

        let (mut events, mut reply) = (Vec::new(), Vec::new());
        conn.feed(&wire, &mut events, &mut reply);
        assert!(events
            .iter()
            .any(|ev| matches!(ev, H2Event::Request(r) if r.stream_id == extra_sid)));

        let mut out = Vec::new();
        conn.encode_head(extra_sid, 200, &[], false, &mut out);
        let big = vec![b'z'; 80_000];
        assert_eq!(
            conn.encode_data(extra_sid, &big, true, &mut out),
            super::DataOutcome::Backpressured
        );
        let mut one_more = Vec::new();
        get_headers(&mut one_more, extra_sid + 2, &[0x82, 0x86, 0x84]);
        events.clear();
        reply.clear();
        conn.feed(&one_more, &mut events, &mut reply);
        assert!(events.is_empty());

        let mut wu = Vec::new();
        for sid in [0u32, extra_sid] {
            write_frame_header(&mut wu, 4, super::frame::TYPE_WINDOW_UPDATE, 0, sid);
            wu.extend_from_slice(&200_000u32.to_be_bytes());
        }
        events.clear();
        reply.clear();
        conn.feed(&wu, &mut events, &mut reply);
        let _ = conn.take_drained();
        let mut after_drain = Vec::new();
        get_headers(&mut after_drain, extra_sid + 4, &[0x82, 0x86, 0x84]);
        events.clear();
        reply.clear();
        conn.feed(&after_drain, &mut events, &mut reply);
        assert_eq!(events.len(), 1);
    }

    #[test]
    fn response_block_preserves_latin1_empty_trailers_and_head_content_length() {
        let mut conn = H2Conn::new(ParseLimits::default());
        let wire = preface_and_settings(&[]);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        conn.feed(&wire, &mut events, &mut reply);

        // Non-ASCII response header + empty trailers: emits HEADERS + DATA(END_STREAM) only.
        let mut out = Vec::new();
        conn.encode_response_block_with_trailers(
            1,
            200,
            b"x-latin1: caf\xE9\r\nconnection: keep-alive\r\n",
            b"Sat, 19 Dec 2026 00:00:00 GMT",
            b"hi",
            &[],
            &mut out,
        );
        let parsed = frames(&out);
        assert_eq!(parsed.len(), 2, "HEADERS + DATA only when trailers empty");
        assert_eq!(parsed[0].0.frame_type, TYPE_HEADERS);
        assert_eq!(parsed[1].0.frame_type, super::frame::TYPE_DATA);
        assert_ne!(parsed[1].0.flags & FLAG_END_STREAM, 0);
        assert_eq!(conn.protocol_open_len(), 0);

        let mut dec = HpackDecoder::new(4096);
        let hdrs = dec.decode(parsed[0].1, 64, 4096).expect("decode response");
        assert!(hdrs.contains(&("x-latin1".to_owned(), "caf\u{00E9}".to_owned())));
        assert!(!hdrs.iter().any(|(k, _)| k == "connection"));
        assert!(hdrs.contains(&("content-length".to_owned(), "2".to_owned())));

        // HEAD response with content-length: 0 and empty body: single content-length, HEADERS(END_STREAM).
        let mut head_out = Vec::new();
        conn.encode_response_block_with_trailers(
            3,
            200,
            b"content-length: 0\r\n",
            b"",
            b"",
            &[],
            &mut head_out,
        );
        let head_frames = frames(&head_out);
        assert_eq!(head_frames.len(), 1);
        assert_ne!(head_frames[0].0.flags & FLAG_END_STREAM, 0);
        let head_hdrs = dec
            .decode(head_frames[0].1, 64, 4096)
            .expect("decode head response");
        let cls: Vec<&str> = head_hdrs
            .iter()
            .filter(|(k, _)| k == "content-length")
            .map(|(_, v)| v.as_str())
            .collect();
        assert_eq!(cls, vec!["0"]);
    }
}
