/**
 * Canonical, token-only project evidence.
 *
 * This is the offline seam shared by agent views and deploy artifacts. It deliberately contains
 * route contracts, assurance/capability decisions, and source locations only; validators, handlers,
 * request bodies, secrets, and other runtime payloads never cross this interface.
 */

import type { AssuranceEvidence, AssuranceFinding, AssuranceReport } from "./assurance.ts"
import { canonicalJson } from "./canonical-json.ts"
import type {
  AssuredCapabilityRoute,
  CapabilityAssuranceReport,
  CapabilityEvidence,
  CapabilityFinding,
} from "./capabilities.ts"
import type { ResponseClassification } from "./classification.ts"
import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { sha256Hex } from "./internal/hex.ts"
import { evidenceProvenance } from "./internal/route-assurance.ts"
import { mapSchemaParts } from "./internal/schema-parts.ts"
import {
  type JsonSchema,
  type ReflectedMount,
  type ReflectedRoute,
  type ReflectedSchemaField,
  reflectMounts,
  reflectRoutes,
  type SchemaReflection,
} from "./reflection.ts"

export interface ProjectEvidenceSchemaPart {
  readonly jsonSchema?: JsonSchema
  readonly fields?: readonly ReflectedSchemaField[]
  /** The media types a body schema reads through a parser of its own. */
  readonly mediaTypes?: readonly string[]
  /** Set when the schema reads text values with `t.query`'s string coercion. */
  readonly coerces?: true
}

export interface ProjectEvidenceSchema {
  /** Set only when the route chose it; absent means the default for its auth stages. */
  readonly validationOrder?: "validate-before-auth" | "auth-before-validation"
  readonly bodyLimit?: number | "unlimited"
  readonly bodyLimitReason?: string
  readonly headers?: ProjectEvidenceSchemaPart
  readonly cookies?: ProjectEvidenceSchemaPart
  readonly body?: ProjectEvidenceSchemaPart
  readonly query?: ProjectEvidenceSchemaPart
  readonly params?: ProjectEvidenceSchemaPart
  readonly response?: ProjectEvidenceSchemaPart
  readonly errors?: Readonly<Record<string, ProjectEvidenceSchemaPart>>
  readonly sse?: ProjectEvidenceSchemaPart
  /** Set when an `onValidationError` hook answers the route's validation failures. */
  readonly validationErrorHook?: true
}

export interface ProjectEvidenceSourceLocation {
  readonly file: string
  readonly line?: number
  readonly column?: number
}

export interface ProjectEvidenceRoute {
  readonly method: string
  readonly path: string
  readonly schema?: ProjectEvidenceSchema
  readonly responseContract?: "warn" | "enforce"
  readonly assurance?: readonly AssuranceEvidence[]
  readonly capabilities?: readonly string[]
  readonly family?: boolean
  readonly classification?: ResponseClassification
  readonly tool?: ReflectedRoute["tool"]
  readonly source?: readonly ProjectEvidenceSourceLocation[]
}

export interface ProjectEvidenceAssuranceRoute {
  readonly method: string
  readonly path: string
  readonly rule?: string
  readonly evidence: readonly AssuranceEvidence[]
  readonly missing: readonly string[]
  readonly forbidden: readonly string[]
}

export interface ProjectEvidenceAssurance {
  readonly ok: boolean
  readonly routes: readonly ProjectEvidenceAssuranceRoute[]
  readonly findings: readonly AssuranceFinding[]
}

export interface ProjectEvidenceCapabilityRoute {
  readonly method: string
  readonly path: string
  readonly declared: readonly string[]
  readonly evidence: readonly CapabilityEvidence[]
  readonly unproven: readonly string[]
  readonly covered: boolean
  readonly classification?: AssuredCapabilityRoute["classification"]
}

export interface ProjectEvidenceCapabilities {
  readonly ok: boolean
  readonly routes: readonly ProjectEvidenceCapabilityRoute[]
  readonly findings: readonly CapabilityFinding[]
}

/** One deterministic, persistence-safe view of a project's public and trust-relevant facts. */
export interface ProjectEvidenceSnapshot {
  readonly version: 1
  readonly routes: readonly ProjectEvidenceRoute[]
  /** Mounted children whose routes are not in `routes`, present when there is at least one. */
  readonly mounts?: readonly ReflectedMount[]
  readonly assurance?: ProjectEvidenceAssurance
  readonly capabilities?: ProjectEvidenceCapabilities
}

export interface ProjectEvidenceOptions {
  readonly assurance?: AssuranceReport
  readonly capabilities?: CapabilityAssuranceReport
  /**
   * An existing reflection pass. Supplying it lets several offline projections share one pass
   * without asking the runtime source for `.routes()` again. Validators are consumed only while
   * building the token-only snapshot and never cross this seam.
   */
  readonly routes?: readonly ReflectedRoute[]
  /** Optional static source locations keyed by `${METHOD}\n${path}`. */
  readonly sourceLocations?: ReadonlyMap<string, readonly ProjectEvidenceSourceLocation[]>
  /** An existing mount reflection, like `routes`. Default: `reflectMounts(source)`. */
  readonly mounts?: readonly ReflectedMount[]
}

/** One token-only evidence snapshot in a composed application surface. */
export interface ProjectEvidenceCompositionPart {
  readonly evidence: ProjectEvidenceSnapshot
  /** Public pathname prefix to add when the child receives a stripped mount request. */
  readonly pathPrefix?: string
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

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

const keyOf = (method: string, path: string): string => `${method.toUpperCase()}\n${path}`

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

const sortByRoute = <T extends { readonly method: string; readonly path: string }>(
  values: readonly T[],
): readonly T[] =>
  Object.freeze(
    [...values].sort((a, b) => codeUnitOrder(a.path, b.path) || codeUnitOrder(a.method, b.method)),
  )

const sortByFinding = <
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

function evidenceRouteOf(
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

function assuranceOf(report: AssuranceReport | undefined): ProjectEvidenceAssurance | undefined {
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

function capabilitiesOf(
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

function trimTrailingSlashes(path: string): string {
  // Index-scan instead of `/\/+$/`: path prefixes can be library input, and the
  // unanchored-start trailing-run replacement can backtrack quadratically.
  let end = path.length
  while (end > 0 && path.charCodeAt(end - 1) === 47 /* '/' */) end--
  return path.slice(0, end)
}

const composedPath = (prefix: string, path: string): string => {
  if (path === "*") return path
  if (!path.startsWith("/"))
    throw new TypeError(`project evidence: route path must start with "/": ${path}`)
  if (prefix === "") return path
  if (!prefix.startsWith("/")) {
    throw new TypeError(`project evidence: path prefix must start with "/": ${prefix}`)
  }
  const normalized = prefix === "/" ? "" : trimTrailingSlashes(prefix)
  return normalized === "" ? path : path === "/" ? normalized : `${normalized}${path}`
}

function remapEvidenceSnapshot(
  evidence: ProjectEvidenceSnapshot,
  pathPrefix: string,
): ProjectEvidenceSnapshot {
  if (evidence.version !== 1) throw new Error("project evidence: unsupported snapshot version")
  const route = (
    method: string,
    path: string,
  ): { readonly method: string; readonly path: string } => ({
    method: method.toUpperCase(),
    path: composedPath(pathPrefix, path),
  })
  const routes = evidence.routes.map((item) => {
    const key = route(item.method, item.path)
    return Object.freeze({ ...item, ...key })
  })
  const mounts = evidence.mounts?.map((item) => {
    const path = composedPath(pathPrefix, item.path)
    if (item.routes === undefined) return Object.freeze({ ...item, path })
    const routes = item.routes.map((declared) =>
      Object.freeze({ ...declared, path: composedPath(pathPrefix, declared.path) }),
    )
    return Object.freeze({ ...item, path, routes: Object.freeze(routes) })
  })
  const assurance =
    evidence.assurance === undefined
      ? undefined
      : Object.freeze({
          ok: evidence.assurance.ok,
          routes: Object.freeze(
            evidence.assurance.routes.map((item) =>
              Object.freeze({ ...item, ...route(item.method, item.path) }),
            ),
          ),
          findings: Object.freeze(
            evidence.assurance.findings.map((item) =>
              Object.freeze({ ...item, ...route(item.method, item.path) }),
            ),
          ),
        })
  const capabilities =
    evidence.capabilities === undefined
      ? undefined
      : Object.freeze({
          ok: evidence.capabilities.ok,
          routes: Object.freeze(
            evidence.capabilities.routes.map((item) =>
              Object.freeze({ ...item, ...route(item.method, item.path) }),
            ),
          ),
          findings: Object.freeze(
            evidence.capabilities.findings.map((item) =>
              Object.freeze({ ...item, ...route(item.method, item.path) }),
            ),
          ),
        })
  const out: Mutable<ProjectEvidenceSnapshot> = {
    version: 1,
    routes: Object.freeze(routes),
  }
  if (mounts !== undefined) out.mounts = Object.freeze(mounts)
  if (assurance !== undefined) out.assurance = assurance
  if (capabilities !== undefined) out.capabilities = capabilities
  return Object.freeze(out)
}

function routeKeyForEvidence(method: string, path: string): string {
  return `${method.toUpperCase()}\n${path}`
}

function validateComposedReportRoutes(
  report: ProjectEvidenceAssurance | ProjectEvidenceCapabilities,
  routeKeys: ReadonlySet<string>,
  kind: "assurance" | "capabilities",
): void {
  for (const route of report.routes) {
    if (!routeKeys.has(routeKeyForEvidence(route.method, route.path))) {
      throw new Error(
        `project evidence: ${kind} route ${route.method} ${route.path} is not present in the composed route set`,
      )
    }
  }
}

/**
 * Compose page and mounted-app evidence into one deterministic snapshot.
 *
 * This is an offline operation. It carries route contracts, assurance/capability tokens, and source
 * locations only; it never invokes handlers or copies request/business data. A duplicate public
 * method+path or a report that no longer describes a composed route is rejected rather than silently
 * dropping one side of the trust boundary.
 */
export function composeProjectEvidence(
  parts: readonly ProjectEvidenceCompositionPart[],
): ProjectEvidenceSnapshot {
  const routes: ProjectEvidenceRoute[] = []
  const routeKeys = new Set<string>()
  const mounts: ReflectedMount[] = []
  const assuranceReports: ProjectEvidenceAssurance[] = []
  const capabilityReports: ProjectEvidenceCapabilities[] = []

  for (const part of parts) {
    const prefix = part.pathPrefix ?? ""
    const mapped = remapEvidenceSnapshot(part.evidence, prefix)
    for (const route of mapped.routes) {
      const key = routeKeyForEvidence(route.method, route.path)
      if (routeKeys.has(key)) {
        throw new Error(`project evidence: duplicate composed route ${route.method} ${route.path}`)
      }
      routeKeys.add(key)
      routes.push(route)
    }
    mounts.push(...(mapped.mounts ?? []))
    if (mapped.assurance !== undefined) assuranceReports.push(mapped.assurance)
    if (mapped.capabilities !== undefined) capabilityReports.push(mapped.capabilities)
  }

  const assurance =
    assuranceReports.length === 0
      ? undefined
      : Object.freeze({
          ok: assuranceReports.every((report) => report.ok),
          routes: sortByRoute(assuranceReports.flatMap((report) => report.routes)),
          findings: sortByFinding(assuranceReports.flatMap((report) => report.findings)),
        })
  const capabilities =
    capabilityReports.length === 0
      ? undefined
      : Object.freeze({
          ok: capabilityReports.every((report) => report.ok),
          routes: sortByRoute(capabilityReports.flatMap((report) => report.routes)),
          findings: sortByFinding(capabilityReports.flatMap((report) => report.findings)),
        })
  if (assurance !== undefined) validateComposedReportRoutes(assurance, routeKeys, "assurance")
  if (capabilities !== undefined)
    validateComposedReportRoutes(capabilities, routeKeys, "capabilities")

  const out: Mutable<ProjectEvidenceSnapshot> = {
    version: 1,
    routes: sortByRoute(routes),
    ...mountsPart(mounts),
  }
  if (assurance !== undefined) out.assurance = assurance
  if (capabilities !== undefined) out.capabilities = capabilities
  return Object.freeze(out)
}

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

/**
 * Adapt the canonical token-only snapshot to the runtime-reflection shape used by projections.
 * The returned schemas deliberately have no `standard` validator: this adapter is for offline
 * contract views, not request validation or mock generation.
 */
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
const mountsPart = (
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
