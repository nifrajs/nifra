---
"@nifrajs/node": patch
"@nifrajs/node-engine": patch
---

Reduce per-request CPU work on the Rust engine.

- `serve()` creates an `AsyncResource` per request only where Node's async storage needs one for
  `AsyncLocalStorage.enterWith()` to stay inside that request: Node 22, or
  `--no-async-context-frame`. On Node 24 and later the runtime restores it already.
- A request head's line endings are checked without scanning the head a second time.
