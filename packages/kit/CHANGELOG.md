# @nifrajs/kit

## 5.22.0

### Minor Changes

- 193bf37: On `@nifrajs/edge/full`, a `beforeHandler()` hook such as the `idempotency` replay now runs after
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
- 4b12731: `parseByteRange`, the logger (`jsonLogger`, `redactLogFields`), `attachCapabilityJournal`,
  `routeTemplateOf` and the admission types now live in `@nifrajs/kit`; `@nifrajs/core` re-exports them
  from the same paths. `@nifrajs/middleware` imports them from kit.
- cdeea12: The router matches through a compressed prefix tree and writes params while matching, so a path it has not seen costs less, and its match cache stands aside while paths rarely repeat. What matches, and what `find` returns, is unchanged.
  
  `@nifrajs/kit/router` no longer exports `matchNode`, and `RouteNode` has a new shape.

### Patch Changes

- 995d939: `boundedJsonText` no longer throws and catches four exceptions for each plain object and array it writes.
- 4aa33a7: On Bun, a response that sets its own header on top of declared static response headers now copies the declared headers in one step instead of writing each one. The headers sent are unchanged.
- 6efc547: On Node and Deno, building `params` costs less when an app's routes use several different param names. Behaviour is unchanged.

## 5.21.0

### Minor Changes

- 7cc6ec3: End-to-end types for replies built with `c.json` and `c.text`, and for declared error bodies.
  
  - `c.json(body, status)` carries its status and body to the client, as `status()` does. A route that
    answers only with `c.json` types `data` as that body; it was `never`, which accepted any use.
  - A body returned at a status that `response`, `errors` or a contract's `responses` declares must
    match that schema, or the handler does not compile.
  - A contract's `responses` schemas for non-2xx statuses now reach the client's types.
  
  These can surface compile errors in code that was already wrong at runtime, or that relied on `data`
  being `never`. A test that sends a deliberately wrong body needs a cast on that value.

### Patch Changes

- e422a47: `c.boundedBody()` on `@nifrajs/node-engine` returns the bytes the server holds instead of a copy. Do not write to or transfer them if anything reads the same body again.
- bc1f9fd: Lower server CPU per JSON `POST` on Deno: a body that has fully arrived is read in one step through
  Deno's buffered reader. A body still arriving is read with `text()` as before, and a leading byte
  order mark is accepted either way.
- eeb9e00: Read a runtime-framed JSON body directly on the fused POST lane, which lowers server CPU per request.
- 889b840: On Bun, a route that sets its own header while the app also declares `responseHeaders()` now renders
  JSON the same way as one that only sets headers per request. Responses are unchanged.

## 5.20.0

### Minor Changes

- c4eab72: Add `@nifrajs/kit` with shared HTTP body readers, routing, response rendering, request budgets and server types.

### Patch Changes

- 75a4787: `capBodyBytes` keeps the capped request's `signal` tied to the source request's `signal`, for a source whose `signal` is a getter and not a field the platform copies.

## 5.19.0

This package was not published in 5.19.0.
