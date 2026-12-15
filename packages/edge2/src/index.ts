import {
  type AuthenticationInput,
  type AuthenticationStage,
  type AuthHeaders,
  markAuthenticatedRequest,
} from "@nifrajs/kit/auth"
import { fallbackWaitUntil, toFetchHandler } from "@nifrajs/kit/edge"
import {
  answerNotFound,
  applyStaticResponseHeaders,
  assertByteLimit,
  buildStaticResponseHeaders,
  type CtxSet,
  capBodyBytes,
  crossSiteFormRefused,
  DEFAULT_MAX_BODY_BYTES,
  EMPTY_RESPONSE_CONTROLS,
  type ErrorLogDetail,
  emitRequestErrorLog,
  type FormOrigins,
  isResponseResult,
  jsonResponse,
  type NotFoundHandler,
  type NotFoundInput,
  normalizeStaticResponseHeaders,
  notFoundInput,
  type ProtoPoisoning,
  plainError,
  plainValidationError,
  type QueryValue,
  queryObjectOf,
  type ResponseBodyOwner,
  type ResponseResult,
  readBodyFramed,
  recordResidentTexts,
  renderResult,
  resolveErrorLogDetail,
  type StaticResponseHeaders,
  searchOf,
  toResponse,
} from "@nifrajs/kit/edge-kit"
import type { Params } from "@nifrajs/kit/paths"
import { decodeRouteParams, expandOptionalParams } from "@nifrajs/kit/pattern"
import {
  INSTALL_RESPONSE_OBSERVER,
  type ResponseObserverMethods,
  type ResponseObserverRuntime,
} from "@nifrajs/kit/response-observer"
import { EMPTY_PARAMS, type Method, Router } from "@nifrajs/kit/router"
import type { StandardResult, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { Logger, MaybePromise, Platform } from "@nifrajs/kit/types"
import {
  applyOnResponseAndFinalize,
  type OnRequestResult,
  type RawOnRequest,
  type RawOnResponse,
  type RawOnResponseFinalized,
  type ResponseFinalization,
  TRUSTED_ORIGINS,
  type WebMiddleware,
} from "@nifrajs/kit/web-hooks"
import type { AddRoute } from "./registry.ts"

/** Mutable per-request response controls (`c.set.status`, `c.set.headers`). */
export interface EdgeResponseSet {
  status?: number | undefined
  readonly headers: Record<string, string>
}

/** The request handed to a route or lifecycle hook. */
export interface EdgeContext<Path extends string = string, Body = unknown, Env = unknown> {
  /**
   * The raw `Request`. On a route with no body schema, reading its body directly is held to
   * `maxBodyBytes` like a schema route's: past it the read throws a `413` response.
   */
  readonly request: Request
  /** Alias of {@link request} for compatibility with `@nifrajs/middleware` plugins. */
  readonly req: Request
  /** Runtime bindings received for this request. */
  readonly env: Env | undefined
  /** Address supplied by the serving adapter. */
  readonly clientIp: string | undefined
  /** Retain background work for the lifetime of the platform invocation. */
  readonly waitUntil: (promise: Promise<unknown>) => void
  /** Request abort signal. */
  readonly signal: AbortSignal
  /** Path parameters, typed from the route pattern (`/users/:id` -> `{ id: string }`). */
  readonly params: Params<Path>
  /** The parsed, schema-validated body, or `undefined` on a route with no body schema. */
  readonly body: Body
  /** Verified principal populated by `authenticate()`, when present. */
  readonly principal?: unknown
  /** Lazy response controls (`c.set.status`, `c.set.headers`). */
  readonly set: EdgeResponseSet
  /** The query string parsed to an object, computed on demand. */
  query(): Record<string, QueryValue>
  /** Read a request header (case-insensitive), or `null`. */
  header(name: string): string | null
}

/** A route handler: returns a value (rendered as JSON), a `Response`, or a promise of either. A
 * thrown `Response` is sent as-is; any other throw becomes a `500`. */
export type EdgeHandler<Path extends string = string, Body = unknown, Env = unknown> = (
  c: EdgeContext<Path, Body, Env>,
) => unknown | Promise<unknown>

/** A registered route descriptor exposed by {@link EdgeServer.routes}. */
export interface EdgeRouteDescriptor {
  readonly method: Method
  readonly path: string
  readonly schema?: { readonly body?: StandardSchemaV1<unknown> } | undefined
}

type RawEdgeDerive = (c: EdgeContext) => MaybePromise<unknown>
type RawEdgeBefore = (c: EdgeContext) => MaybePromise<unknown>
type RawEdgeAfter = (result: unknown, c: EdgeContext) => MaybePromise<unknown>
type RawEdgeAround = (c: EdgeContext, next: () => MaybePromise<unknown>) => MaybePromise<unknown>
type RawEdgeError = (error: unknown, c: EdgeContext) => MaybePromise<unknown>

interface RouteEntry<Env> {
  readonly method: Method
  readonly path: string
  readonly bodySchema: StandardSchemaV1<unknown> | undefined
  readonly handler: EdgeHandler<string, unknown, Env>
  /** An unsafe route with no body schema: no body reader refuses a cross-site form, so `fetch` does. */
  readonly guardForm: true | undefined
  readonly authStages: readonly AuthenticationStage<unknown, Env>[]
  readonly derives: readonly RawEdgeDerive[]
  readonly decorations: Readonly<Record<string, unknown>> | undefined
  readonly befores: readonly RawEdgeBefore[]
  readonly afters: readonly RawEdgeAfter[]
  readonly arounds: readonly RawEdgeAround[]
  readonly errors: readonly RawEdgeError[]
  /** True when the route has no schema, form guard, decorations, auth, or lifecycle hooks. */
  readonly bare: boolean
  /** True when the route has no auth, decorations, or lifecycle hooks (only optional body schema). */
  readonly hookless: boolean
}

const EMPTY_LIST: readonly never[] = []

/** Construction-time options. The defaults mirror `@nifrajs/core`'s `ServerOptions`. */
export interface EdgeOptions {
  /** Maximum request body size in bytes before a `413`. Defaults to 1 MB. */
  readonly maxBodyBytes?: number
  /** Prototype-poisoning policy for JSON bodies. Defaults to `"reject"`. */
  readonly protoPoisoning?: ProtoPoisoning
  /** Other sites whose HTML forms may post to a route. */
  readonly formOrigins?: FormOrigins
  /** Answers a request no route matched, in place of the default `404` body. Build it with
   * {@link notFound}: `server({ notFound: notFound(handler) })`. */
  readonly notFound?: EdgeNotFound
  /** Optional error logger for unhandled route or hook failures. */
  readonly logger?: Logger
  /** How much of an unhandled error to log (`"full"`, `"message"`, or `"none"`). */
  readonly errorLogDetail?: ErrorLogDetail
}

declare const EDGE_NOT_FOUND: unique symbol

/** What {@link notFound} builds for {@link EdgeOptions.notFound}. Opaque: only `notFound()` makes one. */
export type EdgeNotFound = ((
  request: Request,
  pathname: string,
) => Response | Promise<Response>) & {
  readonly [EDGE_NOT_FOUND]: true
}

/** A middleware bundle compatible with `EdgeServer.use()`. */
export type EdgeMiddleware = WebMiddleware<EdgeContext>

/** Render a rejection - a `Response` passes through, a plain `ResponseResult` (413 / 415 / 422 / 404
 * / 405 / 500) goes through the SAME renderer the full Server uses, so the wire bytes match. */
const render = (r: Response | ResponseResult): Response =>
  r instanceof Response ? r : renderResult(r)

const GROUP_PREFIX = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?$/

function authHeadersView(headers: Headers): AuthHeaders {
  return {
    get: (name) => headers.get(name),
    has: (name) => headers.has(name),
    forEach: (callback) => {
      headers.forEach((value, name) => {
        callback(value, name)
      })
    },
  }
}

function slicePathname(rawUrl: string): string {
  const schemeEnd = rawUrl.indexOf("://")
  const start = schemeEnd === -1 ? rawUrl.indexOf("/") : rawUrl.indexOf("/", schemeEnd + 3)
  if (start === -1) return "/"
  const fragment = rawUrl.indexOf("#", start)
  const end = fragment === -1 ? rawUrl.length : fragment
  const question = rawUrl.indexOf("?", start)
  return rawUrl.slice(start, question !== -1 && question < end ? question : end)
}

function underPrefix(prefix: string): (req: Request) => boolean {
  const slash = `${prefix}/`
  return (req) => {
    const pathname = slicePathname(req.url)
    return pathname === prefix || pathname.startsWith(slash)
  }
}

/** Monomorphic, closure-free request context: defers `request` capping, `signal` materialization,
 * `set` allocation, and query parsing until a handler actually touches them. */
class FastEdgeContext<Env> implements EdgeContext<string, unknown, Env> {
  readonly #request: Request
  readonly #cap: boolean
  readonly #maxBodyBytes: number
  #rawRequest: Request | undefined
  #rawSet: CtxSet | undefined
  #setView: EdgeResponseSet | undefined

  readonly env: Env | undefined
  readonly clientIp: string | undefined
  readonly waitUntil: (promise: Promise<unknown>) => void
  readonly params: Record<string, string>
  readonly body: unknown
  readonly principal?: unknown

  constructor(
    request: Request,
    params: Record<string, string>,
    body: unknown,
    cap: boolean,
    maxBodyBytes: number,
    platform: Platform<Env> | undefined,
    principal?: unknown,
  ) {
    this.#request = request
    this.#cap = cap
    this.#maxBodyBytes = maxBodyBytes
    this.env = platform?.env
    this.clientIp = platform?.clientIp
    this.waitUntil = platform?.waitUntil ?? fallbackWaitUntil
    this.params = params
    this.body = body
    if (principal !== undefined) this.principal = principal
  }

  get request(): Request {
    this.#rawRequest ??= this.#cap ? capBodyBytes(this.#request, this.#maxBodyBytes) : this.#request
    return this.#rawRequest
  }

  get req(): Request {
    return this.request
  }

  get signal(): AbortSignal {
    return this.#request.signal
  }

  get set(): EdgeResponseSet {
    if (this.#setView === undefined) {
      const headers: Record<string, string> = {}
      const backing: CtxSet = { _headers: headers }
      this.#rawSet = backing
      this.#setView = {
        get status() {
          return backing.status
        },
        set status(value: number | undefined) {
          backing.status = value
        },
        headers,
      }
    }
    return this.#setView
  }

  query(): Record<string, QueryValue> {
    return queryObjectOf(searchOf(this.#request.url))
  }

  header(name: string): string | null {
    return this.#request.headers.get(name)
  }

  rawSet(): CtxSet {
    return this.#rawSet ?? EMPTY_RESPONSE_CONTROLS
  }
}

/** A body-schema wrapper: `{ body }` narrows `c.body` to the schema's output type. */
interface BodySchema<Body, Input = Body> {
  readonly body: StandardSchemaV1<Input, Body>
}

/** A compact, middleware-capable fetch server using the shared `@nifrajs/kit` router, body boundary,
 * response observer, and lifecycle hooks. */
export class EdgeServer<Env = unknown> {
  readonly #router = new Router<RouteEntry<Env>>()
  readonly #routeList: RouteEntry<Env>[] = []
  readonly #options: EdgeOptions
  readonly #maxBodyBytes: number
  readonly #protoPoisoning: ProtoPoisoning
  #formOrigins: FormOrigins | undefined
  readonly #notFound: EdgeNotFound | undefined
  readonly #logger: Logger | undefined
  readonly #errorLogDetail: ErrorLogDetail
  #routePrefix = ""

  readonly #authStages: AuthenticationStage<unknown, Env>[] = []
  readonly #derives: RawEdgeDerive[] = []
  readonly #decorations: Record<string, unknown> = {}
  #hasDecorations = false
  readonly #befores: RawEdgeBefore[] = []
  readonly #afters: RawEdgeAfter[] = []
  readonly #arounds: RawEdgeAround[] = []
  readonly #errors: RawEdgeError[] = []
  readonly #appliedPlugins = new Map<string, unknown>()

  readonly #onRequestHooks: RawOnRequest[] = []
  /** @internal Satisfies `WebResponseHookHost` from `@nifrajs/kit/web-hooks`. */
  readonly onResponseHooks: RawOnResponse[] = []
  /** @internal Satisfies `WebResponseHookHost` from `@nifrajs/kit/web-hooks`. */
  readonly onResponseFinalizedHooks: RawOnResponseFinalized[] = []
  /** @internal Satisfies `WebResponseHookHost` from `@nifrajs/kit/web-hooks`. */
  responseBodyTag: ResponseBodyOwner | undefined
  /** @internal Satisfies `WebResponseHookHost` from `@nifrajs/kit/web-hooks`. */
  renderBodyAnchor: RawOnResponse | undefined
  readonly #responseBodyOwners = new Set<object>()
  #staticResponseHeaders: StaticResponseHeaders | undefined

  constructor(options: EdgeOptions = {}) {
    this.#options = options
    this.#maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    // A NaN or negative cap compares false against every length, which turns the limit off.
    assertByteLimit(this.#maxBodyBytes, "maxBodyBytes")
    this.#protoPoisoning = options.protoPoisoning ?? "reject"
    this.#formOrigins = options.formOrigins
    this.#notFound = options.notFound
    this.#logger = options.logger
    this.#errorLogDetail = resolveErrorLogDetail(options.errorLogDetail)
  }

  /** Apply a middleware bundle or plugin function. Named plugins and bundles are idempotent. */
  use<Out>(plugin: (app: this) => Out): Out
  use(middleware: EdgeMiddleware): this
  use(input: EdgeMiddleware | ((app: this) => unknown)): unknown {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Plugin functions may carry an optional pluginName property for idempotent dedupe.
    const arg = input as EdgeMiddleware | (((app: this) => unknown) & { pluginName?: string })
    const name = typeof arg === "function" ? arg.pluginName : arg.name
    if (name !== undefined) {
      if (this.#appliedPlugins.has(name)) return this
      this.#appliedPlugins.set(name, arg)
    }
    if (typeof arg === "function") return arg(this)

    const observer: unknown = Reflect.get(arg, INSTALL_RESPONSE_OBSERVER)
    if (observer !== undefined) {
      if (
        typeof observer !== "object" ||
        observer === null ||
        typeof Reflect.get(observer, "install") !== "function"
      ) {
        throw new TypeError("response observer middleware has an invalid runtime")
      }
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: INSTALL_RESPONSE_OBSERVER identifies the observer runtime and install was checked above.
      this[INSTALL_RESPONSE_OBSERVER](observer as ResponseObserverRuntime)
    }
    const trusted: unknown = Reflect.get(arg, TRUSTED_ORIGINS)
    if (typeof trusted === "function") {
      const listed = this.#formOrigins
      this.#formOrigins = (origin) =>
        (typeof listed === "function" ? listed(origin) : listed?.includes(origin)) === true ||
        trusted(origin) === true
    }
    if (arg.onRequest !== undefined) this.onRequest(arg.onRequest)
    if (arg.around !== undefined) this.around(arg.around)
    if (arg.beforeHandle !== undefined) this.beforeHandle(arg.beforeHandle)
    if (arg.afterHandle !== undefined) this.afterHandle(arg.afterHandle)
    if (arg.onResponse !== undefined) this.onResponse(arg.onResponse)
    if (arg.responseHeaders !== undefined) this.responseHeaders(arg.responseHeaders)
    if (arg.onResponseHeaders !== undefined) {
      this.#observerMethods().onResponseHeaders(arg.onResponseHeaders, arg.onNodeResponseHeaders)
    }
    if (arg.onResponseBody !== undefined) {
      this.#observerMethods().onResponseBody(
        arg.onResponseBody,
        arg.onNodeResponseBody,
        arg.renderBody,
      )
    }
    if (arg.onResponseRaw !== undefined) {
      this.#observerMethods().onResponseRaw(arg.onResponseRaw)
    }
    if (arg.onResponseFinalized !== undefined) this.onResponseFinalized(arg.onResponseFinalized)
    if (arg.onError !== undefined) this.onError(arg.onError)
    return this
  }

  /** Register a global pre-routing hook. Return a `Response`/`ResponseResult` to short-circuit,
   * or a replacement `Request` to re-route. */
  onRequest(fn: (req: Request, platform?: Platform<Env>) => MaybePromise<OnRequestResult>): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: EdgeServer passes its own platform environment through the erased request hook list.
    this.#onRequestHooks.push(fn as RawOnRequest)
    return this
  }

  /** Register a dedicated authentication stage executed before body parsing and validation. */
  authenticate<Principal>(stage: AuthenticationStage<Principal, Env>): this {
    if (stage === null || typeof stage !== "object" || typeof stage.run !== "function") {
      throw new TypeError("authenticate() requires an authentication stage with run()")
    }
    if (typeof stage.id !== "string" || stage.id.trim() === "") {
      throw new TypeError("authenticate() stage id must be a non-empty string")
    }
    this.#authStages.push(stage)
    return this
  }

  /** Add a per-request computed context extension for subsequent routes. */
  derive(fn: (c: EdgeContext<string, unknown, Env>) => MaybePromise<unknown>): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Derive hooks run against this server's context before subsequent handlers.
    this.#derives.push(fn as RawEdgeDerive)
    return this
  }

  /** Add a static context property for subsequent routes. */
  decorate(key: string, value: unknown): this {
    this.#decorations[key] = value
    this.#hasDecorations = true
    return this
  }

  /** Run after validation, before the handler; a non-`undefined` return short-circuits. */
  beforeHandle(fn: (c: EdgeContext<string, unknown, Env>) => MaybePromise<unknown>): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Before hooks run against this server's context for subsequent routes.
    this.#befores.push(fn as RawEdgeBefore)
    return this
  }

  /** Wrap the matched route lifecycle for subsequent routes. */
  around(
    fn: (
      c: EdgeContext<string, unknown, Env>,
      next: () => MaybePromise<unknown>,
    ) => MaybePromise<unknown>,
  ): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Around hooks wrap subsequent routes on this server.
    this.#arounds.push(fn as RawEdgeAround)
    return this
  }

  /** Transform the handler result before serialization for subsequent routes. */
  afterHandle(
    fn: (result: unknown, c: EdgeContext<string, unknown, Env>) => MaybePromise<unknown>,
  ): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: After hooks run on subsequent routes of this server.
    this.#afters.push(fn as RawEdgeAfter)
    return this
  }

  /** Handle thrown errors for subsequent routes (and `onRequest`/`authenticate` failures). */
  onError(
    fn: (error: unknown, c: EdgeContext<string, unknown, Env>) => MaybePromise<unknown>,
  ): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Error hooks handle failures on this server's routes.
    this.#errors.push(fn as RawEdgeError)
    return this
  }

  /** Transform every outgoing response globally. */
  onResponse(fn: RawOnResponse): this {
    this.onResponseHooks.push(fn)
    return this
  }

  /** Declare static default response headers applied to every response. */
  responseHeaders(record: Readonly<Record<string, string>>): this {
    const normalized = normalizeStaticResponseHeaders(record)
    if (this.onResponseHooks.length > 0) {
      const statics = buildStaticResponseHeaders(normalized)
      this.onResponseHooks.push((response, req) =>
        applyStaticResponseHeaders(response, statics, req),
      )
      return this
    }
    const merged =
      this.#staticResponseHeaders === undefined
        ? normalized
        : { ...this.#staticResponseHeaders.record, ...normalized }
    this.#staticResponseHeaders = buildStaticResponseHeaders(merged)
    return this
  }

  /** Observe the terminal response after all transformations (fail-open). */
  onResponseFinalized(fn: RawOnResponseFinalized): this {
    this.onResponseFinalizedHooks.push(fn)
    return this
  }

  /** Symbol-keyed install seam for `@nifrajs/kit/response-observer` and middleware observers. */
  [INSTALL_RESPONSE_OBSERVER](runtime: ResponseObserverRuntime): ResponseObserverMethods {
    const methods = runtime.install({
      assertConfigurable: () => {},
      addResponseHook: (web, _node, _headerOnly, renderHook) => {
        const first = this.onResponseHooks.length === 0
        this.onResponseHooks.push(web)
        if (renderHook !== undefined && first && this.responseBodyTag !== undefined) {
          this.responseBodyTag.renderJson = renderHook
          this.renderBodyAnchor = web
        }
      },
      enableResponseBodyTagging: () => this.#enableResponseBodyTagging(),
      responseBodyOwners: () => this.#responseBodyOwners,
      renderFailed: (error, request) => {
        if (this.#logger !== undefined) {
          emitRequestErrorLog(
            this.#logger,
            this.#errorLogDetail,
            error,
            { req: request },
            "render-time body hook failed; replies fall back to onResponseBody",
          )
        }
      },
    })
    Object.assign(this, methods)
    return methods
  }

  #enableResponseBodyTagging(): ResponseBodyOwner {
    if (this.responseBodyTag === undefined) {
      this.responseBodyTag = {}
      this.#responseBodyOwners.add(this.responseBodyTag)
      recordResidentTexts()
    }
    return this.responseBodyTag
  }

  #observerMethods(): ResponseObserverMethods {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Checked immediately below before returning.
    const methods = this as Partial<ResponseObserverMethods>
    if (
      typeof methods.onResponseHeaders !== "function" ||
      typeof methods.onResponseBody !== "function" ||
      typeof methods.onResponseRaw !== "function"
    ) {
      throw new TypeError(
        "response observation requires an observer-enabled middleware or responseObserver()",
      )
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: All three observer methods were checked above.
    return methods as ResponseObserverMethods
  }

  /** Declare routes and scoped hooks under a static path prefix. */
  group(prefix: string, build: (group: EdgeServer<Env>) => EdgeServer<Env>): this {
    if (typeof prefix !== "string" || !GROUP_PREFIX.test(prefix)) {
      throw new Error(
        `group() prefix must be a static path like "/api/v1": ${JSON.stringify(prefix)}`,
      )
    }
    const fullPrefix = this.#routePrefix + prefix
    const scope = new EdgeServer<Env>(this.#options)
    scope.#routePrefix = fullPrefix
    scope.#authStages.push(...this.#authStages)
    scope.#derives.push(...this.#derives)
    if (this.#hasDecorations) {
      Object.assign(scope.#decorations, this.#decorations)
      scope.#hasDecorations = true
    }
    scope.#befores.push(...this.#befores)
    scope.#afters.push(...this.#afters)
    scope.#arounds.push(...this.#arounds)
    scope.#errors.push(...this.#errors)
    for (const [name, plugin] of this.#appliedPlugins) {
      if (name !== "nifra:response-observer") scope.#appliedPlugins.set(name, plugin)
    }
    const built = build(scope)
    if (built !== scope) {
      throw new TypeError(
        `group(${JSON.stringify(fullPrefix)}) builder must return its group synchronously`,
      )
    }
    const inScope = underPrefix(fullPrefix)
    for (const entry of scope.#routeList) {
      this.#router.add(entry.method, entry.path, entry)
      this.#routeList.push(entry)
    }
    for (const hook of scope.#onRequestHooks) {
      this.#onRequestHooks.push((req, platform) => (inScope(req) ? hook(req, platform) : undefined))
    }
    if (scope.#staticResponseHeaders !== undefined) {
      const statics = scope.#staticResponseHeaders
      this.onResponseHooks.push((res, req) =>
        inScope(req) ? applyStaticResponseHeaders(res, statics, req) : res,
      )
    }
    for (const hook of scope.onResponseHooks) {
      this.onResponseHooks.push((res, req) => (inScope(req) ? hook(res, req) : res))
    }
    for (const hook of scope.onResponseFinalizedHooks) {
      this.onResponseFinalizedHooks.push((outcome, req) =>
        inScope(req) ? hook(outcome, req) : undefined,
      )
    }
    if (scope.responseBodyTag !== undefined) {
      const owner = this.#enableResponseBodyTagging()
      this.#responseBodyOwners.add(scope.responseBodyTag)
      scope.#responseBodyOwners.add(owner)
    }
    return this
  }

  /** Compose another `EdgeServer`'s routes and hooks into this server. */
  merge(other: EdgeServer<Env>): this {
    for (const entry of other.#routeList) {
      this.#router.add(entry.method, entry.path, entry)
      this.#routeList.push(entry)
    }
    this.#onRequestHooks.push(...other.#onRequestHooks)
    if (other.#staticResponseHeaders !== undefined) {
      this.responseHeaders(other.#staticResponseHeaders.record)
    }
    this.onResponseHooks.push(...other.onResponseHooks)
    this.onResponseFinalizedHooks.push(...other.onResponseFinalizedHooks)
    if (other.responseBodyTag !== undefined) {
      const owner = this.#enableResponseBodyTagging()
      this.#responseBodyOwners.add(other.responseBodyTag)
      other.#responseBodyOwners.add(owner)
    }
    return this
  }

  /** Register a shutdown listener (no-op on serverless runtimes; supports plugins such as `healthcheck()`). */
  onStopping(_fn: () => void): this {
    return this
  }

  /** Low-level route registration used by router plugins such as `healthcheck()` and `openapi()`. */
  register(
    method: Method,
    path: string,
    schema: { readonly body?: StandardSchemaV1<unknown> } | undefined,
    handler: EdgeHandler<string, unknown, Env>,
  ): this {
    return this.#route(method, path, handler, schema?.body, undefined)
  }

  /** Enumerate registered routes in registration order. */
  routes(): readonly EdgeRouteDescriptor[] {
    return this.#routeList.map(({ method, path, bodySchema }) => ({
      method,
      path,
      ...(bodySchema !== undefined && { schema: { body: bodySchema } }),
    }))
  }

  #prefixed(path: string): string {
    if (this.#routePrefix === "") return path
    if (path === "/") return this.#routePrefix
    if (path[0] === "/") return this.#routePrefix + path
    throw new Error(`group(${JSON.stringify(this.#routePrefix)}) path must start with "/": ${path}`)
  }

  #route(
    method: Method,
    path: string,
    handler: EdgeHandler<string, unknown, Env>,
    bodySchema: StandardSchemaV1<unknown> | undefined,
    guardForm: true | undefined,
  ): this {
    const authStages = this.#authStages.length === 0 ? EMPTY_LIST : this.#authStages.slice()
    const derives = this.#derives.length === 0 ? EMPTY_LIST : this.#derives.slice()
    const decorations = this.#hasDecorations ? { ...this.#decorations } : undefined
    const befores = this.#befores.length === 0 ? EMPTY_LIST : this.#befores.slice()
    const afters = this.#afters.length === 0 ? EMPTY_LIST : this.#afters.slice()
    const arounds = this.#arounds.length === 0 ? EMPTY_LIST : this.#arounds.slice()
    const errors = this.#errors.length === 0 ? EMPTY_LIST : this.#errors.slice()
    const hookless =
      authStages.length === 0 &&
      derives.length === 0 &&
      decorations === undefined &&
      befores.length === 0 &&
      afters.length === 0 &&
      arounds.length === 0 &&
      errors.length === 0
    const bare = hookless && bodySchema === undefined && guardForm === undefined
    const fullPath = this.#prefixed(path)
    if (fullPath.indexOf("?") === -1) {
      const entry: RouteEntry<Env> = {
        method,
        path: fullPath,
        bodySchema,
        handler,
        guardForm,
        authStages,
        derives,
        decorations,
        befores,
        afters,
        arounds,
        errors,
        bare,
        hookless,
      }
      this.#router.add(method, fullPath, entry)
      this.#routeList.push(entry)
      return this
    }
    const forms = expandOptionalParams(fullPath)
    for (let i = 0; i < forms.length; i++) {
      const form = forms[i]!
      const entry: RouteEntry<Env> = {
        method,
        path: form,
        bodySchema,
        handler,
        guardForm,
        authStages,
        derives,
        decorations,
        befores,
        afters,
        arounds,
        errors,
        bare,
        hookless,
      }
      this.#router.add(method, form, entry)
      this.#routeList.push(entry)
    }
    return this
  }

  // Body-less verbs: handler only.
  get<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "GET", Out>
  get<const Path extends string>(path: Path, handler: EdgeHandler<Path, unknown, Env>): this {
    return this.#route(
      "GET",
      path,
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
      handler as EdgeHandler<string, unknown, Env>,
      undefined,
      undefined,
    )
  }
  head<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "HEAD", Out>
  head<const Path extends string>(path: Path, handler: EdgeHandler<Path, unknown, Env>): this {
    return this.#route(
      "HEAD",
      path,
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
      handler as EdgeHandler<string, unknown, Env>,
      undefined,
      undefined,
    )
  }
  options<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "OPTIONS", Out>
  options<const Path extends string>(path: Path, handler: EdgeHandler<Path, unknown, Env>): this {
    return this.#route(
      "OPTIONS",
      path,
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
      handler as EdgeHandler<string, unknown, Env>,
      undefined,
      undefined,
    )
  }

  // Body-bearing verbs: `(path, handler)` or `(path, { body }, handler)`, with `c.body` narrowed.
  post<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContext<Path, Body, Env>) => Out,
  ): this & AddRoute<Path, "POST", Out, Input>
  post<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "POST", Out>
  post(
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    return this.#bodyRoute("POST", path, a, b)
  }

  put<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContext<Path, Body, Env>) => Out,
  ): this & AddRoute<Path, "PUT", Out, Input>
  put<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "PUT", Out>
  put(
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    return this.#bodyRoute("PUT", path, a, b)
  }

  patch<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContext<Path, Body, Env>) => Out,
  ): this & AddRoute<Path, "PATCH", Out, Input>
  patch<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "PATCH", Out>
  patch(
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    return this.#bodyRoute("PATCH", path, a, b)
  }

  delete<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContext<Path, Body, Env>) => Out,
  ): this & AddRoute<Path, "DELETE", Out, Input>
  delete<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "DELETE", Out>
  delete(
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    return this.#bodyRoute("DELETE", path, a, b)
  }

  #bodyRoute(
    method: Method,
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    if (typeof a === "function") return this.#route(method, path, a, undefined, true)
    if (b === undefined) throw new TypeError("route handler is required")
    return this.#route(method, path, b, a.body, undefined)
  }

  #wrapResponse(response: Response | ResponseResult, request?: Request): Response {
    const web = render(response)
    return this.#staticResponseHeaders === undefined
      ? web
      : applyStaticResponseHeaders(web, this.#staticResponseHeaders, request)
  }

  #finalizeValue(out: unknown, set: CtxSet, request: Request): Response {
    if (
      set === EMPTY_RESPONSE_CONTROLS &&
      this.responseBodyTag === undefined &&
      this.#staticResponseHeaders === undefined
    ) {
      if (out instanceof Response) return out
      if (isResponseResult(out)) return renderResult(out)
      return out === undefined ? new Response(null, { status: 204 }) : jsonResponse(out)
    }
    return toResponse(
      out,
      set,
      this.responseBodyTag,
      this.#staticResponseHeaders,
      this.onResponseHooks.length > 0 ? request : undefined,
      this.onResponseHooks.length === 0,
    )
  }

  #finish(response: Response, request: Request): MaybePromise<Response> {
    if (this.onResponseHooks.length === 0 && this.onResponseFinalizedHooks.length === 0) {
      return response
    }
    return applyOnResponseAndFinalize(this, response, request)
  }

  async #handleError(
    err: unknown,
    ctx: EdgeContext<string, unknown, Env>,
    set: CtxSet,
    errors: readonly RawEdgeError[],
    request: Request,
    fallback?: () => Response,
  ): Promise<Response> {
    if (err instanceof Response || isResponseResult(err)) {
      return this.#wrapResponse(err, request)
    }
    for (const hook of errors) {
      try {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Error hooks receive the erased EdgeContext of this server.
        const handled = await hook(err, ctx as EdgeContext)
        if (handled !== undefined) return this.#finalizeValue(handled, set, request)
      } catch (hookErr) {
        if (hookErr instanceof Response || isResponseResult(hookErr)) {
          return this.#wrapResponse(hookErr, request)
        }
      }
    }
    if (this.#logger !== undefined) {
      emitRequestErrorLog(this.#logger, this.#errorLogDetail, err, { req: request })
    }
    return fallback !== undefined
      ? this.#wrapResponse(fallback(), request)
      : this.#wrapResponse(plainError(500, "internal_error"), request)
  }

  #bareFail(err: unknown, request: Request): Response {
    if (err instanceof Response || isResponseResult(err)) {
      return this.#wrapResponse(err, request)
    }
    if (this.#logger !== undefined) {
      emitRequestErrorLog(this.#logger, this.#errorLogDetail, err, { req: request })
    }
    return this.#wrapResponse(plainError(500, "internal_error"), request)
  }

  #finalizeBare(out: unknown, ctx: FastEdgeContext<Env>, request: Request): Response {
    try {
      return this.#finalizeValue(out, ctx.rawSet(), request)
    } catch (err) {
      return this.#bareFail(err, request)
    }
  }

  #finishBare(out: unknown, ctx: FastEdgeContext<Env>, request: Request): MaybePromise<Response> {
    return this.#finish(this.#finalizeBare(out, ctx, request), request)
  }

  #runHookless(
    request: Request,
    params: Record<string, string>,
    entry: RouteEntry<Env>,
    body: unknown,
    cap: boolean,
    platform: Platform<Env> | undefined,
  ): MaybePromise<Response> {
    const ctx = new FastEdgeContext(request, params, body, cap, this.#maxBodyBytes, platform)
    let out: unknown
    try {
      out = entry.handler(ctx)
    } catch (err) {
      return this.#finish(this.#bareFail(err, request), request)
    }
    if (out instanceof Promise) {
      return out.then(
        (value) => this.#finishBare(value, ctx, request),
        (err) => this.#finish(this.#bareFail(err, request), request),
      )
    }
    return this.#finishBare(out, ctx, request)
  }

  #dispatchMatched(
    current: Request,
    pathname: string,
    params: Record<string, string>,
    entry: RouteEntry<Env>,
    platform: Platform<Env> | undefined,
  ): MaybePromise<Response> {
    if (entry.bare) {
      return this.#runHookless(current, params, entry, undefined, true, platform)
    }
    if (entry.hookless) {
      if (entry.bodySchema === undefined) {
        if (entry.guardForm && crossSiteFormRefused(current, this.#formOrigins)) {
          return this.#finish(
            this.#wrapResponse(plainError(403, "forbidden_origin"), current),
            current,
          )
        }
        return this.#runHookless(current, params, entry, undefined, true, platform)
      }
      const schema = entry.bodySchema
      const handled = readBodyFramed<Response>(
        current,
        this.#maxBodyBytes,
        this.#protoPoisoning,
        (parsed) => {
          let validated: MaybePromise<StandardResult<unknown>>
          try {
            validated = schema["~standard"].validate(parsed)
          } catch (err) {
            return this.#bareFail(err, current)
          }
          const finishValidated = (result: StandardResult<unknown>): MaybePromise<Response> => {
            if (result.issues !== undefined || result.value === undefined) {
              return this.#wrapResponse(plainValidationError(result.issues ?? []), current)
            }
            const ctx = new FastEdgeContext(
              current,
              params,
              result.value,
              false,
              this.#maxBodyBytes,
              platform,
            )
            let out: unknown
            try {
              out = entry.handler(ctx)
            } catch (err) {
              return this.#bareFail(err, current)
            }
            if (out instanceof Promise) {
              return out.then(
                (value) => this.#finalizeBare(value, ctx, current),
                (err) => this.#bareFail(err, current),
              )
            }
            return this.#finalizeBare(out, ctx, current)
          }
          return validated instanceof Promise
            ? validated.then(finishValidated, (err) => this.#bareFail(err, current))
            : finishValidated(validated)
        },
        (r) => this.#wrapResponse(r, current),
        () => this.#wrapResponse(plainError(400, "invalid_json"), current),
        schema,
        this.#formOrigins,
      )
      return this.onResponseHooks.length === 0 && this.onResponseFinalizedHooks.length === 0
        ? handled
        : handled.then((res) => this.#finish(res, current))
    }
    return this.#dispatchLifecycle(current, pathname, params, entry, platform)
  }

  #dispatchRequest(current: Request, platform: Platform<Env> | undefined): MaybePromise<Response> {
    const pathname = slicePathname(current.url)
    const match = this.#router.find(current.method, pathname)
    if (!match.found) {
      if (match.reason === "method-not-allowed") {
        return this.#finish(
          this.#wrapResponse(
            plainError(405, "method_not_allowed", { allow: match.allowed.join(", ") }),
            current,
          ),
          current,
        )
      }
      if (this.#notFound === undefined) {
        return this.#finish(this.#wrapResponse(plainError(404, "not_found"), current), current)
      }
      const missing = this.#notFound(current, pathname)
      return missing instanceof Promise
        ? missing.then((res) => this.#finish(this.#wrapResponse(res, current), current))
        : this.#finish(this.#wrapResponse(missing, current), current)
    }
    const params = match.params === EMPTY_PARAMS ? match.params : decodeRouteParams(match.params)
    if (params === null) {
      return this.#finish(this.#wrapResponse(plainError(400, "malformed_path"), current), current)
    }
    return this.#dispatchMatched(current, pathname, params, match.payload, platform)
  }

  async #fetchWithOnRequest(request: Request, platform?: Platform<Env>): Promise<Response> {
    let current = request
    for (const hook of this.#onRequestHooks) {
      let outcome: OnRequestResult
      try {
        outcome = await hook(current, platform)
      } catch (err) {
        const emptyCtx = new FastEdgeContext(
          current,
          {},
          undefined,
          false,
          this.#maxBodyBytes,
          platform,
        )
        const res = await this.#handleError(err, emptyCtx, emptyCtx.rawSet(), this.#errors, current)
        return this.#finish(res, current)
      }
      if (outcome instanceof Request) {
        current = outcome
        continue
      }
      if (outcome !== undefined) {
        return this.#finish(this.#wrapResponse(outcome, current), current)
      }
    }
    return this.#dispatchRequest(current, platform)
  }

  async #dispatchLifecycle(
    current: Request,
    pathname: string,
    params: Record<string, string>,
    entry: RouteEntry<Env>,
    platform: Platform<Env> | undefined,
  ): Promise<Response> {
    let principal: unknown

    // Dedicated authentication stages run BEFORE body parsing or validation.
    if (entry.authStages.length > 0) {
      const search = searchOf(current.url)
      const authInput: AuthenticationInput<Env> = {
        method: current.method,
        pathname,
        headers: authHeadersView(current.headers),
        params,
        search,
        query: Object.freeze(queryObjectOf(search)),
        request: current,
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Platform env matches the server's Env type parameter when provided by the serving adapter.
        env: platform?.env as Env,
        clientIp: platform?.clientIp,
        signal: current.signal,
      }
      for (const stage of entry.authStages) {
        try {
          const result = await stage.run(authInput)
          if (result !== null && typeof result === "object" && result.kind === "authenticated") {
            principal = result.principal
            markAuthenticatedRequest(current)
            continue
          }
          if (result !== null && typeof result === "object" && result.kind === "rejected") {
            const rejectedResponse =
              result.response !== undefined
                ? this.#wrapResponse(result.response, current)
                : this.#wrapResponse(
                    plainError(
                      result.reason === "forbidden"
                        ? 403
                        : result.reason === "unavailable"
                          ? 503
                          : 401,
                      result.reason ?? "unauthenticated",
                    ),
                    current,
                  )
            return this.#finish(rejectedResponse, current)
          }
          throw new Error(`authenticate(${stage.id}): invalid stage result`)
        } catch (err) {
          const authCtx = new FastEdgeContext(
            current,
            params,
            undefined,
            false,
            this.#maxBodyBytes,
            platform,
          )
          const res = await this.#handleError(
            err,
            authCtx,
            authCtx.rawSet(),
            entry.errors,
            current,
            () => render(plainError(503, "auth_unavailable")),
          )
          return this.#finish(res, current)
        }
      }
    }

    const runRoute = async (body: unknown, cap: boolean): Promise<Response> => {
      const ctx = new FastEdgeContext(
        current,
        params,
        body,
        cap,
        this.#maxBodyBytes,
        platform,
        principal,
      )
      if (entry.decorations !== undefined) Object.assign(ctx, entry.decorations)

      const executeCore = async (): Promise<Response> => {
        for (const derive of entry.derives) {
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Derive hooks receive the erased EdgeContext.
          const derived = await derive(ctx as EdgeContext)
          if (derived instanceof Response || isResponseResult(derived)) {
            return this.#finalizeValue(derived, ctx.rawSet(), current)
          }
          if (derived !== null && typeof derived === "object") {
            Object.assign(ctx, derived)
          }
        }
        for (const before of entry.befores) {
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Before hooks receive the erased EdgeContext.
          const early = await before(ctx as EdgeContext)
          if (early !== undefined) return this.#finalizeValue(early, ctx.rawSet(), current)
        }
        let out = await entry.handler(ctx)
        for (const after of entry.afters) {
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: After hooks receive the erased EdgeContext.
          out = await after(out, ctx as EdgeContext)
        }
        return this.#finalizeValue(out, ctx.rawSet(), current)
      }

      try {
        if (entry.arounds.length === 0) return await executeCore()
        const runAround = (index: number): MaybePromise<unknown> => {
          if (index >= entry.arounds.length) return executeCore()
          let called = false
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Around hooks receive the erased EdgeContext.
          return entry.arounds[index]!(ctx as EdgeContext, () => {
            if (called) throw new Error("around next() called multiple times")
            called = true
            return runAround(index + 1)
          })
        }
        const wrapped = await runAround(0)
        return wrapped instanceof Response
          ? wrapped
          : this.#finalizeValue(wrapped, ctx.rawSet(), current)
      } catch (err) {
        return this.#handleError(err, ctx, ctx.rawSet(), entry.errors, current)
      }
    }

    let response: Response
    if (entry.bodySchema === undefined) {
      response =
        entry.guardForm && crossSiteFormRefused(current, this.#formOrigins)
          ? this.#wrapResponse(plainError(403, "forbidden_origin"), current)
          : await runRoute(undefined, true)
    } else {
      const schema = entry.bodySchema
      response = await readBodyFramed<Response>(
        current,
        this.#maxBodyBytes,
        this.#protoPoisoning,
        async (parsed) => {
          let result: StandardResult<unknown>
          try {
            result = await schema["~standard"].validate(parsed)
          } catch (err) {
            const emptyCtx = new FastEdgeContext(
              current,
              params,
              undefined,
              false,
              this.#maxBodyBytes,
              platform,
            )
            return this.#handleError(err, emptyCtx, emptyCtx.rawSet(), entry.errors, current)
          }
          if (result.issues !== undefined || result.value === undefined) {
            return this.#wrapResponse(plainValidationError(result.issues ?? []), current)
          }
          return runRoute(result.value, false)
        },
        (r) => this.#wrapResponse(r, current),
        () => this.#wrapResponse(plainError(400, "invalid_json"), current),
        schema,
        this.#formOrigins,
      )
    }

    return this.#finish(response, current)
  }

  /** The fetch handler. Not bound - use {@link toFetchHandler} (re-exported) or wrap it yourself. */
  fetch = (request: Request, platform?: Platform<Env>): MaybePromise<Response> => {
    if (this.#onRequestHooks.length === 0) return this.#dispatchRequest(request, platform)
    return this.#fetchWithOnRequest(request, platform)
  }
}

/**
 * Answer requests no route matched with a handler of your own: `server({ notFound: notFound(handler) })`.
 */
export function notFound(handler: NotFoundHandler): EdgeNotFound {
  if (typeof handler !== "function") throw new TypeError("notFound() needs a handler function")
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: brands the validated notFound adapter for server({ notFound }).
  return ((request: Request, pathname: string) =>
    answerNotFound(
      handler,
      notFoundInput(request, pathname, undefined),
      render,
      failed,
    )) as EdgeNotFound
}

/** A thrown `Response` is an early exit; any other failure is the flat 500, as on core. */
const failed = (): Response => render(plainError(500, "internal_error"))

/** Create a compact, middleware-capable edge server. */
export function server<Env = unknown>(options?: EdgeOptions): EdgeServer<Env> {
  return new EdgeServer<Env>(options)
}

export type {
  ErrorLogDetail,
  Logger,
  Method,
  NotFoundHandler,
  NotFoundInput,
  Params,
  Platform,
  QueryValue,
  ResponseFinalization,
  StandardSchemaV1,
}
export { toFetchHandler }
