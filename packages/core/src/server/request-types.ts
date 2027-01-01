import type { RawBodyReaders } from "@nifrajs/kit/server/body"
import type { UrlParts } from "@nifrajs/kit/server/http"
import type {
  CONTEXT_REQUEST,
  CONTEXT_SEARCH,
  CONTEXT_SET,
  ResponseResult,
} from "@nifrajs/kit/server/runtime-core"
import type { ResponseControls } from "./context.ts"
export interface RequestSource {
  readonly method: string
  readonly url: string
  readonly headers: Headers
  /** Optional trailing headers received after the request body completes. */
  readonly trailers?: Readonly<Record<string, string>>
  header?(name: string): string | null
  /** `true` when the transport already knows no method-override header was sent. */
  readonly lacksMethodOverride?: boolean
  /** Pre-split pathname/search, when the source already had the origin-form target (the Node lazy
   * sources do) - saves synthesizing an absolute URL only to scan it apart again. */
  readonly urlParts?: UrlParts
  readonly body: ReadableStream<Uint8Array> | null
  arrayBuffer(): Promise<ArrayBuffer>
  json(): Promise<unknown>
  /** Optional runtime-native exact-byte reader (Bun's Request.bytes, when available). */
  bytes?(): Promise<Uint8Array>
  /** Present only when materializing a `Request` is non-trivial (the Node lazy source); for a real
   * `Request` passed as the source it's absent and {@link requestOf} returns the source itself. */
  readonly request?: Request
  /** Optional pre-`Request` reader surface for the transport cap. A source that reads its own
   * transport bytes (the Node lazy source reads the socket) exposes them here so a capped direct
   * read (`c.req.json()`) buffers off the transport instead of routing through the deferred
   * `Request`. `body` must stay the live stream - the cap still guards a chunked body mid-flight. */
  rawBodyReaders?(): RawBodyReaders
}

import type { Context } from "./context.ts"
export interface RawContext
  extends Pick<
    Context,
    "signal" | "budget" | "env" | "clientIp" | "waitUntil" | "boundedBody" | "boundedJson"
  > {
  readonly req: Request
  readonly request: Request
  readonly json: (body: unknown, init?: ResponseInit | number) => Response
  readonly text: (body: string, init?: ResponseInit | number) => Response
  // Writable: the lifecycle replaces each with the validated/coerced value when its schema is
  // declared (handlers still see them `readonly` via the public `Context` interface).
  params: Record<string, string>
  headers: Record<string, string>
  query: unknown
  cookies: Readonly<Record<string, string>>
  body: unknown
  readonly set: ResponseControls
  readonly [CONTEXT_SET]: () => CtxSet | undefined
  /** The last `json()` reply and the value it was built from, for the response-contract lane. */
  readonly jsonReply?: Response | undefined
  readonly jsonBody?: unknown
  readonly [CONTEXT_SEARCH]: string
  readonly [CONTEXT_REQUEST]: Request
}
export type OnRequestResult = Response | ResponseResult | Request | undefined
export type MaybePromise<T> = T | Promise<T>
export type CtxSet = import("@nifrajs/kit/types").CtxSet
