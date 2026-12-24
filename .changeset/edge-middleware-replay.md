---
"@nifrajs/kit": minor
"@nifrajs/core": patch
"@nifrajs/edge": minor
"@nifrajs/middleware": minor
---

On `@nifrajs/edge/full`, a `beforeHandler()` hook such as the `idempotency` replay now runs after
guards registered later, as it does on core, so a replay no longer answers a caller a later guard
refuses. When the route runs with a size-capped copy of the request, as it does for a body with no
schema, middleware state and the authentication mark are now shared with the original, so an
`idempotency` key runs its handler once and an authenticated reply is not stored as anonymous.

`@nifrajs/middleware` now type-checks with `use()` on `@nifrajs/edge/full`. Hook bundles are typed as
`PortableMiddleware` from `@nifrajs/kit`, which core's `server()` accepts as before.

`getContext()` and `tryGetContext()` now default to `PortableContext`, the members every server
provides. Code that reads `json`, `set`, `cookies` or another core member through them names the
type: `getContext<Context>()`.

`logger`, `timing` and `rateLimit` keep their per-request values when `methodOverride` or a mount
replaces the request, so durations, `Server-Timing` metrics and quota headers are no longer lost.
