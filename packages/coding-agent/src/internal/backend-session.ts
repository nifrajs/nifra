import {
  type AgentEventStream,
  type AgentSessionSnapshot,
  type CreateSessionInput,
  createAgentEventStream,
  type ReloadResult,
} from "@nifrajs/agent-protocol"

export interface BackendTurnState {
  controller: AbortController
  active: AgentEventStream | undefined
  turnId: string | undefined
  turnAbortCleanup: (() => void) | undefined
  closed: boolean
}

export function isBoundedBackendToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:/-]{1,128}$/.test(value)
}

export function createBackendSessionSnapshot(
  backendName: string,
  errorPrefix: string,
  defaultCapabilities: readonly string[],
  existingSessions: ReadonlyMap<string, unknown>,
  input: CreateSessionInput,
  now: number,
): AgentSessionSnapshot {
  if (
    typeof input.cwd !== "string" ||
    input.cwd.length === 0 ||
    input.cwd.length > 4_096 ||
    input.cwd.includes("\0")
  )
    throw new TypeError(`${errorPrefix}: cwd must be a bounded non-empty path`)
  if (
    input.capabilities !== undefined &&
    (!Array.isArray(input.capabilities) ||
      input.capabilities.length > 256 ||
      !input.capabilities.every((value) => isBoundedBackendToken(value)))
  )
    throw new TypeError(`${errorPrefix}: capabilities must be bounded tokens`)
  const id = input.sessionId ?? crypto.randomUUID()
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(id))
    throw new TypeError(`${errorPrefix}: sessionId must be a bounded token`)
  if (existingSessions.has(id)) throw new Error(`${errorPrefix}: session already exists: ${id}`)
  return {
    version: 1,
    id,
    backend: backendName,
    cwd: input.cwd,
    status: "idle",
    createdAt: now,
    updatedAt: now,
    lastSeq: 0,
    capabilities: Object.freeze([...(input.capabilities ?? defaultCapabilities)]),
  }
}

export function bindTurnAbortSignal(
  session: BackendTurnState,
  stream: AgentEventStream,
  turnId: string,
  signal: AbortSignal,
  externalSignal: AbortSignal | undefined,
  onCancel: () => void,
): void {
  if (externalSignal === undefined) return
  const onAbort = (): void => {
    if (
      session.active !== stream ||
      session.turnId !== turnId ||
      session.controller.signal !== signal
    )
      return
    onCancel()
  }
  if (externalSignal.aborted) {
    onAbort()
    return
  }
  externalSignal.addEventListener("abort", onAbort, { once: true })
  session.turnAbortCleanup = () => externalSignal.removeEventListener("abort", onAbort)
  if (externalSignal.aborted) onAbort()
}

export function clearTurnAbortCleanup(session: BackendTurnState): void {
  session.turnAbortCleanup?.()
  session.turnAbortCleanup = undefined
}

export function clearBackendTurn(
  session: BackendTurnState,
  stream: AgentEventStream | undefined,
  turnId: string | undefined,
): void {
  if (stream !== undefined && session.active !== stream) return
  if (turnId !== undefined && session.turnId !== turnId) return
  clearTurnAbortCleanup(session)
  if (stream === undefined || session.active === stream) session.active = undefined
  if (turnId === undefined || session.turnId === turnId) session.turnId = undefined
}

export function closeBackendSession(session: BackendTurnState): void {
  session.closed = true
  clearTurnAbortCleanup(session)
  session.controller.abort("closed")
  session.active?.complete()
  session.active = undefined
  session.turnId = undefined
}

export function isCurrentBackendTurn(
  session: BackendTurnState,
  stream: AgentEventStream,
  turnId: string,
  signal: AbortSignal,
): boolean {
  return (
    !session.closed &&
    session.active === stream &&
    session.turnId === turnId &&
    session.controller.signal === signal
  )
}

export function updateBackendRevision(
  session: { snapshot: AgentSessionSnapshot },
  revision: string,
  now: number,
): ReloadResult {
  session.snapshot = Object.freeze({
    ...session.snapshot,
    extensionRevision: revision,
    updatedAt: now,
  })
  return { revision, loaded: [], disabled: [], rolledBack: false }
}

export function requireBackendSession<T>(
  sessions: ReadonlyMap<string, T>,
  id: string,
  errorPrefix: string,
): T {
  const session = sessions.get(id)
  if (session === undefined) throw new Error(`${errorPrefix}: unknown session: ${id}`)
  return session
}

export function beginCancelBackendTurn(
  session: BackendTurnState,
  expectedStream: AgentEventStream | undefined,
  expectedTurnId: string | undefined,
):
  | { readonly stream: AgentEventStream | undefined; readonly turnId: string | undefined }
  | undefined {
  if (
    expectedStream !== undefined &&
    (session.active !== expectedStream || session.turnId !== expectedTurnId)
  ) {
    return undefined
  }
  const turn = { stream: session.active, turnId: session.turnId }
  clearTurnAbortCleanup(session)
  return turn
}

export function failedBackendStream(error: unknown): AgentEventStream {
  const stream = createAgentEventStream()
  stream.fail(error)
  return stream
}
