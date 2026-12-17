import { Fifo } from "../internal/fifo.ts"
import type { ChannelCloseReason, ChannelEvent, ChannelSubscription } from "./contract.ts"

type Waiter<Message> = (result: IteratorResult<ChannelEvent<Message>>) => void

/** Buffer pending messages until a consumer advances the iterator. */
export class MemorySubscription<Message> implements ChannelSubscription<Message> {
  readonly channel: string
  private readonly maxQueue: number
  private readonly remove: () => void
  private readonly queue = new Fifo<ChannelEvent<Message>>()
  private readonly waiters = new Fifo<Waiter<Message>>()
  private isClosed = false
  private reason: ChannelCloseReason | undefined
  private lastToken: string | undefined
  private abortSignal: AbortSignal | undefined
  private abortHandler: (() => void) | undefined

  constructor(channel: string, maxQueue: number, remove: () => void) {
    this.channel = channel
    this.maxQueue = maxQueue
    this.remove = remove
  }

  seed(events: readonly ChannelEvent<Message>[]): void {
    if (events.length > this.maxQueue) {
      throw new RangeError("channel: resume history exceeds subscriber queue bound")
    }
    for (const event of events) this.queue.push(event)
  }

  attachSignal(signal: AbortSignal | undefined): void {
    if (signal === undefined || this.isClosed) return
    const handler = (): void => this.close("aborted")
    this.abortSignal = signal
    this.abortHandler = handler
    signal.addEventListener("abort", handler, { once: true })
    // Check after registration as well: an abort can happen between the initial caller check and
    // listener registration in host implementations. `close()` removes the listener again.
    if (signal.aborted) this.close("aborted")
  }

  get closed(): boolean {
    return this.isClosed
  }

  get closeReason(): ChannelCloseReason | undefined {
    return this.reason
  }

  get resumeToken(): string | undefined {
    return this.lastToken
  }

  push(event: ChannelEvent<Message>): void {
    if (this.isClosed) return
    const waiter = this.waiters.shift()
    if (waiter !== undefined) {
      this.lastToken = event.resumeToken
      waiter({ done: false, value: event })
      return
    }
    if (this.queue.length >= this.maxQueue) {
      this.close("backpressure")
      return
    }
    this.queue.push(event)
  }

  next(): Promise<IteratorResult<ChannelEvent<Message>>> {
    const event = this.queue.shift()
    if (event !== undefined) {
      this.lastToken = event.resumeToken
      return Promise.resolve({ done: false, value: event })
    }
    if (this.isClosed) return Promise.resolve({ done: true, value: undefined })
    return new Promise((resolve) => this.waiters.push(resolve))
  }

  return(): Promise<IteratorResult<ChannelEvent<Message>>> {
    this.close("closed")
    return Promise.resolve({ done: true, value: undefined })
  }

  close(reason: ChannelCloseReason = "closed"): void {
    if (this.isClosed) return
    this.isClosed = true
    this.reason = reason
    this.queue.clear()
    if (this.abortSignal !== undefined && this.abortHandler !== undefined) {
      this.abortSignal.removeEventListener("abort", this.abortHandler)
      this.abortSignal = undefined
      this.abortHandler = undefined
    }
    this.remove()
    for (let waiter = this.waiters.shift(); waiter !== undefined; waiter = this.waiters.shift()) {
      waiter({ done: true, value: undefined })
    }
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<ChannelEvent<Message>> {
    return this
  }
}
