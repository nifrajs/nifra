---
"@nifrajs/node-engine": patch
---

A reply that carries the same header lines on every request is cheaper: each distinct header name and value is checked once, and a reply whose header block repeats is queued through a prepared response instead of re-reading the block per request.
