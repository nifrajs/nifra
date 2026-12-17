import {
  type ChannelContract,
  type ChannelEvent,
  type ChannelHub,
  ChannelResumeUnavailableError,
  type ChannelSubscribeOptions,
  type ChannelSubscription,
  type MemoryChannelHubOptions,
} from "./contract.ts"
import { MemorySubscription } from "./subscription.ts"

/** A bounded in-memory hub suitable for tests and local development, never for durable fan-out. */
export function memoryChannelHub(options: MemoryChannelHubOptions = {}): ChannelHub {
  const maxQueue = options.maxQueue ?? 64
  if (!Number.isSafeInteger(maxQueue) || maxQueue < 1) {
    throw new RangeError("channel: maxQueue must be a positive safe integer")
  }
  const historySize = options.historySize ?? maxQueue
  if (!Number.isSafeInteger(historySize) || historySize < 0) {
    throw new RangeError("channel: historySize must be a non-negative safe integer")
  }
  const maxChannels = options.maxChannels ?? 4096
  if (!Number.isSafeInteger(maxChannels) || maxChannels < 1) {
    throw new RangeError("channel: maxChannels must be a positive safe integer")
  }
  const subscribers = new Map<string, Set<MemorySubscription<unknown>>>()
  const sequences = new Map<string, number>()
  const history = new Map<string, Map<number, ChannelEvent<unknown>>>()
  const idle = new Set<string>()

  // Highest sequence given up with an evicted channel. A channel that returns starts above it, so
  // a resume token issued before the eviction can never name an event of the new numbering.
  let evictedFloor = 0

  const retainIdle = (name: string): void => {
    idle.delete(name)
    idle.add(name)
    if (idle.size <= maxChannels) return
    const oldest = idle.values().next().value
    if (oldest === undefined) return
    evictedFloor = Math.max(evictedFloor, sequences.get(oldest) ?? 0)
    idle.delete(oldest)
    sequences.delete(oldest)
    history.delete(oldest)
  }

  const tokenFor = (channel: string, sequence: number): string =>
    `${channel}:${sequence.toString(36)}`

  const sequenceOf = (channel: string, token: string): number | undefined => {
    const prefix = `${channel}:`
    if (!token.startsWith(prefix)) return undefined
    const digits = token.slice(prefix.length)
    if (!/^[0-9a-z]+$/.test(digits)) return undefined
    const sequence = Number.parseInt(digits, 36)
    return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : undefined
  }

  return {
    subscribe<Name extends string, Message>(
      channel: ChannelContract<Name, Message>,
      subscriptionOptions: ChannelSubscribeOptions = {},
    ): ChannelSubscription<Message> {
      const queue = subscriptionOptions.maxQueue ?? maxQueue
      if (!Number.isSafeInteger(queue) || queue < 1) {
        throw new RangeError("channel: maxQueue must be a positive safe integer")
      }
      const currentSequence = sequences.get(channel.name) ?? 0
      const resumeFrom = subscriptionOptions.resumeFrom
      let replay: readonly ChannelEvent<unknown>[] = []
      if (resumeFrom !== undefined) {
        const requestedSequence = sequenceOf(channel.name, resumeFrom)
        const channelHistory = history.get(channel.name)
        const oldest = channelHistory?.keys().next().value
        const known =
          requestedSequence !== undefined &&
          requestedSequence <= currentSequence &&
          (requestedSequence === currentSequence || channelHistory?.has(requestedSequence) === true)
        if (!known) throw new ChannelResumeUnavailableError(channel.name, resumeFrom)
        replay = Array.from(channelHistory?.values() ?? []).filter(
          (event) => event.sequence > requestedSequence,
        )
        // Keep this explicit so a future history representation cannot silently truncate a resume.
        if (oldest !== undefined && requestedSequence < oldest && replay.length === 0) {
          throw new ChannelResumeUnavailableError(channel.name, resumeFrom)
        }
        if (replay.length > queue) {
          throw new ChannelResumeUnavailableError(channel.name, resumeFrom)
        }
      }
      let members = subscribers.get(channel.name)
      if (members === undefined) {
        members = new Set()
        subscribers.set(channel.name, members)
        idle.delete(channel.name)
      }
      let subscription: MemorySubscription<unknown>
      const remove = (): void => {
        members?.delete(subscription)
        if (members?.size === 0) {
          subscribers.delete(channel.name)
          if (sequences.has(channel.name)) retainIdle(channel.name)
        }
      }
      subscription = new MemorySubscription(channel.name, queue, remove)
      subscription.seed(replay)
      members.add(subscription)
      subscription.attachSignal(subscriptionOptions.signal)
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Subscribers are partitioned by the channel contract that determines the message type.
      return subscription as ChannelSubscription<Message>
    },
    publish<Name extends string, Message>(
      channel: ChannelContract<Name, Message>,
      data: Message,
    ): ChannelEvent<Message> {
      const previous = sequences.get(channel.name) ?? evictedFloor
      if (previous === Number.MAX_SAFE_INTEGER) {
        throw new RangeError("channel: sequence space exhausted")
      }
      const sequence = previous + 1
      sequences.set(channel.name, sequence)
      if (!subscribers.has(channel.name)) retainIdle(channel.name)
      const event: ChannelEvent<Message> = {
        sequence,
        resumeToken: tokenFor(channel.name, sequence),
        data,
      }
      if (historySize > 0) {
        const channelHistory = history.get(channel.name) ?? new Map<number, ChannelEvent<unknown>>()
        channelHistory.set(sequence, event)
        if (channelHistory.size > historySize) channelHistory.delete(sequence - historySize)
        history.set(channel.name, channelHistory)
      }
      for (const subscriber of subscribers.get(channel.name) ?? []) {
        subscriber.push(event)
      }
      return event
    },
  }
}
