import { NIFRA_BINARY_HEADER } from "@nifrajs/core/binary"
import type { ContractShape, RegistryFor } from "@nifrajs/core/contract"
import {
  type BackendEvidenceProvider,
  type BackendMount,
  type BackendMountHandler,
  type BackendPlatformBinder,
  type BackendWebSocketMountHandler,
  type BackendWebSocketRuntimeProvider,
  hasResidentBody,
  NIFRA_BACKEND_BIND_PLATFORM,
  NIFRA_BACKEND_EVIDENCE,
  NIFRA_BACKEND_MOUNT,
  NIFRA_BACKEND_WS_MOUNT,
  NIFRA_BACKEND_WS_RUNTIME,
  recordResidentBodies,
} from "@nifrajs/core/mount"
import { encodePathSegment } from "@nifrajs/core/pattern"
import type { Platform } from "@nifrajs/core/server"
import {
  createTransportCodecRegistry,
  decodeTransportResponse,
  decodeTransportText,
  defaultTransportCodecs,
  plainJsonCodec,
  readBoundedBytes,
  type TransportCodec,
  type TransportCodecRegistry,
  takeBoundedResidentText,
} from "@nifrajs/core/transport-codec"
import { buildQuery } from "./query.ts"
import { RESERVED_VERB_KEYS } from "./reserved.ts"
import type { ApiError, Result } from "./result.ts"
import { hasDotSegment } from "./sendable-path.ts"
import type { Subscription, Treaty, TreatyFromRegistry } from "./treaty.ts"
import {
  type PlatformFetchFn,
  ResponseContractViolation,
  withResponseValidation,
} from "./validate-responses.ts"
import { NO_SOCKET, openWebSocket } from "./ws.ts"

const CORE_WS_RUNTIME = Symbol.for("@nifrajs/core/get-ws-runtime")

/**
 * The RESERVED proxy keys, resolved before path segments (see `resolveSegment` and the `then`
 * guard in `createProxy`). The closed list and the reasons it can never grow live in
 * `reserved.ts`; this set is built from it so the runtime cannot drift from what the types
 * (`treaty.ts`) and the `nifra check` lint (NF-C018) say is reserved.
 *
 * A route path containing a static segment spelling one is unreachable by PROPERTY ACCESS -
 * `treaty.ts` rejects the access at compile time (ReservedSegmentCollision) and types the call
 * spelling instead: calling the parent node with the segment (`api.api("delete").post()`, the
 * apply trap below) reaches it.
 */
const HTTP_VERBS: ReadonlySet<string> = new Set(RESERVED_VERB_KEYS)
const BODY_VERBS: ReadonlySet<string> = new Set(["post", "put", "patch", "query"])

/** Marks client options whose transport returns same-process responses (see {@link inProcessClient}). */
const LOCAL_FETCH = Symbol("nifra.local-fetch")

/**
 * The fetch shape the client needs - looser than `typeof fetch` so an in-process bridge or a
 * test mock satisfies it without the extra members (`.preconnect`, overloads) of the global.
 */
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

type MaybePromise<T> = T | Promise<T>

/** Safe retry policy. Off unless `retry` is set; retries ONLY idempotent methods and transient 5xx -
 * never a 4xx/429 and never a non-idempotent method, so a retry can't double a side effect. */
export interface ClientRetryOptions {
  /** Max RETRIES after the first attempt. Default 2. */
  readonly attempts?: number
  /** Response statuses to retry. Default `[502, 503, 504]`. 4xx/429 are never added by default. */
  readonly on?: readonly number[]
  /** Methods eligible for retry. Default the idempotent set `GET/HEAD/OPTIONS/PUT/DELETE/QUERY`. */
  readonly methods?: readonly string[]
  /** Delay (ms) before retry `n` (1-based). Default exponential backoff with jitter, capped at 3s. */
  readonly backoff?: (attempt: number) => number
}

export interface ClientOptions {
  /**
   * Headers sent on every HTTP request (a per-call `headers` option is merged on top, names matched in any letter case). A WebSocket
   * handshake carries none of them, on any runtime: a browser cannot set them, and a socket that
   * authenticated under Bun but not in the browser would be worse than one that never did.
   */
  readonly headers?: Record<string, string>
  /** Override the `fetch` implementation (tests, an in-process bridge, a custom agent, etc.). */
  readonly fetch?: FetchFn
  /**
   * Runs before each request (including each retry). Return a header map to MERGE onto the outgoing
   * request - the place to inject a fresh auth token. `await`ed, so async token refresh works.
   */
  readonly onRequest?: (request: {
    readonly url: string
    readonly method: string
    readonly headers: Record<string, string>
    readonly body: unknown
  }) => MaybePromise<Record<string, string> | undefined>
  /** Runs after a response arrives (once per call, on the final response). Observe-only. */
  readonly onResponse?: (response: {
    readonly url: string
    readonly method: string
    readonly response: Response
  }) => MaybePromise<void>
  /** Abort a call that takes longer than this many ms. Surfaces as `{ ok: false, status: 0 }` with a
   * `timeout` error, never a throw. Combined with a per-call `signal`. */
  readonly timeoutMs?: number
  /** Enable safe automatic retries. See {@link ClientRetryOptions}. */
  readonly retry?: ClientRetryOptions
  /**
   * Largest response body, in bytes, that will be DECODED into a value. Default 16 MB.
   *
   * Bounds the two paths that build something in memory - a JSON body becoming an object graph, a text
   * body becoming a string - and it bounds them while streaming, cancelling the read the moment the
   * total passes. A 2 GB string costs as much as a 2 GB object, so both answer to one number. Each
   * event a `.subscribe()` stream assembles answers to it too.
   *
   * A BINARY body is deliberately not bounded by this. That is a download, and a size limit on a
   * download is a bug rather than a defence - the caller asked for the file. Bound one at the call site
   * with a `signal`, or read `content-length` before deciding.
   *
   * This used to live at `transport.maxBytes`, where it could not be reached: `transport` requires a
   * `codec`, so raising your response limit meant opting into a versioned transport representation you
   * had not asked for. That spelling still works and still wins for the transport path.
   */
  readonly maxDecodedBytes?: number
  /**
   * Opt into a versioned transport representation. Plain JSON remains the default. Responses are
   * decoded through the bounded registry, and WebSocket frames use the same codec.
   */
  readonly transport?: {
    readonly codec: TransportCodec
    readonly registry?: TransportCodecRegistry
    readonly maxBytes?: number
  }
}

const DEFAULT_RETRY_STATUS_SET: ReadonlySet<number> = new Set([502, 503, 504])
const DEFAULT_IDEMPOTENT_SET: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
  "PUT",
  "DELETE",
  "QUERY",
])

function defaultBackoff(attempt: number): number {
  return Math.min(300 * 2 ** (attempt - 1), 3000) + Math.random() * 100
}

/** Resolves after `ms`, or as soon as `signal` aborts, and leaves no listener on the signal either way:
 * a long-lived signal waited on once per reconnect otherwise collects one listener per wait. */
function delay(ms: number, signal?: AbortSignal, unref = false): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve()
      return
    }
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    if (unref) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Node/Bun timers expose unref() while browser timers return a number
      const unrefable = timer as { unref?: () => void }
      unrefable.unref?.()
    }
    signal?.addEventListener("abort", done, { once: true })
  })
}

/** Combine a per-call signal with a timeout into one signal; also returns the timeout signal so the
 * caller can tell a timeout abort from a caller abort. */
const NO_SIGNAL: { signal?: AbortSignal | undefined; timeout?: AbortSignal | undefined } = {}

function buildSignal(
  userSignal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): { signal?: AbortSignal | undefined; timeout?: AbortSignal | undefined } {
  const timeout =
    timeoutMs !== undefined && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : undefined
  if (timeout === undefined) {
    // The no-signal, no-timeout call is the overwhelming default; it shares one frozen-shape result.
    return userSignal === undefined ? NO_SIGNAL : { signal: userSignal, timeout }
  }
  if (userSignal === undefined) return { signal: timeout, timeout }
  const signal =
    typeof AbortSignal.any === "function" ? AbortSignal.any([userSignal, timeout]) : userSignal
  return { signal, timeout }
}

/** Typed route client plus the explicit platform-aware backend mount capability. */
export type InProcessClient<App> = Treaty<App> & BackendMount

type ProxyOptions = Omit<ClientOptions, "fetch"> & {
  readonly fetch?: (input: string, init?: RequestInit) => Response | Promise<Response>
}

export interface InProcessClientOptions extends Omit<ClientOptions, "fetch"> {
  /**
   * Assert every JSON response against the route's declared contract - `schema.response` for 2xx,
   * `schema.errors[status]` for declared failures - and THROW on mismatch, so a handler whose real
   * output drifts from its schema fails the test instead of passing silently. Statuses with no
   * declared schema, non-JSON bodies, and 204/205/HEAD pass through unchecked. Test-focused: the
   * check parses a clone of each JSON body, a cost that belongs in tests, not production hot paths.
   */
  readonly validateResponses?: boolean
}

export interface TestClientOptions extends InProcessClientOptions {
  /** The address every call comes from, as a socket peer's would (default `"127.0.0.1"`). */
  readonly clientIp?: string
}

interface CallOptions {
  readonly query?: Record<string, unknown>
  readonly headers?: Record<string, string>
  readonly signal?: AbortSignal
  /** A DELETE's body; the body verbs take theirs positionally. */
  readonly body?: unknown
}

/**
 * Create an end-to-end-typed client for a nifra server. Two modes:
 *
 *   // coupled - typed from the server's type (`typeof app`)
 *   const api = client<typeof app>("http://localhost:3000")
 *
 *   // decoupled - typed from a contract VALUE, no server import
 *   const api = client(contract, "https://api.example.com")
 *
 *   const { data, error } = await api.users({ id: "1" }).get()
 *
 * Both return the same Eden-style proxy. Browser-safe: uses only `fetch` /
 * `Proxy` / `URL`, never the server runtime. Never throws - network and non-2xx
 * responses surface as a `Result` `error`.
 */
export function client<App>(baseUrl: string, options?: ClientOptions): Treaty<App>
export function client<const C extends ContractShape>(
  contract: C,
  baseUrl: string,
  options?: ClientOptions,
): TreatyFromRegistry<RegistryFor<C>>
export function client(
  arg1: string | ContractShape,
  arg2?: string | ClientOptions,
  arg3?: ClientOptions,
): unknown {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: overload guarantees arg2 is string when arg1 is a contract object
  const baseUrl = typeof arg1 === "string" ? arg1 : (arg2 as string)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: overload guarantees arg2 is ClientOptions | undefined when arg1 is baseUrl
  const options = (typeof arg1 === "string" ? (arg2 as ClientOptions | undefined) : arg3) ?? {}
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl
  // The contract value (decoupled mode) is only a type carrier here; the runtime
  // proxy needs just the base URL. (Client-side validation from the contract's
  // schemas is a future enhancement.)
  return createProxy(base, "", options)
}

/**
 * A {@link client} whose `fetch` calls a nifra app's own `fetch` in-process - no network, full
 * lifecycle (validation, middleware, contracts). For SSR loaders. Typed from `App` exactly like
 * the network client. The `(url, init) → Request` bridge is required because the client calls
 * `fetch(url, init)` while `app.fetch` takes a `Request`.
 *
 * The returned proxy also implements the explicit symbol-keyed {@link BackendMount} interface, so
 * `createWebApp({ api: inProcessClient(backend) })` can auto-mount the backend while forwarding the
 * outer runtime's `env` and `waitUntil`.
 *
 * **Loader calls inherit the page request's platform identity.** While `createWebApp` renders a page,
 * each loader, action and boundary gets a `ctx.api` bound to that request's platform: the backend sees
 * the visitor's `c.clientIp` (as the outer app derived it under its `clientIp` trust declaration),
 * `c.env` and `c.waitUntil`. Read the caller through `c.clientIp` - identity travels in the platform,
 * so rebuilding a `Request` never loses it. Only platform fields travel: the page request's `cookie`,
 * `authorization` and other headers are NOT copied, so a loader call is anonymous unless the loader
 * passes headers itself (`ctx.api.me.get({ headers: { cookie } })`). Used outside a page render (a
 * script, a job), calls carry no platform, so they come from no address; {@link testClient} is the
 * variant whose calls come from a local peer.
 */
const utf8 = new TextEncoder()

/** Byte length of a body whose size is knowable without reading a stream; `undefined` otherwise
 * (a `ReadableStream` body stays lengthless; a `FormData` body is framed by {@link framedFormRequest}). */
function knownBodyLength(body: NonNullable<RequestInit["body"]>): number | undefined {
  if (typeof body === "string") return utf8.encode(body).byteLength
  if (body instanceof URLSearchParams) return utf8.encode(body.toString()).byteLength
  if (body instanceof Blob) return body.size
  if (body instanceof ArrayBuffer) return body.byteLength
  if (ArrayBuffer.isView(body)) return body.byteLength
  return undefined
}

/**
 * A `Request` the way a network peer would deliver it: the `Request` constructor never derives
 * `content-length`, so a synthetic in-process request with a body arrives LENGTHLESS - which a
 * fail-closed length gate (e.g. `bodyLimit()`) correctly refuses with 411. Stamp the header
 * whenever the body's size is knowable, so the in-process app sees what a socket would carry.
 */
function synthesizedRequest(url: string, init?: RequestInit): Request {
  const request = new Request(url, init)
  const body = init?.body
  if (body === undefined || body === null || request.headers.has("content-length")) return request
  const length = knownBodyLength(body)
  if (length !== undefined) request.headers.set("content-length", String(length))
  return request
}

/**
 * A form body as the bytes a socket would carry, with the length a network peer would declare.
 *
 * Handing the `FormData` itself to `Request` leaves the runtime to encode it while the app reads,
 * which has two costs in-process. The request arrives lengthless, so a fail-closed length gate
 * refuses it. And an app that stops reading early - a body over its limit - cancels a stream the
 * runtime is still writing to, which Node 26 reports as an unhandled rejection. Encoding first
 * gives the app a finished body it can refuse like any other.
 */
async function framedFormRequest(url: string, init: RequestInit, form: FormData): Promise<Request> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: FormData is a standard BodyInit accepted by Response across runtimes
  const encoded = new Response(form as ConstructorParameters<typeof Response>[0])
  // Read before the body: Bun derives this header from the body and cannot once it is consumed.
  const contentType = encoded.headers.get("content-type") ?? ""
  const bytes = await encoded.arrayBuffer()
  const headers = new Headers(init.headers)
  headers.set("content-type", contentType)
  headers.set("content-length", String(bytes.byteLength))
  return new Request(url, { ...init, headers, body: bytes })
}

export function inProcessClient<
  App extends { fetch(request: Request): Response | Promise<Response> },
>(app: App, options?: InProcessClientOptions): InProcessClient<App> {
  return createInProcessClient(app, options, undefined)
}

function createInProcessClient<
  App extends { fetch(request: Request): Response | Promise<Response> },
>(
  app: App,
  options: InProcessClientOptions | undefined,
  // The platform an unbound call carries. Only `testClient` sets one: a production call made on behalf
  // of a remote user must not look local to rate limits or IP rules.
  unboundPlatform: Platform | undefined,
): InProcessClient<App> {
  recordResidentBodies()
  // The in-process bridge: the client speaks `fetch(url, init)` (the `FetchFn` shape) while the app's
  // own `fetch` takes a `Request`. It is the proxy's per-call transport; the symbol-keyed mount below
  // is the platform-aware auto-mount path. The optional third argument is the calling request's
  // platform, supplied only by a view from the bind seam below; the unbound proxy never passes one.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: app.fetch implements BackendMountHandler (accepts Request and optional platform)
  const appFetch = app.fetch as BackendMountHandler
  const direct: PlatformFetchFn = (url, init, boundPlatform) => {
    const platform = boundPlatform ?? unboundPlatform
    const body = init?.body
    if (body instanceof FormData && init !== undefined) {
      return framedFormRequest(url, init, body).then((request) =>
        appFetch.call(app, request, platform),
      )
    }
    return appFetch.call(app, synthesizedRequest(url, init), platform)
  }
  const bridge = options?.validateResponses === true ? withResponseValidation(app, direct) : direct
  const mount: BackendMountHandler & {
    [NIFRA_BACKEND_WS_MOUNT]?: BackendWebSocketMountHandler
    [NIFRA_BACKEND_WS_RUNTIME]?: BackendWebSocketRuntimeProvider
    [NIFRA_BACKEND_EVIDENCE]?: BackendEvidenceProvider
  } = (request, platform) => appFetch.call(app, request, platform)
  const evidenceProvider: BackendEvidenceProvider = async () => {
    const { snapshotProjectEvidence } = await import("@nifrajs/core/evidence")
    return snapshotProjectEvidence(app)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: probe optional internal WebSocket mount hook on server app instance
  const appHooks = app as {
    resolveWebSocketUpgrade?: BackendWebSocketMountHandler
    [CORE_WS_RUNTIME]?: unknown
  }
  const resolveWebSocketUpgrade = appHooks.resolveWebSocketUpgrade
  const getWebSocketRuntime = appHooks[CORE_WS_RUNTIME]
  let runtimeProvider: BackendWebSocketRuntimeProvider | undefined
  if (typeof getWebSocketRuntime === "function") {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: CORE_WS_RUNTIME symbol method is defined by @nifrajs/core as a zero-arg getter
    const fn = getWebSocketRuntime as () => unknown
    runtimeProvider = fn.bind(app)
  }
  if (typeof resolveWebSocketUpgrade === "function") {
    mount[NIFRA_BACKEND_WS_MOUNT] = (request, platform) =>
      resolveWebSocketUpgrade.call(app, request, platform)
  }
  if (runtimeProvider !== undefined) {
    mount[NIFRA_BACKEND_WS_RUNTIME] = runtimeProvider
  }
  mount[NIFRA_BACKEND_EVIDENCE] = evidenceProvider
  // NO_SOCKET marks the options so a typed `.ws()` call fails with a real explanation - an
  // in-process app has no socket to upgrade - instead of dialing ws://nifra.internal into the void.
  // LOCAL_FETCH marks the transport as same-process. Resident responses still use the bounded
  // decoded-size contract; handler-owned streams use the same streaming reader as network responses.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: attaches internal NO_SOCKET and LOCAL_FETCH symbol markers onto ClientOptions
  const baseOptions = { ...options, [NO_SOCKET]: true, [LOCAL_FETCH]: true } as ClientOptions
  const proxy = createProxy("http://nifra.internal", "", { ...baseOptions, fetch: bridge })
  // Request scoping: a view whose every call carries one request's platform (clientIp/env/waitUntil),
  // built by the page executor once per render. The view owns its own route tree because the tree's
  // nodes close over their transport; the validator's router and every other per-client structure are
  // shared. A view lives for one render, so its nodes skip the memo Maps a long-lived client keeps.
  // Nothing here runs unless a render asks, so the unbound proxy's per-call path is unchanged.
  const bindPlatform: BackendPlatformBinder = (platform) => {
    const bound = (url: string, init?: RequestInit) => bridge(url, init, platform)
    return createProxy("http://nifra.internal", "", { ...baseOptions, fetch: bound }, false)
  }
  // An outer Proxy intercepts only the explicit mount symbol, delegating every typed route segment
  // unchanged (`api.users({ id }).get()`).
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: createProxy returns a callable Proxy function object
  const proxyTarget = proxy as object
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: outer Proxy delegates all typed route segments while intercepting internal mount symbols
  return new Proxy(proxyTarget, {
    get(targetProxy, key, receiver) {
      if (key === NIFRA_BACKEND_MOUNT) return mount
      if (key === NIFRA_BACKEND_EVIDENCE) return evidenceProvider
      if (key === NIFRA_BACKEND_BIND_PLATFORM) return bindPlatform
      if (key === NIFRA_BACKEND_WS_MOUNT) return mount[NIFRA_BACKEND_WS_MOUNT]
      if (key === NIFRA_BACKEND_WS_RUNTIME) return mount[NIFRA_BACKEND_WS_RUNTIME]
      return Reflect.get(targetProxy, key, receiver)
    },
  }) as InProcessClient<App>
}

/**
 * The in-process test client - the Fastify-`inject` / supertest equivalent for nifra. Drives the
 * app's own `fetch` directly: no server, no port, no network, the full real lifecycle (validation,
 * middleware, contracts, auth), and end-to-end types from `App`. Calls never throw - branch on
 * `res.ok`. It is {@link inProcessClient} plus a client address: every call comes from `127.0.0.1`
 * (or `options.clientIp`), so middleware keyed on the caller, like `rateLimit()`, runs as it would
 * behind a listener.
 *
 * ```ts
 * import { testClient } from "@nifrajs/client"
 * import { app } from "../src/app"
 *
 * const api = testClient<typeof app>(app)
 * const res = await api.users({ id: "42" }).get()
 * expect(res.ok && res.data.id).toBe("42")
 * ```
 */
export function testClient<App extends { fetch(request: Request): Response | Promise<Response> }>(
  app: App,
  options?: TestClientOptions,
): InProcessClient<App> {
  const { clientIp = "127.0.0.1", ...rest } = options ?? {}
  return createInProcessClient(app, rest, { clientIp })
}

function createProxy(base: string, path: string, options: ProxyOptions, cacheable = true): unknown {
  const target = (): void => {}
  // Every get-trap result is a pure function of (base, path, key, options), so a STATIC node
  // memoizes them - `api.users` stops allocating a fresh Proxy (or verb closure) per lookup. A node
  // below a param call (the apply trap) is created fresh per call, so caching on it would only add
  // a Map nobody reads twice; those nodes (and their children) skip the cache entirely.
  const children = cacheable ? new Map<string, unknown>() : undefined
  return new Proxy(target, {
    get(_target, key) {
      // `then` guard: keep an un-awaited node proxy from looking like a thenable.
      if (typeof key !== "string" || key === "then") return undefined
      const cached = children?.get(key)
      if (cached !== undefined) return cached
      const value = resolveSegment(base, path, key, options, cacheable)
      children?.set(key, value)
      return value
    },
    apply(_target, _thisArg, args) {
      // A param call (`api.users({ id })`) or a collision-escape call (`api.api("delete")`, the
      // typed spelling for reserved-named segments): append the single value, encoded - encoding
      // "/" round-trips through the server's decode, so wildcards and params share this one path.
      // The Treaty type constrains the argument, but the runtime must stay graceful: a no-arg call
      // (`api.users()`) or empty object (`api.users({})`) must NOT throw - the client's contract is
      // to never throw - nor synthesize an `"undefined"` path segment. With no value, fall through
      // to the bare path, which the server resolves as an ordinary `{ ok: false }` (404) Result.
      const first = args[0]
      const value = first !== null && typeof first === "object" ? Object.values(first)[0] : first
      if (value === undefined || value === null) return createProxy(base, path, options, false)
      return createProxy(base, `${path}/${encodeSegment(String(value))}`, options, false)
    },
  })
}

/**
 * A path segment, spelled as the router and a browser spell it, so `$query` stays reachable by calling
 * its parent. A value no segment can carry (an unpaired surrogate, `.` or `..`) becomes a `..`
 * segment instead, which every call refuses as `invalid_path` before anything is sent, so the call
 * still resolves to a Result.
 */
function encodeSegment(value: string): string {
  try {
    return encodePathSegment(value)
  } catch {
    return ".."
  }
}

/** Resolve one get-trap key on a proxy node - the (memoizable) body of the `get` trap above. */
function resolveSegment(
  base: string,
  path: string,
  key: string,
  options: ProxyOptions,
  cacheable: boolean,
): unknown {
  if (HTTP_VERBS.has(key.toLowerCase())) {
    return (...args: unknown[]): Promise<Result<unknown>> =>
      execute(base, path, key.toLowerCase(), args, options)
  }
  if (key === "$query") {
    return (...args: unknown[]): Promise<Result<unknown>> =>
      execute(base, path, "query", args, options)
  }
  // Typed SSE subscription for `app.sse()` routes. Like `fetch` on the in-process client,
  // `subscribe` is a reserved proxy key - a literal `/subscribe` path segment is unreachable
  // through the typed proxy (no nifra app defines one reached this way).
  if (key === "subscribe") {
    return (onEvent: (event: unknown) => void, subscribeOptions?: SubscribeCallOptions) =>
      subscribeSse(base, path, onEvent, subscribeOptions, options)
  }
  // Typed WebSocket handle for `app.ws()` routes - `ws` is a reserved proxy key like `subscribe`.
  if (key === "ws") {
    return (wsOptions?: Parameters<typeof openWebSocket>[2]) =>
      openWebSocket(
        base,
        path,
        {
          ...wsOptions,
          ...(options.transport === undefined ? {} : { transport: options.transport }),
        },
        NO_SOCKET in options,
      )
  }
  // `index` addresses the root path "/" and adds no segment.
  return createProxy(base, key === "index" ? path : `${path}/${key}`, options, cacheable)
}

/**
 * The `multipart/form-data` encoding of a body that carries a file: JSON cannot hold one, so a
 * record with a `Blob`/`File` value (or a list of them) is sent as a form instead - one part per
 * value, a list as one part per item under the same name, `null`/`undefined` left out. A
 * `FormData` passed as the body is sent as is. Anything else returns `undefined` and stays JSON.
 * A form part is text or a file, so a nested object or list cannot be sent and throws.
 */
function formBody(body: unknown): FormData | undefined {
  if (body instanceof FormData) return body
  if (body === null || typeof body !== "object" || Array.isArray(body) || body instanceof Blob) {
    return undefined
  }
  const entries = Object.entries(body)
  const isFile = (value: unknown): boolean => value instanceof Blob
  if (!entries.some(([, value]) => isFile(value) || (Array.isArray(value) && value.some(isFile)))) {
    return undefined
  }
  const form = new FormData()
  for (const [name, value] of entries) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item === undefined || item === null) continue
      if (item instanceof Blob) {
        form.append(name, item)
      } else if (
        typeof item === "string" ||
        typeof item === "number" ||
        typeof item === "boolean" ||
        typeof item === "bigint"
      ) {
        form.append(name, String(item))
      } else {
        throw new TypeError(
          `Cannot send "${name}" in a form body: a form field is text or a file, not ${typeof item}`,
        )
      }
    }
  }
  return form
}

// Header names are case-insensitive: a plain object keyed `Authorization` and `authorization` would
// send both values joined into one header.
function assignHeaders(
  target: Record<string, string>,
  source: Record<string, string> | undefined,
): Record<string, string> {
  if (source === undefined) return target
  const replacements = new Map<string, [string, string]>()
  for (const [name, value] of Object.entries(source)) {
    const lower = name.toLowerCase()
    replacements.delete(lower)
    replacements.set(lower, [name, value])
  }
  if (replacements.size === 0) return target
  for (const key in target) {
    if (Object.hasOwn(target, key) && replacements.has(key.toLowerCase())) delete target[key]
  }
  for (const [name, value] of replacements.values()) target[name] = value
  return target
}

function deleteHeader(headers: Record<string, string>, name: string): void {
  const lower = name.toLowerCase()
  for (const key in headers) {
    if (Object.hasOwn(headers, key) && key.toLowerCase() === lower) delete headers[key]
  }
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  for (const key in headers) {
    if (Object.hasOwn(headers, key) && key.toLowerCase() === name) return true
  }
  return false
}

/** Encode a typed call, negotiate its response codec, and execute it under timeout/retry policy. */
async function execute(
  base: string,
  path: string,
  verb: string,
  args: unknown[],
  options: ProxyOptions,
): Promise<Result<unknown>> {
  // Refused before anything runs - no hook, no fetch, no retry - because nothing can be sent: the
  // request would reach a different path than this call names. Same shape as a network failure.
  if (hasDotSegment(path)) {
    return { ok: false, status: 0, data: null, error: { error: "invalid_path" } }
  }
  const isBodyVerb = BODY_VERBS.has(verb)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: typed proxy signature passes CallOptions as args[1] for body verbs and args[0] otherwise
  const callOptions = (isBodyVerb ? args[1] : args[0]) as CallOptions | undefined
  const body = isBodyVerb ? args[0] : verb === "delete" ? callOptions?.body : undefined

  let url = base + (path === "" ? "/" : path)
  const query = callOptions?.query ? buildQuery(callOptions.query) : ""
  if (query !== "") url += `?${query}`

  const method = verb.toUpperCase()
  const baseHeaders = assignHeaders(assignHeaders({}, options.headers), callOptions?.headers)
  const init: RequestInit = { method }
  const form = body === undefined ? undefined : formBody(body)
  const codec = options.transport?.codec ?? plainJsonCodec
  if (form !== undefined) init.body = form
  else if (body !== undefined) init.body = codec.encode(body)
  const { signal, timeout } = buildSignal(callOptions?.signal, options.timeoutMs)
  if (signal !== undefined) init.signal = signal

  // Safe retry: only when configured, only for idempotent methods + transient statuses, so a retry
  // can never duplicate a side effect (a POST is never retried unless the app opts its method in).
  // The default sets are shared module singletons; per-call Sets are built only for a custom policy.
  const retry = options.retry
  const maxRetries = retry === undefined ? 0 : (retry.attempts ?? 2)
  const methodRetryable =
    maxRetries > 0 &&
    (retry?.methods === undefined
      ? DEFAULT_IDEMPOTENT_SET.has(method)
      : retry.methods.some((m) => m.toUpperCase() === method))
  const retryStatuses: ReadonlySet<number> =
    methodRetryable && retry?.on !== undefined ? new Set(retry.on) : DEFAULT_RETRY_STATUS_SET
  const backoff = retry?.backoff ?? defaultBackoff
  const doFetch = options.fetch ?? fetch

  let response: Response
  let attempt = 0
  for (;;) {
    // A retry carries what the request hook returns now, including a refreshed token.
    const headers = { ...baseHeaders }
    if (options.onRequest !== undefined) {
      const extra = await options.onRequest({ url, method, headers, body })
      assignHeaders(headers, extra)
    }
    if (form !== undefined) {
      // The platform writes this header itself, boundary included; one set by hand would name a
      // boundary the body does not use and the server would refuse the request.
      deleteHeader(headers, "content-type")
    } else if (body !== undefined) {
      // The codec labels the bytes it wrote; a type set by hand would name a different encoding.
      assignHeaders(headers, { "content-type": codec.mediaType })
    }
    // Response negotiation is independent of whether the request carries JSON, a form, or no body.
    if (options.transport !== undefined && !hasHeader(headers, "accept"))
      headers.accept = codec.mediaType
    const attemptInit = { ...init, headers }
    try {
      const outcome = doFetch(url, attemptInit)
      response = outcome instanceof Response ? outcome : await outcome
    } catch (error) {
      // A contract violation is a test assertion (validateResponses), not a call outcome - let it
      // fail the test instead of degrading into a `Result` the test would happily branch on.
      if (error instanceof ResponseContractViolation) throw error
      // An aborted call (the caller's signal, or `timeoutMs` spent) fails every further attempt at once.
      if (methodRetryable && attempt < maxRetries && signal?.aborted !== true) {
        attempt += 1
        await delay(backoff(attempt), signal)
        continue
      }
      const code = timeout?.aborted === true ? "timeout" : "network_error"
      return { ok: false, status: 0, data: null, error: { error: code } }
    }
    if (
      methodRetryable &&
      attempt < maxRetries &&
      signal?.aborted !== true &&
      retryStatuses.has(response.status)
    ) {
      // This answer is discarded; cancelling its body frees the connection now rather than at GC.
      void response.body?.cancel().catch(() => {})
      attempt += 1
      await delay(backoff(attempt), signal)
      continue
    }
    break
  }

  if (options.onResponse !== undefined) await options.onResponse({ url, method, response })

  // A body that breaches the size limit is a RESULT, not a throw. The client's one promise is that
  // every call returns `{ ok, status, data, error }` - `timeoutMs` already honours that, and a cap
  // that threw instead would mean the only way to use it safely was the try/catch the contract exists
  // to remove. `status: 0` is the same shape a timeout and a network failure take: no HTTP answer was
  // understood, so there is no status to report.
  let data: unknown
  try {
    data = await parseBody(response, options)
  } catch (cause) {
    if (isPayloadTooLarge(cause)) {
      return { ok: false, status: 0, data: null, error: { error: "response_too_large" } }
    }
    // A body its content type does not decode - a proxy's HTML error page labelled JSON, say - is
    // no answer the caller can use either. Anything else is the read itself failing - the deadline
    // or the caller's signal firing mid-body, or the connection dropping - which the fetch above
    // already reports as a Result.
    if (cause instanceof Error && cause.name === "TransportCodecError") {
      return { ok: false, status: 0, data: null, error: { error: "malformed_response" } }
    }
    const code = timeout?.aborted === true ? "timeout" : "network_error"
    return { ok: false, status: 0, data: null, error: { error: code } }
  }
  if (response.ok) {
    return { ok: true, status: response.status, data, error: null }
  }
  // On failure, `data` carries the parsed error body (typed from the route's `errors` contract);
  // `error` is the server's normalized `{ error, issues }` summary.
  return { ok: false, status: response.status, data, error: toApiError(data) }
}

// --- typed SSE subscriptions (fetch-based, so it works over ANY fetcher: network, in-process, tests) ---

interface SubscribeCallOptions {
  readonly query?: Record<string, unknown>
  /** The body of a POST stream (`app.sse()` with a body schema). */
  readonly body?: unknown
  readonly headers?: Record<string, string>
  readonly signal?: AbortSignal
  readonly reconnect?: boolean | { baseDelayMs?: number; maxDelayMs?: number }
  readonly onError?: (error: unknown) => void
  readonly onClose?: () => void
}

/** One parsed SSE frame (the fields the client consumes). */
interface SseFrame {
  data?: string
  id?: string
  retry?: number
}

// Past 2^31-1 ms a timer fires at once, so a larger `retry:` would turn into an immediate reconnect.
const MAX_RETRY_MS = 2_147_483_647

/**
 * Incrementally parse a `text/event-stream` body, invoking `onFrame` per dispatched event.
 * Implements the SSE wire format: CRLF, CR, and LF all end a line, `data:` accumulates multi-line,
 * `id:`/`retry:` update stream state, `:` lines are comments, a blank line dispatches. An event
 * still being assembled may hold at most `maxEventBytes` UTF-8 bytes (fields and normalized
 * line separators included, the empty dispatch line excluded).
 */
async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: SseFrame) => void,
  maxEventBytes: number,
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const lineEnd = /\r\n?|\n/g
  // Only newly decoded text is scanned; the unfinished line is carried here, so a line that arrives
  // over many small reads costs its length once rather than once per read.
  let partial: string[] = []
  let afterCr = false
  let eventBytes = 0
  let dataLines: string[] = []
  let frame: SseFrame = {}

  const dispatch = (): void => {
    if (dataLines.length > 0) frame.data = dataLines.join("\n")
    if (frame.data !== undefined || frame.id !== undefined || frame.retry !== undefined) {
      onFrame(frame)
    }
    dataLines = []
    eventBytes = 0
    frame = {}
  }

  const handleLine = (line: string): void => {
    if (line === "") {
      dispatch()
      return
    }
    if (line.startsWith(":")) return // comment / keep-alive
    const colon = line.indexOf(":")
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? "" : line.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    if (field === "data") {
      dataLines.push(value)
    } else if (field === "id") {
      // The grammar ignores an id with a NUL; it could never be sent back as `Last-Event-ID`.
      if (!value.includes("\0")) frame.id = value
    } else if (field === "retry") {
      if (/^\d+$/.test(value)) frame.retry = Math.min(Number(value), MAX_RETRY_MS)
    }
    // `event:` names pass through untyped for now - the contract types the data payload.
  }

  const feed = (text: string): void => {
    if (text === "") return
    // An LF opening this read completes a CRLF whose CR closed the previous one.
    let start = afterCr && text.charCodeAt(0) === 10 ? 1 : 0
    lineEnd.lastIndex = start
    for (let end = lineEnd.exec(text); end !== null; end = lineEnd.exec(text)) {
      const piece = text.slice(start, end.index)
      eventBytes += encoder.encode(piece).byteLength
      // Check before dispatch or JSON parsing, including frames completed in this read.
      if (piece !== "" || partial.length > 0) eventBytes += 1
      if (eventBytes > maxEventBytes) throw new Error("sse_event_too_large")
      partial.push(piece)
      handleLine(partial.join(""))
      partial = []
      start = lineEnd.lastIndex
    }
    afterCr = text.charCodeAt(text.length - 1) === 13
    const tail = text.slice(start)
    eventBytes += encoder.encode(tail).byteLength
    if (eventBytes > maxEventBytes) throw new Error("sse_event_too_large")
    if (tail !== "") partial.push(tail)
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      feed(decoder.decode(value, { stream: true }))
    }
    feed(decoder.decode())
    if (partial.length > 0) handleLine(partial.join(""))
    dispatch() // an unterminated final frame still dispatches
  } catch (error) {
    // Stopping early must not leave the response open behind a released lock.
    void reader.cancel(error).catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

/** A `Last-Event-ID` value as EventSource sends it: a header carries bytes, so an id beyond ASCII goes
 * as its UTF-8 bytes - a character past U+00FF would otherwise fail every reconnect before it left. */
function lastEventIdHeader(id: string): string {
  if (/^[\x20-\x7e]*$/.test(id)) return id
  let bytes = ""
  for (const byte of utf8.encode(id)) bytes += String.fromCharCode(byte)
  return bytes
}

/**
 * The `.subscribe()` runtime for `app.sse()` routes. fetch-based (never `EventSource`), so it
 * streams over the configured fetcher - network, an in-process bridge, or a test mock - with
 * EventSource semantics where they matter: auto-reconnect with backoff + jitter (honoring the
 * server's `retry:` hint after a stream it served), `Last-Event-ID` resumption, JSON-parsed typed
 * events. A `body` makes it a POST stream, encoded like a POST call's body; it is sent on every
 * connect, so such a stream reconnects only when asked to. `onRequest` runs before each connect.
 * Never throws: failures reach `onError`; a terminal end reaches `onClose`.
 */
function subscribeSse(
  base: string,
  path: string,
  onEvent: (event: unknown) => void,
  callOptions: SubscribeCallOptions | undefined,
  options: ProxyOptions,
): Subscription {
  const controller = new AbortController()
  let closed = false
  let lastEventId: string | undefined
  let serverRetryMs: number | undefined

  const body = callOptions?.body
  const method = body === undefined ? "GET" : "POST"
  const codec = options.transport?.codec ?? plainJsonCodec
  const reconnectConfig = callOptions?.reconnect ?? body === undefined
  const reconnectEnabled = reconnectConfig !== false
  const baseDelayMs =
    (typeof reconnectConfig === "object" ? reconnectConfig.baseDelayMs : undefined) ?? 1_000
  const maxDelayMs =
    (typeof reconnectConfig === "object" ? reconnectConfig.maxDelayMs : undefined) ?? 15_000

  const signal = callOptions?.signal
  const onAbort = (): void => close()
  if (signal !== undefined) {
    if (signal.aborted) closed = true
    else signal.addEventListener("abort", onAbort, { once: true })
  }

  const close = (): void => {
    if (closed) return
    closed = true
    // A long-lived caller signal would otherwise hold every closed subscription's callbacks.
    signal?.removeEventListener("abort", onAbort)
    controller.abort()
    callOptions?.onClose?.()
  }

  let url = base + (path === "" ? "/" : path)
  const query = callOptions?.query ? buildQuery(callOptions.query) : ""
  if (query !== "") url += `?${query}`
  const doFetch = options.fetch ?? fetch
  // One event decodes into one value, so it answers to the same bound a decoded response body does.
  const maxEventLength = options.transport?.maxBytes ?? options.maxDecodedBytes ?? 16 * 1024 * 1024

  void (async () => {
    if (hasDotSegment(path)) {
      // Nothing is sent (see `hasDotSegment`). Reported after `subscribe()` has returned, as every
      // other failure is, so a handler can use the subscription it was given.
      await Promise.resolve()
      if (closed) return
      callOptions?.onError?.(new Error("invalid_path"))
      close()
      return
    }
    let form: FormData | undefined
    let encoded: FormData | string | undefined
    try {
      form = body === undefined ? undefined : formBody(body)
      encoded = form ?? (body === undefined ? undefined : codec.encode(body))
    } catch (error) {
      // A body that cannot be encoded sends nothing; reported after `subscribe()` returns.
      await Promise.resolve()
      if (closed) return
      callOptions?.onError?.(error)
      close()
      return
    }
    let attempt = 0
    while (!closed) {
      try {
        const headers = assignHeaders(assignHeaders({}, options.headers), callOptions?.headers)
        if (options.onRequest !== undefined) {
          assignHeaders(headers, await options.onRequest({ url, method, headers, body }))
        }
        assignHeaders(headers, { accept: "text/event-stream" })
        // The platform writes a form's content type, boundary included; the codec labels its bytes.
        if (form !== undefined) deleteHeader(headers, "content-type")
        else if (body !== undefined) assignHeaders(headers, { "content-type": codec.mediaType })
        if (lastEventId) assignHeaders(headers, { "last-event-id": lastEventIdHeader(lastEventId) })
        const init: RequestInit = { method, headers, signal: controller.signal }
        if (encoded !== undefined) init.body = encoded
        const response = await doFetch(url, init)
        if (response.status === 204) {
          close()
          return
        }
        if (!response.ok || response.body === null) {
          void response.body?.cancel().catch(() => {})
          throw new Error(`sse_http_${response.status}`)
        }
        attempt = 0 // a successful connect resets the backoff
        await readSseStream(
          response.body,
          (frame) => {
            if (closed) return
            if (frame.id !== undefined) lastEventId = frame.id
            if (frame.retry !== undefined) serverRetryMs = frame.retry
            if (frame.data !== undefined) {
              try {
                onEvent(JSON.parse(frame.data))
              } catch (error) {
                callOptions?.onError?.(error)
              }
            }
          },
          maxEventLength,
        )
        // Clean server-side end: a finite stream (`reconnect: false`) completes here.
        if (!reconnectEnabled) {
          close()
          return
        }
      } catch (error) {
        if (closed || controller.signal.aborted) return
        callOptions?.onError?.(error)
        if (!reconnectEnabled) {
          close()
          return
        }
      }
      if (closed) return
      const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt)
      const jittered = backoff / 2 + Math.random() * (backoff / 2)
      // The server's `retry:` times the reconnect after a stream it served (`attempt` is 0 only then),
      // and is only a floor while reconnects keep failing: a hint of 0 must not become a request loop
      // against a server that has started answering 503.
      const wait =
        serverRetryMs === undefined
          ? jittered
          : attempt === 0
            ? serverRetryMs
            : Math.max(serverRetryMs, jittered)
      attempt = Math.min(attempt + 1, 10)
      await delay(wait, controller.signal, true)
    }
  })()

  return { close, [Symbol.dispose]: close }
}

// A registry is immutable once built, so a custom codec's registry is built once per client and
// reused - constructing one per response paid Map building and validation on every parse.
const CUSTOM_REGISTRIES = new WeakMap<TransportCodec, TransportCodecRegistry>()

function transportRegistry(options: Pick<ClientOptions, "transport">): TransportCodecRegistry {
  if (options.transport?.registry !== undefined) return options.transport.registry
  const codec = options.transport?.codec
  if (codec === undefined || codec === plainJsonCodec) return defaultTransportCodecs
  let registry = CUSTOM_REGISTRIES.get(codec)
  if (registry === undefined) {
    registry = createTransportCodecRegistry([plainJsonCodec, codec])
    CUSTOM_REGISTRIES.set(codec, registry)
  }
  return registry
}

/**
 * Media types whose bytes are text, beyond the `text/*` tree.
 *
 * Anything ending `+xml` or `+json` is textual by the `+suffix` convention, which covers
 * `image/svg+xml` and `application/xhtml+xml` - an SVG is a document, and handing one back as a Blob
 * would break every caller that reads it as a string today.
 */
const TEXTUAL_TYPES = new Set([
  "application/xml",
  "application/javascript",
  "application/ecmascript",
  "application/x-www-form-urlencoded",
  "application/x-ndjson",
  "application/jsonl",
])

const JSON_MEDIA = "application/json"

/** A content type the transport codecs decode. `application/json-patch+json` and `application/jsonl`
 * share the JSON prefix but are other formats, read like any other textual body. */
function isTransportMedia(contentType: string): boolean {
  if (contentType.startsWith(JSON_MEDIA)) {
    const next = contentType[JSON_MEDIA.length]
    return next === undefined || next === ";" || next === " " || next === "\t"
  }
  return contentType.startsWith("application/vnd.nifra.")
}

/**
 * True when a body can survive being decoded as UTF-8 text.
 *
 * An ABSENT content-type is treated as textual on purpose: it is what a hand-written `new Response("…")`
 * produces, the old behaviour parsed it as JSON-or-text, and guessing "binary" for an unlabelled body
 * would change more than this is meant to.
 */
function isTextualBody(contentType: string): boolean {
  if (contentType === "") return true
  const media = contentType.split(";", 1)[0]?.trim() ?? ""
  return (
    media.startsWith("text/") ||
    media.endsWith("+xml") ||
    media.endsWith("+json") ||
    TEXTUAL_TYPES.has(media)
  )
}

/**
 * The size cap's own error, recognised by name rather than by class.
 *
 * `instanceof` across a package boundary is only as reliable as the module graph: two copies of
 * `@nifrajs/core` in a tree - a linked checkout, a duplicated transitive version - give two distinct
 * classes and the check silently stops matching, turning a handled result back into a thrown error.
 */
function isPayloadTooLarge(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    cause.name === "TransportCodecError" &&
    cause.message.includes("exceeds maxBytes")
  )
}

// Shared lenient decoder for the streamed textual path (whole-buffer decode is stateless; building
// a TextDecoder per response cost ~115ns).
const LENIENT_UTF8 = new TextDecoder()

/** Decode a response body under the client's byte cap, preserving the Result error contract.
 *
 * Binary downloads are intentionally exempt; textual and transport bodies are bounded before
 * decoding, and a malformed transport body becomes `malformed_response` rather than escaping.
 */
async function parseBody(
  response: Response,
  options: Pick<ClientOptions, "transport" | "maxDecodedBytes">,
): Promise<unknown> {
  if (response.status === 204) return undefined
  const rawContentType = response.headers.get("content-type")
  const contentType = rawContentType?.toLowerCase() ?? ""
  // `bytes()` is an explicit wire contract. Honor it before media-type heuristics: a caller may
  // intentionally download JSON source, CSV, SVG, or plain text as bytes and the typed client promises
  // a Blob for every one of those routes.
  if (response.headers.get(NIFRA_BINARY_HEADER) === "1") return await response.blob()
  // One limit for both decoded paths. `transport.maxBytes` is the older spelling and still wins for
  // the transport path, so an app that set it there keeps the number it chose.
  const decodedBytes = options.transport?.maxBytes ?? options.maxDecodedBytes
  const bound = decodedBytes === undefined ? {} : { maxBytes: decodedBytes }
  // In-process responses use the same bounded reader as network responses. A handler may return an
  // arbitrarily large stream, and a framework-resident body must not bypass the client's cap. Keep
  // the resident distinction for transport decoding: the old resident path used lenient text decode,
  // while streamed transport responses must retain the fatal UTF-8 contract of the network path.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: probe internal LOCAL_FETCH symbol marker on ClientOptions
  const localOpts = options as { readonly [LOCAL_FETCH]?: true }
  const local = localOpts[LOCAL_FETCH] === true
  if (isTransportMedia(contentType)) {
    const registry = transportRegistry(options)
    if (local && hasResidentBody(response)) {
      // Reject an unsupported codec before consuming a resident body, matching the network path.
      registry.forContentType(rawContentType)
      const text =
        takeBoundedResidentText(response, bound) ??
        LENIENT_UTF8.decode(await readBoundedBytes(response, bound))
      return decodeTransportText(text, rawContentType, registry, bound)
    }
    return await decodeTransportResponse(response, registry, bound)
  }
  // A binary body comes back as a Blob rather than through `.text()`. Decoding bytes as UTF-8 does not
  // fail, it SUBSTITUTES: every invalid sequence becomes U+FFFD, so a PNG arrived as a string of
  // replacement characters that could never be turned back into the image. Measured on the way in -
  // `89 50 4e 47 ff d8` came back `ef bf bd 50 4e 47 ef bf bd ef bf bd` - which is the kind of
  // corruption that looks like a broken file rather than a broken client.
  if (!isTextualBody(contentType)) return await response.blob()
  // Bounded with the same reader JSON uses, but decoded leniently: `.text()` substitutes U+FFFD for a
  // malformed sequence and callers have always seen that, so tightening to a fatal decode here would
  // turn working text responses into failures for a reason nobody asked about.
  const text =
    (local ? takeBoundedResidentText(response, bound) : undefined) ??
    LENIENT_UTF8.decode(await readBoundedBytes(response, bound))
  if (text === "") return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text // a non-JSON body (e.g. a plain-text Response) is returned as-is
  }
}

function toApiError(data: unknown): ApiError {
  if (
    typeof data === "object" &&
    data !== null &&
    "error" in data &&
    typeof data.error === "string"
  ) {
    // Trust the server's `{ error, issues }` shape (it's what nifra emits).
    let issues: ApiError["issues"]
    if ("issues" in data && Array.isArray(data.issues)) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: server validation error issues array matches ApiError["issues"] contract
      issues = data.issues as ApiError["issues"]
    }
    return issues !== undefined ? { error: data.error, issues } : { error: data.error }
  }
  return { error: "request_failed" }
}
