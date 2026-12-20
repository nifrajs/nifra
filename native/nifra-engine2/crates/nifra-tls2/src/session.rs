//! Per-connection non-blocking `rustls::ServerConnection` session wrapper.

use std::io::{self, Read, Write};
use std::sync::Arc;

use rustls::{ServerConfig, ServerConnection};

/// Non-blocking TLS session boxed inside `ConnCore` only when TLS is active.
pub struct TlsSession {
    conn: ServerConnection,
}

impl TlsSession {
    pub fn new(config: Arc<ServerConfig>) -> io::Result<Self> {
        let conn = ServerConnection::new(config)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e.to_string()))?;
        Ok(Self { conn })
    }

    #[inline]
    pub fn is_handshaking(&self) -> bool {
        self.conn.is_handshaking()
    }

    #[inline]
    pub fn alpn_protocol(&self) -> Option<&[u8]> {
        self.conn.alpn_protocol()
    }

    /// Return the peer's DER-encoded X.509 certificate chain if mTLS authenticated.
    pub fn peer_certificates_der(&self) -> Option<Vec<Vec<u8>>> {
        let certs = self.conn.peer_certificates()?;
        if certs.is_empty() {
            return None;
        }
        Some(certs.iter().map(|c| c.as_ref().to_vec()).collect())
    }

    /// Feed raw encrypted TCP bytes into `rustls`, draining any handshake replies into
    /// `out_tls_write` and decrypted application bytes into `out_plain`.
    /// Returns `Ok(true)` if the peer sent TLS `close_notify` cleanly.
    pub fn read_ciphertext(
        &mut self,
        mut cipher: &[u8],
        out_plain: &mut Vec<u8>,
        out_tls_write: &mut Vec<u8>,
    ) -> io::Result<bool> {
        let mut peer_closed = false;
        while !cipher.is_empty() {
            let n = self.conn.read_tls(&mut cipher)?;
            if n == 0 {
                break;
            }
            let io_state = match self.conn.process_new_packets() {
                Ok(state) => state,
                Err(e) => {
                    // A fatal alert is already queued; the caller sends it before closing.
                    let _ = self.drain_tls_output(out_tls_write);
                    return Err(io::Error::new(io::ErrorKind::InvalidData, e.to_string()));
                }
            };
            if io_state.peer_has_closed() {
                peer_closed = true;
            }
            self.drain_tls_output(out_tls_write)?;
            self.drain_plaintext(out_plain)?;
        }
        Ok(peer_closed)
    }

    /// Encrypt application plaintext bytes and append TLS records to `out_tls_write`.
    /// Writes incrementally and drains TLS output between writes so chunks larger than
    /// rustls's internal buffer (64 KiB) do not fail with `WriteZero`.
    pub fn encrypt_plaintext(
        &mut self,
        plain: &[u8],
        out_tls_write: &mut Vec<u8>,
    ) -> io::Result<()> {
        let mut off = 0usize;
        while off < plain.len() {
            let n = self.conn.writer().write(&plain[off..])?;
            if n == 0 {
                if !self.conn.wants_write() {
                    return Err(io::Error::new(
                        io::ErrorKind::WriteZero,
                        "rustls refused plaintext write",
                    ));
                }
                self.drain_tls_output(out_tls_write)?;
                continue;
            }
            off += n;
            self.drain_tls_output(out_tls_write)?;
        }
        self.drain_tls_output(out_tls_write)
    }

    /// Emit a TLS `close_notify` alert into `out_tls_write`.
    pub fn send_close_notify(&mut self, out_tls_write: &mut Vec<u8>) -> io::Result<()> {
        self.conn.send_close_notify();
        self.drain_tls_output(out_tls_write)
    }

    fn drain_tls_output(&mut self, out_tls_write: &mut Vec<u8>) -> io::Result<()> {
        while self.conn.wants_write() {
            let n = self.conn.write_tls(out_tls_write)?;
            if n == 0 {
                break;
            }
        }
        Ok(())
    }

    fn drain_plaintext(&mut self, out_plain: &mut Vec<u8>) -> io::Result<()> {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match self.conn.reader().read(&mut buf) {
                Ok(0) => break,
                Ok(n) => out_plain.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => break,
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }
}
