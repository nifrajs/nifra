//! Native HTTP response compression (`zstd`, `br`, `gzip`, `deflate`) with Accept-Encoding negotiation
//! and compressible media-type filtering.

use std::io::Write;

use flate2::write::{GzEncoder, ZlibEncoder};
use flate2::Compression;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompressionEncoding {
    Zstd,
    Brotli,
    Gzip,
    Deflate,
}

impl CompressionEncoding {
    #[inline]
    pub const fn header_value(self) -> &'static str {
        match self {
            Self::Zstd => "zstd",
            Self::Brotli => "br",
            Self::Gzip => "gzip",
            Self::Deflate => "deflate",
        }
    }
}

/// Select the best supported encoding from an `Accept-Encoding` header value (`zstd`/`br` > `gzip` > `deflate`).
pub fn negotiate_encoding(
    accept_encoding: Option<&str>,
    allow_br: bool,
    allow_gzip: bool,
    allow_deflate: bool,
    allow_zstd: bool,
) -> Option<CompressionEncoding> {
    negotiate_representation(
        accept_encoding,
        allow_br,
        allow_gzip,
        allow_deflate,
        allow_zstd,
    )
    .0
}

/// Whether `head` may give a coding a zero weight, without which no client refuses identity. A cheap
/// screen for `negotiate_representation`: it may answer yes where that finds no refusal.
///
/// Each value is read only up to the next `=`, so every byte is visited once: the head is the
/// client's, and reading past it would let one header cost its length squared.
pub fn may_weigh_zero(head: &[u8]) -> bool {
    memchr::memchr_iter(b'=', head).any(|at| {
        head[..at]
            .trim_ascii_end()
            .last()
            .is_some_and(|byte| byte.eq_ignore_ascii_case(&b'q'))
            && !head[at + 1..]
                .iter()
                .take_while(|&&byte| !matches!(byte, b',' | b';' | b'\r' | b'='))
                .any(|byte| matches!(byte, b'1'..=b'9'))
    })
}

/// The preferred compression and whether the client will also accept an identity response.
pub fn negotiate_representation(
    accept_encoding: Option<&str>,
    allow_br: bool,
    allow_gzip: bool,
    allow_deflate: bool,
    allow_zstd: bool,
) -> (Option<CompressionEncoding>, bool) {
    negotiate_representation_iter(
        accept_encoding,
        allow_br,
        allow_gzip,
        allow_deflate,
        allow_zstd,
    )
}

/// Like [`negotiate_representation`], streaming multiple `Accept-Encoding` header values directly
/// without joining them into an intermediate `String`.
pub fn negotiate_representation_iter<'a, I>(
    accept_encodings: I,
    allow_br: bool,
    allow_gzip: bool,
    allow_deflate: bool,
    allow_zstd: bool,
) -> (Option<CompressionEncoding>, bool)
where
    I: IntoIterator<Item = &'a str>,
{
    let mut saw_any = false;
    let mut q_zstd = -1.0f32;
    let mut q_br = -1.0f32;
    let mut q_gzip = -1.0f32;
    let mut q_deflate = -1.0f32;
    let mut q_star = -1.0f32;
    let mut q_identity = -1.0f32;

    for raw in accept_encodings {
        saw_any = true;
        for (token, q) in encoding_offers(raw) {
            if token.eq_ignore_ascii_case("zstd") {
                q_zstd = q_zstd.max(q);
            } else if token.eq_ignore_ascii_case("br") {
                q_br = q_br.max(q);
            } else if token.eq_ignore_ascii_case("gzip") || token.eq_ignore_ascii_case("x-gzip") {
                q_gzip = q_gzip.max(q);
            } else if token.eq_ignore_ascii_case("deflate") {
                q_deflate = q_deflate.max(q);
            } else if token.eq_ignore_ascii_case("identity") {
                q_identity = q_identity.max(q);
            } else if token == "*" {
                q_star = q_star.max(q);
            }
        }
    }
    if !saw_any {
        return (None, true);
    }

    let eff = |specific: f32, allowed: bool| -> f32 {
        if !allowed {
            return 0.0;
        }
        if specific >= 0.0 {
            specific
        } else if q_star >= 0.0 {
            q_star
        } else {
            0.0
        }
    };

    let candidates = [
        (CompressionEncoding::Brotli, eff(q_br, allow_br)),
        (CompressionEncoding::Zstd, eff(q_zstd, allow_zstd)),
        (CompressionEncoding::Gzip, eff(q_gzip, allow_gzip)),
        (CompressionEncoding::Deflate, eff(q_deflate, allow_deflate)),
    ];

    let mut best: Option<(CompressionEncoding, f32)> = None;
    for (enc, q) in candidates {
        if q <= 0.0 {
            continue;
        }
        if best.is_none_or(|(_, best_q)| q > best_q) {
            best = Some((enc, q));
        }
    }
    // A specific identity value wins over a wildcard. If neither was given, identity is allowed.
    let identity_allowed = if q_identity >= 0.0 {
        q_identity != 0.0
    } else {
        q_star != 0.0
    };
    (best.map(|(enc, _)| enc), identity_allowed)
}

fn encoding_offers(raw: &str) -> impl Iterator<Item = (&str, f32)> {
    raw.split(',').filter_map(|item| {
        let mut fields = item.split(';').map(str::trim);
        let name = fields.next().filter(|name| !name.is_empty())?;
        let mut q = 1.0;
        for field in fields {
            if let Some((key, value)) = field.split_once('=') {
                if key.trim().eq_ignore_ascii_case("q") {
                    q = value.trim().parse().ok()?;
                    if !(0.0..=1.0).contains(&q) {
                        return None;
                    }
                }
            }
        }
        Some((name, q))
    })
}

/// Whether `content_type` represents payload data worth compressing (skips pre-compressed media).
pub fn is_compressible_content_type(content_type: Option<&str>) -> bool {
    let Some(raw) = content_type else {
        return true;
    };
    let essence = raw
        .split_once(';')
        .map_or(raw, |(left, _)| left)
        .trim()
        .to_ascii_lowercase();
    if essence.is_empty() {
        return true;
    }
    if essence.starts_with("text/") {
        return true;
    }
    if essence.ends_with("+json") || essence.ends_with("+xml") {
        return true;
    }
    matches!(
        essence.as_str(),
        "application/json"
            | "application/javascript"
            | "application/ecmascript"
            | "application/xml"
            | "application/xhtml+xml"
            | "application/wasm"
            | "application/x-www-form-urlencoded"
            | "image/svg+xml"
    )
}

/// Compress `input` with `enc` and return the compressed buffer only when strictly smaller than `input`.
pub fn compress_bytes(enc: CompressionEncoding, input: &[u8]) -> Option<Vec<u8>> {
    encode_bytes(enc, input).filter(|out| out.len() < input.len())
}

/// The body to send as `enc`. A client that refuses identity gets it even when it grew.
pub fn compress_for(
    enc: CompressionEncoding,
    identity_allowed: bool,
    input: &[u8],
) -> Option<Vec<u8>> {
    if identity_allowed {
        compress_bytes(enc, input)
    } else {
        encode_bytes(enc, input)
    }
}

/// `input` as `enc`, whatever size that comes to.
fn encode_bytes(enc: CompressionEncoding, input: &[u8]) -> Option<Vec<u8>> {
    if input.is_empty() {
        return None;
    }
    let buffer = || Vec::with_capacity(input.len() / 2 + 32);
    let out = match enc {
        CompressionEncoding::Zstd => zstd::bulk::compress(input, 3).ok()?,
        CompressionEncoding::Brotli => {
            let mut out = buffer();
            let mut writer = brotli::CompressorWriter::new(&mut out, 4096, 4, 22);
            writer.write_all(input).ok()?;
            // Dropping finishes the stream. An intermediate flush is only useful on a streaming sink.
            drop(writer);
            out
        }
        CompressionEncoding::Gzip => {
            let mut encoder = GzEncoder::new(buffer(), Compression::fast());
            encoder.write_all(input).ok()?;
            encoder.finish().ok()?
        }
        CompressionEncoding::Deflate => {
            let mut encoder = ZlibEncoder::new(buffer(), Compression::fast());
            encoder.write_all(input).ok()?;
            encoder.finish().ok()?
        }
    };
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_that_grew_is_kept_only_when_identity_is_refused() {
        let gzip = CompressionEncoding::Gzip;
        assert_eq!(compress_for(gzip, true, b"a"), None);
        assert!(compress_for(gzip, false, b"a").is_some_and(|out| out.len() > 1));
    }

    #[test]
    fn explicit_identity_refusal_is_preserved_for_overload_fallback() {
        let negotiate = |value| negotiate_representation(value, true, true, true, true);
        assert_eq!(negotiate(None), (None, true));
        assert_eq!(
            negotiate(Some("gzip, identity;q=0")),
            (Some(CompressionEncoding::Gzip), false)
        );
        assert_eq!(
            negotiate(Some("gzip, *;q=0")),
            (Some(CompressionEncoding::Gzip), false)
        );
        assert_eq!(
            negotiate(Some("gzip, *;q=0, identity;q=0.5")),
            (Some(CompressionEncoding::Gzip), true)
        );
    }

    #[test]
    fn negotiates_quality_and_priority() {
        assert_eq!(
            negotiate_encoding(Some("gzip, deflate, br"), true, true, true, true),
            Some(CompressionEncoding::Brotli)
        );
        assert_eq!(
            negotiate_encoding(Some("zstd;q=1.0, br;q=0.8"), true, true, true, true),
            Some(CompressionEncoding::Zstd)
        );
        assert_eq!(
            negotiate_encoding(Some("gzip;q=1.0, br;q=0.5"), true, true, true, true),
            Some(CompressionEncoding::Gzip)
        );
        assert_eq!(
            negotiate_encoding(Some("br;q=0, gzip;q=0.8"), true, true, true, true),
            Some(CompressionEncoding::Gzip)
        );
        assert_eq!(
            negotiate_encoding(Some("identity"), true, true, true, true),
            None
        );
    }

    #[test]
    fn skips_incompressible_types_and_incompressible_data() {
        assert!(is_compressible_content_type(Some(
            "application/json; charset=utf-8"
        )));
        assert!(is_compressible_content_type(Some("image/svg+xml")));
        assert!(!is_compressible_content_type(Some("image/png")));
        assert!(!is_compressible_content_type(Some("video/mp4")));

        let repetitive = b"hello world ".repeat(128);
        let brotli = compress_bytes(CompressionEncoding::Brotli, &repetitive).unwrap();
        let mut br_out = Vec::new();
        std::io::copy(
            &mut brotli::Decompressor::new(brotli.as_slice(), 4096),
            &mut br_out,
        )
        .unwrap();
        assert_eq!(br_out, repetitive);

        let gzip = compress_bytes(CompressionEncoding::Gzip, &repetitive).unwrap();
        let mut gz_out = Vec::new();
        std::io::Read::read_to_end(
            &mut flate2::read::GzDecoder::new(gzip.as_slice()),
            &mut gz_out,
        )
        .unwrap();
        assert_eq!(gz_out, repetitive);

        let deflate = compress_bytes(CompressionEncoding::Deflate, &repetitive).unwrap();
        let mut df_out = Vec::new();
        std::io::Read::read_to_end(
            &mut flate2::read::ZlibDecoder::new(deflate.as_slice()),
            &mut df_out,
        )
        .unwrap();
        assert_eq!(df_out, repetitive);

        let zstd_bytes = compress_bytes(CompressionEncoding::Zstd, &repetitive).unwrap();
        let zstd_out = zstd::bulk::decompress(&zstd_bytes, repetitive.len() * 2).unwrap();
        assert_eq!(zstd_out, repetitive);

        assert!(compress_bytes(CompressionEncoding::Brotli, b"hi").is_none());
    }

    #[test]
    fn a_zero_weight_is_never_screened_out() {
        for refusal in [
            "identity;q=0",
            "gzip, IDENTITY; Q = 0.000",
            "*;q=0\r\nAccept: a;q=0.5",
            "br, identity;q=.0",
        ] {
            let head = format!("Accept-Encoding: {refusal}\r\n");
            assert!(may_weigh_zero(head.as_bytes()), "{refusal}");
        }
        // A digit past the next `=` belongs to that one, which keeps the scan linear.
        assert!(may_weigh_zero(b"X: q=q=1"));
        assert!(!may_weigh_zero(
            b"Accept: */*;q=0.8\r\nAccept-Encoding: gzip, br\r\nAccept-Language: en;q=0.9\r\n"
        ));
    }
}
