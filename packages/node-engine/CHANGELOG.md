# @nifrajs/node-engine

## 5.22.0

### Patch Changes

- cece690: The Linux glibc addons are built with profile-guided optimisation, which lowers CPU per request.
- f126f88: Replies on a pipelined HTTP/1.1 connection leave in request order when the engine calls into JavaScript part-way through a read, including a pending `100 Continue`. The epoll transport now orders connections by CPU only with `NIFRA_EPOLL_CPU_ORDER=1`.

## 5.21.0

### Patch Changes

- e422a47: `c.boundedBody()` on `@nifrajs/node-engine` returns the bytes the server holds instead of a copy. Do not write to or transfer them if anything reads the same body again.
- d7f8764: Fix Node compatibility, CONNECT tunnel and HTTP/2 WebSocket bugs:
  
  - A rejected `async` Node handler or middleware now rejects the response instead of going unhandled.
  - `fromNodeMiddleware` keeps a response whose head was committed before the chain ended, and keeps
    running middleware after the head is published.
  - `req.socket.remoteAddress` is `undefined` when no peer is known, no longer `127.0.0.1`.
  - A tunnel whose peer resets now emits `close`, whether or not what it sent was read.
  - A CONNECT handler that returns partway through writing its own status line no longer has the engine's
    sent ahead of it. One that returns before writing any of it still gets the engine's at once.
  - A rejecting non-native promise from a CONNECT or WebSocket handler is handled as a rejection.
  - `socket.end()` on an HTTP/1.1 tunnel ends only the server's side; the peer's bytes still arrive. Over
    TLS it sends `close_notify`, and a peer that then goes quiet is dropped by the idle timeout.
  - An HTTP/2 WebSocket frame split across DATA frames is reassembled.
  - Node compatibility matches `node:http` where it did not: a request header named `constructor` is kept,
    a GET or HEAD body reaches `req`, `res` emits `close`, `setTimeout()` runs, and
    `req.socket.getPeerCertificate()` returns names as objects.
  - With `compression` enabled (it is off by default), a client that sends `identity;q=0` is given a coding
    for small and non-compressible bodies too, or 406. Responses already encoded, marked `no-transform` or
    without a body are not negotiated. The unencoded small or non-compressible reply carries no
    `Vary: Accept-Encoding`; set `vary` on the response where a shared cache needs it.
  - With `streamRequestBodies`, `c.req` still reads a body the framework has already read, and an
    over-limit read in a raw handler answers 413 instead of 500.
  - With `streamRequestBodies`, taking a body's stream while it is being read no longer empties that read,
    and reading a body after it failed to arrive is an error, not an empty or short body.
- e8e3e48: Preserve repeated response trailer fields and `__proto__` trailer keys by normalizing them as `[name, value]` tuples internally.

## 5.20.0

### Patch Changes

- f199ac8: Response header names are classified once and remembered.
- 502a85d: Fewer lookups and borrows per request on the HTTP/1 path: connection state is read once for plain traffic, headers the parser ignores are no longer checked for UTF-8, a batch of replies shares one clock reading, and an `application/json` content type is not decoded again.
- 62845d2: A request body that spans several reads is received straight into its buffer, and that buffer is kept for the next large body instead of being shrunk to scratch size and regrown, which mapped and faulted in a fresh region for every upload.
- 288096c: Building the Web `Request` for a route is cheaper: `req.signal` is created when first read, request headers cross from the engine as one string instead of one per field, and a buffered request body is copied into the `Request` when first read.
- 2a2e214: A fixed POST reply answered by the engine no longer re-reads the request's headers to look for `Origin` and `Sec-Fetch-Site`: the parser notes them as it reads the head.
- b0537cd: A reply that carries the same header lines on every request is cheaper: each distinct header name and value is checked once, and a reply whose header block repeats is queued through a prepared response instead of re-reading the block per request.
- c9ebbc8: `engine.eagerRequestSignal: true` connects each request to its connection as it is built, so a `Request` made from it with `new Request(req)` aborts when the client leaves. Off by default; it costs about 1 to 2 microseconds a request.
- c4eab72: Generate WebSocket contracts, response helpers, and static file handling from the shared sources. The wire format and public API stay unchanged.

## 5.19.0

### Patch Changes

- b55a519: Add RFC 9218 extensible HTTP/2 stream prioritization (`Priority` header and `PRIORITY_UPDATE` frames, urgency `0..=7`, round-robin `incremental` frame scheduling, `SETTINGS_NO_RFC7540_PRIORITIES`), remove the experimental label from `@nifrajs/node-engine` documentation, and add an `h2load` HTTP/2 benchmark job to the `Engine compare` workflow.

## 5.18.1

No changes in this release.

## 5.18.0

### Minor Changes

- 0456548: HTTP/2 response headers are compressed, `setResponseTrailers()` sets response trailers, `stop()` shuts connections down in two steps, and `http2` takes window, frame, header table, send buffer and keepalive `PING` settings. Rebuild the native addon together with the package.
- b54a11d: Fix request AsyncLocalStorage isolation, preserve serve() ALS scope across handlers, support TRACE, c.trailers, 103 Early Hints, CONNECT tunnels, mTLS client certificates, node:http Express compatibility and diagnostics_channel instrumentation, publish @nifrajs/node-engine with platform prebuilt binary packages, and add StreamableStorageAdapter (head, getStream, putStream) to @nifrajs/storage.
- 233d58a: feat(node-engine): add Windows engine support, Linux io_uring transport, ws.cork, zstd compression, request trailers, sharedListener cluster handoff, and addon fallback matrix

### Patch Changes

- 4530812: Send responses that set their own headers or cookies through the experimental Node engine's batched writer, which lowers their per-request cost. Rebuild the native addon together with this package: `serve` now refuses an older one.
- 95c4e5e: Keep a panic in the native engine on the connection or request that raised it instead of ending the process. Rebuild the native addon together with the package.
- f27ab1b: Decode HTTP/2 request headers with fewer allocations: a field repeated from the HPACK table is shared with it instead of copied. Rebuild the native addon together with the package.
- d1f56af: HTTP/2 now follows RFC 9113 and RFC 7541 where it was lenient: frames on idle or closed streams, self-dependent priorities, an invalid `ENABLE_PUSH` value and a late HPACK table size update close the connection. A GOAWAY is no longer lost to a reset when the peer is still sending, and a TLS connection that negotiated `h2` is answered as HTTP/2 even if its preface is wrong. On Windows, a second server can no longer bind a port that is already being served. Rebuild the native addon together with the package.
- 126447c: Fix `engine.streamRequestBodies` and HTTP/2 memory limits.
  
  - `c.req.text()`, `json()`, `arrayBuffer()`, `bytes()`, `blob()` and `formData()` return the whole
    body when it arrives after the request head. They could return an empty body, or never settle.
  - A streamed HTTP/1.1 upload is held to `requestTimeoutMs`.
  - The request's own body readers hold at most `maxBodySize` where no route limit applies, and answer
    413 past it. Reading `req.body` has no such cap.
  - An HTTP/2 stream whose peer sends past its flow-control window while reading is paused is reset
    with `FLOW_CONTROL_ERROR`.
  - WebSocket replies queued behind a closed HTTP/2 window stop at `maxSendBuffer`, and the stream is
    reset.
  - Nothing sent after a request that ends its connection reaches a handler, including after a
    streamed body.
  - An HTTP/1.0 request with `Transfer-Encoding` ends its connection, and header values that frame a
    request are trimmed of spaces and tabs only.
  
  On Linux with the `epoll` transport, a read paused for backpressure (a streamed body, a CONNECT tunnel or a WebSocket) now resumes instead of stalling.
  
  Response header values are written as latin-1, one byte per character, as request headers are read and as Bun and Deno write them. A value such as `café` was written as UTF-8, so an echoed header came back changed. Characters above U+00FF are refused, now also in informational responses and trailers.
- f20d630: An HTTP/2 streamed response writes no `HEADERS` frame on a stream that is no longer open.
- 0d64af8: Reduce per-request CPU work on the Rust engine.
  
  - `serve()` creates an `AsyncResource` per request only where Node's async storage needs one for
    `AsyncLocalStorage.enterWith()` to stay inside that request: Node 22, or
    `--no-async-context-frame`. On Node 24 and later the runtime restores it already.
  - A request head's line endings are checked without scanning the head a second time.
- 800b3f7: Start eligible route data requests alongside module loading, reuse eligible in-flight prefetches, and serve negotiated precompressed assets from self-hosted builds. Stream cold ISR responses while collecting a bounded cache entry. Use memoizeSearchSchema for deterministic search validation shared within an SSR request. Import memoizeSearchSchema from `@nifrajs/web/client` in route modules. ISR drops a stale page when its regeneration answers with an encoded body. The native engine answers 406 when a request refuses every response coding the server offers, including identity. Move buffered dynamic HTTP compression to Node's worker pool and reduce native request header reads, HTTP/2 output queue work, and repeated WebSocket compression.
- 1d693f4: Reduce request and rendering overhead across runtimes. Let the built-in rate limiter charge its in-memory store synchronously while retaining the public store's Promise interface. Reuse the loaded React server renderer for synchronous rendering of warm pages. Reduce response-framing allocations and connection-wide scans in the experimental Node engine.
- d807ad7: WebSocket handlers see the `AsyncLocalStorage` store around `serve()`, and `enterWith()` in one handler no longer reaches a later event.

## 5.17.0

- Initial public release with prebuilt native binary packages for macOS, Linux (glibc/musl), and Windows.
