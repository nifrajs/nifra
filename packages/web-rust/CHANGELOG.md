# @nifrajs/web-rust

## 5.21.0

### Minor Changes

- 8ce1f2d: The WASM DOM bridge throws `RangeError` on out-of-bounds or misaligned memory, unknown template,
  string or event ids, and oversized clone or op counts. `loadWasmBridge` takes `maxPropsBytes`
  (default 256 KiB) and rejects initial props that are not JSON-serializable or exceed it. It also
  serves guests that import `env.nifra_flush` and `env.nifra_init_strings`, runs an exported
  `__wasm_call_ctors`, and places strings with `blood_alloc` when a module exports no `scratch_ptr`.

### Patch Changes

- @nifrajs/island-trigger@5.21.0

## 5.20.0

### Minor Changes

- eb626b2: Add `@nifrajs/web-rust` for Rust/WASM SSR islands, canvas islands, 3-lane binary DOM bridge, and Serde contract generation, and register `NIFRA_WASM_BRIDGE` in the diagnostic catalog.

### Patch Changes

- Updated dependencies [7cfaa40]
  - @nifrajs/island-trigger@5.20.0

## 5.19.0

No changes in this release.
