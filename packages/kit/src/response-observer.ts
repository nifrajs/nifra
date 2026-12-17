import { hasLowercaseHeaderKeysMark, hasUpperAscii } from "./server/header-case.ts"
import {
  markTaggedResponse,
  type RenderJson,
  tagged,
  taggedResponseBody,
  taggedResponseOwner,
  writableResponse,
} from "./server/respond.ts"
import { JSON_CONTENT_TYPE } from "./server/runtime-core.ts"
import type { MaybePromise, Platform } from "./types.ts"

/**
 * Allocation-light request view used by portable and Node-native header middleware.
 */
export interface NodeRequestContext {
  readonly method: string
  readonly url: string
  readonly header: (name: string) => string | null
}

/**
 * The mutable, case-insensitive header surface a portable {@link ResponseHeadersHook} writes
 * through.
 */
export interface ResponseHeadersView {
  get(name: string): string | null
  has(name: string): boolean
  set(name: string, value: string): void
  append(name: string, value: string): void
  delete(name: string): void
}

/**
 * A portable header-only response hook.
 */
export type ResponseHeadersHook = (
  headers: ResponseHeadersView,
  req: NodeRequestContext,
  status: number,
) => MaybePromise<void>

/** Native equivalent of a paired `onRequest` hook. It may short-circuit, but cannot rewrite a request. */
export type NodeRequestHook = (
  request: NodeRequestContext,
  platform?: Platform,
) => MaybePromise<Response | undefined>

/**
 * Response view used by Node-direct middleware.
 */
export interface NodeResponseContext {
  /** Mutable ONLY through a body hook's replacement object (e.g. an ETag 304); header hooks read. */
  status: number
  headers: Record<string, string | readonly string[]> | undefined
  /** True when core has proved the record uses lowercase wire names before native hooks run. */
  readonly headersAreLowercase?: boolean
  readonly cookies: readonly string[] | undefined
  /** The framework-serialized body bytes (`null` for a bodiless render). Replaceable by body hooks. */
  body: string | Uint8Array | null
}

/** A body hook's structured replacement: new bytes (or `null` to drop the body) and/or a status. */
export interface ResponseBodyReplacement {
  readonly body?: string | Uint8Array | null
  readonly status?: number
}

/**
 * A portable post-serialization body hook.
 */
export type ResponseBodyHook = (
  body: string | Uint8Array,
  headers: ResponseHeadersView,
  req: NodeRequestContext,
  status: number,
) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>

/** The header view a {@link RenderBodyHook} gets: no `append`, as the headers are one plain record. */
export type RenderHeadersView = Pick<ResponseHeadersView, "get" | "has" | "set" | "delete">

/**
 * A synchronous fast path for a body hook, run when the framework renders a returned value.
 */
export type RenderBodyHook = (
  body: string,
  headers: RenderHeadersView,
  req: NodeRequestContext,
  status: number,
) => Uint8Array | undefined

/**
 * Native equivalent of a paired `onResponseBody` hook.
 */
export type NodeResponseBodyHook = (
  body: string | Uint8Array,
  response: NodeResponseContext,
  req: NodeRequestContext,
  status: number,
) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>

/** Native equivalent of a paired `onResponse` hook. It must preserve the Web hook's header semantics. */
export type NodeResponseHook = (
  response: NodeResponseContext,
  req: NodeRequestContext,
) => MaybePromise<void>

class RecordHeadersView implements ResponseHeadersView {
  readonly #target: NodeResponseContext
  #prepared = false
  #alias: Map<string, string> | undefined

  constructor(target: NodeResponseContext) {
    this.#target = target
  }

  /** Indexes the record's mixed-case keys once. A native hook that later swaps the record for one
   * spelled differently is not re-indexed, so a later `get` of the lowercase name can miss it. */
  #prepare(record: Record<string, string | readonly string[]>): void {
    this.#prepared = true
    if (hasLowercaseHeaderKeysMark(record)) return
    const keys = Object.keys(record)
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!
      if (!hasUpperAscii(key)) continue
      if (this.#alias === undefined) this.#alias = new Map()
      this.#alias.set(key.toLowerCase(), key)
    }
  }

  static #lower(name: string): string {
    return hasUpperAscii(name) ? name.toLowerCase() : name
  }

  #actual(lower: string): string {
    return this.#key(lower) ?? lower
  }

  #key(lower: string): string | undefined {
    const record = this.#target.headers
    if (record === undefined) return undefined
    if (Object.hasOwn(record, lower)) return lower
    const known = this.#alias?.get(lower)
    return known !== undefined && Object.hasOwn(record, known) ? known : undefined
  }

  #readable(): Record<string, string | readonly string[]> | undefined {
    const existing = this.#target.headers
    if (existing === undefined) return undefined
    if (!this.#prepared) this.#prepare(existing)
    return existing
  }

  #writable(): Record<string, string | readonly string[]> {
    const existing = this.#target.headers
    if (existing === undefined) {
      const fresh: Record<string, string | readonly string[]> = {}
      this.#target.headers = fresh
      this.#prepared = true
      return fresh
    }
    if (!this.#prepared) this.#prepare(existing)
    return existing
  }

  static #store(
    record: Record<string, string | readonly string[]>,
    lower: string,
    value: string | readonly string[],
  ): void {
    if (lower === "__proto__") {
      Object.defineProperty(record, lower, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      })
      return
    }
    record[lower] = value
  }

  get(name: string): string | null {
    const headers = this.#readable()
    if (headers === undefined) return null
    const key = this.#key(RecordHeadersView.#lower(name))
    const value = key === undefined ? undefined : headers[key]
    if (value === undefined) return null
    return typeof value === "string" ? value : (value.join(", ") ?? null)
  }

  has(name: string): boolean {
    const headers = this.#readable()
    if (headers === undefined) return false
    const key = this.#key(RecordHeadersView.#lower(name))
    return key !== undefined && headers[key] !== undefined
  }

  set(name: string, value: string): void {
    const headers = this.#writable()
    const lower = RecordHeadersView.#lower(name)
    if (this.#alias === undefined) {
      RecordHeadersView.#store(headers, lower, value)
      return
    }
    const actual = this.#actual(lower)
    if (actual !== lower) {
      delete headers[actual]
      this.#alias?.delete(lower)
    }
    RecordHeadersView.#store(headers, lower, value)
  }

  append(name: string, value: string): void {
    const headers = this.#writable()
    const lower = RecordHeadersView.#lower(name)
    if (this.#alias === undefined) {
      const current = Object.hasOwn(headers, lower) ? headers[lower] : undefined
      if (current === undefined) {
        RecordHeadersView.#store(headers, lower, value)
        return
      }
      RecordHeadersView.#store(
        headers,
        lower,
        typeof current === "string" ? [current, value] : [...current, value],
      )
      return
    }
    const actual = this.#actual(lower)
    const current = Object.hasOwn(headers, actual) ? headers[actual] : undefined
    if (current === undefined) {
      RecordHeadersView.#store(headers, lower, value)
      return
    }
    if (actual !== lower) {
      delete headers[actual]
      this.#alias?.delete(lower)
    }
    RecordHeadersView.#store(
      headers,
      lower,
      typeof current === "string" ? [current, value] : [...current, value],
    )
  }

  delete(name: string): void {
    const headers = this.#readable()
    if (headers === undefined) return
    const lower = RecordHeadersView.#lower(name)
    if (this.#alias === undefined) {
      delete headers[lower]
      return
    }
    const actual = this.#actual(lower)
    delete headers[actual]
    if (actual !== lower) this.#alias?.delete(lower)
  }
}

const RECORD_VIEW = Symbol("nifra.record-headers-view")

export function recordHeadersView(target: NodeResponseContext): ResponseHeadersView {
  const holder: NodeResponseContext & { [RECORD_VIEW]?: ResponseHeadersView } = target
  let view = holder[RECORD_VIEW]
  if (view === undefined) {
    view = new RecordHeadersView(target)
    holder[RECORD_VIEW] = view
  }
  return view
}

/** What {@link markRepeatedPrefix} recorded for a chunk. */
export interface RepeatedPrefix {
  /** Bytes the producer sends again in later responses and never changes. */
  readonly source: Uint8Array
  /** How many of `source`'s leading bytes the chunk starts with. */
  readonly length: number
}

const prefixes = new WeakMap<Uint8Array, RepeatedPrefix>()

/**
 * Record that `chunk` starts with the first `length` bytes of `source`: bytes its producer sends again
 * in later responses and never changes, such as a cached page shell. A response observer that
 * transforms streamed bodies may keep its work on those bytes, keyed by `source`, and reuse it. It must
 * check that the chunk still holds them, since a later reader may have written into the chunk.
 */
export function markRepeatedPrefix(chunk: Uint8Array, source: Uint8Array, length: number): void {
  if (!Number.isSafeInteger(length) || length <= 0) return
  if (length > chunk.byteLength || length > source.byteLength) return
  prefixes.set(chunk, { source, length })
}

/** The repeated prefix {@link markRepeatedPrefix} recorded for `chunk`, if any. */
export const repeatedPrefixOf = (chunk: Uint8Array): RepeatedPrefix | undefined =>
  prefixes.get(chunk)

export function isBodylessStatus(status: number): boolean {
  return status === 204 || status === 205 || status === 304
}

/** Apply a body hook's return to the native response outcome. */
export function applyBodyReplacement(
  response: NodeResponseContext,
  replaced: string | Uint8Array | ResponseBodyReplacement | undefined,
): void {
  if (replaced === undefined) return
  if (typeof replaced === "string" || replaced instanceof Uint8Array) {
    response.body = isBodylessStatus(response.status) ? null : replaced
    return
  }
  if (replaced.body !== undefined) response.body = replaced.body
  if (replaced.status !== undefined) response.status = replaced.status
  if (isBodylessStatus(response.status)) response.body = null
}

/**
 * Swap a tagged Response's body for a hook's replacement, re-tagging so later body hooks and the Node
 * fallback's direct writer see the new bytes. Explicit lengths are dropped so framing is re-derived.
 */
export function withReplacedBody(
  response: Response,
  replaced: string | Uint8Array | ResponseBodyReplacement | undefined,
): Response {
  if (replaced === undefined) return response
  const originalBody = taggedResponseBody(response)
  let body: string | Uint8Array | null
  let status = response.status
  if (typeof replaced === "string" || replaced instanceof Uint8Array) {
    body = replaced
  } else {
    body = replaced.body !== undefined ? replaced.body : (originalBody ?? null)
    if (replaced.status !== undefined) status = replaced.status
    if (body === (originalBody ?? null) && status === response.status) return response
  }
  if (isBodylessStatus(status)) body = null
  let headers = response.headers
  if (headers.has("content-length")) {
    headers = new Headers(headers)
    headers.delete("content-length")
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Response accepts the buffered byte view even with the DOM-free body types.
  const next = new Response(body as ConstructorParameters<typeof Response>[0], {
    status,
    headers,
  })
  if (body !== null) markTaggedResponse(next, body, taggedResponseOwner(response))
  return next
}

type WebResponseHook = (response: Response, req: Request) => MaybePromise<Response>

// Deno reports `process.env` reads as `NotCapable` without --allow-env; read it only off Deno.
declare const Deno: unknown

export interface ResponseObserverHost {
  assertConfigurable(operation: string): void
  addResponseHook(
    web: WebResponseHook,
    node: NodeResponseHook | undefined,
    headerOnly?: boolean,
    render?: RenderJson,
  ): void
  enableResponseBodyTagging(): object
  responseBodyOwners(): ReadonlySet<object>
  /** A render-time body hook threw: report it. The reply falls back to `onResponseBody`. */
  renderFailed(error: unknown, request: Request): void
  /** Optional development-only provenance hook for reflection/auditing. */
  tagSource?(web: WebResponseHook, fn: ResponseHeadersHook): void
}

export interface ResponseObserverMethods {
  /**
   * Register a portable header hook. `node` is an optional equivalent for the Node-direct record;
   * it must preserve the portable hook's observable header semantics.
   */
  onResponseHeaders(fn: ResponseHeadersHook, node?: NodeResponseHook): this
  onResponseBody(fn: ResponseBodyHook, node?: NodeResponseBodyHook, render?: RenderBodyHook): this
  onResponseRaw(fn: (response: Response, req: Request) => MaybePromise<Response>): this
}

export interface ResponseObserverRuntime {
  install(host: ResponseObserverHost): ResponseObserverMethods
}

function webRequestView(req: Request): NodeRequestContext {
  return { method: req.method, url: req.url, header: (name) => req.headers.get(name) }
}

function webHeadersView(
  response: Response,
  req: Request,
): {
  readonly response: Response
  readonly headers: ResponseHeadersView
  readonly request: NodeRequestContext
} {
  const writable = writableResponse(response, req)
  return { response: writable, headers: writable.headers, request: webRequestView(req) }
}

/** The header view a {@link RenderBodyHook} writes: the plain record the reply is about to be built
 * from. Writes are noted so a render that changed nothing can take the plain path. */
class RenderHeaders implements RenderHeadersView {
  touched = false
  constructor(readonly record: Record<string, string>) {}
  get(name: string): string | null {
    const lower = name.toLowerCase()
    return Object.hasOwn(this.record, lower) ? (this.record[lower] ?? null) : null
  }
  has(name: string): boolean {
    return Object.hasOwn(this.record, name.toLowerCase())
  }
  set(name: string, value: string): void {
    this.touched = true
    this.record[name.toLowerCase()] = value
  }
  delete(name: string): void {
    this.touched = true
    delete this.record[name.toLowerCase()]
  }
}

export const RENDER_RETRY_AFTER = 100_000

function renderThrough(render: RenderBodyHook, host: ResponseObserverHost): RenderJson {
  let skip = 0
  return (body, status, request, unstamped, owner) => {
    if (skip > 0) {
      skip--
      return undefined
    }
    const record: Record<string, string> = { "content-type": JSON_CONTENT_TYPE }
    const headers = new RenderHeaders(record)
    try {
      const bytes = render(
        body,
        headers,
        { method: request.method, url: request.url, header: (name) => request.headers.get(name) },
        status,
      )
      if (bytes === undefined && !headers.touched) return undefined
      const payload = bytes ?? body
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a Uint8Array is a valid BodyInit; only the lib's ArrayBufferLike variance rejects it.
      const init = payload as ConstructorParameters<typeof Response>[0]
      return tagged(
        new Response(init, { status, headers: record }),
        payload,
        owner,
        unstamped,
        bytes !== undefined,
      )
    } catch (error) {
      skip = RENDER_RETRY_AFTER
      try {
        host.renderFailed(error, request)
      } catch {
        // A failing diagnostic logger must not keep the reply from reaching the body hook.
      }
      return undefined
    }
  }
}

export function createResponseObserverRuntime(): ResponseObserverRuntime {
  return {
    install(host) {
      return {
        onResponseHeaders(
          this: ResponseObserverMethods,
          fn: ResponseHeadersHook,
          node?: NodeResponseHook,
        ): ResponseObserverMethods {
          host.assertConfigurable("onResponseHeaders()")
          const web: Parameters<typeof host.addResponseHook>[0] = (response, req) => {
            const view = webHeadersView(response, req)
            const out = fn(view.headers, view.request, response.status)
            return out instanceof Promise ? out.then(() => view.response) : view.response
          }
          if (typeof Deno === "undefined" && process.env.NODE_ENV !== "production")
            host.tagSource?.(web, fn)
          host.addResponseHook(
            web,
            node ?? ((response, req) => fn(recordHeadersView(response), req, response.status)),
            true,
          )
          return this
        },
        onResponseBody(
          this: ResponseObserverMethods,
          fn: ResponseBodyHook,
          node?: NodeResponseBodyHook,
          render?: RenderBodyHook,
        ): ResponseObserverMethods {
          host.assertConfigurable("onResponseBody()")
          host.enableResponseBodyTagging()
          host.addResponseHook(
            (response, req) => {
              const body = taggedResponseBody(response, host.responseBodyOwners())
              if (body === undefined) return response
              const view = webHeadersView(response, req)
              const out = fn(body, view.headers, view.request, response.status)
              return out instanceof Promise
                ? out.then((replaced) => withReplacedBody(response, replaced))
                : withReplacedBody(response, out)
            },
            (response, req) => {
              if (response.body === null) return undefined
              const out =
                node === undefined
                  ? fn(response.body, recordHeadersView(response), req, response.status)
                  : node(response.body, response, req, response.status)
              if (out instanceof Promise)
                return out.then((replaced) => applyBodyReplacement(response, replaced))
              applyBodyReplacement(response, out)
              return undefined
            },
            false,
            render === undefined ? undefined : renderThrough(render, host),
          )
          return this
        },
        onResponseRaw(this: ResponseObserverMethods, fn): ResponseObserverMethods {
          host.assertConfigurable("onResponseRaw()")
          host.enableResponseBodyTagging()
          host.addResponseHook(
            (response, req) =>
              taggedResponseBody(response, host.responseBodyOwners()) === undefined
                ? fn(response, req)
                : response,
            () => undefined,
            false,
          )
          return this
        },
      }
    },
  }
}

/** Install the response-observer adapters on a server. */
export const INSTALL_RESPONSE_OBSERVER: unique symbol = Symbol.for(
  "@nifrajs/core/install-response-observer",
)

/** Attach the opt-in observer runtime to a middleware bundle that uses response observation. */
export function withResponseObserver<T extends object>(middleware: T): T {
  Object.defineProperty(middleware, INSTALL_RESPONSE_OBSERVER, {
    value: createResponseObserverRuntime(),
    enumerable: false,
    configurable: false,
  })
  return middleware
}
