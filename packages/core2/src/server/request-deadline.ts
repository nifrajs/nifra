import { type HookDeadline, REQUEST_HOOK_TIMEOUT } from "./hook-deadline.ts"
import { withTimeout } from "./response-errors.ts"
import type { RunnerHost } from "./runner-host.ts"

export function requestHookDeadline<Ctx>(state: RunnerHost<Ctx>): HookDeadline | undefined {
  return state.requestTimeoutMs === 0
    ? undefined
    : { owner: state, at: Date.now() + state.requestTimeoutMs, controller: new AbortController() }
}

export function awaitRequestHook<T>(
  work: Promise<T>,
  deadline: HookDeadline | undefined,
): Promise<T | typeof REQUEST_HOOK_TIMEOUT> {
  if (deadline === undefined) return work
  return withTimeout<T | typeof REQUEST_HOOK_TIMEOUT>(
    work,
    deadline.controller,
    () => REQUEST_HOOK_TIMEOUT,
    Math.max(0, Math.ceil(deadline.at - Date.now())),
  )
}
