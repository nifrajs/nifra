---
"@nifrajs/node-engine": patch
---

A fixed POST reply answered by the engine no longer re-reads the request's headers to look for `Origin` and `Sec-Fetch-Site`: the parser notes them as it reads the head.
