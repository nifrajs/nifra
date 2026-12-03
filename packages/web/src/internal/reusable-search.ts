// Its own module so the browser entry can wrap a shared schema without loading the request code.
import type { StandardSchemaV1 } from "@nifrajs/core/server"

export const REUSABLE_SCHEMAS = new WeakSet<StandardSchemaV1>()

/** Reuse a deterministic search schema's validation within one server request. Opt in for validators
 * that depend only on the input, leave it unchanged, and return plain search data. Every schema on a
 * route's chain must be wrapped, or none of the chain is reused. Each reader gets its own copy. Use
 * the same schema in the client to keep search and hydration identical. */
export function memoizeSearchSchema<S extends StandardSchemaV1>(schema: S): S {
  REUSABLE_SCHEMAS.add(schema)
  return schema
}
