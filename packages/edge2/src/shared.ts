import {
  answerNotFound,
  type NotFoundHandler,
  notFoundInput,
  plainError,
  type ResponseResult,
  renderResult,
} from "@nifrajs/kit/edge-kit"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"

declare const EDGE_NOT_FOUND: unique symbol

/** What {@link notFound} builds for `EdgeOptions.notFound`. Opaque: only `notFound()` makes one. */
export type EdgeNotFound = ((
  request: Request,
  pathname: string,
) => Response | Promise<Response>) & {
  readonly [EDGE_NOT_FOUND]: true
}

/** A body-schema wrapper: `{ body }` narrows `c.body` to the schema's output type. */
export interface BodySchema<Body, Input = Body> {
  readonly body: StandardSchemaV1<Input, Body>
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
