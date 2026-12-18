#![no_std]
#![deny(unsafe_op_in_unsafe_fn, clippy::undocumented_unsafe_blocks)]
//! Push-pull fine-grained reactive signal arena for `@nifrajs/web-rust`.
//!
//! Design goals:
//! - `#![no_std]` + `alloc` with zero external dependencies for minimal WASM bundle size.
//! - `Copy` handles (`Signal<T>`, `Memo<T>`, `EffectId`, `OwnerId`) backed by flat arena slabs so
//!   closures never fight Rust's borrow checker.
//! - Intrusive doubly-linked `Link` slab for dependency edges (zero `Vec` allocation per edge).
//! - Glitch-free push-pull diamond propagation (`CLEAN` / `CHECK` / `DIRTY`) with `PartialEq`
//!   short-circuiting on memos.
//! - Hierarchical `Owner` scopes with O(owned) disposal and cleanup hooks.

extern crate alloc;

use alloc::boxed::Box;
use alloc::vec::Vec;
use core::any::Any;
use core::marker::PhantomData;

const NONE: u32 = u32::MAX;

const FLAG_CLEAN: u8 = 0;
const FLAG_CHECK: u8 = 1 << 0;
const FLAG_DIRTY: u8 = 1 << 1;
const FLAG_DISPOSED: u8 = 1 << 2;
const FLAG_QUEUED: u8 = 1 << 3;
const FLAG_RUNNING: u8 = 1 << 4;

/// Copyable handle to a reactive source value stored in a [`Runtime`].
pub struct Signal<T: 'static> {
    id: u32,
    _marker: PhantomData<fn() -> T>,
}

impl<T: 'static> Copy for Signal<T> {}
impl<T: 'static> Clone for Signal<T> {
    fn clone(&self) -> Self {
        *self
    }
}
impl<T: 'static> core::fmt::Debug for Signal<T> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_tuple("Signal").field(&self.id).finish()
    }
}
impl<T: 'static> PartialEq for Signal<T> {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}
impl<T: 'static> Eq for Signal<T> {}

/// Copyable handle to a lazily-evaluated, memoized derived value.
pub struct Memo<T: 'static> {
    id: u32,
    _marker: PhantomData<fn() -> T>,
}

impl<T: 'static> Copy for Memo<T> {}
impl<T: 'static> Clone for Memo<T> {
    fn clone(&self) -> Self {
        *self
    }
}
impl<T: 'static> core::fmt::Debug for Memo<T> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_tuple("Memo").field(&self.id).finish()
    }
}
impl<T: 'static> PartialEq for Memo<T> {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}
impl<T: 'static> Eq for Memo<T> {}

/// Copyable handle to a reactive side effect.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct EffectId(u32);

/// Copyable handle to a hierarchical ownership scope.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct OwnerId(u32);

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum NodeKind {
    Signal,
    Memo,
    Effect,
}

/// Intrusive doubly-linked dependency edge between `dep` (Signal/Memo) and `sub` (Memo/Effect).
struct Link {
    dep: u32,
    sub: u32,
    /// Snapshot of `dep.version` when this edge was last observed.
    dep_version: u64,
    next_sub: u32,
    prev_sub: u32,
    next_dep: u32,
    prev_dep: u32,
}

type ComputeFn = Box<dyn FnMut(&mut Runtime) -> bool>;
type EffectFn = Box<dyn FnMut(&mut Runtime)>;
type CleanupFn = Box<dyn FnOnce()>;

struct Node {
    kind: NodeKind,
    flags: u8,
    version: u64,
    /// Head of intrusive list of subscribers (`Link` indices via `next_sub`).
    subs_head: u32,
    /// Head of intrusive list of dependencies (`Link` indices via `next_dep`).
    deps_head: u32,
    /// Stored value for `Signal<T>` or `Memo<T>`.
    value: Option<Box<dyn Any>>,
    /// Recompute closure for `Memo<T>` returning `true` if value changed.
    compute: Option<ComputeFn>,
    /// Side-effect closure for `Effect`.
    effect: Option<EffectFn>,
}

struct Owner {
    parent: u32,
    children: Vec<u32>,
    nodes: Vec<u32>,
    cleanups: Vec<CleanupFn>,
    disposed: bool,
}

/// Self-contained fine-grained reactive graph.
pub struct Runtime {
    nodes: Vec<Node>,
    free_nodes: Vec<u32>,
    links: Vec<Link>,
    free_links: Vec<u32>,
    owners: Vec<Owner>,
    free_owners: Vec<u32>,
    current_owner: u32,
    /// Stack of currently-tracking subscriber node IDs (Memo or Effect).
    observer_stack: Vec<u32>,
    /// Batch nesting depth; effects flush when this returns to 0.
    batch_depth: u32,
    /// Queue of effect node IDs awaiting flush.
    effect_queue: Vec<u32>,
}

impl Default for Runtime {
    fn default() -> Self {
        Self::new()
    }
}

impl Runtime {
    /// Creates a new reactive runtime with a root owner (`OwnerId(0)`).
    pub fn new() -> Self {
        let mut rt = Self {
            nodes: Vec::new(),
            free_nodes: Vec::new(),
            links: Vec::new(),
            free_links: Vec::new(),
            owners: Vec::new(),
            free_owners: Vec::new(),
            current_owner: 0,
            observer_stack: Vec::new(),
            batch_depth: 0,
            effect_queue: Vec::new(),
        };
        rt.owners.push(Owner {
            parent: NONE,
            children: Vec::new(),
            nodes: Vec::new(),
            cleanups: Vec::new(),
            disposed: false,
        });
        rt
    }

    /// Returns the root owner handle.
    pub fn root_owner(&self) -> OwnerId {
        OwnerId(0)
    }

    /// Returns the currently active owner handle.
    pub fn current_owner(&self) -> OwnerId {
        OwnerId(self.current_owner)
    }

    /// Creates a child ownership scope under the current owner and runs `f` within it.
    pub fn create_owner<R>(&mut self, f: impl FnOnce(&mut Self, OwnerId) -> R) -> (OwnerId, R) {
        let parent = self.current_owner;
        let owner_id = if let Some(reused) = self.free_owners.pop() {
            let slot = &mut self.owners[reused as usize];
            slot.parent = parent;
            slot.children.clear();
            slot.nodes.clear();
            slot.cleanups.clear();
            slot.disposed = false;
            reused
        } else {
            let id = self.owners.len() as u32;
            self.owners.push(Owner {
                parent,
                children: Vec::new(),
                nodes: Vec::new(),
                cleanups: Vec::new(),
                disposed: false,
            });
            id
        };
        if parent != NONE {
            self.owners[parent as usize].children.push(owner_id);
        }
        let prev = self.current_owner;
        self.current_owner = owner_id;
        let result = f(self, OwnerId(owner_id));
        self.current_owner = prev;
        (OwnerId(owner_id), result)
    }

    /// Registers a cleanup callback on the current owner, executed when that owner is disposed.
    pub fn on_cleanup(&mut self, f: impl FnOnce() + 'static) {
        let idx = self.current_owner as usize;
        if idx < self.owners.len() && !self.owners[idx].disposed {
            self.owners[idx].cleanups.push(Box::new(f));
        }
    }

    /// Disposes `owner` and all of its descendant owners, unlinking every owned reactive node
    /// and running registered cleanup callbacks in reverse order.
    pub fn dispose_owner(&mut self, owner: OwnerId) {
        let idx = owner.0 as usize;
        if idx >= self.owners.len() || self.owners[idx].disposed {
            return;
        }
        self.owners[idx].disposed = true;

        // Dispose children first (depth-first post-order).
        let children = core::mem::take(&mut self.owners[idx].children);
        for child in children {
            self.dispose_owner(OwnerId(child));
        }

        // Run cleanups in LIFO order.
        let cleanups = core::mem::take(&mut self.owners[idx].cleanups);
        for cleanup in cleanups.into_iter().rev() {
            cleanup();
        }

        // Unlink and recycle all owned nodes.
        let owned_nodes = core::mem::take(&mut self.owners[idx].nodes);
        for node_id in owned_nodes {
            self.dispose_node(node_id);
        }

        let parent = self.owners[idx].parent;
        if parent != NONE && (parent as usize) < self.owners.len() {
            let parent_owner = &mut self.owners[parent as usize];
            // When the parent itself is being disposed, its `children` list was already taken;
            // skipping `retain` turns subtree disposal from O(N^2) into O(N).
            if !parent_owner.disposed {
                parent_owner.children.retain(|&c| c != owner.0);
            }
        }
        if owner.0 != 0 {
            self.free_owners.push(owner.0);
        }
    }

    /// Creates a new reactive signal initialized with `value`.
    pub fn create_signal<T: 'static>(&mut self, value: T) -> Signal<T> {
        let id = self.alloc_node(Node {
            kind: NodeKind::Signal,
            flags: FLAG_CLEAN,
            version: 0,
            subs_head: NONE,
            deps_head: NONE,
            value: Some(Box::new(value)),
            compute: None,
            effect: None,
        });
        Signal {
            id,
            _marker: PhantomData,
        }
    }

    /// Reads a signal's current value by cloning it and tracks it as a dependency if inside a
    /// `Memo` or `Effect`.
    pub fn get<T: Clone + 'static>(&mut self, signal: Signal<T>) -> T {
        self.track(signal.id);
        self.get_untracked(signal)
    }

    /// Reads a signal's current value without tracking a dependency.
    #[allow(clippy::expect_used)]
    pub fn get_untracked<T: Clone + 'static>(&self, signal: Signal<T>) -> T {
        self.nodes[signal.id as usize]
            .value
            .as_ref()
            .and_then(|v| v.downcast_ref::<T>())
            // nifra-allow(noUnwrapOrExpectInProd): Signal<T> PhantomData guarantees stored Any matches T
            .expect("signal value missing or wrong type")
            .clone()
    }

    /// Sets a signal's value unconditionally, propagating dirty flags and flushing effects
    /// (unless inside a [`Runtime::batch`]).
    pub fn set<T: 'static>(&mut self, signal: Signal<T>, value: T) {
        let node = &mut self.nodes[signal.id as usize];
        if (node.flags & FLAG_DISPOSED) != 0 {
            return;
        }
        node.value = Some(Box::new(value));
        node.version = node.version.wrapping_add(1);
        self.propagate(signal.id);
        if self.batch_depth == 0 {
            self.flush_effects();
        }
    }

    /// Sets a signal's value only if it differs from the current value (`PartialEq`).
    /// Returns `true` if the signal changed.
    pub fn set_if_changed<T: PartialEq + 'static>(&mut self, signal: Signal<T>, value: T) -> bool {
        let unchanged = self.nodes[signal.id as usize]
            .value
            .as_ref()
            .and_then(|v| v.downcast_ref::<T>())
            .is_some_and(|cur| *cur == value);
        if unchanged {
            return false;
        }
        self.set(signal, value);
        true
    }

    /// Mutates a signal in place via `f` and notifies subscribers.
    pub fn update<T: 'static>(&mut self, signal: Signal<T>, f: impl FnOnce(&mut T)) {
        let node = &mut self.nodes[signal.id as usize];
        if (node.flags & FLAG_DISPOSED) != 0 {
            return;
        }
        if let Some(val) = node.value.as_mut().and_then(|v| v.downcast_mut::<T>()) {
            f(val);
        }
        node.version = node.version.wrapping_add(1);
        self.propagate(signal.id);
        if self.batch_depth == 0 {
            self.flush_effects();
        }
    }

    /// Creates a lazily-evaluated memoized computation.
    ///
    /// Downstream subscribers only re-run when the computed value actually changes (`PartialEq`).
    pub fn create_memo<T: PartialEq + Clone + 'static>(
        &mut self,
        mut f: impl FnMut(&mut Self) -> T + 'static,
    ) -> Memo<T> {
        let id = self.alloc_node(Node {
            kind: NodeKind::Memo,
            flags: FLAG_DIRTY,
            version: 0,
            subs_head: NONE,
            deps_head: NONE,
            value: None,
            compute: None,
            effect: None,
        });

        let compute: ComputeFn = Box::new(move |rt: &mut Runtime| {
            let next = f(rt);
            let node = &mut rt.nodes[id as usize];
            if (node.flags & FLAG_DISPOSED) != 0 {
                return false;
            }
            let changed = match node.value.as_ref().and_then(|v| v.downcast_ref::<T>()) {
                Some(prev) => *prev != next,
                None => true,
            };
            if changed {
                node.value = Some(Box::new(next));
                node.version = node.version.wrapping_add(1);
            }
            changed
        });
        self.nodes[id as usize].compute = Some(compute);

        Memo {
            id,
            _marker: PhantomData,
        }
    }

    /// Reads a memo's value, recomputing lazily if dirty or if any upstream dependency changed.
    #[allow(clippy::expect_used)]
    pub fn get_memo<T: Clone + 'static>(&mut self, memo: Memo<T>) -> T {
        self.update_if_necessary(memo.id);
        self.track(memo.id);
        self.nodes[memo.id as usize]
            .value
            .as_ref()
            .and_then(|v| v.downcast_ref::<T>())
            // nifra-allow(noUnwrapOrExpectInProd): Memo<T> PhantomData guarantees stored Any matches T
            .expect("memo value missing or wrong type")
            .clone()
    }

    /// Creates a reactive effect that runs immediately and re-runs whenever its tracked
    /// dependencies change.
    pub fn create_effect(&mut self, f: impl FnMut(&mut Self) + 'static) -> EffectId {
        let id = self.alloc_node(Node {
            kind: NodeKind::Effect,
            flags: FLAG_DIRTY,
            version: 0,
            subs_head: NONE,
            deps_head: NONE,
            value: None,
            compute: None,
            effect: Some(Box::new(f)),
        });
        self.run_effect(id);
        if self.batch_depth == 0 {
            self.flush_effects();
        }
        EffectId(id)
    }

    /// Batches multiple signal updates so effects flush only once after `f` completes.
    pub fn batch<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> R {
        self.batch_depth += 1;
        let result = f(self);
        self.batch_depth -= 1;
        if self.batch_depth == 0 {
            self.flush_effects();
        }
        result
    }

    /// Runs `f` without tracking any signal or memo reads as dependencies.
    pub fn untrack<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> R {
        self.observer_stack.push(NONE);
        let result = f(self);
        self.observer_stack.pop();
        result
    }

    /// Returns the number of live dependency links currently in the intrusive slab (useful for
    /// leak checks and tests).
    pub fn active_link_count(&self) -> usize {
        self.links.len() - self.free_links.len()
    }

    // -------------------------------------------------------------------------
    // Internal graph machinery
    // -------------------------------------------------------------------------

    fn alloc_node(&mut self, node: Node) -> u32 {
        let id = if let Some(reused) = self.free_nodes.pop() {
            self.nodes[reused as usize] = node;
            reused
        } else {
            let id = self.nodes.len() as u32;
            self.nodes.push(node);
            id
        };
        let owner_idx = self.current_owner as usize;
        if owner_idx < self.owners.len() && !self.owners[owner_idx].disposed {
            self.owners[owner_idx].nodes.push(id);
        }
        id
    }

    fn dispose_node(&mut self, id: u32) {
        if (self.nodes[id as usize].flags & FLAG_DISPOSED) != 0 {
            return;
        }
        self.clear_deps(id);
        self.clear_subs(id);
        let node = &mut self.nodes[id as usize];
        let running = node.flags & FLAG_RUNNING;
        node.flags = FLAG_DISPOSED | running;
        node.value = None;
        node.compute = None;
        node.effect = None;
        if running == 0 {
            self.free_nodes.push(id);
        }
    }

    fn track(&mut self, dep_id: u32) {
        let sub_id = match self.observer_stack.last().copied() {
            Some(id) if id != NONE => id,
            _ => return,
        };
        if dep_id == sub_id {
            return;
        }
        let dep_version = self.nodes[dep_id as usize].version;

        // Avoid duplicate edges for the same (dep, sub) pair within a single evaluation.
        let mut cur = self.nodes[sub_id as usize].deps_head;
        while cur != NONE {
            let link = &mut self.links[cur as usize];
            if link.dep == dep_id {
                link.dep_version = dep_version;
                return;
            }
            cur = link.next_dep;
        }

        let old_subs_head = self.nodes[dep_id as usize].subs_head;
        let old_deps_head = self.nodes[sub_id as usize].deps_head;

        let link_data = Link {
            dep: dep_id,
            sub: sub_id,
            dep_version,
            next_sub: old_subs_head,
            prev_sub: NONE,
            next_dep: old_deps_head,
            prev_dep: NONE,
        };

        let link_id = if let Some(reused) = self.free_links.pop() {
            self.links[reused as usize] = link_data;
            reused
        } else {
            let id = self.links.len() as u32;
            self.links.push(link_data);
            id
        };

        if old_subs_head != NONE {
            self.links[old_subs_head as usize].prev_sub = link_id;
        }
        self.nodes[dep_id as usize].subs_head = link_id;

        if old_deps_head != NONE {
            self.links[old_deps_head as usize].prev_dep = link_id;
        }
        self.nodes[sub_id as usize].deps_head = link_id;
    }

    fn clear_deps(&mut self, sub_id: u32) {
        let mut cur = self.nodes[sub_id as usize].deps_head;
        self.nodes[sub_id as usize].deps_head = NONE;
        while cur != NONE {
            let (dep_id, next_dep, prev_sub, next_sub) = {
                let l = &self.links[cur as usize];
                (l.dep, l.next_dep, l.prev_sub, l.next_sub)
            };
            // Unlink from dep's subscriber list.
            if prev_sub != NONE {
                self.links[prev_sub as usize].next_sub = next_sub;
            } else {
                self.nodes[dep_id as usize].subs_head = next_sub;
            }
            if next_sub != NONE {
                self.links[next_sub as usize].prev_sub = prev_sub;
            }
            self.free_links.push(cur);
            cur = next_dep;
        }
    }

    fn clear_subs(&mut self, dep_id: u32) {
        let mut cur = self.nodes[dep_id as usize].subs_head;
        self.nodes[dep_id as usize].subs_head = NONE;
        while cur != NONE {
            let (sub_id, next_sub, prev_dep, next_dep) = {
                let l = &self.links[cur as usize];
                (l.sub, l.next_sub, l.prev_dep, l.next_dep)
            };
            // Unlink from sub's dependency list.
            if prev_dep != NONE {
                self.links[prev_dep as usize].next_dep = next_dep;
            } else {
                self.nodes[sub_id as usize].deps_head = next_dep;
            }
            if next_dep != NONE {
                self.links[next_dep as usize].prev_dep = prev_dep;
            }
            self.free_links.push(cur);
            cur = next_sub;
        }
    }

    /// Push phase: marks direct subscribers `DIRTY` and transitive subscribers `CHECK`,
    /// enqueueing any reached effects once.
    fn propagate(&mut self, source_id: u32) {
        // Stack holds `(node_id, mark_flag)` where direct children of a changed source get
        // `FLAG_DIRTY` and deeper descendants get `FLAG_CHECK`.
        let mut stack: Vec<(u32, u8)> = Vec::new();
        let mut link = self.nodes[source_id as usize].subs_head;
        while link != NONE {
            let sub = self.links[link as usize].sub;
            stack.push((sub, FLAG_DIRTY));
            link = self.links[link as usize].next_sub;
        }

        while let Some((node_id, mark)) = stack.pop() {
            let node = &mut self.nodes[node_id as usize];
            if (node.flags & FLAG_DISPOSED) != 0 {
                continue;
            }
            let prev_flags = node.flags;
            let already_marked = (prev_flags & (FLAG_DIRTY | FLAG_CHECK)) != 0;

            if mark == FLAG_DIRTY {
                node.flags = (node.flags & !FLAG_CHECK) | FLAG_DIRTY;
            } else if (node.flags & FLAG_DIRTY) == 0 {
                node.flags |= FLAG_CHECK;
            }

            if node.kind == NodeKind::Effect {
                if (node.flags & FLAG_QUEUED) == 0 {
                    node.flags |= FLAG_QUEUED;
                    self.effect_queue.push(node_id);
                }
            } else if !already_marked {
                let mut sub_link = node.subs_head;
                while sub_link != NONE {
                    let next_sub = self.links[sub_link as usize].sub;
                    stack.push((next_sub, FLAG_CHECK));
                    sub_link = self.links[sub_link as usize].next_sub;
                }
            }
        }
    }

    /// Pull phase: verifies whether `node_id` genuinely needs to recompute.
    /// Returns `true` if `node_id` is `DIRTY` (or became `DIRTY` because an upstream memo changed).
    fn check_dirty(&mut self, node_id: u32) -> bool {
        let flags = self.nodes[node_id as usize].flags;
        if (flags & FLAG_DIRTY) != 0 {
            return true;
        }
        if (flags & FLAG_CHECK) == 0 {
            return false;
        }

        // Snapshot dependency list to avoid holding borrows across recursive updates.
        let mut deps: Vec<(u32, u64)> = Vec::new();
        let mut cur = self.nodes[node_id as usize].deps_head;
        while cur != NONE {
            let l = &self.links[cur as usize];
            deps.push((l.dep, l.dep_version));
            cur = l.next_dep;
        }

        for (dep_id, seen_version) in deps {
            if self.nodes[dep_id as usize].kind == NodeKind::Memo {
                self.update_if_necessary(dep_id);
            }
            if self.nodes[dep_id as usize].version != seen_version {
                self.nodes[node_id as usize].flags =
                    (self.nodes[node_id as usize].flags & !FLAG_CHECK) | FLAG_DIRTY;
                return true;
            }
        }

        self.nodes[node_id as usize].flags &= !FLAG_CHECK;
        false
    }

    fn update_if_necessary(&mut self, memo_id: u32) {
        let flags = self.nodes[memo_id as usize].flags;
        if (flags & (FLAG_DISPOSED | FLAG_RUNNING)) != 0 {
            return;
        }
        if !self.check_dirty(memo_id) {
            return;
        }

        self.clear_deps(memo_id);
        let mut compute = match self.nodes[memo_id as usize].compute.take() {
            Some(c) => c,
            None => return,
        };
        self.nodes[memo_id as usize].flags =
            (self.nodes[memo_id as usize].flags & !(FLAG_DIRTY | FLAG_CHECK)) | FLAG_RUNNING;

        self.observer_stack.push(memo_id);
        let _changed = compute(self);
        self.observer_stack.pop();

        let node = &mut self.nodes[memo_id as usize];
        node.flags &= !FLAG_RUNNING;
        if (node.flags & FLAG_DISPOSED) != 0 {
            self.free_nodes.push(memo_id);
        } else {
            node.compute = Some(compute);
        }
    }

    fn run_effect(&mut self, effect_id: u32) {
        let flags = self.nodes[effect_id as usize].flags;
        if (flags & (FLAG_DISPOSED | FLAG_RUNNING)) != 0 {
            return;
        }
        if !self.check_dirty(effect_id) {
            return;
        }

        self.clear_deps(effect_id);
        let mut effect = match self.nodes[effect_id as usize].effect.take() {
            Some(e) => e,
            None => return,
        };
        self.nodes[effect_id as usize].flags =
            (self.nodes[effect_id as usize].flags & !(FLAG_DIRTY | FLAG_CHECK)) | FLAG_RUNNING;

        self.observer_stack.push(effect_id);
        effect(self);
        self.observer_stack.pop();

        let node = &mut self.nodes[effect_id as usize];
        node.flags &= !FLAG_RUNNING;
        if (node.flags & FLAG_DISPOSED) != 0 {
            self.free_nodes.push(effect_id);
            return;
        }
        node.effect = Some(effect);
        if (node.flags & (FLAG_DIRTY | FLAG_CHECK)) != 0 && (node.flags & FLAG_QUEUED) == 0 {
            node.flags |= FLAG_QUEUED;
            self.effect_queue.push(effect_id);
        }
    }

    fn flush_effects(&mut self) {
        while !self.effect_queue.is_empty() {
            let queued = core::mem::take(&mut self.effect_queue);
            for effect_id in queued {
                let node = &mut self.nodes[effect_id as usize];
                node.flags &= !FLAG_QUEUED;
                if (node.flags & FLAG_DISPOSED) != 0 {
                    continue;
                }
                self.run_effect(effect_id);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use alloc::rc::Rc;
    use alloc::vec;
    use core::cell::Cell;

    #[test]
    fn signal_and_effect_basic() {
        let mut rt = Runtime::new();
        let count = rt.create_signal(1i32);
        let observed = Rc::new(Cell::new(0i32));
        let obs_clone = observed.clone();

        rt.create_effect(move |rt| {
            obs_clone.set(rt.get(count));
        });
        assert_eq!(observed.get(), 1);

        rt.set(count, 42);
        assert_eq!(observed.get(), 42);
    }

    #[test]
    fn diamond_propagation_is_glitch_free() {
        let mut rt = Runtime::new();
        let a = rt.create_signal(1i32);
        let b = rt.create_memo(move |rt| rt.get(a) * 2);
        let c = rt.create_memo(move |rt| rt.get(a) * 3);

        let runs = Rc::new(Cell::new(0u32));
        let sum = Rc::new(Cell::new(0i32));
        let runs_c = runs.clone();
        let sum_c = sum.clone();

        rt.create_effect(move |rt| {
            runs_c.set(runs_c.get() + 1);
            sum_c.set(rt.get_memo(b) + rt.get_memo(c));
        });

        assert_eq!(runs.get(), 1);
        assert_eq!(sum.get(), 5);

        rt.set(a, 10);
        // Effect must run exactly once with both b=20 and c=30 (no glitch).
        assert_eq!(runs.get(), 2);
        assert_eq!(sum.get(), 50);
    }

    #[test]
    fn memo_short_circuits_when_value_unchanged() {
        let mut rt = Runtime::new();
        let n = rt.create_signal(2i32);
        let is_even = rt.create_memo(move |rt| rt.get(n) % 2 == 0);

        let runs = Rc::new(Cell::new(0u32));
        let runs_c = runs.clone();
        rt.create_effect(move |rt| {
            let _ = rt.get_memo(is_even);
            runs_c.set(runs_c.get() + 1);
        });

        assert_eq!(runs.get(), 1);
        // 2 -> 4: still even, so effect must NOT re-run.
        rt.set(n, 4);
        assert_eq!(runs.get(), 1);
        // 4 -> 5: parity changed, effect runs once.
        rt.set(n, 5);
        assert_eq!(runs.get(), 2);
    }

    #[test]
    fn dynamic_branch_untracks_stale_dependencies() {
        let mut rt = Runtime::new();
        let toggle = rt.create_signal(true);
        let a = rt.create_signal(10i32);
        let b = rt.create_signal(20i32);

        let runs = Rc::new(Cell::new(0u32));
        let runs_c = runs.clone();
        rt.create_effect(move |rt| {
            runs_c.set(runs_c.get() + 1);
            let _ = if rt.get(toggle) { rt.get(a) } else { rt.get(b) };
        });

        assert_eq!(runs.get(), 1);
        rt.set(b, 21); // Not tracked while toggle == true
        assert_eq!(runs.get(), 1);

        rt.set(toggle, false); // Now tracks toggle + b, untracks a
        assert_eq!(runs.get(), 2);

        rt.set(a, 99); // Must NOT trigger effect
        assert_eq!(runs.get(), 2);

        rt.set(b, 22); // Tracked
        assert_eq!(runs.get(), 3);
    }

    #[test]
    fn batch_coalesces_multiple_updates() {
        let mut rt = Runtime::new();
        let x = rt.create_signal(1i32);
        let y = rt.create_signal(2i32);

        let runs = Rc::new(Cell::new(0u32));
        let sum = Rc::new(Cell::new(0i32));
        let runs_c = runs.clone();
        let sum_c = sum.clone();

        rt.create_effect(move |rt| {
            runs_c.set(runs_c.get() + 1);
            sum_c.set(rt.get(x) + rt.get(y));
        });
        assert_eq!(runs.get(), 1);

        rt.batch(|rt| {
            rt.set(x, 10);
            rt.set(y, 20);
        });
        assert_eq!(runs.get(), 2);
        assert_eq!(sum.get(), 30);
    }

    #[test]
    fn owner_disposal_unlinks_and_runs_cleanups_lifo() {
        let mut rt = Runtime::new();
        let s = rt.create_signal(1i32);
        let runs = Rc::new(Cell::new(0u32));
        let order = Rc::new(core::cell::RefCell::new(vec![]));

        let (owner, _) = rt.create_owner(|rt, _| {
            let o1 = order.clone();
            rt.on_cleanup(move || o1.borrow_mut().push(1));
            let o2 = order.clone();
            rt.on_cleanup(move || o2.borrow_mut().push(2));

            let runs_c = runs.clone();
            rt.create_effect(move |rt| {
                let _ = rt.get(s);
                runs_c.set(runs_c.get() + 1);
            });
        });

        assert_eq!(runs.get(), 1);
        assert_eq!(rt.active_link_count(), 1);

        rt.dispose_owner(owner);
        assert_eq!(*order.borrow(), vec![2, 1]);
        assert_eq!(rt.active_link_count(), 0);

        // Signal updates after disposal must not run the disposed effect.
        rt.set(s, 2);
        assert_eq!(runs.get(), 1);
    }
}
