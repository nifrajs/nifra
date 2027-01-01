use super::*;

#[test]
fn browser_origin_is_flagged_from_either_header_in_any_case() {
    let parse = |head: &str| match parse_http1(head.as_bytes(), ParseLimits::default()) {
        Ok(ParseStatus::Complete(req)) => req.browser_origin,
        other => panic!("expected a complete request, got {other:?}"),
    };
    assert!(!parse(
        "POST /u HTTP/1.1\r\nHost: a\r\nContent-Length: 0\r\n\r\n"
    ));
    assert!(parse(
        "POST /u HTTP/1.1\r\nHost: a\r\nORIGIN: https://x\r\nContent-Length: 0\r\n\r\n"
    ));
    assert!(parse(
        "POST /u HTTP/1.1\r\nHost: a\r\nSec-Fetch-Site: same-origin\r\nContent-Length: 0\r\n\r\n"
    ));
    assert!(!parse(
        "POST /u HTTP/1.1\r\nHost: a\r\nX-Origin: 1\r\nContent-Length: 0\r\n\r\n"
    ));
}

/// The position check agrees with a scan of the whole head on everything `httparse` accepts.
#[test]
fn bare_line_feeds_are_found_wherever_httparse_accepts_them() {
    fn agree(buf: &[u8]) -> usize {
        let mut headers = [httparse::EMPTY_HEADER; 8];
        let mut req = httparse::Request::new(&mut headers);
        let Ok(httparse::Status::Complete(n)) = req.parse(buf) else {
            return 0;
        };
        let head = &buf[..n];
        let scanned = memchr::memchr_iter(b'\n', head).all(|at| at > 0 && head[at - 1] == b'\r');
        assert_eq!(
            lines_end_in_crlf(head, req.method.unwrap(), req.headers),
            scanned,
            "{:?}",
            String::from_utf8_lossy(head)
        );
        1
    }

    const ENDS: [&str; 2] = ["\r\n", "\n"];
    let mut fields = Vec::new();
    for value in [" v", "v", "", "   v  ", "\t", " a b"] {
        for end in ENDS {
            fields.push(format!("X:{value}{end}"));
        }
    }
    let mut blocks = vec![String::new()];
    let mut last = blocks.clone();
    for _ in 0..3 {
        last = last
            .iter()
            .flat_map(|block| fields.iter().map(move |field| format!("{block}{field}")))
            .collect();
        blocks.extend_from_slice(&last);
    }
    let leads = ["", "\r\n", "\n", "\r\n\r\n", "\r\n\n", "\n\r\n", "\n\n"];
    let mut accepted = 0;
    for lead in leads {
        for line_end in ENDS {
            for block in &blocks {
                for end in ENDS {
                    let head = format!("{lead}GET / HTTP/1.1{line_end}{block}{end}body\n");
                    accepted += agree(head.as_bytes());
                }
            }
        }
    }
    assert!(accepted > 50_000, "{accepted}");

    // Every one-byte insertion, replacement and removal in well-formed heads.
    let seeds: [&[u8]; 3] = [
        b"GET / HTTP/1.1\r\n\r\n",
        b"\r\nPOST /a HTTP/1.0\r\nHost: h\r\nX:\r\nY: 1\t\r\n\r\n",
        b"GET /q?x=1 HTTP/1.1\r\nHost:h\r\nCookie: a=b; c=d\r\n\r\n",
    ];
    for seed in seeds {
        for at in 0..seed.len() {
            let mut removed = seed.to_vec();
            removed.remove(at);
            agree(&removed);
            for byte in *b"\r\n \t:a\0" {
                let mut inserted = seed.to_vec();
                inserted.insert(at, byte);
                agree(&inserted);
                let mut replaced = seed.to_vec();
                replaced[at] = byte;
                agree(&replaced);
            }
        }
    }
}

#[test]
fn rejects_smuggling_headers() {
    let dup_host = b"GET / HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n";
    assert_eq!(
        parse_http1(dup_host, ParseLimits::default()).unwrap_err(),
        ParseError::DuplicateHost
    );

    let cl_te = b"POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\ntest";
    assert_eq!(
        parse_http1(cl_te, ParseLimits::default()).unwrap_err(),
        ParseError::ContentLengthWithTransferEncoding
    );

    let signed_cl = b"POST / HTTP/1.1\r\nHost: a\r\nContent-Length: +4\r\n\r\ntest";
    assert_eq!(
        parse_http1(signed_cl, ParseLimits::default()).unwrap_err(),
        ParseError::Malformed
    );

    let mut huge_hdr = b"GET / HTTP/1.1\r\nHost: a\r\nX-Pad: ".to_vec();
    huge_hdr.resize(128, b'a');
    let small_hdr = ParseLimits {
        max_header_bytes: 64,
        ..ParseLimits::default()
    };
    assert_eq!(
        parse_http1(&huge_hdr, small_hdr).unwrap_err(),
        ParseError::HeadersTooLarge
    );
}

#[test]
fn framing_values_are_trimmed_of_spaces_and_tabs_only() {
    let parse = |head: &str| {
        let wire = format!("{head}\r\n\r\n0\r\n\r\n");
        match parse_http1(wire.as_bytes(), ParseLimits::default()) {
            Ok(ParseStatus::Complete(req)) => Ok(req.keep_alive),
            Ok(_) => panic!("incomplete"),
            Err(error) => Err(error),
        }
    };
    let chunked = "POST / HTTP/1.1\r\nHost: a\r\nTransfer-Encoding:";
    assert_eq!(parse(&format!("{chunked} \tchunked\t ")), Ok(true));
    for value in ["\u{a0}chunked", "chunked\u{a0}", "\u{85}chunked"] {
        let refused = parse(&format!("{chunked} {value}"));
        assert_eq!(refused, Err(ParseError::Malformed), "{value:?}");
    }
    let close = format!("{chunked} chunked\r\nConnection: \u{a0}close");
    assert_eq!(parse(&close), Ok(true));
    let old = "POST / HTTP/1.0\r\nConnection: keep-alive\r\nTransfer-Encoding: chunked";
    assert_eq!(parse(old), Ok(false));
}

#[test]
fn decodes_chunked_request_and_enforces_cap() {
    let raw = b"POST /upload HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\n\r\n5;ext=1\r\n{\"a\":\r\n2\r\n1}\r\n0\r\nX-Trailer: ok\r\n\r\n";
    let ParseStatus::Complete(parsed) = parse_http1(raw, ParseLimits::default()).unwrap() else {
        panic!("expected complete chunked request");
    };
    assert!(parsed.is_chunked);
    assert!(parsed.is_json_ct);
    assert_eq!(parsed.body.as_ref(), br#"{"a":1}"#);
    assert_eq!(parsed.total_bytes, raw.len());

    let tiny = ParseLimits {
        max_body_size: 4,
        oversize_window: 0,
        max_header_bytes: 64 * 1024,
        ..ParseLimits::default()
    };
    assert_eq!(
        parse_http1(raw, tiny).unwrap_err(),
        ParseError::PayloadTooLarge
    );
}

fn complete(raw: &[u8]) -> Result<bool, ParseError> {
    parse_http1(raw, ParseLimits::default()).map(|s| matches!(s, ParseStatus::Complete(_)))
}

#[test]
fn chunk_sizes_are_strict_hex() {
    let wrap = |size: &str| {
        format!(
            "POST / HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n{size}\r\nhello\r\n0\r\n\r\n"
        )
    };
    for ok in ["5", "05", "5;ext=1", "5 ;ext=1", "5\t;ext"] {
        assert_eq!(complete(wrap(ok).as_bytes()), Ok(true), "{ok:?}");
    }
    for bad in [
        "+5",
        " 5",
        "5 ",
        "0x5",
        "-5",
        "",
        ";ext",
        "5\rX",
        "ffffffffffffffffff",
    ] {
        assert_eq!(
            complete(wrap(bad).as_bytes()),
            Err(ParseError::Malformed),
            "{bad:?}"
        );
    }
}

#[test]
fn chunked_framing_and_lines_are_bounded() {
    let head = b"POST / HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n";
    // A size line that never ends is refused once it passes the line cap, not buffered forever.
    let mut endless = head.to_vec();
    endless.extend_from_slice(b"1;");
    endless.resize(endless.len() + MAX_CHUNK_LINE + 1, b'a');
    assert_eq!(complete(&endless), Err(ParseError::Malformed));
    // So is a trailer section that never ends.
    let mut trailers = head.to_vec();
    trailers.extend_from_slice(b"0\r\n");
    trailers.resize(trailers.len() + MAX_CHUNK_TRAILERS + 1, b'a');
    assert_eq!(complete(&trailers), Err(ParseError::Malformed));
    // Many tiny chunks with fat extensions stay inside the decoded cap but not the framing cap.
    let limits = ParseLimits {
        max_body_size: 1024,
        oversize_window: 1024,
        max_header_bytes: 1024,
        ..ParseLimits::default()
    };
    let mut fat = head.to_vec();
    for _ in 0..200 {
        fat.extend_from_slice(b"1;");
        fat.resize(fat.len() + 100, b'a');
        fat.extend_from_slice(b"\r\nX\r\n");
    }
    assert_eq!(
        parse_http1(&fat, limits).unwrap_err(),
        ParseError::PayloadTooLarge
    );
}

#[test]
fn resumed_chunked_decode_matches_one_shot_and_is_linear() {
    let head = b"POST / HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n";
    let mut wire = head.to_vec();
    let mut expected = Vec::new();
    for i in 0..4000u32 {
        let byte = b'a' + (i % 26) as u8;
        wire.extend_from_slice(b"1\r\n");
        wire.push(byte);
        wire.extend_from_slice(b"\r\n");
        expected.push(byte);
    }
    wire.extend_from_slice(b"0\r\nx-trailer: 1\r\n\r\n");

    let mut resume = ChunkResume::default();
    let mut finished = None;
    for end in 1..=wire.len() {
        match parse_http1_resume(&wire[..end], ParseLimits::default(), &mut resume).unwrap() {
            ParseStatus::Incomplete => {}
            ParseStatus::Complete(req) => {
                finished = Some((req.body.into_owned(), req.total_bytes));
                break;
            }
            ParseStatus::StreamHead(_) => panic!("unexpected StreamHead when disabled"),
        }
    }
    let (body, total) = finished.expect("complete once every byte has arrived");
    assert_eq!(body, expected);
    assert_eq!(total, wire.len());
    // Fed a byte at a time, each byte is looked at a bounded number of times - not once per
    // arrival of every later byte.
    assert!(
        resume.examined() < 16 * wire.len() as u64,
        "examined {} bytes for a {}-byte request",
        resume.examined(),
        wire.len()
    );
    // Control: restarting the decode on every arrival, as `parse_http1` alone would, trips the same
    // gauge - so the bound above is measuring the resume, not a loose threshold.
    let mut restarted = 0u64;
    for end in (1..=wire.len()).step_by(7) {
        let mut fresh = ChunkResume::default();
        let _ = parse_http1_resume(&wire[..end], ParseLimits::default(), &mut fresh);
        restarted += fresh.examined();
    }
    assert!(
        restarted > 16 * wire.len() as u64,
        "control examined only {restarted}"
    );
}

#[test]
fn connection_header_is_a_token_list() {
    let keep_alive = |value: &str| {
        let raw = format!("GET / HTTP/1.1\r\nHost: a\r\nConnection: {value}\r\n\r\n");
        let Ok(ParseStatus::Complete(req)) = parse_http1(raw.as_bytes(), ParseLimits::default())
        else {
            panic!("expected a complete request");
        };
        req.keep_alive
    };
    assert!(!keep_alive("close"));
    assert!(!keep_alive("keep-alive, close"));
    assert!(!keep_alive("Upgrade, Close"));
    assert!(keep_alive("keep-alive"));
    assert!(keep_alive("TE"));
}

#[test]
fn connection_tokens_accumulate_across_repeated_fields() {
    let keep_alive = |fields: &str| {
        let raw = format!("GET / HTTP/1.1\r\nHost: a\r\n{fields}\r\n");
        let Ok(ParseStatus::Complete(req)) = parse_http1(raw.as_bytes(), ParseLimits::default())
        else {
            panic!("expected a complete request");
        };
        req.keep_alive
    };
    assert!(!keep_alive(
        "Connection: close\r\nConnection: keep-alive\r\n"
    ));
    assert!(!keep_alive(
        "Connection: keep-alive\r\nConnection: close\r\n"
    ));
    assert!(keep_alive("Connection: TE\r\nConnection: keep-alive\r\n"));
}

#[test]
fn a_trailer_section_split_across_reads_is_scanned_once() {
    let mut wire =
        b"POST / HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n1\r\nx\r\n0\r\n".to_vec();
    for i in 0..40 {
        wire.extend_from_slice(format!("x-trailer-{i}: value-{i}\r\n").as_bytes());
    }
    wire.extend_from_slice(b"\r\n");
    let mut resume = ChunkResume::default();
    let mut done = false;
    for end in 1..=wire.len() {
        if let ParseStatus::Complete(req) =
            parse_http1_resume(&wire[..end], ParseLimits::default(), &mut resume).unwrap()
        {
            assert_eq!(req.body.as_ref(), b"x");
            assert_eq!(req.total_bytes, wire.len());
            done = true;
            break;
        }
    }
    assert!(done);
    assert!(
        resume.examined() < 8 * wire.len() as u64,
        "examined {} bytes for a {}-byte request",
        resume.examined(),
        wire.len()
    );
}

#[test]
fn block_response_matches_the_pair_writer() {
    let mut pairs = Vec::new();
    write_buffered_response(
        &mut pairs,
        201,
        &[("x-a", "1"), ("x-b", "a: b")],
        Some(b"hi"),
    );
    let mut block = Vec::new();
    write_block_response(&mut block, 201, b"x-a: 1\r\nx-b: a: b\r\n", b"hi");
    assert_eq!(block, pairs);
}

#[test]
fn a_205_declares_a_zero_length_and_no_body() {
    let mut out = Vec::new();
    write_buffered_response(&mut out, 205, &[("content-length", "9")], Some(b"ignored"));
    let text = String::from_utf8(out).unwrap();
    assert!(text.starts_with("HTTP/1.1 205 Reset Content\r\n"));
    assert_eq!(text.matches("content-length").count(), 1);
    assert!(text.contains("content-length: 0\r\n"));
    assert!(text.ends_with("\r\n\r\n"));
}

#[test]
fn a_static_reply_carries_the_date_of_the_hit() {
    let mut routes = FastRoutes::default();
    routes.add_static_get(
        "/ok".to_owned(),
        200,
        &[("content-type", "text/plain")],
        b"ok",
    );
    let mut out = Vec::new();
    assert!(routes.try_match_get("/ok", &mut out));
    let text = String::from_utf8(out).unwrap();
    assert_eq!(text.matches("date: ").count(), 1, "{text}");
    assert!(text.ends_with("content-length: 2\r\n\r\nok"));
}

#[test]
fn reason_phrases_match_their_status() {
    assert_eq!(reason_phrase(302), "Found");
    assert_eq!(reason_phrase(404), "Not Found");
    assert_eq!(reason_phrase(405), "Method Not Allowed");
    assert_eq!(reason_phrase(502), "Bad Gateway");
    // Unassigned codes get their class, not "OK".
    assert_eq!(reason_phrase(299), "Success");
    assert_eq!(reason_phrase(499), "Client Error");
    assert_eq!(reason_phrase(599), "Server Error");
    assert_eq!(reason_phrase(999), "Unknown");
    let mut out = Vec::new();
    write_buffered_response(&mut out, 302, &[("location", "/x")], None);
    assert!(out.starts_with(b"HTTP/1.1 302 Found\r\n"));
}

#[test]
fn lazy_header_lookup_and_chunked_framing() {
    let head = b"GET /test HTTP/1.1\r\nHost: example.com\r\nX-Custom: a\r\nX-Custom: b\r\nContent-Type: text/plain\r\nContent-Type: application/json\r\n\r\n";
    assert_eq!(
        collect_headers_in_head(head),
        [
            "host",
            "example.com",
            "x-custom",
            "a",
            "x-custom",
            "b",
            "content-type",
            "text/plain",
            "content-type",
            "application/json",
        ]
    );

    let mut out = Vec::new();
    write_stream_head(
        &mut out,
        200,
        &[("content-type", "text/event-stream")],
        None,
    );
    write_chunk(&mut out, b"hello");
    write_chunk_terminator(&mut out);
    let text = String::from_utf8(out).unwrap();
    let (head, rest) = text.split_once("\r\n\r\n").unwrap();
    let lines: Vec<&str> = head.split("\r\n").collect();
    assert_eq!(lines[0], "HTTP/1.1 200 OK");
    assert_eq!(lines[1], "content-type: text/event-stream");
    assert!(lines[2].starts_with("date: ") && lines[2].ends_with(" GMT"));
    assert_eq!(lines[3], "transfer-encoding: chunked");
    assert_eq!(rest, "5\r\nhello\r\n0\r\n\r\n");
}

#[test]
fn matches_param_fast_route_and_packs_batch() {
    let mut routes = FastRoutes::default();
    routes.add_param_get(
        "/user/".into(),
        "".into(),
        200,
        &[("content-type", "text/plain")],
    );
    let mut out = Vec::new();
    assert!(routes.try_match_get("/user/42", &mut out));
    assert!(out.ends_with(b"content-length: 2\r\n\r\n42"));

    let raw = b"POST /users?a=1 HTTP/1.1\r\nHost: localhost:3000\r\nContent-Length: 11\r\n\r\n{\"id\":\"42\"}";
    let ParseStatus::Complete(parsed) = parse_http1(raw, ParseLimits::default()).unwrap() else {
        panic!("expected complete");
    };
    let mut meta = [0u32; 16];
    let mut data = [0u8; 256];
    let mut packer = BatchPacker::new(&mut meta, &mut data);
    assert!(packer.push(7, &parsed));
    assert_eq!(packer.count(), 1);
    assert_eq!(meta[0], 7);
    assert_eq!(meta[1] & abi::METHOD_MASK, 1);
    assert_ne!(meta[1] & abi::FLAG_HOST_VALID, 0);
    assert_ne!(meta[1] & abi::FLAG_IS_ASCII_BODY, 0);
}

#[test]
fn batch_slots_carry_the_first_content_type() {
    let cases: [(&[u8], Option<&str>); 4] = [
        (
            b"POST /u HTTP/1.1\r\nHost: h\r\nContent-Type:   application/json; charset=utf-8  \r\nContent-Length: 2\r\n\r\n{}",
            Some("application/json; charset=utf-8"),
        ),
        (
            b"POST /u HTTP/1.1\r\nHost: h\r\nContent-Type: text/plain\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}",
            Some("text/plain"),
        ),
        (
            b"POST /u HTTP/1.1\r\nHost: h\r\nContent-Type:\r\nContent-Length: 2\r\n\r\n{}",
            Some(""),
        ),
        (
            b"POST /u HTTP/1.1\r\nHost: h\r\nContent-Length: 2\r\n\r\n{}",
            None,
        ),
    ];
    for (raw, expected) in cases {
        let ParseStatus::Complete(parsed) = parse_http1(raw, ParseLimits::default()).unwrap()
        else {
            panic!("expected complete");
        };
        let mut meta = [0u32; abi::IN_SLOT_U32S];
        let mut data = [0u8; 256];
        let mut packer = BatchPacker::new(&mut meta, &mut data);
        assert!(packer.push(1, &parsed));
        assert_eq!(meta[1] & abi::FLAG_HAS_CT != 0, expected.is_some());
        let (off, len) = (meta[8] as usize, meta[9] as usize);
        match expected {
            Some(value) => assert_eq!(&data[off..off + len], value.as_bytes()),
            None => assert_eq!(len, 0),
        }
        // The body still lands where its own slot says, after the content type.
        let (body_off, body_len) = (meta[6] as usize, meta[7] as usize);
        assert_eq!(&data[body_off..body_off + body_len], b"{}");
    }
}

#[test]
fn a_full_batch_refuses_instead_of_overrunning_for_a_long_content_type() {
    let raw = b"POST /u HTTP/1.1\r\nHost: h\r\nContent-Type: application/vnd.example+json\r\nContent-Length: 2\r\n\r\n{}";
    let ParseStatus::Complete(parsed) = parse_http1(raw, ParseLimits::default()).unwrap() else {
        panic!("expected complete");
    };
    let mut meta = [0u32; abi::IN_SLOT_U32S];
    // Room for the path and body but not the content type.
    let mut data = [0u8; 8];
    let mut packer = BatchPacker::new(&mut meta, &mut data);
    assert!(!packer.push(1, &parsed));
    assert_eq!(packer.count(), 0);
}

#[test]
fn classifies_json_media_types_without_slicing_utf8() {
    for (media_type, expected) in [
        ("application/json", true),
        ("APPLICATION/JSON ; charset=utf-8", true),
        ("application/json-seq", false),
        ("application/x-café", false),
    ] {
        let input =
            format!("POST / HTTP/1.1\r\nHost: localhost\r\nContent-Type: {media_type}\r\n\r\n");
        let ParseStatus::Complete(request) =
            parse_http1(input.as_bytes(), ParseLimits::default()).unwrap()
        else {
            panic!("expected a complete request");
        };
        assert_eq!(request.is_json_ct, expected);
    }
}

#[test]
fn validates_bracketed_addresses_and_decimal_ports() {
    for host in [
        "localhost",
        "app_test.local:443",
        "[::1]",
        "[2001:db8::1]:65535",
    ] {
        assert!(is_valid_host(host), "{host}");
    }
    for host in [
        "[::1:]",
        "[::1]trailing",
        "localhost:+80",
        "localhost:65536",
        "hostname?",
    ] {
        assert!(!is_valid_host(host), "{host}");
    }
}

fn parse_one(wire: &[u8]) -> Result<bool, ParseError> {
    parse_http1(wire, ParseLimits::default())
        .map(|status| matches!(status, ParseStatus::Complete(_)))
}

#[test]
fn refuses_what_proxies_and_servers_read_differently() {
    for wire in [
        &b"GET / HTTP/1.1\nHost: a\n\n"[..],
        b"GET / HTTP/1.1\r\nHost: a\n\r\n",
        b"GET @evil.test/x HTTP/1.1\r\nHost: a\r\n\r\n",
        b"GET * HTTP/1.1\r\nHost: a\r\n\r\n",
        b"GET / HTTP/1.1\r\nHost: \xe9\r\n\r\n",
    ] {
        assert_eq!(parse_one(wire), Err(ParseError::Malformed), "{wire:?}");
    }
    assert_eq!(
        parse_one(b"GET / HTTP/1.1\r\n\r\n"),
        Err(ParseError::MissingHost)
    );
    for wire in [
        &b"GET / HTTP/1.0\r\n\r\n"[..],
        b"OPTIONS * HTTP/1.1\r\nHost: a\r\n\r\n",
        b"GET http://a/x HTTP/1.1\r\nHost: a\r\n\r\n",
    ] {
        assert_eq!(parse_one(wire), Ok(true), "{wire:?}");
    }
}

#[test]
fn takes_many_fields_and_latin1_values() {
    let mut wire = b"GET / HTTP/1.1\r\nHost: a\r\nx-raw: \xe9\r\n".to_vec();
    for i in 0..200 {
        wire.extend_from_slice(format!("x-{i}: 1\r\n").as_bytes());
    }
    wire.extend_from_slice(b"\r\n");
    assert_eq!(parse_one(&wire), Ok(true));
    let fields = collect_headers_in_head(&wire);
    assert_eq!(fields.len(), 2 * 202);
    assert_eq!(fields[3], "\u{e9}");
}

#[test]
fn bounds_the_head_at_16_kib() {
    let mut wire = b"GET / HTTP/1.1\r\nHost: a\r\nx-big: ".to_vec();
    wire.resize(wire.len() + 8_000, b'a');
    assert_eq!(parse_one(&wire), Ok(false));
    wire.resize(wire.len() + 10_000, b'a');
    assert_eq!(parse_one(&wire), Err(ParseError::HeadersTooLarge));
}

#[test]
fn sees_expect_continue_once_the_head_is_in() {
    let head = b"POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 3\r\nExpect: 100-Continue\r\n\r\n";
    assert_eq!(awaits_continue(head), Some(true));
    assert_eq!(awaits_continue(&head[..30]), None);
    // The same field capacity as the request parser.
    let mut many = b"POST / HTTP/1.1\r\nHost: a\r\n".to_vec();
    for i in 0..MAX_HEADERS * 2 {
        many.extend_from_slice(format!("X-{i}: v\r\n").as_bytes());
    }
    many.extend_from_slice(b"Content-Length: 3\r\nExpect: 100-continue\r\n\r\n");
    assert_eq!(awaits_continue(&many), Some(true));
    assert_eq!(
        awaits_continue(b"POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 3\r\n\r\n"),
        Some(false)
    );
}

#[test]
fn enforces_max_uri_size_and_max_headers() {
    let uri_limits = ParseLimits {
        max_uri_size: 16,
        ..ParseLimits::default()
    };
    assert_eq!(
        parse_http1(
            b"GET /0123456789abcdef HTTP/1.1\r\nHost: a\r\n\r\n",
            uri_limits
        )
        .unwrap_err(),
        ParseError::UriTooLarge
    );
    // Enforced early on incomplete requests too.
    assert_eq!(
        parse_http1(b"GET /0123456789abcdef", uri_limits).unwrap_err(),
        ParseError::UriTooLarge
    );
    assert!(matches!(
        parse_http1(b"GET /ok HTTP/1.1\r\nHost: a\r\n\r\n", uri_limits),
        Ok(ParseStatus::Complete(_))
    ));

    let hdr_limits = ParseLimits {
        max_headers: 3,
        ..ParseLimits::default()
    };
    assert!(matches!(
        parse_http1(
            b"GET / HTTP/1.1\r\nHost: a\r\nX-1: 1\r\nX-2: 2\r\n\r\n",
            hdr_limits
        ),
        Ok(ParseStatus::Complete(_))
    ));
    assert_eq!(
        parse_http1(
            b"GET / HTTP/1.1\r\nHost: a\r\nX-1: 1\r\nX-2: 2\r\nX-3: 3\r\n\r\n",
            hdr_limits
        )
        .unwrap_err(),
        ParseError::HeadersTooLarge
    );

    // Above default 64 stack cap still succeeds dynamically up to configured limit.
    let high_hdr_limits = ParseLimits {
        max_headers: 80,
        ..ParseLimits::default()
    };
    let mut req_bytes = b"GET / HTTP/1.1\r\nHost: a\r\n".to_vec();
    for i in 0..70 {
        req_bytes.extend_from_slice(format!("X-H-{i}: v\r\n").as_bytes());
    }
    req_bytes.extend_from_slice(b"\r\n");
    assert!(matches!(
        parse_http1(&req_bytes, high_hdr_limits),
        Ok(ParseStatus::Complete(_))
    ));
}

#[test]
fn streaming_head_and_body_decoder_handle_fixed_chunked_and_large_lengths() {
    let limits = ParseLimits {
        max_body_size: 4,
        stream_request_bodies: true,
        ..ParseLimits::default()
    };

    // 5 GiB Content-Length parses without overflow and yields StreamHead immediately.
    let five_gib = "POST /upload HTTP/1.1\r\nHost: a\r\nContent-Length: 5368709120\r\n\r\nabc";
    match parse_http1(five_gib.as_bytes(), limits).unwrap() {
        ParseStatus::StreamHead(head) => {
            assert_eq!(head.path, "/upload");
            assert_eq!(head.content_length, Some(5_368_709_120));
            assert!(!head.is_chunked);
            let mut dec = H1BodyDecoder::fixed(head.content_length.unwrap());
            let step = dec.feed(&five_gib.as_bytes()[head.head_len..]).unwrap();
            assert_eq!(step.chunk, b"abc");
            assert!(!step.done);
        }
        other => panic!("expected StreamHead, got {other:?}"),
    }

    // Chunked request yields StreamHead and decodes incremental slices.
    let raw_chunked =
        b"POST /chunks HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nfoo\r\n4\r\nbar!\r\n0\r\nX-Tr: 1\r\n\r\n";
    let head = match parse_http1(raw_chunked, limits).unwrap() {
        ParseStatus::StreamHead(h) => h,
        other => panic!("expected StreamHead, got {other:?}"),
    };
    assert!(head.is_chunked);
    let mut dec = H1BodyDecoder::chunked();
    let mut rest = &raw_chunked[head.head_len..];
    let mut collected = Vec::new();
    loop {
        let step = dec.feed(rest).unwrap();
        collected.extend_from_slice(step.chunk);
        rest = &rest[step.consumed..];
        if step.done {
            break;
        }
    }
    assert_eq!(collected, b"foobar!");
    assert!(rest.is_empty());
}

#[test]
fn fast_routes_match_static_post_without_cross_matching_get() {
    let mut routes = FastRoutes::default();
    routes.add_static_post(
        "/ping".into(),
        200,
        &[("content-type", "text/plain")],
        b"pong",
    );
    let mut out = Vec::new();
    assert!(!routes.try_match_get("/ping", &mut out));
    assert!(routes.try_match_post("/ping", &mut out));
    let text = std::str::from_utf8(&out).unwrap();
    assert!(text.starts_with("HTTP/1.1 200 OK\r\n"));
    assert!(text.ends_with("pong"));
}

#[test]
fn absolute_form_authority_overrides_host_and_rejects_userinfo_or_empty() {
    let parsed = parse_http1(
        b"GET http://target.example:8080/x?a=1 HTTP/1.1\r\nHost: other.example\r\n\r\n",
        ParseLimits::default(),
    )
    .expect("valid absolute-form request");
    let ParseStatus::Complete(req) = parsed else {
        panic!("expected Complete");
    };
    assert_eq!(req.host, Some("target.example:8080"));
    assert!(req.host_valid);

    let bad_host = parse_http1(
        b"GET http://bad host/x HTTP/1.1\r\nHost: ok.example\r\n\r\n",
        ParseLimits::default(),
    );
    assert_eq!(bad_host.unwrap_err(), ParseError::Malformed);

    for bad in [
        &b"GET http:///x HTTP/1.1\r\nHost: a\r\n\r\n"[..],
        b"GET http://user@target.example/x HTTP/1.1\r\nHost: a\r\n\r\n",
        b"GET http://target.example/x HTTP/1.1\r\n\r\n",
    ] {
        assert!(parse_http1(bad, ParseLimits::default()).is_err(), "{bad:?}");
    }
}

#[test]
fn rejects_fragment_in_http1_request_target() {
    for raw in [
        b"GET /a#b HTTP/1.1\r\nHost: x\r\n\r\n".as_slice(),
        b"GET /a?k=v#frag HTTP/1.1\r\nHost: x\r\n\r\n".as_slice(),
        b"GET http://example.test/a#b HTTP/1.1\r\nHost: example.test\r\n\r\n".as_slice(),
    ] {
        let err = parse_http1(raw, ParseLimits::default()).unwrap_err();
        assert_eq!(
            err,
            ParseError::Malformed,
            "expected 400 for {:?}",
            std::str::from_utf8(raw)
        );
    }
}

#[test]
fn preserves_empty_query_delimiter_flag_in_parse_and_batch() {
    let ParseStatus::Complete(with_delim) = parse_http1(
        b"GET /q? HTTP/1.1\r\nHost: a\r\n\r\n",
        ParseLimits::default(),
    )
    .unwrap() else {
        panic!("expected complete");
    };
    assert_eq!(with_delim.path, "/q");
    assert_eq!(with_delim.query, "");
    assert!(with_delim.has_query);

    let mut meta = [0u32; abi::IN_SLOT_U32S];
    let mut data = [0u8; 256];
    let mut packer = BatchPacker::new(&mut meta, &mut data);
    assert!(packer.push(1, &with_delim));
    assert_ne!(meta[1] & abi::FLAG_HAS_QUERY, 0);
    assert_eq!(meta[5], 0); // query_len == 0

    let ParseStatus::Complete(without_delim) = parse_http1(
        b"GET /q HTTP/1.1\r\nHost: a\r\n\r\n",
        ParseLimits::default(),
    )
    .unwrap() else {
        panic!("expected complete");
    };
    assert_eq!(without_delim.path, "/q");
    assert_eq!(without_delim.query, "");
    assert!(!without_delim.has_query);

    let mut meta2 = [0u32; abi::IN_SLOT_U32S];
    let mut data2 = [0u8; 256];
    let mut packer2 = BatchPacker::new(&mut meta2, &mut data2);
    assert!(packer2.push(2, &without_delim));
    assert_eq!(meta2[1] & abi::FLAG_HAS_QUERY, 0);
}

#[test]
fn cached_fast_routes_frame_as_the_uncached_ones_do() {
    let mut routes = FastRoutes::default();
    for (path, status) in [("/a", 200), ("/bb", 204), ("/c", 205), ("/dddd", 304)] {
        routes.add_static_get(path.into(), status, &[("x-a", "1")], b"body");
        routes.add_static_post(path.into(), status, &[("x-a", "1")], b"post");
    }
    routes.add_static_get("/a".into(), 201, &[], b"replaced");
    routes.add_param_get("/u/".into(), "/p".into(), 200, &[("x-b", "2")]);

    let undated = |frame: &[u8]| {
        let text = String::from_utf8(frame.to_vec()).unwrap();
        let (head, tail) = text.split_once("date: ").expect("a date header");
        format!("{head}{}", &tail[date::IMF_LEN + 2..])
    };
    let (sec, now) = date::now_cached();
    for path in ["/a", "/bb", "/c", "/dddd", "/u/7/p"] {
        for _ in 0..2 {
            let (mut plain, mut cached) = (Vec::new(), Vec::new());
            assert!(routes.try_match_get(path, &mut plain));
            assert!(routes.try_match_get_at(path, sec, &now, &mut cached));
            assert_eq!(undated(&cached), undated(&plain), "GET {path}");
        }
    }
    for path in ["/a", "/bb", "/c", "/dddd"] {
        let (mut plain, mut cached) = (Vec::new(), Vec::new());
        assert!(routes.try_match_post(path, &mut plain));
        assert!(routes.try_match_post_at(path, sec, &now, &mut cached));
        assert_eq!(undated(&cached), undated(&plain), "POST {path}");
    }
    assert!(!routes.try_match_get_at("/missing", sec, &now, &mut Vec::new()));
}

#[test]
fn reports_a_method_override_field_under_any_of_its_names() {
    let parsed = |field: &str| {
        let raw = format!("POST / HTTP/1.1\r\nHost: a\r\n{field}Content-Length: 0\r\n\r\n");
        let ParseStatus::Complete(request) =
            parse_http1(raw.as_bytes(), ParseLimits::default()).unwrap()
        else {
            panic!("expected complete");
        };
        request.method_override
    };
    for name in [
        "x-http-method-override",
        "X-Method-Override",
        "x-HTTP-method",
    ] {
        assert!(parsed(&format!("{name}: DELETE\r\n")), "{name}");
        // Whether a value counts is the server's call; the field being there is enough here.
        assert!(parsed(&format!("{name}:\r\n")), "{name} empty");
    }
    // Same lengths as the three names, so the length check alone would take them.
    for name in [
        "x-http-method-overrid_",
        "x-method-overrid_",
        "x-http-metho_",
    ] {
        assert!(!parsed(&format!("{name}: DELETE\r\n")), "{name}");
    }
    assert!(!parsed(""));
}
