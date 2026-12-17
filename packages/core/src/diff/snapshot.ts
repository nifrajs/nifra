import { type ProjectEvidenceSnapshot, reflectedRoutesFromEvidence } from "../evidence.ts"
import { mapSchemaParts } from "../internal/schema-parts.ts"
import {
  type JsonSchema,
  type ReflectedRoute,
  type ReflectedSchemaField,
  reflectRoutes,
} from "../reflection.ts"
import type { RouteSnapshot, RouteSnapshotSchema, SchemaSnapshot } from "./types.ts"

const schemaSnapshot = (
  reflection:
    | {
        readonly jsonSchema?: JsonSchema | undefined
        readonly fields?: readonly ReflectedSchemaField[] | undefined
      }
    | undefined,
): SchemaSnapshot | undefined => {
  if (reflection === undefined) return undefined
  return {
    ...(reflection.jsonSchema !== undefined ? { jsonSchema: reflection.jsonSchema } : undefined),
    ...(reflection.fields !== undefined ? { fields: reflection.fields } : undefined),
  }
}

/** Snapshot an app's routes (anything `reflectRoutes` accepts) as plain JSON. */
export function snapshotRoutes(source: unknown): readonly RouteSnapshot[] {
  // Preserve the historical registration order of this low-level helper. The canonical evidence
  // seam intentionally sorts routes for persistence, while callers using snapshotRoutes directly
  // may use the order to compare a live reflection with an older baseline.
  return reflectRoutes(source).map((route) => snapshotRoute(route))
}

/** Snapshot routes from an existing canonical project-evidence pass. */
export function snapshotRoutesFromEvidence(
  evidence: ProjectEvidenceSnapshot,
): readonly RouteSnapshot[] {
  return reflectedRoutesFromEvidence(evidence).map((route) => snapshotRoute(route))
}

const snapshotRoute = (route: ReflectedRoute): RouteSnapshot => {
  const schema = route.schema
  if (schema === undefined) return { method: route.method, path: route.path }
  const errors: Record<string, SchemaSnapshot> = {}
  for (const [status, reflection] of Object.entries(schema.errors ?? {})) {
    const snapped = schemaSnapshot(reflection)
    if (snapped !== undefined) errors[status] = snapped
  }
  const sse = schemaSnapshot(schema.sse)
  const snapped: RouteSnapshotSchema = {
    ...mapSchemaParts(schema, schemaSnapshot),
    ...(sse !== undefined ? { sse } : undefined),
    ...(Object.keys(errors).length > 0 ? { errors } : undefined),
  }
  return {
    method: route.method,
    path: route.path,
    ...(Object.keys(snapped).length > 0 ? { schema: snapped } : undefined),
  }
}
