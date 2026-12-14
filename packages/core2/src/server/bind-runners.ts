import type { CatalogRoute } from "../internal/route-catalog.ts"
import { UNLIMITED_BODY_BYTES } from "./body.ts"
import { buildFusedBodyRunner, buildFusedBodyWeb } from "./fused-body.ts"
import { buildFusedQueryWeb } from "./fused-query.ts"
import { type FusedHooks, isContextlessNoArgArrow } from "./fused-validation.ts"
import { buildFusedWeb } from "./fused-web.ts"
import { buildFusedLifecycleRunner } from "./node-lifecycle.ts"
import type { RunnerHost } from "./runner-host.ts"
import { buildFusedLifecycleWeb } from "./web-lifecycle.ts"

/** A fused renderer closes over runtime services to keep its seven-argument JSC fast path. Merging
 * rebinds that closure once to the executing server; generic plans already receive the runtime. */
export function bindFusedRuntime<Ctx>(state: RunnerHost<Ctx>, route: CatalogRoute): CatalogRoute {
  const { entry } = route
  if (entry.execution.fusedWeb === undefined) return route
  // Rebuild with the SAME builder that produced the closure - rebinding a query-fused route as
  // bare would silently drop its validation.
  const lane = entry.execution.fusedLane
  // Type-erase the lane so each `===` branch sees the full union, not the narrowed remainder.
  const laneName: string | undefined = lane
  const lifecycle =
    laneName === "hooks" ||
    laneName === "inputs" ||
    (laneName === "query" && entry.schema?.params !== undefined)
  const hooks: FusedHooks | undefined = lifecycle
    ? {
        handler: entry.handler,
        derives: entry.derives,
        befores: entry.beforeHandle,
        afters: entry.afterHandle,
        errors: entry.onError,
        decorations: entry.hasDecorations ? entry.decorations : undefined,
      }
    : undefined
  const fusedBody =
    laneName === "body"
      ? buildFusedBodyRunner(
          state,
          entry.handler,
          entry.schema!.body!,
          entry.schema?.params,
          entry.hasDecorations ? entry.decorations : undefined,
          entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
        )
      : hooks !== undefined
        ? buildFusedLifecycleRunner(
            state,
            hooks,
            entry.schema,
            entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
          )
        : undefined
  const fusedWeb =
    laneName === "body"
      ? buildFusedBodyWeb(state, fusedBody!)
      : laneName === "query"
        ? buildFusedQueryWeb(
            state,
            entry.handler,
            entry.hasDecorations ? entry.decorations : undefined,
            entry.schema?.query,
            entry.schema?.params,
            entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
          )
        : hooks !== undefined
          ? buildFusedLifecycleWeb(
              state,
              hooks,
              fusedBody!,
              entry.schema,
              entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
            )
          : buildFusedWeb(
              state,
              entry.handler,
              entry.hasDecorations ? entry.decorations : undefined,
              isContextlessNoArgArrow(entry.handler),
              entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
            )
  return {
    ...route,
    entry: {
      ...entry,
      execution: Object.freeze({ ...entry.execution, fusedWeb, fusedBody }),
    },
  }
}
