//! Zero-allocation-per-write UTF-8 HTML byte writer with fast XSS escaping and integer formatting.

use alloc::string::String;
use alloc::vec::Vec;

/// Buffered UTF-8 HTML serializer writing directly into a reusable `Vec<u8>`.
#[derive(Default, Debug)]
pub struct HtmlWriter {
    buf: Vec<u8>,
}

impl HtmlWriter {
    pub fn new() -> Self {
        Self::with_capacity(4096)
    }

    pub fn with_capacity(cap: usize) -> Self {
        Self {
            buf: Vec::with_capacity(cap),
        }
    }

    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        &self.buf
    }

    #[inline]
    pub fn as_str(&self) -> &str {
        // Safety: all write methods only push valid UTF-8 slices or ASCII bytes.
        unsafe { core::str::from_utf8_unchecked(&self.buf) }
    }

    #[inline]
    pub fn into_bytes(self) -> Vec<u8> {
        self.buf
    }

    #[inline]
    pub fn into_string(self) -> String {
        // Safety: all write methods only push valid UTF-8 slices or ASCII bytes.
        unsafe { String::from_utf8_unchecked(self.buf) }
    }

    #[inline]
    pub fn clear(&mut self) {
        self.buf.clear();
    }

    /// Appends trusted, pre-escaped static HTML bytes directly without scanning.
    #[inline]
    pub fn write_raw(&mut self, html: &str) {
        self.buf.extend_from_slice(html.as_bytes());
    }

    /// Appends HTML-escaped text content (`&`, `<`, `>`), copying clean spans in bulk.
    pub fn write_text(&mut self, text: &str) {
        let bytes = text.as_bytes();
        let mut last = 0usize;
        for (i, &b) in bytes.iter().enumerate() {
            let esc: &[u8] = match b {
                b'&' => b"&amp;",
                b'<' => b"&lt;",
                b'>' => b"&gt;",
                _ => continue,
            };
            if i > last {
                self.buf.extend_from_slice(&bytes[last..i]);
            }
            self.buf.extend_from_slice(esc);
            last = i + 1;
        }
        if last < bytes.len() {
            self.buf.extend_from_slice(&bytes[last..]);
        }
    }

    /// Appends an HTML-escaped attribute value (`&`, `"`, `<`, `>`), copying clean spans in bulk.
    pub fn write_attr_value(&mut self, val: &str) {
        let bytes = val.as_bytes();
        let mut last = 0usize;
        for (i, &b) in bytes.iter().enumerate() {
            let esc: &[u8] = match b {
                b'&' => b"&amp;",
                b'"' => b"&quot;",
                b'<' => b"&lt;",
                b'>' => b"&gt;",
                _ => continue,
            };
            if i > last {
                self.buf.extend_from_slice(&bytes[last..i]);
            }
            self.buf.extend_from_slice(esc);
            last = i + 1;
        }
        if last < bytes.len() {
            self.buf.extend_from_slice(&bytes[last..]);
        }
    }

    /// Writes a `u32` directly as ASCII decimal bytes without `core::fmt` overhead.
    pub fn write_u32(&mut self, mut n: u32) {
        if n == 0 {
            self.buf.push(b'0');
            return;
        }
        let mut tmp = [0u8; 10];
        let mut i = 10usize;
        while n > 0 {
            i -= 1;
            tmp[i] = b'0' + (n % 10) as u8;
            n /= 10;
        }
        self.buf.extend_from_slice(&tmp[i..]);
    }

    /// Writes an `i32` directly as ASCII decimal bytes without `core::fmt` overhead.
    pub fn write_i32(&mut self, n: i32) {
        if n < 0 {
            self.buf.push(b'-');
            self.write_u32(n.unsigned_abs());
        } else {
            self.write_u32(n as u32);
        }
    }

    /// Emits Nifra's `keepAlive` double-slot wrapper opening tags (`display: contents`).
    #[inline]
    pub fn write_keep_alive_open(&mut self) {
        self.write_raw("<slot data-nifra-entry><slot data-nifra-page>");
    }

    /// Emits Nifra's `keepAlive` double-slot wrapper closing tags.
    #[inline]
    pub fn write_keep_alive_close(&mut self) {
        self.write_raw("</slot></slot>");
    }

    /// Emits a `data-hk` hydration attribute with optional PPR `idPrefix` namespacing.
    pub fn write_hydration_attr(&mut self, id_prefix: Option<&str>, key: u32) {
        self.write_raw(" data-hk=\"");
        if let Some(prefix) = id_prefix {
            self.write_attr_value(prefix);
            self.buf.push(b'-');
        }
        self.write_u32(key);
        self.buf.push(b'"');
    }

    /// Emits an inline `<script>` carrying `nonce="..."` when a CSP nonce is active.
    pub fn write_nonce_script(&mut self, nonce: Option<&str>, js_body: &str) {
        self.write_raw("<script");
        if let Some(n) = nonce {
            if !n.is_empty() {
                self.write_raw(" nonce=\"");
                self.write_attr_value(n);
                self.buf.push(b'"');
            }
        }
        self.buf.push(b'>');
        self.write_raw(js_body);
        self.write_raw("</script>");
    }
}
