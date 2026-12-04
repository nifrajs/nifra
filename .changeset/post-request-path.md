---
"@nifrajs/core": patch
"@nifrajs/node": patch
---

Lighter request path for bodies and deadlines: the synchronous framed body reader takes its parameters positionally, a route under `requestTimeoutMs` waits on its work with one promise, and `serve()` settles an async request on the reaction that writes it.
