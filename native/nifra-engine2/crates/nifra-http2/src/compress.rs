//! HTTP response compression negotiation (`Accept-Encoding`) and encoding (`br`, `zstd`, `gzip`, `deflate`).

use std::io::Write;

use flate2::write::{GzEncoder, ZlibEncoder};
use flate2::Compression;

use crate::h1::trim_ows;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContentEncoding {
    Identity,
    Brotli,
    Zstd,
    Gzip,
    Deflate,
}

impl ContentEncoding {
    #[inline]
    pub const fn header_value(self) -> Option<&'static str> {
        match self {
            Self::Identity => None,
            Self::Brotli => Some("br"),
            Self::Zstd => Some("zstd"),
            Self::Gzip => Some("gzip"),
            Self::Deflate => Some("deflate"),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct CompressionConfig {
    pub enabled: bool,
    pub brotli: bool,
    pub zstd: bool,
    pub gzip: bool,
    pub deflate: bool,
    pub min_bytes: usize,
}

impl Default for CompressionConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            brotli: true,
            zstd: true,
            gzip: true,
            deflate: true,
            min_bytes: 1024,
        }
    }
}

#[derive(Default)]
struct AcceptQ {
    br: Option<u16>,
    zstd: Option<u16>,
    gzip: Option<u16>,
    deflate: Option<u16>,
    wild: Option<u16>,
    identity: Option<u16>,
}

fn parse_accept_encoding(accept_encoding: &[u8]) -> AcceptQ {
    let mut out = AcceptQ::default();
    for part in accept_encoding.split(|&b| b == b',') {
        let mut iter = part.split(|&b| b == b';');
        let Some(raw_token) = iter.next() else {
            continue;
        };
        let token = trim_ows(raw_token);
        if token.is_empty() {
            continue;
        }
        let mut q: u16 = 1000;
        for param in iter {
            let p = trim_ows(param);
            if let Some(rest) = p.strip_prefix(b"q=").or_else(|| p.strip_prefix(b"Q=")) {
                q = parse_qvalue(trim_ows(rest)).unwrap_or(0);
            }
        }
        if token.eq_ignore_ascii_case(b"br") {
            out.br = Some(q);
        } else if token.eq_ignore_ascii_case(b"zstd") {
            out.zstd = Some(q);
        } else if token.eq_ignore_ascii_case(b"gzip") || token.eq_ignore_ascii_case(b"x-gzip") {
            out.gzip = Some(q);
        } else if token.eq_ignore_ascii_case(b"deflate") {
            out.deflate = Some(q);
        } else if token.eq_ignore_ascii_case(b"identity") {
            out.identity = Some(q);
        } else if token == b"*" {
            out.wild = Some(q);
        }
    }
    out
}

/// `true` when the client rules out the uncompressed representation (`identity;q=0`, or `*;q=0`
/// with no explicit `identity`), so a coded response must be sent even if it is not smaller.
pub fn identity_refused(accept_encoding: &[u8]) -> bool {
    let q = parse_accept_encoding(accept_encoding);
    q.identity == Some(0) || (q.identity.is_none() && q.wild == Some(0))
}

/// Negotiate the best enabled content-encoding from an `Accept-Encoding` header value.
pub fn negotiate_encoding(accept_encoding: &[u8], cfg: &CompressionConfig) -> ContentEncoding {
    if !cfg.enabled || accept_encoding.is_empty() {
        return ContentEncoding::Identity;
    }
    let AcceptQ {
        br: br_q,
        zstd: zstd_q,
        gzip: gzip_q,
        deflate: deflate_q,
        wild: wild_q,
        identity: identity_q,
    } = parse_accept_encoding(accept_encoding);

    let candidates = [
        (
            cfg.brotli,
            ContentEncoding::Brotli,
            br_q.or(wild_q).unwrap_or(0),
            4u8,
        ),
        (
            cfg.zstd,
            ContentEncoding::Zstd,
            zstd_q.or(wild_q).unwrap_or(0),
            3u8,
        ),
        (
            cfg.gzip,
            ContentEncoding::Gzip,
            gzip_q.or(wild_q).unwrap_or(0),
            2u8,
        ),
        (
            cfg.deflate,
            ContentEncoding::Deflate,
            deflate_q.or(wild_q).unwrap_or(0),
            1u8,
        ),
    ];

    let mut best = ContentEncoding::Identity;
    let mut best_q: u16 = identity_q.unwrap_or(0);
    let mut best_rank: u8 = 0;
    for (enabled, enc, q, rank) in candidates {
        if enabled
            && q > 0
            && (q > best_q
                || (q == best_q && rank > best_rank && best != ContentEncoding::Identity))
        {
            best = enc;
            best_q = q;
            best_rank = rank;
        }
    }
    best
}

fn parse_qvalue(bytes: &[u8]) -> Option<u16> {
    if bytes.is_empty() || bytes.len() > 5 {
        return None;
    }
    if bytes == b"1" || bytes == b"1." || bytes == b"1.0" || bytes == b"1.00" || bytes == b"1.000" {
        return Some(1000);
    }
    if bytes == b"0" || bytes == b"0." {
        return Some(0);
    }
    let rest = bytes.strip_prefix(b"0.")?;
    if rest.is_empty() || rest.len() > 3 || !rest.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let mut val: u16 = 0;
    let mut mult: u16 = 100;
    for &b in rest {
        val += u16::from(b - b'0') * mult;
        mult /= 10;
    }
    Some(val)
}

/// Compress `input` using `encoding`. Returns `None` if compression fails or does not shrink `input`.
pub fn compress_bytes(encoding: ContentEncoding, input: &[u8]) -> Option<Vec<u8>> {
    compress_bytes_with(encoding, input, false)
}

/// Like [`compress_bytes`], but `keep_larger` keeps output that is not smaller than `input`, for a
/// client that refuses the identity representation.
pub fn compress_bytes_with(
    encoding: ContentEncoding,
    input: &[u8],
    keep_larger: bool,
) -> Option<Vec<u8>> {
    let out = match encoding {
        ContentEncoding::Identity => return None,
        ContentEncoding::Zstd => zstd::bulk::compress(input, 3).ok()?,
        ContentEncoding::Gzip => {
            let mut out = Vec::with_capacity(input.len() / 2);
            let mut enc = GzEncoder::new(&mut out, Compression::fast());
            enc.write_all(input).ok()?;
            enc.finish().ok()?;
            out
        }
        ContentEncoding::Deflate => {
            let mut out = Vec::with_capacity(input.len() / 2);
            let mut enc = ZlibEncoder::new(&mut out, Compression::fast());
            enc.write_all(input).ok()?;
            enc.finish().ok()?;
            out
        }
        ContentEncoding::Brotli => {
            let mut out = Vec::with_capacity(input.len() / 2);
            let mut enc = brotli::CompressorWriter::new(&mut out, 4096, 4, 22);
            enc.write_all(input).ok()?;
            drop(enc);
            out
        }
    };
    if keep_larger || out.len() < input.len() {
        Some(out)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::GzDecoder;
    use std::io::Read;

    #[test]
    fn negotiates_quality_and_preference_order() {
        let cfg = CompressionConfig {
            enabled: true,
            ..Default::default()
        };
        assert_eq!(
            negotiate_encoding(b"gzip, deflate, br", &cfg),
            ContentEncoding::Brotli
        );
        assert_eq!(
            negotiate_encoding(b"zstd;q=1.0, br;q=0.8", &cfg),
            ContentEncoding::Zstd
        );
        assert_eq!(
            negotiate_encoding(b"zstd, gzip, deflate", &cfg),
            ContentEncoding::Zstd
        );
        assert_eq!(
            negotiate_encoding(b"br;q=0, gzip;q=0.8, deflate;q=0.5", &cfg),
            ContentEncoding::Gzip
        );
        assert_eq!(
            negotiate_encoding(b"gzip;q=0, br;q=0, deflate;q=0", &cfg),
            ContentEncoding::Identity
        );
        assert_eq!(
            negotiate_encoding(b"gzip", &CompressionConfig::default()),
            ContentEncoding::Identity
        );
    }

    #[test]
    fn compresses_gzip_deflate_brotli_and_zstd_losslessly() {
        let payload = b"hello nifra engine v2 compression test! ".repeat(64);
        let gz = compress_bytes(ContentEncoding::Gzip, &payload).expect("gzip shrinks");
        assert!(gz.len() < payload.len());
        let mut decoded = Vec::new();
        GzDecoder::new(&gz[..]).read_to_end(&mut decoded).unwrap();
        assert_eq!(decoded, payload);

        let br = compress_bytes(ContentEncoding::Brotli, &payload).expect("br shrinks");
        assert!(br.len() < payload.len());

        let df = compress_bytes(ContentEncoding::Deflate, &payload).expect("deflate shrinks");
        assert!(df.len() < payload.len());

        let zs = compress_bytes(ContentEncoding::Zstd, &payload).expect("zstd shrinks");
        assert!(zs.len() < payload.len());
        let zs_decoded = zstd::bulk::decompress(&zs, payload.len() * 2).unwrap();
        assert_eq!(zs_decoded, payload);
    }

    #[test]
    fn identity_refusal_is_read_from_the_header() {
        assert!(identity_refused(b"gzip, identity;q=0"));
        assert!(identity_refused(b"gzip, *;q=0"));
        assert!(!identity_refused(b"gzip, *;q=0, identity;q=0.5"));
        assert!(!identity_refused(b"gzip"));
        assert!(!identity_refused(b"gzip;q=0"));
    }

    #[test]
    fn a_client_that_refuses_identity_keeps_output_that_did_not_shrink() {
        let incompressible: Vec<u8> = (0..64u8)
            .map(|i| i.wrapping_mul(97).wrapping_add(13))
            .collect();
        assert!(compress_bytes(ContentEncoding::Gzip, &incompressible).is_none());
        let kept = compress_bytes_with(ContentEncoding::Gzip, &incompressible, true)
            .expect("kept for a client without identity");
        let mut decoded = Vec::new();
        GzDecoder::new(&kept[..]).read_to_end(&mut decoded).unwrap();
        assert_eq!(decoded, incompressible);
    }
}
