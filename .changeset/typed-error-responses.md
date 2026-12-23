---
"@nifrajs/core": minor
"@nifrajs/kit": minor
---

End-to-end types for replies built with `c.json` and `c.text`, and for declared error bodies.

- `c.json(body, status)` carries its status and body to the client, as `status()` does. A route that
  answers only with `c.json` types `data` as that body; it was `never`, which accepted any use.
- A body returned at a status that `response`, `errors` or a contract's `responses` declares must
  match that schema, or the handler does not compile.
- A contract's `responses` schemas for non-2xx statuses now reach the client's types.

These can surface compile errors in code that was already wrong at runtime, or that relied on `data`
being `never`. A test that sends a deliberately wrong body needs a cast on that value.
