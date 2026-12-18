//! Minimal-move keyed list reconciliation using two-ended trimming + Longest Increasing Subsequence.
//!
//! Emits minimal `OP_INSERT_BEFORE` / `OP_REMOVE` / `OP_CLEAR_CHILDREN` opcodes directly into a
//! [`MutationBuffer`] so operations like row swaps, single deletions, and insertions perform the
//! theoretical minimum number of DOM moves.

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use crate::buffer::MutationBuffer;
use crate::nodes::NODE_NULL;

/// A keyed item represented by its stable key and its mounted DOM root `node_id`.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct KeyedNode<K> {
    pub key: K,
    pub node_id: u32,
}

/// Reconciles `old` mounted DOM nodes into the target `new` order inside `parent_id`
/// (before `after_anchor`, or appended if `NODE_NULL`).
///
/// - Any key present in `old` but absent in `new` (or replaced with a different `node_id`)
///   is removed via `OP_REMOVE`, preserving any static siblings inside `parent_id`.
/// - Surviving nodes whose key and `node_id` match and whose relative order forms the
///   Longest Increasing Subsequence stay untouched; only non-LIS or newly created nodes emit
///   `OP_INSERT_BEFORE`.
pub fn reconcile_keyed<K: Ord + Copy>(
    buf: &mut MutationBuffer,
    parent_id: u32,
    after_anchor: u32,
    old: &[KeyedNode<K>],
    new: &[KeyedNode<K>],
) {
    reconcile_keyed_inner(buf, parent_id, after_anchor, old, new, false);
}

/// Like [`reconcile_keyed`], but declares that the keyed list exclusively owns all children of
/// `parent_id`, allowing an O(1) `OP_CLEAR_CHILDREN` when `new` becomes empty.
pub fn reconcile_keyed_exclusive<K: Ord + Copy>(
    buf: &mut MutationBuffer,
    parent_id: u32,
    after_anchor: u32,
    old: &[KeyedNode<K>],
    new: &[KeyedNode<K>],
) {
    reconcile_keyed_inner(buf, parent_id, after_anchor, old, new, true);
}

fn reconcile_keyed_inner<K: Ord + Copy>(
    buf: &mut MutationBuffer,
    parent_id: u32,
    after_anchor: u32,
    old: &[KeyedNode<K>],
    new: &[KeyedNode<K>],
    exclusive_parent: bool,
) {
    if new.is_empty() {
        if !old.is_empty() {
            if exclusive_parent && after_anchor == NODE_NULL {
                buf.clear_children(parent_id);
            } else {
                for item in old {
                    buf.remove(item.node_id);
                }
            }
        }
        return;
    }

    // 1. Common prefix trim (both key and node_id must match).
    let mut start = 0usize;
    let mut old_end = old.len();
    let mut new_end = new.len();

    while start < old_end && start < new_end && old[start] == new[start] {
        start += 1;
    }

    // 2. Common suffix trim (both key and node_id must match).
    while old_end > start && new_end > start && old[old_end - 1] == new[new_end - 1] {
        old_end -= 1;
        new_end -= 1;
    }

    // Fast path: pure insertions.
    if start == old_end {
        let anchor = if new_end < new.len() {
            new[new_end].node_id
        } else {
            after_anchor
        };
        for item in &new[start..new_end] {
            buf.insert_before(parent_id, item.node_id, anchor);
        }
        return;
    }

    // Fast path: pure removals.
    if start == new_end {
        for item in &old[start..old_end] {
            buf.remove(item.node_id);
        }
        return;
    }

    // 3. Map remaining new keys -> local index in `0..remaining_new`.
    const SMALL_STACK_LIMIT: usize = 16;
    let remaining_new = new_end - start;
    let mut stack_sources = [0usize; SMALL_STACK_LIMIT];
    let mut heap_sources: Vec<usize>;
    let sources: &mut [usize] = if remaining_new <= SMALL_STACK_LIMIT {
        &mut stack_sources[..remaining_new]
    } else {
        heap_sources = vec![0usize; remaining_new];
        &mut heap_sources
    };

    let new_index_by_key: Option<BTreeMap<K, usize>> = if remaining_new > SMALL_STACK_LIMIT {
        let mut map = BTreeMap::new();
        for (offset, item) in new[start..new_end].iter().enumerate() {
            map.insert(item.key, offset);
        }
        Some(map)
    } else {
        None
    };

    let new_slice = &new[start..new_end];
    let mut moved = false;
    let mut max_new_idx = 0usize;

    for (old_offset, old_item) in old[start..old_end].iter().enumerate() {
        let found = match new_index_by_key {
            Some(ref map) => map.get(&old_item.key).copied(),
            None => new_slice.iter().rposition(|n| n.key == old_item.key),
        };
        if let Some(new_offset) = found {
            if old_item.node_id == new_slice[new_offset].node_id {
                sources[new_offset] = start + old_offset + 1;
                if new_offset < max_new_idx {
                    moved = true;
                } else {
                    max_new_idx = new_offset;
                }
            } else {
                // Surviving key with a replaced node_id: remove old node and let step 5 insert new.
                buf.remove(old_item.node_id);
            }
        } else {
            buf.remove(old_item.node_id);
        }
    }

    // 4. Compute LIS over surviving nodes if any relative order changed.
    let lis = if moved {
        longest_increasing_subsequence(sources)
    } else {
        Vec::new()
    };

    // 5. Walk backwards so every `insert_before` uses an already-positioned anchor.
    let mut lis_idx = lis.len();
    for offset in (0..remaining_new).rev() {
        let anchor = if start + offset + 1 < new.len() {
            new[start + offset + 1].node_id
        } else {
            after_anchor
        };

        if sources[offset] == 0 {
            // Newly mounted node.
            buf.insert_before(parent_id, new[start + offset].node_id, anchor);
        } else if moved {
            if lis_idx > 0 && lis[lis_idx - 1] == offset {
                lis_idx -= 1;
            } else {
                buf.insert_before(parent_id, new[start + offset].node_id, anchor);
            }
        }
    }
}

/// Computes indices of the Longest Increasing Subsequence of non-zero elements in `seq`.
fn longest_increasing_subsequence(seq: &[usize]) -> Vec<usize> {
    let n = seq.len();
    let mut tails: Vec<usize> = Vec::new();
    let mut prev = vec![usize::MAX; n];

    for (i, &val) in seq.iter().enumerate() {
        if val == 0 {
            continue;
        }
        // Binary search for first tail >= val.
        let mut lo = 0usize;
        let mut hi = tails.len();
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if seq[tails[mid]] < val {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo > 0 {
            prev[i] = tails[lo - 1];
        }
        if lo == tails.len() {
            tails.push(i);
        } else {
            tails[lo] = i;
        }
    }

    let mut result = vec![0usize; tails.len()];
    if let Some(&last) = tails.last() {
        let mut cur = last;
        for pos in (0..tails.len()).rev() {
            result[pos] = cur;
            cur = prev[cur];
        }
    }
    result
}
