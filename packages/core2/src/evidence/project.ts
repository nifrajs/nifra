import type { AssuranceEvidence, AssuranceReport } from "../assurance.ts"
import type { CapabilityAssuranceReport, CapabilityEvidence } from "../capabilities.ts"
import { codeUnitOrder } from "../internal/code-unit-order.ts"
import { evidenceProvenance } from "../internal/route-assurance.ts"
import { mapSchemaParts } from "../internal/schema-parts.ts"
import type { ReflectedRoute, SchemaReflection } from "../reflection.ts"
import type {
  ProjectEvidenceAssurance,
  ProjectEvidenceCapabilities,
  ProjectEvidenceRoute,
  ProjectEvidenceSchema,
  ProjectEvidenceSchemaPart,
  ProjectEvidenceSourceLocation,
} from "./types.ts"

/** Allow fields to be filled during evidence construction. */
export type Mutable<T> = { -readonly [K in keyof T]: T[K] }

function schemaPart(value: SchemaReflection | undefined): ProjectEvidenceSchemaPart | undefined {
  if (value === undefined) return undefined
  const out: Mutable<ProjectEvidenceSchemaPart> = {}
  if (value.jsonSchema !== undefined) out.jsonSchema = value.jsonSchema
  if (value.fields !== undefined) out.fields = Object.freeze([...value.fields])
  if (value.mediaTypes !== undefined) out.mediaTypes = Object.freeze([...value.mediaTypes].sort())
  if (value.coerces === true) out.coerces = true
  return Object.freeze(out)
}

function schemaOf(route: ReflectedRoute): ProjectEvidenceSchema | undefined {
  const source = route.schema
  if (source === undefined) return undefined
  const sse = schemaPart(source.sse)
  const errors: Record<string, ProjectEvidenceSchemaPart> = {}
  for (const [status, value] of Object.entries(source.errors ?? {})) {
    const part = schemaPart(value)
    if (part !== undefined) errors[status] = part
  }
  const schema: Mutable<ProjectEvidenceSchema> = { ...mapSchemaParts(source, schemaPart) }
  if (source.validationOrder !== undefined) schema.validationOrder = source.validationOrder
  if (source.bodyLimit !== undefined) schema.bodyLimit = source.bodyLimit
  if (source.bodyLimitReason !== undefined) schema.bodyLimitReason = source.bodyLimitReason
  if (Object.keys(errors).length > 0) schema.errors = Object.freeze(errors)
  if (sse !== undefined) schema.sse = sse
  if (source.validationErrorHook === true) schema.validationErrorHook = true
  return Object.freeze(schema)
}

/** Identify the route to which evidence belongs. */
export const keyOf = (method: string, path: string): string => `${method.toUpperCase()}\n${path}`

function assuranceEvidenceOf(values: readonly AssuranceEvidence[]): readonly AssuranceEvidence[] {
  return Object.freeze(
    values
      .map((item) =>
        Object.freeze({
          id: item.id,
          source: item.source,
          provenance: evidenceProvenance(item),
        }),
      )
      .sort((a, b) => codeUnitOrder(a.id, b.id) || codeUnitOrder(a.source, b.source)),
  )
}

function capabilityEvidenceOf(
  values: readonly CapabilityEvidence[],
): readonly CapabilityEvidence[] {
  return Object.freeze(
    [...values]
      .map((item) => Object.freeze({ id: item.id, kind: item.kind, source: item.source }))
      .sort(
        (a, b) =>
          codeUnitOrder(a.id, b.id) ||
          codeUnitOrder(a.kind, b.kind) ||
          codeUnitOrder(a.source, b.source),
      ),
  )
}

/** Order evidence consistently by route. */
export const sortByRoute = <T extends { readonly method: string; readonly path: string }>(
  values: readonly T[],
): readonly T[] =>
  Object.freeze(
    [...values].sort((a, b) => codeUnitOrder(a.path, b.path) || codeUnitOrder(a.method, b.method)),
  )

/** Order findings for deterministic snapshots. */
export const sortByFinding = <
  T extends { readonly method: string; readonly path: string; readonly code: string },
>(
  values: readonly T[],
): readonly T[] =>
  Object.freeze(
    [...values].sort(
      (a, b) =>
        codeUnitOrder(a.path, b.path) ||
        codeUnitOrder(a.method, b.method) ||
        codeUnitOrder(a.code, b.code),
    ),
  )

/** Convert a reflected route into portable evidence. */
export function evidenceRouteOf(
  route: ReflectedRoute,
  locations: readonly ProjectEvidenceSourceLocation[] | undefined,
): ProjectEvidenceRoute {
  const schema = schemaOf(route)
  const out: Mutable<ProjectEvidenceRoute> = {
    method: route.method.toUpperCase(),
    path: route.path,
  }
  if (schema !== undefined) out.schema = schema
  if (route.responseContract !== undefined) out.responseContract = route.responseContract
  if (route.assurance !== undefined) out.assurance = assuranceEvidenceOf(route.assurance)
  if (route.capabilities !== undefined)
    out.capabilities = Object.freeze([...route.capabilities].sort())
  if (route.family === true) out.family = true
  if (route.classification !== undefined) out.classification = route.classification
  if (route.tool !== undefined) out.tool = route.tool
  if (locations !== undefined && locations.length > 0) out.source = Object.freeze([...locations])
  return Object.freeze(out)
}

/** Project the assurance report into snapshot form. */
export function assuranceOf(
  report: AssuranceReport | undefined,
): ProjectEvidenceAssurance | undefined {
  if (report === undefined) return undefined
  return Object.freeze({
    ok: report.ok,
    routes: sortByRoute(
      report.routes.map((route) => {
        const entry: Mutable<ProjectEvidenceAssurance["routes"][number]> = {
          method: route.method,
          path: route.path,
          evidence: assuranceEvidenceOf(route.evidence),
          missing: Object.freeze([...route.missing].sort()),
          forbidden: Object.freeze([...route.forbidden].sort()),
        }
        if (route.rule !== undefined) entry.rule = route.rule
        return Object.freeze(entry)
      }),
    ),
    findings: sortByFinding(report.findings),
  })
}

/** Project capability findings into snapshot form. */
export function capabilitiesOf(
  report: CapabilityAssuranceReport | undefined,
): ProjectEvidenceCapabilities | undefined {
  if (report === undefined) return undefined
  return Object.freeze({
    ok: report.ok,
    routes: sortByRoute(
      report.routes.map((route) => {
        const entry: Mutable<ProjectEvidenceCapabilities["routes"][number]> = {
          method: route.method,
          path: route.path,
          declared: Object.freeze([...route.declared].sort()),
          evidence: capabilityEvidenceOf(route.evidence),
          unproven: Object.freeze([...route.unproven].sort()),
          covered: route.covered,
        }
        if (route.classification !== undefined) entry.classification = route.classification
        return Object.freeze(entry)
      }),
    ),
    findings: sortByFinding(report.findings),
  })
}
