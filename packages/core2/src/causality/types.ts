/** A node category such as `request`, `command`, `event`, `workflow`, `projection`, or `repair`. */
export type CausalityKind = string

/** A bounded identity within one execution graph. */
export interface CausalityRef {
  readonly kind: CausalityKind
  readonly id: string
}

/** Optional OpenTelemetry anchor for the nearest observed ancestor. */
export interface CausalityTrace {
  readonly traceId: string
  readonly spanId: string
}

/** The propagation shape carried across commands/events/jobs. */
export interface CausalityContext {
  readonly executionId: string
  readonly current: CausalityRef
  /** Nearest observed ancestor; downstream observations can attach a real OTel span link to it. */
  readonly trace?: CausalityTrace
}

/** One immediate parent edge. Relation is a bounded token (`caused`, `emitted`, `projected`, …). */
export interface CausalityParent extends CausalityRef {
  readonly relation: string
}

/** One append-only graph record. It intentionally has no payload or metadata field. */
export interface CausalityRecord {
  readonly executionId: string
  readonly node: CausalityRef & {
    readonly at: number
    /** Present only when this node itself opened an observation. */
    readonly trace?: CausalityTrace
  }
  readonly parents: readonly CausalityParent[]
}

/** A propagation context plus the graph record a durable adapter should append. */
export interface CausalityStep {
  readonly context: CausalityContext
  readonly record: CausalityRecord
}

/** Append execution graph records within an optional transaction. */
export interface CausalityRecorder<Tx = unknown> {
  /** Idempotently append one node and its immediate incoming edges. */
  record(record: CausalityRecord, tx?: Tx): Promise<"inserted" | "duplicate">
}

/** A record with its position in the execution timeline. */
export interface CausalityTimelineItem {
  readonly cursor: string
  readonly record: CausalityRecord
}

/** A bounded set of records and an optional continuation cursor. */
export interface CausalityTimelinePage {
  readonly items: readonly CausalityTimelineItem[]
  readonly nextCursor?: string
}

/** Read the history of a recorded execution. */
export interface CausalityReader {
  timeline(
    executionId: string,
    options?: { readonly after?: string; readonly limit?: number },
  ): Promise<CausalityTimelinePage>
}

/** Combined read and write contract for execution graphs. */
export type CausalityGraphStore<Tx = unknown> = CausalityRecorder<Tx> & CausalityReader

/** Two incompatible records claim the same node identity. */
export class CausalityConflictError extends Error {
  constructor(
    readonly executionId: string,
    readonly node: CausalityRef,
  ) {
    super(`causality conflict: ${node.kind}:${node.id} changed inside execution ${executionId}`)
    this.name = "CausalityConflictError"
  }
}

/** The graph cannot accept another record within its configured capacity. */
export class CausalityCapacityError extends Error {
  constructor(readonly maxRecords: number) {
    super(`causality store capacity exceeded (${maxRecords} records)`)
    this.name = "CausalityCapacityError"
  }
}

/** Identify a new execution and its optional trace anchor. */
export interface StartCausalityOptions {
  /** Stable graph identity. Generate once at the ingress boundary, then propagate it. */
  readonly executionId: string
  /** Epoch milliseconds. Injectable for deterministic tests. Default `Date.now()`. */
  readonly at?: number
  /** Observation opened for this exact node. */
  readonly trace?: CausalityTrace
}

/** Describe the relationship and timing of a subsequent node. */
export interface ContinueCausalityOptions {
  /** Edge relation. Default `caused`. */
  readonly relation?: string
  /** Epoch milliseconds. Injectable for deterministic tests. Default `Date.now()`. */
  readonly at?: number
  /** A new observation opened for this exact node; otherwise the nearest anchor is propagated. */
  readonly trace?: CausalityTrace
}

/** A validated context or the reason propagation failed. */
export type CausalityParseResult =
  | { readonly success: true; readonly context: CausalityContext }
  | {
      readonly success: false
      readonly reason: "missing" | "incomplete" | "invalid" | "unknown-field"
    }

/** A validated graph record or the reason it was refused. */
export type CausalityRecordParseResult =
  | { readonly success: true; readonly record: CausalityRecord }
  | {
      readonly success: false
      readonly reason: "incomplete" | "invalid" | "unknown-field"
    }
