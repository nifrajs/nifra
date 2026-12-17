import { define } from "@nifrajs/kit/server/json-response"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import { isRecord } from "../../internal/record.ts"
import { writtenAt } from "./wire.ts"

/** Rebuilds a value with only what its schema declares; absent when the schema can strip nothing. */
type Projector = (value: unknown) => unknown

const projectors = new WeakMap<object, Projector | null>()

/** The projector for a schema's JSON Schema, compiled once per schema. It writes each `Date` as it
 * descends, as every schema that carries its JSON Schema is judged. */
export function projectorOf(node: object): Projector | undefined {
  let found = projectors.get(node)
  if (found === undefined) {
    found = compileProjector(node) ?? null
    projectors.set(node, found)
  }
  return found ?? undefined
}

/** The JSON Schema a schema carries as `jsonSchema` (every `@nifrajs/schema` `t` schema), if any. */
export function jsonSchemaOf(schema: StandardSchemaV1): object | undefined {
  const node: unknown = Reflect.get(schema, "jsonSchema")
  return typeof node === "object" && node !== null ? node : undefined
}

const objectField = (node: object, key: string): object | undefined => {
  const value: unknown = Reflect.get(node, key)
  return typeof value === "object" && value !== null ? value : undefined
}

function compileProjector(node: unknown): Projector | undefined {
  if (typeof node !== "object" || node === null) return undefined
  const schema: object = node
  const type: unknown = Reflect.get(schema, "type")
  const branches: unknown = Reflect.get(schema, "anyOf") ?? Reflect.get(schema, "oneOf")
  if (Array.isArray(branches)) return compileUnion(branches)
  if (type === "array") {
    const items: unknown = Reflect.get(schema, "items")
    const item = Array.isArray(items) ? undefined : compileProjector(items)
    return item === undefined
      ? undefined
      : (value) => {
          if (!Array.isArray(value)) return value
          const out: unknown[] = []
          for (let i = 0; i < value.length; i++) out.push(item(writtenAt(value[i], i, true)))
          return out
        }
  }
  if (type !== "object") return undefined
  const properties = objectField(schema, "properties") ?? {}
  const keys = Object.keys(properties)
  const nested = new Map<string, Projector>()
  for (const key of keys) {
    const projector = compileProjector(Reflect.get(properties, key))
    if (projector !== undefined) nested.set(key, projector)
  }
  const patterns: Array<readonly [RegExp, Projector | undefined]> = []
  for (const [source, child] of Object.entries(objectField(schema, "patternProperties") ?? {})) {
    let pattern: RegExp
    try {
      pattern = new RegExp(source, "u")
    } catch {
      return undefined // a pattern this engine can't read: the validator judges the value whole
    }
    patterns.push([pattern, compileProjector(child)])
  }
  const closed = Reflect.get(schema, "additionalProperties") === false
  if (!closed && nested.size === 0 && patterns.every(([, projector]) => projector === undefined))
    return undefined
  const declared = new Set(keys)
  return (value) => {
    if (!isRecord(value)) return value
    const out: Record<string, unknown> = closed ? {} : { ...value }
    for (const key of closed ? keys : nested.keys()) {
      if (!hasField(value, key)) continue
      const projector = nested.get(key)
      define(
        out,
        key,
        projector === undefined ? value[key] : projector(writtenAt(value[key], key, true)),
      )
    }
    if (patterns.length > 0) projectPatternKeys(value, out, declared, patterns, closed)
    return out
  }
}

/** A getter on a row class's prototype is a declared field; `Object.prototype`'s members are not. */
const hasField = (value: Record<string, unknown>, key: string): boolean =>
  Object.hasOwn(value, key) || (key in value && !(key in Object.prototype))

/**
 * A union projects a value onto the one branch able to accept it, and leaves anything less certain to
 * the validator. JSON Schema's `object` never matches an array nor `array` an object, so the two are
 * routed apart; two object branches are told apart only by a discriminator (see
 * {@link compileDiscriminated}). A branch that could hold anything (`{}`, `$ref`, `allOf`) stops it.
 */
function compileUnion(branches: readonly unknown[]): Projector | undefined {
  const objects: object[] = []
  const arrays: object[] = []
  if (!sortBranches(branches, objects, arrays)) return undefined
  const forArray = arrays.length === 1 ? compileProjector(arrays[0]) : undefined
  const forObject =
    objects.length === 1
      ? compileProjector(objects[0])
      : objects.length > 1
        ? compileDiscriminated(objects)
        : undefined
  if (forArray === undefined && forObject === undefined) return undefined
  return (value) => {
    if (Array.isArray(value)) return forArray === undefined ? value : forArray(value)
    return forObject !== undefined && isRecord(value) ? forObject(value) : value
  }
}

/** Sort a union's branches, nested unions flattened; `false` when one could hold anything. */
function sortBranches(branches: readonly unknown[], objects: object[], arrays: object[]): boolean {
  for (const branch of branches) {
    if (branch === false) continue
    if (typeof branch !== "object" || branch === null) return false
    const nested: unknown = Reflect.get(branch, "anyOf") ?? Reflect.get(branch, "oneOf")
    if (Array.isArray(nested)) {
      if (!sortBranches(nested, objects, arrays)) return false
      continue
    }
    const type: unknown = Reflect.get(branch, "type")
    if (type === "object") objects.push(branch)
    else if (type === "array") arrays.push(branch)
    else if (typeof type === "string") continue
    else if (type !== undefined || literalsOf(branch) === undefined) return false
  }
  return true
}

/**
 * Object branches that all require one key, each holding literals no other branch holds: at most one
 * branch can accept a value, so projecting onto the branch its tag names cannot strip a field another
 * branch needed. The first such key in the first branch's declared order is used. A value whose tag
 * names no branch is left to the validator, which rejects it.
 */
function compileDiscriminated(branches: readonly object[]): Projector | undefined {
  const projectors = branches.map((branch) => compileProjector(branch))
  const first = branches[0]
  if (first === undefined || projectors.every((projector) => projector === undefined))
    return undefined
  for (const key of Object.keys(objectField(first, "properties") ?? {})) {
    const byTag = new Map<unknown, Projector | undefined>()
    const disjoint = branches.every((branch, index) => {
      const tags = requiredLiterals(branch, key)
      if (tags === undefined) return false
      for (const tag of tags) {
        if (byTag.has(tag)) return false
        byTag.set(tag, projectors[index])
      }
      return true
    })
    if (!disjoint) continue
    return (value) => {
      if (!isRecord(value) || !hasField(value, key)) return value
      const projector = byTag.get(value[key])
      return projector === undefined ? value : projector(value)
    }
  }
  return undefined
}

/** The distinct literals `key` may hold in an object branch that requires it. */
function requiredLiterals(branch: object, key: string): ReadonlySet<unknown> | undefined {
  const required: unknown = Reflect.get(branch, "required")
  const properties = objectField(branch, "properties")
  if (!Array.isArray(required) || !required.includes(key)) return undefined
  if (properties === undefined || !Object.hasOwn(properties, key)) return undefined
  const literals = literalsOf(Reflect.get(properties, key))
  return literals === undefined ? undefined : new Set(literals)
}

const isLiteral = (value: unknown): boolean =>
  value === null || ["string", "number", "boolean"].includes(typeof value)

/** The finite set of primitives a schema admits (`const`, `enum`, `null`, a union of those), else `undefined`. */
function literalsOf(node: unknown): readonly unknown[] | undefined {
  if (typeof node !== "object" || node === null) return undefined
  if (Object.hasOwn(node, "const")) {
    const value: unknown = Reflect.get(node, "const")
    return isLiteral(value) ? [value] : undefined
  }
  const listed: unknown = Reflect.get(node, "enum")
  if (Array.isArray(listed))
    return listed.length > 0 && listed.every(isLiteral) ? listed : undefined
  const branches: unknown = Reflect.get(node, "anyOf") ?? Reflect.get(node, "oneOf")
  if (Array.isArray(branches)) {
    const all: unknown[] = []
    for (const branch of branches) {
      const literals = literalsOf(branch)
      if (literals === undefined) return undefined
      all.push(...literals)
    }
    return all.length > 0 ? all : undefined
  }
  return Reflect.get(node, "type") === "null" ? [null] : undefined
}

/**
 * Carry the undeclared keys a `patternProperties` entry admits: a closed record's keys are all
 * pattern keys, so dropping them empties a valid value. A key two patterns match is copied verbatim,
 * since projecting it onto one could strip what the other requires.
 */
function projectPatternKeys(
  value: Record<string, unknown>,
  out: Record<string, unknown>,
  declared: ReadonlySet<string>,
  patterns: ReadonlyArray<readonly [RegExp, Projector | undefined]>,
  closed: boolean,
): void {
  for (const key of Object.keys(value)) {
    if (declared.has(key)) continue
    let projector: Projector | undefined
    let matches = 0
    for (const [pattern, child] of patterns)
      if (pattern.test(key)) {
        projector = child
        matches++
      }
    if (matches === 0) continue
    if (matches === 1 && projector !== undefined)
      define(out, key, projector(writtenAt(value[key], key, true)))
    else if (closed) define(out, key, value[key])
  }
}
