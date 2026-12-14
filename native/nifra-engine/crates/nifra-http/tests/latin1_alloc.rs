//! A response field outside ASCII costs no more allocations than an ASCII one, whichever writer
//! carries it.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use nifra_http::h2::{H2Config, H2Conn, CLIENT_PREFACE};
use nifra_http::{
    latin1_text_into, write_buffered_response, write_close_delimited_head,
    write_connect_response_head, write_head_prefix, write_informational_response,
    write_stream_head,
};

thread_local! {
    static ALLOCATIONS: Cell<usize> = const { Cell::new(0) };
}

struct Counting;

// SAFETY: every call is forwarded to `System` unchanged; counting touches no allocator memory.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCATIONS.with(|n| n.set(n.get() + 1));
        // SAFETY: delegated directly to the system allocator with the caller's layout.
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: delegated directly to the system allocator with the caller's pointer and layout.
        unsafe { System.dealloc(ptr, layout) };
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        ALLOCATIONS.with(|n| n.set(n.get() + 1));
        // SAFETY: delegated directly to the system allocator with the caller's arguments.
        unsafe { System.realloc(ptr, layout, size) }
    }
}

#[global_allocator]
static COUNTING: Counting = Counting;

fn allocations(run: impl FnOnce()) -> usize {
    let before = ALLOCATIONS.with(Cell::get);
    run();
    ALLOCATIONS.with(Cell::get) - before
}

/// Same number of characters, so only the encoding differs. `{` is long in the HPACK Huffman code,
/// so HTTP/2 sends both raw. The long pair is past any inline buffer.
fn values() -> [(String, String); 2] {
    [4, 2000].map(|n| ("{".repeat(n), "\u{e9}".repeat(n)))
}

type Writer = fn(&mut Vec<u8>, &[(&str, &str)]);

#[test]
fn http1_writers_allocate_the_same_for_any_value() {
    let writers: [(&str, Writer); 6] = [
        ("buffered", |out, h| {
            write_buffered_response(out, 200, h, Some(b"ok"))
        }),
        ("stream", |out, h| write_stream_head(out, 200, h, None)),
        ("close", |out, h| write_close_delimited_head(out, 200, h)),
        ("prefix", |out, h| write_head_prefix(out, 200, h)),
        ("informational", |out, h| {
            assert!(write_informational_response(out, 103, h));
        }),
        ("connect", |out, h| {
            assert!(write_connect_response_head(out, 200, h));
        }),
    ];
    for (ascii, latin) in values() {
        for (name, write) in writers {
            let count = |value: &str| {
                let headers = [("x-v", value)];
                let mut out = Vec::with_capacity(16 * 1024);
                write(&mut out, &headers);
                out.clear();
                allocations(|| write(&mut out, &headers))
            };
            assert_eq!(
                count(&latin),
                count(&ascii),
                "{name}, {} chars",
                latin.len() / 2
            );
        }
    }
}

fn frame(kind: u8, flags: u8, stream: u32, body: &[u8]) -> Vec<u8> {
    let mut out = (body.len() as u32).to_be_bytes()[1..].to_vec();
    out.extend([kind, flags]);
    out.extend(stream.to_be_bytes());
    out.extend(body);
    out
}

/// A connection with a `GET` waiting for its answer on each of `streams`.
fn waiting(streams: &[u32]) -> H2Conn {
    let mut wire = CLIENT_PREFACE.to_vec();
    wire.extend(frame(4, 0, 0, &[]));
    for &stream in streams {
        // :method GET, :scheme http, :path /, :authority a
        wire.extend(frame(1, 0x5, stream, &[0x82, 0x86, 0x84, 0x41, 0x01, b'a']));
    }
    let mut conn = H2Conn::new(H2Config::default());
    conn.feed(&wire, &mut Vec::new());
    conn
}

type H2Writer = fn(&mut H2Conn, u32, &str, &mut Vec<u8>);

#[test]
fn http2_writers_allocate_the_same_for_any_value() {
    let writers: [(&str, H2Writer); 4] = [
        ("response", |conn, stream, v, out| {
            conn.write_response(stream, 200, &[("x-v", v)], Some(b"ok"), out);
        }),
        ("informational", |conn, stream, v, out| {
            assert!(conn.write_informational(stream, 103, &[("x-v", v)], out));
        }),
        ("connect", |conn, stream, v, out| {
            assert!(conn.write_connect_response(stream, 200, &[("x-v", v)], out));
        }),
        ("trailers", |conn, stream, v, _| {
            assert!(conn.set_response_trailers(stream, &[("x-v", v)]));
        }),
    ];
    for (ascii, latin) in values() {
        for (name, write) in writers {
            let count = |value: &str| {
                let mut conn = waiting(&[1, 3]);
                let mut out = Vec::with_capacity(64 * 1024);
                write(&mut conn, 1, value, &mut out);
                out.clear();
                allocations(|| write(&mut conn, 3, value, &mut out))
            };
            assert_eq!(
                count(&latin),
                count(&ascii),
                "{name}, {} chars",
                latin.len() / 2
            );
        }
    }
}

#[test]
fn a_decoded_header_block_reuses_its_buffer() {
    let block = b"x-v: caf\xe9\r\n".repeat(200);
    let mut scratch = String::new();
    assert_eq!(
        latin1_text_into(&block, &mut scratch).len(),
        block.len() + 200
    );
    assert_eq!(
        allocations(|| {
            latin1_text_into(&block, &mut scratch);
        }),
        0
    );
}
