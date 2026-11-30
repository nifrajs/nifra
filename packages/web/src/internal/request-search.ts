import type { StandardSchemaV1 } from "@nifrajs/core/server"
import { parseSearch, validateSearch } from "../search.ts"
import { isRecord } from "./record.ts"
import { REUSABLE_SCHEMAS } from "./reusable-search.ts"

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

/** The parsed query as one reader's own copy: nested values are copied too, so no reader's edit reaches another's. */
function detach(parsed: Record<string, unknown>): Record<string, unknown> {
  const out = { ...parsed }
  for (const key in out) {
    const value = out[key]
    if (typeof value === "object" && value !== null) out[key] = structuredClone(value)
  }
  return out
}

// A user-defined result can contain accessors or class instances. Cache only ordinary data so a
// copy has the same observable shape. `seen.size > 1` means the result holds nested objects.
function plainSearchData(value: unknown, seen: Set<object>): boolean {
  if (value === null || typeof value !== "object") {
    return typeof value !== "function" && typeof value !== "symbol" && typeof value !== "bigint"
  }
  if (seen.has(value)) return true
  seen.add(value)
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
      !plainSearchData(descriptor.value, seen)
    )
      return false
  }
  return true
}

/** `null` when the result cannot be copied faithfully; its validator then runs for every reader. */
function snapshotOf(validated: Record<string, unknown>): SearchSnapshot | null {
  try {
    const seen = new Set<object>()
    if (!plainSearchData(validated, seen)) return null
    // A result that holds itself is nested too, though the walk saw one object.
    const nested = seen.size > 1 || Object.values(validated).some((value) => value === validated)
    return { value: nested ? structuredClone(validated) : { ...validated }, nested }
  } catch {
    // A proxy, or a result too deep to walk.
    return null
  }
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
  let out: Record<string, unknown> | undefined
  // An unwrapped validator may change the input it shares with the rest of the chain, so one of them
  // turns reuse off for all: a reader that skipped some validators would see a different input.
  const reusable = schemas.every((s) => s === undefined || REUSABLE_SCHEMAS.has(s))
  for (const schema of schemas) {
    if (schema === undefined) continue
    let snapshot = reusable ? memo.validated?.get(schema) : undefined
    if (!snapshot) {
      parsed ??= detach(memo.parsed)
      const validated = validateSearch(schema, parsed)
      if (!isRecord(validated)) {
        throw new TypeError("[nifra/web] a search schema must produce an object")
      }
      if (reusable && snapshot === undefined) {
        snapshot = snapshotOf(validated)
        memo.validated ??= new WeakMap()
        memo.validated.set(schema, snapshot)
      }
      if (!snapshot) {
        out = { ...out, ...validated }
        continue
      }
    }
    // The first reader copies too: a validator may return data it holds on to.
    out = { ...out, ...(snapshot.nested ? structuredClone(snapshot.value) : snapshot.value) }
  }
  return out ?? parsed ?? detach(memo.parsed)
}
