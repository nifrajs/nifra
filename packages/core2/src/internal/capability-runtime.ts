import type { EffectCost } from "../ledger/types.ts"
import type { Draft } from "./draft.ts"
import type { EffectLifecycleObserver } from "./lifecycle-types.ts"

/** Key for the capability policy installed on a request context. */
export const CAPABILITY_GUARD = Symbol("nifra.capability.guard")
// Lowercase segments joined by `.`, `-` or `_`, so a snake_case tool name is a valid capability segment.
const CAPABILITY_ID = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/

/** Check the grammar for a capability identifier. */
export function validCapabilityId(value: string): boolean {
  return CAPABILITY_ID.test(value)
}

/** Describe capability use without recording a concrete request URL. */
export interface CapabilityUseEvent {
  readonly capability: string
  readonly method: string
  readonly path: string
}

/** Token-only metadata supplied to an asynchronous capability admission interceptor. */
export interface CapabilityInterceptorEvent extends CapabilityUseEvent {
  readonly effectId: string
  readonly signal: AbortSignal
  readonly target?: string
  readonly cost?: EffectCost
  readonly digest?: string
}

/** Server-owned identity binding for durable admission. Values are opaque tokens, never payloads. */
export interface CapabilityExecutionIdentity {
  readonly tenantId: string
  readonly principalId: string
}

/** Identity and metadata used for an approval decision. */
export interface CapabilityApprovalInput extends CapabilityExecutionIdentity {
  /** Signed token returned by the approval coordinator after the first suspended attempt. */
  readonly resumeToken?: string
}

/** Decide whether an effect can proceed. */
export interface CapabilityApprovalGate {
  authorize(input: {
    readonly effectId: string
    readonly capability: string
    readonly target?: string
    readonly digest?: string
    readonly identity: CapabilityExecutionIdentity
    readonly resumeToken?: string
    readonly signal: AbortSignal
  }): void | PromiseLike<void>
}

/** Durable, token-only journal seam. Implementations must fail closed on transition failure. */
export interface CapabilityExecutionJournal {
  intent(input: {
    readonly effectId: string
    readonly capability: string
    readonly target?: string
    readonly digest?: string
    readonly identity?: CapabilityExecutionIdentity
  }): void | PromiseLike<void>
  executing(effectId: string): void | PromiseLike<void>
  committed(effectId: string): void | PromiseLike<void>
  failed(
    effectId: string,
    input: { readonly began: boolean; readonly errorCode: string },
  ): void | PromiseLike<void>
}

/** Continue to the next admission policy. The owned effect runs only after the full chain admits. */
export type CapabilityInterceptorNext = () => Promise<void>

/** Wrap the continuation of an admission chain. */
export type CapabilityInterceptor = (
  event: CapabilityInterceptorEvent,
  next: CapabilityInterceptorNext,
) => void | PromiseLike<void>

/** Configure an admission interceptor. */
export interface AroundCapabilityOptions {
  /** Maximum admission time in milliseconds. Default 30_000. */
  readonly timeoutMs?: number
}

/** An interceptor with its registration settings. */
export interface RegisteredCapabilityInterceptor {
  readonly interceptor: CapabilityInterceptor
  readonly timeoutMs: number
}

/** Default time available to an admission interceptor. */
export const DEFAULT_CAPABILITY_INTERCEPTOR_TIMEOUT_MS = 30_000

/** Policy and observation hooks bound to a route. */
export interface CapabilityGuard {
  readonly allowed: readonly string[]
  readonly method: string
  readonly path: string
  readonly onUse?: (event: CapabilityUseEvent) => void
  readonly trackEffect?: (context: object, committed: boolean) => void
  readonly interceptors: readonly RegisteredCapabilityInterceptor[]
  readonly observers: readonly EffectLifecycleObserver[]
}

/** Validate the capability declarations for a route. */
export function normalizeRouteCapabilities(
  values: readonly string[] | undefined,
): readonly string[] {
  if (values === undefined) return Object.freeze([])
  if (!Array.isArray(values)) throw new TypeError("route capabilities must be an array")
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== "string" || !validCapabilityId(value)) {
      throw new Error(
        `route capabilities: invalid capability id ${JSON.stringify(value)} (use lowercase dot/dash/underscore segments)`,
      )
    }
    if (!seen.has(value)) {
      seen.add(value)
      out.push(value)
    }
  }
  return Object.freeze(out)
}

/** Bind the route declarations to the installed policy hooks. */
export function createCapabilityGuard(
  allowed: readonly string[],
  method: string,
  path: string,
  onUse: ((event: CapabilityUseEvent) => void) | undefined,
  trackEffect: ((context: object, committed: boolean) => void) | undefined,
  interceptors: readonly RegisteredCapabilityInterceptor[],
  observers: readonly EffectLifecycleObserver[],
): CapabilityGuard {
  const guard: Draft<CapabilityGuard> = { allowed, method, path, interceptors, observers }
  if (onUse !== undefined) guard.onUse = onUse
  if (trackEffect !== undefined) guard.trackEffect = trackEffect
  return Object.freeze(guard)
}
