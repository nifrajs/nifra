import type { SSEContext, SSEInit, TypedSSEStream } from "./sse/types.ts"

export interface SseRuntime {
  response<Event>(
    context: SSEContext,
    run: (stream: TypedSSEStream<Event>) => void | Promise<void>,
    init?: SSEInit,
  ): Response
}
