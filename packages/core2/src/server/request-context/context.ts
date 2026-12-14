import type { RequestBudget } from "../../budget.ts"
import { markResidentBody } from "../../mount.ts"
import { applyTransportCap } from "../body.ts"
import type { Platform } from "../context.ts"
import { parseCookies } from "../cookies.ts"
import { headerObjectOf } from "../headers.ts"
import { jsonResponse } from "../json-response.ts"
import { jsonText } from "../json-text.ts"
import type { ProtoPoisoning } from "../proto-guard.ts"
import { searchOf } from "../query.ts"
import type { CtxSet, RawContext, RequestSource } from "../request-types.ts"
import { residentText, residentTextsOn, responseJsonContentType } from "../respond.ts"
import type {
  ResponseContractDefinition,
  ResponseContractRuntime,
} from "../response-contract-lane/types.ts"
import {
  CONTEXT_IDLE_TIMEOUT,
  CONTEXT_REQUEST,
  CONTEXT_SEARCH,
  CONTEXT_SET,
  fallbackWaitUntil,
  getNeverAbortSignal,
  getUnboundedRequestBudget,
  headerOf,
  requestOf,
} from "../runtime-core.ts"
import { readBoundedBodyOrThrow, readBoundedJsonBodyOrThrow } from "./body.ts"
import { LazyResponseControls } from "./controls.ts"
import {
  type PeerPlatform,
  PLATFORM_IDLE_TIMEOUT,
  PLATFORM_PEER,
  PLATFORM_REQUEST,
} from "./platform.ts"
import {
  DEFERS_RESPONSE,
  deferredResponderFor,
  ownHeaderRecord,
  responseTextContentType,
  statusInit,
  TEXT_CONTENT_TYPE,
  TEXT_RESPONSE_HEADERS,
  TEXT_RESPONSE_INIT,
} from "./response.ts"

const EMPTY_TRAILERS: Readonly<Record<string, string>> = Object.freeze(Object.create(null))

/**
 * Whether merging `decorations` into a context can complete. A decoration named for a read-only
 * accessor of the context (`req`, `set`, `signal`) makes `Object.assign` throw on every request, a
 * failure the general program routes to the route's error hooks and a fused lane would not.
 */
export function decorationsAssignable(decorations: Record<PropertyKey, unknown>): boolean {
  for (const key of Reflect.ownKeys(decorations)) {
    for (
      let proto: object | null = RequestContext.prototype;
      proto !== null && proto !== Object.prototype;
      proto = Object.getPrototypeOf(proto)
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, key)
      if (descriptor === undefined) continue
      if (descriptor.get !== undefined && descriptor.set === undefined) return false
      if (descriptor.writable === false) return false
      break
    }
  }
  return true
}

export class RequestContext implements RawContext {
  // `declare` keeps TypeScript's class-field emit from first writing `undefined` to every slot; the
  // constructor initializes only the eager request state, while lazy fields remain absent until used.
  // Not `readonly`: the lifecycle replaces it with the validated/coerced value when a `params` schema is
  // declared (`c.params` stays `readonly` to handlers via the `Context` interface).
  declare params: Record<string, string>
  declare body: unknown
  declare private searchValue: string | undefined
  declare private signalValue: AbortSignal | undefined
  declare private budgetValue: RequestBudget | undefined
  declare private platformValue: PeerPlatform | undefined
  declare private peerValue: string | undefined

  declare private setValue: LazyResponseControls | undefined
  declare private queryValue: unknown
  declare private queryReady: boolean
  declare private headersValue: Record<string, string> | undefined
  declare private cookiesValue: Readonly<Record<string, string>> | undefined
  declare jsonReply: Response | undefined
  declare jsonBody: unknown
  /** The route's response contract, if it has one, for {@link json} to write by. */
  declare jsonContract:
    | {
        readonly runtime: ResponseContractRuntime
        readonly definition: ResponseContractDefinition
      }
    | undefined
  declare private readonly source: RequestSource
  declare private readonly maxBodyBytes: number
  declare private readonly protoPoisoning: ProtoPoisoning

  constructor(
    source: RequestSource,
    params: Record<string, string>,
    maxBodyBytes: number,
    protoPoisoning?: ProtoPoisoning,
  )
  constructor(
    source: RequestSource,
    params: Record<string, string>,
    search: string | undefined,
    signal: AbortSignal,
    budget: RequestBudget,
    platform: Platform | undefined,
    maxBodyBytes: number,
    protoPoisoning?: ProtoPoisoning,
  )
  constructor(
    source: RequestSource,
    params: Record<string, string>,
    searchOrMaxBodyBytes: string | number | undefined,
    signalOrProtoPoisoning?: AbortSignal | ProtoPoisoning,
    budget?: RequestBudget,
    platform?: Platform,
    maxBodyBytes?: number,
    protoPoisoning?: ProtoPoisoning,
  ) {
    this.source = source
    this.params = params
    if (typeof searchOrMaxBodyBytes === "number") {
      this.maxBodyBytes = searchOrMaxBodyBytes
      this.protoPoisoning =
        typeof signalOrProtoPoisoning === "string" ? signalOrProtoPoisoning : "reject"
      return
    }
    if (searchOrMaxBodyBytes !== undefined) this.searchValue = searchOrMaxBodyBytes
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the short constructor overload accepts a string, and it returned above.
    this.signalValue = signalOrProtoPoisoning as AbortSignal | undefined
    this.budgetValue = budget
    if (platform !== undefined) this.platformValue = platform
    this.maxBodyBytes = maxBodyBytes!
    this.protoPoisoning = protoPoisoning ?? "reject"
  }

  /**
   * The no-timeout context: `c.signal`/`c.budget` fall back to the never-abort signal and the
   * unbounded budget, which is exactly what the request would have been handed, so the two slots
   * are left unwritten instead of initialized. `search` carries the router's already-split query
   * string when it has one; `undefined` leaves `c.query` to re-scan the URL lazily.
   */
  static native(
    source: RequestSource,
    params: Record<string, string>,
    search: string | undefined,
    maxBodyBytes: number,
    platform?: Platform,
    protoPoisoning?: ProtoPoisoning,
  ): RequestContext {
    const context = new RequestContext(source, params, maxBodyBytes, protoPoisoning)
    if (search !== undefined) context.searchValue = search
    if (platform !== undefined) context.platformValue = platform
    return context
  }

  [CONTEXT_SET](): CtxSet | undefined {
    return this.setValue
  }

  get [CONTEXT_REQUEST](): Request {
    return requestOf(this.source)
  }

  [CONTEXT_IDLE_TIMEOUT](seconds: number | undefined): boolean {
    const platform = this.platformValue
    const set = platform?.[PLATFORM_IDLE_TIMEOUT]
    if (set === undefined) return false
    set(platform?.[PLATFORM_REQUEST] ?? this.source, seconds)
    return true
  }

  get [CONTEXT_SEARCH](): string {
    this.searchValue ??= searchOf(this.source.url)
    return this.searchValue
  }

  get set(): LazyResponseControls {
    this.setValue ??= new LazyResponseControls()
    return this.setValue
  }

  get signal(): AbortSignal {
    return this.signalValue ?? getNeverAbortSignal()
  }

  get budget(): RequestBudget {
    return this.budgetValue ?? getUnboundedRequestBudget()
  }

  get env(): unknown {
    return this.platformValue?.env
  }

  get clientIp(): string | undefined {
    // The server resolves the trust declaration into `platform.clientIp` before the context is built,
    // so this getter just surfaces the already-derived value (raw socket peer by default). A platform
    // shared across requests holds no address of its own and is asked for this request's peer, once:
    // the answer is kept, so a read after the socket closed agrees with one before it.
    const platform = this.platformValue
    this.peerValue ??= platform?.clientIp ?? platform?.[PLATFORM_PEER]?.(this.source)
    return this.peerValue
  }

  get waitUntil(): (promise: Promise<unknown>) => void {
    return this.platformValue?.waitUntil ?? fallbackWaitUntil
  }

  get req(): Request {
    // A dispatcher-marked source gets its route's transport byte cap applied here - at the moment
    // user code reaches for the request - so routes that never direct-read the body pay nothing.
    const request = requestOf(this.source)
    applyTransportCap(this.source, request)
    return request
  }

  get request(): Request {
    const request = requestOf(this.source)
    applyTransportCap(this.source, request)
    return request
  }

  header(name: string): string | null {
    return headerOf(this.source, name)
  }

  get headers(): Record<string, string> {
    this.headersValue ??= headerObjectOf(this.source.headers)
    return this.headersValue
  }

  set headers(value: Record<string, string>) {
    this.headersValue = value
  }

  get trailers(): Readonly<Record<string, string>> {
    return this.source.trailers ?? EMPTY_TRAILERS
  }

  set trailers(value: Readonly<Record<string, string>>) {
    Object.defineProperty(this, "trailers", {
      configurable: true,
      enumerable: true,
      writable: true,
      value,
    })
  }

  /**
   * Return a JSON body. Prefer this (and {@link text}) over a hand-rolled `return new Response(...)`:
   * on Node these helpers hand the adapter a status, a header record, and the bytes directly, so the
   * Web `Response` is deferred and the reply lands on the fastest write lane. A raw `new Response` is
   * fully supported and returns identical bytes, but it is the last-resort lane - the adapter has to
   * drain its body stream, which no direct-write helper pays.
   */
  json(body: unknown, init?: ResponseInit | number): Response {
    const i = statusInit(init)
    // A contracted route's value is written here once, as its contract judges it: the bytes and the
    // check share one call of each `toJSON` hook, a `Date`'s included.
    const contract = this.jsonContract
    const value =
      contract?.runtime.write === undefined
        ? body
        : contract.runtime.write(contract.definition, body, i?.status)
    let reply: Response | undefined
    if (DEFERS_RESPONSE) {
      const defer = deferredResponderFor()
      // The same bytes `Response.json` would produce, kept one step short of it so the direct
      // writer can have them. `JSON.stringify` returns `undefined` for a value with no JSON form
      // (`undefined`, a function, a symbol) - exactly the case where `Response.json` throws, so it
      // gets the throw rather than an invented body. The content-type is the runtime's own, read
      // off `Response.json` once, so a deferred response carries the same one byte for byte.
      const text = defer === undefined ? undefined : jsonText(value)
      const headers =
        text === undefined ? undefined : ownHeaderRecord(i?.headers, responseJsonContentType())
      if (defer !== undefined && text !== undefined && headers !== undefined) {
        reply = defer(text, i?.status ?? 200, headers)
      }
    }
    // With a body-tier hook installed, the text is kept as `c.text` keeps its own: a hook then gets
    // the string, where `Response.json` would leave it only a stream to read back.
    if (reply === undefined && residentTextsOn()) {
      // Widened, not asserted: `jsonText` returns nothing for a value with no JSON form.
      const text: string | undefined = jsonText(value)
      if (text !== undefined) {
        let built: Response
        if (i?.headers === undefined) {
          built = new Response(text, {
            ...i,
            headers: { "content-type": responseJsonContentType() },
          })
        } else {
          // The caller's own init, read once: a record naming `Set-Cookie` and `set-cookie` keeps both,
          // as `Response.json` keeps them, and a one-shot iterator is not consumed twice. A string body
          // would put its own text type on a reply that named none, and only a bodyless `Response`
          // shows whether the caller named one.
          const named = new Response(null, i).headers
          if (!named.has("content-type")) named.set("content-type", responseJsonContentType())
          built = new Response(text, { ...i, headers: named })
        }
        reply = markResidentBody(residentText(built, text))
      }
    }
    reply ??= markResidentBody(jsonResponse(value, i))
    // Remembered so a response contract holds the value to the route's schema: this is the
    // framework's JSON helper, not a raw-Response escape hatch.
    this.jsonBody = value
    this.jsonReply = reply
    return reply
  }

  /**
   * Return a text body. The fast lane on Node - see {@link json}. Reach for a raw `return new
   * Response(body)` only when you need a Response shape these helpers do not build; it costs the
   * adapter a body-stream drain that this path skips.
   */
  text(body: string, init?: ResponseInit | number): Response {
    const i = statusInit(init)
    if (DEFERS_RESPONSE) {
      const defer = deferredResponderFor()
      if (defer !== undefined) {
        // The content-type each shape would have ended up with: nifra's declared default when the
        // caller brought no headers, the runtime's own string-body default when they did (there the
        // caller owns the content-type, and only fills in for one they did not set).
        const headers = ownHeaderRecord(
          i?.headers,
          i?.headers === undefined ? TEXT_CONTENT_TYPE : responseTextContentType(),
        )
        if (headers !== undefined) return defer(body, i?.status ?? 200, headers)
      }
    }
    // Default to text/plain; if the caller passes their own headers, they own the content-type.
    const response =
      i?.headers !== undefined
        ? new Response(body, i)
        : new Response(
            body,
            i === undefined ? TEXT_RESPONSE_INIT : { ...i, headers: TEXT_RESPONSE_HEADERS },
          )
    return residentText(response, body)
  }

  get query(): unknown {
    if (!this.queryReady) {
      this.queryValue = new URLSearchParams(this[CONTEXT_SEARCH])
      this.queryReady = true
    }
    return this.queryValue
  }

  set query(v: unknown) {
    this.queryValue = v
    this.queryReady = true
  }

  get cookies(): Readonly<Record<string, string>> {
    this.cookiesValue ??= parseCookies(headerOf(this.source, "cookie"))
    return this.cookiesValue
  }

  set cookies(value: Readonly<Record<string, string>>) {
    this.cookiesValue = value
  }

  boundedBody(maxBytes?: number): Promise<Uint8Array> {
    return readBoundedBodyOrThrow(this.source, this.maxBodyBytes, maxBytes)
  }

  boundedJson<T = unknown>(maxBytes?: number): Promise<T> {
    return readBoundedJsonBodyOrThrow<T>(
      this.source,
      this.maxBodyBytes,
      this.protoPoisoning,
      maxBytes,
    )
  }
}
