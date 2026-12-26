---
"@nifrajs/node-engine": patch
---

Less CPU per request on x86_64: the engine uses a fork of `httparse` with a shorter path for small request heads.
