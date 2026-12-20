//! WebSocket upgrade, framing, fragmentation, RFC 7692 deflate, and close-code validation for Nifra engine v2.

pub mod conn;
pub mod deflate;
pub mod frame;
pub mod handshake;

pub use conn::{WsConn, WsEvent};
pub use deflate::{
    compress_message, compress_message_with_window, decompress_message,
    decompress_message_with_window, negotiate_deflate, negotiate_deflate_params, DeflateContext,
    NegotiatedDeflate, WsDeflateConfig,
};
pub use frame::{
    encode_close, encode_frame, encode_frame_rsv1, is_valid_close_code, OP_BINARY, OP_CLOSE,
    OP_CONT, OP_PING, OP_PONG, OP_TEXT,
};
pub use handshake::{compute_accept_key, write_upgrade_response};

#[cfg(test)]
mod tests {
    use super::*;

    fn mask_client_frame_rsv1(opcode: u8, fin: bool, rsv1: bool, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let b0 = (if fin { 0x80 } else { 0 }) | (if rsv1 { 0x40 } else { 0 }) | (opcode & 0x0F);
        out.push(b0);
        let mask = [0x37u8, 0xFA, 0x21, 0x3D];
        if payload.len() < 126 {
            out.push(0x80 | (payload.len() as u8));
        } else {
            out.push(0x80 | 126);
            out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        }
        out.extend_from_slice(&mask);
        for (i, &b) in payload.iter().enumerate() {
            out.push(b ^ mask[i & 3]);
        }
        out
    }

    fn mask_client_frame(opcode: u8, fin: bool, payload: &[u8]) -> Vec<u8> {
        mask_client_frame_rsv1(opcode, fin, false, payload)
    }

    #[test]
    fn rfc6455_handshake_accept_vector() {
        assert_eq!(
            compute_accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn decodes_fragmented_text_and_replies_pong_to_ping() {
        let mut ws = WsConn::new(4096);
        let mut wire = Vec::new();
        wire.extend_from_slice(&mask_client_frame(OP_TEXT, false, b"hel"));
        wire.extend_from_slice(&mask_client_frame(OP_PING, true, b"p"));
        wire.extend_from_slice(&mask_client_frame(OP_CONT, true, b"lo"));

        let mut events = Vec::new();
        let mut reply = Vec::new();
        let (consumed, close) = ws.feed(&wire, &mut events, &mut reply);
        assert_eq!(consumed, wire.len());
        assert!(!close);
        assert_eq!(events, vec![WsEvent::Text(b"hello".to_vec())]);
        assert_eq!(reply, vec![0x80 | OP_PONG, 1, b'p']);
    }

    #[test]
    fn rejects_oversize_message_with_1009() {
        let mut ws = WsConn::new(1024);
        let wire = mask_client_frame(OP_BINARY, true, &vec![0xAB; 2048]);
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let (_, close) = ws.feed(&wire, &mut events, &mut reply);
        assert!(close);
        assert_eq!(events, vec![WsEvent::ProtocolError(1009)]);
        assert!(!reply.is_empty());
    }

    #[test]
    fn permessage_deflate_roundtrip_and_zip_bomb_cap() {
        let cfg = WsDeflateConfig {
            enabled: true,
            threshold: 32,
            max_decompressed_size: 4096,
            ..Default::default()
        };
        assert!(negotiate_deflate("permessage-deflate; client_max_window_bits", &cfg).is_some());

        let mut ws = WsConn::new(4096).with_deflate(Some(cfg));
        let plain = "hello permessage-deflate! ".repeat(40);
        let comp = compress_message(plain.as_bytes(), 6).unwrap();
        assert!(comp.len() < plain.len());

        let wire = mask_client_frame_rsv1(OP_TEXT, true, true, &comp);
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let (consumed, close) = ws.feed(&wire, &mut events, &mut reply);
        assert_eq!(consumed, wire.len());
        assert!(!close);
        assert_eq!(events, vec![WsEvent::Text(plain.into_bytes())]);

        // Zip bomb exceeding max_decompressed_size -> 1009
        let bomb = vec![b'A'; 8192];
        let bomb_comp = compress_message(&bomb, 9).unwrap();
        assert!(bomb_comp.len() < 1024);
        let bomb_wire = mask_client_frame_rsv1(OP_BINARY, true, true, &bomb_comp);
        events.clear();
        reply.clear();
        let (_, bomb_close) = ws.feed(&bomb_wire, &mut events, &mut reply);
        assert!(bomb_close);
        assert_eq!(events, vec![WsEvent::ProtocolError(1009)]);
    }

    #[test]
    fn corking_batches_frames() {
        let mut ws = WsConn::new(4096);
        ws.cork_begin();
        let mut f = Vec::new();
        ws.encode_outbound(OP_TEXT, b"one", &mut f);
        assert!(ws.push_corked(&f));
        f.clear();
        ws.encode_outbound(OP_TEXT, b"two", &mut f);
        assert!(ws.push_corked(&f));
        assert!(ws.cork_buffered_len() > 6);
        let flushed = ws.cork_end().unwrap();
        assert_eq!(ws.cork_buffered_len(), 0);
        assert_eq!(flushed.len(), 10);
    }

    #[test]
    fn negotiate_deflate_validates_params_and_preserves_window_bits() {
        let cfg = WsDeflateConfig {
            enabled: true,
            ..Default::default()
        };
        let resp = negotiate_deflate("permessage-deflate; client_max_window_bits", &cfg).unwrap();
        assert!(resp.contains("client_max_window_bits=15"));
        let resp_val =
            negotiate_deflate("permessage-deflate; client_max_window_bits=12", &cfg).unwrap();
        assert!(!resp_val.contains("client_max_window_bits=15"));

        // server_max_window_bits 9..=15 accepted and echoed.
        let (resp_smwb, params_smwb) =
            negotiate_deflate_params("permessage-deflate; server_max_window_bits=10", &cfg)
                .unwrap();
        assert!(resp_smwb.contains("server_max_window_bits=10"));
        assert_eq!(params_smwb.server_max_window_bits, 10);

        // Client offering server_max_window_bits=8 is rejected (zlib raw deflate min is 9).
        assert!(negotiate_deflate("permessage-deflate; server_max_window_bits=8", &cfg).is_none());
        assert!(negotiate_deflate("permessage-deflate; client_max_window_bits=7", &cfg).is_none());
        assert!(
            negotiate_deflate("permessage-deflate; server_no_context_takeover=1", &cfg).is_none()
        );
        assert!(negotiate_deflate("permessage-deflate; unknown_param=1", &cfg).is_none());
        // Duplicate parameters rejected per RFC 7692.
        assert!(negotiate_deflate(
            "permessage-deflate; server_max_window_bits=10; server_max_window_bits=12",
            &cfg
        )
        .is_none());

        // Server config with server_max_window_bits=8 clamps to 9.
        let clamped_cfg = WsDeflateConfig {
            enabled: true,
            server_max_window_bits: 8,
            ..Default::default()
        };
        let (clamped_resp, clamped_params) =
            negotiate_deflate_params("permessage-deflate", &clamped_cfg).unwrap();
        assert!(clamped_resp.contains("server_max_window_bits=9"));
        assert_eq!(clamped_params.server_max_window_bits, 9);

        // Out-of-range server config rejected.
        let bad_cfg = WsDeflateConfig {
            enabled: true,
            server_max_window_bits: 7,
            ..Default::default()
        };
        assert!(negotiate_deflate("permessage-deflate", &bad_cfg).is_none());
    }

    #[test]
    fn stateful_context_takeover_roundtrips_and_enforces_zip_bomb_cap() {
        let cfg = WsDeflateConfig {
            enabled: true,
            server_no_context_takeover: false,
            client_no_context_takeover: false,
            server_max_window_bits: 11,
            client_max_window_bits: 11,
            threshold: 16,
            max_decompressed_size: 4096,
            ..Default::default()
        };
        let (hdr, negotiated) = negotiate_deflate_params("permessage-deflate", &cfg).unwrap();
        assert!(!hdr.contains("server_no_context_takeover"));
        assert!(!hdr.contains("client_no_context_takeover"));
        assert!(hdr.contains("server_max_window_bits=11"));
        assert!(!negotiated.server_no_context_takeover);
        assert!(!negotiated.client_no_context_takeover);

        // Server stateful encoder -> peer stateful decoder across multiple messages.
        let mut ws = WsConn::new(4096).with_negotiated_deflate(cfg, negotiated);
        let mut peer_dec = DeflateContext::new(cfg, negotiated);
        let m1 = "the quick brown fox jumps over the lazy dog repeated phrase 1234567890";
        let m2 = "the quick brown fox jumps over the lazy dog repeated phrase 1234567890!";
        let mut sizes = Vec::new();
        for msg in [m1, m2] {
            let mut frame = Vec::new();
            ws.encode_outbound(OP_TEXT, msg.as_bytes(), &mut frame);
            assert_eq!(frame[0] & 0x40, 0x40, "RSV1 set");
            let payload = if (frame[1] & 0x7F) < 126 {
                &frame[2..]
            } else {
                &frame[4..]
            };
            sizes.push(payload.len());
            let decoded = peer_dec.decompress(payload, 4096).expect("stateful decode");
            assert_eq!(decoded, msg.as_bytes());
        }
        assert!(
            sizes[1] < sizes[0],
            "second message should benefit from stateful LZ77 context ({} vs {})",
            sizes[1],
            sizes[0]
        );

        // Client stateful encoder -> server stateful decoder + zip-bomb cap.
        let mut peer_enc = DeflateContext::new(cfg, negotiated);
        for msg in [m1, m2] {
            let mut comp = Vec::new();
            assert!(peer_enc.compress_into(msg.as_bytes(), |c| comp.extend_from_slice(c)));
            let wire = mask_client_frame_rsv1(OP_TEXT, true, true, &comp);
            let mut events = Vec::new();
            let mut reply = Vec::new();
            let (consumed, close) = ws.feed(&wire, &mut events, &mut reply);
            assert_eq!(consumed, wire.len());
            assert!(!close);
            assert_eq!(events, vec![WsEvent::Text(msg.as_bytes().to_vec())]);
        }

        // Zip bomb on stateful decoder -> 1009
        let bomb = vec![b'Z'; 8192];
        let mut bomb_comp = Vec::new();
        assert!(peer_enc.compress_into(&bomb, |c| bomb_comp.extend_from_slice(c)));
        let bomb_wire = mask_client_frame_rsv1(OP_BINARY, true, true, &bomb_comp);
        let mut events = Vec::new();
        let mut reply = Vec::new();
        let (_, close) = ws.feed(&bomb_wire, &mut events, &mut reply);
        assert!(close);
        assert_eq!(events, vec![WsEvent::ProtocolError(1009)]);
    }

    #[test]
    fn shared_compressor_roundtrips_multiple_messages_statelessly() {
        let cfg = WsDeflateConfig {
            enabled: true,
            shared_compressor: true,
            threshold: 16,
            ..Default::default()
        };
        let mut ws = WsConn::new(4096).with_deflate(Some(cfg));
        for msg in [
            "alpha beta gamma delta ".repeat(10),
            "0123456789 ".repeat(20),
            "repeated text payload ".repeat(15),
        ] {
            let mut frame = Vec::new();
            ws.encode_outbound(OP_TEXT, msg.as_bytes(), &mut frame);
            assert_eq!(
                frame[0] & 0x40,
                0x40,
                "RSV1 must be set on compressed frame"
            );
            let payload = if (frame[1] & 0x7F) < 126 {
                &frame[2..]
            } else {
                &frame[4..]
            };
            let plain = decompress_message(payload, 4096).expect("valid raw deflate");
            assert_eq!(plain, msg.as_bytes());
        }
    }

    #[test]
    fn idle_ping_sends_ping_and_closes_on_timeout() {
        let mut ws = WsConn::new(4096);
        let mut reply = Vec::new();
        assert!(!ws.tick_idle(2_000, 0, 4_000, &mut reply));
        assert_eq!(reply, vec![0x80 | OP_PING, 0]);

        reply.clear();
        assert!(!ws.tick_idle(3_000, 0, 4_000, &mut reply));
        assert!(reply.is_empty());

        let mut events = Vec::new();
        let pong = mask_client_frame(OP_PONG, true, &[]);
        let (_, close) = ws.feed(&pong, &mut events, &mut reply);
        assert!(!close);

        // A completed Pong refreshes frame activity: no Close at 6000 although 6000 ms passed since start.
        reply.clear();
        assert!(!ws.tick_idle(6_000, 3_000, 4_000, &mut reply));
        assert!(reply.is_empty());

        // The pong also re-arms the Ping.
        assert!(!ws.tick_idle(8_500, 3_000, 4_000, &mut reply));
        assert_eq!(reply, vec![0x80 | OP_PING, 0]);

        reply.clear();
        assert!(!ws.tick_idle(10_100, 3_000, 4_000, &mut reply));
        assert_eq!(reply[0], 0x80 | OP_CLOSE);
        assert_eq!(u16::from_be_bytes([reply[2], reply[3]]), 1001);

        // App messages are suppressed while awaiting peer Close; transport closes after grace window.
        reply.clear();
        events.clear();
        let text = mask_client_frame(OP_TEXT, true, b"ignored");
        let (_, close) = ws.feed(&text, &mut events, &mut reply);
        assert!(!close);
        assert!(events.is_empty());

        reply.clear();
        assert!(!ws.tick_idle(14_000, 3_000, 4_000, &mut reply));
        assert!(ws.tick_idle(14_200, 3_000, 4_000, &mut reply));
        assert!(reply.is_empty());
    }

    #[test]
    fn max_lifetime_closes_active_connection_even_when_idle_disabled() {
        let mut ws = WsConn::new(4096).with_max_lifetime_ms(5_000);
        let mut reply = Vec::new();
        // Initial tick establishes created_at_ms = 1_000.
        assert!(!ws.tick_idle(2_000, 1_000, 0, &mut reply));
        assert!(reply.is_empty());

        // Receiving frames does NOT extend max_lifetime_ms.
        let mut events = Vec::new();
        let ping = mask_client_frame(OP_PING, true, b"x");
        let (_, close) = ws.feed(&ping, &mut events, &mut reply);
        assert!(!close);
        reply.clear();

        assert!(!ws.tick_idle(5_999, 1_000, 0, &mut reply));
        assert!(reply.is_empty());

        // At 6_000 (5_000ms after created_at_ms=1_000), Close 1001 is sent.
        assert!(!ws.tick_idle(6_000, 1_000, 0, &mut reply));
        assert_eq!(reply[0], 0x80 | OP_CLOSE);
        assert_eq!(u16::from_be_bytes([reply[2], reply[3]]), 1001);
        assert!(ws.close_sent());

        // Closing grace window (1_000ms when idle_ms=0) closes transport.
        reply.clear();
        assert!(!ws.tick_idle(6_500, 1_000, 0, &mut reply));
        assert!(ws.tick_idle(7_000, 1_000, 0, &mut reply));
    }

    #[test]
    fn application_close_gets_a_closing_deadline() {
        let mut ws = WsConn::new(4096);
        let mut reply = Vec::new();
        ws.mark_close_sent();
        assert!(!ws.tick_idle(100, 0, 0, &mut reply));
        assert!(!ws.tick_idle(900, 0, 0, &mut reply));
        assert!(ws.tick_idle(1_200, 0, 0, &mut reply));
        assert!(reply.is_empty());
    }

    #[test]
    fn a_frame_split_across_http2_data_is_reassembled() {
        let mut ws = WsConn::new(1 << 20);
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        let frame = [0x81u8, 0x81, 0, 0, 0, 0, 0x41];
        let (_, close) = ws.feed_buffered(&frame[..1], &mut events, &mut reply);
        assert!(!close && events.is_empty());
        let (_, close) = ws.feed_buffered(&frame[1..], &mut events, &mut reply);
        assert!(!close);
        assert_eq!(events, vec![WsEvent::Text(b"A".to_vec())]);
    }

    #[test]
    fn the_lifetime_close_is_queued_once_even_while_output_is_blocked() {
        let mut ws = WsConn::new(4096).with_max_lifetime_ms(1_000);
        let mut out = Vec::new();
        ws.tick_lifetime(1_200, 500, &mut out);
        assert!(out.is_empty(), "measured from the real last activity");
        ws.tick_lifetime(1_600, 500, &mut out);
        assert_eq!(out[0], 0x88);
        assert!(ws.close_sent());
        let queued = out.len();
        ws.tick_lifetime(2_000, 500, &mut out);
        assert_eq!(out.len(), queued, "Close is queued once");
    }

    #[test]
    fn a_ping_crossing_our_close_is_still_answered() {
        let mut ws = WsConn::new(4096);
        ws.mark_close_sent();
        let (mut events, mut reply) = (Vec::new(), Vec::new());
        ws.feed(
            &mask_client_frame(OP_PING, true, b"p"),
            &mut events,
            &mut reply,
        );
        assert_eq!(&reply[..2], &[0x8a, 1]);
    }

    #[test]
    fn non_minimal_payload_lengths_fail_with_1002() {
        for frame in [
            vec![0x81u8, 0xfe, 0x00, 0x01, 0, 0, 0, 0, 0x41],
            vec![0x81u8, 0xff, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 0, 0],
        ] {
            let mut ws = WsConn::new(1 << 20);
            let (mut events, mut reply) = (Vec::new(), Vec::new());
            let (_, close) = ws.feed(&frame, &mut events, &mut reply);
            assert!(close);
            assert!(!events
                .iter()
                .any(|e| matches!(e, WsEvent::Text(_) | WsEvent::Binary(_))));
            assert_eq!(&reply[2..4], &1002u16.to_be_bytes());
        }
    }
}
