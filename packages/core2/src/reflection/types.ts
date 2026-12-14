import type { ResponseClassification } from "../classification.ts"
import type { AssuranceEvidence } from "../internal/route-assurance.ts"
import type { StandardSchemaV1 } from "../schema/standard.ts"
import type { ToolAnnotations } from "../server/server-types/descriptors.ts"

/** JSON Schema permits either a schema object or the boolean schemas `true` and `false`. */
export type JsonSchema = boolean | Readonly<Record<string, unknown>>

/** One top-level property of an introspectable object schema. */
export interface ReflectedSchemaField {
  readonly name: string
  readonly required: boolean
  readonly schema: JsonSchema
}

/** Validation and introspection capabilities discovered for one schema-like value. */
export interface SchemaReflection {
  /** The Standard Schema validator, when the value implements Standard Schema v1. */
  readonly standard: StandardSchemaV1 | undefined
  /** Raw JSON Schema metadata, when the value exposes it or is itself a raw JSON Schema. */
  readonly jsonSchema: JsonSchema | undefined
  /**
   * Set when `jsonSchema` came from the schema's Standard JSON Schema converter (`~standard.jsonSchema`)
   * rather than from metadata it carries. Such output may use `$defs` and `$ref`.
   */
  readonly converted?: true
  /** Top-level object fields, or `undefined` when the JSON Schema is absent/non-object. */
  readonly fields: readonly ReflectedSchemaField[] | undefined
  /**
   * The media types a body schema reads through a parser of its own (`bodyParser`), beyond the
   * JSON and urlencoded bodies every body schema reads. Absent when it declares none.
   */
  readonly mediaTypes?: readonly string[]
  /**
   * Set when the schema reads text values with `t.query`'s string coercion (`"1"` and `"TRUE"` are
   * `true`, a lone value is a one-item list), as `t.query`, `t.headers` and `t.cookies` do.
   */
  readonly coerces?: true
}

/** Describe the schemas available for a registered route. */
export interface ReflectedRouteSchema {
  /** Explicit external-protocol mode; the handler owns raw request parsing. */
  readonly wire?: "raw"
  /** Validation/authentication ordering selected for this route. */
  readonly validationOrder?: "validate-before-auth" | "auth-before-validation"
  /** Effective transport body policy; surfaced so upload/streaming exemptions are auditable. */
  readonly bodyLimit?: number | "unlimited"
  readonly bodyLimitReason?: string
  /** Request-header schema; names are normalized to lower-case at runtime. */
  readonly headers?: SchemaReflection
  /** Request-cookie schema, validated against the parsed `Cookie` header. */
  readonly cookies?: SchemaReflection
  readonly body?: SchemaReflection
  readonly query?: SchemaReflection
  /** Path-params schema - constraints (uuid format, integer min/max) declared via `params: t.object(…)`. */
  readonly params?: SchemaReflection
  readonly response?: SchemaReflection
  readonly errors?: Readonly<Record<string, SchemaReflection>>
  /** The SSE event-payload schema of a typed streaming route (`app.sse()`). */
  readonly sse?: SchemaReflection
  /**
   * Set when an `onValidationError` hook (the route's own, or the app-wide default) answers this
   * route's validation failures, so its 422 body is whatever the hook returns.
   */
  readonly validationErrorHook?: true
}

/** Which side of a schema to describe: the value a request sends, or the value a response carries. */
export type SchemaSide = "input" | "output"

/** Capture the method, path and metadata exposed by a route. */
export interface ReflectedRoute {
  readonly method: string
  readonly path: string
  readonly schema?: ReflectedRouteSchema
  /** Runtime response-contract mode, when a response-contract plugin covered the route. */
  readonly responseContract?: "warn" | "enforce"
  readonly assurance?: readonly AssuranceEvidence[]
  readonly capabilities?: readonly string[]
  /** Set when the route is a declared dynamic route family (a runtime-resolved template like
   * `/api/:slug/:resource`) - so the assurance gate treats it as one classified family, not a single route. */
  readonly family?: boolean
  /** Field-level response classification plus the highest sensitivity present. */
  readonly classification?: ResponseClassification
  readonly tool?: {
    readonly name: string
    readonly description: string
    readonly annotations?: ToolAnnotations
  }
}
