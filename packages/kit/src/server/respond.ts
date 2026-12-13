import { residentBodiesRecorded } from "../mount.ts"
import type { CtxSet, RawContext } from "../types.ts"
import { plainError } from "./http.ts"
import { jsonResponse } from "./json-response.ts"
import { jsonText } from "./json-text.ts"
import {
  applySetToResponse,
  headersInit,
  JSON_CT_HEADERS,
  JSON_INIT_200,
  plainRenderSet,
  staticJsonResponse,
  withJsonContentType,
  withStaticHeaderInit,
  withStatics,
} from "./render-headers.ts"
import {
  denoResponseWithJsonBody,
  IS_BUN,
  IS_DENO,
  jsonResponseWithOwnHeaders,
  responseJsonContentType,
} from "./render-json.ts"
import { residentBodyText } from "./resident-body-text.ts"
import {
  claimHandedOver,
  isBodylessStatus,
  normalizeBodylessResponse,
  ownedBy,
  responseBodyUsed,
  withBody,
  writableResponse,
} from "./response-ownership.ts"
import type { ResponseBodyTagOption } from "./response-tag.ts"
import { bufferedPageResponse, tagged, withResidentText } from "./response-tag.ts"
import type { HandlerResult, ResponseResult } from "./runtime-core.ts"
import {
  CONTEXT_REQUEST,
  CONTEXT_SET,
  EMPTY_RESPONSE_CONTROLS,
  isResponseResult,
  JSON_CONTENT_TYPE,
} from "./runtime-core.ts"
import type { StaticResponseHeaders } from "./static-headers.ts"

export {
  applySetToResponse,
  applyStaticResponseHeaders,
  buildStaticResponseHeaders,
  RESPONSE_OWNED_HEADERS,
} from "./render-headers.ts"
export { responseJsonContentType } from "./render-json.ts"
export {
  claimHandedOver,
  normalizeBodylessResponse,
  recordResidentTexts,
  rememberRenderedResponse,
  residentText,
  residentTextsOn,
  responseBodyUsed,
  writableResponse,
} from "./response-ownership.ts"
export type { RenderJson, ResponseBodyOwner } from "./response-tag.ts"
export {
  markTaggedResponse,
  renderedFor,
  tagged,
  taggedResponseBody,
  taggedResponseOwner,
} from "./response-tag.ts"
/** Reject reused bodies before returning a replacement response from a hook. */
export function handedBackResponse(response: Response, request: Request): Response {
  return claimHandedOver(response)
    ? writableResponse(response, request)
    : toResponse(SENT_BODY, EMPTY_RESPONSE_CONTROLS, false, undefined, request)
}
/** A plain 200 JSON response. On Bun and Deno the native `Response.json` beats a hand-inlined
 * stringify + Response construction; on Node undici's is 18-26% slower than stringify into the
 * prebuilt init. Both keep the exact body/content-type contract. */
function plainJsonResponse(result: object): Response {
  // `undefined` from stringify (a `toJSON` returning nothing) keeps `Response.json`'s TypeError.
  if (IS_BUN || IS_DENO) return jsonResponse(result)
  const body: string | undefined = jsonText(result)
  if (body === undefined) return jsonResponse(result)
  // Unhandled errors are logged and replaced with the fixed internal_error response upstream.
  // codeql[js/stack-trace-exposure]
  const response = new Response(body, JSON_INIT_200)
  if (residentBodiesRecorded) residentBodyText.set(response, body)
  return response
}
/** Fused-lane respond when `c.set` is untouched; keep the generic fallback for non-JSON values. */
export function fusedRespondNoSet(
  result: unknown,
  tagResponseBody: ResponseBodyTagOption = false,
  statics?: StaticResponseHeaders,
  unstamped = false,
  request?: Request,
): Response {
  if (
    typeof result === "object" &&
    result !== null &&
    !(result instanceof Response) &&
    !isResponseResult(result)
  ) {
    if (unstamped && !tagResponseBody && statics === undefined)
      return withBody(plainJsonResponse(result), true)

    if (statics !== undefined && IS_DENO && !tagResponseBody) {
      const response = jsonResponse(result)
      // Indexed for the same reason as `applyStaticDefaults`: pair destructuring is a second
      // iterator walk per header.
      for (let i = 0; i < statics.entries.length; i++) {
        const entry = statics.entries[i]!
        response.headers.set(entry[0], entry[1])
      }
      return withBody(response)
    }
    if (tagResponseBody || statics !== undefined) {
      const body: string | undefined = jsonText(result)
      const rendered =
        body !== undefined &&
        statics === undefined &&
        request !== undefined &&
        typeof tagResponseBody === "object"
          ? tagResponseBody.renderJson?.(body, 200, request, unstamped, tagResponseBody)
          : undefined
      if (rendered !== undefined) return rendered
      if (body !== undefined)
        return tagged(
          statics === undefined
            ? new Response(body, JSON_INIT_200)
            : tagResponseBody
              ? staticJsonResponse(body, 200, statics, JSON_CONTENT_TYPE, statics.jsonInit200)
              : staticJsonResponse(
                  body,
                  200,
                  statics,
                  responseJsonContentType(),
                  statics.responseJsonInit200(),
                ),
          body,
          tagResponseBody,
        )
    }
    return withBody(
      statics === undefined
        ? plainJsonResponse(result)
        : jsonResponse(result, statics.responseJsonInit200()),
    )
  }
  return toResponse(result, EMPTY_RESPONSE_CONTROLS, tagResponseBody, statics, request)
}
/** Fused-lane respond with a context: read `c.set` once; untouched (the common case) -> the fast
 * JSON respond; touched -> the generic `toResponse` with those controls (statuses, headers, cookies). */
export function fusedRespond(
  result: unknown,
  ctx: RawContext,
  tagResponseBody: ResponseBodyTagOption = false,
  statics?: StaticResponseHeaders,
  unstamped = false,
): Response {
  const set = ctx[CONTEXT_SET]()
  if (
    set === undefined &&
    statics === undefined &&
    !tagResponseBody &&
    result instanceof Response &&
    !isResponseResult(result) &&
    !responseBodyUsed(result)
  ) {
    if (!isBodylessStatus(result.status)) return result
    return normalizeBodylessResponse(result, unstamped ? undefined : ctx[CONTEXT_REQUEST])
  }
  const request = unstamped ? undefined : ctx[CONTEXT_REQUEST]
  if (set === undefined)
    return fusedRespondNoSet(result, tagResponseBody, statics, unstamped, request)
  return toResponse(result, set, tagResponseBody, statics, request, unstamped)
}
/** Render a handler value, preserving explicit responses and queued response controls. */
export function toResponse(
  result: HandlerResult,
  set: CtxSet,
  tagResponseBody: ResponseBodyTagOption = false,
  statics?: StaticResponseHeaders,
  request?: Request,
  unstamped = false,
): Response {
  if (isResponseResult(result)) {
    const plain = result.plain
    if (plain !== undefined) {
      return toResponse(
        plain.body,
        plainRenderSet(plain, set),
        tagResponseBody,
        statics,
        request,
        unstamped,
      )
    }
    // A buffered page is built from the body it reports, so the bytes its hooks see are the ones sent.
    const owner = typeof tagResponseBody === "object" ? tagResponseBody : undefined
    const page = owner === undefined ? undefined : result.toNodeBody?.()
    const response =
      owner !== undefined &&
      page !== undefined &&
      typeof page.body === "string" &&
      !isBodylessStatus(page.status)
        ? bufferedPageResponse({ ...page, body: page.body }, owner)
        : result.toResponse()
    return withStatics(
      applySetToResponse(normalizeBodylessResponse(response, request), set, request),
      statics,
      request,
    )
  }
  if (result instanceof Response) {
    if (responseBodyUsed(result)) {
      return toResponse(SENT_BODY, EMPTY_RESPONSE_CONTROLS, false, statics, request)
    }
    return withResidentText(
      withStatics(
        applySetToResponse(normalizeBodylessResponse(result, request), set, request),
        statics,
        request,
      ),
      result,
      typeof tagResponseBody === "object" ? tagResponseBody : undefined,
    )
  }
  return renderValue(result, set, tagResponseBody, statics, request, unstamped)
}
/** Render a framework result without request-specific overrides. */
export function renderResult(result: ResponseResult): Response {
  const plain = result.plain
  return plain === undefined
    ? normalizeBodylessResponse(result.toResponse())
    : renderValue(
        plain.body,
        plainRenderSet(plain, EMPTY_RESPONSE_CONTROLS),
        false,
        undefined,
        undefined,
      )
}
/** The JSON lane: a value that is neither a `Response` nor a response result, rendered with the
 * request's status, headers and cookies. */
function renderValue(
  result: unknown,
  set: CtxSet,
  tagResponseBody: ResponseBodyTagOption,
  statics: StaticResponseHeaders | undefined,
  request: Request | undefined,
  unstamped = false,
): Response {
  // The static tier only changes WHICH prebuilt header shape the branches below reach for: the
  // request's own headers are folded on top of the declared defaults once, here.
  const own = headersInit(set)
  const headers = statics === undefined ? own : withStaticHeaderInit(own, statics)
  const jsonCtHeaders = statics === undefined ? JSON_CT_HEADERS : statics.jsonHeaders
  const status = set.status ?? (result === undefined ? 204 : 200)
  if (status === 204 || status === 205 || status === 304) {
    return ownedBy(
      new Response(null, headers === undefined ? { status } : { status, headers }),
      request,
    )
  }
  if (
    own !== undefined &&
    !(own instanceof Headers) &&
    statics === undefined &&
    (set._cookies === undefined || set._cookies.length === 0) &&
    (IS_BUN || IS_DENO) &&
    !tagResponseBody &&
    typeof result === "object" &&
    result !== null
  ) {
    return jsonResponseWithOwnHeaders(result, status, own, unstamped)
  }
  if (own === undefined && result !== undefined) {
    const body: string | undefined = jsonText(result)
    if (body !== undefined) {
      const rendered =
        statics === undefined && request !== undefined && typeof tagResponseBody === "object"
          ? tagResponseBody.renderJson?.(body, status, request, unstamped, tagResponseBody)
          : undefined
      if (rendered !== undefined) return rendered
      const init: ResponseInit =
        status === 200
          ? (statics?.jsonInit200 ?? JSON_INIT_200)
          : { status, headers: jsonCtHeaders }
      return tagged(
        statics === undefined
          ? // lgtm [js/stack-trace-exposure] the serialized body is not a caught error stack.
            new Response(body, init)
          : staticJsonResponse(body, status, statics, JSON_CONTENT_TYPE, init),
        body,
        tagResponseBody,
        unstamped,
      )
    }
  }
  const init: ResponseInit = headers === undefined ? { status } : { status, headers }
  if (result === undefined) return ownedBy(new Response(null, init), request)
  if (tagResponseBody) {
    const body: string | undefined = jsonText(result)
    if (body !== undefined) {
      const response =
        IS_DENO && !(headers instanceof Headers)
          ? denoResponseWithJsonBody(body, status, headers!, JSON_CONTENT_TYPE)
          : // lgtm [js/stack-trace-exposure] the serialized body is not a caught error stack.
            new Response(body, { status, headers: withJsonContentType(headers) })
      return tagged(
        response,
        body,
        typeof tagResponseBody === "object" ? tagResponseBody : undefined,
      )
    }
  }
  if (IS_DENO && headers !== undefined && !(headers instanceof Headers)) {
    // Deno's own `Response.json` then header writes measured ~10% under stringify, construction and
    // the same writes plus a content-type one; a declared content-type still overrides the default.
    return jsonResponseWithOwnHeaders(result, status, headers, unstamped)
  }
  return withBody(jsonResponse(result, init), unstamped)
}
/** What a handler's Response renders as when its body was already sent: a runtime refuses to send it
 * again, and the headers it carries were written for the request it already answered. */
export const SENT_BODY = plainError(500, "internal_error")
