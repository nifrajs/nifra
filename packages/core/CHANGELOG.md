# @nifrajs/core

## 5.22.0

### Minor Changes

- a5e4d38: Method-override headers (`x-http-method-override`, `x-method-override`, `x-http-method`) on any
  method but `GET` and `HEAD`, when they carry a value, are now refused with `400 method_override_not_allowed`. Installing
  `methodOverride()` on the serving app, or on a route-less server it `merge()`s, turns the check off,
  as does `rejectMethodOverride: false`.
  A `staticResponse()` route that no hook or mount can touch is not checked, and stays native.

### Patch Changes

- 036ec64: On Bun, merging what `derive` returns into the context costs less per request. Behaviour is unchanged.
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
- 4b12731: `parseByteRange`, the logger (`jsonLogger`, `redactLogFields`), `attachCapabilityJournal`,
  `routeTemplateOf` and the admission types now live in `@nifrajs/kit`; `@nifrajs/core` re-exports them
  from the same paths. `@nifrajs/middleware` imports them from kit.
- cdeea12: The router matches through a compressed prefix tree and writes params while matching, so a path it has not seen costs less, and its match cache stands aside while paths rarely repeat. What matches, and what `find` returns, is unchanged.
  
  `@nifrajs/kit/router` no longer exports `matchNode`, and `RouteNode` has a new shape.
- Updated dependencies [995d939]
- Updated dependencies [4aa33a7]
- Updated dependencies [193bf37]
- Updated dependencies [4b12731]
- Updated dependencies [6efc547]
- Updated dependencies [cdeea12]
  - @nifrajs/kit@5.22.0

## 5.21.0

### Minor Changes

- f3069ac: Add L5 formal verification on `@nifrajs/verify-core`: `@nifrajs/verify`, `nifra verify`, route
  binding, proof certificates for a project and zero-code auto-extraction.
  
  What a proof claims is narrower than "the code is correct":
  
  - Integer domains are JavaScript's safe range, and arithmetic that can leave it is not proved.
    Arithmetic on reals is not modelled. A TypeScript `number` in an extracted proof is a real.
  - A route is proved through a helper only when its handler answers with that helper.
  - `defineAgentCapability` predictors get no extracted convergence proof: declare
    `definePredictiveProof` with a server model.
  - A state-machine liveness rule shows that a target state stays reachable, not that every run gets there.
  
  `nifra verify` and the `nifra_verify` MCP tool now run formal verification. The package-script
  feedback plan they ran by default is gone; `--release` still runs the release plan.
  
  A route is proved through a helper only when the registration the running app reports uses a handler
  that does nothing but pass validated request values to it and return the result. Arithmetic has to be
  exact only on the paths that run it.
  
  `defineAssuranceConfig` accepts a `verification` block, typed as `FormalVerificationConfig` in
  `@nifrajs/core/assurance`, that configures what `nifra verify` proves and how its certificate is signed.
- 7cc6ec3: End-to-end types for replies built with `c.json` and `c.text`, and for declared error bodies.
  
  - `c.json(body, status)` carries its status and body to the client, as `status()` does. A route that
    answers only with `c.json` types `data` as that body; it was `never`, which accepted any use.
  - A body returned at a status that `response`, `errors` or a contract's `responses` declares must
    match that schema, or the handler does not compile.
  - A contract's `responses` schemas for non-2xx statuses now reach the client's types.
  
  These can surface compile errors in code that was already wrong at runtime, or that relied on `data`
  being `never`. A test that sends a deliberately wrong body needs a cast on that value.

### Patch Changes

- e422a47: `c.boundedBody()` on `@nifrajs/node-engine` returns the bytes the server holds instead of a copy. Do not write to or transfer them if anything reads the same body again.
- bc1f9fd: Lower server CPU per JSON `POST` on Deno: a body that has fully arrived is read in one step through
  Deno's buffered reader. A body still arriving is read with `text()` as before, and a leading byte
  order mark is accepted either way.
- 98526da: Faster output contracts in `bun compile` executables: the projector that strips undeclared fields now
  uses closures there instead of generated code, which such an executable only interprets. Under a JIT
  nothing changes. The detection both this and `t` validation use lives in `@nifrajs/core`.
- eeb9e00: Read a runtime-framed JSON body directly on the fused POST lane, which lowers server CPU per request.
- 11c0754: On Bun 1.5, the single-copy preload now lets tools check another project's installed packages without substituting the current workspace's copy.
- 532f1e1: Single-copy resolution reaches dependencies hoisted to a linked workspace's root when there is no
  `.git` directory, as in a container image. The nearest ancestor declaring `workspaces` bounds the
  lookup.
- 889b840: On Bun, a route that sets its own header while the app also declares `responseHeaders()` now renders
  JSON the same way as one that only sets headers per request. Responses are unchanged.
- Updated dependencies [e422a47]
- Updated dependencies [bc1f9fd]
- Updated dependencies [eeb9e00]
- Updated dependencies [889b840]
- Updated dependencies [7cc6ec3]
  - @nifrajs/kit@5.21.0

## 5.20.0

### Minor Changes

- c4eab72: Build the server on `@nifrajs/kit`, the request boundary it shares with `@nifrajs/edge`. The public API and subpath exports are unchanged.
- 725b079: Add `signCookie(name, value, secret)` and `unsignCookie(name, signed, secret)`. The signature covers the cookie name, so a value signed for one cookie does not verify as another that shares the secret. `signValue` and `unsignValue` are unchanged.

### Patch Changes

- 4a149f1: Shut down the coding-agent CLI and release its signal handlers when a command fails. Apply the configured prototype-key policy to properties on arrays returned by custom body decoders.
- Updated dependencies [75a4787]
- Updated dependencies [c4eab72]
  - @nifrajs/kit@5.20.0

## 5.19.0

### Minor Changes

- 14f6b4a: Preload the initial route's eager JavaScript dependencies and share equivalent JSON refreshes. Prerendered routes can opt into `prerenderData = "reuse"` to build HTML and navigation JSON from one public loader result. Share concurrent cold prerendered file reads, batch ISR tag checks with `KVCacheStore`'s `bulkReads` option, and avoid extra async work on memory ISR hits, layout loads, and bounded in-process response bodies.

### Patch Changes

- 15e8c22: The check for request targets that need dot-segment or percent-encoding resolution gives the same answers in less time per request on Bun and Deno.
- 34342fd: Reduce dispatch overhead on fused Bun GET and HEAD routes with one path parameter. Skip the extra promise continuation on native routes when there are no response hooks to run.
- a6a912a: Speed up dynamic route lookup (`Router.matchNode` and direct cache state) and zero-parameter native GET/HEAD dispatch on Bun, extract `@nifrajs/web/internal/route-slot-host` so UI adapters do not pull `route-slot-runtime` into apps without `<RouteSlot>`, and remove duplicate `noHelperCopy` helpers.
  
  Query strings with `+` or percent escapes are decoded in place, and urlencoded form bodies use the same
  parser.

## 5.18.1

### Patch Changes

- 6566eb8: Keep ready API responses, cache hits, and page setup synchronous through more of their request paths. Reuse prepared layout and search metadata, skip API binding on pages without server work, skip unused handover serialization on non-hydrated pages, and let query navigations proceed while the prerender list loads.
  
  An in-process backend mount now returns a synchronous route's `Response` directly. Code that calls the mount itself should `await` the result rather than call `.then` on it. A `wrap` loader using the default in-memory store can now start before `wrap` returns.
  
  After an action, the page loader now receives the same `ctx.api` as the layout loaders, including a value the action assigned to it.

## 5.18.0

### Minor Changes

- b54a11d: Fix request AsyncLocalStorage isolation, preserve serve() ALS scope across handlers, support TRACE, c.trailers, 103 Early Hints, CONNECT tunnels, mTLS client certificates, node:http Express compatibility and diagnostics_channel instrumentation, publish @nifrajs/node-engine with platform prebuilt binary packages, and add StreamableStorageAdapter (head, getStream, putStream) to @nifrajs/storage.
- 233d58a: feat(node-engine): add Windows engine support, Linux io_uring transport, ws.cork, zstd compression, request trailers, sharedListener cluster handoff, and addon fallback matrix
- 0d6ac7f: A request source that already holds a framed JSON body can hand it to the router synchronously, so a POST on such an engine no longer pays a promise per request. `readBodyFramed` keeps its behavior and now wraps the same parser; the node-uws declarative route table is regenerated to match.

### Patch Changes

- f1e842e: Honor browser Fetch Metadata on origin-less form writes, block active content and network-path URL bindings in islands, and redact common secret formats in structured log values by default. Tighten Host and secret-comparison diagnostics, fix CLI help and JSON flags, and normalize trusted forwarded IPs. Node now rejects failed listener starts and shares the shutdown promise. The coding-agent host keeps unchanged extensions active across reloads and can retry failed module evaluation.
- 36e5760: `FileStorage.get` now buffers at most 16 MiB per object and 16 MiB per metadata file, and throws a `RangeError` above either limit. `put` is not limited, so to read larger entries pass `new FileStorage(root, { maxReadBytes, maxMetadataBytes })`. Check request authorization before replaying agent evidence. Support batched session-store reads. Reduce work in CLI startup, MCP worker reuse, proxy forwarding, logging, client header merges, and server queues. Reject malformed scaffold arguments before creating files and make CLI help easier to scan.
- 0bb38ba: Reject malformed origins when checking requests without a body schema. Share route-scanning logic for HTTP and WebSocket registrations, and derive common Vite server build options from the Bun build contract.
- 833fc80: Lighter request path for bodies and deadlines: the synchronous framed body reader takes its parameters positionally, a route under `requestTimeoutMs` waits on its work with one promise, and `serve()` settles an async request on the reaction that writes it.
- 24fef16: Expose optional WebSocket `drain`, `deflate`, and `getBufferedAmount` hooks plus the internal native pub/sub and static/fastResponse transport kit seams used by `@nifrajs/node-engine`.
- c87a1db: Internal cleanup with no behavior change to routes: split the largest CLI modules, build project evidence without temporary spread objects, share the in-memory evidence store with the file store (a `FileEvidenceStore` is now also an `instanceof MemoryEvidenceStore`), and compare duplicate cookie names without slicing each one.
- b7c4eca: Count request hooks against the local timeout and abort Web hooks' request signals on expiry. Preserve streaming through response-cache misses, storing a delayed body once it has been read to its end, keep signed download targets same-origin, and match service-worker requests against the exact precache URLs.
- 800b3f7: Start eligible route data requests alongside module loading, reuse eligible in-flight prefetches, and serve negotiated precompressed assets from self-hosted builds. Stream cold ISR responses while collecting a bounded cache entry. Use memoizeSearchSchema for deterministic search validation shared within an SSR request. Import memoizeSearchSchema from `@nifrajs/web/client` in route modules. ISR drops a stale page when its regeneration answers with an encoded body. The native engine answers 406 when a request refuses every response coding the server offers, including identity. Move buffered dynamic HTTP compression to Node's worker pool and reduce native request header reads, HTTP/2 output queue work, and repeated WebSocket compression.
- 1d693f4: Reduce request and rendering overhead across runtimes. Let the built-in rate limiter charge its in-memory store synchronously while retaining the public store's Promise interface. Reuse the loaded React server renderer for synchronous rendering of warm pages. Reduce response-framing allocations and connection-wide scans in the experimental Node engine.

## 5.17.0

### Patch Changes

- a6d0e89: Check response cache entries against the final response before storing them. Custom stores must preserve the new `finalized` flag, and entries written before that check was added miss on upgrade. Server component owner routes bypass the generic shared cache.
  
  Bound WebSocket receive queues and ISR document capture and retention. Release SSE producers when their stream ends, and evict idle channel histories as subscribers disconnect.

## 5.16.0

### Patch Changes

- 50718d5: `memoryChannelHub` takes `maxChannels` (default 4096) and forgets idle channels beyond it. A channel that comes back numbers its events above everything it sent before, so a resume token from before the eviction is refused.
- 50718d5: The router admits a dynamic path to its match cache after it is seen twice within a bounded window, so hot paths that arrive interleaved are cached too.
- 0d6faf6: Log request metadata by default in production. Set `errorLogDetail` explicitly to include error text or stacks.
  
  Rotate store-backed session IDs when a configured `identity` field changes.
  
  Cap buffered R2 reads at 16 MiB by default. Use `maxReadBytes` to set the limit for your bucket.
- 2096f4c: `nifra check` reports `NF-C061` (info) for an SSE stream that sends no ping inside Bun's 10-second idle timeout, in a project served by `listen()` or `Bun.serve()`. A Bun listener closes a connection that moves no bytes for `idleTimeoutSec`, so a quiet `sse()` stream is cut, and a test through `app.fetch` never shows it. The rule stays quiet when the project uses `withIdleTimeout` or sets `idleTimeoutSec`. The `keepAlive` doc now says it has no default and names the Bun cut, and the streaming examples ping every 5 seconds instead of 15.

## 5.15.1

No changes in this release.

## 5.15.0

### Minor Changes

- 5dfb947: A response-observer bundle can now offer `renderBody`, a synchronous fast path for its `onResponseBody` hook. When a handler returns a value, the framework runs it on the serialized JSON before any `Response` exists and builds one `Response` from the result, where the body tier built the rendered response and then a replacement for it. It applies only while the hook is the first response hook of the app (or of its group, under the group's prefix), and not on a reply carrying `c.set` headers or cookies, on an app with static response headers, or on an app with the idempotency plugin, whose stored reply must stay the identity one; those keep the body hook. The body hook is not run again over a response it rendered with new bytes, so it must be idempotent on its own output wherever else it sees one. `compression()` uses it: a returned value that gzips inline is answered as one `Response`. `c.json()` keeps its own reply, as a handler can read it back.
- 1d956e6: `staticResponse()` GET routes are answered by uWS itself, without a call into JavaScript, and fixed POST routes without building a request (a POST carrying an `Origin` header still goes through the cross-site form check), whenever nothing in the app can observe the request (no request or response hook, deadline, capacity gate, Host policy, schema, auth or other route-level stage). New `echoParam(path)` answers a GET route with its final path parameter as text, exactly as sent (percent-escapes kept), so node-uws can answer that route natively too when no other route can overlap it. Serving an app now seals it, as `listen()` does, so a hook or route added afterwards throws `SERVER_SEALED` instead of being skipped on those paths.

### Patch Changes

- d3d7b35: Fall back to the normal body hook if render-time response construction fails. Preserve bodyless statuses when replaying cached responses. Apply the query cache cap to imperative writes and hydration. Require patched Undici peer versions. Honor promoted diagnostic errors in the CLI verdict and clear evicted query handles when the visitor changes.
- e24956f: On Bun and Deno, `c.json()` keeps the JSON text it wrote when the app has a response body hook, as `c.text()` already does. A body hook such as `compression()` now receives that string instead of reading the reply back as a stream, so a gzipped `c.json()` reply goes out with a `Content-Length` rather than chunked. In Docker on four pinned CPUs a gzipped 8 KB `c.json()` route served about 9% more requests on Bun. An app with no body hook builds its `c.json()` reply as before.

## 5.14.0

### Patch Changes

- b87c76c: On Deno with `normalizeTarget`, an app reached through `mount()` or `mountFetch()` routes a TRACE or TRACK request on the target its parent resolved. Before, it was handed the request with its dot segments as sent, so `TRACE /x/../pages/form` matched the mounted app's routes raw and got a 404, or a catch-all route's 405, where every other runtime answers the page's 405 with its `Allow`.
- ae57f24: Chained type assertions in the source are replaced by single assertions or typed declarations. The edits are type-only, so behavior does not change.

## 5.13.0

### Minor Changes

- 591f74e: Server, worker, scheduler, subscription, and socket handles stop when their scope ends. Hold a Bun `listen()` handle, a Node or Deno `serve()` handle, or a jobs worker with `await using`; hold a cron scheduler, a client subscription, or a client WebSocket with `using`.
- 9c8a464: The origins a `cors()` list or predicate and a `csrf({ origins })` list name are now trusted for form posts, so a frontend those already allow no longer needs a second copy in `formOrigins`. `cors()` with `"*"`, the default, adds none, and the server's own `formOrigins` list is kept.
  
  A route without a body schema now also refuses an unsafe request that has no content type, which `fetch` with `no-cors` sends, when its `Origin` names a site that neither `formOrigins`, `cors()` nor `csrf({ origins })` trusts. A request that carries a script-set `Authorization` header passes, since a browser preflights it; `Basic`, `Digest`, `Negotiate` and `NTLM` do not count, because a browser re-sends those from its auth cache with no preflight. An app that handles CORS outside nifra, such as a reverse proxy adding the headers, and takes bodyless cross-origin `POST`, `PUT`, `PATCH` or `DELETE` calls from a frontend without `Authorization` needs that frontend's origin in `formOrigins`.
  
  Audit the origins you give `cors()` and `csrf({ origins })`: a named origin may now also post a form to this server's routes, whatever methods or credentials that CORS policy allows. The trust covers the server that installs the middleware; a parent that merges or groups it keeps its own `formOrigins`, and a web page action still checks the backend's `allowedOrigins`.

### Patch Changes

- b427443: `@nifrajs/edge` now refuses a cross-site HTML form post to a `POST`, `PUT`, `PATCH` or `DELETE` route that has no body schema, with `403 forbidden_origin` before the handler runs, as it already did for a body-schema route and as `@nifrajs/core`'s `server()` does. `formOrigins` admits the same origins. `@nifrajs/core/edge-kit` exports `crossSiteFormRefused` for it.
- 3b39e39: Refuse a cross-site HTML form post to an unsafe route that has no `schema.body`. The `403 forbidden_origin` check that body-schema routes already apply now runs ahead of every lane for a `POST`, `PUT`, `PATCH` or `DELETE` route without a body schema too, including Bun's native route table; `formOrigins` admits the same origins as before.
  
  `nifra mcp` no longer adopts a workspace member that a `workspaces` pattern reaches through `..`, an absolute path, or a symlink out of the workspace root.
- 16023e9: Bound standalone idempotency response serialization and replay to 1 MB by default. Explicit `maxBytes` and route-level `maxResponseBytes` settings still control the limit.
  
  Keep in-process client response decoding under the same byte cap as network responses, including framework-resident bodies.
- d75437b: Harden native query URL parsing and remote image body handling, and reduce repeated query-cache hashing, invalidation, and eviction work.

## 5.12.1

### Patch Changes

- eae0213: Use Bun's native response table for eligible bodyless POST routes, return untouched body-bearing `Response` values directly from fused routes when safe, and reduce work on dynamic text responses.

## 5.12.0

### Minor Changes

- 91cc290: Export the shared default request-body cap from core's edge kit and use it in both servers.
- 28bdd6c: Add `staticResponse()` for fixed bodyless GET/HEAD routes. Eligible Bun listeners serve a prebuilt response directly from Bun's route table.
- 878bb89: A capability id joins lowercase segments with `.`, `-` or `_`, so the capability `defineTool` derives, `tool.execute.<name>`, is valid for a snake_case tool name such as `archive_notes`, and a grant of it runs the tool. Before, that derived id failed the capability grammar, and the tool was denied unless it named its own `capability`. The grammar is the same wherever a capability id is read: route and socket `capabilities`, execution-policy ceilings, the effect ledger, assurance policies and manifests. A tool name with an empty segment (`a__b`, a trailing `-`) derives no valid id, and `defineTool` refuses it unless `capability` is passed, rather than returning a tool no grant can run.
- c4bd5b2: Allow server apps to provide a WebSocket `TopicAdapter`, and extend the schema coercion fast path to scalar arrays and primitive literal unions.

### Patch Changes

- d274304: Route ordinary combinations of validated HTTP inputs and lifecycle hooks through the shared compiled fast path.

## 5.11.0

### Minor Changes

- d76f9d7: The three auth packages' guards deny a missing session through one owner: `@nifrajs/core/guard-deny` now holds `UnauthenticatedResponse`, the default `401` it builds (`unauthenticatedResult`), and the fail-loud check `assertUnauthenticated`, which refuses a denial that both redirects and answers, and a status outside 400-599. A new argument carries the package name, so every error keeps its prefix (`[nifra/auth]`, `[nifra/authjs]`, `[nifra/better-auth]`). Each package re-exports `UnauthenticatedResponse` and keeps its own guard options and its redirect rejection; no behavior and no message changed. The new subpath imports only the status lane, so it costs nothing beyond the grammar itself.

### Patch Changes

- 9a0f0a0: `withIdleTimeout(c, seconds, work)` accepts the context of any route, including one that declares a `body`, `query` or `headers` schema.
- abf5a0b: Resolve the single-copy declaration from the app root when Bun runs a filtered workspace script.

## 5.10.0

### Minor Changes

- a6af4c9: A path segment has one spelling in every place a framework writes one. `@nifrajs/core/pattern` exports `encodePathSegment(value)`, `decodePathSegment(raw)`, `browserPathSegment(value)` and `fillRoutePath(pattern, params)`. `encodePathSegment` leaves `A-Za-z0-9 - . _ ~ ! $ & ' ( ) * + , : = @` as written and percent-encodes everything else in upper-case hex, so `;`, `[`, `]` and `|` are escaped (a proxy that reads `;` as a path parameter cannot change the path). A value no segment can carry (`.`, `..`, a lone surrogate) throws `RangeError`. `fillRoutePath` reports a value the router would read back as different params, such as `name` = `a.b` in `:name.:ext`, as invalid.
  
  `getStaticPaths` output, the prerender report and written files, `enumerateStaticRoutes`, the typed client's path params and the contract fuzzer's request paths all use it. A `getStaticPaths` entry that leaves out a param or holds one no path can carry is skipped, and the prerender report names the param. Files in `public/` are served under the spelling a page links and the one a browser sends for the same name.
- 1faf86c: `href({ to, params, search, hash })` builds an in-app URL from a route pattern and returns an `Href`; `rawHref(path)` returns one for a same-origin path built elsewhere (a CMS link, `/llms.txt`). `to` is a key of the generated `RouteTable`, so a misspelt route, a missing, misspelt or extra param, and a `search` that breaks the route's schema are compile errors. A route without a `searchSchema` takes any `search`. Each param is encoded as one path segment, so a value such as `a/b` or `//evil.com` cannot change where the URL goes; a param that is missing, empty, `.`, `..` or an unpaired surrogate throws a `TypeError` naming it and the pattern. `rawHref` throws a `TypeError` unless `isSameOriginPath` accepts the path. Both are exported by `@nifrajs/web` and by the `/router` entry of every adapter.
  
  `navigate` takes an `Href` or a history delta. A string, a template literal and the `{ to, search }` object form are compile errors, and a value forged past the types is still held to the same-origin check the browser navigate makes. `<Navigate to>` and the `useSearchParams` setter in `@nifrajs/web-react` pass their path through `rawHref`, so an off-origin `to` throws instead of doing nothing. `isSameOriginPath` is exported from `@nifrajs/core/pattern` as well as `@nifrajs/core/server`.
  
  Upgrade: `navigate("/users/7")` becomes `navigate(href({ to: "/users/:id", params: { id: "7" } }))`, `navigate({ to, search, replace: true })` becomes `navigate(href({ to, search }), { replace: true })`, and a path built elsewhere is `navigate(rawHref(path))`. `resolveNavigate`, `NavigateTargetInput` and `NavigateSearchOf` are removed from `@nifrajs/web`.

### Patch Changes

- 7e292dd: Reject adjacent mixed-route parameter values that the router would split differently, including percent-encoded values that would become malformed captures.
  
  Make internal-link diagnostics account for stripped backend mounts, ignore commented-out and script-string anchors in Vue/Svelte components, and honor template-comment suppressions. Detect navigation imports from browser-safe router and client subpaths when checking route-table coverage.

## 5.9.0

### Minor Changes

- be1c677: `withIdleTimeout(c, seconds, work)` from `@nifrajs/core/idle-timeout` sets the idle timeout of one request's connection on a Bun `listen()` server while `work` runs, then puts the `idleTimeoutSec` value back before the response is sent. `0` turns the timeout off. A slow handler no longer requires raising `idleTimeoutSec` for every connection, idle keep-alive ones included. When the request's deadline answers `503` first, the listener's value is back before that response too. Scopes nest, the longest applies, and `0` outlasts any number, so `app.around((c, next) => withIdleTimeout(c, 120, next))` covers a group of routes. `seconds` runs from 0 to 255, the longest Bun holds an idle connection; longer work takes `0`. It works on routes served from Bun's route table, from the portable dispatcher, from a mounted app, and from an app with WebSocket routes, and it times the request Bun received even when an `onRequest` hook rewrote it. Off `listen()` it runs `work` unchanged.
- f399e06: `listen()` takes `static`, a handler that sees every request before the app does, the ones Bun's route table serves included. It answers with a response, or hands the request to the app with `undefined`. A file it answers wins over any route at the same path, and no hook of the app runs for it.
  
  `nifra build --target bun` emits a server that runs on `app.listen()` and serves its client bundle and public files through `static`. The built server answers a failing request with the listener's plain 500, serves WebSocket routes, and supports `stop()` and `withIdleTimeout()`. Pages of an app without request hooks are served from Bun's route table.
  
  A `createWebApp` host policy refuses requests on every route of an app served by `app.listen()`, the routes Bun's route table holds included.
- 93e7078: `@nifrajs/core/canonical-json` exports `canonicalJson(value)`: JSON text with object keys sorted by UTF-16 code unit, no whitespace, and `undefined` members left out. A `JSON.rawJSON` value is written verbatim. A value JSON cannot carry throws a `TypeError` instead of being written as something else: a non-finite number, an `undefined` or missing array item, a `Date`, `Map`, typed array or class instance, a function, a symbol, a bigint.
  
  Route manifests and their signatures, project evidence, idempotency fingerprints, agent resume and registry digests, `canonicalJson` from `@nifrajs/coding-agent/orchestration`, agent-eval and certification digests, contract-lab and adversarial body comparisons, and server-component input keys all use this encoding. Their bytes for JSON data are unchanged, so stored manifests, signatures, fingerprints and digests still match. Where one of them used to write a non-JSON value lossily (a `Date` as `{}`, `NaN` as `null`, an `undefined` array item as an empty slot), it now throws. In contract-lab and adversarial runs, an expected body's `undefined` members are left out, so they match a response that omits those members.
- a3fb195: Make strict Host validation opt-in on Deno with `server({ validateHost: true })`. Deno builds `Request.url` from Host, so leave the option enabled when requests can carry an untrusted Host header.
- 7ba5c9b: `invariants.setup` in `nifra.assurance.ts` may return `witnesses` and `prepareRequest` beside `executor` and `teardown`, so a success witness can name what exists only once the throwaway target is up: a real slug, a row id, a signed-in session. Its witnesses are merged over the static `invariants.witnesses`, a `"METHOD /path"` in both taking the setup's, and validated the same way, so a malformed one fails with the same `route assurance:` error. Its `prepareRequest` replaces the static one. `setup` now runs once per L4 run before the run generates its first case, still never on import, and `teardown` still runs after a failure, a malformed setup result included. `nifra levels` lists the witnesses that came from setup under L4, and the `nifra_levels` result carries them as `setupWitnesses`. `applyInvariantSetup` from `@nifrajs/core/assurance` merges and validates a setup result for a harness that runs L4 itself.
- 6ba9740: `requestLocal<T>()` from `@nifrajs/core/server` is a per-request slot with `get`, `set`, `has` and `delete` whose value follows the request through the copies nifra makes of it: a `mount()` that strips its prefix, a mount's WebSocket pass reused for HTTP, a request target nifra resolves, the transport-codec and idempotency lanes, `methodOverride()`, a rewriting `trimTrailingSlash()` or `appendTrailingSlash()`, a live load, and the owner page's re-render after a progressive action. Every copy shares one scope: a value set before a mount is read in the child, and one the child sets is read through the parent's request. `carryRequestLocals(from, to)` joins a request a wrapper or an `onRequest` hook rebuilt to the same scope; a copy made without it starts empty. Values are held weakly and never cross requests. Make slots at startup: copies are linked only once a first slot exists, so a request copied before then starts empty.
- c4ed3e9: `serveStatic(mounts)` serves files on disk with one set of options on every runtime: from `@nifrajs/core/serve-static` for Bun's `app.listen({ static })`, and from `@nifrajs/node` and `@nifrajs/deno` for their `serve({ static })`. Each reads files with its runtime's own file API, and a mount answers a request the same way on all three.
  
  ```ts
  import { ONE_DAY, serveStatic } from "@nifrajs/core/serve-static"
  
  app.listen(3000, {
    static: serveStatic([
      { dir: new URL("./dist/assets/", import.meta.url), hashedFiles: build.assets, cacheControl: ONE_DAY },
      { dir: new URL("./public/", import.meta.url), prefix: "/", immutable: false, cacheControl: ONE_DAY, fallthrough: true },
    ]),
  })
  ```
  
  A mount takes `dir`, `prefix` (default `/assets`), `immutable`, `hashedFiles`, `cacheControl`, `files`, `allow`, `headers`, `dotfiles` and `fallthrough`. `hashedFiles` takes paths, an array of RegExps or a `(pathname) => boolean` predicate, matched on the encoded URL path, so files a pre-build step content-hashed, such as the fonts `loadGoogleFont` writes into `public/fonts/`, are cached immutably without being in the build manifest. A global or sticky pattern is used without that flag; a predicate runs as written. A path under a mount's prefix that it cannot serve answers `404` (`400` malformed, `403` traversing) unless the mount sets `fallthrough: true`, which hands it to the next mount and then the app. A request no mount takes returns `undefined` synchronously.
  
  `@nifrajs/web`'s `servePublicDir`, `ServePublicDirOptions`, `PublicDirCache` and `HashedFiles` are removed. `servePublicDir({ dir })` answers as `serveStatic({ dir, prefix: "/", fallthrough: true, hashedFiles: (path) => path.startsWith("/assets/"), cacheControl: ONE_DAY })` does, and `nifra upgrade 5.9.0` makes that edit. `nifra dev` serves `public/` with it, and the servers `nifra build` emits for bun, node and deno pass their runtime's `serveStatic` the same mounts.
- 5bc60b7: `@nifrajs/core` exports `varyOn(value, names)` from its root and `/server`: the `Vary` value that names each of `names` once, matched without regard to case, with `Vary: *` returned unchanged. The i18n `localeDetector()` and the middleware `language()` plugin set their `Vary` with it.
  
  `@nifrajs/agent` exports `parseAgentResume(raw)`, which reads a turn's `resume` (`{ continuation, approval? }`) from an untrusted value and returns `undefined` for anything else. The agent mount, A2A and AG-UI transports all parse a resume with it, so a continuation is accepted on the same terms whichever protocol carries it.
  
  `etag()` and `prettyJson()` release the upstream body's reader lock once a replayed body ends, fails, or is cancelled, as `cache()` already did.
- 3299474: Make request-target normalization opt-in on Deno and Node with `server({ normalizeTarget: true })` and `serve(app, { normalizeTarget: true })`. Off, both runtimes route the target as sent, as most frameworks do; on, dot segments, backslashes and the characters a URL parser percent-encodes are resolved before routing so every runtime routes the same path. Enable it when path guards, or a proxy that normalizes paths, sit in front of or inside the app. Bun already delivers parsed targets and is unchanged. On Node, a request handed over as a Web `Request` (a `static` callback, a WebSocket upgrade) is parsed by the platform and resolved either way.

### Patch Changes

- 8cdb138: Serve a GET or HEAD route from Bun's native table without the per-request method check that only applies a body cap to other methods. Body caps are unchanged.
- 2c2f58b: A `derive` result that cannot be merged into the request context, such as one naming a read-only key like `env` or one whose getter throws, is answered with the logged `500 internal_error` on every route, as a throwing `derive` is. A throw raised after a JSON body is read is never answered `400 invalid_json`.
- 123409c: `@nifrajs/node` and `@nifrajs/deno` read core's WebSocket upgrade outcome through one generated type view, which core checks its own types against, instead of two hand-written mirrors.
  
  The CLI's MCP workers share one request reader, its project children one stdout guard, six `nifra check` security scans one file walker, and its route-text scans one string-aware scanner.
  
  The Bun and Vite builds of `@nifrajs/web` share their client-entry, manifest and server-build steps, and the Vite client leak guard and server zone guard share one plugin body. `bunBundler.buildServer` and `viteBundler.buildServer` pass every option they receive through to `buildServer` and `buildServerVite`, so an option the `Bundler` type leaves out, such as `conditions`, `minify` or `lazy`, takes effect instead of being dropped.
  
  Core's evidence, diff and saga code share their schema-part mapping and saga ownership steps, its SQL and Durable Object lease stores share their row mapping and held-lease update, and the JSON body lane's byte readers share one settle step.
  
  `@nifrajs/node`'s two request sources share one base for their URL and header reads, and its Web-request fallback and Request/Response forwarding each live once.
  
  The coding agent's dispatch store checks a lease once for every write, its host and tracer share one plan index and gate check, and its two UI extension calls share one handler.
  
  `@nifrajs/agent` checks a tool step's deadline through one helper before and after approval, and its fake and replay gateways validate their scripted responses once. `@nifrajs/testing`'s agent-eval composition records its contract-lab and certification components through one helper.
  
  `@nifrajs/schema` reads one record guard from a single module.
- 7ee17d0: `nifra check --sarif` and the command catalog's check output map report entries to diagnostics through one step. The CLI's page rules read the routes manifest and a `createWebApp` call's options through shared helpers, the layout migration applies its text edits through one function, two source scans share one route-registration reader, the two sync commands share their output schema and flag, and the Python and Go SDK generators share their setup and map-type reading.
  
  `create-nifra` passes the flags it parsed to `scaffold` as they are.
  
  `@nifrajs/web`'s PostCSS and Sass plugins build their JS module through one function, its client-build guards share one import-chain search, a page route's failed loaders answer through one step, and the router and the live client build a route data request's headers through one function.
  
  `@nifrajs/web-svelte`'s Svelte and MDX plugins emit scoped CSS through the stylesheet emitter in `@nifrajs/web/plugins/kit`, as the other kit plugins do. The virtual stylesheet import they write is now `?nifra-svelte-css` (`?nifra-svelte-mdx-css` for MDX), and its resolved path stays slash-separated on Windows.
  
  `@nifrajs/mcp` builds its capabilities once for `initialize` and `server/discover`. `@nifrajs/agent-review`'s composer uses the parser's outcome rule and evidence order, and the parser reads its two string lists through one reader. `@nifrajs/pi` reads message text through one helper, and core's evidence report sorts its findings through one comparator.
- 68d9f31: Internal cleanup: the CLI's check rules, the coding agent's per-node records, the durable backends' scan pages and the web build's steps each have one implementation where there were copies. No behaviour changes.
- ddeb735: Read runtime-framed Deno JSON through its BOM-safe text reader, preserving bounded and untrusted body checks.
- ffcf41a: A route with derive, before or after hooks keeps its fused closure chain when the app also registers an error hook or decorates its context, instead of falling back to the general runner. Error hooks see the same errors in the same order, a decoration is on the context before the first hook runs, and a thrown `status()` or `Response` whose body cannot be written reaches the error hooks as a fault.
- 7a15327: A route whose only lifecycle steps are derive, before and after hooks now runs them in one fused closure chain for any number and mix of them, instead of only for one derive and one before hook. Routes with just a before, derive or after hook, and routes with several of a kind, answer exactly as before and skip the general runner's per-request setup. The Web, Node and Bun lanes are covered, with or without a query or body schema.
  
  A `status()` or `Response` thrown from a fused or bare route whose body cannot be written now ends the request as a 500 instead of rejecting it.
- 866c8ec: A route with one `derive`, one `beforeHandle`, an optional `afterHandle` and a query or body schema runs through one fused lifecycle runner on the Node-direct lane and one on the Web lane, shared by query and body routes. On the Web lane a body route's lifecycle steps are built once when the route registers rather than on each request.
- bc42fd2: The modules a package carries as its own copy of another package's file (the static-file open helper, the agent-file generators, the Node-stream hand-off, and core's helpers inside the Node and Deno adapters) are generated from one source each, under a header naming it. No API or behavior change.
- 9942748: A partially prerendered hole ignores a fill that is an array, as it ignores any other fill that is not an object, so an interactive hole's root never renders one as its props.
  
  `@nifrajs/node` merges a plain render's headers and checks a WebSocket close through generated copies of `@nifrajs/core`'s own functions, which `check:vendored` keeps identical to their source.
  
  A WebSocket text message or close reason whose length alone cannot settle its byte cap is sized by the runtime's native `Buffer.byteLength` where a global `Buffer` exists (Bun, Node, Deno, and Workers on a recent compatibility date), and counted character by character where it does not.
  
  `nifra stylex-migrate` reads nested style objects through the CLI's shared record check.
- 77b98ea: A JSON request body that is not valid UTF-8 now fingerprints its exact bytes for idempotency. Two such bodies that differed only in their invalid bytes, such as `0xff` and `0xfe` inside a string, used to decode to the same replacement character and share a fingerprint, so a retry that reused a key with the other body replayed the first response instead of being refused with 409. A body that contains the replacement character U+FFFD itself also fingerprints its exact bytes. Either kind of body therefore gets a new fingerprint, and a retry of it stored before the upgrade is refused as a reused key. Every other body, with or without a leading byte order mark, keeps its fingerprint.
- a3caf9b: An idempotency fingerprint now tells apart JSON bodies whose numbers differ only past what a double holds, such as `12345678901234567890` and `12345678901234567891`, `4e-324` and `5e-324`, or `1e-400` and `0`, so a retry that reuses a key with such a different body is refused with 409 instead of replayed. Such a number, one written with 16 or more digits in a row (a decimal point counted) or with a negative exponent of 3 or more digits, now enters the fingerprint as written rather than as the rounded double. A body holding one can therefore get a new fingerprint, and a retry of it stored before the upgrade is refused as a reused key. Every other body keeps its fingerprint.
- 0445564: Trailing trims, base64 padding strips and a few parsers run in time linear in their input. `parseByteRange` reads the range set after `bytes=` without its two quantifiers trading spaces, the srcset reader in server components, the keep-alive `:has(> ...)` check, the OpenAPI `$defs` reference reader and the build secret scan's credential-URL check no longer backtrack over a long run of one character, and a trailing run of slashes, dashes, commas, semicolons, underscores, newlines or `=` padding is stripped without retrying the run at every position.
- 180bf9d: Stop marking GET and HEAD requests as runtime-framed on Bun's native route table. Those slots take no body, so the symbol write on every request was dead work; body methods are still marked.
- ff9bc11: On Bun, `listen()` keeps serving an app's routes from Bun's native route table when the app registers `onRequest` hooks that may answer or rewrite a request. The hooks run first, and the route the table matched runs unless a hook replaced the request.
- 8094874: On Bun, `listen()` keeps serving an app's routes from Bun's native route table when the app declares a `clientIp` trust or has WebSocket routes. `c.clientIp` applies the declared trust when a handler reads it. The GET routes a WebSocket handshake can reach stay with the portable dispatcher, as do the wildcard paths and idempotent routes the table never held.
- a7b89ee: Keep Bun's native route table for HTTP routes provably outside composed mount prefixes. Mounting an API no longer sends unrelated parent routes through the portable dispatcher. Routes that may overlap a mount, root mounts, and mounts serving WebSocket upgrades retain their existing dispatch behavior.
- d6e6617: More helpers that several modules of a package each defined (SHA-256 to hex, the control-character check, code-unit string order, the child-process environment allowlist, realpath with a fallback, the MCP worker's console redirect and reply line) now have one definition per package. No API change. The `git diff` that `@nifrajs/coding-agent` runs now inherits `CI` like its other child processes.
- 5f4416a: `t.date()` is a `Date` in code and an RFC 3339 `date-time` string on the wire, in a request and a response alike.
  
  - A request `body`, `query` or `params`, and a server function's `input`, that declares `t.date()` takes the string and hands the handler a `Date`. Only places the schema declares `t.date()` are read as dates: a `t.string()` holding a date-like string stays a string. In a union, the first branch that accepts the value decides.
  - A route `response` may declare `t.date()` for a timestamp column: the handler returns the `Date` or the string, and the JSON carries the string.
  - `responseContract()` judges a `Date` as the ISO string JSON writes for it when the schema carries its JSON Schema (every `t` schema), so a `Date` under `t.string({ format: "date-time" })` passes `enforce` and logs nothing in `warn`, at any depth and under `extra: "strip"`. A schema without one (zod, valibot) is still shown the `Date`.
  - The `date-time`, `date` and `time` string formats follow RFC 3339 in full: a day the calendar lacks (`2026-02-30`), an hour of `24` and an offset past `23:59` fail.
  - A `c.json(...)` reply on a route with a contract calls each `toJSON` hook once, a `Date`'s included, and sends the value the contract judged.
  - The typed client writes a `Date` in `query` as its ISO string.

## 5.8.0

### Minor Changes

- 8720338: On Bun, a request whose Host Node and Deno refuse is served unless the app sets `server({ validateHost: true })`: one sent twice, one no URL can be built on (a space, a byte past ASCII, a port past 65535, an IPv6 literal no parser takes), or a percent-encoded or sub-delimiter one. With the option, such a request is answered `400 invalid_host`, an HTTP/1.0 request with no Host is served as `localhost`, and an empty Host is refused from the first request a process serves. The check reads the Host on every request, so it is off by default. Without it, a target with `.` or `..` segments is still checked, so a dot segment is never routed raw. Node and Deno refuse these Hosts either way.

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
- a97b081: A `bigint` in a JSON answer is written as its decimal string, `{ "id": "9007199254740993" }`, on every
  runtime and lane: a returned value, `status(...)`, `c.json(...)`, an SSE event, the plain transport
  codec and `@nifrajs/edge`. A route returning one used to answer a 500. The typed client reads such a
  field as `string` (it was typed as absent), and `nifra openapi` describes it as a string of digits.
  
  `t.bytes()` declares a response field filled with a `Uint8Array` or a `Buffer`. A route whose
  `response` or `errors` declares one writes every `Uint8Array` in its answer as base64, the typed client
  reads a `string`, the document says `{ type: "string", contentEncoding: "base64" }`, and a mock fills
  it with valid base64. A request or `sse` schema that declares it is refused at registration with
  `RouteConfigError` `RESPONSE_ONLY_SCHEMA`. The step is `withBase64Bytes` from `@nifrajs/core/binary`,
  for a hand-written schema too. A `Uint8Array` on a route without the field is still the
  `{ "0": 1, ... }` object `JSON.stringify` writes (a `BigInt64Array`'s entries as decimal strings), and a
  Node `Buffer` the `{ "type": "Buffer", "data": [...] }` its `toJSON` writes; the client and
  `nifra openapi` now describe each as written. A hook that answers in the handler's place (a
  `beforeHandle` that answers first, an `afterHandle` that replaces the answer, an `onError`) has its
  bytes written as base64 too.
- d083ad2: `toOpenAPI`, `buildOpenApiDocument` and the `openapi()` plugin list every error the framework answers
  itself, as the shared `NifraError` component: `500` on every route, `404` on a path whose parameter
  has a pattern a value can miss, and `429` with a `Retry-After` header where `rateLimit()` covers the
  route, beside the `400`/`413`/`415`/`422` they already listed. A route's own `errors` schema for a
  status still wins, which is where an app whose `onError` or `notFound()` writes another body declares
  it.
  
  A query list is declared as `style: form, explode: true`, the repeated keys the parser reads
  (`?tag=a,b` is the one value `"a,b"`). A boolean read by `t.query`, `t.headers` or `t.cookies` lists
  the text it accepts (`true`/`1`, `false`/`0`/`-0`, either case) as `x-nifra-boolean-literals`; a schema
  that does not coerce lists none. `reflectSchema` and the project evidence snapshot record such a schema
  as `coerces: true`, so a document built from evidence matches one built from the app.
  
  `nifra check` adds NF-C054 (info): in a project that builds its document from the running routes
  (`openapi()`, `buildOpenApiDocument`, `toOpenAPI`), a route registered without a `response` schema,
  which the document can only describe as a `200` with no body type. Declare the schema, build the
  document with `nifra openapi`, or mark the route with `// nifra-expect NF-C054: <reason>`.
- b141cf4: `logger()` logs the matched route template as `path` (`/share/:token`, never `/share/9f2c...`), so
  ids and tokens a URL carries stay out of request logs. A request no route matched logs its pathname;
  `rawPath: true` logs the pathname always. The query string is never logged.
  
  `routeTemplateOf(app)` is exported from `@nifrajs/core/server` for any plugin that labels requests by
  route; `@nifrajs/otel` tracing now uses it.
- 0e59830: A `t.object` in a route's `query`, `headers` or `cookies` slot converts the text it receives to the
  types it declares, as `t.query`, `t.headers` and `t.cookies` do: `?archived=true` is `true` and
  `?page=2` is `2`, where both were a 422. It stays closed, a `body` slot still converts nothing, and a
  schema compiled with `compileSchema` reads the same text as its source. The OpenAPI document lists
  the boolean literals such a field accepts. Core takes the converting form a schema offers under
  `Symbol.for("nifra.schema.textSlot")` on its `validate`, so it ships no conversion code.
  
  `nifra check` adds NF-C055 (warn): zod's `z.coerce.boolean()` in a route's `query`, `headers` or
  `cookies` schema. It is `Boolean(value)`, so `"false"` and `"0"` read as `true`; `z.stringbool()`
  reads them as false and refuses text it does not know.

### Patch Changes

- b3d8ac9: Skip unused response-body bookkeeping on general JSON routes without response hooks. In-process clients still enable the resident-body record, and response ownership checks remain unchanged.
- 25f97c2: Preserve authenticated-request metadata when stripping mount prefixes, including WebSocket-to-HTTP request reuse, so child response caches cannot share custom-credential responses across users. Keep mount authentication refusals terminal even when their status is 404 and child-miss fallthrough is enabled, for both HTTP and WebSockets.
- a57b75c: A linked package's CommonJS file that has no counterpart in the app's copy keeps its exports under
  single-copy. The registrar used to hand the file back to Bun as source, which loaded it as an ES
  module, so both `require()` and `import` saw no exports. A bundle now loads such a file itself, and
  the runtime loads it natively through a re-export of the file.
- 911204f: `nifra check` and `nifra doctor` no longer call a single-copy declaration enforced when `bunfig.toml`
  preloads the registrar for only one of `bun run` and `bun test`. Each finding lists the commands that
  still load both copies, and the report names a `preload` line written below a table such as
  `[install]`, where Bun reads it as that table's key. When `@nifrajs/core` loads twice in a process
  where no single-copy registrar ran, its warning says so.
- 911204f: The single-copy registrar's version-skew warning says the second copy is installed, not that it
  loads. It is computed from the installed trees, so it also appears for a package nothing imports.

## 5.6.0

### Minor Changes

- 676a1f0: Harden idempotency replay admission and reservation handling, rate-limit capacity, and SSE resource limits.
  
  Idempotency covers the routes declared after it; installing it after any route that uses a covered method throws. A replay runs just before the handler, once the route's authentication, validation and every guard, registered before or after the middleware, admit the retry. A request no covered route handles, such as one a mounted app answers, releases its key. Replays without an admission marker are refused. Oversized cacheable responses retain terminal replay records, active leases renew for up to the replay retention TTL when supported, and lost reservations no longer report success. Stores without renewal reserve pending work for at least the replay retention TTL.
  
  `beforeHandler()` from `@nifrajs/core/server` marks a `beforeHandle` hook to run just before the handler, after every guard on the route, including guards registered after it in the same scope.
  
  The `idempotency()` return type is now `IdentityPlugin` rather than `Middleware`. Existing `.use(idempotency(...))` calls keep their spelling. Replace explicit `Middleware` annotations on the returned plugin with `IdentityPlugin` from `@nifrajs/core`, or let TypeScript infer the type; install the plugin directly with `.use()` instead of extracting its middleware hooks.
  
  Rate-limit capacity refuses new keys while preserving live quotas, and each capacity check resumes its bounded scan for expired windows where the last one stopped. SSE checks each encoded frame against the remaining byte budget, and the client stops reconnecting after HTTP 204. Server-component builds resolve public environment values consistently for browser defines and generation hashing.
- 13f6b38: `@nifrajs/core/file-type` exports the magic-byte detector: `detectFileType`, `DETECTABLE_MIME_TYPES`,
  `FILE_TYPE_PREFIX_BYTES` and the `FileType` type. It imports nothing and stays out of the
  `@nifrajs/core` entry. `t.file({ accept })` in `@nifrajs/schema/form` and `validateUpload` in
  `@nifrajs/uploads` both judge a file by it.
  
  `@nifrajs/uploads` exports `validateUpload`, the signed download URLs and `stripImageMetadata`; the
  detector's names are imported from `@nifrajs/core/file-type`, and the `@nifrajs/uploads/detect`
  subpath is gone. `@nifrajs/uploads` takes `@nifrajs/core` as a peer dependency.
  
  `@nifrajs/schema` depends on `@sinclair/typebox` alone, with `@nifrajs/core` as its peer.
- 4bc7d8d: `@nifrajs/core/tool-cli` runs tool contracts from a command line: `runToolCli(tools, process.argv.slice(2), { program, capabilities })` maps each top-level input property to a flag, takes `--input <json>` or `--input -` for the whole input, `--dry-run`, `--yes` or `--approve-level <n>` for approval, and `--json` for the result envelope, and resolves to an exit code from `TOOL_CLI_EXIT`. Every call goes through `executeTool`.
- a6010f9: An `authenticate()` stage now gates the `mount()` and `mountFetch()` handlers registered after it, as it gates the routes declared after it. So do the required auth plugins built on one: `bearer()`, `jwt()`, `basicAuth()` and `apiKey()`. Before, `server().use(bearer(...)).mountFetch("/legacy", handler)` served `/legacy/*` to any caller, for every method, while the routes beside it answered 401. A request a stage refuses gets the stage's response and never reaches the mounted handler or child app, its WebSocket upgrades included; a stage that throws answers 503 `auth_unavailable` and logs the cause. A mount registered before the stage stays public, so mount first when the legacy app keeps its own auth.
- 3e1e275: `multipartBody` parses a form itself, by the Fetch standard's `multipart/form-data` parser, instead
  of handing the bytes to the runtime's own `formData()`. Those parsers disagreed: a body delimited by
  bare line feeds, a part with no name, an upper-case `NAME`, an escaped or percent-encoded name, a
  `filename*`, or bytes after the closing delimiter was a form on one runtime and refused or emptied
  on another, and a file part with no `Content-Type` was `text/plain`, `application/octet-stream` or
  `text/plain;charset=utf-8` by runtime. Now every runtime reads the same parts: a disposition must be
  written as `form-data; name="..."` with an optional `; filename="..."`, `%0A`, `%0D` and `%22` in a
  name are restored, a file's type defaults to `text/plain`, and a body led by a preamble is refused.
  A file part named `filename=""` with content is a file called `file` everywhere. Parsing is also
  faster on every runtime: 9-32% on Bun, 28-53% on Node, 70-76% on Deno for the shapes measured.
- 9efc061: `toOpenAPI` describes routes whose schemas come from a library that implements Standard JSON Schema (`~standard.jsonSchema`, as zod 4 does): a request is described by the schema's input side, a response by its output side. A type the library cannot express, such as zod's `z.date()`, leaves that route without detail, as before. `$defs` in such a schema become components, and a `$ref` to the schema's own root points at a component of its own, so every ref resolves inside the document.
  
  Every operation lists the errors the framework answers before its handler runs. A route with a body lists `400`, `413` and `415` as the shared `NifraError` component (`{ ok: false, error }`), and a route with any request schema lists `422` as `NifraValidationError` (`{ ok: false, error: "validation", issues }`, at most 100 issues). The `422` is left out when a route's `onValidationError` hook or the app's `server({ onValidationError })` writes that body. A response the route or contract declares for the same status wins. A user schema whose `$id` matches one of these names gets a component of its own.
  
  A union whose members all require one property and pin it to distinct values (`t.union` of objects tagged by a `t.literal`, or a zod discriminated union) is emitted as a `oneOf`. When every member is a component it also gets a `discriminator` with a `mapping`; OpenAPI discriminators never consider inline members.
  
  `t.integer()` is bounded to the safe-integer range by default (`minimum: Number.MIN_SAFE_INTEGER`, `maximum: Number.MAX_SAFE_INTEGER`) and its JSON Schema says so. A JSON body or query value past 2^53 - 1 has already been rounded when it is parsed (`9007199254740993` arrives as `9007199254740992`), so it now fails validation with a 422 instead of reaching the handler as a different number. A bound passed to `t.integer()` replaces the default on that side.
  
  `reflectSchema(value, side)` from `@nifrajs/core/reflection` reads a Standard JSON Schema when the value carries no JSON Schema of its own, on the `"input"` (default) or `"output"` side, and marks the result `converted: true`. Route reflection reads response, error and SSE schemas on the output side, and sets `validationErrorHook: true` on a route whose validation failures an `onValidationError` hook answers; project evidence carries that flag. A tool whose input is such a schema now lists its real input schema instead of an empty object.
  
  `@nifrajs/mock` and `@nifrajs/testing` keep deriving a converted schema through their `reflectJsonSchema` hook, as before. `@nifrajs/mock` treats a safe-integer limit as an open side that still caps the range, so a `t.integer()` field still mocks a value between 0 and 100, and one whose own bound sits near a limit stays inside it.
- f25a8d2: `@nifrajs/core/response-observer` exports `markRepeatedPrefix(chunk, source, length)` and `repeatedPrefixOf(chunk)`. A producer that streams the same leading bytes in many responses marks each chunk that starts with them, and a response observer that transforms streamed bodies, such as `compression()`, may reuse its work on those bytes after checking that the chunk still holds them.

### Patch Changes

- f1a424d: A request body that fails while it is read (a client that hung up inside it, which Deno hands an app)
  is refused 400 `invalid_body` by the urlencoded form lane, multipart, custom body parsers,
  `c.boundedBody()` and the handler's own `c.req.text()` / `c.req.bytes()`, and 400 `invalid_json` by the
  JSON lane. These answered 500. Only a body a runtime took off a client's connection is refused this
  way: a body built in the app's own process keeps its producer's error. `verifyWebhook` reports such a
  body with the new reason `"invalid_body"`.
- 0743b66: The `wsMaxPayloadBytes` docs say what Bun 1.4.4 does with a message over Bun's own frame limit: it
  sends the client a `1009` close, where Bun 1.4.3 dropped the connection and the client saw `1006`.
  The route's `close` handler gets `1009` "message too large" on both.
- 671a952: On Bun, a request whose `Host` no URL can be built on (a port past 65535, an IPv6 literal the URL
  parser refuses, a value with a space or a path in it) and whose target holds a dot segment or a
  backslash is refused 400 `invalid_host`, as Node and Deno refuse it. Bun leaves such a target
  unparsed, so `GET /files/../private/me` reached a `/files/*` route with `../private/me` as its
  parameter instead of the `/private/me` route. Deno also refuses an IPv6 literal the URL parser
  refuses.
- 7c5fc94: `responseContract()` judges what `JSON.stringify` writes. A value's `toJSON` hooks are applied before
  it is validated, so a hook that adds an undeclared field fails a closed schema under `enforce` and is
  named under `warn`, while a hook that writes the declared shape, such as a value object written as a
  string, passes. `extra: "strip"` keeps the declared fields of what a hook writes, and `warn` sends
  the value its hooks wrote when it was checked. A `Date` is still validated as a `Date`.
  
  A route with an `around` hook or an `onValidationError` hook honors `formOrigins` for cross-origin
  form posts, as every other body lane does.
- d76bc3f: Reuse the unobserved JSON renderer for general-path responses with untouched response controls and no response hooks. This avoids unnecessary rendering bookkeeping for both reads and writes without skipping lifecycle hooks, validation, or error boundaries. On Node, `app.fetch` builds these JSON responses from the serialized string and a prebuilt init instead of undici's slower `Response.json`.
- d76bc3f: JSON responses on apps with response hooks render faster through `app.fetch` on Node, and Deno builds JSON responses that carry response headers with its native `Response.json`. Bun and Deno servers also check a repeated `Host` header once instead of on every request.
- aa567fa: On Deno, a `Host` whose port is past 65535 is refused with 400 `invalid_host`, as `@nifrajs/node`
  refuses it. A request with such a Host for a path holding a dot segment was answered 500.
  
  The release verification plan runs `check:runtime-differential`, which serves one app on Bun, Node,
  Deno and workerd and sends each the same generated requests.
- 6b90278: On Deno, a request the `Request` constructor will not rebuild - a `TRACE`, `CONNECT` or `TRACK`, or a
  lower-case `get` with a body - is routed on its resolved target when that target holds a dot segment or
  a backslash, and gets the 404 or 405 Bun and Node give. It was answered 500.
- d43bc92: A body the app's own `c.req.formData()` cannot parse (a multipart body with no closing delimiter or
  the wrong boundary, a part without a name, a body that is not a form) answers the client's 400
  `invalid_form` when the error escapes the handler, as `c.req.json()` answers `invalid_json`. It was a
  logged 500. The app still sees the `TypeError` `Request.formData()` rejects with, and `onError`
  hooks see it first.
- 7810dc5: A route with several hooks, either validation order, or an asynchronous validator, hook or handler creates fewer promises per request, and an `auth-before-validation` route whose hooks and validators are all synchronous answers synchronously. On Bun, the native route table runs every eligible route's full lifecycle directly, not only the closed fast shapes, with its validation, hooks, recovery and error handling unchanged. A query string without `%` or `+` parses faster.
  
  On Bun's `listen()`, a custom body validator that throws now reaches the route's `onError` hooks, as it already did through `fetch` and on Node, instead of being answered as malformed JSON with a 400.
  
  A response that an asynchronous response-contract check accepts but that cannot be rendered (a `BigInt`, a cycle) now reaches `onError` in every validation order. Before, a synchronous handler on a `validate-before-auth` route rejected the request's promise instead.
- 6126cb1: A request body that a handler's own `c.req.json()` cannot parse, and that the app lets escape, answers
  400 `invalid_json` instead of a logged 500. The read still rejects with the `SyntaxError`
  `Request.json()` rejects with, so app code and `onError` hooks that catch it are unchanged. A
  `SyntaxError` the app raises on its own data stays a 500. A route with `bodyLimit: "unlimited"` reads
  through the runtime's own `json()` and keeps its 500.
- ef2d101: On Bun, an HTTP/1.0 request with no Host is served as `localhost` with its target resolved, as on Node
  and Deno. Bun handed such a request over with its target as sent: a relative URL, so a handler that read
  `new URL(c.req.url)` threw a 500, and dot segments left unresolved, so its route table matched
  `GET /files/..` to `/files/:name` with the parameter `..` and `/users/../posts` missed `/posts`. The fix
  covers `fetch`, the native route table and WebSocket handshakes; a request built in process keeps its URL.
- dec48fc: Reduce URL-splitting overhead while preserving query and fragment semantics.
  Reduce Node request-body listener allocations with isolated per-read state, retaining
  body replay, abort handling, and byte-limit enforcement.
  
  Reduce Bun's JSON prototype-guard stack bookkeeping while retaining the same iterative security
  checks and Node's native array stack. Avoid repeated validation callback allocations, and reduce
  encoded-query iterator work while preserving decoding, repeated keys, and null-prototype records.
  
  Reuse a bounded Bun traversal buffer while clearing popped references immediately; rejected input
  still clears pending work. Preserve Node's existing reset behavior for deeply nested bodies.
- f48b257: A JSON body that starts with a UTF-8 byte order mark is read the way Fetch's `json()` reads it, with
  the mark dropped, on every runtime. A body schema or `c.boundedJson()` on `@nifrajs/node` or on Deno
  answered such a body 400 `invalid_json` where Bun and Workers parsed it.
- 0222181: Every JSON body core renders on Deno and Workers carries `application/json`, the Content-Type those
  runtimes' own `Response.json` writes. Some of the framework's own answers (404, 422) carried Bun's
  `application/json;charset=utf-8` there, so one app answered in two spellings. Bun is unchanged.
- 87f475d: The multipart parser behind `multipartBody` finds delimiters with Buffer's native search on Node and
  Bun, where V8's typed-array `indexOf` walks one byte at a time: a 1 MiB file part parses in 560 us
  on Node instead of 1,076.
- 9889273: On Bun, a Host that Node and Deno refuse with 400 `invalid_host` but that Bun built the request URL on
  anyway (a sub-delimiter such as `a!b` or `a.example,b.example`, or a percent-encoded name such as
  `%61.example`, which Bun routed as `a.example` while the header still read `%61.example`) answers 400
  `invalid_host` too. The check covers the native route table and WebSocket handshakes; a request built in
  process keeps the URL its caller built unless that URL is the one Bun builds on its Host.
- 78e64e2: On Bun, a request with two Host fields answers 400 `invalid_host`, as on Deno and `@nifrajs/node` and as
  RFC 9112 section 3.2 requires. Bun.serve routed it on the first Host and handed the app both, joined with
  ", ", so a handler that read Host saw an authority the request was not routed on. The check covers the
  native route table and WebSocket handshakes too; a request built in process keeps the URL its caller
  built, unless it pairs two Hosts with a URL on the first, as Bun hands such a request over.
- db9f041: On Bun, a request Bun.serve received with a Host no URL can be built on (a space, a byte past ASCII,
  an empty value, a path, a port past 65535) answers 400 `invalid_host`, as on Node and Deno. Bun left
  the target unparsed for such a Host, so a handler or `upgrade()` that read `new URL(c.req.url)` threw
  a 500. The check covers the native route table and WebSocket handshakes too; a request built in
  process keeps the URL its caller built, whatever its Host header says.
- 375711b: `verifyWebhook` computes the expected HMAC once per secret and compares it to every signature the header lists, so a Stripe header carrying many `v1=` entries no longer costs one HMAC over the body per entry. `trimTrailingSlash` strips a trailing run of slashes in linear time; a long run of slashes inside the path no longer costs time quadratic in its length.
- bb35ad0: `ws.close(code, reason)` with a close RFC 6455 forbids - a code outside 1000-1003, 1007-1014 and
  3000-4999, a reason over 123 UTF-8 bytes, or a reason without a code - throws a `RangeError` on every
  runtime, and the socket stays open. Bun and Deno sent such a close on the wire; on Node, `ws` threw
  after marking the socket closing, so its later sends were dropped and the client's close was never
  answered; Workers threw their own error.
- c7d233d: `ws.close()` with no code sends 1000 on every runtime, and the `close` callback hears 1000. Bun sent
  1000 already; Node, Deno and Workers sent a close with no status, which the peer reads as 1005.
- feff82f: A WebSocket route's `close` callback is given the server's own code and reason when the server closed
  first - `ws.close(code, reason)`, or 1009 "message too large" for a message over the payload cap - on
  every runtime, as on Bun. Node, Deno and Workers passed on the peer's echo of the close, which
  usually drops the reason, and Node reported 1006 when `ws` refused a message over its cap.
- a540dad: A WebSocket route's `upgrade()` may return `status(...)` to refuse the handshake, as the docs show,
  with the types to match: an explicit `app.ws<Data>()` now compiles with it, and an inferred one no
  longer counts the refusal as part of `ws.data`.

## 5.5.1

### Patch Changes

- a0b1ab4: On Bun, a WebSocket `close` handler gets `1009` "message too large" for a message over the listener's frame limit, as it does for every other payload cap and on every other runtime; it got `1006` "Received too big message". Bun drops that connection without a close frame, so the client still sees `1006`, and the `wsMaxPayloadBytes` documentation says so.

## 5.5.0

### Minor Changes

- aed4a76: `QUERY` is a standard method. A route registered with `method("QUERY", path, schema, handler)` from `@nifrajs/core/methods` joins the typed registry, validates a `body` schema, and is listed in `METHODS`; `all()` now covers it too. It has no builder of its own. On Bun it is served by the portable router, since Bun's route table has no slot for it, while other routes on the same path stay on the table. `securityBaseline()` holds a QUERY route to its read rules; its body is bounded like any other.

### Patch Changes

- 0b095fb: A Response an `onResponse` hook hands back in place of the one it was given, or an `onRequest` hook answers with, gets the single-use check a handler's result gets. One whose body already answered a request, or was handed over for one, now answers 500 without that request's cookies or headers, sync or async hook, on Web and Node-direct rendering alike. A hook returning a cached response could previously replay one user's session cookie to the next.
- 6b6f027: An `onRequest` hook that throws or rejects now fails the request the way a handler error does. Every `onError` the app registered sees the error, in order, with a context that has no route params, and the first answer is sent; when none answers, the error is logged and the client gets the default `500`. A thrown `Response` or `status()` value is sent as if returned. This covers `app.fetch`, the Node lane (including native `onNodeRequest` twins) and the WebSocket handshake. Previously the failure rejected `app.fetch`, so a rate-limit store outage skipped the app's error handling and the runtime answered with its own bare `500`.
- 87d8abd: An `onError` hook that throws or rejects no longer makes `app.fetch` reject. The error it was handling and its own error are both logged, later `onError` hooks are skipped, and the client gets the default `500` (a failed `authenticate()` stage keeps its `503`). An `onError` answer that cannot be rendered is logged and answered `500` the same way. A thrown `Response` or `status()` value is sent as if returned, still held to the route's response contract. This covers route errors, `onRequest` failures, the Node lane and the WebSocket handshake. Previously nothing was logged and the runtime answered with its own bare `500`.
- ba2941c: A `c.text()` response adopted by body hooks remains single-use even when a hook substitutes its body without consuming the original stream. Returning that response again now answers 500 without its earlier request's cookies, on Web and Node-direct rendering alike; compression could previously replay a user's session cookie and send plain bytes with a stale gzip header.
- e37e683: The router's cache of matched dynamic paths bounds the total length of the paths it holds (256 Ki characters) as well as their count. 2048 paths of 8 KB each used to stay resident as 16 MiB; they now hold under 1 MiB on Bun, Node and Deno, with lookups at the same speed.
- 3dba57e: On Bun and Deno, `onResponseBody` hooks now receive the body of a `c.text()` response and of a buffered rendered page, as they already did on Node; before, those went to `onResponseRaw`. A middleware that reads bodies, such as `compression()` or `etag()`, no longer drains them as streams there: a gzipped 33 KB text body or page serves 2.31x / 2.40x faster on Bun and the same on Deno and Node.
- 44ea5a4: Static files answer a `HEAD`, and a `304` for the tag remembered for the file's settled version, from the file's stat without reading it. For files up to 256 KiB these run 1.22-1.59x faster on the Node reader, 1.24-1.89x on `servePublicDir()` under Bun, and 1.11-1.57x on the Deno entry. A snapshot over 4 KiB is now proven unchanged by a restat instead of hashed again, so an 8-24 KiB file serves 1.02-1.15x faster on Node and Bun; the Deno entry keeps 24 KiB, where a stat costs more. `contentTags()` takes the cut as `rehashMax`.
- 8aa52b5: A body schema now reads an `application/x-www-form-urlencoded` body whatever the media type's case, and with whitespace before its parameters (`Application/X-WWW-Form-Urlencoded`, `application/x-www-form-urlencoded ; charset=UTF-8`), as it already did for JSON. Such requests were refused with 415.
- 725d489: `multipartBody()` no longer refuses a form with `413 too_many_parts` because of a file input left empty. A part with no content is still counted before the body is parsed, but against a budget of its own (`maxFields + maxFiles` empty parts) rather than the one the filled parts share, matching how such a part is dropped once parsed.
- 6a525bf: On Bun, `listen()` no longer throws `Invalid route ... Please encode all non-ASCII characters in the path` for a route such as `/café` or `/日本/:id`. Bun's route table now holds such a path under the percent-encoded spelling the portable router matches, so `listen()` answers it as `app.fetch` does.
- da7f726: On Bun, `app.stop()` now sends every open WebSocket a 1001 "server shutting down" close and gives it the drain window to finish, before `onStop` hooks run, as the Node adapter does. Previously the sockets stayed open after `stop()` resolved, `onStop` hooks ran while their handlers could still fire, and a connected client kept the process alive. `stop()` also removes the SIGTERM and SIGINT handlers that `gracefulSignals` installed, so repeated `listen()`/`stop()` cycles no longer accumulate them.
- 6cc9e11: On Deno, the `Host` check, the WebSocket upgrade probe and the framework's own header reads (the JSON body lane's `content-type` and `content-length`, `c.header()`, cookies) read the one header they need instead of making Deno build the request's whole header list. A bare route keeps the `Host` check and dot-segment resolution and no longer pays about 4% of its throughput for them; an app with a `ws()` route no longer pays it on every plain request. The answers are unchanged, except that `c.header()` with a name no header can carry now returns `null` on Deno, as it does on Node, instead of throwing. A request Deno did not parse itself - constructed, cloned or rebuilt by a hook - is still read through its `headers`, and a malformed `Host` is still refused with `400 {"ok":false,"error":"invalid_host"}` on HTTP and on the WebSocket handshake.
- 28dd544: An idempotent route that authenticates first now runs its `authenticate()` stages before the idempotency key is checked or the body is read. A bad credential gets the route's `401` without its body being buffered, and a request with no key is refused only once it has authenticated. The whole dedupe step - namespace resolver, body read, store - now runs under the request deadline, so a stalled resolver or store answers `503` at `requestTimeoutMs` instead of holding the request open. A body decoded by `transportCodecs()` now reaches an idempotent route's body schema intact, and the fingerprint is taken over the bytes the caller sent, so a different payload under the same key is refused with `409 idempotency_key_reused` instead of replaying the first response.
- 662afb0: An idempotent route that refuses a request - a failed `authenticate()`, a missing or invalid key, a body over the limit, a key conflict, or the request deadline - cancels the request body's producer again, as 5.4.0 did, and releases the caller's stream. Since the body is teed for its fingerprint, a refusal had cancelled only the gate's branch, which leaves the source running. The route's own branch is released once its response is ready, and that cleanup does not wait on a producer whose `cancel()` never settles.
- 662afb0: A namespace resolver or store that fails on an idempotent route now reaches the app's `onError()` like a handler error, in every validation order, instead of rejecting `app.fetch()`. So does a response body that fails while the gate stores it.
- 61113d8: Reading `c.query` or the request's cookies takes time linear in the query string or `Cookie` header, including when it holds many segments without an `=` (`?a&a&a...`, `a; a; a...`). Each such segment searched for `=` through the rest of the input, so a long run of them cost time quadratic in its length. `hasDuplicateCookie` scans the same way. Parsed values are unchanged.
- 389e1b6: Skip the native Node mount preflight when an app has no mounted handlers, avoiding a second route lookup before normal dispatch.
- 662afb0: A static file's strong `ETag` now always names the bytes sent with it. `servePublicDir()`, `@nifrajs/node`'s `static` option and the generated Deno entry tag a file of up to 256 KiB from the same whole read they serve it from, so an in-place write during the request can no longer pair new bytes with the old tag. A larger file streams without an automatic `ETag`, as a write could reach it after any separate hash pass. Once its last change is more than 2 seconds old it carries `Last-Modified` for `If-Modified-Since` revalidation, but no `If-Range` resumes it: a guarded `Range` request gets the whole file, and an unguarded one still gets its range. A remembered tag is reused without hashing a snapshot over 24 KiB when a second `stat` after the read shows the file unchanged. `contentTags().ofFile()`, which tags a file over `CONTENT_TAG_MAX` by its identity, now mixes a random per-instance salt into that tag, so two servers no longer issue one tag for different files that share an inode, size and times. `@nifrajs/core/static-file` adds `CONTENT_SNAPSHOT_MAX`, `ContentTags.ofSnapshot()` and `streamedLastModifiedOf()`.
- a11fe77: A request `transportCodecs()` decodes keeps the body and `Content-Type` it was sent with. A route without a body schema, or middleware such as a signature check, used to read a `{}` JSON stand-in from `c.req.text()` or `c.req.json()`; it now reads the payload itself, while a route with a body schema still receives the decoded value as `c.body`.
- fa5b67c: A response `transportCodecs()` negotiates from `Accept` now carries `Vary: Accept`, the JSON fallback included, as `encodeTransportResponse()` already did. A shared cache, `cache()` among them, no longer stores the representation one client asked for and replays it to a client that asked for another: `cache()` bypasses storage unless `vary` includes `accept`, and keeps one entry per representation when it does.

## 5.4.0

### Minor Changes

- 5183c00: The server entry `buildTarget` generates for `deno` now answers static files with the validators the Bun and Node entries send:
  
  - an `etag` and `last-modified`, and a `304` with no body for a current copy, HEAD included.
  - `Range` honored only when `If-Range` is absent or names the file's current validator; anything else gets the whole file.
  - a link is typed by the file it resolves to, as on Bun and Node.
  
  `@nifrajs/core/static-file` holds the comparisons `servePublicDir`, the Deno entry and `@nifrajs/node`'s `static` reader now share.
- e589893: The server entry `buildTarget` generates for `node` now passes the app itself to `@nifrajs/node`'s `serve` and serves files with the adapter's own reader. The entry needs the `@nifrajs/node` of the same release, so a `node` build with an older one installed stops before bundling, names both versions and leaves the last deploy dir in place. A 5.3 adapter used to build cleanly and then throw when the server started. It used to wrap `app.fetch` in a plain `{ fetch }` handler. That wrapper hid the node-direct lane, so every page built an undici `Request` and drained a `Response`, and every file went through one too. The entry mounts `/assets` and, at the root, only the `public/` files the build copied, with the same type, cache, range, HEAD and hidden-file answers the Bun entry gives.
  
  `serve`'s `static` option on `@nifrajs/node`:
  
  - takes an array of mounts; a path goes to the first mount that takes it, by its prefix and, when set, its `files`.
  - `files` lists the only URL paths a mount serves; any other path passes to the next mount, then the app, without that mount touching the disk.
  - `cacheControl` sets `cache-control` for files not served immutable.
  - types files from the same table as `servePublicDir`, so `.pdf`, `.mp4`, `.xml`, `.csv` and other common types are no longer sent as `application/octet-stream`; a link is typed by the file it resolves to.
  - serves `/.well-known` by default, as `servePublicDir` does, and refuses a visible name that links to a dotfile.
  - answers a link that leaves the directory with `404`, the same as a missing file, instead of `403`.
  - sends files up to 256 KiB, and HEAD, `304` and `416` answers, in one write with no `Response` or stream.
  
  `@nifrajs/core/static-file` exports `CONTENT_TYPES`, `contentTypeOf` and `isHiddenPath`, which both readers now use.
- 529f8d2: Static files are tagged by their content on every self-hosting entry: `servePublicDir` (the Bun entry and `nifra dev`), `@nifrajs/node`'s `static` reader and the generated Deno entry. Each sends a strong `ETag` of 128 bits of the file's SHA-256, the same for the same bytes on every instance and runtime. A replacement that keeps a file's size and modification time (`cp -p`, `rsync -a`, tar, a container image layer, SOURCE_DATE_EPOCH, the Nix store's 1 s) is no longer answered with a `304` for the old copy, and a resumed download is no longer spliced from two versions. The Node reader's `"<mtime>-<size>"` tag is gone; the Bun and Deno entries send a tag for the first time.
  
  - A tag is remembered per process for the file version it was read from (device, inode, size, mtime and ctime), so a known file costs no extra read. The first request for a file reads it once, and a file within the buffered size is then served from those bytes. Concurrent first requests share one read. A file changed in the last 2 s is read again until its ctime settles. A file over 256 MiB (`CONTENT_TAG_MAX`) is tagged by that identity instead: still strong, but different on each instance.
  - `Last-Modified` is sent only while the file's mtime is the time of its own last change (within 1 s of its ctime). A file whose mtime a copy or build set, such as every file in a container image, is sent without it, so `If-Modified-Since` cannot validate it.
  - An `If-Range` date no longer keeps a range for a file with a strong tag; a client resumes by the tag. On Node a configured strong `ETag` likewise sends the whole file for a date, while a configured weak one still lets a configured `Last-Modified` resume by its exact date.
  - `@nifrajs/core/static-file` exports `contentTags`, `CONTENT_TAG_MAX`, `lastModifiedOf` and `isNotModified`, the `If-None-Match` and `If-Modified-Since` check all three readers share. `ifRangeAllowsPartial` now takes the file's tag.

### Patch Changes

- 01b97ec: A server no longer reads `process.env.NODE_ENV` on every request. The development check for order-scoped hooks that cover no route still runs on each server's first request. Once every server in the process has run it (or called `listen()`), and always in production, a request skips it with one integer compare. On Node, reading `process.env` is a native call of about 130 ns, so an app that runs core without a bundler replacing `NODE_ENV` (a plain `node server.js` install) paid it on every request. Builds made with `nifra build` already replaced it and are unchanged.
- ff66db6: `parseByteRange` from `@nifrajs/core/range` answers a single `bytes=<first>-<last>` range with one scan of the header, about 5x faster on Node and 4x on Bun. Every answer is unchanged. Range sets, spaces around `=` and anything else still go through the full parser. `@nifrajs/node`'s `static` reader runs the same parser.

## 5.3.0

### Minor Changes

- 7ab9692: A route answering `status(code, body)` with a code typed as plain `number` now types the client's `data` as that body; it was `unknown`. A code typed as a literal union (`200 | 409`) still splits into one arm per code. A plain return beside `status(200, body)` now types the 200 arm as either body; the two used to be intersected.

### Patch Changes

- 808bac8: A response body refused by its `content-length` alone is now cancelled. `readBoundedBytes` (behind the typed client's `maxDecodedBytes` and `decodeTransportResponse`) and the `jwks()` key fetch threw on an oversized declared length without touching the body, which left the stream, and its connection, open until the sender gave up.
- d4bae56: `server({ maxBodyBytes })` from `@nifrajs/edge` refuses a `maxBodyBytes` that is not a non-negative safe integer at construction, with the same `RangeError` the full `@nifrajs/core` server throws. A `NaN` (an invalid numeric environment value, for example) compared false against every body length, so the edge server accepted bodies of any size.
- 007060d: An in-process client reads a handler's streamed body under `maxDecodedBytes`, cancelling it once past the cap, as a network client does. It used to read every in-process body whole and check the size afterwards, which is safe for a body the app serialized but let a route returning its own `ReadableStream` buffer without limit before the check. A body the framework serialized keeps the whole-read lane: core records it when an in-process client exists (`hasResidentBody` from `@nifrajs/core/mount`).
- 190ab39: A raw request target with a character a URL parser percent-encodes in a path (`"`, `<`, `>`, `^`, `` ` ``, `{`, `}`, a control, space or non-ASCII) now routes the same on every runtime. Bun and workerd route the parsed path, so `GET /vault<tag>` reached a route registered as `/vault%3Ctag%3E` there, while Node, Deno and Bun's native route table matched the raw text and could pick a broader `/:id` route with different guards. Node and Deno now encode such a target before anything reads it, and Bun's native table hands a param holding one of those characters to the portable router.
- 7cf8df3: `ws.subscribe(topic)` on a closing or closed socket is now a no-op. Close drops a connection's topics, so an async handler that subscribed after the close (an `open` or `message` resuming late) left the dead socket in the in-process registry for good, where every `app.publish` kept sending to it.
- c98049d: No behavior change: the character classes that decide which characters a parsed request path keeps as written now list each character instead of using the ranges `#-;` and `?-]`. They match the same set.
- 74ec04f: On Bun's `listen()`, a raw `#` in the request target no longer picks a route the parsed URL does not. Bun's native route table read `#` and everything after it as path, so `GET /admin/..#/users/42/delete` ran a `/admin/:org/users/:userId/delete` handler while `c.req.url` and `app.fetch` saw `/`, and a guard that checks the URL path let it through. A param holding `#` now goes to the portable router, which routes the path the URL ends with (`/` here), as Node, Deno and `app.fetch` already did. A sent `%23` routes as before.
- 288ceca: On Deno, a request whose `Host` header is not an authority (a reg-name or IP literal with an optional port) is refused with `400 {"ok":false,"error":"invalid_host"}` before routing, as Node already refuses it. Deno builds `Request.url` by appending the target to the Host as received, so `GET /public` with `Host: x/admin#` was routed to `/admin`, and `c.req.url` carried the spoofed path. Reading the header costs a bare route on Deno about 4% of its throughput; a route that reads any header already paid it.
- 0f31edf: A raw `^` in a request path now routes as `%5E` on Deno too, as it already did on Bun, Node and workerd. Deno's URL parser keeps a `^` in a path as written, so `GET /vault/^` reached `/vault/:id` there and the static `/vault/%5E` everywhere else. The cross-runtime request-target matrix gains the case.
- 4877137: No behavior change: a resolved request path encodes `^` with one unconditional replace, which costs fewer bytes in every server bundle.
- b2ec456: An idempotent route's response refused by its `content-length` alone now has its body cancelled. The lane replaces it with a 507 and never reads it, so a streaming handler or a proxied upstream stayed open; a response refused while it streams was already cancelled.
- 365ba87: A tool call whose executor throws or rejects now keeps its idempotency key: a retry with the same key answers `idempotency_duplicate` instead of running the executor again. The key was released on a throw, so an executor that committed its effect and then failed (a lost response, an error after the write) ran that effect a second time on retry. Pre-execution refusals (budget, cancellation before the call) and dry runs still release the key. To retry a failure known to have committed nothing, use a new key.

## 5.2.1

No changes in this release.

## 5.2.0

### Minor Changes

- 1f3ff32: A closed request-header schema (`headers: t.object({...})`) validates only the header names it declares, each read case-insensitively and keyed as declared. Every client sends headers a route never declares (`host`, `user-agent`, `accept`), so such a schema used to answer every over-the-wire request with a 422; it now matches the OpenAPI document, which lists one `in: header` parameter per declared name. Open schemas, and schemas that do not expose their JSON Schema, still receive every header. `declaredHeaderNames` is exported from `@nifrajs/core/reflection`.
  
  `t.headers({...})` is the open header-slot schema: every header arrives with its name lower-cased, and declared `t.integer()` / `t.number()` / `t.boolean()` fields are coerced from text. It refuses an upper-case name.
  
  `runAdversarialContract` sends the headers real clients send (`accept`, `accept-encoding`, `accept-language`, `user-agent`), validates a header witness the way the route's slot does, and names the refused fields when a witness is rejected or a valid witness is answered with a validation 422.
- cdff19d: `responseContract(mode, { extra: "strip" })` projects a union whose object branches all require one key holding literals no two branches share (`ok: true` / `ok: false`, `kind: "a"` / `kind: "b"`): each value is projected onto the branch its tag names. A union with one object branch and one array branch projects both. Unions where more than one branch could accept a value are still left to the validator.
  
  `responseContract("enforce", { logStripped: true })` logs the names of the fields that never reached the wire, whether `extra: "strip"` or a stripping validator dropped them: nested fields as `user.email`, array items as `items[].cost`, once per route for each distinct set of names. Values are never logged.
- 000b4cb: `nifra check` reports NF-C043, a warning, for a `merge()` whose server authenticates none of its routes while the server it is merged into authenticates its own with `authenticate()` or an auth plugin that records `authenticated` for the routes after it. A merged route keeps the hooks of the server that declared it, so that authentication never runs for it. A merged server that authenticates any route of its own is not reported. `// nifra-expect NF-C043: <reason>` on the merge line accepts a module that is public on purpose. The rule reads the app `nifra.assurance.ts` loads.
  
  `@nifrajs/core/reflection` exports `reflectMergeAuthGaps(app)`, the record behind the rule, collected by a development load.
- c5455fb: `responseContract(mode, { onReport })` calls a hook for every response the contract reports on, for a metric or an alert. The kinds are `violation` (enforce mode, a 500 went out instead), `warn` (warn mode, sent anyway) and `stripped` (enforce mode, sent without some fields). Each report carries the route's method and its registered pattern (`/users/:id`), the field names where they apply, and the message the log line carries. Values are never passed. A hook that throws, rejects or is not a function is logged once and changes no response. Logging is unchanged. An app that installs the plugin carries about 0.3 KB more gzipped; the kernel carries nothing.
- 6082ba5: Capability provenance now also starts from the module that registered each route. While the CLI loads `nifra.assurance.ts`, a development load records the `file:line:col` of each route registration through every `group()` and `merge()`, and `reflectRouteSites()` from `@nifrajs/core/reflection` returns it. The walk adds that module to the ones the static text scan finds, so a route with a computed path, or on a server a helper builds, is covered without `provenance.routeModules`. Recording happens only with `NIFRA_ROUTE_SITES=1` outside production, and a production build carries none of it. The sites stay out of `reflectRoutes()`, so no absolute path reaches a written artifact.
- fd58beb: The unused order-scoped hook check (`unusedScopedHooks`) now reports three more silent gaps, in development and test only:
  
  - A hook followed only by `merge()` calls. A merged route keeps the hooks of the server that declared it, so `app.use(session).merge(users)` ran `session` on none of the merged routes and was never reported, because the merged routes counted as routes declared after the hook. The report marks such a hook "only merge()d routes follow it".
  - `authenticate()`, which the check did not record at all.
  - `responseContract()` or `effectLedger()` installed after routes it would have covered: a route declaring a response, or capabilities, registered or merged before the install. Both are decided per route at registration, so those routes ran without them. The report names up to five of them.
  
  With `unusedScopedHooks: "error"` each of these now throws `UNUSED_SCOPED_HOOKS` at the first request or `listen()`, as a dead `derive()` already did. A production build drops the check.
- ed13e36: `nifra upgrade` carries a 5.1.0 recipe, so an upgrade across 5.1.0 prints what can change for an app: merged routes recompiled under the parent's response contract and effect ledger, cross-site form posts refused with `403`, and `clientIp.trustedHops` with no socket peer. `nifra upgrade --list` prints the notes of every release after the version the project declares, and `--json` carries `installed` and every version's `notes`.
  
  `reflectHooks` (and so `nifra routes --hooks`, and the hook-scope diff `nifra upgrade` saves) lists the runtimes a route resolved at registration beside its hooks: `responseContract` named by its mode, `effectLedger` and `idempotency`, each with the site `route`. A merged route that gains a parent's contract on upgrade now shows up in `nifra routes --hooks --since`.
  
  The release gate fails a minor or major release that has no upgrade recipe of its own.

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.
- 4bb8e52: The `mountFetch()` reference says what the WebSockets guide already did: a mounted fetch handler carries HTTP only, so a WebSocket upgrade under its prefix reaches it as an ordinary request. Serve those sockets with `app.ws()` routes or a mounted child app.
- 5edd0ba: `nifra upgrade` stops before writing anything when a `link:` or `file:` dependency outside the project installs its own `@nifrajs/*` at a version other than the target. Its imports resolve from its own `node_modules`, so after the upgrade a `server()` it builds could no longer be merged into the app, and that only failed at the first `merge()`. The refusal names each linked repository, its versions and the commands that upgrade it; `--allow-linked-skew` upgrades the project anyway. A dry run prints the plan with the same blocker and exits non-zero. A linked copy that resolves back into the project follows its install and does not count.
  
  `merge()` given a server from another loaded copy of `@nifrajs/core` names every copy in its error, this one first, with the version of each copy that has built a `server()`, and says how to collapse them. With one copy loaded the message is unchanged. Copies older than this release are named by path alone, and a production build keeps the short message.
- ea25a61: The single-copy registrar reports the packages a linked tree skews together in one warning: both `node_modules` folders, both versions, the package list and the fix. A linked repository on another release skews every declared package at once, and each process (every CLI command included) printed one near-identical block per package. A single skewed package keeps its own report, and strict mode throws the combined text.
- 4ba2cf2: An `authenticate()` stage that throws, or returns anything but `authenticated(principal)` or `rejected(...)`, still answers 503 `{ ok: false, error: "auth_unavailable" }`, and its cause now goes where a handler's error goes: to `onError`, whose response replaces the 503, and when no hook answers, to the logger as `unhandled request error`. Before, the cause was dropped, so a database outage during authentication left only a 503 in the access log. A malformed decision is reported as a `TypeError` naming the stage. A stage that throws a `Response` or `status(...)`, such as `requirePrincipal`'s 401 or redirect, now has it sent as thrown, as from a handler, instead of a 503. `authed()` from `@nifrajs/better-auth` no longer catches provider failures itself, so they are reported the same way.

## 5.1.0

### Minor Changes

- b276c67: `responseContract("enforce", { extra: "strip" })` drops the fields a `t` schema does not declare before validating, instead of failing the response: a schema exposing its JSON Schema as `jsonSchema` lists its declared keys, so the payload is projected onto them, nested objects, arrays and records included; a closed record (`t.record(v, { additionalProperties: false })`) keeps every key its pattern admits. A union is projected only when exactly one branch can hold an object. The default, `extra: "reject"`, is unchanged: a closed `t.object` still turns an extra field into a 500 whose log names the field. In `"warn"` mode the option makes the log name the fields enforcement would drop. The security guide's example claimed the stripped output for plain `"enforce"`; it now shows all three outcomes.
  
  `merge()` now recompiles a merged route under the response contract and effect ledger the parent installed before the merge, when the route declares a response (or capabilities) and its own server installed neither. `group()` routes already inherited both, so the same `.use()` used to enforce a grouped route and let its merged twin leak. A route that resolved its own contract or ledger keeps it. This can change a response: a merged route whose payload carries fields its closed `t.object` does not declare now answers 500 under a parent's `responseContract("enforce")`, as a grouped one already did. The `merge()` JSDoc and the plugins guide list what a parent's `.use()` covers for each.
  
  Route assurance policies gain a `hasResponse` selector (routes declaring a success `response` schema) and `baseline` rules, checked on every route they match in addition to the first-match rule that owns it. "Every route that declares a response enforces it" is one baseline entry: `{ name: "response-contract", match: { hasResponse: true }, require: [NIFRA_ASSURANCE.RESPONSE_CONTRACT] }`. A baseline rule does not classify a route, and its name shares the `rules` namespace.
  
  `RouteCapabilityEvidence` carries an optional `uncoveredReason`, appended to the `provenance-uncovered` finding.
- 0b68be9: A body-schema route now refuses a urlencoded, multipart or `text/plain` body whose `Origin` names another site, with `403 { ok: false, error: "forbidden_origin" }`, before the body is read. A body-schema route reads urlencoded as well as JSON, and a form on any site can post urlencoded with the visitor's cookies and no preflight, so a route written for JSON took cross-site form posts. The JSON agent, A2A and AG-UI mounts had the same opening. Same-origin posts, requests without an `Origin` such as server-to-server calls, and `Origin: null` with `Sec-Fetch-Site: same-origin` (a form under `Referrer-Policy: no-referrer`) still pass. JSON bodies are unchanged: a browser preflights them, so CORS decides.
  
  A frontend on another origin that posts forms or `FormData` to the API, or an identity provider's `form_post` callback, now needs its origin in the new `formOrigins` server option: an array of exact origins, or a function that receives the `Origin`. `@nifrajs/edge` takes the same option. `isSameOriginForm` is exported next to `isSameOriginRequest`, which now accepts anything with a `url`.

### Patch Changes

- 2a0a5d3: The single-copy resolver and the build's duplicate-copy scan treat a `file:` dependency Bun installs as a folder of linked files the way they treat a linked package. Before, only a symlinked package directory counted, so the second React that such a package's own `node_modules` held went unredirected and unreported by `nifra check`.
- 72e1b4b: The single-copy resolver lets Bun resolve a declared package itself when Bun's own `node_modules` lookup from the importing file already reaches the app's copy. Before, it returned a path for every declared import, and Bun drops a package's `sideEffects: false` pruning for a path a plugin returns. A browser import of one helper from a package entry that also re-exports server modules then pulled in all of them. With `"singleCopy": ["@nifrajs/*"]` (or `true`), `import { canonical } from "@nifrajs/web"` in browser code made `nifra dev` refuse `node:fs`, `node:path` and `node:stream`. Imports that would reach another copy are still redirected to the app's.
- 0fb2d25: `clientIp: { trustedHops: n }` reads the caller from the same `X-Forwarded-For` entry whether or not the adapter observed a socket peer. With no peer (Workers and edge handlers, Bun on a unix socket, a Node socket already closed) it took the entry one place to the left, which the client itself wrote, so `c.clientIp` and everything keyed on it could be forged. With no peer, `trustedHops: 0` is now `undefined` rather than the rightmost header entry.
- ed6bb22: `redirect()` and the auth guards' `redirectTo` refuse a path whose dot segments resolve it to `//host`, such as `/.//evil.example/x` or `/a/..//evil.example/x` (`isSameOriginPath` is false for them). A redirect answering a client navigation or a JS-enhanced form submit no longer hands the router such a path either: a same-origin target whose path starts with `//` rides `x-nifra-redirect` as an absolute URL, so the browser stays on this origin instead of reading the path as a protocol-relative URL to another host.
- 36f1db9: Signed cookies, and the `@nifrajs/auth` sessions built on them, import each secret's HMAC key once instead of on every sign and verify. A verify measured about 16% faster on Bun (one run). Up to 64 secrets are kept, and the list starts over past that.
- 2e1c425: The `protoPoisoning` option's documentation now matches what it does: every guarded JSON body pays one pass over its parsed object nodes, and `"ignore"` skips it. It used to promise that clean payloads paid only a text pre-scan, which the guard has not done since it began walking the parsed value.
- ef82971: Decoding transport data now refuses a `bigint` longer than 4,096 decimal digits with `WireDecodeError`. Parsing a long digit string costs more than linear time: a 900 KB token took about 60 ms, and the 16 MiB byte budget allowed far longer. It is reachable from any request body the transport codec decodes. `WireDecodeLimits.maxBigIntDigits` raises or lowers the limit.
- 0b13a46: On Bun, a mounted app's `wsMaxPayloadBytes` now holds for its own sockets. Before, `listen()` applied only the parent's cap: a child that declared 16 bytes still received a 5000-byte message, and a child that declared more than the parent had its messages cut off at the parent's cap. The listener's frame limit is now the largest cap among the parent and its mounted apps, and a socket whose app declares less closes with `1009` when a message exceeds it.
- 5ab361c: Checking `wsMaxPayloadBytes` on Deno, and on runtimes wired through `attachWebSocket` (Cloudflare Workers), no longer UTF-8 encodes every text message to measure it: the size is counted in place, and a message whose length alone settles the answer is not scanned at all. Before, each capped text message was copied once just to be measured. The `@nifrajs/deno` docs now state the limit of that check: `Deno.upgradeWebSocket` takes no size limit, so Deno receives each message whole (up to its own 64 MiB on Deno 2.9) before the cap closes the socket with `1009`.
- 7c8b345: A WebSocket route with `validateSend: true` now checks its outbound frames against `sendSchema` on Node and Deno too, as it already did on Bun: a frame the schema refuses is dropped before it reaches the client and reported to the route's `error()`. Before, `@nifrajs/node` and `@nifrajs/deno` sent every frame unchecked. The upgrade outcome a nifra app hands an adapter now carries a `sender` that adapters wiring their own sockets build `ws.send` with.

## 5.0.0

### Major Changes

- 0aed425: Required `basicAuth`, `bearer`, `apiKey` and `jwt` refuse in the `authenticate()` stage: before the body is read or validated and before any `derive` or `beforeHandle`. An unauthenticated request gets the 401 and its challenge, never a 413 or a 422, on every route shape, lane and WebSocket handshake. With valid credentials an invalid body is still a 422. `optional: true` never refuses and keeps validation first. A `verify` that throws in required mode is a 503. A rate limiter written as a `beforeHandle` behind these guards no longer sees refused requests; `rateLimit()` runs in `onRequest` and still counts them.

  The `authenticate()` input adds `params`, the raw `search`, the parsed and frozen `query` (the parser `c.query` uses; a repeated key is an array) and the `request` (its body must not be read). The query is for short-lived, single-use tickets, such as one for a WebSocket handshake.

  Project evidence and reflection keep a route's chosen `validationOrder`.

  `nifra check` reports a route that claims runtime authentication, declares an input schema and authenticates in a hook that runs after validation (NF-S008, warning). It reads the backend the contract-lock check loads, so it runs when `contracts.lock.json` exists. Fix it with `authenticate()`, or with `validationOrder: "auth-before-validation"` on the route.

  The dev feed (`nifra_logs`, `nifra_errors`, request traces and the persisted log) records a query's keys and never its values.

- a5963cb: An order-scoped hook (`derive`, `decorate`, `beforeHandle`, `afterHandle`, `around`, `aroundCapability`, `onError`) added to a `createWebApp` app after it returns now throws a `FrameworkError` with code `HOOK_AFTER_PAGES` outside production, naming the call site. Every page copies its hook chain when it is declared, so such a hook never ran on a page. 4.x accepted it without a word. Apply it in `createWebApp({ use })`, or inside `app.group(prefix, ...)` to scope it to the routes declared there. Global hooks (`onRequest`, `onResponse`), routes, groups and re-applying a named plugin that `use` already applied stay allowed.
- 4064f36: A `Response` a handler or hook returns or throws gets the request's `c.set.headers` it does not already carry, as well as its queued cookies, on every lane. A guard's `cache-control: no-store` now reaches a handler-built `Response`. The `Response`'s own headers win. `content-type`, `content-length`, `content-encoding`, `content-range` and `transfer-encoding` come from it alone, and `c.set.status` does not change its status. A `Response` that answers many requests is copied first, so one request's headers never reach another. A 101 upgrade and `Response.error()` take no headers. Mounted apps and `onRequest` responses are unchanged.
- 1290c6d: A WebSocket handshake runs the route chain an HTTP `GET` registered at the same point runs: the `authenticate()` stages, `derive`s and `beforeHandle`s added before `app.ws()`, then `upgrade()`. Auth middleware such as `basicAuth`, `bearer`, `apiKey`, `jwt` and `authed()` guards the sockets registered after it, and a guard refuses the handshake with the response it would send an HTTP request. `upgrade(c)` sees, typed, what the guards derived and the app's decorations. To keep a socket public, register it before the guard.

  `upgrade()` may reject with `status(...)` as well as a `Response`. A thrown `Response` rejects the handshake with that response; any other throw goes to the route's `onError` hooks, then a flat 500. The guards share the upgrade timeout.

  In development, a `derive`, `decorate`, `beforeHandle` or `onError` followed only by WebSocket routes is no longer reported as applying to no route.

### Minor Changes

- eaf030b: The server records each request an authentication stage accepts, and `isAuthenticatedRequest(req)` from `@nifrajs/core/server` answers for the request response hooks receive, on every runtime and after an `onRequest` hook replaces the request. `markAuthenticatedRequest(req)` records a request an integration verified outside a stage; the optional `bearer`, `apiKey`, `jwt` and `basicAuth` guards call it. `cache()` treats a response to such a request as private, so it is stored only when the response is explicitly `public` or carries `s-maxage`, whatever header carried the credential, including an `apiKey({ header })` outside `authenticatedHeaders`.
- 4199ff3: The adversarial contract laboratory witnesses and mutates declared `params` and `headers`. A `t` schema synthesizes them, the witness's `params` and `headers` override, and each is validated before any case runs, so a body or query case is rejected by the input it mutates rather than by a placeholder param or a missing header. An opaque params or headers schema without a witness is a `NO_WITNESS` gap; placeholders no longer stand in for it.

  The laboratory never invents credentials: `authorization`, `proxy-authorization`, `cookie`, `x-api-key`, and names ending in `-key` or containing `token`, `secret` or `signature` come from the witness and `prepareRequest` only and are never mutated, and runtime-owned headers are never set. A schema that requires a credential the witness lacks is a `NO_WITNESS` gap naming it. Cookies are never synthesized: a route with a `cookies` schema needs `headers.cookie` in its witness, else a `cookies` gap. A params or header field typed as bare text is not a `NO_REJECTED_MUTATION` gap. `ContractTarget` adds `"headers"`, `"cookies"` and `"params"`.

  `autoReflectJsonSchema` resolves zod from the project directory first, then from `@nifrajs/mock`. `explainAutoReflectJsonSchema` says why a zod schema stayed opaque (zod not resolvable, older than 4, or its converter threw), and a laboratory gap for such a schema carries the reason.

- 90d9ee6: `securityBaseline()` treats a route under a custom method, such as `PURGE` registered with `method()`, as a mutation. It used to match no rule, so an authenticated custom-method route was never asked to prove CSRF. Every method but GET, HEAD and OPTIONS is now held to the mutation rules; WebSocket routes are still not. Assurance rules gain an `exceptMethods` selector for this ("every method but these"), evidence declarations gain `exceptMethods` and may name custom methods in `methods`, and `@nifrajs/core/methods` exports `isRegistrableMethod`.
- d91fd44: `@nifrajs/edge` holds a handler's own reads of `c.request` to `maxBodyBytes` on a route with no body schema, as the full server does for `c.req`. A body past the cap, or a declared Content-Length over it, makes the read throw a `413` response; a malformed Content-Length throws a `400`. Before, such a route read the whole body whatever its size. The cap is built only when the handler first touches `c.request`. `@nifrajs/core/edge-kit` exports the helper, `capBodyBytes(request, maxBytes)`.
- 1a6616f: `reflectHooks(server)` from `@nifrajs/core/reflection` reports, for every route and for each prefix's unmatched paths, the hooks that run in order: their kind, the plugin or function name, and the site that registered them (`app`, `group <prefix>`, `merge #n`, `mount <path>`). Static `responseHeaders()` declarations appear with their header names. Origins are recorded only outside production builds; a production report sets `complete: false`.

  `nifra routes --hooks [--json]` prints that report, and `--since <file>` prints only what runs differently from a saved one. `nifra upgrade --write` saves the report to `.nifra/hooks-before-upgrade.json` before it edits anything and prints the hook-scope diff (`--no-hooks` skips it). `nifra check --json` includes the report as `hooks` when `nifra.assurance.ts` names a `source`.

- 846e2f6: `invariants` in `nifra.assurance.ts` accepts the L4 runner's fixture options - `witnesses`, `prepareRequest`, `isRejected`, `include` and `maxMutationsPerInput` - and `nifra levels` and the `nifra_levels` MCP tool pass them to every L4 run. `invariants.setup` provisions a throwaway target only when L4 runs: it is called once, before the first L4 request and never when the config is imported, and the `teardown` it returns runs after the run, a failing one included. A config needs an `executor`, a `setup`, or both. The contract witness and case-context types now live in `@nifrajs/core/assurance`; `@nifrajs/testing` re-exports them unchanged.
- fc0284a: Add opt-in server components across React, Vue, Svelte, Solid and Preact. Closed schemas project public props, owner GET admission and read capabilities govern every refresh, and private responses bypass shared caches. React uses native Flight; Vue, Svelte, Solid and Preact preserve native island state and owned ranges.

  Add coordinated Vite builds and development generations, guarded component references, generated Bun/Node/Deno/Workers/Pages/Vercel outputs, typed outlets, router and server-function refresh integration, and release certification for browsers, packaged consumers, resource limits and performance. Existing applications retain their default rendering pipeline.

  Reuse registered Web middleware continuations across requests while retaining request-local state.

- 9f58295: An opaque mount can declare the routes it serves: `opaque: { reason, routes: [{ method, path, capabilities }] }` on `mount()`, `mountFetch()` and a `createWebApp` `mounts` entry. Capability assurance reports those routes with `analysis: "declared"` beside the known gap, checks their capabilities against the policy (an unknown id, or a domain write on a safe method, fails), and records them in the lockfile. `reflectMounts` returns them, project evidence carries them, the `nifra context` index lists them, and an adversarial contract run notes them as having no contract to test. A malformed declaration or a path outside the mount stops the analysis with an error that names it. A mount without a reason fails as before.
- 7a165de: A Response returned to more than one request no longer carries one request's headers to another. A Response without a body (a module-level `new Response(null, { status: 204 })`, a kept redirect) can be sent any number of times, so the cookies a handler queues with `c.set.cookie`, the app's `responseHeaders`, and the headers written by `onResponse` hooks, response observers and response middleware go on a copy made for the request; the Response the handler returned stays as it was built. A Response with a body can be sent once: returning it again answers `500` with `{"ok":false,"error":"internal_error"}` and none of the headers written for the earlier request. On `@nifrajs/node`, a response whose body cannot be written is answered with a `500` that carries none of the headers set for it.

  `writableResponse(response, request?)`, exported from `@nifrajs/core/server`, returns the Response a request may write headers on: the response itself when it has a body and writable headers, otherwise a copy. Pass the request and a copy already made for it is reused by its later writers. `toResponse`, exported from `@nifrajs/core/edge-kit`, takes the same optional last argument: the copies and body-less responses it builds are then reused by that request's later writers instead of being copied again. A Response the handler returned is never treated as the request's own.

  `renderResult(result)`, exported from `@nifrajs/core/edge-kit`, renders a framework `ResponseResult` exactly as `toResponse` does without taking a handler's `Response`. `@nifrajs/edge` renders its rejections with it; responses are unchanged and the bundle is smaller.

- 48aad8c: One `resume` or `compensate` call owns a saga at a time. It claims the saga with a lease that every transition renews (`createSagaEngine({ leaseMs })`, default 5 minutes) and releases it when it returns or throws. A second call while the lease is live throws `SagaConcurrencyError` and changes nothing; a call that died is taken over once its lease lapses, and a step it left executing goes to manual review as before. A call that loses a write to another one stops without compensating, and a step whose record is gone is never written back. `SagaRecord` gains the optional `owner` and `leaseUntil` fields; stored records without them load unchanged.
- 41050ed: `app.sse()` registers a POST stream when its schema declares a `body`: the body validates as on any POST, the handler reads `c.body`, and the typed client's `.subscribe(onEvent, { body })` sends it, typed from the body schema. A chat stream that posts its prompt no longer needs a hand-written `fetch`. A POST stream does not reconnect unless `reconnect: true` is passed, since a reconnect sends the body again; a GET stream keeps reconnecting by default.

  `.subscribe()` now runs the client's `onRequest` hook before each connect, as every other request does, so a refreshed auth token reaches the stream.

- fc837cb: `sse()` and `.sse()` routes drop a client that stops reading. Once a client has `maxBufferedBytes` of events unread (a new `SSEInit` option, default 1 MiB), `stream.signal` aborts with `sse_client_too_slow`, the queued frames are released, and later sends are no-ops. Before, every `send()` queued in memory until the client read it or disconnected. A producer that sends a burst larger than 1 MiB before the client can read raises the option; `Infinity` turns the limit off.
- 9b1acc9: The Vite dev server, `buildClientVite` and `buildServerVite` apply the `package.json` single-copy declaration (`"nifra": { "singleCopy": [...] }`): each declared package, and each package installed under a declared `@scope/*`, joins `resolve.dedupe`, so a linked package with its own copy loads the app's copy, as the Bun build does. `singleCopyPackageNames(cwd)` from `@nifrajs/core/single-copy` returns that list.
- 740109f: `verifyWebhook` accepts `encoding: "base64url"` for providers that sign in the URL-safe alphabet. Padded and unpadded signatures verify; any character outside the alphabet, misplaced padding or an impossible length is refused as `malformed_signature`. Verification stays constant-time.
- e0a25fe: `app.ws(path, { capabilities })` declares the capability ids a socket's code may reach, as an HTTP route's `capabilities` does. Reflection lists them on the `"WS"` route, and `nifra capabilities check` covers sockets: it finds each `.ws("/path", ...)` registration, compares the declaration with the effects reachable from that module, and reports an undeclared reach. A write whose definition needs request idempotency fails on a socket, which has no request idempotency. The handshake context carries the guard, so a runtime capability beacon in `upgrade()` fails closed on an undeclared capability.
- 3630b6e: `reflectRoutes()` lists each WebSocket route under the pseudo-method `"WS"`, after the HTTP routes, with the evidence its handshake enforces: `nifra.authenticated` from the auth guards registered before it and `nifra.rate-limited` from the app's request hooks. A socket never claims evidence whose enforcement its message handlers bypass. Route assurance therefore classifies every socket, and an assurance rule selects sockets with `methods: ["WS"]`; a policy whose rules name only HTTP methods reports each socket as `unclassified-route`.

### Patch Changes

- a0a02f4: After an async `authenticate` stage, a `derive` or handler that throws synchronously now reaches `onError`. The rest of the route ran inside the stage's promise callback, so the throw rejected the request instead. `app.fetch` rejected, `toFetchHandler` rejected, and `Bun.serve` answered its own 500 without calling `onError` or the logger.
- 7de0397: A loader, action or render failure that an `_error` page answers is written to the server's `logger` as `unhandled request error`, with the request line and the detail `errorLogDetail` allows, the same entry an error with no boundary gets. A soft-navigation data request that a boundary answers with a 500 is logged the same way. Control flow such as a thrown `redirect()` is not logged. `@nifrajs/core/edge-kit` exports `emitRequestErrorLog` and `ErrorLogDetail`, the function the server itself logs through.
- 364a234: A streamed request body that passes its byte cap fails with 413 at once, even when the app took a `clone()` it never reads. Before, the rejection waited until the clone was read or cancelled.
- c06cba5: `server({ clientIp: { trustedHops } })` refuses a hop count that could never resolve a caller. A negative, fractional or non-number `trustedHops`, or a declaration with neither `trustedHops` nor `header`, used to be accepted, and `c.clientIp` was then `undefined` on every request. It now throws when the server is created.
- f4d3852: An owned effect whose `errorCode` or `failurePhase` mapper throws or returns an invalid value is still settled when it fails. The validation error used to be thrown before the `failed` transition and the lifecycle event, so the durable record stayed unfinished until reconciliation found it. The effect now settles with the default code and phase, and the validation error is thrown after.
- 4a82ae0: The email pattern in `commonSecretPatterns` scans a long run of address characters once. A logged value like `a.a.a.` repeated restarted the match at every letter, so 64 KB of it took most of a second to redact. It now starts a match only where such a run starts, and redacts the same addresses (plus a leading `+` or `.` that used to be left in front of one).
- 0ff867a: An idempotency `namespace` resolver receives the request's method, URL and headers, as its type says, instead of a full clone of the request. A resolver that read the clone's body could read past the route's body limit, and the clone kept a copy of the body alive. The resolver no longer gets a body at all.
- e7391bf: `merge()` refuses a server that holds `mount()`s or `mountFetch()`es, as it already refused one with WebSocket routes, with a `RouteConfigError` that says to add them on the parent. It used to fold in the server's routes and drop its mounts without a word, so every request under a mount prefix answered `404`.
- 0b80a59: A mounted app's `onRequest` hooks run once for a WebSocket handshake that its HTTP route answers. Under a `stripPrefix` mount the HTTP answer stripped the prefix into a fresh request, so the child ran its hooks again after the handshake check had already run them, and a rate limiter in the child counted the request twice. The child now gets the same stripped request the check gave it.
- c64db12: With `acceptInboundDeadlines` on, a route Bun's native table serves runs its header-only response hooks (`onResponseHeaders`) on a request that carries no deadline, and answers a render that throws through the app's error path. That lane used to skip the hooks, so the headers they set were missing from those responses.
- 3753104: `toNetlifyHandler()` and `toLambdaHandler()` keep the Host header's origin when the event carries no `rawUrl` (Netlify) or `requestContext.domainName` (API Gateway). A path that starts with `//`, such as `//evil.example/admin`, used to become the request URL's host (`https://evil.example/admin`), so an origin comparison against `request.url` saw the wrong host. It is now the path `//evil.example/admin` on the Host.
- 4b3b1fa: Reconciling the in-memory effect and saga stores, or a store that only implements `list()`, no longer skips records. Their scan cursor was an offset into the matching records, so a page reconciled before the next was read shifted the rest past it: 250 stale effects in pages of 100 reached the handler only 150 times. The cursor is now the last id returned, as with the durable adapters, and these scans return records in id order.
- 3562557: `reflectHooks` (and so `nifra routes --hooks`) finishes on an app that mounts itself, or two servers that mount each other. It used to follow the mount without end and never return. A mount of a server already on the path is now reported once, as that prefix's unmatched entry.
- 53087f3: `responseContract()` now holds every `status(...)` and `c.json(...)` reply to the route's declared schema, not only the one the handler returns. A reply the handler throws, a reply a `derive` or `beforeHandle` hook returns early, and a reply `onError` answers with used to reach the wire unchecked, undeclared fields included. They are now validated like a returned one: `enforce` strips or refuses them, `warn` logs them. If a schema throws while checking an `onError` reply, the request answers 500 instead of running `onError` again. A hand-built `Response` still passes unchecked.
- 2def6c7: A route written with non-ASCII text or a space (`.get("/café")`, `.get("/a b")`) now matches: its literal text is registered as a request spells it, composed to NFC and percent-encoded. Such a route used to answer 404 for every request.
- b5b5bc3: The single-copy runtime plugin hands back a linked copy's file that has no counterpart in the app's copy with the loader its extension names. It always used the `js` loader, so a TypeScript or JSX source file (`.ts`, `.mts`, `.cts`, `.tsx`, `.jsx`) in a linked package failed to parse instead of loading from the linked copy.
- 22e1777: `executeTool` resolves with the call's own result when the idempotency store's `abandon()` throws. A store that failed while releasing a reservation (after a budget refusal, a cancellation, a dry run or an executor that threw) used to make `executeTool` reject with the store's error instead. The key then stays reserved until its lease lapses.
- 3a483cd: `toolHttpResult` and `createToolHttpHandler` answer an idempotency refusal as the HTTP idempotency lane does: a key already used is `409`, a call still running under the key is `409` with `Retry-After: 1`, and a full idempotency store is `503` with `Retry-After: 1`. All three used to be `500`, which reads as a server fault a client should not retry.
- 35f52c7: `transportCodecs()` documents that it decodes a codec request body before routing, so a route's `bodyLimit` and its `authenticate()` stages run after the decode, and that its `maxBytes` option is the only bound on that work.
- 343cb81: A refused WebSocket handshake carries the app's `responseHeaders()` the way an HTTP answer does. A guard's refusal already did, but the cross-origin 403, a refusal returned by an `onRequest` hook, a malformed-path 400, the upgrade timeout's 503, an internal 500 and a refusal from a mounted child's socket went out without them.
- b13e071: A route whose result cannot be rendered (a `BigInt` in the JSON, a header value with a line break) is now logged and answered `500` on every lane, with `onResponseFinalized` and the app's response headers applied. The fast lanes a route without `onError` takes threw instead: `app.fetch` threw synchronously or rejected, `onResponseFinalized` never ran, and on `listen()` the 500 lacked the headers `responseHeaders()` and `onResponse` add. On the Node-direct lane the request failed instead of answering.
- 077657f: `server({ gracefulSignals: { drainMs } })`, and `serve(app, { signals: { drainMs } })` on Node and Deno, set how long in-flight requests get to finish when SIGTERM or SIGINT stops the server before the stop forces them closed. `true` keeps the 10 second default. `nifra doctor` counts the object form as a graceful lifecycle.
- 05aac0e: `reflectHooks` and `nifra routes --hooks` list each WebSocket route as `WS /path` with the hooks its handshake runs: the request hooks, then the authentication stages, `derive`s, `beforeHandle`s and `onError` declared before it. `nifra upgrade` and `--since` diffs include them.
- 7775c2b: Recheck current route authentication, authorization and prerequisite hooks before idempotent replay,
  without repeating the handler, effect ledger or stored response transformations. Preserve stored
  status, safe headers and the replay marker after admission.

  Enforce typed SSE event limits in UTF-8 bytes before dispatch for complete and fragmented frames,
  with bounded, linear fragment accounting independent of chunk boundaries.

  Bound the in-memory GraphQL pubsub subscriber queue to 1024 events by default. Overloaded subscribers
  detach and fail with `GraphqlPubSubOverflowError`; configure `maxQueuedEvents` or explicit
  `drop-oldest`/`drop-newest` policies when needed. Returning or throwing into an iterator clears queued
  events and ends delivery.

- aadd9fc: A merged group's request hooks now run for an `OPTIONS` request to a path the group serves. A group's hooks were scoped to the method and path of its routes, so a CORS preflight to a merged `POST /items` never reached the group's `cors()` and was answered `405`.
- ea16748: In development, `mount()` refuses an app that leads back to the mounting one without `stripPrefix` (itself, or a chain of mounts whose prefixes overlap) with a `RouteConfigError` coded `MOUNT_CYCLE`. A request under that prefix used to come back to the same app unchanged until the stack overflowed, which ended the process. Production bundles drop the check, as they do the other dev-time diagnostics.
- 5b22f4d: On Node, a hook that throws past `app.fetch` (an `onRequest` hook that reads `new Request(req)`, a mount handler that throws) used to answer `500` with nothing logged anywhere. The error now goes through the app's own `logger`, as Bun's `listen()` logs it, and the README says to copy a hook's request with `req.clone()`.
- 1b94593: `onRequest` hooks can return a `status()` result, typed by `OnRequestResult`, to refuse a request through the normal response path: the body is serialized with its content-type, and declared `responseHeaders` and `onResponse` hooks apply. A WebSocket handshake refused this way answers with the same status and body.
- b9608ac: `runReconciliationWorker` no longer releases its lease while handlers are still running. When one handler in a page failed, the worker rejected at once, so the lease was released while the other handlers kept going. A second worker could then take the lease and handle the same findings at the same time. On a failure the worker now starts no new handlers, waits for the running ones to settle, and only then releases the lease and rethrows the first error.
- b80ce77: `executeTool` no longer releases a tool's idempotency key once its executor has run. A store that throws while completing the call is now treated as one that refused it (`idempotency_capacity`), and an output validator that throws keeps the key reserved, so a retry cannot repeat a side effect that may have committed.
- d0a7d58: A GET carrying `Upgrade: websocket` to a path no WebSocket route takes now runs the `onRequest` hooks once. The handshake check ran them, found no socket route, and the HTTP route that answered ran them again, so a rate limiter or request counter in `onRequest` counted such a request twice. The HTTP route now runs with what the hooks returned during the check, including a rewritten request. This holds on Bun, Node and Deno.

## 4.0.2

## 4.0.1

## 4.0.0

### Minor Changes

- dde125b: feat(core): `bodyParser(schema, { types, parse })` from `@nifrajs/core/body-parser` lets one route
  read a request body in a media type other than JSON, urlencoded, or multipart. `parse` is handed the
  body's bytes and what it returns is validated by `schema`, so the handler sees the same typed body
  whatever format it arrived in. JSON and urlencoded bodies still reach the schema through their own
  lanes, and a route that does not opt in still answers `415`.

  ```ts
  import { bodyParser } from "@nifrajs/core/body-parser";
  import { parse } from "yaml";

  const utf8 = new TextDecoder("utf-8", { fatal: true });

  app.post(
    "/pipelines",
    {
      body: bodyParser(Pipeline, {
        types: ["application/yaml"],
        parse: (bytes) => parse(utf8.decode(bytes), { maxAliasCount: 0 }),
      }),
    },
    (c) => c.body.name
  );
  ```

  - The request's media type is matched in full against `types`: case folded, parameters set aside.
    `parse` also receives `{ mediaType, contentType }`.
  - The body is read under the route's `bodyLimit` before `parse` runs: `413 payload_too_large` over
    it, `400 invalid_content_length` for a length that is not one.
  - A `parse` that throws or rejects answers `400 invalid_body`.
  - The decoded value must be a tree. An object, array, `Map` or `Set` reached twice, which is what an
    alias or a cycle decodes to, answers `400 invalid_body` under every `protoPoisoning` setting.
  - `protoPoisoning` applies to the decoded value: a `__proto__` key, a `constructor` that carries a
    `prototype`, and a plain object whose prototype the decoder replaced are rejected or stripped.
    Instances of a class, such as a `Date` or a `Uint8Array`, pass through as they are.
  - `types` takes full `type/subtype` names and throws a `TypeError` for JSON, urlencoded, multipart,
    and `text/plain`. The first three already have readers; `text/plain` is sent by a browser from any
    site without a preflight.
  - A decoder's own limits (nesting depth, alias expansion) are not covered: configure the decoder you
    pass for untrusted input.

  `bodyParser` and `multipartBody` compose in either order, and two `bodyParser` wraps each read their
  own types; the outer one wins a type both name. `multipartBody` now hands a body that is not
  multipart to a reader the schema already carried instead of answering `415` itself.

  feat(schema): `toOpenAPI` and `toOpenAPIFromEvidence` list each media type a `bodyParser` schema
  reads as its own entry under the operation's `requestBody.content`, in a fixed order, next to the
  JSON or multipart entry. `reflectSchema` reports them as `mediaTypes`, and a project evidence
  snapshot carries them, so a document built from a stored snapshot matches the live one.

- 3b090de: feat(core): a route schema takes `cookies`, validated before the handler like `headers` and `query`.

  ```ts
  import { server } from "@nifrajs/core/server";
  import { t } from "@nifrajs/schema";

  export const app = server().get(
    "/dashboard",
    {
      cookies: t.cookies({
        session: t.string(),
        page: t.optional(t.integer()),
      }),
    },
    (c) => ({ session: c.cookies.session, page: c.cookies.page ?? 1 })
  );
  ```

  The schema checks the cookies parsed from the `Cookie` header (URL-decoded values, the first of a
  repeated name) and its output types `c.cookies`. A request that fails it is a `422`, and
  `onValidationError` receives the kind `"cookies"`; code that lists that parameter's kinds by hand
  needs the new member. `defineContract` operations take `cookies` too. Route reflection, contract
  snapshots and diffs, project evidence and the OpenAPI document carry the schema, and OpenAPI lists
  each declared field as an `in: cookie` parameter.

  `t.cookies` builds the schema for this slot. Like `t.query` it coerces declared number and boolean
  fields from text and lets undeclared cookies through, since a browser sends every cookie the site
  has set.

- 612a296: feat(core): a second copy of `@nifrajs/core` in one process is named when it loads. Two installed
  copies (a linked sibling checkout, a nested install) keep separate request state, so a route from
  one copy's `server()` merged into the other failed per request with an internal TypeError. The
  second copy now prints `[nifra] @nifrajs/core is loaded 2 times` with the path of each copy, and
  `.merge()` throws `merge() requires a server() from this copy of @nifrajs/core` at configuration
  time for a server from another copy or any value that is not a `server()`. `mount()` crosses only
  the fetch boundary and keeps working across copies. A dev server re-evaluating the same file is
  one copy. `nifra check` remains the gate that fails the build on a duplicate install.
- 4af6f39: A group's `use()` of a plugin its parent server already applied throws a `RouteConfigError` with code `PLUGIN_RECONFIGURED` when it passes another instance under the same name - another `cors()` policy, a second `bearer()` verifier - where it used to skip it, so a group no longer appears to apply a configuration that never runs. Passing the parent's own instance is still a no-op, and a plugin the group applies still shares the parent's copy of a plugin it `use()`s itself. Plugins that name each instance, such as `rateLimit()`, `bodyLimit()`, `csrf()` and `securityHeaders()` with its own configuration, already apply inside a group and are unaffected.
- b53d64f: `schema.idempotency` takes `pendingTtlMs`, and `IdempotencyStore` an optional `renew()`. With a store that implements it, as `MemoryIdempotencyStore` does, a key whose handler is still running is held by a lease of `pendingTtlMs` (default 60 seconds, `DEFAULT_IDEMPOTENCY_PENDING_TTL_MS`) that the server renews every third of it until the response is stored, so a key reserved by a process that died frees after the lease instead of after `ttlMs`. `begin()` receives the lease as `pendingTtlMs`. A store without `renew()` keeps a running key reserved for `ttlMs` as before, and declaring `pendingTtlMs` on one is a registration error.
- 9c3d524: Route idempotency (`schema.idempotency`) releases a key when the handler answers 401, 403, 408, 409, 425, or 429 without an owned effect having begun, as it already did for a request refused before the handler. Each of those statuses says the request was not carried out, so a retry under the same key runs again, and callers who are refused no longer keep store entries for the full TTL.

  A response whose body fails while it is being stored no longer leaves its key in progress until the TTL ends. With no owned effect begun the key is released; once one began, the key keeps a terminal 500 that a retry replays.

  `MemoryIdempotencyStore` takes `maxEntriesPerNamespace`. Past it, only that namespace's new keys are refused, so one tenant or principal cannot use up `maxEntries` for the rest.

- 1b2d53a: `replacedRequestOf(request)` returns the request an `onRequest` hook replaced with this one. Response hooks receive the request the route ran with, so a middleware that keyed state on the request its `onRequest` saw can walk back to it. `idempotency()` uses this to keep its claim when a later hook such as `methodOverride()` rewrites the request: a retry replays the stored response instead of answering 409 and then running the handler a second time. `metrics()` uses it to count such requests and to decrement its in-flight gauge for them.
- 2e2d8c0: Tool idempotency gets the same lease as route idempotency. `ToolIdempotencyStore` takes an optional `renew()`, and `MemoryToolIdempotencyStore` implements it. With such a store, `executeTool` reserves the key with a lease of `pendingTtlMs` (default 60 seconds, or the tool's `idempotency.pendingTtlMs`) and renews it every third of that while the tool runs, so a key reserved by a process that died frees after the lease instead of after the store's `ttlMs`. A completed key is kept for `ttlMs` from completion. Stores without `renew()` keep a running key for their own TTL as before.
- 18aa5aa: A request body decoded by `transportCodecs()`, or a WebSocket frame decoded by a route's `transport`, may no longer hold a `RegExp` unless the lane opts in with `acceptRegExp: true`. A pattern from the client is code: one with catastrophic backtracking stalls the event loop the moment anything runs it. A refused body answers the same 400 as an undecodable one, and a refused frame goes to `onInvalidMessage`. Values the server sends are unaffected.
- ff5a779: A static response header a group declares replaces the value its enclosing scopes declared for that name, on the group's routes. A value the route sets itself still wins. `securityHeaders()` takes its configuration into its plugin name, so a group's `use(securityHeaders({ ... }))` with a different configuration applies over the app's on the group's routes, where it was skipped as a repeat; the same configuration applied twice is still a no-op.
- 10bc446: feat(core): `tls` serves HTTPS straight from the process, on Bun, Node and Deno.

  ```ts
  import { readFileSync } from "node:fs";

  const tls = { cert: readFileSync("cert.pem"), key: readFileSync("key.pem") };

  app.listen(443, { tls }); // Bun
  await serve(app, { port: 443, tls }); // @nifrajs/node or @nifrajs/deno
  ```

  `cert` and `key` are PEM, as text or the files' bytes. Requests then arrive with `https:` URLs, and
  WebSocket upgrades use the same port. Bun also takes `passphrase` for an encrypted key. On Node,
  `tls` accepts any `node:tls` server option (`ca` and `requestCert` for client certificates,
  `minVersion`, `SNICallback`), and the request protocol defaults to `https` when it is set. Without
  `tls`, each runtime serves plain HTTP, which is what a proxy or platform that ends TLS expects.

- e8270d9: feat(web): SSR loader, action and boundary calls through `ctx.api` now carry the page request's
  platform identity. A backend reached from a loader sees the visitor's `c.clientIp` (derived under the
  page app's `server.clientIp` trust declaration), `c.env` and `c.waitUntil`, so per-visitor rate limits,
  audit logs and bindings work during SSR. Headers are never copied: a loader call stays anonymous unless
  the loader passes `cookie` or `authorization` itself. `inProcessClient()` / `testClient()` used outside a
  render keep dispatching with no platform.

  New seams in `@nifrajs/core/mount`: `NIFRA_BACKEND_BIND_PLATFORM` (returns a platform-bound view of an
  in-process client) and `NIFRA_PLATFORM_CLIENT_IP_DERIVED` (marks a platform whose `clientIp` an enclosing
  server already derived, so a backend with its own `clientIp` trust keeps it instead of re-reading
  forwarding headers a synthesized request does not carry).

- ff4a062: feat(core): one handler can be registered under several methods, and under a method outside the
  standard seven, with `all()` and `method()` from `@nifrajs/core/methods`:

  ```ts
  import { server } from "@nifrajs/core/server";
  import { all, method } from "@nifrajs/core/methods";

  const app = server()
    // GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS /echo
    .use(all("/echo", (c) => ({ method: c.req.method })))
    .use(method("PURGE", "/cache/:key", (c) => ({ purged: c.params.key })))
    .use(method(["GET", "POST"], "/search", (c) => ({ q: c.query.get("q") })));
  ```

  - Each method is an ordinary route: it is listed by `app.routes()`, takes a schema and hooks, works
    inside `group()`, and throws `DUPLICATE_ROUTE` against a route already registered for the same
    method and path. One call is one registration: if any of its routes is refused, none is added.
  - `all()` is the seven standard methods, not a catch-all. A request with any other method is still a
    `405` with an `Allow` header. `mount()` remains the way to pass every method through.
  - A method name is case-insensitive and registered uppercase. It is a token of letters, digits and
    hyphens that starts with a letter, at most 32 characters. `TRACE`, `CONNECT` and `TRACK` cannot be
    registered; those and any other value throw `INVALID_METHOD`.
  - The standard methods in a call join the typed registry and the typed client. A custom method has
    no typed-client call.
  - An assurance policy's `methods` selector takes standard methods only, so it never matches a
    custom-method route. Classify such a route with a path rule; unmatched, it is reported as
    `unclassified-route`.
  - Whether a custom method reaches the app is up to the runtime's HTTP parser: `PROPFIND`, `REPORT`,
    `PURGE` and `QUERY` arrive on Bun, Node, Deno and workerd, and a token the parser does not know
    can be answered by the runtime itself.
  - `Router.add` from `@nifrajs/core/router` accepts the same method tokens, and
    `isRegistrableMethod(name)` from that subpath reports whether a name is one.
    `RouteDescriptor.method` is typed `RouteMethod`: a standard `Method` or another such token.

  feat(schema): `toOpenAPI` leaves a custom-method route out of the document. A path item has a field
  for each standard method and none for any other.

  feat(cli): `nifra check` reads the routes `all()` and `method()` register, so the duplicate,
  overlap, reserved-segment and param-modifier rules cover them, reported once per call. The route
  brief and `--json` output list a custom-method route with a `fetch` call. The capability report
  attributes a module to every path an optional-param route serves, and to `all()` and `method()`
  routes.

- 7bfa25e: feat(schema): a route body can be a `multipart/form-data` form with file fields. `@nifrajs/schema/form`
  exports a `t` that is the `@nifrajs/schema` builder plus `t.file` and `t.form`; text fields and files
  are validated before the handler runs and typed in `c.body`.

  ```ts
  import { t } from "@nifrajs/schema/form";

  app.post(
    "/avatars",
    {
      body: t.form({
        avatar: t.file({
          maxBytes: 5_000_000,
          accept: ["image/png", "image/jpeg"],
        }),
        caption: t.optional(t.string({ maxLength: 200 })),
      }),
      bodyLimit: 6_000_000,
    },
    (c) => ({ bytes: c.body.avatar.size })
  );
  ```

  `@nifrajs/schema`

  - `t.file({ maxBytes?, accept? })` validates a `File`. The size is checked before a byte is read.
    `accept` takes exact types and `type/*` wildcards and is matched against the file's leading bytes,
    never the type the client claimed; the validated file then carries the detected type. An `accept`
    entry no signature can prove (`text/csv`, `image/svg+xml`, `*/*`) throws when the schema is built.
  - `t.form(fields, options?)` is a route `body` as is. Text fields are coerced from their string form,
    a repeated field is a list, and an undeclared field fails validation unless `additionalProperties`
    is set. `options` also takes the body limits below.
  - `t.array(file)` and `t.optional(file)` work with either `t`. `t.object`, `t.looseObject`, `t.query`,
    `t.union`, `t.record`, and `t.paginated` throw when handed a file field.
  - A zero-byte file part, or an empty text part in a file field, counts as no file. A required list
    field with no entries is `[]`.
  - A form with no required file also accepts `application/json` and
    `application/x-www-form-urlencoded` bodies.
  - `toOpenAPI` emits a body with a file field as `multipart/form-data` unless `requestContentType`
    says otherwise.
  - `@nifrajs/schema` now depends on `@nifrajs/uploads`.

  `@nifrajs/core`

  - `@nifrajs/core/multipart` exports `multipartBody(schema, limits?)`, which marks any Standard Schema
    as a form body, and the `MultipartLimits` and `MultipartValue` types. The route reads the form under
    its `bodyLimit` and hands the schema a record of strings and `File`s; a repeated name is an array.
  - Limits: `maxFields` (default 100), `maxFiles` (10), `maxFieldBytes` (65536), `maxFileBytes`
    (unbounded below `bodyLimit`).
  - Responses: `415 unsupported_media_type` for another content type, `400 invalid_multipart` for a
    body that is not a well-formed form or ends before its closing delimiter, and `413` with
    `payload_too_large`, `too_many_parts`, `too_many_fields`, `too_many_files`, `field_too_large`, or
    `file_too_large`.
  - File names have path separators and control characters removed. Field names follow the server's
    `protoPoisoning` policy.

  `@nifrajs/uploads`

  - `DETECTABLE_MIME_TYPES` and `FILE_TYPE_PREFIX_BYTES` are exported, and `@nifrajs/uploads/detect`
    exports them with `detectFileType` and `FileType` on their own.

  `@nifrajs/client`

  - A body that holds a `File` or `Blob` is sent as `multipart/form-data`. An array value is sent as a
    repeated field, `null` and `undefined` values are left out, and a caller-set `content-type` is
    dropped so the generated boundary is used. A `FormData` body is sent as is. A nested object or list
    cannot be a form field.
  - `inProcessClient` and `testClient` send a `FormData` body with its `content-length`.

  `@nifrajs/edge`

  - A route whose body is a `t.form` or a `multipartBody` schema reads the form, with the same limits
    and responses as the full server.

- 4a03d30: feat(core): `notFound(handler)` from `@nifrajs/core/not-found` answers a request no route matched,
  in place of the default `404` body. Apply it with `use()`:

  ```ts
  import { notFound } from "@nifrajs/core/not-found";

  app.use(
    notFound(({ pathname, header }) => {
      if (header("accept")?.includes("text/html")) {
        return new Response("<h1>Nothing here</h1>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return undefined; // the default { ok: false, error: "not_found" }
    })
  );
  ```

  - It answers a `404` only. A path that exists under another method is still a `405` with `Allow`, a
    malformed path parameter is still a `400`, and a `404` a route or a mounted app returned is left
    alone.
  - A `2xx` answer is sent as a `404`, keeping its body and headers. A `3xx`, `4xx` or `5xx` answer is
    sent unchanged. `undefined` keeps the default body. A thrown `Response` is an answer.
  - The handler is given `method`, `url`, `pathname` (as sent, not percent-decoded), `headers`,
    `header(name)`, `signal` and `platform`. It is never given the request body.
  - A throw, a rejection, or a returned value that is not a `Response` is logged once, honouring
    `errorLogDetail`, and answered with the plain `500` `internal_error` body.
  - With `requestTimeoutMs` set, an async handler that outlives it has `signal` aborted and the request
    answered `503`. A deadline header on the request is not consulted for a request no route matched.
  - The answer takes the normal response path: fixed response headers and `onResponse` hooks apply.
  - One handler per server. A second `notFound()` throws, as does one applied inside a `group()` or
    after `listen()`. `merge()` does not carry a merged server's handler across.

  To serve unmatched paths - a single-page app's shell, another app behind this one - register a
  wildcard route or a mount: those are matches, with their own status, the request body, and the full
  route lifecycle.

  feat(edge): `notFound(handler)` from `@nifrajs/edge` builds the same handler for the compact server,
  passed as an option: `server({ notFound: notFound(handler) })`. The rules are the ones above, shared
  with the full server. There is no logger and no request timeout on the compact server, so a fault is
  the plain `500` and the handler bounds its own I/O. An app that does not import `notFound` ships
  none of it.

- 8e30090: feat: a mount nifra cannot analyze is a declared known gap, not a silent hole. Routes behind
  `mount()` and `mountFetch()` are invisible to route reflection, so capability assurance could not
  see them and said nothing. Both now take `opaque: "<reason>"`, and so does a `createWebApp`
  `mounts` entry. Capability assurance lists a mount with a reason as a known gap
  (`report.gaps`, `{ kind: "opaque-mount", path, reason }`): `nifra check` and
  `nifra capabilities check` print it on every run, and it fails nothing and lowers no level. A mount
  on the analyzed app without a reason fails with the new `opaque-mount-undeclared` finding, which
  suggests `merge()` for a nifra `server()` and `opaque` for anything else. A mount whose app publishes
  composed evidence (the API `createWebApp` mounts) is not reported. `webProjectEvidence` accepts a
  `mounts` entry without an evidence provider when it declares `opaque`. New exports:
  `reflectMounts` and `ReflectedMount` from `@nifrajs/core/reflection`, `CapabilityGap` from
  `@nifrajs/core/capabilities`; project evidence snapshots gain an optional `mounts` list, absent for
  an app with no mounts.
- 28f3aaf: feat(core): a path can end in optional params, written `:name?`. The route serves the path with the
  param and without it:

  ```ts
  app
    // GET /users and GET /users/42
    .get("/users/:id?", (c) =>
      c.params.id === undefined ? { all: true } : { id: c.params.id }
    )
    // GET /archive, GET /archive/2026 and GET /archive/2026/09
    .get("/archive/:year?/:month?", (c) => ({
      year: c.params.year,
      month: c.params.month,
    }));
  ```

  - Optional params are whole segments at the end of the path. Several in a row are filled left to
    right: a later one is present only when every earlier one is. A `?` anywhere else (`/a/:id?/b`,
    `/v-:id?`) is literal text, as before.
  - An optional param is typed `string | undefined`. When the path omits it, it is absent from
    `c.params`, not an empty string. A `params` schema that requires it answers `422` on the shorter
    path.
  - The route is registered once per path it serves, with the same handler, schema and hooks.
    `app.routes()`, `group()`, `merge()`, `implement()`, `ws()` and the typed registry all see those
    paths, so `GET /users` registered next to `GET /users/:id?` throws `DUPLICATE_ROUTE`. A route that
    is rejected leaves none of its HTTP paths registered.
  - The typed client calls each path: `api.users.get()` and `api.users({ id }).get()`.
  - `defineContract` accepts the same paths; two operations that serve the same method and path are
    refused.
  - `expandOptionalParams(pattern)` from `@nifrajs/core/pattern` returns the paths a pattern serves,
    shortest first. `Router.add` from `@nifrajs/core/router` registers exactly the pattern it is given;
    a caller that wants the optional form adds each expanded pattern.
  - `routePatternOverlap` compares every path each side serves, under one work budget for the call.

  feat(edge): the compact server accepts the same optional params.

  feat(schema): `toOpenAPI` emits one operation per path an optional-param route serves. A shorter
  path declares only the parameters it has. For a contract, the operation name is the `operationId` of
  the full path, and the shorter paths carry none.

  feat(cli): `nifra check` reports `NF-C026` (warning) for a param followed by `?`, `*`, `+`, `{`, `(`
  or `<` that the path grammar reads as literal text, and names a `?` route that no request can reach.
  `// nifra-expect param-modifier` above the registration marks a deliberate literal. Overlap and
  duplicate checks read an optional-param route as every path it serves.

- 6d20355: feat(core): a path param can say which values it accepts, written in braces after the name. A
  request whose value does not fit is not served by that route:

  ```ts
  app
    // /users/me is its own route; /users/42 is this one; /users/ada is a 404
    .get("/users/me", () => ({ me: true }))
    .get("/users/:id{[0-9]+}", (c) => ({ id: Number(c.params.id) }))
    // a list of values, and a count
    .get("/img/:size{thumb|full}/:file", (c) => ({
      size: c.params.size,
      file: c.params.file,
    }))
    .get("/countries/:code{[A-Z]{2}}", (c) => ({ code: c.params.code }))
    // inside a segment, and optional at the end of a path
    .get("/files/:name.:ext{png|jpg}", (c) => ({
      name: c.params.name,
      ext: c.params.ext,
    }))
    .get("/posts/:page{[0-9]+}?", (c) => ({ page: c.params.page ?? "1" }));
  ```

  - A constraint is one character class with an optional count (`[0-9]`, `[a-z0-9_-]+`, `\d{4}`,
    `\w{2,8}`), or a list of two or more values (`png|jpg|webp`). A class holds letters, digits, ranges
    of them, `\d`, `\w` and `. _ ~ ! $ & ' ( ) + , ; = @ -`; there is no negated class and a count
    starts at one. Anything else in braces (`:id{int}`, `:id{.+}`, `:id{[0-9]+|[a-z]+}`) is literal
    text, as before.
  - The param stays a `string`, keyed by its bare name: `Params<"/users/:id{[0-9]+}">` is
    `{ id: string }`.
  - The value is checked as it was sent, before percent-decoding. `/users/4%32` does not fit
    `:id{[0-9]+}`; a broader route beside it serves that request.
  - The narrowest route answers, whatever the order of registration: literal text, then a list, then a
    class, then a bare `:param`, then a wildcard. Between two constraints of a kind, the one that
    accepts fewer values is tried first. A method the narrowest matching route does not have answers
    `405`, as it does for a literal route beside a param route.
  - Two spellings of one constraint (`[0-9]+`, `\d+`, `[0-9]{1,}`) are one route: the same method
    registered on both throws `DUPLICATE_ROUTE`.
  - Inside a segment the text around the params is placed first and each value is then checked; the
    router does not look for another split.
  - `routePatternOverlap` takes constraints into account: `/users/me` and `/users/:id{[0-9]+}` do not
    overlap.
  - `@nifrajs/core/pattern` exports `paramConstraint(text)`, which reads a constraint at the start of
    `text`, and the `ParamConstraint` type. A param part of a compiled mixed segment carries its
    constraint as `c`.

  feat(edge): the compact server accepts the same constraints.

  feat(schema): `toOpenAPI` writes a constrained param into the path template by its bare name
  (`/users/{id}`). Its schema is `{ type: "string", pattern }` for a character class and
  `{ type: "string", enum }` for a list of values; a declared `params` schema still takes precedence.

  feat(client): a constrained param is passed by its bare name, `api.users({ id: "42" }).get()`. Two
  param routes at one position (`/users/:id{[0-9]+}` beside `/users/:slug`, or a param beside a
  wildcard) are each callable, picked by the name of the key. The client does not check a value
  against its constraint.

  feat(cli): `nifra check` accepts a supported constraint and keeps reporting other text in braces
  (`NF-C026`); `NF-C024` and `NF-C025` follow the router's reading of a constraint. `nifra routes` and
  the generated client calls print the bare name. `nifra scaffold` refuses a page path that carries a
  constraint.

  feat(testing): `runAdversarialContract` builds a request path whose values satisfy each param's
  constraint, and fills a part-literal segment (`/files/:name.json`) param by param.

  feat(web): a route file name that would read as a param constraint (`[id]{a|b}.tsx`) is refused at
  build time with a message that names the file. `llms.txt` prints client calls with the bare name.

- b64c3ee: fix(web): the identity preflight behind `nifra check`, `nifra doctor` and the build now scans every
  package declared in `"nifra": { "singleCopy": [...] }`, not only the built-in identity-sensitive set.
  A declared package installed at two versions is a fatal `version-skew` finding with the same
  remediation as a framework skew (align the ranges; nifra never redirects across versions), and one
  version at two paths is reported as deduplicated.

  feat(core): `@nifrajs/core/single-copy/register` no longer skips silently. Each declared package it
  cannot collapse - a version skew, or a linked file with no counterpart in the app's copy - prints one
  warning per process naming both copies, both versions and the reason. Strict mode turns that into a
  startup failure: declare `"singleCopy": { "packages": [...], "strict": true }` or set
  `NIFRA_SINGLE_COPY_STRICT=1`. `SingleCopySkip` gains optional `to`, `fromVersion` and `toVersion`;
  `SingleCopyOptions` gains `strict` and `onSkip`; new exports `readSingleCopyStrict` and
  `SINGLE_COPY_STRICT_ENV`.

- 81c720e: fix(client): a segment that is part literal, part param is callable through the typed client

  A route such as `/files/:name.json`, `/post-:id` or `/v:major.:minor` could not be reached through
  the typed client: `:name.json` was typed as a param named `name.json` whose call sent the value
  without `.json`, and `post-:id` was typed as a property that sent the pattern text itself. Such a
  segment is now a call with the segment as the request carries it:

  ```ts
  await api.files("report.json").get(); // GET /files/:name.json, c.params.name === "report"
  await api("post-42").get(); // GET /post-:id
  await api("v1.2").get(); // GET /v:major.:minor
  ```

  - The argument is typed as the segment's literal text around any string (`` `${string}.json` ``), so
    `api.files("report.txt")` does not compile. A constraint is not part of the text:
    `/img/:id{[0-9]+}.png` takes `` `${string}.png` ``, and the server decides whether the value fits.
  - The value is sent as one encoded segment, as a param value is: a `/` in it never adds a path level.
  - A static segment at the same position keeps its exact text (`api.files("index.json")` is
    `/files/index.json` when that route exists, which is the route the server picks), and a
    whole-segment param keeps its call by name (`api.files({ id })`).
  - Two such segments at one position that accept the same text resolve to the types of the one
    registered first.
  - `@nifrajs/core` exports `RequestPath<Path>`, the same reading for a whole path:
    `RequestPath<"/files/:name.json">` is `` `/files/${string}.json` ``, a constraint reads as
    `${string}`, and a path ending in optional params is one template per form.
  - The cli's route listings and the generated `llms.txt` print the call the same way
    (`` api.files(`${name}.json`) ``), and print an unnamed wildcard as `({ "*": rest })`.

- ed60b23: feat(core): `app.group(prefix, build)` declares routes under a static path prefix. The prefix is part
  of every route's served path, so the typed client (`api.admin.users.get()`), `routes()`, OpenAPI,
  capability events, the effect ledger, and idempotency keys all see `/admin/users`. `JoinRoutePath`
  and `PrefixRegistry` are exported for the registry types.

  - The builder inherits the parent's chain as it stands at the call (`derive`, `decorate`,
    `authenticate`, `beforeHandle`, `afterHandle`, `onError`, `around`, assurance, installed runtimes).
    Middleware the builder adds covers only the group's routes.
  - The group's `onRequest`, `onResponse`, `responseHeaders`, and `onResponseFinalized` hooks run only
    for requests whose path is the prefix or under it. That includes that path's 404 and 405 responses.
  - Groups nest, and a group's `"/"` route serves the prefix itself.
  - A prefix must be static text. Params, wildcards, percent-escapes, empty or dot segments, and a
    trailing slash are refused at registration.
  - The builder must synchronously return the group it was given. The group is closed once the builder
    returns or throws.
  - A collision with an existing route throws `RouteConfigError`, and none of the group's routes are
    added.
  - `.ws()`, mounts, MCP tools, and `merge()` are refused inside a group.

  `merge()` now also carries the merged server's `onStop` hooks.

- a158b74: feat(web): a page file under a mount fails at startup, at build and in `nifra check`, instead of
  answering with the mount's 404. A mount in front of the page router - the backend at `apiPrefix`, a
  `mounts` entry, or an `app.mount()` inside `use` - answers every request under its path, and its 404
  is final (`fallbackOn: 404` only tries the next mount), so a page there could never render.
  `createWebApp` now throws at startup, naming each file, the URL it serves and the mount; `nifra build`
  refuses to build; and `nifra check` reports `NF-C027` for a page under the backend's prefix, reading
  `apiPrefix` when `backend/framework.ts` exports it as a string literal (an `info` finding says so when it does
  not).

  `backend/framework.ts` can export `apiPrefix`, `apiStrip`, `mounts`, `csp` and `nonce`. `nifra dev`,
  `nifra build` (the generated server entry and the static prerender), `nifra mcp`'s render tool and the
  hydration gate pass the same set to `createWebApp`, and the render tool and the hydration gate now
  apply `use` as well. A field of the wrong type fails at load, naming it, and a value
  `nifra.config.ts` exports must be the one `backend/framework.ts` exports, or the build stops. `nifra routes`
  lists the backend under the configured prefix, at the served path when `apiStrip` is set.

  New exports: `preRouteMountPaths` from `@nifrajs/core/mount`; `shadowedPages`,
  `formatShadowedPages`, `normalizeMountPath` and `ShadowedPage` from `@nifrajs/web/route-manifest`;
  `SERVER_ENTRY_OPTIONS` and the `optionImports` option of `generateServerEntry` and `buildTarget` from
  `@nifrajs/web/build`.

  Upgrading: an app with a page file under its backend prefix (`routes/api/*` with a backend)
  started before and answered that page with a 404; it now fails to start until the file moves out of
  the prefix or the prefix changes.

### Patch Changes

- 72b62fa: fix(core): on Bun, `listen()` picks the same route for a request as `app.fetch()` does, and as every
  other runtime does. Three cases:

  - A path segment that mixes literal text and a parameter matches only what it is written to match.
    `/files/:name.json` serves `/files/a.json` with `params.name` of `"a"`, and answers `/files/a` with
    `404`.
  - When the most specific route for a path has no handler for the request's method, the answer is
    `405` with an `Allow` header. With `POST /users/me` and `GET /users/:id`, `GET /users/me` is `405`.
  - A route that is more specific early in the path takes its requests ahead of a broader one. With
    `GET /admin/*rest` and `GET /:section/:page`, `GET /admin/users` is served by `/admin/*rest`.

  A route none of these touch is still served from Bun's own route table.

- aa44e93: fix(core): on Bun, `listen()` starts a server that mounts another nifra app with no WebSocket routes.
  Every mounted nifra app counted as a WebSocket mount, so `listen()` required the `websocket()` runtime
  and threw `INVALID_WS_RUNTIME`. `createWebApp({ api })` mounts its backend this way, so a full-stack
  app with an `api` backend could not start on Bun.

  A mounted app now takes part in Bun's WebSocket wiring only when it has a WebSocket route, directly or
  in an app it mounts. `listen()` asks when it runs, so a runtime or route added to the child after it
  was mounted is served, and an app mounted under itself to alias a prefix still starts. A mounted
  object that exposes `resolveWebSocketUpgrade` without naming a runtime still needs `websocket()` on
  the parent.

- 4a3ee60: fix(core): on Bun, `c.clientIp` is the socket peer on every route `listen()` serves

  A static or `:param` route answered `undefined` for `c.clientIp` under `listen()` on Bun, while a
  wildcard route, and any route of an app with a request hook, answered the socket peer. Every route
  now answers the peer, as the docs describe. The address is looked up when a handler reads it, so a
  request whose handler never reads it costs no lookup, and a second read returns the first answer.

- aad6297: An assurance rule whose selector can match no route is refused when the policy is defined: an empty `methods` or `paths` list, a `capabilities` entry that is not a valid capability id, and, in `defineAssuranceConfig` with a capability policy, a selected capability that policy does not define. Each made the rule inert, so its routes fell through to the next, laxer rule.
- dad0d41: On a route with a body schema that runs auth before validation, direct `c.req` body reads made by its derive and `beforeHandle` hooks are capped by the route's `bodyLimit`, as they are on a route without a body schema.
- 538adc2: Capability assurance treats `OPTIONS` as a safe method, as it already treated `GET` and `HEAD`: an `OPTIONS` route that declares a domain write is reported as `safe-method-domain-write`, and one that only reaches it as `unconfined-write-reach`.
- f47edd1: `aroundCapability`: a `next()` called after its interceptor returned or timed out no longer runs the interceptors after it. It returns a promise rejected with `CapabilityInterceptorProtocolError`, the error a second `next()` call already raises.
- df9530a: A length-less request body over its cap is answered with 413 promptly when the body was cloned first: through the transport codec lane, an idempotency `namespace` resolver, or a `c.req.clone()` read on a capped route.
- 3e6973f: The route manifest, project evidence snapshot, capability lockfile, and single-copy report sort by code unit instead of `localeCompare`, so their bytes and the manifest's `contentHash` no longer depend on the runtime's locale or ICU data. A manifest whose routes include paths that the two orders rank differently (mixed case, `-` beside `_`, non-ASCII) gets a new route order and `contentHash` once when it is rebuilt.
- 25e8edf: A request body decoded by `transportCodecs()` before routing is still held to the matched route's `bodyLimit` (and the server's body cap): one larger than the limit answers 413 like a JSON body would.
- 2b5e5fc: `responseContract()` holds a `c.json(...)` reply to the route's declared schema, as it does a returned value: `"enforce"` re-serializes the validated value with the reply's status and headers, and `"warn"` reports undeclared fields. In `"warn"` mode a `status(...)` result is now served with its own status and headers.
- da7d792: `diffRouteSnapshots`, and the `nifra diff`, contract proof, and manifest diffs built on it, compare the object schema around a section's fields as well as the fields. A change to `additionalProperties`, to the `$defs` a field's `$ref` points into, or to a required name that no field declares is reported as breaking, so a diff against an existing baseline may list changes it did not list before.
- fb14dfa: `DurableObjectRecordBackend.scan` returns every matching record when a reconciliation walk follows its cursor. A page that filled up now resumes after its own last record, where the cursor skipped the next matching record at each page boundary. `MemoryDurableRecordBackend.scan` sorts ids in the same code-unit order its cursor compares with, so mixed-case ids are no longer skipped either.
- 8ae97f6: The effect ledger, `useCapability`, `executeCapability`, effect lifecycle events, and the durable effect journal take a token field (`target`, `effectId`, `digest`, a capability id, an error code) only when it is a string of the token's shape. A row, a number, `null`, or an array in one of those fields is refused instead of stored, and a durable store record that holds one is refused when it is read.
- ca8b50d: On the Node direct lane, the header view a response hook receives answers only for real headers: `has("constructor")` is `false` and `get("constructor")` is `null`, as on a Web `Headers`, where it previously reported an inherited property or threw.
- b00a889: A body that a `derive` or `beforeHandle` hook reads through `c.req` stays readable for the framework readers that come after it. An auth-first route's body schema (`validationOrder: "auth-before-validation"`) and `c.boundedBody()` / `c.boundedJson()` now parse the bytes the hook read, for framed and chunked bodies on every adapter, where they answered 500.
- 66fd712: On an idempotent route, a request rejected before its handler runs (by an auth stage, validation, or a guard) no longer stores a result under its `Idempotency-Key`: the key is released and can be retried. Rejected requests therefore no longer fill the idempotency store.
- 738e7a1: `listen()` answers a request whose app-wide `onRequest`/`onResponse` hook throws with the same JSON `500 internal_error` a throwing route gets, and logs it through the app's logger. Bun's development error page, which shows the message, stack and source whenever `NODE_ENV` is not `production`, is no longer served.
- 4801cac: `diffNifraManifests` and `nifra manifest diff` diff a route that is new in the candidate manifest against an empty route. The capabilities it declares are reported as added and breaking, and a `pii` or `secret` response classification as an increase that is breaking, the same as when an existing route makes that change. A new route that declares no capability and returns public data is still only an added route.
- 25fe13d: A saga store refuses a `compareAndSet` whose `record.sagaId` differs from the `sagaId` it is written under, on `MemorySagaStore` and every durable execution adapter. `runDurableExecutionAdapterConformance` now checks that an adapter refuses it.
- 0852290: `sse()`'s `stream.signal` aborts when the runtime cancels the response body as well as when the request signal fires, so a producer looping on `stream.signal.aborted` stops once the client is gone on every runtime.
- 0589dbe: In development, when a hook reads the request body as a stream through `c.req.body`, the body readers after it - a body schema, `c.boundedJson()`, the handler's `c.req.json()` - fail with an error that says the body was read as a stream and to read it with `c.req.bytes()` in the hook, which later readers replay. Before, they failed on a locked stream or reported the body as invalid JSON. A production `NODE_ENV` build carries none of this check.
- 856f5ce: A request body or WebSocket frame decoded by a transport codec must be a tree. A value containing a cycle is answered as an invalid payload, and shared references may add at most 100,000 nodes to the tree they expand to. The `protoPoisoning` policy also applies to the members of a decoded `Map` or `Set`.
- cfd86b3: A 422 validation response lists at most the first 100 issues, and `t` schemas stop collecting issues at 100, so a large invalid body cannot produce a response many times its own size.
- 8ff96c9: `toFetchHandler` on Workers enforces `wsMaxPayloadBytes` on inbound WebSocket frames, as the Bun, Node, Deno and hub lanes do: a larger frame closes the socket with 1009.
- 4c46199: A WebSocket handshake resolves the `clientIp` trust declaration the way an HTTP request does, so `onRequest` hooks such as `ipRestriction()` and a route's `upgrade()` see the derived caller rather than the proxy's socket address.
- eef4932: A WebSocket route with a `messageSchema` parses each frame under the app's `protoPoisoning` policy, as a JSON body is parsed. Under the default `"reject"`, a frame with a `__proto__` key goes to `onInvalidMessage` as invalid JSON. `wrapWebSocketMessageValidation` takes the policy as an optional second argument.
- 6de8686: Only a GET request is treated as a WebSocket handshake. A POST or PUT that carries `Upgrade: websocket` reaches its HTTP route instead of the socket's `upgrade()` guard and a 426.
- d7892ea: fix(core): a request method is matched exactly. Method tokens are case-sensitive, so a request sent
  as `post` or `Patch` does not reach a `POST` or `PATCH` route: it answers `405` with `Allow` when the
  path has routes and `404` when it has none. `Router.find` from `@nifrajs/core/router` follows the
  same rule.

  A token no route can be registered under - anything other than uppercase letters, digits and
  hyphens, a letter first, at most 32 characters - is answered by the route table alone. `onRequest`
  hooks, handlers mounted with `mount` or `mountFetch`, and the WebSocket upgrade lane do not run for
  it, so code that tests `request.method` never reads a token it would not recognise.

  This is visible on a runtime that hands the token over as sent, such as Deno. Bun and Node refuse
  such a request before it reaches the app.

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

- bbdc5a1: fix(core, web): JSON request bodies are matched by media type

  A body is parsed as JSON when its `Content-Type` media type is `application/json` or an
  `application/*+json` type. A header that only mentions `application/json` in a parameter, such as
  `text/plain; x=application/json`, is no longer parsed as JSON; browsers send that type cross-origin
  without a preflight. Server functions apply the same comparison and answer such requests with 415.

- 43ba944: fix(core): `c.params` is typed by the names the router captures for a segment that mixes literal
  text and parameters. `/files/:name.json` types `c.params.name`, `/v:major.:minor` types `major` and
  `minor`, and `/b/:bucket.s3/*key` types `bucket` and `key`; each was previously typed as one
  parameter named after the rest of the segment (`"name.json"`), so reading the real name did not
  compile. A colon that is literal text, as in `/v1/things:batchGet`, no longer types a parameter.
  Paths whose parameters are whole segments are typed as before.
- 46c741a: fix(core): a path segment that mixes literal text and parameters - `/:name.json`, `/v:major.:minor`,
  `/:a-:b-:c.json` - is matched in one pass over the segment. The time a lookup takes grows with the
  length of the segment and no longer with the number of parameters in it, for a hit and for a miss
  alike. This holds for the server's router, `Router.find` from `@nifrajs/core/router`, and
  `matchRoutePattern` from `@nifrajs/core/pattern`.

  Which paths match and what each parameter captures are unchanged: a literal between two parameters
  is taken at its first occurrence, a trailing literal ends the segment, and every parameter is at
  least one character.

  `@nifrajs/core/pattern` also exports the matcher itself: `mixedSegmentShape(parts)` lays a mixed
  segment out once, and `matchMixedSegment(shape, segment, out)` appends the captures to `out` and
  answers whether the segment matched.

- 4936309: perf(core): add opt-in Node-direct twin for `onResponseBody` hooks

  `onResponseBody(fn)` took the portable hook everywhere: on the Node-direct lane it
  ran through the shared native wrapper, allocating a header view per request even for
  twins that only read the bytes and set a header. `onResponseBody(fn, node)` accepts
  an optional `NodeResponseBodyHook` twin receiving the same serialized bytes plus the
  outcome record, returning through the same replacement channel (`undefined` keeps the
  body; bytes or `{ body, status }` are applied by the shared `applyBodyReplacement`).
  The null-body skip, async continuations, and throw propagation are unchanged - the
  twin only skips the view allocation - and Bun/Deno keep the portable hook untouched.

  A `Middleware` may declare the twin as `onNodeResponseBody` next to `onResponseBody`
  (a lone twin throws at registration, mirroring `onNodeResponseHeaders`).

- 6e257a6: On `@nifrajs/node`, a request under both a `mount()` prefix and a longer native `mountFetch()` prefix (a proxy) reaches the `mount()` first, as `app.fetch` does, so the composed app's own guards run.
- 6907cbe: fix(core): a request path is routed the same way on every runtime. A path with `.` or `..`
  segments, written as-is or percent-encoded (`%2e`, in either case), or with a backslash, is
  resolved the way a WHATWG URL parser resolves it before a route is chosen: `/users/../posts` and
  `/users/%2e%2e/posts` are `/posts`, and `/users/..\posts` is `/posts` too.

  Bun and workerd already hand an app the resolved URL. Now Deno, Bun's `listen()` route table and
  `@nifrajs/node` route the same path, and `c.req.url` shows it. The same holds for a WebSocket
  handshake. The query string is never touched, and neither is a dot inside a longer segment
  (`/.well-known`, `/a..b`) or an encoded slash or backslash (`%2f`, `%5c`), which stay part of the
  segment.

  fix(node): the adapter resolves the request target before anything reads it, so static files,
  mounts, the app and `c.req.url` all see the same path.

- bda9637: fix(core): a `Response` thrown after `c.set.cookie(...)` or `c.set.deleteCookie(...)` ships those
  cookies, as the same `Response` returned does. A login handler or a guard that sets or clears a
  session and then throws a redirect now sends the `Set-Cookie` on every runtime and lane, whether the
  throw comes from the handler, `derive`, or `beforeHandle`. `c.set.headers` and `c.set.status` still
  do not apply to a `Response`, thrown or returned, and a thrown `Response` still skips `onError`.

  fix(core): queued cookies reach a `Response` whose headers are immutable, such as
  `Response.redirect(...)` or a `fetch()` result on Node, Deno, and Workers, whether it is returned or
  thrown.

- ff25d68: perf(core): an app that mounts nifra apps without WebSocket routes answers the WebSocket upgrade
  check without reading the request's headers. `@nifrajs/deno` and `toFetchHandler` on Workers run that
  check on every request, and Deno builds a request's headers only when they are read, so a plain
  request to such an app no longer pays for them. A WebSocket route or a mount added later, at any
  depth, is still seen.

  On Bun, an app whose own WebSocket routes sit beside mounted apps without any keeps native pub/sub:
  `ws.subscribe` and `app.publish` stay on Bun's own topic broadcast. While it does, a WebSocket route a
  mounted app gains after `listen()` is not upgraded, since its sockets would share the server's
  topics; the next `listen()` serves it.

## 3.5.0

### Patch Changes

- 6046984: Close fresh security and correctness gaps in table allowlists, ISR/cache behavior, streamed response capture, idempotency ownership, and canonical redirects.
- d5b7c22: Harden request boundaries, error handling, resource limits, signing, and cross-runtime adapters for safer production releases.

## 3.4.0

### Patch Changes

- 719d82e: Centralize release-facing evidence and certification seams so generated views, runtime adapters, and
  consumer checks stay aligned.

## 3.3.0

## 3.2.0

### Patch Changes

- 8b58d1f: Improve the shared route lifecycle pipeline across Bun, Node, and Deno without changing the public
  route, validation, response, or body-security contracts.
- 095c320: On Bun, `app.publish(topic, data)` now fans out through the runtime's native topic broadcast when no WebSocket route validates its outbound frames, so a broadcast reaches every subscriber without a per-connection loop. A route with `validateSend: true` keeps the portable per-socket path, since its frames are validated (and dropped when invalid) individually; other runtimes are unchanged.
- 7504864: Remove sideEffects entries that no longer resolve to a shipped module; the publish gate now verifies every sideEffects path against the packed tarball.
- e88c23a: Infer typed status responses across lifecycle hooks and contract-first routes, preserve precise
  success and error narrowing in the client, and optionally include supported response types in
  build-time OpenAPI output. Unsupported TypeScript types remain opaque and explicit runtime schemas
  remain authoritative.
- c39712e: Move route policy compilation and deploy-target planning behind shared internal seams, pin the Solid adapter's Babel type identity, and add a cleanup-safe cross-runtime contract-lab runner.
- 9010fd3: Keep route-lane selection in a registration-time internal module so request dispatch continues to use the same compiled execution plans and adapter paths.
- ea2356e: Optimize routes with exactly one `derive`, `beforeHandle`, and `afterHandle` hook using a
  registration-specialized lifecycle lane while preserving existing async, short-circuit, and error
  semantics.
- a816b87: The Bun WebSocket message path now dispatches each frame without allocating a per-frame closure, bringing echo round-trip throughput to parity with the raw runtime. Error routing is unchanged: a synchronous throw or a rejected promise from a `message` handler still reaches `error()`.

## 3.1.0

### Minor Changes

- 1400f6c: Portable response header, body, and raw-response observation is now enabled explicitly with `responseObserver()` from `@nifrajs/core/response-observer`. Official middleware that uses these tiers remains compatible and enables the runtime automatically.

### Patch Changes

- 5b78473: New package `@nifrajs/edge`: a compact fetch-handler server for edge and serverless runtimes (Cloudflare Workers, Vercel Edge, Deno Deploy, Bun). It keeps the `server().get().post()` DX and the full request trust boundary - bounded body read, Content-Length pre-reject, prototype-pollution guard, JSON / urlencoded framing - in a fraction of the bundle, and its rejection envelopes are byte-for-byte the full server's, so an app can graduate to `@nifrajs/core`'s `server()` without its clients noticing.
- a7db515: Frontend framework deduplication is now applied consistently across the Bun build, the Vite build, and the Vite dev server, so React, Preact, and Svelte each load a single copy in every client bundling path.

## 3.0.0

### Minor Changes

- f0fd370: The same-origin check behind `redirect()` and the guards' `redirectTo` now rejects the paths a URL parser resolves onto another origin, and lives in one place.

  A leading `/` that is not `//` is not sufficient to keep a destination on this origin. Under a special scheme a backslash parses as a path separator, and tab, CR and LF are stripped from the input before parsing, so `/\evil.example` and `/<TAB>/evil.example` both pass a `//` test and then resolve to the host `evil.example` - an open redirect reachable from any unvalidated `?next=` parameter. Both forms are now refused: `redirect()` throws as it already did for `//host`, and an auth guard falls back to its configured destination instead of honouring the value.

  New export `isSameOriginPath` from `@nifrajs/core/server`, which is the single implementation the three gates now share - a security predicate kept in three copies is three chances for one of them to be hardened alone. It answers about a path, so an absolute URL is false even when it names the current origin: the point of the gate is that the value never got to name a host at all.

  A percent-encoded backslash (`/%5Cevil.example`) is still a same-origin path, because that is what it resolves to.

- 381bbf3: Route assurance gains a tiered `securityBaseline()` policy preset and two route selectors, `hasBody` and `bodyLimit`.

  `securityBaseline({ level })` returns an `AssurancePolicy` built entirely from the public assurance engine, so it inherits fail-closed evaluation, evidence provenance, and selector validation. Its rules are ordered most-specific-first because evaluation is first-match-wins: each route is owned by one rule that carries the full requirement bundle for its class. Three levels, each a superset of the last:

  - `"essential"` - never false-positives on a reasonable app: a body read must be bounded, an `unlimited` body may never claim `nifra.body-bounded`, an agent tool ingress must be bounded, and an authenticated state change must prove CSRF. Every requirement is either core-published from the route schema or demanded only where the route already opted into the risk.
  - `"standard"` (default) - essential plus: a route the app classified `pii` or higher must be authenticated, read or write.
  - `"strict"` - standard plus the opinionated requirements that need installed middleware: every route carries a response contract, every read carries security headers, every mutation is rate limited.

  `unmatched` defaults to `"ignore"` for additive adoption; set `"error"` to close it into an allow-list. `requireRuntimeProvenance` defaults to `true` - an author label is not proof.

  The new selectors let any policy match on body shape: `hasBody` matches routes that declare (or omit) a body schema, and `bodyLimit` distinguishes `"bounded"`, `"unlimited"`, and `"unset"`. Both are validated at `defineAssurancePolicy` time and refuse unknown values, so a typo cannot open a policy hole.

  Drop the preset into a `nifra.assurance.ts` `policy`, or spread it and append project-specific rules ahead of the baseline so they own their routes first.

- 36801ae: New: a static `singleCopy` declaration that collapses an identity-sensitive package to one physical copy, for the duplicate no install can remove.

  An app that consumes a package by `link:` from a **separate checkout** cannot deduplicate React (or `@nifrajs/*`) by installing differently. The linked files live in the other repo, so their imports resolve from that repo's real path, and that repo's install owns its `node_modules`: peer dependencies are already satisfied there, `overrides` govern the consuming install only, and a deleted nested copy returns on the sibling's next install. The build's existing per-framework dedupe covers bundled output, but nothing covered `bun test`, `bun run`, or a preloaded script - and `nifra check` failed the app with remediation ("deduplicate the install") that the topology makes impossible.

  An app now declares the packages in its own `package.json`:

  ```json
  { "nifra": { "singleCopy": ["react", "react-dom", "@nifrajs/*"] } }
  ```

  Entries are exact names or `@scope/*` patterns; `true` expands to the built-in identity-sensitive set (`@nifrajs/*`, `react`, `react-dom`, `preact`, `solid-js`, `svelte`, `vue`). `@nifrajs/*` is in that set because two copies of `@nifrajs/core` are two distinct `Server` classes, so `.merge()` stops accepting an app built against the other one. The declaration is static so `nifra check` can read it without importing the app's config, which would mean executing app code inside a preflight.

  `buildClient` and `buildServer` inject the resolver from the declaration, so bundled output needs no wiring. Unbundled phases are not covered automatically - Bun's runtime resolver never offers a bare specifier to a plugin - so an app preloads `@nifrajs/core/single-copy/register` from `bunfig.toml` (`preload` for `bun run`, `[test].preload` for `bun test`). `nifra check` now names the phase that is left uncovered when the declaration exists without the preload.

  The redirect refuses to cross versions: two copies at different versions are skipped as `version-skew` and stay fatal, because collapsing them would turn a loud install problem into a quiet behavioural one. A declared duplicate is reported, not suppressed - `nifra check` keeps printing the copies as a warning and `nifra doctor` lists them under `deduplicatedInstalls` - so the topology stays visible without failing the gate.

  New exports: `@nifrajs/core/single-copy` (`singleCopyPlugin`, `registerSingleCopy`, `planSingleCopy`, `readSingleCopyDeclaration`, `readSingleCopyRegistration`, `matchesSingleCopyDeclaration`, `IDENTITY_SENSITIVE_PACKAGES`) and the side-effect entry `@nifrajs/core/single-copy/register`.

  The registration proof reads `preload` as entries rather than as text: an entry counts only when it **is** the register specifier, not when it merely contains it. A neighbouring path such as `"./vendor/@nifrajs/core/single-copy/register-shim.ts"` used to satisfy the check while Bun loaded that other module and the registrar never ran, so enforcement was reported as armed on a process still loading both copies. A `preload` this cannot read as quoted entries - a multi-line array, an interpolated value - now reports "not registered" instead of standing in for proof.

- 9acadba: New `status(code, body?, init?)`: end a request from anywhere in the lifecycle without building a `Response`. Every error the framework renders itself now takes the same lane.

  ```ts
  import { server, status } from "@nifrajs/core";

  app.derive((c) => {
    const user = sessionOf(c);
    if (user === undefined)
      return status(401, { ok: false, error: "unauthorized" });
    return { user };
  });
  ```

  A `beforeHandle` could always short-circuit by returning a value, but a `derive`'s return **is** the context extension, so its only early exit was `throw new Response(...)` - the most expensive way to say 401. It is three costs stacked: constructing a Web `Response`, throwing it, and unwinding a lifecycle stage. On Node there is a fourth, because a `Response` built outside the handler is opaque to the adapter, so its body is drained back out through a Web stream and the reply goes out chunked instead of with a `content-length`.

  `status(...)` is plain data - a status, optional headers, and a body the rendering lane serializes exactly like a handler's plain return - so a rejection now costs what an accepted request costs. It can be returned (preferred) or thrown, so a guard helper called for effect (`requireSession(c)`) can still end the request from inside a call it makes.

  Measured on the Linux rig (4 server cores, 50 connections, medians; a rejecting `derive` vs the same `derive` returning `status(...)`, so both exit at the same point in the lifecycle):

  | runtime | `throw new Response` | `status(...)` |
  | ------- | -------------------- | ------------- |
  | node    | 39974                | 68577         |
  | deno    | 58403                | 89742         |
  | bun     | 79757                | 109328        |

  The gap is largest on Node because of the drain, but the lifecycle cost was never runtime-specific: throwing to leave a `derive` cost every runtime real throughput.

  The same render now serves the errors an application cannot move onto a faster lane itself - 404, 405, 400 on a malformed path, 415, 422 on a validation failure, 500, 504, and the admission rejections. Bytes are unchanged on every lane, and the Node lane gains a `content-length` it did not have. `Response` stays exactly what it was for everything that genuinely needs one: redirects, streams, and any handler that returns or throws one.

### Patch Changes

- f3d2a35: The body cap's 413/400 rejections are plain renders instead of `Response` objects.

  `c.boundedBody()` and `c.boundedJson()` throw on an over-cap or malformed body, and the lifecycle catches that throw as control flow - the same contract as `throw redirect(...)`. What they threw was a built `Response`; it is now the same plain-data value `status(...)` produces, so a rejected request no longer pays for a `Response` on the way out. Identical on the wire: same status, same `{ ok: false, error }` body, same `content-type`.

  The schema lane's own body read goes the same way, so a route with a `body` schema answers its 413/400 from plain data too.

  The distinction is invisible to a handler that lets the throw propagate, which is the documented use. Code that catches it and inspects the value is affected: it is no longer a `Response`, so `.status` and `instanceof Response` are gone. Read `.plain` (`{ status, headers, body }`) or call `toResponse()`.

  The urlencoded form reader takes the same lane, so a route whose schema parses a form answers its 413 and its 400 from plain data too, with the same envelope and the same bytes as the JSON reader's.

  `jsonError` is unchanged and still exported - the surfaces that genuinely need a `Response` object keep it.

- 6e43c15: A failed boundary load no longer publishes the thrown error's own message. Boundary states are serialized into the document, so a driver or fetch failure was putting hosts, credentials, and query text on the page for every visitor who loaded it while the dependency was down. The client slot is now always `Boundary failed`, an `Error` subclass name is withheld for the same reason it names the failing internal library, and the real error is reported to the server console - the split already used for a rejected deferred value. A boundary that wants to show the user something specific catches its own failure inside `load` and returns that as data.

  Opt-in outbound WebSocket validation (`validateSend`) contains a rejected diagnostic instead of recursing. An `error()` handler that answers a dropped frame by sending one of its own re-entered the reporter through the two paths that bypassed its guard - schema rejection and an async validator - and unwound only when the stack was exhausted, silently. Every failure path now reports through the guard.

  A content index cursor is checked for the query that issued it separately from running off the end: a cursor from a different sort or filter is rejected at any position, and a matching cursor left past the last row by an index that shrank between pages returns an exhausted page rather than throwing.

- f0fd370: A plain render that Node refuses to write now answers 500 and leaves the server serving, and `status()` rejects an out-of-range code where it is written.

  The plain lane goes straight to the socket, so a header value never passes through the `Headers` constructor that rejects CR/LF on the Web lane. Node rejects it at `writeHead` instead - as it does an invalid status, or any write after the head is already out. On the synchronous lane that throw escaped the request; on the asynchronous ones it surfaced as an unhandled rejection, which by Node's default terminates the process, so an application reflecting request data into `c.set.headers` or `status(...)` had a route-shaped input that could take the server down. Every write is now contained: an unsent head becomes the ordinary flat 500, and a head already on the wire ends the connection, because a status line cannot be recalled and a half-written body must not be left for the client to parse.

  `status(code, ...)` now throws a `RangeError` for a code outside 200-599 or a non-integer. A plain render carries its status to `writeHead` unexamined, so an out-of-range value used to fail at the socket, far from the handler that produced it.

- 86a555b: The roadmap contract surfaces are now shipped across the public packages: shared island triggers,
  typed content indexes and joins, client loader/action hooks, and unified static, dynamic, and
  intercepting boundary modes. WebSocket routes also support opt-in synchronous outbound validation
  through `sendSchema` + `validateSend`; invalid or asynchronous outbound frames fail closed while the
  default remains type-level only.
- 8c5f4cf: A route that declares an explicit finite `schema.bodyLimit` now publishes `nifra.body-bounded` route assurance evidence (source `route-schema`), the same as a route with a `schema.body`. Before this, the per-route transport cap bounded a body more strongly than the Content-Length `bodyLimit()` middleware - it also binds a raw `c.req.body` stream, which a Content-Length gate cannot - yet published nothing, so adopting the per-route cap could lower an app's L1 assurance level. `bodyLimit: "unlimited"` still publishes nothing, and the server-wide `maxBodyBytes` default is deliberately not evidence: it applies to every route whether or not anyone chose it.
- 99fc683: A thrown `status(...)` now costs close to what a returned one costs, and the guards throw one.

  `status(...)` is meant to be **returned** - from a `beforeHandle`, from a `derive`, from the handler. The one place a return cannot work is a helper called for effect: `requireSession(c)` decides the request is over from inside a call the handler makes, and only unwinding gets out of a half-finished handler. That is the whole remaining use of `throw`, and it now runs on the same lane as the return:

  - The lifecycle error path is synchronous again. It was `async`, so a thrown `status(...)` - which needs no `await` at all - still allocated a promise and resumed a microtask later. The `onError` hook loop moved to its own async method, so only routes that registered a hook pay for one.
  - The two remaining sites that turned a thrown `status(...)` into a `Response` before rendering it (the bare and contextless fast paths) now render it as the plain data it is, through the request's own finalizer.
  - `requireSession` / `requireUser` / `requireAuthorization` throw a `status(...)` render instead of building a `Response`. The bytes on the wire are unchanged - a 401 JSON envelope, or a 302 with a `location` - and on Node they now carry a `content-length` instead of being drained back out as a stream.

  **Behavior change:** what the guards throw is a `status(...)` render, not a `Response`. Code that catches a guard and tests `err instanceof Response` needs to stop doing that; nifra itself treats the two identically as control flow, so a guard thrown through a route behaves exactly as before.

  Measured on the Linux rig (4 server cores, 50 connections, medians of 5 x 2s; a `derive` that rejects, returning vs throwing the same `status(401, ...)`). Only within-runtime deltas are readable - the host was under other load, and the return arm is included in both columns as the control:

  | runtime | return | throw, before | throw, after |
  | ------- | ------ | ------------- | ------------ |
  | node    | 85904  | 74471         | 80136        |
  | deno    | 139477 | 85970         | 90355        |

  On Node a throw now lands within the run's own spread of a return. On Deno it does not: a throw still costs ~35%, and it costs the same whether the thrown value is a `status(...)` render or a `Response` - so what remains there is the unwind itself, not the rendering.

  That remainder is the runtime's, not the framework's. The same arms with no framework at all - a bare `Deno.serve` / `Bun.serve` / `node:http` handler answering identical bytes, one returning its payload and one throwing it - reproduce it, in CPU-microseconds per request:

  |      | return | throw | throw across await |
  | ---- | ------ | ----- | ------------------ |
  | node | 49.35  | +3.85 | +2.85              |
  | bun  | 22.55  | +1.83 | +3.99              |
  | deno | 18.89  | +7.62 | +11.03             |

  Against that, nifra's own rejection arms cost +3.35 (node), +3.41 (bun), +15.59 (deno). On node and bun the framework's entire remaining throw penalty _is_ the runtime's throw. On deno the runtime's throw-across-await alone accounts for ~70% of it, and the percentage reads worse than the others only because deno's baseline request is the cheapest of the three. Two candidate explanations were tested and ruled out: `Error.stackTraceLimit = 0` changes nothing (so it is not stack capture), and throwing three frames below the handler is no cheaper (so it is not proximity to the runtime boundary).

- 73d894d: `bodyLimit: "unlimited"` now actually skips the cap on every read path, not only on direct `c.req` reads. A route that declared the exemption alongside a `schema.body` (or that called `c.boundedJson()` / `c.boundedBody()` with no explicit cap) silently fell back to the server-wide `maxBodyBytes` and answered 413 at a bound the route had explicitly opted out of. The resolved route limit is now read through `UNLIMITED_BODY_BYTES` instead of `?? maxBodyBytes`, so `undefined` keeps meaning "the route opted out" everywhere rather than flipping to "use the default" at the reader. Routes that never declared `bodyLimit` are unaffected: their limit is resolved to `maxBodyBytes` at registration, exactly as before.

  An unlimited route no longer publishes the `nifra.body-bounded` assurance id. It used to earn the id from its `body` schema or from a declared numeric limit that `"unlimited"` then overrode, so the one route in an application with no ceiling at all was the one certifying that its body was bounded - and a policy built on that id passed exactly where it should have failed. The exemption is documented as covering the transport cap only: a route that pairs it with a `body` schema, or with `idempotency`, still assembles every delivered byte in memory before anything examines them, so an unlimited body belongs on `c.req.body` as a stream, bounded by the protocol it speaks.

## 2.14.1

### Patch Changes

- bf93902: The in-memory durable stores (`MemoryDurableEffectStore`, `MemoryApprovalStore`, `MemorySagaStore`) no longer perform a redundant deep clone when persisting a state transition. Stored records are already fresh and frozen, and reads still hand back isolated copies, so behaviour is unchanged while each transition allocates less.

## 2.14.0

### Minor Changes

- 701961a: New `raw<T>(response)` escape hatch keeps a hand-built `Response` inside the typed contract. A route
  that returns a bare `Response` - a Server-Sent Events stream, a file download, a signed token payload -
  previously inferred `res.data: never` on the client. Wrap the return as `raw<T>(response)` and the
  client sees `res.data` as `Jsonify<T>` while the route still ships the exact `Response` at runtime.
  Branded binary responses from `bytes()` keep their `Blob` typing; only an unbranded `Response` return
  falls back to `never`.
- 62133bf: Order-scoped hooks (`derive`, `decorate`, `beforeHandle`, `afterHandle`, `around`, `aroundCapability`,
  `onError`) are snapshotted into each route as it is declared, so one added after the last route was
  registered silently applies to nothing. This is the trap a route-registering factory sets: the app it
  returns has already declared its routes, so `app.use(requestId())` on it reaches zero of them.

  The server now detects this at seal - the first `listen()`, `fetch`, or `resolveNode` - and reports
  every order-scoped hook that covers no route, naming the hook kind and the call site so the fix (move
  it before the routes it should cover) is obvious. A previously-silent mistake now logs once at startup.

  New `unusedScopedHooks` server option: `"warn"` (default) logs the report, `"error"` throws a
  `FrameworkError` (`UNUSED_SCOPED_HOOKS`), `"off"` skips the check and its bookkeeping entirely. The
  report routes through a configured `logger`, else `console.warn`. Legitimate group scoping - a hook
  that intentionally covers only the routes declared after it - is never flagged, and app-global hooks
  (`onRequest`/`onResponse`/...) are unaffected because they are not order-scoped.

  The audit is a development-time diagnostic: it is guarded by `process.env.NODE_ENV !== "production"`, so
  any bundler that defines `NODE_ENV` strips it entirely from production builds - it adds zero bytes to
  the shipped bundle and zero per-request cost. It fires in development, test, and CI, where the mistake
  is caught, not in production.

- 8dffdf4: `.use(plugin)` no longer silently collapses the app's typed route registry to `any` when a plugin's own
  types are unpinned. A plugin whose parameter and return infer as `Server<any, any>` - an auth or router
  plugin that widened - now makes `.use()` return the non-callable `PluginTypeCollapsed` marker at the
  call site, rather than an `any` that only surfaces hundreds of lines away as `never`/`any` in the typed
  client. Build the plugin with `defineIdentityPlugin`/`defineContextPlugin`, or pin its input server
  type, and it threads the caller's registry and context unchanged.

  `serverFunctions()` now ships as such an identity plugin, so `app.use(serverFunctions(...))` keeps every
  route declared before and after it fully typed.

## 2.13.0

### Patch Changes

- e0b2dd6: Harden three regex-adjacent input paths against pathological input. The byte-range parser bounds an
  oversized `Range` header before the matcher runs rather than after; the problem-details type builder
  strips trailing slashes with a linear scan instead of a backtracking pattern; and the dev SSR
  import-graph specifier pattern no longer has an ambiguous whitespace group. Behavior is unchanged for
  valid input.
- 7535ce1: A direct body read on Node - `c.req.json()`, `c.req.text()`, `c.req.arrayBuffer()`, `c.req.bytes()`
  on a raw-body route - now reads straight off the socket instead of first building the Web `Request`
  the adapter had been deferring. The body cap is unchanged and still enforced by the same bounded
  reader: an over-cap `Content-Length` is rejected before buffering, a chunked body is still aborted
  mid-stream rather than buffered first, `clone()` inherits the cap, and `c.boundedBody(explicit)`
  still overrides it in either direction. `c.req` keeps its identity and every other member behaves
  as before. Net: a raw-body `POST` that reads through `c.req` gets a large throughput gain - roughly
  +65% on the JSON-body workload in the Bun HTTP framework benchmark on Node - and is no longer the
  slowest lane in a nifra app.
- 1704308: On Node, `c.text(...)` and `c.json(...)` now defer building the Web `Response`. The adapter writes a
  text or JSON body to the socket from a status, a header record, and the bytes directly, so the
  `Response` those helpers used to construct up front - about a quarter of the request budget on a
  small response - is built only if something actually reads the Web surface (a response hook,
  `app.fetch`, or user code touching `.headers`), and forwarded to from then on. The returned value is
  still a real `Response`: `instanceof Response` holds, the status, headers, and body are unchanged,
  and the content-type is byte-identical to what the eager `Response` carried. Bun and Deno, which hand
  the `Response` to their native server, are unaffected. Net: a plain text or JSON return on Node lands
  on the adapter's fastest write lane - on the Bun HTTP framework benchmark the text workloads (Ping,
  Query) go from roughly 0.75x of Fastify to level with it, and clear of Hono.

## 2.12.1

### Patch Changes

- fba30c7: A route that validates its body no longer arms the direct-read body cap on `c.req`. That lane
  already reads and bounds the body - at the route's own limit - before any derive, hook, or handler
  runs, so on a validated route the extra per-request cap only ever guarded a body that was already
  consumed. Dropping it removes a per-request write on the request object that, on V8, reshaped it
  every request and fed avoidable GC churn. Raw-body routes (no body schema), where a direct `c.req`
  read is the only body boundary, keep the cap exactly as before. Net: lower per-request allocation
  and a markedly tighter tail on validated `POST`/`PUT` routes, most visible on Deno.

## 2.12.0

### Minor Changes

- df100d3: Route-assurance rules can distinguish enforcement from assertion, and can select routes by data
  sensitivity.

  - **`requireProvenance`** on a rule: `"any"` (default, unchanged) accepts every evidence entry;
    `"runtime"` accepts only evidence installed by middleware, a plugin, or framework runtime policy
    and rejects an author's inline `schema.assurance` claim; `"declared"` is the inverse, useful for
    reviewing what handlers assert about themselves. Provenance is carried non-enumerably on each
    evidence entry, so existing reflected route descriptors keep their exact serialized shape.
  - **`requireCsrfWithAuthenticated`** on a rule: an authenticated route selected by that rule must
    also carry runtime CSRF evidence. Intended for rules covering cookie- or session-authenticated
    browser routes; bearer-only APIs have no ambient-authority exposure and belong in their own rule.
  - **`match.classificationAtLeast`**: select routes whose declared response classification is at
    least `"public"`, `"pii"`, or `"secret"`, so a policy can demand more of the routes that carry
    more.

  A failure message names the required provenance when it is not `"any"`, so the report says which
  kind of evidence is missing rather than only which id.

- 0efacea: Add a generic server `onStop` lifecycle hook and have OTLP tracing exporters flush and shut down automatically when attached to a server. Manual OTLP lifecycle calls remain available for standalone exporters.
- df100d3: Canonical project evidence: a single reflected snapshot of a project's routes, schemas, assurance,
  and capabilities, exported as `@nifrajs/core/evidence` (`snapshotProjectEvidence`). Tools that used
  to reflect the app a second time now project from the snapshot instead, so the manifest, the check
  report, and introspection cannot disagree about what the app declares.

  `createManifest` accepts the snapshot as `evidence` and skips its own reflection when given one. It
  refuses to emit a manifest whose route-assurance or capability evidence is failing, so a manifest is
  never a record of a project that does not pass its own gates. The previous `source` input still
  works; one of the two is required.

- b5f47c0: `__Secure-` and `__Host-` cookie name prefixes (RFC 6265bis) are now enforced, matched
  case-insensitively the way browsers match them. `serializeCookie` throws on a `Set-Cookie` that
  violates its name's prefix contract - `__Secure-` requires `Secure`; `__Host-` requires `Secure`
  and `Path=/` and forbids `Domain` - instead of emitting a cookie the user agent silently discards.
  `c.set.cookie`'s secure defaults already satisfy both contracts, so prefixed names work with zero
  configuration, and `c.set.deleteCookie` applies `Secure` to the deletion write for a prefixed name
  so the browser accepts the deletion (the failure mode behind Hono's CVE-2026-39410 class: a
  non-conforming deletion leaves the cookie alive after logout). The new `cookieNamePrefix(name)`
  export classifies a name as `"secure"`, `"host"`, or unprefixed. `@nifrajs/i18n`'s `localeDetector`
  applies `Secure` automatically when its persist cookie name carries a prefix.
- fc33c0f: The server type records which copy of `@nifrajs/core` declared it. `Server` carries a type-only
  `__nifraCoreVersion` brand holding the package's feature version (`major.minor`), exported as
  `NifraFeatureVersion`, so a hover over `typeof app` - or an assertion in a test - says which core an
  app is built against. Nothing is emitted at runtime and no field is allocated per server.

  Two copies of core in one build stay a compile error, as before; `nifra doctor` is what names the
  two install paths.

- c4e8bb0: New `errorLogDetail` server option controls how much of an unhandled error reaches the log for a 500:
  `"full"` (the default, unchanged - name, the error's own text as `detail`, and `stack`), `"message"`
  (no stack), or `"none"` (name only). None of it ever reaches the client; a 500 response is a bare
  `internal_error` either way. An error's text can quote the input that produced it, so an app whose log
  sink is outside its trust boundary can now narrow what is recorded - the sharper instrument stays the
  redacting logger (`jsonLogger({ valuePatterns: commonSecretPatterns })`), which scrubs tokens and
  emails out of `detail` and `stack` while keeping the diagnosis intact.
- 11d1658: `assure(app, evidence)` from `@nifrajs/core/assurance` publishes enforcement evidence from outside
  the plugin chain. When the thing enforcing a control is not a nifra plugin - an edge gateway, a
  service mesh, an outer framework that owns the shell wrapping the app - the assurance policy had no
  way to see it, and the only way to keep the app green was switching the affected rules off. The
  evidence can now be attached at the mount site or immediately before `serve`, after every route is
  registered:

  ```ts
  import { assure, NIFRA_ASSURANCE } from "@nifrajs/core/assurance";

  const app = buildApp();
  assure(app, { id: NIFRA_ASSURANCE.AUTHENTICATED, source: "edge-gateway" });
  serve(app);
  ```

  `scope` defaults to `global`, so the evidence applies to every route already registered; narrow it
  with `methods` and `paths` (absolute globs), or pass `scope: "subsequent"` to cover only routes
  registered after the call. Invalid evidence ids and `scope: "plugin"` fail closed at the call.

  Attached evidence always carries `declared` provenance - nifra did not install the enforcement and
  cannot observe it - so a rule with `requireProvenance: "runtime"` still rejects the route. Evidence
  declared through `withRouteAssurance` now carries the provenance it was given rather than always
  reporting `runtime`.

  It lives on the `assurance` subpath and applies through the ordinary middleware seam, so an app that
  never calls it carries none of this: the bare server bundle is unchanged.

- 8847825: Add `app.mountFetch()` for mounting an arbitrary fetch handler below a path prefix, with optional prefix stripping and platform argument forwarding. Mounted handlers are explicitly outside typed response-contract enforcement.
- 9a9346e: `merge()` now scopes a group's `onRequest` hooks to the group's own routes, following the same locality rule its `derive`/`beforeHandle` chains already obey: a `bodyLimit()` mounted on an uploads group no longer starts gating every route of the app that composes it in. The guard is a single route probe against a snapshot of the group's catalog, so requests outside the group pay one lookup and pass untouched; the group's Node-native hook twins are scoped the same way. Global assurance declared by a group's middleware follows the enforcement - it is folded onto exactly the merged routes, so `routes()` never claims a group's protection for parent routes its hooks do not see.

  A group with hooks but no routes is a middleware bundle: its hooks can only mean app-wide intent, so they are still appended globally, unchanged. Apps that relied on a route-carrying group's hooks running app-wide should register that middleware on the parent server with `.use()`.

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

- b045f9e: JSON bodies are now guarded against prototype poisoning. A payload carrying an own `__proto__`
  key, or a `constructor` whose value carries a `prototype`, is rejected with the same flat `400`
  as malformed JSON - before validation and before the handler. The new `protoPoisoning` server
  option selects the policy: `"reject"` (default), `"strip"` (delete the keys in place and
  continue), or `"ignore"` (opt out). The check covers the schema body lane, `c.boundedJson`, the
  streaming no-length path, and `\u`-escaped spellings of the poisoned keys; the transport-codec
  lane enforces the same policy on its own decoder via a matching `protoPoisoning` plugin option.
  The common clean payload keeps the runtime's native fast path - the guard is a single iterative
  pass over the parsed value, allocation-free, and benchmarks within noise of the unguarded
  baseline.
- 9a9346e: Routes and contract operations accept a `headers` schema, validated at the boundary alongside
  `body`, `query`, and `params`. Field names are materialized lower-case onto a null-prototype record
  before validation, so a hostile field name (`__proto__`, `constructor`) cannot reach
  `Object.prototype`, and repeated fields arrive already comma-joined by the platform. The validated
  result is available to the handler as typed data instead of ad-hoc `c.req.header(...)` reads, and a
  failure answers the same flat `400` as any other input-validation failure.

  The section flows through the rest of the surface: contract diffs report `headers` as its own
  breaking-change section, and OpenAPI generation emits the schema as `in: header` parameters.

- 9a9346e: Per-route transport body caps. A route or contract operation may declare `bodyLimit` - a byte count,
  or the explicit string `"unlimited"` paired with a `bodyLimitReason` that records why the route is
  exempt. The route's cap overrides the server-wide `maxBodyBytes` for that route only, so a single
  upload endpoint no longer forces the whole app's ceiling upward, and an exemption is a reviewable
  declaration rather than a silent absence. An invalid value - a cap that is not a non-negative safe
  integer, `"unlimited"` without a non-empty reason, or a reason given without `"unlimited"` - is a
  `RouteConfigError` carrying the `INVALID_BODY_LIMIT` code at registration, not a surprise at request
  time.
- dbc0b79: Signing-secret rotation. `signValue`/`unsignValue` (and the new `CookieSecret` type), session `secret`, and CSRF `secret` now also accept a rotation list: the first secret signs, any listed secret verifies, so keys rotate without invalidating live cookies, sessions, or CSRF tokens. Every listed secret must meet the 32-byte floor and an empty list throws; the single-secret path is unchanged.
- a5d3f5b: Add stable diagnostic codes, application-supplied rule packs, fix recipes, assurance bundles, contract lock snapshots, hydration assurance hooks, replay metadata, security verification rules, and idempotency proofs.
- 00819c5: `createToolHttpHandler` caps its JSON request body. The handler is standalone - it is not mounted on
  a server and so inherited no `maxBytes` - and used to read the body unbounded, documenting the limit
  as the mounting platform's job. It now defaults to 1 MiB (`DEFAULT_TOOL_MAX_BYTES`), configurable
  with `maxBytes`. An oversized body answers a flat `413` and a malformed `Content-Length` a flat
  `400`, both before the parse, so nothing oversized is ever materialized as a JS value.

  Running uncapped stays possible but must be declared: `maxBytes: "unlimited"` requires a non-empty
  `maxBytesReason`, and a reason without `"unlimited"`, or a cap that is not a non-negative safe
  integer, throws when the handler is created rather than at request time.

  **Breaking for bodies over 1 MiB.** A tool whose inputs legitimately exceed that must set `maxBytes`
  to its real ceiling, or opt out with a reason.

- e2d1939: Add typed tool contracts with shared fail-closed adapters, static verification work graphs, bounded provider-neutral agent turns, deterministic trajectory replay, and an explicit execution-policy seam with a non-isolating local process adapter.
- e83e6eb: A capability provenance rule that matches nothing is now a finding. Seam specifiers in
  `provenance.imports` and `provenance.routeModules` are compared with the text the code imports, so a
  rule written as `src/db` when the module is imported as `./src/db.ts` silently governed zero
  modules - the policy looked satisfied because nothing was ever attributed to it. `nifra check` now
  reports `unmatched-provenance-seam` for every declared seam no scanned source matched, with the
  nearest specifiers that were actually seen ("did you mean ...?") and a fix that points at rewriting
  the rule to match the import, or deleting it.

  `forbiddenImports` is deliberately excluded: zero matches there is the success state.

  A rule that is genuinely absent in some projects sharing one policy can opt out with
  `optional: true`, which suppresses the finding for that seam only.

### Patch Changes

- cd1732c: The body-size cap now holds on the bytes actually delivered, not on what the request declared.
  The `Content-Length` fast path re-checks the real byte count after the read: a source that hands
  over more bytes than it declared - a lying client or an adapter that decodes/expands the body
  upstream - is rejected with the same flat `413`, even though its header passed the fast-reject
  hint. One integer comparison on a buffer already in hand; the streaming lane already counted real
  bytes and is unchanged.
- 9a9346e: A contract operation's client-visible `body` and `query` types are now the schema's INPUT side, not
  its output side - matching what the inline registry already does. A schema that fills in defaults
  made the contract client demand the post-validation shape, so a caller had to send fields the schema
  exists to supply. Handler-facing context types are unchanged and still carry the validated output.
- 5f71c23: Cut iterator overhead from the async lifecycle chain, the static-header pass, and cookie signing.

  An array iterator declared inside an async function stays live across the `await` that follows it, so
  neither JSC nor V8 sinks it: the `beforeHandle`/`onError` chains paid 43ns per hook on Bun and ~9ns
  on Node for iteration alone. The static response-header pass paid it twice per header, once for the
  list and once for the pair destructuring (211ns per response on a 5-header set), and signed cookies
  paid it per digest byte (238ns per signature on Bun). All three now index directly.

- 3788b36: Walk arrays by index in the prototype-poisoning guard.

  A JSON body that is mostly array data was walked through the array iterator protocol, which JSC does
  not elide: on Bun a 9KB array of numbers cost 27us to guard instead of 2.2us, and the gap scaled
  with the body cap. The guard now indexes the array directly, which measures identically on V8 and
  removes the amplification on JSC.

- ae5338f: Cut per-request overhead on the JSON body lane and the Node adapter.

  The bounded JSON reader now returns the body read's own promise instead of running as an async
  function, so a framed JSON POST pays one microtask hop rather than several. The prototype-poisoning
  walk checks the suspect keys during the single enumeration it already performs instead of probing
  each node twice. The Node adapter memoizes Host-authority normalization, which repeats for every
  request of a deployment.

  No behaviour change: the same bodies are accepted, the same poisoning shapes are rejected or
  stripped, and the same Host values normalize to the same authority.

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

- bd5c624: Collapse the JSON body lane onto one guarded path and make the poisoning walk cheaper.

  Framed JSON bodies now take the runtime's fused `json()` at every size instead of splitting at 1KB,
  and the guard walks the parsed value directly - the raw-text substring pre-scan is gone, since it
  cost more than the walk it was meant to avoid. The walk itself only stacks object nodes, so scalar
  keys and scalar array elements no longer make the round trip through it.

  No behaviour change: the same payloads are accepted, and the same poisoning shapes - including ones
  spelled with `\uXXXX` escapes - are still rejected or stripped under `protoPoisoning`.

- e2bdd4a: `createToolHttpHandler` applies the prototype-poisoning policy to its JSON request body. A body
  carrying an own `__proto__` key, or an own `constructor` key whose value holds an own `prototype`,
  is rejected with the same `input_invalid` tool result as malformed JSON, so probing cannot
  distinguish a blocked payload from a syntax error. The handler is standalone (never mounted on a
  server), so it carries its own `protoPoisoning` option - `"reject"` (default), `"strip"`, or
  `"ignore"` - mirroring the server option. The body remains read unbounded; cap request size at the
  platform or server mounting the handler.
- f8b0097: A `.ws()` route's `maxPayloadBytes` is now enforced on every runtime, not only the ones whose socket
  implementation happened to police it. The declared cap travels with the upgrade outcome, so the Node
  bridge hands it to `ws` as `maxPayload`, and the Deno and Workers/`attachWebSocket` message paths
  measure the frame and close with `1009 message too large` instead of delivering it. A route that
  declares no cap is untouched and pays nothing: sizing a text frame costs a UTF-8 encode, so the
  measurement only runs where a cap exists.

## 2.11.0

## 2.10.0

### Minor Changes

- 15bffdd: Serve `public/` with byte ranges. Static files now advertise `accept-ranges`, answer a single-range request with `206` and `content-range`, return `416` for an unsatisfiable range, and publish `last-modified` with `if-modified-since` and `if-range` handling. HEAD reports the same `content-type` and length metadata GET does. `parseByteRange` moves to `@nifrajs/core/range` so the static handler and `@nifrajs/middleware`'s `rangeResponse` share one parser; the middleware export is unchanged.
- 15bffdd: Add request-bound data capability evidence, resumable bounded channel subscriptions, ISR tag
  invalidation for memory and KV stores, and dependency-free Open Graph image responses with an
  optional rasterizer seam.
- 15bffdd: Add standards-shaped range, conditional, content-negotiation, and multipart response helpers, plus public token-only data contracts and typed in-memory channel seams.

## 2.9.1

### Patch Changes

- 01e36fb: HEAD requests now answer via the matching GET route with identical status and headers (RFC 9110), on both the Bun native-route lane and the portable dispatcher. Previously a HEAD to a GET-only route returned a 405 JSON error, so custom headers and the declared content-type were lost. An explicitly registered HEAD route still takes precedence, and 405 Allow lists now advertise the implicit HEAD support.

## 2.9.0

### Minor Changes

- e05e56d: Improve hot paths across runtimes and the browser: a validated-POST fused lane for Bun/Deno Web
  requests (measured +12.7% Deno, +3.5% Bun on `POST /users`) plus a registration-compiled body
  validation/handler continuation shared by Web and Node-direct (about 9.6% faster than the generic
  body lane in-process), client route matching indexed on the core router instead of a linear scan
  (measured ~18x faster on a 100-route app), search-param parsing in one pass instead of O(keys²), and
  allocation-free fast paths for static asset URLs and safe SSR script serialization.
  Bare fused-lane Web requests with no active timeout or deadline now run on the lazy request
  context (the one the Node direct path already uses), with the platform - `c.env`, `c.clientIp`,
  `c.waitUntil` - carried through and `c.signal`/`c.budget`/`c.query` resolving lazily to identical
  values, pinned by a regression test. Measured +4.5% on a bare `GET /users/:id` on Deno. Routing
  also stops allocating a `{ pathname, search }` pair per request on the portable path.
  Node serving now keeps synchronous Web request middleware on the direct renderer, adapts in-place Web
  response middleware back to direct buffered writes, and avoids redundant params/body lifecycle stages
  for common validated reads. Header-only built-ins (`cache-control`, `powered-by`, and related response
  mutators) no longer clone buffered responses on Node.
  New portable middleware hook: `onResponseBody(body, headers, req, status)` - the post-serialization
  payload tier. The hook receives the FINAL framework-serialized bytes plus the mutable header view,
  and may return replacement bytes. On the Node direct writer the bytes come straight off the outcome
  record; on the Web serving paths they ride the framework-built Response as an inert tag (attached
  only once a body hook is registered), so no body stream is ever drained on any runtime. A
  handler-returned raw `Response` (a proxied fetch, SSE, a streamed page) is skipped by contract, a
  structured return (`{ body, status }`) can drop the body or change the status (an ETag `304`), and
  transforming those remains `onResponse`'s job. A body-observing middleware written this way
  measures at ~92% of a raw `node:http` server on the realistic route, vs ~50% through the full
  `onResponse` contract.
  New middleware hook: `onResponseRaw(response, req)` - the raw-response tier. It runs ONLY for
  responses the payload tier skips (streams, proxied fetches, and framework-generated error
  responses); a framework-serialized JSON body stays on `onResponseBody` and, on Node, on the direct
  socket writer (the raw hook self-pairs with a no-op native twin, so registering one does not force
  the fallback path). Together the two tiers cover every response without double-processing any.
  Response-body tagging is now scoped per app instance instead of process-wide: one app registering a
  body hook no longer makes unrelated apps in the same process pay for tagging, `merge()` keeps the
  tag readable across merged apps, and a foreign Response carrying a look-alike marker is not treated
  as a framework-serialized body.
  Bodiless statuses are normalized on every render path: a handler returning a `204`/`205`/`304` (or
  a body hook converting to one, e.g. an ETag `304`) always ships with no body and no
  `content-length`, on the Web paths and the Node direct writer alike.
  Response-header records are built null-prototyped everywhere user-influenced names can land in
  them, so header names like `__proto__` stay data instead of touching the record's prototype; the
  header view over Node outcomes also resolves names via a one-time per-request index instead of
  scanning the record on every get/set (measured at roughly a fifth of the framework's own CPU on a
  realistic middleware-carrying route).
  Guarded response headers (a raw `fetch()`ed Response) are now detected with a reversible probe
  before any header hook runs, instead of catching the mutation `TypeError` and re-running the hook
  against a clone - a hook that itself throws `TypeError` no longer runs twice. Framework-constructed
  responses stamp their headers as known-mutable at construction, so the hot path answers that
  question with a single weak-set lookup and only a handler-returned foreign `Response` ever pays the
  probe, once per headers object.
  New portable middleware hook: `onResponseHeaders(headers, req, status)` - the recommended shape for
  response middleware that only reads or writes headers. One implementation runs on every runtime: on
  the Web serving paths it mutates the response's own `Headers` inside the normal response walk (no
  clone), and on Node it self-pairs as a native hook against the outcome record, so registering one
  never forces the Node adapter off its direct socket writer the way a full `onResponse(res:
Response)` hook does.
  Native Node hook lanes now engage as a unit - the response-side native hooks run only when the
  request side is native too - which makes the native request context's identity stable across a
  request; the context also carries `url`, and both are documented so middleware twins can key
  per-request state on it. Building a Web `Request` from a Node request fills its header list once
  from a plain record instead of copying a prebuilt `Headers` a second time.
  Query and cookie parsing intern repeated key names on V8-based runtimes (Node, Deno) through a small
  bounded cache - V8 pays ~13x to store a freshly-sliced string key on the null-prototype records the
  parsers build, so handing back the first-seen key makes the store take the fast path. High-cardinality
  or oversized keys bypass the cache and behave exactly as before, and JSC (Bun) skips the scheme
  entirely (it has no such cost).
  When any route registers `onResponseBody`, every JSON response with caller-set headers (the common
  shape once a route has middleware) stopped pre-building a throwaway `Headers` instance just to
  check for an existing `content-type` - that instance was immediately handed to `new Response()`,
  which does its own header ingestion regardless, so the pre-build was pure waste. The check now runs
  against whatever shape the headers already are (a plain record gets a shallow copy only when
  `content-type` is absent; an already-built `Headers` is mutated in place, as before) and that result
  goes straight into the `Response` constructor. Deno/V8 charged far more for the discarded `Headers`
  instance than Bun/JSC did - measured previously as the entire gap between the payload tier's Deno
  row and its own raw ceiling on the realistic-shape benchmark; that row now leads every peer
  framework and sits within a few percent of raw `Deno.serve` again.
  On Deno, JSON responses that carry caller-set headers are now built as a bare `Response` whose
  headers are set individually afterwards, instead of handing the header record to the constructor -
  Deno charges far more to ingest a header-record init than to mutate a built response's `Headers`.
  The runtime's own `Response.json` content-type is probed once and reused, so the wire contract is
  exactly what `Response.json` ships on that runtime, and Bun keeps the constructor path it measures
  faster on. Measured +7% on the realistic middleware GET row and +12.7% on its body-hash variant;
  with this, the realistic Deno rows lead the closest peer framework on both GET and POST.
  The native header view's one-time name index is now authoritative for every operation, including
  writes of names not yet present: setting a new header no longer walks and lowercases the whole
  record on the way in, which had made each fresh `set()` cost grow with the headers already written
  (measured +2.2% end to end on the realistic middleware-carrying Node GET row). Case-insensitive
  reads still cover the record as first seen plus everything written through the view; a native twin
  writing the record directly uses lowercase names - the wire form the record documents.
  New response tier: `app.responseHeaders(record)` (and `responseHeaders` on a middleware bundle) for
  response headers with no per-request decision behind them. Declaring them registers no response hook,
  so the values fold into response construction - one prebuilt init for JSON renders, one record merge
  where the request set its own headers - and an app whose response middleware is only static keeps the
  lanes a hook closes: Bun's fused native routes, and the Node direct socket writer that a full
  `onResponse` gives up. They still apply to every response a hook would cover (success, error,
  404/405, timeout, short-circuit), byte-identically to registering the same names as an
  `onResponseHeaders` hook, on every runtime - pinned by parity suites over `app.fetch`, the Node
  adapter's own socket writes, and the Deno serve path. Declared headers are DEFAULTS: a value the
  request produced (`c.set.headers`, or a response hook) wins, whatever casing it used, and one name
  spelled two ways still ships as one header line. Names are lowercased once at wire-up; a non-string
  value, an invalid name, `__proto__`, or a name the render owns (`content-type`, `content-length`,
  `transfer-encoding`, `set-cookie`) throws a `TypeError` there instead of surfacing on the wire.
  Declarations made before any response hook merge into one record; one made after a hook registers as
  an ordinary header hook so registration order is preserved.
  `securityHeaders()` and `poweredBy()` (in its default respect-existing configuration) now declare
  their headers instead of writing them from a hook: measured +11% on a bare Bun `GET` behind
  `securityHeaders()`, within noise on Node and Deno (where the per-response header writes, not the
  response walk, dominate). Middleware whose headers depend on the request keeps the hook - `cors`
  reflects an origin, and `cacheControl` gates on method and status.

## 2.8.2

### Patch Changes

- f7d68e8: Numeric limit options (body/payload byte caps, TTLs, cache sizes, concurrency, ISR revalidate windows) are now validated at construction and throw a `RangeError` on non-finite or out-of-range values instead of silently disabling the bound - a `NaN` cap previously made `size > max` comparisons fail open. JWT `requiredClaims` now checks own properties only, so inherited names like `toString` no longer satisfy a required claim. `@nifrajs/mcp-db` gates multi-statement input with a real tokenizer, bounds `run_query` materialization to `maxRows + 1` via a wrapping subquery, and skips SQLite planner pseudo-nodes when verifying the table allowlist. `nifra scaffold` refuses to write through symlinked route directories.

## 2.8.1

### Patch Changes

- 78d66a4: Node serving got measurably faster - ahead of Fastify on every workload in our benchmark, where it previously trailed by ~2%. Three changes, all behavior-preserving:

  - Buffered responses (node-direct JSON and SSR body outcomes) now declare `Content-Length` instead of falling back to `Transfer-Encoding: chunked` - a known-length body never needed chunked framing, which cost extra wire bytes and client parsing on every response, and no other runtime chunked these.
  - The socket-peer platform object is built once per connection and reused across keep-alive requests (the peer address cannot change mid-socket).
  - Routing on Node now splits pathname/search straight from the origin-form request target; the absolute URL is only synthesized if something actually reads `c.req.url`. `RequestSource` gained an optional `urlParts` field for sources that already hold the split target.
  - An absent-header probe no longer falls through to the source's `Headers` object: a source-implemented `header()` returning `null` is authoritative. The fallthrough was materializing a full `Headers` on every POST (the body lane's `transfer-encoding` check), measured at ~4% of request CPU - the POST lane on Node is ~9% faster without it.

- 93fdc89: Fix the unhandled-request-error log so it carries the error's own message.

  The record is built by spreading the caller's fields and then setting the framework's own keys, so
  `level`, `message`, and `time` always win. The error log passed the thrown error's text as `message`,
  which meant it was overwritten by the log message itself and never reached the sink:

  ```json
  {
    "method": "GET",
    "path": "/boom",
    "name": "Error",
    "message": "unhandled request error",
    "stack": "Error: kaboom\n at ..."
  }
  ```

  The real text survived only incidentally inside `stack`, and was lost outright for a non-`Error`
  throw, which has no stack to hide in. It is now emitted as `detail`, matching the response-contract
  logs:

  ```json
  {
    "method": "GET",
    "path": "/boom",
    "name": "Error",
    "detail": "kaboom",
    "stack": "Error: kaboom\n at ..."
  }
  ```

  This is a shape change for anything parsing these lines. A consumer reading `message` on an error
  record now gets the constant `"unhandled request error"` in every case rather than sometimes-there
  diagnostic text - it was already that constant, so nothing loses information, but a dashboard or
  alert grouping on that field should move to `detail`.

## 2.8.0

## 2.7.1

### Patch Changes

- 52c89e0: Query-validated routes now take the fused Web lane. A route whose only lifecycle step is a query schema (no body/params schema, no hooks, no idempotency/ledger, no validation-error recovery) compiles parse + validate + handler + respond into one closure: with a sync validator and handler there is no lifecycle promise at all. Semantics are unchanged - the 422 contract, thrown-Response control flow, repeated-key promotion, async validators, `c.set`, decorations, and `merge()` all behave exactly as the generic lane, and any recovery hook or wrapper keeps the route on that lane. This is the biggest win for validated GET endpoints on V8 runtimes (Node, Deno), and it speeds up Bun too.

## 2.7.0

## 2.6.1

### Patch Changes

- 5840c98: Two hot-path costs removed. On Bun, the socket peer address is now resolved lazily: `c.clientIp` keeps its documented raw-peer behavior, but the underlying `requestIP()` lookup (surprisingly expensive per request) only runs when something actually reads it - trust-mode routes still resolve it before the handler. On Node, buffered SSR responses no longer clone the response-header record (and every Set-Cookie array) before `writeHead` - the producer already hands over response-normalized names and values.

## 2.6.0

### Patch Changes

- e6349e5: Security hardening across input parsing and code generation. Every regex that runs on caller-influenced input (URL paths, route patterns, stylesheet and SVG sources, manifest text) is now linear - no polynomial backtracking on adversarial input. SVG preamble stripping and tag removal can no longer splice removed delimiters into new markers. Static file serving rejects `..` traversal in the request form outright and confines the resolved path with a `relative()` containment check. Generated code embeds strings through an escaper that neutralizes `</script>` breakout and the U+2028/U+2029 line separators, and HTML entity decoding resolves `&amp;` last so double-encoded entities cannot double-unescape.

## 2.5.0

## 2.4.0

### Patch Changes

- 138bfba: Route precedence now has one home: a `sortRoutesBySpecificity` helper on `@nifrajs/core/pattern` orders compiled routes most-specific-first (a static segment beats a dynamic one). The web router, the mock server, and the editor plugin all order routes through it, so which file a path resolves to stays identical across runtime, client, and editor.

## 2.3.0

### Minor Changes

- 6f5b3ad: Assurance rules can match a CLASS of capability rather than a list of token names.

  ```ts
  { name: "authenticated-write", match: { access: "write", zone: "domain" }, require: [AUTHENTICATED] }
  ```

  Naming exact tokens is precise but closed. A rule listing `db.write` does not cover `storage.write`, so
  every policy has to enumerate every write in the system, and a capability introduced next year escapes
  the rule until someone remembers to widen it. `access` and `zone` are read from the capability
  definitions, so the rule is keyed on what the capability IS - a new token is covered the day it is
  declared.

  Both constraints must hold for the SAME capability: a route that reads business state and writes an
  audit log does not satisfy `{ access: "write", zone: "domain" }` by combining halves of two tokens.

  The selectors resolve through the capability definitions, so `evaluateRouteAssurance` takes them via a
  new third argument (`{ definitions }`) and `defineAssuranceConfig` refuses a policy that uses them
  without a `capabilities` block. Without definitions such a rule could only ever match nothing - and a
  rule that matches nothing does not fail, it lets the route fall past to whatever laxer rule comes next.

- 85b354d: Assurance rules can match on a route's declared capabilities, and a misspelled selector key is now an error.

  ```ts
  { name: "authenticated-write", match: { capabilities: ["db.write"] }, require: [NIFRA_ASSURANCE.AUTHENTICATED] }
  ```

  A path glob is the wrong tool for "anything that writes must prove who asked": it breaks when a route
  moves, and it cannot see a route that acquires the capability later. The declared tokens already reach
  reflection, so a policy can be written against what a route DOES. Matches when the route declares any of
  the listed tokens.

  Every `create-nifra` template ships this rule, which is what stops a server function - a public POST
  endpoint whose arguments the caller controls - from shipping unauthenticated.

  The selector is rebuilt from an allowlist of known keys, so an unrecognised one used to be dropped
  silently. A selector that loses its only constraint matches EVERY route, so the rule swallows
  everything after it - in a policy whose first rule is the lenient one, a single typo disabled the rest
  of the file. Unknown selector keys are refused rather than ignored.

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

- ea0a27f: Capability provenance says when it could not finish, instead of reporting a clean project.

  The reachability walk stops at a module count and an import depth so a pathological graph cannot hang
  the check. Hitting either limit used to end the walk quietly, and the route came back covered - a
  passing report whose subject was partly unexamined, which is the shape of failure this whole gate
  exists to prevent.

  Both limits now produce a `provenance-truncated` finding naming the route and the chain that reached
  it, the check fails, and the lockfile refuses to record a snapshot taken from a truncated walk.

- b271164: Add `responseContract()`, an opt-in plugin that makes a route's declared `response` schema hold at runtime.

  A `response` schema is a lower bound: it says "at least these fields", never "only these". A handler
  that returns a database row satisfying it also ships every other column, and nothing points at it -
  TypeScript's excess-property check does not reach a handler's return position, and the client's type
  reports the contract rather than the bytes. The result can appear with no code change at all: add a
  column, and the next deploy ships it to browsers.

  ```ts
  import { responseContract } from "@nifrajs/core/response-contract";
  app.use(responseContract("enforce"));
  ```

  - not installed (default) - unchanged behaviour, and the lane is absent from the bundle entirely.
  - `"warn"` - checks each response, logs the undeclared fields by name, serves the payload unchanged.
  - `"enforce"` - serializes the validated value, so undeclared data cannot reach the wire.

  Enforcement follows the schema's own semantics, since Standard Schema exposes `validate` and no way to
  enumerate declared keys: a stripping schema (Zod, Valibot) yields a cleaned value, while a strict one
  (`@nifrajs/schema`'s `t.object`) reports issues and the response becomes a 500 with the detail logged
  rather than returned. Routes with a `response` schema leave the fused and native fast paths while this
  is enabled, the same trade an idempotent route makes.

  It is a plugin rather than a server option so that apps which do not use it do not carry it: as an
  option the check was statically imported by the kernel and cost every app ~0.5 KB gzip, which the
  bundle-size gate caught. Behind the `@nifrajs/core/response-contract` subpath the lane arrives only
  when installed, and the kernel keeps just the install seam (~0.2 KB).

- 5fe332a: A route can declare that it returns bytes, and the client types it as `Blob`.

  ```ts
  import { bytes } from "@nifrajs/core/binary";

  app.get("/invoice.pdf", async (c) =>
    bytes(await render(c.params.id), {
      type: "application/pdf",
      filename: "invoice.pdf",
    })
  );
  ```

  Sending bytes was always possible - return a raw `Response` - but a raw `Response` is exactly what the
  typed client cannot describe. So a download route needed a `// nifra-expect raw-response` pragma to
  quiet the drift advisory, and its caller got no type at all. One category of endpoint sat outside the
  contract the framework is otherwise strict about.

  `bytes()` closes that. The brand it carries is a phantom - nothing is added to the value at runtime -
  and it exists so the type can say a thing the value cannot: that these bytes are the payload rather
  than a serialization accident. A plain `Response` is unaffected and still types as it did.

  `filename` handles anything a person can type. Characters that would end the header value early are
  stripped, and a name ASCII cannot carry is encoded per RFC 6266 (`filename*=UTF-8''...`) rather than
  throwing - setting a header containing `\u62a5\u544a.pdf` or an emoji raises, which on a download route
  would be a 500 for the ordinary act of naming a file, and the name is usually the user's own.

- d2840ac: A safe-method route that can reach a domain write is reported once, with the fix it actually has.

  It used to draw two findings giving opposite advice: `undeclared-capability-evidence` (declare what you
  reach) and `safe-method-domain-write` (a safe method may not declare a domain write). Both are correct
  and together they are a dead end - the route cannot declare its way out, because the declaration was
  never the problem.

  Reach is computed from the module that registers a route, so a read endpoint sitting beside a write
  seam has write powers in scope. The new `unconfined-write-reach` finding says that, and says to move
  the route or the effect. Still an error, and the report still fails; a GET that explicitly DECLARES a
  domain write is unchanged, because that one really is an HTTP semantics mistake.

### Patch Changes

- ea0a27f: A durable table prefix cannot collide after PostgreSQL truncates it.

  **Breaking for prefixes longer than 45 characters**, which now fail at construction rather than later.
  PostgreSQL truncates identifiers to 63 bytes, and this adapter appends up to `_records_reconcile` (18)
  to the prefix. Two distinct prefixes long enough to be cut short became one table name, silently
  sharing state between what the caller believed were separate deployments. The accepted length now
  reserves the longest suffix, so an accepted prefix survives truncation intact.

  Both adapters also assemble their statements through a tagged template that validates every
  substitution as an identifier at the boundary, so the check is at the seam rather than trusted from a
  caller several frames up.

- 8c77d47: The response size limit is reachable, applies to text as well as JSON, and never applies to a download.

  ```ts
  client<App>(url, { maxDecodedBytes: 64 * 1024 * 1024 });
  ```

  `maxBytes` lived under `transport`, whose `codec` is required - so raising your own response limit
  meant opting into a versioned transport representation you had not asked for, and the call did not
  compile without it. The 16 MB default protected everyone while the knob was reachable by nobody. It is
  a top-level option now, with a doc comment saying what it bounds.

  It bounds text as well as JSON, because a 2 GB string costs what a 2 GB object costs and one number
  should answer for both. It deliberately does NOT bound a binary body: that is a download, and a size
  limit on a download is a bug rather than a defence.

  Exceeding it is a result, not a throw: `{ ok: false, status: 0, error: { error: "response_too_large" } }`,
  the shape a timeout already takes. It used to throw a `TransportCodecError` straight out of the client,
  which meant the only safe way to use the option was the try/catch the client's contract exists to
  remove. The older `transport.maxBytes` spelling still works and still wins for the transport path.

- ea0a27f: The same-origin check works behind a TLS-terminating proxy, and both seams that use it now agree.

  Nifra had two of these - the WebSocket handshake's cross-origin default and the server-function mount -
  and they answered differently for one request, so a browser that could open a socket was told its POST
  was cross-origin. `isSameOriginRequest` from `@nifrajs/core/server` is now the single owner.

  The rule it encodes: the host must match, and the Origin's scheme may be equal or STRONGER, never
  weaker. A server behind Cloudflare, a tunnel or an ingress sees a plain HTTP socket, so `request.url`
  says `http:` while the browser correctly reports an `https:` page - the shape almost every deployment
  produces. Comparing full origins rejects it, which is not the stricter option but an outage: measured,
  every server-function POST returned 403 behind a terminating proxy, while the cross-origin caller the
  comparison aimed at had already been rejected on the host alone. The reverse - an `http:` page against
  an `https:` request URL - is a downgrade with no legitimate cause, and is refused, as is any Origin
  that is not an http(s) page origin at all.

  `X-Forwarded-Proto` is still not read, and that is the point: a forwarded header is attacker-controlled
  unless something upstream is proven to overwrite it, so trusting one by default would hand every
  unproxied deployment a spoofable origin check. Ordering the two schemes reconciles them without it.

## 2.2.0

### Minor Changes

- a4645e2: Support path segments that are part literal, part parameter.

  A route segment had to be wholly static, wholly a parameter, or wholly a wildcard. `/:key.txt`,
  `/post-[id].html` and `/[locale]-sitemap.xml` did not merely fail to match - they failed to
  **compile**. The trigger was an IndexNow key-verification file, which the protocol requires at
  `<origin>/<key>.txt` with the key coming from deploy-time config, and at the root, because a key
  served from a subdirectory only authorises URLs beneath it. The workaround was an exact-match check in
  the app's server entry, which moved a routing concern out of the router and never ran in dev.

  Both spellings now work: `:key.txt` in a route pattern, and `[inKey].txt.tsx` as a file route. The
  parameter name is the longest identifier run after `:`; everything else in the segment is literal.
  Precedence is static > mixed > param > wildcard, decided by shape rather than registration order, so
  `/robots.txt` still beats `/:key.txt` and `/jobs/:id.txt` beats `/jobs/:id`.

  Inside a mixed segment, `[[optional]]` and `[...catchAll]` are **rejected** at build time rather than
  given a meaning: there is no sensible absent form for `/[[locale]]-feed.xml`, and a catch-all captures
  the rest of the path, which a trailing literal can never follow.

  **Literal colons keep their meaning.** A `:` that follows an identifier character and runs to the end
  of its segment is literal, so the established RPC-style action shape - `/v1/things:batchGet` - still
  routes as written rather than capturing `batchGet` into a parameter named after the verb. Mixed
  parameters remain available everywhere they are unambiguous: at the start of a segment (`/:key.txt`),
  after punctuation (`/post-:id`), or with a literal suffix (`/v:major.json`). A `:` not followed by a
  valid identifier start (`/ratio:2`) is literal as before.

  Mixed siblings are ordered by ONE total comparator shared between the server's trie router and the
  browser's matcher. Ordering by literal weight alone left ties broken differently on each side, so
  `/bar.:value` and `/:value.foo` could resolve to different routes for the same URL - visible only as a
  soft navigation rendering the wrong page.

  Adding a mixed pattern can also make a previously unambiguous path ambiguous: with both `/jobs/:id` and
  `/jobs/:id.txt` registered, `/jobs/a.txt` now matches the mixed route with `id="a"` where before it
  could only match the bare param with `id="a.txt"`. Deterministic, and only for apps that opt in by
  registering a mixed pattern.

  An app that registers no mixed segment allocates nothing for this and pays one `undefined` check on
  the match path. The rejected-parameter hint added in the previous release is removed - `:id.json` was
  the shape it explained, and `:id.json` now compiles.

### Patch Changes

- 5f460db: Fix `nifra init-agents`, and explain rejected route parameters.

  `nifra init-agents` failed for every installed user with `Cannot find module 'create-nifra/agent-files'`.
  The `./agent-files` subpath resolves through the `bun` condition to `src/agent-files.ts`, which the
  published tarball did not contain - the package shipped `dist` and the templates only. It now ships
  that source file, so the subpath resolves from a real install. Reproduced from a packed 2.1.0 tarball
  before and after.

  An invalid route parameter now says why. Route grammar is per-segment - a segment is wholly static or
  wholly a parameter - so everything after the colon is the name, and `/v/:id.json` asks for a parameter
  literally called `id.json`. The previous `invalid parameter ":id.json"` read as a typo rather than a
  rule; the message now names the limitation and gives both ways out (`/v/:id/json`, or capture the whole
  segment and split it in the handler). Reserved names, an empty name, and a name that is invalid for
  some other reason each get their own explanation instead of sharing one.

  Note for anyone who has hit this: a segment that merely _contains_ a colon without starting with one,
  such as `/a/pre-:id`, is a literal static segment and captures nothing. That is deliberate - a colon is
  legal inside a URL path segment (`/v1/things:batchGet`) - and is now covered by a test that documents it.

- e713cab: Let a route loader answer 404 and 410.

  A matched route whose loader finds nothing had no supported way to set its page's status, so the path
  of least resistance was to return empty data and render "not found" inside a **200**. That is a soft
  404: search engines penalise it and keep the dead URL indexed, and because the page looks correct in a
  browser it ships and stays shipped. It is the most common page shape there is - a detail route whose
  record may not exist.

  `notFound()`, `gone()`, and `statusPage(status)` are thrown from a loader, the way `redirect()` already
  is. They render the `_404` page - or `_410.tsx` / `_<status>.tsx` if the app authored one - inside the
  normal layout chain, hydrated, at the right status. A `headers` option carries the cache policy each
  status wants: a 404 may be racing publication and wants a short TTL, while a 410 is a promise that the
  URL is permanently gone. Typed `never`, so a loader narrows without a redundant `return`.

  410 is not a pedantic 404: it tells a crawler to drop the URL instead of re-fetching it for weeks.

  Existing behaviour is unchanged by construction. The signal is a branded `Response` and the brand is
  checked before the verbatim pass-through, so `throw redirect(...)`, `throw new Response(...)`, and a
  real `Error` reaching `_error` all behave exactly as before. Client-side navigation and prerendering
  already handle a non-ok render correctly and now have tests pinning that: a soft-nav falls back to a
  full navigation and lands on the same page, and a prerendered path whose loader signals is omitted
  from the build rather than baked as a static 200 shell.

  `renderPageResult` gains a `headers` option. `content-type` and the ISR freshness header stay
  framework-owned and cannot be overridden through it.

  Also trims the router's rejected-parameter message added in the previous release. The explanation cost
  ~0.3 KB gzip in every bundle; it now states the grammar rule and the two ways out without building an
  example path, which is a third smaller and keeps the base bundle inside its budget.

- 6aa0aac: Add `previewEndpoint` for draft/preview mode, and make transport codec decode errors uniform.

  `previewEndpoint({ secret, draftSecret })` is a `fetch` handler for the link your CMS's "Preview"
  button points at: it checks the preview token in constant time, turns draft mode on with the signed
  `__nifra_draft` cookie, and redirects the editor to the requested page. It is the link-borne sibling
  of `revalidateEndpoint`, and it exists because gating the route by hand means writing two checks that
  are easy to get subtly wrong and that fail silently when you do - the token compare must not exit
  early on the first wrong character, and the `?to=` destination must not be allowed off-site
  (`//evil.com` and `/\evil.com` both start with a slash yet navigate away). Wrong or missing token
  gives `401`, an off-site destination `400`, and success a `302` carrying `Cache-Control: no-store`
  so no shared cache can replay one editor's draft session to a visitor. Param names, the fallback
  destination, and cookie lifetime/path/`Secure` are all configurable.

  `decodeTransportFrame` and `decodeTransportResponse` now raise `TransportCodecError` for a malformed
  payload instead of letting the underlying `SyntaxError` through, with the original kept as `cause`.
  Every other failure in that module was already a `TransportCodecError`, so a malformed payload - the
  likeliest hostile input - was the one case that slipped past callers catching the documented error
  type. `TransportCodecError` accepts an `ErrorOptions` second argument to carry that cause. Bytes that
  are not valid UTF-8 take the same path: the `TypeError` from the strict decoder used to escape ahead
  of any codec, so the one input that never reached a codec at all was also the one that reported
  differently from every other decode failure.

## 2.1.0

### Minor Changes

- bd294bb: Add `executeCapability()` as a correlated, policy-aware effect boundary.

  - Correlate intent and terminal evidence with a random `effectId`, record committed/failed outcomes
    automatically, and combine request cancellation with bounded async `aroundCapability()` admission
    policies while preserving the synchronous `useCapability()` path.
  - Retain idempotency results for every completed response, including non-2xx outcomes, so a retry
    cannot repeat an effect that succeeded before a later handler failure.
  - Add durable approval, effect journal, saga/compensation, and reconciliation primitives behind the
    `durable-execution` subpath, plus token-only OpenTelemetry effect spans from `@nifrajs/otel/effects`.
    Reconciliation supports bounded cursor pages, approval resume tokens stay out of ordinary error
    serialization, durable terminal states are monotonic, crash ambiguity has an effect-ID-bound operator
    resolution API, and unmatched effect spans have bounded retention.
  - Add one shared owned-effect scope across capabilities, saga execution, compensation, idempotency
    evidence, durable transitions, and telemetry. An explicit `markIdempotencySafeToRetry()` outcome
    releases a resolved 5xx only while the scope proves no effect began.
  - Add negotiated, versioned transport codecs with bounded plain-JSON and rich-wire adapters for HTTP,
    the typed client, loader NDJSON, and WebSocket frames.
  - Add Postgres, SQLite, and Durable Object durable-execution adapters with one reusable conformance
    suite, plus leased reconciliation workers with bounded pages/concurrency, durable cursors, filters,
    cancellation, backpressure, and token-only metrics.

- d3aac63: Add `@nifrajs/core/wire`: a rich-type JSON codec (`encode` / `decode` / `stringify` / `parse`) for RPC
  bodies, loader payloads, and WebSocket frames.

  Plain `JSON` drops `undefined`, stringifies `Date`, nulls `NaN`/`Infinity`, loses `-0`, throws on
  `BigInt`, and has no notion of `Map`, `Set`, `RegExp`, `URL`, `ArrayBuffer`, or typed arrays - so a
  typed client can receive a runtime value whose shape diverges from the type it inferred from the server.
  The codec round-trips all of those exactly, preserves shared-reference identity, and encodes cycles as
  back-references instead of throwing. Malformed input decodes to a typed `WireDecodeError`; functions and
  symbols are rejected on encode rather than silently dropped. Decode is secure by default: object keys
  cannot mutate prototypes, every node shape is validated, and configurable node/depth/collection/byte
  budgets reject resource-exhaustion payloads.

## 2.0.0

### Major Changes

- 82676e0: Optional server systems are now opt-in `.use()` plugins installed from dedicated subpaths - never server options, side-effect imports, or process-global registries.

  - Enable request idempotency with `.use(idempotency())` from `@nifrajs/core/idempotency-plugin` - pass `{ store }` for a durable app-wide default. The `idempotencyStore` server option is removed.
  - Enable the per-request effect ledger with `.use(effectLedger({ sink }))` from `@nifrajs/core/effect-ledger`. The `effectLedger` server option is removed.
  - Enable MCP declarations (`.tool()`, `.resource()`, `.prompt()`) with `.use(mcp())` from `@nifrajs/core/mcp`. The package root does not activate them implicitly.
  - Enable typed SSE routes (`.sse()`) with `.use(streaming())` from `@nifrajs/core/sse`.
  - Enable WebSocket routes (`.ws()`) with `.use(websocket())` from `@nifrajs/core/ws`. The old `import "@nifrajs/core/ws"` side-effect no longer installs the runtime.
  - A route that declares one of these without its plugin installed fails loudly at registration, so a gate can never be silently dropped by a forgotten plugin.

  Each plugin installs its runtime on that server instance only - two servers in one process never share opt-in state. Merging a configured sub-app with `.use(subApp)` carries its installed runtimes across.

  A `server()` that uses none of these pulls none of their code into its bundle, so the minimal server footprint is smaller.

  Migration:

  ```ts
  // before
  server({ idempotencyStore, effectLedger: { sink } });

  // after
  import { effectLedger } from "@nifrajs/core/effect-ledger";
  import { idempotency } from "@nifrajs/core/idempotency-plugin";
  import { mcp } from "@nifrajs/core/mcp";
  import { streaming } from "@nifrajs/core/sse";

  server()
    .use(idempotency({ store: idempotencyStore }))
    .use(effectLedger({ sink }))
    .use(mcp()) // if the app declares tools/resources/prompts
    .use(streaming()); // if the app declares .sse() routes

  // WebSocket apps:
  // before: import "@nifrajs/core/ws"; server().ws(...)
  // after:  import { websocket } from "@nifrajs/core/ws"; server().use(websocket()).ws(...)
  ```

  Standalone callers of `app.resolveNode()` opt in with `.use(nodeDirect())` from `@nifrajs/core/node-direct`. The `@nifrajs/node` adapter installs it on `serve(app)` automatically, so normal Node deployments need no change and keep the direct JSON fast path.

- a7b1d60: WebSocket routes are now enabled with `.use(websocket())` from `@nifrajs/core/ws`, matching every other opt-in system. The old `import "@nifrajs/core/ws"` side-effect no longer installs the runtime.

  The runtime installs on that server instance only (no process-global), so `app.ws()` without the plugin fails loudly at registration. Adapters and `@nifrajs/workers` still import `attachWebSocket` / `TopicRegistry` from the same subpath.

  ```ts
  // before
  import "@nifrajs/core/ws";
  const app = server().ws("/chat", handler);

  // after
  import { websocket } from "@nifrajs/core/ws";
  const app = server().use(websocket()).ws("/chat", handler);
  ```

### Minor Changes

- a7b1d60: Add `c.clientIp` - the caller's IP, derived correctly and vendor-neutrally.

  By default it is the raw socket peer the serving adapter observed (`listen()`, `@nifrajs/node`, `@nifrajs/deno` supply it; any caller can pass it via `app.fetch(req, { clientIp })`), the one address a client cannot forge - and never a forwarded header. Behind a reverse proxy or CDN, set the `clientIp` server option to derive the real caller from the forwarding chain as far as you trust it:

  - `server({ clientIp: { trustedHops: n } })` reads `X-Forwarded-For` past `n` proxies you operate (a short header fails closed to `undefined`);
  - `server({ clientIp: { header: "x-real-ip" } })` trusts one edge-set header's first value.

  Declaring trust the app can't enforce would let clients forge their IP, so it stays unset by default. `c.clientIp` is safe to key rate limits and audit logs on, and is resolved once before handlers, `derive`, and hooks run.

- eaac3d7: Route assurance reaches two places it couldn't before: in-handler guards and dynamic route families.

  - **Inline `schema.assurance`.** A route (or contract op) can declare the enforcement evidence it carries adjacent to the handler - `{ assurance: [NIFRA_ASSURANCE.AUTHENTICATED] }` - and each id reflects as route-scoped `declared` evidence. A route whose guard runs inside the handler body (invisible to reflection) can now satisfy a policy `require:` clause without being rewritten into a `withRouteAssurance`-marked middleware. Invalid evidence ids fail closed at registration.
  - **`flagClassifiedWithoutEvidence` policy option.** Opt-in. When set, a route matched by a pure-classification rule (no `require`, no `forbid`) that carries no evidence is reported as `classified-no-evidence` - making the "a classification-only policy silently degrades proof to a label" gap visible instead of green. Off by default (a genuinely public route legitimately carries no evidence).
  - **`schema.family` dynamic route families.** A runtime-resolved template (`/api/:slug/:resource` over tenant-defined tables, a catch-all dispatcher) can be marked `{ family: true }`. It surfaces as `family` in reflection, so the assurance gate and tooling read the one templated route as a deliberate family whose evidence covers every runtime-resolved resource, rather than a single forgotten route. Purely declarative - it does not change dispatch.

- ade0c7a: Add a curated `@nifrajs/core/server` entry for the common HTTP runtime and dedicated subpaths for
  contracts, classification, cookies, logging, routing, Standard Schema, SEO, SSE, and webhooks. The
  package root remains backwards compatible, while new scaffolds and first-party runtime packages avoid
  eagerly parsing opt-in causality, invariant, manifest, reflection, capability, and assurance tooling.
- 1522d06: Path params can now be validated + coerced at the boundary, and query scalars have a coercing constructor - closing the two input slots that lagged behind `body`.

  - **`params` schema slot.** A route (or contract op) can declare `params: t.object({ id: t.string({ format: "uuid" }) })`; a malformed `:id` is now a `422` before the handler runs, exactly like `body`/`query`, instead of an in-handler hand-check. The validated value lands on `c.params` with the schema's output type (a `params` schema can also coerce - use `t.query({ id: t.integer() })` for a numeric path param, and `c.params.id` is a real `number`). Routes without a `params` schema are unchanged: `c.params` stays the path-inferred `Record<name, string>`. The `onValidationError` hook's `kind` gains `"params"`, and params validate first (before body/query). The client's param-call signature is unchanged - a URL segment is still passed as a string.
  - **`t.query(shape)`.** The query-slot analogue of `t.object`, with string->scalar coercion on. Query values always arrive as strings (`?limit=20` -> `"20"`), so a plain `t.object({ limit: t.integer() })` in a `query` slot never validates; `t.query` makes `t.integer()`/`t.number()`/`t.boolean()` fields real numbers/booleans in `c.query`. Open by default (unknown fields such as tracking params are accepted); pass `{ additionalProperties: false }` to enforce a strict allowlist. `t.object` stays the body-slot constructor (a JSON body is already typed - no coercion).

- a7b1d60: WebSocket routes join the end-to-end type chain, and client failures discriminate by status.

  - `app.ws()` now enters the type-level registry (pseudo-method `"WS"`). The typed client grows a
    `.ws()` handle per WS route: `send()` accepts the route's `messageSchema` input type, received
    frames are typed from the new `sendSchema` option (an outbound, type-level contract), and both
    fall back to `unknown` when undeclared. The handle queues sends until open, exposes
    `messages()` (async iteration), `onMessage()`, `opened`, `close()`, and `raw`. Params, path
    literals, and `client<App>` inference work exactly like HTTP routes. Calling `.ws()` on the
    in-process client throws with an explanation (an in-process app has no socket to upgrade).
  - The client's `Result` failure union is now DISCRIMINATED BY STATUS when a route declares an
    `errors` record: `res.status === 404` narrows `res.data` to the declared 404 body. Undeclared
    statuses (and `0` for transport errors) fall into a fallback arm whose `data` is `unknown`;
    routes with no `errors` contract keep the single `unknown` failure arm. Contract operations'
    non-2xx `responses` discriminate the same way. Breaking for type-level consumers only: code that
    read the failure `data` after checking just `ok` must also narrow on `status` (the runtime shape
    is unchanged).
  - `testClient(app, { validateResponses: true })` asserts every JSON response against the route's
    declared contract - `response` for 2xx, `errors[status]` for declared failures - and throws a
    `ResponseContractViolation` on mismatch, so a handler whose real output drifts from its schema
    fails the test instead of passing silently. Off by default; statuses with no declared schema,
    non-JSON bodies, and 204/205/HEAD pass through unchecked.

## 1.13.0

### Minor Changes

- aae8614: `implement(contract, handlers, app)` accepts a pre-configured app, so a contract-first backend can run
  middleware. A route captures the server's `derive`/`decorate`/assurance chain at registration, so the
  chain has to be on the app before its routes exist:

  ```ts
  const app = implement(
    contract,
    handlers,
    server().use(auth).derive(sessionOf)
  );
  ```

  Handlers now receive `Context & Ctx` - the same shape an inline handler gets, so one graduates either
  way unchanged - and any routes already on the app stay in the returned server's registry. This is also
  what lets `nifra assure` prove a contract-first app rather than only classify it: the plugin that
  installs the enforcement is what declares the evidence, and only a plugin installed before
  registration is captured. The two-argument call is unchanged.

- 5b6127a: Make route batches atomic, seal server configuration after `listen()`, encode array query values as
  repeated keys, and align web route matching with the server.

  Three behavior changes to know about:

  - **Configuring a server after `listen()` now throws** instead of reaching some traffic and not the
    rest. Bun's native route table is compiled when you listen, so a hook added afterwards applied to
    `app.fetch()` but not to real HTTP requests: an `onRequest` guard installed late was silently
    skipped on the wire. Register routes, hooks, plugins, and context before listening.
  - **Array query values serialize as repeated keys** (`?tag=a&tag=b`), not `?tag=a%2Cb`, so a route
    whose `query` schema declares an array now receives one.
  - **The web matcher applies the server's trailing-slash rule.** `/users/7/` no longer matches
    `/users/:id` in the browser, matching the 404 the server already returns, and a malformed percent
    encoding reports no route instead of throwing.

  A route batch from `implement()` or `merge()` commits only once every route in it validates, so a
  collision partway through leaves matching and reflection untouched instead of stranding the routes
  registered before it.

  Each route now owns one immutable compiled execution plan shared by portable, Node-direct, and
  Bun-native dispatch. This also fixes validation recovery being skipped when a derive moved a route
  from a specialized lane to the generic lifecycle.

  Core, browser navigation, Bun-native parameter metadata, and mock routing now consume the same
  compiled pattern kernel. Static routes beat parameters and parameters beat wildcards regardless of
  manifest order, with one grammar, trailing-slash policy, and malformed-encoding rule.

## 1.12.0

### Minor Changes

- 63d3845: Add bounded execution-causality contracts and propagation, OpenTelemetry causal links, event-envelope lineage, and a deterministic durable failure laboratory. `nifra levels` L4 now uses the deep adversarial contract engine through its explicitly isolated executor. Also add hash-verifiable adapter certification profiles and duplicate physical Nifra/React install detection in `nifra doctor`/`nifra check`.
- 246f498: `app.listen(port, { hostname })` selects the bind address. It defaults to every interface, as before;
  pass `"127.0.0.1"` to bind loopback only for an admin surface, a sidecar, or any app that must not be
  reachable off the box.

## 1.11.0

### Minor Changes

- 2dde7e5: Add the effect ledger, sandboxed contract-generated invariant tests, and the verification ladder.

  **Effect ledger** - a per-request, append-only, ordered record of side-effect intents and outcomes.
  Routes that declare `schema.capabilities` get a bounded, token-only ledger when the server enables
  `server({ effectLedger })`; each `useCapability(c, id, { target, cost, digest })` beacon
  records an intent, `recordCapabilityOutcome` records its terminal result without double-debiting
  admission, and the sink receives the sealed ledger when the response settles - on success and
  error responses alike, so partial work is audited. Entries carry capability ids, phases, adapter
  tokens, dimensionless cost counters, an optional keyed-HMAC payload digest, and bounded error codes;
  the entry type has no payload field, and the sealed ledger names the route _pattern_ plus the declared
  capability set, never the concrete URL - redaction holds by construction. Includes an optional
  tamper-evident hash chain, a bounded in-memory sink,
  and `computeEffectDigest` (keyed HMAC-SHA-256, so low-entropy data cannot be brute-forced from a
  stored digest). The hash chain binds route identity, declarations, timestamps, and entries. Sink
  failures are logged without their potentially-sensitive message and do not turn a successful effect
  into a retryable 500; transactional audit belongs in the effect's owning transaction. Routes without
  capability declarations keep the existing fast path unchanged.

  **Contract-generated invariant tests** - `runContractInvariants(app, { executor })` fuzzes each route from its
  declared JSON Schema with a deterministic seeded generator and verifies what the contract promises:
  valid inputs never crash, 2xx responses conform to the declared response schema, schema-violating
  bodies are rejected (never accepted, never a crash), and a route-level classification never
  understates its field-level tags. Findings carry the case seed for exact reproduction; ungeneratable
  routes are reported as skipped, never silently dropped.
  Dynamic execution requires an explicit `invariants.executor` backed by a disposable app/sandbox;
  verification never invokes a live app implicitly, and any skipped route prevents L4.

  **Verification ladder** - `nifra levels` computes L0 typed contract → L1 route assurance → L2
  capability lockfile → L3 route manifest → L4 invariant-tested from the existing gates. Levels are
  cumulative and computed, never self-declared; `--min <n>` gates CI on a required floor.

- 279f80c: Harden the idempotency primitive and add field-level response classification.

  Idempotency now requires a server-resolved namespace (a static string for explicitly shared/public
  responses or a `(request, platform) => string` principal resolver - never a raw client identity).
  Routes carrying authenticated assurance must use the resolver form, so the same client key cannot
  collide across principals. Stored and legacy responses cannot replay `Set-Cookie`, authentication
  state, or hop-by-hop headers. `begin` returns an opaque reservation token that `complete`/`abandon` must
  present, so an expired-and-re-reserved key can no longer be overwritten by an older in-flight request.
  Stored responses are captured under a byte bound (`maxResponseBytes`, throwing
  `IdempotencyResponseTooLargeError`), fingerprints canonicalize JSON bodies and bind the content type,
  and a store advertises an honest `durability` marker - a route declaring `scope: "durable"` is rejected
  at registration unless its store is durable. SSE routes cannot be idempotent.

  `classified(schema, tag)` attaches field-level sensitivity that survives composition through nested
  objects, arrays, and unions; reflection exposes both the JSON-pointer field tags and the maximum
  (`public` | `pii` | `secret`). Route-level `schema.classification` remains the fallback, and the
  capability lockfile continues to record the maximum.

- 5638ada: Add an explicit symbol-keyed in-process backend mount interface. `inProcessClient` implements the
  interface and `createWebApp` forwards the outer request's platform context through it, so an
  auto-mounted backend receives the same Workers `env` bindings and `waitUntil` lifetime as the web app.

  The released `.fetch(url, init)` duck-typed mount remains as a compatibility fallback for custom
  bridges. `Server.onRequest` now receives the optional platform object as its second argument.

- 279f80c: Add a deterministic versioned Nifra manifest that joins route schemas, assurance evidence,
  capabilities, and field-level response classification in one hash-verified artifact. Manifests can be
  signed through an operator-provided Ed25519 KMS/HSM callback; Nifra never handles private keys.

  `nifra manifest emit` refuses failing assurance and writes byte-stable output, while
  `nifra manifest diff <before> <after>` hash-verifies both artifacts and fails deployment promotion on
  breaking contract, lost assurance, expanded effects, or increased data sensitivity.

## 1.10.0

### Minor Changes

- 92181be: Add hardened effect and capability assurance: reflected route declarations, fail-closed runtime
  beacons, static effect-provenance analysis, deterministic capability lockfiles, HTTP safe-method
  guards, and effect-specific request or durable idempotency requirements.

  Add `nifra capabilities snapshot` and `nifra capabilities check` so capability drift and raw
  provider bypasses can be enforced in CI without adding work to the default request path.

- 3773f0a: Add a request idempotency primitive and response data-classification tags.

  `schema.idempotency` dedupes retries of a mutating route on an `Idempotency-Key` header: the first
  request runs and its response is stored, a retry with the same key replays that response without
  re-running the handler, a key reused with a different body is rejected (409), a missing key fails
  closed (400), and only successful responses are cached (an error releases the key so a retry can
  proceed). Ships an in-memory `IdempotencyStore` with an injectable clock; a durable store implements
  the same interface. Declaring idempotency also satisfies the capability-assurance idempotency
  requirement for a write capability (`durable` scope additionally clears the durable-command
  requirement). Routes without it keep the existing hot path unchanged.

  `schema.classification` declares the highest data-sensitivity a route's response carries
  (`public` | `pii` | `secret`) - a declarative, compile-time + introspection fact, never enforced at
  runtime. It is reflected for tooling and recorded in the capability lockfile, so a route that starts
  returning PII becomes a reviewable change.

### Patch Changes

- 92181be: Move request-deadline mechanics to the dependency-free `@nifrajs/core/budget` subpath while keeping
  `@nifrajs/budget` as a compatible re-export. Harden adaptive admission across ESM runtimes, reserved
  capacity, disconnected queued requests, and invalid capacity evidence.

## 1.9.1

### Patch Changes

- @nifrajs/budget@1.9.1

## 1.9.0

### Minor Changes

- 03cd76f: Add portable absolute request deadlines with monotonic remaining time, child reserves, strict wire
  parsing, and local-policy admission. Nifra handlers now receive the admitted budget as `c.budget`; it
  shares the existing `c.signal`, clamps hostile far-future deadlines, and distinguishes malformed,
  expired, and exhausted inherited deadlines.

### Patch Changes

- 03cd76f: Compile eligible Nifra routes into Bun's native route table while preserving the existing lifecycle
  and portable-router fallback. Reuse unbounded request state, avoid wall-clock admission work when no
  deadline exists, lazily parse native-route queries, and inspect only captured parameter values.
  Inbound wire deadlines are now an explicit trust-boundary opt-in, keeping ordinary public routes on
  the zero-admission fast path while preserving clamped, fail-closed propagation for participating
  services.
- Updated dependencies [03cd76f]
- Updated dependencies [03cd76f]
  - @nifrajs/budget@1.9.0

## 1.8.0

### Minor Changes

- e47c4c5: Add reflection-time route assurance: middleware and plugins can publish lifecycle-accurate enforcement
  evidence, ordered policies fail closed on unclassified/missing/forbidden evidence, official hardening
  middleware emits canonical evidence, and `nifra assure` exposes a human/JSON CI gate.

## 1.7.0

### Minor Changes

- bd95181: `app.merge(group)` - domain-group composition for large apps, and the documented answer to the ~95-route TS2589 ceiling. A single fluent chain accumulates one type-alias level per route and TypeScript resolves that stack in one recursion, so one chain hits the compiler's instantiation-depth limit at ~95-100 routes (measured; eager-flattening variants all fail - see registry.ts). Build each domain as its own `server()` (its registry resolves independently) and merge: `app.merge(listings).merge(agents)` - each merge adds one level regardless of group size; 120+ routes typecheck with full param/schema fidelity (pinned in many-routes.test-d.ts). Merged routes keep the chains captured where they were defined (the group's own derive/validation/hooks apply exactly as standalone); the group's request-level hooks append to the parent; collisions and WebSocket groups fail closed at merge time. Contract-first `implement()` remains the other supported path - its registry is a single object type with no accumulation at all.

## 1.6.0

## 1.5.0

### Minor Changes

- 1ac2fde: API breaking-change gate: `snapshotRoutes` + `diffRouteSnapshots` in `@nifrajs/core/diff` (direction-aware - a new required request field or a removed response field breaks; widening a request enum or adding a response field doesn't; fails closed on anything unprovable), and `nifra snapshot` / `nifra diff <baseline>` CLI commands that exit non-zero on breaking changes for CI.
- bd3433f: Security + correctness hardening: `FileStorage` refuses paths that cross symbolic links (component-wise `lstat` walk + `O_NOFOLLOW` writes; `list()` skips symlinks) so a planted symlink can no longer redirect reads/writes outside the storage root. OTel spans no longer copy raw `Error.message` into exported attributes (exception text routinely carries credentials/URLs); spans record `error.recorded: true` instead. New `onResponseFinalized` terminal observer on the server (`Middleware.onResponseFinalized` / `ResponseFinalization`) runs after every transforming `onResponse` hook and is fail-open - tracing now records the true final status even when a later hook rewrites or throws. OpenAPI generation sanitizes URI-style `$id` values into valid component names/`$ref` pointers (hex-derived, collision-suffixed) and is immune to `__proto__` key pollution.
- 70aa836: End-to-end typed SSE subscriptions. `app.sse(path, { sse: t.object(...) }, (c, stream) => ...)` declares a typed event-stream route: the handler's `stream.send(event)` is compile-time-checked against the schema (JSON-serialized into the SSE `data:` field), the schema flows into the type-level contract and reflection, and query/body validation works exactly as on any route. The typed client grows `.subscribe(onEvent, options?)` on those routes - the event payload is inferred from the backend contract, transport is fetch-based (works over the network client, `inProcessClient`, and `testClient` alike) with EventSource semantics where they matter: auto-reconnect with backoff + jitter honoring the server's `retry:` hint, `Last-Event-ID` resumption, `reconnect: false` for finite streams, `onError`/`onClose` hooks, and an `AbortSignal`. Ordinary routes do not grow a `subscribe` key (type-level tested).

## 1.4.0

### Minor Changes

- 4d25970: Add one fail-open request-observation lifecycle shared by tracing, agent telemetry, and DevTools; secured development tooling; contract-based mock responses; validator-neutral schema/route reflection; executable render and storage adapter conformance modules; optional storage pagination/signing/copy capabilities; and metadata-preserving local file storage.

## 1.3.1

## 1.3.0

### Minor Changes

- 4a4b1c4: feat(core): app-wide default `onValidationError` + `kind` argument

  `server({ onValidationError })` now sets an app-wide fallback that fires when a route **without its own**
  `onValidationError` fails body/query validation - one place to define your error envelope instead of repeating
  it per route (like tRPC's `errorFormatter` / Fastify's `setErrorHandler`), while a route's own hook still
  takes precedence. A route can fall through to the plain `422` by returning `undefined`.

  The hook (route-level and app-level) now also receives a third argument, `kind: "body" | "query"`, telling it
  which input failed - backward-compatible (existing 2-arg hooks are unaffected). The healed-value re-validation
  contract is unchanged: an app-level default that returns a repaired value is re-validated against the route's
  schema before the handler runs.

- 4a4b1c4: feat: `server().resource()` / `.prompt()` - app-declared MCP resources & prompts

  Completing the MCP trio alongside `.tool()`: an app can now expose its own MCP **resources**
  (`.resource(uri, { name, description?, mimeType? }, read)`) and **prompts** (`.prompt(name, { description,
arguments? }, handler)`). `nifra mcp` surfaces them in `resources/list` + `resources/read` and `prompts/list`

  - `prompts/get` (namespaced per app in a monorepo). The `read`/`handler` closures run in the app process, so
    they capture whatever app state they need - no HTTP round-trip.

- 4a4b1c4: feat: MCP tool annotations on `server().tool()`

  `.tool()` config now accepts `annotations` - the MCP spec's per-tool safety hints (`title`, `readOnlyHint`,
  `destructiveHint`, `idempotentHint`, `openWorldHint`) - surfaced in `tools/list` and `tools/describe`. An
  agent can now tell a read-only tool from a destructive one and decide whether to auto-invoke or confirm
  first, instead of treating every exposed tool as equally risky.

- 4a4b1c4: feat: `errors` response contract on routes + typed client error bodies

  A route's `RouteSchema` may now declare `errors` - a `{ status → Standard Schema }` map of its failure modes.
  Like `response`, it's a compile-time + introspection contract (not validated at runtime, zero hot-path cost):
  the declared error bodies flow into OpenAPI as non-2xx `responses` and into the `/llms.txt` context, so
  tooling and coding agents can read the _whole_ contract, not just the happy path.

  The **typed client** now surfaces them: on a failure `Result`, `data` is the parsed error body typed from the
  route's `errors` (a union across declared statuses; `unknown` when none declared), discriminated by `ok`.
  `error` remains the normalized `{ error, issues }` summary. The **decoupled contract client**
  (`client(contract, url)`) gets the same treatment - its failure `data` is typed from the op's non-2xx
  `responses` schemas.

  **Behavior change:** on failure, `data` is now the parsed error response body (previously always `null`) - so
  `const { ok, data } = await api.orders.post(...)` gives you the typed error body in the `!ok` branch. `data`
  is still `null` only on a transport error (status `0`, no response).

- 4a4b1c4: feat(core): `onValidationError` route hook + `server().tool()`

  Two additions for building agent-facing endpoints on Nifra:

  - **`onValidationError` route hook**: a `RouteSchema` callback that runs when a request fails schema
    validation. It receives the Standard Schema issues and the request context, and may return a `Response`
    (short-circuit the route), a repaired payload (re-validated before dispatch - still invalid → the original
    `422` stands), or `undefined` (keep the `422`). Makes validation recovery pluggable instead of every
    handler re-checking by hand.

  - **`server().tool(name, config, handler)`**: register a `.tool()` route (`POST /_nifra/tool/:name`) with
    typed `input`/`output` Standard Schemas. The handler's `input` is inferred from the input schema; the
    descriptor is tagged as an MCP tool so `nifra mcp` exposes it in `tools/list`.

## 1.2.2

## 1.2.1

## 1.2.0

### Minor Changes

- 0ac2182: feat(core): validation failures now return **422**, plus a params-decode fast path

  **Behavior change:** a request that fails a route's `body`/`query` schema validation is now rejected
  with **`422 Unprocessable Entity`** (previously `400`). The response body shape is unchanged
  (`{ ok: false, error: "validation", issues }`). If your client branches on `status === 400` for
  validation failures, switch it to `422`. Genuinely malformed requests keep their existing codes -
  invalid JSON via `boundedJson` and an undecodable path are still `400`.

  Also: route params skip the `decodeURIComponent` pass entirely when the pathname contains no `%`
  (the overwhelmingly common case) - same behavior, less per-request work, on both the HTTP and
  WebSocket-upgrade paths.

## 1.1.0

## 1.0.0

### Minor Changes

- f1f0e18: Context ergonomics, from beta feedback building on Nifra.

  - **`c.json(body, status?)` / `c.text(body, status?)`** - build a `Response` in one line; the second arg is a status number or a full `ResponseInit`, and it works whether you `return` or `throw` it. Ideal for an auth / rate-limit short-circuit from a `derive`/`beforeHandle`: `throw c.json({ error: "unauthorized" }, 401)` instead of `new Response(JSON.stringify(…), { status: 401, headers: … })`. (In a route's happy path keep returning a plain object so the typed client stays in sync.) Added as prototype methods - no per-request allocation.
  - **One name for the request across routes and loaders.** A route handler's `c.req` is now also `c.request`, and a page loader/action's `ctx.request` is now also `ctx.req` - fixing the `c.req`-vs-`ctx.request` mismatch that was easy to trip over.

  Docs: the API page documents `c.json`/`c.text` + the request alias; a new troubleshooting entry covers a `never` typed client (raw-`Response` return, or a non-identity plugin → `defineIdentityPlugin`).

- 3efb7cd: Sharper types + names for two footguns hit building on Nifra.

  - **`defineRouterPlugin`** - a clearer-named alias of `defineIdentityPlugin` for a plugin that mounts routes/hooks but adds **no context type** (an auth router, an audit logger). `definePlugin`'s docs now loudly warn that using it for such a plugin silently collapses the typed client to `any` (no type error, no runtime error). The plugins guide leads with `defineRouterPlugin` and shows the side-effect-then-`return app` mount pattern.
  - **Better error when a route has no `query` schema.** Passing `query` to such a route via the typed client now fails with a message that reads out the fix - `add a \`query\` schema to this route - { query: z.object({ … }) } - so the typed client can accept query params here`- instead of the opaque`not assignable to type 'never'`. The error surfaces at the call site; the fix is at the route. Non-breaking: passing query to a schema-less route was already rejected, just unhelpfully.

- de9675b: Pre-1.0 security hardening pass. A framework-wide audit found no critical/high issues; these close the medium/low items it surfaced.

  - **`cache()` - no cross-user leak by default.** A `200` to a request bearing `Authorization`/`Cookie` is no longer stored (and replayed to other users) unless the response is explicitly `Cache-Control: public`/`s-maxage` (RFC 9111 §3.5). Opt back in per cache with `cacheAuthenticated: true` for a route that's identical for every caller.
  - **`idempotency()` - route-scoped keys + a `key` hook.** The default store key is now scoped by method+path, so the same `Idempotency-Key` on a different endpoint can't collide and replay another resource's response. Added a `key(req, header)` option to scope by principal (e.g. user id). Method matching normalized to upper-case.
  - **`etag()` - a `304` no longer carries the `200`'s `Content-Length`/`Content-Type`.**
  - **`@nifrajs/core` - inbound WebSocket frames are capped** when serving on Bun (`listen()`): frames over `wsMaxPayloadBytes` (default `maxBodyBytes`, 1 MB) are rejected by the runtime before reaching a handler, so a huge frame can't be buffered/parsed into memory. New `ServerOptions.wsMaxPayloadBytes`.
  - **`@nifrajs/core` - WebSocket routes are same-origin by default (CSWSH).** A `ws()` route with no `allowedOrigins` now rejects a **cross-origin browser** handshake (an `Origin` whose host differs from the request's) with `403` - closing cross-site WebSocket hijacking, since browsers send cookies on WS handshakes and don't apply CORS. Non-browser clients (no `Origin`) and same-origin browsers are unaffected. **Breaking** for a route that served a cross-origin browser without declaring `allowedOrigins`: set `allowedOrigins` to the permitted origins (or `() => true` for a genuinely public socket).
  - **`@nifrajs/node` - static file handler** now adds `X-Content-Type-Options: nosniff` and re-checks the real path (symlink containment) before streaming, matching the image server.
  - **`@nifrajs/mcp` - widget bridge** now rejects `postMessage` events whose source isn't the parent window (including null-source synthetic events), closing a spoofing gap the previous guard left open.
  - **`@nifrajs/cli` - the MCP `nifra_run`/`nifra_ws` `entry` arg** is kept inside the project root, so a crafted `entry` can't import/execute a module outside the project.

## 1.0.0-beta.4

## 1.0.0-beta.3

## 0.1.0-beta.2
