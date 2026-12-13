import type { JsonSchema, ReflectedSchemaField } from "../reflection.ts"
import { compareJsonSchema, type Direction, jsonEqual } from "./schema.ts"
import type { DiffSeverity, RouteChange, SchemaSnapshot } from "./types.ts"

interface SectionContext {
  readonly method: string
  readonly path: string
  readonly section: RouteChange["section"]
  readonly direction: Direction
  readonly changes: RouteChange[]
}

const push = (
  ctx: SectionContext,
  severity: DiffSeverity,
  message: string,
  field?: string,
): void => {
  ctx.changes.push({
    severity,
    method: ctx.method,
    path: ctx.path,
    section: ctx.section,
    ...(field !== undefined ? { field } : undefined),
    message,
  })
}

const fieldMap = (
  snapshot: SchemaSnapshot,
): ReadonlyMap<string, ReflectedSchemaField> | undefined => {
  if (snapshot.fields === undefined) return undefined
  return new Map(snapshot.fields.map((field) => [field.name, field]))
}

/** An object schema without the parts the field diff already covers: its `properties`, and the `required` names of declared fields. */
const envelopeOf = (schema: JsonSchema): JsonSchema => {
  if (typeof schema !== "object") return schema
  const { properties, required, ...rest } = schema
  const declared = typeof properties === "object" && properties !== null ? properties : {}
  const undeclared = Array.isArray(required)
    ? required.filter((name) => typeof name !== "string" || !Object.hasOwn(declared, name))
    : required
  return undeclared === undefined || (Array.isArray(undeclared) && undeclared.length === 0)
    ? rest
    : { ...rest, required: undeclared }
}

const diffFields = (ctx: SectionContext, before: SchemaSnapshot, after: SchemaSnapshot): void => {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: diffSchemaSection dispatches here only for two defined JSON schemas.
  const beforeSchema = before.jsonSchema as JsonSchema
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The same section check proves the new schema is present.
  const afterSchema = after.jsonSchema as JsonSchema
  const beforeFields = fieldMap(before)
  const afterFields = fieldMap(after)
  if (beforeFields === undefined || afterFields === undefined) {
    // Non-object schemas: compare the whole JSON Schema in one step.
    const severity = compareJsonSchema(ctx.direction, beforeSchema, afterSchema)
    if (severity !== undefined) push(ctx, severity, `${ctx.section} schema changed`)
    return
  }
  const envelope = compareJsonSchema(
    ctx.direction,
    envelopeOf(beforeSchema),
    envelopeOf(afterSchema),
  )
  if (envelope !== undefined) push(ctx, envelope, `${ctx.section} schema changed`)
  for (const [name, beforeField] of beforeFields) {
    const afterField = afterFields.get(name)
    if (afterField === undefined) {
      // Request: strict validators reject payloads still sending the field. Response: readers lose it.
      push(ctx, "breaking", `field "${name}" removed`, name)
      continue
    }
    if (beforeField.required !== afterField.required) {
      const nowRequired = afterField.required
      const breaking = ctx.direction === "request" ? nowRequired : !nowRequired
      push(
        ctx,
        breaking ? "breaking" : "compatible",
        `field "${name}" is now ${nowRequired ? "required" : "optional"}`,
        name,
      )
    }
    const severity = compareJsonSchema(ctx.direction, beforeField.schema, afterField.schema)
    if (severity !== undefined) push(ctx, severity, `field "${name}" type changed`, name)
  }
  for (const [name, afterField] of afterFields) {
    if (beforeFields.has(name)) continue
    if (ctx.direction === "request") {
      push(
        ctx,
        afterField.required ? "breaking" : "compatible",
        `${afterField.required ? "required" : "optional"} field "${name}" added`,
        name,
      )
    } else {
      push(ctx, "compatible", `field "${name}" added`, name)
    }
  }
}

/** Compare one request or response section. */
export const diffSchemaSection = (
  ctx: SectionContext,
  before: SchemaSnapshot | undefined,
  after: SchemaSnapshot | undefined,
): void => {
  if (before === undefined && after === undefined) return
  if (before === undefined) {
    // A new request contract rejects payloads old clients send freely; a new response contract
    // only documents what was already returned.
    push(
      ctx,
      ctx.direction === "request" ? "breaking" : "compatible",
      `${ctx.section} schema added`,
    )
    return
  }
  if (after === undefined) {
    // Dropping a request contract loosens validation; dropping a response contract removes a
    // documented shape clients (and typed consumers) rely on.
    push(
      ctx,
      ctx.direction === "request" ? "compatible" : "breaking",
      `${ctx.section} schema removed`,
    )
    return
  }
  if (before.jsonSchema === undefined || after.jsonSchema === undefined) {
    // Validation-only schemas expose no JSON Schema metadata - nothing provable either way.
    if (before.jsonSchema !== after.jsonSchema || before.fields !== after.fields) {
      push(ctx, "info", `${ctx.section} schema is not introspectable - cannot verify compatibility`)
    }
    return
  }
  diffFields(ctx, before, after)
}

/** Compare the declared error responses by status. */
export const diffErrors = (
  method: string,
  path: string,
  changes: RouteChange[],
  before: Readonly<Record<string, SchemaSnapshot>> | undefined,
  after: Readonly<Record<string, SchemaSnapshot>> | undefined,
): void => {
  const beforeEntries = before ?? {}
  const afterEntries = after ?? {}
  for (const [status, beforeSchema] of Object.entries(beforeEntries)) {
    const afterSchema = afterEntries[status]
    if (afterSchema === undefined) {
      // Clients parsing this structured error body lose a documented shape.
      changes.push({
        severity: "breaking",
        method,
        path,
        section: "errors",
        field: status,
        message: `error ${status} removed from the contract`,
      })
      continue
    }
    const ctx: SectionContext = { method, path, section: "errors", direction: "response", changes }
    if (beforeSchema.jsonSchema === undefined || afterSchema.jsonSchema === undefined) {
      if (!jsonEqual(beforeSchema, afterSchema)) {
        push(ctx, "info", `error ${status} schema is not introspectable`, status)
      }
      continue
    }
    const severity = compareJsonSchema("response", beforeSchema.jsonSchema, afterSchema.jsonSchema)
    if (severity !== undefined) push(ctx, severity, `error ${status} schema changed`, status)
  }
  for (const status of Object.keys(afterEntries)) {
    if (status in beforeEntries) continue
    changes.push({
      severity: "compatible",
      method,
      path,
      section: "errors",
      field: status,
      message: `error ${status} added to the contract`,
    })
  }
}
