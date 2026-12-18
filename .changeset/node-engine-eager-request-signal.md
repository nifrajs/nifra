---
"@nifrajs/node-engine": patch
---

`engine.eagerRequestSignal: true` connects each request to its connection as it is built, so a `Request` made from it with `new Request(req)` aborts when the client leaves. Off by default; it costs about 1 to 2 microseconds a request.
