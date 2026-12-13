import type { Base64Bytes } from "@nifrajs/core/binary"
import {
  type ArrayOptions,
  CloneType,
  type IntegerOptions,
  Kind,
  type NumberOptions,
  type ObjectOptions,
  type Static,
  type StringOptions,
  type TArray,
  type TLiteralValue,
  type TSchema,
  type TUnion,
  type TUnsafe,
  Type,
  TypeRegistry,
} from "@sinclair/typebox"
import { fromTypeBox, type NifraSchema } from "./adapter.ts"
import { BYTES_KEY } from "./answer-step.ts"
import { fileOps, refuseFile } from "./file-kind.ts"
import { isDateTime } from "./formats.ts"

type Props = Record<string, NifraSchema>

/** A value `defer()` from `@nifrajs/web` marked to stream in after the page shell. */
export interface DeferredValue<T> {
  readonly __nifra_deferred: true
  readonly id: number
  readonly promise: Promise<T>
}

const DEFERRED_KIND = "NifraDeferred"
/** Where `@nifrajs/web`'s output guard finds the inner schema's validate. Registered for two copies. */
const DEFERRED_VALIDATE = Symbol.for("nifra.schema.deferredValidate")

const isDeferredValue = (_: unknown, value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false
  if (Reflect.get(value, "__nifra_deferred") !== true) return false
  const promise: unknown = Reflect.get(value, "promise")
  return (
    ((typeof promise === "object" && promise !== null) || typeof promise === "function") &&
    typeof Reflect.get(promise, "then") === "function"
  )
}

/** Any value that survives `JSON.stringify` and `JSON.parse` unchanged. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

const JSON_KIND = "NifraJson"
const DATE_KIND = "NifraDate"
const BYTES_KIND = "NifraBytes"
// Padded standard base64: what a `t.bytes()` field is written as.
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
// Deeper than any real payload; it also ends a walk into a cycle, which JSON cannot carry.
const MAX_JSON_DEPTH = 256

function isJsonValue(value: unknown, depth: number): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value !== "object" || depth > MAX_JSON_DEPTH) return false
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1))
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return false
  for (const item of Object.values(value)) {
    // JSON drops an undefined property, as it would here.
    if (item !== undefined && !isJsonValue(item, depth + 1)) return false
  }
  return true
}

// The handler's `Date`, or the RFC 3339 string it is written as and a request carries; validate
// hands a request's string on as a `Date` (see ./decode.ts).
const isValidDate = (_: unknown, value: unknown): boolean =>
  value instanceof Date
    ? !Number.isNaN(value.getTime())
    : typeof value === "string" && isDateTime(value, false)

// The handler's value, or the base64 a response contract sees once the route has written it.
const isBytes = (_: unknown, value: unknown): boolean =>
  value instanceof Uint8Array || (typeof value === "string" && BASE64.test(value))

/**
 * Pull each property's raw TypeBox schema out of its `NifraSchema` wrapper. `where` names the calling
 * constructor: these objects are checked as JSON, so a file field is refused here (it belongs in
 * `t.form` from `@nifrajs/schema/form`) instead of failing every request later.
 */
function unwrap<P extends Props>(where: string, props: P): { [K in keyof P]: P[K]["jsonSchema"] } {
  const out: Record<string, TSchema> = {}
  // Object.entries → own enumerable string keys only (no prototype walk).
  for (const [key, schema] of Object.entries(props)) {
    // Assigning this key to an ordinary object would replace its prototype instead of adding a field.
    if (key === "__proto__") throw new TypeError(`${where}: "__proto__" cannot be a field name`)
    refuseFile(where, schema.jsonSchema)
    out[key] = schema.jsonSchema
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every own enumerable key of `props` was copied to `out` with its exact `schema.jsonSchema`.
  return out as { [K in keyof P]: P[K]["jsonSchema"] }
}

/** An open object whose scalar fields are coerced from strings - the shape of every request input
 * that arrives as name/value text (a query string, a `Cookie` header). */
const textFields =
  (where: string) =>
  <P extends Props>(props: P, options?: ObjectOptions) =>
    fromTypeBox(Type.Object(unwrap(where, props), { additionalProperties: true, ...options }), {
      coerce: true,
    })

/**
 * The built-in schema builder. Each constructor returns a `NifraSchema` - a
 * Standard Schema whose validated output type flows into `c.body`/`c.query`, and
 * whose `jsonSchema` powers `toOpenAPI`. Options (min/max, length, pattern, …)
 * pass straight through to TypeBox and so become JSON Schema constraints.
 *
 * Composite constructors are generic over the *inner* TypeBox schema `T extends
 * TSchema` (not over `NifraSchema`): reading `.jsonSchema` off a value typed only as
 * `NifraSchema` would erase to the `TSchema` constraint and collapse the output type
 * to `unknown`. Capturing `T` keeps `Static<T>` precise (`string[]`, not
 * `unknown[]`).
 */
export const t = {
  string: (options?: StringOptions) => fromTypeBox(Type.String(options)),
  number: (options?: NumberOptions) => fromTypeBox(Type.Number(options)),
  // Bounded to the safe range by default: past 2^53 - 1 a parsed JSON or query number has already
  // been rounded (`9007199254740993` arrives as `...992`), so a larger value is refused, not changed.
  integer: (options?: IntegerOptions) =>
    fromTypeBox(
      Type.Integer({
        minimum: Number.MIN_SAFE_INTEGER,
        maximum: Number.MAX_SAFE_INTEGER,
        ...options,
      }),
    ),
  boolean: () => fromTypeBox(Type.Boolean()),
  null: () => fromTypeBox(Type.Null()),
  literal: <const L extends TLiteralValue>(value: L) => fromTypeBox(Type.Literal(value)),

  // `t.object` REJECTS unknown fields by default (`additionalProperties: false`) - the trust-boundary
  // rule. A body with extra keys fails validation (a 422), so `c.body` never carries attacker-supplied
  // properties (no mass-assignment). Use `t.looseObject` (or pass `{ additionalProperties: true }`) to
  // opt into an open object; an explicit `options.additionalProperties` always wins over the default.
  object: <P extends Props>(props: P, options?: ObjectOptions) =>
    fromTypeBox(
      Type.Object(unwrap("t.object", props), { additionalProperties: false, ...options }),
    ),
  /** Like `t.object` but ACCEPTS (and passes through) unknown fields - the explicit opt-out of the
   * strict default. Prefer `t.object` unless you genuinely need an open object. */
  looseObject: <P extends Props>(props: P, options?: ObjectOptions) =>
    fromTypeBox(
      Type.Object(unwrap("t.looseObject", props), { additionalProperties: true, ...options }),
    ),
  /**
   * A list. A list of `t.file()` (from `@nifrajs/schema/form`) honors `minItems` / `maxItems` and is
   * used inside `t.form`.
   */
  array: <T extends TSchema>(
    item: NifraSchema<T>,
    options?: ArrayOptions,
  ): NifraSchema<TArray<T>> =>
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `fileOps.array` constructs a `Type.Array(item.jsonSchema, options)` schema whose static type is `TArray<T>`.
    (fileOps("t.array", item)?.array(item, options) as NifraSchema<TArray<T>> | undefined) ??
    fromTypeBox(Type.Array(item.jsonSchema, options)),
  /** Marks a property optional inside `t.object` / `t.form`; standalone it is `T | undefined`. */
  optional: <T extends TSchema>(schema: NifraSchema<T>) => {
    const plain = () => fromTypeBox(Type.Optional(schema.jsonSchema))
    return (
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `fileOps.optional` wraps `schema.jsonSchema` in `Type.Optional`, matching `ReturnType<typeof plain>`.
      (fileOps("t.optional", schema)?.optional(schema) as ReturnType<typeof plain> | undefined) ??
      plain()
    )
  },
  // `const S` captures the argument as a tuple; the explicit return type then maps
  // over that captured tuple (`S[K]["jsonSchema"]`) so the union's `Static` is
  // `A | B`, not `unknown` - the value-level `.map` can't preserve per-element
  // types, so the output type is derived from `S` and the result cast to match
  // (order/length are preserved by `map`, so the tuple shape is sound).
  union: <const S extends readonly NifraSchema[]>(schemas: S) =>
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `map` preserves element order and length, so the tuple of `jsonSchema` values matches `{ -readonly [K in keyof S]: S[K]["jsonSchema"] }`.
    fromTypeBox(
      Type.Union(
        schemas.map((schema) => {
          refuseFile("t.union", schema.jsonSchema)
          return schema.jsonSchema
        }),
      ),
    ) as NifraSchema<TUnion<{ -readonly [K in keyof S]: S[K]["jsonSchema"] }>>,
  record: <T extends TSchema>(value: NifraSchema<T>, options?: ObjectOptions) => {
    refuseFile("t.record", value.jsonSchema)
    return fromTypeBox(Type.Record(Type.String(), value.jsonSchema, options))
  },

  // Composed from TypeBox directly (not `t.object`/`t.array`) so the `t` literal doesn't reference
  // itself during inference. Cursor pagination - not OFFSET - is the production default: stable under
  // concurrent inserts and O(1) per page. Build pages with `paginate()` + `encodeCursor`/`decodeCursor`.
  /** A cursor-pagination response envelope: `{ items: T[]; nextCursor: string | null }` (`null` = last page). */
  paginated: <T extends TSchema>(item: NifraSchema<T>, options?: ObjectOptions) => {
    refuseFile("t.paginated", item.jsonSchema)
    return fromTypeBox(
      Type.Object(
        {
          items: Type.Array(item.jsonSchema),
          nextCursor: Type.Union([Type.String(), Type.Null()]),
        },
        { additionalProperties: false, ...options },
      ),
    )
  },
  /** A request query schema for cursor pagination: `{ cursor?: string; limit?: number }`. `maxLimit`
   * caps `limit` - a larger value fails validation (a 422), so a client can't request an unbounded page.
   * `coerce` is on because query values arrive as strings (`?limit=20` → `"20"`); it's what makes `limit`
   * a real `number` in the handler (`c.query.limit`), not a string. */
  pageQuery: (options?: { maxLimit?: number }) =>
    fromTypeBox(
      Type.Object(
        {
          cursor: Type.Optional(Type.String()),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: options?.maxLimit ?? 100 })),
        },
        { additionalProperties: false },
      ),
      { coerce: true },
    ),
  /** A request-query schema with string->scalar COERCION on. Query values always arrive as strings
   * (`?limit=20` -> `"20"`), so `t.integer()`/`t.number()`/`t.boolean()` fields become real numbers/
   * booleans in `c.query`. A `t.object` in a `query` slot is converted the same way, and stays closed.
   * **Open by default** (unknown query fields pass through - `additionalProperties:
   * true`): query params are read by name, not spread into a DB write, so unknown params (UTM tracking,
   * `fbclid`, etc.) passing through is safe, and rejecting them is a production-only footgun (ad/social
   * traffic appends params your schema never declares, causing 422s that never appear in dev/CI). Pass
   * `{ additionalProperties: false }` to enforce a strict allowlist. A body slot converts nothing: a
   * JSON body is already typed. */
  query: textFields("t.query"),
  /** A request-cookie schema for the `cookies` route slot, with the same string->scalar COERCION as
   * `t.query` (cookie values always arrive as strings). **Open by default**: a browser sends every
   * cookie the site has set - analytics, consent, other routes' sessions - so a strict allowlist
   * would 422 real traffic. Declare the cookies the route reads; the rest pass through. */
  cookies: textFields("t.cookies"),
  /** A request-header schema for the `headers` route slot, with the same string->scalar COERCION as
   * `t.query` (header values always arrive as strings). **Open**: it receives every header the client
   * sent, names lower-cased, so the declared names must be lower-case too. A closed `t.object` in the
   * slot also works: it validates only the names it declares, converted from text the same way. */
  headers: <P extends Props>(props: P, options?: ObjectOptions) => {
    for (const name of Object.keys(props)) {
      if (name !== name.toLowerCase())
        throw new TypeError(
          `t.headers: declare "${name.toLowerCase()}", not "${name}" - header names arrive lower-cased`,
        )
    }
    return textFields("t.headers")(props, options)
  },

  /**
   * A loader value marked with `defer()`, streamed in after the shell. `inner` describes what the
   * promise resolves to; `@nifrajs/web` projects and validates the resolved value by it before it
   * streams, so a deferred value is held to the same output contract as the rest of the data.
   */
  deferred: <T extends TSchema>(
    inner: NifraSchema<T>,
  ): NifraSchema<TUnsafe<DeferredValue<Static<T>>>> => {
    refuseFile("t.deferred", inner.jsonSchema)
    if (!TypeRegistry.Has(DEFERRED_KIND)) TypeRegistry.Set(DEFERRED_KIND, isDeferredValue)
    return fromTypeBox(
      Type.Unsafe<DeferredValue<Static<T>>>({
        [Kind]: DEFERRED_KIND,
        "x-nifra-deferred": true,
        inner: inner.jsonSchema,
        [DEFERRED_VALIDATE]: inner["~standard"].validate,
      }),
    )
  },
  /**
   * Any JSON value: strings, finite numbers, booleans, `null`, and arrays and plain objects of them, at
   * any depth. A function, a class instance, `NaN` or a cycle fails. The output guard cannot see inside
   * it, so `nifra check` and the sensitive-field rule do not either: prefer a declared shape for
   * anything that might hold a credential.
   */
  json: (): NifraSchema<TUnsafe<JsonValue>> => {
    if (!TypeRegistry.Has(JSON_KIND))
      TypeRegistry.Set(JSON_KIND, (_: unknown, value: unknown) => isJsonValue(value, 0))
    return fromTypeBox(Type.Unsafe<JsonValue>({ [Kind]: JSON_KIND, "x-nifra-json": true }))
  },
  /**
   * A `Date` in your code, an RFC 3339 `date-time` string on the wire (JSON Schema and OpenAPI say
   * `type: "string", format: "date-time"`).
   *
   * - A route's `response` or `errors`: the handler returns a `Date` (a timestamp column) or such a
   *   string; the JSON carries the string, and the typed client reads a `string`.
   * - A request's `body`, `query` or `params`, and a server function's `input`: the string is checked
   *   (calendar included, so no `2026-02-30`) and the handler receives a `Date`.
   * - Page data (`loaderOutput`, `actionOutput`, a server function's `output`): the loader returns a
   *   `Date` or an ISO 8601 string, and the page receives a `Date` on the server render and in the
   *   browser alike.
   *
   * In a union, a string becomes a `Date` only under the first branch that accepts the value, so
   * `t.union([t.date(), t.string()])` hands over a `Date`.
   */
  date: (): NifraSchema<TUnsafe<Date>> => {
    if (!TypeRegistry.Has(DATE_KIND)) TypeRegistry.Set(DATE_KIND, isValidDate)
    return fromTypeBox(
      Type.Unsafe<Date>({
        [Kind]: DATE_KIND,
        type: "string",
        format: "date-time",
        "x-nifra-date": true,
      }),
    )
  },
  /**
   * Bytes in a JSON response, as a base64 string. The handler returns a `Uint8Array` (or a `Buffer`); a
   * route whose `response` or `errors` declares this field writes every `Uint8Array` in its answer as
   * base64, the one a `beforeHandle`, `afterHandle` or `onError` hook answers in the handler's place
   * included, and the typed client reads a `string`. Response-only for now: a request or `sse` schema
   * that declares it is refused when the route is registered.
   */
  bytes: (): NifraSchema<TUnsafe<Base64Bytes>> => {
    if (!TypeRegistry.Has(BYTES_KIND)) TypeRegistry.Set(BYTES_KIND, isBytes)
    return fromTypeBox(
      Type.Unsafe<Base64Bytes>({
        [Kind]: BYTES_KIND,
        type: "string",
        contentEncoding: "base64",
        [BYTES_KEY]: true,
      }),
    )
  },
  /**
   * Allow a field with a sensitive name (`token`, `password`, `apiKey`, ...) in an output schema.
   * An output schema that declares one without this fails at route load; `reason` records why this
   * value may reach the browser, for the reviewer who finds it later.
   */
  declassified: <T extends TSchema>(reason: string, schema: NifraSchema<T>): NifraSchema<T> => {
    if (typeof reason !== "string" || reason.trim() === "") {
      throw new TypeError("t.declassified: give the reason this field may reach the browser")
    }
    refuseFile("t.declassified", schema.jsonSchema)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `CloneType` only attaches the metadata key `x-nifra-declassified` without altering the runtime or static schema shape `T`.
    return fromTypeBox(CloneType(schema.jsonSchema, { "x-nifra-declassified": reason }) as T)
  },
} as const
