import { type AuthenticationStage, markAuthenticatedRequest } from "@nifrajs/kit/auth"
import type { RequestBudget } from "@nifrajs/kit/budget"
import { UNLIMITED_BODY_BYTES } from "@nifrajs/kit/server/body"
import { declaredHeaderNames } from "@nifrajs/kit/server/headers"
import { pathnameOf } from "@nifrajs/kit/server/http"
import { queryObjectOf } from "@nifrajs/kit/server/query"
import { toResponse } from "@nifrajs/kit/server/respond"
import {
  CONTEXT_SEARCH,
  EMPTY_RESPONSE_CONTROLS,
  type HandlerResult,
  isResponseResult,
  type ResponseResult,
  requestOf,
  status,
} from "@nifrajs/kit/server/runtime-core"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { Platform, RouteSchema } from "../../server/context.ts"
import type { StaticResponseDefinition } from "../../server/declarative-routes.ts"
import type { NifraFeatureVersion } from "../../server/feature-version.ts"
import type { ResolvedIdempotency } from "../../server/idempotency-lane/resolved.ts"
import type { ResolvedEffectLedger } from "../../server/ledger-types.ts"
import type { Logger } from "../../server/logger.ts"
import type { Registry } from "../../server/registry.ts"
import type { CtxSet, MaybePromise, RawContext, RequestSource } from "../../server/request-types.ts"
import type {
  ResponseContractDefinition,
  ResponseContractRuntime,
} from "../../server/response-contract-lane/types.ts"
import {
  type Finalize,
  type ProgramResult,
  type RouteProgramRuntime,
  responseSet,
  runFastAuthenticatedHandler,
  runIdempotencyGate,
  runSync,
  validateStages,
} from "../route-program.ts"

function authHeadersOf(source: RequestSource): import("@nifrajs/kit/auth").AuthHeaders {
  return Object.freeze({
    get: (name: string) => source.headers.get(name),
    has: (name: string) => source.headers.has(name),
    forEach: (callback: (value: string, name: string) => void) => {
      source.headers.forEach(callback)
    },
  })
}

/** A fresh parse of `search`, frozen with its arrays, so a stage never holds what validation reads. */
function frozenQueryOf(search: string): Readonly<Record<string, string | readonly string[]>> {
  const query = queryObjectOf(search)
  for (const key in query) {
    const value = query[key]
    if (Array.isArray(value)) Object.freeze(value)
  }
  return Object.freeze(query)
}

export function authenticationInputOf(
  source: RequestSource,
  ctx: RawContext,
): import("@nifrajs/kit/auth").AuthenticationInput<unknown> {
  let query: Readonly<Record<string, string | readonly string[]>> | undefined
  // Accessors, so a stage that reads neither the query nor the request costs nothing for them; the
  // search is the context's own, the one `c.query` and its validation parse.
  return Object.freeze({
    method: source.method,
    pathname: pathnameOf(source.url),
    headers: authHeadersOf(source),
    params: Object.freeze({ ...ctx.params }),
    get search() {
      return ctx[CONTEXT_SEARCH]
    },
    get query() {
      query ??= frozenQueryOf(ctx[CONTEXT_SEARCH])
      return query
    },
    get request() {
      return ctx.req
    },
    env: ctx.env,
    clientIp: ctx.clientIp,
    signal: ctx.signal,
  })
}

/**
 * Run the `authenticate()` stages a mount was registered after, in order, against the request the
 * mount would receive: `undefined` once each one authenticated, else the response that refuses it. A
 * stage that throws or decides nothing valid answers 503, and its cause goes to `logger`, as a route
 * error no hook answers does.
 */
export function authenticateMount(
  stages: readonly RawAuthStage[],
  request: Request,
  platform: { readonly env?: unknown; readonly clientIp?: string | undefined } | undefined,
  logger: Logger,
): MaybePromise<Response | undefined> {
  let query: Readonly<Record<string, string | readonly string[]>> | undefined
  const search = (() => {
    const at = request.url.indexOf("?")
    return at === -1 ? "" : request.url.slice(at)
  })()
  const input = Object.freeze({
    method: request.method,
    pathname: pathnameOf(request.url),
    headers: authHeadersOf(request),
    params: Object.freeze({}),
    search,
    get query() {
      query ??= frozenQueryOf(search)
      return query
    },
    request,
    env: platform?.env,
    clientIp: platform?.clientIp,
    signal: request.signal,
  })
  const unavailable = (error: unknown): Response => {
    logger.error("authenticate() stage failed before a mount", {
      method: request.method,
      path: input.pathname,
      error: error instanceof Error ? error.message : String(error),
    })
    return toResponse(defaultAuthenticationResponse("unavailable"), EMPTY_RESPONSE_CONTROLS)
  }
  const decide = (
    index: number,
    result: import("@nifrajs/kit/auth").AuthenticationResult<unknown>,
  ): MaybePromise<Response | undefined> => {
    if (!isAuthenticationDecision(result)) {
      const id = stages[index]?.id
      return unavailable(new TypeError(`authenticate() stage "${id}" returned an invalid decision`))
    }
    if (result.kind === "rejected") {
      const refusal = result.response ?? defaultAuthenticationResponse(result.reason)
      return refusal instanceof Response ? refusal : toResponse(refusal, EMPTY_RESPONSE_CONTROLS)
    }
    markAuthenticatedRequest(request)
    return run(index + 1)
  }
  const run = (index: number): MaybePromise<Response | undefined> => {
    const stage = stages[index]
    if (stage === undefined) return undefined
    let outcome: MaybePromise<import("@nifrajs/kit/auth").AuthenticationResult<unknown>>
    try {
      outcome = stage.run(input)
    } catch (error) {
      return unavailable(error)
    }
    return outcome instanceof Promise
      ? outcome.then((settled) => decide(index, settled), unavailable)
      : decide(index, outcome)
  }
  return run(0)
}

export function defaultAuthenticationResponse(
  reason: import("@nifrajs/kit/auth").AuthenticationFailureReason | undefined,
): ResponseResult {
  if (reason === "forbidden") return status(403, { ok: false, error: "forbidden" })
  if (reason === "unavailable") return status(503, { ok: false, error: "auth_unavailable" })
  return status(401, { ok: false, error: "unauthorized" })
}

/** Whether a stage returned a decision it may: a rejection with a known reason and a response, if
 * any, that answers; or a principal. */
export function isAuthenticationDecision(
  result: import("@nifrajs/kit/auth").AuthenticationResult<unknown>,
): boolean {
  return (
    result !== null &&
    typeof result === "object" &&
    (result.kind === "rejected"
      ? validAuthenticationFailureReason(result.reason) &&
        (result.response === undefined ||
          result.response instanceof Response ||
          isResponseResult(result.response))
      : result.kind === "authenticated" &&
        result.principal !== null &&
        result.principal !== undefined)
  )
}

function validAuthenticationFailureReason(
  value: unknown,
): value is import("@nifrajs/kit/auth").AuthenticationFailureReason | undefined {
  return (
    value === undefined ||
    value === "unauthenticated" ||
    value === "forbidden" ||
    value === "unavailable"
  )
}

/** A failed stage still answers 503, but its cause takes the handler-error path (onError, else the
 * logger) instead of vanishing. */
function failAuthentication<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  error: unknown,
): ProgramResult<T> {
  return host.handleProgramError(entry, error, ctx, finalize, wrapResponse, () =>
    finalize(defaultAuthenticationResponse("unavailable"), responseSet(ctx), ctx),
  )
}

export function runAuthenticationStages<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  start = 0,
  validationComplete = false,
): ProgramResult<T> {
  if (start >= program.authStages.length) {
    // Auth-first: the idempotency gate buffers the body, so it waits for every stage to pass. It
    // resumes on an entry without the gate, so the program does not meet it twice.
    if (entry.idempotent !== undefined && !validationComplete) {
      return runIdempotencyGate(host, entry, ctx, finalize, wrapResponse, (e, p) =>
        runAuthenticationStages(
          host,
          e,
          p,
          source,
          ctx,
          finalize,
          wrapResponse,
          p.authStages.length,
        ),
      )
    }
    if (program.authFastLane) {
      const validationIndex = validationComplete ? program.validationStages.length : 0
      return validateStages(
        host,
        entry,
        program,
        source,
        ctx,
        finalize,
        wrapResponse,
        runFastAuthenticatedHandler,
        validationIndex,
      )
    }
    return validationComplete
      ? runSync(
          host,
          entry,
          program,
          source,
          ctx,
          finalize,
          wrapResponse,
          program.validationStages.length,
          undefined,
        )
      : runValidatedProgram(host, entry, program, source, ctx, finalize, wrapResponse)
  }
  const input = authenticationInputOf(source, ctx)
  const stage = program.authStages[start]!
  let outcome: MaybePromise<import("@nifrajs/kit/auth").AuthenticationResult<unknown>>
  try {
    outcome = stage.run(input)
  } catch (error) {
    return failAuthentication(host, entry, ctx, finalize, wrapResponse, error)
  }
  if (outcome instanceof Promise) {
    return outcome.then(
      (settled) => {
        // The rest of the program runs inside this callback: a derive or handler that throws
        // synchronously would otherwise reject the request instead of reaching onError.
        try {
          return finishAuthentication(
            host,
            entry,
            program,
            source,
            ctx,
            finalize,
            wrapResponse,
            settled,
            start + 1,
            validationComplete,
          )
        } catch (error) {
          return host.handleProgramError(entry, error, ctx, finalize, wrapResponse)
        }
      },
      (error) => failAuthentication(host, entry, ctx, finalize, wrapResponse, error),
    )
  }
  return finishAuthentication(
    host,
    entry,
    program,
    source,
    ctx,
    finalize,
    wrapResponse,
    outcome,
    start + 1,
    validationComplete,
  )
}

function finishAuthentication<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  result: import("@nifrajs/kit/auth").AuthenticationResult<unknown>,
  next: number,
  validationComplete = false,
): ProgramResult<T> {
  if (!isAuthenticationDecision(result)) {
    const id = program.authStages[next - 1]!.id
    const error = new TypeError(`authenticate() stage "${id}" returned an invalid decision`)
    return failAuthentication(host, entry, ctx, finalize, wrapResponse, error)
  }
  if (result.kind === "rejected") {
    const response = result.response ?? defaultAuthenticationResponse(result.reason)
    return finalize(response, responseSet(ctx), ctx)
  }
  Object.defineProperty(ctx, "principal", {
    value: result.principal,
    enumerable: true,
    configurable: true,
    writable: false,
  })
  markAuthenticatedRequest(requestOf(source))
  return runAuthenticationStages(
    host,
    entry,
    program,
    source,
    ctx,
    finalize,
    wrapResponse,
    next,
    validationComplete,
  )
}
function runValidatedProgram<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
): ProgramResult<T> {
  if (program.hasDecorations) Object.assign(ctx, program.decorations)
  return runSync(host, entry, program, source, ctx, finalize, wrapResponse, 0, undefined)
}

/** Adapt a response that has already been rendered. */
export type WrapResponse<T> = (response: Response | ResponseResult) => T

export type InternalHandler = (ctx: RawContext) => MaybePromise<HandlerResult>

/** A `derive` computes per-request context extensions; stored path-erased. */
export type RawDerive = (ctx: RawContext) => MaybePromise<object>
/** A route-scoped authentication provider, stored path-erased after registration. */
export type RawAuthStage = AuthenticationStage<unknown, unknown>
export type RawBeforeHandle = (ctx: RawContext) => MaybePromise<unknown>
export type RawAfterHandle = (result: unknown, ctx: RawContext) => MaybePromise<unknown>
export type RawErrorHandler = (error: unknown, ctx: RawContext) => MaybePromise<unknown>
export type RawAround = <T>(ctx: RawContext, next: () => MaybePromise<T>) => MaybePromise<T>

export type RouteExecutionRunner = <T, _R extends Registry, _Ctx>(
  runtime: { readonly __nifraCoreVersion: NifraFeatureVersion },
  entry: RouteEntry,
  source: RequestSource,
  params: Record<string, string>,
  search: string | undefined,
  signal: AbortSignal,
  budget: RequestBudget,
  platform: Platform | undefined,
  nativeContext: boolean,
  finalize: (result: unknown, set: CtxSet) => T,
  wrapResponse: WrapResponse<T>,
) => MaybePromise<T>

export type ContextRouteRunner = <T, _R extends Registry, _Ctx>(
  runtime: { readonly __nifraCoreVersion: NifraFeatureVersion },
  entry: RouteEntry,
  source: RequestSource,
  ctx: RawContext,
  finalize: (result: unknown, set: CtxSet) => T,
  wrapResponse: WrapResponse<T>,
) => MaybePromise<T>

/** Registration-compiled route behavior. Every adapter invokes the same runner; the optional fused
 * renderer is only a response-format specialization of that same selected route semantics. */
export interface RouteExecutionPlan {
  readonly run: RouteExecutionRunner
  readonly fusedWeb: FusedWebRunner | undefined
  readonly fusedBody: FusedBodyRunner | undefined
  /** Which builder produced {@link fusedWeb} - a merge rebinds the closure to the executing server
   * and must rebuild it with the SAME semantics (a query- or input-fused route rebuilt as bare would
   * skip its validation). `undefined` iff `fusedWeb` is. */
  readonly fusedLane: "bare" | "body" | "query" | "inputs" | "hooks" | undefined
}

export interface RouteEntry {
  readonly handler: InternalHandler
  readonly staticResponse: StaticResponseDefinition | undefined
  readonly schema: RouteSchema | undefined
  /**
   * Effective transport body cap, already resolved at registration: the route's own
   * `schema.bodyLimit` when it declared one, the server's `maxBodyBytes` otherwise. `undefined` is
   * an explicit streaming/upload exemption (`bodyLimit: "unlimited"`) and means NO cap - readers
   * must fall back to {@link UNLIMITED_BODY_BYTES}, never to the server default, which would be a
   * tighter bound than the route asked for.
   */
  readonly bodyLimit: number | undefined
  /** Resolved idempotency config; `undefined` = off (the dedupe lane is never entered). */
  readonly idempotent: ResolvedIdempotency | undefined
  /** Resolved effect-ledger wiring; `undefined` = off (no per-request ledger, no settle step). */
  readonly ledgered: ResolvedEffectLedger | undefined
  /** The installed response-contract runtime paired with this route's declared schema, resolved once
   * at registration; `undefined` = not checked (the default, and the only state in which the route can
   * still take the fused/native lanes). */
  readonly responseContract:
    | {
        readonly runtime: ResponseContractRuntime
        readonly definition: ResponseContractDefinition
      }
    | undefined
  /** Per-request context extensions captured at registration (order-scoped). */
  readonly derives: ReadonlyArray<RawDerive>
  /** Dedicated auth stages run before validation; ordinary derives keep their existing order. */
  readonly authStages: ReadonlyArray<RawAuthStage>
  /** Static context extensions captured at registration. */
  readonly decorations: Record<PropertyKey, unknown>
  /** Whether {@link decorations} has any keys - precomputed so the hot path skips a no-op
   * `Object.assign` on the (common) no-decoration route. */
  readonly hasDecorations: boolean
  /** Lifecycle hooks captured at registration (order-scoped). */
  readonly beforeHandle: ReadonlyArray<RawBeforeHandle>
  readonly afterHandle: ReadonlyArray<RawAfterHandle>
  readonly onError: ReadonlyArray<RawErrorHandler>
  /** Registration-specialized hook shape: a route whose only lifecycle steps are derive, before and after hooks. */
  readonly lifecycleHookLane: "hooks" | undefined
  /** An unsafe method with no body schema: no lane reads a body to refuse a cross-site form, so the
   * dispatchers refuse it before the lanes run. */
  readonly formOriginGuard: boolean
  /** Wraps the matched route lifecycle. Empty for the common no-around path. */
  readonly around: ReadonlyArray<RawAround>
  /** The single immutable execution decision consumed by portable, Node-direct, and Bun-native paths. */
  readonly execution: RouteExecutionPlan
  /** One immutable general lifecycle program compiled at registration. */
  readonly program: RouteProgram
}

/** The fused Web lane: same inputs `routeAndRun` would hand the generic path, a `Response` out. */
export type FusedWebRunner = (
  source: RequestSource,
  params: Record<string, string>,
  search: string | undefined,
  signal: AbortSignal,
  budget: RequestBudget,
  platform: Platform | undefined,
  nativeContext: boolean,
) => MaybePromise<Response>

/** Registration-compiled body lane. The finalizer receives the live context so Web can preserve lazy
 * response controls while Node can emit its native outcome directly. */
export type FusedBodyRunner = <T>(
  source: RequestSource,
  params: Record<string, string>,
  search: string | undefined,
  signal: AbortSignal,
  budget: RequestBudget,
  platform: Platform | undefined,
  nativeContext: boolean,
  finalize: (result: unknown, set: CtxSet, ctx: RawContext) => T,
  wrapResponse: WrapResponse<T>,
) => MaybePromise<T>

export type ProgramValidationKind = "headers" | "cookies" | "params" | "body" | "query"

export type RouteProgramStage =
  | {
      readonly kind: ProgramValidationKind
      readonly schema: StandardSchemaV1
      /** Headers only: the names a closed schema validates, read case-insensitively. */
      readonly names?: readonly string[] | undefined
    }
  | { readonly kind: "derive"; readonly run: RawDerive }
  | { readonly kind: "before"; readonly run: RawBeforeHandle }
  | { readonly kind: "handler"; readonly run: InternalHandler }
  | { readonly kind: "after"; readonly run: RawAfterHandle }

/** The complete registration-time lifecycle, in semantic execution order. */
export interface RouteProgram {
  readonly stages: readonly RouteProgramStage[]
  readonly validationOrder: "validate-before-auth" | "auth-before-validation"
  readonly authBeforeValidation: boolean
  readonly authStages: readonly RawAuthStage[]
  /** Protected route fast lane: auth plus validation/handler, with no general lifecycle hooks. */
  readonly authFastLane: boolean
  readonly validationStages: readonly Extract<RouteProgramStage, { kind: ProgramValidationKind }>[]
  readonly derives: readonly RawDerive[]
  readonly beforeHandle: readonly RawBeforeHandle[]
  readonly afterHandle: readonly RawAfterHandle[]
  readonly onError: readonly RawErrorHandler[]
  readonly handler: InternalHandler
  readonly decorations: Record<PropertyKey, unknown>
  readonly hasDecorations: boolean
  readonly bodySchema: StandardSchemaV1 | undefined
  readonly bodyLimit: RouteEntry["bodyLimit"]
  readonly responseContract: RouteEntry["responseContract"]
}

export interface RouteProgramInput {
  readonly schema: RouteEntry["schema"]
  readonly handler: InternalHandler
  readonly derives: readonly RawDerive[]
  readonly authStages?: readonly RawAuthStage[]
  readonly beforeHandle: readonly RawBeforeHandle[]
  readonly afterHandle: readonly RawAfterHandle[]
  readonly onError: readonly RawErrorHandler[]
  readonly decorations: Record<PropertyKey, unknown>
  readonly hasDecorations: boolean
  readonly bodySchema: StandardSchemaV1 | undefined
  readonly bodyLimit: RouteEntry["bodyLimit"]
  readonly responseContract: RouteEntry["responseContract"]
}

/** Build the immutable stage sequence once, while the server is still configurable. */
export function compileRouteProgram(input: RouteProgramInput): RouteProgram {
  const stages: RouteProgramStage[] = []
  const validationStages: Extract<RouteProgramStage, { kind: ProgramValidationKind }>[] = []
  const schema = input.schema
  const authStages = input.authStages ?? []
  const authBeforeValidation =
    authStages.length > 0
      ? schema?.validationOrder !== "validate-before-auth"
      : schema?.validationOrder === "auth-before-validation"
  for (const kind of ["headers", "cookies", "params", "body", "query"] as const) {
    const validator = schema?.[kind]
    if (validator !== undefined) {
      const names = kind === "headers" ? declaredHeaderNames(validator) : undefined
      const stage = { kind, schema: validator, names }
      stages.push(stage)
      validationStages.push(stage)
    }
  }
  for (const derive of input.derives) stages.push({ kind: "derive", run: derive })
  for (const before of input.beforeHandle) stages.push({ kind: "before", run: before })
  stages.push({ kind: "handler", run: input.handler })
  for (const after of input.afterHandle) stages.push({ kind: "after", run: after })

  return Object.freeze({
    stages: Object.freeze(stages),
    validationOrder: authBeforeValidation ? "auth-before-validation" : "validate-before-auth",
    authBeforeValidation,
    authStages: Object.freeze([...authStages]),
    authFastLane:
      authStages.length > 0 &&
      input.derives.length === 0 &&
      input.beforeHandle.length === 0 &&
      input.afterHandle.length === 0,
    validationStages: Object.freeze(validationStages),
    derives: Object.freeze([...input.derives]),
    beforeHandle: Object.freeze([...input.beforeHandle]),
    afterHandle: Object.freeze([...input.afterHandle]),
    onError: Object.freeze([...input.onError]),
    handler: input.handler,
    decorations: Object.freeze({ ...input.decorations }),
    hasDecorations: input.hasDecorations,
    bodySchema: input.bodySchema,
    bodyLimit: input.bodyLimit,
    responseContract: input.responseContract,
  })
}
