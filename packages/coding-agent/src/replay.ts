import {
  type AgentBackend,
  type AgentBackendInfo,
  type AgentEvent,
  type AgentEventStream,
  type AgentSessionSnapshot,
  agentError,
  type CreateSessionInput,
  createAgentEventStream,
  isAgentEvent,
  type ReloadResult,
  type SendMessageInput,
} from "@nifrajs/agent-protocol"
import {
  beginCancelBackendTurn,
  bindTurnAbortSignal,
  clearBackendTurn,
  closeBackendSession,
  createBackendSessionSnapshot,
  failedBackendStream,
  isCurrentBackendTurn,
  requireBackendSession,
  updateBackendRevision,
} from "./internal/backend-session.ts"

export interface ReplayBackendOptions {
  readonly events: readonly AgentEvent[]
  readonly delayMs?: number
}

interface ReplaySession {
  readonly id: string
  snapshot: AgentSessionSnapshot
  active: AgentEventStream | undefined
  controller: AbortController
  turnId: string | undefined
  turnAbortCleanup: (() => void) | undefined
  closed: boolean
  seq: number
}

/** Deterministic protocol backend for demos, CI, and UI regression tests. */
export class ReplayBackend implements AgentBackend {
  readonly info: AgentBackendInfo = Object.freeze({
    name: "replay",
    capabilities: Object.freeze(["sessions", "streaming", "replay"]),
  })
  /** Serialized immutable source records; parsing per replay prevents caller/consumer mutation leaks. */
  private readonly events: readonly string[]
  private readonly delayMs: number
  private readonly sessions = new Map<string, ReplaySession>()

  constructor(options: ReplayBackendOptions) {
    if (
      !Array.isArray(options.events) ||
      options.events.length > MAX_REPLAY_EVENTS ||
      !options.events.every((event) => isAgentEvent(event))
    )
      throw new TypeError("replay backend: events must be valid agent events")
    const encoded: string[] = []
    let totalBytes = 0
    for (const event of options.events) {
      let line: string
      try {
        // Clone before serializing so a hostile `toJSON`/nested reference cannot mutate the caller's
        // record or make the replay depend on later mutations. The serialized form is the immutable
        // source used for every turn below.
        const clone: unknown = structuredClone(event)
        if (!isAgentEvent(clone)) throw new TypeError("replay event clone is invalid")
        line = JSON.stringify(clone)
      } catch {
        throw new TypeError("replay backend: events must be JSON-serializable")
      }
      const bytes = new TextEncoder().encode(line).byteLength + 1
      if (totalBytes > MAX_REPLAY_BYTES - bytes)
        throw new RangeError("replay backend: events exceed the total size limit")
      totalBytes += bytes
      encoded.push(line)
    }
    this.events = Object.freeze(encoded)
    this.delayMs = options.delayMs ?? 0
    if (!Number.isSafeInteger(this.delayMs) || this.delayMs < 0 || this.delayMs > 60_000)
      throw new RangeError("replay backend: delayMs must be between 0 and 60000")
  }

  async createSession(input: CreateSessionInput): Promise<AgentSessionSnapshot> {
    const snapshot = createBackendSessionSnapshot(
      this.info.name,
      "replay backend",
      this.info.capabilities,
      this.sessions,
      input,
      Date.now(),
    )
    this.sessions.set(snapshot.id, {
      id: snapshot.id,
      snapshot,
      active: undefined,
      controller: new AbortController(),
      turnId: undefined,
      turnAbortCleanup: undefined,
      closed: false,
      seq: 0,
    })
    return snapshot
  }

  send(input: SendMessageInput): AsyncIterable<AgentEvent> {
    const session = this.requireSession(input.sessionId)
    if (session.closed)
      return failedBackendStream(agentError("SESSION_CLOSED", "replay session is closed"))
    if (session.active !== undefined)
      return failedBackendStream(agentError("SESSION_BUSY", "replay session is busy"))
    const stream = createAgentEventStream()
    session.active = stream
    session.controller = new AbortController()
    session.turnId = crypto.randomUUID()
    const turnId = session.turnId
    const signal = session.controller.signal
    bindTurnAbortSignal(session, stream, turnId, signal, input.signal, () => {
      void this.cancelTurn(session, stream, turnId, "cancelled")
    })
    if (session.active === stream && session.turnId === turnId)
      void this.replay(session, stream, turnId, signal)
    return stream
  }

  async snapshot(sessionId: string): Promise<AgentSessionSnapshot> {
    return requireBackendSession(this.sessions, sessionId, "replay backend").snapshot
  }

  async cancel(sessionId: string, reason = "cancelled"): Promise<void> {
    const session = requireBackendSession(this.sessions, sessionId, "replay backend")
    if (session.active === undefined) return
    await this.cancelTurn(session, session.active, session.turnId, reason)
  }

  async reload(sessionId: string): Promise<ReloadResult> {
    const session = requireBackendSession(this.sessions, sessionId, "replay backend")
    return updateBackendRevision(session, `replay:${this.events.length}`, Date.now())
  }

  async close(sessionId: string): Promise<void> {
    const session = this.requireSession(sessionId)
    closeBackendSession(session)
    this.sessions.delete(sessionId)
  }

  private async replay(
    session: ReplaySession,
    stream: AgentEventStream,
    turnId: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.isCurrentTurn(session, stream, turnId, signal)) return
    session.snapshot = Object.freeze({
      ...session.snapshot,
      status: "running",
      updatedAt: Date.now(),
    })
    try {
      for (const encoded of this.events) {
        if (this.delayMs > 0) await delay(this.delayMs, signal)
        if (!this.isCurrentTurn(session, stream, turnId, signal)) return
        const source: unknown = JSON.parse(encoded)
        if (!isAgentEvent(source)) throw new Error("replay backend: invalid stored event")
        this.push(session, remap(source, session.id, session.seq))
      }
      if (!this.isCurrentTurn(session, stream, turnId, signal)) return
      session.snapshot = Object.freeze({
        ...session.snapshot,
        status: "idle",
        updatedAt: Date.now(),
      })
      this.push(session, { type: "session.completed", snapshot: session.snapshot })
    } catch (error) {
      if (!this.isCurrentTurn(session, stream, turnId, signal)) return
      this.push(session, {
        type: "session.failed",
        error: agentError("REPLAY_FAILED", error instanceof Error ? error.message : String(error)),
        recoverable: true,
      })
    } finally {
      if (this.isCurrentTurn(session, stream, turnId, signal)) {
        stream.complete()
        clearBackendTurn(session, stream, turnId)
      }
    }
  }

  private async cancelTurn(
    session: ReplaySession,
    expectedStream: AgentEventStream | undefined,
    expectedTurnId: string | undefined,
    reason: string,
  ): Promise<void> {
    const turn = beginCancelBackendTurn(session, expectedStream, expectedTurnId)
    if (turn === undefined) return
    const stopReason = boundedReplayReason(reason)
    session.controller.abort(stopReason)
    session.snapshot = Object.freeze({
      ...session.snapshot,
      status: "stopped",
      updatedAt: Date.now(),
    })
    if (turn.stream !== undefined && turn.turnId !== undefined) {
      this.push(session, { type: "session.stopped", reason: stopReason })
      turn.stream.complete()
    }
    clearBackendTurn(session, turn.stream, turn.turnId)
  }

  private isCurrentTurn(
    session: ReplaySession,
    stream: AgentEventStream,
    turnId: string,
    signal: AbortSignal,
  ): boolean {
    return !signal.aborted && isCurrentBackendTurn(session, stream, turnId, signal)
  }

  private push(
    session: ReplaySession,
    event: AgentEvent | import("@nifrajs/agent-protocol").AgentEventPayload,
  ): void {
    const next: unknown =
      "version" in event && "sessionId" in event
        ? event
        : { version: 1 as const, sessionId: session.id, seq: session.seq, at: Date.now(), ...event }
    if (!isAgentEvent(next)) throw new Error("replay backend produced an invalid event")
    session.seq = next.seq + 1
    session.snapshot = Object.freeze({ ...session.snapshot, lastSeq: next.seq, updatedAt: next.at })
    session.active?.push(next)
  }

  private requireSession(id: string): ReplaySession {
    const session = this.sessions.get(id)
    if (session === undefined) throw new Error(`replay backend: unknown session: ${id}`)
    return session
  }
}

export async function readReplayEvents(path: string): Promise<readonly AgentEvent[]> {
  const file = Bun.file(path)
  if (file.size > MAX_REPLAY_BYTES) throw new RangeError("replay: event file is too large")
  const text = await file.text()
  const events: AgentEvent[] = []
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue
    if (events.length >= MAX_REPLAY_EVENTS) throw new RangeError("replay: too many events")
    const value: unknown = JSON.parse(line)
    if (!isAgentEvent(value)) throw new Error(`replay: invalid event in ${path}`)
    events.push(value)
  }
  return Object.freeze(events)
}

function remap(event: AgentEvent, sessionId: string, seq: number): AgentEvent {
  const base = { ...event, sessionId, seq, at: Date.now() }
  if (
    event.type === "session.started" ||
    event.type === "session.updated" ||
    event.type === "session.completed"
  )
    return Object.freeze({
      ...base,
      snapshot: Object.freeze({ ...event.snapshot, id: sessionId }),
    })
  return Object.freeze(base)
}

const MAX_REPLAY_BYTES = 64 * 1024 * 1024
const MAX_REPLAY_EVENTS = 100_000

function boundedReplayReason(reason: string): string {
  if (reason.length <= 512) return reason
  return `${reason.slice(0, 511)}…`
}

async function delay(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => settle(), ms)
    const onAbort = (): void => settle(new Error("replay cancelled"))
    const cleanup = (): void => signal.removeEventListener("abort", onAbort)
    const settle = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      if (error === undefined) resolve()
      else reject(error)
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  })
}
