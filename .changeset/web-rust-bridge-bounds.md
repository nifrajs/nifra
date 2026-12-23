---
"@nifrajs/web-rust": minor
---

The WASM DOM bridge throws `RangeError` on out-of-bounds or misaligned memory, unknown template,
string or event ids, and oversized clone or op counts. `loadWasmBridge` takes `maxPropsBytes`
(default 256 KiB) and rejects initial props that are not JSON-serializable or exceed it. It also
serves guests that import `env.nifra_flush` and `env.nifra_init_strings`, runs an exported
`__wasm_call_ctors`, and places strings with `blood_alloc` when a module exports no `scratch_ptr`.
