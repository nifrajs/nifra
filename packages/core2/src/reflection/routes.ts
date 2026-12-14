import { isDataClassification, routeClassification } from "../classification.ts"
import { normalizeRouteCapabilities } from "../internal/capability-runtime.ts"
import {
  type AssuranceEvidence,
  assuranceEvidenceFor,
  evidenceProvenance,
  NIFRA_ASSURANCE_IDS,
  validEvidence,
} from "../internal/route-assurance.ts"
import type { ToolAnnotations } from "../server/server-types/descriptors.ts"
import { recordOf, reflectSchema } from "./schema.ts"
import type { ReflectedRoute, ReflectedRouteSchema, SchemaReflection } from "./types.ts"

const routeCandidates = (source: unknown): readonly unknown[] => {
  if (Array.isArray(source)) return source
  const record = recordOf(source)
  if (typeof record?.routes !== "function") return []
  try {
    const routes = record.routes()
    return Array.isArray(routes) ? routes : []
  } catch {
    return []
  }
}

const reflectedRouteSchema = (
  value: unknown,
  appValidationHook: boolean,
): ReflectedRouteSchema | undefined => {
  const schema = recordOf(value)
  if (schema === undefined) return undefined
  const errors = recordOf(schema.errors)
  const reflectedErrors: Record<string, SchemaReflection> = {}
  if (errors !== undefined) {
    for (const [status, errorSchema] of Object.entries(errors)) {
      reflectedErrors[status] = reflectSchema(errorSchema, "output")
    }
  }
  return {
    ...(schema.wire === "raw" ? { wire: "raw" as const } : undefined),
    ...(schema.validationOrder === "auth-before-validation" ||
    schema.validationOrder === "validate-before-auth"
      ? { validationOrder: schema.validationOrder }
      : undefined),
    ...(schema.bodyLimit === "unlimited" || typeof schema.bodyLimit === "number"
      ? { bodyLimit: schema.bodyLimit }
      : undefined),
    ...(typeof schema.bodyLimitReason === "string"
      ? { bodyLimitReason: schema.bodyLimitReason }
      : undefined),
    ...(schema.headers !== undefined ? { headers: reflectSchema(schema.headers) } : undefined),
    ...(schema.cookies !== undefined ? { cookies: reflectSchema(schema.cookies) } : undefined),
    ...(schema.body !== undefined ? { body: reflectSchema(schema.body) } : undefined),
    ...(schema.query !== undefined ? { query: reflectSchema(schema.query) } : undefined),
    ...(schema.params !== undefined ? { params: reflectSchema(schema.params) } : undefined),
    ...(schema.response !== undefined
      ? { response: reflectSchema(schema.response, "output") }
      : undefined),
    ...(Object.keys(reflectedErrors).length > 0 ? { errors: reflectedErrors } : undefined),
    ...(schema.sse !== undefined ? { sse: reflectSchema(schema.sse, "output") } : undefined),
    ...(appValidationHook || typeof schema.onValidationError === "function"
      ? { validationErrorHook: true as const }
      : undefined),
  }
}

const reflectedTool = (value: unknown): ReflectedRoute["tool"] => {
  const tool = recordOf(value)
  if (typeof tool?.name !== "string" || typeof tool.description !== "string") return undefined
  return {
    name: tool.name,
    description: tool.description,
    ...(recordOf(tool.annotations) !== undefined
      ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Tool registration supplies annotations and the object check excludes absent values.
        { annotations: tool.annotations as ToolAnnotations }
      : undefined),
  }
}

const reflectedAssurance = (value: unknown): readonly AssuranceEvidence[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const evidence = value.filter(validEvidence).map((item) =>
    Object.freeze({
      id: item.id,
      source: item.source.trim(),
      provenance: evidenceProvenance(item),
    }),
  )
  return evidence.length > 0 ? Object.freeze(evidence) : undefined
}

/** The evidence a WebSocket handshake enforces: its route chain runs the auth guards, and the app's
 * request hooks run the rate limiter. Anything else a `GET` at the same path carries comes from code
 * a socket's message handlers never pass through, so a socket does not claim it. */
const HANDSHAKE_EVIDENCE: ReadonlySet<string> = new Set([
  NIFRA_ASSURANCE_IDS.AUTHENTICATED,
  NIFRA_ASSURANCE_IDS.RATE_LIMITED,
])

/** A server's WebSocket routes as `"WS"` routes, read off its own table the way `reflectMounts` reads
 * `fetchMounts`, so serving pays nothing for them. */
const reflectedSockets = (source: unknown): ReflectedRoute[] => {
  const record = recordOf(source)
  const sockets = record?.wsRoutes
  if (!Array.isArray(sockets)) return []
  const global = Array.isArray(record?.globalAssurance) ? record.globalAssurance : []
  const reflected: ReflectedRoute[] = []
  for (const candidate of sockets) {
    const socket = recordOf(candidate)
    if (typeof socket?.path !== "string" || !Array.isArray(socket.assurance)) continue
    // The server stored them normalized at registration.
    const capabilities = Array.isArray(socket.capabilities)
      ? socket.capabilities.filter((id): id is string => typeof id === "string")
      : []
    // Declarations scoped by method match the `GET` a handshake is.
    const evidence = reflectedAssurance(
      assuranceEvidenceFor([...socket.assurance, ...global], "GET", socket.path).filter((item) =>
        HANDSHAKE_EVIDENCE.has(item.id),
      ),
    )
    const route: { -readonly [K in keyof ReflectedRoute]: ReflectedRoute[K] } = {
      method: "WS",
      path: socket.path,
    }
    if (evidence !== undefined) route.assurance = evidence
    if (capabilities.length > 0) route.capabilities = capabilities
    reflected.push(route)
  }
  return reflected
}

/** Safely enumerate and normalize route descriptors from an app or descriptor array, and a server's WebSocket routes under the pseudo-method `"WS"`. */
export function reflectRoutes(source: unknown): readonly ReflectedRoute[] {
  const reflected: ReflectedRoute[] = []
  // The app-wide `server({ onValidationError })` lives on the server, not on each route descriptor.
  const appValidationHook = typeof recordOf(source)?.defaultOnValidationError === "function"
  for (const candidate of routeCandidates(source)) {
    const route = recordOf(candidate)
    if (typeof route?.method !== "string" || typeof route.path !== "string") continue
    const schema = reflectedRouteSchema(route.schema, appValidationHook)
    const tool = reflectedTool(route.tool)
    const assurance = reflectedAssurance(route.assurance)
    const capabilities = normalizeRouteCapabilities(
      Array.isArray(route.capabilities) ? route.capabilities : undefined,
    )
    const routeSchema = recordOf(route.schema)
    const rawClassification = routeSchema?.classification
    const fallback = isDataClassification(rawClassification) ? rawClassification : undefined
    const classification = routeClassification(routeSchema?.response, fallback)
    reflected.push({
      method: route.method.toUpperCase(),
      path: route.path,
      ...(schema !== undefined ? { schema } : undefined),
      ...(route.responseContract === "warn" || route.responseContract === "enforce"
        ? { responseContract: route.responseContract }
        : undefined),
      ...(assurance !== undefined ? { assurance } : undefined),
      ...(capabilities.length > 0 ? { capabilities } : undefined),
      ...(route.family === true ? { family: true } : undefined),
      ...(classification !== undefined ? { classification } : undefined),
      ...(tool !== undefined ? { tool } : undefined),
    })
  }
  reflected.push(...reflectedSockets(source))
  return reflected
}
