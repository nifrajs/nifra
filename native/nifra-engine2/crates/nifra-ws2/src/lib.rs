//! WebSocket upgrade, framing, fragmentation, and close-code validation for Nifra engine v2.

pub mod conn;
pub mod frame;
pub mod handshake;

pub use conn::{WsConn, WsEvent};
pub use frame::{
    encode_close, encode_frame, is_valid_close_code, OP_BINARY, OP_CLOSE, OP_CONT, OP_PING,
    OP_PONG, OP_TEXT,
};
pub use handshake::{compute_accept_key, write_upgrade_response};

#[cfg(test)]
mod tests {
    use super::*;

    fn mask_client_frame(opcode: u8, fin: bool, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.push(if fin { 0x80 | opcode } else { opcode });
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
}
