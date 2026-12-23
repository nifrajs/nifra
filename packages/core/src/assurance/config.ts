import { defineCapabilityPolicy } from "../capabilities.ts"
import { assertInvariantsConfig, frozenInvariantsConfig } from "./invariants.ts"
import { defineAssurancePolicy } from "./policy.ts"
import { CLASS_SELECTOR_KEYS, rulesNeedingDefinitions } from "./selectors.ts"
import type { AssuranceConfig } from "./types.ts"

/** Identity helper for a `nifra.assurance.ts` default export. */
export function defineAssuranceConfig(config: AssuranceConfig): AssuranceConfig {
  if (config.manifest?.path !== undefined && config.manifest.path.trim() === "") {
    throw new Error("route assurance: manifest path must be non-empty")
  }
  if (config.manifest?.signer !== undefined && typeof config.manifest.signer !== "function") {
    throw new Error("route assurance: manifest signer must be a function")
  }
  if (
    config.verification?.signer !== undefined &&
    typeof config.verification.signer !== "function"
  ) {
    throw new Error("route assurance: verification signer must be a function")
  }
  if (
    config.verification?.publicKey !== undefined &&
    typeof config.verification.publicKey !== "function"
  ) {
    throw new Error("route assurance: verification publicKey must be a function")
  }
  if (config.invariants !== undefined) assertInvariantsConfig(config.invariants)
  if (config.rulePacks !== undefined) {
    if (!Array.isArray(config.rulePacks))
      throw new TypeError("route assurance: rulePacks must be an array")
    const names = new Set<string>()
    for (const pack of config.rulePacks) {
      if (typeof pack.name !== "string" || pack.name.trim() === "")
        throw new TypeError("route assurance: rule pack name must be non-empty")
      if (names.has(pack.name)) throw new Error(`route assurance: duplicate rule pack ${pack.name}`)
      names.add(pack.name)
      if (!Array.isArray(pack.rules))
        throw new TypeError(`route assurance: invalid rules in ${pack.name}`)
    }
  }
  if (config.assureSink !== undefined) {
    if (
      typeof config.assureSink !== "object" ||
      config.assureSink === null ||
      Array.isArray(config.assureSink)
    )
      throw new TypeError("route assurance: assureSink must be an object")
    const record = Object.fromEntries(Object.entries(config.assureSink))
    if (typeof record.record !== "function")
      throw new TypeError("route assurance: assureSink.record must be a function")
  }
  if (config.idempotency !== undefined) {
    if (!Array.isArray(config.idempotency))
      throw new TypeError("route assurance: idempotency must be an array")
    for (const workload of config.idempotency) {
      if (
        typeof workload.name !== "string" ||
        workload.name.trim() === "" ||
        typeof workload.run !== "function"
      )
        throw new TypeError("route assurance: idempotency workloads require name and run")
    }
  }
  if (config.size !== undefined) {
    if (typeof config.size !== "object" || config.size === null || Array.isArray(config.size))
      throw new TypeError("route assurance: size must be an object")
    for (const [name, value] of Object.entries(config.size)) {
      if (name !== "outDir" && name !== "maxBytes" && name !== "maxGzipBytes")
        throw new TypeError(`route assurance: unknown size key ${name}`)
      if (name === "outDir" && typeof value !== "string")
        throw new TypeError("route assurance: size.outDir must be a string")
      if (
        (name === "maxBytes" || name === "maxGzipBytes") &&
        (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      )
        throw new TypeError(`route assurance: size.${name} must be a non-negative number`)
    }
  }
  const policy = defineAssurancePolicy(config.policy)
  const capabilities =
    config.capabilities !== undefined ? defineCapabilityPolicy(config.capabilities) : undefined
  // An `access`/`zone` selector is resolved through the capability definitions. Without them it can
  // only ever match nothing, and a rule that matches nothing does not fail - the route falls past it
  // to whatever laxer rule comes next. Refuse the config here rather than ship a policy whose
  // strictest rule is inert.
  // With definitions in hand, a selected token they do not define can never be declared by a route
  // that passes capability assurance, so the rule would match nothing.
  if (capabilities !== undefined) {
    const defined = new Set(capabilities.definitions.map((definition) => definition.id))
    for (const rule of [...policy.rules, ...(policy.baseline ?? [])]) {
      const undefinedToken = rule.match.capabilities?.find((token) => !defined.has(token))
      if (undefinedToken !== undefined) {
        throw new Error(
          `route assurance: rule ${JSON.stringify(rule.name)} selects capability ${JSON.stringify(undefinedToken)}, which the capability policy does not define`,
        )
      }
    }
  }
  const needDefinitions = rulesNeedingDefinitions(policy)
  if (needDefinitions.length > 0 && (capabilities?.definitions.length ?? 0) === 0) {
    throw new Error(
      `route assurance: rule(s) ${needDefinitions
        .map((name) => JSON.stringify(name))
        .join(
          ", ",
        )} select on ${CLASS_SELECTOR_KEYS.join("/")}, which needs capability definitions - add a \`capabilities\` policy defining the tokens your routes declare`,
    )
  }
  return Object.freeze({
    source: config.source,
    policy,
    ...(capabilities !== undefined ? { capabilities } : undefined),
    ...(config.manifest !== undefined
      ? {
          manifest: Object.freeze({
            ...(config.manifest.path !== undefined ? { path: config.manifest.path } : undefined),
            ...(config.manifest.signer !== undefined
              ? { signer: config.manifest.signer }
              : undefined),
          }),
        }
      : undefined),
    ...(config.invariants !== undefined
      ? { invariants: frozenInvariantsConfig(config.invariants) }
      : undefined),
    ...(config.verification !== undefined
      ? { verification: Object.freeze({ ...config.verification }) }
      : undefined),
    ...(config.rulePacks !== undefined
      ? { rulePacks: Object.freeze([...config.rulePacks]) }
      : undefined),
    ...(config.assureSink !== undefined ? { assureSink: config.assureSink } : undefined),
    ...(config.idempotency !== undefined
      ? { idempotency: Object.freeze([...config.idempotency]) }
      : undefined),
    ...(config.size !== undefined ? { size: Object.freeze({ ...config.size }) } : undefined),
  })
}
