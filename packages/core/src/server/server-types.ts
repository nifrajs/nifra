/**
 * Public API-surface types for the server: construction options, the capacity-admission contract,
 * route/tool/MCP descriptors, and the middleware bundle shape. Pure types (no runtime), split out of
 * the server kernel so the descriptor/option vocabulary is one file, distinct from the engine.
 */
import type { CapabilityUseEvent } from "../internal/capability-runtime.ts"
import type { AssuranceEvidence } from "../internal/route-assurance.ts"
import type { RouteMethod } from "../router/router.ts"
import type { ClientIpTrust } from "./client-ip.ts"
import type { Context, Platform, RouteSchema } from "./context.ts"
import type { Logger } from "./logger.ts"
import type {
  NodeRequestHook,
  NodeResponseBodyHook,
  NodeResponseHook,
  RenderBodyHook,
  ResponseBodyHook,
  ResponseHeadersHook,
} from "./node-outcome-hook.ts"
import type { MaybePromise, OnRequestResult } from "./server.ts"
import type { TopicAdapter, WebSocketUpgradeOutcome } from "./websocket.ts"

/**
 * The outcome of a capacity-admission decision. `admitted` requests carry a `release` the server calls
 * exactly once when the response is finalized; a shed request carries a ready `429` Response.
 */
export type AdmissionDecision =
  | { readonly admitted: true; release(): void }
  | { readonly admitted: false; readonly response: Response }

/**
 * A capacity-admission gate. Decides, per request, whether the instance has capacity to run it now -
 * bounding *concurrency*, which rate limits (frequency) and deadlines (duration) do not. Provide an
 * implementation (see `@nifrajs/middleware`'s `createAdmissionController`) as {@link ServerOptions.admission}.
 *
 * Enabling it trades the fused native-route lane for native matching + this gate (the gate cannot be a
 * per-request `onRequest` hook without disabling native routes entirely); when unset, the request path
 * is untouched.
 */
export interface AdmissionController {
  admit(req: Request): AdmissionDecision | Promise<AdmissionDecision>
}

export interface ServerOptions {
  /**
   * Max request body size (bytes), the default transport cap for every route. Default 1_000_000.
   * A route can choose a finite `schema.bodyLimit` of its own; an explicit `'unlimited'` route
   * requires `schema.bodyLimitReason` and is intended only for a separately bounded streaming or
   * upload integration.
   *
   * Framework readers (the body-schema lane, `c.boundedJson`) enforce the cap when they read. A
   * route WITHOUT a body schema (raw body, file upload, BYO-validation) is covered too: direct
   * `c.req` reads (`json()`, `arrayBuffer()`, the raw `body` stream, ...) are capped in place -
   * lazily, nothing is buffered until code actually reads - and answer 413 past the limit.
   * `c.boundedBody(n)` states its own explicit per-read limit, above or below the route's cap.
   */
  readonly maxBodyBytes?: number
  /**
   * Prototype-poisoning policy for JSON bodies (the schema path and `c.boundedJson`). An own
   * `__proto__` key, or a `constructor` carrying a `prototype`, is the payload shape that turns a
   * later innocent merge/assign into prototype pollution. `"reject"` (default) answers the same
   * flat 400 as malformed JSON; `"strip"` removes the offending keys and continues; `"ignore"`
   * parses as-is (only for routes that never merge body input into other objects). Every guarded
   * payload pays one iterative pass over its parsed object nodes; `"ignore"` skips it.
   */
  readonly protoPoisoning?: "reject" | "strip" | "ignore"
  /**
   * Other sites whose HTML forms may post to a route: exact origins, or a function that receives the
   * `Origin`. A urlencoded, multipart or `text/plain` body is one a form on any site can send with the
   * visitor's cookies and no preflight, so one whose `Origin` names another site is refused with `403`
   * before it is read. A route without a body schema refuses the same sites' unsafe requests that carry
   * no content type too, which `fetch` with `no-cors` sends; one with a script-set `Authorization` header
   * passes, since a browser preflights it, but `Basic`, `Digest`, `Negotiate` and `NTLM` do not, because
   * a browser re-sends those from its auth cache without one. Same-origin posts and requests without an `Origin`, such as
   * server-to-server calls, pass. JSON is not affected: a browser preflights it, so CORS decides.
   * The origins a `cors()` list or predicate and a `csrf({ origins })` list name are trusted as well,
   * so a frontend those already allow needs no second list here; `cors()` with `"*"` adds none. That
   * trust is for form posts to this server's own routes only: a mounted or grouped server keeps its own
   * policy, so a parent that must accept the same sites sets them in its own `formOrigins`, and a web
   * page action checks the origin against the backend's `allowedOrigins`, not this list.
   */
  readonly formOrigins?: ReadonlyArray<string> | ((origin: string) => boolean)
  /**
   * Declare that every `Request` reaching `app.fetch` was framed by a runtime HTTP parser, so its
   * `Content-Length` is an exact transport boundary rather than a hint. Set this ONLY when the
   * runtime's own request object is handed through untouched with no adapter in between to mark it -
   * a bare `export default app` on an edge runtime. Every supported ingress already marks itself:
   * `listen()` on Bun, `toFetchHandler(app)` on Workers/edge, `@nifrajs/deno`, and `@nifrajs/node`
   * (which reads exact bytes and never needs the mark). Reach for this option only for an ingress
   * nifra does not ship an adapter for.
   *
   * Left off (default), the JSON body lane copies the body out and enforces the cap on DELIVERED
   * bytes, because an unmarked request may have been rebuilt by an adapter that kept a caller's
   * `content-length` while decoding a payload of a different size. That check costs an extra pass
   * over the body, which is why an edge deployment that cannot be lied to may opt out of it.
   *
   * Do not set this on an app whose `fetch` is also called with `Request`s assembled from
   * untrusted input.
   */
  readonly trustBodyFraming?: boolean
  /**
   * Answer `400 invalid_host` for Hosts the request target cannot safely be built on: one sent
   * twice, one with a space or byte past ASCII, a port past 65535, an IPv6 literal no URL parser
   * takes, a percent-encoded or sub-delimiter Host, or an authority that can change Deno's route.
   * Bun may leave `c.req.url` relative or build it on the first Host, so `new URL(c.req.url)` can
   * throw in a handler.
   *
   * Disabled by default: checking Host on every request measured about 6% of a bare route on Bun.
   * Deno builds `Request.url` from Host; without this check, a malformed Host can change the routed
   * path. Enable it when Deno receives requests with an untrusted Host header.
   */
  readonly validateHost?: boolean
  /**
   * Route a Deno request on the path a WHATWG parser would give it. Bun and workerd deliver a parsed
   * URL, so `/public/../admin` reaches the app as `/admin`; Deno hands over the target as sent. Off,
   * Deno routes the text received, as most frameworks do: a guard on `/admin` does not see
   * `/public/../admin`, and a proxy that normalizes paths before forwarding disagrees with the app
   * about which route a request is for. On, dot segments (`.`, `..`, `%2e`), backslashes and the
   * characters a parser percent-encodes are resolved before routing, so every runtime routes the
   * same path.
   *
   * Disabled by default: the check reads and scans the whole URL of every request, measured at about
   * 3% of a bare route on Deno. Enable it when path guards, or a path-normalizing proxy, sit in
   * front of or inside the app. Bun already delivers parsed targets and is unaffected; `@nifrajs/node`
   * has the same option on `serve()`.
   */
  readonly normalizeTarget?: boolean
  /**
   * Max inbound WebSocket message size (bytes). A larger message never reaches the handler and the
   * socket closes with `1009`; when Bun's own frame limit refuses it, Bun up to 1.4.3 drops the
   * connection (the client sees `1006`) and Bun 1.4.4 sends `1009`, while the `close` handler gets
   * `1009` either way. Default: `maxBodyBytes` (1 MB).
   * Bun and Node stop buffering at the cap, so a huge frame is never held in memory; on Bun a mounted
   * app's smaller cap, and on Deno and Workers every cap, is checked after the runtime has buffered
   * the whole message.
   */
  readonly wsMaxPayloadBytes?: number
  /**
   * Topic membership and broadcast implementation for WebSocket routes. By default, Nifra uses an
   * in-process `TopicRegistry`; pass an adapter to bridge subscriptions and publishes to a shared
   * fan-out service. `app.publish()` returns a promise when the adapter publishes asynchronously.
   */
  readonly topicAdapter?: TopicAdapter
  /** Local timeout (ms) shared by request hooks and matched routes. Expiry aborts a Web hook's
   * `req.signal` and the route's `ctx.signal` if active. It returns 503, or 504 when a matched route
   * admitted an inbound deadline, even when the local timeout set the tighter cap. A hook cancels its
   * own work by passing `req.signal` itself: a clone or copy of `req` may not follow the deadline.
   * Default 0 (off). */
  readonly requestTimeoutMs?: number
  /** WebSocket upgrade admission/guard timeout (ms). Default 10_000; set to 0 only for a deliberate unbounded guard. */
  readonly wsUpgradeTimeoutMs?: number
  /**
   * How to derive `c.clientIp` behind a reverse proxy or CDN. Omit (default) to trust only the raw
   * socket peer and never believe a forwarded header. Set `{ trustedHops: n }` when the app sits
   * behind `n` proxies you operate (the caller is read from `X-Forwarded-For` past those hops), or
   * `{ header: name }` to trust one edge-set header's first value. Declaring trust the app can't
   * actually enforce lets clients forge their IP, so leave it unset unless a proxy really fronts you.
   */
  readonly clientIp?: ClientIpTrust
  /**
   * Admit the public `x-nifra-deadline` header and let it shorten local work. Disabled by default:
   * services that participate in trusted cross-service deadline propagation opt in explicitly,
   * while ordinary/public HTTP routes pay no header-admission tax and ignore hostile client values.
   */
  readonly acceptInboundDeadlines?: boolean
  /**
   * Maximum time accepted from an inbound `x-nifra-deadline`, in milliseconds. An incoming absolute
   * deadline may shorten this cap (and `requestTimeoutMs`, when configured), never extend it.
   * Default 30_000; applies only when `acceptInboundDeadlines` is enabled and the header is present.
   */
  readonly maxInboundDeadlineMs?: number
  /**
   * When `listen()`ing, install SIGTERM/SIGINT handlers that gracefully `stop()`. Default false.
   * The object form is passed to `stop()`: see {@link StopOptions}.
   */
  readonly gracefulSignals?: boolean | StopOptions
  /**
   * Capacity-admission gate (see {@link AdmissionController}). Bounds concurrent in-flight work so a
   * healthy instance sheds load (`429` + `Retry-After`) instead of accepting more than it can finish.
   * Off by default. Enabling it disables the fused native-route fast path (requests route through the
   * shared matched lane where the gate runs); when unset, the request path pays nothing.
   */
  readonly admission?: AdmissionController
  /**
   * Optional token-only observation hook called by `useCapability(c, id)`. It receives no request,
   * parameters, body, tenant, or values. Routes without capability declarations keep the old hot path.
   */
  readonly onCapabilityUse?: (event: CapabilityUseEvent) => void
  /** Structured logger for framework events (redacts secrets). Default: JSON to stderr. */
  readonly logger?: Logger
  /**
   * How much of an unhandled error reaches the log for a 500. Never reaches the client either way -
   * the response is always a bare `internal_error`.
   *
   * - `"full"` (default with a non-production `process.env`) - `name`, `detail` and `stack`.
   * - `"message"` - `name` and `detail`, no stack.
   * - `"none"` (default in production or when env access is unavailable) - request metadata and a generic error name.
   *
   * An error's text can quote the input that produced it, which is how request data ends up in a log
   * sink. To opt back into detail with redaction, set `errorLogDetail: "full"` and pass
   * `logger: jsonLogger({ valuePatterns: commonSecretPatterns })` to scrub tokens, JWTs, and emails
   * out of `detail` and `stack` while keeping the diagnosis.
   */
  readonly errorLogDetail?: "full" | "message" | "none"
  /**
   * App-wide fallback fired when a route **without its own `onValidationError`** fails body/query
   * validation. Same contract as the per-route hook (`(issues, ctx, kind) => Response | repaired-value |
   * undefined`): a route's own hook takes precedence, and a route can fall through to the plain `422` by
   * returning `undefined`. Use it for one app-wide error envelope (like tRPC's `errorFormatter` /
   * Fastify's `setErrorHandler`) instead of repeating a formatter per route.
   */
  readonly onValidationError?: RouteSchema["onValidationError"]
  /**
   * What to do when an order-scoped hook (`derive`/`authenticate`/`beforeHandle`/`around`/
   * `aroundCapability`/`afterHandle`/`onError`/`decorate`) covers no route because it was added after
   * the last route was registered. `register()` snapshots the current chain into each route as it is
   * declared, so a hook appended after every route reaches nothing and is silently dead. A `merge()`d
   * route keeps the chain of the server that declared it, so a hook followed only by merges is dead
   * too. The same report covers `responseContract()` and `effectLedger()` installed after routes they
   * would have covered (a declared response, declared capabilities). `"warn"` (default) logs once at
   * seal (first `listen()`/`fetch`/`resolveNode`); `"error"` throws a `FrameworkError`
   * (`UNUSED_SCOPED_HOOKS`); `"off"` skips the bookkeeping entirely, including the one-frame stack
   * capture. App-global hooks (`onRequest`/`onResponse`/...) are unaffected in every mode.
   *
   * This is a development-time diagnostic: the whole audit is guarded by `process.env.NODE_ENV !==
   * "production"`, so any bundler that defines `NODE_ENV` (vite/esbuild/webpack/next, `bun build
   * --production`) dead-code-eliminates it, leaving zero bytes and zero per-request cost in the shipped
   * bundle. It fires in development, test, and CI - where you catch the mistake - not in production.
   */
  readonly unusedScopedHooks?: "warn" | "error" | "off"
}

/** A fetch-compatible handler used by {@link Server.mountFetch}. */
export type FetchHandler<Env = unknown> = (
  request: Request,
  platform?: Platform<Env>,
) => MaybePromise<Response>

/** A fetch app that may also participate in adapter-owned WebSocket upgrades when mounted. */
export interface MountableApp<Env = unknown> {
  readonly fetch: FetchHandler<Env>
  readonly resolveWebSocketUpgrade?: (
    request: Request,
    platform?: Platform<Env>,
  ) => MaybePromise<WebSocketUpgradeOutcome>
}

/** Options for a first-class composed mount. */
export interface MountOptions<Env = unknown> {
  /** Absolute pathname prefix, optionally ending in `/*`. */
  readonly path: string
  /** The child app. Its HTTP fetch and optional WebSocket resolver share the mount. */
  readonly app: MountableApp<Env>
  /** Rewrite the child request to remove `path` before dispatch. Default: false. */
  readonly stripPrefix?: boolean
  /** Higher values run first; ties use the most specific path, then declaration order. */
  readonly priority?: number
  /** For safe replayable methods only, try the next matching mount when this one returns 404. */
  readonly fallbackOn?: 404
  /**
   * Why this child is not analyzed, for a handler whose effects nifra cannot follow (a closure from
   * another package). Capability assurance lists a mount with a reason as a known gap; a mount
   * without one fails it, since its routes are invisible. A nifra `server()` belongs in `merge()`,
   * where its routes are analyzed. Pass an {@link OpaqueMountDeclaration} to also state the routes
   * the child serves.
   */
  readonly opaque?: string | OpaqueMountDeclaration
}

/**
 * An opaque mount's reason plus the routes it serves. Assurance lists those routes as declared, not
 * analyzed: their capabilities are the mount's word, checked against the policy but never proven.
 */
export interface OpaqueMountDeclaration {
  /** Why the child is not analyzed. A blank reason leaves the mount undeclared. */
  readonly reason: string
  readonly routes?: readonly DeclaredMountRoute[]
}

/** One route an opaque mount serves, as the app states it. */
export interface DeclaredMountRoute {
  readonly method: string
  /** The request path, from the app root, under the mount's prefix (`/api/auth/sign-in`). */
  readonly path: string
  /** Capability ids the route exercises. */
  readonly capabilities?: readonly string[]
}

/** Options for a legacy fetch-handler mount. */
export interface MountFetchOptions {
  /** Remove the mount prefix before invoking the legacy handler. Default: false. */
  readonly stripPrefix?: boolean
  /** Higher values run first; ties use the most specific path, then declaration order. */
  readonly priority?: number
  /** For safe replayable methods only, try the next matching legacy mount when it returns 404. */
  readonly fallbackOn?: 404
  /** Why this handler is not analyzed - see {@link MountOptions.opaque}. */
  readonly opaque?: string | OpaqueMountDeclaration
}

/** A callback a server awaits while it stops: `onStopping` when it begins, `onStop` after the drain. */
export type StopHook = () => MaybePromise<void>

/** How `stop()` winds a listening server down. */
export interface StopOptions {
  /** How long in-flight requests get to finish before the stop forces them closed. Default 10_000. */
  readonly drainMs?: number
  /**
   * How long the server keeps serving after `stop()` began, before it drains: the time a load
   * balancer takes to see readiness fail and route elsewhere. Default 0. Keep `delayMs + drainMs`
   * under the platform's kill grace period (`docker stop` waits 10 s, Kubernetes 30 s).
   */
  readonly delayMs?: number
}

/**
 * MCP tool safety hints, surfaced in `tools/list`, that tell an agent how risky a `.tool()` call is - so it
 * can decide whether to auto-invoke or confirm first. All optional; an omitted hint means "unknown". Mirrors
 * the MCP spec's tool `annotations`.
 */
export interface ToolAnnotations {
  /** Human-readable display title for the tool, distinct from the machine `name`. */
  readonly title?: string
  /** The tool does not modify its environment (a pure read). */
  readonly readOnlyHint?: boolean
  /** The tool may perform destructive updates - only meaningful when `readOnlyHint` is not `true`. */
  readonly destructiveHint?: boolean
  /** Repeated calls with the same arguments have no additional effect beyond the first. */
  readonly idempotentHint?: boolean
  /** The tool interacts with external entities (an "open world" beyond this server). */
  readonly openWorldHint?: boolean
}

/**
 * A registered route's public descriptor - method, path, and input schemas. The
 * router trie discards the original patterns, so this flat list is what lets tools
 * (e.g. `toOpenAPI`) enumerate routes after registration.
 */
export interface RouteDescriptor {
  readonly method: RouteMethod
  readonly path: string
  readonly schema: RouteSchema | undefined
  /** Runtime response-contract mode captured when this route was registered. */
  readonly responseContract?: "warn" | "enforce"
  /** Effective enforcement evidence, populated only during reflection/introspection. */
  readonly assurance?: readonly AssuranceEvidence[]
  /** Normalized declared effect tokens, populated only when the route declares any. */
  readonly capabilities?: readonly string[]
  /** Set when the route is a declared dynamic route family (`schema.family`). */
  readonly family?: boolean
  readonly tool?: {
    readonly name: string
    readonly description: string
    readonly annotations?: ToolAnnotations
  }
}

/** A message in an MCP prompt's rendered output (see {@link Server.prompt}). */
export interface PromptMessage {
  readonly role: "user" | "assistant"
  readonly content: { readonly type: "text"; readonly text: string }
}

/** One declared argument of an MCP prompt, surfaced in `prompts/list`. */
export interface PromptArgument {
  readonly name: string
  readonly description?: string
  readonly required?: boolean
}

/** An app-declared MCP resource - read-only data an agent can fetch through `nifra mcp`. */
export interface McpResourceDescriptor {
  readonly uri: string
  readonly name: string
  readonly description?: string
  readonly mimeType?: string
  readonly read: () => MaybePromise<string | { readonly text: string; readonly mimeType?: string }>
}

/** An app-declared MCP prompt - a reusable prompt template an agent can fetch through `nifra mcp`. */
export interface McpPromptDescriptor {
  readonly name: string
  readonly description: string
  readonly arguments?: readonly PromptArgument[]
  readonly handler: (args: Record<string, string>) => MaybePromise<readonly PromptMessage[]>
}

/**
 * TLS for `listen()`: serve HTTPS from Bun itself, with no proxy in front. `cert` and `key` are PEM,
 * as text or as the file's bytes (`readFileSync("cert.pem")`); `passphrase` unlocks an encrypted key.
 */
export interface ListenTlsOptions {
  /** The certificate chain, PEM. */
  readonly cert: string | Uint8Array
  /** The private key, PEM. */
  readonly key: string | Uint8Array
  /** The passphrase of an encrypted `key`. */
  readonly passphrase?: string
}

/**
 * The handle `listen()` returns - the slice of Bun's server nifra holds and exposes.
 * Declared explicitly (rather than `ReturnType<typeof Bun.serve>`) so the public type
 * surface doesn't leak the ambient `Bun` global into consumers' `.d.ts` resolution.
 */
export interface RunningServer {
  readonly port: number
  readonly hostname: string
  readonly pendingRequests: number
  stop(closeActiveConnections?: boolean): void
  /** `await using server = app.listen(3000)`: the app's graceful `stop()` with default options, not Bun's raw one. Waits for a shutdown already under way. */
  [Symbol.asyncDispose](): Promise<void>
  /** Bun's native topic broadcast, present on the Bun `Server` handle. `app.publish` delegates to it
   * in native-pubsub mode; absent on other runtimes' running-server views. */
  publish?(topic: string, data: string | ArrayBufferView | ArrayBuffer): number
}

/**
 * A bundle of lifecycle hooks applied together via {@link Server.use} - the unit
 * `@nifrajs/middleware` ships (cors, security headers, rate-limit). Every hook is
 * optional and wired to its lifecycle point. Middleware carrying a portable response tier must be
 * marked with `withResponseObserver()` from `@nifrajs/core/response-observer`, or the server must
 * install `responseObserver()` before the bundle is applied. Middleware is context-agnostic (sees
 * the base `Context`); `use` does no context-type merging - the full type-merging
 * plugin system is deferred, and `.use` is reserved as its future entry point.
 */
export interface Middleware {
  readonly name?: string
  readonly onRequest?: (req: Request, platform?: Platform) => MaybePromise<OnRequestResult>
  /** Allocation-light Node equivalent of `onRequest` for header-only hooks. */
  readonly onNodeRequest?: NodeRequestHook
  readonly around?: <T>(context: Context, next: () => MaybePromise<T>) => MaybePromise<T>
  readonly beforeHandle?: (context: Context) => MaybePromise<unknown>
  readonly afterHandle?: (result: unknown, context: Context) => MaybePromise<unknown>
  readonly onResponse?: (response: Response, req: Request) => MaybePromise<Response>
  /**
   * Header-only equivalent of `onResponse` for the Node-direct serializer. It is used only when every
   * response hook in the app supplies this paired native implementation; arbitrary response transforms
   * continue through the Web Response path.
   */
  readonly onNodeResponse?: NodeResponseHook
  /**
   * Response headers with NO per-request decision behind them. Declared here instead of written by a
   * hook, they are folded into response construction, so a bundle that only sets static headers does
   * not cost the app its fused/native lanes (see {@link Server.responseHeaders}). They are defaults:
   * anything the request produced wins. Reach for `onResponseHeaders` the moment a value depends on
   * the request, the route, or the response.
   */
  readonly responseHeaders?: Readonly<Record<string, string>>
  /**
   * PORTABLE header-only response hook - the recommended shape when the middleware only reads or
   * writes headers. One implementation runs on every runtime: inside the Web `onResponse` walk
   * against the response's own `Headers`, and on Node as a self-paired native hook against the
   * outcome record - so it never forces the Node adapter off its direct writer. Use `onResponse` +
   * an optional `onNodeResponse` twin only when the hook must see a real `Response`.
   */
  readonly onResponseHeaders?: ResponseHeadersHook
  /** Allocation-light Node-direct twin for a portable header-only hook; keep its wire semantics identical. */
  readonly onNodeResponseHeaders?: NodeResponseHook
  /**
   * PORTABLE post-serialization body hook - the payload tier. Receives the final
   * framework-serialized bytes (already resident on every runtime; no stream is drained) plus the
   * header view and status, and may return replacement bytes. Raw handler-returned `Response`s
   * (proxies, SSE, streamed SSR) are skipped by contract - transforming those needs `onResponse`.
   */
  readonly onResponseBody?: ResponseBodyHook
  /** Allocation-light Node-direct twin for a portable body hook; keep its wire semantics identical. */
  readonly onNodeResponseBody?: NodeResponseBodyHook
  /**
   * A synchronous fast path for `onResponseBody`, taken when the framework renders a value a handler
   * returned: one `Response` is built from its result instead of two. Only for a hook that is
   * idempotent on its own output (a reply it rendered with new bytes skips the hook on the Web
   * path, and any other pass over it must find nothing left to do). It applies only while this hook is the first response hook of the app, so
   * nothing registered before it can have run first, and not on a response carrying `c.set` headers,
   * cookies, static response headers, or the idempotency plugin. A throw is logged and declines the fast path for the next 100,000
   * replies: `onResponseBody` then handles them and fails through the response pipeline, as it always has.
   */
  readonly renderBody?: RenderBodyHook
  /**
   * Response transform for untagged/raw responses (streams, proxied fetches, and framework errors).
   * Framework-serialized payloads use `onResponseBody` and remain on the Node direct lane.
   */
  readonly onResponseRaw?: (response: Response, req: Request) => MaybePromise<Response>
  readonly onResponseFinalized?: (outcome: ResponseFinalization, req: Request) => MaybePromise<void>
  readonly onError?: (error: unknown, context: Context) => MaybePromise<unknown>
}

/** The terminal response-pipeline outcome observed after every transforming `onResponse` hook. */
export interface ResponseFinalization {
  /** The final response, or the last response available when a transformation failed. */
  readonly response: Response
  /** A response-hook failure. Terminal observers run fail-open before the error is rethrown. */
  readonly error?: unknown
}
