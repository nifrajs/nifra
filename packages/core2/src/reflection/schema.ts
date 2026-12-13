import type { StandardSchemaV1 } from "../schema/standard.ts"
import type { JsonSchema, ReflectedSchemaField, SchemaReflection, SchemaSide } from "./types.ts"

/** Read unknown fields only from non-null objects. */
export const recordOf = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  value !== null && typeof value === "object"
    ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The object check permits key lookup, with all values still unknown.
      (value as Readonly<Record<string, unknown>>)
    : undefined

const standardOf = (value: unknown): StandardSchemaV1 | undefined => {
  const record = recordOf(value)
  const standard = recordOf(record?.["~standard"])
  return standard?.version === 1 && typeof standard.validate === "function"
    ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The standard carrier and callable validator were checked above.
      (value as StandardSchemaV1)
    : undefined
}

/** The JSON Schema a Standard JSON Schema (`~standard.jsonSchema`) converts `side` to, if it has one. */
const standardJsonSchemaOf = (
  standard: StandardSchemaV1,
  side: SchemaSide,
): JsonSchema | undefined => {
  const converters = recordOf(recordOf(standard["~standard"])?.jsonSchema)
  const convert = converters?.[side]
  if (typeof convert !== "function") return undefined
  try {
    return normalizeJsonSchema(Reflect.apply(convert, converters, [{ target: "draft-2020-12" }]))
  } catch {
    // A library throws for a type JSON Schema cannot express (zod's `z.date()`); the schema stays opaque.
    return undefined
  }
}

const jsonSchemaOf = (
  value: unknown,
  standard: StandardSchemaV1 | undefined,
): JsonSchema | undefined => {
  const record = recordOf(value)
  if (record !== undefined && "jsonSchema" in record) {
    const carried = record.jsonSchema
    return normalizeJsonSchema(carried)
  }
  // Some Standard Schema implementations (including TypeBox-shaped adapters) expose an object
  // schema directly rather than through `.jsonSchema`. Only treat an inspectable object shape as
  // metadata here; validation-library internals are otherwise intentionally opaque.
  if (standard !== undefined) {
    return recordOf(record?.properties) !== undefined ? normalizeJsonSchema(record) : undefined
  }
  // A malformed/opaque Standard Schema marker is not raw JSON Schema metadata.
  if (record !== undefined && "~standard" in record) return undefined
  if (typeof value === "boolean" || record !== undefined) return normalizeJsonSchema(value)
  return undefined
}

/** Strip symbol keys and other non-JSON metadata carried by schema-builder objects. */
const normalizeJsonSchema = (value: unknown): JsonSchema | undefined => {
  if (typeof value === "boolean") return value
  if (recordOf(value) === undefined) return undefined
  try {
    const normalized: unknown = JSON.parse(JSON.stringify(value))
    if (typeof normalized === "boolean") return normalized
    const record = recordOf(normalized)
    if (record === undefined) return undefined
    // `~standard` is a Standard Schema *validation* marker, never valid JSON Schema. A TypeBox-shaped
    // carrier (a JSON Schema object that also carries `~standard`, with no separate `.jsonSchema`) would
    // otherwise leak the marker into emitted OpenAPI / mock / form output.
    if (!("~standard" in record)) return record
    const { "~standard": _omitted, ...rest } = record
    return rest
  } catch {
    return undefined
  }
}

const fieldsOf = (schema: JsonSchema | undefined): readonly ReflectedSchemaField[] | undefined => {
  const record = recordOf(schema)
  const properties = recordOf(record?.properties)
  if (properties === undefined) return undefined
  const required = new Set(
    Array.isArray(record?.required)
      ? record.required.filter((name): name is string => typeof name === "string")
      : [],
  )
  const fields: ReflectedSchemaField[] = []
  for (const [name, property] of Object.entries(properties)) {
    if (typeof property !== "boolean" && recordOf(property) === undefined) continue
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only schema objects and booleans reach this branch.
    fields.push({ name, required: required.has(name), schema: property as JsonSchema })
  }
  return fields
}

// The brand a body schema carries its own reader under. Spelled here rather than imported so that
// reflection does not pull the body lane into a bundle that only describes routes.
const BODY_READER = Symbol.for("nifra.body.schemaReader")

const mediaTypesOf = (value: unknown): readonly string[] | undefined => {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined
  try {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The reader symbol is optional and the value remains unknown.
    const reader = (value as Record<symbol, unknown>)[BODY_READER]
    if (typeof reader !== "function") return undefined
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only inspect mediaTypes on a non-null reader object.
    const declared = (reader as { readonly mediaTypes?: unknown }).mediaTypes
    if (!Array.isArray(declared)) return undefined
    const types = declared.filter((type): type is string => typeof type === "string")
    return types.length > 0 ? Object.freeze(types) : undefined
  } catch {
    return undefined
  }
}

// The mark a coercing `@nifrajs/schema` validate carries.
const COERCES = Symbol.for("nifra.schema.coerce")

const coercesOf = (standard: StandardSchemaV1 | undefined): boolean => {
  try {
    const validate: unknown = standard?.["~standard"].validate
    return typeof validate === "function" && Reflect.get(validate, COERCES) === true
  } catch {
    return false
  }
}

/** Reflect a Standard Schema, Nifra/TypeBox schema carrier, or raw JSON Schema. */
export function reflectSchema(value: unknown, side: SchemaSide = "input"): SchemaReflection {
  const standard = standardOf(value)
  const carried = jsonSchemaOf(value, standard)
  const converted =
    carried === undefined && standard !== undefined
      ? standardJsonSchemaOf(standard, side)
      : undefined
  const jsonSchema = carried ?? converted
  const mediaTypes = mediaTypesOf(value)
  return {
    standard,
    jsonSchema,
    ...(converted !== undefined ? { converted: true as const } : undefined),
    fields: fieldsOf(jsonSchema),
    ...(mediaTypes !== undefined ? { mediaTypes } : undefined),
    ...(coercesOf(standard) ? { coerces: true as const } : undefined),
  }
}
