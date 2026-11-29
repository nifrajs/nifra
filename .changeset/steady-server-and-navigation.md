---
"@nifrajs/web": patch
"@nifrajs/core": patch
"@nifrajs/node": patch
"@nifrajs/deno": patch
"@nifrajs/node-engine": patch
---

Start eligible route data requests alongside module loading, reuse eligible in-flight prefetches, and serve negotiated precompressed assets from self-hosted builds. Keep cold ISR writes in the background when the runtime and store can preserve purge ordering. Reduce native request header reads, HTTP/2 output queue work, and repeated WebSocket compression.
