---
"@nifrajs/node": patch
---

An upgrade request answered as plain HTTP no longer holds `stop()` open after the client resets it, and a refusal whose body fails to read is answered `500` instead of raising an unhandled rejection.
