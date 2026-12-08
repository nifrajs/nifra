---
"@nifrajs/node-engine": patch
---

Add RFC 9218 extensible HTTP/2 stream prioritization (`Priority` header and `PRIORITY_UPDATE` frames, urgency `0..=7`, round-robin `incremental` frame scheduling, `SETTINGS_NO_RFC7540_PRIORITIES`), remove the experimental label from `@nifrajs/node-engine` documentation, and add an `h2load` HTTP/2 benchmark job to the `Engine compare` workflow.
