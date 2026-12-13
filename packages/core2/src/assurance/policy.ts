import { validCapabilityId } from "../capabilities.ts"
import { isDataClassification } from "../classification.ts"
import { routeGlob, validEvidenceId, validMethod } from "../internal/route-assurance.ts"
import type { Method } from "../router/router.ts"
import type { AssuranceRouteSelector } from "./route-selector.ts"
import { CLASS_SELECTOR_KEYS } from "./selectors.ts"
import type { AssurancePolicy, AssuranceRule } from "./types.ts"

const nonEmpty = (value: string): boolean => value.trim() !== ""

/** A selector's method list, upper-cased. Standard methods and `"WS"` only, so a typo throws rather
 * than leaving a rule that never matches. */
function selectorMethods(
  values: readonly string[] | undefined,
): readonly (Method | "WS")[] | undefined {
  if (values === undefined) return undefined
  return Object.freeze(
    values.map((value): Method | "WS" => {
      const method = value.toUpperCase()
      if (method !== "WS" && !validMethod(method)) {
        throw new Error(`route assurance: unsupported HTTP method ${JSON.stringify(method)}`)
      }
      return method
    }),
  )
}

function normalizeEvidenceIds(
  values: readonly string[] | undefined,
  label: string,
): readonly string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values ?? []) {
    if (!validEvidenceId(value)) {
      throw new Error(`route assurance: invalid ${label} evidence id ${JSON.stringify(value)}`)
    }
    if (!seen.has(value)) {
      seen.add(value)
      out.push(value)
    }
  }
  return Object.freeze(out)
}

/** Validate and freeze an ordered assurance policy. */
export function defineAssurancePolicy(policy: AssurancePolicy): AssurancePolicy {
  if (
    policy.unmatched !== undefined &&
    policy.unmatched !== "error" &&
    policy.unmatched !== "ignore"
  ) {
    throw new Error(`route assurance: invalid unmatched mode ${JSON.stringify(policy.unmatched)}`)
  }
  if (policy.allowEmpty !== undefined && typeof policy.allowEmpty !== "boolean") {
    throw new Error(`route assurance: allowEmpty must be boolean`)
  }
  if (
    policy.flagClassifiedWithoutEvidence !== undefined &&
    typeof policy.flagClassifiedWithoutEvidence !== "boolean"
  ) {
    throw new Error(`route assurance: flagClassifiedWithoutEvidence must be boolean`)
  }
  if (policy.baseline !== undefined && !Array.isArray(policy.baseline)) {
    throw new Error("route assurance: baseline must be an array of rules")
  }
  const names = new Set<string>()
  const normalize = (rule: AssuranceRule): AssuranceRule => {
    if (typeof rule.name !== "string" || !nonEmpty(rule.name)) {
      throw new Error("route assurance: rule name must be non-empty")
    }
    const name = rule.name.trim()
    if (names.has(name))
      throw new Error(`route assurance: duplicate rule name ${JSON.stringify(name)}`)
    names.add(name)
    // The selector is rebuilt from known keys below, so an unrecognised one would be dropped in
    // silence - and a selector that loses its only constraint matches EVERY route, making the rule
    // swallow everything after it. A misspelled key is a policy hole, so it is refused here.
    const unknown = Object.keys(rule.match).filter(
      (key) =>
        ![
          "methods",
          "exceptMethods",
          "paths",
          "tools",
          "capabilities",
          ...CLASS_SELECTOR_KEYS,
          "classificationAtLeast",
          "hasBody",
          "hasResponse",
          "bodyLimit",
        ].includes(key),
    )
    if (unknown.length > 0) {
      throw new Error(
        `route assurance: rule ${JSON.stringify(rule.name)} has unknown selector key(s) ${unknown
          .map((key) => JSON.stringify(key))
          .join(", ")} - a dropped selector would match every route`,
      )
    }
    if (rule.match.tools !== undefined && typeof rule.match.tools !== "boolean") {
      throw new Error(
        `route assurance: rule ${JSON.stringify(name)} tools selector must be boolean`,
      )
    }
    for (const key of ["hasBody", "hasResponse"] as const) {
      if (rule.match[key] !== undefined && typeof rule.match[key] !== "boolean") {
        throw new Error(
          `route assurance: rule ${JSON.stringify(name)} ${key} selector must be boolean`,
        )
      }
    }
    if (
      rule.match.bodyLimit !== undefined &&
      rule.match.bodyLimit !== "bounded" &&
      rule.match.bodyLimit !== "unlimited" &&
      rule.match.bodyLimit !== "unset"
    ) {
      throw new Error(
        `route assurance: rule ${JSON.stringify(name)} bodyLimit selector must be "bounded", "unlimited", or "unset"`,
      )
    }
    // An empty list matches nothing, so the rule is inert and its routes fall through to whatever
    // laxer rule comes next - the same hole as a dropped key, the other way round.
    for (const key of ["methods", "exceptMethods", "paths"] as const) {
      const list = rule.match[key]
      if (list !== undefined && (!Array.isArray(list) || list.length === 0)) {
        throw new Error(
          `route assurance: rule ${JSON.stringify(name)} ${key} selector must be a non-empty array`,
        )
      }
    }
    const methods = selectorMethods(rule.match.methods)
    const exceptMethods = selectorMethods(rule.match.exceptMethods)
    const paths = rule.match.paths?.map((path) => {
      routeGlob(path)
      return path
    })
    const capabilities = rule.match.capabilities
    if (capabilities !== undefined && (!Array.isArray(capabilities) || capabilities.length === 0)) {
      throw new Error(
        `route assurance: rule ${JSON.stringify(name)} capabilities selector must be a non-empty array`,
      )
    }
    for (const token of capabilities ?? []) {
      if (typeof token !== "string" || !validCapabilityId(token)) {
        throw new Error(
          `route assurance: rule ${JSON.stringify(name)} selects invalid capability ${JSON.stringify(token)}`,
        )
      }
    }
    const access = rule.match.access
    if (access !== undefined && access !== "read" && access !== "write") {
      throw new Error(
        `route assurance: rule ${JSON.stringify(name)} access selector must be "read" or "write"`,
      )
    }
    const zone = rule.match.zone
    if (zone !== undefined && zone !== "domain" && zone !== "operational") {
      throw new Error(
        `route assurance: rule ${JSON.stringify(name)} zone selector must be "domain" or "operational"`,
      )
    }
    if (
      rule.match.classificationAtLeast !== undefined &&
      !isDataClassification(rule.match.classificationAtLeast)
    ) {
      throw new Error(
        "route assurance: rule " +
          JSON.stringify(name) +
          ' classificationAtLeast must be "public", "pii", or "secret"',
      )
    }
    const required = normalizeEvidenceIds(rule.require, "required")
    const forbidden = normalizeEvidenceIds(rule.forbid, "forbidden")
    if (
      rule.requireProvenance !== undefined &&
      rule.requireProvenance !== "any" &&
      rule.requireProvenance !== "runtime" &&
      rule.requireProvenance !== "declared"
    ) {
      throw new Error(
        "route assurance: rule " +
          JSON.stringify(name) +
          ' requireProvenance must be "any", "runtime", or "declared"',
      )
    }
    if (
      rule.requireCsrfWithAuthenticated !== undefined &&
      typeof rule.requireCsrfWithAuthenticated !== "boolean"
    ) {
      throw new Error(
        "route assurance: rule " +
          JSON.stringify(name) +
          " requireCsrfWithAuthenticated must be boolean",
      )
    }
    const overlap = required.find((id) => forbidden.includes(id))
    if (overlap !== undefined) {
      throw new Error(
        `route assurance: rule ${JSON.stringify(name)} both requires and forbids ${overlap}`,
      )
    }
    const match: { -readonly [K in keyof AssuranceRouteSelector]: AssuranceRouteSelector[K] } = {}
    if (methods !== undefined) match.methods = methods
    if (exceptMethods !== undefined) match.exceptMethods = exceptMethods
    if (paths !== undefined) match.paths = Object.freeze(paths)
    if (rule.match.tools !== undefined) match.tools = rule.match.tools
    if (capabilities !== undefined) match.capabilities = Object.freeze([...capabilities])
    if (access !== undefined) match.access = access
    if (zone !== undefined) match.zone = zone
    if (rule.match.classificationAtLeast !== undefined) {
      match.classificationAtLeast = rule.match.classificationAtLeast
    }
    if (rule.match.hasBody !== undefined) match.hasBody = rule.match.hasBody
    if (rule.match.hasResponse !== undefined) match.hasResponse = rule.match.hasResponse
    if (rule.match.bodyLimit !== undefined) match.bodyLimit = rule.match.bodyLimit
    return Object.freeze({
      name,
      match: Object.freeze(match),
      require: required,
      forbid: forbidden,
      ...(rule.requireProvenance !== undefined
        ? { requireProvenance: rule.requireProvenance }
        : undefined),
      ...(rule.requireCsrfWithAuthenticated === true
        ? { requireCsrfWithAuthenticated: true }
        : undefined),
    })
  }
  const rules = policy.rules.map(normalize)
  const baseline = (policy.baseline ?? []).map(normalize)
  return Object.freeze({
    rules: Object.freeze(rules),
    ...(baseline.length > 0 ? { baseline: Object.freeze(baseline) } : undefined),
    unmatched: policy.unmatched ?? "error",
    allowEmpty: policy.allowEmpty ?? false,
    flagClassifiedWithoutEvidence: policy.flagClassifiedWithoutEvidence ?? false,
  })
}
