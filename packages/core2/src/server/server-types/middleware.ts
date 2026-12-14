import type { ResponseFinalization, WebMiddleware } from "@nifrajs/kit/web-hooks"
import type { Context } from "../context.ts"

/**
 * A bundle of lifecycle hooks applied together via {@link Server.use} - the unit
 * `@nifrajs/middleware` ships (cors, security headers, rate-limit). Every hook is
 * optional and wired to its lifecycle point.
 */
export type Middleware = WebMiddleware<Context>

export type { ResponseFinalization }
