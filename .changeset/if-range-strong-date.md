---
"@nifrajs/middleware": patch
---

An HTTP-date `If-Range` matches a representation that also has an `ETag` once its `Last-Modified` is
at least a minute old. A file rewritten within one second keeps its date, so a fresh one is not matched.
