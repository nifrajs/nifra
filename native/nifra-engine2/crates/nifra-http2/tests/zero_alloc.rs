//! Counting-allocator tests enforcing ZERO heap allocations on the sync HTTP/1.1 hot path.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use nifra_http2::date;
use nifra_http2::h1::{
    parse_http1_resume, ChunkResume, ParseLimits, ParseStatus, PreparedTemplates,
};

struct CountingAlloc;

static TRACKING: AtomicBool = AtomicBool::new(false);
static ALLOC_COUNT: AtomicUsize = AtomicUsize::new(0);

// SAFETY: Delegates directly to `System` while incrementing an atomic counter when tracking is on.
unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if TRACKING.load(Ordering::Relaxed) {
            ALLOC_COUNT.fetch_add(1, Ordering::Relaxed);
        }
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
    ALLOC_COUNT.store(0, Ordering::SeqCst);
    TRACKING.store(true, Ordering::SeqCst);
    f();
    TRACKING.store(false, Ordering::SeqCst);
    ALLOC_COUNT.load(Ordering::SeqCst)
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
