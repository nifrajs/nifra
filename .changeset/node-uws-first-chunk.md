---
"@nifrajs/node-uws": patch
---

A streamed response sends its first chunk without waiting for the second, so a server-sent event
reaches the client when it is written rather than when the next one is.
