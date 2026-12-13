/**
 * Run requests through a nifra app and capture **structured results** - the shared engine behind the
 * website playground (humans) and the agent run/verify tool (AI writes code → runs it → sees the
 * failure → fixes). It only touches `app.fetch(Request) → Response`, which is Web-standard, so it runs
 * unchanged in the browser, Bun, Node, Deno, and on the edge - and depends on nothing.
 *
 *   import { runApp } from "@nifrajs/runner"
 *   const results = await runApp(app, [
 *     { path: "/users/1" },
 *     { method: "POST", path: "/users", body: { name: "Ada" } },
 *   ])
 *   // → [{ status: 200, ok: true, body: {...}, durationMs }, …]
 *
 * It is a *runner*, not a security sandbox: it calls the app you hand it in-process, with no isolation.
 * Isolation, when you need it, comes from the host - the browser tab for the playground, your own
 * process/CI for the agent runner. Don't feed it code you wouldn't already run.
 */

/** Anything with a Web-standard fetch handler - a nifra app, or any `(Request) => Response`. Declared
 * structurally so this package has zero dependency on `@nifrajs/core`. */
export interface AppLike {
  fetch(request: Request): Response | Promise<Response>
}

/** One request to drive through the app. */
export interface RequestSpec {
  /** HTTP method. Default `"GET"`. */
  readonly method?: string
  /** Path (`"/users/1"`) or an absolute URL. Relative paths resolve against a local origin. */
  readonly path: string
  /** Request headers. */
  readonly headers?: Readonly<Record<string, string>>
  /** Body. A plain object/array is JSON-encoded (with a JSON content-type unless you set one); a
   * string/`Uint8Array` is sent as-is. Ignored for GET/HEAD (those can't carry a body). */
  readonly body?: unknown
  /** Optional label echoed back on the result (handy in the playground UI). */
  readonly label?: string
}

/** The captured outcome of one request. */
export interface RunResult {
  readonly label?: string
  readonly method: string
  readonly path: string
  /** `true` when the app returned a 2xx response. `false` for non-2xx, or when `app.fetch` threw. */
  readonly ok: boolean
  /** HTTP status - present when the app returned a response (absent when it threw). */
  readonly status?: number
  readonly statusText?: string
  /** Response headers. Repeated `set-cookie` values are joined with `, `, as `Headers.get` does;
   * `setCookie` keeps them apart. */
  readonly headers?: Readonly<Record<string, string>>
  /** Each `set-cookie` value, in order - present when the response set at least one cookie. */
  readonly setCookie?: readonly string[]
  /** Parsed JSON when the response is JSON; otherwise the (possibly truncated) text. */
  readonly body?: unknown
  /** The response body as text, truncated to `maxBodyChars`. */
  readonly bodyText?: string
  /** `true` when `bodyText` was cut to the cap. */
  readonly truncated?: boolean
  /** Wall-clock time for this request, milliseconds. */
  readonly durationMs: number
  /** Set when `app.fetch` threw (the app crashed) rather than returning a response. */
  readonly error?: { readonly name: string; readonly message: string; readonly stack?: string }
}

export interface RunOptions {
  /** Origin used to resolve relative paths. Default `"http://nifra.local"`. */
  readonly origin?: string
  /** Cap on captured body text, in characters: a non-negative integer, or `Infinity` for none.
   * Default 65536. */
  readonly maxBodyChars?: number
}

const DEFAULT_ORIGIN = "http://nifra.local"
const DEFAULT_MAX_BODY = 64 * 1024

const now = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now()

const METHODS_WITHOUT_BODY: ReadonlySet<string> = new Set(["GET", "HEAD"])

/** Any object that is not a native Fetch body; callers check `isRequestBody` first. */
function isJsonBody(body: unknown): body is Record<string, unknown> | unknown[] {
  return body !== null && typeof body === "object"
}

type RequestBody = Exclude<RequestInit["body"], undefined>

/** Runtime-check the non-JSON body shapes advertised by RequestSpec before crossing Fetch's API. */
function isRequestBody(body: unknown): body is RequestBody {
  if (body === null || typeof body === "string") return true
  if (typeof Blob !== "undefined" && body instanceof Blob) return true
  if (typeof ArrayBuffer !== "undefined" && body instanceof ArrayBuffer) return true
  if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(body)) return true
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return true
  if (typeof FormData !== "undefined" && body instanceof FormData) return true
  return typeof ReadableStream !== "undefined" && body instanceof ReadableStream
}

function buildRequest(spec: RequestSpec, origin: string): Request {
  const method = (spec.method ?? "GET").toUpperCase()
  const url = /^https?:\/\//i.test(spec.path) ? spec.path : new URL(spec.path, origin).toString()

  const headers = new Headers(spec.headers === undefined ? undefined : Object.entries(spec.headers))
  const init: RequestInit & { duplex?: "half" } = { method, headers }

  if (spec.body !== undefined && !METHODS_WITHOUT_BODY.has(method)) {
    // A native Fetch body (URLSearchParams, FormData, a typed array) is an object too, so it is
    // matched first and sent with the content type Fetch gives it.
    if (isRequestBody(spec.body)) {
      init.body = spec.body
      // Node's Request refuses a stream body without it; Bun and browsers accept it either way.
      if (typeof ReadableStream !== "undefined" && spec.body instanceof ReadableStream)
        init.duplex = "half"
    } else if (isJsonBody(spec.body)) {
      if (!headers.has("content-type")) headers.set("content-type", "application/json")
      init.body = JSON.stringify(spec.body)
    } else {
      throw new TypeError("@nifrajs/runner: body must be a Fetch Request body")
    }
  }
  return new Request(url, init)
}

function headersToObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    // Iteration yields each set-cookie on its own, so plain assignment would keep only the last.
    out[key] = key === "set-cookie" && key in out ? `${out[key]}, ${value}` : value
  })
  return out
}

function setCookieOf(headers: Headers): { readonly setCookie?: readonly string[] } {
  const cookies = headers.getSetCookie()
  return cookies.length === 0 ? {} : { setCookie: cookies }
}

interface BoundedText {
  readonly text: string
  readonly truncated: boolean
}

/** Read at most the caller's character budget while enforcing a byte budget before decoding more data. */
async function readBoundedText(response: Response, maxChars: number): Promise<BoundedText> {
  if (response.body === null || maxChars === 0) {
    if (response.body !== null && maxChars === 0) await response.body.cancel()
    return { text: "", truncated: response.body !== null }
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const chunks: string[] = []
  let totalChars = 0
  let truncated = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        chunks.push(decoder.decode())
        break
      }
      if (value === undefined) continue
      const remaining = maxChars - totalChars
      if (remaining <= 0) {
        truncated = true
        await reader.cancel()
        break
      }
      // UTF-8 needs at most four bytes per decoded character. This bounds a chunk before decoding,
      // while the final string slice preserves the public character-count contract.
      const byteBudget = Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, remaining * 4))
      const allowed = Math.min(value.byteLength, byteBudget)
      // Always streamed: a character split across two chunks decodes once the second arrives.
      const chunk = decoder.decode(value.subarray(0, allowed), { stream: true })
      chunks.push(chunk)
      totalChars += chunk.length
      if (allowed < value.byteLength || chunk.length > remaining) {
        truncated = true
        await reader.cancel()
        break
      }
    }
  } finally {
    reader.releaseLock()
  }
  const text = chunks.join("").slice(0, maxChars)
  return { text, truncated }
}

/** Drive a single request through the app, capturing the outcome (never throws - a thrown app error
 * becomes `result.error`). */
export async function runRequest(
  app: AppLike,
  spec: RequestSpec,
  options: RunOptions = {},
): Promise<RunResult> {
  const origin = options.origin ?? DEFAULT_ORIGIN
  const maxBody = options.maxBodyChars ?? DEFAULT_MAX_BODY
  const method = (spec.method ?? "GET").toUpperCase()
  const base: { label?: string; method: string; path: string } = { method, path: spec.path }
  if (spec.label !== undefined) base.label = spec.label

  const start = now()
  // NaN would compare false in every truncation test and read an endless body forever.
  if (!(maxBody >= 0) || !(Number.isInteger(maxBody) || maxBody === Number.POSITIVE_INFINITY)) {
    const error = new RangeError(
      `@nifrajs/runner: maxBodyChars must be a non-negative integer or Infinity, got ${maxBody}`,
    )
    return { ...base, ok: false, durationMs: now() - start, error: toError(error) }
  }
  let request: Request
  try {
    request = buildRequest(spec, origin)
  } catch (err) {
    // A malformed spec (bad URL, GET-with-body via a custom method, …) - report it, don't throw.
    return { ...base, ok: false, durationMs: now() - start, error: toError(err) }
  }

  try {
    const res = await app.fetch(request)
    const captured = await readBoundedText(res, maxBody)
    const bodyText = captured.text
    const contentType = res.headers.get("content-type") ?? ""
    let body: unknown = bodyText
    if (!captured.truncated && contentType.includes("application/json") && bodyText.length > 0) {
      try {
        body = JSON.parse(bodyText)
      } catch {
        // Content-Type lied - keep the text form.
      }
    }
    const result: { -readonly [K in keyof RunResult]: RunResult[K] } = {
      ...base,
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      headers: headersToObject(res.headers),
      ...setCookieOf(res.headers),
      body,
      bodyText,
      durationMs: now() - start,
    }
    if (captured.truncated) result.truncated = true
    return result
  } catch (err) {
    return { ...base, ok: false, durationMs: now() - start, error: toError(err) }
  }
}

function toError(err: unknown): { name: string; message: string; stack?: string } {
  if (err instanceof Error) {
    const out: { name: string; message: string; stack?: string } = {
      name: err.name,
      message: err.message,
    }
    if (err.stack) out.stack = err.stack
    return out
  }
  return { name: "Error", message: String(err) }
}

/**
 * Run a batch of requests through the app, in order, and return a result per request. Never throws:
 * an app crash on any request is captured as that result's `error` and the run continues.
 */
export function runApp(
  app: AppLike,
  requests: readonly RequestSpec[],
  options: RunOptions = {},
): Promise<RunResult[]> {
  return requests.reduce<Promise<RunResult[]>>(async (acc, spec) => {
    const results = await acc
    results.push(await runRequest(app, spec, options))
    return results
  }, Promise.resolve([]))
}
