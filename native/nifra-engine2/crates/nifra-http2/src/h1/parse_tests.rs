//! Unit tests for HTTP/1.1 request parser.

use super::*;

#[test]
fn parses_get_and_rejects_smuggling_cases() {
    let mut r = ChunkResume::default();
    let req = b"GET /users/7?q=1 HTTP/1.1\r\nHost: localhost\r\n\r\n";
    match parse_http1_resume(req, ParseLimits::default(), &mut r).unwrap() {
        ParseStatus::Complete(p) => {
            assert_eq!(p.method_idx, 0);
            assert_eq!(p.path, "/users/7");
            assert_eq!(p.query, "q=1");
            assert_eq!(p.host, Some("localhost"));
            assert!(p.host_valid);
            assert!(p.keep_alive);
        }
        ParseStatus::Incomplete | ParseStatus::ExpectContinue | ParseStatus::HeadStream { .. } => {
            panic!("expected complete")
        }
    }

    assert_eq!(
        parse_http1_resume(
            b"GET / HTTP/1.1\nHost: localhost\r\n\r\n",
            ParseLimits::default(),
            &mut ChunkResume::default()
        )
        .err(),
        Some(ParseError::Malformed)
    );
    assert_eq!(
        parse_http1_resume(
            b"GET / HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n",
            ParseLimits::default(),
            &mut ChunkResume::default()
        )
        .err(),
        Some(ParseError::DuplicateHost)
    );
    assert_eq!(
        parse_http1_resume(
            b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n",
            ParseLimits::default(),
            &mut ChunkResume::default()
        )
        .err(),
        Some(ParseError::Http2Preface)
    );
}

fn chunked_request(chunk_size: usize, chunks: usize) -> Vec<u8> {
    let mut wire = b"POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
    for _ in 0..chunks {
        wire.extend_from_slice(format!("{chunk_size:x}\r\n").as_bytes());
        wire.extend(std::iter::repeat_n(b'a', chunk_size));
        wire.extend_from_slice(b"\r\n");
    }
    wire.extend_from_slice(b"0\r\n\r\n");
    wire
}

/// Feeds `wire` in `step`-byte growing prefixes the way successive socket reads would.
fn feed_incrementally(wire: &[u8], step: usize) -> Result<Option<usize>, ParseError> {
    let limits = ParseLimits::default();
    let mut resume = ChunkResume::default();
    let mut end = step.min(wire.len());
    loop {
        match parse_http1_resume(&wire[..end], limits, &mut resume)? {
            ParseStatus::Complete(p) => {
                assert!(!p.over_max_body);
                return Ok(Some(p.body.len()));
            }
            ParseStatus::Incomplete | ParseStatus::ExpectContinue if end == wire.len() => {
                return Ok(None);
            }
            ParseStatus::Incomplete | ParseStatus::ExpectContinue => {
                end = (end + step).min(wire.len());
            }
            ParseStatus::HeadStream { .. } => return Err(ParseError::Malformed),
        }
    }
}

#[test]
fn chunked_bodies_below_the_body_limit_decode_for_every_split() {
    // Generated across chunk size x chunk count x read size; no hand-picked scenario.
    for (chunk_size, chunks) in [(1, 1), (1000, 1), (100_000, 1), (500_000, 1), (900_000, 1)]
        .into_iter()
        .chain([(10_000, 50), (4096, 200), (1, 2000), (65_536, 14)])
    {
        let wire = chunked_request(chunk_size, chunks);
        for step in [7, 1500, 16 * 1024, 64 * 1024] {
            assert_eq!(
                feed_incrementally(&wire, step),
                Ok(Some(chunk_size * chunks)),
                "chunk_size={chunk_size} chunks={chunks} step={step}"
            );
        }
    }
}

#[test]
fn oversized_chunked_bodies_end_instead_of_buffering_forever() {
    let wire = chunked_request(100_000, 40);
    let limits = ParseLimits::default();
    match parse_http1_resume(&wire, limits, &mut ChunkResume::default()) {
        Ok(ParseStatus::Complete(p)) => assert!(p.over_max_body),
        Err(ParseError::Malformed) => {}
        _ => panic!("an oversized chunked body must be flagged or refused"),
    }
}

#[test]
fn expect_100_continue_fires_once_before_body() {
    let mut r = ChunkResume::default();
    let head =
        b"POST /upload HTTP/1.1\r\nHost: x\r\nExpect: 100-continue\r\nContent-Length: 5\r\n\r\n";
    assert!(matches!(
        parse_http1_resume(head, ParseLimits::default(), &mut r),
        Ok(ParseStatus::ExpectContinue)
    ));
    // Calling again before body arrives must return Incomplete (not a duplicate 100 Continue).
    assert!(matches!(
        parse_http1_resume(head, ParseLimits::default(), &mut r),
        Ok(ParseStatus::Incomplete)
    ));
    let mut full = head.to_vec();
    full.extend_from_slice(b"hello");
    match parse_http1_resume(&full, ParseLimits::default(), &mut r) {
        Ok(ParseStatus::Complete(p)) => assert_eq!(p.body.as_ref(), b"hello"),
        _ => panic!("expected complete request after body"),
    }
}

#[test]
fn expect_100_continue_resets_after_fixed_length_request() {
    let mut r = ChunkResume::default();
    let head =
        b"POST /upload HTTP/1.1\r\nHost: x\r\nExpect: 100-continue\r\nContent-Length: 3\r\n\r\n";
    assert!(matches!(
        parse_http1_resume(head, ParseLimits::default(), &mut r),
        Ok(ParseStatus::ExpectContinue)
    ));
    let mut full = head.to_vec();
    full.extend_from_slice(b"abc");
    assert!(matches!(
        parse_http1_resume(&full, ParseLimits::default(), &mut r),
        Ok(ParseStatus::Complete(_))
    ));
    assert!(matches!(
        parse_http1_resume(head, ParseLimits::default(), &mut r),
        Ok(ParseStatus::ExpectContinue)
    ));
}

#[test]
fn browser_origin_is_flagged_from_either_header_in_any_case() {
    let head = |h: &str| format!("POST /u HTTP/1.1\r\nHost: a\r\n{h}Content-Length: 0\r\n\r\n");
    assert!(!has_browser_origin(head("").as_bytes()));
    assert!(!has_browser_origin(head("X-Origin: a\r\n").as_bytes()));
    assert!(has_browser_origin(head("ORIGIN: https://x\r\n").as_bytes()));
    assert!(has_browser_origin(
        head("Sec-Fetch-Site: cross-site\r\n").as_bytes()
    ));
    assert!(has_browser_origin(
        head("a: b\r\nsec-FETCH-site: none\r\n").as_bytes()
    ));
}

#[test]
fn absolute_form_targets_reduce_to_their_path_and_query() {
    for (wire, path, query) in [
        (
            &b"GET http://a/x?y=1 HTTP/1.1\r\nHost: a\r\n\r\n"[..],
            "/x",
            "y=1",
        ),
        (
            b"GET HTTPS://a:8443/p HTTP/1.1\r\nHost: a\r\n\r\n",
            "/p",
            "",
        ),
    ] {
        let mut r = ChunkResume::default();
        let Ok(ParseStatus::Complete(req)) =
            parse_http1_resume(wire, ParseLimits::default(), &mut r)
        else {
            panic!("{wire:?} must parse");
        };
        assert_eq!((req.path, req.query), (path, query));
    }
    // RFC 9112 §3.2.2: absolute-form authority takes precedence over the Host header.
    let mut r = ChunkResume::default();
    let Ok(ParseStatus::Complete(req)) = parse_http1_resume(
        b"GET http://target.example:8080/p HTTP/1.1\r\nHost: ignored.example\r\n\r\n",
        ParseLimits::default(),
        &mut r,
    ) else {
        panic!("absolute-form with differing Host must parse");
    };
    assert_eq!(req.path, "/p");
    assert_eq!(req.host, Some("target.example:8080"));
    assert!(req.host_valid);

    for wire in [
        &b"GET http://u@a/x HTTP/1.1\r\nHost: a\r\n\r\n"[..],
        b"GET http:///x HTTP/1.1\r\nHost: a\r\n\r\n",
        b"GET ftp://a/x HTTP/1.1\r\nHost: a\r\n\r\n",
        b"GET http://a HTTP/1.1\r\nHost: a\r\n\r\n",
    ] {
        let mut r = ChunkResume::default();
        assert!(
            matches!(
                parse_http1_resume(wire, ParseLimits::default(), &mut r),
                Err(ParseError::Malformed)
            ),
            "{wire:?}"
        );
    }
}

#[test]
fn a_complete_preface_followed_by_frame_bytes_is_recognised() {
    let mut buf = H2_PREFACE.to_vec();
    buf.extend_from_slice(&[0, 0, 0, 4, 0, 0, 0, 0, 0]);
    assert!(is_h2_preface_prefix(&buf));
    assert!(is_h2_preface_prefix(&H2_PREFACE[..5]));
    assert!(!is_h2_preface_prefix(b""));
    assert!(!is_h2_preface_prefix(b"GET / HTTP/1.1\r\n"));
}
