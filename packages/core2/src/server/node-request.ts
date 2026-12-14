import type { Platform } from "./context.ts"
import type { Wrap } from "./fused-validation.ts"
import {
  earlyAnswer,
  type HookDeadline,
  hookDeadlineExpired,
  REQUEST_HOOK_TIMEOUT,
} from "./hook-deadline.ts"
import { nodeRequestContextOf } from "./node-context.ts"
import type { NodeRequestContext } from "./node-outcome-hook.ts"
import { awaitRequestHook, requestHookDeadline } from "./request-deadline.ts"
import type { MaybePromise, RequestSource } from "./request-types.ts"
import { onRequestFailure } from "./response-errors.ts"
import { routeAndRun } from "./routing.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import type { EnvOf } from "./runtime-flags.ts"

/** Node-native request hook walk. A header-only hook can inspect the lazy source without forcing a
 * Web `Request`; arbitrary request rewrites and full Web hooks use `runWithOnRequest`. */
export function runWithNodeRequest<Ctx, T>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
): MaybePromise<T> {
  const deadline = requestHookDeadline(state)
  const hooks = state.onNodeRequestHooks
  const request = nodeRequestContextOf(state, source)
  for (let i = 0; i < hooks.length; i++) {
    const hook = hooks[i]!
    let outcome: MaybePromise<Response | undefined>
    try {
      outcome = hook(request, platform)
    } catch (err) {
      return onRequestFailure(state, err, source, platform, finalize, wrapResponse)
    }
    if (outcome instanceof Promise) {
      return awaitRequestHook(outcome, deadline).then(
        (early) =>
          early === REQUEST_HOOK_TIMEOUT
            ? onTimeout()
            : continueNodeRequest(
                state,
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
        (err) => onRequestFailure(state, err, source, platform, finalize, wrapResponse),
      )
    }
    if (hookDeadlineExpired(deadline)) return onTimeout()
    if (outcome !== undefined) return earlyAnswer(outcome, wrapResponse)
  }
  return routeAndRun(
    state,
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

export async function continueNodeRequest<Ctx, T>(
  state: RunnerHost<Ctx>,
  first: Response | undefined,
  nextIndex: number,
  request: NodeRequestContext,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
  deadline: HookDeadline | undefined,
): Promise<T> {
  if (hookDeadlineExpired(deadline)) return onTimeout()
  if (first !== undefined) return earlyAnswer(first, wrapResponse)
  for (let i = nextIndex; i < state.onNodeRequestHooks.length; i++) {
    const hook = state.onNodeRequestHooks[i]!
    let early: Response | undefined | typeof REQUEST_HOOK_TIMEOUT
    try {
      const outcome = hook(request, platform)
      early = outcome instanceof Promise ? await awaitRequestHook(outcome, deadline) : outcome
    } catch (err) {
      return onRequestFailure(state, err, source, platform, finalize, wrapResponse)
    }
    if (early === REQUEST_HOOK_TIMEOUT || hookDeadlineExpired(deadline)) return onTimeout()
    if (early !== undefined) return earlyAnswer(early, wrapResponse)
  }
  return routeAndRun(
    state,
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

export function canUseNodeRequestHooks<Ctx>(state: RunnerHost<Ctx>): boolean {
  return state.onRequestHooks.length > 0 && state.nodeRequestHooksComplete
}
