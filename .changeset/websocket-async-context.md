---
"@nifrajs/node": patch
"@nifrajs/node-engine": patch
---

WebSocket handlers see the `AsyncLocalStorage` store around `serve()`, and `enterWith()` in one handler no longer reaches a later event.
