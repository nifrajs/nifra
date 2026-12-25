import {
  type AssuranceDeclaration,
  assuranceDeclarationsOf,
  assuranceEvidenceFor,
} from "@nifrajs/kit/assurance"
import type { AuthenticationStage } from "@nifrajs/kit/auth"
import type { DeadlineAdmissionOptions, RequestBudget } from "@nifrajs/kit/budget"
import { FrameworkError, RouteConfigError } from "@nifrajs/kit/errors"
import { expandOptionalParams } from "@nifrajs/kit/pattern"
import type {
  ResponseObserverMethods,
  ResponseObserverRuntime,
} from "@nifrajs/kit/response-observer"
import { type Method, Router } from "@nifrajs/kit/router/router"
import { emitRequestErrorLog, resolveErrorLogDetail } from "@nifrajs/kit/server/bare-error-lane"
import {
  assertByteLimit,
  DEFAULT_MAX_BODY_BYTES,
  markTrustedBodyFraming,
  UNLIMITED_BODY_BYTES,
} from "@nifrajs/kit/server/body"
import { type ClientIpTrust, resolveClientIp } from "@nifrajs/kit/server/client-ip"
import { declaredHeaders, headerObjectOf } from "@nifrajs/kit/server/headers"
import { isRoutableMethod, jsonError, urlPartsOf } from "@nifrajs/kit/server/http"
import type { NotFoundLane } from "@nifrajs/kit/server/not-found-answer"
import { DEFAULT_MAX_JSON_DEPTH } from "@nifrajs/kit/server/proto-guard"
import { type QueryValue, queryObjectOf, searchOf } from "@nifrajs/kit/server/query"
import {
  applyStaticResponseHeaders,
  buildStaticResponseHeaders,
  fusedRespondNoSet,
  type ResponseBodyOwner,
  recordResidentTexts,
  toResponse,
} from "@nifrajs/kit/server/respond"
import {
  CONTEXT_REQUEST,
  CONTEXT_SEARCH,
  EMPTY_RESPONSE_CONTROLS,
  type ResponseResult,
} from "@nifrajs/kit/server/runtime-core"
import {
  normalizeStaticResponseHeaders,
  type StaticResponseHeaders,
} from "@nifrajs/kit/server/static-headers"
import type { InferOutput, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { PluginHost } from "@nifrajs/kit/types"
import type { EffectLifecycleObserver } from "../effect-lifecycle.ts"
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
  tagHook,
  tagSource,
  tagStatic,
} from "../internal/hook-origins.ts"
import { type CatalogRoute, RouteCatalog } from "../internal/route-catalog.ts"
import { adoptRouteRuntimes } from "../internal/route-compiler.ts"
import type {
  RawAfterHandle,
  RawAround,
  RawAuthStage,
  RawBeforeHandle,
  RawDerive,
  RawErrorHandler,
  RouteEntry,
} from "../internal/route-execution.ts"
import {
  compileRouteProgram,
  executeRouteProgram,
  type ProgramValidationKind,
  type RouteProgramStage,
} from "../internal/route-program.ts"
import { NIFRA_BACKEND_WS_RUNTIME } from "../mount.ts"
import type { FormOrigins } from "./body-lane.ts"
import type { Context, Platform, RouteSchema } from "./context.ts"
import { mergeRefusal, recordCopyVersion } from "./core-copies.ts"
import type { NifraFeatureVersion } from "./feature-version.ts"
import type {
  ContextExtensionOf,
  Handler,
  HookOutputOf,
  MiddlewareOutputOf,
  StatusResponseOf,
} from "./handler-types.ts"
import {
  beginHookAudit,
  firstMountUnder,
  hookAuditRuntime,
  noteAuthenticatedMount,
  noteMergeAuthGap,
  noteMergedRoutes,
  recordLateInstall,
  recordScopedHook,
  sealHookAudit,
  tagAdopted,
  unsealedHookAudits,
} from "./hook-lifecycle.ts"
import { bareError, dispatch, fetchSource } from "./hot-runner.ts"
import type { IdempotencyRuntime } from "./idempotency-lane/types.ts"
import type { EffectLedgerRuntime } from "./ledger-types.ts"
import { jsonLogger, type Logger } from "./logger.ts"
import type { McpRuntime } from "./mcp-hook.ts"
import {
  BUN_TABLE_METHODS,
  type BunNativeHandler,
  type BunNativeRoutes,
  BunPeerPlatform,
  type BunPeerServer,
  type BunUpgradeServer,
  buildBunNativeRoutes,
  type FetchMount,
  type IdleTimeoutSetter,
  type NativeMountHandler,
  type NativeMountSelection,
  rawRequestTargets,
  requestTarget,
  resolvedSource,
  type WsEntry,
  withResolvedTarget,
} from "./native.ts"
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
import { canUseNodeRequestHooks } from "./node-request.ts"
import {
  canUseNodeResponseHooks,
  finishNodeResponse,
  finishNodeWebResponse,
} from "./node-response.ts"
import {
  bindFusedRuntime,
  GROUP_CHAIN,
  GROUP_PREFIX,
  IDENTITY_RESPONSE,
  prepareRoute,
  RESPONSE_TIMEOUT,
  SERVER_RUNTIMES,
  scopeHooks,
  servedBy,
  underPrefix,
  webResponseOf,
} from "./registration.ts"
import type {
  AddRoute,
  EmptyRegistry,
  OutputOf,
  PrefixRegistry,
  Registry,
  RouteInfoFor,
  WsRouteInfoFor,
} from "./registry.ts"
import {
  type PeerPlatform,
  PLATFORM_IDLE_TIMEOUT,
  PLATFORM_PEER,
  readBodyFramedNow,
} from "./request-context.ts"
import type {
  CtxSet,
  MaybePromise,
  OnRequestResult,
  RawContext,
  RequestSource,
} from "./request-types.ts"
import type { ResponseContractRuntime } from "./response-contract-lane/types.ts"
import {
  applyLifecycleValidation,
  applyValidatedInput,
  awaitValidation,
  contextlessBareError,
  finishBodyOnly,
  finishLifecycleContract,
  handleLifecycleError,
  LAST_BEFORE_HANDLE,
  readProgramBody,
  responseSet,
  type Wrap,
} from "./route-lanes.ts"
import type { RouteFinalize } from "./runner-host.ts"
import {
  BUN_IDLE_TIMEOUT_SEC,
  BUN_NATIVE_REQUEST_SAFE,
  type ContextlessHandler,
  compareMounts,
  DEFAULT_DRAIN_MS,
  DEFAULT_WS_UPGRADE_TIMEOUT_MS,
  DRAIN_POLL_MS,
  type EmptyContext,
  type EnvOf,
  type ErasedHandler,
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
  mountPriorityOf,
  NODE_NATIVE_MOUNT,
  normalizeMountPrefix,
  type RawOnRequest,
  type RawOnResponse,
  type RawOnResponseFinalized,
  REPORT_ERROR,
  RESOLVE_NODE_MOUNT,
  requireMcpRuntime,
  requireSseRuntime,
  requireWsRuntime,
  SERVER_LIFECYCLE,
  type SseMethodOf,
  STOP_HOOK_TIMEOUT_MS,
  TRUSTED_ORIGINS,
} from "./runtime-config.ts"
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
import type { SSEInit, TypedSSEStream } from "./sse/types.ts"
import type { SseRuntime } from "./sse-hook.ts"
import { resolveWebSocketUpgrade } from "./upgrade.ts"
import type { TopicAdapter, WebSocketHandler, WebSocketUpgradeOutcome } from "./websocket.ts"
import type { BunWsData } from "./ws-bun.ts"
import type { WsRuntime } from "./ws-hook.ts"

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

let wsChanges = 0

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const ALLOW_METHOD_OVERRIDE = Symbol.for("nifra.server.allowMethodOverride")
const DEFAULT_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
})

export { pathnameOf, urlPartsOf } from "@nifrajs/kit/server/http"
export { plainValidationError } from "@nifrajs/kit/server/validation"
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
export { type QueryValue, queryObjectOf, searchOf }

let resolvedTargets: WeakMap<Request, string> | undefined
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

export type { NifraFeatureVersion } from "./feature-version.ts"
export type { Handler } from "./handler-types.ts"
export type {
  CtxSet,
  MaybePromise,
  OnRequestResult,
  RawContext,
  RequestSource,
} from "./request-types.ts"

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
  /** @internal */
  readonly catalog: RouteCatalog
  /** WebSocket routes, matched separately at upgrade time (a GET + `Upgrade: websocket`). */
  /** @internal */
  readonly wsRouter: Router<WsEntry>
  /** Each socket path, its declared capabilities, the evidence declarations its handshake captured
   * and the chain it runs; reflection reads it. */
  /** @internal */
  readonly wsRoutes: {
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
  /** @internal */
  topics: TopicAdapter | undefined
  /** True once any `app.ws()` route sets `validateSend: true` - the one case where a broadcast frame
   * is validated (and possibly dropped) per socket, so `app.publish` must stay on the JS adapter loop
   * rather than delegate to Bun's native `server.publish`. */
  private wsHasValidatedSend = false
  /** Bun's native topic broadcast, bound by `listen()` in native-pubsub mode; `app.publish` uses it
   * instead of the JS registry. `undefined` off Bun, before `listen()`, with a custom topic adapter,
   * a validated-send route, or when a mounted app takes upgrades. */
  /** @internal */
  nativePublish: ((topic: string, data: string | ArrayBufferView | ArrayBuffer) => void) | undefined
  /** @internal */
  readonly maxBodyBytes: number
  /** @internal */
  readonly maxJsonDepth: number
  /** @internal */
  readonly protoPoisoning: "reject" | "strip" | "ignore"
  /** @internal */
  rejectMethodOverride: boolean
  /** @internal */
  formOrigins: FormOrigins | undefined
  /** `trustBodyFraming`: mark every `app.fetch` request as runtime-framed (see ServerOptions). */
  private readonly trustBodyFraming: boolean
  /** @internal */
  readonly validateHost: boolean
  /** @internal */
  readonly normalizeTarget: boolean
  /** @internal */
  readonly wsMaxPayloadBytes: number
  /** @internal */
  readonly requestTimeoutMs: number
  /** @internal */
  readonly wsUpgradeTimeoutMs: number
  /** Installed by the `responseContract()` plugin; `undefined` = not installed, which is the default
   * and the state in which a declared `response` schema stays a compile-time contract only. */
  /** @internal */
  responseContractRuntime: ResponseContractRuntime | undefined
  /** Opt-in caller-IP trust declaration; `undefined` = socket peer only, no forwarded header believed. */
  /** @internal */
  readonly clientIpTrust: ClientIpTrust | undefined
  /** @internal */
  readonly acceptInboundDeadlines: boolean
  private readonly maxInboundDeadlineMs: number
  /** @internal */
  readonly deadlineAdmissionOptions: DeadlineAdmissionOptions
  private readonly gracefulSignals: StopOptions | undefined
  private readonly stopHooks: StopHook[]
  private readonly stoppingHooks: StopHook[]
  /** @internal */
  readonly fetchMounts: FetchMount<EnvOf<Ctx>>[]
  private mountOrder: number
  /** Number of composed mounts that must run before the parent route table. Keeps legacy mounts off the hot path. */
  /** @internal */
  preRouteMountCount: number
  /** Capacity-admission gate; `undefined` = off (the request path pays nothing). */
  /** @internal */
  readonly capacityGate: AdmissionController | undefined
  /** @internal */
  readonly onCapabilityUse: ((event: CapabilityUseEvent) => void) | undefined
  /** @internal */
  readonly capabilityInterceptors: RegisteredCapabilityInterceptor[]
  /** @internal */
  readonly capabilityObservers: EffectLifecycleObserver[]
  /** The installed effect-ledger runtime (owns the sink + per-route resolution + settle), or
   * `undefined` when the effect-ledger plugin is not installed. */
  /** @internal */
  effectLedgerRuntime: EffectLedgerRuntime | undefined
  /** The installed idempotency runtime (owns the app-wide default store + the dedupe lane), or
   * `undefined` when the idempotency plugin is not installed. */
  /** @internal */
  idempotencyRuntime: IdempotencyRuntime | undefined
  /** Installed opt-in runtime for `.tool()`/`.resource()`/`.prompt()`; `undefined` until `.use(mcp())`. */
  private mcpRuntime: McpRuntime | undefined
  /** Installed answer for a request no route matched; `undefined` (the plain 404) until `.use(notFound())`. */
  /** @internal */
  notFoundLane: NotFoundLane | undefined
  /** Installed Node-direct renderer for direct `resolveNode()` callers; `undefined` until `.use(nodeDirect())`. */
  private nodeOutcomeRuntime: NodeOutcomeRuntime | undefined
  /** Installed streaming runtime for `.sse()` routes; `undefined` until `.use(streaming())`. */
  private sseRuntime: SseRuntime | undefined
  /** Installed WebSocket runtime for `.ws()` routes; `undefined` until `.use(websocket())`. */
  /** @internal */
  wsRuntime: WsRuntime | undefined
  /** @internal */
  readonly logger: Logger
  /** How much of an unhandled error `logRequestError` records. See `ServerOptions.errorLogDetail`. */
  /** @internal */
  readonly errorLogDetail: "full" | "message" | "none"
  /** App-wide validation-error fallback; a route's own `schema.onValidationError` takes precedence. */
  /** @internal */
  readonly defaultOnValidationError?: RouteSchema["onValidationError"]
  private bunServer: RunningServer | undefined
  // The shutdown `stop()` last began, so a handle disposed mid-shutdown waits for it rather than for nothing.
  private stopRun: Promise<void> | undefined
  // Bun's `pendingRequests` leaves out upgraded sockets, so `stop()` closes these itself.
  private bunSockets: Set<{ close(code?: number): void }> | undefined
  private signalHandler: (() => void) | undefined
  private sealed: boolean
  /** @internal */
  readonly derives: RawDerive[]
  /** Dedicated authentication stages captured by subsequent routes. */
  /** @internal */
  readonly authStages: RawAuthStage[]
  /** @internal */
  readonly decorations: Record<string, unknown>
  /** @internal */
  readonly beforeHandleHooks: RawBeforeHandle[]
  /** @internal */
  readonly afterHandleHooks: RawAfterHandle[]
  /** @internal */
  readonly onErrorHooks: RawErrorHandler[]
  /** @internal */
  readonly aroundHooks: RawAround[]
  /** @internal */
  readonly onRequestHooks: RawOnRequest[]
  /** @internal */
  readonly onNodeRequestHooks: Array<NodeRequestHook | undefined>
  /** Registration-time eligibility for the Node request twin lane. */
  /** @internal */
  nodeRequestHooksComplete: boolean
  /** True when every request hook is safe to skip on a Bun native route. */
  /** @internal */
  bunNativeRequestHooksSafe: boolean
  /** @internal */
  readonly onResponseHooks: RawOnResponse[]
  /** @internal */
  readonly onNodeResponseHooks: Array<NodeResponseHook | undefined>
  /** Registration-time eligibility for the Node response twin lane. */
  /** @internal */
  nodeResponseHooksComplete: boolean
  /** True when every response hook only mutates headers and can run after a Bun fused response. */
  /** @internal */
  bunNativeResponseHeadersOnly: boolean
  /**
   * True once a bundle registers a RAW `onNodeResponse` twin - one handed the outcome's header
   * record itself rather than the case-normalizing view. Their names are contractually the wire
   * spelling, but registration cannot PROVE it, so such an app forgoes the all-lowercase mark and
   * every reader re-derives the answer, exactly as before the mark existed.
   */
  /** @internal */
  hasRawNodeResponseHook: boolean
  /** @internal */
  readonly onResponseFinalizedHooks: RawOnResponseFinalized[]
  /**
   * Statically declared response headers, merged and prebuilt at registration; `undefined` (the
   * default) leaves every render path in its original shape. These are NOT response hooks - they are
   * folded into response construction - so declaring them keeps the fused native lanes an
   * `onResponse` hook would have disabled.
   */
  /** @internal */
  staticResponseHeaders: StaticResponseHeaders | undefined
  private hasUserStaticResponseHeaders: boolean
  /** A group's view of the static headers its enclosing scopes declared before it was created. */
  declare private inheritedStatics: Readonly<Record<string, string>> | undefined
  /** A group's view of the plugins its enclosing scopes applied before it was created; unset while
   * a plugin applies, so its own dependency `use()` shares the parent's copy. */
  declare private inheritedPlugins: ReadonlyMap<string, unknown> | undefined
  /** `wrapResponse` for the Web lanes: identity until static headers exist to fold into the
   * framework's own error/404/timeout renders, which are built outside the header init. */
  /** @internal */
  wrapWebResponse: (response: Response | ResponseResult) => Response
  /** @internal */
  webResponseTimeout: () => Response
  /** Body/raw response hooks need a framework-payload marker; keep that decision per app. */
  /** @internal */
  responseBodyTag: ResponseBodyOwner | undefined
  /** The response hook whose `renderBody` fast path the owner carries: still first in line, or the
   * fast path would run ahead of a hook registered before it. */
  /** @internal */
  renderBodyAnchor: RawOnResponse | undefined
  private readonly responseBodyOwners: Set<object>
  // General lifecycles need no extra response bookkeeping when neither controls nor observers
  // use it. Share the fused renderer after the lifecycle, including on body/write routes.
  /** @internal */
  readonly finalizeResponse = (result: unknown, set: CtxSet, ctx?: RawContext): Response =>
    set === EMPTY_RESPONSE_CONTROLS && this.onResponseHooks.length === 0
      ? fusedRespondNoSet(result, this.responseBodyTag, this.staticResponseHeaders, true)
      : toResponse(
          result,
          set,
          this.responseBodyTag,
          this.staticResponseHeaders,
          // Response hooks write next, and they run for this same request object.
          ctx !== undefined && this.onResponseHooks.length > 0 ? ctx[CONTEXT_REQUEST] : undefined,
          this.onResponseHooks.length === 0,
        )
  /** @internal */
  readonly responseRequests: WeakMap<Request, Request>
  /** A request the WebSocket handshake check ran the onRequest hooks on and then passed to HTTP →
   * what the hooks returned, so `fetch` routes that instead of running the hooks a second time. */
  /** @internal */
  wsHookedPasses: WeakMap<object, Request> | undefined
  /** Original source → request observed by generic request hooks, including in-place mutations. */
  /** @internal */
  readonly responseSources: WeakMap<object, Request>
  /** Memoized NodeRequestContext per plain-`Request` source - see `nodeRequestContextOf`. */
  /** @internal */
  readonly nodeContexts: WeakMap<object, NodeRequestContext>
  /** Plugins/middleware already applied via `use`, by name - for idempotent dedupe. */
  private readonly appliedPlugins: Map<string, unknown>
  /** Order-scoped evidence captured by routes registered after an assured plugin. */
  /** @internal */
  readonly activeAssurance: AssuranceDeclaration[]
  /** App-wide evidence from global hooks; applies retroactively to every route. */
  /** @internal */
  readonly globalAssurance: AssuranceDeclaration[]
  /** App-declared MCP resources / prompts (via `resource` / `prompt`), read by `nifra mcp`. */
  private readonly mcpResourceList: McpResourceDescriptor[]
  private readonly mcpPromptList: McpPromptDescriptor[]
  /** Kept so a `group` scope is built with exactly this server's settings: fused lanes read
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
    const maxJsonDepth = options.maxJsonDepth ?? DEFAULT_MAX_JSON_DEPTH
    assertByteLimit(maxJsonDepth, "maxJsonDepth")
    this.maxJsonDepth = maxJsonDepth
    this.protoPoisoning = options.protoPoisoning ?? "reject"
    this.rejectMethodOverride = options.rejectMethodOverride ?? true
    this.formOrigins = options.formOrigins
    this.trustBodyFraming = options.trustBodyFraming ?? false
    this.validateHost = options.validateHost ?? false
    this.normalizeTarget = options.normalizeTarget ?? false
    const wsMaxPayloadBytes = options.wsMaxPayloadBytes ?? maxBodyBytes
    assertByteLimit(wsMaxPayloadBytes, "wsMaxPayloadBytes")
    this.maxBodyBytes = maxBodyBytes
    this.wsMaxPayloadBytes = wsMaxPayloadBytes
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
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
    this.hasUserStaticResponseHeaders = false
    this.wrapWebResponse = IDENTITY_RESPONSE
    this.webResponseTimeout = RESPONSE_TIMEOUT
    if (options.securityHeaders !== false) {
      this.addStaticResponseHeaders({ ...DEFAULT_SECURITY_HEADERS })
    }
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
      handler: handler,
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
    const app = options.app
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
    const getRuntime =
      Reflect.get(app, GET_WS_RUNTIME) ?? Reflect.get(app, NIFRA_BACKEND_WS_RUNTIME)
    const mount: FetchMount<EnvOf<Ctx>> = {
      path: normalizeMountPrefix(options.path),
      handler: app.fetch.bind(app),
      ...(resolver && {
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
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only subsequent routes call this hook, after every earlier context extension has run.
    this.derives.push(fn as H & RawDerive)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "derive")
      tagHook(fn, "derive", this)
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The registered derive supplies the added fields before the next route runs.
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
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Authentication supplies the typed principal before downstream hooks see the context.
    this.authStages.push(stage as RawAuthStage)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "authenticate")
      tagHook(stage, "authenticate", this)
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The stage just installed rejects unauthenticated requests before the next handler.
    return this as Server<R, Ctx & { readonly principal: Principal }, HookOutput>
  }

  decorate<const K extends string, V>(key: K, value: V): Server<R, Ctx & Record<K, V>, HookOutput> {
    this.assertConfigurable("decorate()")
    this.decorations[key] = value
    if (hookAuditRuntime && process.env.NODE_ENV !== "production")
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "decorate")
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The decoration is copied into every subsequent route context under this exact key.
    return this as Server<R, Ctx & Record<K, V>, HookOutput>
  }

  /**
   * Run before routing on the raw request. Return a `Response` or a `status()` result to
   * short-circuit, or a replacement `Request` to continue routing with a rewritten method/URL/headers.
   * Global. A throw or rejection goes to every registered `onError` (route-less context), then
   * the logged default 500.
   */
  onRequest(
    fn: (req: Request, platform?: Platform<EnvOf<Ctx>>) => MaybePromise<OnRequestResult>,
  ): this {
    this.assertConfigurable("onRequest()")
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The server passes its own environment through the erased request hook list.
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
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Before hooks run after this route's derives have populated the typed context.
    hooks.splice(at, 0, fn as H & RawBeforeHandle)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "beforeHandle")
      tagHook(fn, "beforeHandle", this)
    }
    return this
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
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The compiled chain supplies this registration's context and the matching continuation.
    this.aroundHooks.push(fn as H & RawAround)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size, "around")
      tagHook(fn, "around", this)
    }
    return this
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
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The handler and its after hooks share the same populated route context.
    this.afterHandleHooks.push(fn as H & RawAfterHandle)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size, "afterHandle")
      tagHook(fn, "afterHandle", this)
    }
    return this
  }

  /** Handle a thrown error; a non-`undefined` return becomes the response (else the default 500, or 503
   * `auth_unavailable` for a failed `authenticate` stage). Order-scoped: captured by routes
   * declared *after* this call, none before; one added after the last route reaches no route (see
   * {@link ServerOptions.unusedScopedHooks}). Every one answers an `onRequest` failure. */
  onError<H extends (error: unknown, context: Context & Ctx) => MaybePromise<unknown>>(
    fn: H,
  ): Server<R, Ctx, HookOutput | HookOutputOf<ReturnType<H>>> {
    this.assertConfigurable("onError()")
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The erased error list is captured with the same route context as this hook.
    this.onErrorHooks.push(fn as H & RawErrorHandler)
    if (hookAuditRuntime && process.env.NODE_ENV !== "production") {
      recordScopedHook(this, this.catalog.size + this.wsRoutes.length, "onError")
      tagHook(fn, "onError", this)
    }
    return this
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
    if (this.onResponseHooks.length === 0) {
      this.hasUserStaticResponseHeaders = true
      if (this.responseBodyTag !== undefined) delete this.responseBodyTag.renderJson
      if (hookAuditRuntime && process.env.NODE_ENV !== "production")
        tagStatic(this, Object.keys(record), record)
    }
    return this.addStaticResponseHeaders(normalizeStaticResponseHeaders(record))
  }

  /** Wire an already-validated lowercase record into the static tier, or - once a dynamic response
   * hook owns part of the header state - into a hook that runs in the right order. */
  private addStaticResponseHeaders(record: Record<string, string>): this {
    if (this.onResponseHooks.length > 0) {
      const observerHeaders = this.observerExtensions().onResponseHeaders
      if (observerHeaders !== undefined) {
        observerHeaders.call(this, (headers) => {
          for (const name of Object.keys(record)) {
            if (!headers.has(name)) headers.set(name, record[name]!)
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

  private observerExtensions(): Partial<ResponseObserverMethods> {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The optional installer adds methods to this instance. Callers check for their presence.
    return this as Partial<ResponseObserverMethods>
  }
  private responseObserverMethods(): ResponseObserverMethods {
    const methods = this.observerExtensions()
    if (
      typeof methods.onResponseHeaders !== "function" ||
      typeof methods.onResponseBody !== "function" ||
      typeof methods.onResponseRaw !== "function"
    ) {
      throw new TypeError(
        "response observation requires `.use(responseObserver())` or an observer-enabled middleware",
      )
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: All three observer methods have been checked above.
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
   * Apply a **context** plugin (`ContextPlugin`, from `defineContextPlugin`) - it adds `D`
   * to the handler context and changes nothing else, so the route registry `R` and the existing context
   * `Ctx` thread through untouched. Like the identity overload above, this exists because the generic
   * `(app: this) => Out` overload below cannot infer through a *generic* plugin signature: it erases the
   * plugin's own type parameters to their constraints, which silently widens `R` to `Registry`.
   */
  use<D extends object>(plugin: ContextPlugin<D>): Server<R, Ctx & D, HookOutput>
  /**
   * Apply a type-**identity** plugin (`IdentityPlugin`, from `defineIdentityPlugin`) - it
   * registers routes/hooks but doesn't change the types, so this returns `this` with the route registry
   * and context fully intact. This overload exists specifically so a named identity plugin (e.g.
   * `@nifrajs/better-auth`) threads the registry: its `& { pluginName }` intersection would otherwise
   * defeat the generic inference of the transforming overload below and collapse the result to `any`.
   */
  use<AddedHookOutput = never>(
    plugin: IdentityPlugin<AddedHookOutput>,
  ): Server<R, Ctx, HookOutput | AddedHookOutput>
  /**
   * Apply a **plugin function** - `(app) => app`, typically built with `definePlugin`. It's
   * called with `this` and its result is returned, so an inline plugin's `derive`/`decorate` thread
   * the added context to handlers defined after `use` (the overload is generic over the concrete
   * `this`). A named plugin already applied is skipped (idempotent dedupe), however it was configured,
   * so a plugin meant to stack - a second, stricter guard - needs a name of its own per instance.
   *
   * If the plugin's return type is unpinned - `Server<any, any>`, as a hand-rolled `(app) => app` or a
   * `NifraPlugin<AnyServer, AnyServer>` infers (e.g. an auth plugin whose own types collapsed) - this
   * returns the non-callable `PluginTypeCollapsed` instead of silently widening the whole typed
   * client to `any`. `.get()`/`.post()` then fail right here rather than surfacing as `any` hundreds of
   * lines away. Fix at the plugin: build it with `defineIdentityPlugin`/`defineContextPlugin`,
   * or pin its input server type. This mirrors the guard `definePlugin` already applies.
   */
  use<Out extends AnyServer>(
    plugin: (app: this) => Out,
  ): [ServerTypeUnpinned<Out>] extends [true] ? PluginTypeCollapsed : Out
  /**
   * Apply a `Middleware` bundle - wire each hook it provides to its lifecycle point. Returns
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
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: MethodRoutesPlugin hides its call signature but is installed as a named function at runtime.
    const arg = input as Middleware | (((app: this) => AnyServer) & { pluginName?: string })
    this.assertConfigurable("use()")
    const name = typeof arg === "function" ? arg.pluginName : arg.name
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
    if (Reflect.get(arg, ALLOW_METHOD_OVERRIDE) === true) {
      this.rejectMethodOverride = false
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
    const responseObserver: unknown = Reflect.get(arg, INSTALL_RESPONSE_OBSERVER)
    if (responseObserver !== undefined) {
      if (
        typeof responseObserver !== "object" ||
        responseObserver === null ||
        typeof Reflect.get(responseObserver, "install") !== "function"
      ) {
        throw new TypeError("response observer middleware has an invalid runtime")
      }
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The symbol identifies the observer runtime and its install function was checked above.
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
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Middleware receives the same environment as the server that registered it.
      this.onRequestHooks.push(arg.onRequest as RawOnRequest)
      if (hookAuditRuntime && process.env.NODE_ENV !== "production")
        tagHook(arg.onRequest, "onRequest", this)
      this.onNodeRequestHooks.push(arg.onNodeRequest)
      if (arg.onNodeRequest === undefined) this.nodeRequestHooksComplete = false
      if (!Reflect.get(arg, BUN_NATIVE_REQUEST_SAFE)) {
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
   * Register a typed server-sent event stream whose event
   * payloads are contracted by `schema.sse`. It is a GET route, or a POST route when the schema
   * declares a `body` (a GET carries none): the body validates as on any POST, and the client sends
   * it with `.subscribe(onEvent, { body })` - the shape of a chat stream that posts its prompt. The handler receives the validated context plus a
   * `TypedSSEStream`: `stream.send(event)` is compile-time-checked against the schema and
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
   * `init` passes through to the underlying `sse` helper (`keepAlive`, `maxBufferedBytes`,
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
    return this.route(schema.body ? "POST" : "GET", path, schema, handler)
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
   * ordinary HTTP app never bundles the MCP wiring. Siblings: `resource`, `prompt`.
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
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The tool runs through this server's POST route with its extended context.
      handler as (input: unknown, context: Context) => unknown,
    )
    this.register("POST", plan.path, plan.schema, plan.run)
    // Tag the just-registered descriptor as an MCP tool. `tool` is readonly on RouteDescriptor (an
    // introspection field), so write it through a narrow mutable view - not `any`.
    const lastRoute = this.catalog.lastDescriptor()
    if (lastRoute) {
      Object.assign(lastRoute, { tool: plan.descriptor })
    }
    return this
  }

  /**
   * Declare an MCP **resource** - read-only data an agent can fetch through `nifra mcp` (app config, a
   * generated document, …). `read` runs in the app process, so capture whatever app state it needs in the
   * closure. `uri` is the MCP resource identifier (e.g. `"myapp://config"`). The sibling of `tool`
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

  /** The MCP resources declared via `resource` - enumerated by `nifra mcp`. */
  mcpResources(): readonly McpResourceDescriptor[] {
    return this.mcpResourceList
  }

  /** The MCP prompts declared via `prompt` - enumerated by `nifra mcp`. */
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
    const wrapped = runtime.wrapHandler(
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The socket runtime validates the configured message schema before dispatch.
      handler as WebSocketHandler,
      this.protoPoisoning,
      this.maxJsonDepth,
    )
    const upgrade = runtime.upgradeStep(wrapped)
    for (const form of expandOptionalParams(path)) {
      // The chain an HTTP `GET` to `form` would capture now, ending in `upgrade()` instead of a
      // handler. `afterHandle` and `around` are left out: they wrap a response, and an accepted
      // handshake has none.
      const { entry, assurance, descriptor } = prepareRoute(
        this,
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
    return this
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
    if (handler !== undefined) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The three-argument overload accepts a schema even when it is callable.
      this.register(method, path, schemaOrHandler as RouteSchema, handler)
    } else {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The two-argument overload always supplies a handler here.
      this.register(method, path, undefined, schemaOrHandler as ErasedHandler)
    }
    // The accumulated registry type is compile-time only; the same instance
    // carries every route, so the public methods re-type `this` per call.
    return this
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
   * would capture through `register`; no route becomes visible unless the full batch validates.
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
        staged.push(prepareRoute(this, method, form, schema, handler))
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

  /** Symbol-keyed install seam for the `responseContract()` plugin. Off the public typed surface. */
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

  /** Symbol-keyed install seam for the response observer plugin. */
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
          !this.hasUserStaticResponseHeaders &&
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
      tagSource: (web, fn) => tagSource(web, fn),
    })
    Object.assign(this, methods)
    return methods
  }

  /** Symbol-keyed install seam for the `idempotency()` plugin. Off the public typed surface. */
  [INSTALL_IDEMPOTENCY](runtime: IdempotencyRuntime): void {
    this.assertConfigurable("idempotency()")
    this.idempotencyRuntime = runtime
    // A stored reply is replayed to any client, so it must be the identity one the hooks then encode.
    if (this.responseBodyTag !== undefined) delete this.responseBodyTag.renderJson
  }

  /** Symbol-keyed install seam for the `mcp()` plugin. Off the public typed surface. */
  [INSTALL_MCP](runtime: McpRuntime): void {
    this.assertConfigurable("mcp()")
    this.mcpRuntime = runtime
  }

  /** Symbol-keyed install seam for the `notFound()` plugin. Off the public typed surface. */
  [INSTALL_NOT_FOUND](lane: NotFoundLane): void {
    this.assertConfigurable("notFound()")
    this.notFoundLane = lane
  }

  /** Symbol-keyed install seam for the `nodeDirect()` plugin. Off the public typed surface. */
  [INSTALL_NODE_DIRECT](runtime: NodeOutcomeRuntime): void {
    this.assertConfigurable("nodeDirect()")
    this.nodeOutcomeRuntime = runtime
  }

  /** An adapter reports a failure no response hook saw (a hook that threw past `fetch`, a
   * response the runtime refused to write), logged as Bun's `listen()` logs one. */
  [REPORT_ERROR](error: unknown): void {
    emitRequestErrorLog(this.logger, this.errorLogDetail, error, undefined)
  }

  /** Symbol-keyed install seam for the `streaming()` plugin. Off the public typed surface. */
  [INSTALL_SSE](runtime: SseRuntime): void {
    this.assertConfigurable("streaming()")
    this.sseRuntime = runtime
  }

  /** Symbol-keyed install seam for the `websocket()` plugin. Off the public typed surface. */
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
   * The runtime Bun serves this app's WebSocket upgrades with, asked by `listen()` and by a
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
  /** @internal */
  mountsTakeUpgrades(): boolean {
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
    const source = other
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
    return this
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
   * would. `merge` documents how that differs for a merged server. A plugin this server already applied is in effect for the group: the group's `use()` of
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
    const scope = new Server<EmptyRegistry, Ctx, HookOutput>({
      ...this.options,
      securityHeaders: false,
    })
    scope.rejectMethodOverride = this.rejectMethodOverride
    scope.routePrefix = fullPrefix
    scope.inheritedStatics = { ...this.inheritedStatics, ...this.staticResponseHeaders?.record }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Each source and destination hook array is selected by the same key.
    for (const key of GROUP_CHAIN) (scope[key] as unknown[]).push(...this[key])
    for (const key of SERVER_RUNTIMES) Reflect.set(scope, key, this[key])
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
      built = build(scope)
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
    return this
  }

  /**
   * Take over another server's routes and hooks - the shared core of `merge` and `group`.
   * `prefix` selects group semantics: hooks are scoped to requests under the prefix (response hooks
   * included), and the source's global assurance past `inheritedGlobal` (what it copied from this
   * server) is folded into its routes. Without a prefix, merge semantics: request hooks are scoped to
   * the source's routes when it has any, response hooks are appended app-wide.
   */
  private adopt<Routes extends Registry, Scope, Output>(
    source: Server<Routes, Scope, Output>,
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
        bindFusedRuntime(
          this,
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
    for (const key of SERVER_RUNTIMES)
      if (this[key] === undefined) Reflect.set(this, key, source[key])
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
        if (source.hasUserStaticResponseHeaders && this.onResponseHooks.length === 0) {
          this.hasUserStaticResponseHeaders = true
          if (this.responseBodyTag !== undefined) delete this.responseBodyTag.renderJson
        }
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
      !this.hasUserStaticResponseHeaders &&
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
    if (target === true) return this.wrapWebResponse(jsonError(400, "invalid_host"))
    if (target !== false) {
      const rebuilt = withResolvedTarget(req, target)
      if (rebuilt === undefined) {
        if (rawRequestTargets) {
          resolvedTargets ??= new WeakMap()
          resolvedTargets.set(req, target)
        }
        return fetchSource(this, resolvedSource(req, target), platform)
      }
      req = rebuilt
    } else if (resolvedTargets !== undefined) {
      const inherited = resolvedTargets.get(req)
      if (inherited !== undefined) {
        return fetchSource(this, resolvedSource(req, inherited), platform)
      }
    }
    // An edge deployment whose only ingress is this method declares its requests runtime-framed at
    // construction; everything else stays on the delivered-byte check (see `trustBodyFraming`).
    if (this.trustBodyFraming) markTrustedBodyFraming(req)
    // A real `Request` satisfies `RequestSource`, so it's passed straight through - no per-request
    // wrapper allocation on the Web/Bun hot path.
    return fetchSource(this, req, platform)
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
      this.rejectMethodOverride ||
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
      firstMountUnder(this, parts.pathname, true) ?? firstMountUnder(this, parts.pathname, false)
    if (mount === undefined || mount.fallbackOn404 || mount.authStages.length > 0) return undefined
    const candidate: unknown = Reflect.get(mount.handler, NODE_NATIVE_MOUNT)
    return typeof candidate === "function" &&
      !this.catalog.find(source.method, parts.pathname).found
      ? {
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The native mount symbol is reserved for the adapter callback and its callability was checked.
          handler: candidate as NativeMountHandler,
          path: mount.path,
          stripPrefix: mount.stripPrefix,
        }
      : undefined
  }

  /**
   * Like `fetch`, but renders a plain-data result **without** building a Web `Response` - the
   * `@nifrajs/node` adapter serializes the returned primitives straight to the socket, skipping the undici
   * `Response` build + body drain (the bulk of the Node bridge cost, measured ≈4µs/req). A handler that
   * returns a `Response`, an error/short-circuit, or a response hook that replaces/consumes the buffered
   * body stays on the full Web path; an in-place response hook can still use the direct writer. Same
   * lifecycle as `fetch` (body cap, validation, hooks all run); only the final render differs.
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
      canUseNodeResponseHooks(this) &&
      (this.onRequestHooks.length === 0 || canUseNodeRequestHooks(this))
    const webResponseHooks = this.onResponseHooks.length > 0 && !nativeResponseHooks
    if (this.onResponseFinalizedHooks.length > 0 || this.capacityGate !== undefined) {
      const response = fetchSource(this, source, platform)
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
    const resolved = dispatch<Ctx, NodeServeOutcome>(
      this,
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
        ? outcome.then((settled) => finishNodeWebResponse(this, settled, source, runtime))
        : finishNodeWebResponse(this, outcome, source, runtime)
    }
    if (!nativeResponseHooks) return outcome
    try {
      return outcome instanceof Promise
        ? outcome.then((settled) => finishNodeResponse(this, settled, source, runtime))
        : finishNodeResponse(this, outcome, source, runtime)
    } catch (error) {
      // Keep resolveNode's failure shape promise-based, matching app.fetch and the adapter bridge.
      return Promise.reject(error)
    }
  }

  resolveWebSocketUpgrade(
    req: Request,
    platform?: Platform<EnvOf<Ctx>>,
  ): MaybePromise<WebSocketUpgradeOutcome> {
    return resolveWebSocketUpgrade(this, req, platform)
  }

  /** Bun `fetch` when WS routes exist: try a WS upgrade first, else run the normal HTTP lifecycle.
   * `undefined` ⇒ Bun owns the upgraded socket; a `Response` ⇒ a normal reply or a rejected upgrade.
   * (The socket dispatch itself lives in `ws-bun.ts`, loaded via `@nifrajs/core/ws`.) */
  private bunFetchWithWebSocket(
    req: Request,
    server: BunUpgradeServer,
    setIdleTimeout: IdleTimeoutSetter,
  ): MaybePromise<Response | undefined> {
    const platform = new BunPeerPlatform(server, req, setIdleTimeout)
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

  /** Symbol-keyed install seam for the `effectLedger()` plugin. Off the public typed surface. */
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
    finalize: RouteFinalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> {
    let result: unknown
    try {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Registration selected this lane only for a handler with no context parameter.
      result = (entry.handler as ContextlessHandler)()
    } catch (err) {
      return contextlessBareError(
        this,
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
            return contextlessBareError(
              this,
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
          contextlessBareError(
            this,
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

  /**
   * The synchronous fast path selected by a route's execution plan: apply static decorations, call the
   * handler, render the result - **no `await`** unless the handler itself returns a promise. It mirrors
   * the same error boundary as the compiled route program (which a bare route would otherwise no-op through) and shares
   * `logRequestError`; a bare route has no `onError` hooks, so error handling is fully synchronous
   * (a thrown `Response` is control flow; anything else is a logged flat 500). This is where nifra skips
   * the per-request async-frame tax - the same win codegen routers get, but without `eval`.
   */
  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runBare<T>(
    entry: RouteEntry,
    ctx: RawContext,
    finalize: RouteFinalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> {
    let result: unknown
    try {
      if (entry.hasDecorations) Object.assign(ctx, entry.decorations)
      result = entry.handler(ctx)
    } catch (err) {
      return bareError(this, err, ctx, finalize, wrapResponse)
    }
    if (result instanceof Promise) {
      // Async handler on an otherwise-bare route: finish on a microtask, with the same error handling.
      return result.then(
        (value) => {
          // A synchronous finalize throw reaches runMatchedLanes; this one would reject.
          try {
            return finalize(value, responseSet(ctx), ctx)
          } catch (err) {
            return bareError(this, err, ctx, finalize, wrapResponse)
          }
        },
        (err) => bareError(this, err, ctx, finalize, wrapResponse),
      )
    }
    return finalize(result, responseSet(ctx), ctx)
  }

  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runWithAround<T>(
    entry: RouteEntry,
    ctx: RawContext,
    run: () => MaybePromise<T>,
    finalize: RouteFinalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> {
    let outcome: MaybePromise<T>
    try {
      outcome = this.runAround(entry.around, ctx, run)
    } catch (err) {
      return handleLifecycleError(this, entry, err, ctx, finalize, wrapResponse)
    }
    return outcome instanceof Promise
      ? outcome.catch((err) => handleLifecycleError(this, entry, err, ctx, finalize, wrapResponse))
      : outcome
  }

  /** Execute the registration-compiled general stage program. */
  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runProgram<T>(
    entry: RouteEntry,
    source: RequestSource,
    ctx: RawContext,
    finalize: RouteFinalize<T>,
    wrapResponse: Wrap<T>,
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
      ? validation.then((result) => applyLifecycleValidation(this, entry, result, ctx, stage.kind))
      : applyLifecycleValidation(this, entry, validation, ctx, stage.kind)
  }

  /** Keep thrown Response/status and redacted 500 semantics in one existing error boundary. */
  private readProgramBody(
    entry: RouteEntry,
    source: RequestSource,
    ctx: RawContext,
  ): MaybePromise<Response | ResponseResult | undefined> {
    return readProgramBody(this, entry, source, ctx)
  }

  // @ts-expect-error TS6133 -- invoked structurally by the general route program
  private handleProgramError<T>(
    entry: RouteEntry,
    error: unknown,
    ctx: RawContext,
    finalize: RouteFinalize<T>,
    wrapResponse: Wrap<T>,
    fallback?: () => T,
  ): MaybePromise<T> {
    return handleLifecycleError(this, entry, error, ctx, finalize, wrapResponse, fallback)
  }

  /** Finish a successful program result through response-contract enforcement and finalization. */
  // @ts-expect-error TS6133 -- invoked structurally by the general route program
  private finishProgramResult<T>(
    entry: RouteEntry,
    ctx: RawContext,
    result: unknown,
    finalize: RouteFinalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> {
    return finishLifecycleContract(this, entry, ctx, finalize, wrapResponse, result)
  }

  private runAround<T>(
    hooks: ReadonlyArray<RawAround>,
    ctx: RawContext,
    run: () => MaybePromise<T>,
  ): MaybePromise<T> {
    return this.dispatchAround(hooks, 0, ctx, run)
  }

  private dispatchAround<T>(
    hooks: ReadonlyArray<RawAround>,
    index: number,
    ctx: RawContext,
    run: () => MaybePromise<T>,
  ): MaybePromise<T> {
    if (index >= hooks.length) return run()
    const hook = hooks[index]!
    let called = false
    return hook(ctx, () => {
      if (called) throw new Error("around next() called multiple times")
      called = true
      return this.dispatchAround(hooks, index + 1, ctx, run)
    })
  }

  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runBodyOnly<T>(
    entry: RouteEntry,
    source: RequestSource,
    ctx: RawContext,
    finalize: RouteFinalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> {
    return readBodyFramedNow(
      source,
      entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
      this.protoPoisoning,
      (parsed) => finishBodyOnly(this, entry, parsed, ctx, finalize, wrapResponse),
      wrapResponse,
      (err) => handleLifecycleError(this, entry, err, ctx, finalize, wrapResponse),
      entry.schema?.body,
      this.formOrigins,
      this.maxJsonDepth,
    )
  }

  // @ts-expect-error TS6133 -- invoked structurally by compiled plans (internal/route-execution.ts)
  private runQueryOnly<T>(
    entry: RouteEntry,
    ctx: RawContext,
    finalize: RouteFinalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> {
    try {
      // Call the validator directly for the raw StandardResult (read `.issues`/`.value`) - skip
      // `validateStandard`'s per-request wrapper-object allocation, mirroring the bodyOnly path.
      const validation = entry.schema!.query!["~standard"].validate(
        queryObjectOf(ctx[CONTEXT_SEARCH]),
      )
      if (validation instanceof Promise) {
        return awaitValidation(this, entry, "query", validation, ctx, finalize, wrapResponse)
      }
      return applyValidatedInput(this, entry, "query", validation, ctx, finalize, wrapResponse)
    } catch (err) {
      return handleLifecycleError(this, entry, err, ctx, finalize, wrapResponse)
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
    // A response value skips every request callback, so every policy that could inspect it must be
    // absent. `transportMayAnswer` (declarative-routes.ts) states the same gate for uWS; a test keeps
    // the two equal. It is repeated here because sharing it adds bytes to every app's bundle.
    const mayUseStaticResponse =
      allowStaticResponses &&
      !this.validateHost &&
      !this.normalizeTarget &&
      !this.rejectMethodOverride &&
      this.requestTimeoutMs === 0 &&
      !this.acceptInboundDeadlines &&
      this.capacityGate === undefined &&
      this.onRequestHooks.length === 0 &&
      this.onResponseHooks.length === 0 &&
      this.onResponseFinalizedHooks.length === 0 &&
      this.staticResponseHeaders === undefined &&
      this.responseBodyTag === undefined
    return buildBunNativeRoutes(this, fallback, peer, platformFor, mayUseStaticResponse)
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
      ...(options?.hostname !== undefined && { hostname: options.hostname }),
      ...(options?.idleTimeoutSec !== undefined && { idleTimeout: options.idleTimeoutSec }),
      ...(options?.tls !== undefined && { tls: options.tls }),
      // A hook that throws rejects `fetch`; Bun's own answer to that is a development page carrying
      // the message, stack and source whenever NODE_ENV is not "production".
      error: (err: unknown) => {
        emitRequestErrorLog(this.logger, this.errorLogDetail, err, undefined)
        return jsonError(500, "internal_error")
      },
    }
    const idleTimeoutSec = options?.idleTimeoutSec ?? BUN_IDLE_TIMEOUT_SEC
    const bunRequest = (source: RequestSource) => {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the Bun listener invokes these socket callbacks, always with its original Request.
      return source as Request
    }
    const setIdleTimeout: IdleTimeoutSetter = (request, seconds) =>
      handle.timeout(bunRequest(request), seconds ?? idleTimeoutSec)
    const fallback: BunNativeHandler = (req, server) => {
      // Bun has already framed and bounded this request body in its HTTP parser. Mark the
      // source before the portable fallback runs so body schemas use Bun's native `json()`
      // reader instead of the defensive arrayBuffer/decode path reserved for caller-built
      // Requests. Native route handlers mark themselves in compileBunNativeHandler; this
      // covers every request the native lane does not serve.
      markTrustedBodyFraming(req)
      return this.fetch(req, new BunPeerPlatform(server, req, setIdleTimeout))
    }
    // Bun names the socket peer of a request when its server is asked. A request served from the
    // native table carries this one platform, which asks only when a handler reads `c.clientIp`.
    const socketPeer = (request: RequestSource): string | undefined =>
      handle.requestIP(bunRequest(request))?.address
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
                bunRequest(request),
                trust,
              ),
      [PLATFORM_IDLE_TIMEOUT]: setIdleTimeout,
    }
    const nativeRoutes = this.buildBunNativeRoutes(
      fallback,
      peer,
      (request, server) => new BunPeerPlatform(server, request, setIdleTimeout),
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
    const handle =
      wsHandlers === undefined
        ? Bun.serve({
            ...listening,
            ...(nativeRoutes !== undefined && { routes: nativeRoutes }),
            fetch: before(fallback),
          })
        : Bun.serve<BunWsData>({
            ...listening,
            ...(nativeRoutes !== undefined && { routes: nativeRoutes }),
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
          })
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: This TCP listener has a port and hostname. The disposer completes its public handle.
    const running = Object.assign(handle, {
      [Symbol.asyncDispose]: (): Promise<void> =>
        this.bunServer === running ? this.stop() : (this.stopRun ?? Promise.resolve()),
    }) as typeof handle & RunningServer
    this.bunServer = running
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
   * Run the `onStopping` or the `onStop` hooks, each bounded. A runtime adapter that drains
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
 * Create a new `Server`. Pass an `Env` to type the platform bindings - `server<Env>()` makes
 * `c.env: Env` in every handler + middleware, and types the `env` argument of `app.fetch` /
 * `toFetchHandler`. Omit it and `c.env` is `unknown` (validate/cast before use).
 */
export function server<Env = unknown>(
  options?: ServerOptions,
): Server<EmptyRegistry, { readonly env: Env }> {
  // `Env` is a phantom type-level marker: the runtime `env` arrives via `app.fetch(req, { env })` at
  // request time, not stored on the builder - so seed the context type with a cast (as `derive`/
  // `decorate` do for their `Ctx` extensions).
  return new Server<EmptyRegistry, { readonly env: Env }>(options)
}

// A plugin operates over arbitrary Server shapes; `any` here is the standard framework escape hatch
// (the precise threading happens at the `use` call site, which is generic over the *concrete* `this`).
// biome-ignore lint/suspicious/noExplicitAny: plugins are generic over any Server's Registry/Context
export type AnyServer = Server<any, any, any>
/**
 * A nifra **plugin**: a function that augments an app - calling `use`/`derive`/`decorate` and/or
 * registering routes - and returns it. Because `derive`/`decorate` are type-threaded, an **inline**
 * `app.use((a) => a.derive(...).decorate(...))` carries the added context to handlers defined after
 * it (the `use` overload is generic over the concrete `this`). Wrap with `definePlugin` to
 * attach a name for idempotent dedupe (applying the same named plugin twice - e.g. transitively - is
 * a no-op).
 */
export type NifraPlugin<In extends PluginHost = AnyServer, Out extends PluginHost = In> = ((
  app: In,
) => Out) & { readonly pluginName?: string }

/**
 * A named type-identity plugin built with `defineIdentityPlugin`. It returns the same concrete
 * server type it receives, preserving the caller's typed registry and context across `.use()` while
 * still allowing the plugin to register runtime hooks or handlers.
 */
export type IdentityPlugin<AddedHookOutput = never> = (<R extends Registry, Ctx, HookOutput>(
  app: Server<R, Ctx, HookOutput>,
) => Server<R, Ctx, HookOutput | AddedHookOutput>) & {
  readonly pluginName?: string
}

/**
 * A named plugin built with `defineContextPlugin`: it adds the context `D` to every handler
 * downstream while threading the caller's route registry and existing context UNCHANGED. This is the
 * type `definePlugin` cannot express - `definePlugin` infers its parameter from an untyped
 * `(app) => ...` arrow, which lands on `AnyServer`, so `use` returns `Server<any, any>`.
 */
export type ContextPlugin<D extends object> = (<R extends Registry, Ctx>(
  app: Server<R, Ctx>,
) => Server<R, Ctx & D>) & { readonly pluginName?: string }

/**
 * Define a named plugin that **adds typed context and nothing else** - the `derive` case - without
 * collapsing the caller's types. `use` instantiates the generic signature against the concrete
 * receiver, so `R` and `Ctx` come back unchanged with `D` intersected onto the context.
 *
 * Use this instead of `definePlugin` for every `(app) => app.derive(...)` plugin. `definePlugin`
 * is only safe when the caller supplies `In`/`Out` explicitly; with the usual untyped arrow both
 * default to `AnyServer` and the typed client silently collapses to `any`.
 *
 * ```ts
 * export const requestId = defineContextPlugin<{ requestId: string }>("requestId", (app) =>
 *   app.derive(() => ({ requestId: crypto.randomUUID() })),
 * )
 * const api = server().get("/a", h).use(requestId).get("/b", h) // /a AND /b stay typed; c.requestId typed
 * ```
 */
export function defineContextPlugin<D extends object>(
  name: string,
  apply: <R extends Registry, Ctx>(app: Server<R, Ctx>) => Server<R, Ctx & D>,
): ContextPlugin<D> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The plugin preserves all route types and contributes exactly D to the context.
  return Object.assign(apply, { pluginName: name }) as ContextPlugin<D>
}

declare const METHOD_ROUTES: unique symbol

/**
 * What `all()` and `method()` from `@nifrajs/core/methods` return: a plugin for `app.use()` that
 * registers one handler under the methods `M` of `Path`. It is opaque - apply it with `use`, which
 * reads the route's types from it and adds them to the app's registry.
 */
export interface MethodRoutesPlugin<
  M extends string,
  Path extends string,
  S extends RouteSchema,
  Output,
  Ctx,
> {
  readonly [METHOD_ROUTES]: {
    readonly methods: M
    readonly path: Path
    readonly schema: S
    readonly output: Output
    /** The context the handler was written against; the app must provide at least this. */
    readonly context: (context: Ctx) => void
  }
}

/** The standard methods among `M`, as the registry keys them. A custom token contributes none. */
type StandardMethodOf<M extends string> = Extract<Uppercase<M>, Method>

/**
 * The registry after a `MethodRoutesPlugin` is applied: `Path` gains the standard methods
 * among `M`. A method outside the standard set is served but not typed, so it adds nothing.
 */
export type WithMethodRoutes<
  R extends Registry,
  M extends string,
  Path extends string,
  S extends RouteSchema,
  Output,
  HookOutput,
> = [StandardMethodOf<M>] extends [never]
  ? R
  : AddRoute<R, StandardMethodOf<M>, Path, RouteInfoFor<Path, S, Output, HookOutput>>

declare const COLLAPSED: unique symbol

/**
 * What `definePlugin` returns when its `apply` argument never pinned the input server type -
 * the `definePlugin("x", (app) => ...)` arrow, where `app` falls back to `AnyServer`.
 *
 * It is deliberately **not callable**, so `app.use(thatPlugin)` is a type error at the call site
 * instead of a silent widening to `Server<any, any>` that surfaces hundreds of lines away as
 * `Property 'x' does not exist on type 'Promise<Result<unknown, unknown>>'` in the typed client.
 *
 * The plugin still works at runtime. To fix the type, pick the definer that matches what it does:
 *
 * - adds context via `derive`/`decorate` -> `defineContextPlugin`
 * - mounts routes/hooks and adds NO context -> `defineRouterPlugin` (`defineIdentityPlugin`)
 * - genuinely needs `definePlugin`: annotate the parameter (`(app: typeof api) => ...`) or pass
 *   explicit type arguments (`definePlugin<typeof api, typeof api>(...)`).
 */
export interface PluginTypeCollapsed {
  readonly [COLLAPSED]: "definePlugin erased the caller's server type: use defineContextPlugin (adds context) or defineRouterPlugin (routes/hooks only), or pin the input type"
}

/**
 * True when `S`'s route registry is `any` - i.e. nothing pinned the plugin's input server type, so
 * every route type flowing through it is about to be widened away.
 */
export type ServerTypeUnpinned<S> = [S] extends [Server<infer R, infer _Ctx>]
  ? 0 extends 1 & R
    ? true
    : false
  : false

export type DefinePluginResult<In extends PluginHost, Out extends PluginHost> =
  ServerTypeUnpinned<In> extends true ? PluginTypeCollapsed : NifraPlugin<In, Out>

/**
 * Define a type-**identity** plugin: it registers routes/hooks as a side effect but returns the app with
 * its `Registry` + `Context` UNCHANGED. Use this (not `definePlugin`) for any plugin that doesn't
 * add context types - e.g. one mounting an auth handler. It threads the caller's *concrete* server type
 * through `use`, so routes declared after `app.use(plugin)` keep their types.
 *
 * Why a dedicated helper: `definePlugin((app) => app)` infers `app: Server<any, any>`, so `use` returns
 * `Server<any, any>` and the whole typed client collapses to `any`. The explicit generic return type here
 * (which a plain `Object.assign` can't preserve) is what keeps `use` returning the precise server type.
 *
 * ```ts
 * export const audit = defineIdentityPlugin("audit", (app) => app.onResponse(logResponse))
 * const api = server().get("/a", h).use(audit).get("/b", h) // /a AND /b stay typed
 * ```
 */
export function defineIdentityPlugin<AddedHookOutput = never>(
  name: string,
  // The runtime identity plugin may install lifecycle hooks whose richer type is intentionally not
  // threaded through this legacy identity seam. Accept the resulting server here so existing
  // middleware remains source-compatible; direct typed hooks and future typed middleware can use the
  // concrete Server return type without forcing every identity plugin to become response-aware.
  apply: <S extends AnyServer>(app: S) => S | AnyServer,
): IdentityPlugin<AddedHookOutput> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The installer preserves the server and adds only the declared hook output.
  return Object.assign(apply, { pluginName: name }) as IdentityPlugin<AddedHookOutput>
}

/**
 * Alias of `defineIdentityPlugin` with a name that says what it's FOR: a plugin that **mounts
 * routes/hooks but adds no context type** (an auth router, an audit logger). Use this - not
 * `definePlugin` - for any such plugin, or the typed client silently collapses to `any`. The
 * "identity" in `defineIdentityPlugin` refers to the type-identity it preserves; `defineRouterPlugin`
 * is the same thing under a clearer name.
 *
 * Mount routes as a **side effect**, then return the app unchanged (registering via `.get`/`.post` would
 * change the type away from the identity `S`; the mounted routes run but aren't in the caller's typed
 * registry - that's the trade that keeps everything else typed):
 *
 * ```ts
 * export const scim = defineRouterPlugin("scim", (app) => {
 *   app.get("/scim/v2/Users", listUsers) // side effect: mounted at runtime
 *   return app                           // return S unchanged → routes added after .use(scim) stay typed
 * })
 * const api = server().get("/a", h).use(scim).get("/b", h) // /a AND /b stay typed
 * ```
 */
export const defineRouterPlugin: typeof defineIdentityPlugin = defineIdentityPlugin

/** A server shape with the opt-in response observation methods installed. */
export type ResponseObserverServer<S extends AnyServer> = S &
  import("@nifrajs/kit/response-observer").ResponseObserverMethods

/** A plugin that enables response header, body, and raw-response observation methods. */
export type ResponseObserverPlugin = (<S extends AnyServer>(
  app: S,
) => ResponseObserverServer<S>) & { readonly pluginName?: string }

export function definePlugin<
  In extends PluginHost = AnyServer,
  Out extends PluginHost = In,
  Apply extends (app: In) => Out = (app: In) => Out,
>(
  name: string,
  apply: Apply & ((app: In) => Out),
): Apply extends <Host extends PluginHost>(app: Host) => Host
  ? Apply & { readonly pluginName?: string }
  : DefinePluginResult<In, Out>
export function definePlugin<In extends PluginHost, Out extends PluginHost>(
  name: string,
  apply: (app: In) => Out,
): NifraPlugin<In, Out> {
  return Object.assign(apply, { pluginName: name })
}
