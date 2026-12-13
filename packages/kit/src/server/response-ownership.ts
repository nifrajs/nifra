import { hasResidentBody, markResidentBody, residentBodiesRecorded } from "../mount.ts"
import { NODE_BRIDGE_MARKER_KEYS } from "./bridge-markers.ts"
import { residentBodyText } from "./resident-body-text.ts"
/** Shared adapter key for already serialized response bytes. */
export const RESPONSE_BODY = Symbol.for(NODE_BRIDGE_MARKER_KEYS.responseBody)

const WRITABLE_BODY_RESPONSES = new WeakSet<Response>()

const REQUEST_OWNED = new WeakMap<Response, Request>()
/** Associate a framework-created response with the request allowed to mutate it. */
export function ownedBy(response: Response, request: Request | undefined): Response {
  if (request !== undefined) REQUEST_OWNED.set(response, request)
  return response
}
/** Record a Response the framework constructed: one built with a body is single-use and writable. */
export function rememberRenderedResponse(response: Response, hasBody: boolean): Response {
  if (hasBody) WRITABLE_BODY_RESPONSES.add(response)
  return response
}
/** Record serialized bodies when response hooks or an in-process client can consume the mark. */
export function withBody(response: Response, unstamped = false): Response {
  return unstamped && !residentBodiesRecorded ? response : markResidentBody(response)
}
const HEADER_MUTABILITY_PROBE = "x-nifra-header-probe"
/** Whether `headers` takes writes. A guarded `Headers` rejects the first one, so the probe changes
 * nothing either way. */
function headersTakeWrites(headers: Headers): boolean {
  try {
    const previous = headers.get(HEADER_MUTABILITY_PROBE)
    headers.set(HEADER_MUTABILITY_PROBE, "1")
    if (previous === null) headers.delete(HEADER_MUTABILITY_PROBE)
    else headers.set(HEADER_MUTABILITY_PROBE, previous)
  } catch {
    return false
  }
  return true
}
/** Reuse a response only when the current request can safely change its headers. */
export function writableResponse(response: Response, request?: Request): Response {
  if (hasResidentBody(response) || WRITABLE_BODY_RESPONSES.has(response)) return response
  if (response.body === null) {
    // A 101 upgrade and the status-0 `Response.error()` cannot be constructed, and a runtime makes
    // them per request.
    if (response.status < 200) return response
    if (request !== undefined && REQUEST_OWNED.get(response) === request) return response
    const copy = copiedResponse(
      response,
      new Response(null, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
      false,
    )
    return ownedBy(copy, request)
  }
  if (headersTakeWrites(response.headers)) {
    WRITABLE_BODY_RESPONSES.add(response)
    return response
  }
  return copiedResponse(response, new Response(response.body, response), true)
}
// Body-bearing responses a hook handed over as a request's answer. The Node writer sends a buffered
// body without reading it, so `bodyUsed` alone does not show that one was already sent.
const HANDED_OVER = new WeakSet<Response>()
/** Claim a response body exactly once for delivery. */
export function claimHandedOver(response: Response): boolean {
  if (responseBodyUsed(response) || HANDED_OVER.has(response)) return false
  if (
    hasResidentBody(response) ||
    WRITABLE_BODY_RESPONSES.has(response) ||
    response.body !== null
  ) {
    HANDED_OVER.add(response)
  }
  return true
}
/** `copy`, recorded and carrying `original`'s buffered-body marker: the Node writer still sends the
 * serialized bytes directly, and a marked body-less Response keeps the body only the marker holds. */
function copiedResponse(original: Response, copy: Response, hasBody: boolean): Response {
  const marker: unknown = Reflect.get(original, RESPONSE_BODY)
  if (marker !== undefined) Object.defineProperty(copy, RESPONSE_BODY, { value: marker })
  return rememberRenderedResponse(copy, hasBody)
}
/** Identify statuses for which Fetch disallows a response body. */
export function isBodylessStatus(status: number): boolean {
  return status === 204 || status === 205 || status === 304
}
/** Normalize handler-produced bodyless responses before response middleware sees them. */
export function normalizeBodylessResponse(response: Response, request?: Request): Response {
  if (!isBodylessStatus(response.status)) return response
  if (response.body === null && !response.headers.has("content-length")) return response
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  return ownedBy(
    new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
    request,
  )
}
// The text each c.text() response was built from; null once adopted by the body tier. A hook can
// substitute its body without consuming the original stream, but that source is still single-use.
/** Text available to response hooks, with null marking a consumed payload. */
export const RESIDENT_TEXTS = new WeakMap<Response, string | null>()
let residentTextsRecorded = false
/** From now on, keep the string of each `c.text()` response for the body tier. */
export function recordResidentTexts(): void {
  residentTextsRecorded = true
}
/** Whether a body-tier hook is installed, so a helper that builds its own text should keep it. */
export function residentTextsOn(): boolean {
  return residentTextsRecorded
}
/** `response`, which `c.text()` built from `body`. */
export function residentText(response: Response, body: string): Response {
  if (residentTextsRecorded) RESIDENT_TEXTS.set(response, body)
  if (residentBodiesRecorded) {
    residentBodyText.set(response, body)
    markResidentBody(response)
  }
  return response
}
/** Whether the actual body, or its body-tier substitute, has already been handed to a request. */
export function responseBodyUsed(response: Response): boolean {
  return response.bodyUsed || RESIDENT_TEXTS.get(response) === null
}
