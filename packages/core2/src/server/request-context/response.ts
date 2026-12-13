/** Coerce `c.json`/`c.text`'s second arg - a status number (the common case) or a full `ResponseInit`. */
export function statusInit(init?: ResponseInit | number): ResponseInit | undefined {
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
export const DEFERS_RESPONSE =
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

export function deferredResponderFor(): DeferredResponder | undefined {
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
export function ownHeaderRecord(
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

export function responseTextContentType(): string {
  stringBodyContentType ??=
    new Response("").headers.get("content-type") ?? "text/plain;charset=UTF-8"
  return stringBodyContentType
}

/** `c.text`'s own default, unchanged: the explicit one nifra has always declared when the caller
 * passes no headers of their own. */
export const TEXT_CONTENT_TYPE = "text/plain; charset=utf-8"

export const TEXT_RESPONSE_HEADERS = { "content-type": TEXT_CONTENT_TYPE }

export const TEXT_RESPONSE_INIT: ResponseInit = { headers: TEXT_RESPONSE_HEADERS }
