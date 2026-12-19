//! RFC 9113 HTTP/2 + RFC 7541 HPACK implementation for `nifra-http2`.

pub mod conn;
mod conn_out;
mod flow;
pub mod frame;
pub mod hpack;
mod hpack_table;
pub mod stream;

pub use conn::{H2Conn, MAX_CONCURRENT_STREAMS};
pub use flow::DataOutcome;
pub use frame::CLIENT_PREFACE;
pub use hpack::{encode_response_headers, HpackDecoder};
pub use stream::{H2Event, H2Request};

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
}
