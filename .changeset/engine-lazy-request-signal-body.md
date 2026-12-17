---
"@nifrajs/node-engine": patch
---

The Web `Request` built for a route no longer creates its `signal` until `req.signal` is first read, and a buffered request body is read from the engine when first used rather than copied when the `Request` is built.
