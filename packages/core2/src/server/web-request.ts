import type { Platform } from "./context.ts"
import type { Wrap } from "./fused-validation.ts"
import {
  attachHookSignal,
  earlyAnswer,
  type HookDeadline,
  hookDeadlineExpired,
  REQUEST_HOOK_TIMEOUT,
  replaceHookRequest,
} from "./hook-deadline.ts"
import type { MatchedRoute } from "./native-table.ts"
import { awaitRequestHook, requestHookDeadline } from "./request-deadline.ts"
import type { MaybePromise, OnRequestResult, RequestSource } from "./request-types.ts"
import { onRequestFailure } from "./response-errors.ts"
import { routeAndRun } from "./routing.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import { requestOf } from "./runtime-core.ts"
import type { EnvOf } from "./runtime-flags.ts"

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
