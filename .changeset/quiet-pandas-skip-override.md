---
"@nifrajs/core": patch
"@nifrajs/node-engine": patch
---

The Rust engine now reports when a request carries no method-override header, so a non-GET request skips
three header lookups. It also no longer scans a large request body for ASCII, a result nothing read.
