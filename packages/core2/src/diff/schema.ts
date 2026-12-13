import type { JsonSchema } from "../reflection.ts"
import type { DiffSeverity } from "./types.ts"

/** Specify which side of the request boundary consumes the schema. */
export type Direction = "request" | "response"

/** Compare the serialized representation of two JSON values. */
export const jsonEqual = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

const enumOf = (schema: JsonSchema | undefined): readonly unknown[] | undefined => {
  if (typeof schema !== "object" || schema === null) return undefined
  const candidate = schema.enum
  return Array.isArray(candidate) ? candidate : undefined
}

const withoutEnum = (schema: JsonSchema): unknown => {
  if (typeof schema !== "object" || schema === null) return schema
  const { enum: _omitted, ...rest } = schema
  return rest
}

const isSuperset = (outer: readonly unknown[], inner: readonly unknown[]): boolean => {
  const keys = new Set(outer.map((value) => JSON.stringify(value)))
  return inner.every((value) => keys.has(JSON.stringify(value)))
}

/** Compare two JSON Schemas for one position. */
export const compareJsonSchema = (
  direction: Direction,
  before: JsonSchema,
  after: JsonSchema,
): DiffSeverity | undefined => {
  if (jsonEqual(before, after)) return undefined
  const beforeEnum = enumOf(before)
  const afterEnum = enumOf(after)
  if (
    beforeEnum !== undefined &&
    afterEnum !== undefined &&
    jsonEqual(withoutEnum(before), withoutEnum(after))
  ) {
    const compatible =
      direction === "request"
        ? isSuperset(afterEnum, beforeEnum)
        : isSuperset(beforeEnum, afterEnum)
    return compatible ? "compatible" : "breaking"
  }
  return "breaking"
}
