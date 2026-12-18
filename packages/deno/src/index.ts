/**
 * Run a nifra app (or any Web-`fetch` handler) on Deno via `Deno.serve`.
 *
 *   import { serve } from "@nifrajs/deno"
 *   import { server } from "@nifrajs/core/server"
 *   const app = server().get("/", () => ({ ok: true }))
 *   await serve(app, { port: 3000 })
 *
 * `Deno.serve`'s handler already receives a Web `Request` and returns a `Response`, so -
 * unlike `@nifrajs/node` - there's no stream bridge: the app's `fetch` *is* the handler.
 * This adapter adds a Bun-`listen()`-style graceful `stop()` (Deno's `shutdown()` drains
 * in-flight requests) and opt-in signal handling. The app-level request timeout and body
 * cap ride along inside `app.fetch`, so they apply here with no extra wiring.
 *
 * WebSocket message size: `Deno.upgradeWebSocket` takes no size limit, so Deno receives each inbound
 * message whole (up to its own limit, 64 MiB on Deno 2.9) before the app sees it. `wsMaxPayloadBytes`
 * then closes the socket with `1009` and keeps the message from the handler, but it cannot bound the
 * memory Deno spent receiving it. Where that matters, cap message size in a proxy in front.
 */
import { assertCloseArgs, exceedsPayloadCap } from "./generated/ws-close.ts"
import type { NifraWs, NifraWsData, WsUpgradeOutcome } from "./generated/ws-types.ts"

export type { HashedFiles, ServeStaticOptions } from "./generated/static-file.ts"
export { serveStatic } from "./serve-static.ts"

// The WS dispatch is inlined below, mirroring core's `attachWebSocket`; kept in lockstep by the live
// `deno run` WS round-trip.

/** Anything exposing a Web `fetch` handler - a nifra `app`, for instance. */
export interface FetchHandler {
  fetch(request: Request, platform?: { readonly clientIp?: string }): Response | Promise<Response>
  /** A nifra app also exposes this WS-upgrade seam; present → this adapter serves `app.ws()` routes
   * via `Deno.upgradeWebSocket`. Absent (a plain `{ fetch }` handler) → HTTP only. */
  resolveWebSocketUpgrade?(
    request: Request,
    platform?: { readonly clientIp?: string },
  ): WsUpgradeOutcome | Promise<WsUpgradeOutcome>
}

export interface ServeOptions {
  readonly port: number
  readonly hostname?: string
  /**
   * Install SIGTERM/SIGINT handlers that call `stop()` for a graceful drain on
   * `docker stop` / Ctrl-C. Off by default - taking over process signals is opt-in, as
   * `server({ gracefulSignals })` is for Bun's `listen()`. The object form is passed to `stop()`.
   */
  readonly gracefulSignals?: boolean | DenoStopOptions
  /**
   * Serve HTTPS directly, with no proxy in front: `cert` and `key` as PEM text or the files' bytes.
   * Unset, the server speaks plain HTTP, which is what a proxy or platform that terminates TLS
   * expects.
   */
  readonly tls?: { readonly cert: string | Uint8Array; readonly key: string | Uint8Array }
  /**
   * Sees every request before the app does, so a file it answers wins over any route at the same
   * path. It returns the file's response, or `undefined` to let the app route the request. No hook
   * of the app runs for a request it answers. {@link serveStatic} builds one for files on disk, and
   * `@nifrajs/web`'s Deno build serves its client bundle and public files through it.
   */
  readonly static?: (request: Request) => Response | Promise<Response | undefined> | undefined
}

/** What `Deno.serve` tells the handler about a request besides the request itself. */
interface DenoRequestInfo {
  readonly remoteAddr?: { readonly hostname?: string }
  readonly completed?: Promise<void>
}

/** How `stop()` winds the server down; the same shape as nifra's Bun `stop()` takes. */
export interface DenoStopOptions {
  /** How long in-flight requests get to finish before the stop forces them closed. Default 10_000. */
  readonly drainMs?: number
  /**
   * How long the server keeps serving after `stop()` began, before it stops accepting requests:
   * the time a load balancer takes to see readiness fail. Default 0.
   */
  readonly delayMs?: number
}

export interface DenoServer {
  /** The bound port (resolved when `port: 0` is requested). */
  readonly port: number
  /**
   * Run the app's `onStopping` hooks, keep serving for `delayMs`, then stop accepting connections,
   * let in-flight requests drain (up to `drainMs`), force-close stragglers, and run the app's
   * `onStop` hooks. A request is in flight until its whole response body is sent, so a live stream
   * is force-closed at the deadline too. Mirrors nifra's Bun `stop()`.
   */
  stop(options?: DenoStopOptions): Promise<void>
  /** `await using server = await serve(app, { port: 3000 })`: `stop()` with default options. Waits for a shutdown already under way. */
  [Symbol.asyncDispose](): Promise<void>
}

/** Agrees with core's `SERVER_LIFECYCLE` by the string alone; the stop tests fail on drift. */
const SERVER_LIFECYCLE = Symbol.for("@nifrajs/core/server-lifecycle")
/** Registered symbol so core's JSON lane keeps Deno's fused parse without importing core. */
const TRUSTED_FRAMING = Symbol.for("nifra.body.trustedFraming")

/** The app's stop hooks when it is a nifra server; a plain `{ fetch }` handler has none. */
function lifecycleOf(app: object): (phase: "stopping" | "stopped") => Promise<void> {
  const run: unknown = Reflect.get(app, SERVER_LIFECYCLE)
  return typeof run === "function"
    ? async (phase) => {
        await Reflect.apply(run, app, [phase])
      }
    : async () => {}
}

const DEFAULT_DRAIN_MS = 10_000

const noop = (): void => {}

/** PEM as text - `Deno.serve` takes strings only. */
const pemText = (value: string | Uint8Array): string =>
  typeof value === "string" ? value : new TextDecoder().decode(value)

/**
 * Serve a Web-`fetch` app on Deno. Returns once bound, so `port` is the real one
 * (matters for `port: 0`).
 */
export function serve(app: FetchHandler, options: ServeOptions): Promise<DenoServer> {
  if ("signals" in options) {
    throw new TypeError(
      "[nifra/deno] `signals` is now `gracefulSignals`, as on Bun's server options",
    )
  }
  // Aborting this signal force-closes the server - used when the drain deadline elapses.
  const controller = new AbortController()
  let stopping = false
  let closed = false
  let activeRequests = 0
  let idleResolvers: Array<() => void> = []
  // Bound once: a plain `{ fetch }` handler leaves this undefined and skips the seam entirely.
  const resolveWs = app.resolveWebSocketUpgrade?.bind(app)
  const first = options.static

  function releaseOne(): void {
    activeRequests -= 1
    if (activeRequests !== 0) return
    const resolvers = idleResolvers
    idleResolvers = []
    for (const resolve of resolvers) resolve()
  }

  function beginRequest(): () => void {
    activeRequests += 1
    let released = false
    return () => {
      if (released) return
      released = true
      releaseOne()
    }
  }

  function waitForIdle(): Promise<void> {
    if (activeRequests === 0) return Promise.resolve()
    return new Promise((resolve) => idleResolvers.push(resolve))
  }

  function settleRequest<T>(result: T | Promise<T>, release: () => void): T | Promise<T> {
    if (result instanceof Promise) return result.finally(release)
    release()
    return result
  }

  const serveOptions: {
    port: number
    hostname: string | undefined
    signal: AbortSignal
    onListen: () => void
    cert?: string
    key?: string
  } = {
    port: options.port,
    hostname: options.hostname,
    signal: controller.signal,
    onListen() {}, // suppress Deno's default "Listening on …" banner
  }
  if (options.tls !== undefined) {
    serveOptions.cert = pemText(options.tls.cert)
    serveOptions.key = pemText(options.tls.key)
  }
  const httpServer = Deno.serve(serveOptions, (request, info: DenoRequestInfo) => {
    // Deno has no separate "stop accepting" primitive: shutdown() starts closing the same
    // resource that the signal abort listener owns. Calling abort after shutdown began is a
    // BadResource on current Deno releases, so mark the adapter closed first and reject the tiny
    // window of requests that can arrive while existing handlers drain. The one abort in stop()
    // then owns the resource close for every Deno version.
    if (closed) return serverClosing()
    // A request counts until Deno has sent its whole response, not until the handler returns: a
    // streamed body is still in flight then, and once shutdown() starts nothing can force-close it.
    const completed = info.completed
    let handled: () => void
    if (completed !== undefined) {
      activeRequests += 1
      completed.then(releaseOne, releaseOne)
      handled = noop
    } else {
      handled = beginRequest()
    }
    return first === undefined
      ? route(request, info, handled)
      : front(first, request, info, handled)
  })

  /** The app's answer to a request, `handled` once it settles. */
  function route(
    request: Request,
    info: DenoRequestInfo,
    handled: () => void,
  ): Response | Promise<Response> {
    const clientIp = info.remoteAddr?.hostname
    const platform = clientIp === undefined ? undefined : platformForIp(clientIp)
    // WebSocket upgrade for a registered `app.ws()` route → Deno.upgradeWebSocket. The shared
    // resolveWebSocketUpgrade seam runs the route's upgrade() guard; pass falls through to HTTP.
    //
    // Deliberately NOT gated on reading the `Upgrade` header here. That gate looks like a cheap
    // pre-filter but is the opposite: the seam already returns `pass` on a WS-free app without
    // touching headers (it checks its ws-route count first), whereas reading `upgrade` forces the
    // runtime to materialize the request's header list on EVERY plain HTTP request. Deno bills
    // that lazily, so the probe cost ~7% of throughput on a bare route under Deno 2.9 (~4.5% on
    // 2.8) - i.e. the gate charged every request to save nothing. Calling the seam directly puts
    // the adapter within a few percent of a hand-written `Deno.serve` handler.
    if (resolveWs !== undefined) {
      try {
        const outcome = resolveWs(request, platform)
        if (outcome instanceof Promise) {
          return settleRequest(
            outcome.then((o) => finishWs(o, request, platform)).catch(() => internalError()),
            handled,
          )
        }
        return settleRequest(finishWs(outcome, request, platform), handled)
      } catch {
        handled()
        return internalError()
      }
    }
    return settleRequest(runFetch(request, platform), handled)
  }

  /** The `static` handler's answer, or the app's when it has none. */
  function front(
    first: NonNullable<ServeOptions["static"]>,
    request: Request,
    info: DenoRequestInfo,
    handled: () => void,
  ): Response | Promise<Response> {
    let answer: ReturnType<typeof first>
    try {
      answer = first(request)
    } catch {
      handled()
      return internalError()
    }
    if (answer === undefined) return route(request, info, handled)
    if (!(answer instanceof Promise)) return settleRequest(answer, handled)
    return answer.then(
      (response) =>
        response === undefined ? route(request, info, handled) : settleRequest(response, handled),
      () => settleRequest(internalError(), handled),
    )
  }

  /** Resolve a settled upgrade outcome. Hoisted out of the request closure so the common `pass`
   * (plain HTTP) case allocates nothing per request. */
  function finishWs(
    o: WsUpgradeOutcome,
    request: Request,
    platform: { readonly clientIp: string } | undefined,
  ): Response | Promise<Response> {
    if (o.kind === "pass") return runFetch(request, platform)
    if (o.kind === "reject") return o.response
    const { socket, response } = Deno.upgradeWebSocket(request)
    attachDenoWebSocket(socket, o)
    return response
  }

  function runFetch(
    request: Request,
    platform: { readonly clientIp: string } | undefined,
  ): Response | Promise<Response> {
    try {
      // `Deno.serve` delimited this body with its own HTTP parser, so the declared Content-Length is
      // the transport frame, not a caller's hint - the same guarantee Bun's native routes carry. The
      // mark lets core's JSON lane keep the runtime's fused parse instead of copying the body out to
      // recount it. Registered symbol because this adapter deliberately never imports core.
      Reflect.set(request, TRUSTED_FRAMING, true)
      // Deno's socket peer (the one address a client can't forge) → `c.clientIp`, unless the app's
      // `clientIp` trust declaration derives it from the forwarding chain instead.
      const response = platform === undefined ? app.fetch(request) : app.fetch(request, platform)
      return response instanceof Promise ? response.catch(() => internalError()) : response
    } catch {
      // nifra's app.fetch returns its own 500; this guards non-nifra handlers and never
      // lets a stack reach the wire (or Deno's default error logger).
      return internalError()
    }
  }

  const signals = options.gracefulSignals === true ? {} : options.gracefulSignals || undefined
  const onSignal = (): void => {
    void stop(signals)
  }

  const lifecycle = lifecycleOf(app)
  // The first stop's shutdown, which a handle disposed mid-shutdown waits for.
  let shutdown: Promise<void> | undefined
  function stop(options: DenoStopOptions = {}): Promise<void> {
    const run = stopOnce(options)
    shutdown ??= run
    return run
  }
  async function stopOnce({
    drainMs = DEFAULT_DRAIN_MS,
    delayMs = 0,
  }: DenoStopOptions): Promise<void> {
    if (stopping) return // idempotent
    stopping = true
    if (signals !== undefined) {
      Deno.removeSignalListener("SIGTERM", onSignal)
      Deno.removeSignalListener("SIGINT", onSignal)
    }
    await lifecycle("stopping")
    // Requests keep being served through the delay; `closed` refuses them only once the drain starts.
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
    closed = true
    // Do not call httpServer.shutdown() until the application handlers have drained. Deno attaches
    // shutdown() and the signal to the same underlying resource; once shutdown() starts, aborting
    // that signal can throw BadResource (and Deno reports the event-listener exception outside this
    // Promise). If the application drains in time, shutdown() gets to flush the final Responses. If
    // the deadline wins, the signal is the only close operation and force-closes the stragglers.
    const timeoutMs = Number.isFinite(drainMs) ? Math.max(0, drainMs) : DEFAULT_DRAIN_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<"deadline">((resolve) => {
      timer = setTimeout(() => resolve("deadline"), timeoutMs)
    })
    const drained = waitForIdle().then(() => "drained" as const)
    const outcome = await Promise.race([drained, deadline])
    if (timer !== undefined) clearTimeout(timer)
    if (outcome === "drained") await httpServer.shutdown()
    else controller.abort()
    await httpServer.finished
    await lifecycle("stopped")
  }

  if (signals !== undefined) {
    Deno.addSignalListener("SIGTERM", onSignal)
    Deno.addSignalListener("SIGINT", onSignal)
  }

  // `addr` is populated synchronously on the returned server (verified via spike).
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Deno.serve bound to TCP port/hostname always yields a Deno.NetAddr
  const addr = httpServer.addr as Deno.NetAddr
  return Promise.resolve({
    port: addr.port,
    stop,
    [Symbol.asyncDispose]: () => shutdown ?? stop(),
  })
}

const PLATFORM_IP_CACHE = new Map<string, Readonly<{ clientIp: string }>>()

function platformForIp(clientIp: string): Readonly<{ clientIp: string }> {
  let cached = PLATFORM_IP_CACHE.get(clientIp)
  if (cached === undefined) {
    if (PLATFORM_IP_CACHE.size >= 512) PLATFORM_IP_CACHE.clear()
    cached = Object.freeze({ clientIp })
    PLATFORM_IP_CACHE.set(clientIp, cached)
  }
  return cached
}

const INTERNAL_ERROR_BODY = '{"ok":false,"error":"internal_error"}'
const INTERNAL_ERROR_INIT: ResponseInit = {
  status: 500,
  headers: { "content-type": "application/json" },
}
const SERVER_CLOSING_BODY = '{"ok":false,"error":"server_closing"}'
const SERVER_CLOSING_INIT: ResponseInit = {
  status: 503,
  headers: { connection: "close", "content-type": "application/json" },
}

function internalError(): Response {
  return new Response(INTERNAL_ERROR_BODY, INTERNAL_ERROR_INIT)
}

function serverClosing(): Response {
  return new Response(SERVER_CLOSING_BODY, SERVER_CLOSING_INIT)
}

/**
 * Wire Deno's standard `WebSocket` (from `Deno.upgradeWebSocket`) to a nifra WS handler. The Deno copy
 * of `@nifrajs/core`'s `attachWebSocket`, inlined so this adapter keeps no runtime nifra dependency (the
 * core export is unit-tested; this mirror is exercised by the live `deno run` WS round-trip). Binary
 * frames normalize to `Uint8Array`; a thrown or rejected callback routes to `error()` and never tears
 * the connection's event loop down.
 */
function attachDenoWebSocket(
  socket: WebSocket,
  outcome: Extract<WsUpgradeOutcome, { readonly kind: "upgrade" }>,
): void {
  const { handler, data, pubsub, maxPayloadBytes } = outcome
  const rawSend = (payload: string | ArrayBufferView | ArrayBuffer): void => socket.send(payload)
  // Deno's close event carries the peer's echo, without its reason; `close` is given the server's
  // own close when the server closed first, as on Bun.
  let sentClose: readonly [number, string] | undefined
  // A close with no code is 1000 here as on Bun, whose close() cannot send one without a status.
  const closeSocket = (code = 1000, reason?: string): void => {
    if (sentClose === undefined && socket.readyState <= 1) sentClose = [code, reason ?? ""]
    socket.close(code, reason)
  }
  const ws: NifraWs = {
    send: outcome.sender === undefined ? rawSend : outcome.sender(handler, rawSend, reportError),
    close: (code, reason) => {
      assertCloseArgs(code, reason)
      closeSocket(code, reason)
    },
    get readyState() {
      return socket.readyState
    },
    subscribe: (topic) => pubsub.subscribe(topic, ws),
    unsubscribe: (topic) => pubsub.unsubscribe(topic, ws),
    data,
    raw: socket,
  }
  function reportError(error: unknown): void {
    if (handler.error === undefined) return
    try {
      const r = handler.error(ws, error)
      if (r instanceof Promise) r.catch(() => {})
    } catch {
      /* the error handler itself failed - last resort, swallow */
    }
  }
  const safe = (call: () => void | Promise<void>): void => {
    try {
      const r = call()
      if (r instanceof Promise) r.catch(reportError)
    } catch (error) {
      reportError(error)
    }
  }
  socket.binaryType = "arraybuffer" // deliver binary as ArrayBuffer (→ Uint8Array), not Blob
  socket.addEventListener("open", () => safe(() => handler.open?.(ws)))
  socket.addEventListener("message", (event) => {
    const raw: unknown = event.data
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: socket.binaryType = "arraybuffer" above guarantees non-string WebSocket data is an ArrayBuffer
    const payload: NifraWsData = typeof raw === "string" ? raw : new Uint8Array(raw as ArrayBuffer)
    // `Deno.upgradeWebSocket` takes no size limit: Deno has buffered the whole message (up to its own
    // limit) by now, so this keeps an oversize one from the handler but cannot bound that buffer.
    if (maxPayloadBytes !== undefined && exceedsPayloadCap(payload, maxPayloadBytes)) {
      closeSocket(1009, "message too large")
      return
    }
    safe(() => handler.message?.(ws, payload))
  })
  socket.addEventListener("close", (event) => {
    try {
      pubsub.unsubscribeAll(ws)
    } catch (error) {
      reportError(error)
    }
    const [code, reason] = sentClose ?? [event.code, event.reason]
    safe(() => handler.close?.(ws, code, reason))
  })
  socket.addEventListener("error", (event) => reportError(event))
}
