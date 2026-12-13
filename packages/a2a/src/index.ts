/**
 * `@nifrajs/a2a` - mount a nifra agent as an Agent2Agent (A2A) protocol server.
 *
 * The package is a protocol bridge over the `@nifrajs/agent` runner, mirroring the `mountAgent`
 * seam: HTTP in, the bounded runner in the middle, A2A JSON-RPC out. The request body is read
 * through core's single bounded, proto-guarded framing lane (`@nifrajs/core/edge-kit`); the model,
 * durable state store, and approval transport arrive through a per-request `ports` factory and never
 * live in this package.
 *
 * Wire contract (A2A protocol version 1.0, JSON-RPC binding):
 * - `GET {cardPath}` (default `/.well-known/agent-card.json`) -> the agent card.
 * - `POST {path}` (default `/a2a`) -> a JSON-RPC 2.0 request:
 *   - `SendMessage` runs one turn and returns `{ task }` with a terminal or interrupted status.
 *   - `SendStreamingMessage` responds `text/event-stream`; each SSE `data:` field is a complete
 *     JSON-RPC response whose result is `{ statusUpdate }` per step-evidence item, then
 *     `{ artifactUpdate }` for a produced output, then a final `{ statusUpdate }` with
 *     `final: true`. A client that cancels the body (disconnects) aborts the run's signal.
 *   - `GetTask` projects the stored turn state for a task id (requires `ports.state`).
 *   - Every other spec method returns `UnsupportedOperationError` (-32004): the seam is stateless
 *     per request, so cross-request cancellation and subscription registries belong to the caller.
 * - A task is one agent turn: `taskId` == the runner's `turnId`. A suspended run surfaces as
 *   `TASK_STATE_INPUT_REQUIRED` whose status message carries the pending continuation in
 *   `metadata`. To resume, send the continuation back via `message.taskId` +
 *   `message.metadata.resume` (`{ continuation, approval? }`); the runtime keeps state token-only,
 *   so a suspended tool's input must be replayed in `continuation.input`. The resuming peer is
 *   usually the agent that asked for the tool, so the approval port, not that peer, decides: the
 *   peer's `approval` reaches it as `callerDecision`. Return `resumeApproval: "caller"` from `ports`
 *   only when the peer is the approver (a human operator's client).
 * - Agent input is `message.metadata.input` when present, otherwise the first `text` part.
 *   Structured output is returned as a `text` part carrying JSON.
 * - The seam performs no authentication or authorization. Wrap it with the app's own route guards,
 *   and scope the store/model returned by `ports` to the caller.
 */

import {
  type AgentDefinition,
  type AgentPorts,
  type AgentRunResult,
  type AgentTurnInput,
  type AgentTurnState,
  combineAgentTelemetry,
  createAgentState,
  parseAgentResume,
  resumeAgent,
  runAgent,
  scopeAgentStateStore,
} from "@nifrajs/agent"
import { createAgentEvidenceStream } from "@nifrajs/agent/events"
import {
  boundedJsonText,
  EMPTY_RESPONSE_CONTROLS,
  JsonByteLimitError,
  type ProtoPoisoning,
  type ResponseResult,
  readBodyFramed,
  toResponse,
} from "@nifrajs/core/edge-kit"
import type { StandardSchemaV1 } from "@nifrajs/core/schema"

export const A2A_PROTOCOL_VERSION = "1.0"
export const AGENT_CARD_WELL_KNOWN_PATH = "/.well-known/agent-card.json"

const DEFAULT_PATH = "/a2a"
const FRAME_ENCODER = new TextEncoder()
const DEFAULT_MAX_BODY_BYTES = 1_000_000
const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024
const TURN_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/

// JSON-RPC 2.0 standard codes plus the A2A-specific range.
export const A2A_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  taskNotFound: -32001,
  unsupportedOperation: -32004,
} as const

export type A2ATaskState =
  | "TASK_STATE_SUBMITTED"
  | "TASK_STATE_WORKING"
  | "TASK_STATE_INPUT_REQUIRED"
  | "TASK_STATE_COMPLETED"
  | "TASK_STATE_FAILED"
  | "TASK_STATE_CANCELED"

export interface A2AAgentSkill {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly tags: readonly string[]
}

export interface A2AAgentCard {
  readonly protocolVersion: string
  readonly name: string
  readonly description: string
  readonly url: string
  readonly version: string
  readonly capabilities: { readonly streaming: boolean }
  readonly defaultInputModes: readonly string[]
  readonly defaultOutputModes: readonly string[]
  readonly skills: readonly A2AAgentSkill[]
}

/** Caller-supplied card identity; everything else derives from the agent definition. */
export interface A2ACardInfo {
  /** Public URL of the JSON-RPC endpoint, as advertised to A2A clients. */
  readonly url: string
  /** Version of the exposed agent (the deployment's, not the protocol's). */
  readonly version: string
  readonly name?: string
  readonly description?: string
}

/** The structural slice of a route context the seam needs. */
export interface A2ARouteContext {
  readonly req: Request
}

/** The structural slice of a nifra server `mountA2A` needs. */
export interface A2AMountableApp {
  get(path: string, handler: (c: A2ARouteContext) => Response | Promise<Response>): unknown
  post(path: string, handler: (c: A2ARouteContext) => Response | Promise<Response>): unknown
}

export interface MountA2AOptions<
  InputSchema extends StandardSchemaV1,
  OutputSchema extends StandardSchemaV1,
> {
  readonly agent: AgentDefinition<InputSchema, OutputSchema>
  readonly card: A2ACardInfo
  /** JSON-RPC endpoint path. Default `/a2a`. */
  readonly path?: string
  /** Agent card path. Default `/.well-known/agent-card.json`. */
  readonly cardPath?: string
  /** Bounded run length passed to the runner. */
  readonly maxTurns?: number
  /** Maximum request body size in bytes. Default 1_000_000. */
  readonly maxBodyBytes?: number
  /** Prototype-poisoning policy for the framing lane. Default `"reject"`. */
  readonly protoPoisoning?: ProtoPoisoning
  /** Maximum total UTF-8 bytes emitted by one response. Default 4 MiB. */
  readonly maxOutputBytes?: number
  /**
   * Build the ports for one request - the model, durable state store, approval transport,
   * capabilities, and budgets. Receives the route context so the caller can scope every port to the
   * request subject.
   */
  readonly ports: (c: A2ARouteContext) => AgentPorts | Promise<AgentPorts>
  /**
   * Who a task's durable state belongs to - the caller's user or tenant id. When set and
   * `ports.state` is present, state loads and saves are scoped under it so another caller cannot
   * inspect via `GetTask` or resume/overwrite this caller's task. Throw to refuse with
   * `403 { error: "forbidden" }`, or throw a `Response` to answer with it instead.
   */
  readonly stateOwner?: (c: A2ARouteContext) => string | Promise<string>
}

/** Derive a spec-shaped agent card from the agent definition plus the caller's identity fields. */
export function agentCard<
  InputSchema extends StandardSchemaV1,
  OutputSchema extends StandardSchemaV1,
>(agent: AgentDefinition<InputSchema, OutputSchema>, info: A2ACardInfo): A2AAgentCard {
  return {
    protocolVersion: A2A_PROTOCOL_VERSION,
    name: info.name ?? agent.name,
    description: info.description ?? agent.instruction,
    url: info.url,
    version: info.version,
    capabilities: { streaming: true },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json", "text/plain"],
    skills: agent.tools.map((tool) => ({
      id: tool.name,
      name: tool.name,
      description: tool.description,
      tags: [tool.capability],
    })),
  }
}

/** Mount an agent as an A2A server: the agent card on GET, the JSON-RPC binding on POST. */
export function mountA2A<
  InputSchema extends StandardSchemaV1,
  OutputSchema extends StandardSchemaV1,
>(app: A2AMountableApp, options: MountA2AOptions<InputSchema, OutputSchema>): void {
  const path = options.path ?? DEFAULT_PATH
  const cardPath = options.cardPath ?? AGENT_CARD_WELL_KNOWN_PATH
  const maxBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  assertOutputLimit(maxOutputBytes)
  const proto = options.protoPoisoning ?? "reject"
  const runOptions = options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns }
  const card = agentCard(options.agent, options.card)

  app.get(cardPath, () => jsonResponse(200, card))
  app.post(path, (c) =>
    readBodyFramed<Response>(
      c.req,
      maxBytes,
      proto,
      (parsed) => {
        // A reply the mount cannot complete still answers the request it belongs to.
        const record = asRecord(parsed)
        const id = (record === undefined ? undefined : asRpcId(record.id)) ?? null
        return dispatch(c, parsed, options, runOptions, maxOutputBytes).catch(() =>
          rpcErrorResponse(id, A2A_ERROR_CODES.internalError, "internal_error"),
        )
      },
      (rejection) =>
        isInvalidJson(rejection)
          ? rpcErrorResponse(null, A2A_ERROR_CODES.parseError, "parse_error")
          : render(rejection),
      () => rpcErrorResponse(null, A2A_ERROR_CODES.parseError, "parse_error"),
    ).catch(() => rpcErrorResponse(null, A2A_ERROR_CODES.internalError, "internal_error")),
  )
}

type RpcId = string | number
type RunStart = (
  telemetry?: AgentPorts["telemetry"],
  cancel?: AbortSignal,
) => Promise<AgentRunResult<unknown>>

async function dispatch<
  InputSchema extends StandardSchemaV1,
  OutputSchema extends StandardSchemaV1,
>(
  c: A2ARouteContext,
  parsed: unknown,
  options: MountA2AOptions<InputSchema, OutputSchema>,
  runOptions: { readonly maxTurns?: number },
  maxOutputBytes: number,
): Promise<Response> {
  const request = asRecord(parsed)
  const id = request === undefined ? undefined : asRpcId(request.id)
  if (request === undefined || request.jsonrpc !== "2.0" || id === undefined)
    return rpcErrorResponse(null, A2A_ERROR_CODES.invalidRequest, "invalid_request")
  const method = request.method
  if (typeof method !== "string")
    return rpcErrorResponse(id, A2A_ERROR_CODES.invalidRequest, "invalid_request")
  const params = asRecord(request.params) ?? {}

  const scopedPorts = async (): Promise<AgentPorts | Response> => {
    let owner: string | undefined
    if (options.stateOwner !== undefined) {
      try {
        owner = await options.stateOwner(c)
      } catch (err) {
        if (err instanceof Response) return err
        return jsonResponse(403, { error: "forbidden" })
      }
      if (typeof owner !== "string" || owner === "" || !owner.isWellFormed())
        return jsonResponse(403, { error: "forbidden" })
    }
    const basePorts = await options.ports(c)
    return owner !== undefined && basePorts.state !== undefined
      ? { ...basePorts, state: scopeAgentStateStore(basePorts.state, owner) }
      : basePorts
  }

  switch (method) {
    case "SendMessage":
    case "SendStreamingMessage": {
      const turn = prepareTurn(params)
      if ("error" in turn) return rpcErrorResponse(id, turn.error.code, turn.error.message)
      const basePorts = await scopedPorts()
      if (basePorts instanceof Response) return basePorts
      const start: RunStart = (telemetry, cancel) => {
        // Compose rather than replace: the SSE evidence stream must not displace a telemetry
        // port, or a signal, the caller injected through `ports`.
        const combined = combineAgentTelemetry(basePorts.telemetry, telemetry)
        const signal =
          cancel === undefined || basePorts.signal === undefined
            ? (cancel ?? basePorts.signal)
            : AbortSignal.any([basePorts.signal, cancel])
        const ports = {
          ...basePorts,
          // The resuming peer is the agent that asked for the tool, so it cannot approve its own call.
          resumeApproval: basePorts.resumeApproval ?? "port",
          ...(combined === undefined ? {} : { telemetry: combined }),
          ...(signal === undefined ? {} : { signal }),
        }
        if (turn.resume !== undefined) {
          return resumeAgent(
            options.agent,
            turn.turnId,
            { value: turn.input, resume: turn.resume },
            ports,
            runOptions,
          )
        }
        return runAgent(options.agent, { value: turn.input }, ports, {
          ...runOptions,
          state: createAgentState(turn.turnId),
        })
      }
      if (method === "SendMessage") {
        try {
          return rpcResultResponse(
            id,
            { task: projectTask(turn.turnId, await start(), maxOutputBytes) },
            maxOutputBytes,
          )
        } catch (error) {
          if (error instanceof JsonByteLimitError)
            return rpcErrorResponse(id, A2A_ERROR_CODES.internalError, "output_limit")
          return rpcErrorResponse(id, A2A_ERROR_CODES.taskNotFound, "task_not_resumable")
        }
      }
      return streamingResponse(id, turn.turnId, start, maxOutputBytes)
    }
    case "GetTask": {
      const taskId = typeof params.id === "string" ? params.id : undefined
      if (taskId === undefined)
        return rpcErrorResponse(id, A2A_ERROR_CODES.invalidParams, "invalid_params")
      if (!isValidTaskId(taskId))
        return rpcErrorResponse(id, A2A_ERROR_CODES.invalidParams, "invalid_task_id")
      const basePorts = await scopedPorts()
      if (basePorts instanceof Response) return basePorts
      const state = await basePorts.state?.load(taskId)
      if (state === undefined)
        return rpcErrorResponse(id, A2A_ERROR_CODES.taskNotFound, "task_not_found")
      return rpcResultResponse(id, { task: projectStoredTask(state) }, maxOutputBytes)
    }
    case "ListTasks":
    case "CancelTask":
    case "SubscribeToTask":
    case "CreateTaskPushNotificationConfig":
    case "GetTaskPushNotificationConfig":
    case "ListTaskPushNotificationConfigs":
    case "DeleteTaskPushNotificationConfig":
    case "GetExtendedAgentCard":
      return rpcErrorResponse(id, A2A_ERROR_CODES.unsupportedOperation, "unsupported_operation")
    default:
      return rpcErrorResponse(id, A2A_ERROR_CODES.methodNotFound, "method_not_found")
  }
}

interface PreparedTurn {
  readonly turnId: string
  readonly input: unknown
  readonly resume: AgentTurnInput["resume"]
}

function prepareTurn(
  params: Record<string, unknown>,
): PreparedTurn | { readonly error: { readonly code: number; readonly message: string } } {
  const message = asRecord(params.message)
  if (message === undefined)
    return { error: { code: A2A_ERROR_CODES.invalidParams, message: "invalid_params" } }
  const metadata = asRecord(message.metadata) ?? {}
  const taskId = typeof message.taskId === "string" ? message.taskId : undefined
  const resume = parseAgentResume(metadata.resume)
  if (taskId !== undefined && !isValidTaskId(taskId))
    return { error: { code: A2A_ERROR_CODES.invalidParams, message: "invalid_task_id" } }
  // A message that names a task must carry the continuation: the runtime keeps state token-only,
  // so there is nothing to continue from without it.
  if (taskId !== undefined && resume === undefined)
    return { error: { code: A2A_ERROR_CODES.invalidParams, message: "resume_metadata_required" } }
  if (resume !== undefined && taskId === undefined)
    return { error: { code: A2A_ERROR_CODES.invalidParams, message: "task_id_required" } }
  return {
    turnId: taskId ?? crypto.randomUUID(),
    input: Object.hasOwn(metadata, "input") ? metadata.input : firstTextPart(message.parts),
    resume,
  }
}

function isValidTaskId(value: unknown): value is string {
  return typeof value === "string" && TURN_ID_PATTERN.test(value)
}

function firstTextPart(parts: unknown): unknown {
  if (!Array.isArray(parts)) return undefined
  for (const part of parts) {
    const record = asRecord(part)
    if (record !== undefined && typeof record.text === "string") return record.text
  }
  return undefined
}

function streamingResponse(
  id: RpcId,
  turnId: string,
  start: RunStart,
  maxOutputBytes: number,
): Response {
  const stream = createAgentEvidenceStream()
  // A client that disconnects cancels the body; the run is told through its signal.
  const cancelled = new AbortController()
  let clientGone = false
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      clientGone = true
      cancelled.abort()
      stream.complete()
    },
    async start(controller) {
      let emittedBytes = 0
      const send = (payload: unknown): void => {
        const remainingBytes = maxOutputBytes - emittedBytes
        const jsonBudget = remainingBytes - 8 // `data: ` + `\n\n`
        if (jsonBudget < 0) throw new JsonByteLimitError()
        const serialized = boundedJsonText(payload, jsonBudget)
        if (serialized === undefined)
          throw new TypeError("A2A SSE payload has no JSON representation")
        const frame = FRAME_ENCODER.encode(`data: ${serialized.text}\n\n`)
        if (frame.byteLength > maxOutputBytes || emittedBytes > maxOutputBytes - frame.byteLength)
          throw new JsonByteLimitError()
        emittedBytes += frame.byteLength
        controller.enqueue(frame)
      }
      const run = start(stream, cancelled.signal)
      // The evidence stream must terminate whether the run resolves or throws, or the `for await`
      // below would hang; the run result (or the error) is still reported in-band after it drains.
      run
        .then(
          () => {},
          () => {},
        )
        .finally(() => stream.complete())
      try {
        for await (const evidence of stream) {
          send(
            rpcResult(id, {
              statusUpdate: {
                taskId: turnId,
                contextId: turnId,
                status: { state: "TASK_STATE_WORKING" satisfies A2ATaskState },
                final: false,
                metadata: { evidence },
              },
            }),
          )
        }
        const result = await run
        if (result.status === "completed" && result.error === undefined) {
          send(
            rpcResult(id, {
              artifactUpdate: {
                taskId: turnId,
                contextId: turnId,
                artifact: outputArtifact(turnId, result.output, maxOutputBytes),
                lastChunk: true,
              },
            }),
          )
        }
        const task = projectTask(turnId, result, maxOutputBytes)
        const statusUpdate: Record<string, unknown> = {
          taskId: turnId,
          contextId: turnId,
          status: task.status,
          final: true,
        }
        if (task.metadata !== undefined) statusUpdate.metadata = task.metadata
        send(rpcResult(id, { statusUpdate }))
      } catch (error) {
        // Nothing past the output budget reaches the client, so the run stops as on a disconnect
        // rather than spending model calls nobody reads.
        if (error instanceof JsonByteLimitError) {
          cancelled.abort()
          stream.complete()
        }
        try {
          send(
            rpcError(
              id,
              A2A_ERROR_CODES.internalError,
              error instanceof JsonByteLimitError ? "output_limit" : "run_failed",
            ),
          )
        } catch {
          // The output budget itself may be exhausted; the stream still closes below.
        }
      } finally {
        // Already closed for us when the client cancelled the body.
        if (!clientGone) controller.close()
      }
    },
  })
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  })
}

interface ProjectedTask {
  readonly id: string
  readonly contextId: string
  readonly status: { readonly state: A2ATaskState; readonly message?: unknown }
  readonly artifacts?: readonly unknown[]
  readonly metadata?: Record<string, unknown>
}

/** Project a run result onto the A2A task shape. Evidence is token-only by design, so it passes through. */
function projectTask(
  turnId: string,
  result: AgentRunResult<unknown>,
  maxOutputBytes: number,
): ProjectedTask {
  const base = { id: turnId, contextId: turnId }
  if (result.status === "completed") {
    if (result.error !== undefined) {
      return {
        ...base,
        status: { state: "TASK_STATE_FAILED" },
        metadata: { evidence: result.evidence, error: result.error },
      }
    }
    return {
      ...base,
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [outputArtifact(turnId, result.output, maxOutputBytes)],
      metadata: { evidence: result.evidence },
    }
  }
  if (result.status === "suspended") {
    const state: A2ATaskState =
      result.reason === "cancelled" ? "TASK_STATE_CANCELED" : "TASK_STATE_INPUT_REQUIRED"
    return {
      ...base,
      status: {
        state,
        message: {
          messageId: `${turnId}:pending`,
          taskId: turnId,
          role: "ROLE_AGENT",
          parts: [],
          metadata: { reason: result.reason, continuation: result.pending },
        },
      },
      metadata: { evidence: result.evidence },
    }
  }
  // `continue` never escapes the run loop; project it defensively as still-working.
  return {
    ...base,
    status: { state: "TASK_STATE_WORKING" },
    metadata: { evidence: result.evidence },
  }
}

/** Project stored turn state (GetTask). Stored state cannot distinguish a failed completion. */
function projectStoredTask(state: AgentTurnState): ProjectedTask {
  const taskState: A2ATaskState =
    state.status === "completed"
      ? "TASK_STATE_COMPLETED"
      : state.status === "suspended"
        ? "TASK_STATE_INPUT_REQUIRED"
        : "TASK_STATE_WORKING"
  const metadata: Record<string, unknown> = { evidence: state.evidence }
  if (state.pending !== undefined) metadata.continuation = state.pending
  return {
    id: state.turnId,
    contextId: state.turnId,
    status: { state: taskState },
    metadata,
  }
}

function outputArtifact(
  turnId: string,
  output: unknown,
  maxOutputBytes: number,
): Record<string, unknown> {
  return {
    artifactId: `${turnId}:output`,
    name: "output",
    parts: [
      typeof output === "string"
        ? { text: output }
        : { text: boundedJsonText(output, maxOutputBytes)?.text },
    ],
  }
}

function rpcResult(id: RpcId, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result }
}

function rpcError(id: RpcId | null, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } }
}

function rpcResultResponse(id: RpcId, result: unknown, maxOutputBytes: number): Response {
  return jsonResponse(200, rpcResult(id, result), id, maxOutputBytes)
}

function rpcErrorResponse(id: RpcId | null, code: number, message: string): Response {
  return jsonResponse(200, rpcError(id, code, message), id)
}

function asRpcId(value: unknown): RpcId | undefined {
  if (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    !hasControlCharacters(value)
  )
    return value
  if (typeof value === "number" && Number.isFinite(value)) return value
  return undefined
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: non-null non-array object check above guarantees a record shape
  return value as Record<string, unknown>
}

/** With `rpcId`, the body is a JSON-RPC reply, and one that cannot be sent becomes an error for it. */
function jsonResponse(
  status: number,
  body: unknown,
  rpcId?: RpcId | null,
  maxOutputBytes = MAX_OUTPUT_BYTES,
): Response {
  let serialized: string | undefined
  let failure: string | undefined
  try {
    serialized = boundedJsonText(body, maxOutputBytes)?.text
    if (serialized === undefined) failure = "response_serialization_failed"
  } catch (error) {
    failure =
      error instanceof JsonByteLimitError
        ? rpcId === undefined
          ? "response_too_large"
          : "output_limit"
        : "response_serialization_failed"
  }
  if (failure !== undefined) {
    if (rpcId === undefined) {
      serialized = JSON.stringify({ error: failure })
      status = 500
    } else serialized = JSON.stringify(rpcError(rpcId, A2A_ERROR_CODES.internalError, failure))
  }
  return new Response(serialized, {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

function assertOutputLimit(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1024 || value > MAX_OUTPUT_BYTES)
    throw new RangeError(`A2A maxOutputBytes must be between 1024 and ${MAX_OUTPUT_BYTES}`)
}

/** The framing lane refuses unparseable or proto-poisoned JSON as a plain 400; JSON-RPC calls it -32700. */
function isInvalidJson(rejection: Response | ResponseResult): boolean {
  if (rejection instanceof Response || rejection.plain?.status !== 400) return false
  return asRecord(rejection.plain.body)?.error === "invalid_json"
}

function render(response: Response | ResponseResult): Response {
  return response instanceof Response ? response : toResponse(response, EMPTY_RESPONSE_CONTROLS)
}
