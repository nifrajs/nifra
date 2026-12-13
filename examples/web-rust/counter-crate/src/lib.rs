#![deny(unsafe_op_in_unsafe_fn, clippy::undocumented_unsafe_blocks)]
//! Real `wasm32-unknown-unknown`-ready Nifra counter + 1,000-row benchmark crate.
//!
//! Uses:
//! - `nifra-ui-macro::template!` (compile-time WAI-ARIA checks + HTML splitter + path bytecode)
//! - `nifra-ui-reactive` (`Runtime` push-pull signal arena)
//! - `nifra-ui-dom` (3-lane aligned binary `MutationBuffer`, `OP_CLONE_N`, and LIS `reconcile_keyed`)
//!
//! Build for browser WASM:
//!   `cargo build --release --target wasm32-unknown-unknown`

extern crate alloc;

use alloc::vec::Vec;
use nifra_ui_dom::opcodes::EVT_CLICK;
use nifra_ui_dom::{
    reconcile_keyed, KeyedNode, MutationBuffer, NodeAllocator, StringTable, TemplateSpec,
    NODE_NULL, NODE_ROOT,
};
use nifra_ui_macro::template;
use nifra_ui_reactive::{Runtime, Signal};

/// Compile-time checked accessible counter template (3 dynamic slots: dec button, output text, inc button).
const COUNTER_TPL: TemplateSpec = template! {
    <div class="counter-island">
        <button type="button" aria-label="Decrement count" on:click={0}>"-"</button>
        <output aria-live="polite">{1}</output>
        <button type="button" aria-label="Increment count" on:click={2}>"+"</button>
    </div>
};

/// Compile-time checked table row template for 1,000-row `OP_CLONE_N` + keyed swap benchmarks.
const ROW_TPL: TemplateSpec = template! {
    <tr>
        <td class="col-id">{0}</td>
        <td class="col-label">{1}</td>
    </tr>
};

const TPL_COUNTER: u32 = 0;
const TPL_ROW: u16 = 1;
const EV_DECREMENT: u32 = 1;
const EV_INCREMENT: u32 = 2;

pub struct AppState {
    rt: Runtime,
    buf: MutationBuffer,
    count: Signal<i32>,
    output_node: u32,
    strings_blob: Vec<u8>,
}

impl AppState {
    pub fn new(initial: i32) -> Self {
        let mut rt = Runtime::new();
        let count = rt.create_signal(initial);
        let mut buf = MutationBuffer::new();
        let mut alloc = NodeAllocator::new();
        let strings = StringTable::new();

        buf.reg_template(TPL_COUNTER, COUNTER_TPL.html, COUNTER_TPL.path);
        let base_node = alloc.alloc_range(COUNTER_TPL.stride as u32);
        buf.clone_1(NODE_ROOT, TPL_COUNTER, NODE_NULL, base_node);

        let dec_btn = base_node + 1;
        let output_node = base_node + 2;
        let inc_btn = base_node + 3;

        buf.bind_event(dec_btn, EVT_CLICK, EV_DECREMENT);
        buf.bind_event(inc_btn, EVT_CLICK, EV_INCREMENT);
        buf.set_text_i32(output_node, initial);

        let strings_blob = strings.encode_init_blob();
        Self {
            rt,
            buf,
            count,
            output_node,
            strings_blob,
        }
    }

    pub fn dispatch(&mut self, handler_id: u32) {
        let next = match handler_id {
            EV_INCREMENT => self.rt.get(self.count) + 1,
            EV_DECREMENT => self.rt.get(self.count) - 1,
            _ => return,
        };
        self.rt.set(self.count, next);
        self.buf.set_text_i32(self.output_node, next);
    }

    pub fn strings_blob(&self) -> &[u8] {
        &self.strings_blob
    }
}

/// Benchmarks stamping `row_count` rows via `OP_CLONE_N` + numeric text binding, then swapping
/// rows 1 and `row_count - 2` via LIS `reconcile_keyed`.
pub fn run_1000_row_scenario(row_count: usize) -> (usize, usize) {
    let stride = ROW_TPL.stride;
    let mut buf = MutationBuffer::with_capacity(row_count * 3 + 32, 256, 8);
    let mut alloc = NodeAllocator::new();

    buf.reg_template(TPL_ROW as u32, ROW_TPL.html, ROW_TPL.path);
    let first_node = alloc.alloc_range((row_count as u32) * (stride as u32));
    buf.clone_n(
        NODE_ROOT,
        TPL_ROW,
        stride,
        NODE_NULL,
        first_node,
        row_count as u32,
    );

    let mut old_items = Vec::with_capacity(row_count);
    for i in 0..row_count {
        let row_base = first_node + (i as u32) * (stride as u32);
        buf.set_text_i32(row_base, i as i32);
        old_items.push(KeyedNode {
            key: i as u64,
            node_id: row_base,
        });
    }
    let mount_ops = buf.ops().len();
    buf.clear();

    let mut new_items = old_items.clone();
    if row_count >= 4 {
        new_items.swap(1, row_count - 2);
    }
    reconcile_keyed(&mut buf, NODE_ROOT, NODE_NULL, &old_items, &new_items);
    let swap_ops = buf.ops().len();
    (mount_ops, swap_ops)
}

#[cfg(target_arch = "wasm32")]
mod wasm_abi {
    use super::*;
    use core::cell::RefCell;
    use nifra_ui_dom::{VirtualList, VirtualListStrings};

    struct SyncCell<T>(RefCell<T>);
    // SAFETY: `wasm32-unknown-unknown` without atomics is strictly single-threaded.
    unsafe impl<T> Sync for SyncCell<T> {}

    static APP: SyncCell<Option<AppState>> = SyncCell(RefCell::new(None));

    #[no_mangle]
    pub extern "C" fn nifra_mount(initial: i32) {
        *APP.0.borrow_mut() = Some(AppState::new(initial));
    }

    #[no_mangle]
    pub extern "C" fn nifra_dispatch_event(handler_id: u32, _target_node: u32) {
        if let Some(app) = APP.0.borrow_mut().as_mut() {
            app.dispatch(handler_id);
        }
    }

    #[no_mangle]
    pub extern "C" fn nifra_ops_ptr() -> *const u32 {
        APP.0
            .borrow()
            .as_ref()
            .map_or(core::ptr::null(), |a| a.buf.ops_ptr())
    }

    #[no_mangle]
    pub extern "C" fn nifra_ops_len() -> u32 {
        APP.0.borrow().as_ref().map_or(0, |a| a.buf.ops_len())
    }

    #[no_mangle]
    pub extern "C" fn nifra_strs_ptr() -> *const u8 {
        APP.0
            .borrow()
            .as_ref()
            .map_or(core::ptr::null(), |a| a.buf.strs_ptr())
    }

    #[no_mangle]
    pub extern "C" fn nifra_strs_len() -> u32 {
        APP.0
            .borrow()
            .as_ref()
            .map_or(0, |a| a.buf.strs().len() as u32)
    }

    #[no_mangle]
    pub extern "C" fn nifra_f64s_ptr() -> *const f64 {
        APP.0
            .borrow()
            .as_ref()
            .map_or(core::ptr::null(), |a| a.buf.f64s_ptr())
    }

    #[no_mangle]
    pub extern "C" fn nifra_f64s_len() -> u32 {
        APP.0
            .borrow()
            .as_ref()
            .map_or(0, |a| a.buf.f64s().len() as u32)
    }

    #[no_mangle]
    pub extern "C" fn nifra_strings_ptr() -> *const u8 {
        APP.0
            .borrow()
            .as_ref()
            .map_or(core::ptr::null(), |a| a.strings_blob.as_ptr())
    }

    #[no_mangle]
    pub extern "C" fn nifra_strings_len() -> u32 {
        APP.0
            .borrow()
            .as_ref()
            .map_or(0, |a| a.strings_blob.len() as u32)
    }

    #[no_mangle]
    pub extern "C" fn nifra_reset() {
        if let Some(app) = APP.0.borrow_mut().as_mut() {
            app.buf.clear();
        }
    }

    /// CPU-heavy WASM compute + DOM benchmark:
    /// Scans 50,000 structured rows in Rust linear memory, filters by `threshold`,
    /// sorts descending by score, and encodes top 1,000 rows via `OP_CLONE_N` + `OP_SET_TEXT_I32`.
    #[no_mangle]
    pub extern "C" fn nifra_bench_filter_sort_50k(threshold: i32) -> u32 {
        let mut matched: Vec<(u32, i32)> = Vec::with_capacity(25_000);
        for id in 0..50_000u32 {
            // Deterministic pseudo-random score (no RNG crate needed)
            let score = ((id.wrapping_mul(2654435761) >> 16) & 0x7fff) as i32;
            if score >= threshold {
                matched.push((id, score));
            }
        }
        matched.sort_unstable_by_key(|a| core::cmp::Reverse(a.1));
        let top = matched.len().min(1_000);

        let mut app_ref = APP.0.borrow_mut();
        if app_ref.is_none() {
            *app_ref = Some(AppState::new(0));
        }
        let app = app_ref.as_mut().unwrap();
        app.buf.clear();
        app.buf
            .reg_template(TPL_ROW as u32, ROW_TPL.html, ROW_TPL.path);
        app.buf.clone_n(
            NODE_ROOT,
            TPL_ROW,
            ROW_TPL.stride,
            NODE_NULL,
            10,
            top as u32,
        );
        for (i, &(id, score)) in matched[..top].iter().enumerate() {
            let row_base = 10 + (i as u32) * (ROW_TPL.stride as u32);
            app.buf.set_text_i32(row_base + 1, id as i32);
            app.buf.set_text_i32(row_base + 2, score);
        }
        top as u32
    }

    static VL: SyncCell<Option<VirtualList>> = SyncCell(RefCell::new(None));

    /// Mounts a 100,000-row `VirtualList` once in WASM linear memory.
    #[no_mangle]
    pub extern "C" fn nifra_bench_virtual_mount_100k() -> u32 {
        let mut app_ref = APP.0.borrow_mut();
        if app_ref.is_none() {
            *app_ref = Some(AppState::new(0));
        }
        let app = app_ref.as_mut().unwrap();
        app.buf.clear();

        let mut st = StringTable::new();
        let strings = VirtualListStrings {
            style_transform_sid: st.intern("transform"),
            style_height_sid: st.intern("height"),
            aria_rowindex_sid: Some(st.intern("aria-rowindex")),
            aria_rowcount_sid: Some(st.intern("aria-rowcount")),
        };
        app.strings_blob = st.encode_init_blob();
        app.buf
            .reg_template(TPL_ROW as u32, ROW_TPL.html, ROW_TPL.path);

        let mut vl = VirtualList::new(NODE_ROOT, TPL_ROW, ROW_TPL.stride, 36, 720, 4, strings);
        let mut alloc = NodeAllocator::new();
        let range = vl.mount(&mut app.buf, &mut alloc, 100_000, 720, 0, |b, base, idx| {
            b.set_text_i32(base + 1, idx as i32);
            b.set_text_i32(base + 2, (idx * 7) as i32);
        });
        *VL.0.borrow_mut() = Some(vl);
        range.len() as u32
    }

    /// 100,000-row `VirtualList` O(1) scroll step inside WASM linear memory.
    #[no_mangle]
    pub extern "C" fn nifra_bench_virtual_scroll_100k(scroll_top_px: u32) -> u32 {
        let mut app_ref = APP.0.borrow_mut();
        let app = app_ref
            .as_mut()
            .expect("call nifra_bench_virtual_mount_100k first");
        app.buf.clear();

        let mut vl_ref = VL.0.borrow_mut();
        let vl = vl_ref
            .as_mut()
            .expect("call nifra_bench_virtual_mount_100k first");
        let range = vl.update(
            &mut app.buf,
            100_000,
            720,
            scroll_top_px as u64,
            |b, base, idx| {
                b.set_text_i32(base + 1, idx as i32);
                b.set_text_i32(base + 2, (idx * 7) as i32);
            },
        );
        range.len() as u32
    }

    // --- Real Interactive 100,000-Row Market & Telemetry Explorer Webpage ---

    const MARKET_ROW_TPL: TemplateSpec = template! {
        <div class="vrow" role="row">
            <span class="c-id" role="cell">{0}</span>
            <span class="c-sym" role="cell">{1}</span>
            <span class="c-price" role="cell">{2}</span>
            <span class="c-chg" role="cell">{3}</span>
            <span class="c-vol" role="cell">{4}</span>
        </div>
    };

    const SYMBOLS: [&str; 16] = [
        "NVDA", "AAPL", "MSFT", "GOOG", "AMZN", "META", "TSLA", "AMD", "TSM", "AVGO", "NFLX",
        "ORCL", "PLTR", "ARM", "ASML", "INTC",
    ];

    #[derive(Copy, Clone)]
    struct MarketRow {
        id: u32,
        sym: u8,
        price_cents: i32,
        change_bps: i32,
        volume: u32,
    }

    struct MarketApp {
        rows: Vec<MarketRow>,
        view_indices: Vec<u32>,
        sym_sids: [u16; 16],
        vl: VirtualList,
        buf: MutationBuffer,
        strings_blob: Vec<u8>,
        min_price_cents: i32,
        sym_filter: i32,
        sort_col: u32,
        sort_desc: bool,
    }

    static MARKET: SyncCell<Option<MarketApp>> = SyncCell(RefCell::new(None));

    fn format_price(cents: i32, out: &mut [u8; 16]) -> &str {
        let dollars = cents / 100;
        let rem = (cents % 100).abs();
        let mut p = 0usize;
        out[p] = b'$';
        p += 1;
        let mut tmp = [0u8; 10];
        let mut n = dollars.unsigned_abs();
        let mut d = 0usize;
        if n == 0 {
            tmp[d] = b'0';
            d += 1;
        } else {
            while n > 0 {
                tmp[d] = b'0' + (n % 10) as u8;
                n /= 10;
                d += 1;
            }
        }
        for i in (0..d).rev() {
            out[p] = tmp[i];
            p += 1;
        }
        out[p] = b'.';
        out[p + 1] = b'0' + (rem / 10) as u8;
        out[p + 2] = b'0' + (rem % 10) as u8;
        p += 3;
        core::str::from_utf8(&out[..p]).unwrap_or("$0.00")
    }

    fn format_bps(bps: i32, out: &mut [u8; 16]) -> &str {
        let mut p = 0usize;
        out[p] = if bps >= 0 { b'+' } else { b'-' };
        p += 1;
        let abs = bps.abs();
        let whole = abs / 100;
        let frac = abs % 100;
        if whole >= 10 {
            out[p] = b'0' + ((whole / 10) % 10) as u8;
            p += 1;
        }
        out[p] = b'0' + (whole % 10) as u8;
        p += 1;
        out[p] = b'.';
        out[p + 1] = b'0' + (frac / 10) as u8;
        out[p + 2] = b'0' + (frac % 10) as u8;
        out[p + 3] = b'%';
        p += 4;
        core::str::from_utf8(&out[..p]).unwrap_or("+0.00%")
    }

    #[inline]
    fn bind_market_row(buf: &mut MutationBuffer, base: u32, row: &MarketRow, sym_sids: &[u16; 16]) {
        let mut pbuf = [0u8; 16];
        let mut cbuf = [0u8; 16];
        buf.set_text_u32(base + 1, row.id);
        buf.set_text_s(base + 2, sym_sids[row.sym as usize]);
        buf.set_text_d(base + 3, format_price(row.price_cents, &mut pbuf));
        buf.set_text_d(base + 4, format_bps(row.change_bps, &mut cbuf));
        buf.set_text_u32(base + 5, row.volume);
    }

    #[no_mangle]
    pub extern "C" fn nifra_app_init(viewport_h: u32) -> u32 {
        let mut rows = Vec::with_capacity(100_000);
        let mut view_indices = Vec::with_capacity(100_000);
        for id in 0..100_000u32 {
            let h = id.wrapping_mul(2654435761);
            let sym = ((h >> 24) & 15) as u8;
            let price_cents = 1_500 + (((h >> 8) & 0xffff) as i32 % 98_500);
            let change_bps = (((h >> 12) & 0xfff) as i32 % 1_600) - 800;
            let volume = 1_000 + ((h.rotate_left(7)) % 950_000);
            rows.push(MarketRow {
                id: id + 1,
                sym,
                price_cents,
                change_bps,
                volume,
            });
            view_indices.push(id);
        }

        let mut st = StringTable::new();
        let strings = VirtualListStrings {
            style_transform_sid: st.intern("transform"),
            style_height_sid: st.intern("height"),
            aria_rowindex_sid: Some(st.intern("aria-rowindex")),
            aria_rowcount_sid: Some(st.intern("aria-rowcount")),
        };
        let mut sym_sids = [0u16; 16];
        for (i, s) in SYMBOLS.iter().enumerate() {
            sym_sids[i] = st.intern(s);
        }
        let strings_blob = st.encode_init_blob();

        let mut buf = MutationBuffer::with_capacity(1024, 4096, 8);
        buf.reg_template(2, MARKET_ROW_TPL.html, MARKET_ROW_TPL.path);

        let vh = viewport_h.max(360);
        let mut vl = VirtualList::new(NODE_ROOT, 2, MARKET_ROW_TPL.stride, 36, vh, 4, strings);
        let mut alloc = NodeAllocator::new();
        vl.mount(
            &mut buf,
            &mut alloc,
            view_indices.len(),
            vh,
            0,
            |b, base, idx| {
                let r = &rows[view_indices[idx] as usize];
                bind_market_row(b, base, r, &sym_sids);
            },
        );

        let total = view_indices.len() as u32;
        *MARKET.0.borrow_mut() = Some(MarketApp {
            rows,
            view_indices,
            sym_sids,
            vl,
            buf,
            strings_blob,
            min_price_cents: 0,
            sym_filter: -1,
            sort_col: 0,
            sort_desc: false,
        });
        total
    }

    #[no_mangle]
    pub extern "C" fn nifra_app_query(
        min_price_cents: i32,
        sym_filter: i32,
        sort_col: u32,
        sort_desc: u32,
        scroll_top_px: u32,
        viewport_h: u32,
    ) -> u32 {
        let mut m_ref = MARKET.0.borrow_mut();
        let m = m_ref.as_mut().expect("call nifra_app_init first");
        m.min_price_cents = min_price_cents;
        m.sym_filter = sym_filter;
        m.sort_col = sort_col;
        m.sort_desc = sort_desc != 0;

        m.view_indices.clear();
        for (idx, r) in m.rows.iter().enumerate() {
            if r.price_cents >= min_price_cents && (sym_filter < 0 || r.sym as i32 == sym_filter) {
                m.view_indices.push(idx as u32);
            }
        }

        let rows = &m.rows;
        let desc = m.sort_desc;
        match sort_col {
            1 => m.view_indices.sort_unstable_by(|&a, &b| {
                let ord = rows[a as usize]
                    .price_cents
                    .cmp(&rows[b as usize].price_cents);
                if desc {
                    ord.reverse()
                } else {
                    ord
                }
            }),
            2 => m.view_indices.sort_unstable_by(|&a, &b| {
                let ord = rows[a as usize]
                    .change_bps
                    .cmp(&rows[b as usize].change_bps);
                if desc {
                    ord.reverse()
                } else {
                    ord
                }
            }),
            3 => m.view_indices.sort_unstable_by(|&a, &b| {
                let ord = rows[a as usize].volume.cmp(&rows[b as usize].volume);
                if desc {
                    ord.reverse()
                } else {
                    ord
                }
            }),
            _ => {
                if desc {
                    m.view_indices.reverse();
                }
            }
        }

        m.buf.clear();
        m.vl.invalidate();
        let sym_sids = &m.sym_sids;
        let indices = &m.view_indices;
        let total = indices.len();
        m.vl.update(
            &mut m.buf,
            total,
            viewport_h.max(360),
            scroll_top_px as u64,
            |b, base, idx| {
                let r = &rows[indices[idx] as usize];
                bind_market_row(b, base, r, sym_sids);
            },
        );
        total as u32
    }

    #[no_mangle]
    pub extern "C" fn nifra_app_scroll(scroll_top_px: u32, viewport_h: u32) -> u32 {
        let mut m_ref = MARKET.0.borrow_mut();
        let m = m_ref.as_mut().expect("call nifra_app_init first");
        m.buf.clear();
        let rows = &m.rows;
        let sym_sids = &m.sym_sids;
        let indices = &m.view_indices;
        let range = m.vl.update(
            &mut m.buf,
            indices.len(),
            viewport_h.max(360),
            scroll_top_px as u64,
            |b, base, idx| {
                let r = &rows[indices[idx] as usize];
                bind_market_row(b, base, r, sym_sids);
            },
        );
        range.len() as u32
    }

    #[no_mangle]
    pub extern "C" fn nifra_app_tick(frame: u32, scroll_top_px: u32, viewport_h: u32) -> u32 {
        let mut m_ref = MARKET.0.borrow_mut();
        let m = m_ref.as_mut().expect("call nifra_app_init first");
        m.buf.clear();
        let range = m.vl.current_range();
        let mut pbuf = [0u8; 16];
        let mut cbuf = [0u8; 16];
        let mut updated = 0u32;
        for row_idx in range.start..range.end {
            let data_idx = m.view_indices[row_idx] as usize;
            let h = (data_idx as u32).wrapping_add(frame.wrapping_mul(2654435761));
            let delta = ((h >> 20) & 31) as i32 - 15;
            let r = &mut m.rows[data_idx];
            r.price_cents = (r.price_cents + delta).max(100);
            r.change_bps = (r.change_bps + delta).clamp(-2500, 2500);
            r.volume = r.volume.wrapping_add(((h >> 12) & 63) + 1);
            let slot = row_idx % m.vl.pool_size();
            let base = m.vl.slot_base_node(slot);
            m.buf
                .set_text_d(base + 3, format_price(r.price_cents, &mut pbuf));
            m.buf
                .set_text_d(base + 4, format_bps(r.change_bps, &mut cbuf));
            m.buf.set_text_u32(base + 5, r.volume);
            updated += 1;
        }
        let _ = (scroll_top_px, viewport_h);
        updated
    }

    const HEATMAP_CELLS: usize = 200 * 50; // 10,000 cells (10 orders per cell across 100,000 rows)

    static HEATMAP_RGBA: SyncCell<Vec<u8>> = SyncCell(RefCell::new(Vec::new()));

    /// Aggregates all 100,000 market rows into a 200x50 (10,000-cell) RGBA pixel buffer in WASM
    /// linear memory for zero-copy Canvas/WebGPU heatmap rendering.
    #[no_mangle]
    pub extern "C" fn nifra_app_heatmap_update(frame: u32) -> u32 {
        let m_ref = MARKET.0.borrow();
        let m = match m_ref.as_ref() {
            Some(v) => v,
            None => return 0,
        };
        let mut rgba = HEATMAP_RGBA.0.borrow_mut();
        if rgba.len() != HEATMAP_CELLS * 4 {
            rgba.resize(HEATMAP_CELLS * 4, 255);
        }
        let rows = &m.rows;
        let phase = frame.wrapping_mul(17);
        for cell in 0..HEATMAP_CELLS {
            let base = cell * 10;
            let mut sum_bps: i32 = 0;
            let mut sum_vol: u32 = 0;
            for k in 0..10 {
                let r = &rows[base + k];
                let jitter = if frame == 0 {
                    0
                } else {
                    (((base as u32 + k as u32 + phase).wrapping_mul(2654435761) >> 22) as i32) - 512
                };
                sum_bps += r.change_bps + jitter;
                sum_vol += r.volume;
            }
            let avg_bps = sum_bps / 10;
            let intensity = ((avg_bps.abs().min(800) * 215) / 800) as u8;
            let vol_boost = ((sum_vol / 10) >> 15).min(40) as u8;
            let p = cell * 4;
            if avg_bps >= 0 {
                rgba[p] = 14 + (vol_boost >> 1);
                rgba[p + 1] = 42u8.saturating_add(intensity).saturating_add(vol_boost);
                rgba[p + 2] = 68 + (vol_boost >> 1);
                rgba[p + 3] = 255;
            } else {
                rgba[p] = 48u8.saturating_add(intensity).saturating_add(vol_boost);
                rgba[p + 1] = 20 + (vol_boost >> 2);
                rgba[p + 2] = 34 + (vol_boost >> 2);
                rgba[p + 3] = 255;
            }
        }
        HEATMAP_CELLS as u32
    }

    #[no_mangle]
    pub extern "C" fn nifra_app_heatmap_ptr() -> *const u8 {
        HEATMAP_RGBA.0.borrow().as_ptr()
    }

    #[no_mangle]
    pub extern "C" fn nifra_app_heatmap_len() -> u32 {
        HEATMAP_RGBA.0.borrow().len() as u32
    }

    #[no_mangle]
    pub extern "C" fn nifra_app_ops_ptr() -> *const u32 {
        MARKET
            .0
            .borrow()
            .as_ref()
            .map_or(core::ptr::null(), |m| m.buf.ops_ptr())
    }
    #[no_mangle]
    pub extern "C" fn nifra_app_ops_len() -> u32 {
        MARKET.0.borrow().as_ref().map_or(0, |m| m.buf.ops_len())
    }
    #[no_mangle]
    pub extern "C" fn nifra_app_strs_ptr() -> *const u8 {
        MARKET
            .0
            .borrow()
            .as_ref()
            .map_or(core::ptr::null(), |m| m.buf.strs_ptr())
    }
    #[no_mangle]
    pub extern "C" fn nifra_app_strings_ptr() -> *const u8 {
        MARKET
            .0
            .borrow()
            .as_ref()
            .map_or(core::ptr::null(), |m| m.strings_blob.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn nifra_app_strings_len() -> u32 {
        MARKET
            .0
            .borrow()
            .as_ref()
            .map_or(0, |m| m.strings_blob.len() as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn counter_mounts_and_dispatches_increment_and_decrement() {
        let mut app = AppState::new(41);
        assert!(!app.buf.ops().is_empty());
        assert!(app.strings_blob.is_empty());
        app.buf.clear();

        app.dispatch(EV_INCREMENT);
        assert_eq!(app.rt.get(app.count), 42);
        assert_eq!(app.buf.ops().len(), 2); // single OP_SET_TEXT_I32 (header + i32)

        app.buf.clear();
        app.dispatch(EV_DECREMENT);
        assert_eq!(app.rt.get(app.count), 41);
        assert_eq!(app.buf.ops().len(), 2);
    }

    #[test]
    fn bench_1000_rows_clone_n_and_keyed_swap() {
        let (mount_ops, swap_ops) = run_1000_row_scenario(1_000);
        assert!(mount_ops > 2_000);
        assert_eq!(
            swap_ops, 6,
            "LIS swap of 2 rows emits exactly 2 OP_INSERT_BEFORE (6 u32 words)"
        );

        let iters = 500;
        let t0 = Instant::now();
        for _ in 0..iters {
            let _ = run_1000_row_scenario(1_000);
        }
        let elapsed = t0.elapsed();
        let avg_us = elapsed.as_secs_f64() * 1_000_000.0 / (iters as f64);
        println!(
            "[RUST BENCH] 1,000-row OP_CLONE_N + numeric bind + LIS swap: avg = {:.2} us ({} mount u32 words, {} swap u32 words)",
            avg_us, mount_ops, swap_ops
        );
    }
}
