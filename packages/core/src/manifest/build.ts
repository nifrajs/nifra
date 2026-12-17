import { snapshotProjectEvidence } from "../evidence.ts"
import { codeUnitOrder } from "../internal/code-unit-order.ts"
import { sha256Hex } from "../internal/hex.ts"
import { canonicalManifest } from "./format.ts"
import type { BuildNifraManifestInput, NifraManifest, NifraManifestRoute } from "./types.ts"

/** Index a manifest route by method and path. */
export const routeKey = (method: string, path: string): string => `${method.toUpperCase()}\n${path}`

const sortedStrings = (values: Iterable<string>): readonly string[] =>
  Object.freeze([...new Set(values)].sort())

/** Build one fail-closed, deterministic manifest from already-evaluated assurance reports. */
export async function buildNifraManifest(input: BuildNifraManifestInput): Promise<NifraManifest> {
  if (input.evidence === undefined && input.source === undefined) {
    throw new TypeError("nifra manifest: source or canonical evidence is required")
  }
  if (input.assurance !== undefined && !input.assurance.ok) {
    throw new Error("nifra manifest: refusing to emit failing route assurance")
  }
  if (input.evidence?.assurance !== undefined && !input.evidence.assurance.ok) {
    throw new Error("nifra manifest: refusing to emit failing route assurance")
  }
  if (input.capabilities !== undefined && !input.capabilities.ok) {
    throw new Error("nifra manifest: refusing to emit failing capability assurance")
  }
  if (input.evidence?.capabilities !== undefined && !input.evidence.capabilities.ok) {
    throw new Error("nifra manifest: refusing to emit failing capability assurance")
  }
  const evidence =
    input.evidence ??
    snapshotProjectEvidence(input.source, {
      ...(input.assurance === undefined ? undefined : { assurance: input.assurance }),
      ...(input.capabilities === undefined ? undefined : { capabilities: input.capabilities }),
    })
  const reflected = new Map(
    evidence.routes.map((route) => [routeKey(route.method, route.path), route]),
  )
  const assured = new Map(
    (evidence.assurance?.routes ?? input.assurance?.routes ?? []).map((route) => [
      routeKey(route.method, route.path),
      route,
    ]),
  )
  const capable = new Map(
    (evidence.capabilities?.routes ?? input.capabilities?.routes ?? []).map((route) => [
      routeKey(route.method, route.path),
      route,
    ]),
  )
  const routes = evidence.routes
    .map((route): NifraManifestRoute => {
      const key = routeKey(route.method, route.path)
      const reflection = reflected.get(key)
      const assurance = assured.get(key)
      const capabilities = capable.get(key)
      return {
        method: route.method.toUpperCase(),
        path: route.path,
        ...(route.schema !== undefined ? { schema: route.schema } : undefined),
        ...(assurance !== undefined
          ? {
              assurance: {
                ...(assurance.rule !== undefined ? { rule: assurance.rule } : undefined),
                evidence: Object.freeze(
                  [...assurance.evidence]
                    .map((item) => ({ id: item.id, source: item.source }))
                    .sort((a, b) => codeUnitOrder(a.id, b.id) || codeUnitOrder(a.source, b.source)),
                ),
              },
            }
          : undefined),
        ...(capabilities !== undefined
          ? {
              capabilities: {
                declared: sortedStrings(capabilities.declared),
                evidenced: sortedStrings(capabilities.evidence.map((item) => item.id)),
                unproven: sortedStrings(capabilities.unproven),
                covered: capabilities.covered,
              },
            }
          : undefined),
        ...(reflection?.classification !== undefined
          ? { classification: reflection.classification }
          : undefined),
      }
    })
    .sort((a, b) => codeUnitOrder(a.path, b.path) || codeUnitOrder(a.method, b.method))
  const body = Object.freeze({ manifestVersion: 1 as const, routes: Object.freeze(routes) })
  return Object.freeze({ ...body, contentHash: await sha256Hex(canonicalManifest(body)) })
}
