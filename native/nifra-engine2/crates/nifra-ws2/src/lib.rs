//! WebSocket upgrade, framing, fragmentation, RFC 7692 deflate, and close-code validation for Nifra engine v2.

pub mod conn;
pub mod deflate;
pub mod frame;
pub mod handshake;

pub use conn::{WsConn, WsEvent};
pub use deflate::{compress_message, decompress_message, negotiate_deflate, WsDeflateConfig};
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
    fn negotiate_deflate_validates_params_and_preserves_client_window_bits() {
        let cfg = WsDeflateConfig {
            enabled: true,
            ..Default::default()
        };
        let resp = negotiate_deflate("permessage-deflate; client_max_window_bits", &cfg).unwrap();
        assert!(resp.contains("client_max_window_bits=15"));
        let resp_val =
            negotiate_deflate("permessage-deflate; client_max_window_bits=12", &cfg).unwrap();
        assert!(!resp_val.contains("client_max_window_bits=15"));

        assert!(negotiate_deflate("permessage-deflate; server_max_window_bits=10", &cfg).is_none());
        assert!(negotiate_deflate("permessage-deflate; client_max_window_bits=7", &cfg).is_none());
        assert!(
            negotiate_deflate("permessage-deflate; server_no_context_takeover=1", &cfg).is_none()
        );
        assert!(negotiate_deflate("permessage-deflate; unknown_param=1", &cfg).is_none());

        // Reject invalid server_max_window_bits == 8 in server config.
        let bad_cfg = WsDeflateConfig {
            enabled: true,
            server_max_window_bits: 8,
            ..Default::default()
        };
        assert!(negotiate_deflate("permessage-deflate", &bad_cfg).is_none());
    }

    #[test]
    fn shared_compressor_roundtrips_multiple_messages_statelessly() {
        let cfg = WsDeflateConfig {
            enabled: true,
            shared_compressor: true,
            threshold: 16,
            ..Default::default()
        };
        let ws = WsConn::new(4096).with_deflate(Some(cfg));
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
    fn application_close_gets_a_closing_deadline() {
        let mut ws = WsConn::new(4096);
        let mut reply = Vec::new();
        ws.mark_close_sent();
        assert!(!ws.tick_idle(100, 0, 0, &mut reply));
        assert!(!ws.tick_idle(900, 0, 0, &mut reply));
        assert!(ws.tick_idle(1_200, 0, 0, &mut reply));
        assert!(reply.is_empty());
    }
}
