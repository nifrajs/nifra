---
"@nifrajs/node-engine": patch
---

A request whose `Host` the engine finds already canonical skips one native header read, and response header names are classified once and remembered.
