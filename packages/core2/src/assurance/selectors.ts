import type { CapabilityAccess, CapabilityDefinition, CapabilityZone } from "../capabilities.ts"
import type { DataClassification } from "../classification.ts"
import type { ReflectedRoute } from "../reflection.ts"
import type { Method } from "../router/router.ts"
import type { AssurancePolicy } from "./types.ts"

/** Select routes by their request and policy metadata. */
export interface AssuranceRouteSelector {
  /** Omit for every method. `"WS"` selects WebSocket routes. */
  readonly methods?: readonly (Method | "WS")[]
  /**
   * Skip routes under these methods; `"WS"` skips WebSocket routes. Every other method matches, a
   * custom one such as `PURGE` included, so `["GET", "HEAD", "OPTIONS", "WS"]` selects every route
   * that can change state.
   */
  readonly exceptMethods?: readonly (Method | "WS")[]
  /** Absolute route globs. `*` matches one segment; final `**` matches zero or more. */
  readonly paths?: readonly string[]
  /** Restrict the rule to MCP tool routes (`true`) or non-tool routes (`false`). */
  readonly tools?: boolean
  /**
   * Match routes declaring ANY of these capability tokens.
   *
   * Lets a policy be written about what a route DOES rather than where it lives: "anything that writes
   * to the database must be authenticated" survives a route being moved or renamed, which a path glob
   * does not. Reflection already carries the declared tokens, so this reads what the route said about
   * itself.
   *
   * Naming exact tokens is precise but closed: a rule listing `db.write` does not cover `storage.write`,
   * and a capability added next year escapes it in silence. Prefer `access`/`zone` for a rule that is
   * meant to hold for a CLASS of effect.
   */
  readonly capabilities?: readonly string[]
  /**
   * Match routes declaring any capability whose definition has this access.
   *
   * This is the selector to reach for when the rule is "anything that writes must prove who asked":
   * it is keyed on what the capability IS rather than what it is called, so a token introduced later
   * is covered the day it is declared instead of the day someone remembers to widen the rule.
   *
   * Requires capability definitions. A policy using it without them is refused rather than quietly
   * matching nothing - a selector that matches nothing lets the route fall through to a laxer rule.
   */
  readonly access?: CapabilityAccess
  /**
   * Match routes declaring any capability in this zone. Combined with `access`, both must hold for the
   * SAME capability, so `{ access: "write", zone: "domain" }` is "writes business state" and does not
   * match a route that only writes an audit log.
   */
  readonly zone?: CapabilityZone
  /** Match routes whose response classification is at least this sensitivity. */
  readonly classificationAtLeast?: DataClassification
  /**
   * Match routes by whether they declare a request-body schema. `true` selects routes that parse a
   * body (the buffered-read surface F-001 is about); `false` selects bodyless routes. Reflection
   * already carries `schema.body`, so this reads what the route declared, not where it lives.
   */
  readonly hasBody?: boolean
  /**
   * Match routes by whether they declare a success `response` schema - the routes a response contract
   * can hold to anything. Pair it with `require: ["nifra.response-contract"]` to say "every route
   * that declares a response enforces it" without listing the routes that declare none.
   */
  readonly hasResponse?: boolean
  /**
   * Match routes by their effective transport body policy. `"unlimited"` is the explicit
   * streaming/upload exemption; `"bounded"` is any finite cap (an explicit number or the inherited
   * server default); `"unset"` is a route that declared no `bodyLimit` at all. Lets a baseline say
   * "a body-schema route may never be unlimited" as a first-class, movable invariant rather than a
   * path list. A route with no schema reports `"unset"` unless it names a limit.
   */
  readonly bodyLimit?: "bounded" | "unlimited" | "unset"
}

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
