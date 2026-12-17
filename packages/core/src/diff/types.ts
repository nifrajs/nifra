import type { JsonSchema, ReflectedSchemaField } from "../reflection.ts"

/** One schema position in a snapshot: JSON Schema metadata only, no validator. */
export interface SchemaSnapshot {
  readonly jsonSchema?: JsonSchema
  readonly fields?: readonly ReflectedSchemaField[]
}

/** Capture each inspectable section of a route contract. */
export interface RouteSnapshotSchema {
  readonly headers?: SchemaSnapshot
  readonly cookies?: SchemaSnapshot
  readonly body?: SchemaSnapshot
  readonly query?: SchemaSnapshot
  readonly params?: SchemaSnapshot
  readonly response?: SchemaSnapshot
  readonly sse?: SchemaSnapshot
  readonly errors?: Readonly<Record<string, SchemaSnapshot>>
}

/** One route in a snapshot - plain JSON, safe to persist as a CI baseline. */
export interface RouteSnapshot {
  readonly method: string
  readonly path: string
  readonly schema?: RouteSnapshotSchema
}

/** Classify how a route change affects consumers. */
export type DiffSeverity = "breaking" | "compatible" | "info"

/** Describe a single compatibility finding. */
export interface RouteChange {
  readonly severity: DiffSeverity
  readonly method: string
  readonly path: string
  /** Which part of the contract changed; "route" for add/remove of the whole route. */
  readonly section:
    | "route"
    | "headers"
    | "cookies"
    | "body"
    | "query"
    | "params"
    | "response"
    | "sse"
    | "errors"
  /** The top-level field (or error status) the change is about, when field-granular. */
  readonly field?: string
  readonly message: string
}

/** Collect the changes between two snapshots. */
export interface RoutesDiff {
  readonly changes: readonly RouteChange[]
  /** True when any change is `breaking` - the CI-gate signal. */
  readonly hasBreaking: boolean
}
