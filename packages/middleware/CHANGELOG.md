# @nifrajs/middleware

## 5.22.0

### Minor Changes

- 193bf37: On `@nifrajs/edge/full`, a `beforeHandler()` hook such as the `idempotency` replay now runs after
  guards registered later, as it does on core, so a replay no longer answers a caller a later guard
  refuses. When the route runs with a size-capped copy of the request, as it does for a body with no
  schema, middleware state and the authentication mark are now shared with the original, so an
  `idempotency` key runs its handler once and an authenticated reply is not stored as anonymous.
  
  `@nifrajs/middleware` now type-checks with `use()` on `@nifrajs/edge/full`. Hook bundles are typed as
  `PortableMiddleware` from `@nifrajs/kit`, which core's `server()` accepts as before.
  
  `getContext()` and `tryGetContext()` now default to `PortableContext`, the members every server
  provides. Code that reads `json`, `set`, `cookies` or another core member through them names the
  type: `getContext<Context>()`.
  
  `logger`, `timing` and `rateLimit` keep their per-request values when `methodOverride` or a mount
  replaces the request, so durations, `Server-Timing` metrics and quota headers are no longer lost.

### Patch Changes

- 4b12731: `parseByteRange`, the logger (`jsonLogger`, `redactLogFields`), `attachCapabilityJournal`,
  `routeTemplateOf` and the admission types now live in `@nifrajs/kit`; `@nifrajs/core` re-exports them
  from the same paths. `@nifrajs/middleware` imports them from kit.
- Updated dependencies [995d939]
- Updated dependencies [4aa33a7]
- Updated dependencies [193bf37]
- Updated dependencies [4b12731]
- Updated dependencies [6efc547]
- Updated dependencies [cdeea12]
  - @nifrajs/kit@5.22.0
  - @nifrajs/schema@5.22.0
  - @nifrajs/utils@5.22.0

## 5.21.0

### Patch Changes

- a6a1f35: Add `@nifrajs/verify-core`: a verifiable TypeScript subset checker, Z3 SMT policy, contract and
  equivalence proofs, state-machine, predictive-UI and saga model checkers, and signed proof
  certificates.
  
  `cors()` now throws for an origin array that contains `"*"` when `credentials: true`, as it already
  did for the plain `"*"` origin. List the allowed origins instead.
- Updated dependencies [e68f5d3]
- Updated dependencies [98526da]
- Updated dependencies [3135d79]
  - @nifrajs/schema@5.21.0
  - @nifrajs/utils@5.21.0

## 5.20.0

### Patch Changes

- 5a62dab: Clear non-test/non-benchmark anti-slop findings across testing, coding-agent, and middleware, and eliminate within-package clones in coding-agent and middleware (no public API behavior changes).
- c4eab72: Share response chunk handling and rate-limit logic across middleware. Existing options and response formats are unchanged.
- Updated dependencies [59783af]
  - @nifrajs/schema@5.20.0
  - @nifrajs/utils@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [a6a912a]
  - @nifrajs/schema@5.19.0
  - @nifrajs/utils@5.19.0

## 5.18.1

### Patch Changes

- @nifrajs/schema@5.18.1
  - @nifrajs/utils@5.18.1

## 5.18.0

### Patch Changes

- f1e842e: Honor browser Fetch Metadata on origin-less form writes, block active content and network-path URL bindings in islands, and redact common secret formats in structured log values by default. Tighten Host and secret-comparison diagnostics, fix CLI help and JSON flags, and normalize trusted forwarded IPs. Node now rejects failed listener starts and shares the shutdown promise. The coding-agent host keeps unchanged extensions active across reloads and can retry failed module evaluation.
- 36e5760: `FileStorage.get` now buffers at most 16 MiB per object and 16 MiB per metadata file, and throws a `RangeError` above either limit. `put` is not limited, so to read larger entries pass `new FileStorage(root, { maxReadBytes, maxMetadataBytes })`. Check request authorization before replaying agent evidence. Support batched session-store reads. Reduce work in CLI startup, MCP worker reuse, proxy forwarding, logging, client header merges, and server queues. Reject malformed scaffold arguments before creating files and make CLI help easier to scan.
- 833fc80: A key too large for `MemoryIdempotencyStore` is answered `400 idempotency_key_too_large` instead of `500`.
- f20d630: `rateLimitTiers` reads a raw request target starting `//` as a path when it resolves dot segments, as the router does.
- b7c4eca: Count request hooks against the local timeout and abort Web hooks' request signals on expiry. Preserve streaming through response-cache misses, storing a delayed body once it has been read to its end, keep signed download targets same-origin, and match service-worker requests against the exact precache URLs.
- 1d693f4: Reduce request and rendering overhead across runtimes. Let the built-in rate limiter charge its in-memory store synchronously while retaining the public store's Promise interface. Reuse the loaded React server renderer for synchronous rendering of warm pages. Reduce response-framing allocations and connection-wide scans in the experimental Node engine.
- @nifrajs/schema@5.18.0
  - @nifrajs/utils@5.18.0

## 5.17.0

### Minor Changes

- d150a68: `compression({ inlineMax })` gzips a buffered body of up to that many bytes on the calling thread. On Node the default hands every body to the thread pool, which costs throughput when each core already runs a process of its own: gzipping inline measured 1.5 to 4 times the pool's throughput at one CPU per process on Node 26. The default is unchanged.

### Patch Changes

- a6d0e89: Check response cache entries against the final response before storing them. Custom stores must preserve the new `finalized` flag, and entries written before that check was added miss on upgrade. Server component owner routes bypass the generic shared cache.
  
  Bound WebSocket receive queues and ISR document capture and retention. Release SSE producers when their stream ends, and evict idle channel histories as subscribers disconnect.
- @nifrajs/schema@5.17.0
  - @nifrajs/utils@5.17.0

## 5.16.0

### Patch Changes

- 50718d5: Evidence streams, subscription sinks, the admission queue, uploads and the OTLP export queue dequeue in constant time, so a deep backlog costs no more per item.
- 50718d5: A preflight from an origin the policy does not allow now gets a bare `204` without `Access-Control-Allow-Methods`, `Access-Control-Allow-Headers` or `Access-Control-Max-Age`, and requested header names are reflected only when each is a valid header token. A predicate `origin` runs for the preflight and again when the response headers are added.
- 50718d5: `createEventLoopLagSampler` returns a sampler with `stop()` and `[Symbol.dispose]()` that end its timer.
- 50718d5: Request-path helpers reuse their text encoders, the proxy reads the forwarded protocol without parsing the URL again, response compression hands its buffer over without a copy, and an MCP HTTP reply is serialized once.
- 50718d5: `MemoryResponseCache` also caps the bytes it holds (`maxTotalBytes`, default 64 MiB) and evicts the least recently used entry first, so a thousand large cached responses no longer sit in memory at once.
- 50718d5: `MemoryStore` reclaims expired windows a slice per hit instead of sweeping up to 100,000 entries inside one request.
- @nifrajs/schema@5.16.0
  - @nifrajs/utils@5.16.0

## 5.15.1

### Patch Changes

- @nifrajs/schema@5.15.1
  - @nifrajs/utils@5.15.1

## 5.15.0

### Patch Changes

- d3d7b35: Fall back to the normal body hook if render-time response construction fails. Preserve bodyless statuses when replaying cached responses. Apply the query cache cap to imperative writes and hydration. Require patched Undici peer versions. Honor promoted diagnostic errors in the CLI verdict and clear evicted query handles when the visitor changes.
- e24956f: `compression()` on Bun for Linux now gzips a buffered body up to 64 KiB inline instead of sending anything over 4 KiB to the thread pool. In Docker on four pinned CPUs a gzipped 8 KB JSON route served 1.2x as many requests from one process and 1.9x as many from four, and the gain held at 17, 33 and 67 KB. Bun on macOS keeps the 4 KiB cut, where the pool measured faster.
- a110c6c: `compression()` encodes a buffered string body itself before an inline gzip instead of handing zlib the string, which saves zlib a `Buffer` copy on every compressed reply (0.2 to 0.6 us on an 8 KB JSON body, Bun on Linux). The compressed bytes are unchanged.
- 5dfb947: A response-observer bundle can now offer `renderBody`, a synchronous fast path for its `onResponseBody` hook. When a handler returns a value, the framework runs it on the serialized JSON before any `Response` exists and builds one `Response` from the result, where the body tier built the rendered response and then a replacement for it. It applies only while the hook is the first response hook of the app (or of its group, under the group's prefix), and not on a reply carrying `c.set` headers or cookies, on an app with static response headers, or on an app with the idempotency plugin, whose stored reply must stay the identity one; those keep the body hook. The body hook is not run again over a response it rendered with new bytes, so it must be idempotent on its own output wherever else it sees one. `compression()` uses it: a returned value that gzips inline is answered as one `Response`. `c.json()` keeps its own reply, as a handler can read it back.
- @nifrajs/schema@5.15.0
  - @nifrajs/utils@5.15.0

## 5.14.0

### Patch Changes

- b1ae79d: Copied record, hash, hex and regex-escape helpers and a few chained type assertions are replaced by the shared `@nifrajs/utils` helpers and single assertions. The runtime expressions are the same, so behavior does not change.
- ae57f24: Chained type assertions in the source are replaced by single assertions or typed declarations. The edits are type-only, so behavior does not change.
- Updated dependencies [b1ae79d]
- Updated dependencies [b1ae79d]
- Updated dependencies [ae57f24]
  - @nifrajs/utils@5.14.0
  - @nifrajs/schema@5.14.0

## 5.13.0

### Minor Changes

- 9c8a464: The origins a `cors()` list or predicate and a `csrf({ origins })` list name are now trusted for form posts, so a frontend those already allow no longer needs a second copy in `formOrigins`. `cors()` with `"*"`, the default, adds none, and the server's own `formOrigins` list is kept.
  
  A route without a body schema now also refuses an unsafe request that has no content type, which `fetch` with `no-cors` sends, when its `Origin` names a site that neither `formOrigins`, `cors()` nor `csrf({ origins })` trusts. A request that carries a script-set `Authorization` header passes, since a browser preflights it; `Basic`, `Digest`, `Negotiate` and `NTLM` do not count, because a browser re-sends those from its auth cache with no preflight. An app that handles CORS outside nifra, such as a reverse proxy adding the headers, and takes bodyless cross-origin `POST`, `PUT`, `PATCH` or `DELETE` calls from a frontend without `Authorization` needs that frontend's origin in `formOrigins`.
  
  Audit the origins you give `cors()` and `csrf({ origins })`: a named origin may now also post a form to this server's routes, whatever methods or credentials that CORS policy allows. The trust covers the server that installs the middleware; a parent that merges or groups it keeps its own `formOrigins`, and a web page action still checks the backend's `allowedOrigins`.

### Patch Changes

- @nifrajs/schema@5.13.0

## 5.12.1

### Patch Changes

- @nifrajs/schema@5.12.1

## 5.12.0

### Patch Changes

- Updated dependencies [1834f5a]
- Updated dependencies [2383330]
- Updated dependencies [c4bd5b2]
  - @nifrajs/schema@5.12.0

## 5.11.0

### Patch Changes

- dae70f8: Require configured rate-limit headers to contain one valid IP address, canonicalize valid IP buckets, and use explicit trusted fallbacks or fail closed for invalid values.
- @nifrajs/schema@5.11.0

## 5.10.0

### Patch Changes

- @nifrajs/schema@5.10.0

## 5.9.0

### Minor Changes

- ee83f66: A `rateLimitTiers` tier's `prefix` can be a list, and every prefix in it charges the tier's one bucket, so `{ prefix: ["/api/exports", "/api/reports/download"], max: 30 }` allows 30 a window across both paths. The tier with the longest matching prefix across every tier's list is still the one charged, and a prefix listed twice, in one tier or in two, is refused when the limiter is built. A tier's new `name` sets its bucket's store scope (`tier:<name>:`); it defaults to the first prefix, so a tier named or listing its old prefix first keeps its live counters when the list changes. Two tiers with one name are refused. Rate-limit route evidence covers the routes under every listed prefix.
  
  `rateLimit` and `rateLimitTiers` now return a `RateLimiter`, a middleware with `keyOf(request, platform?)`: it resolves to the store key the request would be charged to, running a custom or async key and its client-IP fallback as a request would, or `undefined` when the request would be skipped, unclaimed with no floor, or unkeyable. It counts nothing.

### Patch Changes

- 0445564: Trailing trims, base64 padding strips and a few parsers run in time linear in their input. `parseByteRange` reads the range set after `bytes=` without its two quantifiers trading spaces, the srcset reader in server components, the keep-alive `:has(> ...)` check, the OpenAPI `$defs` reference reader and the build secret scan's credential-URL check no longer backtrack over a long run of one character, and a trailing run of slashes, dashes, commas, semicolons, underscores, newlines or `=` padding is stripped without retrying the run at every position.
- 6ba9740: `requestLocal<T>()` from `@nifrajs/core/server` is a per-request slot with `get`, `set`, `has` and `delete` whose value follows the request through the copies nifra makes of it: a `mount()` that strips its prefix, a mount's WebSocket pass reused for HTTP, a request target nifra resolves, the transport-codec and idempotency lanes, `methodOverride()`, a rewriting `trimTrailingSlash()` or `appendTrailingSlash()`, a live load, and the owner page's re-render after a progressive action. Every copy shares one scope: a value set before a mount is read in the child, and one the child sets is read through the parent's request. `carryRequestLocals(from, to)` joins a request a wrapper or an `onRequest` hook rebuilt to the same scope; a copy made without it starts empty. Values are held weakly and never cross requests. Make slots at startup: copies are linked only once a first slot exists, so a request copied before then starts empty.
- 5bc60b7: `@nifrajs/core` exports `varyOn(value, names)` from its root and `/server`: the `Vary` value that names each of `names` once, matched without regard to case, with `Vary: *` returned unchanged. The i18n `localeDetector()` and the middleware `language()` plugin set their `Vary` with it.
  
  `@nifrajs/agent` exports `parseAgentResume(raw)`, which reads a turn's `resume` (`{ continuation, approval? }`) from an untrusted value and returns `undefined` for anything else. The agent mount, A2A and AG-UI transports all parse a resume with it, so a continuation is accepted on the same terms whichever protocol carries it.
  
  `etag()` and `prettyJson()` release the upstream body's reader lock once a replayed body ends, fails, or is cancelled, as `cache()` already did.
- Updated dependencies [123409c]
- Updated dependencies [0445564]
- Updated dependencies [2383330]
- Updated dependencies [5f4416a]
  - @nifrajs/schema@5.9.0

## 5.8.0

### Patch Changes

- @nifrajs/schema@5.8.0

## 5.7.0

### Minor Changes

- b141cf4: A stop now tells the load balancer before it drains. `app.onStopping(fn)` runs as `stop()` begins,
  before in-flight requests drain, and `stop({ delayMs })` (or `gracefulSignals: { delayMs }`, and
  `signals: { delayMs }` on the Node and Deno adapters) keeps serving that long first, so a balancer
  polling readiness takes the instance out of rotation while it still answers. `onStop` hooks run after
  the drain as before, on Node and Deno too.
  
  `healthcheck()` readiness is reworked for production probes:
  
  - `/ready` answers `503 { status: "stopping" }` from the moment a stop begins, without running a
    check.
  - Each check gets an `AbortSignal` and a timeout (`timeoutMs`, default 2 s, settable per check), and
    reports `timeout` past it.
  - A check is never called again while an earlier call still runs, probes arriving during a run share
    it, and a finished run answers probes for `cacheMs` (default 1 s).
  - A check marked `optional: true` reports `degraded` and keeps `/ready` at `200`.
  - A check moving between passing and failing is logged once each way (`logger`, default
    `jsonLogger()`).
  
  The `/ready` body changes shape: each check is now `{ status: "pass" | "fail" | "timeout", ms }`
  (plus `optional: true`) where it was a boolean, and the top-level `status` can also be `degraded` or
  `stopping`. A monitor that reads the body rather than the status code needs updating.
  
  `nifra doctor` counts an `onStopping` hook as graceful-shutdown handling.
- 281cd38: A rate limit `key`, on `rateLimit`, on `rateLimitTiers` or on one tier, may now return a promise, so a
  bucket can follow a session whose signed cookie is verified with WebCrypto first. A key that throws or
  rejects is charged to the client IP the default key derives, so an unverified cookie never mints a
  bucket of its own; with no client IP either, the request is refused with a `500`, as an unkeyable
  request already was. A key that returns a string is not awaited.
  
  `rateLimitTiers` no longer requires a `floor`. Without one, a request no tier claims is not charged and
  carries no `RateLimit-*` headers, for apps whose edge or shell already applies a base limit. Its
  rate-limit route evidence then covers only the routes under a tier. A limiter with neither a floor nor
  a tier is refused when it is built.
- b141cf4: `logger()` logs the matched route template as `path` (`/share/:token`, never `/share/9f2c...`), so
  ids and tokens a URL carries stay out of request logs. A request no route matched logs its pathname;
  `rawPath: true` logs the pathname always. The query string is never logged.
  
  `routeTemplateOf(app)` is exported from `@nifrajs/core/server` for any plugin that labels requests by
  route; `@nifrajs/otel` tracing now uses it.

### Patch Changes

- Updated dependencies [a97b081]
- Updated dependencies [d083ad2]
- Updated dependencies [25f97c2]
- Updated dependencies [0e59830]
  - @nifrajs/schema@5.7.0

## 5.6.0

### Minor Changes

- 676a1f0: Harden idempotency replay admission and reservation handling, rate-limit capacity, and SSE resource limits.
  
  Idempotency covers the routes declared after it; installing it after any route that uses a covered method throws. A replay runs just before the handler, once the route's authentication, validation and every guard, registered before or after the middleware, admit the retry. A request no covered route handles, such as one a mounted app answers, releases its key. Replays without an admission marker are refused. Oversized cacheable responses retain terminal replay records, active leases renew for up to the replay retention TTL when supported, and lost reservations no longer report success. Stores without renewal reserve pending work for at least the replay retention TTL.
  
  `beforeHandler()` from `@nifrajs/core/server` marks a `beforeHandle` hook to run just before the handler, after every guard on the route, including guards registered after it in the same scope.
  
  The `idempotency()` return type is now `IdentityPlugin` rather than `Middleware`. Existing `.use(idempotency(...))` calls keep their spelling. Replace explicit `Middleware` annotations on the returned plugin with `IdentityPlugin` from `@nifrajs/core`, or let TypeScript infer the type; install the plugin directly with `.use()` instead of extracting its middleware hooks.
  
  Rate-limit capacity refuses new keys while preserving live quotas, and each capacity check resumes its bounded scan for expired windows where the last one stopped. SSE checks each encoded frame against the remaining byte budget, and the client stops reconnecting after HTTP 204. Server-component builds resolve public environment values consistently for browser defines and generation hashing.

### Patch Changes

- 68c3fc7: `compression()` does nothing on Cloudflare Workers, which compress responses themselves. Before, a body it gzipped there reached the client gzipped twice: the runtime encodes again any body sent with `Content-Encoding: gzip`.
- 28ec36a: `@nifrajs/middleware/context-storage` does no work when imported, so a bundle that imports it without calling it leaves it out. `getContext()` outside a request now also says that a partially prerendered shell is built outside every request.
- 2eabd83: `etag()` keeps an `ETag` the handler already set and answers `If-None-Match` against it, instead of replacing an app-managed version with a content hash. `etag()`, `conditionalResponse()` and `rangeResponse()` read an `If-None-Match` list with a comma inside a quoted ETag as one tag.
  
  `env.number()` reads plain decimal text only (`0x10`, `1e3` and `Infinity` are refused), and `env.number()` and `env.port()` treat a value of only spaces as unset, so a `default` applies. `env.boolean({ default })` returns the default for a variable that is set but empty.
  
  `serverFunctions()` mounts a second module under a namespace already in use, so `admin/todos.fn.ts` and `user/todos.fn.ts` are both served; an export name both modules use fails at boot as a duplicate route. Before, the second module was skipped and its functions answered 404. A module no app uses any more is not kept in memory by its namespace. The client build fails on a `*.fn.ts` file whose name `serverFunctions()` would refuse as a namespace, naming the file.
  
  `requireSession()` documents that it passes any non-empty session, which a visitor can have before signing in; `requireUser()` is the signed-in guard.
- a6010f9: An `authenticate()` stage now gates the `mount()` and `mountFetch()` handlers registered after it, as it gates the routes declared after it. So do the required auth plugins built on one: `bearer()`, `jwt()`, `basicAuth()` and `apiKey()`. Before, `server().use(bearer(...)).mountFetch("/legacy", handler)` served `/legacy/*` to any caller, for every method, while the routes beside it answered 401. A request a stage refuses gets the stage's response and never reaches the mounted handler or child app, its WebSocket upgrades included; a stage that throws answers 503 `auth_unavailable` and logs the cause. A mount registered before the stage stays public, so mount first when the legacy app keeps its own auth.
- f25a8d2: `compression()` gzips a streamed response as one deflate segment per chunk, joined into a single gzip member, so each chunk still reaches the client as soon as it is written at less CPU than one gzip stream flushed per chunk. Each segment may refer back into the 2 KB before it, so small chunks after a large one compress as well as before. A chunk of up to 1 KB is deflated with fixed Huffman codes without zlib's per-call setup, unless those codes cannot halve it. Bytes a producer marks with `markRepeatedPrefix`, such as a partially prerendered page's shell, are compressed once, when a second response carries them, and reused for every later response whose chunk still holds them. Where `node:zlib` has no `crc32` (Node before 22.2), it keeps one gzip stream flushed per chunk.
- 375711b: `verifyWebhook` computes the expected HMAC once per secret and compares it to every signature the header lists, so a Stripe header carrying many `v1=` entries no longer costs one HMAC over the body per entry. `trimTrailingSlash` strips a trailing run of slashes in linear time; a long run of slashes inside the path no longer costs time quadratic in its length.
- Updated dependencies [13f6b38]
- Updated dependencies [9efc061]
- Updated dependencies [740a781]
  - @nifrajs/schema@5.6.0

## 5.5.1

### Patch Changes

- @nifrajs/schema@5.5.1

## 5.5.0

### Minor Changes

- aed4a76: `csrf()` lets a QUERY request through without a token by default, as it does a `GET`: a cross-site page cannot send one, since a form has no such method and a cross-origin `fetch` with it must pass a CORS preflight. List `"QUERY"` in `methods` to guard it anyway. `cors()` includes `QUERY` in the methods its preflight advertises by default.

### Patch Changes

- ba2941c: The portable/Deno weak ETag fingerprint hashes strings as UTF-8, including replacement of unpaired surrogates, without allocating an encoded copy. String and raw-byte responses now fingerprint UTF-8 consistently; switching between text `Ã©` and raw UTF-8 `é` could previously answer an incorrect 304.
- 4ea30e4: `compression()` gzips a framework-serialized body by the fastest route each runtime has, measured over HTTP against the `CompressionStream` it used before. Bun gzips a body of up to 4 KiB inline and a larger one with a single `node:zlib` call (2 KB / 8 KB / 32 KB JSON: 1.14x / 1.40x / 2.10x). Deno gzips every body inline (2 KB / 8 KB / 32 KB: 1.38x / 1.72x / 1.89x). Node uses the single call up to 8 KiB (2 KB / 4 KB: 1.19x / 1.11x) and keeps the stream past that. A body that compresses far beyond typical JSON or HTML (over 100x) can serve slightly slower on Bun (0.93x).
- 57a507f: `etag()` fingerprints a body with the runtime's native hash: `Bun.hash` on Bun and node:crypto's one-shot SHA-1 on Node, neither copying a string body first. Deno keeps FNV-1a, now run over the string itself. A JSON `GET` of 2-64 KB through `etag()` costs 1.86-2.31x less CPU on Bun, 1.19-1.54x less on Node and 1.05-1.11x less on Deno. Weak tags change once with this release, so a cached copy is answered with a 200 on its first revalidation after the upgrade; the Bun and Node tags are also wider than the 32-bit FNV-1a they replace.
- 4af4b3b: `etag()` now answers `HEAD` like `GET`: a `HEAD` response carries the `ETag` its `GET` would, and a matching `If-None-Match` gets `304 Not Modified`.
- db2546c: `compression()` adds `Vary: Accept-Encoding` to the identity response it sends a client that does not accept gzip, whenever it would have compressed that response for one that does. Only the gzip response carried it before, so a shared cache could store the identity bytes and replay them to gzip-capable clients. A response that is never compressed (too small, an incompressible type, already encoded, a range, or `no-transform`) still gets no `Vary`.
- @nifrajs/schema@5.5.0

## 5.4.0

### Patch Changes

- @nifrajs/schema@5.4.0

## 5.3.0

### Patch Changes

- 400d1fa: `prettyJson()` passes a response through unchanged when its indented form would outgrow it more than eightfold (with a 64 KiB floor). Indentation repeats the nesting depth on every line, so a few kilobytes of deeply nested JSON, for example a request body an endpoint echoes back, expanded to tens of megabytes. The budget is checked before each line is built, so nothing past it is allocated.
- 808bac8: A response body refused by its `content-length` alone is now cancelled. `readBoundedBytes` (behind the typed client's `maxDecodedBytes` and `decodeTransportResponse`) and the `jwks()` key fetch threw on an oversized declared length without touching the body, which left the stream, and its connection, open until the sender gave up.
- 69dfb60: `rangeResponse()` and `servePublicDir` ignore a `Range` header on a HEAD request, as RFC 9110 section 14.2 defines range handling for GET only: HEAD answers 200 with the full `content-length` and no `content-range`, the same as the Node static bridge. Before, HEAD with `Range` answered 206 or 416 with the metadata of the requested slice.
- Updated dependencies [7ab9692]
  - @nifrajs/schema@5.3.0

## 5.2.1

### Patch Changes

- @nifrajs/schema@5.2.1

## 5.2.0

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.
- Updated dependencies [9498cf8]
- Updated dependencies [1f3ff32]
  - @nifrajs/schema@5.2.0

## 5.1.0

### Patch Changes

- f889ce8: `idempotency()` replays a stored response from `beforeHandle` when the route that produced it is declared after `.use(idempotency())`, so a retry passes the route's authentication, validation and earlier `beforeHandle` guards again first: a credential revoked or expired since the first request gets the route's current answer, not the stored one. The key is still claimed in `onRequest`, so an in-flight collision answers 409 as before. Stored records carry `recheck: true` for such routes; a record without it, from a route declared before the middleware or an earlier version, is replayed in `onRequest` as before.
- @nifrajs/schema@5.1.0
- 025b94d: Loop-lag shedding in `createAdmissionController` now sheds every request that arrives while the event loop is lagging, not just one per sampler tick. `createEventLoopLagSampler` used to reset its window on every read, so the first request after a stall read the lag and every request after it, until the sampler's next tick, read 0 and was admitted (1 shed, 9 admitted after a 300 ms stall). A read with no new sample since the previous one now returns that previous window's value, for both the built-in timer-drift sampler and an injected histogram.
- 56855a8: `jwks({ url })` now remembers a fetch that failed or returned an empty key set for `failureCooldownMs` (new option, default 5 s). Inside that window a request that needs the set gets the same answer at once (the fetch error, or no key) instead of starting its own fetch, and a stale set starts no new background refresh. Before, nothing was cached after a failure, so while the identity provider was down every request carrying a `kid` waited up to `timeoutMs` (5 s) on a fresh fetch. Set `failureCooldownMs: 0` for the old behavior.
- a954d67: `openapi({ ui: true })` now loads an exact Scalar build (`@scalar/api-reference` 1.72.1's `dist/browser/standalone.js` on jsDelivr) with a Subresource Integrity hash and `crossorigin="anonymous"`. Before, the page loaded the unversioned package URL with no integrity check, so whatever was published as `latest` ran on the API's own origin. A new `ui.integrity` option sets the hash for a self-hosted copy given as `ui.cdn` (which gets no hash unless you pass one), or `false` to send none.

## 5.0.0

### Major Changes

- 0aed425: Required `basicAuth`, `bearer`, `apiKey` and `jwt` refuse in the `authenticate()` stage: before the body is read or validated and before any `derive` or `beforeHandle`. An unauthenticated request gets the 401 and its challenge, never a 413 or a 422, on every route shape, lane and WebSocket handshake. With valid credentials an invalid body is still a 422. `optional: true` never refuses and keeps validation first. A `verify` that throws in required mode is a 503. A rate limiter written as a `beforeHandle` behind these guards no longer sees refused requests; `rateLimit()` runs in `onRequest` and still counts them.

  The `authenticate()` input adds `params`, the raw `search`, the parsed and frozen `query` (the parser `c.query` uses; a repeated key is an array) and the `request` (its body must not be read). The query is for short-lived, single-use tickets, such as one for a WebSocket handshake.

  Project evidence and reflection keep a route's chosen `validationOrder`.

  `nifra check` reports a route that claims runtime authentication, declares an input schema and authenticates in a hook that runs after validation (NF-S008, warning). It reads the backend the contract-lock check loads, so it runs when `contracts.lock.json` exists. Fix it with `authenticate()`, or with `validationOrder: "auth-before-validation"` on the route.

  The dev feed (`nifra_logs`, `nifra_errors`, request traces and the persisted log) records a query's keys and never its values.

### Minor Changes

- f5cd30f: `jwks()` no longer holds requests on a slow identity provider, and it picks up a rotated key before the cache expires. Inside the `staleMs` window, a request is answered from the last good key set at once while one refresh runs behind it. Before, every refresh wave waited up to `timeoutMs` while the provider hung. A token whose `kid` is missing from the cached set now refetches the set, at most once per the new `cooldownMs` option (default 30 s), so made-up `kid`s cannot turn every request into a fetch. With `staleMs: 0` every refresh is still awaited and fails closed.
- 62d73a7: A typed SSE route (`app.sse()`) is now in the OpenAPI document. Before, it was a bare `200` with no content, so a client generator for another language had nothing to build the event type from. Its `200` answers `text/event-stream`, and its event schema becomes a named component (`<operationId>Event`, or one named after the path, deduplicated) so a generator emits a type for it. `toOpenAPI(app, { openapiVersion: "3.2.0" })` (and `openapi({ openapiVersion })`) declares OpenAPI 3.2 and describes each event with the standard `itemSchema`: a `data` string whose `contentSchema` is the event schema, plus `event`, `id`, and `retry`. The default stays 3.1, which has no field for stream items, so the same schema rides as `x-itemSchema` beside `schema: { type: "string" }`. A new docs page, /docs/control-api, shows a control API built this way: methods as routes, a resumable typed event stream, the typed client, and the document for other languages.
- c6a4477: `rateLimitTiers({ store, floor, tiers })` charges each request to exactly one bucket: the tier with the longest static prefix that holds the request path, else the floor. Tiers never stack on the floor, so a tier may allow more than it. It runs before routing, so 404s, 405s and bodies that fail validation are charged; prefixes are validated when the limiter is built; each tier counts in its own store keys; and every instance has its own name, so `use()` and `merge()` never drop one. `rateLimit()` gains `skip(req, platform)`, which leaves a request uncharged and without `RateLimit-*` headers.

### Patch Changes

- eaf030b: The server records each request an authentication stage accepts, and `isAuthenticatedRequest(req)` from `@nifrajs/core/server` answers for the request response hooks receive, on every runtime and after an `onRequest` hook replaces the request. `markAuthenticatedRequest(req)` records a request an integration verified outside a stage; the optional `bearer`, `apiKey`, `jwt` and `basicAuth` guards call it. `cache()` treats a response to such a request as private, so it is stored only when the response is explicitly `public` or carries `s-maxage`, whatever header carried the credential, including an `apiKey({ header })` outside `authenticatedHeaders`.
- 7775c2b: Respect response revalidation directives and freshness when caching responses. Bypass no-cache and stale responses, cap the application TTL by max-age or s-maxage and Age, and reject old stored entries that require validation.
- d08b918: `compression()` now flushes each chunk of a streamed body as it is compressed on runtimes with `node:zlib` (Bun, Node, Deno), so a streamed page shell reaches the client before the rest of the page instead of after the whole stream closes. Runtimes without `node:zlib` keep using `CompressionStream`.
- 8606fa4: `csrf()` (middleware and auth) accepts a same-origin HTML form POST sent under `Referrer-Policy: no-referrer`, which `securityHeaders()` sets by default. Such a form arrives with `Origin: null`, and every one was refused with 403. A request with `Origin: null` now passes only when the browser's own `Sec-Fetch-Site` header says `same-origin`, and only in the default same-origin mode; an explicit `origins` allowlist still refuses it.
- 127194f: `idempotency()` no longer stores a response under the anonymous key when the request was authenticated by a credential outside `principalHeaders` (an `apiKey()` guard or an `authenticate` stage reading `x-service-key`, say). Replay runs before authentication, so an anonymous caller who presented the same `Idempotency-Key` was replayed the owner's stored response. Such requests now run each time; add the credential header to `principalHeaders` to dedupe them.
- 478daa4: `idempotency()` no longer stores request rejections (400, 404, 405, 413, 414, 415, 422, 431) for replay, alongside the statuses it already skipped. Storing them let anyone fill a `MemoryIdempotencyStore` with fresh keys sent to a route that does not exist, after which every legitimate write got 503 until the entries expired a day later. A handler that answers 400 or 422 after a side effect can keep the old behavior with its own `shouldCache`.
- 55f4fdb: `localeDetector()` and `language()` add `Vary: Accept-Language` to every response, and `localeDetector()` adds `Cookie` too when it reads a locale cookie, so a shared cache no longer serves one visitor's language to another. An existing `Vary` is extended, never replaced, and `Vary: *` is left alone.
- e370381: `basicAuth()` accepts the `Authorization` scheme in any letter case, as HTTP defines it. A client that sent `basic` or `BASIC` with valid credentials was answered 401; it is now let in, like `Basic`.
- 90d9ee6: `csrf()` publishes its route evidence for every method it guards. It guards every method but GET, HEAD and OPTIONS, custom ones included, but published evidence only for POST, PUT, PATCH and DELETE, and dropped custom methods from an explicit `methods` list. An assurance policy can now see that a custom-method route is protected.
- 0abe593: A second `healthcheck()`, `cacheControl()` or `openapi()` with its own configuration now applies alongside the first instead of being skipped as a duplicate. Applying the same instance twice still wires it once.
- 7535dfe: `negotiateContentType()` and `parseAcceptHeader()` accept the `*/*` media range that browsers, `fetch` and `curl` send, so such a request no longer matches nothing. `*/*` still ranks below a named type or `type/*`, and an invalid `*/json` is ignored.
- 7a165de: A Response returned to more than one request no longer carries one request's headers to another. A Response without a body (a module-level `new Response(null, { status: 204 })`, a kept redirect) can be sent any number of times, so the cookies a handler queues with `c.set.cookie`, the app's `responseHeaders`, and the headers written by `onResponse` hooks, response observers and response middleware go on a copy made for the request; the Response the handler returned stays as it was built. A Response with a body can be sent once: returning it again answers `500` with `{"ok":false,"error":"internal_error"}` and none of the headers written for the earlier request. On `@nifrajs/node`, a response whose body cannot be written is answered with a `500` that carries none of the headers set for it.

  `writableResponse(response, request?)`, exported from `@nifrajs/core/server`, returns the Response a request may write headers on: the response itself when it has a body and writable headers, otherwise a copy. Pass the request and a copy already made for it is reused by its later writers. `toResponse`, exported from `@nifrajs/core/edge-kit`, takes the same optional last argument: the copies and body-less responses it builds are then reused by that request's later writers instead of being copied again. A Response the handler returned is never treated as the request's own.

  `renderResult(result)`, exported from `@nifrajs/core/edge-kit`, renders a framework `ResponseResult` exactly as `toResponse` does without taking a handler's `Response`. `@nifrajs/edge` renders its rejections with it; responses are unchanged and the bundle is smaller.

- Updated dependencies [a0a02f4]
- Updated dependencies [0aed425]
- Updated dependencies [eaf030b]
- Updated dependencies [7de0397]
- Updated dependencies [4199ff3]
- Updated dependencies [90d9ee6]
- Updated dependencies [364a234]
- Updated dependencies [c06cba5]
- Updated dependencies [f4d3852]
- Updated dependencies [4a82ae0]
- Updated dependencies [0ff867a]
- Updated dependencies [e7391bf]
- Updated dependencies [0b80a59]
- Updated dependencies [c64db12]
- Updated dependencies [3753104]
- Updated dependencies [4b3b1fa]
- Updated dependencies [3562557]
- Updated dependencies [53087f3]
- Updated dependencies [2def6c7]
- Updated dependencies [b5b5bc3]
- Updated dependencies [22e1777]
- Updated dependencies [3a483cd]
- Updated dependencies [35f52c7]
- Updated dependencies [343cb81]
- Updated dependencies [d91fd44]
- Updated dependencies [b13e071]
- Updated dependencies [077657f]
- Updated dependencies [a5963cb]
- Updated dependencies [05aac0e]
- Updated dependencies [1a6616f]
- Updated dependencies [7775c2b]
- Updated dependencies [846e2f6]
- Updated dependencies [aadd9fc]
- Updated dependencies [ea16748]
- Updated dependencies [fc0284a]
- Updated dependencies [5b22f4d]
- Updated dependencies [1b94593]
- Updated dependencies [9f58295]
- Updated dependencies [62d73a7]
- Updated dependencies [b9608ac]
- Updated dependencies [7a165de]
- Updated dependencies [4064f36]
- Updated dependencies [48aad8c]
- Updated dependencies [c669308]
- Updated dependencies [2fbb4f0]
- Updated dependencies [41050ed]
- Updated dependencies [fc837cb]
- Updated dependencies [b80ce77]
- Updated dependencies [9b1acc9]
- Updated dependencies [740109f]
- Updated dependencies [e0a25fe]
- Updated dependencies [3630b6e]
- Updated dependencies [1290c6d]
- Updated dependencies [d0a7d58]
  - @nifrajs/core@5.0.0
  - @nifrajs/schema@5.0.0

## 4.0.2

### Patch Changes

- @nifrajs/schema@4.0.2

## 4.0.1

### Patch Changes

- @nifrajs/schema@4.0.1

## 4.0.0

### Minor Changes

- ff5a779: A static response header a group declares replaces the value its enclosing scopes declared for that name, on the group's routes. A value the route sets itself still wins. `securityHeaders()` takes its configuration into its plugin name, so a group's `use(securityHeaders({ ... }))` with a different configuration applies over the app's on the group's routes, where it was skipped as a repeat; the same configuration applied twice is still a no-op.
- 29c6c94: feat(middleware): client-IP default keys and a CSRF form field

  `rateLimit()` without `key`, `header`, or `trustedProxies` keys each bucket on the caller IP the
  server resolved: the socket peer, or the app's `server({ clientIp })` trust declaration behind a
  proxy. It no longer throws at construction, so the scaffolded backend templates, which pass only
  `store`, `max`, and `windowMs`, start. A request with no resolvable caller IP gets 500
  `rate_limit_key_unavailable`. A custom `key` receives the platform as its second argument.

  `ipRestriction()` without `clientIp`, `header`, or `trustedProxies` judges the same resolved caller
  IP, and denies a request that has none. A custom `clientIp` receives the platform as its second
  argument.

  Both read an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, how Bun and Node report an IPv4 peer on
  their default listener) as the IPv4 address it carries, so IPv4 `allow`/`deny` rules match it; a rule
  may also be written in that form (`::ffff:10.0.0.0/104`). `rateLimit()` counts an IPv6 caller by its
  `/64`, however the key was derived.

  `csrf({ field })` also accepts the token from a form field in an
  `application/x-www-form-urlencoded` or `multipart/form-data` body, for plain HTML forms that cannot
  set a header. Bodies over `fieldMaxBytes` (default 64 KiB) are not read for the field, file parts
  never count as the token, and the body stays readable by the route. Keep the Origin check on when
  using a field.

- d60b262: Several response middlewares are stricter about what they read and write:

  - `problemDetails()` inspects a raw error response only when it is JSON and not declared larger than `maxBytes`, so a streamed HTML error page or an endless stream is no longer read before the response is sent.
  - `prettyJson()` re-indents JSON without re-serializing it, so an integer past 2^53, `1e400`, `-0`, and string escapes reach the client exactly as written.
  - `multipartResponse()` quotes a boundary that holds a parameter delimiter (`( ) , / : = ?` or a space), so a parser reads the whole boundary.
  - `requestId()` uses an inbound id only when it is 1-200 visible ASCII characters, replacing anything else with a generated id. A new `accept` option replaces that rule.
  - `language()` reads at most the first 32 ranges of `Accept-Language`.
  - `compression()` weakens a strong `ETag` on the gzip representation, which is a different byte sequence from the one the tag named.

### Patch Changes

- 1b2d53a: `replacedRequestOf(request)` returns the request an `onRequest` hook replaced with this one. Response hooks receive the request the route ran with, so a middleware that keyed state on the request its `onRequest` saw can walk back to it. `idempotency()` uses this to keep its claim when a later hook such as `methodOverride()` rewrites the request: a retry replays the stored response instead of answering 409 and then running the handler a second time. `metrics()` uses it to count such requests and to decrement its in-flight gauge for them.
- 894f888: `csrf()` rejects a streamed form body as soon as it passes the token field limit, and cancels the request body without waiting for the stream's own cleanup. A form within the limit still reaches the handler with its body intact.
- 4936309: perf(core,node): close the realistic-route Node gap to Fastify

  The fused derive-before(-after) lifecycle lanes only had Web (`Response`-building)
  renderers, so on the Node-direct lane a derive+before route fell back to the generic
  route program while Bun rode the single closure. The same lanes now build a generic
  (finalize/wrapResponse-parameterized) fused runner that the Node dispatcher prefers
  exactly as it prefers the body-only runner - validate → derive → before → handler →
  (after) in one frame, finalizing through the caller's own outcome renderer. Semantics
  are stage-for-stage identical to the generic program (pinned by a Web-vs-Node-direct
  parity suite); Bun's fused Web lanes are untouched.

  `@nifrajs/node`'s JSON writer now emits lowercase `content-type`/`content-length`,
  matching the other Node writer paths and the Web runtimes. Proven lowercase,
  mutable records stay in place and receive framing headers without the old
  rename-and-delete dictionary-mode transition; mixed-case, frozen, and explicitly
  framed records keep the isolated normalization fallback.

  Realistic-shape bench (oha, auth + security headers + CORS + request-id + cookie,
  Node): GET 89% → 96% of Fastify, POST 94% → ~98%, body-hash 92% → 96% (each now at
  or above the raw-`node:http` ceiling).
  The Node adapter's parser-error drain guard keeps the same close-after-active-responses contract with a per-socket active counter and shared response-finish/close release listener, removing the per-request response Set while retaining close-only abort cleanup.

- 6daaa05: Each guard you build is its own plugin: `bearer()`, `basicAuth()`, `jwt()`, `ipRestriction()`, `rateLimit()`, `csrf()` and `bodyLimit()`. A second, stricter one before later routes or inside a `group()` applies alongside the first. The same instance passed to `use()` twice still applies once.
- 8e52704: fix(middleware, auth): CSRF behind TLS proxies, CORS caching, and token parsing

  The CSRF same-origin default in `csrf()` from both packages accepts an `https:` Origin on an `http:`
  request URL, which is what a TLS-terminating proxy presents. A downgrade or another host is still
  rejected.

  `cors()` with an allowlist or predicate sends `Vary: Origin` on every response, including ones that
  carry no `Access-Control-Allow-Origin`. An existing `Origin` member is not repeated, and `Vary: *` is
  kept as it is.

  `jwt()` and `verifyCsrfToken()` accept only canonical base64url signatures. `jwt()` and `bearer()`
  match the `Bearer` auth-scheme case-insensitively.

- a9923cc: `idempotency()` no longer caches a `401`, `403`, `408`, `409`, `425`, or `429` by default. Each says the operation did not run, so a retry under the same key now reaches the handler instead of replaying the refusal until the key expires. A custom `shouldCache` is unaffected.
- 7f64e2c: fix(middleware): a date-form `If-Range` in `rangeResponse()` keeps the range only when it equals the
  representation's `Last-Modified` to the second, as RFC 9110 requires. Any other date, earlier or
  later, gets the whole representation with 200.
- 027f795: `etag()` passes an event stream (`text/event-stream`) through untouched, and likewise a raw-body response marked `cache-control: no-store` or `no-transform`, instead of reading the whole body to hash it before any of it is sent. `compression()` no longer treats `text/event-stream` as compressible, so each event reaches the client as it is produced rather than waiting for the gzip window to fill.
- Updated dependencies [dde125b]
- Updated dependencies [72b62fa]
- Updated dependencies [aa44e93]
- Updated dependencies [4a3ee60]
- Updated dependencies [aad6297]
- Updated dependencies [dad0d41]
- Updated dependencies [538adc2]
- Updated dependencies [f47edd1]
- Updated dependencies [df9530a]
- Updated dependencies [3e6973f]
- Updated dependencies [25e8edf]
- Updated dependencies [2b5e5fc]
- Updated dependencies [3b090de]
- Updated dependencies [da7d792]
- Updated dependencies [612a296]
- Updated dependencies [fb14dfa]
- Updated dependencies [8ae97f6]
- Updated dependencies [4af6f39]
- Updated dependencies [ca8b50d]
- Updated dependencies [b00a889]
- Updated dependencies [b53d64f]
- Updated dependencies [66fd712]
- Updated dependencies [9c3d524]
- Updated dependencies [738e7a1]
- Updated dependencies [4801cac]
- Updated dependencies [1b2d53a]
- Updated dependencies [25fe13d]
- Updated dependencies [0852290]
- Updated dependencies [0589dbe]
- Updated dependencies [2e2d8c0]
- Updated dependencies [856f5ce]
- Updated dependencies [18aa5aa]
- Updated dependencies [cfd86b3]
- Updated dependencies [8ff96c9]
- Updated dependencies [4c46199]
- Updated dependencies [eef4932]
- Updated dependencies [6de8686]
- Updated dependencies [d7892ea]
- Updated dependencies [4936309]
- Updated dependencies [ff5a779]
- Updated dependencies [bbdc5a1]
- Updated dependencies [10bc446]
- Updated dependencies [e8270d9]
- Updated dependencies [ff4a062]
- Updated dependencies [43ba944]
- Updated dependencies [46c741a]
- Updated dependencies [7bfa25e]
- Updated dependencies [4936309]
- Updated dependencies [6e257a6]
- Updated dependencies [4a03d30]
- Updated dependencies [8e30090]
- Updated dependencies [28f3aaf]
- Updated dependencies [6d20355]
- Updated dependencies [6907cbe]
- Updated dependencies [4b8d8de]
- Updated dependencies [f56b6a8]
- Updated dependencies [b64c3ee]
- Updated dependencies [bda9637]
- Updated dependencies [81c720e]
- Updated dependencies [ed60b23]
- Updated dependencies [a158b74]
- Updated dependencies [ff25d68]
  - @nifrajs/core@4.0.0
  - @nifrajs/schema@4.0.0

## 3.5.0

### Patch Changes

- 6046984: Close fresh security and correctness gaps in table allowlists, ISR/cache behavior, streamed response capture, idempotency ownership, and canonical redirects.
- Updated dependencies [82c3018]
  - @nifrajs/schema@3.5.0

## 3.4.0

### Patch Changes

- Updated dependencies [719d82e]
  - @nifrajs/schema@3.4.0

## 3.3.0

### Patch Changes

- @nifrajs/schema@3.3.0

## 3.2.0

### Patch Changes

- f34a050: Record the pending source changes for these packages in their release notes so fixed-version publishing does not omit their changelog entries.
- Updated dependencies [e88c23a]
  - @nifrajs/schema@3.2.0

## 3.1.0

### Patch Changes

- 1400f6c: Portable response header, body, and raw-response observation is now enabled explicitly with `responseObserver()` from `@nifrajs/core/response-observer`. Official middleware that uses these tiers remains compatible and enables the runtime automatically.
  - @nifrajs/schema@3.1.0

## 3.0.0

### Patch Changes

- Updated dependencies [f3d2a35]
- Updated dependencies [6e43c15]
- Updated dependencies [f0fd370]
- Updated dependencies [86a555b]
- Updated dependencies [8c5f4cf]
- Updated dependencies [f0fd370]
- Updated dependencies [381bbf3]
- Updated dependencies [36801ae]
- Updated dependencies [9acadba]
- Updated dependencies [99fc683]
- Updated dependencies [73d894d]
  - @nifrajs/core@3.0.0
  - @nifrajs/schema@3.0.0

## 2.14.1

### Patch Changes

- @nifrajs/schema@2.14.1

## 2.14.0

### Patch Changes

- @nifrajs/schema@2.14.0

## 2.13.0

### Patch Changes

- e0b2dd6: Harden three regex-adjacent input paths against pathological input. The byte-range parser bounds an
  oversized `Range` header before the matcher runs rather than after; the problem-details type builder
  strips trailing slashes with a linear scan instead of a backtracking pattern; and the dev SSR
  import-graph specifier pattern no longer has an ambiguous whitespace group. Behavior is unchanged for
  valid input.
  - @nifrajs/schema@2.13.0

## 2.12.1

### Patch Changes

- @nifrajs/schema@2.12.1

## 2.12.0

### Minor Changes

- 0fd146f: The default idempotency store key is now scoped by a digest of the caller's credential headers as
  well as by method + path. Presenting another caller's `Idempotency-Key` used to address their stored
  entry and replay their response; it now addresses a different key entirely. The headers that identify
  a caller are configurable via `principalHeaders` (default: Authorization, Cookie, x-api-key), and only
  a SHA-256 digest ever becomes part of a key - a raw credential as a store key would show up in every
  Redis `KEYS` dump and slow-log line. A custom `key` still replaces the scoping wholesale and must fold
  in the principal itself; it may now be async.

  `MemoryIdempotencyStore` is bounded: `maxEntries` (default 10,000) and `maxKeyBytes` (default 1024).
  Reaching the cap refuses rather than evicts - every entry is a live lock or a response someone is
  entitled to replay, so evicting to make room is how a duplicate charge happens - and the middleware
  answers `503 idempotency_unavailable` with `retry-after`. Expired entries are swept incrementally, so
  a normal request never walks the map.

- 9a9346e: `app.use(plugin)` keeps the caller's server type. A plugin built with `definePlugin` whose input
  server type is not pinned used to widen the app to `Server<any, any>`, so every route declared
  before _and_ after the `use` lost its types and the typed client silently degraded to `any`. That
  case is now a compile error at the `use` call site, naming the definer to switch to; the plugin is
  unchanged at runtime.

  Pick the definer that matches what the plugin does: `defineContextPlugin<D>` when it adds context
  via `derive`/`decorate` (the registry threads through and `D` is added to every downstream handler
  context), `defineRouterPlugin` when it mounts routes/hooks and adds no context (mount as a side
  effect, return the app). `definePlugin` still works when its input type is pinned - annotate the
  parameter (`(app: typeof api) => ...`) or pass explicit type arguments.

  Every first-party plugin now threads: `jwt`, `tokenAuth`, `basicAuth`, `durableCommand`, `etag`,
  `compression`, `problemDetails`, `prettyJson`, `methodOverride`, `trailingSlash`, `cacheControl`,
  `devtools`, and `metrics` return an `IdentityPlugin`; `timing`, `language`, and `tracing` return a
  `ContextPlugin` of what they add (`{ timing }`, `{ language, languageMatch }`, and
  `{ trace, observation, causality }` respectively), so `c.timing` / `c.language` / `c.trace` are
  typed without a manual annotation. `combine(...)` is typed as an identity bundle and
  `namedCombine(name, ...)` is its deduped, named form.

  A type-level test asserts the threading for each definer shape, so a regression fails `typecheck`
  rather than surfacing as `any` in a downstream app.

- 59e547b: `securityHeaders` gains opt-in cross-origin isolation knobs: `crossOriginOpenerPolicy`, `crossOriginEmbedderPolicy`, `crossOriginResourcePolicy`, and `permissionsPolicy`. All remain off by default and are declared as static response headers, so the fused native lanes are preserved.
- dbc0b79: Signing-secret rotation. `signValue`/`unsignValue` (and the new `CookieSecret` type), session `secret`, and CSRF `secret` now also accept a rotation list: the first secret signs, any listed secret verifies, so keys rotate without invalidating live cookies, sessions, or CSRF tokens. Every listed secret must meet the 32-byte floor and an empty list throws; the single-secret path is unchanged.

### Patch Changes

- eb3602b: `cache()` no longer serves a stored entry to a credentialed request. The write side already refused to
  store a personalized response, but a request carrying credentials could still be answered from an
  entry stored earlier by an anonymous caller, before the route's own authentication ran. Reads now
  apply the same test as writes: a request carrying a credential header only reads an entry whose own
  `Cache-Control` marks it public (`public` or `s-maxage`). The credential headers are configurable via
  `authenticatedHeaders` and now include `x-api-key` alongside Authorization and Cookie. Routes with
  `cacheAuthenticated: true` are unaffected.
- 70ebad4: `jwt()` now verifies that a `CryptoKey` passed as the verification key actually matches the algorithm
  being verified. A key imported for one algorithm was previously used as-is for whichever `alg` the
  configuration named, so an HMAC secret could be handed to an RS256 verification (and vice versa),
  turning the algorithm choice into something the key no longer pins down. The key's `type`,
  `algorithm.name`, `algorithm.hash`, and `verify` usage must all line up, or the token is rejected with
  a JWT error. Raw string and `Uint8Array` secrets are imported by the middleware itself and were
  already bound.
- 5e4e31a: The Node-direct response path asks "are these header names already the lowercase wire spelling"
  once per request instead of three times. Core answers it where the answer is already in hand - the
  static-header fold derives each name's lowercase form anyway, and the native response walk was
  walking the same keys - and publishes it as a symbol-keyed mark the header view and `@nifrajs/node`'s
  direct writer read instead of re-scanning. An app that registers a raw `onNodeResponse` twin (one
  handed the record itself rather than the case-normalizing view) is never marked and keeps the
  per-reader scans, since such a twin writes after the point the mark would be set. Wire output is
  unchanged by construction: it is the same answer, from the same pass.

  Header-normalization frames fall from 4.1% to 1.5% of self time on a middleware-heavy route and from
  1.6% to 0.6% on a hookless one (V8 CPU profile, `GET /users/:id`). `@nifrajs/middleware`'s Node
  response twins set one header at a time through a helper that keeps the record in V8's fast property
  mode rather than re-homing it into a null-prototype object, which demoted every later lookup on the
  response path to dictionary mode.

- Updated dependencies [9a9346e]
  - @nifrajs/schema@2.12.0

## 2.11.0

### Patch Changes

- @nifrajs/schema@2.11.0

## 2.10.0

### Minor Changes

- 15bffdd: Add opt-in RFC 9457 Problem Details responses for Nifra framework errors while preserving the default error envelope.
- 15bffdd: Add standards-shaped range, conditional, content-negotiation, and multipart response helpers, plus public token-only data contracts and typed in-memory channel seams.

### Patch Changes

- @nifrajs/schema@2.10.0

## 2.9.1

### Patch Changes

- @nifrajs/schema@2.9.1

## 2.9.0

### Minor Changes

- b006d07: Faster typed client, validation, and Node serving:

  - `@nifrajs/client`: in-process clients (`inProcessClient`/`testClient`) read same-process response
    bodies through the native path while still enforcing the same byte cap (identical error), reuse
    shared codec registries and retry/signal defaults instead of rebuilding them per call, and memoize
    static route-proxy segments - a typed in-process call is measured ~7x faster end to end.
  - `@nifrajs/schema`: `coerce` validation replays a per-schema conversion plan for flat scalar
    objects (the shape of real query schemas) instead of an interpretive schema walk per request,
    with property-test-pinned parity. Also fixes a correctness bug: a schema carrying a backslash in
    a property key or string literal now validates correctly (such schemas take the eval-free
    checker, where previously the compiled checker could silently reject valid input).
  - `@nifrajs/middleware`: header-only response middleware (`cors`, `securityHeaders`, `poweredBy`,
    static `cacheControl`, `language`) is rebuilt on the new portable `onResponseHeaders` hook - one
    implementation per middleware, applied on Node's direct writer and mutated in place on the Web
    paths (the previous clone-per-response is gone there too). `rateLimit` (with the built-in key
    derivation) and `logger` ship full native twins instead, carrying per-request state on the native
    context's stable identity; the cookie parser is shared with core. `language` now derives its
    match from the request header on every path, so its `Content-Language` also covers unrouted
    responses. `etag`, `prettyJson`, and `compression` move to the portable `onResponseBody` payload
    tier: they receive the final framework-serialized bytes on every runtime (nothing drained, the
    Node direct writer stays engaged, and compressed responses now carry a known `Content-Length`).
    All three now ALSO handle raw responses through the new raw tier: `compression` gzips streamed
    and proxied responses (buffering up to its threshold peek, honoring `Accept-Encoding` q-values so
    `gzip;q=0` is respected), `etag` hashes and can `304` raw buffered bodies up to a size cap, and
    `prettyJson` re-indents raw JSON bodies - while framework-serialized payloads stay on the payload
    tier and Node's direct writer. `prettyJson`'s `enabled` predicate receives the portable request
    view (`{ method, url, header(name) }`) instead of a `Request`.
  - `@nifrajs/node`: response headers are written with a single native `setHeaders` call (repeated
    `Set-Cookie` values stay un-joined), a hook-supplied `Content-Type` is preserved on buffered JSON
    writes, `Content-Length` is always declared for buffered bodies so responses never fall back to
    chunked framing, and the per-response header normalization copy is skipped when every name is
    already lowercase (the common case - wire output is unchanged). `serve()` also activates Node's
    async-context tracking before listening: activation is otherwise triggered lazily by the first
    connection teardown, after V8 has optimized the event-loop tick path against the inactive
    bookkeeping, and that mid-traffic switch costs about 11% of per-request CPU for the life of the
    process on Node 24+. When a full `onResponse` hook
    forces the Web path, the buffered outcome is now bridged through a lazy spec-shaped Response
    (srvx's `FastResponse`, a real `instanceof Response` via prototype chaining) that materializes
    headers and body machinery only when a hook touches them - measured ~20% more throughput on that
    path. Building a Web `Request` also fills its header list once from a plain record instead of
    copying a prebuilt `Headers` twice.

### Patch Changes

- Updated dependencies [b006d07]
  - @nifrajs/schema@2.9.0

## 2.8.2

### Patch Changes

- f7d68e8: Numeric limit options (body/payload byte caps, TTLs, cache sizes, concurrency, ISR revalidate windows) are now validated at construction and throw a `RangeError` on non-finite or out-of-range values instead of silently disabling the bound - a `NaN` cap previously made `size > max` comparisons fail open. JWT `requiredClaims` now checks own properties only, so inherited names like `toString` no longer satisfy a required claim. `@nifrajs/mcp-db` gates multi-statement input with a real tokenizer, bounds `run_query` materialization to `maxRows + 1` via a wrapping subquery, and skips SQLite planner pseudo-nodes when verifying the table allowlist. `nifra scaffold` refuses to write through symlinked route directories.
  - @nifrajs/schema@2.8.2

## 2.8.1

### Patch Changes

- @nifrajs/schema@2.8.1

## 2.8.0

### Patch Changes

- @nifrajs/schema@2.8.0

## 2.7.1

### Patch Changes

- @nifrajs/schema@2.7.1

## 2.7.0

### Patch Changes

- @nifrajs/schema@2.7.0

## 2.6.1

### Patch Changes

- @nifrajs/schema@2.6.1

## 2.6.0

### Patch Changes

- @nifrajs/schema@2.6.0

## 2.5.0

### Patch Changes

- @nifrajs/schema@2.5.0

## 2.4.0

### Patch Changes

- @nifrajs/schema@2.4.0

## 2.3.0

### Minor Changes

- 8514caa: A capability requiring durable idempotency has an adapter that satisfies it.

  ```ts
  import { createDurableEffectJournal } from "@nifrajs/core/durable-execution";
  import { durableCommand } from "@nifrajs/middleware";

  const app = server()
    .use(durableCommand({ journal: createDurableEffectJournal({ store }) }))
    .post("/charge", { capabilities: ["billing.charge"] }, (c) =>
      executeCapability(c, "billing.charge", {}, () => gateway.charge(order))
    );
  ```

  A capability defined `idempotency: "durable"` requires `nifra.durable-command` evidence, and nothing
  shipped produced it. The tier was reachable, but only by writing `assurance: ["nifra.durable-command"]`
  on the route - an assertion with nothing behind it, and wrong in both directions: a route that
  genuinely journals its effects but omits the string fails `nifra check`, and a route that journals
  nothing but includes it passes. Every other assurance id has a shipped emitter; this one now does too.

  The evidence is a by-product rather than a claim. Installing the adapter puts the journal on the
  request, so `executeCapability` records intent before an effect runs and exactly one terminal outcome
  after - which is what the tier is asking about. `executeCapability` resolves an explicitly passed
  `journal` first, so existing call sites are untouched, and a journal missing a transition is refused at
  wiring time rather than surfacing as a TypeError partway through a production effect.

  `attachCapabilityJournal` and `capabilityJournalOf` are exported from `@nifrajs/core/capabilities` as
  the seam the adapter uses.

  Response replay is still not durable-command evidence, and that is deliberate: if the process dies
  between the effect and storing its response there is nothing to replay, so replay cannot be what makes
  an effect exactly-once. The journal survives that; only the journal clears the tier.

### Patch Changes

- @nifrajs/schema@2.3.0

## 2.2.0

### Patch Changes

- b5f89f8: `prettyJson` no longer hangs a client on an oversized streamed JSON response.

  The middleware peeked at the body through `Response.clone()` and cancelled the clone's reader once the
  byte cap was exceeded. In Bun that cancel also stalls the original body, so a JSON response with no
  `content-length` and more than `maxBytes` of payload was passed through as a body that never completes.
  A response that should simply have skipped pretty-printing instead never finished.

  Only the cancel does this - a clone read to completion is fine - which is why every buffered response
  worked and only a streamed one failed.

  The body is now read directly and, when it proves too large, replayed: the bytes already pulled are
  re-emitted ahead of the rest of the same reader, and cancelling that stream cancels upstream. Nothing is
  buffered past the cap, and the client receives byte-for-byte what the handler produced.

  - @nifrajs/schema@2.2.0

## 2.1.0

### Patch Changes

- @nifrajs/schema@2.1.0

## 2.0.0

### Major Changes

- d91a45b: Remove Nifra's remaining deprecated and compatibility-only public surfaces for the 2.0 cutover.

  - `@nifrajs/core` and `nifra` now expose only the lean HTTP server API at their package roots. Import
    optional systems from their documented subpaths. The deprecated invariant runner and the
    `@nifrajs/budget` compatibility package are removed; use `@nifrajs/testing` and
    `@nifrajs/core/budget` respectively.
  - Web redirects accept only an options object as their second argument, the prerender enumeration
    wrapper is removed in favor of `enumerateStaticRoutes()`, and fragment navigation resolves IDs only.
  - MCP Apps metadata uses only `_meta.ui.resourceUri`; the deprecated flat `ui/resourceUri` key is gone.
  - Telemetry uses `ObservationAdapter` directly; the `AgentSpan`, `AgentSpanExporter`, and `SpanExporter`
    aliases are removed.
  - Invalid HTTP method overrides always fail closed with 400; the legacy ignore mode is removed.
  - `nifra build` always emits a complete target deploy directory and defaults to Bun. The old
    client-only build branch is removed; `nifra start` runs the generated Bun `server.js`.

### Patch Changes

- ade0c7a: Add a curated `@nifrajs/core/server` entry for the common HTTP runtime and dedicated subpaths for
  contracts, classification, cookies, logging, routing, Standard Schema, SEO, SSE, and webhooks. The
  package root remains backwards compatible, while new scaffolds and first-party runtime packages avoid
  eagerly parsing opt-in causality, invariant, manifest, reflection, capability, and assurance tooling.
- Updated dependencies [a7b1d60]
- Updated dependencies [eaac3d7]
- Updated dependencies [ade0c7a]
- Updated dependencies [82676e0]
- Updated dependencies [1522d06]
- Updated dependencies [a7b1d60]
- Updated dependencies [a7b1d60]
  - @nifrajs/core@2.0.0
  - @nifrajs/schema@2.0.0

## 1.13.0

### Patch Changes

- @nifrajs/schema@1.13.0

## 1.12.0

### Patch Changes

- @nifrajs/schema@1.12.0

## 1.11.0

### Patch Changes

- 2dde7e5: Documentation polish for the adaptive-admission module.
  - @nifrajs/schema@1.11.0

## 1.10.0

### Patch Changes

- 92181be: Move request-deadline mechanics to the dependency-free `@nifrajs/core/budget` subpath while keeping
  `@nifrajs/budget` as a compatible re-export. Harden adaptive admission across ESM runtimes, reserved
  capacity, disconnected queued requests, and invalid capacity evidence.
  - @nifrajs/schema@1.10.0

## 1.9.1

### Patch Changes

- @nifrajs/schema@1.9.1

## 1.9.0

### Patch Changes

- @nifrajs/schema@1.9.0

## 1.8.0

### Minor Changes

- e47c4c5: Add reflection-time route assurance: middleware and plugins can publish lifecycle-accurate enforcement
  evidence, ordered policies fail closed on unclassified/missing/forbidden evidence, official hardening
  middleware emits canonical evidence, and `nifra assure` exposes a human/JSON CI gate.

### Patch Changes

- @nifrajs/schema@1.8.0

## 1.7.0

### Patch Changes

- @nifrajs/schema@1.7.0

## 1.6.0

### Patch Changes

- @nifrajs/schema@1.6.0

## 1.5.0

### Patch Changes

- Updated dependencies [bd3433f]
  - @nifrajs/schema@1.5.0

## 1.4.0

### Patch Changes

- Updated dependencies [4d25970]
  - @nifrajs/schema@1.4.0

## 1.3.1

### Patch Changes

- @nifrajs/schema@1.3.1

## 1.3.0

### Patch Changes

- Updated dependencies [4a4b1c4]
  - @nifrajs/schema@1.3.0

## 1.2.2

### Patch Changes

- @nifrajs/schema@1.2.2

## 1.2.1

### Patch Changes

- @nifrajs/schema@1.2.1

## 1.2.0

### Patch Changes

- @nifrajs/schema@1.2.0

## 1.1.0

### Patch Changes

- Updated dependencies [17e57c4]
  - @nifrajs/schema@1.1.0

## 1.0.0

### Minor Changes

- de9675b: Pre-1.0 security hardening pass. A framework-wide audit found no critical/high issues; these close the medium/low items it surfaced.

  - **`cache()` - no cross-user leak by default.** A `200` to a request bearing `Authorization`/`Cookie` is no longer stored (and replayed to other users) unless the response is explicitly `Cache-Control: public`/`s-maxage` (RFC 9111 §3.5). Opt back in per cache with `cacheAuthenticated: true` for a route that's identical for every caller.
  - **`idempotency()` - route-scoped keys + a `key` hook.** The default store key is now scoped by method+path, so the same `Idempotency-Key` on a different endpoint can't collide and replay another resource's response. Added a `key(req, header)` option to scope by principal (e.g. user id). Method matching normalized to upper-case.
  - **`etag()` - a `304` no longer carries the `200`'s `Content-Length`/`Content-Type`.**
  - **`@nifrajs/core` - inbound WebSocket frames are capped** when serving on Bun (`listen()`): frames over `wsMaxPayloadBytes` (default `maxBodyBytes`, 1 MB) are rejected by the runtime before reaching a handler, so a huge frame can't be buffered/parsed into memory. New `ServerOptions.wsMaxPayloadBytes`.
  - **`@nifrajs/core` - WebSocket routes are same-origin by default (CSWSH).** A `ws()` route with no `allowedOrigins` now rejects a **cross-origin browser** handshake (an `Origin` whose host differs from the request's) with `403` - closing cross-site WebSocket hijacking, since browsers send cookies on WS handshakes and don't apply CORS. Non-browser clients (no `Origin`) and same-origin browsers are unaffected. **Breaking** for a route that served a cross-origin browser without declaring `allowedOrigins`: set `allowedOrigins` to the permitted origins (or `() => true` for a genuinely public socket).
  - **`@nifrajs/node` - static file handler** now adds `X-Content-Type-Options: nosniff` and re-checks the real path (symlink containment) before streaming, matching the image server.
  - **`@nifrajs/mcp` - widget bridge** now rejects `postMessage` events whose source isn't the parent window (including null-source synthetic events), closing a spoofing gap the previous guard left open.
  - **`@nifrajs/cli` - the MCP `nifra_run`/`nifra_ws` `entry` arg** is kept inside the project root, so a crafted `entry` can't import/execute a module outside the project.

### Patch Changes

- Updated dependencies [f1f0e18]
- Updated dependencies [3efb7cd]
- Updated dependencies [de9675b]
  - @nifrajs/core@1.0.0
  - @nifrajs/schema@1.0.0

## 1.0.0-beta.4

### Patch Changes

- @nifrajs/core@1.0.0-beta.4
- @nifrajs/schema@1.0.0-beta.4

## 1.0.0-beta.3

### Patch Changes

- @nifrajs/core@1.0.0-beta.3
- @nifrajs/schema@1.0.0-beta.3

## 0.1.0-beta.2

### Patch Changes

- @nifrajs/core@0.1.0-beta.2
- @nifrajs/schema@0.1.0-beta.2
