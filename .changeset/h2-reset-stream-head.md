---
"@nifrajs/node-engine": patch
---

An HTTP/2 streamed response writes no `HEADERS` frame on a stream that is no longer open.
