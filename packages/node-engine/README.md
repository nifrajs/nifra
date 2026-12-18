# @nifrajs/node-engine

Serve a nifra app from Node on Nifra's own Rust engine (`native/nifra-engine`): a native HTTP/1.1, HTTP/2 and WebSocket server with in-process TLS, polled by Node's libuv loop and reached through a N-API addon (`nifra-napi`).

It is a sibling of `@nifrajs/node` and `@nifrajs/node-uws`. The engine hands requests over in batches through shared buffers, with the head and body complete, so requests reach the app through the node-direct lane with no `http.Server` underneath and no Web `Request` unless a route asks for one.

```ts
import { server } from "@nifrajs/core"
import { serve } from "@nifrajs/node-engine"

const app = server().get("/hello", () => ({ hello: "world" }))
const running = await serve(app, { port: 3000 })
// later
await running.stop()
```

Requires Node 22 or newer and the built addon (`win32`, `darwin`, and `linux`, with `NIFRA_ENGINE_TRANSPORT=uring|epoll|uv` on Linux; pass `fallback: true` to fall back to `@nifrajs/node` if no native binary is available). `@nifrajs/node` is a peer dependency: this package reuses its Host policy, lifecycle and outcome runtime.

Build `nifra-napi` with Cargo from `native/nifra-engine` (or stage prebuilt `.node` binaries via `bun run scripts/stage-native-addon.ts`); `serve()` loads from `NIFRA_RUST_ENGINE_PATH`, installed platform packages (`@nifrajs/node-engine-<platform>-<arch>[-gnu|-musl]`), local `packages/node-engine/prebuilds/`, or `native/nifra-engine/target/{release,debug}`. The loader opens the shared library in place.

Run the TypeScript integration tests from the repository root on Node 22.18 or newer. On macOS:

```sh
cargo build --release --manifest-path native/nifra-engine/Cargo.toml -p nifra-napi
bun run --filter @nifrajs/node-engine build
cp native/nifra-engine/target/release/libnifra_napi.dylib /tmp/nifra_napi.node
NIFRA_RUST_ENGINE_PATH=/tmp/nifra_napi.node node --test packages/node-engine/test-node/*.test.ts packages/node-engine/test/rust-runtime.test.mjs
```

On Linux, use `libnifra_napi.so`.

Set `NIFRA_ENGINE_TEST_DENO=1` with Deno on `PATH` to include the live adapter comparison in
`parity.test.ts`. CI enables this comparison.

## Robustness checks

- Parser fuzzing: `cargo test --manifest-path native/nifra-engine/Cargo.toml -p nifra-http -p nifra-ws --test fuzz`; `NIFRA_FUZZ_CASES` lengthens it.
- WebSocket conformance (Docker): `node packages/node-engine/conformance/autobahn.mjs`.
- HTTP/2 conformance: `H2SPEC=/path/to/h2spec node packages/node-engine/conformance/h2spec.mjs`.
- Soak: `SOAK_SECONDS=600 node packages/node-engine/conformance/soak.mjs`. Run it on Linux; macOS
  runs short of client ports at this connection rate.

Each takes the addon from `NIFRA_RUST_ENGINE_PATH` and the package's built `dist`. A panic in the
engine closes the connection or fails the request that raised it; an out-of-memory abort or a stack
overflow still ends the process.

## `serve(app, options)`

Resolves to an `EngineServer` once the port is bound. Invalid options throw before anything is started.

| Option | Meaning |
|---|---|
| `port` | Required unless `path` is set. `0` picks a free port; read it from `running.port`. |
| `hostname` | Interface to bind. Default: all. |
| `path` | Unix domain socket path to listen on instead of TCP `hostname`/`port`. |
| `protocol` | The scheme `Request.url` carries. `"https"` when `tls` is set, else `"http"`. |
| `tls` | In-process TLS (rustls): inline `cert` / `key`, or `cert_file_name` / `key_file_name`, optional `serverNames` SNI entries, plus optional `ticketKeys`. |
| `http2` | HTTP/2 beside HTTP/1.1 on the same port (including RFC 8441 WebSocket over HTTP/2). `true`, or an object of settings. |
| `compression` | Native response compression (`zstd`, `br`, `gzip`, `deflate`) via `Accept-Encoding`. |
| `fallback` | Fall back to `@nifrajs/node` (`node:http`/`node:https`) when no native addon can be loaded. |
| `static` | Static file middleware (`serveStatic(...)`) or handler consulted before routes on GET/HEAD. |
| `fastResponse` | Swap `globalThis.Response` for the lazy direct-write wrapper to skip stream drains. |
| `maxBodySize` | Largest request body, in bytes (default 1 MiB) when buffering request bodies. |
| `oversizeWindow` | Bytes past `maxBodySize` still buffered so the app can answer with its own 413 body. Default 1 MiB; `0` turns it off. |
| `wsMaxMessageSize` | Largest WebSocket message before the engine fails the connection with 1009. |
| `wsDeflate` | Enable RFC 7692 WebSocket `permessage-deflate` compression (`true` or options); individual routes may override via `handler.deflate`. |
| `allowedHosts`, `canonicalHost`, `normalizeTarget` | The same Host and target policy `@nifrajs/node` applies. |
| `validateHost` | `true` checks every request's `Host`. Off by default; setting `allowedHosts` or `canonicalHost` turns it on. |
| `engine` | Engine limits & streaming: `streamRequestBodies`, `eagerRequestSignal`, `wsMaxBackpressure`, `wsCloseOnBackpressureLimit`, `idleTimeoutMs`, `headersTimeoutMs`, `requestTimeoutMs`, `maxHeaderBytes`, `maxConnections`, `reusePort`. |
| `gracefulSignals` | `true`, or stop options: SIGTERM and SIGINT call `stop()`. Off by default. |

### The server handle

| Member | Meaning |
|---|---|
| `port` | The bound port (`0` for Unix domain sockets). |
| `path` | The bound Unix domain socket path when started with `path`. |
| `stop({ drainMs, delayMs })` | Runs the app's `onStopping` hooks, keeps serving for `delayMs`, stops accepting, lets in-flight requests and sockets finish for up to `drainMs` (default 10 s), closes what is left, then runs `onStop`. Open WebSockets are closed with 1001 "server shutting down". |
| `reloadTls(tls?)` | Swaps the certificate for every new handshake. See below. |
| `addServerName(entry)` / `removeServerName(host)` | Adds/replaces or removes an SNI certificate at runtime. |
| `[Symbol.asyncDispose]()` | `await using` support; same as `stop()`. |

## Request bodies

By default the engine buffers a request whole before the app runs, so `maxBodySize` bounds the memory one request can hold. This section describes that mode; with `engine.streamRequestBodies` on, see [buffered vs streaming request bodies](#notes-on-buffered-vs-streaming-request-bodies). The default is 1 MiB, or the largest `maxBodyBytes` among the app and the apps mounted in it when that is more; a route with its own larger `schema.bodyLimit` needs `maxBodySize` set to match.

A body over `maxBodySize` gets a 413. The engine buffers up to `oversizeWindow` (default 1 MiB) past the cap so that a body only a little over it is answered with the same JSON body the app's own 413 carries (`{"ok":false,"error":"payload_too_large"}`), on a connection that stays usable. Past the window the engine refuses natively and closes the connection as the body passes it: a declared `Content-Length` is refused before any body is read, and a chunked upload is cut off a chunk or so past the window. That refusal has an empty body, which the engine gives no way to change. `oversizeWindow: 0` skips the window: every body over the cap is refused natively and the request path does no size check. A request therefore holds at most `maxBodySize` plus `oversizeWindow` in memory.

## Headers

The engine hands headers over one call at a time or all at once, and the second costs more the more headers a request carries. The request path asks for the few it needs (`Host`, `Content-Length`, `Content-Type`, `Transfer-Encoding`, `Upgrade`) and reads the whole list only if the app asks for another header or for `Headers`. A repeated `Content-Type` reads as its first value, as on Node; the engine refuses a repeated `Host`, a conflicting `Content-Length` and a repeated `Transfer-Encoding` before the app runs. A request's headers are read from the engine while it is being answered, so a handler still running after its client disconnected finds none that it had not already read.

### Host validation

Off by default, as `validateHost` is on the Bun and Deno server. With it off, `Host` is read only when `req.url` is asked for, as sent. It never takes part in routing here, which comes from the request target the engine parsed. A `Host` holding a path, query, fragment or userinfo delimiter is refused with a 400, and an empty one reads as `localhost`, so `req.url` never names a path the router did not see. What gets through is a `Host` the URL parser refuses, such as an out-of-range port: the request is answered, and reading `req.url` then throws.

`validateHost: true` reads and checks every request's `Host` before the app runs: a malformed one is refused with a 400, and `req.url` is built from the normalized authority. It costs one engine call per request. Turn it on for a server that clients reach directly. Behind a proxy or CDN that already checks `Host`, leave it off. `allowedHosts` and `canonicalHost` need every `Host` read, so setting either turns it on, and `validateHost: false` beside them is refused. Fixed replies answered inside the engine are skipped while it is on, since they would not be checked.

### Request signal

`req.signal` is created when a handler first reads it, so a request nobody reads it from pays nothing. A `Request` made from the incoming one with `new Request(req)` has its own signal that the engine never reaches, so it does not abort when the client leaves, and work started from it (an upstream call) runs until it finishes. `req.signal`, `req.clone()` and `new Request(url, req)` are connected. A handler that forwards the request this way sets `engine.eagerRequestSignal: true`: the signal is connected as the request is built, at about 1 to 2 microseconds a request.

## Fixed replies

`staticResponse()` (`GET` and `POST`) and `echoParam()` `GET` routes are registered with the engine, which answers them without calling into JS. They are skipped under a Host policy (every request's Host must be read), `GET` fast paths are skipped when `static` middleware is active, and a fixed `POST` carrying browser origin headers (`Origin` / `Sec-Fetch-Site`) stays on the router for cross-site checks.

## HTTP/2

```ts
await serve(app, { port: 443, tls: { cert, key }, http2: true })
```

With `tls`, clients negotiate `h2` by ALPN. Without it, a client opening with the HTTP/2 preface is served (prior knowledge, `curl --http2-prior-knowledge`). Every other client gets HTTP/1.1 on the same port. A request on an HTTP/2 stream reaches the app identically to an HTTP/1 request, including RFC 8441 Extended CONNECT WebSocket upgrades (`:protocol: websocket`) and streaming request/response bodies. Server push (`PUSH_PROMISE`), cleartext `Upgrade: h2c`, and HTTP/3 (QUIC) are not supported.

Queued response streams follow RFC 9218 extensible priorities, taken from the request `Priority` header or a `PRIORITY_UPDATE` frame: lower `u` urgency (`0`–`7`, default `3`) drains first, and `i` (incremental) streams at the same urgency interleave frames round-robin. Where one urgency has both kinds waiting, they alternate frame by frame. The server sends `SETTINGS_NO_RFC7540_PRIORITIES`.

`engine.requestTimeoutMs` bounds reception of each HTTP/2 request from its initial headers.
An upload that exceeds the deadline is cancelled while other streams keep running.
If the deadline expires inside an unfinished frame or HPACK header block, the connection closes.

Response header fields are compressed (Huffman coding and the HPACK dynamic table). `set-cookie` is sent as never-indexed.

`stop()` shuts each connection down in two steps: a `GOAWAY` that refuses nothing and a `PING`, then, once the peer answers or after one second, the final `GOAWAY`. Requests already on their way are served.

### Settings

`http2` also takes an object. A value out of range makes `serve()` throw.

| Setting | Default | Meaning |
|---|---|---|
| `maxConcurrentStreams` | 128 | Streams open at once on a connection. |
| `initialWindowSize` | 1 MiB | Flow-control window of each request body. |
| `connectionWindowSize` | 4 MiB | Flow-control window of the connection, 65535 or more. |
| `maxFrameSize` | 16384 | Largest frame accepted. |
| `headerTableSize` | 4096 | Bytes of each HPACK table, request and response side. 0 to 65536. |
| `maxSendBuffer` | 16 MiB | Queued response bytes per connection. At this limit the next buffered response with a body is reset with `ENHANCE_YOUR_CALM`, and past it a streamed one is told to wait. |
| `pingIntervalMs` | 0 (off) | Quiet time after which a `PING` is sent, checked once a second. A peer that answers is not idle: set this below `idleTimeoutMs` to keep a live one open. |
| `pingTimeoutMs` | 20000 | Budget for the answer before the connection closes. |

### Response trailers

HTTP/2 only:

```ts
import { setResponseTrailers } from "@nifrajs/node-engine"

app.get("/report", (c) => {
  setResponseTrailers(c.req, { "x-checksum": "abc123" })
  return { ok: true }
})
```

Pass the `Request` the engine made (`c.req`, or the first `fetch` argument), not a copy, and call it before the body ends: a streamed body can call it from its last `pull`. It returns `false`, and sets nothing, on HTTP/1.1, once the response is complete, or for a name that cannot be a trailer (a pseudo-header, a connection field, `content-length`, `host`, `te`).

### HTTP/2 benchmarks

Both scripts load the built `core` and `node-engine` packages and the native addon. From a fresh checkout, build them first:

```bash
bun install && bun run build && bun run --filter '@nifrajs/node-engine' build
cargo build --release --locked -p nifra-napi --manifest-path native/nifra-engine/Cargo.toml
```

- **CI (`h2load`)**: `bench/h2-compare.mjs` runs rotated, serial `h2load` comparisons across `nifra-engine-h2c` (prior knowledge), `nifra-engine-h2` (TLS + ALPN), `nifra-engine-h1` (`--h1`), `node-http2-h2c`, and `node-http2-h2` in the `Engine compare` workflow (`compare-h2` job). Every target holds the same number of requests in flight: the HTTP/1.1 run opens `CLIENTS` x `MAX_STREAMS` connections.
- **Local microbenchmark**: `node packages/node-engine/bench/h2-bench.mjs` compares `nifra-engine` (HTTP/1.1 and `h2c`) against `node:http2` using Node's built-in client (useful for quick regression checks, though client-bound at high concurrency).

For ad-hoc runs with `h2load` (from `nghttp2`), run:

```bash
# cleartext, prior knowledge
h2load -c 64 -m 10 -D 10 http://127.0.0.1:3000/hello
# TLS, negotiated by ALPN
h2load -c 64 -m 10 -D 10 https://127.0.0.1:3000/hello
# the same server over HTTP/1.1, for the comparison that matters
h2load -c 64 -m 10 -D 10 --h1 http://127.0.0.1:3000/hello
```

`h2load` ships with nghttp2. `oha --http2` and `bombardier --http2` also work, but on a fast server they run out of client before the server does, so a figure from them says little about the server. A comparison is only fair against another server on the same machine, with the same route, the same TLS settings, and `http2: true` on this one. Report the scope with every number: runtime and engine version, cleartext or TLS, connections and streams per connection, and whether the client was the bottleneck.

## WebSockets

An app that exposes `resolveWebSocketUpgrade` (every nifra app does) serves its `app.ws()` routes. A plain `{ fetch }` handler cannot, and a handshake to it is refused with 501.

- A guard's rejection answers the handshake with its own status, headers and body. A path with no socket route is answered by its HTTP route.
- Text arrives as a `string`, binary as a `Uint8Array`. A handler that throws reaches the route's `error()` and never ends the connection.
- `ws.close()` refuses a code or reason a server may not send, with a `RangeError`, as on the other adapters.
- `ws.raw` is an `EngineSocket`: `id`, `headers()`, `query()` and `remoteAddress()` of the handshake. The engine keeps no socket object to hand out.
- The engine takes one message cap per listener. Unless `wsMaxMessageSize` is set, it is the largest `wsMaxPayloadBytes` among the app and the apps mounted in it that serve sockets, else the engine's 16 MiB. A route whose app declares less is held to its own, and a message over it closes the socket with 1009.

- The peer's close code and close reason (`ws.close` / `handler.close`) are reported verbatim, and `ws.getBufferedAmount()` / `handler.drain` track per-socket backpressure.

## Notes on buffered vs streaming request bodies

- By default, request bodies are buffered up to `maxBodySize` plus `oversizeWindow`; a body past the window gets the engine's empty 413 rather than the app's own error.
- Set `engine.streamRequestBodies: true` to stream HTTP/1.1 and HTTP/2 request bodies incrementally with socket/window backpressure. `requestTimeoutMs` bounds the whole upload, and an HTTP/2 peer that sends more than the larger of `http2.initialWindowSize` and 65535 bytes into a paused stream has that stream reset. `maxBodySize` does not apply to a streamed body: the route's `bodyLimit` does, except that `c.boundedBody(maxBytes)` and `c.boundedJson(maxBytes)` use the cap they are given, which may be larger. Where no route limit applies (a `bodyLimit: "unlimited"` route, or an `onRequest` hook), the request's own readers (`text()`, `json()`, `arrayBuffer()`, `bytes()`, `blob()`, `formData()`, `clone()`) are held to `maxBodySize` and answer 413 past it; reading `req.body` yourself has no cap.

## Certificate reload

```ts
running.reloadTls({ cert, key }) // a new certificate
running.reloadTls() // read the current files again
```

New handshakes, HTTP/1.1 and HTTP/2, get the new certificate; connections already open keep theirs. The argument is the whole `tls` shape, not a diff. With none, the current `tls` options are read again, which is how rotated certificate files are picked up. Session tickets carry over, so resumption survives the new certificate. It throws, leaving the certificate in place, on material the engine refuses, on a server without `tls`, and after `stop()`. Nothing watches the files; call it from a signal handler or a timer.

## Failed streams

When a streamed body fails after its head is out, the response is cut so the client sees a failure instead of a complete answer. The engine has no call that cuts one connection, so this uses two of its own behaviours:

| Response | HTTP/1.1 | HTTP/2 |
|---|---|---|
| Declared `Content-Length`, body falls short | Connection closed | Stream reset |
| No declared length | Connection closed, no chunk terminator | Stream reset |

The failure is also reported through the app's error hook.

## Clustering

```ts
import { serveCluster } from "@nifrajs/node-engine/cluster"

const node = await serveCluster(() => buildApp(), { port: 3000, workers: 4 })
if (node.role === "primary") {
  // node.workers(), node.stop(), node.restart(), node.reloadTls()
}
```

A primary process supervises worker processes that each run the engine on the same port with `SO_REUSEPORT`, so the kernel spreads accepted connections across them. The file runs in the primary and again in every worker, as with `node:cluster`; the app is built only in workers. `serveCluster` takes every `serve()` option plus:

| Option | Meaning |
|---|---|
| `workers` | Worker processes. Default: one per core. |
| `respawn` | Replace a worker that dies. Default `true`; a worker that keeps dying within seconds of starting is given up on after ten tries. |
| `onWorkerEvent` | Called in the primary with `listening` and `exit` events. |

The primary resolves once every worker is listening, and rejects after stopping the others if one cannot start. `stop()` and `gracefulSignals` drain every worker; one still alive well past the drain is killed. Workers share a set of TLS session-ticket keys, and the primary's `reloadTls()` reloads the certificate in every worker (PEM text or file names only, since it crosses a process boundary).

### Rolling restart

```ts
process.on("SIGUSR2", () => void node.restart({ drainMs: 10_000 }))
```

`restart()` replaces the workers one at a time: a new worker starts and is listening before the one it replaces is stopped, so the port is always served and capacity never drops. Each old worker gets the usual graceful stop (`drainMs`, `delayMs`). New workers run whatever the entry file and its imports are on disk when they start, which is how a deploy picks up new code without dropping the port. It resolves once the last old worker has exited.

If a new worker does not start within `startTimeoutMs` (default 30 s), the restart stops there and rejects: workers not yet replaced keep serving, and the ones already replaced stay replaced. `stop()` during a restart ends it. A second call while one is under way returns the first.

On Linux, closing a worker's listening socket resets the connections that were still being accepted on it, so a client can see a reset on a connection it opened in that instant. It is a small fraction of new connections and it scales with the connection rate. A client that retries an idempotent request once, as any client behind a load balancer does, does not notice: in testing, a second attempt never failed. On macOS no request failed. Setting `net.ipv4.tcp_migrate_req=1` makes the kernel hand those connections to the other workers, which reduced the resets in testing but also left some requests stalled until the client timed out, so it is not recommended with this engine.

`port` must be fixed: workers cannot share an ephemeral one. Windows has no `SO_REUSEPORT` and is refused. The Linux kernel balances accepts across the workers; macOS and BSD accept the shared bind but send new connections to one worker, so use it there for development only.

## Feature parity

`@nifrajs/node-engine` supports `static`, `fastResponse`, `compression`, `path` (Unix domain sockets), SNI multi-cert (`tls.serverNames` + `addServerName`/`removeServerName`), WebSocket native pub/sub + backpressure + peer close reason + RFC 8441 over HTTP/2, `> 4 GiB` response framing, and incremental streaming request bodies (`engine.streamRequestBodies`).

## Benchmark

`bench/compare.mjs` runs a rotated, serial `wrk` comparison on one Linux box, in two tiers:

- **Frameworks**, each answering the same three routes as an ordinary app: nifra on the Rust engine (`nifra-engine`, and `nifra-engine-host` with `validateHost`), on `@nifrajs/node-uws` (`nifra-uws`) and on `node:http` (`nifra-node`), and the Moro framework (`moro`). Workloads are a path-parameter GET, the same with a browser-sized header set, and 13 B and 1 KiB JSON POSTs with validation.
- **Raw engines**, each driven directly by one shared handler (`bench/raw-handler.mjs`) with no router, hooks or content-type check, so every engine does the same work for the same bytes: `raw-nifra-engine` (the addon on its batch ABI), `raw-uws`, `raw-node` and `raw-moro-engine` (`@morojs/engine`).

The first table reports median req/s, spread, and each row's ratio to `moro` and to `nifra-uws`. The second divides each framework by its own raw engine, which is that framework's layer cost; comparing raw engines to each other is the engine gap. `nifra-engine#2` is an A/A control, so its gap to `nifra-engine` is noise. A framework row set against a raw row of another stack is not a like-for-like comparison.

Moro is a benchmark competitor only. No nifra package depends on it: `bench/moro` holds its own `package.json` and `package-lock.json` (outside the workspace), installed with `npm ci` and found through `MORO_DIR`.

```sh
npm ci --prefix packages/node-engine/bench/moro --ignore-scripts
ROOT="$PWD" MORO_DIR="$PWD/packages/node-engine/bench/moro" NIFRA_RUST_ENGINE_PATH=/path/to/nifra_napi.node node packages/node-engine/bench/compare.mjs
```

Numbers that are reported come from the `Engine compare` workflow (manual dispatch), not from a developer machine. Configuration is environment: `ROUNDS`, `DURATION`, `TARGETS`, `WORKLOADS`, `OUT`.

## For AI agents

See the [package contract card](https://github.com/nifrajs/nifra/blob/main/packages/node-engine/LLM.md) and the [full Nifra corpus](https://github.com/nifrajs/nifra/blob/main/llms-full.txt).
