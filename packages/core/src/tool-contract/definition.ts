import type { InferOutput, StandardSchemaV1 } from "@nifrajs/kit/standard"
import { defineExecutionPolicy } from "../execution-policy.ts"
import { validCapabilityId } from "../internal/capability-runtime.ts"
import { normalizeEffectMetadata } from "../ledger.ts"
import { reflectSchema } from "../reflection.ts"
import type {
  ToolApprovalPolicy,
  ToolContract,
  ToolContractOptions,
  ToolIdempotencyPolicy,
  ToolSensitivity,
} from "./types.ts"

const TOOL_NAME = /^[a-z][a-z0-9._-]{0,63}$/
const DEFAULT_CAPABILITY = "tool.execute"
/** Validate a tool definition before exposing it to adapters. */
export function defineTool<
  InputSchema extends StandardSchemaV1,
  OutputSchema extends StandardSchemaV1,
>(
  options: ToolContractOptions<
    InferOutput<InputSchema>,
    InferOutput<OutputSchema>,
    InputSchema,
    OutputSchema
  >,
): ToolContract<InferOutput<InputSchema>, InferOutput<OutputSchema>> {
  if (typeof options !== "object" || options === null)
    throw new TypeError("tool contract: options must be an object")
  if (!TOOL_NAME.test(options.name))
    throw new TypeError(`tool contract: invalid name ${JSON.stringify(options.name)}`)
  if (typeof options.description !== "string" || options.description.trim() === "") {
    throw new TypeError("tool contract: description must not be empty")
  }
  if (!isStandardSchema(options.input) || !isStandardSchema(options.output)) {
    throw new TypeError("tool contract: input and output must implement Standard Schema")
  }
  const capability = options.capability ?? `${DEFAULT_CAPABILITY}.${options.name}`
  if (typeof capability !== "string" || !validCapabilityId(capability)) {
    throw new TypeError(
      options.capability === undefined
        ? `tool contract: name ${JSON.stringify(options.name)} derives no valid capability; pass \`capability\``
        : `tool contract: invalid capability ${JSON.stringify(options.capability)}`,
    )
  }
  const approval = validateApprovalPolicy(options.approval ?? { kind: "none" })
  const cost =
    options.cost === undefined ? undefined : normalizeEffectMetadata({ cost: options.cost }).cost
  const sensitivity = options.sensitivity ?? "internal"
  if (!isSensitivity(sensitivity)) throw new TypeError("tool contract: invalid sensitivity")
  const policy = options.policy === undefined ? undefined : defineExecutionPolicy(options.policy)
  if (options.idempotency !== undefined) validateIdempotencyPolicy(options.idempotency)
  if (typeof options.execute !== "function")
    throw new TypeError("tool contract: execute must be a function")
  return Object.freeze({
    name: options.name,
    description: options.description.trim(),
    input: options.input,
    output: options.output,
    capability,
    approval,
    ...(options.idempotency === undefined ? undefined : { idempotency: options.idempotency }),
    ...(cost === undefined ? undefined : { cost }),
    sensitivity,
    annotations: Object.freeze({ ...(options.annotations ?? {}) }),
    ...(policy === undefined ? undefined : { policy }),
    execute: options.execute,
  })
}

/** Project the input schema for tool discovery. */
export function toolInputJsonSchema<Input, Output>(
  tool: ToolContract<Input, Output>,
): Record<string, unknown> {
  const reflected = reflectSchema(tool.input).jsonSchema
  if (
    reflected !== undefined &&
    typeof reflected === "object" &&
    reflected !== null &&
    !Array.isArray(reflected)
  )
    return { ...reflected }
  return { type: "object", properties: {}, additionalProperties: false }
}

function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  if (value === null || typeof value !== "object") return false
  if (!("~standard" in value)) return false
  const standard = value["~standard"]
  return (
    standard !== null &&
    typeof standard === "object" &&
    "version" in standard &&
    standard.version === 1 &&
    "validate" in standard &&
    typeof standard.validate === "function"
  )
}

function validateApprovalPolicy(policy: ToolApprovalPolicy): ToolApprovalPolicy {
  if (policy.kind === "none" || policy.kind === "required")
    return Object.freeze({ kind: policy.kind })
  if (policy.kind === "threshold" && Number.isSafeInteger(policy.level) && policy.level > 0)
    return Object.freeze({ kind: "threshold", level: policy.level })
  throw new TypeError("tool contract: approval policy is invalid")
}

function validateIdempotencyPolicy<Input>(policy: ToolIdempotencyPolicy<Input>): void {
  if (policy.scope !== "request" && policy.scope !== "durable")
    throw new TypeError("tool contract: idempotency scope is invalid")
  if (typeof policy.key !== "function")
    throw new TypeError("tool contract: idempotency key must be a function")
  if (
    policy.pendingTtlMs !== undefined &&
    (!Number.isSafeInteger(policy.pendingTtlMs) || policy.pendingTtlMs <= 0)
  )
    throw new TypeError("tool contract: idempotency pendingTtlMs must be a positive integer")
}

function isSensitivity(value: string): value is ToolSensitivity {
  return value === "public" || value === "internal" || value === "sensitive" || value === "secret"
}
