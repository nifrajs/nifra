//! Dense `u32` DOM node ID allocator with recycling free-list.
//!
//! ID `0` is reserved for `NULL` / no-anchor.
//! ID `1` is reserved for the mounted Nifra root container.

use alloc::vec::Vec;

pub const NODE_NULL: u32 = 0;
pub const NODE_ROOT: u32 = 1;

#[derive(Debug)]
pub struct NodeAllocator {
    next_id: u32,
    free_list: Vec<u32>,
}

impl Default for NodeAllocator {
    fn default() -> Self {
        Self::new()
    }
}

impl NodeAllocator {
    pub fn new() -> Self {
        Self {
            next_id: 2,
            free_list: Vec::new(),
        }
    }

    /// Allocates a single node ID, recycling from the free-list when available.
    #[inline]
    pub fn alloc(&mut self) -> u32 {
        if let Some(id) = self.free_list.pop() {
            id
        } else {
            let id = self.next_id;
            self.next_id += 1;
            id
        }
    }

    /// Allocates `count` contiguous node IDs, returning the starting `base_id`.
    /// Used by `OP_CLONE_1`, `OP_CLONE_N`, and `OP_HYDRATE`.
    #[inline]
    pub fn alloc_range(&mut self, count: u32) -> u32 {
        let base = self.next_id;
        self.next_id += count;
        base
    }

    /// Returns a removed node ID to the free-list for reuse.
    #[inline]
    pub fn free(&mut self, id: u32) {
        if id >= 2 {
            self.free_list.push(id);
        }
    }

    /// Returns a contiguous range of node IDs to the free-list.
    pub fn free_range(&mut self, base: u32, count: u32) {
        for offset in 0..count {
            self.free(base + offset);
        }
    }
}
