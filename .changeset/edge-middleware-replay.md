---
"@nifrajs/kit": minor
"@nifrajs/core": patch
"@nifrajs/edge": minor
"@nifrajs/middleware": minor
---

On `@nifrajs/edge/full`, a `beforeHandler()` hook such as the `idempotency` replay now runs after
guards registered later, as it does on core, so a replay no longer answers a caller a later guard
refuses. State that middleware keys on a request is now found when the route runs with a copy of it,
including a request body with no schema or a request replaced by `onRequest`.

`@nifrajs/middleware` now type-checks with `use()` on `@nifrajs/edge/full`. Hook bundles are typed as
`PortableMiddleware` from `@nifrajs/kit`, which core's `server()` accepts as before.
