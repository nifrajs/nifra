---
"@nifrajs/core": patch
"@nifrajs/middleware": patch
"@nifrajs/uploads": patch
"@nifrajs/web": patch
---

Count request hooks against the local timeout and abort Web hooks' request signals on expiry. Preserve streaming through response-cache misses, storing a delayed body once it has been read to its end, keep signed download targets same-origin, and match service-worker requests against the exact precache URLs.
