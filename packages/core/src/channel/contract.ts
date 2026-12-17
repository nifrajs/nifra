/** Bind a channel name to its message type. */
export interface ChannelContract<Name extends string, Message> {
  readonly name: Name
  /** Type-only message witness; adapters never materialize it. */
  readonly __message?: (value: Message) => Message
}

/** A message with a sequence position for resuming delivery. */
export interface ChannelEvent<Message> {
  /** Monotonic within one channel; adapters may use a different opaque cursor representation. */
  readonly sequence: number
  readonly resumeToken: string
  readonly data: Message
}

/** Explain why a subscription stopped receiving events. */
export type ChannelCloseReason = "closed" | "backpressure" | "aborted"

/** An asynchronous channel reader with explicit cancellation. */
export interface ChannelSubscription<Message> extends AsyncIterableIterator<ChannelEvent<Message>> {
  readonly channel: string
  readonly closed: boolean
  readonly closeReason: ChannelCloseReason | undefined
  readonly resumeToken: string | undefined
  close(): void
}

/** Configure stream buffering and resumption. */
export interface ChannelSubscribeOptions {
  /** Maximum undelivered events retained for this subscriber. Default 64. */
  readonly maxQueue?: number
  /** Resume after this opaque cursor. The adapter must fail closed when the cursor is unavailable. */
  readonly resumeFrom?: string
  readonly signal?: AbortSignal
}

/** Publish and consume messages through named channel contracts. */
export interface ChannelHub {
  subscribe<Name extends string, Message>(
    channel: ChannelContract<Name, Message>,
    options?: ChannelSubscribeOptions,
  ): ChannelSubscription<Message>
  publish<Name extends string, Message>(
    channel: ChannelContract<Name, Message>,
    data: Message,
  ): ChannelEvent<Message>
}

/** Bound the history and fan-out of an in-memory channel. */
export interface MemoryChannelHubOptions {
  /** Default queue bound per subscriber. Default 64. */
  readonly maxQueue?: number
  /** Maximum events retained per channel for local cursor replay. Default: the queue bound. */
  readonly historySize?: number
  /** Maximum inactive channels retained in sequence/history maps before evicting oldest. Default 4096. */
  readonly maxChannels?: number
}

/** A requested cursor is malformed, belongs to another channel, or fell outside retained history. */
export class ChannelResumeUnavailableError extends Error {
  readonly channel: string
  readonly resumeToken: string

  constructor(channel: string, resumeToken: string) {
    super("channel: resume cursor is unavailable")
    this.name = "ChannelResumeUnavailableError"
    this.channel = channel
    this.resumeToken = resumeToken
  }
}

function validName(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9._:/-]{0,127}$/.test(name)
}

/** Define a typed channel name. Message types are erased; adapters own validation at their boundary. */
export function defineChannel<Name extends string, Message>(
  name: Name,
): ChannelContract<Name, Message> {
  if (!validName(name)) throw new TypeError("channel: name must be a bounded token")
  return Object.freeze({ name })
}
