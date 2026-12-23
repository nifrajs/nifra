---
"@nifrajs/core": patch
"@nifrajs/kit": patch
"@nifrajs/node-engine": patch
---

`c.boundedBody()` on `@nifrajs/node-engine` returns the bytes the server holds instead of a copy. Do not write to or transfer them if anything reads the same body again.
