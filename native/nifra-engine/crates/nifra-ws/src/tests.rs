use flate2::{Compress, Compression, Decompress, FlushCompress};

use super::handshake::is_nonce_key;
use super::*;

fn make_client_frame(fin: bool, opcode: u8, payload: &[u8], mask: [u8; 4]) -> Vec<u8> {
    let mut out = Vec::new();
    out.push((if fin { 0x80 } else { 0 }) | (opcode & 0x0F));
    let len = payload.len();
    if len < 126 {
        out.push(0x80 | (len as u8));
    } else if len <= u16::MAX as usize {
        out.push(0x80 | 126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(0x80 | 127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    out.extend_from_slice(&mask);
    let mut masked = payload.to_vec();
    apply_mask(&mut masked, mask);
    out.extend_from_slice(&masked);
    out
}

#[test]
fn a_handshake_key_is_a_base64_sixteen_byte_nonce() {
    let accepted = |key: &str| {
        validate_upgrade_headers(Some("Upgrade"), Some("websocket"), Some("13"), Some(key))
            .is_some()
    };
    assert!(accepted("dGhlIHNhbXBsZSBub25jZQ=="));
    // 24 characters, but not base64, not a 16-byte nonce, or with stray pad bits.
    assert!(!accepted("!!!!!!!!!!!!!!!!!!!!!!=="));
    assert!(!accepted("dGhlIHNhbXBsZSBub25jZQ=A"));
    assert!(!accepted("dGhlIHNhbXBsZSBub25jZR=="));
    assert!(!accepted("dGhlIHNhbXBsZSBub25jZQ"));
}

#[test]
fn a_length_is_sent_in_its_shortest_form() {
    let feed = |frame: Vec<u8>| {
        let mut conn = WsConn::new(1 << 20);
        let mut out = Vec::new();
        let res = conn.feed(&frame, &mut out);
        let delivered = res
            .events
            .iter()
            .filter(|e| !matches!(e, WsEvent::Close { .. }))
            .count();
        (delivered, res.close_after_write)
    };
    let mask = [1, 2, 3, 4];
    // One byte in the 16-bit form.
    let mut wide = vec![0x81, 0x80 | 126, 0, 1];
    wide.extend_from_slice(&mask);
    wide.push(b'x' ^ mask[0]);
    assert_eq!(feed(wide), (0, true));
    // 126 bytes is the smallest the 16-bit form may carry.
    assert_eq!(
        feed(make_client_frame(true, OPCODE_TEXT, &[b'x'; 126], mask)),
        (1, false)
    );
    // 65,535 bytes in the 64-bit form.
    let mut huge = vec![0x81, 0x80 | 127];
    huge.extend_from_slice(&65_535u64.to_be_bytes());
    huge.extend_from_slice(&mask);
    huge.extend_from_slice(&[0u8; 65_535]);
    assert_eq!(feed(huge), (0, true));
    assert_eq!(
        feed(make_client_frame(true, OPCODE_TEXT, &[b'x'; 65_536], mask)),
        (1, false)
    );
}

#[test]
fn nothing_is_delivered_after_this_side_sent_close() {
    let mut conn = WsConn::new(1024);
    conn.mark_close_sent();
    let mask = [5, 6, 7, 8];
    let mut wire = make_client_frame(true, OPCODE_TEXT, b"late", mask);
    wire.extend(make_client_frame(false, OPCODE_BINARY, b"a", mask));
    wire.extend(make_client_frame(true, OPCODE_CONT, b"b", mask));
    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert!(res.events.is_empty());
    assert!(!res.close_after_write);
    // The peer's Close still ends it.
    let res = conn.feed(
        &make_client_frame(true, OPCODE_CLOSE, &1000u16.to_be_bytes(), mask),
        &mut out,
    );
    assert!(res.close_after_write);
    assert!(matches!(
        res.events.last(),
        Some(WsEvent::Close { code: 1000, .. })
    ));
}

#[test]
fn a_fragment_held_at_close_does_not_count_against_later_frames() {
    let mut conn = WsConn::new(8);
    let mask = [1, 2, 3, 4];
    let mut out = Vec::new();
    conn.feed(
        &make_client_frame(false, OPCODE_BINARY, b"123456", mask),
        &mut out,
    );
    conn.mark_close_sent();
    let mut wire = make_client_frame(true, OPCODE_CONT, b"78", mask);
    wire.extend(make_client_frame(true, OPCODE_TEXT, b"abc", mask));
    let res = conn.feed(&wire, &mut out);
    assert!(!res.close_after_write);
    assert!(res.events.is_empty());
}

#[test]
fn a_nonce_with_set_padding_bits_is_refused() {
    assert!(is_nonce_key("dGhlIHNhbXBsZSBub25jZQ=="));
    assert!(!is_nonce_key("dGhlIHNhbXBsZSBub25jZU=="));
}

#[test]
fn preserves_peer_close_reason() {
    let mut payload = Vec::new();
    payload.extend_from_slice(&1001u16.to_be_bytes());
    payload.extend_from_slice(b"going away");
    let info = parse_close_payload(&payload);
    assert_eq!(info.code, 1001);
    assert_eq!(info.reason, "going away");
}

#[test]
fn refuses_invalid_close_codes_and_reasons() {
    let close = |payload: &[u8]| {
        let mut conn = WsConn::new(1024);
        let mut out = Vec::new();
        let res = conn.feed(
            &make_client_frame(true, OPCODE_CLOSE, payload, [9, 8, 7, 6]),
            &mut out,
        );
        let sent = u16::from_be_bytes([out[2], out[3]]);
        (res.close_after_write, sent)
    };
    let with_code = |code: u16, reason: &[u8]| {
        let mut payload = code.to_be_bytes().to_vec();
        payload.extend_from_slice(reason);
        payload
    };
    // Valid: echoed back.
    assert_eq!(close(&with_code(1000, b"bye")), (true, 1000));
    assert_eq!(close(&with_code(3000, b"")), (true, 3000));
    assert_eq!(close(&with_code(4999, b"")), (true, 4999));
    // No code at all is answered with a normal close.
    assert_eq!(close(&[]), (true, 1000));
    // Codes that must never be sent, or that nobody assigned.
    for code in [0u16, 999, 1004, 1005, 1006, 1015, 1016, 2999, 5000] {
        assert_eq!(close(&with_code(code, b"")), (true, 1002), "{code}");
    }
    // A reason that is not UTF-8.
    assert_eq!(close(&with_code(1000, &[0xFF, 0xFE])), (true, 1007));
    assert_eq!(close(&[0x03]), (true, 1002));
}

#[test]
fn close_reasons_are_cut_on_character_boundaries() {
    // 61 two-byte characters plus one: 123 is inside the 62nd character.
    let reason = format!("{}\u{e9}", "a".repeat(121));
    let mut out = Vec::new();
    write_close_frame(1000, &reason, &mut out);
    let payload_len = out[1] as usize;
    let reason_bytes = &out[2 + 2..2 + payload_len];
    assert!(std::str::from_utf8(reason_bytes).is_ok());
    assert!(payload_len <= 125);
    let mut out = Vec::new();
    write_close_frame(1000, &"\u{1F600}".repeat(40), &mut out);
    assert!(std::str::from_utf8(&out[4..2 + out[1] as usize]).is_ok());
}

#[test]
fn computes_rfc6455_accept_key() {
    let key = validate_upgrade_headers(
        Some("keep-alive, Upgrade"),
        Some("websocket"),
        Some("13"),
        Some("dGhlIHNhbXBsZSBub25jZQ=="),
    )
    .expect("valid handshake");
    assert_eq!(compute_accept_key(key), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    assert!(validate_upgrade_headers(
        Some("Upgrade"),
        Some("websocket"),
        Some("8"),
        Some("dGhlIHNhbXBsZSBub25jZQ=="),
    )
    .is_none());
}

#[test]
fn decodes_fragmented_text_ping_pong_and_close() {
    let mut conn = WsConn::new(1024);
    let mut wire = Vec::new();
    wire.extend(make_client_frame(false, OPCODE_TEXT, b"hel", [1, 2, 3, 4]));
    wire.extend(make_client_frame(true, OPCODE_PING, b"hi", [5, 6, 7, 8]));
    wire.extend(make_client_frame(true, OPCODE_CONT, b"lo", [9, 10, 11, 12]));
    let mut close_payload = Vec::new();
    close_payload.extend_from_slice(&1000u16.to_be_bytes());
    close_payload.extend_from_slice(b"bye");
    wire.extend(make_client_frame(
        true,
        OPCODE_CLOSE,
        &close_payload,
        [4, 3, 2, 1],
    ));

    let mut out = Vec::new();
    let res = conn.feed(&wire, &mut out);
    assert_eq!(res.consumed, wire.len());
    assert!(res.close_after_write);
    assert_eq!(
        res.events,
        vec![
            WsEvent::Text("hello".to_owned()),
            WsEvent::Close {
                code: 1000,
                reason: "bye".to_owned(),
            },
        ]
    );
    // Pong + Close reply were written to `out`.
    assert_eq!(&out[0..4], &[0x80 | OPCODE_PONG, 2, b'h', b'i']);
    assert_eq!(&out[4..6], &[0x80 | OPCODE_CLOSE, 5]);
}

#[test]
fn enforces_max_message_size_with_1009() {
    let mut conn = WsConn::new(8);
    let frame = make_client_frame(true, OPCODE_BINARY, &[0u8; 16], [1, 1, 1, 1]);
    let mut out = Vec::new();
    let res = conn.feed(&frame, &mut out);
    assert!(res.close_after_write);
    assert_eq!(
        res.events,
        vec![WsEvent::Close {
            code: 1009,
            reason: "message too large".to_owned(),
        }]
    );
    assert_eq!(out[0], 0x80 | OPCODE_CLOSE);
    assert_eq!(u16::from_be_bytes([out[2], out[3]]), 1009);
}

#[test]
fn negotiates_and_roundtrips_permessage_deflate() {
    let cfg = WsDeflateConfig {
        enabled: true,
        server_no_context_takeover: true,
        client_no_context_takeover: true,
        server_max_window_bits: 12,
        client_max_window_bits: 12,
        threshold: 0,
        max_decompressed_size: 4096,
        level: 6,
        shared_compressor: false,
    };
    let negotiated =
        negotiate_permessage_deflate(Some("permessage-deflate; client_max_window_bits"), cfg)
            .expect("negotiated");
    assert!(negotiated
        .header_value
        .contains("server_no_context_takeover"));
    assert!(negotiated
        .header_value
        .contains("server_max_window_bits=12"));
    assert!(negotiated
        .header_value
        .contains("client_max_window_bits=12"));

    // RFC 7692 §7.1.2.2: cannot force client window bits < 15 if client omitted the param.
    assert!(negotiate_permessage_deflate(Some("permessage-deflate"), cfg).is_none());

    // Compress with raw deflate + strip 00 00 ff ff, send masked client frame with RSV1=1.
    let mut comp = Compress::new_with_window_bits(Compression::default(), false, 12);
    let msg = b"hello permessage-deflate ".repeat(32);
    let mut compressed = Vec::new();
    compress_deflate_payload(&mut comp, &msg, &mut compressed);
    let mut frame = make_client_frame(true, OPCODE_TEXT, &compressed, [7, 8, 9, 10]);
    frame[0] |= 0x40; // set RSV1

    let mut server_ws = WsConn::with_deflate(4096, Some(&negotiated));
    let mut out = Vec::new();
    let res = server_ws.feed(&frame, &mut out);
    assert_eq!(res.consumed, frame.len());
    assert_eq!(
        res.events,
        vec![WsEvent::Text(String::from_utf8(msg.clone()).unwrap())]
    );

    // Shared compressor mode forces server_no_context_takeover and resets state.
    let mut shared_cfg = cfg;
    shared_cfg.shared_compressor = true;
    shared_cfg.client_max_window_bits = 15;
    let shared_neg = negotiate_permessage_deflate(Some("permessage-deflate"), shared_cfg)
        .expect("shared negotiated");
    let mut shared_comp =
        new_shared_compressor(shared_neg.level, shared_neg.server_max_window_bits);
    let mut ws2 = WsConn::with_deflate(4096, Some(&shared_neg));
    let mut encoded = Vec::new();
    ws2.encode_server_message(OPCODE_BINARY, &msg, Some(&mut shared_comp), &mut encoded);
    assert_ne!(encoded[0] & 0x40, 0);
    assert!(encoded.len() < msg.len());
}

#[test]
fn permessage_deflate_rejects_zip_bomb_and_invalid_rsv1() {
    let cfg = WsDeflateConfig {
        enabled: true,
        max_decompressed_size: 64,
        ..WsDeflateConfig::default()
    };
    let negotiated =
        negotiate_permessage_deflate(Some("permessage-deflate"), cfg).expect("negotiated");

    // Tiny compressed wire payload expands cleanly past 64 bytes -> 1009 before allocation.
    let mut comp = Compress::new_with_window_bits(Compression::best(), false, 15);
    let bomb_plain = vec![b'A'; 4096];
    let mut compressed = Vec::new();
    compress_deflate_payload(&mut comp, &bomb_plain, &mut compressed);
    assert!(compressed.len() < 64);

    let mut frame = make_client_frame(true, OPCODE_TEXT, &compressed, [1, 2, 3, 4]);
    frame[0] |= 0x40;
    let mut ws = WsConn::with_deflate(1024, Some(&negotiated));
    let mut out = Vec::new();
    let res = ws.feed(&frame, &mut out);
    assert!(res.close_after_write);
    assert_eq!(
        res.events,
        vec![WsEvent::Close {
            code: 1009,
            reason: "message too large".to_owned(),
        }]
    );

    // RSV1 on continuation frame is forbidden by RFC 7692 §6 -> 1002.
    let mut ws2 = WsConn::with_deflate(1024, Some(&negotiated));
    let mut wire = make_client_frame(false, OPCODE_TEXT, b"hi", [1, 2, 3, 4]);
    let mut cont = make_client_frame(true, OPCODE_CONT, b"!", [5, 6, 7, 8]);
    cont[0] |= 0x40;
    wire.extend(cont);
    let mut out2 = Vec::new();
    let res2 = ws2.feed(&wire, &mut out2);
    assert!(res2.close_after_write);
    assert_eq!(
        res2.events,
        vec![WsEvent::Close {
            code: 1002,
            reason: "protocol error".to_owned(),
        }]
    );
}

#[test]
fn declines_eight_bit_server_window_and_caps_inflation_by_max_message_size() {
    let mut cfg = WsDeflateConfig {
        enabled: true,
        server_max_window_bits: 8,
        max_decompressed_size: 4096,
        ..WsDeflateConfig::default()
    };
    let negotiated = negotiate_permessage_deflate(Some("permessage-deflate"), cfg).unwrap();
    assert_eq!(negotiated.server_max_window_bits, 9);
    assert!(negotiated.header_value.contains("server_max_window_bits=9"));

    cfg.server_max_window_bits = 15;
    assert!(negotiate_permessage_deflate(
        Some("permessage-deflate; server_max_window_bits=8"),
        cfg
    )
    .is_none());

    // `max_message_size` = 128 must still block a 256-byte inflation even when
    // `max_decompressed_size` = 4096.
    let mut comp = Compress::new_with_window_bits(Compression::best(), false, 15);
    let mut compressed = Vec::new();
    compress_deflate_payload(&mut comp, &[b'B'; 256], &mut compressed);
    assert!(compressed.len() < 128);
    let mut frame = make_client_frame(true, OPCODE_BINARY, &compressed, [1, 2, 3, 4]);
    frame[0] |= 0x40;
    let offer = negotiate_permessage_deflate(Some("permessage-deflate"), cfg).unwrap();
    let mut ws = WsConn::with_deflate(128, Some(&offer));
    let mut out = Vec::new();
    let res = ws.feed(&frame, &mut out);
    assert!(res.close_after_write);
    assert_eq!(
        res.events,
        vec![WsEvent::Close {
            code: 1009,
            reason: "message too large".to_owned(),
        }]
    );

    let mut pool = SharedCompressorPool::new(6);
    let _ = pool.get_mut(10);
    let _ = pool.get_mut(15);
}

#[test]
fn compresses_empty_message_without_desynchronizing_context_takeover() {
    let cfg = WsDeflateConfig {
        enabled: true,
        server_no_context_takeover: false,
        client_no_context_takeover: false,
        threshold: 0,
        shared_compressor: false,
        ..WsDeflateConfig::default()
    };
    let negotiated =
        negotiate_permessage_deflate(Some("permessage-deflate"), cfg).expect("negotiated");

    // Encode Hello, "", Hello via `encode_server_message`: empty frame skips compression
    // (`RSV1=0`) so context takeover stays valid across subsequent messages.
    let mut server = WsConn::with_deflate(4096, Some(&negotiated));
    let mut frame1 = Vec::new();
    let mut frame2 = Vec::new();
    let mut frame3 = Vec::new();
    server.encode_server_message(OPCODE_TEXT, b"Hello", None, &mut frame1);
    server.encode_server_message(OPCODE_TEXT, b"", None, &mut frame2);
    server.encode_server_message(OPCODE_TEXT, b"Hello", None, &mut frame3);
    assert_ne!(frame1[0] & 0x40, 0);
    assert_eq!(frame2, vec![0x81, 0x00]);
    assert_ne!(frame3[0] & 0x40, 0);

    let mut client_decomp = Decompress::new_with_window_bits(false, 15);
    assert_eq!(
        decompress_deflate_payload(&mut client_decomp, &frame1[2..], 4096, false).unwrap(),
        b"Hello"
    );
    assert_eq!(
        decompress_deflate_payload(&mut client_decomp, &frame3[2..], 4096, false).unwrap(),
        b"Hello"
    );

    // Calling `compress_deflate_payload` directly with `&[]` after a Sync flush emits `0x00`
    // (empty stored block header) rather than zero bytes so repeated flushes remain decodable.
    let mut direct_comp = Compress::new_with_window_bits(Compression::default(), false, 15);
    let mut direct_decomp = Decompress::new_with_window_bits(false, 15);
    for msg in [&b"Hello"[..], &b""[..], &b"Hello"[..]] {
        let mut wire = Vec::new();
        compress_deflate_payload(&mut direct_comp, msg, &mut wire);
        assert!(!wire.is_empty());
        assert_eq!(
            decompress_deflate_payload(&mut direct_decomp, &wire, 4096, false).unwrap(),
            msg
        );
    }
}

#[test]
fn decompresses_internal_bfinal_blocks_and_remaining_payload() {
    let mut decomp = Decompress::new_with_window_bits(false, 15);
    // RFC 7692 multi-block payload with internal `BFINAL=1`: stored 'A' + non-final stored 'B'.
    let multi = [
        0x01, 0x01, 0x00, 0xfe, 0xff, b'A', 0x00, 0x01, 0x00, 0xfe, 0xff, b'B', 0x00,
    ];
    assert_eq!(
        decompress_deflate_payload(&mut decomp, &multi, 4096, false).unwrap(),
        b"AB"
    );

    // Two consecutive blocks where the first ends in `BFINAL=1` and the second compressed
    // block uses a backward reference into the first block via the preserved dictionary tail.
    let first_plain = b"internal-bfinal-history-prefix-0123456789-";
    let mut comp1 = Compress::new_with_window_bits(Compression::default(), false, 15);
    let mut wire = Vec::with_capacity(256);
    let _ = comp1.compress_vec(first_plain, &mut wire, FlushCompress::Finish);
    let mut comp2 = Compress::new_with_window_bits(Compression::default(), false, 15);
    let _ = comp2.set_dictionary(first_plain);
    compress_deflate_payload(&mut comp2, first_plain, &mut wire);

    let mut decomp2 = Decompress::new_with_window_bits(false, 15);
    let decoded = decompress_deflate_payload(&mut decomp2, &wire, 4096, false).unwrap();
    let expected = [first_plain.as_slice(), first_plain.as_slice()].concat();
    assert_eq!(decoded, expected);
}

#[test]
fn bounds_the_work_of_mid_message_bfinal_restarts() {
    // An empty final fixed-Huffman block: two wire bytes, one restart, no output.
    const EMPTY_FINAL: [u8; 2] = [0x03, 0x00];
    let inflate = |history: usize, restarts: usize| {
        // A non-final stored block of `history` bytes, then the restarts.
        let len = u16::try_from(history).unwrap();
        let mut wire = vec![0x00];
        wire.extend_from_slice(&len.to_le_bytes());
        wire.extend_from_slice(&(!len).to_le_bytes());
        wire.extend(std::iter::repeat_n(b'a', history));
        for _ in 0..restarts {
            wire.extend_from_slice(&EMPTY_FINAL);
        }
        let mut decomp = Decompress::new_with_window_bits(false, 15);
        decompress_deflate_payload(&mut decomp, &wire, 64 * 1024, false).map(|out| out.len())
    };
    assert_eq!(inflate(32 * 1024, 16), Ok(32 * 1024));
    assert_eq!(inflate(32 * 1024, 64), Err(1009));
    assert_eq!(inflate(0, 512), Ok(0));
    assert_eq!(inflate(0, 2048), Err(1009));
}

#[test]
fn an_offered_client_window_width_is_stated_in_the_response() {
    let cfg = WsDeflateConfig {
        enabled: true,
        ..WsDeflateConfig::default()
    };
    let negotiated =
        negotiate_permessage_deflate(Some("permessage-deflate; client_max_window_bits=12"), cfg)
            .expect("accepted");
    assert_eq!(negotiated.client_max_window_bits, 12);
    assert!(
        negotiated
            .header_value
            .contains("client_max_window_bits=12"),
        "{}",
        negotiated.header_value
    );
}

#[test]
fn a_payload_that_stops_inside_a_block_is_not_a_complete_message() {
    let mut decomp = Decompress::new_with_window_bits(false, 15);
    assert_eq!(
        decompress_deflate_payload(&mut decomp, &[0xf2], 1024, true),
        Err(1007)
    );
    let whole: Vec<u8> = vec![0xf2, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00];
    let mut decomp2 = Decompress::new_with_window_bits(false, 15);
    assert!(
        decompress_deflate_payload(&mut decomp2, &whole[..whole.len() - 2], 1024, true).is_err()
    );
}

#[test]
fn shared_compressor_roundtrips_every_size_across_the_scratch_boundary() {
    const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut seed = 7u32;
    let mut pool = SharedCompressorPool::new(6);
    let mut decomp = Decompress::new_with_window_bits(false, 15);
    for n in [
        1usize, 15, 16, 17, 1023, 1024, 3000, 4095, 4096, 4097, 8192, 20_000, 70_000,
    ] {
        let data: Vec<u8> = (0..n)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                B64[((seed >> 24) % 64) as usize]
            })
            .collect();
        let comp = pool.get_mut(15);
        comp.reset();
        let mut wire = Vec::new();
        compress_deflate_payload(comp, &data, &mut wire);
        decomp.reset(false);
        let out = decompress_deflate_payload(&mut decomp, &wire, 1 << 24, false).expect("decodes");
        assert_eq!(out, data, "size {n}");
    }
}

#[test]
fn public_types_preserve_debug_clone_and_eq_traits() {
    let info = parse_close_payload(b"");
    assert_eq!(info.clone(), info);
    assert_eq!(try_parse_close_payload(&[0]).unwrap_err(), 1002);
    assert_eq!(WsDeflateConfig::default(), WsDeflateConfig::default());
    let conn = WsConn::new(64);
    assert!(format!("{conn:?}").contains("WsConn"));
}

#[test]
fn a_frame_split_across_slices_is_delivered_once_whole() {
    let mut conn = WsConn::new(1024);
    let mut frames = make_client_frame(true, 0x1, b"hello", [1, 2, 3, 4]);
    frames.extend(make_client_frame(true, 0x1, b"next", [5, 6, 7, 8]));
    let mut out = Vec::new();
    let mut seen = Vec::new();
    // One byte at a time crosses every boundary: header, mask, payload and between frames.
    for byte in &frames {
        let res = conn.feed_buffered(std::slice::from_ref(byte), &mut out);
        assert!(!res.close_after_write);
        seen.extend(res.events);
    }
    assert!(
        matches!(&seen[..], [WsEvent::Text(a), WsEvent::Text(b)] if a == "hello" && b == "next")
    );
}
