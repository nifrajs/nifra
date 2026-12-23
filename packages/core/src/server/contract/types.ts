import type { Method } from "@nifrajs/kit/router/router"
import type { InferInput, InferOutput, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { DataClassification } from "../../classification.ts"
import type { Context, IdempotencyConfig, Params, RoutePaths, RouteSchema } from "../context.ts"
import type { ResponseOf } from "../handler-types.ts"
import type { OutputOf, RouteInfoFor } from "../registry.ts"

type EmptyResponseMap = NonNullable<unknown>

/** An additional (non-success) response a contract operation can document, e.g. a `404`. */
export interface ResponseDef {
  readonly description?: string
  /** Response body schema (any Standard Schema; a `t` schema yields full JSON Schema in OpenAPI). */
  readonly schema?: StandardSchemaV1
  /** Content type. Default `application/json`. */
  readonly contentType?: string
}

/** Specify request, response and policy metadata for a named route. */
export interface OperationDef {
  readonly method: Method
  readonly path: string
  /** Optional path-params schema (validated + coercible at the boundary; see {@link RouteSchema.params}). */
  readonly params?: StandardSchemaV1
  /** Optional request-header schema (header names are normalized to lower-case). */
  readonly headers?: StandardSchemaV1
  /** Optional request-cookie schema (see {@link RouteSchema.cookies}). */
  readonly cookies?: StandardSchemaV1
  readonly body?: StandardSchemaV1
  /** Explicit external-protocol mode; raw bytes/text are read by the handler from `c.req`. */
  readonly wire?: "raw"
  /** Run derive/beforeHandle authentication before body/query validation on sensitive routes. */
  readonly validationOrder?: "validate-before-auth" | "auth-before-validation"
  readonly query?: StandardSchemaV1
  readonly response?: StandardSchemaV1
  /** Declared effect tokens, carried into route reflection and capability assurance. */
  readonly capabilities?: readonly string[]
  /** Dedupe retries of this operation on an `Idempotency-Key` header (see {@link RouteSchema.idempotency}). */
  readonly idempotency?: IdempotencyConfig
  /** Per-route transport body cap; see RouteSchema.bodyLimit. */
  readonly bodyLimit?: number | "unlimited"
  readonly bodyLimitReason?: string
  /** Highest data-sensitivity the response carries (see {@link RouteSchema.classification}). */
  readonly classification?: DataClassification
  /** Inline route-assurance evidence this operation carries (see {@link RouteSchema.assurance}). */
  readonly assurance?: readonly string[]
  /** Mark this operation a dynamic route family (see {@link RouteSchema.family}). */
  readonly family?: boolean
  /** Short summary (OpenAPI `summary`). */
  readonly summary?: string
  /** Longer description (OpenAPI `description`, CommonMark). */
  readonly description?: string
  /** Grouping tags (OpenAPI `tags`). */
  readonly tags?: readonly string[]
  /** Mark the operation deprecated. */
  readonly deprecated?: boolean
  /** Security requirements (names ref `securitySchemes`); `[]` = explicitly public. Omit ⇒ inherit the document default. */
  readonly security?: ReadonlyArray<Readonly<Record<string, readonly string[]>>>
  /** Request body content type. Default `application/json`. */
  readonly requestContentType?: string
  /** Content type of the success (`200`) response. Default `application/json`. */
  readonly responseContentType?: string
  /** Additional responses by status code, e.g. `{ "404": { description: "Not found" } }`. */
  readonly responses?: Readonly<Record<string, ResponseDef>>
}

/** A contract: named operations. Names are the handler keys and OpenAPI operationIds. */
export type ContractShape = Record<string, OperationDef>

/** Client-visible request inputs use the schema's INPUT side (what a caller sends pre-validation,
 * so a defaulted field stays optional on the wire) - mirroring the inline registry's
 * `RegistryBody`/`RegistryQuery`. Handler-facing types (ContextForOp) still use the output side. */
type OpBody<O extends OperationDef> = O extends { body: infer B extends StandardSchemaV1 }
  ? InferInput<B>
  : never
type OpQuery<O extends OperationDef> = O extends { query: infer Q extends StandardSchemaV1 }
  ? InferInput<Q>
  : never
type OpResponse<O extends OperationDef> = O extends { response: infer R extends StandardSchemaV1 }
  ? InferOutput<R>
  : unknown

/** The body types of a contract op's declared **non-2xx** `responses` (schema-bearing ones), keyed by status. */
type OpErrorBodies<Rs extends Record<string, ResponseDef>> = {
  // Non-2xx statuses, re-keyed from the contract's string keys ("404") to number literals (404) so
  // the client's failure union discriminates on the numeric `status` it actually receives.
  [K in keyof Rs as K extends `2${string}`
    ? never
    : K extends `${infer N extends number}`
      ? Rs[K] extends { schema: StandardSchemaV1 }
        ? N
        : never
      : never]: Rs[K] extends {
    schema: infer S extends StandardSchemaV1
  }
    ? InferOutput<S>
    : never
}

/** The client-visible error bodies for a contract op as a status-keyed record (`{ 404: Body }`), or
 * `unknown` when it declares none (mirrors an inline route with no `errors`). */
type OpErrors<O extends OperationDef> = O extends {
  responses: infer Rs extends Record<string, ResponseDef>
}
  ? [keyof OpErrorBodies<Rs>] extends [never]
    ? unknown
    : OpErrorBodies<Rs>
  : unknown

/** The schema-bearing status map a contract consumer can use for success and failure narrowing. */
type OpAdditionalResponseMap<O extends OperationDef> = O extends {
  responses: infer Rs extends Record<string, ResponseDef>
}
  ? {
      [K in keyof Rs as K extends `${infer N extends number}`
        ? Rs[K] extends { schema: StandardSchemaV1 }
          ? N
          : never
        : never]: Rs[K] extends { schema: infer S extends StandardSchemaV1 }
        ? InferOutput<S>
        : never
    }
  : EmptyResponseMap

type OpResponseMap<O extends OperationDef> = Omit<OpAdditionalResponseMap<O>, 200> &
  (O extends { response: infer R extends StandardSchemaV1 }
    ? { 200: InferOutput<R> }
    : EmptyResponseMap)

/** Consumers can infer only the response types declared on the operation. */
type RouteInfoForOp<O extends OperationDef> = {
  readonly params: Params<O["path"]>
  readonly query: OpQuery<O>
  readonly body: OpBody<O>
  readonly output: OpResponse<O>
  readonly responses: OpResponseMap<O>
  // The error union from the op's non-2xx `responses` - so a decoupled contract client sees typed error
  // bodies, just like an inline route's `errors`. `unknown` when the op declares no error responses.
  readonly errors: OpErrors<O>
  // Contract operations cannot declare an SSE event contract (yet) - `never` keeps the contract
  // registry mutually assignable with the inline registry's RouteInfoFor (mode conformance).
  readonly sse: never
}

/** Re-key the name-keyed ops into the `path → method → RouteInfo` registry. */
export type RegistryFor<C extends ContractShape> = {
  [P in RoutePaths<C[keyof C]["path"]>]: {
    [K in keyof C as P extends RoutePaths<C[K]["path"]> ? C[K]["method"] : never]: RouteInfoForOp<
      C[K]
    >
  }
}

/** The schema shape an op contributes to its handler context (mirrors inline `RouteSchema`). */
type SchemaForOp<O extends OperationDef> = (O extends { body: infer B extends StandardSchemaV1 }
  ? { body: B }
  : Record<never, never>) &
  (O extends { query: infer Q extends StandardSchemaV1 } ? { query: Q } : Record<never, never>) &
  (O extends { headers: infer H extends StandardSchemaV1 }
    ? { headers: H }
    : Record<never, never>) &
  (O extends { cookies: infer K extends StandardSchemaV1 }
    ? { cookies: K }
    : Record<never, never>) &
  (O extends { params: infer P extends StandardSchemaV1 } ? { params: P } : Record<never, never>)

type OpResponseSchemas<O extends OperationDef> = O extends {
  responses: infer Rs extends Record<string, ResponseDef>
}
  ? {
      // `{ 404: ... }` keeps a numeric key and `{ "404": ... }` a string one; both name a status.
      [K in keyof Rs as `${K & (string | number)}` extends `2${string}`
        ? never
        : Rs[K] extends { schema: StandardSchemaV1 }
          ? `${K & (string | number)}` extends `${infer N extends number}`
            ? N
            : never
          : never]: Rs[K] extends { schema: infer S extends StandardSchemaV1 } ? S : never
    }
  : EmptyResponseMap

/** An op's declared replies. Kept apart from the context schema: intersected with `RouteSchema`, its
 * optional `errors` record adds an index signature that reads every declared body as `unknown`. */
type ReplySchemaForOp<O extends OperationDef> = (O extends {
  response: infer R extends StandardSchemaV1
}
  ? { response: R }
  : EmptyResponseMap) &
  (keyof OpResponseSchemas<O> extends never ? EmptyResponseMap : { errors: OpResponseSchemas<O> })

type RouteSchemaForOp<O extends OperationDef> = SchemaForOp<O> & ReplySchemaForOp<O>

/** Infer the same context an inline handler receives. */
export type ContextForOp<O extends OperationDef> = Context<O["path"], SchemaForOp<O> & RouteSchema>

type MaybePromise<T> = T | Promise<T>

/** Declared `response` and `errors` schemas constrain the handler output, as on a fluent route. */
/** Declared `response` and `errors` schemas constrain the handler output, as on a fluent route. */
type HandlerReturnForOp<O extends OperationDef> = ResponseOf<ReplySchemaForOp<O>>

/** Require one handler per operation with the host’s accumulated context. */
export type HandlersFor<C extends ContractShape, Ctx = NonNullable<unknown>> = {
  [K in keyof C]: (context: ContextForOp<C[K]> & Ctx) => MaybePromise<HandlerReturnForOp<C[K]>>
}

type AnyFn = (...args: never[]) => unknown

/** Infer the registry after binding the handlers, preferring declared output schemas. */
export type RegistryFromImpl<
  C extends ContractShape,
  H extends HandlersFor<C, Ctx>,
  Ctx = NonNullable<unknown>,
  HookOutput = never,
> = {
  [P in RoutePaths<C[keyof C]["path"]>]: {
    [K in keyof C as P extends RoutePaths<C[K]["path"]>
      ? C[K]["method"]
      : never]: H[K] extends AnyFn
      ? RouteInfoFor<C[K]["path"], RouteSchemaForOp<C[K]>, OutputOf<H[K]>, HookOutput>
      : RouteInfoFor<C[K]["path"], RouteSchemaForOp<C[K]>, unknown, HookOutput>
  }
}
