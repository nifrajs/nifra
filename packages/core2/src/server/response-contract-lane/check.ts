import { jsonText } from "@nifrajs/kit/server/json-response"
import { isResponseResult, status } from "@nifrajs/kit/server/runtime-core"
import {
  formatStandardIssues,
  type StandardResult,
  type StandardSchemaV1,
} from "@nifrajs/kit/standard"
import { jsonSchemaOf, projectorOf } from "./projection.ts"
import { collectStripped, droppedKeys } from "./report.ts"
import type {
  ResponseContractDefinition,
  ResponseContractOptions,
  ResponseContractOutcome,
} from "./types.ts"
import { hasHook, wireValue, wireValueOf, writtenAt } from "./wire.ts"

/**
 * Check one result against the route's declared response schema.
 *
 * Returns synchronously when the schema does (the common case), so an app that opts in does not pay a
 * microtask per response for a check that had no work to do.
 */
export function checkResponseContract(
  schema: StandardSchemaV1,
  result: unknown,
  mode: "warn" | "enforce",
  options?: ResponseContractOptions,
): ResponseContractOutcome | Promise<ResponseContractOutcome> {
  return checkRouteResponseContract({ response: schema }, result, mode, undefined, options)
}

/** The schema a reply with this status is held to: `response` for 2xx, else `errors[status]`. */
export const schemaFor = (definition: ResponseContractDefinition, code: number) =>
  code >= 200 && code < 300 ? definition.response : definition.errors?.[code]

/** A `c.json(...)` reply rebuilt around its validated value, keeping its status and headers. */
function reserialize(reply: Response, value: unknown): Response {
  const headers = new Headers(reply.headers)
  headers.delete("content-length")
  return new Response(jsonText(value), {
    status: reply.status,
    statusText: reply.statusText,
    headers,
  })
}

/**
 * Check a route's success or status-specific error payload. Plain `status()` results retain their
 * status while enforcement replaces only the body with the validator's output. A `c.json(...)`
 * reply is held to the contract through the value it was built from (`jsonReply`). Any other raw
 * `Response` remains an explicit transport escape hatch because inspecting it would consume
 * streams or alter redirects; assurance/static checks must govern that path separately.
 */
export function checkRouteResponseContract(
  definition: ResponseContractDefinition,
  result: unknown,
  mode: "warn" | "enforce",
  jsonReply?: { readonly body: unknown },
  options?: ResponseContractOptions,
): ResponseContractOutcome | Promise<ResponseContractOutcome> {
  return checkContract(
    definition,
    result,
    mode,
    jsonReply,
    options?.extra === "strip" ? STRIP : KEEP,
  )
}

/** How the plugin holds a payload: projected first or not, and the stripped-field reporter. */
interface ContractPolicy {
  readonly strip: boolean
  /** The message to log for these stripped names, or `undefined` to stay quiet. */
  readonly report: ((fields: readonly string[]) => string | undefined) | undefined
}

export const STRIP: ContractPolicy = { strip: true, report: undefined }

export const KEEP: ContractPolicy = { strip: false, report: undefined }

/** Set by `@nifrajs/schema` on the validate of a `t` schema with a `t.date()`: the check for a value
 * as JSON writes it. */
const VALIDATE_WIRE: unique symbol = Symbol.for("nifra.schema.validateWire")

type ContractValidate = StandardSchemaV1["~standard"]["validate"] & {
  readonly [VALIDATE_WIRE]?: unknown
}

export function checkContract(
  definition: ResponseContractDefinition,
  result: unknown,
  mode: "warn" | "enforce",
  jsonReply: { readonly body: unknown } | undefined,
  policy: ContractPolicy,
): ResponseContractOutcome | Promise<ResponseContractOutcome> {
  const plain = isResponseResult(result) ? result.plain : undefined
  if (plain !== undefined) {
    const schema = schemaFor(definition, plain.status)
    if (schema === undefined) return { kind: "ok", value: result }
    return validateContract(schema, plain.body, result, mode, policy, (value) =>
      status(
        plain.status,
        value,
        plain.headers === undefined ? undefined : { headers: plain.headers },
      ),
    )
  }
  if (jsonReply !== undefined && result instanceof Response) {
    const schema = schemaFor(definition, result.status)
    if (schema === undefined) return { kind: "ok", value: result }
    return validateContract(schema, jsonReply.body, result, mode, policy, (value) =>
      reserialize(result, value),
    )
  }

  // A handler may return a raw Response as deliberate control flow (a redirect, a stream). There is no
  // JSON payload to hold to the contract, and re-serializing one would corrupt it. A `status(...)` is
  // intentionally handled above because its plain body and status remain available without consuming
  // a stream. An absent body has nothing to validate.
  if (result instanceof Response || result === undefined) return { kind: "ok", value: result }
  const schema = definition.response
  if (schema === undefined) return { kind: "ok", value: result }
  return validateContract(schema, result, result, mode, policy, (value) => value)
}

/** Validate `payload`; `served` is what goes out unchanged when nothing is enforced - the whole
 * `status(...)` result or reply, never just its body. */
function validateContract(
  schema: StandardSchemaV1,
  payload: unknown,
  served: unknown,
  mode: "warn" | "enforce",
  policy: ContractPolicy,
  replace: (value: unknown) => unknown,
): ResponseContractOutcome | Promise<ResponseContractOutcome> {
  const node = jsonSchemaOf(schema)
  // A `Date` is a hook like any other for a schema that carries its JSON Schema: one walk writes them.
  const dates = node !== undefined
  const project = policy.strip && node !== undefined ? projectorOf(node) : undefined
  // Naming what was stripped compares against everything the payload writes, so it walks it whole.
  const hooks =
    (project === undefined || policy.report !== undefined || mode === "warn") &&
    typeof payload === "object" &&
    payload !== null &&
    hasHook(payload, 0, dates)
  const before = hooks ? wireValue(payload, "", [], dates) : payload
  // The projection applies the hook of each value it descends into and reads only declared fields,
  // so a quiet strip never enumerates the payload's own keys. What it copies whole is walked after.
  const sent =
    project === undefined ? before : wireValueOf(project(writtenAt(before, "", true)), true)
  // A `t` schema's check for a value as JSON carries it: its `t.date()` strings stay strings, where
  // the plain validate would hand back the `Date`s a request's handler receives.
  const validate: ContractValidate = schema["~standard"].validate
  const wire = validate[VALIDATE_WIRE]
  const settled: StandardResult<unknown> | Promise<StandardResult<unknown>> =
    typeof wire === "function" ? wire(sent) : schema["~standard"].validate(sent)
  // When hooks wrote the payload, `warn` sends what they wrote here rather than calling them again:
  // a hook that answers differently on a second call cannot send what was not judged, and the
  // serializer does not write a `Date` twice. A contracted route's `c.json` reply has none left, as
  // `write` applied them when the reply was built.
  const shown = mode === "warn" && hooks ? replace(before) : served
  return settled instanceof Promise
    ? settled.then((r) => interpret(r, before, shown, mode, replace, policy.report))
    : interpret(settled, before, shown, mode, replace, policy.report)
}

function interpret(
  settled: StandardResult<unknown>,
  payload: unknown,
  served: unknown,
  mode: "warn" | "enforce",
  replace: (value: unknown) => unknown,
  report: ContractPolicy["report"],
): ResponseContractOutcome {
  if (settled.issues !== undefined) {
    const message = `response does not satisfy its declared contract: ${formatStandardIssues(settled.issues)}`
    // `warn` never changes what is served - it reports and gets out of the way, so switching it on can
    // never be the thing that broke production.
    return mode === "warn"
      ? { kind: "warn", value: served, message }
      : { kind: "violation", message }
  }
  if (mode === "enforce") {
    const value = replace(settled.value)
    if (report === undefined) return { kind: "ok", value }
    const stripped = new Set<string>()
    collectStripped(payload, settled.value, "", stripped)
    const message = report([...stripped].sort())
    return message === undefined ? { kind: "ok", value } : { kind: "warn", value, message }
  }
  const dropped = droppedKeys(payload, settled.value)
  return dropped.length === 0
    ? { kind: "ok", value: served }
    : {
        kind: "warn",
        value: served,
        message: `response carries fields its contract does not declare: ${dropped.join(", ")}. They are being sent; \`responseContract("enforce")\` would strip them.`,
        fields: dropped,
      }
}
