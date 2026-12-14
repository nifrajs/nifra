import type { RequestBudget } from "@nifrajs/kit/budget"
import { EMPTY_PARAMS } from "@nifrajs/kit/router/router"
import { emitRequestErrorLog } from "@nifrajs/kit/server/bare-error-lane"
import { clientBodyErrorCode, UNLIMITED_BODY_BYTES } from "@nifrajs/kit/server/body"
import { pathnameOf, plainError } from "@nifrajs/kit/server/http"
import {
  CONTEXT_SET,
  EMPTY_RESPONSE_CONTROLS,
  getNeverAbortSignal,
  getUnboundedRequestBudget,
  isResponseResult,
  type ResponseResult,
} from "@nifrajs/kit/server/runtime-core"
import { plainValidationError } from "@nifrajs/kit/server/validation"
import type { StandardIssue, StandardResult, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { RawErrorHandler, RouteEntry } from "../internal/route-execution.ts"
import type { ProgramValidationKind } from "../internal/route-program.ts"
import type { Context, Platform } from "./context.ts"
import { RequestContext, readBodyFramedNow } from "./request-context.ts"
import type { CtxSet, MaybePromise, RawContext, RequestSource } from "./request-types.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import { BODY_ERROR, BODY_RESPONSE } from "./runtime-config.ts"

/** Hooks {@link beforeHandler} marked; the kernel keeps them after guards registered later. */
export type Wrap<T> = (response: Response | ResponseResult) => T
export function responseSet(ctx: RawContext): CtxSet {
  return ctx[CONTEXT_SET]() ?? EMPTY_RESPONSE_CONTROLS
}

export const LAST_BEFORE_HANDLE = new WeakSet<object>()

/**
 * Mark a `beforeHandle` hook to run just before the handler: a guard registered after it in the same
 * scope still goes ahead of it, so it only sees requests every guard admitted. A hook that answers
 * from stored state (an idempotency replay) needs this, or it would answer ahead of a later guard.
 */
export function beforeHandler<H extends (context: Context) => unknown>(hook: H): H {
  LAST_BEFORE_HANDLE.add(hook)
  return hook
}

export function contextlessBareError<Ctx, T>(
  state: RunnerHost<Ctx>,
  err: unknown,
  source: RequestSource,
  params: Record<string, string>,
  search: string | undefined,
  signal: AbortSignal,
  budget: RequestBudget,
  platform: Platform | undefined,
  wrapResponse: Wrap<T>,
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
    state.maxBodyBytes,
    state.protoPoisoning,
  )
  logRequestError(state, err, ctx)
  return internalErrorResponse(wrapResponse)
}

export function readAndValidateBody<Ctx>(
  state: RunnerHost<Ctx>,
  req: RequestSource,
  entry: RouteEntry,
  ctx: RawContext,
  bodySchema: StandardSchemaV1 = entry.schema!.body!,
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
        ? validation.then((result) => applyLifecycleValidation(state, entry, result, ctx, "body"))
        : applyLifecycleValidation(state, entry, validation, ctx, "body")
    } catch (error) {
      return Promise.reject(error)
    }
  }
  return readBodyFramedNow(
    req,
    bodyLimit ?? UNLIMITED_BODY_BYTES,
    state.protoPoisoning,
    validate,
    BODY_RESPONSE,
    BODY_ERROR,
    bodySchema,
    state.formOrigins,
  )
}

/** Apply validation and its recovery hook on the generic lifecycle lane. Recovery is completed
 * before derives/beforeHandle run, matching the body-only and query-only execution lanes. */
export function applyLifecycleValidation<Ctx>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  result: StandardResult<unknown>,
  ctx: RawContext,
  kind: ProgramValidationKind,
): MaybePromise<Response | ResponseResult | undefined> {
  if (result.issues === undefined) {
    const validated: Record<ProgramValidationKind, unknown> = ctx
    validated[kind] = result.value
    return undefined
  }
  const hook = entry.schema?.onValidationError ?? state.defaultOnValidationError
  if (hook === undefined) return plainValidationError(result.issues)
  const assign = (value: unknown): void => {
    const validated: Record<ProgramValidationKind, unknown> = ctx
    validated[kind] = value
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The validator hook sees the public view of the same live request context.
  const attempted = hook(result.issues, ctx as RawContext & Context, kind)
  if (attempted instanceof Promise) {
    return attempted.then((recovery) =>
      finishLifecycleValidationRecovery(entry, kind, result.issues!, recovery, assign),
    )
  }
  return finishLifecycleValidationRecovery(entry, kind, result.issues, attempted, assign)
}

export function finishLifecycleValidationRecovery(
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

/** Validate + run the handler for the bodyOnly path - shared by the inline fast path and the
 * streaming fallback. A method (not per-request closures) so the hot path allocates nothing
 * beyond the one `.then` continuation. */
export function finishBodyOnly<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  parsed: unknown,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
): MaybePromise<T> {
  try {
    const bodySchema = entry.schema!.body!
    const validation = bodySchema["~standard"].validate(parsed)
    if (validation instanceof Promise) {
      return awaitValidation(state, entry, "body", validation, ctx, finalize, wrapResponse)
    }
    const outcome = applyValidatedInput(
      state,
      entry,
      "body",
      validation,
      ctx,
      finalize,
      wrapResponse,
    )
    return outcome instanceof Promise
      ? outcome.catch((err) => handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse))
      : outcome
  } catch (err) {
    return handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse)
  }
}

export function executeHandler<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse?: (response: Response | ResponseResult) => T,
): MaybePromise<T> {
  if (entry.hasDecorations) Object.assign(ctx, entry.decorations)
  const handlerOutput = entry.handler(ctx)
  if (handlerOutput instanceof Promise) {
    return handlerOutput.then(
      (value) => finalize(value, responseSet(ctx), ctx),
      (err) => {
        if (wrapResponse) {
          return handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse)
        }
        throw err
      },
    )
  }
  return finalize(handlerOutput, responseSet(ctx), ctx)
}

export function handleValidationErrorRecovery<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  recovery: unknown,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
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
          return executeHandler(state, entry, ctx, finalize)
        })
      }
      if (validation.issues !== undefined)
        return wrapResponse(plainValidationError(validation.issues))
      ctx.body = validation.value
      return executeHandler(state, entry, ctx, finalize)
    }
    if (kind === "query" && entry.schema?.query) {
      const validation = entry.schema.query["~standard"].validate(recovery)
      if (validation instanceof Promise) {
        return validation.then(
          (settled) => {
            if (settled.issues !== undefined)
              return wrapResponse(plainValidationError(settled.issues))
            ctx.query = settled.value
            return executeHandler(state, entry, ctx, finalize, wrapResponse)
          },
          (err) => handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse),
        )
      }
      if (validation.issues !== undefined)
        return wrapResponse(plainValidationError(validation.issues))
      ctx.query = validation.value
      return executeHandler(state, entry, ctx, finalize, wrapResponse)
    }
  }
  return wrapResponse(plainValidationError(originalIssues))
}

export function awaitValidation<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  kind: "body" | "query",
  validation: Promise<StandardResult<unknown>>,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
): MaybePromise<T> {
  return validation.then(
    (result) => {
      try {
        const outcome = applyValidatedInput(state, entry, kind, result, ctx, finalize, wrapResponse)
        return outcome instanceof Promise
          ? outcome.catch((err) =>
              handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse),
            )
          : outcome
      } catch (err) {
        return handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse)
      }
    },
    (err) => handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse),
  )
}

export function applyValidatedInput<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  kind: "body" | "query",
  result: StandardResult<unknown>,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
): MaybePromise<T> {
  if (result.issues !== undefined) {
    const hook = entry.schema?.onValidationError ?? state.defaultOnValidationError
    if (hook) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The validator hook sees the public view of the same live request context.
      const recovery = hook(result.issues, ctx as RawContext & Context, kind)
      if (recovery instanceof Promise) {
        return recovery.then((rec) =>
          handleValidationErrorRecovery(
            state,
            entry,
            rec,
            ctx,
            finalize,
            wrapResponse,
            result.issues!,
            kind,
          ),
        )
      }
      return handleValidationErrorRecovery(
        state,
        entry,
        recovery,
        ctx,
        finalize,
        wrapResponse,
        result.issues,
        kind,
      )
    }
    return wrapResponse(plainValidationError(result.issues))
  }
  ctx[kind] = result.value
  return kind === "body"
    ? executeHandler(state, entry, ctx, finalize)
    : executeHandler(state, entry, ctx, finalize, wrapResponse)
}

/** Preserve the existing bounded body reader and its fail-closed framing/prototype checks. */
export function readProgramBody<Ctx>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  source: RequestSource,
  ctx: RawContext,
): MaybePromise<Response | ResponseResult | undefined> {
  const bodySchema = entry.program.bodySchema
  if (bodySchema === undefined) return Promise.resolve(plainError(415, "unsupported_media_type"))
  return readAndValidateBody(state, source, entry, ctx, bodySchema, entry.program.bodyLimit)
}

/**
 * Keep the ordinary thrown-error response independent from the caught value. Deliberate Response
 * control flow is handled by `renderBareError`; every other throw gets this fixed public envelope.
 */
export function internalErrorResponse<T>(wrapResponse: Wrap<T>): T {
  return wrapResponse(plainError(500, "internal_error"))
}

/** The `onError` chain, split off `handleLifecycleError` so its `await` costs only the routes
 * that registered a hook. A hook may return a custom response; otherwise the default 500 stands.
 * Never rejects: nothing outside it re-enters `onError`, so a hook that throws, or an answer that
 * cannot be rendered, is logged and answered here. */
export async function runErrorHooks<Ctx, T>(
  state: RunnerHost<Ctx>,
  hooks: readonly RawErrorHandler[],
  contract: RouteEntry["responseContract"],
  err: unknown,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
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
        logRequestError(state, err, ctx)
        logRequestError(state, hookError, ctx)
        return fallback === undefined ? wrapResponse(plainError(500, "internal_error")) : fallback()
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
      return await finishContractOutcome(state, ctx, finalize, wrapResponse, checked)
    } catch (finishError) {
      logRequestError(state, finishError, ctx)
      return wrapResponse(plainError(500, "internal_error"))
    }
  }
  const clientCode = clientBodyErrorCode(err)
  if (clientCode !== undefined) return wrapResponse(plainError(400, clientCode))
  logRequestError(state, err, ctx)
  return fallback === undefined ? wrapResponse(plainError(500, "internal_error")) : fallback()
}

/** Log an unhandled request error to the (redacting) logger - shared by the compiled route program and the
 * bare fast path (`bareError`) so both record the same fields. Never throws; never leaks. */
export function logRequestError<Ctx>(state: RunnerHost<Ctx>, err: unknown, ctx: RawContext): void {
  emitRequestErrorLog(state.logger, state.errorLogDetail, err, ctx)
}

/**
 * Bound the response time. On timeout we abort `ctx.signal` (so cancellation-aware
 * handlers can bail) and return 503; the in-flight work keeps running but its
 * result is discarded - JS can't forcibly cancel a promise.
 */
export function withTimeout<T>(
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

export function finishContractOutcome<Ctx, T>(
  state: RunnerHost<Ctx>,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  outcome: {
    readonly kind: "ok" | "warn" | "violation"
    readonly value?: unknown
    readonly message?: string
  },
): T {
  if (outcome.kind === "violation") {
    state.logger.error("response contract violation", {
      method: ctx.req.method,
      path: pathnameOf(ctx.req.url),
      detail: outcome.message,
    })
    return wrapResponse(plainError(500, "internal_error"))
  }
  if (outcome.kind === "warn") {
    state.logger.warn("response contract", {
      method: ctx.req.method,
      path: pathnameOf(ctx.req.url),
      detail: outcome.message,
    })
  }
  return finalize(outcome.value, responseSet(ctx), ctx)
}

/** An `onRequest` hook threw or rejected. No route has matched, so every `onError` the app holds
 * answers it, with a route-less context; otherwise the logged default 500, as for a handler. */
export function onRequestFailure<Ctx, T>(
  state: RunnerHost<Ctx>,
  err: unknown,
  source: RequestSource,
  platform: Platform | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
): MaybePromise<T> {
  if (err instanceof Response || isResponseResult(err)) return wrapResponse(err)
  const ctx = new RequestContext(
    source,
    EMPTY_PARAMS,
    undefined,
    getNeverAbortSignal(),
    getUnboundedRequestBudget(),
    platform,
    state.maxBodyBytes,
    state.protoPoisoning,
  )
  if (state.onErrorHooks.length === 0) {
    logRequestError(state, err, ctx)
    return internalErrorResponse(wrapResponse)
  }
  Object.assign(ctx, state.decorations)
  return runErrorHooks(state, state.onErrorHooks, undefined, err, ctx, finalize, wrapResponse)
}

/** Synchronous by design, and `MaybePromise` rather than `Promise` for the same reason: control flow
 * out of a lifecycle stage must not cost a promise. An `async` method allocates one and defers the
 * result a microtask even when every branch it takes returns immediately, which is the common case
 * here - a thrown `status(...)`/`Response`, or a route with no `onError` hook at all. Only the hook
 * loop, which may await, drops into `runErrorHooks`. */
export function handleLifecycleError<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  err: unknown,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  fallback?: () => T,
): MaybePromise<T> {
  // A *thrown* Response is deliberate control flow, not an error - a guard throws a redirect/401,
  // an action throws an error page. Send it as the same Response returned would be sent (Remix/
  // SvelteKit semantics): as built, plus the cookies the request queued, so a session set or
  // cleared before `throw redirect(...)` / `requireSession(...)` ships. Don't run onError or log
  // it as a 500.
  if (err instanceof Response && err !== ctx.jsonReply) return finalize(err, responseSet(ctx), ctx)
  // Same rule for a thrown `status(...)` or `c.json(...)`, which stay held to the route's contract.
  if (err instanceof Response || isResponseResult(err))
    return finishLifecycleContract(state, entry, ctx, finalize, wrapResponse, err)
  if (entry.onError.length === 0) {
    const clientCode = clientBodyErrorCode(err)
    if (clientCode !== undefined) return wrapResponse(plainError(400, clientCode))
    // Never crash the server or leak internals. The client gets a flat 500; the detail goes to the
    // (redacting) logger. Body-read failures and around-hook failures land here too.
    logRequestError(state, err, ctx)
    return fallback === undefined ? wrapResponse(plainError(500, "internal_error")) : fallback()
  }
  return runErrorHooks(
    state,
    entry.onError,
    entry.responseContract,
    err,
    ctx,
    finalize,
    wrapResponse,
    fallback,
  )
}

export function finishLifecycleContract<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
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
            return finishContractOutcome(state, ctx, finalize, wrapResponse, outcome)
          } catch (err) {
            return handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse)
          }
        },
        (err) => handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse),
      )
    }
    return finishContractOutcome(state, ctx, finalize, wrapResponse, checked)
  } catch (err) {
    return handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse)
  }
}
