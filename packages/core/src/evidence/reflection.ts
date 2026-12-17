import { mapSchemaParts } from "../internal/schema-parts.ts"
import type { ReflectedRoute, SchemaReflection } from "../reflection.ts"
import type { Mutable } from "./project.ts"
import type {
  ProjectEvidenceSchema,
  ProjectEvidenceSchemaPart,
  ProjectEvidenceSnapshot,
} from "./types.ts"

function schemaPartToReflection(
  value: ProjectEvidenceSchemaPart | undefined,
): SchemaReflection | undefined {
  if (value === undefined) return undefined
  const out: Mutable<SchemaReflection> = {
    standard: undefined,
    jsonSchema: value.jsonSchema,
    fields: value.fields,
  }
  if (value.mediaTypes !== undefined) out.mediaTypes = value.mediaTypes
  if (value.coerces === true) out.coerces = true
  return out
}

function schemaFromEvidence(schema: ProjectEvidenceSchema | undefined): ReflectedRoute["schema"] {
  if (schema === undefined) return undefined
  const errors = Object.fromEntries(
    Object.entries(schema.errors ?? {}).map(([status, value]) => [
      status,
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Every present schema part has a corresponding reflection.
      schemaPartToReflection(value) as SchemaReflection,
    ]),
  )
  const sse = schemaPartToReflection(schema.sse)
  const out: Mutable<NonNullable<ReflectedRoute["schema"]>> = {
    ...mapSchemaParts(schema, schemaPartToReflection),
  }
  if (schema.validationOrder !== undefined) out.validationOrder = schema.validationOrder
  if (schema.bodyLimit !== undefined) out.bodyLimit = schema.bodyLimit
  if (schema.bodyLimitReason !== undefined) out.bodyLimitReason = schema.bodyLimitReason
  if (Object.keys(errors).length > 0) out.errors = errors
  if (sse !== undefined) out.sse = sse
  if (schema.validationErrorHook === true) out.validationErrorHook = true
  return out
}

/** Adapt the canonical token-only snapshot to the runtime-reflection shape used by projections. */
export function reflectedRoutesFromEvidence(
  evidence: ProjectEvidenceSnapshot,
): readonly ReflectedRoute[] {
  if (evidence.version !== 1) throw new Error("project evidence: unsupported snapshot version")
  return evidence.routes.map((route) => {
    const schema = schemaFromEvidence(route.schema)
    const out: Mutable<ReflectedRoute> = {
      method: route.method,
      path: route.path,
    }
    if (schema !== undefined) out.schema = schema
    if (route.responseContract !== undefined) out.responseContract = route.responseContract
    if (route.assurance !== undefined) out.assurance = route.assurance
    if (route.capabilities !== undefined) out.capabilities = route.capabilities
    if (route.family === true) out.family = true
    if (route.classification !== undefined) out.classification = route.classification
    if (route.tool !== undefined) out.tool = route.tool
    return out
  })
}
