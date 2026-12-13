import { type ResponseResult, status as statusResult } from "./runtime-core.ts"

export { isSameOriginPath } from "../router/same-origin-path.ts"

/** Check the method grammar before a request enters the router. */
export function isRoutableMethod(method: string): boolean {
  // The common verbs first: a string switch settles them without walking the token, which keeps the
  // check close to free on the lanes that run it per request.
  switch (method) {
    case "GET":
    case "POST":
    case "PUT":
    case "PATCH":
    case "DELETE":
    case "HEAD":
    case "OPTIONS":
      return true
  }
  const length = method.length
  if (length === 0 || length > 32) return false
  for (let i = 0; i < length; i++) {
    const code = method.charCodeAt(i)
    if (code >= 65 && code <= 90) continue
    if (i > 0 && (code === 45 || (code >= 48 && code <= 57))) continue
    return false
  }
  return true
}

/** A uniform JSON error envelope: `{ ok: false, error }` at the given status. */
export function jsonError(
  status: number,
  error: string,
  headers?: Record<string, string>,
): Response {
  return Response.json(
    { ok: false, error },
    headers !== undefined ? { status, headers } : { status },
  )
}

/** Build the standard failure envelope for either direct or Fetch rendering. */
export function plainError(
  status: number,
  error: string,
  headers?: Record<string, string>,
): ResponseResult {
  return statusResult(status, { ok: false, error }, headers && { headers })
}

/** The encoded path and search string, excluding the fragment. */
export interface UrlParts {
  readonly pathname: string
  readonly search: string
}

/** Split a normalized request URL without constructing a URL object. */
export function urlPartsOf(url: string): UrlParts {
  const schemeEnd = url.indexOf("://")
  const start = schemeEnd === -1 ? url.indexOf("/") : url.indexOf("/", schemeEnd + 3)
  if (start === -1) return { pathname: "/", search: "" }

  const fragment = url.indexOf("#", start)
  const searchEnd = fragment === -1 ? url.length : fragment
  const question = url.indexOf("?", start)
  const pathEnd = question === -1 ? searchEnd : Math.min(question, searchEnd)

  return {
    pathname: url.slice(start, pathEnd),
    search: pathEnd === searchEnd ? "" : url.slice(pathEnd, searchEnd),
  }
}

/** Extract only the path for routing or logging. */
export function pathnameOf(url: string): string {
  const schemeEnd = url.indexOf("://")
  const start = schemeEnd === -1 ? url.indexOf("/") : url.indexOf("/", schemeEnd + 3)
  if (start === -1) return "/"

  let end = url.length
  for (let i = start; i < url.length; i++) {
    const c = url.charCodeAt(i)
    if (c === 63 /* ? */ || c === 35 /* # */) {
      end = i
      break
    }
  }
  return url.slice(start, end)
}

/** Add missing Vary fields without changing an existing wildcard. */
export function varyOn(value: string | null, names: readonly string[]): string {
  if (value === null || value.trim() === "") return names.join(", ")
  const fields = value.split(",").map((field) => field.trim().toLowerCase())
  if (fields.includes("*")) return value
  const missing = names.filter((name) => !fields.includes(name.toLowerCase()))
  return missing.length === 0 ? value : `${value}, ${missing.join(", ")}`
}
