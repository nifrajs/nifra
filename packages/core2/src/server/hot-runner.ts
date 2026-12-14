import { isAuthenticatedRequest, markAuthenticatedRequest } from "@nifrajs/kit/auth"
import {
  admitDeadline,
  createRequestBudget,
  NIFRA_DEADLINE_HEADER,
  type RequestBudget,
} from "@nifrajs/kit/budget"
import { decodeRouteParams } from "@nifrajs/kit/pattern"
import { EMPTY_PARAMS } from "@nifrajs/kit/router/router"
import { renderBareError } from "@nifrajs/kit/server/bare-error-lane"
import { markTransportCap } from "@nifrajs/kit/server/body"
import { NIFRA_PLATFORM_CLIENT_IP_DERIVED, resolveClientIp } from "@nifrajs/kit/server/client-ip"
import { declaredHeaderNames, declaredHeaders, headerObjectOf } from "@nifrajs/kit/server/headers"
import { isRoutableMethod, plainError } from "@nifrajs/kit/server/http"
import { queryObjectOf } from "@nifrajs/kit/server/query"
import { fusedRespond, fusedRespondNoSet, toResponse } from "@nifrajs/kit/server/respond"
import {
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
} from "@nifrajs/kit/server/runtime-core"
import { plainValidationError } from "@nifrajs/kit/server/validation"
import type { StandardResult, StandardSchemaV1 } from "@nifrajs/kit/standard"
import { applyOnResponseAndFinalize } from "@nifrajs/kit/web-hooks"
import type {
  FusedBodyRunner,
  FusedWebRunner,
  InternalHandler,
  RawAfterHandle,
  RawBeforeHandle,
  RawDerive,
  RawErrorHandler,
  RouteEntry,
} from "../internal/route-execution.ts"
import { authenticateMount } from "../internal/route-program.ts"
import { crossSiteFormRefused } from "./body-lane.ts"
import type { Platform, RouteSchema } from "./context.ts"
import {
  admitGated,
  attachHookSignal,
  awaitRequestHook,
  earlyAnswer,
  type HookDeadline,
  hookDeadlineExpired,
  REQUEST_HOOK_TIMEOUT,
  replaceHookRequest,
  requestHookDeadline,
  sealHookAudit,
  thenMaybe,
  unsealedHookAudits,
} from "./hook-lifecycle.ts"
import type { FetchMount, MatchedRoute } from "./native.ts"
import { canUseNodeRequestHooks, runWithNodeRequest, takeResponseRequest } from "./node-request.ts"
import { RequestContext, readBodyFramedNow } from "./request-context.ts"
import type {
  CtxSet,
  MaybePromise,
  OnRequestResult,
  RawContext,
  RequestSource,
} from "./request-types.ts"
import {
  contextlessBareError,
  logRequestError,
  onRequestFailure,
  runErrorHooks,
  withTimeout,
} from "./route-lanes.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import {
  CONTEXTLESS_ARROW,
  type ContextlessHandler,
  type EnvOf,
  functionToString,
  stripMountPrefix,
  underMountPrefix,
} from "./runtime-config.ts"

export function responseSet(ctx: RawContext): CtxSet {
  return ctx[CONTEXT_SET]() ?? EMPTY_RESPONSE_CONTROLS
}
export type Finalize<T> = (result: unknown, set: CtxSet, ctx: RawContext) => T
export type Wrap<T> = (response: Response | ResponseResult) => T
export interface FusedHooks {
  readonly handler: InternalHandler
  readonly derives: readonly RawDerive[]
  readonly befores: readonly RawBeforeHandle[]
  readonly afters: readonly RawAfterHandle[]
  readonly errors: readonly RawErrorHandler[]
  readonly decorations: Record<PropertyKey, unknown> | undefined
}
export interface FusedValidationStage {
  readonly schema: StandardSchemaV1
  readonly kind: "headers" | "cookies" | "params" | "query"
  readonly headerNames?: readonly string[] | undefined
}
export type FusedValidationFields = {
  headers: unknown
  cookies: unknown
  params: unknown
  query: unknown
}
export function compileFusedValidationStages(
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
export function runFusedValidationStages<T>(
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
export type FusedWebStart = (
  ctx: RawContext,
  route: FusedHooks,
  index: number,
) => MaybePromise<Response>
export type FusedNodeStart = <T>(
  ctx: RawContext,
  route: FusedHooks,
  finalize: Finalize<T>,
  wrapResponse: Wrap<T>,
  index: number,
) => MaybePromise<T>
export const NO_ERROR_HOOKS: readonly RawErrorHandler[] = []
export const WEB_STAGES = new WeakMap<object, Map<number, FusedWebStart>>()
export const NODE_STAGES = new WeakMap<object, Map<number, FusedNodeStart>>()
export type HookCount = 0 | 1 | 2
function hookCount(length: number): HookCount {
  return length === 0 ? 0 : length === 1 ? 1 : 2
}
export function sharedStages<T>(
  cache: WeakMap<object, Map<number, T>>,
  owner: object,
  route: FusedHooks,
  build: (derives: HookCount, befores: HookCount, afters: HookCount) => T,
): T {
  const derives = hookCount(route.derives.length)
  const befores = hookCount(route.befores.length)
  const afters = hookCount(route.afters.length)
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
export function isContextlessNoArgArrow(handler: (context: never) => unknown): boolean {
  if (handler.length !== 0) return false
  try {
    return CONTEXTLESS_ARROW.test(functionToString.call(handler))
  } catch {
    return false
  }
}

/** The thrown-value render of the Web fused lifecycle lanes for a route with no error hooks: a
 * `Response` is control flow, anything else is logged and answered with a plain 500. */
export function fusedWebFail<Ctx>(state: RunnerHost<Ctx>, err: unknown, ctx: RawContext): Response {
  return bareError(state, err, ctx, state.finalizeResponse, state.wrapWebResponse)
}

/** `fusedWebFail` for a fused route that may have error hooks. */
export function fusedWebRouteFail<Ctx>(
  state: RunnerHost<Ctx>,
  err: unknown,
  ctx: RawContext,
  route: FusedHooks,
): MaybePromise<Response> {
  return fusedFail(state, err, ctx, route, state.finalizeResponse, state.wrapWebResponse)
}

/** The thrown-value render of a fused lifecycle route. A `Response` or `status(...)` is control flow
 * that no error hook sees, unless it cannot render, which is a fault like any other. Anything else
 * goes to the route's error hooks; with none it is logged and answered with a plain 500. */
export function fusedFail<Ctx, T>(
  state: RunnerHost<Ctx>,
  err: unknown,
  ctx: RawContext,
  route: FusedHooks,
  finalize: Finalize<T>,
  wrapResponse: Wrap<T>,
): MaybePromise<T> {
  if (route.errors.length === 0) return bareError(state, err, ctx, finalize, wrapResponse)
  let fault = err
  if (err instanceof Response || isResponseResult(err)) {
    try {
      return finalize(err, responseSet(ctx), ctx)
    } catch (renderError) {
      fault = renderError
    }
  }
  return runErrorHooks(
    state,
    route.errors,
    undefined,
    fault,
    ctx,
    (result, set) => finalize(result, set, ctx),
    wrapResponse,
  )
}

/** `respondFused` for a fused lifecycle route, whose failures reach its error hooks. */
export function respondHooks<Ctx>(
  state: RunnerHost<Ctx>,
  result: unknown,
  ctx: RawContext,
  route: FusedHooks,
  unstamped?: boolean,
): MaybePromise<Response> {
  try {
    return fusedRespond(result, ctx, state.responseBodyTag, state.staticResponseHeaders, unstamped)
  } catch (err) {
    return fusedWebRouteFail(state, err, ctx, route)
  }
}

export function bareError<Ctx, T>(
  state: RunnerHost<Ctx>,
  err: unknown,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: Wrap<T>,
): T {
  // The thrown-value contract lives in `bare-error-lane.ts`, one source of truth for both this
  // lane and the fused body runner. `responseSet` and the logger are injected because they reach
  // into class state; the closure is allocated only on the throw path, never on the hot lane.
  return renderBareError(
    err,
    ctx,
    finalize,
    responseSet,
    (e, c) => logRequestError(state, e, c),
    wrapResponse,
  )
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
export function buildFusedWeb<Ctx>(
  state: RunnerHost<Ctx>,
  handler: InternalHandler,
  decorations: Record<PropertyKey, unknown> | undefined,
  contextless: boolean,
  maxBodyBytes: number,
): FusedWebRunner {
  // Same thrown-value contract as the generic lane (`bare-error-lane.ts` via `bareError`); the fused
  // lane only injects its renderer, so a thrown `status(...)` and the flat 500 fold in static headers
  // through `wrapWebResponse`. One source of truth for the error surface, no per-lane copy to drift.
  const logError = (err: unknown, ctx: RawContext): Response =>
    bareError(
      state,
      err,
      ctx,
      (result, set) => state.wrapWebResponse(toResponse(result, set)),
      state.wrapWebResponse,
    )
  if (contextless && decorations === undefined) {
    // `() => ...` can't observe the context - skip allocating one entirely (errors still build
    // one for the structured log, exactly like runContextlessBare).
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The zero-parameter check above allows calling this handler without allocating a context.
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
              state.protoPoisoning,
            )
          : new RequestContext(
              source,
              params,
              search,
              signal,
              budget,
              platform,
              maxBodyBytes,
              state.protoPoisoning,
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
                state.responseBodyTag,
                state.staticResponseHeaders,
                state.onResponseHooks.length === 0,
                state.onResponseHooks.length === 0 ? undefined : requestOf(source),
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
        state.responseBodyTag,
        state.staticResponseHeaders,
        state.onResponseHooks.length === 0,
        state.onResponseHooks.length === 0 ? undefined : requestOf(source),
      )
    }
  }
  return (source, params, search, signal, budget, platform, nativeContext) => {
    const ctx = fusedContext(
      state,
      source,
      params,
      search,
      signal,
      budget,
      platform,
      nativeContext,
      maxBodyBytes,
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
        (value) => respondFused(state, value, ctx, state.onResponseHooks.length === 0),
        (err) => logError(err, ctx),
      )
    }
    return fusedRespond(
      result,
      ctx,
      state.responseBodyTag,
      state.staticResponseHeaders,
      state.onResponseHooks.length === 0,
    )
  }
}

/** A fused Web lane's render in an async continuation, where a result that cannot be rendered
 * must fail like a handler throw; a synchronous render throw reaches `runMatchedLanes`. */
export function fusedContext<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  params: Record<string, string>,
  search: string | undefined,
  signal: AbortSignal,
  budget: RequestBudget,
  platform: Platform | undefined,
  nativeContext: boolean,
  maxBodyBytes: number,
): RequestContext {
  return nativeContext
    ? RequestContext.native(source, params, search, maxBodyBytes, platform, state.protoPoisoning)
    : new RequestContext(
        source,
        params,
        search,
        signal,
        budget,
        platform,
        maxBodyBytes,
        state.protoPoisoning,
      )
}

export function respondFused<Ctx>(
  state: RunnerHost<Ctx>,
  result: unknown,
  ctx: RawContext,
  unstamped?: boolean,
): Response {
  try {
    return fusedRespond(result, ctx, state.responseBodyTag, state.staticResponseHeaders, unstamped)
  } catch (err) {
    return bareError(
      state,
      err,
      ctx,
      (value, set) => state.wrapWebResponse(toResponse(value, set)),
      state.wrapWebResponse,
    )
  }
}

/** The fused Web lane for routes with path params and/or a query schema: validate + handler + respond
 * in one closure, with no lifecycle promise when the validators and handler are sync. */
export function buildFusedQueryWeb<Ctx>(
  state: RunnerHost<Ctx>,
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
    bareError(
      state,
      err,
      ctx,
      (result, set) => state.wrapWebResponse(toResponse(result, set)),
      state.wrapWebResponse,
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
        (settled) => respondFused(state, settled, ctx, state.onResponseHooks.length === 0),
        (err) => logError(err, ctx),
      )
    }
    return respondFused(state, result, ctx, state.onResponseHooks.length === 0)
  }
  const runQuery = (ctx: RawContext): MaybePromise<Response> => {
    if (querySchema === undefined) return runHandler(ctx, undefined)
    let validation: MaybePromise<StandardResult<unknown>>
    try {
      validation = querySchema["~standard"].validate(queryObjectOf(ctx[CONTEXT_SEARCH]))
    } catch (err) {
      return logError(err, ctx)
    }
    if (validation instanceof Promise) {
      return validation.then(
        (settled) =>
          settled.issues !== undefined
            ? state.wrapWebResponse(plainValidationError(settled.issues))
            : runHandler(ctx, settled.value),
        (err) => logError(err, ctx),
      )
    }
    if (validation.issues !== undefined)
      return state.wrapWebResponse(plainValidationError(validation.issues))
    return runHandler(ctx, validation.value)
  }
  return (source, params, search, signal, budget, platform, nativeContext) => {
    const ctx = fusedContext(
      state,
      source,
      params,
      search,
      signal,
      budget,
      platform,
      nativeContext,
      maxBodyBytes,
    )
    if (decorations !== undefined) Object.assign(ctx, decorations)
    if (paramsSchema === undefined) return runQuery(ctx)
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
            return state.wrapWebResponse(plainValidationError(settled.issues))
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
          ctx.params = settled.value as Record<string, string>
          return runQuery(ctx)
        },
        (err) => logError(err, ctx),
      )
    }
    if (validation.issues !== undefined)
      return state.wrapWebResponse(plainValidationError(validation.issues))
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
    ctx.params = validation.value as Record<string, string>
    return runQuery(ctx)
  }
}

/** Compile the eligible body route's params → parser → validator → handler continuation once. The
 * bounded parser remains shared with the generic lane; only the route-invariant entry lookups and
 * lifecycle dispatch disappear from the common synchronous-validator/synchronous-handler case. */
export function buildFusedBodyRunner<Ctx>(
  state: RunnerHost<Ctx>,
  handler: InternalHandler,
  bodySchema: StandardSchemaV1,
  paramsSchema: StandardSchemaV1 | undefined,
  decorations: Record<PropertyKey, unknown> | undefined,
  maxBodyBytes: number,
): FusedBodyRunner {
  const logError = <T>(
    err: unknown,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): T => bareError(state, err, ctx, finalize, wrapResponse)

  const runHandler = <T>(
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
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
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> => {
    if (result.issues !== undefined) return wrapResponse(plainValidationError(result.issues))
    ctx.body = result.value
    return runHandler(ctx, finalize, wrapResponse)
  }

  const runParsed = <T>(
    parsed: unknown,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> => {
    let validation: ReturnType<(typeof bodySchema)["~standard"]["validate"]>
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
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> =>
    readBodyFramedNow(
      source,
      maxBodyBytes,
      state.protoPoisoning,
      (parsed) => runParsed(parsed, ctx, finalize, wrapResponse),
      wrapResponse,
      (err) => logError(err, ctx, finalize, wrapResponse),
      bodySchema,
      state.formOrigins,
    )

  return (
    source,
    params,
    search,
    signal,
    budget,
    platform,
    nativeContext,
    finalize,
    wrapResponse,
  ) => {
    const ctx = fusedContext(
      state,
      source,
      params,
      search,
      signal,
      budget,
      platform,
      nativeContext,
      maxBodyBytes,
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
export function buildFusedBodyWeb<Ctx>(
  state: RunnerHost<Ctx>,
  body: FusedBodyRunner,
): FusedWebRunner {
  return (source, params, search, signal, budget, platform, nativeContext) =>
    body(
      source,
      params,
      search,
      signal,
      budget,
      platform,
      nativeContext,
      state.finalizeResponse,
      state.wrapWebResponse,
    )
}

// Cache by hook shape (0, 1, or 2+ per phase). Single-hook phases get a straight-line closure;
// multi-hook phases loop synchronously on one stack.
export function fusedWebStages<Ctx>(
  state: RunnerHost<Ctx>,
  deriveCount: HookCount,
  beforeCount: HookCount,
  afterCount: HookCount,
): FusedWebStart {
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
      respondHooks(state, result, ctx, route, state.onResponseHooks.length === 0)
  } else if (afterCount === 1) {
    runAfter = (result, ctx, route) => {
      let transformed: unknown
      try {
        transformed = route.afters[0]!(result, ctx)
      } catch (err) {
        return fusedWebRouteFail(state, err, ctx, route)
      }
      if (transformed instanceof Promise) {
        return transformed.then(
          (value) => respondHooks(state, value, ctx, route, state.onResponseHooks.length === 0),
          (err) => fusedWebRouteFail(state, err, ctx, route),
        )
      }
      return respondHooks(state, transformed, ctx, route, state.onResponseHooks.length === 0)
    }
  } else {
    runAfter = (result, ctx, route, index) => {
      const lastAfter = route.afters.length - 1
      for (;;) {
        let transformed: unknown
        try {
          transformed = route.afters[index]!(result, ctx)
        } catch (err) {
          return fusedWebRouteFail(state, err, ctx, route)
        }
        if (transformed instanceof Promise) {
          return transformed.then(
            (value) =>
              index < lastAfter
                ? runAfter(value, ctx, route, index + 1)
                : respondHooks(state, value, ctx, route, state.onResponseHooks.length === 0),
            (err) => fusedWebRouteFail(state, err, ctx, route),
          )
        }
        if (index === lastAfter) {
          return respondHooks(state, transformed, ctx, route, state.onResponseHooks.length === 0)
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
      return fusedWebRouteFail(state, err, ctx, route)
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => runAfter(value, ctx, route, 0),
        (err) => fusedWebRouteFail(state, err, ctx, route),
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
        return fusedWebRouteFail(state, err, ctx, route)
      }
      if (early instanceof Promise) {
        return early.then(
          (settled) =>
            settled === undefined
              ? runHandler(ctx, route, 0)
              : respondHooks(state, settled, ctx, route),
          (err) => fusedWebRouteFail(state, err, ctx, route),
        )
      }
      if (early === undefined) return runHandler(ctx, route, 0)
      return respondHooks(state, early, ctx, route)
    }
  } else {
    runBefore = (ctx, route, index) => {
      const lastBefore = route.befores.length - 1
      for (;;) {
        let early: unknown
        try {
          early = route.befores[index]!(ctx)
        } catch (err) {
          return fusedWebRouteFail(state, err, ctx, route)
        }
        if (early instanceof Promise) {
          return early.then(
            (settled) => {
              if (settled !== undefined) return respondHooks(state, settled, ctx, route)
              return index < lastBefore
                ? runBefore(ctx, route, index + 1)
                : runHandler(ctx, route, 0)
            },
            (err) => fusedWebRouteFail(state, err, ctx, route),
          )
        }
        if (early !== undefined) return respondHooks(state, early, ctx, route)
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
        return fusedWebRouteFail(state, err, ctx, route)
      }
      if (derived instanceof Promise) {
        return derived.then(
          (settled) => {
            if (isResponseResult(settled) || settled instanceof Response) {
              return respondHooks(state, settled, ctx, route)
            }
            try {
              Object.assign(ctx, settled)
            } catch (err) {
              return fusedWebRouteFail(state, err, ctx, route)
            }
            return runBefore(ctx, route, 0)
          },
          (err) => fusedWebRouteFail(state, err, ctx, route),
        )
      }
      if (isResponseResult(derived) || derived instanceof Response) {
        return respondHooks(state, derived, ctx, route)
      }
      try {
        Object.assign(ctx, derived)
      } catch (err) {
        return fusedWebRouteFail(state, err, ctx, route)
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
          return fusedWebRouteFail(state, err, ctx, route)
        }
        if (derived instanceof Promise) {
          return derived.then(
            (settled) => {
              if (isResponseResult(settled) || settled instanceof Response) {
                return respondHooks(state, settled, ctx, route)
              }
              try {
                Object.assign(ctx, settled)
              } catch (err) {
                return fusedWebRouteFail(state, err, ctx, route)
              }
              return index < lastDerive
                ? runDerive(ctx, route, index + 1)
                : runBefore(ctx, route, 0)
            },
            (err) => fusedWebRouteFail(state, err, ctx, route),
          )
        }
        if (isResponseResult(derived) || derived instanceof Response) {
          return respondHooks(state, derived, ctx, route)
        }
        try {
          Object.assign(ctx, derived)
        } catch (err) {
          return fusedWebRouteFail(state, err, ctx, route)
        }
        if (index === lastDerive) return runBefore(ctx, route, 0)
        index++
      }
    }
  }
  return runDerive
}

/**
 * The Node-direct twin of `fusedWebStages`: the same chain, finalizing through the caller's
 * own `finalize`, shared by every route with the same hook shape. A terminal `finalize` throw (an
 * unstringifiable handler return on the Node lane) is caught as `finishLifecycleContract` catches it.
 */
export function fusedNodeStages<Ctx>(
  state: RunnerHost<Ctx>,
  deriveCount: HookCount,
  beforeCount: HookCount,
  afterCount: HookCount,
): FusedNodeStart {
  const finishResult = <T>(
    result: unknown,
    ctx: RawContext,
    route: FusedHooks,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> => {
    try {
      return finalize(result, responseSet(ctx), ctx)
    } catch (err) {
      return fusedFail(state, err, ctx, route, finalize, wrapResponse)
    }
  }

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
        return fusedFail(state, err, ctx, route, finalize, wrapResponse)
      }
      if (transformed instanceof Promise) {
        return transformed.then(
          (value) => finishResult(value, ctx, route, finalize, wrapResponse),
          (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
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
          return fusedFail(state, err, ctx, route, finalize, wrapResponse)
        }
        if (transformed instanceof Promise) {
          return transformed.then(
            (value) =>
              index < lastAfter
                ? runAfter(value, ctx, route, finalize, wrapResponse, index + 1)
                : finishResult(value, ctx, route, finalize, wrapResponse),
            (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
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
      return fusedFail(state, err, ctx, route, finalize, wrapResponse)
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => runAfter(value, ctx, route, finalize, wrapResponse, 0),
        (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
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
        return fusedFail(state, err, ctx, route, finalize, wrapResponse)
      }
      if (early instanceof Promise) {
        return early.then(
          (settled) =>
            settled === undefined
              ? runHandler(ctx, route, finalize, wrapResponse, 0)
              : finishResult(settled, ctx, route, finalize, wrapResponse),
          (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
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
          return fusedFail(state, err, ctx, route, finalize, wrapResponse)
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
            (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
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
        return fusedFail(state, err, ctx, route, finalize, wrapResponse)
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
              return fusedFail(state, err, ctx, route, finalize, wrapResponse)
            }
            return runBefore(ctx, route, finalize, wrapResponse, 0)
          },
          (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
        )
      }
      if (isResponseResult(derived) || derived instanceof Response) {
        return finishResult(derived, ctx, route, finalize, wrapResponse)
      }
      try {
        Object.assign(ctx, derived)
      } catch (err) {
        return fusedFail(state, err, ctx, route, finalize, wrapResponse)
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
          return fusedFail(state, err, ctx, route, finalize, wrapResponse)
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
                return fusedFail(state, err, ctx, route, finalize, wrapResponse)
              }
              return index < lastDerive
                ? runDerive(ctx, route, finalize, wrapResponse, index + 1)
                : runBefore(ctx, route, finalize, wrapResponse, 0)
            },
            (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
          )
        }
        if (isResponseResult(derived) || derived instanceof Response) {
          return finishResult(derived, ctx, route, finalize, wrapResponse)
        }
        try {
          Object.assign(ctx, derived)
        } catch (err) {
          return fusedFail(state, err, ctx, route, finalize, wrapResponse)
        }
        if (index === lastDerive) return runBefore(ctx, route, finalize, wrapResponse, 0)
        index++
      }
    }
  }
  return runDerive
}

/**
 * Keep the common one-derive/one-before shape bound to its hooks. Inline its synchronous path to
 * avoid stage calls; retain helper closures only for promise continuations.
 */
export function buildFusedLifecycleWebSingle<Ctx>(
  state: RunnerHost<Ctx>,
  handler: InternalHandler,
  derive: RawDerive,
  before: RawBeforeHandle,
  after: RawAfterHandle | undefined,
  maxBodyBytes: number,
): FusedWebRunner {
  const finishAfter = (transformed: unknown, ctx: RawContext): MaybePromise<Response> => {
    if (transformed instanceof Promise)
      return transformed.then(
        (value) => respondFused(state, value, ctx, state.onResponseHooks.length === 0),
        (err) => fusedWebFail(state, err, ctx),
      )
    return respondFused(state, transformed, ctx, state.onResponseHooks.length === 0)
  }
  const runAfter =
    after === undefined
      ? (result: unknown, ctx: RawContext): MaybePromise<Response> =>
          respondFused(state, result, ctx, state.onResponseHooks.length === 0)
      : (result: unknown, ctx: RawContext): MaybePromise<Response> => {
          let transformed: unknown
          try {
            transformed = after(result, ctx)
          } catch (err) {
            return fusedWebFail(state, err, ctx)
          }
          return finishAfter(transformed, ctx)
        }

  const runHandler = (ctx: RawContext): MaybePromise<Response> => {
    let result: unknown
    try {
      result = handler(ctx)
    } catch (err) {
      return fusedWebFail(state, err, ctx)
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => runAfter(value, ctx),
        (err) => fusedWebFail(state, err, ctx),
      )
    }
    return runAfter(result, ctx)
  }

  const runBefore = (ctx: RawContext): MaybePromise<Response> => {
    let early: unknown
    try {
      early = before(ctx)
    } catch (err) {
      return fusedWebFail(state, err, ctx)
    }
    if (early instanceof Promise) return resumeBefore(early, ctx)
    if (early === undefined) return runHandler(ctx)
    return respondFused(state, early, ctx)
  }

  const resumeBefore = (early: Promise<unknown>, ctx: RawContext) =>
    early.then(
      (settled) => (settled === undefined ? runHandler(ctx) : respondFused(state, settled, ctx)),
      (err) => fusedWebFail(state, err, ctx),
    )
  return (source, params, search, signal, budget, platform, nativeContext) => {
    const ctx = fusedContext(
      state,
      source,
      params,
      search,
      signal,
      budget,
      platform,
      nativeContext,
      maxBodyBytes,
    )

    let derived: unknown
    try {
      derived = derive(ctx)
    } catch (err) {
      return fusedWebFail(state, err, ctx)
    }
    if (derived instanceof Promise) {
      return derived.then(
        (settled) => {
          if (isResponseResult(settled) || settled instanceof Response)
            return respondFused(state, settled, ctx)
          try {
            Object.assign(ctx, settled)
          } catch (err) {
            return fusedWebFail(state, err, ctx)
          }
          return runBefore(ctx)
        },
        (err) => fusedWebFail(state, err, ctx),
      )
    }
    if (isResponseResult(derived) || derived instanceof Response)
      return respondFused(state, derived, ctx)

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
      return fusedWebFail(state, err, ctx)
    }

    if (early instanceof Promise) return resumeBefore(early, ctx)
    if (early !== undefined) return respondFused(state, early, ctx)
    if (handlerPromise !== undefined) {
      return handlerPromise.then(
        (value) =>
          after === undefined
            ? respondFused(state, value, ctx, state.onResponseHooks.length === 0)
            : runAfter(value, ctx),
        (err) => fusedWebFail(state, err, ctx),
      )
    }
    if (after === undefined)
      return respondFused(state, result, ctx, state.onResponseHooks.length === 0)
    return finishAfter(transformed, ctx)
  }
}

export function buildFusedLifecycleWeb<Ctx>(
  state: RunnerHost<Ctx>,
  route: FusedHooks,
  runner: FusedBodyRunner,
  schema: RouteSchema | undefined,
  maxBodyBytes: number,
): FusedWebRunner {
  if (schema?.body !== undefined) return buildFusedBodyWeb(state, runner)
  const validationStages = compileFusedValidationStages(schema)
  if (
    validationStages.length === 0 &&
    route.errors.length === 0 &&
    route.decorations === undefined &&
    route.derives.length === 1 &&
    route.befores.length === 1 &&
    route.afters.length <= 1
  ) {
    const derive = route.derives[0]
    const before = route.befores[0]
    if (derive !== undefined && before !== undefined) {
      return buildFusedLifecycleWebSingle(
        state,
        route.handler,
        derive,
        before,
        route.afters[0],
        maxBodyBytes,
      )
    }
  }
  if (
    validationStages.length === 0 &&
    route.errors.length === 0 &&
    route.decorations === undefined &&
    route.derives.length === 0 &&
    route.befores.length === 0 &&
    route.afters.length === 1
  ) {
    const after = route.afters[0]!
    const handler = route.handler
    const finishAfter = (transformed: unknown, ctx: RawContext): MaybePromise<Response> => {
      if (transformed instanceof Promise) {
        return transformed.then(
          (value) => respondFused(state, value, ctx, state.onResponseHooks.length === 0),
          (err) => fusedWebFail(state, err, ctx),
        )
      }
      return respondFused(state, transformed, ctx, state.onResponseHooks.length === 0)
    }
    const runAfter = (result: unknown, ctx: RawContext): MaybePromise<Response> => {
      let transformed: unknown
      try {
        transformed = after(result, ctx)
      } catch (err) {
        return fusedWebFail(state, err, ctx)
      }
      return finishAfter(transformed, ctx)
    }
    return (source, params, search, signal, budget, platform, nativeContext) => {
      const ctx = fusedContext(
        state,
        source,
        params,
        search,
        signal,
        budget,
        platform,
        nativeContext,
        maxBodyBytes,
      )
      let result: unknown
      let transformed: unknown
      try {
        result = handler(ctx)
        if (!(result instanceof Promise)) transformed = after(result, ctx)
      } catch (err) {
        return fusedWebFail(state, err, ctx)
      }
      if (result instanceof Promise) {
        return result.then(
          (value) => runAfter(value, ctx),
          (err) => fusedWebFail(state, err, ctx),
        )
      }
      return finishAfter(transformed, ctx)
    }
  }
  const runDerive = sharedStages(WEB_STAGES, state, route, (d, b, a) =>
    fusedWebStages(state, d, b, a),
  )
  const decorations = route.decorations

  return (source, params, search, signal, budget, platform, nativeContext) => {
    const ctx = fusedContext(
      state,
      source,
      params,
      search,
      signal,
      budget,
      platform,
      nativeContext,
      maxBodyBytes,
    )
    if (decorations !== undefined) Object.assign(ctx, decorations)
    if (validationStages.length === 0) return runDerive(ctx, route, 0)
    return runFusedValidationStages(
      validationStages,
      source,
      ctx,
      state.wrapWebResponse,
      (err) => fusedWebRouteFail(state, err, ctx, route),
      () => runDerive(ctx, route, 0),
    )
  }
}

/**
 * The Node-direct twin of `buildFusedLifecycleWeb`: the same steps, finalizing through the
 * caller's own `finalize` (the Node outcome on the direct lane) instead of building a `Response`, so
 * the `!webFast` dispatcher runs these routes in one frame rather than the generic program. A
 * terminal `finalize` throw (an unstringifiable handler return on the Node lane) is caught as
 * `finishLifecycleContract` catches it; the body's 415/400 renders take `wrapResponse` directly.
 */
export function buildFusedLifecycleRunner<Ctx>(
  state: RunnerHost<Ctx>,
  route: FusedHooks,
  schema: RouteSchema | undefined,
  maxBodyBytes: number,
): FusedBodyRunner {
  const validationStages = compileFusedValidationStages(schema)
  const bodySchema = schema?.body
  const runDerive = sharedStages(NODE_STAGES, state, route, (d, b, a) =>
    fusedNodeStages(state, d, b, a),
  )
  const decorations = route.decorations

  type Continue = <T>(
    source: RequestSource,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ) => MaybePromise<T>
  const start =
    (stages: typeof validationStages, next: Continue): FusedBodyRunner =>
    (source, params, search, signal, budget, platform, nativeContext, finalize, wrapResponse) => {
      const ctx = fusedContext(
        state,
        source,
        params,
        search,
        signal,
        budget,
        platform,
        nativeContext,
        maxBodyBytes,
      )
      if (decorations !== undefined) Object.assign(ctx, decorations)
      if (stages.length === 0) return next(source, ctx, finalize, wrapResponse)
      return runFusedValidationStages(
        stages,
        source,
        ctx,
        wrapResponse,
        (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
        () => next(source, ctx, finalize, wrapResponse),
      )
    }
  if (bodySchema === undefined)
    return start(validationStages, (_, ctx, finalize, wrapResponse) =>
      runDerive(ctx, route, finalize, wrapResponse, 0),
    )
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
          (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
          () => runDerive(ctx, route, finalize, wrapResponse, 0),
        )

  const onParsed = <T>(
    source: RequestSource,
    parsed: unknown,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> => {
    let validation: StandardResult<unknown> | Promise<StandardResult<unknown>>
    try {
      validation = bodySchema["~standard"].validate(parsed)
    } catch (err) {
      return fusedFail(state, err, ctx, route, finalize, wrapResponse)
    }
    if (validation instanceof Promise) {
      return validation.then(
        (settled) => {
          if (settled.issues !== undefined)
            return wrapResponse(plainValidationError(settled.issues))
          ctx.body = settled.value
          return runAfterBody(source, ctx, finalize, wrapResponse)
        },
        (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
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
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> =>
    readBodyFramedNow(
      source,
      maxBodyBytes,
      state.protoPoisoning,
      (parsed) => onParsed(source, parsed, ctx, finalize, wrapResponse),
      wrapResponse,
      (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
      bodySchema,
      state.formOrigins,
    )

  return start(beforeBodyStages, readBody)
}

/** Run a route that has already been matched by the runtime or Nifra's portable router. */
export function runMatched<Ctx, T>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform | undefined,
  entry: RouteEntry,
  params: Record<string, string>,
  search: string | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
  webFast: boolean,
  hookDeadline?: HookDeadline,
): MaybePromise<T> {
  if (entry.formOriginGuard && crossSiteFormRefused(source, state.formOrigins)) {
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
  if (entry.idempotent !== undefined && state.idempotencyRuntime !== undefined) {
    return state.idempotencyRuntime
      .run(source, platform, (prepared) =>
        runMatchedLanes(
          state,
          entry,
          prepared,
          platform,
          params,
          search,
          state.finalizeResponse,
          state.wrapWebResponse,
          state.webResponseTimeout,
          false,
          hookDeadline,
        ),
      )
      .then(wrapResponse)
  }
  return runMatchedLanes(
    state,
    entry,
    source,
    platform,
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
export function runMatchedLanes<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  source: RequestSource,
  platform: Platform | undefined,
  params: Record<string, string>,
  search: string | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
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
    hookDeadline === undefined ? state.requestTimeoutMs : hookDeadline.at - sampledAt
  if (hookDeadline !== undefined && localTimeoutMs <= 0) {
    hookDeadline.controller.abort()
    return onTimeout()
  }
  const admission = !state.acceptInboundDeadlines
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
            ? state.deadlineAdmissionOptions
            : { ...state.deadlineAdmissionOptions, localTimeoutMs, wallNow: () => sampledAt },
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
      : createRequestBudget({ deadline: admission!.deadline!, signal })
  const plan = entry.execution
  const nativeContext = controller === undefined
  let outcome: MaybePromise<T>
  try {
    outcome =
      webFast && plan.fusedWeb !== undefined
        ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The web dispatcher fixes T to Response before selecting this lane.
          (plan.fusedWeb(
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
              state,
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
    return contextlessBareError(
      state,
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
    return withTimeout(outcome, controller, timedOut, Math.max(0, Math.ceil(budget.remaining())))
  }
  return outcome
}

/**
 * Route → build context → run. Synchronous through to the handler for a **bare** route
 * (selected by its compiled plan), so a sync handler produces its result with zero promise allocations;
 * routes with validation/hooks keep the full compiled route program, unchanged.
 */
export function routeAndRun<Ctx, T>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
  webFast: boolean,
  matched?: MatchedRoute,
  hookDeadline?: HookDeadline,
): MaybePromise<T> {
  if (hookDeadlineExpired(hookDeadline)) return onTimeout()
  if (matched !== undefined) {
    return runMatched(
      state,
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
  if (state.preRouteMountCount > 0) {
    const mounted = fetchMount(state, pathname, source, platform, true)
    if (mounted !== undefined) {
      if (
        webFast &&
        wrapResponse === state.wrapWebResponse &&
        state.staticResponseHeaders === undefined
      ) {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: webFast makes T a Web Response, and the wrapper would return it unchanged without static headers.
        return mounted as MaybePromise<T>
      }
      return mounted instanceof Promise
        ? mounted.then((response) => wrapResponse(response))
        : wrapResponse(mounted)
    }
  }

  const match = state.catalog.find(source.method, pathname)
  if (!match.found) {
    const mounted = fetchMount(state, pathname, source, platform, false)
    if (mounted !== undefined) {
      if (
        webFast &&
        wrapResponse === state.wrapWebResponse &&
        state.staticResponseHeaders === undefined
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
    const lane = state.notFoundLane
    return lane === undefined
      ? wrapResponse(plainError(404, "not_found"))
      : lane(state, source, pathname, platform, wrapResponse, onTimeout)
  }

  // Inspect only captured values for escapes. Scanning the full pathname repeated work the router
  // already did and made every plain dynamic route pay for unrelated static path bytes.
  const params = match.params === EMPTY_PARAMS ? match.params : decodeRouteParams(match.params)
  if (params === null) {
    return wrapResponse(plainError(400, "malformed_path"))
  }

  return runMatched(
    state,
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

export function fetchMount<Ctx>(
  state: RunnerHost<Ctx>,
  pathname: string,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  beforeRoutes: boolean,
): MaybePromise<Response> | undefined {
  if (state.fetchMounts.length === 0 || !isRoutableMethod(source.method)) return undefined
  for (let i = 0; i < state.fetchMounts.length; i++) {
    const mount = state.fetchMounts[i]!
    if (mount.beforeRoutes === beforeRoutes && underMountPrefix(pathname, mount.path)) {
      return runFetchMount(state, mount, source, requestOf(source), platform, pathname, i + 1)
    }
  }
  return undefined
}

export function runFetchMount<Ctx>(
  state: RunnerHost<Ctx>,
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
      authenticateMount(mount.authStages, request, platform, state.logger),
      (refusal) =>
        refusal ?? callFetchMount(state, mount, source, request, platform, pathname, next),
    )
  }
  return callFetchMount(state, mount, source, request, platform, pathname, next)
}

export function callFetchMount<Ctx>(
  state: RunnerHost<Ctx>,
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
    for (let i = next; i < state.fetchMounts.length; i++) {
      const candidate = state.fetchMounts[i]!
      if (
        candidate.beforeRoutes === mount.beforeRoutes &&
        underMountPrefix(pathname, candidate.path)
      ) {
        return runFetchMount(state, candidate, source, request, platform, pathname, i + 1)
      }
    }
    return response
  })
}

/**
 * onRequest short-circuit path. Synchronous as long as every hook returns synchronously (the
 * common case - e.g. CORS returning `undefined` for a non-preflight request): an `async` version
 * here put EVERY request of any app with one onRequest hook onto the promise machinery, profiled
 * at ~13% of a realistic request. The first hook that returns a Promise hands the REMAINING
 * hooks to the async continuation; behavior is identical.
 */
export function runWithOnRequest<Ctx, T>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
  webFast: boolean,
  matched?: MatchedRoute,
): MaybePromise<T> {
  const deadline = requestHookDeadline(state)
  const hooks = state.onRequestHooks
  const originalRequest = requestOf(source)
  // A Web Request is already the exact object visible to the hooks and the response walk. Only
  // adapter sources need the source→request mapping; avoiding the WeakMap write keeps the common
  // Bun/Deno/edge lifecycle allocation-light while preserving Node's lazy Request identity.
  if (source !== originalRequest) state.responseSources.set(source, originalRequest)
  let current = source
  if (deadline !== undefined) attachHookSignal(originalRequest, deadline)
  for (let i = 0; i < hooks.length; i++) {
    const seen = requestOf(current)
    let outcome: MaybePromise<OnRequestResult>
    try {
      outcome = hooks[i]!(seen, platform)
    } catch (err) {
      return onRequestFailure(state, err, current, platform, finalize, wrapResponse)
    }
    if (outcome instanceof Promise) {
      return awaitRequestHook(outcome, deadline).then(
        (early) =>
          early === REQUEST_HOOK_TIMEOUT
            ? onTimeout()
            : continueOnRequest(
                state,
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
        (err) => onRequestFailure(state, err, current, platform, finalize, wrapResponse),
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
            state.responseRequests,
          )
        } catch (err) {
          return onRequestFailure(state, err, outcome, platform, finalize, wrapResponse)
        }
      }
      continue
    }
    if (outcome !== undefined) return earlyAnswer(outcome, wrapResponse)
  }
  return routeAndRun(
    state,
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

/** Async tail of `runWithOnRequest`: applies the first awaited hook's outcome, then runs
 * the remaining hooks (awaiting freely - we're already async here). */
export async function continueOnRequest<Ctx, T>(
  state: RunnerHost<Ctx>,
  first: OnRequestResult,
  nextIndex: number,
  originalRequest: Request,
  initial: RequestSource,
  sourceAtAwait: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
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
            state.responseRequests,
          )
        } catch (err) {
          return onRequestFailure(state, err, early, platform, finalize, wrapResponse)
        }
      }
    } else if (early !== undefined) {
      return earlyAnswer(early, wrapResponse)
    }
    if (index >= state.onRequestHooks.length) break
    seen = requestOf(current)
    try {
      const outcome = state.onRequestHooks[index]!(seen, platform)
      early = outcome instanceof Promise ? await awaitRequestHook(outcome, deadline) : outcome
    } catch (err) {
      return onRequestFailure(state, err, current, platform, finalize, wrapResponse)
    }
    index++
  }
  return routeAndRun(
    state,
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

export function fetchSource<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform?: Platform<EnvOf<Ctx>>,
): MaybePromise<Response> {
  // Seal once on the first request so test servers (no `listen()`) still get the dead-hook check.
  // After that it is one integer compare; the literal stays so a production define drops the branch.
  if (unsealedHookAudits !== 0 && process.env.NODE_ENV !== "production")
    sealHookAudit(state, state.catalog.size, state.wsRoutes.length, state.logger)
  // Off path (default): straight through - one property check, no closure, no promise.
  if (state.capacityGate === undefined) return fetchSourceInner(state, source, platform)
  return admitGated(state, requestOf(source), () => fetchSourceInner(state, source, platform))
}

export function fetchSourceInner<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform?: Platform<EnvOf<Ctx>>,
): MaybePromise<Response> {
  // Non-`async` on purpose: `dispatch` may return a `Response` *synchronously* (the bare-route fast
  // path, selected by the compiled execution plan), and an `async fetch` would wrap every such result in a redundant
  // promise + microtask. Returning `Response | Promise<Response>` matches Web/edge handlers, while
  // `await app.fetch(...)` continues to work exactly as before.
  const outcome = dispatch<Ctx, Response>(
    state,
    source,
    platform,
    state.finalizeResponse,
    state.wrapWebResponse,
    state.webResponseTimeout,
    true,
  )
  return finishWebRequest(state, source, outcome)
}

/** Web response path when Bun already matched the route. The lifecycle and response hooks remain
 * exactly the same as `fetchSource`; only portable URL scanning + trie lookup are skipped. */
export function fetchMatched<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  entry: RouteEntry,
  params: Record<string, string>,
  platform: Platform,
): MaybePromise<Response> {
  if (state.capacityGate === undefined) {
    return fetchMatchedInner(state, source, entry, params, platform)
  }
  return admitGated(state, requestOf(source), () =>
    fetchMatchedInner(state, source, entry, params, platform),
  )
}

/** `fetchMatched` for an app whose `onRequest` hooks run before the route does: the hooks see
 * the request first, and the route Bun matched runs unless one of them replaced the request. */
export function fetchMatchedHooked<Ctx>(
  state: RunnerHost<Ctx>,
  source: Request,
  entry: RouteEntry,
  params: Record<string, string>,
  platform: Platform<EnvOf<Ctx>>,
): MaybePromise<Response> {
  if (state.capacityGate === undefined) {
    return fetchMatchedHookedInner(state, source, entry, params, platform)
  }
  return admitGated(state, source, () =>
    fetchMatchedHookedInner(state, source, entry, params, platform),
  )
}

export function fetchMatchedHookedInner<Ctx>(
  state: RunnerHost<Ctx>,
  source: Request,
  entry: RouteEntry,
  params: Record<string, string>,
  platform: Platform<EnvOf<Ctx>>,
): MaybePromise<Response> {
  const outcome = runWithOnRequest<Ctx, Response>(
    state,
    source,
    trustedPlatform(state, source, platform),
    state.finalizeResponse,
    state.wrapWebResponse,
    state.webResponseTimeout,
    true,
    { entry, params },
  )
  return finishWebRequest(state, source, outcome)
}

export function fetchMatchedInner<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  entry: RouteEntry,
  params: Record<string, string>,
  platform: Platform,
): MaybePromise<Response> {
  const outcome = runMatched(
    state,
    source,
    platform,
    entry,
    params,
    undefined,
    state.finalizeResponse,
    state.wrapWebResponse,
    state.webResponseTimeout,
    true,
  )
  if (state.onResponseHooks.length === 0 && state.onResponseFinalizedHooks.length === 0) {
    return outcome
  }
  return outcome instanceof Promise
    ? outcome.then((response) => applyOnResponseAndFinalize(state, response, requestOf(source)))
    : applyOnResponseAndFinalize(state, outcome, requestOf(source))
}

export function finishWebRequest<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  outcome: MaybePromise<Response>,
): MaybePromise<Response> {
  if (state.onResponseHooks.length === 0 && state.onResponseFinalizedHooks.length === 0) {
    return outcome
  }
  return outcome instanceof Promise
    ? outcome.then((response) =>
        applyOnResponseAndFinalize(state, response, takeResponseRequest(state, source)),
      )
    : applyOnResponseAndFinalize(state, outcome, takeResponseRequest(state, source))
}

export function dispatch<Ctx, T>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
  webFast: boolean,
): MaybePromise<T> {
  // Resolve the trust declaration into the platform's `clientIp` ONCE, here at the shared funnel, so
  // `c.clientIp` (and every hook/derive downstream) sees the derived caller. No config ⇒ the raw
  // socket peer the adapter supplied passes through untouched (a one-property no-op on the hot path).
  // A platform an enclosing nifra server already resolved (an in-process call from an SSR loader)
  // keeps its `clientIp`: the synthesized request carries none of the visitor's forwarding headers.
  const resolved = trustedPlatform(state, source, platform)
  // onRequest hooks may be async, so a hooked app takes the async path; with no hooks (the common
  // case) routing stays synchronous, letting a bare route resolve with no lifecycle promise at all.
  // A token no route can be registered under skips the hooks as well: it cannot match, so routing
  // answers it 404 or 405 and no hook reads a method string it would misjudge.
  if (state.onRequestHooks.length === 0 || !isRoutableMethod(source.method)) {
    return routeAndRun(state, source, resolved, finalize, wrapResponse, onTimeout, webFast)
  }
  const hooked = state.wsHookedPasses?.get(source)
  if (hooked !== undefined) {
    const request = requestOf(source)
    state.wsHookedPasses?.delete(request)
    state.responseRequests.set(request, hooked)
    return routeAndRun(state, hooked, resolved, finalize, wrapResponse, onTimeout, webFast)
  }
  if (!webFast && canUseNodeRequestHooks(state)) {
    return runWithNodeRequest(state, source, resolved, finalize, wrapResponse, onTimeout)
  }
  return runWithOnRequest(state, source, resolved, finalize, wrapResponse, onTimeout, webFast)
}

export function trustedPlatform<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
): Platform<EnvOf<Ctx>> | undefined {
  return state.clientIpTrust === undefined ||
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The derived address marker is private to the platform adapter and absent on raw bindings.
    (platform as { [NIFRA_PLATFORM_CLIENT_IP_DERIVED]?: unknown } | undefined)?.[
      NIFRA_PLATFORM_CLIENT_IP_DERIVED
    ] === true
    ? platform
    : deriveClientIp(state, source, platform)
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
export function deriveClientIp<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
): Platform<EnvOf<Ctx>> | undefined {
  const derived = resolveClientIp(platform?.clientIp, requestOf(source), state.clientIpTrust)
  return { ...platform, clientIp: derived }
}
