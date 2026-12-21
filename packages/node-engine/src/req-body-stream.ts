/** Streaming request body queue state and termination helper. */

export interface ReqBodyStreamState {
  controller?: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined
  readonly queue: Uint8Array<ArrayBuffer>[]
  queuedBytes: number
  paused: boolean
  ended: boolean
  cancelled: boolean
  stream?: ReadableStream<Uint8Array<ArrayBuffer>> | undefined
  waiters: Array<(done: boolean, error?: unknown) => void>
  received: number
  /** Unbounded until a request reader starts: `body` and the route's own capped reads are not. */
  limit: number
  readonly max: number
}

export function terminateReqBodyStream(state: ReqBodyStreamState, err: unknown): void {
  state.ended = true
  state.cancelled = true
  state.queue.length = 0
  state.queuedBytes = 0
  if (state.controller !== undefined) {
    try {
      state.controller.error(err)
    } catch {
      // already errored or closed
    }
  }
  const waiters = state.waiters.splice(0, state.waiters.length)
  for (const wake of waiters) wake(true, err)
}
