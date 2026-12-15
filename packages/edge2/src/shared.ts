import {
  answerNotFound,
  type NotFoundHandler,
  notFoundInput,
  plainError,
  type QueryValue,
  type ResponseResult,
  renderResult,
} from "@nifrajs/kit/edge-kit"
import type { Params } from "@nifrajs/kit/paths"
import type { Method } from "@nifrajs/kit/router"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { AddRoute } from "./registry.ts"

declare const EDGE_NOT_FOUND: unique symbol

/** What {@link notFound} builds for `EdgeOptions.notFound`. Opaque: only `notFound()` makes one. */
export type EdgeNotFound = ((
  request: Request,
  pathname: string,
) => Response | Promise<Response>) & {
  readonly [EDGE_NOT_FOUND]: true
}

/** Shared request context fields common to `@nifrajs/edge` and `@nifrajs/edge/full`. */
export interface BaseEdgeContext<Path extends string = string, Body = unknown, Env = unknown> {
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

/** Context type parameterized by optional server extensions (`@nifrajs/edge/full`). */
export type EdgeContextOf<
  Path extends string = string,
  Body = unknown,
  Env = unknown,
  Extra extends object = object,
> = BaseEdgeContext<Path, Body, Env> & Extra

/** A body-schema wrapper: `{ body }` narrows `c.body` to the schema's output type. */
export interface BodySchema<Body, Input = Body> {
  readonly body: StandardSchemaV1<Input, Body>
}

type AnyEdgeHandler<Env, Extra extends object> = (
  c: EdgeContextOf<string, unknown, Env, Extra>,
) => unknown | Promise<unknown>

/** Shared HTTP verb registration shared by lean `@nifrajs/edge` and `@nifrajs/edge/full`. */
export abstract class EdgeRouteHost<Env = unknown, Extra extends object = object> {
  protected abstract addRoute(
    method: Method,
    path: string,
    handler: AnyEdgeHandler<Env, Extra>,
    bodySchema: StandardSchemaV1<unknown> | undefined,
    guardForm: true | undefined,
  ): this

  #bodyRoute(
    method: Method,
    path: string,
    a: BodySchema<unknown> | AnyEdgeHandler<Env, Extra>,
    b?: AnyEdgeHandler<Env, Extra>,
  ): this {
    if (typeof a === "function") return this.addRoute(method, path, a, undefined, true)
    if (b === undefined) throw new TypeError("route handler is required")
    return this.addRoute(method, path, b, a.body, undefined)
  }

  get<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => Out,
  ): this & AddRoute<Path, "GET", Out>
  get<const Path extends string>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => unknown | Promise<unknown>,
  ): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
    return this.addRoute("GET", path, handler as AnyEdgeHandler<Env, Extra>, undefined, undefined)
  }

  head<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => Out,
  ): this & AddRoute<Path, "HEAD", Out>
  head<const Path extends string>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => unknown | Promise<unknown>,
  ): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
    return this.addRoute("HEAD", path, handler as AnyEdgeHandler<Env, Extra>, undefined, undefined)
  }

  options<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => Out,
  ): this & AddRoute<Path, "OPTIONS", Out>
  options<const Path extends string>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => unknown | Promise<unknown>,
  ): this {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route table erases Path; the router only invokes handler with params matched from path.
    return this.addRoute(
      "OPTIONS",
      path,
      handler as AnyEdgeHandler<Env, Extra>,
      undefined,
      undefined,
    )
  }

  post<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContextOf<Path, Body, Env, Extra>) => Out,
  ): this & AddRoute<Path, "POST", Out, Input>
  post<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => Out,
  ): this & AddRoute<Path, "POST", Out>
  post(
    path: string,
    a: BodySchema<unknown> | AnyEdgeHandler<Env, Extra>,
    b?: AnyEdgeHandler<Env, Extra>,
  ): this {
    return this.#bodyRoute("POST", path, a, b)
  }

  put<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContextOf<Path, Body, Env, Extra>) => Out,
  ): this & AddRoute<Path, "PUT", Out, Input>
  put<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => Out,
  ): this & AddRoute<Path, "PUT", Out>
  put(
    path: string,
    a: BodySchema<unknown> | AnyEdgeHandler<Env, Extra>,
    b?: AnyEdgeHandler<Env, Extra>,
  ): this {
    return this.#bodyRoute("PUT", path, a, b)
  }

  patch<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContextOf<Path, Body, Env, Extra>) => Out,
  ): this & AddRoute<Path, "PATCH", Out, Input>
  patch<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => Out,
  ): this & AddRoute<Path, "PATCH", Out>
  patch(
    path: string,
    a: BodySchema<unknown> | AnyEdgeHandler<Env, Extra>,
    b?: AnyEdgeHandler<Env, Extra>,
  ): this {
    return this.#bodyRoute("PATCH", path, a, b)
  }

  delete<const Path extends string, Body, Out, Input = Body>(
    path: Path,
    schema: BodySchema<Body, Input>,
    handler: (c: EdgeContextOf<Path, Body, Env, Extra>) => Out,
  ): this & AddRoute<Path, "DELETE", Out, Input>
  delete<const Path extends string, Out>(
    path: Path,
    handler: (c: EdgeContextOf<Path, unknown, Env, Extra>) => Out,
  ): this & AddRoute<Path, "DELETE", Out>
  delete(
    path: string,
    a: BodySchema<unknown> | AnyEdgeHandler<Env, Extra>,
    b?: AnyEdgeHandler<Env, Extra>,
  ): this {
    return this.#bodyRoute("DELETE", path, a, b)
  }
}

/** Render a rejection - a `Response` passes through, a plain `ResponseResult` (413 / 415 / 422 / 404
 * / 405 / 500) goes through the SAME renderer the full Server uses, so the wire bytes match. */
export const render = (r: Response | ResponseResult): Response =>
  r instanceof Response ? r : renderResult(r)

export const INVALID_JSON_RESPONSE = (): Response => render(plainError(400, "invalid_json"))

/** A thrown `Response` is an early exit; any other failure is the flat 500, as on core. */
export const failed = (): Response => render(plainError(500, "internal_error"))

export function slicePathname(rawUrl: string): string {
  const schemeEnd = rawUrl.indexOf("://")
  const start = schemeEnd === -1 ? rawUrl.indexOf("/") : rawUrl.indexOf("/", schemeEnd + 3)
  if (start === -1) return "/"
  const fragment = rawUrl.indexOf("#", start)
  const end = fragment === -1 ? rawUrl.length : fragment
  const question = rawUrl.indexOf("?", start)
  return rawUrl.slice(start, question !== -1 && question < end ? question : end)
}

/**
 * Answer requests no route matched with a handler of your own: `server({ notFound: notFound(handler) })`.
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
