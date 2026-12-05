---
"@nifrajs/cache": patch
"@nifrajs/client": patch
"@nifrajs/core": patch
"@nifrajs/web": patch
---

Keep ready API responses, cache hits, and page setup synchronous through more of their request paths. Reuse prepared layout and search metadata, bind the loader API on first use, skip unused handover serialization on non-hydrated pages, and let query navigations proceed while the prerender list loads.
