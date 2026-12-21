use super::*;

#[test]
fn hpack_decodes_rfc7541_huffman_example() {
    // RFC 7541 C.4.1: "www.example.com" Huffman-encoded = f1e3 c2e5 f23a 6ba0 ab90 f4ff
    let encoded = [
        0xf1, 0xe3, 0xc2, 0xe5, 0xf2, 0x3a, 0x6b, 0xa0, 0xab, 0x90, 0xf4, 0xff,
    ];
    assert_eq!(huffman_decode(&encoded).unwrap(), b"www.example.com");
}

#[test]
fn h2_handles_preface_multiplexed_get_and_post() {
    let mut conn = H2Conn::new(H2Config::default());
    let mut wire = Vec::new();
    wire.extend_from_slice(CLIENT_PREFACE);
    // Empty client SETTINGS
    write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
    // Stream 1: GET / (indexed :method=GET (2), :path=/ (4), :scheme=http (6))
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &[0x82, 0x84, 0x86],
        &mut wire,
    );
    // Stream 3: POST /echo with JSON body
    let mut h3 = Vec::new();
    h3.push(0x83); // :method POST
    h3.push(0x04); // :path literal
    encode_hpack_str(b"/echo?n=1", &mut h3);
    h3.push(0x86); // :scheme http
    encode_header_pair("content-type", b"application/json", &mut h3);
    write_frame(FRAME_HEADERS, FLAG_END_HEADERS, 3, &h3, &mut wire);
    write_frame(FRAME_DATA, FLAG_END_STREAM, 3, br#"{"ok":1}"#, &mut wire);

    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert_eq!(res.consumed, wire.len());
    assert!(!res.close_after_write);
    assert_eq!(res.events.len(), 2);

    match &res.events[0] {
        H2Event::Request(r) => {
            assert_eq!(r.stream_id, 1);
            assert_eq!(r.method, "GET");
            assert_eq!(r.path, "/");
        }
        _ => panic!("expected request on stream 1"),
    }
    match &res.events[1] {
        H2Event::Request(r) => {
            assert_eq!(r.stream_id, 3);
            assert_eq!(r.method, "POST");
            assert_eq!(r.path, "/echo");
            assert_eq!(r.query, "n=1");
            assert!(r.is_json_ct);
            assert_eq!(r.body, br#"{"ok":1}"#);
        }
        _ => panic!("expected request on stream 3"),
    }

    // Write response for stream 1 and verify HEADERS + DATA framing.
    let mut resp = Vec::new();
    conn.write_response(
        1,
        200,
        &[("x-fixed", "1"), ("connection", "keep-alive")],
        Some(b"ok"),
        &mut resp,
    );
    assert!(resp.len() > 9);
    assert_eq!(resp[3], FRAME_HEADERS);
    assert_eq!(conn.active_response_streams(), 1); // stream 3 still open
}

#[test]
fn h2_content_type_is_classified_without_slicing_utf8() {
    // `application/jso` + `é` puts a char boundary-straddling byte at offset 16.
    let cases: [(&str, bool); 6] = [
        ("application/jso\u{e9}", false),
        ("application/json-evil", false),
        ("application/json", true),
        ("Application/JSON; charset=utf-8", true),
        ("application/json  ;x=1", true),
        ("text/plain", false),
    ];
    for (value, expected) in cases {
        let mut conn = H2Conn::new(H2Config::default());
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        let mut block = vec![0x82, 0x84, 0x86];
        encode_header_pair("content-type", value.as_bytes(), &mut block);
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &block,
            &mut wire,
        );
        let res = conn.feed(&wire, &mut Vec::new());
        let Some(H2Event::Request(req)) = res.events.first() else {
            panic!("expected a request for {value:?}");
        };
        assert_eq!(req.is_json_ct, expected, "{value:?}");
    }
}

fn frames(wire: &[u8]) -> Vec<(u8, u8, u32, Vec<u8>)> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos + 9 <= wire.len() {
        let len =
            ((wire[pos] as usize) << 16) | ((wire[pos + 1] as usize) << 8) | wire[pos + 2] as usize;
        let sid = u32::from_be_bytes([
            wire[pos + 5] & 0x7F,
            wire[pos + 6],
            wire[pos + 7],
            wire[pos + 8],
        ]);
        out.push((
            wire[pos + 3],
            wire[pos + 4],
            sid,
            wire[pos + 9..pos + 9 + len].to_vec(),
        ));
        pos += 9 + len;
    }
    out
}

fn data_bytes(wire: &[u8], stream: u32) -> (usize, bool) {
    let mut total = 0;
    let mut ended = false;
    for (ty, flags, sid, payload) in frames(wire) {
        if ty == FRAME_DATA && sid == stream {
            total += payload.len();
            ended |= flags & FLAG_END_STREAM != 0;
        }
    }
    (total, ended)
}

/// A connection with one open request on stream 1, past the preface and SETTINGS exchange.
fn open_conn(cfg: H2Config) -> H2Conn {
    let mut conn = H2Conn::new(cfg);
    let mut wire = CLIENT_PREFACE.to_vec();
    write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &[0x82, 0x84, 0x86],
        &mut wire,
    );
    let res = conn.feed(&wire, &mut Vec::new());
    assert!(matches!(res.events.first(), Some(H2Event::Request(_))));
    conn
}

fn initial_window(size: i32) -> Vec<u8> {
    let mut payload = vec![0, 4];
    payload.extend_from_slice(&size.to_be_bytes());
    let mut wire = Vec::new();
    write_frame(FRAME_SETTINGS, 0, 0, &payload, &mut wire);
    wire
}

fn window_update(stream: u32, inc: u32) -> Vec<u8> {
    let mut wire = Vec::new();
    write_frame(
        FRAME_WINDOW_UPDATE,
        0,
        stream,
        &inc.to_be_bytes(),
        &mut wire,
    );
    wire
}

#[test]
fn h2_a_paused_stream_is_reset_once_the_peer_overruns_its_window() {
    let (mut conn, mut wire) = {
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        let cfg = H2Config {
            stream_request_bodies: true,
            initial_window_size: 65_535,
            ..H2Config::default()
        };
        (H2Conn::new(cfg), wire)
    };
    headers_frame(&mut wire, 1, FLAG_END_HEADERS, &get_block("/", &[]));
    let mut out = Vec::new();
    conn.feed(&wire, &mut out);
    conn.set_stream_recv_paused(1, true, &mut out);

    let mut within = Vec::new();
    for len in [16_384, 16_384, 16_384, 16_383] {
        write_frame(FRAME_DATA, 0, 1, &vec![0; len], &mut within);
    }
    out.clear();
    conn.feed(&within, &mut out);
    assert!(frames(&out).iter().all(|f| f.0 != FRAME_RST_STREAM));

    let mut over = Vec::new();
    write_frame(FRAME_DATA, 0, 1, &[0], &mut over);
    out.clear();
    let res = conn.feed(&over, &mut out);
    let reset = (
        FRAME_RST_STREAM,
        0,
        1,
        ERR_FLOW_CONTROL_ERROR.to_be_bytes().to_vec(),
    );
    assert!(frames(&out).contains(&reset));
    assert!(matches!(res.events.first(), Some(H2Event::StreamReset(1))));
    assert!(!res.close_after_write);
}

#[test]
fn h2_replies_the_peer_provokes_stop_at_the_send_buffer() {
    let mut conn = open_conn(H2Config {
        max_send_buffer: 8,
        ..H2Config::default()
    });
    let mut out = Vec::new();
    let mut closed_window = Vec::new();
    write_frame(
        FRAME_SETTINGS,
        0,
        0,
        &[0, 4, 0, 0, 0, 0],
        &mut closed_window,
    );
    conn.feed(&closed_window, &mut out);
    conn.write_stream_head(1, 200, &[], None, &mut out);

    assert!(conn.write_reply(1, &[0; 8], false, &mut out));
    assert_eq!(conn.stream_queued_bytes(1), 8);
    out.clear();
    assert!(!conn.write_reply(1, &[0; 8], false, &mut out));
    let reset = (
        FRAME_RST_STREAM,
        0,
        1,
        ERR_ENHANCE_YOUR_CALM.to_be_bytes().to_vec(),
    );
    assert!(frames(&out).contains(&reset));
    assert_eq!(conn.stream_queued_bytes(1), 0);
}

#[test]
fn h2_one_reply_past_the_send_buffer_is_cut_only_if_the_window_holds_it() {
    for (window, held) in [(None, false), (Some(0u8), true)] {
        let mut conn = open_conn(H2Config {
            max_send_buffer: 8,
            ..H2Config::default()
        });
        let mut out = Vec::new();
        if let Some(size) = window {
            let mut settings = Vec::new();
            write_frame(FRAME_SETTINGS, 0, 0, &[0, 4, 0, 0, 0, size], &mut settings);
            conn.feed(&settings, &mut out);
        }
        conn.write_stream_head(1, 200, &[], None, &mut out);
        assert_eq!(conn.write_reply(1, &[0; 9], false, &mut out), !held);
        assert_eq!(conn.stream_queued_bytes(1), 0, "held={held}");
    }
}

#[test]
fn h2_response_waits_for_the_peers_flow_control_window() {
    let mut conn = open_conn(H2Config::default());
    let body = vec![7u8; 100_000];
    let mut out = Vec::new();
    conn.write_response(1, 200, &[], Some(&body), &mut out);
    // Only the default 65_535-byte window may be used, and the stream is not finished.
    assert_eq!(data_bytes(&out, 1), (65_535, false));

    // A stream-level update alone is not enough: the connection window is spent.
    let mut more = Vec::new();
    conn.feed(&window_update(1, 100_000), &mut more);
    assert_eq!(data_bytes(&more, 1), (0, false));

    // Opening the connection window releases the rest, with END_STREAM on the last frame.
    let mut rest = Vec::new();
    conn.feed(&window_update(0, 100_000), &mut rest);
    assert_eq!(data_bytes(&rest, 1), (100_000 - 65_535, true));
    assert_eq!(conn.active_response_streams(), 0);
}

#[test]
fn h2_initial_window_setting_moves_open_stream_windows() {
    let mut conn = open_conn(H2Config::default());
    let mut out = Vec::new();
    conn.write_response(1, 200, &[], Some(&vec![1u8; 70_000]), &mut out);
    assert_eq!(data_bytes(&out, 1).0, 65_535);
    // Connection window first (SETTINGS does not touch it), then a bigger stream window (983_040).
    conn.feed(&window_update(0, 1_000_000), &mut Vec::new());
    let mut settings = Vec::new();
    write_frame(FRAME_SETTINGS, 0, 0, &[0, 4, 0, 0x0F, 0, 0], &mut settings);
    let mut rest = Vec::new();
    conn.feed(&settings, &mut rest);
    assert_eq!(data_bytes(&rest, 1), (70_000 - 65_535, true));
}

#[test]
fn h2_a_reset_stream_gets_no_streamed_head() {
    let mut conn = open_conn(H2Config::default());
    let reset = frame(FRAME_RST_STREAM, 0, 1, &ERR_CANCEL.to_be_bytes());
    let open = frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        3,
        &get_headers(&[]),
    );
    conn.feed(&open, &mut Vec::new());
    conn.feed(&reset, &mut Vec::new());
    let headers = [("x-trace", "one")];
    let mut out = Vec::new();
    conn.write_stream_head(1, 200, &headers, None, &mut out);
    assert_eq!(frames(&out), vec![]);

    // A peer that never saw stream 1's head must still decode the next one.
    conn.write_stream_head(3, 200, &headers, None, &mut out);
    let mut decoder = HpackDecoder::new(4096, 1 << 20);
    let blocks = response_fields(&mut decoder, &out);
    assert!(blocks[0].contains(&("x-trace".to_string(), "one".to_string())));
}

#[test]
fn h2_queue_updates_after_a_peer_reset_and_skips_buffering_a_writable_chunk() {
    let mut conn = open_conn(H2Config::default());
    let mut out = Vec::new();
    conn.write_stream_head(1, 200, &[], None, &mut out);
    assert!(conn.write_stream_data(1, b"first", false, &mut out));
    assert_eq!(conn.out_streams.get(&1).unwrap().buf.capacity(), 0);
    assert!(conn.queued_streams.is_empty());
    conn.conn_send_window = 0;
    assert!(conn.write_stream_data(1, b"held", false, &mut out));
    assert_eq!(conn.queued_response_bytes(), 4);
    assert!(conn.queued_streams.contains(&(3, false, 1)));
    let mut reset = Vec::new();
    write_rst_stream(1, ERR_CANCEL, &mut reset);
    conn.feed(&reset, &mut out);
    assert_eq!(conn.queued_response_bytes(), 0);
    assert!(conn.queued_streams.is_empty());
}

#[test]
fn h2_streamed_response_reports_backpressure_and_resumes() {
    let mut conn = open_conn(H2Config::default());
    let mut out = Vec::new();
    conn.write_stream_head(1, 200, &[], None, &mut out);
    let chunk = vec![3u8; 512 * 1024];
    assert!(conn.write_stream_data(1, &chunk, false, &mut out));
    // 65_535 went out; the backlog is now 458_753 bytes, then 971_265, then past the 1 MiB limit.
    assert!(conn.write_stream_data(1, &chunk, false, &mut out));
    assert!(!conn.write_stream_data(1, &chunk, false, &mut out));
    let mut sink = Vec::new();
    let first = conn.feed(&window_update(0, 4_000_000), &mut sink);
    assert!(first.writable.is_empty(), "stream window is still shut");
    let second = conn.feed(&window_update(1, 4_000_000), &mut sink);
    assert_eq!(second.writable, vec![1]);
    assert_eq!(data_bytes(&sink, 1).0, 3 * 512 * 1024 - 65_535);
}

#[test]
fn h2_resets_are_counted_per_window() {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::OnceLock;
    static BASE: OnceLock<Instant> = OnceLock::new();
    static OFFSET_MS: AtomicU64 = AtomicU64::new(0);
    fn fake_now() -> Instant {
        *BASE.get_or_init(Instant::now) + Duration::from_millis(OFFSET_MS.load(Ordering::SeqCst))
    }
    let rst = |conn: &mut H2Conn, stream: u32| {
        let wire = open_and_reset(stream);
        conn.feed(&wire, &mut Vec::new()).close_after_write
    };
    let cfg = H2Config {
        max_rst_streams: 3,
        ..H2Config::default()
    };
    let mut conn = H2Conn::new(cfg);
    conn.clock = fake_now;
    let mut opening = CLIENT_PREFACE.to_vec();
    write_frame(FRAME_SETTINGS, 0, 0, &[], &mut opening);
    conn.feed(&opening, &mut Vec::new());
    // Three resets in each of many windows never trip the limit...
    for round in 0..5u64 {
        OFFSET_MS.store(round * 31_000, Ordering::SeqCst);
        for i in 0..3 {
            assert!(
                !rst(&mut conn, (round as u32) * 10 + i * 2 + 1),
                "round {round}"
            );
        }
    }
    // ...a fourth inside one window does.
    assert!(rst(&mut conn, 101));
}

#[test]
fn h2_malformed_requests_are_reset_not_dispatched() {
    let request = |extra: &[(&str, &str)], body: Option<&[u8]>| {
        let mut conn = H2Conn::new(H2Config::default());
        let mut wire = CLIENT_PREFACE.to_vec();
        write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
        let mut block = vec![0x83, 0x84, 0x86];
        for (name, value) in extra {
            encode_header_pair(name, value.as_bytes(), &mut block);
        }
        let flags = FLAG_END_HEADERS | if body.is_none() { FLAG_END_STREAM } else { 0 };
        write_frame(FRAME_HEADERS, flags, 1, &block, &mut wire);
        if let Some(body) = body {
            write_frame(FRAME_DATA, FLAG_END_STREAM, 1, body, &mut wire);
        }
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        let reset = frames(&out).iter().any(|(ty, _, sid, payload)| {
            *ty == FRAME_RST_STREAM && *sid == 1 && payload == &ERR_PROTOCOL_ERROR.to_be_bytes()
        });
        (
            res.events.iter().any(|e| matches!(e, H2Event::Request(_))),
            reset,
            res.close_after_write,
        )
    };
    assert_eq!(
        request(&[("x-ok", "fine")], Some(b"")),
        (true, false, false)
    );
    for (label, extra, body) in [
        ("CR in value", vec![("x-a", "a\r\nx-b: 1")], None),
        ("LF in value", vec![("x-a", "a\nb")], None),
        ("NUL in value", vec![("x-a", "a\0b")], None),
        ("bad name", vec![("bad name", "v")], None),
        (
            "short body",
            vec![("content-length", "5")],
            Some(&b"abc"[..]),
        ),
        (
            "long body",
            vec![("content-length", "2")],
            Some(&b"abc"[..]),
        ),
        (
            "declared body, none sent",
            vec![("content-length", "5")],
            None,
        ),
        (
            "signed length",
            vec![("content-length", "+3")],
            Some(&b"abc"[..]),
        ),
        (
            "conflicting lengths",
            vec![("content-length", "3"), ("content-length", "4")],
            Some(&b"abc"[..]),
        ),
    ] {
        assert_eq!(request(&extra, body), (false, true, false), "{label}");
    }
    assert_eq!(
        request(&[("content-length", "3")], Some(b"abc")),
        (true, false, false)
    );
}

#[test]
fn h2_hpack_table_follows_the_advertised_size_not_the_peers_setting() {
    let mut conn = H2Conn::new(H2Config::default());
    let mut wire = CLIENT_PREFACE.to_vec();
    // The peer says its own header table is 0 bytes; that governs what the server may encode with.
    write_frame(FRAME_SETTINGS, 0, 0, &[0, 1, 0, 0, 0, 0], &mut wire);
    // Stream 1 indexes x-token: v (dynamic entry 62); stream 3 refers back to it.
    let mut first = vec![0x82, 0x84, 0x86, 0x40];
    encode_hpack_str(b"x-token", &mut first);
    encode_hpack_str(b"v", &mut first);
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &first,
        &mut wire,
    );
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        3,
        &[0x82, 0x84, 0x86, 0xBE],
        &mut wire,
    );
    let res = conn.feed(&wire, &mut Vec::new());
    let requests: Vec<_> = res
        .events
        .iter()
        .filter_map(|e| match e {
            H2Event::Request(r) => Some(r),
            _ => None,
        })
        .collect();
    assert_eq!(requests.len(), 2);
    assert!(requests[1]
        .headers
        .iter()
        .any(|(k, v)| &**k == "x-token" && &**v == "v"));
    assert!(!res.close_after_write);

    // A size update above what the server advertised is a compression error.
    let mut conn = H2Conn::new(H2Config::default());
    let mut wire = CLIENT_PREFACE.to_vec();
    write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
    let mut block = vec![0x3F, 0xE2, 0x1F]; // dynamic table size update to 4097
    block.extend_from_slice(&[0x82, 0x84, 0x86]);
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &block,
        &mut wire,
    );
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(res.close_after_write);
    assert!(
        frames(&out)
            .iter()
            .any(|(ty, _, _, p)| *ty == FRAME_GOAWAY
                && p[4..8] == ERR_COMPRESSION_ERROR.to_be_bytes())
    );
}

#[test]
fn h2_non_utf8_target_resets_only_that_stream() {
    let mut conn = H2Conn::new(H2Config::default());
    let mut wire = CLIENT_PREFACE.to_vec();
    write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
    // Stream 1 indexes a good entry, then a target that is not UTF-8: table entries 63 and 62.
    let mut bad = vec![0x82, 0x86, 0x40];
    encode_hpack_str(b"x-ok", &mut bad);
    encode_hpack_str(b"1", &mut bad);
    // `:path`, literal with indexing (static name 4).
    bad.push(0x44);
    encode_hpack_str(&[b'/', 0xFF], &mut bad);
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &bad,
        &mut wire,
    );
    // Stream 3 refers to entry 63, which only resolves if the table stayed in step with the peer's
    // through the request that was refused.
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        3,
        &[0x82, 0x84, 0x86, 0xBF],
        &mut wire,
    );
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(!res.close_after_write, "the connection survives");
    let resets: Vec<u32> = frames(&out)
        .iter()
        .filter(|(ty, _, _, _)| *ty == FRAME_RST_STREAM)
        .map(|(_, _, sid, _)| *sid)
        .collect();
    assert_eq!(resets, vec![1]);
    let served: Vec<&H2Request> = res
        .events
        .iter()
        .filter_map(|e| match e {
            H2Event::Request(r) => Some(r),
            _ => None,
        })
        .collect();
    assert_eq!(served.len(), 1);
    assert_eq!(served[0].stream_id, 3);
    assert!(served[0]
        .headers
        .iter()
        .any(|(k, v)| &**k == "x-ok" && &**v == "1"));
}

/// A `GET` header block with literal, unindexed fields after the pseudo-headers.
fn get_block(path: &str, extra: &[(&str, &[u8])]) -> Vec<u8> {
    let mut block = vec![0x82, 0x86];
    let pseudo: [(&str, &[u8]); 2] = [(":path", path.as_bytes()), (":authority", b"a")];
    for (name, value) in pseudo.iter().chain(extra) {
        block.push(0x00);
        encode_hpack_str(name.as_bytes(), &mut block);
        encode_hpack_str(value, &mut block);
    }
    block
}

fn open_wire() -> (H2Conn, Vec<u8>) {
    let mut wire = CLIENT_PREFACE.to_vec();
    write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
    (H2Conn::new(H2Config::default()), wire)
}

fn requests(res: &H2FeedResult) -> Vec<&H2Request> {
    res.events
        .iter()
        .filter_map(|e| match e {
            H2Event::Request(r) => Some(r),
            _ => None,
        })
        .collect()
}

fn headers_frame(wire: &mut Vec<u8>, stream_id: u32, flags: u8, block: &[u8]) {
    write_frame(FRAME_HEADERS, flags, stream_id, block, wire);
}

const WHOLE: u8 = FLAG_END_HEADERS | FLAG_END_STREAM;

/// A literal with incremental indexing and a new name (RFC 7541 section 6.2.1).
fn indexed_literal(name: &[u8], value: &[u8]) -> Vec<u8> {
    let mut block = vec![0x40];
    encode_hpack_str(name, &mut block);
    encode_hpack_str(value, &mut block);
    block
}

#[test]
fn hpack_shares_a_repeated_field_with_its_table_entry() {
    let mut decoder = HpackDecoder::new(4096, 64 * 1024);
    let first = decoder.decode(&indexed_literal(b"x-a", b"one")).unwrap();
    let again = decoder.decode(&[0xbe]).unwrap();
    assert!(Arc::ptr_eq(&first[0].0, &again[0].0));
    assert!(Arc::ptr_eq(&first[0].1, &again[0].1));
}

#[test]
fn hpack_sizes_count_wire_bytes_not_the_bytes_of_the_text() {
    // 3 + 4 + 32 octets on the wire; the value's text is 8 bytes of UTF-8.
    let mut decoder = HpackDecoder::new(39, 39);
    let literal = indexed_literal(b"x-a", &[0xe9; 4]);
    assert_eq!(
        &*decoder.decode(&literal).unwrap()[0].1,
        "\u{e9}\u{e9}\u{e9}\u{e9}"
    );
    assert_eq!(&*decoder.decode(&[0xbe]).unwrap()[0].0, "x-a");
}

#[test]
fn h2_header_values_are_latin1() {
    let (mut conn, mut wire) = open_wire();
    headers_frame(
        &mut wire,
        1,
        WHOLE,
        &get_block("/", &[("x-raw", &[0xE9, 0xFF])]),
    );
    let res = conn.feed(&wire, &mut Vec::new());
    assert!(requests(&res)[0]
        .headers
        .iter()
        .any(|(k, v)| &**k == "x-raw" && &**v == "\u{e9}\u{ff}"));
}

#[test]
fn h2_refuses_a_target_without_a_slash_and_a_second_host() {
    let (mut conn, mut wire) = open_wire();
    headers_frame(&mut wire, 1, WHOLE, &get_block("@evil.test/x", &[]));
    headers_frame(
        &mut wire,
        3,
        WHOLE,
        &get_block("/", &[("host", b"a"), ("host", b"b")]),
    );
    let res = conn.feed(&wire, &mut Vec::new());
    assert!(requests(&res).is_empty());
}

#[test]
fn h2_host_validity_follows_the_host_field_the_url_uses() {
    let (mut conn, mut wire) = open_wire();
    headers_frame(
        &mut wire,
        1,
        WHOLE,
        &get_block("/", &[("host", b"evil.test/public?")]),
    );
    let res = conn.feed(&wire, &mut Vec::new());
    assert!(!requests(&res)[0].host_valid);
}

#[test]
fn h2_resets_the_peer_provokes_are_counted() {
    let (mut conn, mut wire) = open_wire();
    for i in 0..300u32 {
        let id = 1 + i * 2;
        headers_frame(&mut wire, id, WHOLE, &get_block("/", &[]));
        write_frame(FRAME_WINDOW_UPDATE, 0, id, &[0; 4], &mut wire);
    }
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(res.close_after_write);
    assert!(requests(&res).len() <= 101, "{}", requests(&res).len());
    assert!(
        frames(&out)
            .iter()
            .any(|(ty, _, _, p)| *ty == FRAME_GOAWAY
                && p[4..8] == ERR_ENHANCE_YOUR_CALM.to_be_bytes())
    );
}

#[test]
fn h2_a_headers_frame_still_arriving_is_an_incomplete_head() {
    let (mut conn, mut wire) = open_wire();
    conn.feed(&wire, &mut Vec::new());
    assert!(conn.oldest_incomplete_head().is_none());
    wire.clear();
    headers_frame(&mut wire, 1, WHOLE, &get_block("/", &[]));
    conn.feed(&wire[..2], &mut Vec::new());
    let began = conn.oldest_incomplete_head().expect("type not yet known");
    conn.feed(&wire[..wire.len() - 1], &mut Vec::new());
    assert_eq!(conn.oldest_incomplete_head(), Some(began));
    conn.feed(&wire, &mut Vec::new());
    assert!(conn.oldest_incomplete_head().is_none());
    // A frame of another type that is still arriving is not a head.
    wire.clear();
    write_frame(FRAME_DATA, 0, 3, b"abc", &mut wire);
    conn.feed(&wire[..wire.len() - 1], &mut Vec::new());
    assert!(conn.oldest_incomplete_head().is_none());
}

#[test]
fn h2_data_on_a_finished_stream_counts_as_a_reset() {
    let (mut conn, mut wire) = open_wire();
    headers_frame(&mut wire, 1, WHOLE, &get_block("/", &[]));
    for _ in 0..300 {
        write_frame(FRAME_DATA, FLAG_END_STREAM, 1, &[], &mut wire);
    }
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(res.close_after_write);
    let sent = frames(&out);
    assert!(sent.iter().filter(|f| f.0 == FRAME_RST_STREAM).count() <= 101);
    assert!(
        sent.iter()
            .any(|(ty, _, _, p)| *ty == FRAME_GOAWAY
                && p[4..8] == ERR_ENHANCE_YOUR_CALM.to_be_bytes())
    );
    // The handler still owed a response on it is told the stream is gone.
    assert!(res
        .events
        .iter()
        .any(|e| matches!(e, H2Event::StreamReset(1))));
}

#[test]
fn h2_data_in_flight_for_a_cut_short_upload_is_not_held_against_the_peer() {
    let (mut conn, mut wire) = open_wire();
    let block = get_block("/", &[("content-length", b"999999999999")]);
    headers_frame(&mut wire, 1, FLAG_END_HEADERS, &block);
    for _ in 0..300 {
        write_frame(FRAME_DATA, 0, 1, b"late", &mut wire);
    }
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(!res.close_after_write);
    let resets = frames(&out)
        .iter()
        .filter(|f| f.0 == FRAME_RST_STREAM)
        .count();
    assert_eq!(resets, 1);
}

#[test]
fn h2_bounds_the_bodies_one_connection_holds() {
    let (mut conn, mut wire) = open_wire();
    let mut out = Vec::new();
    conn.feed(&wire, &mut out);
    let chunk = vec![0u8; DEFAULT_MAX_FRAME_SIZE];
    let mut held = 0usize;
    for i in 0..64u32 {
        let id = 1 + i * 2;
        wire.clear();
        headers_frame(&mut wire, id, FLAG_END_HEADERS, &get_block("/", &[]));
        for _ in 0..64 {
            write_frame(FRAME_DATA, 0, id, &chunk, &mut wire);
        }
        out.clear();
        conn.feed(&wire, &mut out);
        held = conn.active_streams.values().map(|st| st.body.len()).sum();
        assert!(held <= CONN_BODY_LIMIT);
    }
    assert!(held > CONN_BODY_LIMIT / 2);
}

#[test]
fn h2_reports_output_stalled_behind_a_closed_window() {
    let mut wire = CLIENT_PREFACE.to_vec();
    write_frame(FRAME_SETTINGS, 0, 0, &[0, 4, 0, 0, 0, 0], &mut wire);
    headers_frame(&mut wire, 1, WHOLE, &get_block("/", &[]));
    let mut conn = H2Conn::new(H2Config::default());
    let mut out = Vec::new();
    conn.feed(&wire, &mut out);
    assert!(conn.output_stalled_since().is_none());
    conn.write_response(1, 200, &[], Some(b"held"), &mut out);
    assert!(conn.output_stalled_since().is_some());
    let mut update = Vec::new();
    write_frame(FRAME_WINDOW_UPDATE, 0, 1, &16u32.to_be_bytes(), &mut update);
    conn.feed(&update, &mut out);
    assert!(conn.output_stalled_since().is_none());
}

#[test]
fn h2_rapid_reset_triggers_goaway_enhance_your_calm() {
    let cfg = H2Config {
        max_rst_streams: 2,
        ..H2Config::default()
    };
    let mut conn = H2Conn::new(cfg);
    let mut wire = Vec::new();
    wire.extend_from_slice(CLIENT_PREFACE);
    write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
    for stream in [1, 3, 5] {
        wire.extend_from_slice(&open_and_reset(stream));
    }

    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(res.close_after_write);
    assert!(
        frames(&out)
            .iter()
            .any(|(ty, _, _, p)| *ty == FRAME_GOAWAY
                && p[4..8] == ERR_ENHANCE_YOUR_CALM.to_be_bytes())
    );
}

/// A connection on a clock the test moves, with one request waiting on stream 1.
fn waiting_conn(cfg: H2Config, clock: fn() -> Instant) -> H2Conn {
    let mut conn = ready_conn(cfg);
    conn.clock = clock;
    let get = frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &get_headers(&[]),
    );
    conn.feed(&get, &mut Vec::new());
    conn
}

fn response_fields(decoder: &mut HpackDecoder, out: &[u8]) -> Vec<Vec<(String, String)>> {
    frames(out)
        .iter()
        .filter(|f| f.0 == FRAME_HEADERS)
        .map(|f| {
            decoder
                .decode(&f.3)
                .unwrap()
                .iter()
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .collect()
        })
        .collect()
}

#[test]
fn response_headers_compress_and_decode_across_blocks_and_table_resizes() {
    let mut conn = ready_conn(H2Config::default());
    let mut decoder = HpackDecoder::new(4096, 1 << 20);
    let headers = [
        ("content-type", "application/json; charset=utf-8"),
        (
            "strict-transport-security",
            "max-age=31536000; includeSubDomains",
        ),
        ("set-cookie", "session=s3cret-value; HttpOnly"),
        ("x-latin", "caf\u{e9} \u{1}\u{7f}"),
    ];
    let mut sizes = Vec::new();
    for round in 0..200u32 {
        let stream = round * 2 + 1;
        // The peer shrinks and grows its table between responses.
        if let Some(size) = [(50, 0u32), (90, 80), (120, 4096)]
            .iter()
            .find(|(at, _)| *at == round)
        {
            let setting = [&1u16.to_be_bytes()[..], &size.1.to_be_bytes()].concat();
            conn.feed(&frame(FRAME_SETTINGS, 0, 0, &setting), &mut Vec::new());
        }
        let get = get_headers(&[]);
        let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
        conn.feed(&frame(FRAME_HEADERS, flags, stream, &get), &mut Vec::new());
        let unique = format!("request-{round}-{}", "z".repeat(round as usize % 70));
        let mut sent = headers.to_vec();
        sent.push(("x-request-id", &unique));
        let mut out = Vec::new();
        conn.write_response(
            stream,
            200 + (round % 3) as u16,
            &sent,
            Some(b"ok"),
            &mut out,
        );
        sizes.push(frames(&out)[0].3.len());
        let got = response_fields(&mut decoder, &out).remove(0);
        assert_eq!(got[0].0, ":status");
        for (name, value) in &sent {
            // The decoder reads latin-1, so the value comes back as it went in.
            assert!(
                got.contains(&(name.to_string(), value.to_string())),
                "round {round}: {name} in {got:?}"
            );
        }
    }
    // Repeated fields come from the table after the first response.
    assert!(sizes[1] * 2 < sizes[0], "{} then {}", sizes[0], sizes[1]);
    assert!(!decoder
        .dynamic
        .iter()
        .any(|(name, _)| &**name == "set-cookie"));
}

#[test]
fn response_trailers_close_the_stream_after_the_body() {
    let end = FLAG_END_HEADERS | FLAG_END_STREAM;
    for (body, window) in [(&b"payload"[..], 65_535u32), (b"", 65_535), (b"payload", 0)] {
        let mut conn = ready_conn(H2Config::default());
        let setting = [&4u16.to_be_bytes()[..], &window.to_be_bytes()].concat();
        conn.feed(&frame(FRAME_SETTINGS, 0, 0, &setting), &mut Vec::new());
        let get = get_headers(&[]);
        conn.feed(&frame(FRAME_HEADERS, end, 1, &get), &mut Vec::new());
        assert!(conn.set_response_trailers(1, &[("Grpc-Status", "0")]));
        assert!(!conn.set_response_trailers(1, &[(":status", "200")]));
        assert!(!conn.set_response_trailers(1, &[("content-length", "1")]));
        let mut out = Vec::new();
        conn.write_response(1, 200, &[], Some(body), &mut out);
        if window == 0 {
            // Nothing may end the stream while the body waits for the peer's window.
            assert!(!frames(&out).iter().any(|f| f.1 & FLAG_END_STREAM != 0));
            let credit = frame(FRAME_WINDOW_UPDATE, 0, 1, &100u32.to_be_bytes());
            conn.feed(&credit, &mut out);
        }
        let sent = frames(&out);
        let data: Vec<u8> = sent
            .iter()
            .filter(|f| f.0 == FRAME_DATA)
            .flat_map(|f| f.3.clone())
            .collect();
        assert_eq!(data, body);
        let last = sent.last().unwrap();
        assert_eq!((last.0, last.1, last.2), (FRAME_HEADERS, end, 1));
        assert_eq!(
            sent.iter()
                .filter(|f| f.1 & FLAG_END_STREAM != 0 && f.2 == 1)
                .count(),
            1
        );
        let mut decoder = HpackDecoder::new(4096, 1 << 20);
        let blocks = response_fields(&mut decoder, &out);
        assert_eq!(blocks[1], [("grpc-status".to_string(), "0".to_string())]);
        assert_eq!(conn.active_response_streams(), 0);
        assert!(!conn.set_response_trailers(1, &[("grpc-status", "0")]));
    }
}

#[test]
fn the_advertised_decoder_table_applies_once_it_is_acknowledged() {
    let mut conn = ready_conn(H2Config {
        header_table_size: 0,
        ..H2Config::default()
    });
    assert_eq!(conn.hpack.table_limit, HPACK_TABLE_LIMIT);
    conn.feed(&frame(FRAME_SETTINGS, FLAG_ACK, 0, &[]), &mut Vec::new());
    assert_eq!(
        (conn.hpack.table_limit, conn.hpack.max_dynamic_size),
        (0, 0)
    );
}

#[test]
fn a_bodyless_status_drops_its_trailers() {
    for status in [204, 205, 304] {
        let mut conn = ready_conn(H2Config::default());
        let end = FLAG_END_HEADERS | FLAG_END_STREAM;
        conn.feed(
            &frame(FRAME_HEADERS, end, 1, &get_headers(&[])),
            &mut Vec::new(),
        );
        assert!(conn.set_response_trailers(1, &[("x-checksum", "abc")]));
        let mut out = Vec::new();
        conn.write_response(1, status, &[], None, &mut out);
        let sent = frames(&out);
        assert_eq!((sent.len(), sent[0].0, sent[0].1), (1, FRAME_HEADERS, end));
    }
}

#[test]
fn trailers_lead_with_an_owed_table_size_update_and_keep_secrets_unindexed() {
    let mut conn = ready_conn(H2Config::default());
    let end = FLAG_END_HEADERS | FLAG_END_STREAM;
    conn.feed(
        &frame(FRAME_HEADERS, end, 1, &get_headers(&[])),
        &mut Vec::new(),
    );
    assert!(conn.set_response_trailers(1, &[("set-cookie", "id=1")]));
    conn.write_stream_head(1, 200, &[], None, &mut Vec::new());
    let setting = [&1u16.to_be_bytes()[..], &0u32.to_be_bytes()].concat();
    conn.feed(&frame(FRAME_SETTINGS, 0, 0, &setting), &mut Vec::new());
    let mut out = Vec::new();
    conn.write_stream_data(1, b"", true, &mut out);
    let sent = frames(&out);
    let block = &sent.last().expect("trailers").3;
    // Size update to 0, then a never-indexed literal naming static entry 55.
    assert_eq!(block[..3], [0x20, 0x1f, 55 - 15]);
}

#[test]
fn graceful_shutdown_serves_what_crossed_it_then_refuses_the_rest() {
    let end = FLAG_END_HEADERS | FLAG_END_STREAM;
    let get = |stream| frame(FRAME_HEADERS, end, stream, &get_headers(&[]));
    let mut conn = waiting_conn(H2Config::default(), Instant::now);
    let mut out = Vec::new();
    conn.begin_shutdown(&mut out);
    let sent = frames(&out);
    assert_eq!(
        (sent[0].0, &sent[0].3[..4]),
        (FRAME_GOAWAY, &MAX_STREAM_ID.to_be_bytes()[..])
    );
    assert_eq!(
        (sent[1].0, &sent[1].3[..]),
        (FRAME_PING, &PING_SHUTDOWN[..])
    );
    assert_eq!(requests(&conn.feed(&get(3), &mut Vec::new())).len(), 1);

    out.clear();
    let ack = frame(FRAME_PING, FLAG_ACK, 0, PING_SHUTDOWN);
    assert!(
        !conn.feed(&ack, &mut out).close_after_write,
        "responses are still owed"
    );
    assert_eq!(
        (frames(&out)[0].0, &frames(&out)[0].3[..4]),
        (FRAME_GOAWAY, &3u32.to_be_bytes()[..])
    );
    let refused = conn.feed(&get(5), &mut out);
    assert!(requests(&refused).is_empty());
    for stream in [1, 3] {
        assert!(!conn.shutdown_complete());
        conn.write_response(stream, 200, &[], Some(b"ok"), &mut out);
    }
    assert!(conn.shutdown_complete());
    assert!(!conn.tick(Instant::now(), &mut out));
}

#[test]
fn graceful_shutdown_does_not_wait_forever_for_the_ping() {
    let mut conn = ready_conn(H2Config::default());
    conn.begin_shutdown(&mut Vec::new());
    let mut out = Vec::new();
    assert!(!conn.tick(Instant::now(), &mut out));
    assert!(out.is_empty());
    assert!(!conn.tick(Instant::now() + SHUTDOWN_PING_WAIT, &mut out));
    assert_eq!(frames(&out)[0].0, FRAME_GOAWAY);
    assert!(conn.shutdown_complete());
}

#[test]
fn keepalive_pings_a_quiet_peer_and_drops_a_silent_one() {
    let second = Duration::from_secs(1);
    let mut conn = ready_conn(H2Config {
        ping_interval: Some(10 * second),
        ping_timeout: 5 * second,
        ..H2Config::default()
    });
    let start = conn.last_heard.unwrap();
    let mut out = Vec::new();
    assert!(!conn.tick(start + 9 * second, &mut out));
    assert!(out.is_empty());
    assert!(!conn.tick(start + 10 * second, &mut out));
    assert_eq!(
        (frames(&out)[0].0, &frames(&out)[0].3[..]),
        (FRAME_PING, &PING_KEEPALIVE[..])
    );
    assert!(!conn.tick(start + 14 * second, &mut out));
    conn.feed(&frame(FRAME_PING, FLAG_ACK, 0, PING_KEEPALIVE), &mut out);
    // The answer restarts the quiet period; the next unanswered probe ends the connection.
    let asked = conn.last_heard.unwrap() + 10 * second;
    out.clear();
    assert!(!conn.tick(asked - second, &mut out));
    assert!(out.is_empty());
    assert!(!conn.tick(asked, &mut out));
    assert!(!conn.tick(asked + 4 * second, &mut out));
    assert!(conn.tick(asked + 5 * second, &mut out));
}

#[test]
fn configured_windows_frame_and_table_sizes_are_advertised_and_enforced() {
    let cfg = H2Config {
        initial_window_size: 70_000,
        connection_window_size: 100_000,
        max_frame_size: 32_768,
        header_table_size: 8192,
        ..H2Config::default()
    };
    let mut conn = H2Conn::new(cfg);
    let mut out = Vec::new();
    conn.ensure_server_preface(&mut out);
    let sent = frames(&out);
    let settings: Vec<(u16, u32)> = sent[0]
        .3
        .chunks(6)
        .map(|c| {
            (
                u16::from_be_bytes([c[0], c[1]]),
                u32::from_be_bytes([c[2], c[3], c[4], c[5]]),
            )
        })
        .collect();
    for expected in [(1, 8192), (4, 70_000), (5, 32_768)] {
        assert!(settings.contains(&expected), "{settings:?}");
    }
    assert_eq!(sent[1].3, (100_000u32 - 65_535).to_be_bytes());

    let big = vec![0u8; 20_000];
    for (cfg, closes) in [(cfg, false), (H2Config::default(), true)] {
        let mut conn = ready_conn(cfg);
        let post = frame(FRAME_HEADERS, FLAG_END_HEADERS, 1, &get_headers(&[]));
        conn.feed(&post, &mut Vec::new());
        let data = frame(FRAME_DATA, FLAG_END_STREAM, 1, &big);
        assert_eq!(conn.feed(&data, &mut Vec::new()).close_after_write, closes);
    }
}

fn open_and_reset(stream: u32) -> Vec<u8> {
    let mut wire = Vec::new();
    let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
    write_frame(FRAME_HEADERS, flags, stream, &get_headers(&[]), &mut wire);
    write_rst_stream(stream, ERR_CANCEL, &mut wire);
    wire
}

/// The GOAWAY error code a ready connection answers `wire` with, if it closes.
fn goaway_for(wire: &[u8]) -> Option<u32> {
    let mut out = Vec::new();
    ready_conn(H2Config::default()).feed(wire, &mut out);
    frames(&out)
        .iter()
        .find(|frame| frame.0 == FRAME_GOAWAY)
        .map(|frame| u32::from_be_bytes([frame.3[4], frame.3[5], frame.3[6], frame.3[7]]))
}

fn frame(ty: u8, flags: u8, stream: u32, payload: &[u8]) -> Vec<u8> {
    let mut wire = Vec::new();
    write_frame(ty, flags, stream, payload, &mut wire);
    wire
}

#[test]
fn h2_frames_on_idle_streams_close_the_connection() {
    let opened = open_and_reset(3);
    for stream in [1, 2, 5] {
        for idle in [
            frame(FRAME_DATA, 0, stream, b"x"),
            frame(FRAME_RST_STREAM, 0, stream, &ERR_CANCEL.to_be_bytes()),
            frame(FRAME_WINDOW_UPDATE, 0, stream, &1u32.to_be_bytes()),
        ] {
            // Stream 1 was skipped over, so it is closed rather than idle once 3 is open.
            let wire = [
                if stream == 1 {
                    Vec::new()
                } else {
                    opened.clone()
                },
                idle,
            ]
            .concat();
            assert_eq!(goaway_for(&wire), Some(ERR_PROTOCOL_ERROR), "{wire:?}");
        }
    }
}

#[test]
fn h2_headers_on_a_stream_that_is_gone_close_the_connection() {
    let get = |stream| {
        let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
        frame(FRAME_HEADERS, flags, stream, &get_headers(&[]))
    };
    // Reset by the peer, and half-closed with the response still owed.
    for first in [open_and_reset(1), get(1)] {
        let wire = [first, get(1)].concat();
        assert_eq!(goaway_for(&wire), Some(ERR_STREAM_CLOSED));
    }
    // Never used: the peer jumped past it.
    let wire = [get(5), get(3)].concat();
    assert_eq!(goaway_for(&wire), Some(ERR_PROTOCOL_ERROR));
}

#[test]
fn h2_trailers_in_flight_after_a_server_reset_are_ignored() {
    let mut conn = ready_conn(H2Config::default());
    let upload = frame(FRAME_HEADERS, FLAG_END_HEADERS, 1, &get_headers(&[]));
    conn.feed(&upload, &mut Vec::new());
    conn.reset_stream(1, ERR_CANCEL, &mut Vec::new());
    let mut trailers = Vec::new();
    encode_header_pair("x-sum", b"1", &mut trailers);
    let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
    let late = frame(FRAME_HEADERS, flags, 1, &trailers);
    assert!(!conn.feed(&late, &mut Vec::new()).close_after_write);
    // The trailers ended the peer's side, so nothing more is expected.
    assert!(conn.feed(&late, &mut Vec::new()).close_after_write);
}

#[test]
fn h2_trailers_for_a_reset_pushed_out_of_the_list_are_still_ignored() {
    let mut conn = ready_conn(H2Config {
        max_concurrent_streams: 256,
        ..H2Config::default()
    });
    let streams = (0..=DRAINING_LIMIT as u32).map(|n| n * 2 + 1);
    for stream in streams {
        let upload = frame(FRAME_HEADERS, FLAG_END_HEADERS, stream, &get_headers(&[]));
        conn.feed(&upload, &mut Vec::new());
        conn.reset_stream(stream, ERR_CANCEL, &mut Vec::new());
    }
    let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
    let late = frame(FRAME_HEADERS, flags, 1, &[]);
    assert!(!conn.feed(&late, &mut Vec::new()).close_after_write);
}

#[test]
fn h2_rejects_self_dependency_enable_push_and_a_late_table_resize() {
    let on_itself = [0, 0, 0, 1, 16];
    let priority = frame(FRAME_PRIORITY, 0, 1, &on_itself);
    assert_eq!(goaway_for(&priority), Some(ERR_PROTOCOL_ERROR));

    let block = [&on_itself[..], &get_headers(&[])].concat();
    let flags = FLAG_END_HEADERS | FLAG_END_STREAM | FLAG_PRIORITY;
    let headers = frame(FRAME_HEADERS, flags, 1, &block);
    assert_eq!(goaway_for(&headers), Some(ERR_PROTOCOL_ERROR));

    let push = frame(FRAME_SETTINGS, 0, 0, &[0, 2, 0, 0, 0, 2]);
    assert_eq!(goaway_for(&push), Some(ERR_PROTOCOL_ERROR));

    let flags = FLAG_END_HEADERS | FLAG_END_STREAM;
    let late = frame(FRAME_HEADERS, flags, 1, &get_headers(&[0x20]));
    assert_eq!(goaway_for(&late), Some(ERR_COMPRESSION_ERROR));
    let early = [&[0x20][..], &get_headers(&[])].concat();
    assert_eq!(goaway_for(&frame(FRAME_HEADERS, flags, 1, &early)), None);
}

/// A connection that has read the preface and a SETTINGS frame, with the server's own output drained.
fn ready_conn(cfg: H2Config) -> H2Conn {
    let mut conn = H2Conn::new(cfg);
    let mut wire = CLIENT_PREFACE.to_vec();
    write_frame(FRAME_SETTINGS, 0, 0, &[], &mut wire);
    conn.feed(&wire, &mut Vec::new());
    conn
}

fn get_headers(extra: &[u8]) -> Vec<u8> {
    let mut block = vec![0x82, 0x84, 0x86];
    block.extend_from_slice(extra);
    block
}

#[test]
fn h2_first_frame_must_be_the_client_settings() {
    let mut conn = H2Conn::new(H2Config::default());
    let mut wire = CLIENT_PREFACE.to_vec();
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &get_headers(&[]),
        &mut wire,
    );
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(res.close_after_write);
    assert!(res.events.is_empty());
    assert!(frames(&out)
        .iter()
        .any(|(ty, _, _, p)| *ty == FRAME_GOAWAY && p[4..8] == ERR_PROTOCOL_ERROR.to_be_bytes()));
}

#[test]
fn h2_a_request_needs_exactly_one_scheme() {
    let attempt = |block: &[u8]| {
        let mut conn = ready_conn(H2Config::default());
        let mut wire = Vec::new();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            block,
            &mut wire,
        );
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        let reset = frames(&out)
            .iter()
            .any(|(ty, _, sid, _)| *ty == FRAME_RST_STREAM && *sid == 1);
        (
            res.events.iter().any(|e| matches!(e, H2Event::Request(_))),
            reset,
        )
    };
    assert_eq!(attempt(&[0x82, 0x84, 0x86]), (true, false));
    assert_eq!(attempt(&[0x82, 0x84]), (false, true));
    assert_eq!(attempt(&[0x82, 0x84, 0x86, 0x87]), (false, true));
}

#[test]
fn h2_trailers_with_a_pseudo_header_or_connection_field_reset_the_stream() {
    let attempt = |trailer: &[(&str, &str)]| {
        let mut conn = ready_conn(H2Config::default());
        let mut wire = Vec::new();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS,
            1,
            &get_headers(&[]),
            &mut wire,
        );
        write_frame(FRAME_DATA, 0, 1, b"abc", &mut wire);
        let mut block = Vec::new();
        for (name, value) in trailer {
            encode_header_pair(name, value.as_bytes(), &mut block);
        }
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS | FLAG_END_STREAM,
            1,
            &block,
            &mut wire,
        );
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        let reset = frames(&out)
            .iter()
            .any(|(ty, _, sid, _)| *ty == FRAME_RST_STREAM && *sid == 1);
        (
            res.events.iter().any(|e| matches!(e, H2Event::Request(_))),
            reset,
            res.close_after_write,
        )
    };
    assert_eq!(attempt(&[("x-checksum", "1")]), (true, false, false));
    assert_eq!(attempt(&[(":path", "/other")]), (false, true, false));
    assert_eq!(attempt(&[("connection", "close")]), (false, true, false));
    assert_eq!(attempt(&[("x-a", "a\r\nb")]), (false, true, false));
    assert_eq!(attempt(&[("content-length", "3")]), (false, true, false));
    assert_eq!(attempt(&[("host", "example.com")]), (false, true, false));
    assert_eq!(attempt(&[("trailer", "x-checksum")]), (false, true, false));
    assert_eq!(attempt(&[("te", "trailers")]), (false, true, false));
}

/// A response that waits on flow control still counts toward the stream limit, so a peer that
/// withholds credit cannot keep opening streams.
#[test]
fn h2_a_response_held_by_flow_control_still_counts_as_open() {
    let cfg = H2Config {
        max_concurrent_streams: 1,
        ..H2Config::default()
    };
    let mut conn = ready_conn(cfg);
    let mut wire = Vec::new();
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &get_headers(&[]),
        &mut wire,
    );
    let res = conn.feed(&wire, &mut Vec::new());
    assert!(res
        .events
        .iter()
        .any(|e| matches!(e, H2Event::Request(r) if r.stream_id == 1)));
    // A body larger than the initial 65,535-byte window cannot leave in one go.
    let body = vec![b'x'; 200_000];
    conn.write_response(1, 200, &[], Some(&body), &mut Vec::new());
    assert_eq!(conn.active_response_streams(), 1);

    let mut second = Vec::new();
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        3,
        &get_headers(&[]),
        &mut second,
    );
    let mut out = Vec::new();
    let res = conn.feed(&second, &mut out);
    assert!(!res.events.iter().any(|e| matches!(e, H2Event::Request(_))));
    assert!(frames(&out).iter().any(|(ty, _, sid, p)| {
        *ty == FRAME_RST_STREAM && *sid == 3 && p == &ERR_REFUSED_STREAM.to_be_bytes()
    }));
}

/// Credit granted before the response began is not lost: the response starts with it.
#[test]
fn h2_stream_credit_sent_before_the_response_is_kept() {
    let mut conn = ready_conn(H2Config::default());
    let mut wire = Vec::new();
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &get_headers(&[]),
        &mut wire,
    );
    write_frame(
        FRAME_WINDOW_UPDATE,
        0,
        1,
        &100_000u32.to_be_bytes(),
        &mut wire,
    );
    write_frame(
        FRAME_WINDOW_UPDATE,
        0,
        0,
        &100_000u32.to_be_bytes(),
        &mut wire,
    );
    conn.feed(&wire, &mut Vec::new());
    let body = vec![b'x'; 150_000];
    let mut out = Vec::new();
    conn.write_response(1, 200, &[], Some(&body), &mut out);
    let sent: usize = frames(&out)
        .iter()
        .filter(|(ty, _, sid, _)| *ty == FRAME_DATA && *sid == 1)
        .map(|(_, _, _, p)| p.len())
        .sum();
    assert_eq!(sent, 150_000);
    assert_eq!(conn.active_response_streams(), 0);
}

#[test]
fn h2_an_unfinished_header_block_counts_toward_the_request_deadline() {
    let timeout = Duration::from_secs(1);
    let mut conn = ready_conn(H2Config {
        request_timeout: Some(timeout),
        ..H2Config::default()
    });
    let mut wire = Vec::new();
    let mut out = Vec::new();
    write_frame(FRAME_HEADERS, 0, 1, &get_headers(&[]), &mut wire);
    conn.feed(&wire, &mut out);
    let started = conn.continuation.as_ref().unwrap().started;
    assert!(!conn.expire_requests(started, &mut out));
    assert!(conn.expire_requests(started + timeout, &mut out));
}

#[test]
fn h2_an_empty_scheme_resets_the_stream() {
    assert!(!is_uri_scheme(""));
    assert!(!is_uri_scheme("1http"));
    assert!(is_uri_scheme("coap+tcp"));
}

#[test]
fn h2_held_response_bytes_are_bounded_per_connection() {
    let mut conn = ready_conn(H2Config::default());
    let mut out = Vec::new();
    let body = vec![0u8; CONN_BACKLOG_LIMIT];
    for id in [1u32, 3, 5] {
        conn.open_response_streams.insert(id, ());
        conn.write_response(id, 200, &[], Some(&body), &mut out);
    }
    assert!(conn.queued_response_bytes() <= CONN_BACKLOG_LIMIT * 2);
    // Streams 1 and 3 still owe bytes; 5, past the limit, was reset and holds none.
    assert_eq!(conn.active_response_streams(), 2);
    assert!(!conn.out_streams.contains_key(&5));
    let mut reset = Vec::new();
    write_rst_stream(5, ERR_ENHANCE_YOUR_CALM, &mut reset);
    assert!(out.ends_with(&reset));
}

#[test]
fn h2_a_request_finishing_after_its_deadline_is_not_dispatched_between_sweeps() {
    let timeout = Duration::from_secs(1);
    let mut conn = ready_conn(H2Config {
        request_timeout: Some(timeout),
        ..H2Config::default()
    });
    let mut wire = Vec::new();
    let mut out = Vec::new();
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS,
        1,
        &get_headers(&[]),
        &mut wire,
    );
    conn.feed(&wire, &mut out);
    conn.active_streams.get_mut(&1).unwrap().started -= timeout;
    wire.clear();
    out.clear();
    write_frame(FRAME_DATA, FLAG_END_STREAM, 1, &[], &mut wire);
    let result = conn.feed(&wire, &mut out);
    assert!(result.events.is_empty());
    assert!(!result.close_after_write);
    assert_eq!(
        frames(&out),
        vec![(FRAME_RST_STREAM, 0, 1, ERR_CANCEL.to_be_bytes().to_vec())]
    );
}

#[test]
fn h2_late_trailers_on_a_timed_out_stream_do_not_close_the_connection() {
    let timeout = Duration::from_secs(1);
    let mut conn = ready_conn(H2Config {
        request_timeout: Some(timeout),
        ..H2Config::default()
    });
    let mut wire = Vec::new();
    let mut out = Vec::new();
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS,
        1,
        &get_headers(&[]),
        &mut wire,
    );
    conn.feed(&wire, &mut out);
    let started = conn.active_streams.get(&1).unwrap().started;
    assert!(!conn.expire_requests(started + timeout, &mut out));
    wire.clear();
    out.clear();
    write_frame(
        FRAME_HEADERS,
        FLAG_END_HEADERS | FLAG_END_STREAM,
        1,
        &[],
        &mut wire,
    );
    let result = conn.feed(&wire, &mut out);
    assert!(result.events.is_empty());
    assert!(!result.close_after_write);
    assert!(out.is_empty());
}

#[test]
fn rfc8441_extended_connect_websocket_and_streaming_body_work() {
    let mut conn = ready_conn(H2Config {
        enable_connect_protocol: true,
        stream_request_bodies: true,
        ..H2Config::default()
    });
    let mut wire = Vec::new();
    let mut out = Vec::new();
    // :method CONNECT (encoded literal without indexing), :protocol websocket, :scheme https, :authority a, :path /ws
    let mut hblock = Vec::new();
    let fields: &[(&str, &str)] = &[
        (":method", "CONNECT"),
        (":protocol", "websocket"),
        (":scheme", "https"),
        (":authority", "example.test"),
        (":path", "/ws"),
        ("sec-websocket-version", "13"),
    ];
    for (k, v) in fields {
        hblock.push(0x00);
        hblock.push(k.len() as u8);
        hblock.extend_from_slice(k.as_bytes());
        hblock.push(v.len() as u8);
        hblock.extend_from_slice(v.as_bytes());
    }
    write_frame(FRAME_HEADERS, FLAG_END_HEADERS, 1, &hblock, &mut wire);
    write_frame(FRAME_DATA, 0, 1, b"frame-bytes", &mut wire);
    let result = conn.feed(&wire, &mut out);
    assert!(matches!(
        result.events.as_slice(),
        [
            H2Event::Request(req),
            H2Event::StreamData { stream_id: 1, data, end_stream: false }
        ] if req.is_ws_upgrade && req.path == "/ws" && data == b"frame-bytes"
    ));
    let mut resp = Vec::new();
    assert!(conn.write_ws_connect_response(1, &[], &mut resp));
    assert!(!frames(&resp).is_empty());
}

#[test]
fn rfc9218_priority_header_parses_urgency_and_incremental() {
    assert_eq!(parse_priority_header(""), StreamPriority::default());
    assert_eq!(
        parse_priority_header("u=0"),
        StreamPriority {
            urgency: 0,
            incremental: false
        }
    );
    assert_eq!(
        parse_priority_header("u=6, i"),
        StreamPriority {
            urgency: 6,
            incremental: true
        }
    );
    assert_eq!(
        parse_priority_header("u=1;foo=bar, i=?1, unknown=9"),
        StreamPriority {
            urgency: 1,
            incremental: true
        }
    );
    assert_eq!(
        parse_priority_header("i, i=?0, u=8, u=-1"),
        StreamPriority {
            urgency: 3,
            incremental: false
        }
    );
    for quoted in [r#"u=7, x="a, u=0, i, b""#, r#"u=7, x="a\", u=0, i""#] {
        assert_eq!(
            parse_priority_header(quoted),
            StreamPriority {
                urgency: 7,
                incremental: false
            }
        );
    }
    for zero in ["u=00", "u=-0"] {
        assert_eq!(parse_priority_header(zero).urgency, 0);
    }
    for unusable in ["u=+1", "u=-+0", "u=0, u=8", "u=0, u", "u=0, u=?0"] {
        assert_eq!(parse_priority_header(unusable).urgency, 3, "{unusable}");
    }
    assert_eq!(parse_priority_header("u=0, u=1").urgency, 1);
    assert!(!parse_priority_header("i, i=1").incremental);
}

#[test]
fn rfc9218_incremental_rotation_skips_a_stream_without_window() {
    let mut conn = ready_conn(H2Config::default());
    conn.conn_send_window = 0;
    let mut wire = Vec::new();
    for id in [1, 3] {
        headers_frame(&mut wire, id, WHOLE, &get_block("/", &[("priority", b"i")]));
    }
    conn.feed(&wire, &mut Vec::new());

    let body = vec![b'x'; DEFAULT_MAX_FRAME_SIZE * 2];
    for id in [1, 3] {
        conn.write_response(id, 200, &[], Some(&body), &mut Vec::new());
    }
    conn.feed(&initial_window(0), &mut Vec::new());
    assert!(conn.queued_streams.is_empty());
    conn.feed(
        &window_update(3, (DEFAULT_MAX_FRAME_SIZE * 2) as u32),
        &mut Vec::new(),
    );

    let mut flushed = Vec::new();
    conn.feed(
        &window_update(0, (DEFAULT_MAX_FRAME_SIZE * 4) as u32),
        &mut flushed,
    );
    assert_eq!(data_bytes(&flushed, 1).0, 0);
    assert_eq!(data_bytes(&flushed, 3), (DEFAULT_MAX_FRAME_SIZE * 2, true));

    let mut resumed = Vec::new();
    conn.feed(&initial_window(INITIAL_WINDOW_SIZE), &mut resumed);
    assert_eq!(data_bytes(&resumed, 1), (DEFAULT_MAX_FRAME_SIZE * 2, true));
    assert!(conn.queued_streams.is_empty());
}

#[test]
fn rfc9218_repeated_priority_lines_combine() {
    let mut conn = ready_conn(H2Config::default());
    let mut wire = Vec::new();
    let lines: [(&str, &[u8]); 2] = [("priority", b"u=0"), ("priority", b"i")];
    headers_frame(&mut wire, 1, WHOLE, &get_block("/", &lines));
    conn.feed(&wire, &mut Vec::new());
    assert_eq!(
        conn.stream_priorities.get(&1),
        Some(&StreamPriority {
            urgency: 0,
            incremental: true
        })
    );
}

#[test]
fn rfc9218_higher_urgency_stream_flushes_before_lower_urgency() {
    let mut conn = ready_conn(H2Config::default());
    // Exhaust connection window first so queued streams compete when credit arrives.
    conn.conn_send_window = 0;
    let mut wire = Vec::new();
    headers_frame(
        &mut wire,
        1,
        WHOLE,
        &get_block("/low", &[("priority", b"u=7")]),
    );
    headers_frame(
        &mut wire,
        3,
        WHOLE,
        &get_block("/high", &[("priority", b"u=0")]),
    );
    conn.feed(&wire, &mut Vec::new());

    let body = vec![b'a'; 20_000];
    let mut out = Vec::new();
    conn.write_response(1, 200, &[], Some(&body), &mut out);
    conn.write_response(3, 200, &[], Some(&body), &mut out);
    assert_eq!(data_bytes(&out, 1).0, 0);
    assert_eq!(data_bytes(&out, 3).0, 0);

    // Grant enough connection window for only one response: urgency 0 (stream 3) wins.
    let mut flushed = Vec::new();
    conn.feed(&window_update(0, 20_000), &mut flushed);
    assert_eq!(data_bytes(&flushed, 3), (20_000, true));
    assert_eq!(data_bytes(&flushed, 1), (0, false));

    // Next grant delivers the lower-urgency stream 1.
    let mut rest = Vec::new();
    conn.feed(&window_update(0, 20_000), &mut rest);
    assert_eq!(data_bytes(&rest, 1), (20_000, true));
}

#[test]
fn rfc9218_incremental_streams_at_same_urgency_interleave_frames() {
    let mut conn = ready_conn(H2Config::default());
    conn.conn_send_window = 0;
    let mut wire = Vec::new();
    headers_frame(
        &mut wire,
        1,
        WHOLE,
        &get_block("/a", &[("priority", b"u=3, i")]),
    );
    headers_frame(
        &mut wire,
        3,
        WHOLE,
        &get_block("/b", &[("priority", b"u=3, i")]),
    );
    conn.feed(&wire, &mut Vec::new());

    // 2 full frames (32 KiB) per stream.
    let body = vec![b'x'; DEFAULT_MAX_FRAME_SIZE * 2];
    let mut out = Vec::new();
    conn.write_response(1, 200, &[], Some(&body), &mut out);
    conn.write_response(3, 200, &[], Some(&body), &mut out);

    // Grant enough window for 4 frames; frames should alternate 1, 3, 1, 3.
    let mut flushed = Vec::new();
    conn.feed(
        &window_update(0, (DEFAULT_MAX_FRAME_SIZE * 4) as u32),
        &mut flushed,
    );
    let order: Vec<u32> = frames(&flushed)
        .into_iter()
        .filter(|(ty, _, _, _)| *ty == FRAME_DATA)
        .map(|(_, _, sid, _)| sid)
        .collect();
    assert_eq!(order, vec![1, 3, 1, 3]);
}

#[test]
fn rfc9218_incremental_rotation_resumes_after_connection_credit_runs_out() {
    let mut conn = ready_conn(H2Config::default());
    conn.conn_send_window = 0;
    let mut wire = Vec::new();
    for id in [1, 3] {
        headers_frame(&mut wire, id, WHOLE, &get_block("/", &[("priority", b"i")]));
    }
    conn.feed(&wire, &mut Vec::new());

    let body = vec![b'x'; DEFAULT_MAX_FRAME_SIZE * 2];
    for id in [1, 3] {
        conn.write_response(id, 200, &[], Some(&body), &mut Vec::new());
    }

    for id in [1, 3, 1, 3] {
        let mut flushed = Vec::new();
        conn.feed(
            &window_update(0, DEFAULT_MAX_FRAME_SIZE as u32),
            &mut flushed,
        );
        let data = frames(&flushed);
        assert_eq!(data.len(), 1);
        assert_eq!(data[0].0, FRAME_DATA);
        assert_eq!(data[0].2, id);
    }
}

fn priority_update_frame(stream: u32, prioritized: u32, value: &str) -> Vec<u8> {
    let mut payload = prioritized.to_be_bytes().to_vec();
    payload.extend_from_slice(value.as_bytes());
    frame(FRAME_PRIORITY_UPDATE, 0, stream, &payload)
}

fn data_order(wire: &[u8]) -> Vec<u32> {
    frames(wire)
        .into_iter()
        .filter(|(ty, _, _, _)| *ty == FRAME_DATA)
        .map(|(_, _, sid, _)| sid)
        .collect()
}

/// Streams 1.. queued behind a closed connection window, two frames each.
fn queued(priorities: &[&str], before: &[u8]) -> H2Conn {
    let mut conn = ready_conn(H2Config::default());
    conn.conn_send_window = 0;
    let mut wire = before.to_vec();
    let ids: Vec<u32> = (0..priorities.len() as u32).map(|n| n * 2 + 1).collect();
    for (&id, priority) in ids.iter().zip(priorities) {
        let block = get_block("/", &[("priority", priority.as_bytes())]);
        headers_frame(&mut wire, id, WHOLE, &block);
    }
    conn.feed(&wire, &mut Vec::new());
    for &id in &ids {
        let body = vec![b'x'; DEFAULT_MAX_FRAME_SIZE * 2];
        conn.write_response(id, 200, &[], Some(&body), &mut Vec::new());
    }
    conn
}

fn grant_frames(conn: &mut H2Conn, count: usize) -> Vec<u32> {
    let mut out = Vec::new();
    let credit = (DEFAULT_MAX_FRAME_SIZE * count) as u32;
    conn.feed(&window_update(0, credit), &mut out);
    data_order(&out)
}

#[test]
fn rfc9218_priority_update_reorders_a_queued_response() {
    let mut conn = queued(&["u=3", "u=3"], &[]);
    conn.feed(&priority_update_frame(0, 3, "u=0"), &mut Vec::new());
    assert_eq!(grant_frames(&mut conn, 4), vec![3, 3, 1, 1]);
    conn.feed(&priority_update_frame(0, 3, "u=0"), &mut Vec::new());
    assert!(conn.stream_priorities.is_empty());
}

#[test]
fn rfc9218_priority_update_before_headers_outranks_the_header() {
    let early = priority_update_frame(0, 3, "u=3");
    let mut conn = queued(&["u=2", "u=0"], &early);
    assert!(conn.idle_priorities.is_empty());
    assert_eq!(grant_frames(&mut conn, 4), vec![1, 1, 3, 3]);
}

#[test]
fn rfc9218_mixed_kinds_at_one_urgency_take_turns() {
    let mut conn = queued(&["u=3", "i"], &[]);
    assert_eq!(grant_frames(&mut conn, 4), vec![1, 3, 1, 3]);
    let mut conn = queued(&["u=3", "i"], &[]);
    for id in [1, 3, 1, 3] {
        assert_eq!(grant_frames(&mut conn, 1), vec![id]);
    }
}

#[test]
fn rfc9218_priority_update_violations_close_the_connection() {
    for (bad, code) in [
        (priority_update_frame(1, 1, "u=0"), ERR_PROTOCOL_ERROR),
        (priority_update_frame(0, 0, "u=0"), ERR_PROTOCOL_ERROR),
        (priority_update_frame(0, 2, "u=0"), ERR_PROTOCOL_ERROR),
        (
            frame(FRAME_PRIORITY_UPDATE, 0, 0, &[0, 0, 1]),
            ERR_FRAME_SIZE_ERROR,
        ),
    ] {
        assert_eq!(goaway_for(&bad), Some(code));
    }
    let limit = H2Config::default().max_concurrent_streams;
    let mut flood: Vec<u8> = (0..limit)
        .flat_map(|n| priority_update_frame(0, n * 2 + 1, "u=0"))
        .collect();
    flood.extend(priority_update_frame(0, 1, "u=1"));
    assert_eq!(goaway_for(&flood), None);
    flood.extend(priority_update_frame(0, limit * 2 + 1, "u=0"));
    assert_eq!(goaway_for(&flood), Some(ERR_PROTOCOL_ERROR));
}

#[test]
fn rfc9218_settings_disable_rfc7540_priorities() {
    let mut conn = H2Conn::new(H2Config::default());
    let mut out = Vec::new();
    conn.ensure_server_preface(&mut out);
    let settings = &frames(&out)[0].3;
    assert!(settings.chunks(6).any(|s| s == [0, 9, 0, 0, 0, 1]));
    let bad = frame(FRAME_SETTINGS, 0, 0, &[0, 9, 0, 0, 0, 2]);
    assert_eq!(goaway_for(&bad), Some(ERR_PROTOCOL_ERROR));
}

#[test]
fn data_on_idle_stream_closes_with_protocol_error_and_no_window_update() {
    let mut conn = H2Conn::new(H2Config::default());
    let mut wire = CLIENT_PREFACE.to_vec();
    wire.extend(frame(FRAME_SETTINGS, 0, 0, &[]));
    let mut out = Vec::new();
    let _ = conn.feed(&wire, &mut out);
    out.clear();
    let res = conn.feed(&frame(FRAME_DATA, 0, 1, b"hello"), &mut out);
    assert!(res.close_after_write);
    let parsed = frames(&out);
    assert!(
        parsed
            .iter()
            .all(|(ty, _, _, _)| *ty != FRAME_WINDOW_UPDATE),
        "idle DATA must not emit WINDOW_UPDATE"
    );
    assert!(parsed.iter().any(|(ty, _, _, p)| {
        *ty == FRAME_GOAWAY
            && p.len() >= 8
            && u32::from_be_bytes([p[4], p[5], p[6], p[7]]) == ERR_PROTOCOL_ERROR
    }));
}

#[test]
fn h2_one_byte_continuation_flood_triggers_enhance_your_calm() {
    let mut conn = ready_conn(H2Config::default());
    let mut wire = Vec::new();
    // Open HEADERS without END_HEADERS, then send MAX_CONTINUATION_FRAMES + 1 1-byte CONTINUATION frames.
    write_frame(FRAME_HEADERS, 0, 1, &[0x82, 0x84, 0x86], &mut wire);
    for i in 0..=MAX_CONTINUATION_FRAMES {
        let flags = if i == MAX_CONTINUATION_FRAMES {
            FLAG_END_HEADERS
        } else {
            0
        };
        write_frame(FRAME_CONTINUATION, flags, 1, &[0x00], &mut wire);
    }
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(res.close_after_write);
    assert!(frames(&out).iter().any(|(ty, _, _, p)| {
        *ty == FRAME_GOAWAY
            && p.len() >= 8
            && u32::from_be_bytes([p[4], p[5], p[6], p[7]]) == ERR_ENHANCE_YOUR_CALM
    }));
}

#[test]
fn h2_control_frame_flood_trips_on_burst_but_allows_keepalive_pings() {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::OnceLock;
    static BASE: OnceLock<Instant> = OnceLock::new();
    static OFFSET_MS: AtomicU64 = AtomicU64::new(0);
    fn fake_now() -> Instant {
        *BASE.get_or_init(Instant::now) + Duration::from_millis(OFFSET_MS.load(Ordering::SeqCst))
    }

    // 1. Keepalive PINGs every 20s for 12 hours never trip the bucket.
    let mut conn = ready_conn(H2Config::default());
    conn.clock = fake_now;
    let mut out = Vec::new();
    for i in 0..2160u64 {
        OFFSET_MS.store(i * 20_000, Ordering::SeqCst);
        let ping = frame(FRAME_PING, 0, 0, &[0; 8]);
        let res = conn.feed(&ping, &mut out);
        assert!(!res.close_after_write, "keepalive ping {i} tripped flood");
    }

    // 2. A burst of MAX_CTRL_FLOOD + 1 non-ACK PINGs at the same instant trips ENHANCE_YOUR_CALM.
    let mut conn = ready_conn(H2Config::default());
    conn.clock = fake_now;
    OFFSET_MS.store(0, Ordering::SeqCst);
    let mut burst = Vec::new();
    for _ in 0..=MAX_CTRL_FLOOD {
        write_frame(FRAME_PING, 0, 0, &[0; 8], &mut burst);
    }
    out.clear();
    let res = conn.feed(&burst, &mut out);
    assert!(res.close_after_write);
    assert!(frames(&out).iter().any(|(ty, _, _, p)| {
        *ty == FRAME_GOAWAY
            && p.len() >= 8
            && u32::from_be_bytes([p[4], p[5], p[6], p[7]]) == ERR_ENHANCE_YOUR_CALM
    }));
}

#[test]
fn h2_edge_whitespace_in_headers_and_trailers_resets_stream() {
    // Request headers with leading/trailing SP or HTAB.
    for bad in [" value", "value ", "\tvalue", "value\t"] {
        let mut conn = ready_conn(H2Config::default());
        let mut block = vec![0x82, 0x84, 0x86];
        encode_header_pair("x-edge", bad.as_bytes(), &mut block);
        let wire = frame(FRAME_HEADERS, WHOLE, 1, &block);
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(
            requests(&res).is_empty(),
            "header {bad:?} should be rejected"
        );
        assert!(
            frames(&out).iter().any(|(ty, _, sid, p)| {
                *ty == FRAME_RST_STREAM && *sid == 1 && p == &ERR_PROTOCOL_ERROR.to_be_bytes()
            }),
            "expected RST_STREAM(PROTOCOL_ERROR) for header {bad:?}"
        );
    }

    // Trailers with leading/trailing SP or HTAB.
    for bad in [" val", "val ", "\tval", "val\t"] {
        let mut conn = ready_conn(H2Config::default());
        let mut wire = Vec::new();
        write_frame(
            FRAME_HEADERS,
            FLAG_END_HEADERS,
            1,
            &get_headers(&[]),
            &mut wire,
        );
        let mut tblock = Vec::new();
        encode_header_pair("x-t", bad.as_bytes(), &mut tblock);
        write_frame(FRAME_HEADERS, WHOLE, 1, &tblock, &mut wire);
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(
            requests(&res).is_empty(),
            "trailer {bad:?} should be rejected"
        );
        assert!(
            frames(&out).iter().any(|(ty, _, sid, p)| {
                *ty == FRAME_RST_STREAM && *sid == 1 && p == &ERR_PROTOCOL_ERROR.to_be_bytes()
            }),
            "expected RST_STREAM(PROTOCOL_ERROR) for trailer {bad:?}"
        );
    }
}

#[test]
fn h2_connect_without_authority_or_with_path_or_scheme_is_malformed() {
    let cases: [&[(&str, &str)]; 3] = [
        &[(":method", "CONNECT")],
        &[
            (":method", "CONNECT"),
            (":authority", "example.com:443"),
            (":path", "/"),
        ],
        &[
            (":method", "CONNECT"),
            (":authority", "example.com:443"),
            (":scheme", "https"),
        ],
    ];
    for fields in cases {
        let mut conn = ready_conn(H2Config::default());
        let mut block = Vec::new();
        for &(k, v) in fields {
            encode_header_pair(k, v.as_bytes(), &mut block);
        }
        let wire = frame(FRAME_HEADERS, FLAG_END_HEADERS, 1, &block);
        let mut out = Vec::new();
        let res = conn.feed(&wire, &mut out);
        assert!(requests(&res).is_empty(), "{fields:?}");
        assert!(
            frames(&out).iter().any(|(ty, _, sid, p)| {
                *ty == FRAME_RST_STREAM && *sid == 1 && p == &ERR_PROTOCOL_ERROR.to_be_bytes()
            }),
            "{fields:?}"
        );
    }
}

#[test]
fn h2_response_omits_te_header() {
    let mut conn = ready_conn(H2Config::default());
    let mut block = Vec::new();
    encode_header_pair(":method", b"GET", &mut block);
    encode_header_pair(":scheme", b"https", &mut block);
    encode_header_pair(":path", b"/", &mut block);
    let wire = frame(FRAME_HEADERS, FLAG_END_HEADERS | FLAG_END_STREAM, 1, &block);
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert_eq!(requests(&res).len(), 1);
    out.clear();
    conn.write_response(
        1,
        200,
        &[("te", "trailers"), ("x-ok", "1")],
        Some(b"ok"),
        &mut out,
    );
    let hdr = frames(&out)
        .into_iter()
        .find(|(ty, _, sid, _)| *ty == FRAME_HEADERS && *sid == 1)
        .map(|(_, _, _, p)| p)
        .expect("response HEADERS frame");
    let mut dec = HpackDecoder::new(4096, 65536);
    let decoded = dec.decode(&hdr).expect("decode response headers");
    assert!(!decoded.iter().any(|(k, _)| k.as_ref() == "te"));
    assert!(decoded
        .iter()
        .any(|(k, v)| k.as_ref() == "x-ok" && v.as_ref() == "1"));
}

#[test]
fn h2_path_with_fragment_is_rejected() {
    let mut conn = ready_conn(H2Config::default());
    let mut block = Vec::new();
    encode_header_pair(":method", b"GET", &mut block);
    encode_header_pair(":scheme", b"https", &mut block);
    encode_header_pair(":path", b"/foo#bar", &mut block);
    let wire = frame(FRAME_HEADERS, FLAG_END_HEADERS | FLAG_END_STREAM, 1, &block);
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(requests(&res).is_empty());
    assert!(frames(&out).iter().any(|(ty, _, sid, p)| {
        *ty == FRAME_RST_STREAM && *sid == 1 && p == &ERR_PROTOCOL_ERROR.to_be_bytes()
    }));
}

#[test]
fn h2_data_on_closed_stream_resets_without_window_update() {
    let mut conn = ready_conn(H2Config::default());
    let mut block = Vec::new();
    encode_header_pair(":method", b"GET", &mut block);
    encode_header_pair(":scheme", b"https", &mut block);
    encode_header_pair(":path", b"/", &mut block);
    let req = frame(FRAME_HEADERS, FLAG_END_HEADERS | FLAG_END_STREAM, 1, &block);
    let mut out = Vec::new();
    let _ = conn.feed(&req, &mut out);
    out.clear();
    conn.write_response(1, 200, &[], Some(b"ok"), &mut out);
    out.clear();

    let stray = frame(FRAME_DATA, FLAG_END_STREAM, 1, b"late");
    let _ = conn.feed(&stray, &mut out);
    let sent = frames(&out);
    assert!(
        sent.iter().any(|(ty, _, sid, p)| {
            *ty == FRAME_RST_STREAM && *sid == 1 && p == &ERR_STREAM_CLOSED.to_be_bytes()
        }),
        "expected STREAM_CLOSED reset, got {sent:?}"
    );
    assert!(
        !sent
            .iter()
            .any(|(ty, _, sid, _)| *ty == FRAME_WINDOW_UPDATE && *sid == 1),
        "closed stream DATA must not emit stream WINDOW_UPDATE, got {sent:?}"
    );
}

#[test]
fn h2_buffered_expect_100_continue_receives_interim_status() {
    let mut conn = ready_conn(H2Config::default());
    let mut block = Vec::new();
    encode_header_pair(":method", b"POST", &mut block);
    encode_header_pair(":scheme", b"https", &mut block);
    encode_header_pair(":path", b"/upload", &mut block);
    encode_header_pair("expect", b"100-continue", &mut block);
    encode_header_pair("content-length", b"5", &mut block);
    let hdr = frame(FRAME_HEADERS, FLAG_END_HEADERS, 1, &block);
    let mut out = Vec::new();
    let _ = conn.feed(&hdr, &mut out);
    let interim = frames(&out)
        .into_iter()
        .find(|(ty, flags, sid, _)| {
            *ty == FRAME_HEADERS && *sid == 1 && (*flags & FLAG_END_STREAM) == 0
        })
        .map(|(_, _, _, p)| p)
        .expect("expected 100 Continue HEADERS frame");
    let mut dec = HpackDecoder::new(4096, 65536);
    let decoded = dec.decode(&interim).expect("decode 100 Continue");
    assert!(decoded
        .iter()
        .any(|(k, v)| k.as_ref() == ":status" && v.as_ref() == "100"));
}

#[test]
fn h2_connect_non_2xx_stream_head_stops_tunnel_input() {
    let mut conn = ready_conn(H2Config::default());
    let mut block = Vec::new();
    encode_header_pair(":method", b"CONNECT", &mut block);
    encode_header_pair(":authority", b"example.com:443", &mut block);
    let hdr = frame(FRAME_HEADERS, FLAG_END_HEADERS, 1, &block);
    let mut out = Vec::new();
    let res = conn.feed(&hdr, &mut out);
    assert_eq!(requests(&res).len(), 1);
    out.clear();
    conn.write_stream_head(1, 403, &[], Some(0), &mut out);
    out.clear();
    let data = frame(FRAME_DATA, FLAG_END_STREAM, 1, b"blocked");
    let res2 = conn.feed(&data, &mut out);
    assert!(
        !res2
            .events
            .iter()
            .any(|ev| matches!(ev, H2Event::StreamData { stream_id: 1, .. })),
        "non-2xx CONNECT must not deliver tunnel data: {:?}",
        res2.events
    );
}

#[test]
fn h2_productive_small_window_updates_do_not_trigger_enhance_your_calm() {
    let mut conn = ready_conn(H2Config::default());
    let mut block = Vec::new();
    encode_header_pair(":method", b"GET", &mut block);
    encode_header_pair(":scheme", b"https", &mut block);
    encode_header_pair(":path", b"/stream", &mut block);
    let req = frame(FRAME_HEADERS, FLAG_END_HEADERS | FLAG_END_STREAM, 1, &block);
    let mut out = Vec::new();
    let _ = conn.feed(&req, &mut out);
    out.clear();
    conn.write_stream_head(1, 200, &[], None, &mut out);

    // Replenishing 32-byte chunks that were actually sent must not trip control-frame flood.
    let chunk = [b'a'; 32];
    let wu = 32u32.to_be_bytes();
    for _ in 0..300 {
        out.clear();
        conn.write_stream_data(1, &chunk, false, &mut out);
        out.clear();
        let mut wire = frame(FRAME_WINDOW_UPDATE, 0, 0, &wu);
        wire.extend_from_slice(&frame(FRAME_WINDOW_UPDATE, 0, 1, &wu));
        let res = conn.feed(&wire, &mut out);
        assert!(
            !res.close_after_write,
            "productive updates must not close conn"
        );
        assert!(
            !frames(&out).iter().any(|(ty, _, _, _)| *ty == FRAME_GOAWAY),
            "productive updates must not emit GOAWAY"
        );
    }
}

#[test]
fn headers_buf_pool_reuses_and_enforces_bounds() {
    HEADERS_BUF_POOL.with(|pool| pool.borrow_mut().clear());

    let mut buf = take_headers_buf(16);
    buf.push(("x-test".into(), "value".into()));
    let ptr = buf.as_ptr();
    let cap = buf.capacity();
    stash_headers_buf(buf);

    let reused = take_headers_buf(8);
    assert!(reused.is_empty());
    assert_eq!(reused.as_ptr(), ptr);
    assert_eq!(reused.capacity(), cap);
    drop(reused);

    // Oversized vectors are dropped instead of cached.
    let huge = Vec::<(HeaderStr, HeaderStr)>::with_capacity(HEADERS_POOL_MAX_CAP + 1);
    stash_headers_buf(huge);
    assert_eq!(HEADERS_BUF_POOL.with(|pool| pool.borrow().len()), 0);

    // Pool length is capped at HEADERS_POOL_LIMIT.
    for _ in 0..(HEADERS_POOL_LIMIT + 10) {
        stash_headers_buf(Vec::with_capacity(8));
    }
    assert_eq!(
        HEADERS_BUF_POOL.with(|pool| pool.borrow().len()),
        HEADERS_POOL_LIMIT
    );

    HEADERS_BUF_POOL.with(|pool| pool.borrow_mut().clear());
}

#[test]
fn rfc9218_repeated_priority_lines_carry_quote_state() {
    let mut conn = ready_conn(H2Config::default());
    let mut wire = Vec::new();
    let lines: [(&str, &[u8]); 2] = [
        ("priority", br#"u=7, x="a"#),
        ("priority", br#"u=0, i", i"#),
    ];
    headers_frame(&mut wire, 1, WHOLE, &get_block("/", &lines));
    conn.feed(&wire, &mut Vec::new());
    let expected = parse_priority_header(r#"u=7, x="a, u=0, i", i"#);
    assert_eq!(
        expected,
        StreamPriority {
            urgency: 7,
            incremental: true,
        }
    );
    assert_eq!(conn.stream_priorities.get(&1), Some(&expected));
}

#[test]
fn take_headers_buf_grows_pooled_vec_to_min_cap() {
    HEADERS_BUF_POOL.with(|pool| pool.borrow_mut().clear());
    stash_headers_buf(Vec::with_capacity(16));
    let buf = take_headers_buf(24);
    assert!(buf.capacity() >= 24, "got capacity {}", buf.capacity());
    HEADERS_BUF_POOL.with(|pool| pool.borrow_mut().clear());
}

#[test]
fn keepalive_ping_timeout_is_not_extended_by_later_output_progress() {
    let second = Duration::from_secs(1);
    let mut conn = ready_conn(H2Config {
        ping_interval: Some(10 * second),
        ping_timeout: 5 * second,
        ..H2Config::default()
    });
    // Queue a flow-controlled response so output_stalled_since() returns Some(out_progress).
    conn.conn_send_window = 0;
    let mut wire = Vec::new();
    headers_frame(&mut wire, 1, WHOLE, &get_block("/", &[]));
    conn.feed(&wire, &mut Vec::new());
    conn.write_response(1, 200, &[], Some(b"held"), &mut Vec::new());

    let start = conn.last_heard.unwrap();
    let ping_at = start + 10 * second;
    let mut out = Vec::new();
    assert!(!conn.tick(ping_at, &mut out));
    assert_eq!(conn.ping_sent, Some(ping_at));

    // Simulate output progress 4s after PING was sent: ACK timeout must still fire at ping_at + 5s.
    conn.out_progress = Some(ping_at + 4 * second);
    assert!(!conn.tick(ping_at + 4 * second, &mut out));
    assert!(conn.tick(ping_at + 5 * second, &mut out));
}
