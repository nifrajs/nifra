/**
 * Picks the pass/fail check for a schema.
 *
 * `TypeCompiler` output is the fastest check where a JIT can run it. Where generated code cannot run
 * (edge, browser CSP) or only runs interpreted (a `bun compile` executable), a tree of closures over
 * the same rules is used instead: it is ordinary code, so the build compiles it.
 */
import { codeIsInterpreted } from "@nifrajs/core/internal/interpreted"
import {
  ExtendsUndefinedCheck,
  FormatRegistry,
  Kind,
  type TSchema,
  TypeRegistry,
} from "@sinclair/typebox"
import { TypeCompiler } from "@sinclair/typebox/compiler"
import { TypeSystemPolicy } from "@sinclair/typebox/system"
import { Hash, Value } from "@sinclair/typebox/value"
import { isRecord } from "./internal/record.ts"

export type Check = (value: unknown) => boolean

type Node = Record<PropertyKey, unknown>
type Fields = Readonly<Record<string, unknown>>

const isSchema = (value: unknown): value is TSchema =>
  isRecord(value) && typeof Reflect.get(value, Kind) === "string"

const bound = (node: Node, key: string): number | undefined => {
  const value = node[key]
  return typeof value === "number" ? value : undefined
}

/** A constraint TypeBox reads but these closures would not honour with the same coercions. */
const hasOddBound = (node: Node, keys: readonly string[]): boolean =>
  keys.some((key) => node[key] !== undefined && typeof node[key] !== "number")

const STRING_BOUNDS = ["minLength", "maxLength"] as const
const NUMBER_BOUNDS = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
] as const
const ARRAY_BOUNDS = ["minItems", "maxItems"] as const
const OBJECT_BOUNDS = ["minProperties", "maxProperties"] as const

function stringCheck(node: Node): Check | null {
  if (hasOddBound(node, STRING_BOUNDS)) return null
  const min = bound(node, "minLength")
  const max = bound(node, "maxLength")
  const { pattern, format } = node
  if (pattern !== undefined && typeof pattern !== "string") return null
  if (format !== undefined && typeof format !== "string") return null
  const regex = pattern === undefined ? undefined : new RegExp(pattern)
  if (min === undefined && max === undefined && regex === undefined && format === undefined)
    return (value) => typeof value === "string"
  return (value) => {
    if (typeof value !== "string") return false
    if (min !== undefined && !(value.length >= min)) return false
    if (max !== undefined && !(value.length <= max)) return false
    if (regex !== undefined && !regex.test(value)) return false
    // Looked up per value: a format may be registered after the schema is built.
    return format === undefined || (FormatRegistry.Get(format)?.(value) ?? false)
  }
}

function numberCheck(node: Node, integer: boolean): Check | null {
  if (hasOddBound(node, NUMBER_BOUNDS)) return null
  const min = bound(node, "minimum")
  const max = bound(node, "maximum")
  const above = bound(node, "exclusiveMinimum")
  const below = bound(node, "exclusiveMaximum")
  const step = bound(node, "multipleOf")
  return (value) => {
    if (typeof value !== "number") return false
    if (integer) {
      if (!Number.isInteger(value)) return false
    } else if (!Number.isFinite(value) && !TypeSystemPolicy.IsNumberLike(value)) return false
    if (below !== undefined && !(value < below)) return false
    if (above !== undefined && !(value > above)) return false
    if (max !== undefined && !(value <= max)) return false
    if (min !== undefined && !(value >= min)) return false
    return step === undefined || value % step === 0
  }
}

function arrayCheck(node: Node): Check | null {
  if (hasOddBound(node, ARRAY_BOUNDS)) return null
  if (node.contains !== undefined || node.minContains !== undefined) return null
  if (node.maxContains !== undefined) return null
  const item = build(node.items)
  if (item === null) return null
  const min = bound(node, "minItems")
  const max = bound(node, "maxItems")
  const unique = node.uniqueItems === true
  return (value) => {
    if (!Array.isArray(value)) return false
    if (min !== undefined && !(value.length >= min)) return false
    if (max !== undefined && !(value.length <= max)) return false
    for (let i = 0; i < value.length; i++) if (!item(value[i])) return false
    if (!unique) return true
    const seen = new Set<bigint>()
    // Stops at the first repeat, as TypeBox does: `Hash` throws for a value it cannot encode.
    for (const element of value) {
      const hashed = Hash(element)
      if (seen.has(hashed)) return false
      seen.add(hashed)
    }
    return true
  }
}

function objectCheck(node: Node): Check | null {
  if (hasOddBound(node, OBJECT_BOUNDS)) return null
  const properties = node.properties
  if (!isRecord(properties)) return null
  const required = node.required ?? []
  if (!Array.isArray(required)) return null
  const keys = Object.getOwnPropertyNames(properties)
  const checks: Check[] = []
  const mandatory: boolean[] = []
  // A required key that may hold `undefined` still has to be present.
  const present: boolean[] = []
  for (const key of keys) {
    const property = properties[key]
    const check = build(property)
    if (check === null || !isSchema(property)) return null
    const kind = property[Kind]
    checks.push(check)
    mandatory.push(required.includes(key))
    present.push(kind === "Any" || kind === "Unknown" || ExtendsUndefinedCheck(property))
  }
  const extra = node.additionalProperties
  const extraCheck = typeof extra === "object" && extra !== null ? build(extra) : undefined
  if (extraCheck === null) return null
  const closed = extra === false
  const known = new Set(keys)
  const allRequired = required.length === keys.length
  const min = bound(node, "minProperties")
  const max = bound(node, "maxProperties")
  return (value) => {
    if (!isRecord(value) && !TypeSystemPolicy.IsObjectLike(value)) return false
    // TypeBox's policy helpers are untyped JavaScript, which a compiled executable runs slowly, so they
    // are called only for values a policy switch can change.
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the policy check above passed, so `value` is an object whose keys are read as unknown.
    const fields = value as Fields
    if (min !== undefined && !(Object.getOwnPropertyNames(fields).length >= min)) return false
    if (max !== undefined && !(Object.getOwnPropertyNames(fields).length <= max)) return false
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!
      const check = checks[i]!
      if (mandatory[i]) {
        if (!check(fields[key])) return false
        if (present[i] && !(key in fields)) return false
      } else if (TypeSystemPolicy.IsExactOptionalProperty(fields, key) && !check(fields[key])) {
        return false
      }
    }
    if (closed) {
      const own = Object.getOwnPropertyNames(fields)
      if (allRequired && own.length === keys.length) return true
      for (const key of own) if (!known.has(key)) return false
    } else if (extraCheck !== undefined) {
      for (const key of Object.getOwnPropertyNames(fields))
        if (!known.has(key) && !extraCheck(fields[key])) return false
    }
    return true
  }
}

function recordCheck(node: Node): Check | null {
  if (hasOddBound(node, OBJECT_BOUNDS)) return null
  const patterns = node.patternProperties
  if (!isRecord(patterns)) return null
  const [entry] = Object.entries(patterns)
  if (entry === undefined) return null
  const member = build(entry[1])
  if (member === null) return null
  const regex = new RegExp(entry[0])
  const extra = node.additionalProperties
  const extraCheck = typeof extra === "object" && extra !== null ? build(extra) : undefined
  if (extraCheck === null) return null
  const closed = extra === false
  const min = bound(node, "minProperties")
  const max = bound(node, "maxProperties")
  return (value) => {
    if (!TypeSystemPolicy.IsRecordLike(value)) return false
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the policy check above passed, so `value` is an object whose keys are read as unknown.
    const fields = value as Fields
    if (min !== undefined && !(Object.getOwnPropertyNames(fields).length >= min)) return false
    if (max !== undefined && !(Object.getOwnPropertyNames(fields).length <= max)) return false
    for (const [key, held] of Object.entries(fields)) {
      if (regex.test(key)) {
        if (!member(held)) return false
      } else if (extraCheck !== undefined && !extraCheck(held)) return false
    }
    return !closed || Object.getOwnPropertyNames(fields).every((key) => regex.test(key))
  }
}

function unionCheck(node: Node): Check | null {
  if (!Array.isArray(node.anyOf)) return null
  const branches: Check[] = []
  for (const branch of node.anyOf) {
    const check = build(branch)
    if (check === null) return null
    branches.push(check)
  }
  return (value) => {
    for (const branch of branches) if (branch(value)) return true
    return false
  }
}

function build(node: unknown): Check | null {
  // `$id` makes a node a reference target, which these closures do not resolve.
  if (!isRecord(node) || Reflect.get(node, "$id") !== undefined) return null
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `isRecord` passed; a schema node is read key by key, symbol keys included.
  const schema = node as Node
  const kind = schema[Kind]
  if (typeof kind !== "string") return null
  switch (kind) {
    case "String":
      return stringCheck(schema)
    case "Number":
      return numberCheck(schema, false)
    case "Integer":
      return numberCheck(schema, true)
    case "Boolean":
      return (value) => typeof value === "boolean"
    case "Null":
      return (value) => value === null
    case "Literal": {
      const expected = schema.const
      return (value) => value === expected
    }
    case "Any":
    case "Unknown":
      return () => true
    case "Object":
      return objectCheck(schema)
    case "Array":
      return arrayCheck(schema)
    case "Record":
      return recordCheck(schema)
    case "Union":
      return unionCheck(schema)
    default: {
      // A registered kind (`t.date()`, `t.json()`, a caller's own). Built-ins are never registered,
      // so one not handled above falls through to TypeBox.
      if (!TypeRegistry.Has(kind)) return null
      return (value) => TypeRegistry.Get(kind)?.(schema, value) === true
    }
  }
}

/** The closure check for `schema`, or `null` when some node of it is not covered. */
export function closureCheck(schema: TSchema): Check | null {
  return build(schema)
}

/**
 * The check `validate` runs. `evalFree` rules out generating code at all: the schema carries text
 * `TypeCompiler` would miscompile, or a browser page would log the attempt under its CSP.
 */
export function buildCheck(schema: TSchema, evalFree: boolean): Check {
  if (evalFree || codeIsInterpreted()) {
    const closure = closureCheck(schema)
    if (closure !== null) return closure
  }
  if (!evalFree) {
    try {
      const compiled = TypeCompiler.Compile(schema)
      return (value) => compiled.Check(value)
    } catch {
      // Dynamic codegen disallowed (edge).
      const closure = closureCheck(schema)
      if (closure !== null) return closure
    }
  }
  return (value) => Value.Check(schema, value)
}
