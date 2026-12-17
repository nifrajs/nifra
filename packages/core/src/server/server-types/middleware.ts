import type { ResponseFinalization, WebMiddleware } from "@nifrajs/kit/web-hooks"
import type { Context } from "../context.ts"

/**
 * A bundle of lifecycle hooks applied together via {@link Server.use} - the unit
 * `@nifrajs/middleware` ships (cors, security headers, rate-limit). Every hook is
 * optional and wired to its lifecycle point; the hooks of several bundles run in the order the
 * bundles were applied. Middleware carrying a portable response tier must be marked with
 * `withResponseObserver()` from `@nifrajs/core/response-observer`, or the server must install
 * `responseObserver()` before the bundle is applied. Middleware is context-agnostic (sees the base
 * `Context`); `use` does no context-type merging.
 */
export type Middleware = WebMiddleware<Context>

export type { ResponseFinalization }
