import { toolInputJsonSchema } from "../tool-contract.ts"
import type { CliToolContract } from "./types.ts"

/** Keep CLI options distinct from schema-derived flags. */
export const RESERVED = new Set(["help", "input", "dry-run", "yes", "approve-level", "json"])
type Primitive = "string" | "number" | "integer" | "boolean"

/** Describe how an input field is read from the command line. */
export interface Flag {
  readonly name: string
  readonly kind: Primitive | "json"
  readonly repeated: boolean
  readonly required: boolean
  readonly description: string | undefined
}

/** Derive supported flags from a tool input schema. */
export function flagsOf(tool: CliToolContract): ReadonlyMap<string, Flag> {
  const schema = toolInputJsonSchema(tool)
  const properties = record(schema.properties)
  const required = Array.isArray(schema.required) ? schema.required : []
  const flags = new Map<string, Flag>()
  if (properties === undefined) return flags
  for (const [name, value] of Object.entries(properties)) {
    if (RESERVED.has(name)) continue
    const property = record(value) ?? {}
    const items = property.type === "array" ? record(property.items) : undefined
    const itemKind = items === undefined ? undefined : primitiveOf(items)
    const description = typeof property.description === "string" ? property.description : undefined
    flags.set(name, {
      name,
      kind: items === undefined ? (primitiveOf(property) ?? "json") : (itemKind ?? "json"),
      repeated: items !== undefined,
      required: required.includes(name),
      description,
    })
  }
  return flags
}

function primitiveOf(schema: Record<string, unknown>): Primitive | undefined {
  const type = schema.type
  if (typeof type === "string") return isPrimitive(type) ? type : undefined
  if (Array.isArray(type)) {
    const kinds = type.filter((entry) => entry !== "null")
    const [only] = kinds
    return kinds.length === 1 && typeof only === "string" && isPrimitive(only) ? only : undefined
  }
  const literals = Array.isArray(schema.enum)
    ? schema.enum
    : "const" in schema
      ? [schema.const]
      : undefined
  if (literals !== undefined && literals.length > 0) {
    if (literals.every((literal) => typeof literal === "string")) return "string"
    if (literals.every((literal) => typeof literal === "number")) return "number"
    return undefined
  }
  const members = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : undefined
  if (members === undefined || members.length === 0) return undefined
  const kinds = new Set(members.map((member) => primitiveOf(record(member) ?? {})))
  const [only] = kinds
  return kinds.size === 1 ? only : undefined
}

function isPrimitive(type: string): type is Primitive {
  return type === "string" || type === "number" || type === "integer" || type === "boolean"
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) out[key] = entry
  return out
}
