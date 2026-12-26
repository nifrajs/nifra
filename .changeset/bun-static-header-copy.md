---
"@nifrajs/kit": patch
---

On Bun, a response that sets its own header on top of declared static response headers now copies the declared headers in one step instead of writing each one. The headers sent are unchanged.
