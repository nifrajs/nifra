import {
  CAUSALITY_EXECUTION_HEADER,
  CAUSALITY_KIND_HEADER,
  CAUSALITY_NODE_HEADER,
  CAUSALITY_TRACE_HEADER,
  identity,
  normalizeRecord,
  onlyKeys,
  recordOf,
  ref,
  trace,
  withTrace,
} from "./graph.ts"
import type {
  CausalityContext,
  CausalityParent,
  CausalityParseResult,
  CausalityRecordParseResult,
  CausalityTrace,
} from "./types.ts"

function completeTrace(
  value: Readonly<Record<string, unknown>>,
): value is Readonly<Record<string, unknown>> & CausalityTrace {
  return typeof value.traceId === "string" && typeof value.spanId === "string"
}
const CONTEXT_FIELDS: ReadonlySet<string> = new Set(["executionId", "current", "trace"])

const REF_FIELDS: ReadonlySet<string> = new Set(["kind", "id"])

const TRACE_FIELDS: ReadonlySet<string> = new Set(["traceId", "spanId"])

const RECORD_FIELDS: ReadonlySet<string> = new Set(["executionId", "node", "parents"])

const NODE_FIELDS: ReadonlySet<string> = new Set(["kind", "id", "at", "trace"])

const PARENT_FIELDS: ReadonlySet<string> = new Set(["kind", "id", "relation"])

/** Parse an untrusted durable graph record. Unknown fields fail closed at every nesting level. */
export function parseCausalityRecord(input: unknown): CausalityRecordParseResult {
  const value = recordOf(input)
  if (value === undefined) return { success: false, reason: "invalid" }
  if (!onlyKeys(value, RECORD_FIELDS)) return { success: false, reason: "unknown-field" }
  const node = recordOf(value.node)
  if (node === undefined || !Array.isArray(value.parents)) {
    return { success: false, reason: "incomplete" }
  }
  if (!onlyKeys(node, NODE_FIELDS)) return { success: false, reason: "unknown-field" }
  const nodeTrace =
    value.node !== undefined && node.trace !== undefined ? recordOf(node.trace) : undefined
  if (node.trace !== undefined && nodeTrace === undefined) {
    return { success: false, reason: "invalid" }
  }
  if (nodeTrace !== undefined && !onlyKeys(nodeTrace, TRACE_FIELDS)) {
    return { success: false, reason: "unknown-field" }
  }
  const parents: CausalityParent[] = []
  for (const rawParent of value.parents) {
    const parent = recordOf(rawParent)
    if (parent === undefined) return { success: false, reason: "invalid" }
    if (!onlyKeys(parent, PARENT_FIELDS)) return { success: false, reason: "unknown-field" }
    if (
      typeof parent.kind !== "string" ||
      typeof parent.id !== "string" ||
      typeof parent.relation !== "string"
    ) {
      return { success: false, reason: "incomplete" }
    }
    parents.push({ kind: parent.kind, id: parent.id, relation: parent.relation })
  }
  if (
    typeof value.executionId !== "string" ||
    typeof node.kind !== "string" ||
    typeof node.id !== "string" ||
    typeof node.at !== "number" ||
    (nodeTrace !== undefined && !completeTrace(nodeTrace))
  ) {
    return { success: false, reason: "incomplete" }
  }
  try {
    return {
      success: true,
      record: normalizeRecord({
        executionId: value.executionId,
        node: withTrace({ kind: node.kind, id: node.id, at: node.at }, nodeTrace),
        parents,
      }),
    }
  } catch {
    return { success: false, reason: "invalid" }
  }
}

/** Parse an untrusted JSON causality context. Unknown fields fail closed so payloads cannot hitchhike. */
export function parseCausalityContext(input: unknown): CausalityParseResult {
  const value = recordOf(input)
  if (value === undefined) return { success: false, reason: "invalid" }
  if (!onlyKeys(value, CONTEXT_FIELDS)) return { success: false, reason: "unknown-field" }
  const current = recordOf(value.current)
  if (current === undefined) return { success: false, reason: "incomplete" }
  if (!onlyKeys(current, REF_FIELDS)) return { success: false, reason: "unknown-field" }
  const rawTrace = value.trace === undefined ? undefined : recordOf(value.trace)
  if (value.trace !== undefined && rawTrace === undefined) {
    return { success: false, reason: "invalid" }
  }
  if (rawTrace !== undefined && !onlyKeys(rawTrace, TRACE_FIELDS)) {
    return { success: false, reason: "unknown-field" }
  }
  if (
    typeof value.executionId !== "string" ||
    typeof current.kind !== "string" ||
    typeof current.id !== "string" ||
    (rawTrace !== undefined && !completeTrace(rawTrace))
  ) {
    return { success: false, reason: "incomplete" }
  }
  try {
    const context = Object.freeze(
      withTrace(
        {
          executionId: identity(value.executionId, "executionId"),
          current: ref(current.kind, current.id),
        },
        trace(rawTrace),
      ),
    )
    return { success: true, context }
  } catch {
    return { success: false, reason: "invalid" }
  }
}

/** Serialize the propagation context into bounded HTTP headers. */
export function causalityHeaders(context: CausalityContext): Readonly<Record<string, string>> {
  const parsed = parseCausalityContext(context)
  if (!parsed.success) throw new TypeError(`causality: invalid context (${parsed.reason})`)
  const fields: Record<string, string> = {
    [CAUSALITY_EXECUTION_HEADER]: parsed.context.executionId,
    [CAUSALITY_KIND_HEADER]: parsed.context.current.kind,
    [CAUSALITY_NODE_HEADER]: parsed.context.current.id,
  }
  const span = parsed.context.trace
  if (span !== undefined) fields[CAUSALITY_TRACE_HEADER] = `${span.traceId}-${span.spanId}`
  return Object.freeze(fields)
}

/** Parse the public header convention without ever throwing on hostile input. */
export function readCausalityHeaders(headers: Headers): CausalityParseResult {
  const executionId = headers.get(CAUSALITY_EXECUTION_HEADER)
  const nodeKind = headers.get(CAUSALITY_KIND_HEADER)
  const nodeId = headers.get(CAUSALITY_NODE_HEADER)
  const encodedTrace = headers.get(CAUSALITY_TRACE_HEADER)
  if (executionId === null && nodeKind === null && nodeId === null && encodedTrace === null) {
    return { success: false, reason: "missing" }
  }
  if (executionId === null || nodeKind === null || nodeId === null) {
    return { success: false, reason: "incomplete" }
  }
  let decodedTrace: CausalityTrace | undefined
  if (encodedTrace !== null) {
    const match = /^([0-9a-f]{32})-([0-9a-f]{16})$/.exec(encodedTrace)
    if (match === null) return { success: false, reason: "invalid" }
    decodedTrace = { traceId: match[1]!, spanId: match[2]! }
  }
  return parseCausalityContext(
    withTrace({ executionId, current: { kind: nodeKind, id: nodeId } }, decodedTrace),
  )
}
