import { RESIDENT_TEXTS, RESPONSE_BODY, withBody } from "./response-ownership.ts"

type TaggedResponseMarker = {
  readonly body: string | Uint8Array
  readonly owner?: object
  /** Built by the owner's render-time body hook, which is the first response hook and has run. */
  readonly rendered?: true
}
/** What an app's body-tier hooks tag their payloads with: the owner a framework body is attributed to,
 * which also holds the app's render-time fast path while its first response hook offers one. */
export interface ResponseBodyOwner {
  renderJson?: RenderJson
}
/** Builds the one `Response` for a rendered JSON text through an app's render-time body hook, or
 * answers `undefined` when that hook left the text and the headers alone. */
export type RenderJson = (
  body: string,
  status: number,
  request: Request,
  unstamped: boolean,
  owner: ResponseBodyOwner,
) => Response | undefined
/** Select legacy tagging or associate serialized bytes with an app's body hooks. */
export type ResponseBodyTagOption = boolean | ResponseBodyOwner | undefined
/** The framework-serialized bytes riding a tagged Response, or `undefined` for raw/streamed ones. */
export function taggedResponseBody(
  response: Response,
  owners?: ReadonlySet<object>,
): string | Uint8Array | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The bridge marker is optional on ordinary responses and typed by the writer.
  const marker = (response as { [RESPONSE_BODY]?: string | Uint8Array | TaggedResponseMarker })[
    RESPONSE_BODY
  ]
  if (owners !== undefined) {
    if (
      typeof marker !== "object" ||
      marker === null ||
      marker instanceof Uint8Array ||
      marker.owner === undefined ||
      !owners.has(marker.owner)
    ) {
      return undefined
    }
    return marker.body
  }
  if (typeof marker === "string" || marker instanceof Uint8Array) return marker
  return marker?.body
}
/** Read the app identity associated with a buffered response. */
export function taggedResponseOwner(response: Response): object | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The bridge marker is optional on ordinary responses and typed by the writer.
  const marker = (response as { [RESPONSE_BODY]?: string | Uint8Array | TaggedResponseMarker })[
    RESPONSE_BODY
  ]
  return typeof marker === "object" && marker !== null && "owner" in marker
    ? marker.owner
    : undefined
}
/** `response` tagged with the text it was built from, so this app's body-tier hooks get the string. */
export function withResidentText(
  response: Response,
  source: Response,
  owner: object | undefined,
): Response {
  if (owner === undefined) return response
  const text = RESIDENT_TEXTS.get(source)
  if (text === undefined || text === null) return response
  RESIDENT_TEXTS.set(source, null)
  return taggedResponseBody(response) !== undefined
    ? response
    : markTaggedResponse(response, text, owner)
}
/** A buffered page built from the body it reports, tagged for this app's body-tier hooks. */
export function bufferedPageResponse(
  page: {
    readonly status: number
    readonly headers: Readonly<Record<string, string | readonly string[]>> | undefined
    readonly body: string
  },
  owner: object,
): Response {
  const headers = new Headers()
  for (const [name, value] of Object.entries(page.headers ?? {})) {
    if (typeof value === "string") headers.set(name, value)
    else for (const item of value) headers.append(name, item)
  }
  return markTaggedResponse(
    withBody(new Response(page.body, { status: page.status, headers })),
    page.body,
    owner,
  )
}
/** Attach serialized bytes and the optional app identity for direct delivery. */
export function markTaggedResponse(
  response: Response,
  body: string | Uint8Array,
  owner?: object,
  rendered = false,
): Response {
  Object.defineProperty(response, RESPONSE_BODY, {
    value:
      owner === undefined
        ? body
        : rendered
          ? ({ body, owner, rendered: true } satisfies TaggedResponseMarker)
          : ({ body, owner } satisfies TaggedResponseMarker),
  })
  return response
}
/** Record a buffered response and tag it when the caller requests a body marker. */
export function tagged(
  response: Response,
  body: string | Uint8Array,
  tagResponseBody: ResponseBodyTagOption,
  unstamped = false,
  rendered = false,
): Response {
  withBody(response, unstamped)
  return !tagResponseBody
    ? response
    : markTaggedResponse(
        response,
        body,
        typeof tagResponseBody === "object" ? tagResponseBody : undefined,
        rendered,
      )
}
/** Whether `owner`'s render-time body hook built `response`, so the hook pass can start after it. */
export function renderedFor(response: Response, owner: object | undefined): boolean {
  const marker: unknown = Reflect.get(response, RESPONSE_BODY)
  return (
    owner !== undefined &&
    typeof marker === "object" &&
    marker !== null &&
    "rendered" in marker &&
    marker.rendered === true &&
    "owner" in marker &&
    marker.owner === owner
  )
}
