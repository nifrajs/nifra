import type { CapabilityDefinition } from "../capabilities.ts"
import type { ReflectedRoute } from "../reflection.ts"
import type { AssuranceRouteSelector } from "./route-selector.ts"
import type { AssurancePolicy } from "./types.ts"
/** Extra inputs an assurance evaluation needs beyond the routes themselves. */
export interface AssuranceEvaluationOptions {
  /**
   * Capability definitions, required by any rule selecting on `access`/`zone`. Normally
   * `config.capabilities.definitions`.
   */
  readonly definitions?: readonly CapabilityDefinition[]
  /**
   * An already-composed reflection view. Web applications use this to evaluate page routes and
   * mounted API routes as one public surface without reflecting only the outer shell.
   */
  readonly routes?: readonly ReflectedRoute[]
}

/** Selector keys that cannot be resolved from reflection alone. */
export const CLASS_SELECTOR_KEYS = ["access", "zone"] as const

const usesClassSelector = (selector: AssuranceRouteSelector): boolean =>
  selector.access !== undefined || selector.zone !== undefined

/** The rules whose selector needs capability definitions to mean anything. */
export function rulesNeedingDefinitions(policy: AssurancePolicy): readonly string[] {
  return [...policy.rules, ...(policy.baseline ?? [])]
    .filter((rule) => usesClassSelector(rule.match))
    .map((rule) => rule.name)
}

/** Index capability definitions for rule evaluation. */
export function definitionMap(
  definitions: readonly CapabilityDefinition[] | undefined,
): ReadonlyMap<string, CapabilityDefinition> {
  return new Map((definitions ?? []).map((definition) => [definition.id, definition]))
}
