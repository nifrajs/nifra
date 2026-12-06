---
"@nifrajs/web": patch
"@nifrajs/cli": patch
"@nifrajs/core": patch
"@nifrajs/client": patch
---

Preload the initial route's eager JavaScript dependencies and share equivalent JSON refreshes. Prerendered routes can opt into `prerenderData = "reuse"` to build HTML and navigation JSON from one public loader result. Share concurrent cold prerendered file reads, batch ISR tag checks when the store provides `getMany`, and avoid extra async work on memory ISR hits, layout loads, and bounded in-process response bodies.
