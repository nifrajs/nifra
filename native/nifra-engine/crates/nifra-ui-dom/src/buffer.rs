//! Three-lane aligned mutation buffer (`ops: Vec<u32>`, `strs: Vec<u8>`, `f64s: Vec<f64>`).

use alloc::vec::Vec;

use crate::opcodes::*;

/// Reusable 3-lane mutation encoder flushed in a single JS call per reactive tick.
#[derive(Default, Debug)]
pub struct MutationBuffer {
    ops: Vec<u32>,
    strs: Vec<u8>,
    f64s: Vec<f64>,
}

impl MutationBuffer {
    pub fn new() -> Self {
        Self::with_capacity(256, 512, 16)
    }

    pub fn with_capacity(ops_cap: usize, strs_cap: usize, f64s_cap: usize) -> Self {
        Self {
            ops: Vec::with_capacity(ops_cap),
            strs: Vec::with_capacity(strs_cap),
            f64s: Vec::with_capacity(f64s_cap),
        }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.ops.is_empty()
    }

    /// Clears all lanes while retaining backing heap capacity for zero-allocation frame reuse.
    #[inline]
    pub fn clear(&mut self) {
        self.ops.clear();
        self.strs.clear();
        self.f64s.clear();
    }

    #[inline]
    pub fn ops(&self) -> &[u32] {
        &self.ops
    }

    #[inline]
    pub fn strs(&self) -> &[u8] {
        &self.strs
    }

    #[inline]
    pub fn f64s(&self) -> &[f64] {
        &self.f64s
    }

    #[inline]
    pub fn ops_ptr(&self) -> *const u32 {
        self.ops.as_ptr()
    }

    #[inline]
    pub fn ops_len(&self) -> u32 {
        self.ops.len() as u32
    }

    #[inline]
    pub fn strs_ptr(&self) -> *const u8 {
        self.strs.as_ptr()
    }

    #[inline]
    pub fn f64s_ptr(&self) -> *const f64 {
        self.f64s.as_ptr()
    }

    /// Registers a static `<template>` HTML string and its DOM-walk path bytecode.
    pub fn reg_template(&mut self, tpl_id: u32, html: &str, path: &[u8]) {
        let html_bytes = html.as_bytes();
        self.ops.push(pack_header(tpl_id, OP_REG_TPL));
        self.ops.push(html_bytes.len() as u32);
        self.ops.push(path.len() as u32);
        self.strs.extend_from_slice(html_bytes);
        self.strs.extend_from_slice(path);
    }

    /// Clones one template instance, walks its dynamic slots into `nodes[base_id..]`, and
    /// inserts it into `parent_id` before `anchor_id` (`0` = append).
    pub fn clone_1(&mut self, parent_id: u32, tpl_id: u32, anchor_id: u32, base_id: u32) {
        self.ops.push(pack_header(parent_id, OP_CLONE_1));
        self.ops.push(tpl_id);
        self.ops.push(anchor_id);
        self.ops.push(base_id);
    }

    /// Clones `count` template instances into a single `DocumentFragment` and inserts once.
    /// `stride` is the number of dynamic slot IDs reserved per cloned instance.
    pub fn clone_n(
        &mut self,
        parent_id: u32,
        tpl_id: u16,
        stride: u16,
        anchor_id: u32,
        base_id: u32,
        count: u32,
    ) {
        self.ops.push(pack_header(parent_id, OP_CLONE_N));
        self.ops.push(((tpl_id as u32) << 16) | (stride as u32));
        self.ops.push(anchor_id);
        self.ops.push(base_id);
        self.ops.push(count);
    }

    /// Walks an existing SSR DOM subtree rooted at `root_node_id` using `tpl_id`'s path bytecode,
    /// populating `nodes[base_id..]` without creating or mutating DOM nodes.
    pub fn hydrate(&mut self, root_node_id: u32, tpl_id: u32, base_id: u32) {
        self.ops.push(pack_header(root_node_id, OP_HYDRATE));
        self.ops.push(tpl_id);
        self.ops.push(base_id);
    }

    #[inline]
    pub fn set_text_d(&mut self, node_id: u32, text: &str) {
        let bytes = text.as_bytes();
        self.ops.push(pack_header(node_id, OP_SET_TEXT_D));
        self.ops.push(bytes.len() as u32);
        self.strs.extend_from_slice(bytes);
    }

    #[inline]
    pub fn set_text_s(&mut self, node_id: u32, sid: u16) {
        self.ops.push(pack_header(node_id, OP_SET_TEXT_S));
        self.ops.push(sid as u32);
    }

    #[inline]
    pub fn set_text_i32(&mut self, node_id: u32, value: i32) {
        self.ops.push(pack_header(node_id, OP_SET_TEXT_I32));
        self.ops.push(value as u32);
    }

    #[inline]
    pub fn set_text_u32(&mut self, node_id: u32, value: u32) {
        self.ops.push(pack_header(node_id, OP_SET_TEXT_U32));
        self.ops.push(value);
    }

    #[inline]
    pub fn set_text_f64(&mut self, node_id: u32, value: f64) {
        self.ops.push(pack_header(node_id, OP_SET_TEXT_F64));
        self.f64s.push(value);
    }

    #[inline]
    pub fn set_attr_d(&mut self, node_id: u32, name_sid: u16, value: &str) {
        let bytes = value.as_bytes();
        assert!(
            bytes.len() <= u16::MAX as usize,
            "attribute value exceeds 65,535 bytes"
        );
        self.ops.push(pack_header(node_id, OP_SET_ATTR_D));
        self.ops
            .push(((name_sid as u32) << 16) | (bytes.len() as u32));
        self.strs.extend_from_slice(bytes);
    }

    #[inline]
    pub fn set_attr_s(&mut self, node_id: u32, name_sid: u16, val_sid: u16) {
        self.ops.push(pack_header(node_id, OP_SET_ATTR_S));
        self.ops.push(((name_sid as u32) << 16) | (val_sid as u32));
    }

    #[inline]
    pub fn remove_attr(&mut self, node_id: u32, name_sid: u16) {
        self.ops.push(pack_header(node_id, OP_REMOVE_ATTR));
        self.ops.push(name_sid as u32);
    }

    #[inline]
    pub fn set_bool_prop(&mut self, node_id: u32, prop_sid: u16, enabled: bool) {
        self.ops.push(pack_header(node_id, OP_SET_BOOL_PROP));
        self.ops.push(((enabled as u32) << 16) | (prop_sid as u32));
    }

    #[inline]
    pub fn set_value_d(&mut self, node_id: u32, value: &str) {
        let bytes = value.as_bytes();
        self.ops.push(pack_header(node_id, OP_SET_VALUE_D));
        self.ops.push(bytes.len() as u32);
        self.strs.extend_from_slice(bytes);
    }

    #[inline]
    pub fn set_class_d(&mut self, node_id: u32, class_name: &str) {
        let bytes = class_name.as_bytes();
        self.ops.push(pack_header(node_id, OP_SET_CLASS_D));
        self.ops.push(bytes.len() as u32);
        self.strs.extend_from_slice(bytes);
    }

    #[inline]
    pub fn set_class_s(&mut self, node_id: u32, sid: u16) {
        self.ops.push(pack_header(node_id, OP_SET_CLASS_S));
        self.ops.push(sid as u32);
    }

    #[inline]
    pub fn toggle_class(&mut self, node_id: u32, cls_sid: u16, force: bool) {
        self.ops.push(pack_header(node_id, OP_TOGGLE_CLASS));
        self.ops.push(((force as u32) << 16) | (cls_sid as u32));
    }

    #[inline]
    pub fn set_style_d(&mut self, node_id: u32, prop_sid: u16, value: &str) {
        let bytes = value.as_bytes();
        assert!(
            bytes.len() <= u16::MAX as usize,
            "style value exceeds 65,535 bytes"
        );
        self.ops.push(pack_header(node_id, OP_SET_STYLE_D));
        self.ops
            .push(((prop_sid as u32) << 16) | (bytes.len() as u32));
        self.strs.extend_from_slice(bytes);
    }

    #[inline]
    pub fn insert_before(&mut self, parent_id: u32, node_id: u32, anchor_id: u32) {
        self.ops.push(pack_header(parent_id, OP_INSERT_BEFORE));
        self.ops.push(node_id);
        self.ops.push(anchor_id);
    }

    #[inline]
    pub fn remove(&mut self, node_id: u32) {
        self.ops.push(pack_header(node_id, OP_REMOVE));
    }

    #[inline]
    pub fn clear_children(&mut self, parent_id: u32) {
        self.ops.push(pack_header(parent_id, OP_CLEAR_CHILDREN));
    }

    #[inline]
    pub fn bind_event(&mut self, node_id: u32, evt_type: u8, handler_id: u32) {
        debug_assert!(handler_id <= 0x00ff_ffff, "handler_id exceeds 24 bits");
        self.ops.push(pack_header(node_id, OP_BIND_EVENT));
        self.ops
            .push(((evt_type as u32) << 24) | (handler_id & 0x00ff_ffff));
    }

    #[inline]
    pub fn focus(&mut self, node_id: u32) {
        self.ops.push(pack_header(node_id, OP_FOCUS));
    }
}
