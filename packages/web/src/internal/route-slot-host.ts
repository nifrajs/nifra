import type { StandardSchemaV1 } from "@nifrajs/core/server"
import type { MatchChain } from "../render-seam.ts"
import type { ClientRouter } from "../router.ts"

export const ROUTE_SLOT_RUNTIME_KEY = Symbol.for("nifra.web.route-slot-runtime")
export const ROUTE_SLOT_REFRESH_KEY = Symbol.for("nifra.rs")

export type RouteSlotRouter = Pick<
  ClientRouter,
  "match" | "loadModule" | "routeSlotsFor" | "routePattern"
>

export interface RouteSlotRuntime {
  readonly router: RouteSlotRouter
  readonly routes: Readonly<Record<string, readonly unknown[]>>
  readonly searchSchemas:
    | Readonly<Record<string, readonly (StandardSchemaV1 | undefined)[]>>
    | undefined
  readonly matchChains: Readonly<Record<string, MatchChain>> | undefined
}

/**
 * Install the active router tables for `<RouteSlot>` without pulling the full slot loader into
 * applications that never mount a slot.
 */
export function setRouteSlotRuntime(runtime: RouteSlotRuntime): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: globalThis stores only this module's RouteSlotRuntime under the symbol key.
  const prev = Reflect.get(globalThis, ROUTE_SLOT_RUNTIME_KEY) as RouteSlotRuntime | undefined
  Reflect.set(globalThis, ROUTE_SLOT_RUNTIME_KEY, runtime)
  if (
    prev === undefined ||
    prev.router !== runtime.router ||
    prev.routes !== runtime.routes ||
    prev.searchSchemas !== runtime.searchSchemas ||
    prev.matchChains !== runtime.matchChains
  ) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route-slot-runtime registers its zero-arg store refresh callback under this symbol key.
    ;(Reflect.get(globalThis, ROUTE_SLOT_REFRESH_KEY) as (() => void) | undefined)?.()
  }
}
