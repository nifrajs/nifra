---
"@nifrajs/node": patch
---

On Node 26.15.1, a server that answered a few requests and then sat idle could serve later requests
11-17% slower. It now keeps its speed.
