import { validCapabilityId } from "../internal/capability-runtime.ts"
import { hasControlCharacter } from "../internal/control-character.ts"
import { NIFRA_ASSURANCE_IDS } from "../internal/route-assurance.ts"
import { reflectMounts, reflectRoutes } from "../reflection.ts"
import { defineCapabilityPolicy, SAFE_METHODS } from "./policy.ts"
import type {
  AssuredCapabilityRoute,
  CapabilityAssuranceReport,
  CapabilityEvidence,
  CapabilityEvidenceSet,
  CapabilityFinding,
  CapabilityGap,
  CapabilityPolicy,
} from "./types.ts"

function evidenceSourceValid(source: string): boolean {
  return source.length > 0 && source.length <= 256 && !hasControlCharacter(source)
}

function routeKey(method: string, path: string): string {
  return `${method.toUpperCase()}\n${path}`
}

/** Compare declared route capabilities against coverage-qualified static/runtime evidence. */
export function evaluateCapabilityAssurance(
  source: unknown,
  policyInput: CapabilityPolicy,
  evidenceSet: CapabilityEvidenceSet,
): CapabilityAssuranceReport {
  const policy = defineCapabilityPolicy(policyInput)
  const definitions = new Map(policy.definitions.map((definition) => [definition.id, definition]))
  const evidenceByRoute = new Map(
    evidenceSet.routes.map((route) => [routeKey(route.method, route.path), route]),
  )
  const findings: CapabilityFinding[] = []
  const routes: AssuredCapabilityRoute[] = []

  for (const route of evidenceSet.reflectedRoutes ?? reflectRoutes(source)) {
    const declared = route.capabilities ?? []
    const supplied = evidenceByRoute.get(routeKey(route.method, route.path))
    const covered = supplied?.covered === true
    const evidence: CapabilityEvidence[] = []
    const evidenceIds = new Set<string>()
    for (const item of supplied?.evidence ?? []) {
      if (
        !validCapabilityId(item.id) ||
        (item.kind !== "static" && item.kind !== "runtime") ||
        !evidenceSourceValid(item.source)
      ) {
        continue
      }
      const key = `${item.id}\n${item.kind}\n${item.source}`
      if (
        evidence.some(
          (candidate) => `${candidate.id}\n${candidate.kind}\n${candidate.source}` === key,
        )
      )
        continue
      evidence.push(Object.freeze({ id: item.id, kind: item.kind, source: item.source }))
      evidenceIds.add(item.id)
    }

    for (const id of declared) {
      if (!definitions.has(id)) {
        findings.push({
          code: "unknown-capability",
          method: route.method,
          path: route.path,
          capability: id,
          message: `${route.method} ${route.path} declares unknown capability ${id}`,
        })
      }
    }
    if (!covered) {
      findings.push({
        code: "provenance-uncovered",
        method: route.method,
        path: route.path,
        message: `${route.method} ${route.path} has no static provenance coverage${supplied?.uncoveredReason === undefined ? "" : ` - ${supplied.uncoveredReason}`}`,
      })
    }
    // A safe-method route that REACHES a domain write without declaring it used to draw two findings
    // giving opposite advice: declare it (evidence exceeds its declaration) and do not declare it (a
    // safe method cannot carry a domain write). Both are right and together they are a dead end - the
    // route cannot declare its way out, because the problem is not the declaration. Reach is computed
    // from the module that registers the route, so a read endpoint sitting beside a write seam has
    // write powers in scope, and the only fix is to confine them. Report that once, and say so.
    const unconfined = new Set<string>()
    for (const id of evidenceIds) {
      if (declared.includes(id)) continue
      const definition = definitions.get(id)
      if (
        SAFE_METHODS.has(route.method) &&
        definition?.zone === "domain" &&
        definition.access === "write"
      ) {
        unconfined.add(id)
        findings.push({
          code: "unconfined-write-reach",
          method: route.method,
          path: route.path,
          capability: id,
          message: `${route.method} ${route.path} can reach domain write capability ${id} without declaring it, and a safe method may not declare one - move the route or the effect so the write is not in its module's reach`,
        })
        continue
      }
      findings.push({
        code: "undeclared-capability-evidence",
        method: route.method,
        path: route.path,
        capability: id,
        message: `${route.method} ${route.path} evidence exceeds its declaration: ${id}`,
      })
    }

    const effective = new Set([...declared, ...evidenceIds])
    const assuranceIds = new Set((route.assurance ?? []).map((item) => item.id))
    for (const id of effective) {
      const definition = definitions.get(id)
      if (definition === undefined) continue
      if (
        SAFE_METHODS.has(route.method) &&
        definition.zone === "domain" &&
        definition.access === "write" &&
        // Already reported as unconfined reach, with the fix that case actually has. Repeating "cannot
        // carry" here is the half of the dead end that sends the reader back the way they came.
        !unconfined.has(id)
      ) {
        findings.push({
          code: "safe-method-domain-write",
          method: route.method,
          path: route.path,
          capability: id,
          message: `${route.method} ${route.path} cannot carry domain write capability ${id}`,
        })
      }
      if (
        definition.idempotency === "request" &&
        !assuranceIds.has(NIFRA_ASSURANCE_IDS.IDEMPOTENCY_KEY)
      ) {
        findings.push({
          code: "missing-request-idempotency",
          method: route.method,
          path: route.path,
          capability: id,
          message: `${route.method} ${route.path} capability ${id} requires request idempotency evidence`,
        })
      }
      if (
        definition.idempotency === "durable" &&
        !assuranceIds.has(NIFRA_ASSURANCE_IDS.DURABLE_COMMAND)
      ) {
        findings.push({
          code: "missing-durable-idempotency",
          method: route.method,
          path: route.path,
          capability: id,
          message: `${route.method} ${route.path} capability ${id} requires durable command/provider-key evidence`,
        })
      }
    }
    routes.push(
      Object.freeze({
        method: route.method,
        path: route.path,
        declared: Object.freeze([...declared]),
        evidence: Object.freeze(evidence),
        unproven: Object.freeze(declared.filter((id) => !evidenceIds.has(id))),
        covered,
        ...(route.classification !== undefined
          ? { classification: route.classification.max }
          : undefined),
      }),
    )
  }
  // A mount's routes are invisible to reflection, so its effects are unproven. A declared reason
  // turns that into a stated boundary of the report; an undeclared one is a hole and fails it.
  const gaps: CapabilityGap[] = []
  for (const mount of evidenceSet.mounts ?? reflectMounts(source)) {
    if (mount.opaque !== undefined) {
      gaps.push(Object.freeze({ kind: "opaque-mount", path: mount.path, reason: mount.opaque }))
      for (const route of mount.routes ?? []) {
        // Only what a declaration alone can contradict: an id the policy lacks, or a write a safe
        // method can never carry. Evidence-backed checks have nothing to read here.
        for (const id of route.capabilities) {
          const definition = definitions.get(id)
          if (definition === undefined) {
            findings.push({
              code: "unknown-capability",
              method: route.method,
              path: route.path,
              capability: id,
              message: `${route.method} ${route.path} (declared by mount ${mount.path}) declares unknown capability ${id}`,
            })
          } else if (
            SAFE_METHODS.has(route.method) &&
            definition.zone === "domain" &&
            definition.access === "write"
          ) {
            findings.push({
              code: "safe-method-domain-write",
              method: route.method,
              path: route.path,
              capability: id,
              message: `${route.method} ${route.path} (declared by mount ${mount.path}) cannot carry domain write capability ${id}`,
            })
          }
        }
        routes.push(
          Object.freeze({
            method: route.method,
            path: route.path,
            declared: route.capabilities,
            evidence: Object.freeze([]),
            unproven: route.capabilities,
            covered: false,
            analysis: "declared",
          }),
        )
      }
      continue
    }
    findings.push({
      code: "opaque-mount-undeclared",
      method: "*",
      path: mount.path,
      message: `mount ${mount.path} is not analyzed - merge() a nifra server() so its routes are checked, or declare why with { opaque: "<reason>" } on the mount`,
    })
  }
  return Object.freeze({
    ok: findings.length === 0,
    routes: Object.freeze(routes),
    findings: Object.freeze(findings),
    ...(gaps.length > 0 ? { gaps: Object.freeze(gaps) } : undefined),
  })
}
