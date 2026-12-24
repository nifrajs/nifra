import type { CtxSet } from "./server/request-fields.ts"
import type { CONTEXT_REQUEST, CONTEXT_SET } from "./server/runtime-core.ts"

/** A handler result available immediately or through a promise. */
export type MaybePromise<T> = T | Promise<T>

export type { CtxSet, RequestSource } from "./server/request-fields.ts"

/** Context access used when finalizing a response without forcing the lazy set. */
export interface RawContext {
  readonly [CONTEXT_SET]: () => CtxSet | undefined
  readonly [CONTEXT_REQUEST]: Request
}

/** Runtime bindings and request lifetime supplied by a platform adapter. */
export interface Platform<Env = unknown> {
  readonly env?: Env
  readonly waitUntil?: (promise: Promise<unknown>) => void
  readonly clientIp?: string | undefined
}

/** The error sink consumed by request error logging. */
export interface Logger {
  error(message: string, fields?: Record<string, unknown>): void
}

/** A validation issue with an optional path through the input. */
export interface StandardIssue {
  readonly message: string
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined
}

/** A request handler that a plugin can wrap while retaining its concrete host type. */
export interface PluginHost {
  fetch(request: Request): MaybePromise<Response>
}

/**
 * The outcome of a capacity-admission decision. `admitted` requests carry a `release` the server calls
 * exactly once when the response is finalized; a shed request carries a ready `429` Response.
 */
export type AdmissionDecision =
  | { readonly admitted: true; release(): void }
  | { readonly admitted: false; readonly response: Response }

/**
 * A capacity-admission gate. Decides, per request, whether the instance has capacity to run it now -
 * bounding *concurrency*, which rate limits (frequency) and deadlines (duration) do not. Provide an
 * implementation (see `@nifrajs/middleware`'s `createAdmissionController`) as `ServerOptions.admission`.
 *
 * Enabling it trades the fused native-route lane for native matching + this gate (the gate cannot be a
 * per-request `onRequest` hook without disabling native routes entirely); when unset, the request path
 * is untouched.
 */
export interface AdmissionController {
  admit(req: Request): AdmissionDecision | Promise<AdmissionDecision>
}
