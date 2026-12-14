import { RouteConfigError } from "@nifrajs/kit/errors"
import { expandOptionalParams } from "@nifrajs/kit/pattern"
import { METHODS } from "@nifrajs/kit/router/router"
import { assertByteLimit } from "@nifrajs/kit/server/body"
import { normalizeRouteCapabilities } from "../../internal/capability-runtime.ts"
import type { ContractShape } from "./types.ts"

const METHOD_SET: ReadonlySet<string> = new Set(METHODS)

/** Validate route options and detect collisions across optional path expansions. */
export function defineContract<const C extends ContractShape>(contract: C): C {
  const seen = new Set<string>()
  for (const [name, op] of Object.entries(contract)) {
    const method = op.method.toUpperCase()
    if (!METHOD_SET.has(method)) {
      throw new RouteConfigError(
        "INVALID_METHOD",
        `operation "${name}": unsupported method "${op.method}"`,
      )
    }
    if (op.path.length === 0 || op.path.charCodeAt(0) !== 47 /* "/" */) {
      throw new RouteConfigError(
        "INVALID_PATH",
        `operation "${name}": path must start with "/": "${op.path}"`,
      )
    }
    if (op.bodyLimitReason !== undefined && op.bodyLimit !== "unlimited") {
      throw new RouteConfigError(
        "INVALID_BODY_LIMIT",
        `operation "${name}": bodyLimitReason is only valid with bodyLimit: "unlimited"`,
      )
    }
    if (op.bodyLimit === "unlimited") {
      if (typeof op.bodyLimitReason !== "string" || op.bodyLimitReason.trim().length === 0) {
        throw new RouteConfigError(
          "INVALID_BODY_LIMIT",
          `operation "${name}": bodyLimit: "unlimited" requires a non-empty bodyLimitReason`,
        )
      }
    } else if (op.bodyLimit !== undefined) {
      try {
        assertByteLimit(op.bodyLimit, "operation bodyLimit")
      } catch {
        throw new RouteConfigError(
          "INVALID_BODY_LIMIT",
          `operation "${name}": bodyLimit must be a non-negative safe integer or "unlimited"`,
        )
      }
    }
    if (op.wire !== undefined && op.wire !== "raw") {
      throw new RouteConfigError(
        "INVALID_WIRE",
        `operation "${name}": wire must be "raw" when specified`,
      )
    }
    if (op.wire === "raw" && op.body !== undefined) {
      throw new RouteConfigError(
        "INVALID_WIRE",
        `operation "${name}": wire: "raw" cannot be combined with a body schema`,
      )
    }
    if (
      op.validationOrder !== undefined &&
      op.validationOrder !== "validate-before-auth" &&
      op.validationOrder !== "auth-before-validation"
    ) {
      throw new RouteConfigError(
        "INVALID_VALIDATION_ORDER",
        `operation "${name}": validationOrder is invalid`,
      )
    }
    // Compared per concrete path, so `/users` collides with the short form of `/users/:id?`.
    for (const path of expandOptionalParams(op.path)) {
      const key = `${method} ${path}`
      if (seen.has(key)) {
        throw new RouteConfigError("DUPLICATE_ROUTE", `duplicate operation route: ${key}`)
      }
      seen.add(key)
    }
    normalizeRouteCapabilities(op.capabilities)
  }
  return contract
}
