import type { RequestBudget } from "../../budget.ts"
import type { StandardSchemaV1 } from "../../schema/standard.ts"
import type { AuthenticationStage } from "../../server/auth.ts"
import { UNLIMITED_BODY_BYTES } from "../../server/body.ts"
import type { Platform, RouteSchema } from "../../server/context.ts"
import type { NifraFeatureVersion } from "../../server/feature-version.ts"
import { declaredHeaderNames } from "../../server/headers.ts"
import type { ResolvedIdempotency } from "../../server/idempotency-lane/resolved.ts"
import type { ResolvedEffectLedger } from "../../server/ledger-types.ts"
import type { Registry } from "../../server/registry.ts"
import type { CtxSet, MaybePromise, RawContext, RequestSource } from "../../server/request-types.ts"
import type {
  ResponseContractDefinition,
  ResponseContractRuntime,
} from "../../server/response-contract-lane/types.ts"
import type { HandlerResult, ResponseResult } from "../../server/runtime-core.ts"
import type { StaticResponseDefinition } from "../../server/static-response.ts"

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
