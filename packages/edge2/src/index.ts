import { fallbackWaitUntil, toFetchHandler } from "@nifrajs/kit/edge"
import {
  answerNotFound,
  assertByteLimit,
  capBodyBytes,
  crossSiteFormRefused,
  DEFAULT_MAX_BODY_BYTES,
  type FormOrigins,
  jsonResponse,
  type NotFoundHandler,
  type NotFoundInput,
  notFoundInput,
  type ProtoPoisoning,
  plainError,
  plainValidationError,
  type QueryValue,
  queryObjectOf,
  type ResponseResult,
  readBodyFramed,
  renderResult,
} from "@nifrajs/kit/edge-kit"
import type { Params } from "@nifrajs/kit/paths"
import { decodeRouteParams, expandOptionalParams } from "@nifrajs/kit/pattern"
import type { Method } from "@nifrajs/kit/router"
import { Router } from "@nifrajs/kit/router"
import type { StandardResult, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { Platform } from "@nifrajs/kit/types"
import type { AddRoute } from "./registry.ts"

/** The request handed to a route. Compact by design: no cookies, no response builder - return a
 * value (rendered as JSON) or a `Response` for full control. */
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
  /** An unsafe route with no body schema: no body reader refuses a cross-site form, so `fetch` does. */
  readonly guardForm?: true
}

/** Construction-time options. The defaults mirror `@nifrajs/core`'s `ServerOptions`. */
export interface EdgeOptions {
  /** Maximum request body size in bytes before a `413`. Defaults to 1 MB. */
  readonly maxBodyBytes?: number
  /** Prototype-poisoning policy for JSON bodies. Defaults to `"reject"`. */
  readonly protoPoisoning?: ProtoPoisoning
  /** Other sites whose HTML forms may post to a route. A urlencoded, multipart or `text/plain`
   * request whose `Origin` is another site's, and not listed, is refused with `403`: before the body is
   * read on a body-schema route, and before the handler runs on a `POST`, `PUT`, `PATCH` or `DELETE`
   * route without one. On a route without one, an unsafe request with no content type, which `fetch`
   * with `no-cors` sends, is refused the same way, unless it carries an `Authorization` header whose
   * scheme is not Basic, Digest, Negotiate or NTLM: a script set that one, so a preflight judged it. */
  readonly formOrigins?: FormOrigins
  /** Answers a request no route matched, in place of the default `404` body. Build it with
   * {@link notFound}: `server({ notFound: notFound(handler) })`. */
  readonly notFound?: EdgeNotFound
}

declare const EDGE_NOT_FOUND: unique symbol

/** What {@link notFound} builds for {@link EdgeOptions.notFound}. Opaque: only `notFound()` makes one. */
export type EdgeNotFound = ((
  request: Request,
  pathname: string,
) => Response | Promise<Response>) & {
  readonly [EDGE_NOT_FOUND]: true
}

/** Render a rejection - a `Response` passes through, a plain `ResponseResult` (413 / 415 / 422 / 404
 * / 405 / 500) goes through the SAME renderer the full Server uses, so the wire bytes match. */
const render = (r: Response | ResponseResult): Response =>
  r instanceof Response ? r : renderResult(r)

/** A body-schema wrapper: `{ body }` narrows `c.body` to the schema's output type. */
interface BodySchema<Body, Input = Body> {
  readonly body: StandardSchemaV1<Input, Body>
}

/** A compact fetch server using the shared router and body boundary. */
export class EdgeServer<Env = unknown> {
  readonly #router = new Router<RouteEntry<Env>>()
  readonly #maxBodyBytes: number
  readonly #protoPoisoning: ProtoPoisoning
  readonly #formOrigins: FormOrigins | undefined
  readonly #notFound: EdgeNotFound | undefined

  /** Apply an optional edge feature once during registration. */
  use<Out>(plugin: (app: this) => Out): Out {
    return plugin(this)
  }

  constructor(options: EdgeOptions = {}) {
    this.#maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    // A NaN or negative cap compares false against every length, which turns the limit off.
    assertByteLimit(this.#maxBodyBytes, "maxBodyBytes")
    this.#protoPoisoning = options.protoPoisoning ?? "reject"
    this.#formOrigins = options.formOrigins
    this.#notFound = options.notFound
  }

  #route(method: Method, path: string, entry: RouteEntry<Env>): this {
    for (const form of expandOptionalParams(path)) this.#router.add(method, form, entry)
    return this
  }

  // Body-less verbs: handler only.
  get<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "GET", Out>
  get<const Path extends string>(path: Path, handler: EdgeHandler<Path, unknown, Env>): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
    return this.#route("GET", path, { handler: handler as EdgeHandler<string, unknown, Env> })
  }
  head<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "HEAD", Out>
  head<const Path extends string>(path: Path, handler: EdgeHandler<Path, unknown, Env>): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
    return this.#route("HEAD", path, { handler: handler as EdgeHandler<string, unknown, Env> })
  }
  options<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContext<Path, unknown, Env>) => Out,
  ): this & AddRoute<Path, "OPTIONS", Out>
  options<const Path extends string>(path: Path, handler: EdgeHandler<Path, unknown, Env>): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
    return this.#route("OPTIONS", path, { handler: handler as EdgeHandler<string, unknown, Env> })
  }

  // Body-bearing verbs: `(path, handler)` or `(path, { body }, handler)`, with `c.body` narrowed.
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
    return this.#bodyRoute("POST", path, a, b)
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
    return this.#bodyRoute("PUT", path, a, b)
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
    return this.#bodyRoute("PATCH", path, a, b)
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
    return this.#bodyRoute("DELETE", path, a, b)
  }

  /** Shared body-verb registration: build the entry WITHOUT a `bodySchema` key when there is none,
   * rather than setting it to `undefined` - the schema-present branch is the only one that pays for
   * the validation lane. */
  #bodyRoute(
    method: Method,
    path: string,
    a: BodySchema<unknown> | EdgeHandler<string, unknown, Env>,
    b?: EdgeHandler<string, unknown, Env>,
  ): this {
    if (typeof a === "function") return this.#route(method, path, { handler: a, guardForm: true })
    if (b === undefined) throw new TypeError("route handler is required")
    return this.#route(method, path, { bodySchema: a.body, handler: b })
  }

  /** The fetch handler. Not bound - use {@link toFetchHandler} (re-exported) or wrap it yourself. */
  fetch = async (request: Request, platform?: Platform<Env>): Promise<Response> => {
    const url = new URL(request.url)
    const pathname = url.pathname
    const match = this.#router.find(request.method, pathname)
    if (!match.found) {
      // Distinguish a wrong method (405 + `Allow`) from a missing route (404), exactly as the full
      // Server does - a naked router would collapse both to 404.
      if (match.reason === "method-not-allowed") {
        return render(plainError(405, "method_not_allowed", { allow: match.allowed.join(", ") }))
      }
      return this.#notFound?.(request, pathname) ?? render(plainError(404, "not_found"))
    }
    // Decoded as core decodes them, so a route answers the same on both: `a%20b` is `a b`, and a
    // malformed escape is a 400 rather than a raw capture.
    const params = decodeRouteParams(match.params)
    if (params === null) return render(plainError(400, "malformed_path"))
    const { bodySchema, handler, guardForm } = match.payload

    const maxBodyBytes = this.#maxBodyBytes
    const dispatch = async (body: unknown, cap: boolean): Promise<Response> => {
      let raw: Request | undefined
      const c: EdgeContext<string, unknown, Env> = {
        env: platform?.env,
        waitUntil: platform?.waitUntil ?? fallbackWaitUntil,
        clientIp: platform?.clientIp,
        // Built on first access, so a handler that never reads the request pays nothing for the cap.
        get request() {
          raw ??= cap ? capBodyBytes(request, maxBodyBytes) : request
          return raw
        },
        params,
        body,
        query: () => queryObjectOf(url.search),
        header: (name) => request.headers.get(name),
      }
      // Serializing the handler's value is inside the boundary: a cycle is a 500 too. A `bigint` is
      // its decimal string, as on core.
      try {
        const out = await handler(c)
        if (out instanceof Response) return out
        // Core answers a handler that returns nothing with an empty 204.
        return out === undefined ? new Response(null, { status: 204 }) : jsonResponse(out)
      } catch (err) {
        return failureResponse(err)
      }
    }

    if (bodySchema === undefined) {
      return guardForm && crossSiteFormRefused(request, this.#formOrigins)
        ? render(plainError(403, "forbidden_origin"))
        : dispatch(undefined, true)
    }

    // The body trust boundary IS the shipped lane: `readBodyFramed` does the content-type dispatch,
    // the bounded read + Content-Length pre-reject, and the prototype-poisoning guard. This layers
    // only the route's own Standard Schema validation on the guarded value.
    return readBodyFramed<Response>(
      request,
      maxBodyBytes,
      this.#protoPoisoning,
      async (parsed) => {
        let result: StandardResult<unknown>
        try {
          result = await bodySchema["~standard"].validate(parsed)
        } catch (err) {
          return failureResponse(err)
        }
        if (result.issues !== undefined || result.value === undefined) {
          return render(plainValidationError(result.issues ?? []))
        }
        return dispatch(result.value, false)
      },
      render,
      () => render(plainError(400, "invalid_json")),
      bodySchema,
      this.#formOrigins,
    )
  }
}

/**
 * Answer requests no route matched with a handler of your own: `server({ notFound: notFound(handler) })`.
 *
 * The handler runs under the rules of `notFound()` from `@nifrajs/kit/not-found`, imported rather
 * than restated: for a `404` only (a wrong method stays a `405`), with the request line and headers
 * but never the body; a `2xx` answer is sent as a `404`; `undefined` is the default `404`. There is
 * no logger here, so a throw or a non-`Response` value is the same plain `500` a route's fault is.
 * An app that does not import this ships none of it.
 */
export function notFound(handler: NotFoundHandler): EdgeNotFound {
  if (typeof handler !== "function") throw new TypeError("notFound() needs a handler function")
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: brands the validated notFound adapter for server({ notFound }).
  return ((request: Request, pathname: string) =>
    answerNotFound(
      handler,
      notFoundInput(request, pathname, undefined),
      render,
      failed,
    )) as EdgeNotFound
}

/** A thrown `Response` is an early exit; any other failure is the flat 500, as on core. */
const failed = (): Response => render(plainError(500, "internal_error"))
const failureResponse = (err: unknown): Response => (err instanceof Response ? err : failed())

/** Create a compact edge server. */
export function server<Env = unknown>(options?: EdgeOptions): EdgeServer<Env> {
  return new EdgeServer<Env>(options)
}

export type {
  Method,
  NotFoundHandler,
  NotFoundInput,
  Params,
  Platform,
  QueryValue,
  StandardSchemaV1,
}
export { toFetchHandler }
