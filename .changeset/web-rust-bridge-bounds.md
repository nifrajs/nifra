---
"@nifrajs/web-rust": minor
---

The WASM DOM bridge throws `RangeError` on out-of-bounds or misaligned memory, unknown template,
string or event ids, and oversized clone or op counts. `loadWasmBridge` takes `maxPropsBytes`
(default 256 KiB) and rejects initial props that are not JSON-serializable or exceed it.
