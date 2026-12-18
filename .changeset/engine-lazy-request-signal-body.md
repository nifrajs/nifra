---
"@nifrajs/node-engine": patch
---

Building the Web `Request` for a route is cheaper: `req.signal` is created when first read, request headers cross from the engine as one string instead of one per field, and a buffered request body is copied into the `Request` when first read.
