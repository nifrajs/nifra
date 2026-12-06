---
"@nifrajs/core": patch
---

Reduce dispatch overhead on fused Bun GET and HEAD routes with one path parameter. Skip the extra promise continuation on native routes when there are no response hooks to run.
