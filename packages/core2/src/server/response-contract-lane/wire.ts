import { DATE_TO_JSON, define, readsShippedTime } from "@nifrajs/kit/server/json-response"

/** `__proto__` is a declared name like any other here; plain assignment would set the prototype. */
const MAX_HOOK_SCAN_DEPTH = 64

const isDate = (value: object, hook: unknown): value is Date =>
  hook === DATE_TO_JSON && value instanceof Date

/**
 * Whether `value` holds a `toJSON` hook, a `Date`'s only when `dates` writes them. Stops at the first
 * and allocates nothing: most payloads have none, and this is the price every contracted response
 * pays.
 */
export function hasHook(value: object, depth: number, dates: boolean): boolean {
  if (depth > MAX_HOOK_SCAN_DEPTH) return true
  const hook: unknown = Reflect.get(value, "toJSON")
  if (typeof hook === "function") return dates || !isDate(value, hook)
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i]
      if (typeof item === "object" && item !== null && hasHook(item, depth + 1, dates)) return true
    }
    return false
  }
  // Inherited enumerable keys are scanned too; that only ever sends a value to the copying walk.
  for (const key in value) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `key` was enumerated from `value`; `Reflect.get` here halves the speed of this for-in.
    const field: unknown = (value as Record<string, unknown>)[key]
    if (typeof field === "object" && field !== null && hasHook(field, depth + 1, dates)) return true
  }
  return false
}

/**
 * What `JSON.stringify` writes for `value`: every `toJSON` hook applied as the serializer applies it,
 * so the contract judges the bytes that go out rather than fields a hook then replaces. Copies only the
 * containers above a hook. A `Date` keeps its object unless `dates`.
 */
export const wireValueOf = (value: unknown, dates: boolean): unknown =>
  typeof value === "object" && value !== null && hasHook(value, 0, dates)
    ? wireValue(value, "", [], dates)
    : value

export const wireValue = (
  value: unknown,
  key: string | number,
  path: object[],
  dates: boolean,
): unknown => wireChildren(writtenAt(value, key, dates), path, dates)

/** `value` as the serializer takes it under `key`: its own hook applied, its fields still as they are. */
export function writtenAt(value: unknown, key: string | number, dates: boolean): unknown {
  if (typeof value !== "object" || value === null) return value
  const hook: unknown = Reflect.get(value, "toJSON")
  if (typeof hook !== "function") return value
  if (isDate(value, hook)) {
    if (!dates) return value
    if (readsShippedTime(value))
      return Number.isFinite(value.valueOf()) ? value.toISOString() : null
  }
  return fieldsOf(Reflect.apply(hook, value, [String(key)]))
}

/**
 * The serializer calls one hook per value, so a hook's result that has a hook of its own is written
 * by its fields. Copying them out keeps that second hook from running when the checked value is sent.
 */
function fieldsOf(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value
  if (typeof Reflect.get(value, "toJSON") !== "function") return value
  if (Array.isArray(value)) return Array.from({ length: value.length }, (_, i): unknown => value[i])
  const fields: Record<string, unknown> = {}
  for (const name of Object.keys(value))
    if (name !== "toJSON") define(fields, name, Reflect.get(value, name))
  return fields
}

/** `value` with each of its fields written; a container is copied once, when a first field changes. */
function wireChildren(value: unknown, path: object[], dates: boolean): unknown {
  // A cycle is left as it is for `JSON.stringify` to refuse.
  if (typeof value !== "object" || value === null || path.includes(value)) return value
  path.push(value)
  // A primitive is written as it is, so only an object field is walked.
  if (Array.isArray(value)) {
    let items: unknown[] | undefined
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i]
      if (typeof item !== "object" || item === null) continue
      const written = wireValue(item, i, path, dates)
      if (written === item) continue
      items ??= value.slice()
      items[i] = written
    }
    path.pop()
    return items ?? value
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every key read below comes from `Object.keys(value)`; `Reflect.get` costs a call per field.
  const record = value as Record<string, unknown>
  let out: Record<string, unknown> | undefined
  for (const name of Object.keys(record)) {
    const field = record[name]
    if (typeof field !== "object" || field === null) continue
    const written = wireValue(field, name, path, dates)
    if (written === field) continue
    // A spread copies the own enumerable fields JSON writes, faster than one assignment each.
    out ??= { ...record }
    define(out, name, written)
  }
  path.pop()
  return out ?? value
}
