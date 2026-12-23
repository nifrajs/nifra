/**
 * Phase 1: Lower `@nifrajs/schema` / Standard Schema JSON Schema into `@nifrajs/verify-core`
 * symbolic `DomainType`s and bounded representative model-checker inputs.
 */

import type { JsonSchema } from "@nifrajs/core/reflection"
import { type DomainType, v } from "@nifrajs/verify-core"
import { sourcePredicate } from "./predicate.ts"

const SAFE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

// biome-ignore lint/plugin/noHelperCopy: Local JSON-schema object guard keeps schema-to-domain self-contained.
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const UNSAMPLED_KEYWORDS = [
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "pattern",
  "format",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
] as const

const RESPONSE_BOUNDS = [
  ["minimum", ">="],
  ["maximum", "<="],
  ["exclusiveMinimum", ">"],
  ["exclusiveMaximum", "<"],
] as const

type BoundOperator = (typeof RESPONSE_BOUNDS)[number][1]

const HOLDS: Readonly<Record<BoundOperator, (held: number, bound: number) => boolean>> = {
  ">=": (held, bound) => held >= bound,
  "<=": (held, bound) => held <= bound,
  ">": (held, bound) => held > bound,
  "<": (held, bound) => held < bound,
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * Lower a JSON Schema node into a `@nifrajs/verify-core` symbolic `DomainType`.
 * Returns `undefined` when the schema uses constructs outside the SMT domain subset
 * (for example arbitrary arrays, unions, or opaque `any`).
 */
export function jsonSchemaToDomain(schema: JsonSchema | undefined): DomainType | undefined {
  if (schema === undefined || typeof schema === "boolean" || !isRecord(schema)) return undefined

  if (typeof schema.const === "string") {
    return v.enum(schema.const)
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    if (schema.enum.every((item): item is string => typeof item === "string")) {
      const [first, ...rest] = schema.enum
      if (first !== undefined) return v.enum(first, ...rest)
    }
    return undefined
  }

  const type = schema.type
  if (type === "boolean") return v.bool()

  if (type === "integer") {
    const min = asFiniteNumber(schema.minimum)
    const max = asFiniteNumber(schema.maximum)
    const bounds: { min?: number; max?: number } = {}
    if (min !== undefined) bounds.min = Math.ceil(min)
    if (max !== undefined) bounds.max = Math.floor(max)
    return v.int(bounds)
  }

  if (type === "number") {
    const min = asFiniteNumber(schema.minimum)
    const max = asFiniteNumber(schema.maximum)
    const bounds: { min?: number; max?: number } = {}
    if (min !== undefined) bounds.min = min
    if (max !== undefined) bounds.max = max
    return v.real(bounds)
  }

  if (type === "string") {
    const minLength = asFiniteNumber(schema.minLength)
    return v.string(minLength !== undefined && minLength >= 1 ? { nonEmpty: true } : undefined)
  }

  if (type === "object" && isRecord(schema.properties)) {
    const fields: Record<string, DomainType> = {}
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (!SAFE_IDENT_RE.test(key)) continue
      // An optional property may be absent, which no symbolic domain models.
      if (!Array.isArray(schema.required) || !schema.required.includes(key)) return undefined
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
      const lowered = jsonSchemaToDomain(propSchema as JsonSchema)
      if (lowered === undefined) return undefined
      fields[key] = lowered
    }
    if (Object.keys(fields).length === 0) return undefined
    return v.object(fields)
  }

  return undefined
}

/**
 * Lower an object JSON Schema into a named `Record<string, DomainType>` suitable for
 * `definePolicyProof({ domain })` or `defineContractProof({ input })`.
 */
export function schemaToDomainRecord(
  schema: JsonSchema | undefined,
): Readonly<Record<string, DomainType>> | undefined {
  const lowered = jsonSchemaToDomain(schema)
  if (lowered === undefined || lowered.kind !== "object") return undefined
  return lowered.fields
}

/**
 * Deterministically synthesize a small, bounded set of valid representative inputs from a
 * JSON Schema for bounded model checking (`definePredictiveProof` / `defineStateMachine`).
 */
export function synthesizeRepresentativeInputs(
  schema: JsonSchema | undefined,
  limit = 3,
): readonly unknown[] {
  if (schema === undefined || typeof schema === "boolean" || !isRecord(schema) || limit <= 0) {
    return Object.freeze([])
  }

  if (schema.const !== undefined) return Object.freeze([schema.const])

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return Object.freeze(schema.enum.slice(0, limit))
  }

  const type = schema.type
  if (type === "boolean") {
    return Object.freeze([false, true].slice(0, limit))
  }

  // A sample that violates a constraint is not an input the route accepts, so give none.
  if (UNSAMPLED_KEYWORDS.some((keyword) => schema[keyword] !== undefined)) return Object.freeze([])

  if (type === "integer" || type === "number") {
    const rawMin = asFiniteNumber(schema.minimum)
    const rawMax = asFiniteNumber(schema.maximum)
    const max = rawMax === undefined ? undefined : type === "integer" ? Math.floor(rawMax) : rawMax
    // With only a maximum, start at or below it: `maximum: -1` admits negative values.
    const min =
      rawMin === undefined ? Math.min(0, max ?? 0) : type === "integer" ? Math.ceil(rawMin) : rawMin
    if (max !== undefined && min > max) return Object.freeze([])
    const candidates: number[] = [min]
    const step = type === "integer" ? 1 : 0.5
    if (max === undefined || min + step <= max) candidates.push(min + step)
    if (max !== undefined && max > min + step) {
      candidates.push(type === "integer" ? Math.min(max, min + 2) : Math.min(max, min + 1))
    }
    return Object.freeze([...new Set(candidates)].slice(0, limit))
  }

  if (type === "string") {
    const minLength = asFiniteNumber(schema.minLength) ?? 0
    // A shorter sample would not be a valid input; past a small bound, give none.
    const maxLength = asFiniteNumber(schema.maxLength) ?? Number.POSITIVE_INFINITY
    if (minLength > 1024 || minLength > maxLength) return Object.freeze([])
    const length = Math.min(Math.max(1, minLength), maxLength)
    const samples = length === 0 ? [""] : ["a".repeat(length), "b".repeat(length)]
    return Object.freeze(samples.slice(0, limit))
  }

  if (type === "object" && isRecord(schema.properties)) {
    const entries = Object.entries(schema.properties)
    if (entries.length === 0) return Object.freeze([{}])
    const fieldValues: Array<readonly [string, readonly unknown[]]> = []
    for (const [key, propSchema] of entries) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
      const values = synthesizeRepresentativeInputs(propSchema as JsonSchema, Math.min(limit, 2))
      if (values.length === 0) return Object.freeze([])
      fieldValues.push([key, values])
    }

    // Build cartesian product capped strictly at `limit` to keep model checking fast and bounded.
    let combos: Record<string, unknown>[] = [{}]
    for (const [key, values] of fieldValues) {
      const next: Record<string, unknown>[] = []
      for (const combo of combos) {
        for (const val of values) {
          next.push({ ...combo, [key]: val })
          if (next.length >= limit) break
        }
        if (next.length >= limit) break
      }
      combos = next
    }
    return Object.freeze(combos.map((item) => Object.freeze(item)))
  }

  return Object.freeze([])
}

/**
 * Build a pure SMT-compilable postcondition function source string from a response JSON Schema,
 * verifying that returned top-level numeric fields stay within their declared inclusive and
 * exclusive bounds. String lengths and other constraints are not checked. A numeric bound it cannot
 * express yields no postcondition, which leaves the route unproved.
 */
export function buildResponseBoundPostcondition(
  responseSchema: JsonSchema | undefined,
  paramNames: readonly string[],
): ((...args: unknown[]) => boolean) | undefined {
  if (
    responseSchema === undefined ||
    typeof responseSchema === "boolean" ||
    !isRecord(responseSchema) ||
    responseSchema.type !== "object" ||
    !isRecord(responseSchema.properties)
  ) {
    return undefined
  }

  // Parameter names go into source text the SMT compiler parses, so only plain identifiers may
  const seenParams = new Set<string>()
  for (const name of paramNames) {
    if (!SAFE_IDENT_RE.test(name) || name === "__result" || seenParams.has(name)) {
      return undefined
    }
    seenParams.add(name)
  }

  const checks: { readonly key: string; readonly op: BoundOperator; readonly bound: number }[] = []
  for (const [key, propSchema] of Object.entries(responseSchema.properties)) {
    if (!SAFE_IDENT_RE.test(key) || !isRecord(propSchema)) continue
    if (propSchema.type === "integer" || propSchema.type === "number") {
      if (propSchema.multipleOf !== undefined) return undefined
      for (const [keyword, op] of RESPONSE_BOUNDS) {
        if (propSchema[keyword] === undefined) continue
        const bound = asFiniteNumber(propSchema[keyword])
        if (bound === undefined) return undefined
        checks.push({ key, op, bound })
      }
    }
  }

  if (checks.length === 0) return undefined
  return sourcePredicate(
    [...paramNames, "__result"],
    checks.map((c) => `__result.${c.key} ${c.op} ${c.bound}`).join(" && "),
    (args) =>
      checks.every((c) => HOLDS[c.op](Number(Reflect.get(Object(args.at(-1)), c.key)), c.bound)),
  )
}
