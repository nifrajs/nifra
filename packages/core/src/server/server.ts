import {
  admitDeadline,
  createRequestBudget,
  createUnboundedRequestBudget,
  type DeadlineAdmissionOptions,
  NIFRA_DEADLINE_HEADER,
  type RequestBudget,
} from "../budget.ts"
import type { EffectLifecycleObserver } from "../effect-lifecycle.ts"
import { FrameworkError, RouteConfigError } from "../errors.ts"
// Type-only (erased at build): the package root re-exports this module, so a value import would cycle.
import type { Version } from "../index.ts"
import {
  type AroundCapabilityOptions,
  type CapabilityInterceptor,
  type CapabilityUseEvent,
  DEFAULT_CAPABILITY_INTERCEPTOR_TIMEOUT_MS,
  type RegisteredCapabilityInterceptor,
} from "../internal/capability-runtime.ts"
import {
  adoptStaticTags,
  enterPlugin,
  leavePlugin,
  tagAdoption,
  tagHook,
  tagMergeAuthGap,
  tagRouteSite,
  tagScoped,
  tagStatic,
} from "../internal/hook-origins.ts"
import {
  type AssuranceDeclaration,
  assuranceDeclarationsOf,
  assuranceEvidenceFor,
  NIFRA_ASSURANCE_IDS,
} from "../internal/route-assurance.ts"
import { type CatalogRoute, RouteCatalog } from "../internal/route-catalog.ts"
import { adoptRouteRuntimes, compileRouteOptions } from "../internal/route-compiler.ts"
import {
  compileRouteExecutionPlan,
  type FusedBodyRunner,
  type FusedWebRunner,
  type InternalHandler,
  type RawAfterHandle,
  type RawAround,
  type RawAuthStage,
  type RawBeforeHandle,
  type RawDerive,
  type RawErrorHandler,
  type RouteEntry,
} from "../internal/route-execution.ts"
import type { ProgramValidationKind, RouteProgramStage } from "../internal/route-program.ts"
import {
  authenticateMount,
  compileRouteProgram,
  executeRouteProgram,
} from "../internal/route-program.ts"
import { isSameOriginRequest } from "../internal/same-origin.ts"
import type { ResponseObserverPlugin } from "../response-observer.ts"
import {
  compileRoutePattern,
  decodeRouteParams,
  expandOptionalParams,
  type RoutePatternSegment,
} from "../router/pattern.ts"
import { EMPTY_PARAMS, METHODS, type Method, Router } from "../router/router.ts"
import type {
  InferOutput,
  StandardIssue,
  StandardResult,
  StandardSchemaV1,
} from "../schema/standard.ts"
import { withAnswerSteps } from "./answer-step.ts"
import {
  type AuthenticationStage,
  isAuthenticatedRequest,
  markAuthenticatedRequest,
} from "./auth.ts"
import { emitRequestErrorLog, renderBareError, resolveErrorLogDetail } from "./bare-error-lane.ts"
import { LAST_BEFORE_HANDLE } from "./before-handler.ts"
import {
  assertByteLimit,
  clientBodyErrorCode,
  DEFAULT_MAX_BODY_BYTES,
  hasTrustedBodyFraming,
  markTransportCap,
  markTrustedBodyFraming,
  type RawBodyReaders,
  UNLIMITED_BODY_BYTES,
} from "./body.ts"
import { crossSiteFormRefused, type FormOrigins, guardsBodylessForm } from "./body-lane.ts"
import {
  type ClientIpTrust,
  NIFRA_PLATFORM_CLIENT_IP_DERIVED,
  resolveClientIp,
} from "./client-ip.ts"
import type { Context, Platform, ResponseControls, RouteSchema } from "./context.ts"
import { mergeRefusal, recordCopyVersion } from "./core-copies.ts"
import {
  hasLowercaseHeaderKeysMark,
  headerKeysAllLowercase,
  markLowercaseHeaderKeys,
} from "./header-case.ts"
import { declaredHeaderNames, declaredHeaders, headerObjectOf } from "./headers.ts"
import {
  isRoutableMethod,
  jsonError,
  pathnameOf,
  plainError,
  type UrlParts,
  urlPartsOf,
} from "./http.ts"
import { type NodeServeOutcome, withStaticNodeHeaders } from "./node-outcome.ts"
import type {
  NodeOutcomeRuntime,
  NodeRequestContext,
  NodeRequestHook,
  NodeResponseBodyHook,
  NodeResponseContext,
  NodeResponseHook,
  ResponseBodyHook,
  ResponseBodyReplacement,
  ResponseHeadersHook,
  ResponseHeadersView,
} from "./node-outcome-hook.ts"
import { type QueryValue, queryObjectOf, searchOf } from "./query.ts"
import {
  type PeerPlatform,
  PLATFORM_IDLE_TIMEOUT,
  PLATFORM_PEER,
  PLATFORM_REQUEST,
  RequestContext,
  readBodyFramedNow,
} from "./request-context.ts"
import { recordRequestReplacement } from "./request-lineage.ts"
import { carryToCopy } from "./request-local.ts"
import { needsResolving, resolveDotSegments } from "./request-target.ts"
import {
  applyStaticResponseHeaders,
  buildStaticResponseHeaders,
  claimHandedOver,
  fusedRespond,
  fusedRespondNoSet,
  handedBackResponse,
  type ResponseBodyOwner,
  recordResidentTexts,
  renderedFor,
  toResponse,
  writableResponse,
} from "./respond.ts"
// Type-only: erased, so the kernel never pulls the lane's implementation into a bundle that does not
// install the plugin. The value side arrives through the symbol-keyed install seam.
import type { ResponseContractRuntime } from "./response-contract-lane.ts"
import type {
  ResponseObserverMethods,
  ResponseObserverRuntime,
} from "./response-observer-runtime.ts"
import {
  CONTEXT_REQUEST,
  CONTEXT_SEARCH,
  CONTEXT_SET,
  EMPTY_RESPONSE_CONTROLS,
  getNeverAbortSignal,
  getUnboundedRequestBudget,
  type HandlerResult,
  headerOf,
  isResponseResult,
  type ResponseResult,
  requestOf,
  type StatusResponse,
} from "./runtime-core.ts"
import { normalizeStaticResponseHeaders, type StaticResponseHeaders } from "./static-headers.ts"
import { createStaticResponse, staticResponseDefinition } from "./static-response.ts"
import { withTextSlots } from "./text-slots.ts"
import { plainValidationError } from "./validation.ts"

// NodeServeOutcome (the nifra<->node bridge render form) now lives in `./node-outcome.ts`; re-exported
// so existing importers keep resolving it from the server module.
export type {
  NodeRequestContext,
  NodeRequestHook,
  NodeResponseBodyHook,
  NodeResponseContext,
  NodeResponseHook,
  NodeServeOutcome,
  ResponseBodyHook,
  ResponseBodyReplacement,
  ResponseHeadersHook,
  ResponseHeadersView,
}

import { NIFRA_BACKEND_WS_RUNTIME } from "../mount.ts"
import { plainStaticResponse } from "./declarative-routes.ts"
import type { IdempotencyRuntime } from "./idempotency-lane.ts"
import {
  GET_WS_RUNTIME,
  INSTALL_EFFECT_LEDGER,
  INSTALL_IDEMPOTENCY,
  INSTALL_MCP,
  INSTALL_NODE_DIRECT,
  INSTALL_NOT_FOUND,
  INSTALL_RESPONSE_CONTRACT,
  INSTALL_RESPONSE_OBSERVER,
  INSTALL_SSE,
  INSTALL_WS,
  NODE_NATIVE_MOUNT,
  REPORT_ERROR,
  RESOLVE_NODE_MOUNT,
  SERVER_LIFECYCLE,
} from "./install.ts"
import type { EffectLedgerRuntime } from "./ledger-lane.ts"
import { jsonLogger, type Logger } from "./logger.ts"
import type { McpRuntime } from "./mcp-hook.ts"
import type { NotFoundLane } from "./not-found-answer.ts"
import type {
  ContextPlugin,
  IdentityPlugin,
  MethodRoutesPlugin,
  PluginTypeCollapsed,
  ServerTypeUnpinned,
  WithMethodRoutes,
} from "./plugin.ts"
import type {
  AddRoute,
  EmptyRegistry,
  OutputOf,
  PrefixRegistry,
  Registry,
  RouteInfoFor,
  WsRouteInfoFor,
} from "./registry.ts"
import type {
  AdmissionController,
  AdmissionDecision,
  DeclaredMountRoute,
  FetchHandler,
  ListenTlsOptions,
  McpPromptDescriptor,
  McpResourceDescriptor,
  Middleware,
  MountableApp,
  MountFetchOptions,
  MountOptions,
  OpaqueMountDeclaration,
  PromptArgument,
  PromptMessage,
  ResponseFinalization,
  RouteDescriptor,
  RunningServer,
  ServerOptions,
  StopHook,
  StopOptions,
  ToolAnnotations,
} from "./server-types.ts"
import type { SSEInit, TypedSSEStream } from "./sse.ts"
import type { SseRuntime } from "./sse-hook.ts"
import type { TopicAdapter, WebSocketHandler, WebSocketUpgradeOutcome } from "./websocket.ts"
import type { BunWsData } from "./ws-bun.ts"
import type { WsRuntime } from "./ws-hook.ts"

export type MaybePromise<T> = T | Promise<T>

// CORS uses this marker to say its request hook only handles OPTIONS preflight. Bun can keep
// ordinary registered routes on its native table and send unmatched OPTIONS requests through the
// normal fetch fallback where the hook still runs.
const BUN_NATIVE_REQUEST_SAFE = Symbol.for("@nifrajs/core/bun-native-request-safe")
const TRUSTED_ORIGINS = Symbol.for("nifra.trustedOrigins")

/**
 * Internal request view. A real Web `Request` already satisfies this shape, so Web/edge runtimes pass
 * their `Request` **directly** (zero wrapper allocation on the hot path - `request` is simply absent and
 * {@link requestOf} returns the source itself). Node's adapter passes a *lazy* source whose `request`
 * getter builds an undici `Request` only when user code reads `c.req`, an onRequest/onResponse hook
 * needs it, or a body helper consumes it - so the common Node request never pays for a `Request` build.
 */
export interface RequestSource {
  readonly method: string
  readonly url: string
  readonly headers: Headers
  /** Optional trailing headers received after the request body completes. */
  readonly trailers?: Readonly<Record<string, string>>
  header?(name: string): string | null
  /** Pre-split pathname/search, when the source already had the origin-form target (the Node lazy
   * sources do) - saves synthesizing an absolute URL only to scan it apart again. */
  readonly urlParts?: UrlParts
  readonly body: ReadableStream<Uint8Array> | null
  arrayBuffer(): Promise<ArrayBuffer>
  json(): Promise<unknown>
  /** Optional runtime-native exact-byte reader (Bun's Request.bytes, when available). */
  bytes?(): Promise<Uint8Array>
  /** Present only when materializing a `Request` is non-trivial (the Node lazy source); for a real
   * `Request` passed as the source it's absent and {@link requestOf} returns the source itself. */
  readonly request?: Request
  /** Optional pre-`Request` reader surface for the transport cap. A source that reads its own
   * transport bytes (the Node lazy source reads the socket) exposes them here so a capped direct
   * read (`c.req.json()`) buffers off the transport instead of routing through the deferred
   * `Request`. `body` must stay the live stream - the cap still guards a chunked body mid-flight. */
  rawBodyReaders?(): RawBodyReaders
}

/** The empty context extension. `NonNullable<unknown>` is `{}` without tripping noBannedTypes. */
type EmptyContext = NonNullable<unknown>

/**
 * Extracts the app's platform `Env` from its context `Ctx`. `server<Env>()` seeds `Ctx` with
 * `{ env: Env }`, so this pulls that back out to type `fetch`/`toFetchHandler`'s `env` argument
 * against the app's declared bindings. Defaults to `unknown` when no env was declared.
 */
type EnvOf<Ctx> = Ctx extends { readonly env: infer E } ? E : unknown

type ContextlessHandler = () => MaybePromise<HandlerResult>

const functionToString = Function.prototype.toString
const CONTEXTLESS_ARROW = /^(?:async\s*)?\(\s*\)\s*(?::[\s\S]*?)?=>/

/** Internal, path-erased runtime context. The typed `Context<Path, S>` is a structural view of this. */
export interface RawContext {
  readonly req: Request
  readonly request: Request
  readonly json: (body: unknown, init?: ResponseInit | number) => Response
  readonly text: (body: string, init?: ResponseInit | number) => Response
  // Writable: the lifecycle replaces each with the validated/coerced value when its schema is
  // declared (handlers still see them `readonly` via the public `Context` interface).
  params: Record<string, string>
  headers: Record<string, string>
  query: unknown
  cookies: Readonly<Record<string, string>>
  body: unknown
  readonly set: ResponseControls
  readonly [CONTEXT_SET]: () => CtxSet | undefined
  /** The last `json()` reply and the value it was built from, for the response-contract lane. */
  readonly jsonReply?: Response | undefined
  readonly jsonBody?: unknown
  readonly [CONTEXT_SEARCH]: string
  readonly [CONTEXT_REQUEST]: Request
  readonly signal: AbortSignal
  readonly budget: RequestBudget
  readonly env: unknown
  readonly clientIp: string | undefined
  readonly waitUntil: (promise: Promise<unknown>) => void
  readonly boundedBody: (maxBytes?: number) => Promise<Uint8Array>
  readonly boundedJson: <T = unknown>(maxBytes?: number) => Promise<T>
}

/** Broad shape so the implementation signature is compatible with both typed overloads. */
type ErasedHandler = (ctx: never) => MaybePromise<HandlerResult>

/** What an `onRequest` hook returns: a reply (a `Response`, or a `status()`/`json()` result that takes
 * the normal response path), a replacement `Request`, or `undefined` to continue. */
export type OnRequestResult = Response | ResponseResult | Request | undefined
type RawOnRequest = (req: Request, platform?: Platform) => MaybePromise<OnRequestResult>
type RawOnResponse = (response: Response, req: Request) => MaybePromise<Response>
type RawOnResponseFinalized = (outcome: ResponseFinalization, req: Request) => MaybePromise<void>

/** A registered WebSocket route and the route chain its handshake runs; matching reuses
 * {@link Router} under the GET verb. */
interface WsEntry {
  readonly handler: WebSocketHandler
  readonly chain: RouteEntry
}

/** Structural view of the socket-peer lookup and per-request idle timeout on the Bun `Server`, so
 * any Bun `Server` (WS or not) satisfies it. */
interface BunPeerServer {
  requestIP(request: Request): { readonly address: string } | null
  timeout(request: Request, seconds: number): void
}

/** Structural view of the Bun `Server` the `fetch` 2nd arg exposes (`upgrade` + the socket peer). */
interface BunUpgradeServer extends BunPeerServer {
  upgrade(request: Request, options?: { data?: BunWsData }): boolean
}

type MountedFetchHandler<Env = unknown> = (
  request: Request,
  platform?: Platform<Env>,
) => MaybePromise<Response>

/** Structural native mount contract. The serving adapter owns the concrete Node request/response
 * types; the kernel only selects a handler after proving that taking this lane cannot skip its
 * global lifecycle. `false` means the capability was unavailable at runtime, so the adapter must
 * retry the ordinary Web mount with the same untouched source. */
type NativeMountHandler = (
  request: unknown,
  response: unknown,
  platform?: Platform,
) => MaybePromise<undefined | false>

interface NativeMountSelection {
  readonly handler: NativeMountHandler
  readonly path: string
  readonly stripPrefix: boolean
}

interface FetchMount<Env = unknown> {
  readonly path: string
  readonly handler: MountedFetchHandler<Env>
  readonly resolveWebSocketUpgrade?: (
    request: Request,
    platform?: Platform<Env>,
  ) => MaybePromise<WebSocketUpgradeOutcome>
  /** Set with the resolver: the runtime the child's WebSocket upgrades need (see `[GET_WS_RUNTIME]`). */
  readonly wsRuntime?: (seen: Set<unknown>) => WsRuntime | null | undefined
  readonly stripPrefix: boolean
  readonly priority: number
  readonly fallbackOn404: boolean
  readonly beforeRoutes: boolean
  readonly order: number
  /** The `authenticate()` stages registered before this mount, which gate it as they gate a route. */
  readonly authStages: readonly RawAuthStage[]
  /** Why this child is not analyzed (`MountOptions.opaque`), checked by reflection. */
  readonly opaque: string | OpaqueMountDeclaration | undefined
  /** The mounted app (`mount()` only), for reflection to tell a composed child from an opaque one. */
  readonly app?: object
  /** Parent request → the stripped copy a handshake check handed this child. On a pass the HTTP
   * dispatch hands over that same copy, which the child's own pass record knows, so its onRequest
   * hooks do not run a second time. */
  wsPassed?: WeakMap<Request, Request>
}

/** A route Bun's table matched, as the dispatcher would have. */
interface MatchedRoute {
  readonly entry: RouteEntry
  readonly params: Record<string, string>
}

type IdleTimeoutSetter = NonNullable<PeerPlatform[typeof PLATFORM_IDLE_TIMEOUT]>

/**
 * The socket peer Bun observed (`undefined` if unknown) and its connection's idle timeout, as a
 * `Platform` for one request. A class, not an object literal: JSC builds a literal holding a getter
 * or a symbol key on a slow path, measured at about 5x the instructions of this instance.
 */
class BunPeerPlatform implements PeerPlatform {
  readonly #server: BunPeerServer
  #resolved = false
  #address: string | undefined
  // Own fields, so the copy a `clientIp` trust declaration makes (`{ ...platform }`) keeps them.
  declare readonly [PLATFORM_IDLE_TIMEOUT]: IdleTimeoutSetter
  declare readonly [PLATFORM_REQUEST]: Request

  constructor(server: BunPeerServer, req: Request, setIdleTimeout: IdleTimeoutSetter) {
    this.#server = server
    this[PLATFORM_IDLE_TIMEOUT] = setIdleTimeout
    this[PLATFORM_REQUEST] = req
  }

  // Bun's requestIP() costs ~0.5 us per call, about 7% of a bare GET's server time. Keep the
  // documented raw-peer c.clientIp behavior, but resolve it lazily: most routes never read c.clientIp,
  // so they should not pay for the socket lookup on every request. A getter also
  // preserves middleware that inspects the platform argument directly and trust-mode routes, which
  // resolve the value in deriveClientIp before the handler runs.
  get clientIp(): string | undefined {
    if (!this.#resolved) {
      this.#resolved = true
      this.#address = this.#server.requestIP(this[PLATFORM_REQUEST])?.address
    }
    return this.#address
  }
}

type BunNativeHandler = (request: Request, server: BunPeerServer) => MaybePromise<Response>
type BunNativeRouteValue = BunNativeHandler | Response
type BunNativeMethodTable = Partial<Record<Method, BunNativeRouteValue>>
// Bun's route table has a slot for each of these; a QUERY entry is ignored and the request falls
// through to the table's fetch, so QUERY routes stay on the portable dispatcher.
const BUN_TABLE_METHODS: readonly Method[] = METHODS.filter((method) => method !== "QUERY")
type BunNativeRoutes = Record<string, BunNativeMethodTable>
type BunRequestWithParams = Request & { readonly params?: Record<string, string> }

/**
 * Whether the portable router gives `other` a request that `route` also matches: the two patterns can
 * match one path, and `other` is the more specific at the first segment where they differ. `route`
 * holds static and `:param` segments only; `other` has a wildcard or a part-literal segment.
 *
 * It errs toward `true`. A segment that is part literal, part parameter is taken to match whatever
 * `route` has in that position.
 */
function outranks(
  other: CatalogRoute["pattern"]["segments"],
  route: CatalogRoute["pattern"]["segments"],
): boolean {
  let ahead = false
  for (let i = 0; i < route.length; i++) {
    const theirs = other[i]
    if (theirs === undefined) return false
    if (theirs.kind === "wildcard") return ahead
    const ours = route[i]!
    if (ours.kind === "static") {
      if (theirs.kind === "static" ? theirs.value !== ours.value : !ahead) return false
    } else if (theirs.kind !== "param") ahead = true
  }
  return ahead && other.length === route.length
}

/** Whether one request can match both patterns: no two static segments differ before either ends
 * in a wildcard, and the lengths agree otherwise. Errs toward `true`. */
function mayShareRequest(
  a: CatalogRoute["pattern"]["segments"],
  b: CatalogRoute["pattern"]["segments"],
): boolean {
  const shared = Math.min(a.length, b.length)
  for (let i = 0; i < shared; i++) {
    const left = a[i]!
    const right = b[i]!
    if (left.kind === "wildcard" || right.kind === "wildcard") return true
    if (left.kind === "static" && right.kind === "static" && left.value !== right.value)
      return false
  }
  return a.length === b.length
}

/**
 * The key Bun's route table holds `path` under. Bun refuses one with a character outside printable
 * ASCII, so such a path is spelled as the portable router matches it: percent-encoded static
 * segments and `:name` parameters. `segments` holds static and `:param` segments only.
 */
function bunTablePath(path: string, segments: readonly RoutePatternSegment[]): string {
  if (!/[^ -~]/.test(path)) return path
  let key = ""
  for (const segment of segments) {
    if (segment.kind === "static") key += `/${segment.value}`
    else if (segment.kind === "param") key += `/:${segment.name}`
  }
  return key
}

const WS_PASS: WebSocketUpgradeOutcome = { kind: "pass" }

const DEFAULT_WS_UPGRADE_TIMEOUT_MS = 10_000
/** Counts `ws()` routes and `mount()`s across every app in this copy of core: the only
 * changes that can make a mounted app take WebSocket upgrades. An app's answer to that question
 * (`mountsTakeUpgrades`) is kept until this moves. */
let wsChanges = 0

/** `app.ws()` (and everything downstream of it) needs the runtime `@nifrajs/core/ws` registers. */
function requireWsRuntime(runtime: WsRuntime | undefined): WsRuntime {
  if (runtime === undefined) {
    throw new FrameworkError(
      "WS_RUNTIME_MISSING",
      "app.ws() needs the WebSocket runtime, which ships as an opt-in plugin so no-WebSocket apps stay lean. Add `.use(websocket())` from `@nifrajs/core/ws` before declaring WS routes.",
    )
  }
  return runtime
}

/** The method `app.sse()` registers: POST when the schema declares a body, which a GET cannot carry. */
type SseMethodOf<S> = S extends { readonly body: StandardSchemaV1 } ? "POST" : "GET"

function requireSseRuntime(runtime: SseRuntime | undefined): SseRuntime {
  if (runtime === undefined) {
    throw new FrameworkError(
      "SSE_RUNTIME_MISSING",
      "app.sse() needs the streaming runtime, which ships as a subpath so non-SSE apps stay lean. Add `.use(streaming())` (from `@nifrajs/core/sse`) at your server setup.",
    )
  }
  return runtime
}

function requireMcpRuntime(runtime: McpRuntime | undefined): McpRuntime {
  if (runtime === undefined) {
    throw new FrameworkError(
      "MCP_RUNTIME_MISSING",
      "MCP declarations ship as an opt-in runtime so ordinary HTTP apps stay lean. Add `.use(mcp())` (from `@nifrajs/core/mcp`) at your server setup.",
    )
  }
  return runtime
}

/** The handler's permitted return type. When the route declares a `response` schema, the return is
 * constrained to the contract's type (a raw `Response`, or a `status(...)` early exit - both are
 * control flow, not the declared payload) - so the implementation can't drift from the declared
 * contract. Without a `response` schema it's unconstrained (`HandlerResult`), exactly as before. */
type ResponseOf<S extends RouteSchema> = S extends { response: infer R extends StandardSchemaV1 }
  ? InferOutput<R> | Response | ResponseResult
  : HandlerResult

/** A typed status result is control flow, not a context extension. */
type StatusResponseOf<T> = T extends StatusResponse<number, unknown> ? T : never

type ContextExtensionPart<T> = T extends object ? T : EmptyContext
type ContextExtensionOf<T> = [Exclude<Awaited<T>, Response | ResponseResult>] extends [never]
  ? EmptyContext
  : ContextExtensionPart<Exclude<Awaited<T>, Response | ResponseResult>>

/** Keep concrete lifecycle return values for route inference, but don't let an untyped hook widen every route to unknown. */
type HookOutputOf<T> = unknown extends Awaited<T> ? never : Exclude<Awaited<T>, void>

type ReturnOfHookField<M, K extends PropertyKey> = M extends {
  readonly [P in K]?: infer F
}
  ? F extends (...args: never[]) => infer R
    ? HookOutputOf<R>
    : never
  : never

type MiddlewareOutputOf<M> =
  | ReturnOfHookField<M, "beforeHandle">
  | ReturnOfHookField<M, "afterHandle">
  | ReturnOfHookField<M, "onError">
  | ReturnOfHookField<M, "around">

/**
 * Public handler shape: context typed from the path, the (optional) schema, and
 * any accumulated middleware context `Ctx` (from `derive`/`decorate`).
 */
export type Handler<
  Path extends string,
  S extends RouteSchema = RouteSchema,
  Ctx = EmptyContext,
> = (ctx: Context<Path, S> & Ctx) => MaybePromise<ResponseOf<S>>

// Route/option/descriptor + middleware-bundle types now live in `./server-types.ts`; re-exported so
// existing importers keep resolving them from the server module.
export type {
  AdmissionController,
  AdmissionDecision,
  DeclaredMountRoute,
  FetchHandler,
  ListenTlsOptions,
  McpPromptDescriptor,
  McpResourceDescriptor,
  Middleware,
  MountableApp,
  MountFetchOptions,
  MountOptions,
  OpaqueMountDeclaration,
  PromptArgument,
  PromptMessage,
  ResponseFinalization,
  RouteDescriptor,
  RunningServer,
  ServerOptions,
  StopHook,
  StopOptions,
  ToolAnnotations,
}

// A plugin operates over arbitrary Server shapes; `any` here is the standard framework escape hatch
// (the precise threading happens at the `use` call site, which is generic over the *concrete* `this`).
// biome-ignore lint/suspicious/noExplicitAny: plugins are generic over any Server's Registry/Context
export type AnyServer = Server<any, any, any>

// Plugin definers + their types now live in `./plugin.ts`; re-exported here so `.use()` callers and
// existing importers keep resolving them from the server module.
export {
  type ContextPlugin,
  type DefinePluginResult,
  defineContextPlugin,
  defineIdentityPlugin,
  definePlugin,
  defineRouterPlugin,
  type MethodRoutesPlugin,
  type NifraPlugin,
  type PluginTypeCollapsed,
  type WithMethodRoutes,
} from "./plugin.ts"
export type { IdentityPlugin }

const BODY_RESPONSE = (response: Response | ResponseResult): Response | ResponseResult => response
const BODY_ERROR = (error: unknown): Promise<never> => Promise.reject(error)
const DEFAULT_DRAIN_MS = 10_000
const DRAIN_POLL_MS = 10
const STOP_HOOK_TIMEOUT_MS = 5_000
/** Bun's own `idleTimeout` when `listen()` is given none. */
const BUN_IDLE_TIMEOUT_SEC = 10

/** Same-origin check for a WebSocket handshake (CSWSH default). {@link isSameOriginRequest} is the one
 * owner, shared with the server-function mount in `@nifrajs/web` - the two used to answer differently
 * for the same request, so a browser that could open a socket was told its POST was cross-origin. */
const wsSameOrigin = isSameOriginRequest

// `jsonError`, `urlPartsOf`, `pathnameOf` moved to `./http.ts` (a dependency-free leaf shared with the
// opt-in request lanes); re-exported so existing importers keep resolving from here.
export { pathnameOf, urlPartsOf } from "./http.ts"
/** The 422 as plain data - the shape every lane's response wrapper takes, so a rejected body costs
 * what an accepted one costs: on Node it is written straight to the socket with a `content-length`
 * instead of being built as a `Response` and drained back out. */
export { plainValidationError } from "./validation.ts"
// Query-string + urlencoded-form parsing now lives in `./query.ts`; re-exported so existing
// importers keep resolving `searchOf`/`queryObjectOf`/`QueryValue` from here.
export { type QueryValue, queryObjectOf, searchOf }

// Outside the printable ASCII a parsed path keeps as written: a control, space, `"`, `#`, `<`, `>`,
// `\`, `^`, `` ` ``, `{`, `}`, or past ASCII (U+FFFD, an invalid escape, included). Bun's table reads
// a raw `#` and what follows as path, where the parsed URL ends the path there.
const UNROUTED_CHAR = /[^!$%&'()*+,\-./0-9:;=?@A-Z[\]_a-z|~]/

/**
 * A param value Bun's native route table matched but the portable router must decide: an invalid
 * escape, or a piece of path Bun matched raw while its own parsed URL says otherwise - a `.` / `..`
 * segment (Bun hands `%2e` over decoded), a backslash, which the parsed URL reads as `/`, a `#`,
 * where the parsed URL's path ends (`/a/..#/b` is `/`), or a character the parsed URL
 * percent-encodes (`/t/<b>` is `/t/%3Cb%3E`, which a static route for that text matches). The value
 * is decoded, so a raw `<` and a sent `%3C` look alike; both are re-routed.
 */
const unroutedParam = (value: string | undefined): boolean =>
  value !== undefined && (value === "." || value === ".." || UNROUTED_CHAR.test(value))

/** Native query-schema routes can pass this search substring into RequestContext directly instead of
 * building both pathname and search with the portable URL helper. Keep fragment handling identical
 * to `urlPartsOf`; in-process Requests can retain a fragment even though network request targets do not. */
function searchOfNativeRequest(url: string): string {
  const question = url.indexOf("?", 8)
  if (question < 0) return ""
  const fragment = url.indexOf("#", 8)
  return fragment < 0
    ? url.slice(question)
    : question > fragment
      ? ""
      : url.slice(question, fragment)
}

function hasUnroutedParam(params: Record<string, string>): boolean {
  for (const key in params) {
    if (unroutedParam(params[key])) return true
  }
  return false
}

/**
 * Deno's server builds `Request.url` from the Host and target as received, without normalizing the
 * target first. Bun, workerd, and `new Request()` parse it before core sees it.
 */
const rawRequestTargets = typeof (globalThis as { Deno?: unknown }).Deno !== "undefined"

/**
 * Bun parses the target only when it can read the Host. Otherwise `Request.url` is the target as sent:
 * relative for a Host with a space or a byte past ASCII or for no Host at all, the raw authority
 * for a port past 65535, and `new URL(req.url)` throws in the app. So Bun is held to the Host check
 * Deno runs.
 */
const unparsedBunTargets = typeof Bun !== "undefined"

/**
 * `req` as Bun or workerd would have delivered it: the same request, its URL resolved as they parse it.
 * `undefined` when the `Request` constructor refuses what the wire carried - a TRACE, CONNECT or TRACK,
 * a lower-case `get` with a body - which {@link resolvedSource} routes instead.
 */
function withResolvedTarget(req: Request, url: string): Request | undefined {
  let rebuilt: Request
  try {
    rebuilt = new Request(url, req)
  } catch {
    return undefined
  }
  // The same body, so the same framing: a runtime still delimited it.
  if (hasTrustedBodyFraming(req)) markTrustedBodyFraming(rebuilt)
  carryToCopy(req, rebuilt)
  return rebuilt
}

/**
 * A request no `Request` can be rebuilt from, as a source carrying its resolved URL: it is routed on that
 * URL and gets the 404 or 405 the other runtimes give, where rebuilding it threw out of `fetch`. A
 * handler that reads `c.req` gets the request as Deno delivered it.
 */
function resolvedSource(req: Request, url: string): RequestSource {
  const source: RequestSource = {
    method: req.method,
    url,
    get headers() {
      return req.headers
    },
    header: (name) => headerOf(req, name),
    get body() {
      return req.body
    },
    arrayBuffer: () => req.arrayBuffer(),
    json: () => req.json(),
    bytes: () => req.bytes(),
    request: req,
  }
  if (hasTrustedBodyFraming(req)) markTrustedBodyFraming(source)
  return source
}

/**
 * The target each request {@link resolvedSource} routes was resolved to; made by the first one. A mount
 * is handed that request itself, so the app it reaches routes this target, as it routes the rebuilt
 * copy of any other request: left to `req.url`, a mounted app without `normalizeTarget` matched the
 * dot segments raw.
 */
let resolvedTargets: WeakMap<Request, string> | undefined

// A Host as RFC 9110 allows it: a reg-name or an IP literal, then an optional port. Deno builds
// `Request.url` by appending the target to the Host as received, so `Host: x/admin#` turned a
// request for `/public` into one for `/admin`. Node refuses such a Host before routing; so does this.
const HOST_AUTHORITY = /^(?:\[[0-9a-f:.%]+\]|[\w.-]+)(?::(\d{1,5}))?$/i

// Clients repeat one Host on every request; comparing to the last valid one is ~7x cheaper than the regex.
// `null` until one passes, so an empty Host is never taken as the cached one.
let lastValidHost: string | null = null

// A port past 65535, or an IPv6 literal no URL parser takes (`[1:2]`), is refused as Node refuses it:
// no URL can be built on either, so resolving a dot segment against one threw out of `fetch`.
const invalidHost = (host: string): boolean => {
  if (host === lastValidHost) return false
  const authority = HOST_AUTHORITY.exec(host)
  if (authority === null) return true
  if (authority[1] !== undefined && Number(authority[1]) > 65_535) return true
  if (host.charCodeAt(0) === 91 /* [ */ && !URL.canParse(`http://${host}/`)) return true
  lastValidHost = host
  return false
}

/**
 * What a request is routed on in place of `req.url`, before anything reads it: `true` refuses its
 * Host (400), a URL replaces the target, `false` keeps it. Deno hands the target over as sent, so
 * its dot segments are resolved; so does Bun when HTTP/1.0 leaves the Host out, and its route table
 * matched `/files/..` raw. Such a request is served as `localhost`, as Node and Deno serve it.
 * `headerOf`, not `req.headers`: on Deno it reads Host only when `validateHost` is set, and dot
 * segments are resolved only when `normalizeTarget` is. On Bun only a target that needs resolving
 * is checked unless `validateHost` is set.
 */
const requestTarget = (
  req: Request,
  validateHost: boolean,
  normalizeTarget: boolean,
): string | boolean => {
  if (rawRequestTargets) {
    const host = validateHost ? headerOf(req, "host") : null
    if (host !== null && invalidHost(host)) return true
    if (!normalizeTarget || !needsResolving(req.url)) return false
    // Deno can preserve an unparseable absolute URL when Host is malformed. Do not route its
    // unresolved dot segments through the raw-target fallback.
    if (!URL.canParse(req.url, "http://localhost")) return true
    return resolveDotSegments(req.url)
  }
  if (!(unparsedBunTargets && (validateHost || needsResolving(req.url)))) return false
  const host = headerOf(req, "host")
  if (host !== null && invalidHost(host)) {
    // Bun served it anyway: it could not read the Host, so it left the target unparsed, or it
    // built the URL on it - sent twice (joined with ", ", the URL on the first; RFC 9112 section
    // 3.2 answers 400), percent-encoded (%61.example routed as a.example), or with a
    // sub-delimiter (a!b). A request built in process keeps the URL its caller built, unless Bun
    // would have built it so.
    const routed = URL.parse(req.url)?.host
    return routed === undefined || URL.parse(`//${host.split(", ")[0]}`, req.url)?.host === routed
  }
  // A request built in process carries an absolute URL whatever its headers say.
  return (
    host === null &&
    req.url.charCodeAt(0) === 47 /* / */ &&
    resolveDotSegments(`http://localhost${req.url}`)
  )
}

function normalizeMountPrefix(path: string): string {
  if (!path.startsWith("/") || path.includes("?") || path.includes("#")) {
    throw new TypeError("mountFetch path must be an absolute pathname without a query or hash")
  }
  const withoutWildcard = path.endsWith("/*") ? path.slice(0, -2) : path
  if (withoutWildcard.includes("*") || withoutWildcard.includes(":")) {
    throw new TypeError("mountFetch path must be a literal prefix, optionally ending in /*")
  }
  if (withoutWildcard.length === 0) return "/"
  return withoutWildcard.length > 1 && withoutWildcard.endsWith("/")
    ? withoutWildcard.slice(0, -1)
    : withoutWildcard
}

function underMountPrefix(pathname: string, prefix: string): boolean {
  return prefix === "/" || pathname === prefix || pathname.startsWith(`${prefix}/`)
}

function mountPriorityOf(priority: number | undefined): number {
  if (priority === undefined) return 0
  if (!Number.isSafeInteger(priority)) {
    throw new TypeError("mount priority must be a safe integer")
  }
  return priority
}

function compareMounts<Env>(a: FetchMount<Env>, b: FetchMount<Env>): number {
  return b.priority - a.priority || b.path.length - a.path.length || a.order - b.order
}

/** Rebase a mounted request's path without losing the authentication mark used by child caches, or
 * its request locals. */
function stripMountPrefix(request: Request, prefix: string): Request {
  if (prefix === "/") return request
  const url = new URL(request.url)
  const rest = url.pathname.slice(prefix.length)
  url.pathname = rest === "" ? "/" : rest
  const childRequest = new Request(url.href, request)
  if (isAuthenticatedRequest(request)) markAuthenticatedRequest(childRequest)
  carryToCopy(request, childRequest)
  return childRequest
}

/** `ctx.set` carrying the lazy backings (`_headers`, `_cookies`) so `toResponse` can skip allocating
 * anything when no handler touched `c.set.*`. Server-internal. */
export type CtxSet = ResponseControls & {
  _headers?: Record<string, string>
  /** Accumulated `Set-Cookie` values - a list, since a `Record` would collapse multiple cookies. */
  _cookies?: string[]
}

function responseSet(ctx: RawContext): CtxSet {
  return ctx[CONTEXT_SET]() ?? EMPTY_RESPONSE_CONTROLS
}

type Finalize<T> = (result: unknown, set: CtxSet, ctx: RawContext) => T
type Wrap<T> = (response: Response | ResponseResult) => T

/** A fused route's handler, hook arrays, error hooks and decorations, which never change after the
 * route is built. The route's shared stage chain reads them per request, so routes whose hooks differ
 * still share one chain. */
interface FusedHooks {
  readonly handler: InternalHandler
  readonly derives: readonly RawDerive[]
  readonly befores: readonly RawBeforeHandle[]
  readonly afters: readonly RawAfterHandle[]
  readonly errors: readonly RawErrorHandler[]
  readonly decorations: Record<PropertyKey, unknown> | undefined
}

interface FusedValidationStage {
  readonly schema: StandardSchemaV1
  readonly kind: "headers" | "cookies" | "params" | "query"
  readonly headerNames?: readonly string[] | undefined
}

type FusedValidationFields = {
  headers: unknown
  cookies: unknown
  params: unknown
  query: unknown
}

/** Compile the non-body validation stages in the same order as the route program. The selected
 * fused lane runs this only for routes whose recovery behavior is the ordinary 422 response. */
function compileFusedValidationStages(
  schema: RouteSchema | undefined,
): readonly FusedValidationStage[] {
  if (schema === undefined) return []
  const stages: FusedValidationStage[] = []
  if (schema.headers !== undefined) {
    stages.push({
      schema: schema.headers,
      kind: "headers",
      headerNames: declaredHeaderNames(schema.headers),
    })
  }
  if (schema.cookies !== undefined) {
    stages.push({ schema: schema.cookies, kind: "cookies" })
  }
  if (schema.params !== undefined) {
    stages.push({ schema: schema.params, kind: "params" })
  }
  if (schema.query !== undefined) {
    stages.push({ schema: schema.query, kind: "query" })
  }
  return stages
}

/** Run a registration-compiled input sequence without allocating a lifecycle-program continuation
 * for each synchronous schema. Only an asynchronous validator creates a Promise continuation. */
function runFusedValidationStages<T>(
  stages: readonly FusedValidationStage[],
  source: RequestSource,
  ctx: RawContext,
  wrapResponse: Wrap<T>,
  onError: (error: unknown) => MaybePromise<T>,
  next: () => MaybePromise<T>,
  startIndex = 0,
): MaybePromise<T> {
  if (stages.length === 0) return next()
  const validationContext: FusedValidationFields = ctx
  for (let index = startIndex; index < stages.length; index++) {
    const stage = stages[index]!
    let validation: StandardResult<unknown> | Promise<StandardResult<unknown>>
    try {
      const input =
        stage.kind === "headers"
          ? stage.headerNames === undefined
            ? headerObjectOf(source.headers)
            : declaredHeaders(source.headers, stage.headerNames)
          : stage.kind === "cookies"
            ? ctx.cookies
            : stage.kind === "params"
              ? ctx.params
              : queryObjectOf(ctx[CONTEXT_SEARCH])
      validation = stage.schema["~standard"].validate(input)
    } catch (error) {
      return onError(error)
    }
    if (validation instanceof Promise) {
      return validation.then((result) => {
        if (result.issues !== undefined) return wrapResponse(plainValidationError(result.issues))
        try {
          validationContext[stage.kind] = result.value
        } catch (error) {
          return onError(error)
        }
        return runFusedValidationStages(stages, source, ctx, wrapResponse, onError, next, index + 1)
      }, onError)
    }
    if (validation.issues !== undefined)
      return wrapResponse(plainValidationError(validation.issues))
    try {
      validationContext[stage.kind] = validation.value
    } catch (error) {
      return onError(error)
    }
  }
  return next()
}

/** What a fused lifecycle route runs for its hook shape on the Web lane: the first derive, or the
 * handler when the shape has no hooks before it. */
type FusedWebStart = (ctx: RawContext, route: FusedHooks, index: number) => MaybePromise<Response>

/** The same chain for the Node-direct lane, finalizing through the caller's `finalize`. */
type FusedNodeStart = <T>(
  ctx: RawContext,
  route: FusedHooks,
  finalize: Finalize<T>,
  wrapResponse: Wrap<T>,
  index: number,
) => MaybePromise<T>

/** The error hooks of the many fused routes that have none, shared so each does not allocate its own. */
const NO_ERROR_HOOKS: readonly RawErrorHandler[] = []

const WEB_STAGES = new WeakMap<object, Map<number, FusedWebStart>>()
const NODE_STAGES = new WeakMap<object, Map<number, FusedNodeStart>>()

/** How many hooks a phase runs, as the chain tells them apart: none, one, or several. */
type HookCount = 0 | 1 | 2

const hookCount = (hooks: readonly object[]): HookCount =>
  hooks.length > 1 ? 2 : (hooks.length as 0 | 1)

/**
 * The fused stage chain of a hook shape, built once per server and handed to every route with the same
 * number of derive, before and after hooks (none, one or several of each). The chain reads a route's
 * hooks and handler from the `FusedHooks` it is called with, so sharing it changes no answer.
 */
function sharedStages<T>(
  cache: WeakMap<object, Map<number, T>>,
  owner: object,
  route: FusedHooks,
  build: (derives: HookCount, befores: HookCount, afters: HookCount) => T,
): T {
  const derives = hookCount(route.derives)
  const befores = hookCount(route.befores)
  const afters = hookCount(route.afters)
  const key = derives * 9 + befores * 3 + afters
  let chains = cache.get(owner)
  if (chains === undefined) {
    chains = new Map()
    cache.set(owner, chains)
  }
  let stages = chains.get(key)
  if (stages === undefined) {
    stages = build(derives, befores, afters)
    chains.set(key, stages)
  }
  return stages
}

function isContextlessNoArgArrow(handler: (context: never) => unknown): boolean {
  if (handler.length !== 0) return false
  try {
    return CONTEXTLESS_ARROW.test(functionToString.call(handler))
  } catch {
    return false
  }
}

/** `major.minor` of a full version literal - patch releases never change the typed surface. */
type FeatureVersionOf<V extends string> = V extends `${infer Major}.${infer Minor}.${string}`
  ? `${Major}.${Minor}`
  : V

/**
 * The feature version of the `@nifrajs/core` copy that declared these types, derived from the single
 * `VERSION` literal (type-only import - erased, so no runtime cycle with the package root).
 */
export type NifraFeatureVersion = FeatureVersionOf<Version>

/**
 * The Web lanes' `wrapResponse` input, as a `Response`. A plain-data carrier ({@link plainError},
 * `status(...)`) is rendered on the ordinary JSON lane rather than through its own `toResponse`, so
 * it picks up the same prebuilt init a handler's plain return uses. `EMPTY_RESPONSE_CONTROLS` because
 * these renders happen where no request context exists - before routing, or after it was abandoned.
 */
const webResponseOf = (result: Response | ResponseResult): Response =>
  result instanceof Response ? result : toResponse(result, EMPTY_RESPONSE_CONTROLS)

/** Which requests a scoped (group/merged) hook runs for, judged from the request the hook sees. */
type HookScope = (req: { readonly method: string; readonly url: string }) => boolean

/** A `group(prefix)` hook's scope: every request whose path is the prefix or lies under it - served,
 * 404, 405, or preflight alike (Hono's `use("/api/*")` reach). The router matches static segments
 * byte-exactly and case-sensitively, with the same path scanner used here, so no spelling a group
 * route answers to can fall outside this test. */
const underPrefix = (prefix: string): HookScope => {
  const nested = `${prefix}/`
  return (req) => {
    const path = pathnameOf(req.url)
    return path === prefix || path.startsWith(nested)
  }
}

/** A merged server's hook scope: exactly the routes MERGED, snapshotted into a dedicated matcher so
 * the guard never reflects whatever the source's own catalog grows into afterwards. An `OPTIONS`
 * request to a path they serve is in scope too: a CORS preflight names the path, not a route, and
 * the group's `cors()` is the only hook that can answer it. */
const servedBy = (routes: readonly CatalogRoute[]): HookScope => {
  const scope = new RouteCatalog()
  scope.addBatch(routes)
  return (req) => {
    const match = scope.find(req.method, pathnameOf(req.url))
    return match.found || (req.method === "OPTIONS" && match.reason === "method-not-allowed")
  }
}

type AdoptedHook = ((first: never, second: never) => unknown) | undefined

/** Gate adopted hooks to `inScope` (`undefined`: adopt them unchanged). The request is a request
 * hook's first argument (`reqAt` 0) and every response-side hook's second; out of scope a hook
 * declines, except a Web response hook, which must hand the response on (`passFirst`). An
 * `undefined` slot marks an unpaired Node twin, position-aligned with its Web list, and stays
 * `undefined` - wrapping it would fabricate a twin that never existed. */
const scopeHooks = <H extends AdoptedHook>(
  hooks: readonly H[],
  inScope: HookScope | undefined,
  reqAt: 0 | 1,
  passFirst?: true,
): readonly H[] =>
  inScope === undefined
    ? hooks
    : hooks.map((hook) =>
        hook === undefined
          ? hook
          : (((first: never, second: never) =>
              inScope(reqAt === 0 ? first : second)
                ? hook(first, second)
                : passFirst && first) as H),
      )

/** A `group()` prefix: `/`-led segments of RFC 3986 `pchar` minus `%` and `:`, none of them `.` or
 * `..`. That is text the router compares byte-for-byte as static, so a prefix can never smuggle a
 * param, a wildcard, or an escape, and never spells a path (dot or empty segment, trailing slash)
 * that no normalized client URL reaches. Segments are delimited by a `/` the class excludes, so the
 * match is linear. */
const GROUP_PREFIX = /^(?:\/(?!\.\.?(?:\/|$))[\w.~!$&'()+,;=@-]+)+$/

/** The order-scoped chain a group scope inherits - copied, so what the group adds stays its own. */
const GROUP_CHAIN = [
  "derives",
  "authStages",
  "beforeHandleHooks",
  "afterHandleHooks",
  "onErrorHooks",
  "aroundHooks",
  "activeAssurance",
  // Inherited so a group route computes `authenticated` (idempotency principal scoping) exactly as a
  // parent route would; only the evidence the group adds is folded at adoption.
  "globalAssurance",
  "capabilityInterceptors",
  "capabilityObservers",
] as const

/** Installed runtimes: a group scope inherits them, and adoption hoists a source's into a server that
 * has none, so composing servers cannot silently disable a safety lane. */
const SERVER_RUNTIMES = [
  "responseContractRuntime",
  "idempotencyRuntime",
  "effectLedgerRuntime",
  "mcpRuntime",
  "nodeOutcomeRuntime",
  "sseRuntime",
  "wsRuntime",
] as const

// Stable module-level finalizers so `fetch`/`resolveNode` allocate no per-request closures.
const IDENTITY_RESPONSE = (response: Response | ResponseResult): Response => webResponseOf(response)
const RESPONSE_TIMEOUT = (): Response => jsonError(503, "request_timeout")
const REQUEST_HOOK_TIMEOUT = Symbol("nifra.requestHookTimeout")

interface HookDeadline {
  /** The app that set it: a request can pass through several. */
  readonly owner: object
  readonly at: number
  readonly controller: AbortController
}

function hookDeadlineExpired(deadline: HookDeadline | undefined): boolean {
  if (deadline === undefined || Date.now() < deadline.at) return false
  deadline.controller.abort()
  return true
}

const HOOK_EXPIRY = Symbol()

type HookRequest = Request & {
  [HOOK_EXPIRY]?: {
    readonly deadline: HookDeadline
    /** Deadlines of the apps that forwarded this request here. */
    readonly outer: readonly HookDeadline[] | undefined
    signal?: AbortSignal
  }
}

/** The request's own signal joined with the hook deadlines, composed only when something reads it. */
function readHookSignal(this: HookRequest): AbortSignal {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only `attachHookSignal` installs this getter, after setting the state.
  const state = this[HOOK_EXPIRY] as NonNullable<HookRequest[typeof HOOK_EXPIRY]>
  if (state.signal !== undefined) return state.signal
  const signals = [
    // The prototype's getter, so a request served twice does not chain its earlier deadline.
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every Request class declares `signal` on its prototype.
    Reflect.get(Object.getPrototypeOf(this), "signal", this) as AbortSignal,
    state.deadline.controller.signal,
  ]
  if (state.outer !== undefined)
    for (const outer of state.outer) signals.push(outer.controller.signal)
  state.signal = AbortSignal.any(signals)
  return state.signal
}

/**
 * Put the deadline on `request.signal` itself. A copy would lose what a runtime keys on the object it
 * delivered (Bun's `requestIP`, `timeout` and `upgrade`).
 */
function attachHookSignal(request: HookRequest, deadline: HookDeadline): void {
  const previous = request[HOOK_EXPIRY]
  // Another app's live deadline still applies. An expired one, or this app's own, is from an
  // exchange that is over.
  const outer =
    previous &&
    [...(previous.outer ?? []), previous.deadline].filter(
      (other) => other.owner !== deadline.owner && !other.controller.signal.aborted,
    )
  request[HOOK_EXPIRY] = { deadline, outer }
  Object.defineProperty(request, "signal", { configurable: true, get: readHookSignal })
}

function replaceHookRequest(
  replacement: Request,
  seen: Request,
  original: Request,
  initial: RequestSource,
  deadline: HookDeadline | undefined,
  responseRequests: WeakMap<Request, Request>,
): RequestSource {
  // Restoring the original reuses the source that already owns its body.
  let current = initial
  if (replacement !== original && replacement !== requestOf(initial)) {
    recordRequestReplacement(replacement, seen)
    if (deadline !== undefined) attachHookSignal(replacement, deadline)
    current = replacement
  }
  const next = requestOf(current)
  if (next === original) responseRequests.delete(original)
  else responseRequests.set(original, next)
  return current
}

/** An `onRequest` hook's answer, held to the single-use check a handler's result gets. */
function earlyAnswer<T>(
  answer: Response | ResponseResult,
  wrapResponse: (response: Response | ResponseResult) => T,
): T {
  return answer instanceof Response && !claimHandedOver(answer)
    ? wrapResponse(plainError(500, "internal_error"))
    : wrapResponse(answer)
}

// The unused-order-scoped-hook audit (recorder, seal check, stack capture, message) is a dev-time
// diagnostic. Every guard below keeps the INLINE literal `process.env.NODE_ENV !== "production"` at the
// branch - never a shared const holding the folded boolean - because a bundler's `process.env.NODE_ENV`
// define only dead-code-eliminates the audit when the literal appears at the `if`; Bun does not
// propagate a module const's value into the branch. Every real production bundler (vite/esbuild/webpack/
// next, `bun build --production`) injects that define, turning each guard into `hookAuditRuntime &&
// false`, which folds away - dropping the whole audit and restoring the bare kernel size.
//
// `hookAuditRuntime` is the one shared flag: `typeof globalThis.Deno === "undefined"`. Deno ships a
// node-compat `process`, so `typeof process` does NOT gate it out there, yet reading `process.env`
// throws `NotCapable` without `--allow-env`. The flag short-circuits before the env read on Deno (audit
// off) while a production define still folds `<flag> && false` to `false` on every other runtime.
// It must live in this module: imported from another, Bun leaves `<flag>,` at every folded guard.
const hookAuditRuntime = typeof (globalThis as { Deno?: unknown }).Deno === "undefined"

// This module's own path, captured once from a sentinel stack. Every internal frame of an
// order-scoped hook push (the public method, its `use()`-bundle dispatcher, the recorder) lives here,
// so `captureCallerSite` skips anything starting with it and lands on the user's calling frame.
const SERVER_MODULE_PATH = /* @__PURE__ */ ((): string | undefined => {
  const frame = new Error().stack?.split("\n")[1]
  return frame?.match(/\(?([^()\s]+):\d+:\d+\)?\s*$/)?.[1]
})()

/** One `file:line:col` frame for the caller of an order-scoped hook method or a route registration,
 * for the unused-hook report and route provenance. Only ever called behind a development guard that
 * also requires the feature to be on, so the `Error` (the sole non-trivial cost) is never constructed
 * otherwise. */
const captureCallerSite = (): string | undefined => {
  const stack = new Error().stack
  if (stack === undefined) return undefined
  for (const line of stack.split("\n").slice(1)) {
    const frame = line.match(/\(?([^()\s]+:\d+:\d+)\)?\s*$/)?.[1]
    if (frame === undefined) continue
    if (SERVER_MODULE_PATH !== undefined && frame.startsWith(`${SERVER_MODULE_PATH}:`)) continue
    return frame
  }
  return undefined
}

/** Per-server bookkeeping for the unused-order-scoped-hook audit. Deliberately NOT `Server` fields or
 * methods: those emit class members (a field declaration, a method shell) that a bundler cannot remove
 * even after their bodies fold away. Held here in a module WeakMap and reached only through the
 * functions below, every call guarded by `process.env.NODE_ENV !== "production"`, so a production define
 * folds the guards away, leaves this map and these functions unreferenced, and the bundler eliminates
 * the whole audit - restoring the bare kernel size. */
interface HookAuditState {
  readonly policy: "warn" | "error" | "off"
  readonly hasCustomLogger: boolean
  readonly sites: {
    readonly kind: string
    /** Routes that captured the chain so far: merged routes excluded, they keep their own. -1 once a
     * mount captured it, which no route count matches. */
    routesAtPush: number
    readonly mergedAtPush: number
    readonly site: string | undefined
  }[]
  /** Registration-time plugins installed after routes they would have covered. */
  readonly lateInstalls: {
    readonly plugin: string
    readonly site: string | undefined
    readonly routes: readonly string[]
  }[]
  /** Routes adopted by `merge()`, which keep the chain of the server that declared them. */
  merged: number
  checked: boolean
}
const hookAudit = /* @__PURE__ */ new WeakMap<object, HookAuditState>()
// Audits begun and not yet sealed. Zero outside development, so a request tests it before the
// NODE_ENV literal and never reads `process.env` (a native call of ~130 ns on Node).
let unsealedHookAudits = 0

/** Whether `from` reaches `target` through mounts that keep the path and take a request under `path`.
 * Module-level, not a `Server` method, so a production bundle drops it with its dev-only caller. */
function mountLeadsBack(
  from: unknown,
  target: unknown,
  path: string,
  mountsOf: (server: Server) => readonly FetchMount[],
  seen: Set<unknown>,
): boolean {
  if (from === target) return true
  if (!(from instanceof Server) || seen.has(from)) return false
  seen.add(from)
  const under = (prefix: string): string => (prefix === "/" ? "/" : `${prefix}/`)
  return mountsOf(from).some(
    (mount) =>
      !mount.stripPrefix &&
      (under(path).startsWith(under(mount.path)) || under(mount.path).startsWith(under(path))) &&
      mountLeadsBack(mount.app, target, path, mountsOf, seen),
  )
}

/** Set by `@nifrajs/web`'s `createWebApp` on its app once the page routes are declared. */
const PAGES_DECLARED = /* @__PURE__ */ Symbol.for("nifra.web.pagesDeclared")

/** Start tracking one server's order-scoped hook pushes (once, from the constructor). */
const beginHookAudit = (
  key: object,
  policy: "warn" | "error" | "off",
  hasCustomLogger: boolean,
): void => {
  unsealedHookAudits++
  hookAudit.set(key, {
    policy,
    hasCustomLogger,
    sites: [],
    lateInstalls: [],
    merged: 0,
    checked: false,
  })
}

/** Record one order-scoped hook push: the route count at that moment (so `routesAtPush === total` at
 * seal means no route was declared after it) and the caller's frame. Hooks a WebSocket handshake runs
 * count sockets as routes; `around` and `afterHandle` wrap a response, so they count HTTP routes only. */
const recordScopedHook = (key: object, routesAtPush: number, kind: string): void => {
  // Not a dead hook when routes follow it, but every page already copied its chain without it.
  if (PAGES_DECLARED in key) {
    const site = captureCallerSite()
    throw new FrameworkError(
      "HOOK_AFTER_PAGES",
      `${kind}()${site === undefined ? "" : ` at ${site}`} was added after createWebApp declared the page routes, so no page runs it: each route keeps the order-scoped hooks that existed when it was declared. Apply it in createWebApp({ use: (app) => ... }) to cover the pages, or inside app.group(prefix, ...) to scope it to the routes declared there.`,
    )
  }
  const state = hookAudit.get(key)
  if (state === undefined || state.policy === "off") return
  state.sites.push({
    kind,
    routesAtPush: routesAtPush - state.merged,
    mergedAtPush: state.merged,
    site: captureCallerSite(),
  })
}

/** `next(value)` now, or once `value` settles. */
const thenMaybe = <T, U>(
  value: MaybePromise<T>,
  next: (value: T) => MaybePromise<U>,
): MaybePromise<U> => (value instanceof Promise ? value.then(next) : next(value))

/** A mount registered after an `authenticate()` stage runs it, so the stage covers something. */
const noteAuthenticatedMount = (key: object): void => {
  const state = hookAudit.get(key)
  if (state === undefined) return
  for (const site of state.sites) if (site.kind === "authenticate") site.routesAtPush = -1
}

/** Count routes a `merge()` adopted: they never run this server's order-scoped hooks, so a hook
 * followed only by merges covers nothing. */
const noteMergedRoutes = (key: object, count: number): void => {
  const state = hookAudit.get(key)
  if (state !== undefined) state.merged += count
}

/** Record a `merge()` whose server authenticates none of its routes while this server's order-scoped
 * auth - `authenticate()` stages, or `authenticated` evidence scoped to subsequent routes - would
 * cover some of them. A server that authenticates any of its own routes chose its own auth, so its
 * unauthenticated routes are taken as public on purpose. `nifra check` reports what this records. */
const noteMergeAuthGap = (
  target: object,
  authStages: readonly RawAuthStage[],
  active: readonly AssuranceDeclaration[],
  routes: readonly CatalogRoute[],
  sourceGlobal: readonly AssuranceDeclaration[],
): void => {
  const parentAuth = active.filter((item) => item.id === NIFRA_ASSURANCE_IDS.AUTHENTICATED)
  if (authStages.length === 0 && parentAuth.length === 0) return
  const authenticates = (route: CatalogRoute): boolean =>
    route.assurance.some((item) => item.id === NIFRA_ASSURANCE_IDS.AUTHENTICATED) ||
    assuranceEvidenceFor(sourceGlobal, route.method, route.path).some(
      (item) => item.id === NIFRA_ASSURANCE_IDS.AUTHENTICATED,
    )
  if (routes.some(authenticates)) return
  const covered = routes.filter(
    (route) =>
      authStages.length > 0 ||
      assuranceEvidenceFor(parentAuth, route.method, route.path).length > 0,
  )
  if (covered.length === 0) return
  tagMergeAuthGap(target, {
    site: captureCallerSite(),
    auth: [
      ...authStages.map((stage) => `authenticate(${stage.id})`),
      ...new Set(parentAuth.map((item) => item.source)),
    ],
    routes: covered.map((route) => `${route.method} ${route.path}`),
  })
}

/** Record a registration-time plugin (`responseContract()`, `effectLedger()`) installed after routes
 * it would have covered, named as `METHOD /path`. Reported with the dead hooks at seal. */
const recordLateInstall = (key: object, plugin: string, routes: readonly string[]): void => {
  const state = hookAudit.get(key)
  if (state === undefined || state.policy === "off" || routes.length === 0) return
  state.lateInstalls.push({ plugin, site: captureCallerSite(), routes })
}

/** Hook provenance for an adoption (dev only, see `internal/hook-origins.ts`): which scope each
 * wrapper just appended to a hook list gates its hook by. `pairs` holds each source list with the target list it
 * was appended to, read right after the append so the wrappers are the target list's tail. */
const tagAdopted = (
  target: object,
  source: object,
  prefix: string | undefined,
  routes: readonly CatalogRoute[],
  pairs: readonly (readonly [readonly unknown[], readonly unknown[]])[],
): void => {
  tagAdoption(target, source, prefix)
  const scope =
    prefix !== undefined
      ? { prefix }
      : { routes: routes.map((route) => ({ method: route.method, path: route.path })) }
  for (const [originals, appended] of pairs) {
    if (originals.length > 0) tagScoped(originals, appended.slice(-originals.length), scope)
  }
}

/** Run the deadness check exactly once. A hook whose recorded route count equals the final route count
 * had no route declared after it - unambiguously dead, since the scoping feature (a hook that covers
 * only later routes) always leaves at least one such route. Zero-route apps are exempt (different
 * mistake, and the warning would be noise). */
const sealHookAudit = (
  key: object,
  total: number,
  sockets: number,
  logger: { warn(message: string): void },
): void => {
  const state = hookAudit.get(key)
  if (state === undefined || state.checked) return
  state.checked = true
  unsealedHookAudits--
  if (state.policy === "off" || total + sockets === 0) return
  const own = total - state.merged
  const dead = state.sites.filter(
    (hook) =>
      hook.routesAtPush ===
      (hook.kind === "around" || hook.kind === "aroundCapability" || hook.kind === "afterHandle"
        ? own
        : own + sockets),
  )
  const parts: string[] = []
  if (dead.length > 0) {
    const mergedAfter = (hook: (typeof dead)[number]): boolean => state.merged > hook.mergedAtPush
    const detail = dead
      .map(
        (hook) =>
          `  ${hook.kind}()  at ${hook.site ?? "<unknown>"}${mergedAfter(hook) ? "  (only merge()d routes follow it)" : ""}`,
      )
      .join("\n")
    parts.push(
      `[nifra] ${dead.length} order-scoped hook(s) apply to no route - they were added after the ` +
        `last route was registered, and register() snapshots the chain into each route as it is ` +
        `declared:\n${detail}\nMove them before the routes they should cover. App-global hooks ` +
        `(onRequest/onResponse) are not order-scoped and can be added at any time.` +
        (dead.some(mergedAfter)
          ? " A merge()d route keeps the hooks of the server that declared it and never runs this " +
            "server's: wire the hook on the merged server, or declare those routes in a group()."
          : ""),
    )
  }
  for (const late of state.lateInstalls) {
    const shown = late.routes.slice(0, 5).join(", ")
    const more = late.routes.length > 5 ? ` and ${late.routes.length - 5} more` : ""
    parts.push(
      `[nifra] ${late.plugin}() at ${late.site ?? "<unknown>"} was installed after ` +
        `${late.routes.length} route(s) it would have covered: ${shown}${more}. It is decided per ` +
        `route at registration and merge(), so those routes run without it. Install it before the ` +
        `routes and merge() calls it should cover.`,
    )
  }
  if (parts.length === 0) return
  const message = parts.join("\n")
  if (state.policy === "error") throw new FrameworkError("UNUSED_SCOPED_HOOKS", message)
  if (state.hasCustomLogger) logger.warn(message)
  else console.warn(message)
}

/**
 * The inline server. Routes are chainable and fully type-inferred. `derive`/
 * `decorate` extend the handler context (`Ctx`) for routes defined *after* them,
 * with full types; `Ctx` is server-only and never touches the client registry.
 *
 *   app.decorate("db", db).derive((c) => ({ user: auth(c) }))
 *      .get("/me", (c) => c.user)            // c.user + c.db are typed
 */
export class Server<R extends Registry = EmptyRegistry, Ctx = EmptyContext, HookOutput = never> {
  /**
   * Which copy of `@nifrajs/core` declared this type. Two copies in one build (a linked sibling repo,
   * a hoisting split) produce two unrelated `Server` types whose assignment error is a wall of
   * missing internals; the brand puts the feature version in the type itself, so `typeof app` on
   * hover - and `NifraFeatureVersion` in an assertion - says which core an app is talking to.
   * `nifra doctor` is the diagnosis that names both install paths.
   *
   * `declare` = type-only: no field is emitted, nothing is allocated per server.
   */
  declare readonly __nifraCoreVersion: NifraFeatureVersion
  private readonly catalog: RouteCatalog
  /** WebSocket routes, matched separately at upgrade time (a GET + `Upgrade: websocket`). */
  private readonly wsRouter: Router<WsEntry>
  /** Each socket path, its declared capabilities, the evidence declarations its handshake captured
   * and the chain it runs; reflection reads it. */
  private readonly wsRoutes: {
    readonly path: string
    readonly capabilities: readonly string[] | undefined
    readonly assurance: readonly AssuranceDeclaration[]
    readonly chain: RouteEntry
  }[]
  /** `wsChanges` when `wsMountsLive` was last worked out; -1 until then. */
  private wsMountsCheckedAt = -1
  /** Whether an app mounted here takes WebSocket upgrades, as of `wsMountsCheckedAt`. */
  private wsMountsLive = false
  /** Configured topic adapter, or the in-process default created by the first `app.ws()` route. */
  private topics: TopicAdapter | undefined
  /** True once any `app.ws()` route sets `validateSend: true` - the one case where a broadcast frame
   * is validated (and possibly dropped) per socket, so `app.publish` must stay on the JS adapter loop
   * rather than delegate to Bun's native `server.publish`. */
  private wsHasValidatedSend = false
  /** Bun's native topic broadcast, bound by `listen()` in native-pubsub mode; `app.publish` uses it
   * instead of the JS registry. `undefined` off Bun, before `listen()`, with a custom topic adapter,
   * a validated-send route, or when a mounted app takes upgrades. */
  private nativePublish:
    | ((topic: string, data: string | ArrayBufferView | ArrayBuffer) => void)
    | undefined
  private readonly maxBodyBytes: number
  private readonly protoPoisoning: "reject" | "strip" | "ignore"
  private formOrigins: FormOrigins | undefined
  /** `trustBodyFraming`: mark every `app.fetch` request as runtime-framed (see ServerOptions). */
  private readonly trustBodyFraming: boolean
  private readonly validateHost: boolean
  private readonly normalizeTarget: boolean
  private readonly wsMaxPayloadBytes: number
  private readonly requestTimeoutMs: number
  private readonly wsUpgradeTimeoutMs: number
  /** Installed by the `responseContract()` plugin; `undefined` = not installed, which is the default
   * and the state in which a declared `response` schema stays a compile-time contract only. */
  private responseContractRuntime: ResponseContractRuntime | undefined
  /** Opt-in caller-IP trust declaration; `undefined` = socket peer only, no forwarded header believed. */
  private readonly clientIpTrust: ClientIpTrust | undefined
  private readonly acceptInboundDeadlines: boolean
  private readonly maxInboundDeadlineMs: number
  private readonly deadlineAdmissionOptions: DeadlineAdmissionOptions
  private readonly gracefulSignals: StopOptions | undefined
  private readonly stopHooks: StopHook[]
  private readonly stoppingHooks: StopHook[]
  private readonly fetchMounts: FetchMount<EnvOf<Ctx>>[]
  private mountOrder: number
  /** Number of composed mounts that must run before the parent route table. Keeps legacy mounts off the hot path. */
  private preRouteMountCount: number
  /** Capacity-admission gate; `undefined` = off (the request path pays nothing). */
  private readonly capacityGate: AdmissionController | undefined
  private readonly onCapabilityUse: ((event: CapabilityUseEvent) => void) | undefined
  private readonly capabilityInterceptors: RegisteredCapabilityInterceptor[]
  private readonly capabilityObservers: EffectLifecycleObserver[]
  /** The installed effect-ledger runtime (owns the sink + per-route resolution + settle), or
   * `undefined` when the effect-ledger plugin is not installed. */
  private effectLedgerRuntime: EffectLedgerRuntime | undefined
  /** The installed idempotency runtime (owns the app-wide default store + the dedupe lane), or
   * `undefined` when the idempotency plugin is not installed. */
  private idempotencyRuntime: IdempotencyRuntime | undefined
  /** Installed opt-in runtime for `.tool()`/`.resource()`/`.prompt()`; `undefined` until `.use(mcp())`. */
  private mcpRuntime: McpRuntime | undefined
  /** Installed answer for a request no route matched; `undefined` (the plain 404) until `.use(notFound())`. */
  private notFoundLane: NotFoundLane | undefined
  /** Installed Node-direct renderer for direct `resolveNode()` callers; `undefined` until `.use(nodeDirect())`. */
  private nodeOutcomeRuntime: NodeOutcomeRuntime | undefined
  /** Installed streaming runtime for `.sse()` routes; `undefined` until `.use(streaming())`. */
  private sseRuntime: SseRuntime | undefined
  /** Installed WebSocket runtime for `.ws()` routes; `undefined` until `.use(websocket())`. */
  private wsRuntime: WsRuntime | undefined
  private readonly logger: Logger
  /** How much of an unhandled error {@link logRequestError} records. See `ServerOptions.errorLogDetail`. */
  private readonly errorLogDetail: "full" | "message" | "none"
  /** App-wide validation-error fallback; a route's own `schema.onValidationError` takes precedence. */
  private readonly defaultOnValidationError?: RouteSchema["onValidationError"]
  private bunServer: RunningServer | undefined
  // The shutdown `stop()` last began, so a handle disposed mid-shutdown waits for it rather than for nothing.
  private stopRun: Promise<void> | undefined
  // Bun's `pendingRequests` leaves out upgraded sockets, so `stop()` closes these itself.
  private bunSockets: Set<{ close(code?: number): void }> | undefined
  private signalHandler: (() => void) | undefined
  private sealed: boolean
  private readonly derives: RawDerive[]
  /** Dedicated authentication stages captured by subsequent routes. */
  private readonly authStages: RawAuthStage[]
  private readonly decorations: Record<string, unknown>
  private readonly beforeHandleHooks: RawBeforeHandle[]
  private readonly afterHandleHooks: RawAfterHandle[]
  private readonly onErrorHooks: RawErrorHandler[]
  private readonly aroundHooks: RawAround[]
  private readonly onRequestHooks: RawOnRequest[]
  private readonly onNodeRequestHooks: Array<NodeRequestHook | undefined>
  /** Registration-time eligibility for the Node request twin lane. */
  private nodeRequestHooksComplete: boolean
  /** True when every request hook is safe to skip on a Bun native route. */
  private bunNativeRequestHooksSafe: boolean
  private readonly onResponseHooks: RawOnResponse[]
  private readonly onNodeResponseHooks: Array<NodeResponseHook | undefined>
  /** Registration-time eligibility for the Node response twin lane. */
  private nodeResponseHooksComplete: boolean
  /** True when every response hook only mutates headers and can run after a Bun fused response. */
  private bunNativeResponseHeadersOnly: boolean
  /**
   * True once a bundle registers a RAW `onNodeResponse` twin - one handed the outcome's header
   * record itself rather than the case-normalizing view. Their names are contractually the wire
   * spelling, but registration cannot PROVE it, so such an app forgoes the all-lowercase mark and
   * every reader re-derives the answer, exactly as before the mark existed.
   */
  private hasRawNodeResponseHook: boolean
  private readonly onResponseFinalizedHooks: RawOnResponseFinalized[]
  /**
   * Statically declared response headers, merged and prebuilt at registration; `undefined` (the
   * default) leaves every render path in its original shape. These are NOT response hooks - they are
   * folded into response construction - so declaring them keeps the fused native lanes an
   * `onResponse` hook would have disabled.
   */
  private staticResponseHeaders: StaticResponseHeaders | undefined
  /** A group's view of the static headers its enclosing scopes declared before it was created. */
  declare private inheritedStatics: Readonly<Record<string, string>> | undefined
  /** A group's view of the plugins its enclosing scopes applied before it was created; unset while
   * a plugin applies, so its own dependency `use()` shares the parent's copy. */
  declare private inheritedPlugins: ReadonlyMap<string, unknown> | undefined
  /** `wrapResponse` for the Web lanes: identity until static headers exist to fold into the
   * framework's own error/404/timeout renders, which are built outside the header init. */
  private wrapWebResponse: (response: Response | ResponseResult) => Response
  private webResponseTimeout: () => Response
  /** Body/raw response hooks need a framework-payload marker; keep that decision per app. */
  private responseBodyTag: ResponseBodyOwner | undefined
  /** The response hook whose `renderBody` fast path the owner carries: still first in line, or the
   * fast path would run ahead of a hook registered before it. */
  private renderBodyAnchor: RawOnResponse | undefined
  private readonly responseBodyOwners: Set<object>
  // General lifecycles need no extra response bookkeeping when neither controls nor observers
  // use it. Share the fused renderer after the lifecycle, including on body/write routes.
  private readonly finalizeResponse = (result: unknown, set: CtxSet, ctx?: RawContext): Response =>
    set === EMPTY_RESPONSE_CONTROLS && this.onResponseHooks.length === 0
      ? fusedRespondNoSet(result, this.responseBodyTag, this.staticResponseHeaders, true)
      : toResponse(
          result as HandlerResult,
          set,
          this.responseBodyTag,
          this.staticResponseHeaders,
          // Response hooks write next, and they run for this same request object.
          ctx !== undefined && this.onResponseHooks.length > 0 ? ctx[CONTEXT_REQUEST] : undefined,
          this.onResponseHooks.length === 0,
        )
  private readonly responseRequests: WeakMap<Request, Request>
  /** A request the WebSocket handshake check ran the onRequest hooks on and then passed to HTTP →
   * what the hooks returned, so `fetch` routes that instead of running the hooks a second time. */
  private wsHookedPasses: WeakMap<object, Request> | undefined
  /** Original source → request observed by generic request hooks, including in-place mutations. */
  private readonly responseSources: WeakMap<object, Request>
  /** Memoized NodeRequestContext per plain-`Request` source - see {@link nodeRequestContextOf}. */
  private readonly nodeContexts: WeakMap<object, NodeRequestContext>
  /** Plugins/middleware already applied via `use`, by name - for idempotent dedupe. */
  private readonly appliedPlugins: Map<string, unknown>
  /** Order-scoped evidence captured by routes registered after an assured plugin. */
  private readonly activeAssurance: AssuranceDeclaration[]
  /** App-wide evidence from global hooks; applies retroactively to every route. */
  private readonly globalAssurance: AssuranceDeclaration[]
  /** App-declared MCP resources / prompts (via {@link resource} / {@link prompt}), read by `nifra mcp`. */
  private readonly mcpResourceList: McpResourceDescriptor[]
  private readonly mcpPromptList: McpPromptDescriptor[]
  /** Kept so a {@link group} scope is built with exactly this server's settings: fused lanes read
   * several of them at request time, so a group route must never run under different ones. */
  private readonly options: ServerOptions
  /** Static prefix joined onto every route this server registers; non-empty only on a group scope. */
  private routePrefix: string
  constructor(options: ServerOptions = {}) {
    this.options = options
    this.routePrefix = ""
    this.catalog = new RouteCatalog()
    this.wsRouter = new Router<WsEntry>()
    this.wsRoutes = []
    this.topics = options.topicAdapter
    const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    assertByteLimit(maxBodyBytes, "maxBodyBytes")
    this.protoPoisoning = options.protoPoisoning ?? "reject"
    this.formOrigins = options.formOrigins
    this.trustBodyFraming = options.trustBodyFraming ?? false
    this.validateHost = options.validateHost ?? false
    this.normalizeTarget = options.normalizeTarget ?? false
    const wsMaxPayloadBytes = options.wsMaxPayloadBytes ?? maxBodyBytes
    assertByteLimit(wsMaxPayloadBytes, "wsMaxPayloadBytes")
    this.maxBodyBytes = maxBodyBytes
    this.wsMaxPayloadBytes = wsMaxPayloadBytes
    this.requestTimeoutMs = options.requestTimeoutMs ?? 0
    this.wsUpgradeTimeoutMs = options.wsUpgradeTimeoutMs ?? DEFAULT_WS_UPGRADE_TIMEOUT_MS
    const trust = options.clientIp
    if (
      trust !== undefined &&
      !("header" in trust) &&
      !(Number.isSafeInteger(trust.trustedHops) && trust.trustedHops >= 0)
    ) {
      throw new RangeError("clientIp trustedHops must be a non-negative integer")
    }
    this.clientIpTrust = trust
    this.acceptInboundDeadlines = options.acceptInboundDeadlines ?? false
    this.maxInboundDeadlineMs = options.maxInboundDeadlineMs ?? 30_000
    this.deadlineAdmissionOptions = Object.freeze({
      localTimeoutMs: this.requestTimeoutMs,
      maxInboundDeadlineMs: this.maxInboundDeadlineMs,
    })
    if (!Number.isFinite(this.requestTimeoutMs) || this.requestTimeoutMs < 0) {
      throw new RangeError("requestTimeoutMs must be a finite non-negative number")
    }
    if (!Number.isFinite(this.wsUpgradeTimeoutMs) || this.wsUpgradeTimeoutMs < 0) {
      throw new RangeError("wsUpgradeTimeoutMs must be a finite non-negative number")
    }
    if (!Number.isFinite(this.maxInboundDeadlineMs) || this.maxInboundDeadlineMs <= 0) {
      throw new RangeError("maxInboundDeadlineMs must be a finite positive number")
    }
    this.gracefulSignals =
      options.gracefulSignals === true ? {} : options.gracefulSignals || undefined
    this.stopHooks = []
    this.stoppingHooks = []
    this.fetchMounts = []
    this.mountOrder = 0
    this.preRouteMountCount = 0
    this.capacityGate = options.admission
    this.onCapabilityUse = options.onCapabilityUse
    this.capabilityInterceptors = []
    this.capabilityObservers = []
    // The effect-ledger runtime is installed by `.use(effectLedger())`; a bare app never imports it, so
    // the ledger machinery tree-shakes out. Capability-declaring routes simply carry no ledger without it.
    this.effectLedgerRuntime = undefined
    // The idempotency runtime is installed by `.use(idempotency())`; a bare app never imports it, so the
    // dedupe machinery tree-shakes out. A route that declares idempotency without it is a build error.
    this.responseContractRuntime = undefined
    this.idempotencyRuntime = undefined
    this.logger = options.logger ?? jsonLogger()
    this.errorLogDetail = resolveErrorLogDetail(options.errorLogDetail)
    this.defaultOnValidationError = options.onValidationError
    this.bunServer = undefined
    this.sealed = false
    // Guarded so a production define strips the call, leaving `beginHookAudit`/`hookAudit` unreferenced
    // for the bundler to eliminate; a non-bundled production run skips it the same way.
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      beginHookAudit(this, options.unusedScopedHooks ?? "warn", options.logger !== undefined)
      recordCopyVersion()
    }
    this.derives = []
    this.authStages = []
    this.decorations = {}
    this.beforeHandleHooks = []
    this.afterHandleHooks = []
    this.onErrorHooks = []
    this.aroundHooks = []
    this.onRequestHooks = []
    this.onNodeRequestHooks = []
    this.nodeRequestHooksComplete = true
    this.bunNativeRequestHooksSafe = true
    this.onResponseHooks = []
    this.onNodeResponseHooks = []
    this.nodeResponseHooksComplete = true
    this.bunNativeResponseHeadersOnly = true
    this.hasRawNodeResponseHook = false
    this.onResponseFinalizedHooks = []
    this.staticResponseHeaders = undefined
    this.wrapWebResponse = IDENTITY_RESPONSE
    this.webResponseTimeout = RESPONSE_TIMEOUT
    this.responseBodyTag = undefined
    this.renderBodyAnchor = undefined
    this.responseBodyOwners = new Set()
    this.responseRequests = new WeakMap()
    this.wsHookedPasses = undefined
    this.responseSources = new WeakMap()
    this.nodeContexts = new WeakMap()
    this.appliedPlugins = new Map()
    this.activeAssurance = []
    this.globalAssurance = []
    this.mcpResourceList = []
    this.mcpPromptList = []
  }

  private assertConfigurable(operation: string): void {
    if (this.sealed) {
      throw new FrameworkError(
        "SERVER_SEALED",
        `server configuration is sealed after listen() (a group once its builder returns); call ${operation} before`,
      )
    }
  }

  /** Register a callback awaited after graceful drain and server stop. Hung callbacks are bounded. */
  onStop(fn: StopHook): this {
    this.assertConfigurable("onStop()")
    if (typeof fn !== "function") throw new TypeError("onStop callback must be a function")
    this.stopHooks.push(fn)
    return this
  }

  /**
   * Register a callback awaited as soon as `stop()` begins, while the server still serves: readiness
   * should fail from here, and work that outlives a request (a poller, a queue consumer) should stop
   * taking more. Hung callbacks are bounded.
   */
  onStopping(fn: StopHook): this {
    this.assertConfigurable("onStopping()")
    if (typeof fn !== "function") throw new TypeError("onStopping callback must be a function")
    this.stoppingHooks.push(fn)
    return this
  }

  /**
   * Mount a legacy fetch handler under a literal path prefix. Mounted handlers sit behind typed
   * routes, so routes can move one at a time while the remaining legacy surface stays live.
   * Mounted responses are outside Nifra's typed route and response-contract checks. An
   * `authenticate()` stage registered before the mount, or a required auth plugin built on one
   * (`bearer()`, `jwt()`, `basicAuth()`, `apiKey()`), refuses a request before the handler sees it;
   * mount before the stage to keep the legacy surface public.
   *
   * It carries HTTP only: a WebSocket upgrade under the prefix reaches the handler as an ordinary
   * request and never becomes a socket. Serve that path's sockets with `app.ws()` routes or a
   * mounted child app, or keep the legacy server running beside this one for them.
   */
  mountFetch(
    path: string,
    handler: FetchHandler<EnvOf<Ctx>>,
    options: MountFetchOptions = {},
  ): this {
    this.assertConfigurable("mountFetch()")
    if (typeof handler !== "function") throw new TypeError("mountFetch handler must be a function")
    const mount: FetchMount<EnvOf<Ctx>> = {
      path: normalizeMountPrefix(path),
      handler: handler as MountedFetchHandler<EnvOf<Ctx>>,
      stripPrefix: options.stripPrefix === true,
      priority: mountPriorityOf(options.priority),
      fallbackOn404: options.fallbackOn === 404,
      beforeRoutes: false,
      order: this.mountOrder++,
      opaque: options.opaque,
      authStages: [...this.authStages],
    }
    if (hookAuditRuntime && process.env.NODE_ENV !== "production" && this.authStages.length > 0)
      noteAuthenticatedMount(this)
    this.fetchMounts.push(mount)
    this.fetchMounts.sort(compareMounts)
    return this
  }

  /**
   * Compose a child fetch app under a literal path prefix.
   *
   * Composed mounts run after the app-global request phase and before the parent's route table. This
   * makes them safe to use in an SSR shell whose `/*` page route would otherwise swallow an API mount.
   * If the child exposes `resolveWebSocketUpgrade`, the same mount also participates in adapter-owned
   * WebSocket upgrades; the serving adapter still upgrades its original socket, while the child sees
   * the mounted request path (stripped when requested).
   *
   * `fallbackOn: 404` is deliberately limited to GET/HEAD/OPTIONS at dispatch time. Those methods are
   * replayable without buffering an untrusted request body; POST/PUT/PATCH and streaming requests
   * never get retried after a child has had a chance to consume them.
   */
  mount(options: MountOptions<EnvOf<Ctx>>): this {
    this.assertConfigurable("mount()")
    if (options === null || typeof options !== "object") {
      throw new TypeError("mount() requires { path, app }")
    }
    const app = options.app as MountableApp<EnvOf<Ctx>> & Record<symbol, unknown>
    if (app === null || typeof app !== "object") {
      throw new TypeError("mount() app must be an object with fetch()")
    }
    if (typeof app.fetch !== "function") {
      throw new TypeError("mount() app.fetch must be a function")
    }
    const resolver =
      typeof app.resolveWebSocketUpgrade === "function"
        ? app.resolveWebSocketUpgrade.bind(app)
        : undefined
    // Bun needs a websocket callback table in the parent process. A composed Nifra app names the
    // runtime its upgrades need through this internal seam, which `listen()` asks (see
    // `[GET_WS_RUNTIME]`); a resolver without it names none. Adapters that wire standard sockets use
    // the resolver outcome's own `attach`.
    const getRuntime = app[GET_WS_RUNTIME] ?? app[NIFRA_BACKEND_WS_RUNTIME]
    const mount: FetchMount<EnvOf<Ctx>> = {
      path: normalizeMountPrefix(options.path),
      handler: app.fetch.bind(app) as MountedFetchHandler<EnvOf<Ctx>>,
      ...(resolver === undefined
        ? {}
        : {
            resolveWebSocketUpgrade: resolver,
            wsRuntime: typeof getRuntime === "function" ? getRuntime.bind(app) : () => null,
          }),
      stripPrefix: options.stripPrefix === true,
      priority: mountPriorityOf(options.priority),
      fallbackOn404: options.fallbackOn === 404,
      beforeRoutes: true,
      order: this.mountOrder++,
      opaque: options.opaque,
      app,
      authStages: [...this.authStages],
    }
    if (hookAuditRuntime && process.env.NODE_ENV !== "production" && this.authStages.length > 0)
      noteAuthenticatedMount(this)
    // Mounts run before routes: a request under this prefix that no mount on the way strips comes back
    // here unchanged until the stack overflows, which takes the process down. Dev-time only, like the
    // hook audit: a production define folds this away, and the first dev request would hit it anyway.
    if (
      hookAuditRuntime &&
      process.env.NODE_ENV !== "production" &&
      !mount.stripPrefix &&
      mountLeadsBack(app, this, mount.path, (server) => server.fetchMounts, new Set())
    ) {
      throw new RouteConfigError(
        "MOUNT_CYCLE",
        `mount ${mount.path}: the app leads back to this one without stripPrefix`,
      )
    }
    this.fetchMounts.push(mount)
    this.fetchMounts.sort(compareMounts)
    this.preRouteMountCount += 1
    wsChanges += 1
    return this
  }

  /**
   * Add a per-request, computed context extension. Order-scoped: it is snapshotted into every route
   * declared *after* this call, and reaches none declared before. One added after the last route
   * (e.g. on the app returned by a route-registering factory) covers nothing - see
   * {@link ServerOptions.unusedScopedHooks}.
   *
   * Returning a `status(...)` (or a `Response`) instead of an extension ends the request there - the
   * guard shape, and the cheap one: it renders as plain data on the same lane a handler's return
   * takes, where `throw new Response(...)` pays ~40% of the rejection lane to build the object. That
   * branch is control flow, so it does not widen the derived context type.
   */
  derive<H extends (context: Context & Ctx) => MaybePromise<unknown>>(
    fn: H,
  ): Server<
    R,
    Ctx & ContextExtensionOf<ReturnType<H>>,
    HookOutput | StatusResponseOf<Awaited<ReturnType<H>>>
  > {
    this.assertConfigurable("derive()")
    this.derives.push(fn as H & RawDerive)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "derive")
      tagHook(fn, "derive", this)
    }
    return this as Server<
      R,
      Ctx & ContextExtensionOf<ReturnType<H>>,
      HookOutput | StatusResponseOf<Awaited<ReturnType<H>>>
    >
  }

  /**
   * Add a static context value. Order-scoped: captured by every route declared *after* this call, and
   * by none before; one added after the last route reaches nothing
   * (see {@link ServerOptions.unusedScopedHooks}).
   */
  /**
   * Register a dedicated authentication stage for subsequent routes, and for the `mount()` and
   * `mountFetch()` handlers registered after it: a request it refuses never reaches them.
   *
   * Unlike `derive`, this stage receives a body-blind authentication capsule and is compiled before
   * route validation. Keeping it separate prevents an unrelated derive from accidentally becoming a
   * security gate and lets the route compiler retain a protected fast lane.
   *
   * A stage that throws, or returns anything but `authenticated(principal)` or `rejected(...)`, fails
   * closed with 503 `{ ok: false, error: "auth_unavailable" }`. The cause goes where a handler's error
   * goes: to `onError`, whose response replaces the 503, and when no hook answers, to the logger. A
   * thrown `Response` or `status(...)` is sent as thrown, as it is from a handler.
   */
  authenticate<Principal>(
    stage: AuthenticationStage<Principal, EnvOf<Ctx>>,
  ): Server<R, Ctx & { readonly principal: Principal }, HookOutput> {
    this.assertConfigurable("authenticate()")
    if (stage === null || typeof stage !== "object") {
      throw new TypeError("authenticate() requires an authentication stage")
    }
    if (typeof stage.id !== "string" || stage.id.trim() === "") {
      throw new TypeError("authenticate() stage id must be a non-empty string")
    }
    if (typeof stage.run !== "function") {
      throw new TypeError("authenticate() stage run must be a function")
    }
    if (stage.mode !== undefined && stage.mode !== "sync" && stage.mode !== "async") {
      throw new TypeError('authenticate() stage mode must be "sync" or "async"')
    }
    this.authStages.push(stage as RawAuthStage)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "authenticate")
      tagHook(stage, "authenticate", this)
    }
    return this as Server<R, Ctx & { readonly principal: Principal }, HookOutput>
  }

  decorate<const K extends string, V>(key: K, value: V): Server<R, Ctx & Record<K, V>, HookOutput> {
    this.assertConfigurable("decorate()")
    this.decorations[key] = value
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "decorate")
    return this as Server<R, Ctx & Record<K, V>, HookOutput>
  }

  /**
   * Run before routing on the raw request. Return a `Response` or a `status()` result to
   * short-circuit, or a replacement `Request` to continue routing with a rewritten method/URL/headers.
   * Global. A throw or rejection goes to every registered {@link onError} (route-less context), then
   * the logged default 500.
   */
  onRequest(
    fn: (req: Request, platform?: Platform<EnvOf<Ctx>>) => MaybePromise<OnRequestResult>,
  ): this {
    this.assertConfigurable("onRequest()")
    this.onRequestHooks.push(fn as RawOnRequest)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") tagHook(fn, "onRequest", this)
    this.onNodeRequestHooks.push(undefined)
    this.nodeRequestHooksComplete = false
    this.bunNativeRequestHooksSafe = false
    return this
  }

  /**
   * Run after validation, before the handler; a non-`undefined` return short-circuits. Order-scoped:
   * it is snapshotted into every route declared *after* this call and covers none declared before, so
   * one added after the last route reaches nothing (see {@link ServerOptions.unusedScopedHooks}).
   */
  beforeHandle<H extends (context: Context & Ctx) => MaybePromise<unknown>>(
    fn: H,
  ): Server<R, Ctx, HookOutput | HookOutputOf<ReturnType<H>>> {
    this.assertConfigurable("beforeHandle()")
    const hooks = this.beforeHandleHooks
    let at = hooks.length
    if (!LAST_BEFORE_HANDLE.has(fn)) {
      while (at > 0 && LAST_BEFORE_HANDLE.has(hooks[at - 1]!)) at--
    }
    hooks.splice(at, 0, fn as H & RawBeforeHandle)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "beforeHandle")
      tagHook(fn, "beforeHandle", this)
    }
    return this as Server<R, Ctx, HookOutput | HookOutputOf<ReturnType<H>>>
  }

  /**
   * Wrap the matched route lifecycle for subsequent routes. This is intentionally generic over the
   * route output, so wrappers like async context storage do not force Node's direct JSON path through
   * a Web `Response`. The first registered wrapper is outermost.
   *
   * Order-scoped: captured by every route declared *after* this call, none before; one added after the
   * last route reaches nothing (see {@link ServerOptions.unusedScopedHooks}).
   */
  around<
    H extends (context: Context & Ctx, next: () => MaybePromise<unknown>) => MaybePromise<unknown>,
  >(fn: H): Server<R, Ctx, HookOutput | HookOutputOf<ReturnType<H>>> {
    this.assertConfigurable("around()")
    this.aroundHooks.push(fn as H & RawAround)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size, "around")
      tagHook(fn, "around", this)
    }
    return this as Server<R, Ctx, HookOutput | HookOutputOf<ReturnType<H>>>
  }

  /**
   * Asynchronously admit each subsequent `executeCapability()` call before its owned effect runs.
   * Interceptors receive token-only metadata plus an abort signal and must call `next()` exactly once
   * to admit. Returning without `next()`, timing out, aborting, or throwing fails the effect closed.
   */
  aroundCapability(
    interceptor: CapabilityInterceptor,
    options: AroundCapabilityOptions = {},
  ): this {
    this.assertConfigurable("aroundCapability()")
    if (typeof interceptor !== "function") {
      throw new TypeError("aroundCapability interceptor must be a function")
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_CAPABILITY_INTERCEPTOR_TIMEOUT_MS
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("aroundCapability timeoutMs must be a positive safe integer")
    }
    // JS timers wrap larger delays to ~1ms, which would unexpectedly deny every effect.
    this.capabilityInterceptors.push(
      Object.freeze({ interceptor, timeoutMs: Math.min(timeoutMs, 2_147_483_647) }),
    )
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      recordScopedHook(this, this.catalog.size, "aroundCapability")
    return this
  }

  /** Observe token-only admission/execution lifecycle events for subsequent capability routes. */
  observeCapability(observer: EffectLifecycleObserver): this {
    this.assertConfigurable("observeCapability()")
    if (typeof observer !== "function") {
      throw new TypeError("observeCapability observer must be a function")
    }
    this.capabilityObservers.push(observer)
    return this
  }

  /** Transform the handler's result before it is serialized. Order-scoped: captured by routes declared
   * *after* this call, none before; one added after the last route reaches nothing (see
   * {@link ServerOptions.unusedScopedHooks}). */
  afterHandle<H extends (result: unknown, context: Context & Ctx) => MaybePromise<unknown>>(
    fn: H,
  ): Server<R, Ctx, HookOutput | HookOutputOf<ReturnType<H>>> {
    this.assertConfigurable("afterHandle()")
    this.afterHandleHooks.push(fn as H & RawAfterHandle)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size, "afterHandle")
      tagHook(fn, "afterHandle", this)
    }
    return this as Server<R, Ctx, HookOutput | HookOutputOf<ReturnType<H>>>
  }

  /** Handle a thrown error; a non-`undefined` return becomes the response (else the default 500, or 503
   * `auth_unavailable` for a failed {@link authenticate} stage). Order-scoped: captured by routes
   * declared *after* this call, none before; one added after the last route reaches no route (see
   * {@link ServerOptions.unusedScopedHooks}). Every one answers an {@link onRequest} failure. */
  onError<H extends (error: unknown, context: Context & Ctx) => MaybePromise<unknown>>(
    fn: H,
  ): Server<R, Ctx, HookOutput | HookOutputOf<ReturnType<H>>> {
    this.assertConfigurable("onError()")
    this.onErrorHooks.push(fn as H & RawErrorHandler)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "onError")
      tagHook(fn, "onError", this)
    }
    return this as Server<R, Ctx, HookOutput | HookOutputOf<ReturnType<H>>>
  }

  /** Transform every outgoing response - success, error, 404, 405, short-circuit. Global. */
  onResponse(fn: (response: Response, req: Request) => MaybePromise<Response>): this {
    this.assertConfigurable("onResponse()")
    this.onResponseHooks.push(fn)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") tagHook(fn, "onResponse", this)
    this.onNodeResponseHooks.push(undefined)
    this.nodeResponseHooksComplete = false
    this.bunNativeResponseHeadersOnly = false
    return this
  }

  /**
   * Declare response headers with NO per-request decision behind them - and pay nothing for them on
   * the request path.
   *
   * These are not a hook. Because the values are known at wire-up, they are folded into response
   * construction (one prebuilt init for JSON renders, one record merge where the request set its own
   * headers), so an app whose only response middleware is static keeps every fused and native lane -
   * `onResponse`/`onResponseHeaders` disable Bun's fused native routes and, for a full `onResponse`,
   * the Node direct writer. They apply to EVERY response, exactly as a response hook would: success,
   * error, 404/405, timeout, and short-circuit alike.
   *
   *   app.responseHeaders({ "x-frame-options": "DENY", "referrer-policy": "no-referrer" })
   *
   * They are DEFAULTS: a value the request itself produced (`c.set.headers`, or a response hook)
   * wins, whatever casing it used. In a group, a name the group declares replaces the value its
   * enclosing scopes declared before the group, on the group's routes. Names are lowercased once here; a non-string value, an invalid
   * name, `__proto__`, or a name the render owns (`content-type`, `content-length`,
   * `transfer-encoding`, `set-cookie`) throws a `TypeError` at wire-up.
   *
   * ORDERING: declarations made before any response hook fold into one static record. One made AFTER
   * a response hook cannot - the hook may already have written that name and must keep winning - so
   * it registers as an ordinary `onResponseHeaders` hook instead, preserving registration order at
   * the cost of the static tier's speed. Declare static headers first.
   */
  responseHeaders(record: Readonly<Record<string, string>>): this {
    this.assertConfigurable("responseHeaders()")
    if (
      hookAuditRuntime &&
      process.env.NODE_ENV !== "production" &&
      this.onResponseHooks.length === 0
    )
      tagStatic(this, Object.keys(record), record)
    return this.addStaticResponseHeaders(normalizeStaticResponseHeaders(record))
  }

  /** Wire an already-validated lowercase record into the static tier, or - once a dynamic response
   * hook owns part of the header state - into a hook that runs in the right order. */
  private addStaticResponseHeaders(record: Record<string, string>): this {
    if (this.onResponseHooks.length > 0) {
      const observerHeaders = (this as this & Pick<ResponseObserverMethods, "onResponseHeaders">)
        .onResponseHeaders
      if (observerHeaders !== undefined) {
        observerHeaders.call(this, (headers) => {
          for (const name of Object.keys(record)) {
            if (!headers.has(name)) headers.set(name, record[name] as string)
          }
        })
        return this
      }
      // Route the hook through the same seam the static tier uses. On a framework response with a
      // body it applies the defaults in place and returns the SAME object, so the serialized-body
      // marker survives for later `onResponseBody`/`onResponseRaw` observers and the Node writer;
      // reconstructing a `Response` here would strip that marker and reclassify the Node outcome from
      // `json` to a generic `response`. A body-less or guarded response is copied, marker included.
      const statics = buildStaticResponseHeaders(record, this.inheritedStatics)
      this.onResponseHooks.push((response, req) =>
        applyStaticResponseHeaders(response, statics, req),
      )
      if (hookAuditRuntime && process.env.NODE_ENV !== "production")
        tagHook(this.onResponseHooks.at(-1), "responseHeaders", this)
      this.onNodeResponseHooks.push(undefined)
      this.nodeResponseHooksComplete = false
      return this
    }
    const merged =
      this.staticResponseHeaders === undefined
        ? record
        : { ...this.staticResponseHeaders.record, ...record }
    this.staticResponseHeaders = buildStaticResponseHeaders(merged, this.inheritedStatics)
    const statics = this.staticResponseHeaders
    this.wrapWebResponse = (response) =>
      applyStaticResponseHeaders(webResponseOf(response), statics)
    this.webResponseTimeout = () => applyStaticResponseHeaders(RESPONSE_TIMEOUT(), statics)
    return this
  }

  private enableResponseBodyTagging(): ResponseBodyOwner {
    if (this.responseBodyTag === undefined) {
      this.responseBodyTag = {}
      this.responseBodyOwners.add(this.responseBodyTag)
      recordResidentTexts()
    }
    return this.responseBodyTag
  }

  private responseObserverMethods(): ResponseObserverMethods {
    const methods = this as Partial<ResponseObserverMethods>
    if (
      typeof methods.onResponseHeaders !== "function" ||
      typeof methods.onResponseBody !== "function" ||
      typeof methods.onResponseRaw !== "function"
    ) {
      throw new TypeError(
        "response observation requires `.use(responseObserver())` or an observer-enabled middleware",
      )
    }
    return methods as ResponseObserverMethods
  }

  /** Observe the terminal response after all transformations. Observers are ordered and fail-open. */
  onResponseFinalized(
    fn: (outcome: ResponseFinalization, req: Request) => MaybePromise<void>,
  ): this {
    this.assertConfigurable("onResponseFinalized()")
    this.onResponseFinalizedHooks.push(fn)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      tagHook(fn, "onResponseFinalized", this)
    return this
  }

  /**
   * Apply `all()` or `method()` from `@nifrajs/core/methods`: one handler registered under several
   * methods, or under a method outside the standard seven. The standard methods join the registry.
   *
   * Declared first on purpose. The plugin's handler is typed against this app's context, which
   * TypeScript reads from the first overload it tries.
   */
  use<M extends string, Path extends string, S extends RouteSchema, Output>(
    plugin: MethodRoutesPlugin<M, Path, S, Output, Ctx>,
  ): Server<WithMethodRoutes<R, M, Path, S, Output, HookOutput>, Ctx, HookOutput>
  /** Enable the opt-in portable response observer methods. */
  use(plugin: ResponseObserverPlugin): this & ResponseObserverMethods
  /**
   * Apply a **context** plugin ({@link ContextPlugin}, from {@link defineContextPlugin}) - it adds `D`
   * to the handler context and changes nothing else, so the route registry `R` and the existing context
   * `Ctx` thread through untouched. Like the identity overload above, this exists because the generic
   * `(app: this) => Out` overload below cannot infer through a *generic* plugin signature: it erases the
   * plugin's own type parameters to their constraints, which silently widens `R` to `Registry`.
   */
  use<D extends object>(plugin: ContextPlugin<D>): Server<R, Ctx & D, HookOutput>
  /**
   * Apply a type-**identity** plugin ({@link IdentityPlugin}, from {@link defineIdentityPlugin}) - it
   * registers routes/hooks but doesn't change the types, so this returns `this` with the route registry
   * and context fully intact. This overload exists specifically so a named identity plugin (e.g.
   * `@nifrajs/better-auth`) threads the registry: its `& { pluginName }` intersection would otherwise
   * defeat the generic inference of the transforming overload below and collapse the result to `any`.
   */
  use<AddedHookOutput = never>(
    plugin: IdentityPlugin<AddedHookOutput>,
  ): Server<R, Ctx, HookOutput | AddedHookOutput>
  /**
   * Apply a **plugin function** - `(app) => app`, typically built with {@link definePlugin}. It's
   * called with `this` and its result is returned, so an inline plugin's `derive`/`decorate` thread
   * the added context to handlers defined after `use` (the overload is generic over the concrete
   * `this`). A named plugin already applied is skipped (idempotent dedupe), however it was configured,
   * so a plugin meant to stack - a second, stricter guard - needs a name of its own per instance.
   *
   * If the plugin's return type is unpinned - `Server<any, any>`, as a hand-rolled `(app) => app` or a
   * `NifraPlugin<AnyServer, AnyServer>` infers (e.g. an auth plugin whose own types collapsed) - this
   * returns the non-callable {@link PluginTypeCollapsed} instead of silently widening the whole typed
   * client to `any`. `.get()`/`.post()` then fail right here rather than surfacing as `any` hundreds of
   * lines away. Fix at the plugin: build it with {@link defineIdentityPlugin}/{@link defineContextPlugin},
   * or pin its input server type. This mirrors the guard {@link definePlugin} already applies.
   */
  use<Out extends AnyServer>(
    plugin: (app: this) => Out,
  ): [ServerTypeUnpinned<Out>] extends [true] ? PluginTypeCollapsed : Out
  /**
   * Apply a {@link Middleware} bundle - wire each hook it provides to its lifecycle point. Returns
   * `this` (no context-type merging); call it before the routes its `beforeHandle`/`afterHandle`
   * should cover (those are order-scoped; `onRequest`/`onResponse` are global). A bundle applied after
   * the last route reaches nothing - {@link ServerOptions.unusedScopedHooks} logs that at seal. A named
   * bundle already applied is skipped (idempotent).
   */
  use<M extends Middleware>(mw: M): Server<R, Ctx, HookOutput | MiddlewareOutputOf<M>>
  use(mw: Middleware): this
  use(
    input:
      | Middleware
      | ((app: this) => AnyServer)
      | MethodRoutesPlugin<string, string, RouteSchema, unknown, Ctx>,
  ): AnyServer {
    // A method-routes plugin is an ordinary plugin function; only its type is opaque.
    const arg = input as Middleware | ((app: this) => AnyServer)
    this.assertConfigurable("use()")
    const name = typeof arg === "function" ? (arg as { pluginName?: string }).pluginName : arg.name
    if (name !== undefined) {
      if (this.appliedPlugins.has(name)) {
        const parent = this.inheritedPlugins?.get(name)
        // A group's builder passing another instance of a plugin its parent applied would have it
        // dropped, configuration and all. A plugin's own dependency use() shares the parent's copy.
        if (parent !== undefined && parent !== arg) {
          throw new RouteConfigError(
            "PLUGIN_RECONFIGURED",
            `use() of ${JSON.stringify(name)} in a group: its parent applied another instance`,
          )
        }
        return this // idempotent: already applied
      }
      this.appliedPlugins.set(name, arg)
    }
    if (typeof arg === "function") {
      const evidence = assuranceDeclarationsOf(arg)
      const pluginOnly = evidence.filter((item) => item.scope === "plugin")
      this.globalAssurance.push(...evidence.filter((item) => item.scope === "global"))
      this.activeAssurance.push(...evidence.filter((item) => item.scope === "subsequent"))
      this.activeAssurance.push(...pluginOnly)
      const inherited = this.inheritedPlugins
      this.inheritedPlugins = undefined
      if (hookAuditRuntime && process.env.NODE_ENV !== "production") enterPlugin(name)
      try {
        return arg(this)
      } finally {
        if (hookAuditRuntime && process.env.NODE_ENV !== "production") leavePlugin()
        this.inheritedPlugins = inherited
        // Remove only this plugin's temporary evidence. Nested assured plugins may deliberately leave
        // subsequent evidence active, so truncating the whole array would lose real ordering semantics.
        for (const item of pluginOnly) {
          const index = this.activeAssurance.indexOf(item)
          if (index !== -1) this.activeAssurance.splice(index, 1)
        }
      }
    }
    const evidence = assuranceDeclarationsOf(arg)
    if (evidence.some((item) => item.scope === "plugin")) {
      throw new Error('route assurance: scope "plugin" may only annotate a plugin function')
    }
    this.globalAssurance.push(...evidence.filter((item) => item.scope === "global"))
    this.activeAssurance.push(...evidence.filter((item) => item.scope === "subsequent"))
    const responseObserver = (arg as Record<symbol, unknown>)[INSTALL_RESPONSE_OBSERVER]
    if (responseObserver !== undefined) {
      if (
        typeof responseObserver !== "object" ||
        responseObserver === null ||
        typeof (responseObserver as { install?: unknown }).install !== "function"
      ) {
        throw new TypeError("response observer middleware has an invalid runtime")
      }
      this[INSTALL_RESPONSE_OBSERVER](responseObserver as ResponseObserverRuntime)
    }
    // `cors()` and `csrf()` name the origins they trust; a form post from one of them is the app's own
    // frontend, so it joins `formOrigins` rather than being listed twice.
    const trusted: unknown = Reflect.get(arg, TRUSTED_ORIGINS)
    if (typeof trusted === "function") {
      const listed = this.formOrigins
      this.formOrigins = (origin) =>
        (typeof listed === "function" ? listed(origin) : listed?.includes(origin)) === true ||
        trusted(origin) === true
    }
    if (arg.onRequest !== undefined) {
      this.assertConfigurable("onRequest()")
      this.onRequestHooks.push(arg.onRequest as RawOnRequest)
      if (hookAuditRuntime && process.env.NODE_ENV !== "production")
        tagHook(arg.onRequest, "onRequest", this)
      this.onNodeRequestHooks.push(arg.onNodeRequest)
      if (arg.onNodeRequest === undefined) this.nodeRequestHooksComplete = false
      if (!(arg as Record<symbol, unknown>)[BUN_NATIVE_REQUEST_SAFE]) {
        this.bunNativeRequestHooksSafe = false
      }
    } else if (arg.onNodeRequest !== undefined) {
      throw new TypeError("onNodeRequest() requires a paired onRequest() hook")
    }
    if (arg.around !== undefined) this.around(arg.around)
    if (arg.beforeHandle !== undefined) this.beforeHandle(arg.beforeHandle)
    if (arg.afterHandle !== undefined) this.afterHandle(arg.afterHandle)
    if (arg.onResponse !== undefined) {
      this.assertConfigurable("onResponse()")
      this.onResponseHooks.push(arg.onResponse)
      if (hookAuditRuntime && process.env.NODE_ENV !== "production")
        tagHook(arg.onResponse, "onResponse", this)
      this.onNodeResponseHooks.push(arg.onNodeResponse)
      if (arg.onNodeResponse === undefined) this.nodeResponseHooksComplete = false
      else this.hasRawNodeResponseHook = true
      this.bunNativeResponseHeadersOnly = false
    } else if (arg.onNodeResponse !== undefined) {
      throw new TypeError("onNodeResponse() requires a paired onResponse() hook")
    }
    // Before the bundle's own hooks: a bundle declaring both means its static values are the
    // defaults its hook may then override, which is the order a single bundle reads in.
    if (arg.responseHeaders !== undefined) this.responseHeaders(arg.responseHeaders)
    if (arg.onResponseHeaders !== undefined) {
      this.responseObserverMethods().onResponseHeaders(
        arg.onResponseHeaders,
        arg.onNodeResponseHeaders,
      )
    } else if (arg.onNodeResponseHeaders !== undefined) {
      throw new TypeError("onNodeResponseHeaders() requires a paired onResponseHeaders() hook")
    }
    if (arg.onResponseBody !== undefined) {
      this.responseObserverMethods().onResponseBody(
        arg.onResponseBody,
        arg.onNodeResponseBody,
        arg.renderBody,
      )
    } else if (arg.onNodeResponseBody !== undefined) {
      throw new TypeError("onNodeResponseBody() requires a paired onResponseBody() hook")
    } else if (arg.renderBody !== undefined) {
      throw new TypeError("renderBody() requires a paired onResponseBody() hook")
    }
    if (arg.onResponseRaw !== undefined)
      this.responseObserverMethods().onResponseRaw(arg.onResponseRaw)
    if (arg.onResponseFinalized !== undefined) this.onResponseFinalized(arg.onResponseFinalized)
    if (arg.onError !== undefined) this.onError(arg.onError)
    return this
  }

  get<Path extends string, S extends RouteSchema, H extends Handler<Path, S, Ctx>>(
    path: Path,
    schema: S,
    handler: H,
  ): Server<
    AddRoute<R, "GET", Path, RouteInfoFor<Path, S, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  get<Path extends string, H extends Handler<Path, RouteSchema, Ctx>>(
    path: Path,
    handler: H,
  ): Server<
    AddRoute<R, "GET", Path, RouteInfoFor<Path, Record<never, never>, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  get(
    path: string,
    schemaOrHandler: RouteSchema | ErasedHandler,
    handler?: ErasedHandler,
  ): Server<Registry, Ctx, HookOutput> {
    return this.route("GET", path, schemaOrHandler, handler)
  }

  /**
   * Register a **typed SSE route** - an endpoint streaming `text/event-stream` whose event
   * payloads are contracted by `schema.sse`. It is a GET route, or a POST route when the schema
   * declares a `body` (a GET carries none): the body validates as on any POST, and the client sends
   * it with `.subscribe(onEvent, { body })` - the shape of a chat stream that posts its prompt. The handler receives the validated context plus a
   * {@link TypedSSEStream}: `stream.send(event)` is compile-time-checked against the schema and
   * JSON-serialized into the SSE `data:` field. The typed client sees the marker and grows a
   * `.subscribe(onEvent)` for the route with the same payload type - end-to-end typed streaming.
   *
   *   import { streaming } from "@nifrajs/core/sse"   // .use(streaming()) enables .sse()
   *   const app = server().use(streaming()).sse("/feed", { sse: t.object({ id: t.integer(), title: t.string() }) },
   *     async (c, stream) => {
   *       stream.send({ id: 1, title: "hello" })          // typed
   *       await waitForDisconnect(stream.signal)
   *     },
   *     { keepAlive: 5_000 })
   *
   *   // client: const off = api.feed.subscribe((post) => console.log(post.title))
   *
   * `init` passes through to the underlying {@link sse} helper (`keepAlive`, `maxBufferedBytes`,
   * extra headers). The connection closes when the handler resolves, `stream.close()` runs, or the
   * client disconnects (`stream.signal`). Query/body schemas validate exactly as on any other route.
   */
  sse<Path extends string, S extends RouteSchema & { sse: StandardSchemaV1 }>(
    path: Path,
    schema: S,
    run: (
      context: Context<Path, S> & Ctx,
      stream: TypedSSEStream<InferOutput<S["sse"]>>,
    ) => void | Promise<void>,
    init?: SSEInit,
  ): Server<
    AddRoute<R, SseMethodOf<S>, Path, RouteInfoFor<Path, S, Response, HookOutput>>,
    Ctx,
    HookOutput
  > {
    const handler = (context: Context<Path, S> & Ctx): Response =>
      requireSseRuntime(this.sseRuntime).response(context, (stream) => run(context, stream), init)
    return this.route(
      schema.body ? "POST" : "GET",
      path,
      schema,
      handler as ErasedHandler,
    ) as Server<
      AddRoute<R, SseMethodOf<S>, Path, RouteInfoFor<Path, S, Response, HookOutput>>,
      Ctx,
      HookOutput
    >
  }

  post<Path extends string, S extends RouteSchema, H extends Handler<Path, S, Ctx>>(
    path: Path,
    schema: S,
    handler: H,
  ): Server<
    AddRoute<R, "POST", Path, RouteInfoFor<Path, S, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  post<Path extends string, H extends Handler<Path, RouteSchema, Ctx>>(
    path: Path,
    handler: H,
  ): Server<
    AddRoute<R, "POST", Path, RouteInfoFor<Path, Record<never, never>, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  post(
    path: string,
    schemaOrHandler: RouteSchema | ErasedHandler,
    handler?: ErasedHandler,
  ): Server<Registry, Ctx, HookOutput> {
    return this.route("POST", path, schemaOrHandler, handler)
  }

  put<Path extends string, S extends RouteSchema, H extends Handler<Path, S, Ctx>>(
    path: Path,
    schema: S,
    handler: H,
  ): Server<
    AddRoute<R, "PUT", Path, RouteInfoFor<Path, S, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  put<Path extends string, H extends Handler<Path, RouteSchema, Ctx>>(
    path: Path,
    handler: H,
  ): Server<
    AddRoute<R, "PUT", Path, RouteInfoFor<Path, Record<never, never>, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  put(
    path: string,
    schemaOrHandler: RouteSchema | ErasedHandler,
    handler?: ErasedHandler,
  ): Server<Registry, Ctx, HookOutput> {
    return this.route("PUT", path, schemaOrHandler, handler)
  }

  patch<Path extends string, S extends RouteSchema, H extends Handler<Path, S, Ctx>>(
    path: Path,
    schema: S,
    handler: H,
  ): Server<
    AddRoute<R, "PATCH", Path, RouteInfoFor<Path, S, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  patch<Path extends string, H extends Handler<Path, RouteSchema, Ctx>>(
    path: Path,
    handler: H,
  ): Server<
    AddRoute<R, "PATCH", Path, RouteInfoFor<Path, Record<never, never>, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  patch(
    path: string,
    schemaOrHandler: RouteSchema | ErasedHandler,
    handler?: ErasedHandler,
  ): Server<Registry, Ctx, HookOutput> {
    return this.route("PATCH", path, schemaOrHandler, handler)
  }

  delete<Path extends string, S extends RouteSchema, H extends Handler<Path, S, Ctx>>(
    path: Path,
    schema: S,
    handler: H,
  ): Server<
    AddRoute<R, "DELETE", Path, RouteInfoFor<Path, S, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  delete<Path extends string, H extends Handler<Path, RouteSchema, Ctx>>(
    path: Path,
    handler: H,
  ): Server<
    AddRoute<R, "DELETE", Path, RouteInfoFor<Path, Record<never, never>, OutputOf<H>, HookOutput>>,
    Ctx,
    HookOutput
  >
  delete(
    path: string,
    schemaOrHandler: RouteSchema | ErasedHandler,
    handler?: ErasedHandler,
  ): Server<Registry, Ctx, HookOutput> {
    return this.route("DELETE", path, schemaOrHandler, handler)
  }

  /**
   * Declare an **MCP tool** an agent can call (via `nifra mcp`, or a mounted MCP endpoint): a typed
   * `POST /_nifra/tool/<name>` route whose `input`/`output` schemas contract the call and surface in
   * `tools/list`. Requires `.use(mcp())` - without it, `.tool()` is a registration error, so an
   * ordinary HTTP app never bundles the MCP wiring. Siblings: {@link resource}, {@link prompt}.
   *
   *   import { mcp } from "@nifrajs/core/mcp"
   *   const app = server().use(mcp()).tool(
   *     "search",
   *     { description: "Search posts", input: t.object({ q: t.string() }) },
   *     ({ q }) => findPosts(q),
   *   )
   */
  tool<
    Name extends string,
    S extends {
      description: string
      input: StandardSchemaV1
      output?: StandardSchemaV1
      annotations?: ToolAnnotations
    },
    H extends (
      input: InferOutput<S["input"]>,
      ctx: Context & Ctx,
    ) => MaybePromise<S["output"] extends StandardSchemaV1 ? InferOutput<S["output"]> : unknown>,
  >(
    name: Name,
    config: S,
    handler: H,
  ): Server<
    AddRoute<
      R,
      "POST",
      `/_nifra/tool/${Name}`,
      RouteInfoFor<
        `/_nifra/tool/${Name}`,
        S["output"] extends StandardSchemaV1
          ? { body: S["input"]; response: S["output"] }
          : { body: S["input"] },
        OutputOf<H>,
        HookOutput
      >
    >,
    Ctx,
    HookOutput
  >
  tool(
    name: string,
    config: {
      description: string
      input: StandardSchemaV1
      output?: StandardSchemaV1
      annotations?: ToolAnnotations
    },
    handler: (input: unknown, ctx: Context & Ctx) => unknown,
  ): Server<Registry, Ctx, HookOutput> {
    const plan = requireMcpRuntime(this.mcpRuntime).tool(
      name,
      config,
      handler as (input: unknown, context: Context) => unknown,
    )
    this.register("POST", plan.path, plan.schema, plan.run as (context: never) => unknown)
    // Tag the just-registered descriptor as an MCP tool. `tool` is readonly on RouteDescriptor (an
    // introspection field), so write it through a narrow mutable view - not `any`.
    const lastRoute = this.catalog.lastDescriptor()
    if (lastRoute) {
      ;(lastRoute as { tool?: RouteDescriptor["tool"] }).tool = plan.descriptor
    }
    return this as Server<Registry, Ctx, HookOutput>
  }

  /**
   * Declare an MCP **resource** - read-only data an agent can fetch through `nifra mcp` (app config, a
   * generated document, …). `read` runs in the app process, so capture whatever app state it needs in the
   * closure. `uri` is the MCP resource identifier (e.g. `"myapp://config"`). The sibling of {@link tool}
   * for the resource half of MCP.
   */
  resource(
    uri: string,
    config: { readonly name: string; readonly description?: string; readonly mimeType?: string },
    read: McpResourceDescriptor["read"],
  ): Server<R, Ctx, HookOutput> {
    this.assertConfigurable("resource()")
    this.mcpResourceList.push(requireMcpRuntime(this.mcpRuntime).resource(uri, config, read))
    return this
  }

  /**
   * Declare an MCP **prompt** - a reusable prompt template an agent can fetch through `nifra mcp`.
   * `handler` receives the caller's arguments and returns the rendered messages.
   */
  prompt(
    name: string,
    config: { readonly description: string; readonly arguments?: readonly PromptArgument[] },
    handler: McpPromptDescriptor["handler"],
  ): Server<R, Ctx, HookOutput> {
    this.assertConfigurable("prompt()")
    this.mcpPromptList.push(requireMcpRuntime(this.mcpRuntime).prompt(name, config, handler))
    return this
  }

  /** The MCP resources declared via {@link resource} - enumerated by `nifra mcp`. */
  mcpResources(): readonly McpResourceDescriptor[] {
    return this.mcpResourceList
  }

  /** The MCP prompts declared via {@link prompt} - enumerated by `nifra mcp`. */
  mcpPrompts(): readonly McpPromptDescriptor[] {
    return this.mcpPromptList
  }

  /**
   * Register a **WebSocket** route. The connection upgrades on a `GET` to `path` carrying
   * `Upgrade: websocket`. The handshake runs the chain an HTTP `GET` registered here would: the
   * `authenticate()` stages, `derive`s and `beforeHandle`s added before this call, then the optional
   * `handler.upgrade(c)`. Any of them may reject (a `Response`, a `status(...)`, a failed auth stage);
   * `upgrade()` may seed per-connection `ws.data`. To keep a socket public, register it before the
   * guard. WebSockets are served by the
   * adapter (`listen()`, `@nifrajs/node`, `@nifrajs/deno`, `toFetchHandler`) - not by bare `app.fetch`, which
   * has no socket (a WS path through `app.fetch` is a normal HTTP response).
   *
   * The route also enters the type-level registry (under the pseudo-method `"WS"`), so the typed
   * client grows a `.ws()` handle for it: `messageSchema` types what the client may `send`,
   * `sendSchema` types the frames it receives. Passing explicit type arguments (`ws<MyData>(…)`)
   * defeats path-literal inference and skips the registry entry - the route still serves, it is just
   * invisible to `client<App>`; prefer typing `data` via `upgrade()`'s return.
   *
   *   app.ws("/chat", { open: (ws) => ws.send("hi"), message: (ws, data) => ws.send(data) })
   */
  ws<
    Data = unknown,
    Schema extends StandardSchemaV1 | undefined = undefined,
    Send extends StandardSchemaV1 | undefined = undefined,
    Path extends string = string,
  >(
    path: Path,
    handler: WebSocketHandler<Data, EnvOf<Ctx>, Schema, Send, Ctx>,
  ): string extends Path
    ? Server<R, Ctx, HookOutput>
    : Server<AddRoute<R, "WS", Path, WsRouteInfoFor<Path, Schema, Send>>, Ctx, HookOutput> {
    this.assertConfigurable("ws()")
    // Boot-time guard: the WS runtime is a subpath (`@nifrajs/core/ws`) so no-WebSocket apps don't
    // bundle it. Registration is the loud, early failure point - never the first connection.
    const runtime = requireWsRuntime(this.wsRuntime)
    if (handler.validateSend === true && handler.sendSchema === undefined) {
      throw new RouteConfigError(
        "INVALID_WS_SEND_VALIDATION",
        `route WS ${path}: validateSend requires sendSchema`,
      )
    }
    // If native pub/sub was already attached before adding `validateSend`, clear it so broadcasts use the JS loop.
    if (handler.validateSend === true) {
      this.wsHasValidatedSend = true
      this.nativePublish = undefined
    }
    this.topics ??= runtime.createTopics()
    // A `messageSchema` wraps `message` with validation once, here - every adapter then dispatches
    // already-validated, typed messages (Bun/Deno/Node/Workers) with no per-adapter code.
    const wrapped = runtime.wrapHandler(handler as WebSocketHandler, this.protoPoisoning)
    const upgrade = runtime.upgradeStep(wrapped)
    for (const form of expandOptionalParams(path)) {
      // The chain an HTTP `GET` to `form` would capture now, ending in `upgrade()` instead of a
      // handler. `afterHandle` and `around` are left out: they wrap a response, and an accepted
      // handshake has none.
      const { entry, assurance, descriptor } = this.prepareRoute(
        "WS",
        form,
        wrapped.capabilities === undefined ? undefined : { capabilities: wrapped.capabilities },
        upgrade,
      )
      const chain = { ...entry, afterHandle: [] }
      this.wsRouter.add("GET", form, {
        handler: wrapped,
        chain: { ...chain, program: compileRouteProgram({ ...chain, bodySchema: undefined }) },
      })
      this.wsRoutes.push({ path: form, capabilities: descriptor.capabilities, assurance, chain })
    }
    wsChanges += 1
    return this as never
  }

  /**
   * Broadcast `data` to every WebSocket connection subscribed to `topic` (via `ws.subscribe(topic)`).
   * Uses the configured {@link ServerOptions.topicAdapter}, or the in-process topic registry by
   * default. Await the result when a custom adapter publishes asynchronously.
   */
  publish(topic: string, data: string | ArrayBufferView | ArrayBuffer): void | Promise<void> {
    // Native-pubsub mode (Bun, no validated-send route): one native broadcast to every subscriber, no
    // per-connection JS loop. Bound only after `listen()`; before that (or off Bun) the adapter runs.
    if (this.nativePublish !== undefined) {
      this.nativePublish(topic, data)
      return
    }
    // With no custom adapter and no `app.ws()` route, no registry exists and this is a no-op.
    return this.topics?.publish(topic, data)
  }

  private route(
    method: Method,
    path: string,
    schemaOrHandler: RouteSchema | ErasedHandler,
    handler?: ErasedHandler,
  ): Server<Registry, Ctx, HookOutput> {
    let rawHandler: ErasedHandler
    let schema: RouteSchema | undefined
    if (handler !== undefined) {
      schema = schemaOrHandler as RouteSchema
      rawHandler = handler
    } else {
      schema = undefined
      rawHandler = schemaOrHandler as ErasedHandler
    }
    this.register(method, path, schema, rawHandler)
    // The accumulated registry type is compile-time only; the same instance
    // carries every route, so the public methods re-type `this` per call.
    return this as Server<Registry, Ctx, HookOutput>
  }

  /**
   * Low-level route registration shared by the inline builder and `implement()`.
   * Captures the server's current `derive`/`decorate` chain into the route - this
   * is the "compiled", order-scoped per-route chain.
   */
  register(
    method: string,
    path: string,
    schema: RouteSchema | undefined,
    handler: (context: never) => unknown,
  ): void {
    this.registerBatch([{ method, path, schema, handler }])
  }

  /** Register a contract/group route batch atomically. Every route captures the same current chain it
   * would capture through {@link register}; no route becomes visible unless the full batch validates.
   *
   * A path ending in optional parameters (`/users/:id?`) is one catalog route per concrete pattern,
   * so reflection, OpenAPI, evidence and the typed client all see ordinary routes. */
  registerBatch(
    routes: readonly {
      readonly method: string
      readonly path: string
      readonly schema: RouteSchema | undefined
      readonly handler: (context: never) => unknown
    }[],
  ): void {
    this.assertConfigurable("route registration")
    const staged: CatalogRoute[] = []
    for (const { method, path, schema, handler } of routes) {
      for (const form of expandOptionalParams(this.prefixed(path))) {
        staged.push(this.prepareRoute(method, form, schema, handler))
      }
    }
    this.catalog.addBatch(staged)
  }

  /** Join a group scope's prefix BEFORE compilation, so the pattern, the reflected descriptor, the
   * capability guard, the ledger record, and assurance path matching all see the one served path. */
  private prefixed(path: string): string {
    const prefix = this.routePrefix
    if (prefix === "") return path
    if (path === "/") return prefix
    // Checked here, not left to the pattern compiler: `"/api" + "users"` is a valid-looking path
    // (`/apiusers`) that would silently escape the group instead of failing.
    if (path[0] === "/") return prefix + path
    throw new RouteConfigError(
      "INVALID_PATH",
      `group(${JSON.stringify(prefix)}) route path must start with "/": ${JSON.stringify(path)}`,
    )
  }

  private prepareRoute(
    method: string,
    path: string,
    schema: RouteSchema | undefined,
    handler: (context: never) => unknown,
  ): CatalogRoute {
    const staticResponse = staticResponseDefinition(handler)
    // A handler carrying this marker checks the Origin itself (web page actions), so the default stays out.
    const ownsFormOrigin = Reflect.get(handler, Symbol.for("nifra.route.ownsFormOrigin")) === true
    schema = withTextSlots(schema)
    // Route provenance for the CLI's capability walk, which sets NIFRA_ROUTE_SITES while it loads the
    // app: the module that registered the route, read where a static scan cannot see the path.
    if (
      hookAuditRuntime &&
      process.env.NODE_ENV !== "production" &&
      process.env.NIFRA_ROUTE_SITES === "1"
    ) {
      const site = captureCallerSite()
      if (site !== undefined) tagRouteSite(this, `${method.toUpperCase()} ${path}`, site)
    }
    const compiled = compileRouteOptions(
      {
        maxBodyBytes: this.maxBodyBytes,
        activeAssurance: this.activeAssurance,
        globalAssurance: this.globalAssurance,
        decorations: this.decorations,
        onCapabilityUse: this.onCapabilityUse,
        capabilityInterceptors: this.capabilityInterceptors,
        capabilityObservers: this.capabilityObservers,
        effectLedgerRuntime: this.effectLedgerRuntime,
        idempotencyRuntime: this.idempotencyRuntime,
        responseContractRuntime: this.responseContractRuntime,
        derives: this.derives,
        authStages: this.authStages,
        beforeHandleHooks: this.beforeHandleHooks,
        afterHandleHooks: this.afterHandleHooks,
        onErrorHooks: this.onErrorHooks,
        aroundHooks: this.aroundHooks,
        defaultOnValidationError: this.defaultOnValidationError,
      },
      method,
      path,
      schema,
      handler,
    )
    const {
      pattern,
      bodyLimit,
      capabilities,
      routeDecorations,
      hasDecorations,
      idempotent,
      ledgered,
      responseContract,
      lanes,
      routeAssurance,
    } = compiled
    // A schema that writes its answer its own way (`t.bytes()`) wraps every stage that can answer.
    const stages = withAnswerSteps(schema, method, path, {
      handler,
      beforeHandle: this.beforeHandleHooks,
      afterHandle: this.afterHandleHooks,
      onError: this.onErrorHooks,
    })
    handler = stages.handler
    const { beforeHandle, afterHandle, onError } = stages
    if (idempotent !== undefined && this.idempotencyRuntime !== undefined) {
      handler = this.idempotencyRuntime.wrapHandler(handler)
    }
    const { bare, fusedQuery, fusedBody } = lanes
    // Composite-input routes and hook-only routes share the lifecycle builders; simple shapes use
    // their narrower runners.
    const fusedLifecycle =
      lanes.fusedLane === "hooks" ||
      lanes.fusedLane === "inputs" ||
      (lanes.fusedLane === "query" && schema?.params !== undefined)
    // The fused chains keep the arrays they are built from, and `beforeHandle()` inserts into the live
    // ones ahead of `beforeHandler()` guards, so the entry and the fused chains share one snapshot of
    // this route's.
    const derivesSnapshot = [...this.derives]
    const beforesSnapshot = [...beforeHandle]
    const aftersSnapshot = [...afterHandle]
    const onErrorSnapshot = onError.length === 0 ? NO_ERROR_HOOKS : [...onError]
    const fusedHooks: FusedHooks | undefined = fusedLifecycle
      ? {
          handler: handler as unknown as InternalHandler,
          derives: derivesSnapshot,
          befores: beforesSnapshot,
          afters: aftersSnapshot,
          errors: onErrorSnapshot,
          decorations: hasDecorations ? routeDecorations : undefined,
        }
      : undefined
    // The Node-direct dispatcher (`!webFast`) prefers these runners over the generic program. Only the
    // body-only runner also feeds the Web wrapper; the lifecycle lanes build their own Web closure.
    const fusedBodyRunner = fusedBody
      ? this.buildFusedBodyRunner(
          handler as InternalHandler,
          schema?.body as StandardSchemaV1,
          schema?.params,
          hasDecorations ? routeDecorations : undefined,
          bodyLimit ?? UNLIMITED_BODY_BYTES,
        )
      : fusedHooks !== undefined
        ? this.buildFusedLifecycleRunner(fusedHooks, schema, bodyLimit ?? UNLIMITED_BODY_BYTES)
        : undefined
    const fusedWeb =
      bare && this.aroundHooks.length === 0
        ? this.buildFusedWeb(
            handler as InternalHandler,
            hasDecorations ? routeDecorations : undefined,
            isContextlessNoArgArrow(handler),
            bodyLimit ?? UNLIMITED_BODY_BYTES,
          )
        : fusedQuery
          ? this.buildFusedQueryWeb(
              handler as InternalHandler,
              hasDecorations ? routeDecorations : undefined,
              schema?.query,
              schema?.params,
              bodyLimit ?? UNLIMITED_BODY_BYTES,
            )
          : fusedBody
            ? this.buildFusedBodyWeb(fusedBodyRunner as FusedBodyRunner)
            : fusedHooks !== undefined
              ? this.buildFusedLifecycleWeb(fusedHooks, schema, bodyLimit ?? UNLIMITED_BODY_BYTES)
              : undefined
    const program = compileRouteProgram({
      schema,
      handler: handler as InternalHandler,
      derives: this.derives,
      authStages: compiled.authStages,
      beforeHandle,
      afterHandle,
      onError,
      decorations: routeDecorations,
      hasDecorations,
      bodySchema: schema?.body,
      bodyLimit,
      responseContract,
    })
    const contextless =
      lanes.bare && this.aroundHooks.length === 0 && isContextlessNoArgArrow(handler)
    const execution = compileRouteExecutionPlan({
      lane: lanes.lane,
      contextless,
      hasAround: this.aroundHooks.length > 0,
      hasLedger: ledgered !== undefined,
      fusedWeb,
      fusedBody: fusedBodyRunner,
      fusedLane: lanes.fusedLane,
    })
    const registeredEntry: RouteEntry = {
      handler: handler as InternalHandler,
      staticResponse,
      schema,
      bodyLimit,
      idempotent,
      ledgered,
      responseContract,
      derives: derivesSnapshot,
      authStages: [...compiled.authStages],
      decorations: routeDecorations,
      hasDecorations,
      beforeHandle: beforesSnapshot,
      afterHandle: aftersSnapshot,
      onError: onErrorSnapshot,
      lifecycleHookLane: lanes.lifecycleHookLane,
      formOriginGuard: !ownsFormOrigin && guardsBodylessForm(method, schema?.body !== undefined),
      around: [...this.aroundHooks],
      execution,
      program,
    }
    const descriptor: RouteDescriptor = {
      method,
      path,
      schema,
      ...(responseContract === undefined
        ? {}
        : { responseContract: responseContract.runtime.mode }),
      ...(capabilities.length > 0 ? { capabilities } : {}),
      ...(schema?.family === true ? { family: true } : {}),
    }
    return {
      method,
      path,
      pattern,
      entry: registeredEntry,
      descriptor,
      assurance: routeAssurance,
    }
  }

  /** @internal Symbol-keyed install seam for the `responseContract()` plugin. Off the public typed surface. */
  [INSTALL_RESPONSE_CONTRACT](runtime: ResponseContractRuntime): void {
    this.assertConfigurable("responseContract()")
    this.responseContractRuntime = runtime
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      recordLateInstall(
        this,
        "responseContract",
        this.catalog
          .entries()
          .filter(
            ({ entry }) =>
              entry.responseContract === undefined &&
              (entry.schema?.response !== undefined || entry.schema?.errors !== undefined),
          )
          .map((route) => `${route.method} ${route.path}`),
      )
  }

  /** @internal Symbol-keyed install seam for the response observer plugin. */
  [INSTALL_RESPONSE_OBSERVER](runtime: ResponseObserverRuntime): ResponseObserverMethods {
    this.assertConfigurable("responseObserver()")
    const methods = runtime.install({
      assertConfigurable: (operation) => this.assertConfigurable(operation),
      addResponseHook: (web, node, headerOnly = false, render) => {
        const first = this.onResponseHooks.length === 0
        this.onResponseHooks.push(web)
        if (
          render !== undefined &&
          first &&
          this.idempotencyRuntime === undefined &&
          this.responseBodyTag !== undefined
        ) {
          this.responseBodyTag.renderJson = render
          this.renderBodyAnchor = web
        }
        if (hookAuditRuntime && process.env.NODE_ENV !== "production")
          tagHook(web, headerOnly ? "responseHeaders" : "onResponse", this)
        this.onNodeResponseHooks.push(node)
        if (node === undefined) this.nodeResponseHooksComplete = false
        if (!headerOnly) this.bunNativeResponseHeadersOnly = false
      },
      enableResponseBodyTagging: () => this.enableResponseBodyTagging(),
      responseBodyOwners: () => this.responseBodyOwners,
      renderFailed: (error, request) =>
        emitRequestErrorLog(
          this.logger,
          this.errorLogDetail,
          error,
          { req: request },
          "render-time body hook failed; replies fall back to onResponseBody",
        ),
    })
    Object.assign(this, methods)
    return methods
  }

  /** @internal Symbol-keyed install seam for the `idempotency()` plugin. Off the public typed surface. */
  [INSTALL_IDEMPOTENCY](runtime: IdempotencyRuntime): void {
    this.assertConfigurable("idempotency()")
    this.idempotencyRuntime = runtime
    // A stored reply is replayed to any client, so it must be the identity one the hooks then encode.
    if (this.responseBodyTag !== undefined) delete this.responseBodyTag.renderJson
  }

  /** @internal Symbol-keyed install seam for the `mcp()` plugin. Off the public typed surface. */
  [INSTALL_MCP](runtime: McpRuntime): void {
    this.assertConfigurable("mcp()")
    this.mcpRuntime = runtime
  }

  /** @internal Symbol-keyed install seam for the `notFound()` plugin. Off the public typed surface. */
  [INSTALL_NOT_FOUND](lane: NotFoundLane): void {
    this.assertConfigurable("notFound()")
    this.notFoundLane = lane
  }

  /** @internal Symbol-keyed install seam for the `nodeDirect()` plugin. Off the public typed surface. */
  [INSTALL_NODE_DIRECT](runtime: NodeOutcomeRuntime): void {
    this.assertConfigurable("nodeDirect()")
    this.nodeOutcomeRuntime = runtime
  }

  /** @internal An adapter reports a failure no response hook saw (a hook that threw past `fetch`, a
   * response the runtime refused to write), logged as Bun's `listen()` logs one. */
  [REPORT_ERROR](error: unknown): void {
    emitRequestErrorLog(this.logger, this.errorLogDetail, error, undefined)
  }

  /** @internal Symbol-keyed install seam for the `streaming()` plugin. Off the public typed surface. */
  [INSTALL_SSE](runtime: SseRuntime): void {
    this.assertConfigurable("streaming()")
    this.sseRuntime = runtime
  }

  /** @internal Symbol-keyed install seam for the `websocket()` plugin. Off the public typed surface. */
  [INSTALL_WS](runtime: WsRuntime): void {
    this.assertConfigurable("websocket()")
    this.wsRuntime = runtime
    runtime.pub(
      this,
      () => this.nativePub(),
      (p) => {
        this.nativePublish = p
      },
    )
  }

  private nativePub(): boolean {
    return (
      this.wsRoutes.length > 0 &&
      this.options.topicAdapter === undefined &&
      !this.mountsTakeUpgrades() &&
      !this.wsHasValidatedSend
    )
  }

  /**
   * @internal The runtime Bun serves this app's WebSocket upgrades with, asked by `listen()` and by a
   * parent that mounts this app: `undefined` while nothing here can take one, `null` when something
   * can but no runtime is at hand. A mounted Nifra app answers through this same seam, so mounting an
   * app without a WebSocket route needs no runtime; a resolver without the seam cannot say, so it
   * counts. `seen` ends a mount cycle (an app mounted under itself to alias a prefix).
   */
  [GET_WS_RUNTIME](seen?: Set<unknown>): WsRuntime | null | undefined {
    return this.wsRoutes.length > 0 ? this.wsRuntime : this.mountedWsRuntime(seen)
  }

  /** The `[GET_WS_RUNTIME]` answer for the apps mounted here alone, whatever this app's own routes. */
  private mountedWsRuntime(seen: Set<unknown> = new Set()): WsRuntime | null | undefined {
    if (seen.has(this)) return
    seen.add(this)
    let found: WsRuntime | null | undefined
    for (const mount of this.fetchMounts) {
      const runtime = mount.wsRuntime?.(seen)
      if (runtime === undefined) continue
      found = this.wsRuntime ?? runtime
      if (found) return found
    }
    return found
  }

  /** Whether an app mounted here takes WebSocket upgrades. Worked out again only after a `ws()` or a
   * `mount()` somewhere, so the upgrade check on a plain request costs one comparison. */
  private mountsTakeUpgrades(): boolean {
    if (this.wsMountsCheckedAt !== wsChanges) {
      this.wsMountsLive = this.mountedWsRuntime() !== undefined
      this.wsMountsCheckedAt = wsChanges
    }
    return this.wsMountsLive
  }

  /**
   * Merge another server's routes into this one - the composition escape hatch for large apps.
   *
   * WHY: the fluent chain accumulates one type-alias level per route, and TypeScript resolves
   * that stack in one recursion - a single chain hits TS2589 at ~95 routes. Groups keep every
   * chain short: build each domain (`listings`, `agents`, …) as its own `server()` (its registry
   * resolves independently), then `app.merge(listings).merge(agents)` - each merge adds ONE level
   * regardless of group size. 300+ routes stay fully typed (see many-routes.test-d.ts). The
   * other escape hatch is contract-first `implement()`, whose registry is a single object type.
   *
   * Semantics: merged routes keep the chains captured where they were DEFINED - the group's
   * `derive`/`decorate`/`beforeHandle`/`afterHandle`/`onError`/`around` apply to its routes
   * exactly as they did standalone, so a group wires its own plugins. The same locality rule
   * covers the group's `onRequest` hooks: they run only for requests that route to the GROUP's
   * routes, and for an `OPTIONS` preflight to a path they serve (a `bodyLimit()` mounted on an uploads group must not start gating the whole app
   * because the app composed it in), and the group's global assurance follows its hooks onto
   * exactly those routes. A group with hooks but NO routes is a middleware bundle - its hooks
   * can only mean app-wide intent, so they are appended globally, unchanged. Response-side hooks
   * (`onResponse`/`onResponseFinalized`) are appended to this server's. This server's
   * route-scoped chains do NOT retroactively wrap merged routes (order-scoped, like routes
   * registered before a `derive`). Fail closed: a path+method collision throws
   * `RouteConfigError` at merge time, and a group with WebSocket routes or mounts is refused
   * (register those on the parent).
   *
   * What this server's `.use()`, made BEFORE the merge, covers on a merged route versus a
   * `group()` route:
   *
   *   | installed on this server                   | group() route | merge()d route                 |
   *   | ------------------------------------------ | ------------- | ------------------------------ |
   *   | derive/decorate/beforeHandle/afterHandle,  | yes           | no - wire it on the merged     |
   *   | onError/around, authenticate, route-scoped |               | server                         |
   *   | assurance                                  |               |                                |
   *   | onRequest/onResponse/responseHeaders hooks | yes           | yes (app-wide)                 |
   *   | responseContract()                         | yes           | yes, when the route declares a |
   *   |                                            |               | response and its own server    |
   *   |                                            |               | installed no contract          |
   *   | effectLedger()                             | yes           | yes, when the route declares   |
   *   |                                            |               | capabilities and has no ledger |
   *   | idempotency()                              | yes           | the merged server's own; a     |
   *   |                                            |               | route declaring it without one |
   *   |                                            |               | is refused at registration     |
   *
   * The response contract and the ledger can only add a check or a record, so a merged route is
   * recompiled under them. A runtime installed AFTER the merge covers neither kind of route.
   *
   * In development, {@link ServerOptions.unusedScopedHooks} reports a hook followed only by merges and
   * a contract or ledger installed after the routes it would cover; `nifra check` reports a merge whose
   * server authenticates none of its routes under this server's `authenticate()` (NF-C043).
   */
  merge<R2 extends Registry, Ctx2, HookOutput2>(
    other: Server<R2, Ctx2, HookOutput2>,
  ): Server<R & R2, Ctx, HookOutput> {
    this.assertConfigurable("merge()")
    if (!(other instanceof Server)) {
      // A server from another copy of this package reaches this copy's private request state through
      // symbols it does not share, and would fail per request. The boot warning names the copies.
      throw new TypeError(
        hookAuditRuntime && process.env.NODE_ENV !== "production"
          ? mergeRefusal()
          : "merge() requires a server() from this copy of @nifrajs/core",
      )
    }
    if (this.routePrefix !== "") {
      // The merged routes were compiled under their own paths; adopting them here would publish them
      // OUTSIDE the prefix while looking like part of the group.
      throw new RouteConfigError(
        "INVALID_PATH",
        "merge() inside a group cannot prefix compiled routes - merge on the parent",
      )
    }
    const source = other as Server<Registry, EmptyContext>
    if (source.wsRoutes.length > 0 || source.fetchMounts.length > 0) {
      throw new RouteConfigError(
        "INVALID_PATH",
        "merge() does not carry WebSocket routes or mounts - register them on the parent server",
      )
    }
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      noteMergeAuthGap(
        this,
        this.authStages,
        this.activeAssurance,
        source.catalog.entries(),
        source.globalAssurance,
      )
    this.adopt(source, undefined, 0)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      noteMergedRoutes(this, source.catalog.size)
    return this as Server<R & R2, Ctx, HookOutput>
  }

  /**
   * Declare routes under a static path prefix, with the prefix in the typed client, `routes()`,
   * OpenAPI, capability events, and the effect ledger - the counterpart of Hono's `route()`,
   * Elysia's `group()`, and Fastify's `register({ prefix })`.
   *
   *   app
   *     .derive(session)
   *     .group("/admin", (admin) =>
   *       admin.beforeHandle(requireAdmin).get("/users", listUsers).get("/users/:id", getUser),
   *     )
   *     .get("/", home)          // not covered by requireAdmin
   *
   * The builder receives a scope that INHERITS this server's route chain as it stands at the call
   * (`derive`/`decorate`/`authenticate`/`beforeHandle`/`afterHandle`/`onError`/`around`, assurance,
   * capability interceptors, installed runtimes, applied plugins), exactly as a route declared here
   * would. {@link merge} documents how that differs for a merged server. A plugin this server already applied is in effect for the group: the group's `use()` of
   * that same instance does nothing, and its `use()` of another instance under the same name throws a
   * `RouteConfigError` (`PLUGIN_RECONFIGURED`), because that instance could never replace the parent's.
   * A plugin the group applies still shares the parent's copy of a dependency it `use()`s itself.
   * What it adds stays in the group: its chain additions apply only to its own routes, and its
   * request/response hooks (`onRequest`, `onResponse`, `responseHeaders`, `onResponseFinalized`, and
   * middleware bundles that use them) run only for requests whose path is the prefix or below it.
   * Per-route authorization belongs in `authenticate`/`beforeHandle`, which are compiled into each
   * route; request hooks are path prefilters.
   *
   * The prefix is static text - `"/api"`, `"/api/v1"` - validated when declared: no params,
   * wildcards, empty or dot segments, percent-escapes, or trailing slash. A group's `"/"` route
   * serves the prefix itself. Groups nest (`"/api"` then `"/v1"` serves `/api/v1/...`).
   *
   * Fail closed: the builder must synchronously return the scope it was given; a collision with an
   * existing route throws `RouteConfigError` and adds none of the group's routes; `.ws()`, mounts,
   * MCP `.tool()`s, and `merge()` inside a group are refused (register them on the parent). Once the
   * builder returns, the scope is closed - a leaked reference cannot add routes later.
   */
  group<const P extends string, R2 extends Registry, Ctx2, HookOutput2>(
    prefix: P,
    build: (group: Server<EmptyRegistry, Ctx, HookOutput>) => Server<R2, Ctx2, HookOutput2>,
  ): Server<R & PrefixRegistry<P, R2>, Ctx, HookOutput> {
    this.assertConfigurable("group()")
    if (typeof prefix !== "string" || !GROUP_PREFIX.test(prefix)) {
      throw new RouteConfigError(
        "INVALID_PATH",
        `group() prefix must be a static path like "/api/v1": ${JSON.stringify(prefix)}`,
      )
    }
    const fullPrefix = this.routePrefix + prefix
    const scope = new Server<Registry, EmptyContext>(this.options)
    scope.routePrefix = fullPrefix
    scope.inheritedStatics = { ...this.inheritedStatics, ...this.staticResponseHeaders?.record }
    for (const key of GROUP_CHAIN) (scope[key] as unknown[]).push(...this[key])
    for (const key of SERVER_RUNTIMES)
      (scope as unknown as Record<string, unknown>)[key] = this[key]
    Object.assign(scope.decorations, this.decorations)
    // A plugin already applied here is already in effect for the group (its chain was copied above
    // and its request hooks are app-wide), so re-applying it would run it twice per request. The
    // group's own plugins are NOT copied back: they are scoped, and a parent `use()` of the same
    // plugin must still apply it to the parent's routes. The response observer is the exception: it
    // installs methods bound to the server it is applied to, so the scope must be free to install its
    // own (re-applying it registers no hook, so nothing can run twice).
    for (const [name, plugin] of this.appliedPlugins) {
      if (name !== "nifra:response-observer") scope.appliedPlugins.set(name, plugin)
    }
    scope.inheritedPlugins = new Map(scope.appliedPlugins)
    let built: unknown
    try {
      built = build(scope as never)
      // Only `listen()` seals a server, so a scope sealed here was served on its own - without this
      // server's request hooks - which a group must never be.
      if (scope.sealed) built = undefined
    } finally {
      // Closed on every exit, including a throw: an async continuation or a leaked reference must
      // not register routes that nothing will ever adopt.
      scope.sealed = true
    }
    const label = `group(${JSON.stringify(fullPrefix)})`
    if (built !== scope) {
      throw new TypeError(`${label} builder must return its group synchronously`)
    }
    if (
      scope.wsRoutes.length > 0 ||
      scope.fetchMounts.length > 0 ||
      scope.catalog.entries().some((route) => route.descriptor.tool !== undefined)
    ) {
      throw new RouteConfigError(
        "INVALID_PATH",
        `${label} cannot hold ws(), mount, or MCP tool routes - add them to the parent`,
      )
    }
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      sealHookAudit(scope, scope.catalog.size, scope.wsRoutes.length, this.logger)
    this.adopt(scope, fullPrefix, this.globalAssurance.length)
    return this as Server<R & PrefixRegistry<P, R2>, Ctx, HookOutput>
  }

  /**
   * Take over another server's routes and hooks - the shared core of {@link merge} and {@link group}.
   * `prefix` selects group semantics: hooks are scoped to requests under the prefix (response hooks
   * included), and the source's global assurance past `inheritedGlobal` (what it copied from this
   * server) is folded into its routes. Without a prefix, merge semantics: request hooks are scoped to
   * the source's routes when it has any, response hooks are appended app-wide.
   */
  private adopt(
    source: Server<Registry, EmptyContext>,
    prefix: string | undefined,
    inheritedGlobal: number,
  ): void {
    const sourceRoutes = source.catalog.entries()
    // Hooks and global assurance stay LOCAL to a group that has routes; a route-less group is a
    // middleware bundle whose hooks can only mean app-wide intent, so it keeps the global append.
    // A prefix group is always local: its hooks mean "under this path", routes or not.
    const scoped = prefix !== undefined || sourceRoutes.length > 0
    const ownGlobal = source.globalAssurance.slice(inheritedGlobal)
    // A group's global assurance rides its (scoped) hooks: folded into each adopted route's own
    // evidence rather than the parent's global list, so `routes()` never claims the group's
    // enforcement for parent routes the group's hooks do not see.
    const foldedAssurance =
      scoped && ownGlobal.length > 0
        ? (route: CatalogRoute): CatalogRoute => ({
            ...route,
            assurance: [...route.assurance, ...ownGlobal],
          })
        : (route: CatalogRoute): CatalogRoute => route
    this.catalog.addBatch(
      sourceRoutes.map((route) =>
        this.bindFusedRuntime(
          foldedAssurance(
            adoptRouteRuntimes(route, this.responseContractRuntime, this.effectLedgerRuntime),
          ),
        ),
      ),
    )
    // Resolved idempotency/ledger route entries carry their own store/sink configuration, while the
    // runtime object supplies the generic execution machinery. If the parent already has a runtime,
    // either implementation can execute every resolved entry because route-specific options were
    // pinned during registration.
    const runtimes = this as Record<string, unknown>
    for (const key of SERVER_RUNTIMES) runtimes[key] ??= source[key]
    if (this.idempotencyRuntime !== undefined && this.responseBodyTag !== undefined) {
      delete this.responseBodyTag.renderJson
    }
    // Which requests a scoped hook sees: under the prefix for a group; for a merged server with
    // routes, a snapshot of exactly the routes MERGED (not whatever its own catalog grows into later).
    const inScope =
      prefix !== undefined
        ? underPrefix(prefix)
        : scoped && source.onRequestHooks.length > 0
          ? servedBy(sourceRoutes)
          : undefined
    this.onRequestHooks.push(...scopeHooks(source.onRequestHooks, inScope, 0))
    this.onNodeRequestHooks.push(...scopeHooks(source.onNodeRequestHooks, inScope, 0))
    this.nodeRequestHooksComplete &&= source.nodeRequestHooksComplete
    this.bunNativeRequestHooksSafe &&= source.bunNativeRequestHooksSafe
    // A merged server's response hooks are app-wide; a group's run only under its prefix.
    const responseScope = prefix === undefined ? undefined : inScope
    const statics = source.staticResponseHeaders
    if (statics !== undefined) {
      if (responseScope === undefined) {
        // The group's static declarations came before its own response hooks, so they are folded in
        // first - and fold themselves into a hook here if this server already has one (same ordering
        // rule as a direct `responseHeaders()` call).
        if (hookAuditRuntime && process.env.NODE_ENV !== "production")
          adoptStaticTags(this, source, this.onResponseHooks.length > 0)
        this.addStaticResponseHeaders({ ...statics.record })
      } else {
        // The static tier is folded into EVERY response this server builds, so a group's static
        // headers cannot join it. A hook ahead of the group's own (the sealed scope is discarded
        // after adoption) keeps their meaning - defaults a value already on the response wins over.
        source.onResponseHooks.unshift((response, req) =>
          applyStaticResponseHeaders(response, statics, req),
        )
        if (hookAuditRuntime && process.env.NODE_ENV !== "production")
          tagHook(source.onResponseHooks[0], "responseHeaders", source, true)
        source.onNodeResponseHooks.unshift(undefined)
        source.nodeResponseHooksComplete = false
      }
    }
    // The fast path is the source's only while its hook is still first there (a group's static
    // headers are put ahead of its hooks just above) and nothing of this server's runs before it.
    const adoptedRender =
      source.responseBodyTag?.renderJson !== undefined &&
      this.onResponseHooks.length === 0 &&
      this.idempotencyRuntime === undefined &&
      source.onResponseHooks[0] === source.renderBodyAnchor
        ? source.responseBodyTag.renderJson
        : undefined
    this.onResponseHooks.push(...scopeHooks(source.onResponseHooks, responseScope, 1, true))
    this.onNodeResponseHooks.push(...scopeHooks(source.onNodeResponseHooks, responseScope, 1))
    this.onResponseFinalizedHooks.push(
      ...scopeHooks(source.onResponseFinalizedHooks, responseScope, 1),
    )
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      // Read before anything else is appended: the wrappers are still each list's tail.
      const pairs: (readonly [readonly unknown[], readonly unknown[]])[] = []
      if (inScope !== undefined) pairs.push([source.onRequestHooks, this.onRequestHooks])
      if (responseScope !== undefined) {
        pairs.push([source.onResponseHooks, this.onResponseHooks])
        pairs.push([source.onResponseFinalizedHooks, this.onResponseFinalizedHooks])
      }
      tagAdopted(this, source, prefix, sourceRoutes, pairs)
    }
    this.nodeResponseHooksComplete &&= source.nodeResponseHooksComplete
    this.bunNativeResponseHeadersOnly &&= source.bunNativeResponseHeadersOnly
    this.hasRawNodeResponseHook ||= source.hasRawNodeResponseHook
    if (source.responseBodyTag !== undefined) {
      const owner = this.enableResponseBodyTagging()
      this.responseBodyOwners.add(source.responseBodyTag)
      source.responseBodyOwners.add(owner)
      if (adoptedRender !== undefined) {
        owner.renderJson =
          responseScope === undefined
            ? adoptedRender
            : (body, status, request, unstamped, tag) =>
                responseScope(request)
                  ? adoptedRender(body, status, request, unstamped, tag)
                  : undefined
        this.renderBodyAnchor = this.onResponseHooks[0]
      }
    }
    if (!scoped) this.globalAssurance.push(...ownGlobal)
    // Cleanup the source registered (a pool, a queue consumer) belongs to the server that now runs
    // its routes; dropping it would leak the resource past `stop()`.
    this.stopHooks.push(...source.stopHooks)
    this.stoppingHooks.push(...source.stoppingHooks)
    this.mcpResourceList.push(...source.mcpResourceList)
    this.mcpPromptList.push(...source.mcpPromptList)
  }

  /** A fused renderer closes over runtime services to keep its seven-argument JSC fast path. Merging
   * rebinds that closure once to the executing server; generic plans already receive the runtime. */
  private bindFusedRuntime(route: CatalogRoute): CatalogRoute {
    const { entry } = route
    if (entry.execution.fusedWeb === undefined) return route
    // Rebuild with the SAME builder that produced the closure - rebinding a query-fused route as
    // bare would silently drop its validation.
    const lane = entry.execution.fusedLane
    // Type-erase the lane so each `===` branch sees the full union, not the narrowed remainder.
    const laneName: string | undefined = lane
    const lifecycle =
      laneName === "hooks" ||
      laneName === "inputs" ||
      (laneName === "query" && entry.schema?.params !== undefined)
    const hooks: FusedHooks | undefined = lifecycle
      ? {
          handler: entry.handler,
          derives: entry.derives,
          befores: entry.beforeHandle,
          afters: entry.afterHandle,
          errors: entry.onError,
          decorations: entry.hasDecorations ? entry.decorations : undefined,
        }
      : undefined
    const fusedBody =
      laneName === "body"
        ? this.buildFusedBodyRunner(
            entry.handler,
            entry.schema?.body as StandardSchemaV1,
            entry.schema?.params,
            entry.hasDecorations ? entry.decorations : undefined,
            entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
          )
        : hooks !== undefined
          ? this.buildFusedLifecycleRunner(
              hooks,
              entry.schema,
              entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
            )
          : undefined
    const fusedWeb =
      laneName === "body"
        ? this.buildFusedBodyWeb(fusedBody as FusedBodyRunner)
        : laneName === "query"
          ? this.buildFusedQueryWeb(
              entry.handler,
              entry.hasDecorations ? entry.decorations : undefined,
              entry.schema?.query,
              entry.schema?.params,
              entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
            )
          : hooks !== undefined
            ? this.buildFusedLifecycleWeb(
                hooks,
                entry.schema,
                entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
              )
            : this.buildFusedWeb(
                entry.handler,
                entry.hasDecorations ? entry.decorations : undefined,
                isContextlessNoArgArrow(entry.handler),
                entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
              )
    return {
      ...route,
      entry: {
        ...entry,
        execution: Object.freeze({ ...entry.execution, fusedWeb, fusedBody }),
      },
    }
  }

  /**
   * Enumerate the registered routes (method, path, input schemas), in registration
   * order. Powers `toOpenAPI` and other introspection; the router trie itself no
   * longer holds the original patterns.
   */
  routes(): ReadonlyArray<RouteDescriptor> {
    if (this.activeAssurance.length === 0 && this.globalAssurance.length === 0) {
      if (!this.catalog.hasAssurance()) {
        return this.catalog.routeDescriptors()
      }
    }
    return this.catalog.entries().map(({ method, path, descriptor, assurance }) => {
      const effective = assuranceEvidenceFor([...assurance, ...this.globalAssurance], method, path)
      return effective.length > 0 ? { ...descriptor, assurance: effective } : descriptor
    })
  }

  /**
   * Resolve a `Request` to a `Response` - the whole lifecycle, testable without a port. The
   * optional `platform` carries edge inputs (`env`, `waitUntil`); edge adapters pass it, and
   * Bun/Node/Deno omit it (then `c.env` is `undefined` and `c.waitUntil` runs fire-and-forget).
   */
  fetch(req: Request, platform?: Platform<EnvOf<Ctx>>): MaybePromise<Response> {
    // Deno's `Request.url` is the target as sent; Bun, workerd and every `new Request()` parse it.
    // Route what the parsed URL says, so `/users/../admin` is `/admin` on every runtime.
    const target = requestTarget(req, this.validateHost, this.normalizeTarget)
    if (target === true) return jsonError(400, "invalid_host")
    if (target !== false) {
      const rebuilt = withResolvedTarget(req, target)
      if (rebuilt === undefined) {
        if (rawRequestTargets) {
          resolvedTargets ??= new WeakMap()
          resolvedTargets.set(req, target)
        }
        return this.fetchSource(resolvedSource(req, target), platform)
      }
      req = rebuilt
    } else if (resolvedTargets !== undefined) {
      const inherited = resolvedTargets.get(req)
      if (inherited !== undefined) {
        return this.fetchSource(resolvedSource(req, inherited), platform)
      }
    }
    // An edge deployment whose only ingress is this method declares its requests runtime-framed at
    // construction; everything else stays on the delivered-byte check (see `trustBodyFraming`).
    if (this.trustBodyFraming) markTrustedBodyFraming(req)
    // A real `Request` satisfies `RequestSource`, so it's passed straight through - no per-request
    // wrapper allocation on the Web/Bun hot path.
    return this.fetchSource(req, platform)
  }

  private fetchSource(
    source: RequestSource,
    platform?: Platform<EnvOf<Ctx>>,
  ): MaybePromise<Response> {
    // Seal once on the first request so test servers (no `listen()`) still get the dead-hook check.
    // After that it is one integer compare; the literal stays so a production define drops the branch.
    if (unsealedHookAudits !== 0 && process.env.NODE_ENV !== "production")
      sealHookAudit(this, this.catalog.size, this.wsRoutes.length, this.logger)
    // Off path (default): straight through - one property check, no closure, no promise.
    if (this.capacityGate === undefined) return this.fetchSourceInner(source, platform)
    return this.admitGated(requestOf(source), () => this.fetchSourceInner(source, platform))
  }

  private fetchSourceInner(
    source: RequestSource,
    platform?: Platform<EnvOf<Ctx>>,
  ): MaybePromise<Response> {
    // Non-`async` on purpose: `dispatch` may return a `Response` *synchronously* (the bare-route fast
    // path, selected by the compiled execution plan), and an `async fetch` would wrap every such result in a redundant
    // promise + microtask. Returning `Response | Promise<Response>` matches Web/edge handlers, while
    // `await app.fetch(...)` continues to work exactly as before.
    const outcome = this.dispatch<Response>(
      source,
      platform,
      this.finalizeResponse,
      this.wrapWebResponse,
      this.webResponseTimeout,
      true,
    )
    if (this.onResponseHooks.length === 0 && this.onResponseFinalizedHooks.length === 0) {
      return outcome
    }
    // onResponse sees every response - success, validation error, 404/405, timeout, onRequest
    // short-circuit; normalize to a promise, then thread through the hooks.
    return outcome instanceof Promise
      ? outcome.then((response) =>
          this.applyOnResponseAndFinalize(response, this.takeResponseRequest(source)),
        )
      : this.applyOnResponseAndFinalize(outcome, this.takeResponseRequest(source))
  }

  /** Web response path when Bun already matched the route. The lifecycle and response hooks remain
   * exactly the same as {@link fetchSource}; only portable URL scanning + trie lookup are skipped. */
  private fetchMatched(
    source: RequestSource,
    entry: RouteEntry,
    params: Record<string, string>,
    platform: Platform,
  ): MaybePromise<Response> {
    if (this.capacityGate === undefined) {
      return this.fetchMatchedInner(source, entry, params, platform)
    }
    return this.admitGated(requestOf(source), () =>
      this.fetchMatchedInner(source, entry, params, platform),
    )
  }

  /** {@link fetchMatched} for an app whose `onRequest` hooks run before the route does: the hooks see
   * the request first, and the route Bun matched runs unless one of them replaced the request. */
  private fetchMatchedHooked(
    source: Request,
    entry: RouteEntry,
    params: Record<string, string>,
    platform: Platform<EnvOf<Ctx>>,
  ): MaybePromise<Response> {
    if (this.capacityGate === undefined) {
      return this.fetchMatchedHookedInner(source, entry, params, platform)
    }
    return this.admitGated(source, () =>
      this.fetchMatchedHookedInner(source, entry, params, platform),
    )
  }

  private fetchMatchedHookedInner(
    source: Request,
    entry: RouteEntry,
    params: Record<string, string>,
    platform: Platform<EnvOf<Ctx>>,
  ): MaybePromise<Response> {
    const outcome = this.runWithOnRequest<Response>(
      source,
      this.trustedPlatform(source, platform),
      this.finalizeResponse,
      this.wrapWebResponse,
      this.webResponseTimeout,
      true,
      { entry, params },
    )
    if (this.onResponseHooks.length === 0 && this.onResponseFinalizedHooks.length === 0) {
      return outcome
    }
    return outcome instanceof Promise
      ? outcome.then((response) =>
          this.applyOnResponseAndFinalize(response, this.takeResponseRequest(source)),
        )
      : this.applyOnResponseAndFinalize(outcome, this.takeResponseRequest(source))
  }

  private fetchMatchedInner(
    source: RequestSource,
    entry: RouteEntry,
    params: Record<string, string>,
    platform: Platform,
  ): MaybePromise<Response> {
    const outcome = this.runMatched(
      source,
      platform,
      entry,
      params,
      undefined,
      this.finalizeResponse,
      this.wrapWebResponse,
      this.webResponseTimeout,
      true,
    )
    if (this.onResponseHooks.length === 0 && this.onResponseFinalizedHooks.length === 0) {
      return outcome
    }
    return outcome instanceof Promise
      ? outcome.then((response) => this.applyOnResponseAndFinalize(response, requestOf(source)))
      : this.applyOnResponseAndFinalize(outcome, requestOf(source))
  }

  /**
   * Run `produce` under the capacity gate: admit → run → release exactly once when the response is
   * produced (or the run throws). Only reached when {@link capacityGate} is set, so the off path pays
   * nothing. The slot is held for the duration of handler execution, not the streaming of the body -
   * capacity here bounds concurrent *work*, matching how in-flight is counted.
   */
  private admitGated(req: Request, produce: () => MaybePromise<Response>): MaybePromise<Response> {
    const decision = (this.capacityGate as AdmissionController).admit(req)
    return decision instanceof Promise
      ? decision.then((settled) => this.runAdmitted(settled, produce))
      : this.runAdmitted(decision, produce)
  }

  private runAdmitted(
    decision: AdmissionDecision,
    produce: () => MaybePromise<Response>,
  ): MaybePromise<Response> {
    if (!decision.admitted) return decision.response // shed: ready 429, no slot held
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      decision.release()
    }
    let outcome: MaybePromise<Response>
    try {
      outcome = produce()
    } catch (error) {
      release()
      throw error
    }
    // Release the slot once the response settles - on resolve OR reject - via `finally`, which passes
    // the value/rejection through unchanged. (A single settle hook, rather than separate then-arms: the
    // request pipeline resolves handler errors to a Response, so a rejection arm would be unreachable.)
    if (outcome instanceof Promise) return outcome.finally(release)
    release()
    return outcome
  }

  /**
   * Select a mounted handler's native Node lane without materializing a Web Request. This is an
   * adapter seam, not a second lifecycle: any app-wide behavior that the ordinary mount path would
   * run makes the capability ineligible and the caller falls back to `resolveNodeSource`. Typed
   * routes keep precedence exactly as `routeAndRun` does, including the existing mount behavior for
   * a path whose registered route rejects this method.
   */
  [RESOLVE_NODE_MOUNT](source: RequestSource): NativeMountSelection | undefined {
    // Node asks before every dispatch; an app with no mounts cannot select a native handler.
    if (this.fetchMounts.length === 0) return undefined
    if (
      this.onRequestHooks.length > 0 ||
      this.onResponseHooks.length > 0 ||
      this.onResponseFinalizedHooks.length > 0 ||
      this.capacityGate !== undefined ||
      this.staticResponseHeaders !== undefined ||
      this.requestTimeoutMs !== 0 ||
      this.acceptInboundDeadlines ||
      this.clientIpTrust !== undefined
    ) {
      return undefined
    }

    if (!isRoutableMethod(source.method)) return undefined
    const parts = source.urlParts ?? urlPartsOf(source.url)

    // The mount the ordinary path reaches first: every `mount()` runs before any `mountFetch()`,
    // whatever their prefix lengths. A 404 fallthrough chain stays on the ordinary path.
    const mount =
      this.firstMountUnder(parts.pathname, true) ?? this.firstMountUnder(parts.pathname, false)
    if (mount === undefined || mount.fallbackOn404 || mount.authStages.length > 0) return undefined
    const candidate = (mount.handler as typeof mount.handler & { [NODE_NATIVE_MOUNT]?: unknown })[
      NODE_NATIVE_MOUNT
    ]
    return typeof candidate === "function" &&
      !this.catalog.find(source.method, parts.pathname).found
      ? {
          handler: candidate as NativeMountHandler,
          path: mount.path,
          stripPrefix: mount.stripPrefix,
        }
      : undefined
  }

  private firstMountUnder(
    pathname: string,
    beforeRoutes: boolean,
  ): FetchMount<EnvOf<Ctx>> | undefined {
    for (const mount of this.fetchMounts) {
      if (mount.beforeRoutes === beforeRoutes && underMountPrefix(pathname, mount.path))
        return mount
    }
    return undefined
  }

  /**
   * Like {@link fetch}, but renders a plain-data result **without** building a Web `Response` - the
   * `@nifrajs/node` adapter serializes the returned primitives straight to the socket, skipping the undici
   * `Response` build + body drain (the bulk of the Node bridge cost, measured ≈4µs/req). A handler that
   * returns a `Response`, an error/short-circuit, or a response hook that replaces/consumes the buffered
   * body stays on the full Web path; an in-place response hook can still use the direct writer. Same
   * lifecycle as {@link fetch} (body cap, validation, hooks all run); only the final render differs.
   */
  resolveNode(req: Request, platform?: Platform<EnvOf<Ctx>>): MaybePromise<NodeServeOutcome> {
    return this.resolveNodeSource(req, platform)
  }

  resolveNodeSource(
    source: RequestSource,
    platform?: Platform<EnvOf<Ctx>>,
    suppliedRuntime?: NodeOutcomeRuntime,
  ): MaybePromise<NodeServeOutcome> {
    // Seal once on the Node-direct lane too - it can bypass `fetchSource` entirely (hookless outcome).
    if (unsealedHookAudits !== 0 && process.env.NODE_ENV !== "production")
      sealHookAudit(this, this.catalog.size, this.wsRoutes.length, this.logger)
    // A paired header-only native hook can preserve the Node-direct JSON/body outcome for successful
    // responses. Arbitrary onResponse transforms need a real Web Response, but a buffered outcome can
    // be materialized with a direct-write marker and return to the socket path when the hook mutates
    // it in place. Finalization observers and the capacity gate still wrap the complete Web path.
    // The native response lane engages only when the REQUEST side is native too (or there are no
    // request hooks at all). This is what makes the NodeRequestContext identity contract hold: a
    // web request-hook walk can rewrite the request, so its response-side view is a synthetic
    // wrapper - a different object - and any middleware carrying per-request state from its request
    // twin to its response twin through a WeakMap would silently miss. Coupling the gates means a
    // response twin always sees the exact object its request twin saw.
    const nativeResponseHooks =
      this.canUseNodeResponseHooks() &&
      (this.onRequestHooks.length === 0 || this.canUseNodeRequestHooks())
    const webResponseHooks = this.onResponseHooks.length > 0 && !nativeResponseHooks
    if (this.onResponseFinalizedHooks.length > 0 || this.capacityGate !== undefined) {
      const response = this.fetchSource(source, platform)
      return response instanceof Promise
        ? response.then((settled) => ({ kind: "response", response: settled }))
        : { kind: "response", response }
    }
    // May resolve **synchronously** for a compiled bare route + sync handler - the `@nifrajs/node`
    // adapter `await`s the result, so it transparently handles either; the sync case allocates no promise
    // at all on the Node hot path.
    const runtime = suppliedRuntime ?? this.nodeOutcomeRuntime
    if (runtime === undefined) {
      throw new FrameworkError(
        "NODE_DIRECT_RUNTIME_MISSING",
        "resolveNode() needs the Node-direct renderer. Normal @nifrajs/node serving installs it automatically; direct callers should add `.use(nodeDirect())` (from `@nifrajs/core/node-direct`).",
      )
    }
    const resolved = this.dispatch<NodeServeOutcome>(
      source,
      platform,
      runtime.toOutcome,
      runtime.fromResponse,
      runtime.timeout,
      false,
    )
    // Fold declared static headers into the record ONCE, here: before any native twin runs (so a
    // header or body hook reads them through its view), and on the no-hook path too (which returns
    // the outcome straight to the writer without the finish step below).
    const statics = this.staticResponseHeaders
    // The fold also publishes the all-lowercase proof, which is why it is worth doing here rather
    // than in the finish step: it is the only stage the HOOKLESS lane passes through, and that lane
    // returns straight to the writer below without ever reaching `finishNodeResponse`.
    const markLowercase = !this.hasRawNodeResponseHook
    const outcome =
      statics === undefined
        ? resolved
        : resolved instanceof Promise
          ? resolved.then((settled) => withStaticNodeHeaders(settled, statics, markLowercase))
          : withStaticNodeHeaders(resolved, statics, markLowercase)
    if (webResponseHooks) {
      return outcome instanceof Promise
        ? outcome.then((settled) => this.finishNodeWebResponse(settled, source, runtime))
        : this.finishNodeWebResponse(outcome, source, runtime)
    }
    if (!nativeResponseHooks) return outcome
    try {
      return outcome instanceof Promise
        ? outcome.then((settled) => this.finishNodeResponse(settled, source, runtime))
        : this.finishNodeResponse(outcome, source, runtime)
    } catch (error) {
      // Keep resolveNode's failure shape promise-based, matching app.fetch and the adapter bridge.
      return Promise.reject(error)
    }
  }

  /** Run generic Web response middleware while retaining direct writes for untouched buffered bodies. */
  private finishNodeWebResponse(
    outcome: NodeServeOutcome,
    source: RequestSource,
    runtime: NodeOutcomeRuntime,
  ): MaybePromise<NodeServeOutcome> {
    const req = this.takeResponseRequest(source)
    const response = runtime.toResponse(outcome)
    const transformed = this.applyOnResponseAndFinalize(response, req)
    return transformed instanceof Promise
      ? transformed.then(runtime.fromResponse)
      : runtime.fromResponse(transformed)
  }

  /** True only when every transforming Web response hook has a header-only Node equivalent. */
  private canUseNodeResponseHooks(): boolean {
    return this.onResponseHooks.length > 0 && this.nodeResponseHooksComplete
  }

  /** Apply paired native hooks to data outcomes; preserve the complete Web hook pipeline for Response outcomes. */
  private finishNodeResponse(
    outcome: NodeServeOutcome,
    source: RequestSource,
    runtime: NodeOutcomeRuntime,
  ): MaybePromise<NodeServeOutcome> {
    if (outcome.kind === "response") {
      const req = this.takeResponseRequest(source)
      const transformed = this.applyOnResponseAndFinalize(outcome.response, req)
      return transformed instanceof Promise
        ? transformed.then(runtime.fromResponse)
        : runtime.fromResponse(transformed)
    }

    let headers = outcome.headers as Record<string, string | readonly string[]> | undefined
    // ONE pass over the names, here, before any twin runs. The same question is asked three times per
    // request downstream - the Content-Type lookup just below, the header view's alias index, and the
    // `@nifrajs/node` writer's normalization gate - and each used to walk the record itself. An app
    // declaring static headers has already had it answered by the fold in `resolveNode`, for free, so
    // the pass runs only for the records nothing looked at yet.
    const lowercaseKeys =
      headers === undefined ||
      hasLowercaseHeaderKeysMark(headers) ||
      headerKeysAllLowercase(headers)
    if (outcome.kind === "json" && outcome.body !== null) {
      // The json render adds its Content-Type at WRITE time, so a body hook checking content types
      // would see nothing. Materialize the writer's own value into the hook-visible record - same
      // string the writer would emit, so the wire is unchanged.
      const hasType =
        headers !== undefined &&
        (lowercaseKeys
          ? headers["content-type"] !== undefined
          : Object.keys(headers).some((key) => key.toLowerCase() === "content-type"))
      if (!hasType) {
        const defaultContentType = runtime.jsonContentType ?? "application/json;charset=utf-8"
        if (headers === undefined) {
          headers = { "content-type": defaultContentType }
        } else {
          // The record belongs to this outcome. Add the implicit JSON type in place so the native
          // header walk does not clone every c.set.headers record before it can run. A hook that
          // replaces or deletes the type still takes the existing withNodeResponseHeaders path;
          // the writer's final defaulting behavior remains unchanged.
          headers["content-type"] = defaultContentType
        }
      }
    }
    // Publish the proof for the view and the direct writer - but only for an app whose every twin
    // normalizes case. A raw `onNodeResponse` twin writes the record straight, past the view, so a
    // mark set before it ran could be made to lie, and a lying mark would ship a mixed-case name that
    // `Headers` lowercases on every other runtime. Those apps keep the per-reader scans.
    if (lowercaseKeys && headers !== undefined && !this.hasRawNodeResponseHook) {
      markLowercaseHeaderKeys(headers)
    }
    const context: NodeResponseContext = {
      status: outcome.status,
      headers,
      headersAreLowercase: !this.hasRawNodeResponseHook && lowercaseKeys,
      cookies: outcome.kind === "json" ? outcome.cookies : undefined,
      body: outcome.body,
    }
    const applied = this.applyNodeResponseHooks(context, this.takeNodeResponseRequest(source))
    if (applied instanceof Promise) {
      return applied.then(() => this.withNodeResponseHeaders(outcome, context))
    }
    return this.withNodeResponseHeaders(outcome, context)
  }

  private withNodeResponseHeaders(
    outcome: Exclude<NodeServeOutcome, { kind: "response" }>,
    context: NodeResponseContext,
  ): NodeServeOutcome {
    const outcomeCookies = outcome.kind === "json" ? outcome.cookies : undefined
    const bodyChanged = context.body !== outcome.body
    const statusChanged = context.status !== outcome.status
    if (
      context.headers === outcome.headers &&
      context.cookies === outcomeCookies &&
      !bodyChanged &&
      !statusChanged
    ) {
      return outcome
    }
    let headers = context.headers
    if (bodyChanged && headers !== undefined) {
      // A replaced body invalidates any explicitly carried length; the writers re-derive framing
      // from the final bytes.
      const stale = Object.keys(headers).find((key) => key.toLowerCase() === "content-length")
      if (stale !== undefined) {
        headers = { ...headers }
        delete headers[stale]
      }
    }
    if (outcome.kind === "json") {
      if (bodyChanged && context.body !== null && typeof context.body !== "string") {
        // A binary replacement can't ride the json render - switch to the buffered-body render,
        // folding queued cookies into explicit set-cookie lines so nothing is dropped.
        const record = Object.create(null) as Record<string, string | readonly string[]>
        if (headers !== undefined) Object.assign(record, headers)
        if (context.cookies !== undefined && context.cookies.length > 0) {
          record["set-cookie"] = [...context.cookies]
        }
        return { kind: "body", status: context.status, headers: record, body: context.body }
      }
      return {
        ...outcome,
        status: context.status,
        headers,
        cookies: context.cookies,
        body: bodyChanged ? (context.body as string | null) : outcome.body,
      }
    }
    return {
      ...outcome,
      status: context.status,
      headers,
      body: bodyChanged
        ? ((context.body ?? new Uint8Array(0)) as string | Uint8Array)
        : outcome.body,
    }
  }

  /** Synchronous until a native response hook actually returns a Promise. */
  private applyNodeResponseHooks(
    response: NodeResponseContext,
    req: NodeRequestContext,
  ): MaybePromise<void> {
    for (let i = 0; i < this.onNodeResponseHooks.length; i++) {
      const hook = this.onNodeResponseHooks[i] as NodeResponseHook
      const result = hook(response, req)
      if (result instanceof Promise)
        return result.then(() => this.continueNodeResponseHooks(i + 1, response, req))
    }
  }

  private async continueNodeResponseHooks(
    start: number,
    response: NodeResponseContext,
    req: NodeRequestContext,
  ): Promise<void> {
    for (let i = start; i < this.onNodeResponseHooks.length; i++) {
      const hook = this.onNodeResponseHooks[i] as NodeResponseHook
      await hook(response, req)
    }
  }

  /**
   * Resolve a WebSocket upgrade - the seam every serving adapter uses. Returns `pass` (not a WS
   * upgrade for a registered route → handle as normal HTTP), `reject` (a WS route matched but
   * `upgrade()` rejected, or the path was malformed → return `response`), or `upgrade` (perform the
   * runtime upgrade, then dispatch the native socket's events to `handler`, seeding `ws.data` with
   * `data`). Runs the route's `upgrade(c)` guard in a real request context. Synchronous unless
   * `upgrade()` is async; a throw rejects with a flat 500 (no detail leaked).
   */
  private runWebSocketRequestHooks(
    req: Request,
    platform?: Platform<EnvOf<Ctx>>,
  ): MaybePromise<Request | Response> {
    let current = req
    for (let i = 0; i < this.onRequestHooks.length; i++) {
      const hook = this.onRequestHooks[i]
      if (hook === undefined) return current
      const outcome = hook(current, platform)
      if (outcome instanceof Promise) {
        return outcome.then((first) =>
          this.continueWebSocketRequestHooks(first, i + 1, current, platform),
        )
      }
      if (outcome instanceof Request) {
        current = outcome
        continue
      }
      if (outcome !== undefined) return webResponseOf(outcome)
    }
    return current
  }

  private async continueWebSocketRequestHooks(
    first: OnRequestResult,
    start: number,
    current: Request,
    platform?: Platform<EnvOf<Ctx>>,
  ): Promise<Request | Response> {
    let next = current
    let outcome = first
    for (let i = start; ; i++) {
      if (outcome instanceof Request) next = outcome
      else if (outcome !== undefined) return webResponseOf(outcome)
      if (i >= this.onRequestHooks.length) return next
      const hook = this.onRequestHooks[i]
      if (hook === undefined) return next
      outcome = await hook(next, platform)
    }
  }

  resolveWebSocketUpgrade(
    req: Request,
    platform?: Platform<EnvOf<Ctx>>,
  ): MaybePromise<WebSocketUpgradeOutcome> {
    // Before any header is read, and then through `headerOf`: Deno builds a request's whole header
    // list when `headers` is read, which costs every plain request of an app with sockets measurably.
    if (this.wsRoutes.length === 0 && !this.mountsTakeUpgrades()) return WS_PASS
    if (headerOf(req, "upgrade")?.toLowerCase() !== "websocket") return WS_PASS
    // A WebSocket handshake is a GET (RFC 6455 section 4.1). Any other method with an Upgrade header
    // is an ordinary request: its HTTP route answers it, and normal routing refuses an unknown token.
    if (req.method !== "GET") return WS_PASS
    // The adapter answers a pass by handing this same object to `fetch`.
    const received = req
    // The handshake routes the path `fetch` would: Host checked, dot segments resolved (see `fetch`).
    const target = requestTarget(req, this.validateHost, this.normalizeTarget)
    if (target === true) {
      return { kind: "reject", response: this.wrapWebResponse(jsonError(400, "invalid_host")) }
    }
    if (target !== false) {
      // A GET carrying a body cannot be rebuilt; `fetch` routes it as the ordinary request it is.
      const rebuilt = withResolvedTarget(req, target)
      if (rebuilt === undefined) return WS_PASS
      req = rebuilt
    }
    // The handshake's caller is the one `fetch` derives: hooks and `upgrade()` see the trusted IP.
    platform = this.trustedPlatform(req, platform)

    const timeoutMs =
      this.wsUpgradeTimeoutMs === 0
        ? 0
        : this.requestTimeoutMs > 0
          ? Math.min(this.wsUpgradeTimeoutMs, this.requestTimeoutMs)
          : this.wsUpgradeTimeoutMs
    const controller = timeoutMs > 0 ? new AbortController() : undefined
    const signal = controller?.signal ?? getNeverAbortSignal()
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : undefined
    // A refusal carries the static response headers an HTTP answer would; a guard's already does.
    const refuse = (response: Response): WebSocketUpgradeOutcome => ({
      kind: "reject",
      response: this.wrapWebResponse(response),
    })
    const onTimeout = (): WebSocketUpgradeOutcome => refuse(jsonError(503, "request_timeout"))
    const bounded = <T>(work: Promise<T>, onDone: () => T): Promise<T> =>
      controller === undefined
        ? work
        : this.withTimeout(work, controller, onDone, Math.max(0, deadline! - Date.now()))

    const resolveMatched = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
      const url = urlPartsOf(request.url)
      const match = this.wsRouter.find("GET", url.pathname)
      if (!match.found) return WS_PASS // upgrade header, no WS route here → normal routing decides
      // Inspect only captured values for escapes. Scanning the full pathname repeated work the router
      // already did and made every plain dynamic route pay for unrelated static path bytes.
      const params = match.params === EMPTY_PARAMS ? match.params : decodeRouteParams(match.params)
      if (params === null) return refuse(jsonError(400, "malformed_path"))
      const { handler, chain } = match.payload
      // Non-null: a socket route ⇒ ws() ran ⇒ `.use(websocket())` installed the runtime + adapter.
      const pubsub = this.topics as TopicAdapter
      const runtime = this.wsRuntime as WsRuntime
      // CSWSH guard, before any per-connection work or the user's upgrade(): reject a disallowed
      // Origin with 403. Browsers don't CORS-protect WS handshakes but do send cookies, so this
      // blocks cross-site authenticated sockets when the route opts in via `allowedOrigins`.
      const origin = request.headers.get("origin")
      if (handler.allowedOrigins !== undefined) {
        const allowed =
          typeof handler.allowedOrigins === "function"
            ? handler.allowedOrigins(origin)
            : origin !== null && handler.allowedOrigins.includes(origin)
        if (!allowed) return refuse(jsonError(403, "forbidden_origin"))
      } else if (origin !== null && !wsSameOrigin(origin, request)) {
        // Secure default (no explicit `allowedOrigins`): reject a CROSS-ORIGIN browser handshake - the
        // CSWSH case, since browsers send cookies on WS handshakes and don't apply CORS. Non-browser
        // clients send no `Origin` and pass; same-origin browsers pass. Set `allowedOrigins` to permit
        // specific cross-origin clients (or `() => true` for a genuinely public socket).
        return refuse(jsonError(403, "forbidden_origin"))
      }
      const budget =
        controller === undefined
          ? createUnboundedRequestBudget(signal)
          : createRequestBudget({ deadline: deadline!, signal })
      const ctx = new RequestContext(
        request,
        params,
        url.search,
        signal,
        budget,
        platform,
        this.maxBodyBytes,
        this.protoPoisoning,
      )
      // Rendered as the same chain on an HTTP `GET` renders its early results.
      const finalize = (result: unknown, set: CtxSet): WebSocketUpgradeOutcome => {
        const accepted = runtime.accepted(result)
        return accepted === undefined
          ? { kind: "reject", response: this.finalizeResponse(result, set) }
          : {
              kind: "upgrade",
              handler,
              data: accepted.data,
              pubsub,
              attach: runtime.attach,
              maxPayloadBytes: this.wsMaxPayloadBytes,
              sender: runtime.sender,
            }
      }
      const wrap = (response: Response | ResponseResult): WebSocketUpgradeOutcome =>
        finalize(response, EMPTY_RESPONSE_CONTROLS)
      let outcome: MaybePromise<WebSocketUpgradeOutcome>
      try {
        outcome = executeRouteProgram(this, chain, chain.program, request, ctx, finalize, wrap)
      } catch {
        return refuse(jsonError(500, "internal_error"))
      }
      if (!(outcome instanceof Promise)) return outcome
      const pending = outcome.then(undefined, () => refuse(jsonError(500, "internal_error")))
      return bounded(pending, onTimeout)
    }

    const resolveMounted = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
      // Native pub/sub was chosen because no mounted app took upgrades when `listen()` ran. One that
      // gains a WebSocket route later stays out: its sockets would share this server's Bun topics.
      if (this.nativePublish !== undefined) return WS_PASS
      const pathname = urlPartsOf(request.url).pathname
      const dispatch = (start: number): MaybePromise<WebSocketUpgradeOutcome> => {
        let selected: FetchMount<EnvOf<Ctx>> | undefined
        let selectedIndex = start
        for (let i = start; i < this.fetchMounts.length; i++) {
          const candidate = this.fetchMounts[i]!
          if (
            candidate.resolveWebSocketUpgrade !== undefined &&
            underMountPrefix(pathname, candidate.path)
          ) {
            selected = candidate
            selectedIndex = i
            break
          }
        }
        if (selected === undefined) return WS_PASS
        const mount = selected
        const upgrade = (): MaybePromise<WebSocketUpgradeOutcome> => {
          let childRequest = request
          if (mount.stripPrefix) {
            childRequest = stripMountPrefix(request, mount.path)
            mount.wsPassed ??= new WeakMap()
            mount.wsPassed.set(request, childRequest)
          }
          try {
            return mount.resolveWebSocketUpgrade!(childRequest, platform)
          } catch {
            return refuse(jsonError(500, "internal_error"))
          }
        }
        const settle = (outcome: WebSocketUpgradeOutcome): MaybePromise<WebSocketUpgradeOutcome> =>
          outcome.kind === "pass" ||
          (outcome.kind === "reject" && outcome.response.status === 404 && selected!.fallbackOn404)
            ? dispatch(selectedIndex + 1)
            : outcome.kind === "reject"
              ? refuse(outcome.response)
              : outcome
        const run = (): MaybePromise<WebSocketUpgradeOutcome> => {
          const child = upgrade()
          return child instanceof Promise ? child.then(settle) : settle(child)
        }
        // Only a child's miss may fall through, never an authentication refusal.
        return mount.authStages.length === 0
          ? run()
          : thenMaybe(
              authenticateMount(mount.authStages, request, platform, this.logger),
              (refusal) => (refusal === undefined ? run() : refuse(refusal)),
            )
      }
      return dispatch(0)
    }

    const resolveRoutes = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
      const local = resolveMatched(request)
      if (local instanceof Promise) {
        return local.then((outcome) =>
          outcome.kind === "pass" ? resolveMounted(request) : outcome,
        )
      }
      return local.kind === "pass" ? resolveMounted(request) : local
    }

    const resolveWithDeadline = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
      const outcome = resolveRoutes(request)
      return outcome instanceof Promise ? bounded(outcome, onTimeout) : outcome
    }

    if (this.onRequestHooks.length === 0) return resolveWithDeadline(req)
    // On a pass the adapter hands `received` to `fetch`, which then routes these results. An upgrade
    // or a rejection never reaches `fetch`, so the entry dies with the request.
    const resolveHooked = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
      this.wsHookedPasses ??= new WeakMap()
      this.wsHookedPasses.set(received, request)
      return resolveWithDeadline(request)
    }
    // The same boundary as an HTTP request's hooks; the answer is already wrapped, so it is not refused.
    const failed = (err: unknown): MaybePromise<WebSocketUpgradeOutcome> => {
      const answer = this.onRequestFailure(
        err,
        req,
        platform,
        this.finalizeResponse,
        this.wrapWebResponse,
      )
      return answer instanceof Promise
        ? answer.then((response) => ({ kind: "reject", response }))
        : { kind: "reject", response: answer }
    }
    let hooked: MaybePromise<Request | Response>
    try {
      hooked = this.runWebSocketRequestHooks(req, platform)
    } catch (err) {
      return failed(err)
    }
    if (!(hooked instanceof Promise)) {
      return hooked instanceof Response ? refuse(hooked) : resolveHooked(hooked)
    }
    const pending = hooked.then(
      (result) => (result instanceof Response ? refuse(result) : resolveHooked(result)),
      failed,
    )
    return bounded(pending, onTimeout)
  }

  /** Bun `fetch` when WS routes exist: try a WS upgrade first, else run the normal HTTP lifecycle.
   * `undefined` ⇒ Bun owns the upgraded socket; a `Response` ⇒ a normal reply or a rejected upgrade.
   * (The socket dispatch itself lives in `ws-bun.ts`, loaded via `@nifrajs/core/ws`.) */
  private bunFetchWithWebSocket(
    req: Request,
    server: BunUpgradeServer,
    setIdleTimeout: IdleTimeoutSetter,
  ): MaybePromise<Response | undefined> {
    const platform = new BunPeerPlatform(server, req, setIdleTimeout) as Platform<EnvOf<Ctx>>
    const outcome = this.resolveWebSocketUpgrade(req, platform)
    if (outcome instanceof Promise) {
      return outcome.then((o) => this.finishBunWebSocket(req, server, platform, o))
    }
    return this.finishBunWebSocket(req, server, platform, outcome)
  }

  private finishBunWebSocket(
    req: Request,
    server: BunUpgradeServer,
    platform: Platform<EnvOf<Ctx>>,
    o: WebSocketUpgradeOutcome,
  ): MaybePromise<Response | undefined> {
    if (o.kind === "pass") return this.fetch(req, platform)
    if (o.kind === "reject") return o.response
    // A copy: the Bun socket keeps per-connection state on it, and a hand-built outcome may be shared.
    return server.upgrade(req, { data: { ...o } }) ? undefined : jsonError(426, "upgrade_required")
  }

  /**
   * The shared lifecycle, generic over how the final value is rendered: `finalize` turns a handler's
   * result + `set` into the output `T` (`toResponse` → a Web `Response`; `toNodeOutcome` → node-direct
   * primitives), `wrapResponse` lifts an early/error `Response` into that same `T`, and `onTimeout`
   * produces the 503. The Web `fetch` and `resolveNode` are thin callers over this one routing +
   * context + lifecycle implementation - no duplication across the trust boundary.
   */
  /** Apply the `clientIp` trust declaration to the adapter's raw socket peer, returning a platform
   * whose `clientIp` is the derived caller. Only called when a trust declaration is configured. */
  private deriveClientIp(
    source: RequestSource,
    platform: Platform<EnvOf<Ctx>> | undefined,
  ): Platform<EnvOf<Ctx>> | undefined {
    const derived = resolveClientIp(platform?.clientIp, requestOf(source), this.clientIpTrust)
    return { ...platform, clientIp: derived }
  }

  private trustedPlatform(
    source: RequestSource,
    platform: Platform<EnvOf<Ctx>> | undefined,
  ): Platform<EnvOf<Ctx>> | undefined {
    return this.clientIpTrust === undefined ||
      (platform as { [NIFRA_PLATFORM_CLIENT_IP_DERIVED]?: unknown } | undefined)?.[
        NIFRA_PLATFORM_CLIENT_IP_DERIVED
      ] === true
      ? platform
      : this.deriveClientIp(source, platform)
  }

  private dispatch<T>(
    source: RequestSource,
    platform: Platform<EnvOf<Ctx>> | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    onTimeout: () => T,
    // True only from the Web `fetch` path - unlocks each route's fused lane, whose output type IS
    // `Response` (`T = Response` there by construction; the node path always passes false).
    webFast: boolean,
  ): MaybePromise<T> {
    // Resolve the trust declaration into the platform's `clientIp` ONCE, here at the shared funnel, so
    // `c.clientIp` (and every hook/derive downstream) sees the derived caller. No config ⇒ the raw
    // socket peer the adapter supplied passes through untouched (a one-property no-op on the hot path).
    // A platform an enclosing nifra server already resolved (an in-process call from an SSR loader)
    // keeps its `clientIp`: the synthesized request carries none of the visitor's forwarding headers.
    const resolved = this.trustedPlatform(source, platform)
    // onRequest hooks may be async, so a hooked app takes the async path; with no hooks (the common
    // case) routing stays synchronous, letting a bare route resolve with no lifecycle promise at all.
    // A token no route can be registered under skips the hooks as well: it cannot match, so routing
    // answers it 404 or 405 and no hook reads a method string it would misjudge.
    if (this.onRequestHooks.length === 0 || !isRoutableMethod(source.method)) {
      return this.routeAndRun(source, resolved, finalize, wrapResponse, onTimeout, webFast)
    }
    const hooked = this.wsHookedPasses?.get(source)
    if (hooked !== undefined) {
      const request = requestOf(source)
      this.wsHookedPasses?.delete(request)
      this.responseRequests.set(request, hooked)
      return this.routeAndRun(hooked, resolved, finalize, wrapResponse, onTimeout, webFast)
    }
    if (!webFast && this.canUseNodeRequestHooks()) {
      return this.runWithNodeRequest(source, resolved, finalize, wrapResponse, onTimeout)
    }
    return this.runWithOnRequest(source, resolved, finalize, wrapResponse, onTimeout, webFast)
  }

  /** Node-native request hook walk. A header-only hook can inspect the lazy source without forcing a
   * Web `Request`; arbitrary request rewrites and full Web hooks use {@link runWithOnRequest}. */
  private runWithNodeRequest<T>(
    source: RequestSource,
    platform: Platform<EnvOf<Ctx>> | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    onTimeout: () => T,
  ): MaybePromise<T> {
    const deadline = this.requestHookDeadline()
    const hooks = this.onNodeRequestHooks
    const request = this.nodeRequestContextOf(source)
    for (let i = 0; i < hooks.length; i++) {
      const hook = hooks[i] as NodeRequestHook
      let outcome: MaybePromise<Response | undefined>
      try {
        outcome = hook(request, platform)
      } catch (err) {
        return this.onRequestFailure(err, source, platform, finalize, wrapResponse)
      }
      if (outcome instanceof Promise) {
        return this.awaitRequestHook(outcome, deadline).then(
          (early) =>
            early === REQUEST_HOOK_TIMEOUT
              ? onTimeout()
              : this.continueNodeRequest(
                  early,
                  i + 1,
                  request,
                  source,
                  platform,
                  finalize,
                  wrapResponse,
                  onTimeout,
                  deadline,
                ),
          (err) => this.onRequestFailure(err, source, platform, finalize, wrapResponse),
        )
      }
      if (hookDeadlineExpired(deadline)) return onTimeout()
      if (outcome !== undefined) return earlyAnswer(outcome, wrapResponse)
    }
    return this.routeAndRun(
      source,
      platform,
      finalize,
      wrapResponse,
      onTimeout,
      false,
      undefined,
      deadline,
    )
  }

  private async continueNodeRequest<T>(
    first: Response | undefined,
    nextIndex: number,
    request: NodeRequestContext,
    source: RequestSource,
    platform: Platform<EnvOf<Ctx>> | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    onTimeout: () => T,
    deadline: HookDeadline | undefined,
  ): Promise<T> {
    if (hookDeadlineExpired(deadline)) return onTimeout()
    if (first !== undefined) return earlyAnswer(first, wrapResponse)
    for (let i = nextIndex; i < this.onNodeRequestHooks.length; i++) {
      const hook = this.onNodeRequestHooks[i] as NodeRequestHook
      let early: Response | undefined | typeof REQUEST_HOOK_TIMEOUT
      try {
        const outcome = hook(request, platform)
        early =
          outcome instanceof Promise ? await this.awaitRequestHook(outcome, deadline) : outcome
      } catch (err) {
        return this.onRequestFailure(err, source, platform, finalize, wrapResponse)
      }
      if (early === REQUEST_HOOK_TIMEOUT || hookDeadlineExpired(deadline)) return onTimeout()
      if (early !== undefined) return earlyAnswer(early, wrapResponse)
    }
    return this.routeAndRun(
      source,
      platform,
      finalize,
      wrapResponse,
      onTimeout,
      false,
      undefined,
      deadline,
    )
  }

  private canUseNodeRequestHooks(): boolean {
    return this.onRequestHooks.length > 0 && this.nodeRequestHooksComplete
  }

  private requestHookDeadline(): HookDeadline | undefined {
    return this.requestTimeoutMs === 0
      ? undefined
      : { owner: this, at: Date.now() + this.requestTimeoutMs, controller: new AbortController() }
  }

  private awaitRequestHook<T>(
    work: Promise<T>,
    deadline: HookDeadline | undefined,
  ): Promise<T | typeof REQUEST_HOOK_TIMEOUT> {
    if (deadline === undefined) return work
    return this.withTimeout<T | typeof REQUEST_HOOK_TIMEOUT>(
      work,
      deadline.controller,
      () => REQUEST_HOOK_TIMEOUT,
      Math.max(0, Math.ceil(deadline.at - Date.now())),
    )
  }

  /**
   * onRequest short-circuit path. Synchronous as long as every hook returns synchronously (the
   * common case - e.g. CORS returning `undefined` for a non-preflight request): an `async` version
   * here put EVERY request of any app with one onRequest hook onto the promise machinery, profiled
   * at ~13% of a realistic request. The first hook that returns a Promise hands the REMAINING
   * hooks to the async continuation; behavior is identical.
   */
  private runWithOnRequest<T>(
    source: RequestSource,
    platform: Platform<EnvOf<Ctx>> | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    onTimeout: () => T,
    webFast: boolean,
    matched?: MatchedRoute,
  ): MaybePromise<T> {
    const deadline = this.requestHookDeadline()
    const hooks = this.onRequestHooks
    const originalRequest = requestOf(source)
    // A Web Request is already the exact object visible to the hooks and the response walk. Only
    // adapter sources need the source→request mapping; avoiding the WeakMap write keeps the common
    // Bun/Deno/edge lifecycle allocation-light while preserving Node's lazy Request identity.
    if (source !== originalRequest) this.responseSources.set(source as object, originalRequest)
    let current = source
    if (deadline !== undefined) attachHookSignal(originalRequest, deadline)
    for (let i = 0; i < hooks.length; i++) {
      const seen = requestOf(current)
      let outcome: MaybePromise<OnRequestResult>
      try {
        outcome = (hooks[i] as RawOnRequest)(seen, platform)
      } catch (err) {
        return this.onRequestFailure(err, current, platform, finalize, wrapResponse)
      }
      if (outcome instanceof Promise) {
        return this.awaitRequestHook(outcome, deadline).then(
          (early) =>
            early === REQUEST_HOOK_TIMEOUT
              ? onTimeout()
              : this.continueOnRequest(
                  early,
                  i + 1,
                  originalRequest,
                  source,
                  current,
                  platform,
                  finalize,
                  wrapResponse,
                  onTimeout,
                  webFast,
                  matched,
                  deadline,
                ),
          (err) => this.onRequestFailure(err, current, platform, finalize, wrapResponse),
        )
      }
      if (hookDeadlineExpired(deadline)) return onTimeout()
      if (outcome instanceof Request) {
        if (outcome !== seen) {
          try {
            current = replaceHookRequest(
              outcome,
              seen,
              originalRequest,
              source,
              deadline,
              this.responseRequests,
            )
          } catch (err) {
            return this.onRequestFailure(err, outcome, platform, finalize, wrapResponse)
          }
        }
        continue
      }
      if (outcome !== undefined) return earlyAnswer(outcome, wrapResponse)
    }
    return this.routeAndRun(
      current,
      platform,
      finalize,
      wrapResponse,
      onTimeout,
      webFast,
      current === source ? matched : undefined,
      deadline,
    )
  }

  /** Async tail of {@link runWithOnRequest}: applies the first awaited hook's outcome, then runs
   * the remaining hooks (awaiting freely - we're already async here). */
  private async continueOnRequest<T>(
    first: OnRequestResult,
    nextIndex: number,
    originalRequest: Request,
    initial: RequestSource,
    sourceAtAwait: RequestSource,
    platform: Platform<EnvOf<Ctx>> | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    onTimeout: () => T,
    webFast: boolean,
    matched: MatchedRoute | undefined,
    deadline: HookDeadline | undefined,
  ): Promise<T> {
    let current = sourceAtAwait
    let seen = requestOf(sourceAtAwait)
    let early: OnRequestResult | typeof REQUEST_HOOK_TIMEOUT = first
    let index = nextIndex
    for (;;) {
      if (early === REQUEST_HOOK_TIMEOUT || hookDeadlineExpired(deadline)) return onTimeout()
      if (early instanceof Request) {
        if (early !== seen) {
          try {
            current = replaceHookRequest(
              early,
              seen,
              originalRequest,
              initial,
              deadline,
              this.responseRequests,
            )
          } catch (err) {
            return this.onRequestFailure(err, early, platform, finalize, wrapResponse)
          }
        }
      } else if (early !== undefined) {
        return earlyAnswer(early, wrapResponse)
      }
      if (index >= this.onRequestHooks.length) break
      seen = requestOf(current)
      try {
        const outcome = (this.onRequestHooks[index] as RawOnRequest)(seen, platform)
        early =
          outcome instanceof Promise ? await this.awaitRequestHook(outcome, deadline) : outcome
      } catch (err) {
        return this.onRequestFailure(err, current, platform, finalize, wrapResponse)
      }
      index++
    }
    return this.routeAndRun(
      current,
      platform,
      finalize,
      wrapResponse,
      onTimeout,
      webFast,
      current === initial ? matched : undefined,
      deadline,
    )
  }

  private takeResponseRequest(source: RequestSource): Request {
    const tracked = this.responseSources.get(source as object)
    if (tracked !== undefined) {
      this.responseSources.delete(source as object)
      const rewritten = this.responseRequests.get(tracked)
      if (rewritten !== undefined) {
        this.responseRequests.delete(tracked)
        return rewritten
      }
      return tracked
    }
    const request = requestOf(source)
    const rewritten = this.responseRequests.get(request)
    if (rewritten === undefined) return request
    this.responseRequests.delete(request)
    return rewritten
  }

  /**
   * The NodeRequestContext for a source, MEMOIZED per source so the request twins and the response
   * twins receive the exact same object within one request - that identity is the documented
   * contract stateful twins key their WeakMaps on. An adapter source (which already speaks the
   * interface) is returned as-is; a plain `Request` source (a direct `resolveNode` caller) gets one
   * cached wrapper.
   */
  private nodeRequestContextOf(source: RequestSource): NodeRequestContext {
    if (source.header !== undefined) return source as NodeRequestContext
    let context = this.nodeContexts.get(source as object)
    if (context === undefined) {
      const request = requestOf(source)
      context = {
        method: request.method,
        url: request.url,
        header: (name) => request.headers.get(name),
      }
      this.nodeContexts.set(source as object, context)
    }
    return context
  }

  /** Preserve the request visible to generic onRequest hooks for paired native response hooks. */
  private takeNodeResponseRequest(source: RequestSource): NodeRequestContext {
    const tracked = this.responseSources.get(source as object)
    if (tracked !== undefined) {
      this.responseSources.delete(source as object)
      const rewritten = this.responseRequests.get(tracked)
      if (rewritten !== undefined) {
        this.responseRequests.delete(tracked)
        return {
          method: rewritten.method,
          url: rewritten.url,
          header: (name) => rewritten.headers.get(name),
        }
      }
      return {
        method: tracked.method,
        url: tracked.url,
        header: (name) => tracked.headers.get(name),
      }
    }
    return this.nodeRequestContextOf(source)
  }

  /**
   * Route → build context → run. Synchronous through to the handler for a **bare** route
   * (selected by its compiled plan), so a sync handler produces its result with zero promise allocations;
   * routes with validation/hooks keep the full compiled route program, unchanged.
   */
  private routeAndRun<T>(
    source: RequestSource,
    platform: Platform<EnvOf<Ctx>> | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    onTimeout: () => T,
    webFast: boolean,
    // The route Bun's table already matched for this very request, which routing would find again.
    matched?: MatchedRoute,
    hookDeadline?: HookDeadline,
  ): MaybePromise<T> {
    if (hookDeadlineExpired(hookDeadline)) return onTimeout()
    if (matched !== undefined) {
      return this.runMatched(
        source,
        platform,
        matched.entry,
        matched.params,
        undefined,
        finalize,
        wrapResponse,
        onTimeout,
        webFast,
        hookDeadline,
      )
    }
    // Native delimiter searches keep path/query splitting out of a character-by-character JS loop.
    // Keep the slices in locals instead of allocating the public helper's pathname/search pair.
    let pathname: string
    let search: string
    // Read the source's split ONCE. `urlParts` is an accessor on the Node request sources that
    // rescans the target and allocates a fresh pair every time it is touched, so testing it and then
    // reading each half through the accessor scanned the URL three times per request and threw two
    // of the three pairs away immediately.
    const parts = source.urlParts
    if (parts !== undefined) {
      pathname = parts.pathname
      search = parts.search
    } else {
      const rawUrl = source.url
      const schemeEnd = rawUrl.indexOf("://")
      const start = schemeEnd === -1 ? rawUrl.indexOf("/") : rawUrl.indexOf("/", schemeEnd + 3)
      if (start === -1) {
        pathname = "/"
        search = ""
      } else {
        const fragment = rawUrl.indexOf("#", start)
        const searchEnd = fragment === -1 ? rawUrl.length : fragment
        const question = rawUrl.indexOf("?", start)
        const searchStart = question !== -1 && question < searchEnd ? question : -1
        const pathEnd = searchStart === -1 ? searchEnd : searchStart
        pathname = rawUrl.slice(start, pathEnd)
        search = searchStart === -1 ? "" : rawUrl.slice(searchStart, searchEnd)
      }
    }
    // Explicit composed mounts run before the parent's route table. This is what lets an SSR shell
    // mount an API at `/api` without its catch-all page route swallowing the request. Legacy
    // `mountFetch()` stays behind typed routes and is checked in the existing branch below.
    if (this.preRouteMountCount > 0) {
      const mounted = this.fetchMount(pathname, source, platform, true)
      if (mounted !== undefined) {
        if (
          webFast &&
          wrapResponse === this.wrapWebResponse &&
          this.staticResponseHeaders === undefined
        ) {
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: webFast makes T a Web Response, and the wrapper would return it unchanged without static headers.
          return mounted as MaybePromise<T>
        }
        return mounted instanceof Promise
          ? mounted.then((response) => wrapResponse(response))
          : wrapResponse(mounted)
      }
    }

    const match = this.catalog.find(source.method, pathname)
    if (!match.found) {
      const mounted = this.fetchMount(pathname, source, platform, false)
      if (mounted !== undefined) {
        if (
          webFast &&
          wrapResponse === this.wrapWebResponse &&
          this.staticResponseHeaders === undefined
        ) {
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: webFast makes T a Web Response, and the wrapper would return it unchanged without static headers.
          return mounted as MaybePromise<T>
        }
        return mounted instanceof Promise
          ? mounted.then((response) => wrapResponse(response))
          : wrapResponse(mounted)
      }
      if (match.reason === "method-not-allowed") {
        return wrapResponse(
          // Lowercase on purpose: a plain render's headers go into the node outcome record verbatim,
          // and every other name in that record is lowercase (the Web lane normalizes either way).
          plainError(405, "method_not_allowed", { allow: match.allowed.join(", ") }),
        )
      }
      const lane = this.notFoundLane
      return lane === undefined
        ? wrapResponse(plainError(404, "not_found"))
        : lane(this, source, pathname, platform, wrapResponse, onTimeout)
    }

    // Inspect only captured values for escapes. Scanning the full pathname repeated work the router
    // already did and made every plain dynamic route pay for unrelated static path bytes.
    const params = match.params === EMPTY_PARAMS ? match.params : decodeRouteParams(match.params)
    if (params === null) {
      return wrapResponse(plainError(400, "malformed_path"))
    }

    return this.runMatched(
      source,
      platform,
      match.payload,
      params,
      search,
      finalize,
      wrapResponse,
      onTimeout,
      webFast,
      hookDeadline,
    )
  }

  private fetchMount(
    pathname: string,
    source: RequestSource,
    platform: Platform<EnvOf<Ctx>> | undefined,
    beforeRoutes: boolean,
  ): MaybePromise<Response> | undefined {
    if (this.fetchMounts.length === 0 || !isRoutableMethod(source.method)) return undefined
    for (let i = 0; i < this.fetchMounts.length; i++) {
      const mount = this.fetchMounts[i]!
      if (mount.beforeRoutes === beforeRoutes && underMountPrefix(pathname, mount.path)) {
        return this.runFetchMount(mount, source, requestOf(source), platform, pathname, i + 1)
      }
    }
    return undefined
  }

  private runFetchMount(
    mount: FetchMount<EnvOf<Ctx>>,
    source: RequestSource,
    request: Request,
    platform: Platform<EnvOf<Ctx>> | undefined,
    pathname: string,
    next: number,
  ): MaybePromise<Response> {
    // Refusals from the mount's own gate never enter the child's 404 fallthrough.
    if (mount.authStages.length > 0) {
      return thenMaybe(
        authenticateMount(mount.authStages, request, platform, this.logger),
        (refusal) =>
          refusal ?? this.callFetchMount(mount, source, request, platform, pathname, next),
      )
    }
    return this.callFetchMount(mount, source, request, platform, pathname, next)
  }

  private callFetchMount(
    mount: FetchMount<EnvOf<Ctx>>,
    source: RequestSource,
    request: Request,
    platform: Platform<EnvOf<Ctx>> | undefined,
    pathname: string,
    next: number,
  ): MaybePromise<Response> {
    const reused = mount.stripPrefix ? mount.wsPassed?.get(request) : undefined
    const childRequest = mount.stripPrefix
      ? (reused ?? stripMountPrefix(request, mount.path))
      : request
    if ("trailers" in source && !("trailers" in childRequest)) {
      Object.defineProperty(childRequest, "trailers", { get: () => source.trailers })
    }
    // HTTP authentication may have marked the original since the WebSocket pass.
    if (reused !== undefined && isAuthenticatedRequest(request)) markAuthenticatedRequest(reused)

    const outcome = mount.handler(childRequest, platform)
    const method = source.method
    // A one-shot request body cannot be replayed through a second mount.
    if (!mount.fallbackOn404 || (method !== "GET" && method !== "HEAD" && method !== "OPTIONS")) {
      return outcome
    }
    return thenMaybe(outcome, (response) => {
      if (response.status !== 404) return response
      for (let i = next; i < this.fetchMounts.length; i++) {
        const candidate = this.fetchMounts[i]!
        if (
          candidate.beforeRoutes === mount.beforeRoutes &&
          underMountPrefix(pathname, candidate.path)
        ) {
          return this.runFetchMount(candidate, source, request, platform, pathname, i + 1)
        }
      }
      return response
    })
  }

  /** Run a route that has already been matched by the runtime or Nifra's portable router. */
  private runMatched<T>(
    source: RequestSource,
    platform: Platform | undefined,
    entry: RouteEntry,
    params: Record<string, string>,
    search: string | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    onTimeout: () => T,
    webFast: boolean,
    hookDeadline?: HookDeadline,
  ): MaybePromise<T> {
    if (entry.formOriginGuard && crossSiteFormRefused(source, this.formOrigins)) {
      return wrapResponse(plainError(403, "forbidden_origin"))
    }
    // The route's transport byte cap: one property write here; the capped shadowing of direct
    // `c.req` body readers happens lazily at `c.req` access (`applyTransportCap`), so a route that
    // never direct-reads pays nothing. Framework readers bypass the shadow (`rawBodySourceOf`) and
    // keep their own caps, so `c.boundedBody(explicit)` still overrides upward.
    // `bodyLimit: "unlimited"` (undefined here) skips the cap entirely.
    // A schema route consumes and validates the body through `readBodyInput` before any derive or
    // handler can reach `c.req`; that lane already enforces `entry.bodyLimit`. Installing the full
    // direct-reader cap on `c.req` here would allocate bound readers, closures, and a stream wrapper
    // for a body that is already consumed. Keep the lazy transport cap for raw-body routes, where a
    // user read is the only framework-owned body boundary, and for the auth-first lane, whose
    // derive and beforeHandle hooks reach `c.req` before the body is read.
    if (
      entry.bodyLimit !== undefined &&
      (entry.schema?.body === undefined || entry.program.authBeforeValidation)
    ) {
      const method = source.method
      if (method !== "GET" && method !== "HEAD") markTransportCap(source, entry.bodyLimit)
    }
    // An idempotency route meets its dedupe gate inside the program, so the gate runs after
    // authentication and under the request deadline. Its lanes render a `Response`, which the gate
    // stores. Non-idempotent routes skip straight to the lanes - no added cost.
    // The runtime is always present when a route resolved idempotency (enforced at registration).
    if (entry.idempotent !== undefined && this.idempotencyRuntime !== undefined) {
      return this.idempotencyRuntime
        .run(source, platform, (prepared) =>
          this.runMatchedLanes(
            prepared,
            platform,
            entry,
            params,
            search,
            this.finalizeResponse,
            this.wrapWebResponse,
            this.webResponseTimeout,
            false,
            hookDeadline,
          ),
        )
        .then(wrapResponse)
    }
    return this.runMatchedLanes(
      source,
      platform,
      entry,
      params,
      search,
      finalize,
      wrapResponse,
      onTimeout,
      webFast,
      hookDeadline,
    )
  }

  /** Supply request-specific deadline state to the route's precompiled execution plan. */
  private runMatchedLanes<T>(
    source: RequestSource,
    platform: Platform | undefined,
    entry: RouteEntry,
    params: Record<string, string>,
    search: string | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    onTimeout: () => T,
    webFast: boolean,
    hookDeadline?: HookDeadline,
  ): MaybePromise<T> {
    // Translate the absolute wire deadline once, clamp it to local policy, then use the resulting
    // duration for both c.signal and c.budget. A client can only shorten work, never extend it.
    // Most requests have neither a local timeout nor a propagated deadline. Detect that case with
    // one header lookup and skip policy validation, wall-clock sampling, and admission objects. A
    // present wire deadline still goes through the full fail-closed parser/clamp below.
    const sampledAt = hookDeadline === undefined ? 0 : Date.now()
    const localTimeoutMs =
      hookDeadline === undefined ? this.requestTimeoutMs : hookDeadline.at - sampledAt
    if (hookDeadline !== undefined && localTimeoutMs <= 0) {
      hookDeadline.controller.abort()
      return onTimeout()
    }
    const admission = !this.acceptInboundDeadlines
      ? localTimeoutMs === 0
        ? undefined
        : {
            ok: true as const,
            inherited: false,
            timeoutMs: localTimeoutMs,
            deadline: Math.floor(hookDeadline?.at ?? Date.now() + localTimeoutMs),
          }
      : localTimeoutMs === 0 && headerOf(source, NIFRA_DEADLINE_HEADER) === null
        ? undefined
        : admitDeadline(
            source.headers,
            hookDeadline === undefined
              ? this.deadlineAdmissionOptions
              : { ...this.deadlineAdmissionOptions, localTimeoutMs, wallNow: () => sampledAt },
          )
    if (admission !== undefined && !admission.ok) {
      return wrapResponse(plainError(admission.status, admission.reason))
    }
    const effectiveTimeoutMs = admission?.timeoutMs ?? 0

    // Only allocate a controller for a finite budget; the historical no-timeout path remains
    // allocation-light and exposes an unbounded budget that is never propagated on the wire.
    let controller: AbortController | undefined
    let signal = getNeverAbortSignal()
    if (effectiveTimeoutMs > 0) {
      controller = hookDeadline?.controller ?? new AbortController()
      signal = controller.signal
    }
    const budget =
      controller === undefined
        ? getUnboundedRequestBudget()
        : createRequestBudget({ deadline: admission!.deadline as number, signal })
    const plan = entry.execution
    const nativeContext = controller === undefined
    let outcome: MaybePromise<T>
    try {
      outcome =
        webFast && plan.fusedWeb !== undefined
          ? (plan.fusedWeb(
              source,
              params,
              search,
              signal,
              budget,
              platform,
              nativeContext,
            ) as MaybePromise<T>)
          : !webFast && plan.fusedBody !== undefined
            ? plan.fusedBody(
                source,
                params,
                search,
                signal,
                budget,
                platform,
                nativeContext,
                finalize,
                wrapResponse,
              )
            : plan.run(
                this,
                entry,
                source,
                params,
                search,
                signal,
                budget,
                platform,
                nativeContext,
                finalize,
                wrapResponse,
              )
    } catch (err) {
      // A lane's synchronous render throw (a BigInt, a header value with a line break): the lanes
      // guard only their async continuations, since a `try` around a fused render slows it.
      return this.contextlessBareError(
        err,
        source,
        params,
        search,
        signal,
        budget,
        platform,
        wrapResponse,
      )
    }
    // The request timeout only bounds work that is actually pending - a synchronous (bare) result is
    // already complete and can't time out, so it's returned as-is (no 503 race, no promise).
    if (controller !== undefined && outcome instanceof Promise) {
      const timedOut =
        admission?.inherited === true
          ? () => wrapResponse(plainError(504, "deadline_exceeded"))
          : onTimeout
      return this.withTimeout(
        outcome,
        controller,
        timedOut,
        Math.max(0, Math.ceil(budget.remaining())),
      )
    }
    return outcome
  }

  /** @internal Symbol-keyed install seam for the `effectLedger()` plugin. Off the public typed surface. */
  [INSTALL_EFFECT_LEDGER](runtime: EffectLedgerRuntime): void {
    this.assertConfigurable("effectLedger()")
    this.effectLedgerRuntime = runtime
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      recordLateInstall(
        this,
        "effectLedger",
        this.catalog
          .entries()
          .filter(
            ({ entry, descriptor }) =>
              entry.ledgered === undefined && (descriptor.capabilities?.length ?? 0) > 0,
          )
          .map((route) => `${route.method} ${route.path}`),
      )
  }

  /** The narrowest bare route: a syntactic `() => ...` handler cannot observe the context argument, so
   * successful requests can skip allocating `RequestContext`. Errors still allocate one for logging. */
  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runContextlessBare<T>(
    entry: RouteEntry,
    source: RequestSource,
    params: Record<string, string>,
    search: string | undefined,
    signal: AbortSignal,
    budget: RequestBudget,
    platform: Platform | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    let result: unknown
    try {
      result = (entry.handler as ContextlessHandler)()
    } catch (err) {
      return this.contextlessBareError(
        err,
        source,
        params,
        search,
        signal,
        budget,
        platform,
        wrapResponse,
      )
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => {
          try {
            return finalize(value, EMPTY_RESPONSE_CONTROLS)
          } catch (err) {
            return this.contextlessBareError(
              err,
              source,
              params,
              search,
              signal,
              budget,
              platform,
              wrapResponse,
            )
          }
        },
        (err) =>
          this.contextlessBareError(
            err,
            source,
            params,
            search,
            signal,
            budget,
            platform,
            wrapResponse,
          ),
      )
    }
    return finalize(result, EMPTY_RESPONSE_CONTROLS)
  }

  private contextlessBareError<T>(
    err: unknown,
    source: RequestSource,
    params: Record<string, string>,
    search: string | undefined,
    signal: AbortSignal,
    budget: RequestBudget,
    platform: Platform | undefined,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): T {
    if (err instanceof Response) return wrapResponse(err)
    // Handed over as the plain data it is: `wrapResponse` renders it on the JSON lane (no `Response`
    // built on Node). There is no context here by construction, so there is no `c.set` to merge.
    if (isResponseResult(err)) return wrapResponse(err)
    const ctx = new RequestContext(
      source,
      params,
      search,
      signal,
      budget,
      platform,
      this.maxBodyBytes,
      this.protoPoisoning,
    )
    this.logRequestError(err, ctx)
    return this.internalErrorResponse(wrapResponse)
  }

  /**
   * The synchronous fast path selected by a route's execution plan: apply static decorations, call the
   * handler, render the result - **no `await`** unless the handler itself returns a promise. It mirrors
   * the same error boundary as the compiled route program (which a bare route would otherwise no-op through) and shares
   * {@link logRequestError}; a bare route has no `onError` hooks, so error handling is fully synchronous
   * (a thrown `Response` is control flow; anything else is a logged flat 500). This is where nifra skips
   * the per-request async-frame tax - the same win codegen routers get, but without `eval`.
   */
  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runBare<T>(
    entry: RouteEntry,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    let result: unknown
    try {
      if (entry.hasDecorations) Object.assign(ctx, entry.decorations)
      result = entry.handler(ctx)
    } catch (err) {
      return this.bareError(err, ctx, finalize, wrapResponse)
    }
    if (result instanceof Promise) {
      // Async handler on an otherwise-bare route: finish on a microtask, with the same error handling.
      return result.then(
        (value) => {
          // A synchronous finalize throw reaches runMatchedLanes; this one would reject.
          try {
            return finalize(value, responseSet(ctx), ctx)
          } catch (err) {
            return this.bareError(err, ctx, finalize, wrapResponse)
          }
        },
        (err) => this.bareError(err, ctx, finalize, wrapResponse),
      )
    }
    return finalize(result, responseSet(ctx), ctx)
  }

  /** Bare-route error rendering - identical to the compiled route program's catch minus the (absent) onError
   * loop: a thrown `Response` is returned as deliberate control flow; anything else is logged + 500. */
  /**
   * Build a route's fused Web renderer. Composition happens once at
   * registration; the returned closure is what every request to the route runs. Behavior is
   * byte-identical to the generic `runBare`/`runContextlessBare` + `toResponse` pair - same
   * decoration order, same error routing (thrown `Response` = control flow; anything else logs and
   * 500s), same respond semantics (the lifecycle parity suite pins it).
   */
  private buildFusedWeb(
    handler: InternalHandler,
    decorations: Record<PropertyKey, unknown> | undefined,
    contextless: boolean,
    maxBodyBytes: number,
  ): FusedWebRunner {
    // Same thrown-value contract as the generic lane (`bare-error-lane.ts` via `bareError`); the fused
    // lane only injects its renderer, so a thrown `status(...)` and the flat 500 fold in static headers
    // through `wrapWebResponse`. One source of truth for the error surface, no per-lane copy to drift.
    const logError = (err: unknown, ctx: RawContext): Response =>
      this.bareError(
        err,
        ctx,
        (result, set) => this.wrapWebResponse(toResponse(result, set)),
        this.wrapWebResponse,
      )
    if (contextless && decorations === undefined) {
      // `() => ...` can't observe the context - skip allocating one entirely (errors still build
      // one for the structured log, exactly like runContextlessBare).
      const contextlessHandler = handler as ContextlessHandler
      const fail = (
        err: unknown,
        source: RequestSource,
        params: Record<string, string>,
        search: string | undefined,
        signal: AbortSignal,
        budget: RequestBudget,
        platform: Platform | undefined,
        nativeContext: boolean,
      ): Response =>
        logError(
          err,
          nativeContext
            ? RequestContext.native(
                source,
                params,
                search,
                maxBodyBytes,
                platform,
                this.protoPoisoning,
              )
            : new RequestContext(
                source,
                params,
                search,
                signal,
                budget,
                platform,
                maxBodyBytes,
                this.protoPoisoning,
              ),
        )
      return (source, params, search, signal, budget, platform, nativeContext) => {
        let result: unknown
        try {
          result = contextlessHandler()
        } catch (err) {
          return fail(err, source, params, search, signal, budget, platform, nativeContext)
        }
        if (result instanceof Promise) {
          return result.then(
            (value) => {
              // A synchronous render throw reaches runMatchedLanes; this one would reject.
              try {
                return fusedRespondNoSet(
                  value,
                  this.responseBodyTag,
                  this.staticResponseHeaders,
                  this.onResponseHooks.length === 0,
                  this.onResponseHooks.length === 0 ? undefined : requestOf(source),
                )
              } catch (err) {
                return fail(err, source, params, search, signal, budget, platform, nativeContext)
              }
            },
            (err) => fail(err, source, params, search, signal, budget, platform, nativeContext),
          )
        }
        return fusedRespondNoSet(
          result,
          this.responseBodyTag,
          this.staticResponseHeaders,
          this.onResponseHooks.length === 0,
          this.onResponseHooks.length === 0 ? undefined : requestOf(source),
        )
      }
    }
    return (source, params, search, signal, budget, platform, nativeContext) => {
      const ctx = nativeContext
        ? RequestContext.native(source, params, search, maxBodyBytes, platform, this.protoPoisoning)
        : new RequestContext(
            source,
            params,
            search,
            signal,
            budget,
            platform,
            maxBodyBytes,
            this.protoPoisoning,
          )
      if (decorations !== undefined) Object.assign(ctx, decorations)
      let result: unknown
      try {
        result = handler(ctx)
      } catch (err) {
        return logError(err, ctx)
      }
      if (result instanceof Promise) {
        return result.then(
          (value) => this.respondFused(value, ctx, this.onResponseHooks.length === 0),
          (err) => logError(err, ctx),
        )
      }
      return fusedRespond(
        result,
        ctx,
        this.responseBodyTag,
        this.staticResponseHeaders,
        this.onResponseHooks.length === 0,
      )
    }
  }

  /** A fused Web lane's render in an async continuation, where a result that cannot be rendered
   * must fail like a handler throw; a synchronous render throw reaches {@link runMatchedLanes}. */
  private respondFused(result: unknown, ctx: RawContext, unstamped?: boolean): Response {
    try {
      return fusedRespond(result, ctx, this.responseBodyTag, this.staticResponseHeaders, unstamped)
    } catch (err) {
      return this.bareError(
        err,
        ctx,
        (value, set) => this.wrapWebResponse(toResponse(value, set)),
        this.wrapWebResponse,
      )
    }
  }

  /** Compile the eligible body route's params → parser → validator → handler continuation once. The
   * bounded parser remains shared with the generic lane; only the route-invariant entry lookups and
   * lifecycle dispatch disappear from the common synchronous-validator/synchronous-handler case. */
  private buildFusedBodyRunner(
    handler: InternalHandler,
    bodySchema: StandardSchemaV1,
    paramsSchema: StandardSchemaV1 | undefined,
    decorations: Record<PropertyKey, unknown> | undefined,
    maxBodyBytes: number,
  ): FusedBodyRunner {
    const logError = <T>(
      err: unknown,
      ctx: RawContext,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): T => this.bareError(err, ctx, finalize, wrapResponse)

    const runHandler = <T>(
      ctx: RawContext,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): MaybePromise<T> => {
      if (decorations !== undefined) Object.assign(ctx, decorations)
      let output: MaybePromise<HandlerResult>
      try {
        output = handler(ctx)
      } catch (err) {
        return logError(err, ctx, finalize, wrapResponse)
      }
      if (output instanceof Promise) {
        return output.then(
          (result) => {
            try {
              return finalize(result, responseSet(ctx), ctx)
            } catch (err) {
              return logError(err, ctx, finalize, wrapResponse)
            }
          },
          (err) => logError(err, ctx, finalize, wrapResponse),
        )
      }
      try {
        return finalize(output, responseSet(ctx), ctx)
      } catch (err) {
        return logError(err, ctx, finalize, wrapResponse)
      }
    }

    const runValidated = <T>(
      result: StandardResult<unknown>,
      ctx: RawContext,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): MaybePromise<T> => {
      if (result.issues !== undefined) return wrapResponse(plainValidationError(result.issues))
      ctx.body = result.value
      return runHandler(ctx, finalize, wrapResponse)
    }

    const runParsed = <T>(
      parsed: unknown,
      ctx: RawContext,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): MaybePromise<T> => {
      let validation: StandardResult<unknown> | Promise<StandardResult<unknown>>
      try {
        validation = bodySchema["~standard"].validate(parsed)
      } catch (err) {
        return logError(err, ctx, finalize, wrapResponse)
      }
      if (validation instanceof Promise) {
        return validation.then(
          (settled) => {
            try {
              return runValidated(settled, ctx, finalize, wrapResponse)
            } catch (err) {
              return logError(err, ctx, finalize, wrapResponse)
            }
          },
          (err) => logError(err, ctx, finalize, wrapResponse),
        )
      }
      try {
        return runValidated(validation, ctx, finalize, wrapResponse)
      } catch (err) {
        return logError(err, ctx, finalize, wrapResponse)
      }
    }

    const readBody = <T>(
      source: RequestSource,
      ctx: RawContext,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): MaybePromise<T> =>
      readBodyFramedNow(
        source,
        maxBodyBytes,
        this.protoPoisoning,
        (parsed) => runParsed(parsed, ctx, finalize, wrapResponse),
        wrapResponse,
        (err) => logError(err, ctx, finalize, wrapResponse),
        bodySchema,
        this.formOrigins,
      )

    return <T>(
      source: RequestSource,
      params: Record<string, string>,
      search: string | undefined,
      signal: AbortSignal,
      budget: RequestBudget,
      platform: Platform | undefined,
      nativeContext: boolean,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): MaybePromise<T> => {
      const ctx = nativeContext
        ? RequestContext.native(source, params, search, maxBodyBytes, platform, this.protoPoisoning)
        : new RequestContext(
            source,
            params,
            search,
            signal,
            budget,
            platform,
            maxBodyBytes,
            this.protoPoisoning,
          )
      if (paramsSchema === undefined) return readBody(source, ctx, finalize, wrapResponse)
      let validation: StandardResult<unknown> | Promise<StandardResult<unknown>>
      try {
        validation = paramsSchema["~standard"].validate(ctx.params)
      } catch (err) {
        return logError(err, ctx, finalize, wrapResponse)
      }
      if (validation instanceof Promise) {
        return validation.then(
          (settled) => {
            if (settled.issues !== undefined)
              return wrapResponse(plainValidationError(settled.issues))
            // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
            ctx.params = settled.value as Record<string, string>
            return readBody(source, ctx, finalize, wrapResponse)
          },
          (err) => logError(err, ctx, finalize, wrapResponse),
        )
      }
      if (validation.issues !== undefined)
        return wrapResponse(plainValidationError(validation.issues))
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
      ctx.params = validation.value as Record<string, string>
      return readBody(source, ctx, finalize, wrapResponse)
    }
  }

  /** Web adapter wrapper for the shared body runner. Node passes its native finalizer directly through
   * the execution plan, while Web needs the live context to preserve lazy `c.set` controls. */
  private buildFusedBodyWeb(body: FusedBodyRunner): FusedWebRunner {
    return (source, params, search, signal, budget, platform, nativeContext) =>
      body(
        source,
        params,
        search,
        signal,
        budget,
        platform,
        nativeContext,
        this.finalizeResponse,
        this.wrapWebResponse,
      ) as MaybePromise<Response>
  }

  /** The fused Web lane for routes with path params and/or a query schema: validate + handler + respond
   * in one closure, with no lifecycle promise when the validators and handler are sync. */
  private buildFusedQueryWeb(
    handler: InternalHandler,
    decorations: Record<PropertyKey, unknown> | undefined,
    querySchema: StandardSchemaV1 | undefined,
    paramsSchema: StandardSchemaV1 | undefined,
    maxBodyBytes: number,
  ): FusedWebRunner {
    // Same thrown-value contract as the generic lane (`bare-error-lane.ts` via `bareError`); the fused
    // lane only injects its renderer, so a thrown `status(...)` and the flat 500 fold in static headers
    // through `wrapWebResponse`. One source of truth for the error surface, no per-lane copy to drift.
    const logError = (err: unknown, ctx: RawContext): Response =>
      this.bareError(
        err,
        ctx,
        (result, set) => this.wrapWebResponse(toResponse(result, set)),
        this.wrapWebResponse,
      )
    const runHandler = (ctx: RawContext, value: unknown): MaybePromise<Response> => {
      if (querySchema !== undefined) ctx.query = value
      let result: unknown
      try {
        result = handler(ctx)
      } catch (err) {
        return logError(err, ctx)
      }
      if (result instanceof Promise) {
        return result.then(
          (settled) => this.respondFused(settled, ctx, this.onResponseHooks.length === 0),
          (err) => logError(err, ctx),
        )
      }
      return fusedRespond(
        result,
        ctx,
        this.responseBodyTag,
        this.staticResponseHeaders,
        this.onResponseHooks.length === 0,
      )
    }
    const runQuery = (ctx: RawContext, rawSearch: string | undefined): MaybePromise<Response> => {
      if (querySchema === undefined) return runHandler(ctx, undefined)
      let validation: MaybePromise<StandardResult<unknown>>
      try {
        validation = querySchema["~standard"].validate(
          queryObjectOf(rawSearch ?? ctx[CONTEXT_SEARCH]),
        )
      } catch (err) {
        return logError(err, ctx)
      }
      if (validation instanceof Promise) {
        return validation.then(
          (settled) =>
            settled.issues !== undefined
              ? this.wrapWebResponse(plainValidationError(settled.issues))
              : runHandler(ctx, settled.value),
          (err) => logError(err, ctx),
        )
      }
      if (validation.issues !== undefined)
        return this.wrapWebResponse(plainValidationError(validation.issues))
      return runHandler(ctx, validation.value)
    }
    return (source, params, search, signal, budget, platform, nativeContext) => {
      const ctx = nativeContext
        ? RequestContext.native(source, params, search, maxBodyBytes, platform, this.protoPoisoning)
        : new RequestContext(
            source,
            params,
            search,
            signal,
            budget,
            platform,
            maxBodyBytes,
            this.protoPoisoning,
          )
      if (decorations !== undefined) Object.assign(ctx, decorations)
      if (paramsSchema === undefined) return runQuery(ctx, search)
      let validation: MaybePromise<StandardResult<unknown>>
      try {
        validation = paramsSchema["~standard"].validate(ctx.params)
      } catch (err) {
        return logError(err, ctx)
      }
      if (validation instanceof Promise) {
        return validation.then(
          (settled) => {
            if (settled.issues !== undefined)
              return this.wrapWebResponse(plainValidationError(settled.issues))
            // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
            ctx.params = settled.value as Record<string, string>
            return runQuery(ctx, search)
          },
          (err) => logError(err, ctx),
        )
      }
      if (validation.issues !== undefined)
        return this.wrapWebResponse(plainValidationError(validation.issues))
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
      ctx.params = validation.value as Record<string, string>
      return runQuery(ctx, search)
    }
  }

  /**
   * The stage chain a hook shape runs - derive, before, handler, after, respond - for the Web lane,
   * built once per server and shared by every route with the same number of hooks in each phase (none,
   * one or several). The chain reads a route's handler and hooks from its `FusedHooks` per request, so
   * a route's own closure (see {@link buildFusedLifecycleWeb}) holds only that record and its schemas,
   * and memory grows with the number of distinct shapes, not routes or hook functions.
   */
  private fusedWebStages(
    deriveCount: HookCount,
    beforeCount: HookCount,
    afterCount: HookCount,
  ): FusedWebStart {
    // A shape creates only the stages it uses. Which stage follows which is settled once here, so a
    // request makes one call per hook and per phase. A phase with a single hook, the common middleware
    // shape, gets a straight-line closure that reads that hook from the route; a phase with several
    // loops over the route's array, running synchronous hooks in place so the stack stays flat however
    // many a phase holds, and only a hook that returns a promise re-enters its stage from a microtask.
    // Each request supplies its own context and route.
    type Stage = (ctx: RawContext, route: FusedHooks, index: number) => MaybePromise<Response>
    type AfterStage = (
      result: unknown,
      ctx: RawContext,
      route: FusedHooks,
      index: number,
    ) => MaybePromise<Response>
    let runAfter: AfterStage
    if (afterCount === 0) {
      runAfter = (result, ctx, route) =>
        this.respondHooks(result, ctx, route, this.onResponseHooks.length === 0)
    } else if (afterCount === 1) {
      runAfter = (result, ctx, route) => {
        let transformed: unknown
        try {
          transformed = route.afters[0]!(result, ctx)
        } catch (err) {
          return this.fusedWebRouteFail(err, ctx, route)
        }
        if (transformed instanceof Promise) {
          return transformed.then(
            (value) => this.respondHooks(value, ctx, route, this.onResponseHooks.length === 0),
            (err) => this.fusedWebRouteFail(err, ctx, route),
          )
        }
        return this.respondHooks(transformed, ctx, route, this.onResponseHooks.length === 0)
      }
    } else {
      runAfter = (result, ctx, route, index) => {
        const lastAfter = route.afters.length - 1
        for (;;) {
          let transformed: unknown
          try {
            transformed = route.afters[index]!(result, ctx)
          } catch (err) {
            return this.fusedWebRouteFail(err, ctx, route)
          }
          if (transformed instanceof Promise) {
            return transformed.then(
              (value) =>
                index < lastAfter
                  ? runAfter(value, ctx, route, index + 1)
                  : this.respondHooks(value, ctx, route, this.onResponseHooks.length === 0),
              (err) => this.fusedWebRouteFail(err, ctx, route),
            )
          }
          if (index === lastAfter) {
            return this.respondHooks(transformed, ctx, route, this.onResponseHooks.length === 0)
          }
          result = transformed
          index++
        }
      }
    }
    const runHandler: Stage = (ctx, route) => {
      let result: unknown
      try {
        result = route.handler(ctx)
      } catch (err) {
        return this.fusedWebRouteFail(err, ctx, route)
      }
      if (result instanceof Promise) {
        return result.then(
          (value) => runAfter(value, ctx, route, 0),
          (err) => this.fusedWebRouteFail(err, ctx, route),
        )
      }
      return runAfter(result, ctx, route, 0)
    }
    let runBefore: Stage
    if (beforeCount === 0) {
      runBefore = runHandler
    } else if (beforeCount === 1) {
      runBefore = (ctx, route) => {
        let early: unknown
        try {
          early = route.befores[0]!(ctx)
        } catch (err) {
          return this.fusedWebRouteFail(err, ctx, route)
        }
        if (early instanceof Promise) {
          return early.then(
            (settled) =>
              settled === undefined
                ? runHandler(ctx, route, 0)
                : this.respondHooks(settled, ctx, route),
            (err) => this.fusedWebRouteFail(err, ctx, route),
          )
        }
        if (early === undefined) return runHandler(ctx, route, 0)
        return this.respondHooks(early, ctx, route)
      }
    } else {
      runBefore = (ctx, route, index) => {
        const lastBefore = route.befores.length - 1
        for (;;) {
          let early: unknown
          try {
            early = route.befores[index]!(ctx)
          } catch (err) {
            return this.fusedWebRouteFail(err, ctx, route)
          }
          if (early instanceof Promise) {
            return early.then(
              (settled) => {
                if (settled !== undefined) return this.respondHooks(settled, ctx, route)
                return index < lastBefore
                  ? runBefore(ctx, route, index + 1)
                  : runHandler(ctx, route, 0)
              },
              (err) => this.fusedWebRouteFail(err, ctx, route),
            )
          }
          if (early !== undefined) return this.respondHooks(early, ctx, route)
          if (index === lastBefore) return runHandler(ctx, route, 0)
          index++
        }
      }
    }
    let runDerive: Stage
    if (deriveCount === 0) {
      runDerive = runBefore
    } else if (deriveCount === 1) {
      runDerive = (ctx, route) => {
        let derived: unknown
        try {
          derived = route.derives[0]!(ctx)
        } catch (err) {
          return this.fusedWebRouteFail(err, ctx, route)
        }
        if (derived instanceof Promise) {
          return derived.then(
            (settled) => {
              if (isResponseResult(settled) || settled instanceof Response) {
                return this.respondHooks(settled, ctx, route)
              }
              try {
                Object.assign(ctx, settled)
              } catch (err) {
                return this.fusedWebRouteFail(err, ctx, route)
              }
              return runBefore(ctx, route, 0)
            },
            (err) => this.fusedWebRouteFail(err, ctx, route),
          )
        }
        if (isResponseResult(derived) || derived instanceof Response) {
          return this.respondHooks(derived, ctx, route)
        }
        try {
          Object.assign(ctx, derived)
        } catch (err) {
          return this.fusedWebRouteFail(err, ctx, route)
        }
        return runBefore(ctx, route, 0)
      }
    } else {
      runDerive = (ctx, route, index) => {
        const lastDerive = route.derives.length - 1
        for (;;) {
          let derived: unknown
          try {
            derived = route.derives[index]!(ctx)
          } catch (err) {
            return this.fusedWebRouteFail(err, ctx, route)
          }
          if (derived instanceof Promise) {
            return derived.then(
              (settled) => {
                if (isResponseResult(settled) || settled instanceof Response) {
                  return this.respondHooks(settled, ctx, route)
                }
                try {
                  Object.assign(ctx, settled)
                } catch (err) {
                  return this.fusedWebRouteFail(err, ctx, route)
                }
                return index < lastDerive
                  ? runDerive(ctx, route, index + 1)
                  : runBefore(ctx, route, 0)
              },
              (err) => this.fusedWebRouteFail(err, ctx, route),
            )
          }
          if (isResponseResult(derived) || derived instanceof Response) {
            return this.respondHooks(derived, ctx, route)
          }
          try {
            Object.assign(ctx, derived)
          } catch (err) {
            return this.fusedWebRouteFail(err, ctx, route)
          }
          if (index === lastDerive) return runBefore(ctx, route, 0)
          index++
        }
      }
    }
    return runDerive
  }

  /**
   * Compile a fused lifecycle route's entry closure: parse (body) → validate → the shared stage chain
   * of its hook shape (derive → before → handler → after → respond, see {@link fusedWebStages}) in a
   * single frame, where the generic program walks staged hook loops. `selectRouteLanes` admits ordinary
   * validation stages and derive/before/after/error hooks, while excluding auth-first ordering, custom
   * validation recovery, outer wrappers and response contracts. The shared input sequence preserves
   * the program's validation order around body parsing; the hook chain preserves thrown-value, `c.set`
   * and response-rendering semantics. The route's closure holds its `FusedHooks` and schemas, so a
   * request allocates no step closures.
   */
  /**
   * Keep the common one-derive/one-before shape bound to its hooks. Inline its synchronous path to
   * avoid stage calls; retain helper closures only for promise continuations.
   */
  private buildFusedLifecycleWebSingle(
    handler: InternalHandler,
    derive: RawDerive,
    before: RawBeforeHandle,
    after: RawAfterHandle | undefined,
    maxBodyBytes: number,
  ): FusedWebRunner {
    const runAfter =
      after === undefined
        ? (result: unknown, ctx: RawContext): MaybePromise<Response> =>
            this.respondFused(result, ctx, this.onResponseHooks.length === 0)
        : (result: unknown, ctx: RawContext): MaybePromise<Response> => {
            let transformed: unknown
            try {
              transformed = after(result, ctx)
            } catch (err) {
              return this.fusedWebFail(err, ctx)
            }
            if (transformed instanceof Promise) {
              return transformed.then(
                (value) => this.respondFused(value, ctx, this.onResponseHooks.length === 0),
                (err) => this.fusedWebFail(err, ctx),
              )
            }
            return this.respondFused(transformed, ctx, this.onResponseHooks.length === 0)
          }

    const runHandler = (ctx: RawContext): MaybePromise<Response> => {
      let result: unknown
      try {
        result = handler(ctx)
      } catch (err) {
        return this.fusedWebFail(err, ctx)
      }
      if (result instanceof Promise) {
        return result.then(
          (value) => runAfter(value, ctx),
          (err) => this.fusedWebFail(err, ctx),
        )
      }
      return runAfter(result, ctx)
    }

    const runBefore = (ctx: RawContext): MaybePromise<Response> => {
      let early: unknown
      try {
        early = before(ctx)
      } catch (err) {
        return this.fusedWebFail(err, ctx)
      }
      if (early instanceof Promise) {
        return early.then(
          (settled) => (settled === undefined ? runHandler(ctx) : this.respondFused(settled, ctx)),
          (err) => this.fusedWebFail(err, ctx),
        )
      }
      if (early === undefined) return runHandler(ctx)
      return this.respondFused(early, ctx)
    }

    return (source, params, search, signal, budget, platform, nativeContext) => {
      const ctx = nativeContext
        ? RequestContext.native(source, params, search, maxBodyBytes, platform, this.protoPoisoning)
        : new RequestContext(
            source,
            params,
            search,
            signal,
            budget,
            platform,
            maxBodyBytes,
            this.protoPoisoning,
          )

      let derived: unknown
      try {
        derived = derive(ctx)
      } catch (err) {
        return this.fusedWebFail(err, ctx)
      }
      if (derived instanceof Promise) {
        return derived.then(
          (settled) => {
            if (isResponseResult(settled) || settled instanceof Response)
              return this.respondFused(settled, ctx)
            try {
              Object.assign(ctx, settled)
            } catch (err) {
              return this.fusedWebFail(err, ctx)
            }
            return runBefore(ctx)
          },
          (err) => this.fusedWebFail(err, ctx),
        )
      }
      if (isResponseResult(derived) || derived instanceof Response)
        return this.respondFused(derived, ctx)

      let early: unknown
      let result: unknown
      let transformed: unknown
      let handlerPromise: Promise<unknown> | undefined
      try {
        Object.assign(ctx, derived)
        early = before(ctx)
        if (early === undefined) {
          result = handler(ctx)
          if (result instanceof Promise) handlerPromise = result
          else if (after !== undefined) transformed = after(result, ctx)
        }
      } catch (err) {
        return this.fusedWebFail(err, ctx)
      }

      if (early instanceof Promise) {
        return early.then(
          (settled) => (settled === undefined ? runHandler(ctx) : this.respondFused(settled, ctx)),
          (err) => this.fusedWebFail(err, ctx),
        )
      }
      if (early !== undefined) return this.respondFused(early, ctx)
      if (handlerPromise !== undefined) {
        return handlerPromise.then(
          (value) =>
            after === undefined
              ? this.respondFused(value, ctx, this.onResponseHooks.length === 0)
              : runAfter(value, ctx),
          (err) => this.fusedWebFail(err, ctx),
        )
      }
      if (after === undefined)
        return this.respondFused(result, ctx, this.onResponseHooks.length === 0)
      if (transformed instanceof Promise) {
        return transformed.then(
          (value) => this.respondFused(value, ctx, this.onResponseHooks.length === 0),
          (err) => this.fusedWebFail(err, ctx),
        )
      }
      return this.respondFused(transformed, ctx, this.onResponseHooks.length === 0)
    }
  }

  private buildFusedLifecycleWeb(
    route: FusedHooks,
    schema: RouteSchema | undefined,
    maxBodyBytes: number,
  ): FusedWebRunner {
    const validationStages = compileFusedValidationStages(schema)
    const bodySchema = schema?.body
    if (
      validationStages.length === 0 &&
      bodySchema === undefined &&
      route.errors.length === 0 &&
      route.decorations === undefined &&
      route.derives.length === 1 &&
      route.befores.length === 1 &&
      route.afters.length <= 1
    ) {
      const derive = route.derives[0]
      const before = route.befores[0]
      if (derive !== undefined && before !== undefined) {
        return this.buildFusedLifecycleWebSingle(
          route.handler,
          derive,
          before,
          route.afters[0],
          maxBodyBytes,
        )
      }
    }
    const runDerive = sharedStages(WEB_STAGES, this, route, (d, b, a) =>
      this.fusedWebStages(d, b, a),
    )
    const decorations = route.decorations
    if (bodySchema === undefined) {
      return (source, params, search, signal, budget, platform, nativeContext) => {
        const ctx = nativeContext
          ? RequestContext.native(
              source,
              params,
              search,
              maxBodyBytes,
              platform,
              this.protoPoisoning,
            )
          : new RequestContext(
              source,
              params,
              search,
              signal,
              budget,
              platform,
              maxBodyBytes,
              this.protoPoisoning,
            )
        if (decorations !== undefined) Object.assign(ctx, decorations)
        if (validationStages.length === 0) return runDerive(ctx, route, 0)
        return runFusedValidationStages(
          validationStages,
          source,
          ctx,
          this.wrapWebResponse,
          (err) => this.fusedWebRouteFail(err, ctx, route),
          () => runDerive(ctx, route, 0),
        )
      }
    }
    const queryIndex =
      schema?.query === undefined ? validationStages.length : validationStages.length - 1
    const beforeBodyStages = validationStages.slice(0, queryIndex)
    const afterBodyStages = validationStages.slice(queryIndex)
    const runAfterBody = (source: RequestSource, ctx: RawContext): MaybePromise<Response> =>
      afterBodyStages.length === 0
        ? runDerive(ctx, route, 0)
        : runFusedValidationStages(
            afterBodyStages,
            source,
            ctx,
            this.wrapWebResponse,
            (err) => this.fusedWebRouteFail(err, ctx, route),
            () => runDerive(ctx, route, 0),
          )
    const onParsed = (
      parsed: unknown,
      source: RequestSource,
      ctx: RawContext,
    ): MaybePromise<Response> => {
      let validation: StandardResult<unknown> | Promise<StandardResult<unknown>>
      try {
        validation = bodySchema["~standard"].validate(parsed)
      } catch (err) {
        return this.fusedWebRouteFail(err, ctx, route)
      }
      if (validation instanceof Promise) {
        return validation.then(
          (settled) => {
            if (settled.issues !== undefined)
              return this.wrapWebResponse(plainValidationError(settled.issues))
            ctx.body = settled.value
            return runAfterBody(source, ctx)
          },
          (err) => this.fusedWebRouteFail(err, ctx, route),
        )
      }
      if (validation.issues !== undefined)
        return this.wrapWebResponse(plainValidationError(validation.issues))
      ctx.body = validation.value
      return runAfterBody(source, ctx)
    }
    const readBody = (source: RequestSource, ctx: RawContext): MaybePromise<Response> =>
      readBodyFramedNow(
        source,
        maxBodyBytes,
        this.protoPoisoning,
        (parsed) => onParsed(parsed, source, ctx),
        this.wrapWebResponse,
        (err) => this.fusedWebRouteFail(err, ctx, route),
        bodySchema,
        this.formOrigins,
      )
    return (source, params, search, signal, budget, platform, nativeContext) => {
      const ctx = nativeContext
        ? RequestContext.native(source, params, search, maxBodyBytes, platform, this.protoPoisoning)
        : new RequestContext(
            source,
            params,
            search,
            signal,
            budget,
            platform,
            maxBodyBytes,
            this.protoPoisoning,
          )
      if (decorations !== undefined) Object.assign(ctx, decorations)
      if (beforeBodyStages.length === 0) return readBody(source, ctx)
      return runFusedValidationStages(
        beforeBodyStages,
        source,
        ctx,
        this.wrapWebResponse,
        (err) => this.fusedWebRouteFail(err, ctx, route),
        () => readBody(source, ctx),
      )
    }
  }

  /**
   * The Node-direct twin of {@link fusedWebStages}: the same chain, finalizing through the caller's
   * own `finalize`, shared by every route with the same hook shape. A terminal `finalize` throw (an
   * unstringifiable handler return on the Node lane) is caught as `finishLifecycleContract` catches it.
   */
  private fusedNodeStages(
    deriveCount: HookCount,
    beforeCount: HookCount,
    afterCount: HookCount,
  ): FusedNodeStart {
    const finishResult = <T>(
      result: unknown,
      ctx: RawContext,
      route: FusedHooks,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): MaybePromise<T> => {
      try {
        return finalize(result, responseSet(ctx), ctx)
      } catch (err) {
        return this.fusedFail(err, ctx, route, finalize, wrapResponse)
      }
    }

    // The stages read the route's hooks, as in the Web builder: a shape creates only the stages it uses,
    // a phase with one hook gets a straight-line closure, and a phase with several loops over the route's
    // array. The generic `T` of each stage is the caller's outcome type.
    type Stage = <T>(
      ctx: RawContext,
      route: FusedHooks,
      finalize: Finalize<T>,
      wrapResponse: Wrap<T>,
      index: number,
    ) => MaybePromise<T>
    type AfterStage = <T>(
      result: unknown,
      ctx: RawContext,
      route: FusedHooks,
      finalize: Finalize<T>,
      wrapResponse: Wrap<T>,
      index: number,
    ) => MaybePromise<T>

    let runAfter: AfterStage
    if (afterCount === 0) {
      runAfter = (result, ctx, route, finalize, wrapResponse) =>
        finishResult(result, ctx, route, finalize, wrapResponse)
    } else if (afterCount === 1) {
      runAfter = (result, ctx, route, finalize, wrapResponse) => {
        let transformed: unknown
        try {
          transformed = route.afters[0]!(result, ctx)
        } catch (err) {
          return this.fusedFail(err, ctx, route, finalize, wrapResponse)
        }
        if (transformed instanceof Promise) {
          return transformed.then(
            (value) => finishResult(value, ctx, route, finalize, wrapResponse),
            (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
          )
        }
        return finishResult(transformed, ctx, route, finalize, wrapResponse)
      }
    } else {
      runAfter = (result, ctx, route, finalize, wrapResponse, index) => {
        const lastAfter = route.afters.length - 1
        for (;;) {
          let transformed: unknown
          try {
            transformed = route.afters[index]!(result, ctx)
          } catch (err) {
            return this.fusedFail(err, ctx, route, finalize, wrapResponse)
          }
          if (transformed instanceof Promise) {
            return transformed.then(
              (value) =>
                index < lastAfter
                  ? runAfter(value, ctx, route, finalize, wrapResponse, index + 1)
                  : finishResult(value, ctx, route, finalize, wrapResponse),
              (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
            )
          }
          if (index === lastAfter)
            return finishResult(transformed, ctx, route, finalize, wrapResponse)
          result = transformed
          index++
        }
      }
    }

    const runHandler: Stage = (ctx, route, finalize, wrapResponse) => {
      let result: unknown
      try {
        result = route.handler(ctx)
      } catch (err) {
        return this.fusedFail(err, ctx, route, finalize, wrapResponse)
      }
      if (result instanceof Promise) {
        return result.then(
          (value) => runAfter(value, ctx, route, finalize, wrapResponse, 0),
          (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
        )
      }
      return runAfter(result, ctx, route, finalize, wrapResponse, 0)
    }

    let runBefore: Stage
    if (beforeCount === 0) {
      runBefore = runHandler
    } else if (beforeCount === 1) {
      runBefore = (ctx, route, finalize, wrapResponse) => {
        let early: unknown
        try {
          early = route.befores[0]!(ctx)
        } catch (err) {
          return this.fusedFail(err, ctx, route, finalize, wrapResponse)
        }
        if (early instanceof Promise) {
          return early.then(
            (settled) =>
              settled === undefined
                ? runHandler(ctx, route, finalize, wrapResponse, 0)
                : finishResult(settled, ctx, route, finalize, wrapResponse),
            (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
          )
        }
        if (early === undefined) return runHandler(ctx, route, finalize, wrapResponse, 0)
        return finishResult(early, ctx, route, finalize, wrapResponse)
      }
    } else {
      runBefore = (ctx, route, finalize, wrapResponse, index) => {
        const lastBefore = route.befores.length - 1
        for (;;) {
          let early: unknown
          try {
            early = route.befores[index]!(ctx)
          } catch (err) {
            return this.fusedFail(err, ctx, route, finalize, wrapResponse)
          }
          if (early instanceof Promise) {
            return early.then(
              (settled) => {
                if (settled !== undefined)
                  return finishResult(settled, ctx, route, finalize, wrapResponse)
                return index < lastBefore
                  ? runBefore(ctx, route, finalize, wrapResponse, index + 1)
                  : runHandler(ctx, route, finalize, wrapResponse, 0)
              },
              (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
            )
          }
          if (early !== undefined) return finishResult(early, ctx, route, finalize, wrapResponse)
          if (index === lastBefore) return runHandler(ctx, route, finalize, wrapResponse, 0)
          index++
        }
      }
    }

    let runDerive: Stage
    if (deriveCount === 0) {
      runDerive = runBefore
    } else if (deriveCount === 1) {
      runDerive = (ctx, route, finalize, wrapResponse) => {
        let derived: unknown
        try {
          derived = route.derives[0]!(ctx)
        } catch (err) {
          return this.fusedFail(err, ctx, route, finalize, wrapResponse)
        }
        if (derived instanceof Promise) {
          return derived.then(
            (settled) => {
              if (isResponseResult(settled) || settled instanceof Response) {
                return finishResult(settled, ctx, route, finalize, wrapResponse)
              }
              try {
                Object.assign(ctx, settled)
              } catch (err) {
                return this.fusedFail(err, ctx, route, finalize, wrapResponse)
              }
              return runBefore(ctx, route, finalize, wrapResponse, 0)
            },
            (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
          )
        }
        if (isResponseResult(derived) || derived instanceof Response) {
          return finishResult(derived, ctx, route, finalize, wrapResponse)
        }
        try {
          Object.assign(ctx, derived)
        } catch (err) {
          return this.fusedFail(err, ctx, route, finalize, wrapResponse)
        }
        return runBefore(ctx, route, finalize, wrapResponse, 0)
      }
    } else {
      runDerive = (ctx, route, finalize, wrapResponse, index) => {
        const lastDerive = route.derives.length - 1
        for (;;) {
          let derived: unknown
          try {
            derived = route.derives[index]!(ctx)
          } catch (err) {
            return this.fusedFail(err, ctx, route, finalize, wrapResponse)
          }
          if (derived instanceof Promise) {
            return derived.then(
              (settled) => {
                if (isResponseResult(settled) || settled instanceof Response) {
                  return finishResult(settled, ctx, route, finalize, wrapResponse)
                }
                try {
                  Object.assign(ctx, settled)
                } catch (err) {
                  return this.fusedFail(err, ctx, route, finalize, wrapResponse)
                }
                return index < lastDerive
                  ? runDerive(ctx, route, finalize, wrapResponse, index + 1)
                  : runBefore(ctx, route, finalize, wrapResponse, 0)
              },
              (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
            )
          }
          if (isResponseResult(derived) || derived instanceof Response) {
            return finishResult(derived, ctx, route, finalize, wrapResponse)
          }
          try {
            Object.assign(ctx, derived)
          } catch (err) {
            return this.fusedFail(err, ctx, route, finalize, wrapResponse)
          }
          if (index === lastDerive) return runBefore(ctx, route, finalize, wrapResponse, 0)
          index++
        }
      }
    }
    return runDerive
  }

  /**
   * The Node-direct twin of {@link buildFusedLifecycleWeb}: the same steps, finalizing through the
   * caller's own `finalize` (the Node outcome on the direct lane) instead of building a `Response`, so
   * the `!webFast` dispatcher runs these routes in one frame rather than the generic program. A
   * terminal `finalize` throw (an unstringifiable handler return on the Node lane) is caught as
   * `finishLifecycleContract` catches it; the body's 415/400 renders take `wrapResponse` directly.
   */
  private buildFusedLifecycleRunner(
    route: FusedHooks,
    schema: RouteSchema | undefined,
    maxBodyBytes: number,
  ): FusedBodyRunner {
    const validationStages = compileFusedValidationStages(schema)
    const bodySchema = schema?.body
    const runDerive = sharedStages(NODE_STAGES, this, route, (d, b, a) =>
      this.fusedNodeStages(d, b, a),
    )
    const decorations = route.decorations

    if (bodySchema === undefined) {
      return <T>(
        source: RequestSource,
        params: Record<string, string>,
        search: string | undefined,
        signal: AbortSignal,
        budget: RequestBudget,
        platform: Platform | undefined,
        nativeContext: boolean,
        finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
        wrapResponse: (response: Response | ResponseResult) => T,
      ): MaybePromise<T> => {
        const ctx = nativeContext
          ? RequestContext.native(
              source,
              params,
              search,
              maxBodyBytes,
              platform,
              this.protoPoisoning,
            )
          : new RequestContext(
              source,
              params,
              search,
              signal,
              budget,
              platform,
              maxBodyBytes,
              this.protoPoisoning,
            )
        if (decorations !== undefined) Object.assign(ctx, decorations)
        if (validationStages.length === 0) return runDerive(ctx, route, finalize, wrapResponse, 0)
        return runFusedValidationStages(
          validationStages,
          source,
          ctx,
          wrapResponse,
          (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
          () => runDerive(ctx, route, finalize, wrapResponse, 0),
        )
      }
    }

    const queryIndex =
      schema?.query === undefined ? validationStages.length : validationStages.length - 1
    const beforeBodyStages = validationStages.slice(0, queryIndex)
    const afterBodyStages = validationStages.slice(queryIndex)
    const runAfterBody = <T>(
      source: RequestSource,
      ctx: RawContext,
      finalize: Finalize<T>,
      wrapResponse: Wrap<T>,
    ): MaybePromise<T> =>
      afterBodyStages.length === 0
        ? runDerive(ctx, route, finalize, wrapResponse, 0)
        : runFusedValidationStages(
            afterBodyStages,
            source,
            ctx,
            wrapResponse,
            (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
            () => runDerive(ctx, route, finalize, wrapResponse, 0),
          )

    const onParsed = <T>(
      parsed: unknown,
      source: RequestSource,
      ctx: RawContext,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): MaybePromise<T> => {
      let validation: StandardResult<unknown> | Promise<StandardResult<unknown>>
      try {
        validation = bodySchema["~standard"].validate(parsed)
      } catch (err) {
        return this.fusedFail(err, ctx, route, finalize, wrapResponse)
      }
      if (validation instanceof Promise) {
        return validation.then(
          (settled) => {
            if (settled.issues !== undefined)
              return wrapResponse(plainValidationError(settled.issues))
            ctx.body = settled.value
            return runAfterBody(source, ctx, finalize, wrapResponse)
          },
          (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
        )
      }
      if (validation.issues !== undefined)
        return wrapResponse(plainValidationError(validation.issues))
      ctx.body = validation.value
      return runAfterBody(source, ctx, finalize, wrapResponse)
    }
    const readBody = <T>(
      source: RequestSource,
      ctx: RawContext,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): MaybePromise<T> =>
      readBodyFramedNow(
        source,
        maxBodyBytes,
        this.protoPoisoning,
        (parsed) => onParsed(parsed, source, ctx, finalize, wrapResponse),
        wrapResponse,
        (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
        bodySchema,
        this.formOrigins,
      )

    return <T>(
      source: RequestSource,
      params: Record<string, string>,
      search: string | undefined,
      signal: AbortSignal,
      budget: RequestBudget,
      platform: Platform | undefined,
      nativeContext: boolean,
      finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
      wrapResponse: (response: Response | ResponseResult) => T,
    ): MaybePromise<T> => {
      const ctx = nativeContext
        ? RequestContext.native(source, params, search, maxBodyBytes, platform, this.protoPoisoning)
        : new RequestContext(
            source,
            params,
            search,
            signal,
            budget,
            platform,
            maxBodyBytes,
            this.protoPoisoning,
          )
      if (decorations !== undefined) Object.assign(ctx, decorations)
      if (beforeBodyStages.length === 0) return readBody(source, ctx, finalize, wrapResponse)
      return runFusedValidationStages(
        beforeBodyStages,
        source,
        ctx,
        wrapResponse,
        (err) => this.fusedFail(err, ctx, route, finalize, wrapResponse),
        () => readBody(source, ctx, finalize, wrapResponse),
      )
    }
  }

  /** The thrown-value render of the Web fused lifecycle lanes for a route with no error hooks: a
   * `Response` is control flow, anything else is logged and answered with a plain 500. */
  private fusedWebFail(err: unknown, ctx: RawContext): Response {
    return this.bareError(err, ctx, this.finalizeResponse, this.wrapWebResponse)
  }

  /** {@link fusedWebFail} for a fused route that may have error hooks. */
  private fusedWebRouteFail(
    err: unknown,
    ctx: RawContext,
    route: FusedHooks,
  ): MaybePromise<Response> {
    return this.fusedFail(err, ctx, route, this.finalizeResponse, this.wrapWebResponse)
  }

  /** The thrown-value render of a fused lifecycle route. A `Response` or `status(...)` is control flow
   * that no error hook sees, unless it cannot render, which is a fault like any other. Anything else
   * goes to the route's error hooks; with none it is logged and answered with a plain 500. */
  private fusedFail<T>(
    err: unknown,
    ctx: RawContext,
    route: FusedHooks,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> {
    if (route.errors.length === 0) return this.bareError(err, ctx, finalize, wrapResponse)
    let fault = err
    if (err instanceof Response || isResponseResult(err)) {
      try {
        return finalize(err, responseSet(ctx), ctx)
      } catch (renderError) {
        fault = renderError
      }
    }
    return this.runErrorHooks(
      route.errors,
      undefined,
      fault,
      ctx,
      (result, set) => finalize(result, set, ctx),
      wrapResponse,
    )
  }

  /** {@link respondFused} for a fused lifecycle route, whose failures reach its error hooks. */
  private respondHooks(
    result: unknown,
    ctx: RawContext,
    route: FusedHooks,
    unstamped?: boolean,
  ): MaybePromise<Response> {
    try {
      return fusedRespond(result, ctx, this.responseBodyTag, this.staticResponseHeaders, unstamped)
    } catch (err) {
      return this.fusedWebRouteFail(err, ctx, route)
    }
  }

  private bareError<T>(
    err: unknown,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): T {
    // The thrown-value contract lives in `bare-error-lane.ts`, one source of truth for both this
    // lane and the fused body runner. `responseSet` and the logger are injected because they reach
    // into class state; the closure is allocated only on the throw path, never on the hot lane.
    return renderBareError(
      err,
      ctx,
      finalize,
      responseSet,
      (e, c) => this.logRequestError(e, c),
      wrapResponse,
    )
  }

  /**
   * Keep the ordinary thrown-error response independent from the caught value. Deliberate Response
   * control flow is handled by `renderBareError`; every other throw gets this fixed public envelope.
   */
  private internalErrorResponse<T>(wrapResponse: (response: Response | ResponseResult) => T): T {
    return wrapResponse(plainError(500, "internal_error"))
  }

  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runWithAround<T>(
    entry: RouteEntry,
    ctx: RawContext,
    run: () => MaybePromise<T>,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    let outcome: MaybePromise<T>
    try {
      outcome = this.runAround(entry.around, ctx, run)
    } catch (err) {
      return this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse)
    }
    return outcome instanceof Promise
      ? outcome.catch((err) => this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse))
      : outcome
  }

  /** Execute the registration-compiled general stage program. */
  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runProgram<T>(
    entry: RouteEntry,
    source: RequestSource,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    return executeRouteProgram(this, entry, entry.program, source, ctx, finalize, wrapResponse)
  }

  /** Bind a compiled validation stage to its stable schema and the existing recovery contract. */
  // @ts-expect-error TS6133 -- invoked structurally by the general route program
  private validateProgramStage(
    entry: RouteEntry,
    stage: Extract<RouteProgramStage, { kind: ProgramValidationKind }>,
    source: RequestSource,
    ctx: RawContext,
  ): MaybePromise<Response | ResponseResult | undefined> {
    if (stage.kind === "body") return this.readProgramBody(entry, source, ctx)
    const input =
      stage.kind === "headers"
        ? stage.names === undefined
          ? headerObjectOf(source.headers)
          : declaredHeaders(source.headers, stage.names)
        : stage.kind === "query"
          ? queryObjectOf(ctx[CONTEXT_SEARCH])
          : ctx[stage.kind]
    const validation = stage.schema["~standard"].validate(input)
    return validation instanceof Promise
      ? validation.then((result) => this.applyLifecycleValidation(entry, result, ctx, stage.kind))
      : this.applyLifecycleValidation(entry, validation, ctx, stage.kind)
  }

  /** Preserve the existing bounded body reader and its fail-closed framing/prototype checks. */
  private readProgramBody(
    entry: RouteEntry,
    source: RequestSource,
    ctx: RawContext,
  ): MaybePromise<Response | ResponseResult | undefined> {
    const bodySchema = entry.program.bodySchema
    if (bodySchema === undefined) return Promise.resolve(plainError(415, "unsupported_media_type"))
    return this.readAndValidateBody(source, entry, ctx, bodySchema, entry.program.bodyLimit)
  }

  /** Keep thrown Response/status and redacted 500 semantics in one existing error boundary. */
  // @ts-expect-error TS6133 -- invoked structurally by the general route program
  private handleProgramError<T>(
    entry: RouteEntry,
    error: unknown,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    fallback?: () => T,
  ): MaybePromise<T> {
    return this.handleLifecycleError(entry, error, ctx, finalize, wrapResponse, fallback)
  }

  /** Finish a successful program result through response-contract enforcement and finalization. */
  // @ts-expect-error TS6133 -- invoked structurally by the general route program
  private finishProgramResult<T>(
    entry: RouteEntry,
    ctx: RawContext,
    result: unknown,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    return this.finishLifecycleContract(entry, ctx, finalize, wrapResponse, result)
  }

  private runAround<T>(
    hooks: ReadonlyArray<RawAround>,
    ctx: RawContext,
    run: () => MaybePromise<T>,
  ): MaybePromise<T> {
    const dispatch = (index: number): MaybePromise<T> => {
      if (index >= hooks.length) return run()
      const hook = hooks[index]!
      let called = false
      return hook(ctx, () => {
        if (called) throw new Error("around next() called multiple times")
        called = true
        return dispatch(index + 1)
      })
    }
    return dispatch(0)
  }

  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runBodyOnly<T>(
    entry: RouteEntry,
    source: RequestSource,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    return readBodyFramedNow(
      source,
      entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
      this.protoPoisoning,
      (parsed) => this.finishBodyOnly(entry, parsed, ctx, finalize, wrapResponse),
      wrapResponse,
      (err) => this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse),
      entry.schema?.body,
      this.formOrigins,
    )
  }

  /** Validate + run the handler for the bodyOnly path - shared by the inline fast path and the
   * streaming fallback. A method (not per-request closures) so the hot path allocates nothing
   * beyond the one `.then` continuation. */
  private finishBodyOnly<T>(
    entry: RouteEntry,
    parsed: unknown,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    try {
      const bodySchema = entry.schema!.body!
      const validation = bodySchema["~standard"].validate(parsed)
      if (validation instanceof Promise) {
        return validation.then(
          (result) => {
            try {
              const outcome = this.applyBodyValidation(entry, result, ctx, finalize, wrapResponse)
              return outcome instanceof Promise
                ? outcome.catch((err) =>
                    this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse),
                  )
                : outcome
            } catch (err) {
              return this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse)
            }
          },
          (err) => this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse),
        )
      }
      const outcome = this.applyBodyValidation(entry, validation, ctx, finalize, wrapResponse)
      return outcome instanceof Promise
        ? outcome.catch((err) => this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse))
        : outcome
    } catch (err) {
      return this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse)
    }
  }

  private executeHandler<T>(
    entry: RouteEntry,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse?: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    if (entry.hasDecorations) Object.assign(ctx, entry.decorations)
    const handlerOutput = entry.handler(ctx)
    if (handlerOutput instanceof Promise) {
      return handlerOutput.then(
        (value) => finalize(value, responseSet(ctx), ctx),
        (err) => {
          if (wrapResponse) {
            return this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse)
          }
          throw err
        },
      )
    }
    return finalize(handlerOutput, responseSet(ctx), ctx)
  }

  private handleValidationErrorRecovery<T>(
    entry: RouteEntry,
    recovery: unknown,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    originalIssues: ReadonlyArray<StandardIssue>,
    kind: "body" | "query",
  ): MaybePromise<T> {
    if (recovery !== undefined) {
      if (recovery instanceof Response) {
        return wrapResponse(recovery)
      }
      if (kind === "body" && entry.schema?.body) {
        const validation = entry.schema.body["~standard"].validate(recovery)
        if (validation instanceof Promise) {
          return validation.then((settled) => {
            if (settled.issues !== undefined)
              return wrapResponse(plainValidationError(settled.issues))
            ctx.body = settled.value
            return this.executeHandler(entry, ctx, finalize)
          })
        }
        if (validation.issues !== undefined)
          return wrapResponse(plainValidationError(validation.issues))
        ctx.body = validation.value
        return this.executeHandler(entry, ctx, finalize)
      }
      if (kind === "query" && entry.schema?.query) {
        const validation = entry.schema.query["~standard"].validate(recovery)
        if (validation instanceof Promise) {
          return validation.then(
            (settled) => {
              if (settled.issues !== undefined)
                return wrapResponse(plainValidationError(settled.issues))
              ctx.query = settled.value
              return this.executeHandler(entry, ctx, finalize, wrapResponse)
            },
            (err) => this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse),
          )
        }
        if (validation.issues !== undefined)
          return wrapResponse(plainValidationError(validation.issues))
        ctx.query = validation.value
        return this.executeHandler(entry, ctx, finalize, wrapResponse)
      }
    }
    return wrapResponse(plainValidationError(originalIssues))
  }

  private applyBodyValidation<T>(
    entry: RouteEntry,
    result: StandardResult<unknown>,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    if (result.issues !== undefined) {
      const hook = entry.schema?.onValidationError ?? this.defaultOnValidationError
      if (hook) {
        const recovery = hook(result.issues, ctx as RawContext & Context, "body")
        if (recovery instanceof Promise) {
          return recovery.then((rec) =>
            this.handleValidationErrorRecovery(
              entry,
              rec,
              ctx,
              finalize,
              wrapResponse,
              result.issues!,
              "body",
            ),
          )
        }
        return this.handleValidationErrorRecovery(
          entry,
          recovery,
          ctx,
          finalize,
          wrapResponse,
          result.issues,
          "body",
        )
      }
      return wrapResponse(plainValidationError(result.issues))
    }
    ctx.body = result.value
    return this.executeHandler(entry, ctx, finalize)
  }

  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runQueryOnly<T>(
    entry: RouteEntry,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    try {
      // Call the validator directly for the raw StandardResult (read `.issues`/`.value`) - skip
      // `validateStandard`'s per-request wrapper-object allocation, mirroring the bodyOnly path.
      const validation = entry.schema!.query!["~standard"].validate(
        queryObjectOf(ctx[CONTEXT_SEARCH]),
      )
      if (validation instanceof Promise) {
        return validation.then(
          (settled) => {
            try {
              const outcome = this.applyQueryValidation(entry, settled, ctx, finalize, wrapResponse)
              return outcome instanceof Promise
                ? outcome.catch((err) =>
                    this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse),
                  )
                : outcome
            } catch (err) {
              return this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse)
            }
          },
          (err) => this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse),
        )
      }
      return this.applyQueryValidation(entry, validation, ctx, finalize, wrapResponse)
    } catch (err) {
      return this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse)
    }
  }

  /** Validate-result → set `ctx.query` → run handler. A method (not a per-request closure), the
   * query analogue of {@link applyBodyValidation}. */
  private applyQueryValidation<T>(
    entry: RouteEntry,
    result: StandardResult<unknown>,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    if (result.issues !== undefined) {
      const hook = entry.schema?.onValidationError ?? this.defaultOnValidationError
      if (hook) {
        const recovery = hook(result.issues, ctx as RawContext & Context, "query")
        if (recovery instanceof Promise) {
          return recovery.then((rec) =>
            this.handleValidationErrorRecovery(
              entry,
              rec,
              ctx,
              finalize,
              wrapResponse,
              result.issues!,
              "query",
            ),
          )
        }
        return this.handleValidationErrorRecovery(
          entry,
          recovery,
          ctx,
          finalize,
          wrapResponse,
          result.issues,
          "query",
        )
      }
      return wrapResponse(plainValidationError(result.issues))
    }
    ctx.query = result.value
    return this.executeHandler(entry, ctx, finalize, wrapResponse)
  }

  /**
   * Thread the response through each global `onResponse` hook. Stays SYNCHRONOUS until a hook
   * actually returns a Promise - an `async` version forced a promise + microtask on EVERY response
   * of any app with an onResponse hook (cors/securityHeaders/etag/timing all use onResponse), the
   * same ~13%/req tax the onRequest walk was de-async'd to avoid. The first async hook hands the
   * rest to {@link continueOnResponse}.
   */
  private applyOnResponse(response: Response, req: Request): MaybePromise<Response> {
    const hooks = this.onResponseHooks
    // Hooks write onto the response they are handed (cookies, CORS, request ids), so every response
    // entering the chain - and any other one a hook hands back - is first made this request's own.
    // The render-time body hook, the first of them, has already run on a response it built.
    const first =
      this.renderBodyAnchor !== undefined && renderedFor(response, this.responseBodyTag) ? 1 : 0
    let current = writableResponse(response, req)
    for (let i = first; i < hooks.length; i++) {
      const next = (hooks[i] as RawOnResponse)(current, req)
      if (next instanceof Promise) {
        const handed = current
        return next.then((settled) => this.continueOnResponse(settled, i + 1, req, handed))
      }
      current = next === current ? next : handedBackResponse(next, req)
    }
    return current
  }

  private applyOnResponseAndFinalize(response: Response, req: Request): MaybePromise<Response> {
    try {
      const transformed = this.applyOnResponse(response, req)
      return transformed instanceof Promise
        ? transformed.then(
            (settled) => this.completeResponseFinalization({ response: settled }, req),
            (error) => this.failResponseFinalization(response, error, req),
          )
        : this.completeResponseFinalization({ response: transformed }, req)
    } catch (error) {
      return this.failResponseFinalization(response, error, req)
    }
  }

  private completeResponseFinalization(
    outcome: ResponseFinalization,
    req: Request,
  ): MaybePromise<Response> {
    const notified = this.notifyResponseFinalized(outcome, req)
    return notified instanceof Promise ? notified.then(() => outcome.response) : outcome.response
  }

  private failResponseFinalization(
    response: Response,
    error: unknown,
    req: Request,
  ): Promise<never> {
    const notified = this.notifyResponseFinalized({ response, error }, req)
    if (notified instanceof Promise) {
      return notified.then(() => {
        throw error
      })
    }
    // A hook failure must surface as a REJECTION even when every prior step ran synchronously:
    // `fetch()` may now resolve without a promise, but its failure contract stays promise-shaped -
    // a synchronous throw here would escape `Promise.resolve(app.fetch(...))` bridges and
    // `.then()`-style callers entirely instead of reaching their rejection handling.
    return Promise.reject(error)
  }

  /** Notify terminal observers in order while isolating both sync and async failures. */
  private notifyResponseFinalized(outcome: ResponseFinalization, req: Request): MaybePromise<void> {
    let pending: Promise<void> | undefined
    for (const hook of this.onResponseFinalizedHooks) {
      if (pending !== undefined) {
        pending = pending.then(async () => {
          try {
            await hook(outcome, req)
          } catch {
            // Terminal observation must never change request behavior.
          }
        })
        continue
      }
      try {
        const result = hook(outcome, req)
        if (result instanceof Promise) pending = result.catch(() => {})
      } catch {
        // Terminal observation must never change request behavior.
      }
    }
    return pending
  }

  /** Async tail of {@link applyOnResponse}: runs the remaining hooks once one has gone async. */
  private async continueOnResponse(
    response: Response,
    nextIndex: number,
    req: Request,
    handed: Response,
  ): Promise<Response> {
    let current = response === handed ? response : handedBackResponse(response, req)
    for (let i = nextIndex; i < this.onResponseHooks.length; i++) {
      const next = (this.onResponseHooks[i] as RawOnResponse)(current, req)
      const settled = next instanceof Promise ? await next : next
      current = settled === current ? settled : handedBackResponse(settled, req)
    }
    return current
  }

  /**
   * Bound the response time. On timeout we abort `ctx.signal` (so cancellation-aware
   * handlers can bail) and return 503; the in-flight work keeps running but its
   * result is discarded - JS can't forcibly cancel a promise.
   */
  private withTimeout<T>(
    work: Promise<T>,
    controller: AbortController,
    onTimeout: () => T,
    timeoutMs: number,
  ): Promise<T> {
    // One promise and one reaction, not `Promise.race`: this runs on every async request of an app
    // with a deadline.
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        resolve(onTimeout())
        controller.abort()
      }, timeoutMs)
      work.then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          clearTimeout(timer)
          reject(error)
        },
      )
    })
  }
  private finishLifecycleContract<T>(
    entry: RouteEntry,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    result: unknown,
  ): MaybePromise<T> {
    try {
      const contract = entry.responseContract
      if (contract === undefined) return finalize(result, responseSet(ctx), ctx)
      const checked = contract.runtime.check(contract.definition, result, ctx)
      if (checked instanceof Promise) {
        return checked.then(
          (outcome) => {
            // The render runs outside the try below: a throw (a BigInt, a cycle) must still reach onError.
            try {
              return this.finishContractOutcome(ctx, finalize, wrapResponse, outcome)
            } catch (err) {
              return this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse)
            }
          },
          (err) => this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse),
        )
      }
      return this.finishContractOutcome(ctx, finalize, wrapResponse, checked)
    } catch (err) {
      return this.handleLifecycleError(entry, err, ctx, finalize, wrapResponse)
    }
  }

  private finishContractOutcome<T>(
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    outcome: {
      readonly kind: "ok" | "warn" | "violation"
      readonly value?: unknown
      readonly message?: string
    },
  ): T {
    if (outcome.kind === "violation") {
      this.logger.error("response contract violation", {
        method: ctx.req.method,
        path: pathnameOf(ctx.req.url),
        detail: outcome.message,
      })
      return wrapResponse(plainError(500, "internal_error"))
    }
    if (outcome.kind === "warn") {
      this.logger.warn("response contract", {
        method: ctx.req.method,
        path: pathnameOf(ctx.req.url),
        detail: outcome.message,
      })
    }
    return finalize(outcome.value, responseSet(ctx), ctx)
  }

  /** Synchronous by design, and `MaybePromise` rather than `Promise` for the same reason: control flow
   * out of a lifecycle stage must not cost a promise. An `async` method allocates one and defers the
   * result a microtask even when every branch it takes returns immediately, which is the common case
   * here - a thrown `status(...)`/`Response`, or a route with no `onError` hook at all. Only the hook
   * loop, which may await, drops into {@link runErrorHooks}. */
  private handleLifecycleError<T>(
    entry: RouteEntry,
    err: unknown,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    // The answer when no hook does; the default 500 unless a stage owns a different fail-closed status.
    fallback?: () => T,
  ): MaybePromise<T> {
    // A *thrown* Response is deliberate control flow, not an error - a guard throws a redirect/401,
    // an action throws an error page. Send it as the same Response returned would be sent (Remix/
    // SvelteKit semantics): as built, plus the cookies the request queued, so a session set or
    // cleared before `throw redirect(...)` / `requireSession(...)` ships. Don't run onError or log
    // it as a 500.
    if (err instanceof Response && err !== ctx.jsonReply)
      return finalize(err, responseSet(ctx), ctx)
    // Same rule for a thrown `status(...)` or `c.json(...)`, which stay held to the route's contract.
    if (err instanceof Response || isResponseResult(err))
      return this.finishLifecycleContract(entry, ctx, finalize, wrapResponse, err)
    if (entry.onError.length === 0) {
      const clientCode = clientBodyErrorCode(err)
      if (clientCode !== undefined) return wrapResponse(plainError(400, clientCode))
      // Never crash the server or leak internals. The client gets a flat 500; the detail goes to the
      // (redacting) logger. Body-read failures and around-hook failures land here too.
      this.logRequestError(err, ctx)
      return fallback === undefined ? wrapResponse(plainError(500, "internal_error")) : fallback()
    }
    return this.runErrorHooks(
      entry.onError,
      entry.responseContract,
      err,
      ctx,
      finalize,
      wrapResponse,
      fallback,
    )
  }

  /** An `onRequest` hook threw or rejected. No route has matched, so every `onError` the app holds
   * answers it, with a route-less context; otherwise the logged default 500, as for a handler. */
  private onRequestFailure<T>(
    err: unknown,
    source: RequestSource,
    platform: Platform | undefined,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T> {
    if (err instanceof Response || isResponseResult(err)) return wrapResponse(err)
    const ctx = new RequestContext(
      source,
      EMPTY_PARAMS,
      undefined,
      getNeverAbortSignal(),
      getUnboundedRequestBudget(),
      platform,
      this.maxBodyBytes,
      this.protoPoisoning,
    )
    if (this.onErrorHooks.length === 0) {
      this.logRequestError(err, ctx)
      return this.internalErrorResponse(wrapResponse)
    }
    Object.assign(ctx, this.decorations)
    return this.runErrorHooks(this.onErrorHooks, undefined, err, ctx, finalize, wrapResponse)
  }

  /** The `onError` chain, split off {@link handleLifecycleError} so its `await` costs only the routes
   * that registered a hook. A hook may return a custom response; otherwise the default 500 stands.
   * Never rejects: nothing outside it re-enters `onError`, so a hook that throws, or an answer that
   * cannot be rendered, is logged and answered here. */
  private async runErrorHooks<T>(
    hooks: readonly RawErrorHandler[],
    contract: RouteEntry["responseContract"],
    err: unknown,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet, ctx?: RawContext) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
    fallback?: () => T,
  ): Promise<T> {
    // Indexed for the same reason as the `beforeHandle` chain above: the iterator would outlive
    // the `await` and stay heap-allocated on both engines.
    for (let i = 0; i < hooks.length; i++) {
      let handled: unknown
      try {
        const outcome = hooks[i]!(err, ctx)
        handled = outcome instanceof Promise ? await outcome : outcome
      } catch (hookError) {
        // A thrown Response or status() is the hook's answer, as from beforeHandle.
        if (!(hookError instanceof Response) && !isResponseResult(hookError)) {
          this.logRequestError(err, ctx)
          this.logRequestError(hookError, ctx)
          return fallback === undefined
            ? wrapResponse(plainError(500, "internal_error"))
            : fallback()
        }
        handled = hookError
      }
      if (handled === undefined) continue
      // Awaited so an asynchronous finalize's rejection lands in the catch too.
      try {
        if (contract === undefined || (handled !== ctx.jsonReply && !isResponseResult(handled)))
          return await finalize(handled, responseSet(ctx), ctx)
        // Checked here, not through finishLifecycleContract: a throwing schema must not re-enter onError.
        const checked = await contract.runtime.check(contract.definition, handled, ctx)
        return await this.finishContractOutcome(ctx, finalize, wrapResponse, checked)
      } catch (finishError) {
        this.logRequestError(finishError, ctx)
        return wrapResponse(plainError(500, "internal_error"))
      }
    }
    const clientCode = clientBodyErrorCode(err)
    if (clientCode !== undefined) return wrapResponse(plainError(400, clientCode))
    this.logRequestError(err, ctx)
    return fallback === undefined ? wrapResponse(plainError(500, "internal_error")) : fallback()
  }

  /** Log an unhandled request error to the (redacting) logger - shared by the compiled route program and the
   * bare fast path ({@link bareError}) so both record the same fields. Never throws; never leaks. */
  private logRequestError(err: unknown, ctx: RawContext): void {
    emitRequestErrorLog(this.logger, this.errorLogDetail, err, ctx)
  }

  private readAndValidateBody(
    req: RequestSource,
    entry: RouteEntry,
    ctx: RawContext,
    bodySchema: StandardSchemaV1 = entry.schema?.body as StandardSchemaV1,
    bodyLimit: number | undefined = entry.bodyLimit,
  ): MaybePromise<Response | ResponseResult | undefined> {
    // Keep the generic lifecycle body stage on the same framed parser/continuation as the body-only
    // lane. This avoids an async wrapper that first awaits parsing and then starts validation in a
    // second continuation, while retaining the exact bounded-read, content-type, and poisoning
    // contracts shared by every body route.
    const validate = (parsed: unknown): MaybePromise<Response | ResponseResult | undefined> => {
      // Reject outside the parser's JSON catch so a custom validator throw reaches onError.
      try {
        const validation = bodySchema["~standard"].validate(parsed)
        return validation instanceof Promise
          ? validation.then((result) => this.applyLifecycleValidation(entry, result, ctx, "body"))
          : this.applyLifecycleValidation(entry, validation, ctx, "body")
      } catch (error) {
        return Promise.reject(error)
      }
    }
    return readBodyFramedNow(
      req,
      bodyLimit ?? UNLIMITED_BODY_BYTES,
      this.protoPoisoning,
      validate,
      BODY_RESPONSE,
      BODY_ERROR,
      bodySchema,
      this.formOrigins,
    )
  }

  /** Apply validation and its recovery hook on the generic lifecycle lane. Recovery is completed
   * before derives/beforeHandle run, matching the body-only and query-only execution lanes. */
  private applyLifecycleValidation(
    entry: RouteEntry,
    result: StandardResult<unknown>,
    ctx: RawContext,
    kind: ProgramValidationKind,
  ): MaybePromise<Response | ResponseResult | undefined> {
    if (result.issues === undefined) {
      // biome-ignore lint/plugin/noChainedTypeAssertions lint/plugin/requireSafetyCommentForTypeAssertion: RawContext carries every ProgramValidationKind slot; this instruction assigns its validated value before handlers run.
      ;(ctx as unknown as Record<ProgramValidationKind, unknown>)[kind] = result.value
      return undefined
    }
    const hook = entry.schema?.onValidationError ?? this.defaultOnValidationError
    if (hook === undefined) return plainValidationError(result.issues)
    const assign = (value: unknown): void => {
      ;(ctx as Record<ProgramValidationKind, unknown>)[kind] = value
    }
    const attempted = hook(result.issues, ctx as RawContext & Context, kind)
    if (attempted instanceof Promise) {
      return attempted.then((recovery) =>
        this.finishLifecycleValidationRecovery(entry, kind, result.issues!, recovery, assign),
      )
    }
    return this.finishLifecycleValidationRecovery(entry, kind, result.issues, attempted, assign)
  }

  private finishLifecycleValidationRecovery(
    entry: RouteEntry,
    kind: ProgramValidationKind,
    issues: ReadonlyArray<StandardIssue>,
    recovery: unknown,
    assign: (value: unknown) => void,
  ): MaybePromise<Response | ResponseResult | undefined> {
    if (recovery === undefined) return plainValidationError(issues)
    if (recovery instanceof Response) return recovery
    const retried = entry.schema![kind]!["~standard"].validate(recovery)
    if (retried instanceof Promise) {
      return retried.then((settled) => {
        if (settled.issues !== undefined) return plainValidationError(settled.issues)
        assign(settled.value)
        return undefined
      })
    }
    if (retried.issues !== undefined) return plainValidationError(retried.issues)
    assign(retried.value)
    return undefined
  }

  /** Adapt one route's compiled execution plan to Bun's already-matched request shape. Route
   * semantics remain in the plan; this closure only supplies native params and deadline fallback. */
  private compileBunNativeHandler(
    entry: RouteEntry,
    method: string,
    paramNames: readonly string[],
    fused: FusedWebRunner | undefined,
    signal: AbortSignal | undefined,
    budget: RequestBudget | undefined,
    peer: PeerPlatform,
    fallback: BunNativeHandler,
    hookedPlatform?: (request: Request, server: BunPeerServer) => Platform<EnvOf<Ctx>>,
  ): BunNativeHandler {
    // This callback is reached only from Bun's compiled native route table. Bun has already parsed
    // the HTTP framing, so the JSON lane may retain its native fused `json()` parse without weakening
    // the portable/adapted source contract (those sources are never marked). Bun hands a GET or
    // HEAD slot no body, so it skips the symbol write on every request.
    const markFramed =
      method === "GET" || method === "HEAD" ? (): void => undefined : markTrustedBodyFraming
    // The direct native lanes bypass `runMatched`, so the route's transport byte cap must be
    // marked here too - otherwise a Bun `listen()` fused route would leave direct `c.req` body
    // reads uncapped. The fallback branches go through `fetchMatched` -> `runMatched`, which marks.
    const bodyLimit =
      entry.schema?.body === undefined || entry.program.authBeforeValidation
        ? entry.bodyLimit
        : undefined
    const hasQuerySchema = entry.schema?.query !== undefined
    // For a fused GET or HEAD with zero or one route parameter, read the match from Bun and call
    // the plan directly when there's no framing, origin guard, deadline, or response hook to apply.
    if (
      fused !== undefined &&
      signal !== undefined &&
      budget !== undefined &&
      (method === "GET" || method === "HEAD") &&
      paramNames.length <= 1 &&
      hookedPlatform === undefined &&
      this.onResponseHooks.length === 0 &&
      !this.acceptInboundDeadlines &&
      !entry.formOriginGuard
    ) {
      const key = paramNames[0]
      return (request, server) => {
        const params =
          key === undefined
            ? EMPTY_PARAMS
            : // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Bun's handler receives the params it matched.
              ((request as BunRequestWithParams).params ?? EMPTY_PARAMS)
        if (key !== undefined && unroutedParam(params[key])) return fallback(request, server)
        try {
          return fused(
            request,
            params,
            hasQuerySchema ? searchOfNativeRequest(request.url) : undefined,
            signal,
            budget,
            peer,
            true,
          )
        } catch (err) {
          return this.contextlessBareError(
            err,
            request,
            params,
            undefined,
            signal,
            budget,
            peer,
            this.wrapWebResponse,
          )
        }
      }
    }

    // The complete plan already preserves general validation, hooks, recovery, around, and ledgers.
    // When native admission is safe, use it directly even if the route has no closed-shape fusion.
    // Idempotency still needs runMatched's request preparation and is excluded from the table.
    const unguarded: FusedWebRunner | undefined =
      fused ??
      (signal && budget
        ? (source, params, search, activeSignal, activeBudget, platform, nativeContext) =>
            entry.execution.run(
              this,
              entry,
              source,
              params,
              search,
              activeSignal,
              activeBudget,
              platform,
              nativeContext,
              this.finalizeResponse,
              this.wrapWebResponse,
            )
        : undefined)
    const inner: FusedWebRunner | undefined =
      unguarded === undefined || !entry.formOriginGuard
        ? unguarded
        : (source, params, search, fusedSignal, fusedBudget, platform, nativeContext) =>
            crossSiteFormRefused(source, this.formOrigins)
              ? this.wrapWebResponse(plainError(403, "forbidden_origin"))
              : unguarded(source, params, search, fusedSignal, fusedBudget, platform, nativeContext)
    // The cap is never marked on a GET or HEAD, the only methods a GET or HEAD slot is handed, so those
    // slots skip the wrapper and its read of the method on every request.
    const capped: FusedWebRunner | undefined =
      inner === undefined || bodyLimit === undefined || method === "GET" || method === "HEAD"
        ? inner
        : (source, params, search, fusedSignal, fusedBudget, platform, nativeContext) => {
            const method = source.method
            if (method !== "GET" && method !== "HEAD") markTransportCap(source, bodyLimit)
            return inner(source, params, search, fusedSignal, fusedBudget, platform, nativeContext)
          }
    const nativeResponseHooks = this.onResponseHooks.length > 0 && this.bunNativeResponseHeadersOnly
    const runNative = (
      request: Request,
      params: Record<string, string>,
    ): MaybePromise<Response> => {
      let outcome: MaybePromise<Response>
      try {
        outcome = capped!(
          request,
          params,
          hasQuerySchema ? searchOfNativeRequest(request.url) : undefined,
          signal!,
          budget!,
          peer,
          true,
        )
      } catch (err) {
        // A synchronous render throw, as in runMatchedLanes.
        outcome = this.contextlessBareError(
          err,
          request,
          params,
          undefined,
          signal!,
          budget!,
          peer,
          this.wrapWebResponse,
        )
      }
      // With no hooks to run, Bun can consume the original Response or Promise directly.
      if (!nativeResponseHooks) return outcome
      return outcome instanceof Promise
        ? outcome.then((response) => this.applyOnResponseAndFinalize(response, request))
        : this.applyOnResponseAndFinalize(outcome, request)
    }
    if (paramNames.length === 0) {
      if (hookedPlatform !== undefined) {
        return (request, server) => {
          markFramed(request)
          return this.fetchMatchedHooked(
            request,
            entry,
            EMPTY_PARAMS,
            hookedPlatform(request, server),
          )
        }
      }
      if (capped === undefined) {
        return (request) => {
          markFramed(request)
          return this.fetchMatched(request, entry, EMPTY_PARAMS, peer)
        }
      }
      if (this.acceptInboundDeadlines) {
        return (request) => {
          markFramed(request)
          return request.headers.get(NIFRA_DEADLINE_HEADER) !== null
            ? this.fetchMatched(request, entry, EMPTY_PARAMS, peer)
            : runNative(request, EMPTY_PARAMS)
        }
      }
      return (request) => {
        markFramed(request)
        return runNative(request, EMPTY_PARAMS)
      }
    }

    const malformed =
      paramNames.length === 1
        ? (params: Record<string, string>) => unroutedParam(params[paramNames[0]!])
        : hasUnroutedParam
    if (hookedPlatform !== undefined) {
      return (request, server) => {
        markFramed(request)
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Bun's route table hands each handler a Request carrying the `params` it matched.
        const params = (request as BunRequestWithParams).params ?? EMPTY_PARAMS
        if (malformed(params)) return fallback(request, server)
        return this.fetchMatchedHooked(request, entry, params, hookedPlatform(request, server))
      }
    }
    if (capped === undefined) {
      return (request, server) => {
        markFramed(request)
        const params = (request as BunRequestWithParams).params ?? EMPTY_PARAMS
        if (malformed(params)) return fallback(request, server)
        return this.fetchMatched(request, entry, params, peer)
      }
    }
    if (this.acceptInboundDeadlines) {
      return (request, server) => {
        markFramed(request)
        const params = (request as BunRequestWithParams).params ?? EMPTY_PARAMS
        if (malformed(params)) return fallback(request, server)
        return request.headers.get(NIFRA_DEADLINE_HEADER) !== null
          ? this.fetchMatched(request, entry, params, peer)
          : runNative(request, params)
      }
    }
    return (request, server) => {
      markFramed(request)
      const params = (request as BunRequestWithParams).params ?? EMPTY_PARAMS
      if (malformed(params)) return fallback(request, server)
      return runNative(request, params)
    }
  }

  /** Compile portable route registrations into Bun's native route table. Paths a composed mount or
   * a WebSocket handshake may reach stay with the portable dispatcher; provably disjoint HTTP routes
   * keep native matching. Request hooks run before the matched route and rewrites return to dispatch.
   *
   * Bun and the portable router agree on which of two static-and-`:param` paths wins a request, so
   * the table is kept to those paths. Where Bun would otherwise pass a request on to a less specific
   * path, the more specific one carries `fallback`, the portable dispatcher, under that method.
   * `peer` is the platform every request served from the table shares. */
  private buildBunNativeRoutes(
    fallback: BunNativeHandler,
    peer: PeerPlatform,
    platformFor?: (request: Request, server: BunPeerServer) => Platform<EnvOf<Ctx>>,
    allowStaticResponses = true,
  ): BunNativeRoutes | undefined {
    const hooked = this.onRequestHooks.length > 0 && !this.bunNativeRequestHooksSafe
    if (
      (hooked && platformFor === undefined) ||
      // A hook may rewrite a handshake onto a socket path, which only the dispatcher's upgrade check follows.
      (hooked && this.wsRoutes.length > 0) ||
      this.mountsTakeUpgrades()
    ) {
      return undefined
    }

    const routes: BunNativeRoutes = Object.create(null) as BunNativeRoutes
    const mayUseFusedNative =
      !hooked &&
      this.requestTimeoutMs === 0 &&
      (this.onResponseHooks.length === 0 || this.bunNativeResponseHeadersOnly) &&
      this.onResponseFinalizedHooks.length === 0 &&
      // The capacity gate must wrap every request; the fused lane bypasses fetchMatched, so enabling
      // admission drops fusion (native matching stays) and routes through the gated matched lane.
      this.capacityGate === undefined
    // A response value skips every request callback, so every policy that could inspect it must be
    // absent. `transportMayAnswer` (declarative-routes.ts) states the same gate for uWS; a test keeps
    // the two equal. It is repeated here because sharing it adds bytes to every app's bundle.
    const mayUseStaticResponse =
      allowStaticResponses &&
      !this.validateHost &&
      !this.normalizeTarget &&
      this.requestTimeoutMs === 0 &&
      !this.acceptInboundDeadlines &&
      this.capacityGate === undefined &&
      this.onRequestHooks.length === 0 &&
      this.onResponseHooks.length === 0 &&
      this.onResponseFinalizedHooks.length === 0 &&
      this.staticResponseHeaders === undefined &&
      this.responseBodyTag === undefined
    const unboundedSignal = mayUseFusedNative ? getNeverAbortSignal() : undefined
    const unboundedBudget = mayUseFusedNative ? getUnboundedRequestBudget() : undefined
    let count = 0
    const all = this.catalog.entries()
    const preRouteMounts = this.fetchMounts.filter((mount) => mount.beforeRoutes)
    // A path with a wildcard or a part-literal segment cannot go in the table: Bun reads `/:name.json`
    // as one parameter named `name.json`. These are filed under each run of static segments they
    // start with, which is where a table path they could outrank looks for them.
    const under = new Map<string, CatalogRoute["pattern"]["segments"][]>()
    const fileUnder = (segments: CatalogRoute["pattern"]["segments"]): void => {
      let prefix = ""
      for (const segment of segments) {
        let bucket = under.get(prefix)
        if (bucket === undefined) {
          bucket = []
          under.set(prefix, bucket)
        }
        bucket.push(segments)
        if (segment.kind !== "static") break
        prefix += `/${segment.value}`
      }
    }
    // A handshake is a GET the portable dispatcher gives to a socket route before any HTTP route, so a
    // socket path is outside the table like a wildcard path, and a GET route a request may share with
    // one stays with the dispatcher.
    const sockets = this.wsRoutes.map((route) => compileRoutePattern(route.path).segments)
    for (const segments of sockets) fileUnder(segments)
    const lead = all.map((route) => {
      const segments = route.pattern.segments
      const plain = segments.every(
        (segment) => segment.kind === "static" || segment.kind === "param",
      )
      if (!plain) fileUnder(segments)
      let prefix = ""
      for (const segment of segments) {
        if (segment.kind !== "static") break
        prefix += `/${segment.value}`
      }
      // Mounts take every method under their literal prefix before route matching. A parameter may
      // fill the rest of that prefix, but a static route ending above the mount cannot reach it.
      // Conservative by design: only the leading static run proves a dynamic route disjoint.
      const mayHitMount = preRouteMounts.some(
        (mount) =>
          underMountPrefix(prefix, mount.path) ||
          (route.pattern.paramNames.length > 0 &&
            (prefix === "" || underMountPrefix(mount.path, prefix))),
      )
      return plain && !mayHitMount ? prefix : undefined
    })
    // A preflight hook is intentionally handled by the fallback fetch path. Keeping OPTIONS out
    // of the native lane means Bun dispatches it through CORS's onRequest hook even when the
    // same path has native GET/POST handlers.
    const preflightOnFallback = this.onRequestHooks.length > 0 && this.bunNativeRequestHooksSafe
    // Where Bun could pass a request down: the methods served natively on a path with a parameter,
    // as segment count + method. Two table paths match one request only at the same segment count.
    const below = new Set<string>()
    const tableAt = (
      path: string,
      segments: readonly RoutePatternSegment[],
    ): BunNativeMethodTable => {
      const key = bunTablePath(path, segments)
      routes[key] ??= Object.create(null) as BunNativeMethodTable
      return routes[key]
    }
    for (let i = 0; i < all.length; i++) {
      const route = all[i]!
      const { method, path, pattern, entry } = route
      const run = lead[i]
      // The route is served from the table unless its path cannot be there, Bun's table has no slot
      // for its method, or a path outside the table outranks it: Bun would hand this route a request
      // the portable router gives to that one. An idempotent route stays off it too: its lanes run on
      // a buffered copy of the request, and Bun names the peer only of the request it delivered, so
      // the platform the table shares could not answer `c.clientIp` there.
      if (
        run === undefined ||
        entry.idempotent !== undefined ||
        !BUN_TABLE_METHODS.includes(method as Method) ||
        (preflightOnFallback && method === "OPTIONS") ||
        under.get(run)?.some((other) => outranks(other, pattern.segments)) ||
        (method === "GET" && sockets.some((socket) => mayShareRequest(socket, pattern.segments)))
      ) {
        continue
      }
      const staticResponse = plainStaticResponse(route)
      if (
        mayUseStaticResponse &&
        staticResponse !== undefined &&
        (method === "GET" || method === "HEAD" || method === "POST") &&
        // Bun 1.3 can misframe null-body status codes in its native static table.
        staticResponse.status !== 204 &&
        staticResponse.status !== 205 &&
        staticResponse.status !== 304
      ) {
        tableAt(path, pattern.segments)[method as Method] = createStaticResponse(staticResponse)
        count += 1
        continue
      }
      const paramNames = pattern.paramNames
      const fused = mayUseFusedNative ? entry.execution.fusedWeb : undefined
      const handler = this.compileBunNativeHandler(
        entry,
        method,
        paramNames,
        fused,
        unboundedSignal,
        unboundedBudget,
        peer,
        fallback,
        hooked ? platformFor : undefined,
      )
      // The table matched the target as sent; one `fetch` refuses or rewrites goes through it. Left
      // off, `validateHost` costs nothing here: the table holds no wildcard, a `..` parameter falls
      // back, and reading the Host on every request measured about 6% of a bare route.
      tableAt(path, pattern.segments)[method as Method] = this.validateHost
        ? (request, server) =>
            requestTarget(request, true, this.normalizeTarget)
              ? fallback(request, server)
              : handler(request, server)
        : handler
      count += 1
      if (paramNames.length > 0) {
        below.add(pattern.segments.length + method)
        if (method === "GET") below.add(`${pattern.segments.length}HEAD`)
      }
    }
    if (count === 0) return undefined
    // RFC 9110 §9.3.2: a GET route answers HEAD with identical status + headers (Bun strips the
    // body on the wire). Alias the compiled GET handler under HEAD so HEAD stays on the native
    // lane instead of falling through to the portable dispatcher; the router applies the same
    // fallback there, so both lanes agree. An explicit HEAD registration wins via the ??=.
    for (const path of Object.keys(routes)) {
      const methods = routes[path]!
      if (methods.GET !== undefined) methods.HEAD ??= methods.GET
    }
    // Bun picks among the paths its table holds for the request's method, so a path with no entry
    // for the method lets the request through to a less specific one. The portable router stops at
    // the most specific path and answers 405. Every path the table could hold therefore gets the
    // portable dispatcher under each method a less specific path might serve.
    for (let i = 0; i < all.length; i++) {
      if (lead[i] === undefined) continue
      const { path, pattern } = all[i]!
      for (const method of BUN_TABLE_METHODS) {
        if (below.has(pattern.segments.length + method))
          tableAt(path, pattern.segments)[method] ??= fallback
      }
    }
    return routes
  }

  /**
   * Start a `Bun.serve` instance bound to `port` (use `0` for an ephemeral port).
   *
   * `reusePort` sets `SO_REUSEPORT` so **multiple processes can bind the same port** and the kernel
   * load-balances connections across them - the standard way to use every core (Bun is
   * single-threaded per process). Spawn one process per core, each calling
   * `app.listen(PORT, { reusePort: true })`; see `examples/cluster.ts`. Every process must opt in,
   * and all of them must be the same app. Linux balances ~evenly; macOS accepts the flag but may
   * favor one socket (fine for dev, measure on Linux for production numbers).
   *
   * `hostname` is the bind address, defaulting to Bun's `0.0.0.0` (every interface). Pass
   * `"127.0.0.1"` to bind loopback only - an admin surface, a sidecar, or anything that must not be
   * reachable off the box. Omitting it when you meant to restrict is a real exposure, so it is a
   * first-class option rather than something a caller has to drop down to `Bun.serve` for.
   *
   * `idleTimeoutSec` is how long Bun tolerates a connection with no bytes moving before it closes
   * the socket. Bun's default is **10 seconds**, and a request whose handler is still working sends
   * nothing - so any endpoint slower than 10s (a render, an export, a long upstream call) has its
   * connection cut mid-flight regardless of `requestTimeoutMs`. Apps with such endpoints must raise
   * this above their slowest expected response, which is why it is a first-class option and not a
   * reason to drop down to `Bun.serve`, or hold those requests' connections alone with
   * `withIdleTimeout()` from `@nifrajs/core/idle-timeout`. `0` disables the timeout entirely; max 255.
   *
   * `tls` serves HTTPS directly: `app.listen(443, { tls: { cert, key } })` with PEM text or bytes.
   * Requests then arrive with `https:` URLs. Behind a proxy or a platform that terminates TLS, leave
   * it unset.
   *
   * `static` sees every request before the app does, the ones Bun's route table serves included, so
   * a file it answers wins over any route at the same path. It returns the file's response, or
   * `undefined` to let the app route the request. No hook of the app runs for a request it answers.
   * `@nifrajs/web`'s Bun build serves its client bundle and public files this way.
   */
  listen(
    port: number,
    options?: {
      readonly reusePort?: boolean
      readonly hostname?: string
      readonly idleTimeoutSec?: number
      readonly tls?: ListenTlsOptions
      readonly static?: (request: Request) => MaybePromise<Response | undefined>
    },
  ): RunningServer {
    if (typeof Bun === "undefined") {
      // listen() is the one Bun-specific seam. Off Bun, fail loud + actionable rather
      // than letting the Bun.serve call below throw a bare `ReferenceError: Bun is not
      // defined`. Exercised by the @nifrajs/deno suite (which runs on a non-Bun runtime).
      throw new FrameworkError(
        "BUN_REQUIRED",
        "listen() uses Bun.serve and runs only on Bun. Serve on Node with @nifrajs/node or on Deno with @nifrajs/deno, or hand app.fetch to any fetch-compatible runtime (Workers, etc.).",
      )
    }
    // Seal before Bun.serve: in `"error"` mode this throws instead of leaving a bound port behind.
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      sealHookAudit(this, this.catalog.size, this.wsRoutes.length, this.logger)
    // Bun's `Server` is the concrete handle; we expose the stable `RunningServer`
    // subset so the public types don't depend on the ambient `Bun` global. The cast
    // bridges them - Bun's `.port` is `number | undefined` (undefined only for unix
    // sockets, never a TCP `listen`) and its `.stop` returns a promise we don't await.
    // Pass only the request - Bun's `fetch` 2nd arg is the Bun `Server`, not our `platform`.
    // With WS routes, hand Bun a `websocket` config + a fetch that upgrades matching requests (the
    // `server` 2nd arg is how Bun exposes `upgrade`); otherwise the lean request-only fetch. The
    // `websocket` handlers are one shared dispatcher - each connection's `ws.data.handler` is the
    // matched route's handler, set by `server.upgrade`.
    // With WS routes, the dispatcher comes from the installed `.use(websocket())` runtime - non-null
    // because a socket route means ws() ran, and ws() requires the runtime at registration.
    // Native pub/sub when the app has WS routes, no custom adapter, and none validate outbound
    // frames: `ws.subscribe` and `app.publish` go through Bun's own (uWebSockets) broadcast.
    // A mounted app counts only while it has a WebSocket route (see `[GET_WS_RUNTIME]`), so composing
    // one without any needs no runtime here.
    const wsRuntime = this[GET_WS_RUNTIME]()
    if (wsRuntime === null) {
      throw new FrameworkError(
        "INVALID_WS_RUNTIME",
        "a Bun server with mounted WebSocket routes needs the websocket() runtime installed on the parent or child app",
      )
    }
    // Native pub/sub is safe only when every upgrade belongs to this app. A mounted child that takes
    // upgrades owns a different topic adapter, so force the per-connection JS dispatcher and carry
    // that adapter in the upgrade outcome instead of accidentally broadcasting child sockets through
    // the parent.
    const nativePubsub = this.nativePub()
    const wsHandlers = wsRuntime?.bunHandlers(
      this.topics ?? wsRuntime.createTopics(),
      nativePubsub,
      this,
    )
    // Spread rather than pass `hostname: undefined` (or an undefined idle timeout or TLS) - Bun treats
    // an explicit undefined as a value on some option paths, and omitting is what selects its own
    // defaults, 0.0.0.0 among them.
    const listening = {
      port,
      reusePort: options?.reusePort === true,
      ...(options?.hostname === undefined ? {} : { hostname: options.hostname }),
      ...(options?.idleTimeoutSec === undefined ? {} : { idleTimeout: options.idleTimeoutSec }),
      ...(options?.tls === undefined ? {} : { tls: options.tls }),
      // A hook that throws rejects `fetch`; Bun's own answer to that is a development page carrying
      // the message, stack and source whenever NODE_ENV is not "production".
      error: (err: unknown) => {
        emitRequestErrorLog(this.logger, this.errorLogDetail, err, undefined)
        return jsonError(500, "internal_error")
      },
    }
    const idleTimeoutSec = options?.idleTimeoutSec ?? BUN_IDLE_TIMEOUT_SEC
    const setIdleTimeout: IdleTimeoutSetter = (request, seconds) =>
      // biome-ignore lint/plugin/noChainedTypeAssertions lint/plugin/requireSafetyCommentForTypeAssertion: `running` is the Bun `Server` this call started (`RunningServer` publishes a subset of it), and every source a Bun listener routes is a `Request`.
      (running as unknown as BunPeerServer).timeout(request as Request, seconds ?? idleTimeoutSec)
    const fallback: BunNativeHandler = (req, server) => {
      // Bun has already framed and bounded this request body in its HTTP parser. Mark the
      // source before the portable fallback runs so body schemas use Bun's native `json()`
      // reader instead of the defensive arrayBuffer/decode path reserved for caller-built
      // Requests. Native route handlers mark themselves in compileBunNativeHandler; this
      // covers every request the native lane does not serve.
      markTrustedBodyFraming(req)
      return this.fetch(
        req,
        new BunPeerPlatform(server, req, setIdleTimeout) as Platform<EnvOf<Ctx>>,
      )
    }
    // Bun names the socket peer of a request when its server is asked. A request served from the
    // native table carries this one platform, which asks only when a handler reads `c.clientIp`.
    const socketPeer = (request: RequestSource): string | undefined =>
      (running as typeof running & BunPeerServer).requestIP(request as Request)?.address
    // A `clientIp` trust declaration resolves here too, from the request's headers, when a handler reads
    // the address; only a declaration of zero hops names the socket peer.
    const trust = this.clientIpTrust
    const peer: PeerPlatform = {
      [PLATFORM_PEER]:
        trust === undefined
          ? socketPeer
          : (request) =>
              resolveClientIp(
                !("header" in trust) && trust.trustedHops === 0 ? socketPeer(request) : undefined,
                // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every source a Bun listener routes is a `Request`.
                request as Request,
                trust,
              ),
      [PLATFORM_IDLE_TIMEOUT]: setIdleTimeout,
    }
    const nativeRoutes = this.buildBunNativeRoutes(
      fallback,
      peer,
      (request, server) =>
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `fallback` hands `fetch` the same platform, which holds no environment.
        new BunPeerPlatform(server, request, setIdleTimeout) as Platform<EnvOf<Ctx>>,
      options?.static === undefined,
    )
    const first = options?.static
    const before = <S, A>(
      inner: (req: Request, server: S) => MaybePromise<A>,
    ): ((req: Request, server: S) => MaybePromise<A | Response>) =>
      first === undefined
        ? inner
        : (req, server) => {
            const answer = first(req)
            if (answer === undefined) return inner(req, server)
            return answer instanceof Promise
              ? answer.then((response) => response ?? inner(req, server))
              : answer
          }
    // Bun runs a table handler without `fetch`, so each one gets the same front as the fallback.
    if (first !== undefined && nativeRoutes !== undefined) {
      for (const path in nativeRoutes) {
        const methods = nativeRoutes[path]!
        for (const method of BUN_TABLE_METHODS) {
          const handler = methods[method]
          if (typeof handler === "function") methods[method] = before(handler)
        }
      }
    }
    const sockets = new Set<{ close(code?: number): void }>()
    this.bunSockets = sockets
    const running = (wsHandlers === undefined
      ? Bun.serve({
          ...listening,
          ...(nativeRoutes === undefined ? {} : { routes: nativeRoutes }),
          fetch: before(fallback),
        })
      : Bun.serve<BunWsData>({
          ...listening,
          ...(nativeRoutes === undefined ? {} : { routes: nativeRoutes }),
          fetch: before((req, server) => this.bunFetchWithWebSocket(req, server, setIdleTimeout)),
          // Bun's `ServerWebSocket<BunWsData>` is runtime-compatible with the handlers' structural
          // `BunSocket` view (kept local so `Bun.*` types never leak into the published .d.ts); the
          // `unknown` params bridge a TS structural-variance quirk. Round-trip covered by websocket.test.ts.
          websocket: {
            // Cap inbound frames so a huge message can't be buffered/JSON-parsed into memory; the runtime
            // closes an over-cap connection before the handler runs. Default 1 MB (maxBodyBytes). One
            // limit per listener: the largest cap among this app and the apps mounted on it.
            maxPayloadLength: wsHandlers.maxPayloadLength,
            open: (ws) => {
              sockets.add(ws)
              wsHandlers.open(ws)
              // An upgrade accepted while `stop()` drains gets the close the earlier sockets got.
              if (this.bunServer !== running) ws.close(1001)
            },
            message: (ws, message) => wsHandlers.message(ws, message),
            close: (ws, code, reason) => {
              sockets.delete(ws)
              wsHandlers.close(ws, code, reason)
            },
          },
        })) as unknown as RunningServer
    this.bunServer = running
    running[Symbol.asyncDispose] = () =>
      this.bunServer === running ? this.stop() : (this.stopRun ?? Promise.resolve())
    // Bind `app.publish` to Bun's native broadcast now that the server handle exists. Guarded on the
    // method's presence so a runtime whose handle lacks it simply keeps the registry path. Cleared
    // first: a mounted app may have gained a WebSocket route since an earlier `listen()`.
    this.nativePublish =
      nativePubsub && typeof running.publish === "function"
        ? running.publish.bind(running)
        : undefined
    this.sealed = true
    if (this.gracefulSignals) this.installSignalHandlers(this.gracefulSignals)
    return running
  }

  /**
   * Gracefully stop: wait for in-flight requests to finish (up to `drainMs`), then
   * issue a single terminal stop - graceful if everything drained, forced if
   * stragglers remain. Safe to call when not listening.
   *
   * The Bun semantics: poll `pendingRequests` (awaiting
   * `stop()`'s promise drops in-flight requests), and decide graceful-vs-forced in
   * ONE call (Bun can't escalate an already-graceful `stop()` to a forced close).
   * New connections may be accepted during the drain window; `delayMs` is the time a load balancer
   * gets to stop routing here first. The `onStopping` hooks run before that delay, the `onStop`
   * hooks after the drain. Open WebSockets get a 1001 close when the drain starts and the same
   * window to finish it; a socket opened after `stop()` began is closed at once.
   */
  stop(options: StopOptions = {}): Promise<void> {
    const owns = this.bunServer !== undefined
    const run = this.stopListener(options)
    if (owns) this.stopRun = run
    return run
  }

  private async stopListener({
    drainMs = DEFAULT_DRAIN_MS,
    delayMs = 0,
  }: StopOptions): Promise<void> {
    const onSignal = this.signalHandler
    if (onSignal !== undefined) {
      this.signalHandler = undefined
      process.off("SIGTERM", onSignal).off("SIGINT", onSignal)
    }
    const server = this.bunServer
    if (server === undefined) return
    this.bunServer = undefined
    await this[SERVER_LIFECYCLE]("stopping")
    if (delayMs > 0) await Bun.sleep(delayMs)
    const sockets = this.bunSockets
    this.bunSockets = undefined
    if (sockets !== undefined) for (const ws of sockets) ws.close(1001)
    const busy = (): boolean => server.pendingRequests + (sockets?.size ?? 0) > 0
    const deadline = Date.now() + drainMs
    while (busy() && Date.now() < deadline) {
      await Bun.sleep(DRAIN_POLL_MS)
    }
    server.stop(busy()) // force-close iff stragglers remain past the deadline
    await this[SERVER_LIFECYCLE]("stopped")
  }

  /**
   * @internal Run the `onStopping` or the `onStop` hooks, each bounded. A runtime adapter that drains
   * its own listener calls it on either side of the drain, as `stop()` does here.
   */
  async [SERVER_LIFECYCLE](phase: "stopping" | "stopped"): Promise<void> {
    const hooks = phase === "stopping" ? this.stoppingHooks : this.stopHooks
    if (hooks.length === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.allSettled(hooks.map((hook) => Promise.resolve().then(hook))),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STOP_HOOK_TIMEOUT_MS)
      }),
    ])
    // A pending bound would hold the event loop open after every hook settled.
    clearTimeout(timer)
  }

  private installSignalHandlers(drain: StopOptions): void {
    // Drain, then let the process exit naturally - the stopped server no longer
    // holds the event loop open. Opt-in (`gracefulSignals`), so taking over the
    // signals is consented; we don't force `process.exit`.
    const onSignal = (): void => {
      void this.stop(drain)
    }
    this.signalHandler = onSignal
    process.once("SIGTERM", onSignal)
    process.once("SIGINT", onSignal)
  }
}

/**
 * Create a new {@link Server}. Pass an `Env` to type the platform bindings - `server<Env>()` makes
 * `c.env: Env` in every handler + middleware, and types the `env` argument of `app.fetch` /
 * `toFetchHandler`. Omit it and `c.env` is `unknown` (validate/cast before use).
 */
export function server<Env = unknown>(
  options?: ServerOptions,
): Server<EmptyRegistry, { readonly env: Env }> {
  // `Env` is a phantom type-level marker: the runtime `env` arrives via `app.fetch(req, { env })` at
  // request time, not stored on the builder - so seed the context type with a cast (as `derive`/
  // `decorate` do for their `Ctx` extensions).
  return new Server(options) as Server<EmptyRegistry, { readonly env: Env }>
}
