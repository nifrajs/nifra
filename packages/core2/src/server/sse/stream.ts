import { jsonText } from "@nifrajs/kit/server/json-response"
import type { IdentityPlugin } from "../runtime-config.ts"
import { INSTALL_SSE } from "../runtime-config.ts"
import type { SseRuntime } from "../sse-hook.ts"
import {
  DEFAULT_MAX_BUFFERED_BYTES,
  type SSEContext,
  type SSEInit,
  type SSEMessage,
  type SSEStream,
  type TypedSSEStream,
} from "./types.ts"

/** Wrap a raw {@link SSEStream} in the typed, JSON-serializing surface `app.sse()` hands out. */
export function typedSSEStream<Event>(stream: SSEStream): TypedSSEStream<Event> {
  return {
    send(event, init = {}) {
      stream.send({ ...init, data: jsonText(event) })
    },
    comment(text) {
      stream.send({ comment: text })
    },
    close: stream.close,
    signal: stream.signal,
  }
}

const CRLF = /[\r\n]/g

const LINE_SPLIT = /\r\n|\r|\n/

/** `event:`/`id:`/`comment` must be single-line - stripping CR/LF prevents SSE frame injection. */
function formatMessage(m: SSEMessage): string {
  let frame = ""
  if (m.comment !== undefined) frame += `: ${m.comment.replace(CRLF, "")}\n`
  if (m.event !== undefined) frame += `event: ${m.event.replace(CRLF, "")}\n`
  if (m.id !== undefined) frame += `id: ${m.id.replace(CRLF, "")}\n`
  if (m.retry !== undefined) frame += `retry: ${Math.trunc(m.retry)}\n`
  if (m.data !== undefined) {
    for (const line of m.data.split(LINE_SPLIT)) frame += `data: ${line}\n`
  }
  return `${frame}\n` // the blank line terminates the event
}

export function sse(
  c: SSEContext,
  run: (stream: SSEStream) => void | Promise<void>,
  init: SSEInit = {},
): Response {
  const maxBuffered = init.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES
  if (!(maxBuffered >= 0))
    throw new RangeError("sse maxBufferedBytes must be a non-negative number")
  const encoder = new TextEncoder()
  const requestSignal: AbortSignal | undefined = c.req?.signal
  // The producer's signal also aborts when the runtime cancels the body: a writer that finds the
  // client gone cancels the stream, and a request signal alone may never fire.
  const stopped = new AbortController()
  let closed = false
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let onAbort: (() => void) | undefined

  const teardown = (): void => {
    if (heartbeat !== undefined) clearInterval(heartbeat)
    if (requestSignal !== undefined && onAbort !== undefined) {
      requestSignal.removeEventListener("abort", onAbort)
    }
  }

  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const close = (): void => {
          if (closed) return
          closed = true
          teardown()
          stopped.abort()
          try {
            controller.close()
          } catch {
            // Already closed by the runtime's cancel() - safe to ignore.
          }
        }
        const stream: SSEStream = {
          send(message) {
            if (closed) return
            const frame = encoder.encode(formatMessage(message))
            // Check the incoming frame too: a lone oversized event has no later send to trigger
            // overflow detection. Erroring the body releases its queue and stops the producer.
            if (frame.byteLength > (controller.desiredSize ?? 0)) {
              closed = true
              teardown()
              const reason = new Error("sse_client_too_slow")
              stopped.abort(reason)
              controller.error(reason)
              return
            }
            controller.enqueue(frame)
          },
          close,
          signal: stopped.signal,
        }

        // Stop the moment the client goes away.
        if (requestSignal !== undefined) {
          if (requestSignal.aborted) {
            close()
            return
          }
          onAbort = close
          requestSignal.addEventListener("abort", onAbort, { once: true })
        }

        if (init.keepAlive !== undefined && init.keepAlive > 0) {
          heartbeat = setInterval(() => stream.send({ comment: "" }), init.keepAlive)
          // Don't let the ping keep a Node process alive on its own.
          heartbeat.unref?.()
        }
        // An async IIFE so a synchronous throw in `run` becomes a rejection we can surface.
        ;(async () => {
          await run(stream)
        })().then(close, (err: unknown) => {
          if (closed) return
          closed = true
          teardown()
          const reason = err instanceof Error ? err : new Error("sse_producer_failed")
          stopped.abort(reason)
          try {
            controller.error(reason)
          } catch {
            // Stream already torn down.
          }
        })
      },
      cancel() {
        // Consumer/runtime canceled (client gone) - pending sends become no-ops.
        closed = true
        teardown()
        stopped.abort()
      },
    },
    { highWaterMark: maxBuffered, size: (chunk) => chunk?.byteLength ?? 0 },
  )

  const headers = new Headers(init.headers)
  headers.set("content-type", "text/event-stream; charset=utf-8")
  headers.set("cache-control", "no-cache, no-transform")
  if (!headers.has("x-accel-buffering")) headers.set("x-accel-buffering", "no") // defeat proxy buffering
  return new Response(body, { status: init.status ?? 200, headers })
}

/** The install seam a server exposes so the `streaming()` plugin can hand it the runtime. */
interface SseInstallable {
  [INSTALL_SSE](runtime: SseRuntime): void
}

/**
 * Enable `.sse()` streaming routes: `.use(streaming())` installs the SSE runtime. Without it, an
 * `.sse()` route is a registration error, so the ReadableStream framing stays out of non-SSE bundles.
 * The `sse()` / `typedSSEStream()` helpers ship from this same subpath for use inside handlers.
 */
export function streaming(): IdentityPlugin {
  const apply = <S extends object>(app: S): S => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The plugin receives a Server with this internal Symbol.for installer.
    ;(app as S & SseInstallable)[INSTALL_SSE]({
      response(context, run, init) {
        return sse(context, (stream) => run(typedSSEStream(stream)), init)
      },
    })
    return app
  }
  return Object.assign(apply, { pluginName: "nifra:streaming" })
}
