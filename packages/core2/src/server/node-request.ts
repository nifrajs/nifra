import { requestOf } from "@nifrajs/kit/server/runtime-core"
import type { Platform } from "./context.ts"
import {
  awaitRequestHook,
  earlyAnswer,
  type HookDeadline,
  hookDeadlineExpired,
  REQUEST_HOOK_TIMEOUT,
  requestHookDeadline,
} from "./hook-lifecycle.ts"
import { routeAndRun, type Wrap } from "./hot-runner.ts"
import type { NodeRequestContext } from "./node-outcome-hook.ts"
import type { MaybePromise, RequestSource } from "./request-types.ts"
import { onRequestFailure } from "./route-lanes.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import type { EnvOf } from "./runtime-config.ts"

export function takeResponseRequest<Ctx>(state: RunnerHost<Ctx>, source: RequestSource): Request {
  const tracked = state.responseSources.get(source)
  if (tracked !== undefined) {
    state.responseSources.delete(source)
    const rewritten = state.responseRequests.get(tracked)
    if (rewritten !== undefined) {
      state.responseRequests.delete(tracked)
      return rewritten
    }
    return tracked
  }
  const request = requestOf(source)
  const rewritten = state.responseRequests.get(request)
  if (rewritten === undefined) return request
  state.responseRequests.delete(request)
  return rewritten
}

/**
 * The NodeRequestContext for a source, MEMOIZED per source so the request twins and the response
 * twins receive the exact same object within one request - that identity is the documented
 * contract stateful twins key their WeakMaps on. An adapter source (which already speaks the
 * interface) is returned as-is; a plain `Request` source (a direct `resolveNode` caller) gets one
 * cached wrapper.
 */
export function nodeRequestContextOf<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
): NodeRequestContext {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the direct Node request source implements the lazy header accessor.
  if (source.header !== undefined) return source as NodeRequestContext
  let context = state.nodeContexts.get(source)
  if (context === undefined) {
    const request = requestOf(source)
    context = {
      method: request.method,
      url: request.url,
      header: (name) => request.headers.get(name),
    }
    state.nodeContexts.set(source, context)
  }
  return context
}

/** Preserve the request visible to generic onRequest hooks for paired native response hooks. */
export function takeNodeResponseRequest<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
): NodeRequestContext {
  const tracked = state.responseSources.get(source)
  if (tracked !== undefined) {
    state.responseSources.delete(source)
    const rewritten = state.responseRequests.get(tracked)
    if (rewritten !== undefined) {
      state.responseRequests.delete(tracked)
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
  return nodeRequestContextOf(state, source)
}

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
