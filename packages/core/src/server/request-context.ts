import { createRequestBudget, type RequestBudget } from "@nifrajs/kit/budget"
import { applyTransportCap, readBoundedBytes } from "@nifrajs/kit/server/body"
import { headerObjectOf } from "@nifrajs/kit/server/headers"
import { plainError } from "@nifrajs/kit/server/http"
import { jsonResponse, jsonText } from "@nifrajs/kit/server/json-response"
import { DEFAULT_MAX_JSON_DEPTH, type ProtoPoisoning } from "@nifrajs/kit/server/proto-guard"
import { searchOf } from "@nifrajs/kit/server/query"
import { residentText, residentTextsOn, responseJsonContentType } from "@nifrajs/kit/server/respond"
import {
  CONTEXT_IDLE_TIMEOUT,
  CONTEXT_REQUEST,
  CONTEXT_SEARCH,
  CONTEXT_SET,
  fallbackWaitUntil,
  getNeverAbortSignal,
  getUnboundedRequestBudget,
  headerOf,
  isResponseResult,
  requestOf,
} from "@nifrajs/kit/server/runtime-core"
import { markResidentBody } from "../mount.ts"
import { readBoundedJsonSource } from "./body-lane.ts"
import type { Platform } from "./context.ts"
import { type CookieOptions, cookieNamePrefix, parseCookies, serializeCookie } from "./cookies.ts"
import type { CtxSet, RawContext, RequestSource } from "./request-types.ts"
import type {
  ResponseContractDefinition,
  ResponseContractRuntime,
} from "./response-contract-lane/types.ts"

export {
  readBodyFramed,
  readBodyFramedNow,
  readBoundedJsonSource,
} from "@nifrajs/kit/server/body-lane"
/** Where a serving adapter that shares one platform across requests leaves its socket-peer lookup.
 * `c.clientIp` calls it with the request when a handler reads the address, so a request whose
 * handler never reads it costs the adapter neither a lookup nor a platform object of its own. */
export const PLATFORM_PEER = Symbol()

/** Where a Bun listener leaves the idle timeout of a request's connection: called with the request
 * and the seconds to allow, or `undefined` to put back the listener's own. */
export const PLATFORM_IDLE_TIMEOUT = Symbol()

/** The request the adapter received, on a platform made for one request: the routed source may be a
 * rewritten or stripped copy, which Bun does not know. */
export const PLATFORM_REQUEST = Symbol()

export type PeerPlatform = Platform & {
  readonly [PLATFORM_PEER]?: (source: RequestSource) => string | undefined
  readonly [PLATFORM_IDLE_TIMEOUT]?: (source: RequestSource, seconds: number | undefined) => void
  readonly [PLATFORM_REQUEST]?: RequestSource
}

const EPOCH = new Date(0)

class LazyResponseControls implements CtxSet {
  status?: number
  _headers?: Record<string, string>
  _cookies?: string[]

  get headers(): Record<string, string> {
    // A plain literal record on purpose: values here are strings, and assigning a STRING through
    // the inherited `__proto__` setter is a silent no-op by spec - it cannot mutate the record's
    // prototype - so a literal object is not pollutable through header writes. The trade is that a
    // header literally named "__proto__" is dropped rather than stored (the sinks that accept
    // attacker-influenced names guard that name explicitly); in exchange the record stays in V8's
    // fast property mode, which a null-prototype object never enters - measured at ~2% of
    // throughput on a realistic middleware route on BOTH V8 and JSC.
    this._headers ??= {}
    return this._headers
  }

  cookie(name: string, value: string, options?: CookieOptions): void {
    // Secure-by-default: HttpOnly + Secure + SameSite=Lax + Path=/, overridable per call.
    const merged: CookieOptions = {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      ...options,
    }
    this._cookies ??= []
    this._cookies.push(serializeCookie(name, value, merged))
  }

  deleteCookie(name: string, options?: Pick<CookieOptions, "path" | "domain">): void {
    // Expire immediately; default Path=/, and match the original path/domain or the browser keeps it.
    // A prefixed name gets Secure on the deletion write too - the browser holds the deletion
    // Set-Cookie to the same prefix contract as the original, and rejects it without.
    this._cookies ??= []
    const base = { path: "/", ...options, maxAge: 0, expires: EPOCH }
    this._cookies.push(
      serializeCookie(
        name,
        "",
        cookieNamePrefix(name) !== undefined ? { ...base, secure: true } : base,
      ),
    )
  }
}

/** Backs `c.boundedBody`: bounded byte read that throws a flat 413/400 plain render (caught by
 * `runLifecycle` as control flow, like `throw redirect(...)`), so a handler can't ignore the cap.
 * The byte-cap itself lives in `./body.ts` (shared with the schema path and `verifyWebhook`). */
async function readBoundedBodyOrThrow(
  req: RequestSource,
  maxBodyBytes: number,
  maxBytes?: number,
): Promise<Uint8Array> {
  const r = await readBoundedBytes(req, maxBytes ?? maxBodyBytes, true)
  if (r.ok) return r.bytes
  throw plainError(r.status, r.error)
}

/** Backs `c.boundedJson`: `readBoundedJsonSource`, throwing its flat 400/413 on failure. */
async function readBoundedJsonBodyOrThrow<T>(
  req: RequestSource,
  maxBodyBytes: number,
  protoPoisoning: ProtoPoisoning,
  maxJsonDepth: number,
  maxBytes?: number,
): Promise<T> {
  const parsed = await readBoundedJsonSource(
    req,
    maxBytes ?? maxBodyBytes,
    protoPoisoning,
    undefined,
    undefined,
    maxJsonDepth,
  )
  // The lane's own failures are the only branded values it can produce: a parsed JSON body is
  // `JSON.parse` output, which carries string keys only and so can never answer to a symbol brand.
  if (isResponseResult(parsed)) throw parsed
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The caller supplies the JSON shape and the branded error has already been thrown.
  return parsed as T
}

let pendingLazyController: AbortController | undefined
const ASYNC_TIMEOUT_STATE = new WeakMap<
  object,
  { readonly controller: AbortController; readonly deadline: number }
>()

/** Reset before calling a handler on the lazy-timeout fast lane. */
export function resetLazyTimeoutController(): void {
  pendingLazyController = undefined
}

/** Claim any AbortController lazily allocated during a synchronous handler invocation. */
export function takeLazyTimeoutController(): AbortController | undefined {
  const controller = pendingLazyController
  pendingLazyController = undefined
  return controller
}

/** Bind an async timeout controller to a request source so post-await reads of `c.signal`/`c.budget` share it. */
export function registerAsyncTimeoutState(
  source: object,
  controller: AbortController,
  deadline: number,
): void {
  ASYNC_TIMEOUT_STATE.set(source, { controller, deadline })
}

/** Coerce `c.json`/`c.text`'s second arg - a status number (the common case) or a full `ResponseInit`. */
function statusInit(init?: ResponseInit | number): ResponseInit | undefined {
  return typeof init === "number" ? { status: init } : init
}

/**
 * Whether a body built here should be deferred instead of turned into a `Response` on the spot.
 *
 * Only the Node bridge can use a deferred body: it writes status + headers + bytes straight to the
 * socket, so the undici `Response` those two helpers used to build (~2us, about a quarter of the
 * request budget on a small text response) was pure loss. Bun and Deno hand the `Response` to their
 * native server, where nothing reads the deferral. Probed once at module load, not per response.
 */
const DEFERS_RESPONSE =
  typeof Reflect.get(globalThis, "Deno") === "undefined" &&
  typeof globalThis.Bun === "undefined" &&
  typeof globalThis.process?.versions?.node === "string"

/**
 * The Node adapter's deferred-response factory, received over the shared-symbol seam rather than a
 * package import - `@nifrajs/node` stays dependency-free from core's runtime and talks to it only
 * through `Symbol.for` marks, so the stand-in it builds (and the ~0.4 KB gzip the class costs) never
 * ships in a Bun/Deno bundle that will never run this branch. `c.json`/`c.text` route the Node fast
 * lane through it: given a status, an owned header record, and the bytes, it returns a `Response`-shaped
 * value the bridge writes straight to the socket (no undici `Response` built, no body stream drained).
 * Absent - no adapter loaded - the two helpers fall back to a real `Response`. Cached on first read;
 * the adapter registers at its own module load, before any request reaches a handler.
 */
const DEFERRED_RESPONDER_KEY = Symbol.for("nifra.deferred.responder")

type DeferredResponder = (body: string, status: number, headers: Record<string, string>) => Response

let deferredResponder: DeferredResponder | undefined

function deferredResponderFor(): DeferredResponder | undefined {
  if (deferredResponder === undefined) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the Node bridge installs this symbol with its response factory.
    deferredResponder = (globalThis as Record<symbol, DeferredResponder | undefined>)[
      DEFERRED_RESPONDER_KEY
    ]
  }
  return deferredResponder
}

/**
 * A header record the deferred response can own outright - a fresh object with lowercase names, since
 * the Node writer mutates it in place to declare `content-length`. `undefined` means the caller's
 * shape (a `Headers`, an entries array) is not worth walking here: those take the `Response` path.
 */
function ownHeaderRecord(
  // `unknown`: the lib's `ResponseInit.headers` is a runtime-specific `HeadersInit` (Bun's vs
  // undici's differ), and this only needs to recognize the plain-record case anyway.
  headers: unknown,
  contentType: string,
): Record<string, string> | undefined {
  if (headers === undefined) return { "content-type": contentType }
  if (typeof headers !== "object" || headers === null || Array.isArray(headers)) return undefined
  if (headers instanceof Headers) return undefined
  const record: Record<string, string> = {}
  let hasContentType = false
  for (const name of Object.keys(headers)) {
    const lower = name.toLowerCase()
    if (lower === "content-type") hasContentType = true
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The other HeadersInit shapes were excluded and the name is an own key.
    record[lower] = (headers as Record<string, string>)[name]!
  }
  if (!hasContentType) record["content-type"] = contentType
  return record
}

/** The content-type the runtime's own `Response` puts on a string body, read off it once. A deferred
 * text response fills it in itself, so it must fill in exactly what the `Response` would have. */
let stringBodyContentType: string | undefined

function responseTextContentType(): string {
  stringBodyContentType ??=
    new Response("").headers.get("content-type") ?? "text/plain;charset=UTF-8"
  return stringBodyContentType
}

/** `c.text`'s own default, unchanged: the explicit one nifra has always declared when the caller
 * passes no headers of their own. */
const TEXT_CONTENT_TYPE = "text/plain; charset=utf-8"

const TEXT_RESPONSE_HEADERS = { "content-type": TEXT_CONTENT_TYPE }

const TEXT_RESPONSE_INIT: ResponseInit = { headers: TEXT_RESPONSE_HEADERS }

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
  declare private readonly maxJsonDepth: number
  declare private lazyTimeoutMs: number | undefined

  constructor(
    source: RequestSource,
    params: Record<string, string>,
    maxBodyBytes: number,
    protoPoisoning?: ProtoPoisoning,
    maxJsonDepth?: number,
    lazyTimeoutMs?: number,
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
    maxJsonDepth?: number,
  )
  constructor(
    source: RequestSource,
    params: Record<string, string>,
    searchOrMaxBodyBytes: string | number | undefined,
    signalOrProtoPoisoning?: AbortSignal | ProtoPoisoning,
    budgetOrMaxJsonDepth?: RequestBudget | number,
    platformOrLazyTimeoutMs?: Platform | number,
    maxBodyBytes?: number,
    protoPoisoning?: ProtoPoisoning,
    maxJsonDepth?: number,
  ) {
    this.source = source
    this.params = params
    if (typeof searchOrMaxBodyBytes === "number") {
      this.maxBodyBytes = searchOrMaxBodyBytes
      this.protoPoisoning =
        typeof signalOrProtoPoisoning === "string" ? signalOrProtoPoisoning : "reject"
      this.maxJsonDepth =
        typeof budgetOrMaxJsonDepth === "number" ? budgetOrMaxJsonDepth : DEFAULT_MAX_JSON_DEPTH
      if (typeof platformOrLazyTimeoutMs === "number" && platformOrLazyTimeoutMs > 0) {
        this.lazyTimeoutMs = platformOrLazyTimeoutMs
      }
      return
    }
    if (searchOrMaxBodyBytes !== undefined) this.searchValue = searchOrMaxBodyBytes
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the short constructor overload accepts a string, and it returned above.
    this.signalValue = signalOrProtoPoisoning as AbortSignal | undefined
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the short constructor overload passes a number for budgetOrMaxJsonDepth, and it returned above.
    this.budgetValue = budgetOrMaxJsonDepth as RequestBudget | undefined
    if (platformOrLazyTimeoutMs !== undefined) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the short constructor overload passes a number for platformOrLazyTimeoutMs, and it returned above.
      this.platformValue = platformOrLazyTimeoutMs as Platform
    }
    this.maxBodyBytes = maxBodyBytes!
    this.protoPoisoning = protoPoisoning ?? "reject"
    this.maxJsonDepth = maxJsonDepth ?? DEFAULT_MAX_JSON_DEPTH
  }

  /**
   * The fast context: `c.signal`/`c.budget` stay unallocated until read (falling back to the
   * never-abort signal and unbounded budget when `lazyTimeoutMs` is unset, or lazily creating a
   * bounded controller/budget on demand when `lazyTimeoutMs > 0`). `search` carries the router's
   * already-split query string when it has one; `undefined` leaves `c.query` to re-scan lazily.
   */
  static native(
    source: RequestSource,
    params: Record<string, string>,
    search: string | undefined,
    maxBodyBytes: number,
    platform?: Platform,
    protoPoisoning?: ProtoPoisoning,
    maxJsonDepth?: number,
    lazyTimeoutMs?: number,
  ): RequestContext {
    const context = new RequestContext(
      source,
      params,
      maxBodyBytes,
      protoPoisoning,
      maxJsonDepth,
      lazyTimeoutMs,
    )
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

  private ensureLazyTimeout(): void {
    if (this.signalValue !== undefined) return
    const timeoutMs = this.lazyTimeoutMs
    if (timeoutMs === undefined || timeoutMs <= 0) return
    const existing = ASYNC_TIMEOUT_STATE.get(this.source)
    if (existing !== undefined) {
      this.signalValue = existing.controller.signal
      this.budgetValue = createRequestBudget({
        deadline: existing.deadline,
        signal: existing.controller.signal,
      })
      return
    }
    const controller = new AbortController()
    pendingLazyController = controller
    this.signalValue = controller.signal
    this.budgetValue = createRequestBudget({
      deadline: Date.now() + timeoutMs,
      signal: controller.signal,
    })
  }

  get signal(): AbortSignal {
    if (this.signalValue === undefined && this.lazyTimeoutMs !== undefined) {
      this.ensureLazyTimeout()
    }
    return this.signalValue ?? getNeverAbortSignal()
  }

  get budget(): RequestBudget {
    if (this.budgetValue === undefined && this.lazyTimeoutMs !== undefined) {
      this.ensureLazyTimeout()
    }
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
      this.maxJsonDepth,
      maxBytes,
    )
  }
}
