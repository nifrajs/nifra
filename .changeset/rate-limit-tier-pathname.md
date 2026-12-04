---
"@nifrajs/middleware": patch
---

`rateLimitTiers` reads a raw request target starting `//` as a path when it resolves dot segments, as the router does.
