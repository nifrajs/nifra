import { plainError } from "./http.ts"
import { recordRequestReplacement } from "./request-lineage.ts"
import type { RequestSource } from "./request-types.ts"
import { claimHandedOver } from "./respond.ts"
import { type ResponseResult, requestOf } from "./runtime-core.ts"
export const REQUEST_HOOK_TIMEOUT = Symbol("nifra.requestHookTimeout")
export interface HookDeadline {
  /** The app that set it: a request can pass through several. */
  readonly owner: object
  readonly at: number
  readonly controller: AbortController
}
export function hookDeadlineExpired(deadline: HookDeadline | undefined): boolean {
  if (deadline === undefined || Date.now() < deadline.at) return false
  deadline.controller.abort()
  return true
}
export const HOOK_EXPIRY = Symbol()
export type HookRequest = Request & {
  [HOOK_EXPIRY]?: {
    readonly deadline: HookDeadline
    /** Deadlines of the apps that forwarded this request here. */
    readonly outer: readonly HookDeadline[] | undefined
    signal?: AbortSignal
  }
}
export function readHookSignal(this: HookRequest): AbortSignal {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only `attachHookSignal` installs this getter, after setting the state.
  const state = this[HOOK_EXPIRY] as NonNullable<HookRequest[typeof HOOK_EXPIRY]>
  if (state.signal !== undefined) return state.signal
  const signals = [
    // The prototype's getter, so a request served twice does not chain its earlier deadline.
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every Request class declares `signal` on its prototype.
    Reflect.get(Object.getPrototypeOf(this), "signal", this) as AbortSignal,
    state.deadline.controller.signal,
  ]
  if (state.outer !== undefined)
    for (const outer of state.outer) signals.push(outer.controller.signal)
  state.signal = AbortSignal.any(signals)
  return state.signal
}
export function attachHookSignal(request: HookRequest, deadline: HookDeadline): void {
  const previous = request[HOOK_EXPIRY]
  // Another app's live deadline still applies. An expired one, or this app's own, is from an
  // exchange that is over.
  const outer =
    previous &&
    [...(previous.outer ?? []), previous.deadline].filter(
      (other) => other.owner !== deadline.owner && !other.controller.signal.aborted,
    )
  request[HOOK_EXPIRY] = { deadline, outer }
  Object.defineProperty(request, "signal", { configurable: true, get: readHookSignal })
}
export function replaceHookRequest(
  replacement: Request,
  seen: Request,
  original: Request,
  initial: RequestSource,
  deadline: HookDeadline | undefined,
  responseRequests: WeakMap<Request, Request>,
): RequestSource {
  // Restoring the original reuses the source that already owns its body.
  let current = initial
  if (replacement !== original && replacement !== requestOf(initial)) {
    recordRequestReplacement(replacement, seen)
    if (deadline !== undefined) attachHookSignal(replacement, deadline)
    current = replacement
  }
  const next = requestOf(current)
  if (next === original) responseRequests.delete(original)
  else responseRequests.set(original, next)
  return current
}
export function earlyAnswer<T>(
  answer: Response | ResponseResult,
  wrapResponse: (response: Response | ResponseResult) => T,
): T {
  return answer instanceof Response && !claimHandedOver(answer)
    ? wrapResponse(plainError(500, "internal_error"))
    : wrapResponse(answer)
}
