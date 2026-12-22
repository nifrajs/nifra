---
"@nifrajs/core": patch
"@nifrajs/schema": patch
"@nifrajs/web": patch
---

Faster output contracts in `bun compile` executables: the projector that strips undeclared fields now
uses closures there instead of generated code, which such an executable only interprets. Under a JIT
nothing changes. The detection both this and `t` validation use lives in `@nifrajs/core`.
