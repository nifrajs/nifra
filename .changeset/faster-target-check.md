---
"@nifrajs/core": patch
"@nifrajs/node": patch
---

The check for request targets that need dot-segment or percent-encoding resolution gives the same answers in less time per request on Bun and Deno.
