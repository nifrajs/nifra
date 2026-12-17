import { diffErrors, diffSchemaSection } from "./fields.ts"
import type { RouteChange, RouteSnapshot, RoutesDiff } from "./types.ts"

const routeKey = (route: RouteSnapshot): string => `${route.method.toUpperCase()} ${route.path}`

/**
 * Diff two route snapshots (`snapshotRoutes` output, possibly restored from JSON). Every change is
 * classified breaking/compatible/info; `hasBreaking` is the CI-gate bit.
 */
export function diffRouteSnapshots(
  before: readonly RouteSnapshot[],
  after: readonly RouteSnapshot[],
): RoutesDiff {
  const changes: RouteChange[] = []
  const afterByKey = new Map(after.map((route) => [routeKey(route), route]))
  const beforeKeys = new Set(before.map((route) => routeKey(route)))
  for (const beforeRoute of before) {
    const afterRoute = afterByKey.get(routeKey(beforeRoute))
    if (afterRoute === undefined) {
      changes.push({
        severity: "breaking",
        method: beforeRoute.method,
        path: beforeRoute.path,
        section: "route",
        message: "route removed",
      })
      continue
    }
    const method = beforeRoute.method
    const path = beforeRoute.path
    const beforeSchema = beforeRoute.schema ?? {}
    const afterSchema = afterRoute.schema ?? {}
    for (const section of ["headers", "cookies", "body", "query", "params"] as const) {
      diffSchemaSection(
        { method, path, section, direction: "request", changes },
        beforeSchema[section],
        afterSchema[section],
      )
    }
    for (const section of ["response", "sse"] as const) {
      diffSchemaSection(
        { method, path, section, direction: "response", changes },
        beforeSchema[section],
        afterSchema[section],
      )
    }
    diffErrors(method, path, changes, beforeSchema.errors, afterSchema.errors)
  }
  for (const afterRoute of after) {
    if (beforeKeys.has(routeKey(afterRoute))) continue
    changes.push({
      severity: "compatible",
      method: afterRoute.method,
      path: afterRoute.path,
      section: "route",
      message: "route added",
    })
  }
  return { changes, hasBreaking: changes.some((change) => change.severity === "breaking") }
}
