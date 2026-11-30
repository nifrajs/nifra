import type { StandardSchemaV1 } from "@nifrajs/core/server"
import { parseSearch, validateSearch } from "../search.ts"
import { isRecord } from "./record.ts"

interface RequestSearch {
  readonly raw: string
  readonly parsed: Record<string, unknown>
  validated?: WeakMap<StandardSchemaV1, SearchSnapshot | null>
}

interface SearchSnapshot {
  readonly value: Record<string, unknown>
  readonly nested: boolean
}

// A page request asks for its search from the loader context, the effective search and the render
// props. Keyed by the Request like the URL split, so the query is parsed once.
const REQUEST_SEARCH = new WeakMap<Request, RequestSearch>()

const REUSABLE_SCHEMAS = new WeakSet<StandardSchemaV1>()

/** Reuse a deterministic search schema's validation within one server request. Opt in for validators
 * that depend only on the input, leave it unchanged, and return plain search data. Each reader gets
 * its own copy. Use the same schema in the client to keep search and hydration identical. */
export function memoizeSearchSchema<S extends StandardSchemaV1>(schema: S): S {
  REUSABLE_SCHEMAS.add(schema)
  return schema
}

/** The parsed query as one reader's own copy: nested values are copied too, so no reader's edit reaches another's. */
function detach(parsed: Record<string, unknown>): Record<string, unknown> {
  const out = { ...parsed }
  for (const key in out) {
    const value = out[key]
    if (typeof value === "object" && value !== null) out[key] = structuredClone(value)
  }
  return out
}

// A user-defined result can contain accessors, class instances, or cycles. Cache only ordinary
// data so a copy has the same observable shape. The depth limit also bounds the marking walk.
function plainSearchData(
  value: unknown,
  budget: { remaining: number; nested: boolean },
  depth = 0,
): boolean {
  if (--budget.remaining < 0) return false
  if (value === null || typeof value !== "object") {
    const type = typeof value
    return (
      value === null ||
      type === "string" ||
      type === "number" ||
      type === "boolean" ||
      type === "undefined"
    )
  }
  if (depth === 12) return false
  if (depth !== 0) budget.nested = true
  const proto = Object.getPrototypeOf(value)
  if ((proto !== Object.prototype && proto !== Array.prototype) || !Object.isExtensible(value))
    return false
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === "length") continue
    if (typeof key !== "string") return false
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (
      descriptor?.enumerable !== true ||
      descriptor.configurable !== true ||
      descriptor.writable !== true ||
      !("value" in descriptor) ||
      !plainSearchData(descriptor.value, budget, depth + 1)
    )
      return false
  }
  return true
}

/**
 * `searchOfChain` for one request. The output is the same value; the query is parsed once however many
 * times the request asks. Arbitrary validators run per reader and may mutate their own input.
 */
export function searchOfRequest(
  request: Request,
  schemas: readonly (StandardSchemaV1 | undefined)[],
  raw: string,
): Record<string, unknown> {
  let memo = REQUEST_SEARCH.get(request)
  if (memo === undefined || memo.raw !== raw) {
    memo = { raw, parsed: parseSearch(raw) }
    REQUEST_SEARCH.set(request, memo)
  }
  let parsed: Record<string, unknown> | undefined
  let canonical = true
  let out: Record<string, unknown> | undefined
  for (const schema of schemas) {
    if (schema === undefined) continue
    const reusable: boolean = canonical && REUSABLE_SCHEMAS.has(schema)
    const previous = reusable ? memo.validated?.get(schema) : undefined
    if (previous !== undefined && previous !== null) {
      const value = previous.nested ? structuredClone(previous.value) : previous.value
      out = { ...out, ...value }
      continue
    }
    parsed ??= detach(memo.parsed)
    const validated = validateSearch(schema, parsed)
    if (!isRecord(validated)) {
      throw new TypeError("[nifra/web] a search schema must produce an object")
    }
    if (reusable && previous === undefined) {
      memo.validated ??= new WeakMap()
      try {
        const budget = { remaining: 1024, nested: false }
        const snapshot = plainSearchData(validated, budget)
          ? {
              value: budget.nested ? structuredClone(validated) : { ...validated },
              nested: budget.nested,
            }
          : null
        memo.validated.set(schema, snapshot)
      } catch {
        // A proxy or exotic value falls back to the validator's original per-reader contract.
        memo.validated.set(schema, null)
      }
    }
    canonical = reusable && memo.validated?.get(schema) !== null
    out = { ...out, ...validated }
  }
  return out ?? parsed ?? detach(memo.parsed)
}
