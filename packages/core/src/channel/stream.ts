import type { ChannelEvent, ChannelSubscription } from "./contract.ts"

/** Adapt a channel subscription to a cancellable Web stream for SSE/HTTP adapters. */
export function channelReadableStream<Message>(
  subscription: ChannelSubscription<Message>,
): ReadableStream<ChannelEvent<Message>> {
  const iterator = subscription[Symbol.asyncIterator]()
  return new ReadableStream<ChannelEvent<Message>>({
    async pull(controller) {
      try {
        const result = await iterator.next()
        if (result.done) controller.close()
        else controller.enqueue(result.value)
      } catch (error) {
        controller.error(error)
      }
    },
    cancel() {
      subscription.close()
    },
  })
}
