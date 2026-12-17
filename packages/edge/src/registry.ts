import type { Params, RoutePaths } from "@nifrajs/kit/paths"
import type { Method } from "@nifrajs/kit/router"

/** Describe each concrete path on the chain without adding runtime properties. */
export interface AddRoute<Path extends string, Verb extends Method, Out, Body = never> {
  readonly "~nifraEdgeRoutes": {
    readonly [P in RoutePaths<Path>]: {
      readonly [V in Verb]: {
        readonly params: Params<P>
        readonly query: never
        readonly body: Body
        readonly output: Awaited<Out>
        readonly sse: never
        readonly responses: { 200: Awaited<Out> }
      }
    }
  }
}
