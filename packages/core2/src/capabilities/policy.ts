import { validCapabilityId } from "../internal/capability-runtime.ts"
import { hasControlCharacter } from "../internal/control-character.ts"
import type {
  CapabilityDefinition,
  CapabilityImportRule,
  CapabilityPolicy,
  CapabilityRouteModule,
  ForbiddenCapabilityImport,
} from "./types.ts"

// RFC 9110 safe methods nifra can route (it refuses TRACE). CSRF guards skip all three, so a write
// behind any of them would run without that check.
/** Identify request methods treated as safe during evaluation. */
export const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

function normalizedIds(values: readonly string[], label: string): readonly string[] {
  if (!Array.isArray(values)) throw new TypeError(`${label} must be an array`)
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== "string" || !validCapabilityId(value)) {
      throw new Error(`capability assurance: invalid ${label} id ${JSON.stringify(value)}`)
    }
    if (!seen.has(value)) {
      seen.add(value)
      out.push(value)
    }
  }
  return Object.freeze(out)
}

function validSpecifier(value: string): boolean {
  return value.trim() === value && value !== "" && !hasControlCharacter(value)
}

/** Validate and freeze a capability/provenance policy. */
export function defineCapabilityPolicy(policy: CapabilityPolicy): CapabilityPolicy {
  if (policy.provenance === undefined || policy.provenance === null) {
    throw new Error("capability assurance: provenance policy is required")
  }
  const ids = new Set<string>()
  const definitions = policy.definitions.map((definition): CapabilityDefinition => {
    if (!validCapabilityId(definition.id)) {
      throw new Error(
        `capability assurance: invalid capability id ${JSON.stringify(definition.id)}`,
      )
    }
    if (ids.has(definition.id)) {
      throw new Error(`capability assurance: duplicate capability ${JSON.stringify(definition.id)}`)
    }
    ids.add(definition.id)
    if (definition.zone !== "domain" && definition.zone !== "operational") {
      throw new Error(`capability assurance: invalid zone for ${definition.id}`)
    }
    if (definition.access !== "read" && definition.access !== "write") {
      throw new Error(`capability assurance: invalid access for ${definition.id}`)
    }
    const idempotency = definition.idempotency ?? "none"
    if (idempotency !== "none" && idempotency !== "request" && idempotency !== "durable") {
      throw new Error(`capability assurance: invalid idempotency for ${definition.id}`)
    }
    if (definition.access === "read" && idempotency !== "none") {
      throw new Error(
        `capability assurance: read capability ${definition.id} cannot require idempotency`,
      )
    }
    return Object.freeze({ ...definition, idempotency })
  })
  const imports = policy.provenance.imports.map((rule): CapabilityImportRule => {
    if (!validSpecifier(rule.specifier))
      throw new Error("capability assurance: invalid import specifier")
    const capabilities = normalizedIds(rule.capabilities, "import capability")
    for (const id of capabilities) {
      if (!ids.has(id)) throw new Error(`capability assurance: import references unknown ${id}`)
    }
    return Object.freeze({
      specifier: rule.specifier,
      capabilities,
      ...(rule.optional === true ? { optional: true as const } : undefined),
    })
  })
  const forbiddenImports = policy.provenance.forbiddenImports.map(
    (rule): ForbiddenCapabilityImport => {
      if (!validSpecifier(rule.specifier) || rule.reason.trim() === "") {
        throw new Error("capability assurance: forbidden import needs a specifier and reason")
      }
      return Object.freeze({ specifier: rule.specifier, reason: rule.reason.trim() })
    },
  )
  const routeModules = policy.provenance.routeModules?.map((rule): CapabilityRouteModule => {
    if (!Array.isArray(rule.modules) || rule.modules.length === 0) {
      throw new Error("capability assurance: routeModules entry needs at least one module")
    }
    const modules = rule.modules.map((module) => {
      if (!validSpecifier(module)) throw new Error("capability assurance: invalid route module")
      return module.replace(/^\.\//, "")
    })
    return Object.freeze({
      match: Object.freeze({
        ...(rule.match.methods !== undefined
          ? { methods: Object.freeze(rule.match.methods.map((method) => method.toUpperCase())) }
          : undefined),
        ...(rule.match.paths !== undefined
          ? { paths: Object.freeze([...rule.match.paths]) }
          : undefined),
      }),
      modules: Object.freeze(modules),
    })
  })
  return Object.freeze({
    definitions: Object.freeze(definitions),
    provenance: Object.freeze({
      imports: Object.freeze(imports),
      forbiddenImports: Object.freeze(forbiddenImports),
      ...(routeModules !== undefined ? { routeModules: Object.freeze(routeModules) } : undefined),
    }),
    lockfile: policy.lockfile ?? "capabilities.lock.json",
  })
}
