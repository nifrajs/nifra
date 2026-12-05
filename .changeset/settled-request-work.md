---
"@nifrajs/cache": patch
"@nifrajs/client": patch
"@nifrajs/core": patch
"@nifrajs/web": patch
---

Keep ready API responses, cache hits, and page setup synchronous through more of their request paths. Reuse prepared layout and search metadata, skip API binding on pages without server work, skip unused handover serialization on non-hydrated pages, and let query navigations proceed while the prerender list loads.

An in-process backend mount now returns a synchronous route's `Response` directly. Code that calls the mount itself should `await` the result rather than call `.then` on it. A `wrap` loader using the default in-memory store can now start before `wrap` returns.

After an action, the page loader now receives the same `ctx.api` as the layout loaders, including a value the action assigned to it.
