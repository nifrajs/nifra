/**
 * `@nifrajs/testing/zod` - bridge a zod schema to the inspectable JSON Schema the adversarial laboratory
 * and `@nifrajs/mock` generate from. zod implements Standard Schema (nifra already VALIDATES with it) but
 * carries no `.jsonSchema`, so without a bridge the laboratory reports NO_WITNESS for every zod route and
 * emits only generic type-confusion mutations, and the mock server returns `{}` for zod responses.
 *
 * The laboratory and the mock server apply the same conversion AUTOMATICALLY through `@nifrajs/mock`'s
 * `autoReflectJsonSchema`, which reads a zod schema's own converter - no wiring. This module remains the
 * EXPLICIT form: pass it when you want the conversion pinned regardless of the default's behavior, or as
 * the base of a custom hook that handles more vendors:
 *
 *   import { zodJsonSchema } from "@nifrajs/testing/zod"
 *   await assertAdversarialContract(app, { reflectJsonSchema: zodJsonSchema })
 *   // and/or: createMockServer(app, { reflectJsonSchema: zodJsonSchema })
 *
 * zod is an OPTIONAL peer: this module is only reachable through the `./zod` subpath, so a non-zod project
 * never loads zod. Requires the `z.toJSONSchema` era (zod 4; verified against 4.4.3).
 */
import type { JsonSchema } from "@nifrajs/core/reflection"
import * as z from "zod"

// Accessed defensively so a zod build without `toJSONSchema` degrades to today's behavior rather than
// crashing at import. Present since zod 4.
const toJSONSchema: unknown = Reflect.get(z, "toJSONSchema")

/**
 * Convert a zod schema to a JSON Schema the mock/mutation generators understand, or `undefined` when the
 * value is not a convertible zod schema. Options chosen for this consumer:
 *   - target "draft-7" → the keyword set `@nifrajs/mock` + the laboratory's `candidateMutations` read
 *   - io "input"       → the request-side constraints a hostile payload must violate (pre-transform)
 *   - reused "inline"  → no `$ref`/`$defs`; the mock generator fails closed on `$ref`
 *
 * Fail-safe: a non-zod value, or an unconvertible schema, returns `undefined` → the schema stays opaque
 * (NO_WITNESS / `{}`), exactly as before this bridge existed.
 */
export function zodJsonSchema(schema: unknown): JsonSchema | undefined {
  if (typeof toJSONSchema !== "function") return undefined
  try {
    const json: unknown = Reflect.apply(toJSONSchema, z, [
      schema,
      { target: "draft-7", io: "input", reused: "inline" },
    ])
    if (typeof json !== "object" || json === null || Array.isArray(json)) return undefined
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: z.toJSONSchema(draft-7) returns a plain JSON Schema object, verified non-null non-array above.
    return json as JsonSchema
  } catch {
    return undefined
  }
}
