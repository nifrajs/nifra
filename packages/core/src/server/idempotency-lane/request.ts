import { markTransportCap, transportCapOf, transportJsonDepthOf } from "@nifrajs/kit/server/body"
import { carryToCopy } from "@nifrajs/kit/server/request-local"
import { PRE_DECODED_BODY, preDecodedBody, requestOf } from "@nifrajs/kit/server/runtime-core"
import type { Platform } from "../context.ts"
import type { RequestSource } from "../request-types.ts"

/** Requests whose route handler was entered. One rejected before it - by auth, validation, a guard -
 * began no execution, so its key is released rather than stored. */
export const HANDLER_ENTERED = new WeakSet<Request>()

/** The gate's half of a body teed by {@link prepareRequest}, and the request's platform. */
interface PreparedRequest {
  readonly body: ReadableStream<Uint8Array> | null
  readonly route: ReadableStream<Uint8Array> | null
  readonly cancel?: () => void
  readonly platform: Platform | undefined
  /** Why the request could not be copied; the gate rethrows it inside the route's error handling. */
  readonly failure?: { readonly error: unknown }
}

export const PREPARED = new WeakMap<Request, PreparedRequest>()

export function prepareRequest(source: RequestSource, platform: Platform | undefined): Request {
  const request = requestOf(source)
  let prepared = request
  let state: PreparedRequest
  let input: ReturnType<typeof ownedInput> | undefined
  try {
    input = ownedInput(request.body)
    const [route, gate] = input.body === null ? [null, null] : input.body.tee()
    state = { body: gate, route, cancel: input.cancel, platform }
    const init: StreamingRequestInit = {
      method: request.method,
      headers: request.headers,
      signal: request.signal,
      body: route,
      duplex: "half",
    }
    prepared = new Request(request.url, init)
    carryToCopy(request, prepared)
    const decoded = preDecodedBody(request)
    if (decoded !== undefined) Object.defineProperty(prepared, PRE_DECODED_BODY, { value: decoded })
  } catch (error) {
    // A request that cannot be copied (a body an earlier hook already read) still enters the
    // program, so the failure surfaces from the gate like any other route error.
    input?.cancel()
    state = { body: null, route: null, platform, failure: { error } }
  }
  // The lanes, and any hook an auth-first route runs before the gate, read this copy's body.
  const cap = transportCapOf(source)
  if (cap !== undefined) markTransportCap(prepared, cap, transportJsonDepthOf(source))
  PREPARED.set(prepared, state)
  return prepared
}

export function finishRequest(request: Request): void {
  const state = PREPARED.get(request)
  if (state === undefined) return
  state.cancel?.()
  releaseGateHalf(state.body)
  releaseGateHalf(state.route)
}

type StreamingRequestInit = RequestInit & { readonly duplex: "half" }

/** Own the source reader so cancellation cannot be held hostage by an unread or locked tee branch. */
function ownedInput(body: ReadableStream<Uint8Array> | null): {
  readonly body: ReadableStream<Uint8Array> | null
  readonly cancel: () => void
} {
  if (body === null) return { body: null, cancel() {} }
  const reader = body.getReader()
  let ended = false
  let controller: ReadableStreamDefaultController<Uint8Array>
  const cancel = (): void => {
    if (ended) return
    ended = true
    controller.error(new DOMException("Request finished", "AbortError"))
    // Cleanup must not wait for an upstream producer's cancellation promise.
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return {
    cancel,
    body: new ReadableStream<Uint8Array>({
      start(value) {
        controller = value
      },
      async pull(output) {
        try {
          const chunk = await reader.read()
          if (ended) return
          if (chunk.done) output.close()
          else output.enqueue(chunk.value)
        } catch (error) {
          output.error(error)
        }
      },
      cancel,
    }),
  }
}

/** The gate's half of the body under the request's own framing headers, for the bounded reader. */
export function gateCopy(request: Request, body: ReadableStream<Uint8Array> | null): Request {
  const init: StreamingRequestInit = {
    method: body === null ? "GET" : "POST",
    headers: request.headers,
    body,
    duplex: "half",
  }
  return new Request(request.url, init)
}

/** Drop the gate's unread half of the body; a failed cancel has no caller left to report to. */
export function releaseGateHalf(body: ReadableStream<Uint8Array> | null): void {
  body?.cancel().catch(() => {})
}
