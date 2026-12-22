//! Heap allocations per request on the paths that answer without JavaScript, and on the parse that
//! precedes every dispatch. These budgets only go down.

use nifra_http::h2::{H2Config, H2Conn, H2Event, CLIENT_PREFACE};
use nifra_http::{
    date, parse_http1_resume, write_block_response, write_buffered_response, ChunkResume,
    FastRoutes, ParseLimits, ParseStatus, PreparedTemplates,
};

#[path = "support/counting_alloc.rs"]
mod counting_alloc;
use counting_alloc::allocations;

const REQUESTS: usize = 100;
const JSON: (&str, &str) = ("content-type", "application/json; charset=utf-8");

fn parsed_path(request: &[u8]) -> &str {
    let mut resume = ChunkResume::default();
    match parse_http1_resume(request, ParseLimits::default(), &mut resume) {
        Ok(ParseStatus::Complete(parsed)) => parsed.head.path,
        other => panic!("expected a complete request, got {other:?}"),
    }
}

const GET: &[u8] = b"GET / HTTP/1.1\r\nHost: localhost\r\nUser-Agent: bench\r\nAccept: */*\r\n\r\n";
const ECHO: &[u8] = b"GET /user/7?q=1 HTTP/1.1\r\nHost: localhost\r\n\r\n";
const POST: &[u8] = b"POST /user HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}";

fn answer(routes: &mut FastRoutes, out: &mut Vec<u8>) {
    out.clear();
    assert!(routes.try_match_get(parsed_path(GET), out));
    assert!(routes.try_match_get(parsed_path(ECHO), out));
    assert!(routes.try_match_post(parsed_path(POST), out));
}

#[test]
fn http1_native_routes_allocate_nothing() {
    let mut routes = FastRoutes::default();
    routes.add_static_get("/".into(), 200, &[JSON], b"{}");
    routes.add_static_post("/user".into(), 200, &[JSON], b"{}");
    routes.add_param_get("/user/".into(), String::new(), 200, &[JSON]);
    let mut out = Vec::with_capacity(1024);
    // The first answer may build what later ones reuse.
    answer(&mut routes, &mut out);

    let count = allocations(|| {
        for _ in 0..REQUESTS {
            answer(&mut routes, &mut out);
        }
    });
    assert_eq!(count, 0);
}

#[test]
fn http1_response_writers_allocate_nothing() {
    let mut templates = PreparedTemplates::default();
    let template = templates.register(200, &[JSON]);
    let date_text = date::imf_fixdate(784_111_777);
    let mut out = Vec::with_capacity(2048);
    assert!(templates.write_prepared_at(template, 784_111_777, &date_text, b"{}", &mut out));

    let count = allocations(|| {
        for _ in 0..REQUESTS {
            out.clear();
            assert!(templates.write_prepared_at(
                template,
                784_111_777,
                &date_text,
                b"{}",
                &mut out
            ));
            write_buffered_response(&mut out, 200, &[JSON], Some(b"{}"));
            write_block_response(&mut out, 200, b"x-a: 1\r\n", b"{}");
        }
    });
    assert_eq!(count, 0);
}

fn headers_frame(stream: u32, block: &[u8]) -> Vec<u8> {
    let mut out = (block.len() as u32).to_be_bytes()[1..].to_vec();
    // HEADERS, END_STREAM | END_HEADERS
    out.extend([1, 0x5]);
    out.extend(stream.to_be_bytes());
    out.extend(block);
    out
}

#[test]
fn http2_get_stays_within_its_allocation_budget() {
    // :method GET, :scheme http, :path /, :authority a - all from the static table.
    let block = [0x82, 0x86, 0x84, 0x41, 0x01, b'a'];
    let streams: Vec<u32> = (0..REQUESTS as u32).map(|n| 3 + n * 2).collect();
    let requests: Vec<Vec<u8>> = streams.iter().map(|&s| headers_frame(s, &block)).collect();
    let mut wire = CLIENT_PREFACE.to_vec();
    wire.extend([0, 0, 0, 4, 0, 0, 0, 0, 0]);
    wire.extend(headers_frame(1, &block));
    let mut conn = H2Conn::new(H2Config::default());
    let mut out = Vec::with_capacity(64 * 1024);
    conn.feed(&wire, &mut out);
    conn.write_response(1, 200, &[JSON], Some(b"{}"), &mut out);

    let count = allocations(|| {
        for (&stream, request) in streams.iter().zip(&requests) {
            out.clear();
            let fed = conn.feed(request, &mut out);
            assert!(matches!(fed.events.as_slice(), [H2Event::Request(_)]));
            conn.write_response(stream, 200, &[JSON], Some(b"{}"), &mut out);
        }
    });
    let per_request = count.div_ceil(REQUESTS);
    assert!(
        per_request <= 11,
        "{per_request} allocations per HTTP/2 GET ({count} over {REQUESTS})"
    );
}
