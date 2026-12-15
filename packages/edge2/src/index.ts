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
import type { AddRoute } from "./registry.ts"
import {
  type BodySchema,
  type EdgeNotFound,
  failed,
  INVALID_JSON_RESPONSE,
  notFound,
  render,
  slicePathname,
} from "./shared.ts"

/** The request handed to a route. Compact by design: return a value (rendered as JSON) or a
 * `Response` for full control. Reach for `@nifrajs/edge/full` when you need middleware or hooks. */
export interface EdgeContext<Path extends string = string, Body = unknown, Env = unknown> {
  /**
   * The raw `Request`. On a route with no body schema, reading its body directly is held to
   * `maxBodyBytes` like a schema route's: past it the read throws a `413` response.
   */
  readonly request: Request
  /** Runtime bindings received for this request. */
  readonly env: Env | undefined
  /** Address supplied by the serving adapter. */
  readonly clientIp: string | undefined
  /** Retain background work for the lifetime of the platform invocation. */
  readonly waitUntil: (promise: Promise<unknown>) => void
  /** Path parameters, typed from the route pattern (`/users/:id` -> `{ id: string }`). */
  readonly params: Params<Path>
  /** The parsed, schema-validated body, or `undefined` on a route with no body schema. */
  readonly body: Body
  /** The query string parsed to an object, computed on demand. */
  query(): Record<string, QueryValue>
  /** Read a request header (case-insensitive), or `null`. */
  header(name: string): string | null
}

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
  private _req: Request
  private _cap: boolean
  private _max: number
  private _raw: Request | undefined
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
    this._req = request
    this._cap = cap
    this._max = maxBodyBytes
    this.env = platform?.env
    this.clientIp = platform?.clientIp
    this.waitUntil = platform?.waitUntil ?? fallbackWaitUntil
    this.params = params
    this.body = body
  }

  get request(): Request {
    this._raw ??= this._cap ? capBodyBytes(this._req, this._max) : this._req
    return this._raw
  }

  query(): Record<string, QueryValue> {
    return queryObjectOf(searchOf(this._req.url))
  }

  header(name: string): string | null {
    return this._req.headers.get(name)
  }
}

/** A compact fetch-handler server using the shared `@nifrajs/kit` router and bounded body lane. */
export class EdgeServer<Env = unknown> {
  private readonly router = new Router<RouteEntry<Env>>()
  private readonly maxBodyBytes: number
  private readonly protoPoisoning: ProtoPoisoning
  private readonly formOrigins: FormOrigins | undefined
  private readonly onNotFound: EdgeNotFound | undefined

  constructor(options: EdgeOptions = {}) {
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    assertByteLimit(this.maxBodyBytes, "maxBodyBytes")
    this.protoPoisoning = options.protoPoisoning ?? "reject"
    this.formOrigins = options.formOrigins
    this.onNotFound = options.notFound
  }

  /** Compose a route-registration feature function onto this server. */
  use<Out>(plugin: (app: this) => Out): Out {
    return plugin(this)
  }

  private add(method: Method, path: string, entry: RouteEntry<Env>): this {
    if (path.indexOf("?") === -1) this.router.add(method, path, entry)
    else for (const form of expandOptionalParams(path)) this.router.add(method, form, entry)
    return this
  }

  private addBody(
    method: Method,
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    if (typeof a === "function") return this.add(method, path, { handler: a, guardForm: true })
    if (b === undefined) throw new TypeError("route handler is required")
    return this.add(method, path, { bodySchema: a.body, handler: b })
  }

  get<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "GET", Out>
  get<const Path extends string>(path: Path, handler: EdgeHandler<Path, unknown, Env>): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
    return this.add("GET", path, { handler: handler as EdgeHandler<string, unknown, Env> })
  }

  head<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "HEAD", Out>
  head<const Path extends string>(path: Path, handler: EdgeHandler<Path, unknown, Env>): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
    return this.add("HEAD", path, { handler: handler as EdgeHandler<string, unknown, Env> })
  }

  options<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "OPTIONS", Out>
  options<const Path extends string>(path: Path, handler: EdgeHandler<Path, unknown, Env>): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
    return this.add("OPTIONS", path, { handler: handler as EdgeHandler<string, unknown, Env> })
  }

  post<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContext<Path, Body, Env>) => Out,
  ): this & AddRoute<Path, "POST", Out, Input>
  post<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "POST", Out>
  post(
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    return this.addBody("POST", path, a, b)
  }

  put<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContext<Path, Body, Env>) => Out,
  ): this & AddRoute<Path, "PUT", Out, Input>
  put<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "PUT", Out>
  put(
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    return this.addBody("PUT", path, a, b)
  }

  patch<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContext<Path, Body, Env>) => Out,
  ): this & AddRoute<Path, "PATCH", Out, Input>
  patch<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "PATCH", Out>
  patch(
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    return this.addBody("PATCH", path, a, b)
  }

  delete<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContext<Path, Body, Env>) => Out,
  ): this & AddRoute<Path, "DELETE", Out, Input>
  delete<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "DELETE", Out>
  delete(
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    return this.addBody("DELETE", path, a, b)
  }

  private invoke(
    request: Request,
    params: Record<string, string>,
    handler: EdgeHandler<string, unknown, Env>,
    body: unknown,
    cap: boolean,
    platform: Platform<Env> | undefined,
  ): MaybePromise<Response> {
    const ctx = new FastEdgeContext(request, params, body, cap, this.maxBodyBytes, platform)
    let out: unknown
    try {
      out = handler(ctx)
    } catch (err) {
      return failureResponse(err)
    }
    return out instanceof Promise ? out.then(finalizeValue, failureResponse) : finalizeValue(out)
  }

  /** The fetch handler. Not bound - use {@link toFetchHandler} (re-exported) or wrap it yourself. */
  fetch = (request: Request, platform?: Platform<Env>): MaybePromise<Response> => {
    const pathname = slicePathname(request.url)
    const match = this.router.find(request.method, pathname)
    if (!match.found) {
      if (match.reason === "method-not-allowed") {
        return render(plainError(405, "method_not_allowed", { allow: match.allowed.join(", ") }))
      }
      return this.onNotFound === undefined
        ? render(plainError(404, "not_found"))
        : this.onNotFound(request, pathname)
    }
    const params = match.params === EMPTY_PARAMS ? match.params : decodeRouteParams(match.params)
    if (params === null) return render(plainError(400, "malformed_path"))
    const entry = match.payload
    const schema = entry.bodySchema
    if (schema === undefined) {
      if (entry.guardForm && crossSiteFormRefused(request, this.formOrigins)) {
        return render(plainError(403, "forbidden_origin"))
      }
      return this.invoke(request, params, entry.handler, undefined, true, platform)
    }
    const runValidated = (result: StandardResult<unknown>): MaybePromise<Response> =>
      result.issues !== undefined || result.value === undefined
        ? render(plainValidationError(result.issues ?? []))
        : this.invoke(request, params, entry.handler, result.value, false, platform)
    return readBodyFramedNow<Response>(
      request,
      this.maxBodyBytes,
      this.protoPoisoning,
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
      this.formOrigins,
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
