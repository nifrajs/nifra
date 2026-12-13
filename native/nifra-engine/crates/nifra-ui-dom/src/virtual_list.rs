//! O(1) Virtualized List & DOM-node recycling pool for `@nifrajs/web-rust`.
//!
//! Holds 100,000+ rows in Rust linear memory while mounting only the visible viewport window
//! (plus overscan) into the real HTML DOM. On scroll:
//! - Emits **zero** DOM creation/destruction opcodes (reuses a fixed `OP_CLONE_N` slot pool).
//! - Moves recycled rows with GPU-composited `transform: translateY(<y>px)` (zero layout reflow).
//! - Updates `aria-rowindex` (1-based) and `aria-rowcount` so screen readers navigate all 100k
//!   rows natively despite only ~30–50 DOM nodes existing in the document.

use alloc::format;
use alloc::vec;
use alloc::vec::Vec;

use crate::buffer::MutationBuffer;
use crate::nodes::{NodeAllocator, NODE_NULL};

/// Visible index window `[start, end)` computed in O(1) from scroll geometry.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct VirtualRange {
    pub start: usize,
    pub end: usize,
    pub total_height_px: u64,
    pub offset_top_px: u64,
}

impl VirtualRange {
    #[inline]
    pub const fn len(&self) -> usize {
        self.end.saturating_sub(self.start)
    }

    #[inline]
    pub const fn is_empty(&self) -> bool {
        self.start >= self.end
    }
}

/// Computes the visible `[start, end)` range with `overscan` in O(1) integer math.
#[inline]
pub fn compute_virtual_range(
    total_items: usize,
    row_height_px: u32,
    viewport_height_px: u32,
    scroll_top_px: u64,
    overscan: usize,
) -> VirtualRange {
    if total_items == 0 || row_height_px == 0 {
        return VirtualRange {
            start: 0,
            end: 0,
            total_height_px: 0,
            offset_top_px: 0,
        };
    }

    let rh = row_height_px as u64;
    let total_height_px = (total_items as u64).saturating_mul(rh);
    let visible_count = ((viewport_height_px as u64).saturating_add(rh - 1) / rh) as usize + 1;
    let first_visible = (scroll_top_px / rh) as usize;
    let start = first_visible.saturating_sub(overscan).min(total_items);
    let end = first_visible
        .saturating_add(visible_count)
        .saturating_add(overscan)
        .min(total_items);

    VirtualRange {
        start,
        end,
        total_height_px,
        offset_top_px: (start as u64).saturating_mul(rh),
    }
}

/// Interned string IDs used by [`VirtualList`] for zero-allocation style & ARIA updates.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct VirtualListStrings {
    /// Interned `"transform"` CSS property ID.
    pub style_transform_sid: u16,
    /// Interned `"height"` CSS property ID (applied to the spacer/container).
    pub style_height_sid: u16,
    /// Optional interned `"aria-rowindex"` attribute ID (1-based row number for screen readers).
    pub aria_rowindex_sid: Option<u16>,
    /// Optional interned `"aria-rowcount"` attribute ID (total row count on the container).
    pub aria_rowcount_sid: Option<u16>,
}

/// Fixed-size DOM slot pool backing a 100k+ item virtualized list.
///
/// Each pool slot `s in 0..pool_size` owns `stride` consecutive node IDs starting at
/// `base_node_id + s * stride`, where slot offset `0` is the row root element (`<tr>` / `<li>`).
pub struct VirtualList {
    container_id: u32,
    tpl_id: u16,
    stride: u16,
    row_height_px: u32,
    overscan: usize,
    strings: VirtualListStrings,
    pool_size: usize,
    base_node_id: u32,
    mounted: bool,
    total_items: Option<usize>,
    last_range: VirtualRange,
    /// Tracks which logical row index is currently bound to each physical DOM pool slot.
    slot_row: Vec<usize>,
}

impl VirtualList {
    pub fn new(
        container_id: u32,
        tpl_id: u16,
        stride: u16,
        row_height_px: u32,
        viewport_height_px: u32,
        overscan: usize,
        strings: VirtualListStrings,
    ) -> Self {
        let rh = row_height_px.max(1) as usize;
        let visible = (viewport_height_px as usize).div_ceil(rh) + 1;
        let pool_size = visible + overscan.saturating_mul(2);
        Self {
            container_id,
            tpl_id,
            stride: stride.max(1),
            row_height_px: row_height_px.max(1),
            overscan,
            strings,
            pool_size,
            base_node_id: 0,
            mounted: false,
            total_items: None,
            last_range: VirtualRange {
                start: 0,
                end: 0,
                total_height_px: 0,
                offset_top_px: 0,
            },
            slot_row: vec![usize::MAX; pool_size],
        }
    }

    #[inline]
    pub const fn pool_size(&self) -> usize {
        self.pool_size
    }

    #[inline]
    pub const fn current_range(&self) -> VirtualRange {
        self.last_range
    }

    #[inline]
    pub fn slot_base_node(&self, slot: usize) -> u32 {
        self.base_node_id + (slot as u32) * (self.stride as u32)
    }

    /// Marks all pool slots dirty so the next [`Self::update`] re-binds every visible row
    /// (for example after filtering, sorting, or mutating the underlying dataset).
    pub fn invalidate(&mut self) {
        self.slot_row.fill(usize::MAX);
    }

    /// Mounts the fixed DOM pool once via `OP_CLONE_N`, then binds only the initial visible window.
    pub fn mount<F>(
        &mut self,
        buf: &mut MutationBuffer,
        alloc: &mut NodeAllocator,
        total_items: usize,
        viewport_height_px: u32,
        scroll_top_px: u64,
        bind_row: F,
    ) -> VirtualRange
    where
        F: FnMut(&mut MutationBuffer, u32, usize),
    {
        if !self.mounted {
            let rh = self.row_height_px as usize;
            let needed =
                (viewport_height_px as usize).div_ceil(rh) + 1 + self.overscan.saturating_mul(2);
            if needed > self.pool_size {
                self.pool_size = needed;
                self.slot_row.resize(needed, usize::MAX);
            }
            let total_nodes = (self.pool_size as u32) * (self.stride as u32);
            self.base_node_id = alloc.alloc_range(total_nodes);
            buf.clone_n(
                self.container_id,
                self.tpl_id,
                self.stride,
                NODE_NULL,
                self.base_node_id,
                self.pool_size as u32,
            );
            self.mounted = true;
        }
        self.total_items = None; // force container height + aria-rowcount update even for 0 items
        self.update(
            buf,
            total_items,
            viewport_height_px,
            scroll_top_px,
            bind_row,
        )
    }

    /// Updates the visible window on scroll or data-length change.
    ///
    /// Only newly visible rows invoke `bind_row`; rows already mounted in their recycled slot
    /// emit **zero** opcodes.
    pub fn update<F>(
        &mut self,
        buf: &mut MutationBuffer,
        total_items: usize,
        viewport_height_px: u32,
        scroll_top_px: u64,
        mut bind_row: F,
    ) -> VirtualRange
    where
        F: FnMut(&mut MutationBuffer, u32, usize),
    {
        let mut range = compute_virtual_range(
            total_items,
            self.row_height_px,
            viewport_height_px,
            scroll_top_px,
            self.overscan,
        );
        // Never bind more rows than the fixed DOM pool can represent without modulo collisions.
        if range.len() > self.pool_size {
            range.end = range.start.saturating_add(self.pool_size).min(total_items);
        }

        if self.total_items != Some(total_items) {
            self.total_items = Some(total_items);
            let h = format!("{}px", range.total_height_px);
            buf.set_style_d(self.container_id, self.strings.style_height_sid, &h);
            if let Some(rc_sid) = self.strings.aria_rowcount_sid {
                let rc = format!("{total_items}");
                buf.set_attr_d(self.container_id, rc_sid, &rc);
            }
        }

        let all_bound = if range.is_empty() {
            self.slot_row.iter().all(|&r| r == usize::MAX)
        } else {
            (range.start..range.end)
                .all(|row_idx| self.slot_row[row_idx % self.pool_size] == row_idx)
        };
        if range == self.last_range && all_bound {
            return range;
        }

        let rh = self.row_height_px as u64;
        let visible_len = range.len();
        for row_idx in range.start..range.end {
            let slot = row_idx % self.pool_size;
            if self.slot_row[slot] == row_idx {
                continue;
            }
            let row_base = self.slot_base_node(slot);
            let y_px = (row_idx as u64).saturating_mul(rh);
            let tf = format!("translateY({y_px}px)");
            buf.set_style_d(row_base, self.strings.style_transform_sid, &tf);
            if let Some(ri_sid) = self.strings.aria_rowindex_sid {
                let ri = format!("{}", row_idx + 1);
                buf.set_attr_d(row_base, ri_sid, &ri);
            }
            bind_row(buf, row_base, row_idx);
            // Commit the slot only after bind_row succeeds so panics remain retryable.
            self.slot_row[slot] = row_idx;
        }

        if visible_len < self.pool_size {
            for slot in 0..self.pool_size {
                let assigned = self.slot_row[slot];
                if assigned < range.start || assigned >= range.end {
                    let row_base = self.slot_base_node(slot);
                    buf.set_style_d(
                        row_base,
                        self.strings.style_transform_sid,
                        "translateY(-9999px)",
                    );
                    self.slot_row[slot] = usize::MAX;
                }
            }
        }

        self.last_range = range;
        range
    }
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use crate::nodes::NODE_ROOT;
    use crate::strings::StringTable;
    use std::time::Instant;

    #[test]
    fn virtual_list_mounts_fixed_pool_and_recycles_on_100k_scroll() {
        let mut st = StringTable::new();
        let strings = VirtualListStrings {
            style_transform_sid: st.intern("transform"),
            style_height_sid: st.intern("height"),
            aria_rowindex_sid: Some(st.intern("aria-rowindex")),
            aria_rowcount_sid: Some(st.intern("aria-rowcount")),
        };

        // 100,000 rows, 36px each, 720px viewport (20 visible) + 4 overscan each side = 29 pool nodes.
        let mut vl = VirtualList::new(NODE_ROOT, 0, 3, 36, 720, 4, strings);
        assert_eq!(vl.pool_size(), 29);

        let mut buf = MutationBuffer::new();
        let mut alloc = NodeAllocator::new();
        let mut bound_count = 0usize;

        let r0 = vl.mount(&mut buf, &mut alloc, 100_000, 720, 0, |b, base, idx| {
            b.set_text_i32(base + 1, idx as i32);
            bound_count += 1;
        });
        assert_eq!(r0.start, 0);
        assert_eq!(r0.end, 25); // 20 + 1 + 4
        assert_eq!(r0.total_height_px, 3_600_000);
        assert_eq!(bound_count, 25);

        // Scrolling by 0px emits ZERO opcodes!
        buf.clear();
        bound_count = 0;
        let r_same = vl.update(&mut buf, 100_000, 720, 0, |b, base, idx| {
            b.set_text_i32(base + 1, idx as i32);
            bound_count += 1;
        });
        assert_eq!(r_same, r0);
        assert_eq!(bound_count, 0);
        assert!(buf.is_empty());

        // Scroll down by 2 rows (72px): ONLY the 2 newly entered rows bind!
        buf.clear();
        let r_step = vl.update(&mut buf, 100_000, 720, 72, |b, base, idx| {
            b.set_text_i32(base + 1, idx as i32);
            bound_count += 1;
        });
        assert_eq!(r_step.start, 0);
        assert_eq!(r_step.end, 27);
        assert_eq!(bound_count, 2);

        // Jump straight to row 50,000 (1,800,000px): recycles pool without allocating a single DOM node.
        let t0 = Instant::now();
        for step in 0..500u64 {
            buf.clear();
            let _ = vl.update(
                &mut buf,
                100_000,
                720,
                1_800_000 + step * 36,
                |b, base, idx| {
                    b.set_text_i32(base + 1, idx as i32);
                },
            );
        }
        let avg_us = t0.elapsed().as_secs_f64() * 1_000_000.0 / 500.0;
        assert!(avg_us < 500.0);
    }
}
