import type { RouteEntry } from "../../internal/route-execution.ts"

import type { IdempotencyResume } from "../../internal/route-program/runtime.ts"

import type { Platform, RouteSchema } from "../context.ts"

import type { RawContext, RequestSource } from "../request-types.ts"

import type { ResolvedIdempotency } from "./resolved.ts"

/** The injected idempotency implementation the kernel calls through when the plugin is installed. */
export interface IdempotencyRuntime {
  readonly trackEffect: (context: object, committed: boolean) => void
  /** Resolve a route's declared idempotency into a pinned store + defaults, or `undefined` when off. */
  resolve(
    schema: RouteSchema | undefined,
    authenticated: boolean,
    maxBodyBytes: number,
  ): ResolvedIdempotency | undefined
  /** Wrap an idempotent route's handler so the lane can tell a request rejected before it ran. */
  wrapHandler<C extends { readonly req: Request }>(
    handler: (context: C) => unknown,
  ): (context: C) => unknown
  /** Prepare the body lanes and release their owned reader on every response, error or deadline. */
  run(
    source: RequestSource,
    platform: Platform | undefined,
    execute: (request: Request) => Response | Promise<Response>,
  ): Promise<Response>
  /**
   * The dedupe gate, entered from inside the route program: after authentication on an auth-first
   * route, first on any other, and always under the request deadline. It reads the key, fingerprints
   * the payload, consults the store, then resumes the program, replays, or rejects.
   */
  gate(
    entry: RouteEntry,
    ctx: RawContext,
    wrapResponse: (response: Response) => Response,
    resume: IdempotencyResume<Response>,
    fail: (error: unknown) => Response | Promise<Response>,
  ): Promise<Response>
}
export type { ResolvedIdempotency }
