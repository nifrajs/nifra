---
"@nifrajs/kit": minor
"@nifrajs/core": minor
"@nifrajs/node": patch
---

Faster requests, chiefly on Deno and Node.

- A plain-object result is recognised without reading the `Response` global, and Deno reads that global
  once for JSON replies.
- Query and cookie parsing reuse a key string by comparing it in place, on every runtime.
- Static routes that cannot share a length with another are found without hashing the path.
- The lowercase check over response header names costs less.

Removed: `internParseKey` from `@nifrajs/core/server/query`.
