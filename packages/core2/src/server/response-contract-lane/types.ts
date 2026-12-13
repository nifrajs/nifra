import type { StandardSchemaV1 } from "../../schema/standard.ts"

/**
 * How hard a declared `response` schema is held.
 *
 *   - `warn`    - check and log; the response is sent UNCHANGED, so enabling it cannot break anything.
 *   - `enforce` - serialize the validated value, so undeclared data cannot reach the wire.
 *
 * There is no `off`: not installing the plugin IS off, and that is what keeps this module out of an
 * app's bundle entirely rather than shipping a disabled branch to everyone.
 */
export type ResponseContractMode = "warn" | "enforce"

export interface ResponseContractOptions {
  /**
   * Fields the schema does not declare. `"reject"` (the default) leaves them to the validator: a
   * closed `t.object` reports them, so an enforced response becomes a 500 and the log names them.
   * `"strip"` drops them first, for any schema exposing its JSON Schema as `jsonSchema` (every
   * `@nifrajs/schema` `t` schema) - nested objects, arrays and records included. A union is projected
   * when an object value can meet only one of its branches: a single object branch, or object
   * branches that all require one key holding literals no two branches share (`ok: true` /
   * `ok: false`, `kind: "a"` / `kind: "b"`). Schemas without `jsonSchema` (zod, valibot) are
   * unaffected: they already strip or reject by their own rules.
   */
  readonly extra?: "reject" | "strip"
  /**
   * `enforce` only: log the names of the fields that never reached the wire - dropped by `extra:
   * "strip"` or by a validator that strips on its own - so a field the contract does not declare
   * (a new column) shows up in the log instead of vanishing. Logged as a `warn` named "response
   * contract", once per route for each distinct set of names, at most 32 sets per route. Values are
   * never logged. Each response is compared with what was sent, so it costs a walk of the payload.
   */
  readonly logStripped?: boolean
  /**
   * Called for every response the contract has something to say about, for a metric or an alert, where
   * the log speaks once per route. `violation`: enforce mode, the payload failed and a 500 went out in
   * its place. `warn`: warn mode, the payload failed or carried undeclared top-level keys (`fields`)
   * and was sent anyway. `stripped`: enforce mode, the payload was sent without `fields`. The message is
   * the text the log line carries; values are never passed. Called before the response is sent; a hook
   * that throws, rejects or is not a function is logged once and changes nothing. In enforce mode it costs the payload walk
   * `logStripped` does.
   */
  readonly onReport?: (report: ResponseContractReport) => void
}

/** One response the contract reported on, passed to {@link ResponseContractOptions.onReport}. */
export interface ResponseContractReport {
  readonly kind: "violation" | "warn" | "stripped"
  /** The route's method as registered, e.g. `GET`. */
  readonly method: string
  /** The route's path as registered, e.g. `/users/:id`, so a metric keyed by it stays bounded. */
  readonly route: string
  /** `stripped`: each field that never reached the wire (`user.passwordHash`, `items[].cost`), sorted.
   * `warn`: the undeclared top-level keys that were sent, when they are the reason. */
  readonly fields?: readonly string[] | undefined
  readonly message: string
}

/** Success and status-specific error schemas captured by one route at registration time. */
export interface ResponseContractDefinition {
  readonly response?: StandardSchemaV1
  readonly errors?: Readonly<Record<number, StandardSchemaV1>>
}

/** The outcome of checking one handler result against its declared response schema. */
export type ResponseContractOutcome =
  /** Nothing to report. `value` is what should be serialized (the original result, or the cleaned one). */
  | { readonly kind: "ok"; readonly value: unknown }
  /** Logged, then `value` is served: in `warn` the ORIGINAL result, in `enforce` (with
   * `logStripped`) the cleaned one. `fields`: in `warn`, the undeclared keys when they are the reason. */
  | {
      readonly kind: "warn"
      readonly value: unknown
      readonly message: string
      readonly fields?: readonly string[]
    }
  /** `enforce` only: the payload cannot be reconciled with the contract, so it must not be sent. */
  | { readonly kind: "violation"; readonly message: string }

/**
 * What the server holds when the plugin is installed. The kernel calls `check` through this object and
 * never imports the implementation, so an app that does not install the plugin does not carry it.
 */
export interface ResponseContractRuntime {
  readonly mode: ResponseContractMode
  check(
    definition: ResponseContractDefinition,
    result: unknown,
    context?: {
      readonly req?: Request
      readonly jsonReply?: Response | undefined
      readonly jsonBody?: unknown
    },
  ): ResponseContractOutcome | Promise<ResponseContractOutcome>
  /**
   * What a `c.json(body)` reply with this status writes, each `toJSON` hook applied as `check` judges
   * it, so the reply's bytes and its check share one call of each. Without it, as from a plugin of
   * an older copy of core, the reply writes `body` as given.
   */
  write?(definition: ResponseContractDefinition, body: unknown, status: number | undefined): unknown
}
