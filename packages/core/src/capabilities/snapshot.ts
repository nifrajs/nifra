import { CAPABILITY_GUARD, type CapabilityGuard } from "../internal/capability-runtime.ts"
import { codeUnitOrder } from "../internal/code-unit-order.ts"
import type {
  CapabilityAssuranceReport,
  CapabilitySnapshot,
  CapabilitySnapshotRoute,
} from "./types.ts"

/**
 * Read the route's token-only declaration for admission plugins. This intentionally exposes neither
 * the request nor runtime evidence; it is the stable public seam for private entitlement policy.
 */
export function declaredCapabilities(context: object): readonly string[] {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The route installer owns this optional symbol and stores a CapabilityGuard.
  const guard = (context as { readonly [CAPABILITY_GUARD]?: CapabilityGuard })[CAPABILITY_GUARD]
  return guard?.allowed ?? Object.freeze([])
}

/** Deterministic, PII-free lockfile material. */
export function snapshotCapabilities(report: CapabilityAssuranceReport): CapabilitySnapshot {
  const routes = report.routes
    .map(
      (route): CapabilitySnapshotRoute => ({
        method: route.method,
        path: route.path,
        declared: Object.freeze([...route.declared].sort()),
        evidenced: Object.freeze([...new Set(route.evidence.map((item) => item.id))].sort()),
        unproven: Object.freeze([...route.unproven].sort()),
        ...(route.classification !== undefined
          ? { classification: route.classification }
          : undefined),
        ...(route.analysis !== undefined ? { analysis: route.analysis } : undefined),
      }),
    )
    .sort((a, b) => codeUnitOrder(a.path, b.path) || codeUnitOrder(a.method, b.method))
  return Object.freeze({ nifraCapabilities: 1, routes: Object.freeze(routes) })
}
