import { isRecord } from "../internal/record.ts"
import type {
  CausalityContext,
  CausalityKind,
  CausalityParent,
  CausalityRecord,
  CausalityRef,
  CausalityStep,
  CausalityTrace,
  ContinueCausalityOptions,
  StartCausalityOptions,
} from "./types.ts"

/** Header carrying the execution identifier. */
export const CAUSALITY_EXECUTION_HEADER = "x-nifra-execution-id"

/** Header carrying the current node category. */
export const CAUSALITY_KIND_HEADER = "x-nifra-causality-kind"

/** Header carrying the current node identifier. */
export const CAUSALITY_NODE_HEADER = "x-nifra-causality-id"

/** Header carrying the optional trace and span identifiers. */
export const CAUSALITY_TRACE_HEADER = "x-nifra-causality-trace"

const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

const KIND = /^[a-z][a-z0-9._-]{0,63}$/

const RELATION = /^[a-z][a-z0-9._-]{0,63}$/

const TRACE_ID = /^[0-9a-f]{32}$/

const SPAN_ID = /^[0-9a-f]{16}$/

const MAX_PARENTS = 16

/** Page size for an unqualified timeline read. */
export const DEFAULT_TIMELINE_LIMIT = 100

/** Largest supported timeline page. */
export const MAX_TIMELINE_LIMIT = 500

/** Validate a bounded execution or node identifier. */
export function identity(value: string, label: string): string {
  if (!IDENTITY.test(value)) {
    throw new TypeError(`causality: ${label} must be a bounded identity token`)
  }
  return value
}

/** Validate a node category. */
export function kind(value: string): string {
  if (!KIND.test(value)) throw new TypeError("causality: kind must be a bounded lowercase token")
  return value
}

/** Validate the label on a parent edge. */
export function relation(value: string): string {
  if (!RELATION.test(value)) {
    throw new TypeError("causality: relation must be a bounded lowercase token")
  }
  return value
}

function timestamp(value: number | undefined): number {
  const at = value ?? Date.now()
  if (!Number.isSafeInteger(at) || at < 0) {
    throw new TypeError("causality: at must be a non-negative safe-integer epoch millisecond")
  }
  return at
}

/** Validate and freeze an optional trace anchor. */
export function trace(value: CausalityTrace | undefined): CausalityTrace | undefined {
  if (value === undefined) return undefined
  if (!TRACE_ID.test(value.traceId) || !SPAN_ID.test(value.spanId)) {
    throw new TypeError("causality: trace must contain lowercase W3C trace/span ids")
  }
  return Object.freeze({ traceId: value.traceId, spanId: value.spanId })
}

/** Construct an immutable node reference. */
export function ref(nodeKind: string, id: string): CausalityRef {
  return Object.freeze({ kind: kind(nodeKind), id: identity(id, "node id") })
}

/** Narrow an untrusted record before reading fields. */
export function recordOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return isRecord(value) ? value : undefined
}

/** Reject fields outside the declared propagation format. */
export function onlyKeys(
  value: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
): boolean {
  return Object.keys(value).every((key) => allowed.has(key))
}

/** Omit absent trace fields from the serialized graph. */
export function withTrace<T extends object>(
  value: T,
  span: CausalityTrace | undefined,
): T & { readonly trace?: CausalityTrace } {
  return span === undefined ? value : Object.assign(value, { trace: span })
}

function buildStep(
  executionId: string,
  current: CausalityRef,
  parents: readonly CausalityParent[],
  at: number,
  nodeTrace: CausalityTrace | undefined,
  propagatedTrace: CausalityTrace | undefined,
): CausalityStep {
  const node = Object.freeze(withTrace({ ...current, at }, nodeTrace))
  const frozenParents = Object.freeze([...parents])
  const context = Object.freeze(withTrace({ executionId, current }, propagatedTrace))
  const record = Object.freeze({ executionId, node, parents: frozenParents })
  return Object.freeze({ context, record })
}

/** Validate and freeze a graph record and its parent references. */
export function normalizeRecord(input: CausalityRecord): CausalityRecord {
  const executionId = identity(input.executionId, "executionId")
  if (input.parents.length > MAX_PARENTS) {
    throw new RangeError(`causality: a record cannot have more than ${MAX_PARENTS} parents`)
  }
  const current = ref(input.node.kind, input.node.id)
  const nodeTrace = trace(input.node.trace)
  const parents = input.parents.map((parent) =>
    Object.freeze({
      ...ref(parent.kind, parent.id),
      relation: relation(parent.relation),
    }),
  )
  return Object.freeze({
    executionId,
    node: Object.freeze(withTrace({ ...current, at: timestamp(input.node.at) }, nodeTrace)),
    parents: Object.freeze(parents),
  })
}

/** Start a root execution node at an ingress boundary. */
export function startCausality(
  nodeKind: CausalityKind,
  id: string,
  options: StartCausalityOptions,
): CausalityStep {
  const executionId = identity(options.executionId, "executionId")
  const current = ref(nodeKind, id)
  const nodeTrace = trace(options.trace)
  return buildStep(executionId, current, [], timestamp(options.at), nodeTrace, nodeTrace)
}

/** Continue one execution from a single immediate parent. */
export function continueCausality(
  parent: CausalityContext,
  nodeKind: CausalityKind,
  id: string,
  options: ContinueCausalityOptions = {},
): CausalityStep {
  return joinCausality([parent], nodeKind, id, options)
}

/** Join several immediate parents. Cross-execution joins fail closed. */
export function joinCausality(
  parents: readonly CausalityContext[],
  nodeKind: CausalityKind,
  id: string,
  options: ContinueCausalityOptions = {},
): CausalityStep {
  if (parents.length === 0 || parents.length > MAX_PARENTS) {
    throw new RangeError(`causality: parents must contain 1 to ${MAX_PARENTS} contexts`)
  }
  const executionId = identity(parents[0]?.executionId ?? "", "executionId")
  if (parents.some((parent) => parent.executionId !== executionId)) {
    throw new Error("causality: joined parents must belong to the same execution")
  }
  const edgeRelation = relation(options.relation ?? "caused")
  const seen = new Set<string>()
  const incoming: CausalityParent[] = []
  for (const parent of parents) {
    const parentRef = ref(parent.current.kind, parent.current.id)
    const key = `${parentRef.kind}\n${parentRef.id}`
    if (seen.has(key)) continue
    seen.add(key)
    incoming.push(Object.freeze({ ...parentRef, relation: edgeRelation }))
  }
  const current = ref(nodeKind, id)
  const nodeTrace = trace(options.trace)
  const propagatedTrace = nodeTrace ?? parents.find((parent) => parent.trace !== undefined)?.trace
  return buildStep(
    executionId,
    current,
    incoming,
    timestamp(options.at),
    nodeTrace,
    propagatedTrace,
  )
}
