import { assertByteLimit, readBoundedBytes } from "@nifrajs/kit/server/body"
import { type ProtoPoisoning, parseJsonGuarded } from "@nifrajs/kit/server/proto-guard"
import { createRequestLedger } from "../ledger.ts"
import { executeTool } from "./execute.ts"
import type { ToolCallOptions, ToolCallResult, ToolContract, ToolError } from "./types.ts"

/** Configure transport limits for a standalone tool handler. */
export interface ToolHttpOptions extends Omit<ToolCallOptions, "signal" | "ledger"> {
  readonly method?: string
  /** Prototype-poisoning policy for the JSON request body - mirrors the server option (this
   * handler is standalone, so it carries its own). Default `"reject"`. */
  readonly protoPoisoning?: ProtoPoisoning
  /** Transport body cap in bytes for the JSON request body. Default {@link DEFAULT_TOOL_MAX_BYTES}
   * (1 MiB). `"unlimited"` removes the cap and requires a written {@link maxBytesReason}: the
   * mounting platform then owns the limit, and the exemption is reviewable rather than implicit. */
  readonly maxBytes?: number | "unlimited"
  /** Why this handler runs uncapped. Required with `maxBytes: "unlimited"`, rejected without it. */
  readonly maxBytesReason?: string
}

/** Default transport body cap for {@link createToolHttpHandler}: 1 MiB. */
export const DEFAULT_TOOL_MAX_BYTES = 1_048_576

/** Validate the handler's body cap at construction, so a misdeclared limit is a startup error
 * rather than a request-time surprise. `undefined` means the caller opted out with a reason. */
function resolveToolMaxBytes(name: string, options: ToolHttpOptions): number | undefined {
  const { maxBytes, maxBytesReason } = options
  if (maxBytes === "unlimited") {
    if (typeof maxBytesReason !== "string" || maxBytesReason.trim().length === 0) {
      throw new Error(`tool ${name}: maxBytes: "unlimited" requires a non-empty maxBytesReason`)
    }
    return undefined
  }
  if (maxBytesReason !== undefined) {
    throw new Error(`tool ${name}: maxBytesReason is only valid with maxBytes: "unlimited"`)
  }
  if (maxBytes === undefined) return DEFAULT_TOOL_MAX_BYTES
  assertByteLimit(maxBytes, "tool maxBytes")
  return maxBytes
}

/**
 * Mount one contract behind a Web-standard handler. The handler accepts one JSON request body.
 * A body carrying a poisoned key (own `__proto__`, or `constructor.prototype`) is rejected with
 * the same `input_invalid` result as malformed JSON. The body is capped at
 * {@link ToolHttpOptions.maxBytes} (1 MiB by default); over-cap answers a flat `413` and a
 * malformed `Content-Length` a flat `400`, before any parse.
 */
export function createToolHttpHandler<Input, Output>(
  tool: ToolContract<Input, Output>,
  options: ToolHttpOptions = {},
): (request: Request) => Promise<Response> {
  const method = (options.method ?? "POST").toUpperCase()
  const protoPoisoning = options.protoPoisoning ?? "reject"
  const maxBytes = resolveToolMaxBytes(tool.name, options)
  const decoder = new TextDecoder()
  return async (request) => {
    if (request.method.toUpperCase() !== method) {
      return new Response(null, { status: 405, headers: { allow: method } })
    }
    let text: string
    if (maxBytes === undefined) {
      text = await request.text()
    } else {
      // The cap is enforced BEFORE the parse, so an oversized payload is never materialized as a
      // JS value. A flat status carries no tool ledger: nothing was admitted to produce one.
      const read = await readBoundedBytes(request, maxBytes)
      if (!read.ok) return new Response(null, { status: read.status })
      text = decoder.decode(read.bytes)
    }
    let input: unknown
    try {
      input =
        protoPoisoning === "ignore" ? JSON.parse(text) : parseJsonGuarded(text, protoPoisoning)
    } catch {
      return toolHttpResult({
        ok: false,
        dryRun: options.dryRun === true,
        error: { code: "input_invalid", stage: "input" },
        evidence: [],
        ledger: await createRequestLedger({
          method: "TOOL",
          path: `/${tool.name}`,
          declared: [tool.capability],
        }).seal(),
      })
    }
    const result = await executeTool(tool, input, { ...options, signal: request.signal })
    return toolHttpResult(result)
  }
}

/** Translate a tool outcome into its HTTP response. */
export function toolHttpResult<Output>(result: ToolCallResult<Output>): Response {
  const body = JSON.stringify(
    result.ok
      ? { ok: true, output: result.output, dryRun: result.dryRun, evidence: result.evidence }
      : { ok: false, error: result.error, dryRun: result.dryRun, evidence: result.evidence },
  )
  const headers: Record<string, string> = { "content-type": "application/json" }
  const status = result.ok ? 200 : toolErrorStatus(result.error.code)
  // The idempotency refusals answer as the HTTP idempotency lane does, a retry included.
  if (!result.ok && retryableIdempotency(result.error.code)) headers["retry-after"] = "1"
  return new Response(body, { status, headers })
}

function retryableIdempotency(code: ToolError["code"]): boolean {
  return code === "idempotency_in_flight" || code === "idempotency_capacity"
}

function toolErrorStatus(code: ToolError["code"]): number {
  switch (code) {
    case "input_invalid":
      return 422
    case "approval_required":
    case "approval_denied":
    case "capability_denied":
      return 403
    case "idempotency_duplicate":
    case "idempotency_in_flight":
      return 409
    case "budget_exceeded":
      return 429
    case "idempotency_capacity":
      return 503
    default:
      return 500
  }
}
