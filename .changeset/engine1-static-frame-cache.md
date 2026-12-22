---
"@nifrajs/node-engine": patch
---

Static routes assemble their reply once a second instead of on every request, and `Content-Type` is classified only when a request reaches JavaScript.
