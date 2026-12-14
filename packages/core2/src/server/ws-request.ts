import type { Platform } from "./context.ts"
import type { MaybePromise, OnRequestResult } from "./request-types.ts"
import { webResponseOf } from "./route-scope.ts"
import type { RunnerHost } from "./runner-host.ts"
import type { EnvOf } from "./runtime-flags.ts"

/**
 * Resolve a WebSocket upgrade - the seam every serving adapter uses. Returns `pass` (not a WS
 * upgrade for a registered route → handle as normal HTTP), `reject` (a WS route matched but
 * `upgrade()` rejected, or the path was malformed → return `response`), or `upgrade` (perform the
 * runtime upgrade, then dispatch the native socket's events to `handler`, seeding `ws.data` with
 * `data`). Runs the route's `upgrade(c)` guard in a real request context. Synchronous unless
 * `upgrade()` is async; a throw rejects with a flat 500 (no detail leaked).
 */
export function runWebSocketRequestHooks<Ctx>(
  state: RunnerHost<Ctx>,
  req: Request,
  platform?: Platform<EnvOf<Ctx>>,
): MaybePromise<Request | Response> {
  let current = req
  for (let i = 0; i < state.onRequestHooks.length; i++) {
    const hook = state.onRequestHooks[i]
    if (hook === undefined) return current
    const outcome = hook(current, platform)
    if (outcome instanceof Promise) {
      return outcome.then((first) =>
        continueWebSocketRequestHooks(state, first, i + 1, current, platform),
      )
    }
    if (outcome instanceof Request) {
      current = outcome
      continue
    }
    if (outcome !== undefined) return webResponseOf(outcome)
  }
  return current
}

export async function continueWebSocketRequestHooks<Ctx>(
  state: RunnerHost<Ctx>,
  first: OnRequestResult,
  start: number,
  current: Request,
  platform?: Platform<EnvOf<Ctx>>,
): Promise<Request | Response> {
  let next = current
  let outcome = first
  for (let i = start; ; i++) {
    if (outcome instanceof Request) next = outcome
    else if (outcome !== undefined) return webResponseOf(outcome)
    if (i >= state.onRequestHooks.length) return next
    const hook = state.onRequestHooks[i]
    if (hook === undefined) return next
    outcome = await hook(next, platform)
  }
}
