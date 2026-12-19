//! Counting-allocator tests enforcing ZERO heap allocations on the sync HTTP/1.1 hot path
//! and a strict allocation budget on the HTTP/2 GET request/response hot path.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use nifra_http2::date;
use nifra_http2::h1::{
    parse_http1_resume, ChunkResume, ParseLimits, ParseStatus, PreparedTemplates,
};
use nifra_http2::h2::frame::{
    write_frame_header, write_settings, CLIENT_PREFACE, FLAG_END_HEADERS, FLAG_END_STREAM,
    TYPE_HEADERS,
};
use nifra_http2::h2::{H2Conn, H2Event};

struct CountingAlloc;

thread_local! {
    static TRACKING: Cell<bool> = const { Cell::new(false) };
    static ALLOC_COUNT: Cell<usize> = const { Cell::new(0) };
}

// SAFETY: Delegates directly to `System` while incrementing a thread-local counter when tracking is on.
unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = TRACKING.try_with(|t| {
            if t.get() {
                let _ = ALLOC_COUNT.try_with(|c| c.set(c.get() + 1));
            }
        });
        // SAFETY: Caller upholds `GlobalAlloc::alloc` preconditions.
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: Caller upholds `GlobalAlloc::dealloc` preconditions.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: CountingAlloc = CountingAlloc;

fn count_allocs<F: FnOnce()>(f: F) -> usize {
    ALLOC_COUNT.with(|c| c.set(0));
    TRACKING.with(|t| t.set(true));
    f();
    TRACKING.with(|t| t.set(false));
    ALLOC_COUNT.with(Cell::get)
}

#[test]
fn sync_h1_parse_and_template_write_perform_zero_heap_allocations() {
    let mut tpls = PreparedTemplates::default();
    let tpl_id = tpls.register(200, &[("content-type", "application/json; charset=utf-8")]);
    let date_text = date::imf_fixdate(784_111_777);
    let mut out = Vec::with_capacity(512);
    // Warm the cached second prefix once (happens at most 1x/sec).
    assert!(tpls.write_prepared_at(tpl_id, 784_111_777, &date_text, b"{\"id\":7}", &mut out));

    let req =
        b"GET /user/7?q=1 HTTP/1.1\r\nHost: localhost\r\nUser-Agent: bench\r\nAccept: */*\r\n\r\n";
    let mut resume = ChunkResume::default();
    let limits = ParseLimits::default();

    let allocs = count_allocs(|| {
        for _ in 0..100 {
            out.clear();
            let parsed = parse_http1_resume(req, limits, &mut resume).unwrap();
            let ParseStatus::Complete(p) = parsed else {
                panic!("expected complete request");
            };
            assert_eq!(p.path, "/user/7");
            assert!(p.host_valid);
            assert!(tpls.write_prepared_at(
                tpl_id,
                784_111_777,
                &date_text,
                b"{\"id\":7}",
                &mut out
            ));
            std::hint::black_box(&out);
        }
    });

    assert_eq!(
        allocs, 0,
        "sync HTTP/1.1 parse + template write must perform 0 heap allocations"
    );
}

fn push_hpack_literal_indexed(buf: &mut Vec<u8>, static_idx: u8, val: &[u8]) {
    if static_idx < 63 {
        buf.push(0x40 | static_idx);
    } else {
        buf.push(0x7f);
        buf.push(static_idx - 63);
    }
    buf.push(val.len() as u8);
    buf.extend_from_slice(val);
}

#[test]
fn h2_get_request_and_response_stay_within_allocation_budget() {
    let mut conn = H2Conn::new(ParseLimits::default());
    let mut events = Vec::with_capacity(4);
    let mut reply = Vec::with_capacity(512);
    let mut frame = Vec::with_capacity(512);
    let mut wire = Vec::with_capacity(256);

    // Send preface + SETTINGS + 1 warmup GET request (populates dynamic table:
    // idx 65 = :path /user/7?q=1, idx 64 = :authority localhost, idx 63 = user-agent bench, idx 62 = accept */*).
    wire.extend_from_slice(CLIENT_PREFACE);
    write_settings(&mut wire, &[]);
    let mut warmup_block = Vec::new();
    warmup_block.push(0x82); // :method GET
    warmup_block.push(0x86); // :scheme http
    push_hpack_literal_indexed(&mut warmup_block, 4, b"/user/7?q=1"); // :path
    push_hpack_literal_indexed(&mut warmup_block, 1, b"localhost"); // :authority
    push_hpack_literal_indexed(&mut warmup_block, 58, b"bench"); // user-agent
    push_hpack_literal_indexed(&mut warmup_block, 19, b"*/*"); // accept
    write_frame_header(
        &mut wire,
        warmup_block.len(),
        TYPE_HEADERS,
        FLAG_END_STREAM | FLAG_END_HEADERS,
        1,
    );
    wire.extend_from_slice(&warmup_block);

    let (_, close) = conn.feed(&wire, &mut events, &mut reply);
    assert!(!close);
    assert_eq!(events.len(), 1);
    events.clear();
    reply.clear();

    let date_text = date::imf_fixdate(784_111_777);
    let res_block =
        b"content-type: application/json; charset=utf-8\r\ncache-control: no-cache\r\nx-latin1: caf\xE9\r\n";
    conn.encode_response_block_with_trailers(
        1,
        200,
        res_block,
        &date_text,
        b"{\"id\":7}",
        &[],
        &mut frame,
    );

    // Steady-state HPACK block: 6 indexed headers (static + dynamic table).
    let steady_block = [0x82u8, 0x86, 0x80 | 65, 0x80 | 64, 0x80 | 63, 0x80 | 62];
    const ITERS: usize = 100;

    // 1. Response block encoding alone (including non-ASCII Latin-1 header value) must perform 0 allocs.
    let res_only_allocs = count_allocs(|| {
        for i in 0..ITERS {
            let sid = 3 + (i as u32) * 2;
            frame.clear();
            conn.encode_response_block_with_trailers(
                sid,
                200,
                res_block,
                &date_text,
                b"{\"id\":7}",
                &[],
                &mut frame,
            );
            std::hint::black_box(&frame);
        }
    });
    assert_eq!(
        res_only_allocs, 0,
        "HTTP/2 response header-block encoding must perform 0 heap allocations"
    );

    // 2. Full GET request (feed + HPACK decode + build_partial_stream) + response block encoding.
    // Baseline before W1-W6 was 31 allocs/req inside nifra-http2 alone (43+ including W1).
    let allocs = count_allocs(|| {
        for i in 0..ITERS {
            let sid = 1001 + (i as u32) * 2;
            wire.clear();
            write_frame_header(
                &mut wire,
                steady_block.len(),
                TYPE_HEADERS,
                FLAG_END_STREAM | FLAG_END_HEADERS,
                sid,
            );
            wire.extend_from_slice(&steady_block);

            events.clear();
            reply.clear();
            let (consumed, close) = conn.feed(&wire, &mut events, &mut reply);
            assert_eq!(consumed, wire.len());
            assert!(!close);
            assert_eq!(events.len(), 1);
            let H2Event::Request(req) = &events[0] else {
                panic!("expected request");
            };
            assert_eq!(req.path, "/user/7");
            assert_eq!(req.query, "q=1");
            assert_eq!(req.host.as_deref(), Some("localhost"));

            frame.clear();
            conn.encode_response_block_with_trailers(
                sid,
                200,
                res_block,
                &date_text,
                b"{\"id\":7}",
                &[],
                &mut frame,
            );
            std::hint::black_box(&frame);
        }
    });

    let per_req = allocs / ITERS;
    assert!(
        per_req <= 14,
        "HTTP/2 GET request+response exceeded allocation budget: {per_req} allocs/req ({allocs} over {ITERS} iters; budget <= 14)"
    );
}
