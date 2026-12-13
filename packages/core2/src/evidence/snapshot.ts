import { canonicalJson } from "../canonical-json.ts"
import { sha256Hex } from "../internal/hex.ts"
import { type ReflectedMount, reflectMounts, reflectRoutes } from "../reflection.ts"
import {
  assuranceOf,
  capabilitiesOf,
  evidenceRouteOf,
  keyOf,
  type Mutable,
  sortByRoute,
} from "./project.ts"
import type { ProjectEvidenceOptions, ProjectEvidenceSnapshot } from "./types.ts"

/** Build the canonical snapshot from reflection and already-evaluated offline reports. */
export function snapshotProjectEvidence(
  source: unknown,
  options: ProjectEvidenceOptions = {},
): ProjectEvidenceSnapshot {
  const locations = options.sourceLocations
  const assurance = assuranceOf(options.assurance)
  const capabilities = capabilitiesOf(options.capabilities)
  const reflected = options.routes ?? reflectRoutes(source)
  const routes = sortByRoute(
    // Importantly, this is the only reflection pass for this snapshot. Every projection can consume
    // the result instead of independently asking the app for `.routes()` and re-shaping schemas.
    reflected.map((route) =>
      evidenceRouteOf(route, locations?.get(keyOf(route.method, route.path))),
    ),
  )
  const out: Mutable<ProjectEvidenceSnapshot> = {
    version: 1,
    routes,
    ...mountsPart(options.mounts ?? reflectMounts(source)),
  }
  if (assurance !== undefined) out.assurance = assurance
  if (capabilities !== undefined) out.capabilities = capabilities
  return Object.freeze(out)
}

/** The snapshot's `mounts` field, sorted, and absent when empty so a mount-free app's snapshot (and its
 * manifest hash) is unchanged. */
export const mountsPart = (
  mounts: readonly ReflectedMount[],
): { readonly mounts?: readonly ReflectedMount[] } =>
  mounts.length === 0
    ? {}
    : {
        mounts: Object.freeze(
          [...mounts].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
        ),
      }

/** Stable JSON for logs, MCP, generated artifacts, and snapshot tests. */
export function serializeProjectEvidence(snapshot: ProjectEvidenceSnapshot): string {
  return canonicalJson(snapshot)
}

/** SHA-256 of the canonical snapshot, useful as a cheap freshness/reference token. */
export async function digestProjectEvidence(snapshot: ProjectEvidenceSnapshot): Promise<string> {
  return sha256Hex(serializeProjectEvidence(snapshot))
}
