---
"@nifrajs/web": patch
"@nifrajs/core": patch
"@nifrajs/node": patch
"@nifrajs/deno": patch
"@nifrajs/node-engine": patch
---

Start eligible route data requests alongside module loading, reuse eligible in-flight prefetches, and serve negotiated precompressed assets from self-hosted builds. Stream cold ISR responses while collecting a bounded cache entry. Use memoizeSearchSchema for deterministic search validation shared within an SSR request. Move buffered dynamic HTTP compression to Node's worker pool and reduce native request header reads, HTTP/2 output queue work, and repeated WebSocket compression.
