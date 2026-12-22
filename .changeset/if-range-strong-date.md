---
"@nifrajs/middleware": patch
---

An HTTP-date `If-Range` matches a representation that also has an `ETag` once its `Last-Modified` is
at least a minute old, when the date can no longer stand for two versions.
