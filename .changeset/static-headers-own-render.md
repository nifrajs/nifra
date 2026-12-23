---
"@nifrajs/core": patch
"@nifrajs/kit": patch
---

On Bun, a route that sets its own header while the app also declares `responseHeaders()` now renders
JSON the same way as one that only sets headers per request. Responses are unchanged.
