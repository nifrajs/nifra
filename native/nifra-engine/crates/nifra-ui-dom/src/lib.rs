#![no_std]
#![deny(unsafe_op_in_unsafe_fn, clippy::undocumented_unsafe_blocks)]
//! Three-lane binary DOM mutation encoder, string interner, node ID allocator, and LIS keyed
//! reconciler for `@nifrajs/web-rust`.

extern crate alloc;

pub mod buffer;
pub mod nodes;
pub mod opcodes;
pub mod reconcile;
pub mod strings;
pub mod virtual_list;

pub use buffer::MutationBuffer;
pub use nodes::{NodeAllocator, NODE_NULL, NODE_ROOT};
pub use reconcile::{reconcile_keyed, reconcile_keyed_exclusive, KeyedNode};
pub use strings::StringTable;
pub use virtual_list::{compute_virtual_range, VirtualList, VirtualListStrings, VirtualRange};

/// Compile-time static template descriptor emitted by `nifra_ui_macro::template!` / `view!`.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct TemplateSpec {
    /// Static HTML string parsed once into a browser `<template>`.
    pub html: &'static str,
    /// Path-walk bytecode (`PATH_FIRST_CHILD`, `PATH_NEXT_SIBLING`, `PATH_PARENT`, `PATH_SAVE_SLOT`).
    pub path: &'static [u8],
    /// Number of dynamic node slots saved per cloned instance (`stride` for `OP_CLONE_N`).
    pub stride: u16,
    /// Deduplicated static attribute/class/style names used by dynamic bindings.
    pub interned: &'static [&'static str],
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use crate::opcodes::*;
    use alloc::vec;
    use alloc::vec::Vec;

    #[test]
    fn string_table_interns_and_encodes_wire_blob() {
        let mut st = StringTable::new();
        assert_eq!(st.intern(""), 0);
        let c1 = st.intern("class");
        let c2 = st.intern("aria-selected");
        assert_eq!(c1, 1);
        assert_eq!(c2, 2);
        assert_eq!(st.intern("class"), 1); // deduplicated

        let blob = st.encode_init_blob();
        // Decode [u16 len_le, utf8...]
        let mut i = 0;
        let mut decoded = Vec::new();
        while i < blob.len() {
            let len = u16::from_le_bytes([blob[i], blob[i + 1]]) as usize;
            i += 2;
            decoded.push(core::str::from_utf8(&blob[i..i + len]).unwrap());
            i += len;
        }
        assert_eq!(decoded, vec!["class", "aria-selected"]);
    }

    #[test]
    fn mutation_buffer_encodes_three_lanes_accurately() {
        let mut buf = MutationBuffer::new();
        buf.set_text_i32(5, -42);
        buf.set_text_f64(6, 3.25);
        buf.set_text_d(7, "hello");
        buf.clone_n(NODE_ROOT, 2, 3, NODE_NULL, 100, 1000);
        buf.remove(9);

        assert_eq!(buf.f64s(), &[3.25]);
        assert_eq!(buf.strs(), b"hello");

        let ops = buf.ops();
        // OP_SET_TEXT_I32
        assert_eq!(ops[0] & OP_MASK, OP_SET_TEXT_I32);
        assert_eq!(ops[0] >> OP_SHIFT, 5);
        assert_eq!(ops[1] as i32, -42);

        // OP_SET_TEXT_F64
        assert_eq!(ops[2] & OP_MASK, OP_SET_TEXT_F64);
        assert_eq!(ops[2] >> OP_SHIFT, 6);

        // OP_SET_TEXT_D
        assert_eq!(ops[3] & OP_MASK, OP_SET_TEXT_D);
        assert_eq!(ops[3] >> OP_SHIFT, 7);
        assert_eq!(ops[4], 5);

        // OP_CLONE_N
        assert_eq!(ops[5] & OP_MASK, OP_CLONE_N);
        assert_eq!(ops[5] >> OP_SHIFT, NODE_ROOT);
        assert_eq!(ops[6], (2u32 << 16) | 3u32);
        assert_eq!(ops[7], NODE_NULL);
        assert_eq!(ops[8], 100);
        assert_eq!(ops[9], 1000);

        // OP_REMOVE (single word!)
        assert_eq!(ops[10] & OP_MASK, OP_REMOVE);
        assert_eq!(ops[10] >> OP_SHIFT, 9);
        assert_eq!(ops.len(), 11);
    }

    #[test]
    fn reconcile_keyed_swap_rows_emits_minimal_moves() {
        // Simulate swapping row 1 and row 4 in a 6-row list:
        // old: [0, 1, 2, 3, 4, 5] -> new: [0, 4, 2, 3, 1, 5]
        let mk = |keys: &[u32]| -> Vec<KeyedNode<u32>> {
            keys.iter()
                .map(|&k| KeyedNode {
                    key: k,
                    node_id: 10 + k,
                })
                .collect()
        };
        let old = mk(&[0, 1, 2, 3, 4, 5]);
        let new = mk(&[0, 4, 2, 3, 1, 5]);

        let mut buf = MutationBuffer::new();
        reconcile_keyed(&mut buf, NODE_ROOT, NODE_NULL, &old, &new);

        // LIS of [4, 2, 3, 1] is [2, 3] (length 2), so ONLY 2 nodes (4 and 1) should move!
        let mut insert_count = 0;
        let ops = buf.ops();
        let mut p = 0;
        while p < ops.len() {
            let op = ops[p] & OP_MASK;
            assert_eq!(op, OP_INSERT_BEFORE);
            insert_count += 1;
            p += 3;
        }
        assert_eq!(insert_count, 2);
    }

    #[test]
    fn reconcile_keyed_clear_preserves_siblings_and_exclusive_uses_bulk_clear() {
        let old = vec![
            KeyedNode { key: 1, node_id: 2 },
            KeyedNode { key: 2, node_id: 3 },
        ];
        let mut buf = MutationBuffer::new();
        reconcile_keyed(&mut buf, NODE_ROOT, NODE_NULL, &old, &[]);
        assert_eq!(buf.ops().len(), 2);
        assert_eq!(buf.ops()[0], pack_header(2, OP_REMOVE));
        assert_eq!(buf.ops()[1], pack_header(3, OP_REMOVE));

        buf.clear();
        reconcile_keyed_exclusive(&mut buf, NODE_ROOT, NODE_NULL, &old, &[]);
        assert_eq!(buf.ops().len(), 1);
        assert_eq!(buf.ops()[0], pack_header(NODE_ROOT, OP_CLEAR_CHILDREN));
    }

    #[test]
    fn reconcile_keyed_replaces_changed_node_id_for_same_key() {
        let old = vec![KeyedNode { key: 1, node_id: 2 }];
        let new = vec![KeyedNode { key: 1, node_id: 3 }];
        let mut buf = MutationBuffer::new();
        reconcile_keyed(&mut buf, NODE_ROOT, NODE_NULL, &old, &new);
        assert_eq!(buf.ops()[0], pack_header(2, OP_REMOVE));
        assert_eq!(buf.ops()[1], pack_header(NODE_ROOT, OP_INSERT_BEFORE));
        assert_eq!(buf.ops()[2], 3);
        assert_eq!(buf.ops()[3], NODE_NULL);
    }
}
