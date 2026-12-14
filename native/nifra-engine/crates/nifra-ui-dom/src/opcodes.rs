//! Binary opcode, template path bytecode, and delegated event constants.
//!
//! Keep in lockstep with `packages/web-rust/src/opcodes.ts`.

/// 5-bit mask for opcode extraction from a `u32` header word (`w & OP_MASK`).
pub const OP_MASK: u32 = 31;
/// Bit shift for primary node/template ID in a `u32` header word (`id << OP_SHIFT`).
pub const OP_SHIFT: u32 = 5;

pub const OP_NOOP: u32 = 0;
pub const OP_REG_TPL: u32 = 1;
pub const OP_CLONE_1: u32 = 2;
pub const OP_CLONE_N: u32 = 3;
pub const OP_HYDRATE: u32 = 4;
pub const OP_SET_TEXT_D: u32 = 5;
pub const OP_SET_TEXT_S: u32 = 6;
pub const OP_SET_TEXT_I32: u32 = 7;
pub const OP_SET_TEXT_U32: u32 = 8;
pub const OP_SET_TEXT_F64: u32 = 9;
pub const OP_SET_ATTR_D: u32 = 10;
pub const OP_SET_ATTR_S: u32 = 11;
pub const OP_REMOVE_ATTR: u32 = 12;
pub const OP_SET_BOOL_PROP: u32 = 13;
pub const OP_SET_VALUE_D: u32 = 14;
pub const OP_SET_CLASS_D: u32 = 15;
pub const OP_SET_CLASS_S: u32 = 16;
pub const OP_TOGGLE_CLASS: u32 = 17;
pub const OP_SET_STYLE_D: u32 = 18;
pub const OP_INSERT_BEFORE: u32 = 19;
pub const OP_REMOVE: u32 = 20;
pub const OP_CLEAR_CHILDREN: u32 = 21;
pub const OP_BIND_EVENT: u32 = 22;
pub const OP_FOCUS: u32 = 23;

/// Template DOM-walk bytecode instructions (executed by `walk()` in JS).
pub const PATH_FIRST_CHILD: u8 = 0;
pub const PATH_NEXT_SIBLING: u8 = 1;
pub const PATH_PARENT: u8 = 2;
pub const PATH_SAVE_SLOT: u8 = 3;

/// Root-delegated event type IDs.
pub const EVT_CLICK: u8 = 0;
pub const EVT_INPUT: u8 = 1;
pub const EVT_CHANGE: u8 = 2;
pub const EVT_SUBMIT: u8 = 3;
pub const EVT_KEYDOWN: u8 = 4;
pub const EVT_FOCUSIN: u8 = 5;
pub const EVT_FOCUSOUT: u8 = 6;
pub const EVT_POINTERDOWN: u8 = 7;

#[inline(always)]
pub const fn pack_header(arg0: u32, op: u32) -> u32 {
    (arg0 << OP_SHIFT) | (op & OP_MASK)
}
