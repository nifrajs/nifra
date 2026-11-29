---
"@nifrajs/node": patch
---

`serve()` creates a per-request async resource only where `AsyncLocalStorage` needs one to stay request-scoped (`--no-async-context-frame` and Node versions without AsyncContextFrame).
