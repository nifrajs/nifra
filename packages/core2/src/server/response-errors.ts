import type { RawErrorHandler, RouteEntry } from "../internal/route-execution.ts"
import { EMPTY_PARAMS } from "../router/router.ts"
import { emitRequestErrorLog } from "./bare-error-lane.ts"
import { clientBodyErrorCode } from "./body.ts"
import type { Platform } from "./context.ts"
import { responseSet, type Wrap } from "./fused-validation.ts"
import { pathnameOf, plainError } from "./http.ts"
import { RequestContext } from "./request-context.ts"
import type { MaybePromise, RawContext, RequestSource } from "./request-types.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import { getNeverAbortSignal, getUnboundedRequestBudget, isResponseResult } from "./runtime-core.ts"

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
