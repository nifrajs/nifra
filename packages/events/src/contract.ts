/**
 * Portable, versioned event contracts. A contract is the *shape* of an event - a typed, versioned
 * envelope validated by any Standard Schema - decoupled from how it is delivered. Producers build
 * validated envelopes; consumers parse untrusted input against the contract before acting. The
 * transport (queue, SSE, webhook, an outbox relay) is somebody else's concern.
 */

import { type CausalityContext, parseCausalityContext } from "@nifrajs/core/causality"
import {
  type InferInput,
  type InferOutput,
  type StandardIssue,
  type StandardSchemaV1,
  validateStandard,
} from "@nifrajs/core/schema"

/** The portable wire shape: identity + versioned type + timestamp + validated payload. */
export interface EventEnvelope<Payload = unknown> {
  /** Unique event id (`evt_<uuid>`), stable across redeliveries. 1 to 128 characters. */
  readonly id: string
  /** Event type name, e.g. `order.paid`. */
  readonly type: string
  /** Contract version. Bump on a breaking payload change; old + new versions coexist in a registry. */
  readonly version: number
  /** ISO-8601 instant the event occurred. */
  readonly occurredAt: string
  /** Optional durable lineage. Its current node must be this exact event id. */
  readonly causality?: CausalityContext
  readonly payload: Payload
}

/** Thrown by {@link EventContract.create} when the payload fails the contract schema. */
export class EventContractError extends Error {
  readonly type: string
  readonly version: number
  readonly issues: readonly StandardIssue[]
  constructor(type: string, version: number, issues: readonly StandardIssue[]) {
    super(
      `event contract ${type}@${version}: payload failed validation` +
        (issues[0]?.message ? ` - ${issues[0].message}` : ""),
    )
    this.name = "EventContractError"
    this.type = type
    this.version = version
    this.issues = issues
  }
}

export type EventParseResult<Payload> =
  | { readonly success: true; readonly envelope: EventEnvelope<Payload> }
  | { readonly success: false; readonly issues: readonly StandardIssue[] }

export interface EventContract<Schema extends StandardSchemaV1 = StandardSchemaV1> {
  readonly type: string
  readonly version: number
  readonly payload: Schema
  /**
   * Validate a payload and stamp a full envelope (`id`, `occurredAt`). Throws {@link EventContractError}
   * on an invalid payload. Sync validators only - an async schema throws (use a sync payload schema for
   * events; the whole point is a cheap boundary check).
   */
  create(
    payload: InferInput<Schema>,
    options?: { id?: string; occurredAt?: string; causality?: CausalityContext },
  ): EventEnvelope<InferOutput<Schema>>
  /**
   * Parse untrusted input against this exact contract (type + version + payload). Bad input never
   * throws; it returns the issues. An async payload schema throws, as in {@link create}.
   */
  parse(input: unknown): EventParseResult<InferOutput<Schema>>
  /** Boolean guard form of {@link parse}. */
  is(input: unknown): input is EventEnvelope<InferOutput<Schema>>
}

const TYPE_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/
/** The causality identity bound, so any id a contract accepts can also name the event's causal node. */
const MAX_ID_LENGTH = 128

function newId(): string {
  // Web Crypto - available on Bun, Node, Deno, and edge runtimes (nifra targets the edge).
  return `evt_${globalThis.crypto.randomUUID()}`
}

/** A received value for an issue message. Never throws - a bigint or a cyclic object arrives off a
 * rich wire codec as readily as a string - and never echoes more than a short preview. */
function describeReceived(value: unknown): string {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value.length > 64 ? `${value.slice(0, 64)}...` : value)
    case "bigint":
      return `${value}n`
    case "object":
      return value === null ? "null" : Array.isArray(value) ? "an array" : "an object"
    case "function":
      return "a function"
    case "symbol":
      return "a symbol"
    default:
      return String(value)
  }
}

function structuralIssue(message: string, key?: string): StandardIssue {
  return key === undefined ? { message } : { message, path: [key] }
}

/** Define a portable, versioned event contract. */
export function defineEventContract<Schema extends StandardSchemaV1>(spec: {
  type: string
  version: number
  payload: Schema
}): EventContract<Schema> {
  const { type, version, payload } = spec
  if (typeof type !== "string" || !TYPE_RE.test(type)) {
    throw new Error(
      `defineEventContract: invalid type ${JSON.stringify(type)} (lowercase dot/dash/underscore segments)`,
    )
  }
  if (!Number.isInteger(version) || version < 0) {
    throw new Error(`defineEventContract: version must be a non-negative integer, got ${version}`)
  }

  function validateSync(
    value: unknown,
  ): { ok: true; value: InferOutput<Schema> } | { ok: false; issues: readonly StandardIssue[] } {
    const outcome = validateStandard(payload, value)
    if (outcome instanceof Promise) {
      // Observed so a rejecting schema does not also surface as an unhandled rejection.
      outcome.catch(() => {})
      throw new Error(
        `event contract ${type}@${version}: async payload schemas are not supported - use a sync schema`,
      )
    }
    return outcome.ok
      ? {
          ok: true,
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: validateStandard verified outcome.value against payload Schema.
          value: outcome.value as InferOutput<Schema>,
        }
      : { ok: false, issues: outcome.issues }
  }

  const contract: EventContract<Schema> = {
    type,
    version,
    payload,
    create(input, options): EventEnvelope<InferOutput<Schema>> {
      const validated = validateSync(input)
      if (!validated.ok) throw new EventContractError(type, version, validated.issues)
      const id = options?.id ?? newId()
      if (typeof id !== "string" || id === "" || id.length > MAX_ID_LENGTH) {
        throw new TypeError(
          `event contract ${type}@${version}: id must be 1 to ${MAX_ID_LENGTH} characters`,
        )
      }
      let causality: CausalityContext | undefined
      if (options?.causality !== undefined) {
        const parsed = parseCausalityContext(options.causality)
        if (!parsed.success) {
          throw new TypeError(`event contract ${type}@${version}: invalid causality context`)
        }
        if (parsed.context.current.kind !== "event" || parsed.context.current.id !== id) {
          throw new TypeError(
            `event contract ${type}@${version}: causality current node must be event ${id}`,
          )
        }
        causality = parsed.context
      }
      const envelope: {
        id: string
        type: string
        version: number
        occurredAt: string
        causality?: CausalityContext
        payload: InferOutput<Schema>
      } = {
        id,
        type,
        version,
        occurredAt: options?.occurredAt ?? new Date().toISOString(),
        payload: validated.value,
      }
      if (causality !== undefined) envelope.causality = causality
      return Object.freeze(envelope)
    },
    parse(input): EventParseResult<InferOutput<Schema>> {
      if (typeof input !== "object" || input === null) {
        return { success: false, issues: [structuralIssue("event envelope must be an object")] }
      }
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: input was checked as a non-null object immediately above.
      const env = input as Record<string, unknown>
      const issues: StandardIssue[] = []
      if (typeof env.id !== "string" || env.id === "")
        issues.push(structuralIssue("missing id", "id"))
      else if (env.id.length > MAX_ID_LENGTH)
        issues.push(structuralIssue(`id must be at most ${MAX_ID_LENGTH} characters`, "id"))
      if (env.type !== type) {
        issues.push(
          structuralIssue(
            `type must be ${JSON.stringify(type)}, got ${describeReceived(env.type)}`,
            "type",
          ),
        )
      }
      if (env.version !== version) {
        issues.push(
          structuralIssue(
            `version must be ${version}, got ${describeReceived(env.version)}`,
            "version",
          ),
        )
      }
      if (typeof env.occurredAt !== "string" || Number.isNaN(Date.parse(env.occurredAt))) {
        issues.push(structuralIssue("occurredAt must be an ISO-8601 string", "occurredAt"))
      }
      let causality: CausalityContext | undefined
      if (env.causality !== undefined) {
        const parsed = parseCausalityContext(env.causality)
        if (
          !parsed.success ||
          parsed.context.current.kind !== "event" ||
          parsed.context.current.id !== env.id
        ) {
          issues.push(structuralIssue("causality must identify this exact event node", "causality"))
        } else {
          causality = parsed.context
        }
      }
      if (issues.length > 0 || typeof env.id !== "string" || typeof env.occurredAt !== "string") {
        return { success: false, issues }
      }

      const validated = validateSync(env.payload)
      if (!validated.ok) {
        // Re-root payload issues under `payload` for a caller-friendly path.
        return {
          success: false,
          issues: validated.issues.map((issue) => ({
            message: issue.message,
            path: ["payload", ...(issue.path ?? [])],
          })),
        }
      }
      const envelope: {
        id: string
        type: string
        version: number
        occurredAt: string
        causality?: CausalityContext
        payload: InferOutput<Schema>
      } = {
        id: env.id,
        type,
        version,
        occurredAt: env.occurredAt,
        payload: validated.value,
      }
      if (causality !== undefined) envelope.causality = causality
      return {
        success: true,
        envelope,
      }
    },
    // Bound to the contract, so `events.filter(contract.is)` works.
    is: (input): input is EventEnvelope<InferOutput<Schema>> => contract.parse(input).success,
  }
  return contract
}
