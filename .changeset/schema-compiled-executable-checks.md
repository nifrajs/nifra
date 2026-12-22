---
"@nifrajs/schema": patch
---

Faster validation in `bun compile` executables and on runtimes that forbid `new Function`: `t` schemas
are checked by closures there, instead of interpreted generated code or TypeBox's `Value.Check`.
Under Bun, Node and Deno with a JIT nothing changes. For large payloads in a compiled executable,
`compileSchema` from `@nifrajs/schema/compile` is faster still.
