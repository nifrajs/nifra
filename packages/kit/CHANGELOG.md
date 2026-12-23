# @nifrajs/kit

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
