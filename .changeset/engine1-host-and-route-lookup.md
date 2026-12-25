---
"@nifrajs/node-engine": patch
---

Less CPU per request: `Host` validation is cheaper, and a native static route no longer runs it.
