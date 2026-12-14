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
