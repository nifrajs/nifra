import type { CapabilityDefinition } from "../capabilities.ts"
import { classificationAtLeast as isClassificationAtLeast } from "../classification.ts"
import type { AssuranceEvidence } from "../internal/route-assurance.ts"
import { evidenceProvenance, NIFRA_ASSURANCE_IDS, routeGlob } from "../internal/route-assurance.ts"
import { type ReflectedRoute, reflectRoutes } from "../reflection.ts"
import { defineAssurancePolicy } from "./policy.ts"
import type { AssuranceRouteSelector } from "./route-selector.ts"
import {
  type AssuranceEvaluationOptions,
  CLASS_SELECTOR_KEYS,
  definitionMap,
  rulesNeedingDefinitions,
} from "./selectors.ts"
import type {
  AssuranceFinding,
  AssurancePolicy,
  AssuranceReport,
  AssuranceRule,
  AssuredRoute,
} from "./types.ts"

/** Shared selector semantics for policy rules and framework adapters. */
/**
 * The effective transport body policy a `bodyLimit` selector matches on. A route that named no limit
 * reports `"unset"` (it inherits the server default, which a policy that cares about explicit caps
 * should treat distinctly); a finite number is `"bounded"`; the streaming/upload exemption is
 * `"unlimited"`. Kept total so a future `bodyLimit` shape cannot fall through to a silent match.
 */
function effectiveBodyLimit(schema: ReflectedRoute["schema"]): "bounded" | "unlimited" | "unset" {
  const limit = schema?.bodyLimit
  if (limit === "unlimited") return "unlimited"
  if (typeof limit === "number") return "bounded"
  return "unset"
}

/** Test whether a policy selector applies to a reflected route. */
export function matchesAssuranceSelector(
  route: Pick<
    ReflectedRoute,
    "method" | "path" | "tool" | "capabilities" | "classification" | "schema"
  >,
  selector: AssuranceRouteSelector,
  definitions?: ReadonlyMap<string, CapabilityDefinition>,
): boolean {
  const { methods, paths, tools, capabilities, access, zone, classificationAtLeast } = selector
  const { exceptMethods, hasBody, hasResponse, bodyLimit } = selector
  if (methods !== undefined && !methods.some((method) => method === route.method)) return false
  if (exceptMethods?.some((method) => method === route.method) === true) return false
  if (paths !== undefined && !paths.some((pattern) => routeGlob(pattern).test(route.path)))
    return false
  if (tools !== undefined && (route.tool !== undefined) !== tools) return false
  if (hasBody !== undefined && (route.schema?.body !== undefined) !== hasBody) return false
  if (hasResponse !== undefined && (route.schema?.response !== undefined) !== hasResponse)
    return false
  if (bodyLimit !== undefined && effectiveBodyLimit(route.schema) !== bodyLimit) return false
  if (
    classificationAtLeast !== undefined &&
    (route.classification === undefined ||
      !isClassificationAtLeast(route.classification.max, classificationAtLeast))
  )
    return false
  const declared = route.capabilities ?? []
  if (capabilities !== undefined && !capabilities.some((token) => declared.includes(token)))
    return false
  if (access !== undefined || zone !== undefined) {
    // Both constraints must hold for the SAME capability: a route that reads the database and writes
    // an audit log must not satisfy "writes business state" by combining halves of two tokens.
    const matched = declared.some((token) => {
      const definition = definitions?.get(token)
      if (definition === undefined) return false
      if (access !== undefined && definition.access !== access) return false
      if (zone !== undefined && definition.zone !== zone) return false
      return true
    })
    if (!matched) return false
  }
  return true
}

/** One rule's missing and forbidden evidence on one route, each also reported as a finding. */
function checkAssuranceRule(
  rule: AssuranceRule,
  route: Pick<ReflectedRoute, "method" | "path">,
  evidence: readonly AssuranceEvidence[],
  evidenceIds: ReadonlySet<string>,
  findings: AssuranceFinding[],
): { readonly missing: readonly string[]; readonly forbidden: readonly string[] } {
  const requiredProvenance = rule.requireProvenance ?? "any"
  const missing = (rule.require ?? []).filter((id) => {
    if (!evidenceIds.has(id)) return true
    if (requiredProvenance === "any") return false
    return !evidence.some(
      (item) => item.id === id && evidenceProvenance(item) === requiredProvenance,
    )
  })
  const forbidden = (rule.forbid ?? []).filter((id) => evidenceIds.has(id))
  if (
    rule.requireCsrfWithAuthenticated === true &&
    evidenceIds.has(NIFRA_ASSURANCE_IDS.AUTHENTICATED) &&
    !evidence.some(
      (item) => item.id === NIFRA_ASSURANCE_IDS.CSRF && evidenceProvenance(item) === "runtime",
    ) &&
    !missing.includes(NIFRA_ASSURANCE_IDS.CSRF)
  ) {
    missing.push(NIFRA_ASSURANCE_IDS.CSRF)
  }
  for (const id of missing) {
    findings.push({
      code: "missing-evidence",
      method: route.method,
      path: route.path,
      rule: rule.name,
      evidence: id,
      message:
        requiredProvenance === "any"
          ? `${route.method} ${route.path} (${rule.name}) is missing ${id}`
          : `${route.method} ${route.path} (${rule.name}) is missing ${requiredProvenance} evidence for ${id}`,
    })
  }
  for (const id of forbidden) {
    findings.push({
      code: "forbidden-evidence",
      method: route.method,
      path: route.path,
      rule: rule.name,
      evidence: id,
      message: `${route.method} ${route.path} (${rule.name}) carries forbidden ${id}`,
    })
  }
  return { missing, forbidden }
}

/** Evaluate reflected route evidence against the first matching policy rule, plus every matching
 * baseline rule. */
export function evaluateRouteAssurance(
  source: unknown,
  policyInput: AssurancePolicy,
  options?: AssuranceEvaluationOptions,
): AssuranceReport {
  const policy = defineAssurancePolicy(policyInput)
  const definitions = definitionMap(options?.definitions)
  // Same reasoning as `defineAssuranceConfig`, repeated for callers that evaluate a bare policy: a
  // class selector with nothing to resolve against is an inert rule, not a lenient one.
  const needDefinitions = rulesNeedingDefinitions(policy)
  if (needDefinitions.length > 0 && definitions.size === 0) {
    throw new Error(
      `route assurance: rule(s) ${needDefinitions
        .map((name) => JSON.stringify(name))
        .join(
          ", ",
        )} select on ${CLASS_SELECTOR_KEYS.join("/")} but no capability definitions were supplied`,
    )
  }
  const findings: AssuranceFinding[] = []
  const routes: AssuredRoute[] = []
  const reflected = options?.routes ?? reflectRoutes(source)

  if (reflected.length === 0 && policy.allowEmpty !== true) {
    findings.push({
      code: "no-routes",
      method: "*",
      path: "*",
      message: "route assurance source reflected zero routes (set allowEmpty: true if intentional)",
    })
  }

  for (const route of reflected) {
    const rule = policy.rules.find((candidate) =>
      matchesAssuranceSelector(route, candidate.match, definitions),
    )
    const evidence = route.assurance ?? []
    const evidenceIds = new Set(evidence.map((item) => item.id))
    const missing: string[] = []
    const forbidden: string[] = []
    const hold = (candidate: AssuranceRule): void => {
      const outcome = checkAssuranceRule(candidate, route, evidence, evidenceIds, findings)
      for (const id of outcome.missing) if (!missing.includes(id)) missing.push(id)
      for (const id of outcome.forbidden) if (!forbidden.includes(id)) forbidden.push(id)
    }
    if (rule === undefined) {
      if (policy.unmatched !== "ignore") {
        findings.push({
          code: "unclassified-route",
          method: route.method,
          path: route.path,
          message: `${route.method} ${route.path} is not classified by an assurance rule`,
        })
      }
    } else {
      hold(rule)
      // Opt-in visibility: a pure-classification rule (no require + no forbid) matching a route with
      // zero evidence is a "label without proof". Surface it so the gap isn't silently green. A rule
      // that expects or forbids evidence already speaks for itself, so it's excluded here.
      if (
        policy.flagClassifiedWithoutEvidence === true &&
        evidence.length === 0 &&
        (rule.require ?? []).length === 0 &&
        (rule.forbid ?? []).length === 0
      ) {
        findings.push({
          code: "classified-no-evidence",
          method: route.method,
          path: route.path,
          rule: rule.name,
          message: `${route.method} ${route.path} (${rule.name}) is classified but carries no enforcement evidence`,
        })
      }
    }
    for (const candidate of policy.baseline ?? []) {
      if (matchesAssuranceSelector(route, candidate.match, definitions)) hold(candidate)
    }
    routes.push({
      method: route.method,
      path: route.path,
      ...(rule === undefined ? undefined : { rule: rule.name }),
      evidence,
      missing: Object.freeze(missing),
      forbidden: Object.freeze(forbidden),
      ...(route.schema?.response !== undefined || route.schema?.errors !== undefined
        ? { responseContract: route.responseContract ?? "unchecked" }
        : undefined),
    })
  }

  return Object.freeze({
    ok: findings.length === 0,
    routes: Object.freeze(routes),
    findings: Object.freeze(findings),
  })
}
