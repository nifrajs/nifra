import { fallbackWaitUntil, toFetchHandler } from "@nifrajs/kit/edge"
import {
  assertByteLimit,
  capBodyBytes,
  crossSiteFormRefused,
  DEFAULT_MAX_BODY_BYTES,
  type FormOrigins,
  jsonResponse,
  type NotFoundHandler,
  type NotFoundInput,
  type ProtoPoisoning,
  plainError,
  plainValidationError,
  type QueryValue,
  queryObjectOf,
  readBodyFramedNow,
  searchOf,
} from "@nifrajs/kit/edge-kit"
import type { Params } from "@nifrajs/kit/paths"
import { decodeRouteParams, expandOptionalParams } from "@nifrajs/kit/pattern"
import { EMPTY_PARAMS, type Method, Router } from "@nifrajs/kit/router"
import type { StandardResult, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { MaybePromise, Platform } from "@nifrajs/kit/types"
import {
  type BaseEdgeContext,
  type EdgeNotFound,
  EdgeRouteHost,
  failed,
  INVALID_JSON_RESPONSE,
  notFound,
  render,
  slicePathname,
} from "./shared.ts"

/** The request handed to a route. Compact by design: return a value (rendered as JSON) or a
 * `Response` for full control. Reach for `@nifrajs/edge/full` when you need middleware or hooks. */
export type EdgeContext<
  Path extends string = string,
  Body = unknown,
  Env = unknown,
> = BaseEdgeContext<Path, Body, Env>

/** A route handler: returns a value (rendered as JSON), a `Response`, or a promise of either. A
 * thrown `Response` is sent as-is; any other throw becomes a `500`. */
export type EdgeHandler<Path extends string = string, Body = unknown, Env = unknown> = (
  c: EdgeContext<Path, Body, Env>,
) => unknown | Promise<unknown>

interface RouteEntry<Env> {
  readonly bodySchema?: StandardSchemaV1<unknown>
  readonly handler: EdgeHandler<string, unknown, Env>
  readonly guardForm?: true
}

/** Construction-time options. The defaults mirror `@nifrajs/core`'s `ServerOptions`. */
export interface EdgeOptions {
  /** Maximum request body size in bytes before a `413`. Defaults to 1 MB. */
  readonly maxBodyBytes?: number
  /** Prototype-poisoning policy for JSON bodies. Defaults to `"reject"`. */
  readonly protoPoisoning?: ProtoPoisoning
  /** Other sites whose HTML forms may post to a route. */
  readonly formOrigins?: FormOrigins
  /** Answers a request no route matched, in place of the default `404` body. Build it with
   * {@link notFound}: `server({ notFound: notFound(handler) })`. */
  readonly notFound?: EdgeNotFound
}

const failureResponse = (err: unknown): Response => (err instanceof Response ? err : failed())

const finalizeValue = (out: unknown): Response => {
  try {
    if (out instanceof Response) return out
    return out === undefined ? new Response(null, { status: 204 }) : jsonResponse(out)
  } catch (err) {
    return failureResponse(err)
  }
}

class FastEdgeContext<Env> implements EdgeContext<string, unknown, Env> {
  readonly #request: Request
  readonly #cap: boolean
  readonly #maxBodyBytes: number
  #rawRequest: Request | undefined
  readonly env: Env | undefined
  readonly clientIp: string | undefined
  readonly waitUntil: (promise: Promise<unknown>) => void
  readonly params: Record<string, string>
  readonly body: unknown

  constructor(
    request: Request,
    params: Record<string, string>,
    body: unknown,
    cap: boolean,
    maxBodyBytes: number,
    platform: Platform<Env> | undefined,
  ) {
    this.#request = request
    this.#cap = cap
    this.#maxBodyBytes = maxBodyBytes
    this.env = platform?.env
    this.clientIp = platform?.clientIp
    this.waitUntil = platform?.waitUntil ?? fallbackWaitUntil
    this.params = params
    this.body = body
  }

  get request(): Request {
    this.#rawRequest ??= this.#cap ? capBodyBytes(this.#request, this.#maxBodyBytes) : this.#request
    return this.#rawRequest
  }

  query(): Record<string, QueryValue> {
    return queryObjectOf(searchOf(this.#request.url))
  }

  header(name: string): string | null {
    return this.#request.headers.get(name)
  }
}

/** A compact fetch-handler server using the shared `@nifrajs/kit` router and bounded body lane. */
export class EdgeServer<Env = unknown> extends EdgeRouteHost<Env> {
  readonly #router = new Router<RouteEntry<Env>>()
  readonly #maxBodyBytes: number
  readonly #protoPoisoning: ProtoPoisoning
  readonly #formOrigins: FormOrigins | undefined
  readonly #notFound: EdgeNotFound | undefined

  constructor(options: EdgeOptions = {}) {
    super()
    this.#maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    assertByteLimit(this.#maxBodyBytes, "maxBodyBytes")
    this.#protoPoisoning = options.protoPoisoning ?? "reject"
    this.#formOrigins = options.formOrigins
    this.#notFound = options.notFound
  }

  /** Compose a route-registration feature function onto this server. */
  use<Out>(plugin: (app: this) => Out): Out {
    return plugin(this)
  }

  protected override addRoute(
    method: Method,
    path: string,
    handler: EdgeHandler<string, unknown, Env>,
    bodySchema: StandardSchemaV1<unknown> | undefined,
    guardForm: true | undefined,
  ): this {
    const entry: RouteEntry<Env> =
      bodySchema !== undefined
        ? { bodySchema, handler }
        : guardForm === true
          ? { handler, guardForm }
          : { handler }
    if (path.indexOf("?") === -1) this.#router.add(method, path, entry)
    else for (const form of expandOptionalParams(path)) this.#router.add(method, form, entry)
    return this
  }

  #invoke(
    request: Request,
    params: Record<string, string>,
    handler: EdgeHandler<string, unknown, Env>,
    body: unknown,
    cap: boolean,
    platform: Platform<Env> | undefined,
  ): MaybePromise<Response> {
    const ctx = new FastEdgeContext(request, params, body, cap, this.#maxBodyBytes, platform)
    let out: unknown
    try {
      out = handler(ctx)
    } catch (err) {
      return failureResponse(err)
    }
    return out instanceof Promise ? out.then(finalizeValue, failureResponse) : finalizeValue(out)
  }

  /** The fetch handler. Not bound - use {@link toFetchHandler} (re-exported) or wrap it yourself. */
  fetch: {
    (request: Request): Promise<Response>
    (request: Request, platform?: Platform<Env>): Promise<Response>
  } = (request: Request, platform?: Platform<Env>): Promise<Response> => {
    // Always a promise, as `@nifrajs/edge` promises; `Promise.resolve` costs less than `async`.
    try {
      const out = this.#dispatch(request, platform)
      return out instanceof Promise ? out : Promise.resolve(out)
    } catch (err) {
      return Promise.reject(err)
    }
  }

  #dispatch(request: Request, platform: Platform<Env> | undefined): MaybePromise<Response> {
    const pathname = slicePathname(request.url)
    const match = this.#router.find(request.method, pathname)
    if (!match.found) {
      if (match.reason === "method-not-allowed") {
        return render(plainError(405, "method_not_allowed", { allow: match.allowed.join(", ") }))
      }
      return this.#notFound === undefined
        ? render(plainError(404, "not_found"))
        : this.#notFound(request, pathname)
    }
    const params = match.params === EMPTY_PARAMS ? match.params : decodeRouteParams(match.params)
    if (params === null) return render(plainError(400, "malformed_path"))
    const entry = match.payload
    const schema = entry.bodySchema
    if (schema === undefined) {
      if (entry.guardForm && crossSiteFormRefused(request, this.#formOrigins)) {
        return render(plainError(403, "forbidden_origin"))
      }
      return this.#invoke(request, params, entry.handler, undefined, true, platform)
    }
    const runValidated = (result: StandardResult<unknown>): MaybePromise<Response> =>
      result.issues !== undefined || result.value === undefined
        ? render(plainValidationError(result.issues ?? []))
        : this.#invoke(request, params, entry.handler, result.value, false, platform)
    return readBodyFramedNow<Response>(
      request,
      this.#maxBodyBytes,
      this.#protoPoisoning,
      (parsed) => {
        let validated: MaybePromise<StandardResult<unknown>>
        try {
          validated = schema["~standard"].validate(parsed)
        } catch (err) {
          return failureResponse(err)
        }
        return validated instanceof Promise
          ? validated.then(runValidated, failureResponse)
          : runValidated(validated)
      },
      render,
      INVALID_JSON_RESPONSE,
      schema,
      this.#formOrigins,
    )
  }
}

/** Create a compact edge server. */
export function server<Env = unknown>(options?: EdgeOptions): EdgeServer<Env> {
  return new EdgeServer<Env>(options)
}

export type {
  EdgeNotFound,
  Method,
  NotFoundHandler,
  NotFoundInput,
  Params,
  Platform,
  QueryValue,
  StandardSchemaV1,
}
export { notFound, toFetchHandler }
