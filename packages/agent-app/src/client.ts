/**
 * The Agent App client: a presentation-safe façade over an agent host.
 *
 * It negotiates the feature set with the host on session creation, drives turns as an ordered,
 * deduplicated stream of content-free {@link AgentEventView}s, resumes a persisted log by cursor with
 * gap detection, and resolves approvals and handoffs. Everything it returns upward is a view model -
 * identifiers, statuses, counters, opaque references - so an untyped browser app built on this client
 * can never touch prompt text, tool payloads, model output, or filesystem paths. Host-specific surfaces
 * beyond the negotiated contract are reachable through the raw {@link AgentAppClient.command} escape
 * hatch, which still returns a bounded {@link CommandOutcome} and never leaks the caller credential.
 */

import {
  type AgentSessionSnapshot,
  type BoundaryCommand,
  type DecisionCoordinate,
  negotiateFeatures,
  parseHandoffSnapshot,
  parseRunSnapshot,
} from "@nifrajs/agent-protocol"
import { isRecord } from "./internal/record.ts"
import {
  type AgentTransport,
  AgentTransportError,
  type AgentTransportRequest,
  type CommandOutcome,
} from "./transport.ts"
import {
  type AgentEventView,
  type HandoffView,
  OrderedEventBuffer,
  type RunView,
  type SessionView,
  toEventView,
  toHandoffView,
  toRunView,
  toSessionView,
} from "./view-models.ts"

/** Interaction features the client knows how to drive. A host grants the subset it supports. */
export const AGENT_APP_FEATURES = [
  "approvals",
  "checkpoint",
  "fork",
  "handoff",
  "inbox",
  "reload",
  "resume",
  "run-studio",
  "workflows",
] as const

export class AgentAppError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AgentAppError"
  }
}

export interface AgentAppClientOptions {
  /** Features the client will request at negotiation. Defaults to {@link AGENT_APP_FEATURES}. */
  readonly features?: readonly string[]
  /** Bound on out-of-order live events held before a gap is skipped. Forwarded to the event buffer. */
  readonly maxPending?: number
  /**
   * Times {@link AgentAppClient.send} re-attaches with `turn.attach` after its stream breaks mid-turn,
   * counted since the last attach that delivered a new event. Default 3; 0 turns resuming off.
   */
  readonly resumeAttempts?: number
  /** Wait before each re-attach. Default 250 ms. */
  readonly resumeDelayMs?: number
}

export interface CreateSessionInput {
  readonly cwd?: string
  readonly backend?: string
  readonly capabilities?: readonly string[]
  readonly sessionId?: string
}

export interface ResumeInput {
  /** Last delivered seq. Omit or pass `-1` to replay the whole retained window. */
  readonly cursor?: number
  readonly limit?: number
}

/** One persisted log record reduced to ordering and a type label - never its payload. */
export interface ReplayEntryView {
  readonly seq: number
  readonly at: number
  readonly type: string
}

export type ReplayResult =
  | {
      readonly status: "ok"
      readonly nextCursor: number
      readonly entries: readonly ReplayEntryView[]
      readonly session?: SessionView
    }
  | {
      readonly status: "resync_required"
      readonly reason: string
      readonly earliest: number
      readonly latest: number
    }

export interface PendingApprovalView {
  readonly approvalId: string
  readonly action: string
  readonly capability: string
  readonly turnId?: string
}

export interface ResolveHandoffInput {
  readonly runId: string
  readonly nodeId: string
  readonly accept: boolean
  readonly reason?: string
}

/**
 * One pending decision boundary in the inbox, projected to structural coordinates and a state only.
 * It never carries a prompt, a free-text reason, tool data, model output, a diagnostic, or an
 * artifact - just enough identity for the UI to address the exact boundary a decision resolves.
 */
export interface BoundaryItemView {
  readonly kind: "approval" | "handoff"
  readonly requestId: string
  readonly runId: string
  readonly nodeId: string
  readonly capability: string
  readonly vector: number
  readonly expiresAt: number
  readonly state: string
  /** Opaque owner role once a handoff is assigned. */
  readonly to?: string
}

/** The bounded outcome of a boundary decision: the resulting item, or a content-free refusal code. */
export type BoundaryDecisionResult =
  | { readonly ok: true; readonly item: BoundaryItemView }
  | { readonly ok: false; readonly code: string }

export class AgentAppClient {
  private readonly transport: AgentTransport
  private readonly requested: readonly string[]
  private readonly maxPending: number | undefined
  private readonly resumeAttempts: number
  private readonly resumeDelayMs: number
  private currentSession: SessionView | undefined
  private granted = new Set<string>()

  constructor(transport: AgentTransport, options?: AgentAppClientOptions) {
    this.transport = transport
    this.requested = options?.features ?? AGENT_APP_FEATURES
    this.maxPending = options?.maxPending
    this.resumeAttempts = options?.resumeAttempts ?? 3
    this.resumeDelayMs = options?.resumeDelayMs ?? 250
    if (!Number.isSafeInteger(this.resumeAttempts) || this.resumeAttempts < 0)
      throw new RangeError("AgentAppClient: resumeAttempts must be a non-negative integer")
    if (!Number.isSafeInteger(this.resumeDelayMs) || this.resumeDelayMs < 0)
      throw new RangeError("AgentAppClient: resumeDelayMs must be a non-negative integer")
  }

  /** The current session view, or `undefined` before {@link createSession}/{@link resume}. */
  get session(): SessionView | undefined {
    return this.currentSession
  }

  /** Features the host granted at negotiation. */
  get features(): readonly string[] {
    return [...this.granted]
  }

  supports(feature: string): boolean {
    return this.granted.has(feature)
  }

  requireFeature(feature: string): void {
    if (!this.granted.has(feature))
      throw new AgentAppError(`host did not grant the "${feature}" feature`)
  }

  /** Open a session and negotiate the feature set against the host's advertised capabilities. */
  async createSession(input: CreateSessionInput = {}): Promise<SessionView> {
    const outcome = await this.transport.command<unknown>({
      method: "session.create",
      params: input,
    })
    const snapshot = this.expectSnapshot(outcome, "session.create")
    return this.adoptSnapshot(snapshot)
  }

  /**
   * Stream a turn as ordered, deduplicated view models. The underlying transport receives the host's
   * full event stream, but every value yielded here is content-free.
   *
   * The host numbers events per session, and other clients can share the session, so the turn starts
   * at its first event: seqs between the last one this client saw and that event belong to other
   * clients' turns. Events still held behind a gap when the stream ends are released in order.
   *
   * When the connection breaks mid-turn, the client follows the turn again with `turn.attach` from the
   * last seq it delivered in order, so the views go on without a gap or a repeat. A host that cannot (it keeps
   * no turns, or no longer holds those events) refuses, and the break is thrown as before.
   */
  async *send(message: string, options?: { signal?: AbortSignal }): AsyncIterable<AgentEventView> {
    if (this.currentSession === undefined)
      throw new AgentAppError("createSession must be called before send")
    const cursor = this.currentSession.lastSeq
    const signal = options?.signal
    let buffer: OrderedEventBuffer | undefined
    const advance = (view: AgentEventView): AgentEventView => {
      // The next turn's buffer starts after this one.
      if (this.currentSession !== undefined && view.seq > this.currentSession.lastSeq)
        this.currentSession = Object.freeze({ ...this.currentSession, lastSeq: view.seq })
      return view
    }
    let request = streamRequest("turn.send", { message }, signal)
    let lastSeq: number | undefined
    let attempts = 0
    let broken: unknown
    for (;;) {
      try {
        for await (const event of this.transport.stream(request)) {
          if (lastSeq === undefined || event.seq > lastSeq) {
            lastSeq = event.seq
            attempts = 0
          }
          const view = toEventView(event)
          if (buffer === undefined) {
            const bufferOptions: { from: number; maxPending?: number } = {
              from: Math.max(cursor, view.seq - 1),
            }
            if (this.maxPending !== undefined) bufferOptions.maxPending = this.maxPending
            buffer = new OrderedEventBuffer(bufferOptions)
          }
          for (const ready of buffer.offer(view)) yield advance(ready)
        }
        break
      } catch (error) {
        // A refusal carries a status; only a connection that broke is worth attaching again.
        const transport = error instanceof AgentTransportError
        if (transport && error.status !== undefined && request.method === "turn.attach")
          throw broken
        if (
          !transport ||
          error.status !== undefined ||
          lastSeq === undefined ||
          signal?.aborted === true ||
          attempts >= this.resumeAttempts
        )
          throw error
        broken = error
      }
      attempts += 1
      if (this.resumeDelayMs > 0)
        await new Promise((resolve) => setTimeout(resolve, this.resumeDelayMs))
      // From the last seq delivered in order, not the highest received: an event that arrived early
      // waits behind a gap, and attaching past it would skip the gap for good. What is replayed
      // twice the buffer drops.
      const expected = buffer?.expected
      const afterSeq = expected === undefined ? lastSeq : Math.min(lastSeq, expected - 1)
      request = streamRequest("turn.attach", { afterSeq }, signal)
    }
    for (const ready of buffer?.flush() ?? []) yield advance(ready)
  }

  /** Resume a persisted log by cursor. A cursor whose next record was evicted asks for a resync. */
  async resume(input: ResumeInput = {}): Promise<ReplayResult> {
    this.requireFeature("resume")
    const params: Record<string, number> = { cursor: input.cursor ?? -1 }
    if (input.limit !== undefined) params.limit = input.limit
    const outcome = await this.transport.command<unknown>({ method: "session.events", params })
    if (!outcome.ok) throw commandError("session.events", outcome)
    return this.decodeResume(outcome.value)
  }

  /** List approvals awaiting a decision, projected to their identifiers only. */
  async listApprovals(): Promise<readonly PendingApprovalView[]> {
    this.requireFeature("approvals")
    const outcome = await this.transport.command<unknown>({ method: "approval.list" })
    if (!outcome.ok) throw commandError("approval.list", outcome)
    const pending = isRecord(outcome.value) ? outcome.value.pending : undefined
    if (!Array.isArray(pending)) return []
    const views: PendingApprovalView[] = []
    for (const item of pending) {
      if (!isRecord(item)) continue
      const { action, capability, turnId } = item
      // A host older than the `approvalId` field names the approval `id`.
      const approvalId = item.approvalId ?? item.id
      if (
        typeof approvalId !== "string" ||
        typeof action !== "string" ||
        typeof capability !== "string"
      )
        continue
      const approval: {
        approvalId: string
        action: string
        capability: string
        turnId?: string
      } = { approvalId, action, capability }
      if (typeof turnId === "string") approval.turnId = turnId
      views.push(Object.freeze(approval))
    }
    return views
  }

  /** Approve or decline a pending approval. Returns the host's recorded decision. */
  async resolveApproval(approvalId: string, approved: boolean, reason?: string): Promise<boolean> {
    this.requireFeature("approvals")
    const params: { approvalId: string; approved: boolean; reason?: string } = {
      approvalId,
      approved,
    }
    if (reason !== undefined) params.reason = reason
    const outcome = await this.transport.command<unknown>({
      method: "approval.resolve",
      params,
    })
    if (!outcome.ok) throw commandError("approval.resolve", outcome)
    return isRecord(outcome.value) && outcome.value.approved === true
  }

  /** Accept or decline a handoff. Returns the resulting handoff view when the host reports one. */
  async resolveHandoff(input: ResolveHandoffInput): Promise<HandoffView | undefined> {
    this.requireFeature("handoff")
    const params: { runId: string; nodeId: string; accept: boolean; reason?: string } = {
      runId: input.runId,
      nodeId: input.nodeId,
      accept: input.accept,
    }
    if (input.reason !== undefined) params.reason = input.reason
    const outcome = await this.transport.command<unknown>({
      method: "handoff.resolve",
      params,
    })
    if (!outcome.ok) throw commandError("handoff.resolve", outcome)
    if (!isRecord(outcome.value) || outcome.value.handoff === undefined) return undefined
    return toHandoffView(parseHandoffSnapshot(outcome.value.handoff))
  }

  /**
   * List every pending decision boundary (approvals and handoffs) as content-free item views. Gated
   * on the negotiated `inbox` feature.
   */
  async listBoundaries(): Promise<readonly BoundaryItemView[]> {
    this.requireFeature("inbox")
    const outcome = await this.transport.command<unknown>({ method: "boundary.list" })
    if (!outcome.ok) throw commandError("boundary.list", outcome)
    const items = isRecord(outcome.value) ? outcome.value.items : undefined
    if (!Array.isArray(items)) return []
    const views: BoundaryItemView[] = []
    for (const item of items) {
      const view = toBoundaryItemView(item)
      if (view !== undefined) views.push(view)
    }
    return Object.freeze(views)
  }

  /** Inspect one boundary by request id, projected to a content-free item view. */
  async inspectBoundary(requestId: string): Promise<BoundaryItemView | undefined> {
    this.requireFeature("inbox")
    const outcome = await this.transport.command<unknown>({
      method: "boundary.inspect",
      params: { requestId },
    })
    if (!outcome.ok) throw commandError("boundary.inspect", outcome)
    const source =
      isRecord(outcome.value) && outcome.value.item !== undefined
        ? outcome.value.item
        : outcome.value
    return toBoundaryItemView(source)
  }

  /**
   * Drive one boundary command against its exact coordinate. Because the full {@link DecisionCoordinate}
   * (run, node, capability, request id, vector, expiry) rides on every call, a decision can only ever
   * resolve the boundary it names - never a different item - and the host fails a stale or mismatched
   * coordinate closed. `assign` carries the owner role in `to`.
   */
  async decideBoundary(
    command: BoundaryCommand,
    coordinate: DecisionCoordinate,
    options?: { readonly to?: string },
  ): Promise<BoundaryDecisionResult> {
    this.requireFeature("inbox")
    const params: { coordinate: DecisionCoordinate; to?: string } = { coordinate }
    if (options?.to !== undefined) params.to = options.to
    const outcome = await this.transport.command<unknown>({
      method: `boundary.${command}`,
      params,
    })
    if (!outcome.ok) throw commandError(`boundary.${command}`, outcome)
    if (isRecord(outcome.value) && typeof outcome.value.rejected === "string")
      return { ok: false, code: outcome.value.rejected }
    const item = toBoundaryItemView(
      isRecord(outcome.value) && outcome.value.item !== undefined
        ? outcome.value.item
        : outcome.value,
    )
    if (item === undefined) return { ok: false, code: "invalid_response" }
    return { ok: true, item }
  }

  /** Fetch a run snapshot by id, projected to a content-free {@link RunView}. */
  async runSnapshot(runId: string): Promise<RunView> {
    const outcome = await this.transport.command<unknown>({
      method: "run.snapshot",
      params: { runId },
    })
    if (!outcome.ok) throw commandError("run.snapshot", outcome)
    const value =
      isRecord(outcome.value) && outcome.value.snapshot !== undefined
        ? outcome.value.snapshot
        : outcome.value
    return toRunView(parseRunSnapshot(value))
  }

  /** Cancel the active turn / stop the session. */
  async cancel(reason?: string): Promise<void> {
    const outcome = await this.transport.command<unknown>({
      method: "session.stop",
      params: reason === undefined ? {} : { reason },
    })
    if (!outcome.ok) throw commandError("session.stop", outcome)
  }

  /**
   * Escape hatch for host-specific commands outside the negotiated contract. Returns a bounded
   * {@link CommandOutcome}; the caller is responsible for keeping whatever it renders content-free.
   */
  command<T = unknown>(
    method: string,
    params?: unknown,
    signal?: AbortSignal,
  ): Promise<CommandOutcome<T>> {
    const request: { method: string; params?: unknown; signal?: AbortSignal } = { method }
    if (params !== undefined) request.params = params
    if (signal !== undefined) request.signal = signal
    return this.transport.command<T>(request)
  }

  private adoptSnapshot(snapshot: AgentSessionSnapshot): SessionView {
    const session = toSessionView(snapshot)
    this.currentSession = session
    this.granted = new Set(negotiateFeatures(snapshot.capabilities, this.requested).granted)
    return session
  }

  private expectSnapshot(outcome: CommandOutcome<unknown>, method: string): AgentSessionSnapshot {
    if (!outcome.ok) throw commandError(method, outcome)
    const value = outcome.value
    if (
      !isRecord(value) ||
      typeof value.id !== "string" ||
      typeof value.backend !== "string" ||
      typeof value.status !== "string" ||
      typeof value.createdAt !== "number" ||
      typeof value.updatedAt !== "number" ||
      typeof value.lastSeq !== "number" ||
      !Array.isArray(value.capabilities)
    )
      throw new AgentAppError(`${method} did not return a session snapshot`)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: required AgentSessionSnapshot fields validated above via typeof and Array.isArray.
    return value as AgentSessionSnapshot & Record<string, unknown>
  }

  private decodeResume(value: unknown): ReplayResult {
    if (!isRecord(value)) throw new AgentAppError("session.events returned a non-object")
    const resume = isRecord(value.resume) ? value.resume : value
    let session: SessionView | undefined
    if (isRecord(value.snapshot) && typeof value.snapshot.id === "string") {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: isRecord and string id checked above; toSessionView projects only validated scalar fields.
      session = toSessionView(value.snapshot as AgentSessionSnapshot & Record<string, unknown>)
    }
    if (resume.status === "resync_required") {
      return Object.freeze({
        status: "resync_required",
        reason: typeof resume.reason === "string" ? resume.reason : "stale_cursor",
        earliest: typeof resume.earliest === "number" ? resume.earliest : 0,
        latest: typeof resume.latest === "number" ? resume.latest : 0,
      })
    }
    const source = Array.isArray(resume.events)
      ? resume.events
      : Array.isArray(value.entries)
        ? value.entries
        : []
    const entries: ReplayEntryView[] = []
    for (const item of source) {
      if (!isRecord(item)) continue
      if (
        typeof item.seq !== "number" ||
        typeof item.at !== "number" ||
        typeof item.type !== "string"
      )
        continue
      entries.push(Object.freeze({ seq: item.seq, at: item.at, type: item.type }))
    }
    const tail = entries.at(-1)
    const nextCursor =
      typeof resume.nextCursor === "number"
        ? resume.nextCursor
        : typeof resume.cursor === "number"
          ? resume.cursor
          : (tail?.seq ?? -1)
    const result: {
      status: "ok"
      nextCursor: number
      entries: readonly ReplayEntryView[]
      session?: SessionView
    } = { status: "ok", nextCursor, entries }
    if (session !== undefined) result.session = session
    return Object.freeze(result)
  }
}

function streamRequest(
  method: string,
  params: unknown,
  signal: AbortSignal | undefined,
): AgentTransportRequest {
  return signal === undefined ? { method, params } : { method, params, signal }
}

function commandError(method: string, outcome: { status: number; error: string }): AgentAppError {
  return new AgentAppError(`${method} failed (${outcome.status}): ${outcome.error}`)
}

/** Project a raw boundary record to a content-free {@link BoundaryItemView}, or drop it if malformed. */
function toBoundaryItemView(value: unknown): BoundaryItemView | undefined {
  if (!isRecord(value)) return undefined
  const { kind, requestId, runId, nodeId, capability, vector, expiresAt, state, to } = value
  if (
    (kind !== "approval" && kind !== "handoff") ||
    typeof requestId !== "string" ||
    typeof runId !== "string" ||
    typeof nodeId !== "string" ||
    typeof capability !== "string" ||
    typeof vector !== "number" ||
    typeof expiresAt !== "number" ||
    typeof state !== "string"
  )
    return undefined
  const view: {
    kind: "approval" | "handoff"
    requestId: string
    runId: string
    nodeId: string
    capability: string
    vector: number
    expiresAt: number
    state: string
    to?: string
  } = { kind, requestId, runId, nodeId, capability, vector, expiresAt, state }
  if (typeof to === "string") view.to = to
  return Object.freeze(view)
}
