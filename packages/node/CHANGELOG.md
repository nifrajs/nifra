# @nifrajs/node

## 5.22.0

### Patch Changes

- 4b12731: `parseByteRange`, the logger (`jsonLogger`, `redactLogFields`), `attachCapabilityJournal`,
  `routeTemplateOf` and the admission types now live in `@nifrajs/kit`; `@nifrajs/core` re-exports them
  from the same paths. `@nifrajs/middleware` imports them from kit.
- ea12580: On Node 26.15.1, a server that answered a few requests and then sat idle could serve later requests
  11-17% slower. It now keeps its speed.

## 5.21.0

No changes in this release.

## 5.20.0

### Patch Changes

- 59783af: Clear non-test/non-benchmark anti-slop findings across node and schema and eliminate within-package clones in node (no public API behavior changes).
- c4eab72: Generate WebSocket contracts, response helpers, and static file handling from the shared sources. The wire format and public API stay unchanged.

## 5.19.0

### Patch Changes

- 15e8c22: The check for request targets that need dot-segment or percent-encoding resolution gives the same answers in less time per request on Bun and Deno.

## 5.18.1

No changes in this release.

## 5.18.0

### Minor Changes

- b54a11d: Fix request AsyncLocalStorage isolation, preserve serve() ALS scope across handlers, support TRACE, c.trailers, 103 Early Hints, CONNECT tunnels, mTLS client certificates, node:http Express compatibility and diagnostics_channel instrumentation, publish @nifrajs/node-engine with platform prebuilt binary packages, and add StreamableStorageAdapter (head, getStream, putStream) to @nifrajs/storage.

### Patch Changes

- f1e842e: Honor browser Fetch Metadata on origin-less form writes, block active content and network-path URL bindings in islands, and redact common secret formats in structured log values by default. Tighten Host and secret-comparison diagnostics, fix CLI help and JSON flags, and normalize trusted forwarded IPs. Node now rejects failed listener starts and shares the shutdown promise. The coding-agent host keeps unchanged extensions active across reloads and can retry failed module evaluation.
- 833fc80: `serve()` creates a per-request async resource only where `AsyncLocalStorage` needs one to stay request-scoped (`--no-async-context-frame` and Node versions without AsyncContextFrame).
- 833fc80: An upgrade request answered as plain HTTP no longer holds `stop()` open after the client resets it, and a refusal whose body fails to read is answered `500` instead of raising an unhandled rejection.
- 833fc80: Lighter request path for bodies and deadlines: the synchronous framed body reader takes its parameters positionally, a route under `requestTimeoutMs` waits on its work with one promise, and `serve()` settles an async request on the reaction that writes it.
- 0d64af8: Reduce per-request CPU work on the Rust engine.
  
  - `serve()` creates an `AsyncResource` per request only where Node's async storage needs one for
    `AsyncLocalStorage.enterWith()` to stay inside that request: Node 22, or
    `--no-async-context-frame`. On Node 24 and later the runtime restores it already.
  - A request head's line endings are checked without scanning the head a second time.
- 24fef16: Expose optional WebSocket `drain`, `deflate`, and `getBufferedAmount` hooks plus the internal native pub/sub and static/fastResponse transport kit seams used by `@nifrajs/node-engine`.
- 233d58a: feat(node-engine): add Windows engine support, Linux io_uring transport, ws.cork, zstd compression, request trailers, sharedListener cluster handoff, and addon fallback matrix
- 800b3f7: Start eligible route data requests alongside module loading, reuse eligible in-flight prefetches, and serve negotiated precompressed assets from self-hosted builds. Stream cold ISR responses while collecting a bounded cache entry. Use memoizeSearchSchema for deterministic search validation shared within an SSR request. Import memoizeSearchSchema from `@nifrajs/web/client` in route modules. ISR drops a stale page when its regeneration answers with an encoded body. The native engine answers 406 when a request refuses every response coding the server offers, including identity. Move buffered dynamic HTTP compression to Node's worker pool and reduce native request header reads, HTTP/2 output queue work, and repeated WebSocket compression.
- d807ad7: WebSocket handlers see the `AsyncLocalStorage` store around `serve()`, and `enterWith()` in one handler no longer reaches a later event.

## 5.17.0

No changes in this release.

## 5.16.0

### Patch Changes

- 50718d5: Request-path helpers reuse their text encoders, the proxy reads the forwarded protocol without parsing the URL again, response compression hands its buffer over without a copy, and an MCP HTTP reply is serialized once.

## 5.15.1

No changes in this release.

## 5.15.0

No changes in this release.

## 5.14.0

### Patch Changes

- afba797: `@nifrajs/node` depends on srvx 1.0.8 (was 0.12.5) for the lazy `FastResponse` its twinless fallback builds. The adapter's own code is unchanged and its Node suite passes on both versions. Node 20.16 or newer, as before.
- b8e98c0: `@nifrajs/node` has a `./transport` entry exposing its outcome runtime, Host and target policy, and lifecycle hooks to sibling HTTP adapters; `serve()` and the package's exports are unchanged. The new `@nifrajs/node-uws` serves a nifra app on uWebSockets.js through the same node-direct lane, with streaming responses, back-pressure, graceful `stop()` and the Host and target rules of `@nifrajs/node`. It has no WebSocket or static-file support.
- b1ae79d: Copied record, hash, hex and regex-escape helpers and a few chained type assertions are replaced by the shared `@nifrajs/utils` helpers and single assertions. The runtime expressions are the same, so behavior does not change.
- ae57f24: Chained type assertions in the source are replaced by single assertions or typed declarations. The edits are type-only, so behavior does not change.

## 5.13.0

### Minor Changes

- 591f74e: Server, worker, scheduler, subscription, and socket handles stop when their scope ends. Hold a Bun `listen()` handle, a Node or Deno `serve()` handle, or a jobs worker with `await using`; hold a cron scheduler, a client subscription, or a client WebSocket with `using`.

## 5.12.1

No changes in this release.

## 5.12.0

### Patch Changes

- 8bf72d1: Report WebSocket topic cleanup failures without skipping close callbacks.

## 5.11.0

No changes in this release.

## 5.10.0

No changes in this release.

## 5.9.0

### Minor Changes

- 9c20e05: `@nifrajs/node`'s and `@nifrajs/deno`'s `serve` take `gracefulSignals` in place of `signals`, the name Bun's `server({ gracefulSignals })` already uses. The value is unchanged: `true`, or the `{ drainMs, delayMs }` passed to `stop()`.
  
  ```ts
  // before
  await serve(app, { port: 3000, signals: { drainMs: 8_000 } })
  // after
  await serve(app, { port: 3000, gracefulSignals: { drainMs: 8_000 } })
  ```
  
  A `signals` option is refused with a `TypeError` that names `gracefulSignals`, so a server cannot start without the signal handling it asked for. `nifra build --target node` and `--target deno` emit `gracefulSignals`.
- 34b780e: `@nifrajs/node`'s `serve` takes `static` as a function, the same option as Bun's `app.listen()` and `@nifrajs/deno`'s `serve`. It sees every request before the app does and answers with a response, or hands the request to the app with `undefined`. A throw or a rejection answers a plain `500`.
  
  Mounts move into `serveStatic(mounts)`, which takes the options `static` took before:
  
  ```ts
  // before
  await serve(app, { port: 3000, static: { dir: new URL("./assets/", import.meta.url) } })
  // after
  await serve(app, { port: 3000, static: serveStatic({ dir: new URL("./assets/", import.meta.url) }) })
  ```
  
  `serve` runs `serveStatic`'s mounts on Node's own request, so a request they pass on still reaches the app on its direct lane. Any other function needs a Web `Request` for every request. Called with a Web `Request`, `serveStatic`'s function answers as its mounts do. A mount object passed to `static` is refused with a `TypeError` that names `serveStatic`.
  
  `nifra build --target node` emits `static: serveStatic([...])`.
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
- 3299474: Make request-target normalization opt-in on Deno and Node with `server({ normalizeTarget: true })` and `serve(app, { normalizeTarget: true })`. Off, both runtimes route the target as sent, as most frameworks do; on, dot segments, backslashes and the characters a URL parser percent-encodes are resolved before routing so every runtime routes the same path. Enable it when path guards, or a proxy that normalizes paths, sit in front of or inside the app. Bun already delivers parsed targets and is unchanged. On Node, a request handed over as a Web `Request` (a `static` callback, a WebSocket upgrade) is parsed by the platform and resolved either way.

### Patch Changes

- 123409c: `@nifrajs/node` and `@nifrajs/deno` read core's WebSocket upgrade outcome through one generated type view, which core checks its own types against, instead of two hand-written mirrors.
  
  The CLI's MCP workers share one request reader, its project children one stdout guard, six `nifra check` security scans one file walker, and its route-text scans one string-aware scanner.
  
  The Bun and Vite builds of `@nifrajs/web` share their client-entry, manifest and server-build steps, and the Vite client leak guard and server zone guard share one plugin body. `bunBundler.buildServer` and `viteBundler.buildServer` pass every option they receive through to `buildServer` and `buildServerVite`, so an option the `Bundler` type leaves out, such as `conditions`, `minify` or `lazy`, takes effect instead of being dropped.
  
  Core's evidence, diff and saga code share their schema-part mapping and saga ownership steps, its SQL and Durable Object lease stores share their row mapping and held-lease update, and the JSON body lane's byte readers share one settle step.
  
  `@nifrajs/node`'s two request sources share one base for their URL and header reads, and its Web-request fallback and Request/Response forwarding each live once.
  
  The coding agent's dispatch store checks a lease once for every write, its host and tracer share one plan index and gate check, and its two UI extension calls share one handler.
  
  `@nifrajs/agent` checks a tool step's deadline through one helper before and after approval, and its fake and replay gateways validate their scripted responses once. `@nifrajs/testing`'s agent-eval composition records its contract-lab and certification components through one helper.
  
  `@nifrajs/schema` reads one record guard from a single module.
- bc42fd2: The modules a package carries as its own copy of another package's file (the static-file open helper, the agent-file generators, the Node-stream hand-off, and core's helpers inside the Node and Deno adapters) are generated from one source each, under a header naming it. No API or behavior change.
- 9942748: A partially prerendered hole ignores a fill that is an array, as it ignores any other fill that is not an object, so an interactive hole's root never renders one as its props.
  
  `@nifrajs/node` merges a plain render's headers and checks a WebSocket close through generated copies of `@nifrajs/core`'s own functions, which `check:vendored` keeps identical to their source.
  
  A WebSocket text message or close reason whose length alone cannot settle its byte cap is sized by the runtime's native `Buffer.byteLength` where a global `Buffer` exists (Bun, Node, Deno, and Workers on a recent compatibility date), and counted character by character where it does not.
  
  `nifra stylex-migrate` reads nested style objects through the CLI's shared record check.
- 0445564: Trailing trims, base64 padding strips and a few parsers run in time linear in their input. `parseByteRange` reads the range set after `bytes=` without its two quantifiers trading spaces, the srcset reader in server components, the keep-alive `:has(> ...)` check, the OpenAPI `$defs` reference reader and the build secret scan's credential-URL check no longer backtrack over a long run of one character, and a trailing run of slashes, dashes, commas, semicolons, underscores, newlines or `=` padding is stripped without retrying the run at every position.
- 61117cd: Reading `signal` on a Node request no longer builds the full undici `Request`. The signal still aborts when the client goes away before the response finishes, and a request built later follows it. Server-rendered pages read it on every document.
- 3e050f4: A static mount's `allow` gets the host the app sees on Node's own request too: `canonicalHost` when it is set, and the normalized `Host` otherwise, as a Web request's URL carries it. A file that grows after its stat is streamed at the length its `content-length` declares, so the extra bytes never reach the connection.

## 5.8.0

No changes in this release.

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

### Patch Changes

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

## 5.6.0

### Patch Changes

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
- c090bac: On Node, a handler that reads `c.req.body` through its reader (or cancels it) can then read `c.req.signal`, `c.req.bodyUsed` and the rest of the request, as on Bun; this answered 500 before. `bodyUsed` is `true` after such a read. An MCP server mounted with `mcp.fetch(c.req)` reads its body this way, so every MCP POST on Node answered 500.
- a98b149: A field sent more than once whose last value is empty now reads the same through `c.req.headers` as
  on Bun and Deno, and as `c.header()` already did: `x-caller: a` then `x-caller:` is `"a, "` (and
  `cookie` is `"a=1; "`), where it read `"a,"`.
- 8f9b258: A header sent twice reaches the app as every value joined with ", ", as Fetch's `Headers` gives it on
  Bun, Deno and Workers. Node kept only the first Content-Type, Authorization or User-Agent, so two
  Content-Type fields were a JSON body on `@nifrajs/node` and a 415 everywhere else.
  
  A request with two Host fields answers 400, as on Deno and as RFC 9112 requires: joined, the app would
  read both authorities from Host while the request was routed on the first.
- d76bc3f: Reading a request header by name (`c.header()`, cookies, body framing, response-hook request views) no longer builds Node's full `req.headers` object first. A request that reads a handful of headers costs less CPU; repeated header names still merge exactly as Node merges them.
- 05608b9: A WebSocket publish on Node frames each text once and writes that frame straight to every idle subscriber's socket, about a quarter less time per publish at 2,000 subscribers. A socket still sending, compressing or closing takes the usual send path, so order holds.
- db9f041: A Host carrying an IPv6 literal that no URL parser takes, such as `[1:2]`, answers 400 instead of
  reaching the app, where `new URL(c.req.url)` threw.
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

## 5.5.1

No changes in this release.

## 5.5.0

### Minor Changes

- 9e6a0a5: An app that serves only some of its pages on some hosts can say so with `createHostPolicy()` from `@nifrajs/web`, and the build's own files stay reachable on those hosts. A rule names the hosts (a list or a predicate), the page routes they get, any other paths (`paths`), and whether they get the build's files (`buildAssets`, on by default). A host no rule names is not restricted. A refused request answers `404` with `cache-control: no-store`, or what `refuse` returns.
  
  - `createWebApp({ hostPolicy, buildAssets })` runs the policy before `use()` middleware, mounts and pages, on Bun and on Node's direct lane.
  - `hostPolicy` in `nifra.config.ts` is applied by `nifra build` to every target's generated server entry, static files included: the Bun, Deno and Cloudflare entries check it before serving a file, and `@nifrajs/node`'s `static` reader takes a new `allow(host, pathname)` option the Node entry sets. Cloudflare's `_routes.json` then sends every file, the client bundle included, through the worker. Vercel serves the client bundle and `public/` files from its CDN before the function runs, so there the policy covers pages and other routes only.
  - The server manifest exports `buildAssets` (every file the client build emitted and every public file) and `isBuildAsset(pathname)`. `buildServer` takes the manifest `buildClient` returned as `client`, which sets the entry, styles and this set from it; `clientEntry` stays and wins when both are given.
  - `checkHostReach()` from `@nifrajs/web/build` renders pages on a host and fetches every same-origin file they reference (scripts and their imports, stylesheets and their `url()`s, preloads, icons, images), expecting `200`, then expects each `refused` path to answer `404`. `nifra smoke` runs it for each entry of a fixture's new `hosts` list.
  
  Apps without a host policy are unchanged.

### Patch Changes

- 44ea5a4: Static files answer a `HEAD`, and a `304` for the tag remembered for the file's settled version, from the file's stat without reading it. For files up to 256 KiB these run 1.22-1.59x faster on the Node reader, 1.24-1.89x on `servePublicDir()` under Bun, and 1.11-1.57x on the Deno entry. A snapshot over 4 KiB is now proven unchanged by a restat instead of hashed again, so an 8-24 KiB file serves 1.02-1.15x faster on Node and Bun; the Deno entry keeps 24 KiB, where a stat costs more. `contentTags()` takes the cut as `rehashMax`.
- 1c159f1: A JSON request body on Node parses as its read settles, and an asynchronous response clears its in-flight count with one promise step instead of three. On the HTTP benchmark's `POST /users` route (body schema) that is about 3% more requests per second; an aborted upload still rejects its read through the request's `close` and `error` events.
- 662afb0: A static file's strong `ETag` now always names the bytes sent with it. `servePublicDir()`, `@nifrajs/node`'s `static` option and the generated Deno entry tag a file of up to 256 KiB from the same whole read they serve it from, so an in-place write during the request can no longer pair new bytes with the old tag. A larger file streams without an automatic `ETag`, as a write could reach it after any separate hash pass. Once its last change is more than 2 seconds old it carries `Last-Modified` for `If-Modified-Since` revalidation, but no `If-Range` resumes it: a guarded `Range` request gets the whole file, and an unguarded one still gets its range. A remembered tag is reused without hashing a snapshot over 24 KiB when a second `stat` after the read shows the file unchanged. `contentTags().ofFile()`, which tags a file over `CONTENT_TAG_MAX` by its identity, now mixes a random per-instance salt into that tag, so two servers no longer issue one tag for different files that share an inode, size and times. `@nifrajs/core/static-file` adds `CONTENT_SNAPSHOT_MAX`, `ContentTags.ofSnapshot()` and `streamedLastModifiedOf()`.
- 4e7f053: A client that leaves partway through a declared request body is let go at once on Node. Node reports the early end of the stream as a parse error, and the adapter's `clientError` handling waited for the in-flight response before closing the connection - but that response was waiting for the rest of the body, so the request stayed in flight until `stop()` force-closed it at the drain deadline, and every graceful shutdown sat out the full drain. The connection now closes as soon as the request it cut off has no finished response, so the body read rejects (the JSON body lane answers its flat 400) and the request ends. A body read that starts after the connection is already gone also rejects instead of waiting forever.

## 5.4.0

### Minor Changes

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

### Patch Changes

- 5183c00: The server entry `buildTarget` generates for `deno` now answers static files with the validators the Bun and Node entries send:
  
  - an `etag` and `last-modified`, and a `304` with no body for a current copy, HEAD included.
  - `Range` honored only when `If-Range` is absent or names the file's current validator; anything else gets the whole file.
  - a link is typed by the file it resolves to, as on Bun and Node.
  
  `@nifrajs/core/static-file` holds the comparisons `servePublicDir`, the Deno entry and `@nifrajs/node`'s `static` reader now share.
- 7b4b678: `serve()` does less work per request on Node. In nifra's Node benchmark on Node 26.12 it was 3-4% behind fastify and is now within 2% of it. It reads `Host` from `req.rawHeaders`, so a request whose app reads no header never builds Node's `req.headers` object. When `Host` repeats, the first one wins, as it does in `req.headers`. It also no longer adds `finish` and `close` listeners to every response. A parser error behind pipelined requests still closes the connection only after the responses already dispatched on it are written, in order. The adapter now waits on those responses only when that error happens.
- 4de6b1e: `serve`'s `static` reader parses `Range` with the same parser as `@nifrajs/core/range`, `servePublicDir` and the Deno entry, so a seek lands on the same byte on every runtime. Answers that differ from before:
  
  - overlapping or adjacent ranges (`bytes=0-5,3-9`) are served as the one range they cover, `206`.
  - a satisfiable range listed with unsatisfiable ones (`bytes=500-,0-1`) is served, `206`.
  - the unit is matched case-insensitively and may have spaces around `=` (`Bytes = 2-4`).
  - an inverted range (`bytes=9-0`) is `416`; it used to be ignored.
  - a zero-length suffix (`bytes=-0`) is ignored and the whole file is sent; it used to be `416`.
  - a `Range` longer than 16 KiB is ignored.
  
  `If-Range` is still checked first, so a stale validator still gets the whole file.
- ff66db6: `parseByteRange` from `@nifrajs/core/range` answers a single `bytes=<first>-<last>` range with one scan of the header, about 5x faster on Node and 4x on Bun. Every answer is unchanged. Range sets, spaces around `=` and anything else still go through the full parser. `@nifrajs/node`'s `static` reader runs the same parser.
- 02ac072: Static files on Bun and Deno evaluate `If-None-Match` before `If-Modified-Since`, including the wildcard condition for an existing file. A stale entity tag can no longer produce a `304` from its accompanying date.
- 529f8d2: Static files are tagged by their content on every self-hosting entry: `servePublicDir` (the Bun entry and `nifra dev`), `@nifrajs/node`'s `static` reader and the generated Deno entry. Each sends a strong `ETag` of 128 bits of the file's SHA-256, the same for the same bytes on every instance and runtime. A replacement that keeps a file's size and modification time (`cp -p`, `rsync -a`, tar, a container image layer, SOURCE_DATE_EPOCH, the Nix store's 1 s) is no longer answered with a `304` for the old copy, and a resumed download is no longer spliced from two versions. The Node reader's `"<mtime>-<size>"` tag is gone; the Bun and Deno entries send a tag for the first time.
  
  - A tag is remembered per process for the file version it was read from (device, inode, size, mtime and ctime), so a known file costs no extra read. The first request for a file reads it once, and a file within the buffered size is then served from those bytes. Concurrent first requests share one read. A file changed in the last 2 s is read again until its ctime settles. A file over 256 MiB (`CONTENT_TAG_MAX`) is tagged by that identity instead: still strong, but different on each instance.
  - `Last-Modified` is sent only while the file's mtime is the time of its own last change (within 1 s of its ctime). A file whose mtime a copy or build set, such as every file in a container image, is sent without it, so `If-Modified-Since` cannot validate it.
  - An `If-Range` date no longer keeps a range for a file with a strong tag; a client resumes by the tag. On Node a configured strong `ETag` likewise sends the whole file for a date, while a configured weak one still lets a configured `Last-Modified` resume by its exact date.
  - `@nifrajs/core/static-file` exports `contentTags`, `CONTENT_TAG_MAX`, `lastModifiedOf` and `isNotModified`, the `If-None-Match` and `If-Modified-Since` check all three readers share. `ifRangeAllowsPartial` now takes the file's tag.

## 5.3.0

### Patch Changes

- 190ab39: A raw request target with a character a URL parser percent-encodes in a path (`"`, `<`, `>`, `^`, `` ` ``, `{`, `}`, a control, space or non-ASCII) now routes the same on every runtime. Bun and workerd route the parsed path, so `GET /vault<tag>` reached a route registered as `/vault%3Ctag%3E` there, while Node, Deno and Bun's native route table matched the raw text and could pick a broader `/:id` route with different guards. Node and Deno now encode such a target before anything reads it, and Bun's native table hands a param holding one of those characters to the portable router.
- c98049d: No behavior change: the character classes that decide which characters a parsed request path keeps as written now list each character instead of using the ranges `#-;` and `?-]`. They match the same set.
- 0f31edf: A raw `^` in a request path now routes as `%5E` on Deno too, as it already did on Bun, Node and workerd. Deno's URL parser keeps a `^` in a path as written, so `GET /vault/^` reached `/vault/:id` there and the static `/vault/%5E` everywhere else. The cross-runtime request-target matrix gains the case.
- 4877137: No behavior change: a resolved request path encodes `^` with one unconditional replace, which costs fewer bytes in every server bundle.

## 5.2.1

No changes in this release.

## 5.2.0

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.

## 5.1.0

### Patch Changes

- 7c8b345: A WebSocket route with `validateSend: true` now checks its outbound frames against `sendSchema` on Node and Deno too, as it already did on Bun: a frame the schema refuses is dropped before it reaches the client and reported to the route's `error()`. Before, `@nifrajs/node` and `@nifrajs/deno` sent every frame unchecked. The upgrade outcome a nifra app hands an adapter now carries a `sender` that adapters wiring their own sockets build `ws.send` with.

## 5.0.0

### Major Changes

- 4064f36: A `Response` a handler or hook returns or throws gets the request's `c.set.headers` it does not already carry, as well as its queued cookies, on every lane. A guard's `cache-control: no-store` now reaches a handler-built `Response`. The `Response`'s own headers win. `content-type`, `content-length`, `content-encoding`, `content-range` and `transfer-encoding` come from it alone, and `c.set.status` does not change its status. A `Response` that answers many requests is copied first, so one request's headers never reach another. A 101 upgrade and `Response.error()` take no headers. Mounted apps and `onRequest` responses are unchanged.

### Minor Changes

- de2cc1d: The Bun and Node servers that `buildTarget` generates cache only the client build's content-hashed outputs as immutable. A file copied from `public/` into `/assets/` now gets the one-day asset policy, so the browser revalidates it after a deploy. `servePublicDir` takes a `hashedFiles` set, and `serve`'s `static` mount takes `hashedFiles`, so a build manifest's `assets` list can decide which files are immutable. Without the list, both keep their prefix behavior.

### Patch Changes

- 077657f: `server({ gracefulSignals: { drainMs } })`, and `serve(app, { signals: { drainMs } })` on Node and Deno, set how long in-flight requests get to finish when SIGTERM or SIGINT stops the server before the stop forces them closed. `true` keeps the 10 second default. `nifra doctor` counts the object form as a graceful lifecycle.
- 5b22f4d: On Node, a hook that throws past `app.fetch` (an `onRequest` hook that reads `new Request(req)`, a mount handler that throws) used to answer `500` with nothing logged anywhere. The error now goes through the app's own `logger`, as Bun's `listen()` logs it, and the README says to copy a hook's request with `req.clone()`.
- 85e30d0: `serve()` accepts a `Host` name with an underscore, such as a container service name (`api_gateway:3000`). It used to answer every such request 400. The same names are accepted in `allowedHosts` and `canonicalHost`.
- f2c7943: `stop()` closes open WebSockets with code 1001 and terminates any still open when `drainMs` runs out. Before, an upgraded socket kept serving messages after `stop()` returned. An upgrade still resolving when `stop()` runs is terminated instead of opened.
- 146dbb9: On Node, a response the runtime refuses to write (a header value carrying CR/LF set through `status(...)` or `c.set.headers`) answered `500` with nothing logged. The error now goes through the app's own `logger`, as it does on Bun.
- e137d4a: A WebSocket on the Node adapter gets the `wsMaxPayloadBytes` of the app or mounted child that accepted it. Before, the first upgrade's cap applied to every later socket, so a child with a smaller cap could receive larger messages, or a larger cap could be cut short, depending on which child a client reached first. A cap of `0` now refuses every non-empty message with close code `1009`, as on Bun; before, `0` meant no limit.
- 7a165de: A Response returned to more than one request no longer carries one request's headers to another. A Response without a body (a module-level `new Response(null, { status: 204 })`, a kept redirect) can be sent any number of times, so the cookies a handler queues with `c.set.cookie`, the app's `responseHeaders`, and the headers written by `onResponse` hooks, response observers and response middleware go on a copy made for the request; the Response the handler returned stays as it was built. A Response with a body can be sent once: returning it again answers `500` with `{"ok":false,"error":"internal_error"}` and none of the headers written for the earlier request. On `@nifrajs/node`, a response whose body cannot be written is answered with a `500` that carries none of the headers set for it.

  `writableResponse(response, request?)`, exported from `@nifrajs/core/server`, returns the Response a request may write headers on: the response itself when it has a body and writable headers, otherwise a copy. Pass the request and a copy already made for it is reused by its later writers. `toResponse`, exported from `@nifrajs/core/edge-kit`, takes the same optional last argument: the copies and body-less responses it builds are then reused by that request's later writers instead of being copied again. A Response the handler returned is never treated as the request's own.

  `renderResult(result)`, exported from `@nifrajs/core/edge-kit`, renders a framework `ResponseResult` exactly as `toResponse` does without taking a handler's `Response`. `@nifrajs/edge` renders its rejections with it; responses are unchanged and the bundle is smaller.

- bf6eeb0: Static files, `public/` files and local image sources refuse a resolved path when any directory along it became a symlink between the containment check and the open. On macOS the open itself refuses such a path; on Linux the opened descriptor's path is checked; elsewhere the opened file must still be the one at the checked path. Before, only a symlink in the last component was refused. A refused `public/` file falls through like a missing one.
- 5a3c27a: On platforms other than macOS and Linux, Windows included, the check that a static, `public/` or local image file is still the file at its resolved path now runs its steps one after another and compares file identities exactly, so a single directory swap during the open cannot pass it. A race-free check does not exist there, because no file API can open a path without following a link in a middle directory; the `@nifrajs/node` README states that a tree a concurrent local writer can change is outside the guarantee on those platforms.

## 4.0.2

## 4.0.1

## 4.0.0

### Minor Changes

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

- a92345b: feat(node): conditional and range requests for static files

  `serve({ static })` sends a strong `ETag`, `Last-Modified`, and `Accept-Ranges: bytes`. It answers
  `If-None-Match` and `If-Modified-Since` with 304, and a single `Range` on GET with 206, or with 416
  and `Content-Range: bytes */size` when unsatisfiable. `If-Range` keeps the range only when it matches
  the current validator: the exact `ETag`, or the `Last-Modified` date to the second. An `ETag` or
  `Last-Modified` supplied through `headers`, in any case, is the validator these requests compare
  against. A 304 carries no `Content-Length` or `Content-Type`. Multi-range and malformed ranges get
  the whole file.

  fix(node): a request hook that reads the body through `req.clone()` leaves it readable for the route
  handler and schema validation.

### Patch Changes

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

- d530146: A request whose target is in absolute form (`GET http://host/path`) is routed as `/path` with its Host header, as Bun and Deno route it. Hooks and the router used to see the full URL appended to the origin.
- 334383c: - `c.req.signal` aborts when the client disconnects before the response finished, matching Bun and Deno.
  - A peer that resets the connection while an async WebSocket `upgrade` guard runs no longer ends the process.
  - On Node versions with `shouldUpgradeCallback`, a request whose `Upgrade` header is not a WebSocket handshake (such as curl's `h2c` offer) is served as an ordinary HTTP request instead of answered 404.
- 31072c1: A `HEAD` request to a route that streams its body cancels that body once the headers are sent, as on Bun and Deno, so the route's producer stops instead of running with no reader.
- 6d5b0e3: A client that leaves while a streamed response is idle now cancels the response body, as on Bun and Deno. Before, a stream waiting to produce its next chunk (an SSE feed, a streamed agent run) never learned the client had gone: it kept running, and `stop()` waited on it until the drain timeout.
- 1c104e6: A request with a WebSocket `Upgrade` header to a path that has no WebSocket route is answered by that path's HTTP route, as on Bun, with the response body streamed rather than buffered. A request other than `GET` carrying an `Upgrade` header is served as an ordinary request.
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

## 3.5.0

### Patch Changes

- d5b7c22: Harden request boundaries, error handling, resource limits, signing, and cross-runtime adapters for safer production releases.

## 3.4.0

## 3.3.0

## 3.2.0

### Patch Changes

- 87272f3: Harden cross-runtime response handling and Node parser-error behavior for production agent hosts.

## 3.1.0

### Patch Changes

- a7db515: Frontend framework deduplication is now applied consistently across the Bun build, the Vite build, and the Vite dev server, so React, Preact, and Svelte each load a single copy in every client bundling path.

## 3.0.0

### Patch Changes

- 0b84557: Proxying on Node no longer repackages request and response bodies through Web streams when both sides of the hop are Node-native.

  `@nifrajs/node` receives a Node `IncomingMessage` and must present a Web `Request`; `@nifrajs/proxy/undici` receives that `Request` and must hand undici a Node stream again. Nothing observable came of that round trip, but it was the bulk of the remaining distance to `@fastify/reply-from`, which never leaves Node streams. Measured on a pinned-core Linux rig against a local origin at 50 connections, as a share of what the origin serves unproxied: GET went from 22.3% to 25.7% (fastify 24.1%) and POST from 21.0% to 26.4% (fastify 26.8%).

  Nothing changes for callers. The Web view is still a real `ReadableStream` and is what any other consumer gets; the hand-off happens only when the receiving layer is going to write those bytes to a Node stream anyway, and only while the Web view is untouched. A body that has been read, is held by a reader, or has already been handed over takes the ordinary conversion instead, so a body can never be split between the two views.

  Also fixed on the way: an upstream body destroyed for a client that disconnected mid-request could raise an unhandled stream error and terminate the process.

- f0fd370: A plain render that Node refuses to write now answers 500 and leaves the server serving, and `status()` rejects an out-of-range code where it is written.

  The plain lane goes straight to the socket, so a header value never passes through the `Headers` constructor that rejects CR/LF on the Web lane. Node rejects it at `writeHead` instead - as it does an invalid status, or any write after the head is already out. On the synchronous lane that throw escaped the request; on the asynchronous ones it surfaced as an unhandled rejection, which by Node's default terminates the process, so an application reflecting request data into `c.set.headers` or `status(...)` had a route-shaped input that could take the server down. Every write is now contained: an unsent head becomes the ordinary flat 500, and a head already on the wire ends the connection, because a status line cannot be recalled and a half-written body must not be left for the client to parse.

  `status(code, ...)` now throws a `RangeError` for a code outside 200-599 or a non-integer. A plain render carries its status to `writeHead` unexamined, so an out-of-range value used to fail at the socket, far from the handler that produced it.

- 004deee: `redirect()` returns a plain render instead of a `Response`.

  A redirect is a status line and one header - the most body-less response there is - and building a Web `Response` for it costs the whole object, plus a stream drained back out on Node. It is now the same plain-data value `status(...)` produces, rendered on the lane an ordinary return takes: same bytes on the wire, now with a `content-length` on Node rather than a chunked empty body.

  `redirect(...)` is still returned or thrown from exactly the same places - loader, action, layout gate - and `return redirect()` / `throw redirect()` stay interchangeable, including the client-submit conversion to a 204 + `X-Nifra-Redirect`.

  **Breaking:** the returned value is no longer a `Response`, so `.status`, `.headers`, and `instanceof Response` are gone from it.

  - Reading it: `redirect("/x").plain` is `{ status, headers, body }`. `toResponse()` builds the `Response` if something genuinely needs one.
  - Adding headers: pass them - `redirect("/x", { headers: { "cache-control": "no-store" } })`. Cookies are unaffected; they still ride `c.set` and apply to a redirect exactly as before.
  - Testing it: assert on `.plain` (or `toResponse()`), not on `.status`.

  The Node writer was framing a body-less response as chunked: `writeHead` followed by a bare `end()` leaves Node to pick the framing, so the shortest response the framework emits went out with a chunk terminator and no length, where every Web-native runtime sends `content-length: 0`. It now declares the zero length on both lanes - a plain render, and a hand-rolled `Response` whose body is `null`.

  A `Response` built from bytes - `new Response("hi")`, a `Uint8Array`, a `Blob` - now declares its length too. It hands those bytes over as a stream, exactly as a live producer does, so the writer could not tell the two apart and framed both as chunked. It now reads one chunk and gives the stream a microtask to say it is done: a source-backed body has already enqueued everything and closes inside it, a producer still generating does not. At most one chunk is held, never the whole body, so a large or endless stream is unaffected - and the microtask costs a streaming response no bytes on the wire, since Node does not flush the header until the first write either way.

  Excluded throughout: HEAD, whose length describes the GET's body that neither lane knows; a status that cannot carry a body; and a length the caller set for itself. A relayed upstream body is also left alone - its length is the upstream's business.

  A hand-rolled `Response` from a loader or action is untouched - still passed through verbatim, still converted the same way on a data request. Only what `redirect()` itself returns changed.

- 6a5dff3: Static files are handed to the socket as the file stream they already are, instead of being repackaged through a Web stream first.

  Same hand-off the proxy path uses: the response body is still a real `ReadableStream` and is what any middleware or other consumer gets, and anything that touches it first takes the ordinary conversion instead. On a pinned-core Linux rig at 50 connections this is worth about 2% on a 64 KB asset (8618 to 8809 req/s, every sample separated); on a 1 KB asset the difference sits inside run-to-run noise. Static serving is dominated by filesystem work rather than by the conversion, so the gain is small by nature.

  The file descriptor behind a served file is closed on the new path whether the response completes or the client leaves mid-body.

- f0fd370: A static file is resolved, containment-checked, and opened as one step that a symlink swap cannot race.

  The lexical `..` guard on the requested path cannot see a symlink inside the served tree that points outside it, and the follow-up defence resolved the path, checked it, and then opened the original name - a window a local attacker who can write inside the tree wins by swapping a link between the check and the open, so the descriptor streams an external file while the check answered on a contained path. The served path is now resolved with `realpath`, the containment check runs on that resolved name, and the resolved name is opened with `O_NOFOLLOW`, so a link appearing on the final component after the resolve is refused rather than followed. A non-regular file (a directory, a device) still answers 404 from its opened descriptor's own stat, not from a separate lookup.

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

## 2.14.1

## 2.14.0

### Patch Changes

- 1c61e1e: `HEAD` requests now return an empty body while still advertising the `Content-Length` a matching `GET` would produce, per the HTTP spec. Previously a response body was written on `HEAD`.

## 2.13.0

### Patch Changes

- 7535ce1: A direct body read on Node - `c.req.json()`, `c.req.text()`, `c.req.arrayBuffer()`, `c.req.bytes()`
  on a raw-body route - now reads straight off the socket instead of first building the Web `Request`
  the adapter had been deferring. The body cap is unchanged and still enforced by the same bounded
  reader: an over-cap `Content-Length` is rejected before buffering, a chunked body is still aborted
  mid-stream rather than buffered first, `clone()` inherits the cap, and `c.boundedBody(explicit)`
  still overrides it in either direction. `c.req` keeps its identity and every other member behaves
  as before. Net: a raw-body `POST` that reads through `c.req` gets a large throughput gain - roughly
  +65% on the JSON-body workload in the Bun HTTP framework benchmark on Node - and is no longer the
  slowest lane in a nifra app.
- 9ee466e: Add an opt-in `serve({ fastResponse: true })`. With it on, a handler that returns a hand-rolled
  `new Response(body)` with a string body rides the same direct-write lane `c.text` / `c.json` already
  use: the reply reaches the socket from a status, a header record, and the bytes, instead of the
  adapter draining a `Response` body stream. It works by swapping `globalThis.Response` for a stand-in
  that defers a _simple_ construction (a string body, no `statusText`, and no headers or a plain header
  record) and builds a real `Response` for anything else (a stream, a `Blob`, `null`, a `Headers`
  instance) unchanged. A simple response is byte-identical to before, including the `content-type` the
  native constructor infers, and stays `instanceof Response`.

  Off by default: `c.text` / `c.json` get the fast lane without any global change, so prefer them.
  Reach for `fastResponse` only when handlers build `Response` by hand on a hot path - it patches a
  process-global builtin, so every `new Response(...)` in the process goes through the stand-in.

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

## 2.12.0

### Minor Changes

- 0a91064: Two new `serve()` options decide the authority in `request.url`. `allowedHosts` takes a list or a
  predicate and answers `400` before the app runs when the inbound `Host` is not one of them;
  `canonicalHost` builds every request URL from one fixed authority and ignores the inbound value, the
  right setting behind a proxy that already validates. Both parse the header properly: the port is
  range-checked, the bracketed IPv6 form is handled, and anything carrying CR/LF, whitespace, or
  userinfo is rejected.

  The check runs at request entry, so the lean GET path that builds its URL lazily is covered too.
  With neither option set, behavior is unchanged and the host in `request.url` remains
  client-controlled - the README now says so, along with the public-only contract for the `static`
  root.

- df18a93: The static file server denies dotfiles by default. A request whose path contains a dot-leading
  segment (`/.env`, `/.git/config`, `/.hidden/app.js`) - including `%2E`-encoded spellings - answers
  `404` with the same body as a missing file, so probing cannot distinguish "hidden" from "absent".
  Dotfiles land in build output by accident (`.env` next to the bundle, a copied `.git` tree), so
  serving them is opt-in: set the new `dotfiles: "allow"` option when the directory deliberately
  contains them (e.g. `/.well-known`). Filenames that merely contain dots (`logo..png`) are
  unaffected; the check rides the existing traversal pass, adding no filesystem access and no
  per-request cost on clean paths.

### Patch Changes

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

- f8b0097: A `.ws()` route's `maxPayloadBytes` is now enforced on every runtime, not only the ones whose socket
  implementation happened to police it. The declared cap travels with the upgrade outcome, so the Node
  bridge hands it to `ws` as `maxPayload`, and the Deno and Workers/`attachWebSocket` message paths
  measure the frame and close with `1009 message too large` instead of delivering it. A route that
  declares no cap is untouched and pays nothing: sizing a text frame costs a UTF-8 encode, so the
  measurement only runs where a cap exists.

## 2.11.0

## 2.10.0

## 2.9.1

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

## 2.8.2

## 2.8.1

### Patch Changes

- 78d66a4: Node serving got measurably faster - ahead of Fastify on every workload in our benchmark, where it previously trailed by ~2%. Three changes, all behavior-preserving:

  - Buffered responses (node-direct JSON and SSR body outcomes) now declare `Content-Length` instead of falling back to `Transfer-Encoding: chunked` - a known-length body never needed chunked framing, which cost extra wire bytes and client parsing on every response, and no other runtime chunked these.
  - The socket-peer platform object is built once per connection and reused across keep-alive requests (the peer address cannot change mid-socket).
  - Routing on Node now splits pathname/search straight from the origin-form request target; the absolute URL is only synthesized if something actually reads `c.req.url`. `RequestSource` gained an optional `urlParts` field for sources that already hold the split target.
  - An absent-header probe no longer falls through to the source's `Headers` object: a source-implemented `header()` returning `null` is authoritative. The fallthrough was materializing a full `Headers` on every POST (the body lane's `transfer-encoding` check), measured at ~4% of request CPU - the POST lane on Node is ~9% faster without it.

## 2.8.0

## 2.7.1

## 2.7.0

## 2.6.1

### Patch Changes

- 5840c98: Two hot-path costs removed. On Bun, the socket peer address is now resolved lazily: `c.clientIp` keeps its documented raw-peer behavior, but the underlying `requestIP()` lookup (surprisingly expensive per request) only runs when something actually reads it - trust-mode routes still resolve it before the handler. On Node, buffered SSR responses no longer clone the response-header record (and every Set-Cookie array) before `writeHead` - the producer already hands over response-normalized names and values.

## 2.6.0

### Patch Changes

- e6349e5: Security hardening across input parsing and code generation. Every regex that runs on caller-influenced input (URL paths, route patterns, stylesheet and SVG sources, manifest text) is now linear - no polynomial backtracking on adversarial input. SVG preamble stripping and tag removal can no longer splice removed delimiters into new markers. Static file serving rejects `..` traversal in the request form outright and confines the resolved path with a `relative()` containment check. Generated code embeds strings through an escaper that neutralizes `</script>` breakout and the U+2028/U+2029 line separators, and HTML entity decoding resolves `&amp;` last so double-encoded entities cannot double-unescape.
- 994a944: `serve` no longer passes an explicit `undefined` hostname to `http.Server.listen`. Node accepts that overload, but Bun's Node-compatible server can misinterpret it (especially with `port: 0`) as a failed bind; omitting the argument selects the same default host with an unambiguous overload.

## 2.5.0

## 2.4.0

## 2.3.0

## 2.2.0

## 2.1.0

## 2.0.0

### Minor Changes

- a7b1d60: Add `c.clientIp` - the caller's IP, derived correctly and vendor-neutrally.

  By default it is the raw socket peer the serving adapter observed (`listen()`, `@nifrajs/node`, `@nifrajs/deno` supply it; any caller can pass it via `app.fetch(req, { clientIp })`), the one address a client cannot forge - and never a forwarded header. Behind a reverse proxy or CDN, set the `clientIp` server option to derive the real caller from the forwarding chain as far as you trust it:

  - `server({ clientIp: { trustedHops: n } })` reads `X-Forwarded-For` past `n` proxies you operate (a short header fails closed to `undefined`);
  - `server({ clientIp: { header: "x-real-ip" } })` trusts one edge-set header's first value.

  Declaring trust the app can't enforce would let clients forge their IP, so it stays unset by default. `c.clientIp` is safe to key rate limits and audit logs on, and is resolved once before handlers, `derive`, and hooks run.

### Patch Changes

- ade0c7a: Add a curated `@nifrajs/core/server` entry for the common HTTP runtime and dedicated subpaths for
  contracts, classification, cookies, logging, routing, Standard Schema, SEO, SSE, and webhooks. The
  package root remains backwards compatible, while new scaffolds and first-party runtime packages avoid
  eagerly parsing opt-in causality, invariant, manifest, reflection, capability, and assurance tooling.

## 1.13.0

## 1.12.0

## 1.11.0

## 1.10.0

## 1.9.1

## 1.9.0

## 1.8.0

## 1.7.0

## 1.6.0

## 1.5.0

## 1.4.0

## 1.3.1

## 1.3.0

## 1.2.2

## 1.2.1

## 1.2.0

### Minor Changes

- 0ac2182: perf(node): lean request source for GET/HEAD

  GET/HEAD requests (the bulk of API traffic) now use a smaller request-source object in the Node
  adapter: no body plumbing is allocated (GET/HEAD carry none, per the fetch spec - `body` is `null`,
  `boundedBody()` resolves empty), while headers and the full Web `Request` stay lazily available if
  read. Body-capable methods keep the existing lazy source. No behavior change.

## 1.1.0

## 1.0.0

### Patch Changes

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
