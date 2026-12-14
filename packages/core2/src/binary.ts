declare const NIFRA_BYTES: unique symbol

/** Runtime marker paired with the type-only brand so clients do not have to guess from media type. */
export const NIFRA_BINARY_HEADER = "x-nifra-binary"

/** A `Response` a route declared as binary. `Jsonify` maps this to `Blob`. */
export type BinaryResponse = Response & { readonly [NIFRA_BYTES]: true }

declare const NIFRA_RAW: unique symbol

/** A raw response carrying the declared JSON payload type for the client. */
export type RawResponse<T> = Response & { readonly [NIFRA_RAW]: T }

declare const NIFRA_BASE64: unique symbol

/** The key `Jsonify` looks for to tell a {@link Base64Bytes} field from any other `Uint8Array`. */
export type Base64BytesBrand = typeof NIFRA_BASE64

/** A `t.bytes()` field: a `Uint8Array` in the handler, a base64 string on the wire and in the client. */
export type Base64Bytes = Uint8Array & { readonly [NIFRA_BASE64]?: true }

export { withBase64Bytes } from "./server/base64-answers.ts"
export type {
  AnswerStages,
  AnswerStep,
  JsonReplyContext,
} from "./server/declarative-routes-core.ts"

/** What can be sent as bytes without being re-encoded on the way out. */
export type BinaryBody = ArrayBuffer | ArrayBufferView | Blob | ReadableStream<Uint8Array>

/** Set the media type, download name, status and headers for a binary response. */
export interface BytesOptions {
  /** Media type. Defaults to `application/octet-stream`, the honest answer for unlabelled bytes. */
  readonly type?: string
  readonly filename?: string
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
}

const UNSAFE_FILENAME = /["\\\r\n]/g

const NON_ASCII = /[^\x20-\x7e]/g

// Non-ASCII names need an ASCII fallback alongside the UTF-8 filename.
function contentDisposition(filename: string): string {
  const safe = filename.toWellFormed().replace(UNSAFE_FILENAME, "")
  const ascii = safe.replace(NON_ASCII, "")
  const disposition = `attachment; filename="${ascii}"`
  // Only when it adds something: a name ASCII already carries needs no second parameter.
  if (ascii === safe) return disposition
  // encodeURIComponent leaves `'()*` untouched, but RFC 5987's attr-char grammar does not.
  const encoded = encodeURIComponent(safe).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `${disposition}; filename*=UTF-8''${encoded}`
}

/** Send bytes with a binary marker the cross-origin client can read. */
export function bytes(body: BinaryBody, options: BytesOptions = {}): BinaryResponse {
  const headers = new Headers(options.headers)
  headers.set("content-type", options.type ?? "application/octet-stream")
  headers.set(NIFRA_BINARY_HEADER, "1")
  // Response headers outside the CORS safelist are hidden from cross-origin clients unless exposed.
  // Preserve an existing list and add the marker so the typed contract works cross-origin too.
  const exposed = headers.get("access-control-expose-headers")
  if (exposed !== "*") {
    const names = exposed
      ?.split(",")
      .map((name) => name.trim())
      .filter(Boolean)
    if (!names?.some((name) => name.toLowerCase() === NIFRA_BINARY_HEADER)) {
      headers.set(
        "access-control-expose-headers",
        [...(names ?? []), NIFRA_BINARY_HEADER].join(", "),
      )
    }
  }
  if (options.filename !== undefined) {
    headers.set("content-disposition", contentDisposition(options.filename))
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Fetch accepts every ArrayBufferView but its declarations enumerate concrete view classes.
  const payload = body as ConstructorParameters<typeof Response>[0]
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The marker above identifies this response to binary clients.
  return new Response(payload, { status: options.status ?? 200, headers }) as BinaryResponse
}

/** Declare the JSON payload type without changing the response. */
export function raw<T>(response: Response): RawResponse<T> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The caller supplies the payload contract and the brand exists only in types.
  return response as RawResponse<T>
}
