/**
 * Binary opcode, template path bytecode, and delegated event constants.
 *
 * Kept in lockstep with `native/nifra-engine/crates/nifra-ui-dom/src/opcodes.rs`.
 */

export const OP_MASK = 31
export const OP_SHIFT = 5

export const OP_NOOP = 0
export const OP_REG_TPL = 1
export const OP_CLONE_1 = 2
export const OP_CLONE_N = 3
export const OP_HYDRATE = 4
export const OP_SET_TEXT_D = 5
export const OP_SET_TEXT_S = 6
export const OP_SET_TEXT_I32 = 7
export const OP_SET_TEXT_U32 = 8
export const OP_SET_TEXT_F64 = 9
export const OP_SET_ATTR_D = 10
export const OP_SET_ATTR_S = 11
export const OP_REMOVE_ATTR = 12
export const OP_SET_BOOL_PROP = 13
export const OP_SET_VALUE_D = 14
export const OP_SET_CLASS_D = 15
export const OP_SET_CLASS_S = 16
export const OP_TOGGLE_CLASS = 17
export const OP_SET_STYLE_D = 18
export const OP_INSERT_BEFORE = 19
export const OP_REMOVE = 20
export const OP_CLEAR_CHILDREN = 21
export const OP_BIND_EVENT = 22
export const OP_FOCUS = 23

export const PATH_FIRST_CHILD = 0
export const PATH_NEXT_SIBLING = 1
export const PATH_PARENT = 2
export const PATH_SAVE_SLOT = 3

export const EVT_CLICK = 0
export const EVT_INPUT = 1
export const EVT_CHANGE = 2
export const EVT_SUBMIT = 3
export const EVT_KEYDOWN = 4
export const EVT_FOCUSIN = 5
export const EVT_FOCUSOUT = 6
export const EVT_POINTERDOWN = 7

export const EVT_NAMES = [
  "click",
  "input",
  "change",
  "submit",
  "keydown",
  "focusin",
  "focusout",
  "pointerdown",
] as const

export const NODE_NULL = 0
export const NODE_ROOT = 1

export function packHeader(arg0: number, op: number): number {
  return ((arg0 << OP_SHIFT) | (op & OP_MASK)) >>> 0
}
