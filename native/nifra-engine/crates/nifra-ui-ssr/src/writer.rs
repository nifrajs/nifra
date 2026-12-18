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

    #[inline(always)]
    fn write_escaped<const ESCAPE_QUOTE: bool>(&mut self, input: &str) {
        #[inline(always)]
        fn has_byte(word: u64, byte: u8) -> bool {
            let x = word ^ u64::from_ne_bytes([byte; 8]);
            (x.wrapping_sub(0x0101_0101_0101_0101) & !x & 0x8080_8080_8080_8080) != 0
        }

        let bytes = input.as_bytes();
        let len = bytes.len();
        let mut last = 0usize;
        let mut i = 0usize;

        while i < len {
            // Skip clean 8-byte spans without per-byte branching.
            while i + 8 <= len {
                let word = u64::from_ne_bytes([
                    bytes[i],
                    bytes[i + 1],
                    bytes[i + 2],
                    bytes[i + 3],
                    bytes[i + 4],
                    bytes[i + 5],
                    bytes[i + 6],
                    bytes[i + 7],
                ]);
                if has_byte(word, b'&')
                    || has_byte(word, b'<')
                    || has_byte(word, b'>')
                    || (ESCAPE_QUOTE && has_byte(word, b'"'))
                {
                    break;
                }
                i += 8;
            }
            if i >= len {
                break;
            }
            let esc: &[u8] = match bytes[i] {
                b'&' => b"&amp;",
                b'"' if ESCAPE_QUOTE => b"&quot;",
                b'<' => b"&lt;",
                b'>' => b"&gt;",
                _ => {
                    i += 1;
                    continue;
                }
            };
            if i > last {
                self.buf.extend_from_slice(&bytes[last..i]);
            }
            self.buf.extend_from_slice(esc);
            i += 1;
            last = i;
        }
        if last < len {
            self.buf.extend_from_slice(&bytes[last..]);
        }
    }

    /// Appends HTML-escaped text content (`&`, `<`, `>`), copying clean spans in bulk.
    #[inline]
    pub fn write_text(&mut self, text: &str) {
        self.write_escaped::<false>(text);
    }

    /// Appends an HTML-escaped attribute value (`&`, `"`, `<`, `>`), copying clean spans in bulk.
    #[inline]
    pub fn write_attr_value(&mut self, val: &str) {
        self.write_escaped::<true>(val);
    }

    /// Writes a `u32` directly as ASCII decimal bytes without `core::fmt` overhead.
    pub fn write_u32(&mut self, mut n: u32) {
        const DEC_DIGITS_LUT: &[u8; 200] = b"\
            0001020304050607080910111213141516171819\
            2021222324252627282930313233343536373839\
            4041424344454647484950515253545556575859\
            6061626364656667686970717273747576777879\
            8081828384858687888990919293949596979899";

        if n < 10 {
            self.buf.push(b'0' + n as u8);
            return;
        }
        let mut tmp = [0u8; 10];
        let mut i = 10usize;
        while n >= 100 {
            let rem = ((n % 100) * 2) as usize;
            n /= 100;
            i -= 2;
            tmp[i] = DEC_DIGITS_LUT[rem];
            tmp[i + 1] = DEC_DIGITS_LUT[rem + 1];
        }
        if n >= 10 {
            let rem = (n * 2) as usize;
            i -= 2;
            tmp[i] = DEC_DIGITS_LUT[rem];
            tmp[i + 1] = DEC_DIGITS_LUT[rem + 1];
        } else {
            i -= 1;
            tmp[i] = b'0' + n as u8;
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
