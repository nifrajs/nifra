import { hasTrustedBodyFraming, markTrustedBodyFraming } from "./body.ts"
import { carryToCopy } from "./request-local.ts"
import { needsResolving, resolveDotSegments } from "./request-target.ts"
import type { RequestSource } from "./request-types.ts"
import { headerOf } from "./runtime-core.ts"
export const UNROUTED_CHAR = /[^!$%&'()*+,\-./0-9:;=?@A-Z[\]_a-z|~]/
export const unroutedParam = (value: string | undefined): boolean =>
  value !== undefined && (value === "." || value === ".." || UNROUTED_CHAR.test(value))
export function searchOfNativeRequest(url: string): string {
  const question = url.indexOf("?")
  const fragment = url.indexOf("#")
  return question < 0 || (fragment >= 0 && question > fragment)
    ? ""
    : url.slice(question, fragment < 0 ? undefined : fragment)
}
export function hasUnroutedParam(params: Record<string, string>): boolean {
  for (const key in params) {
    if (unroutedParam(params[key])) return true
  }
  return false
}
export const rawRequestTargets = typeof Reflect.get(globalThis, "Deno") !== "undefined"
export const unparsedBunTargets = typeof Bun !== "undefined"
export function withResolvedTarget(req: Request, url: string): Request | undefined {
  let rebuilt: Request
  try {
    rebuilt = new Request(url, req)
  } catch {
    return undefined
  }
  // The same body, so the same framing: a runtime still delimited it.
  if (hasTrustedBodyFraming(req)) markTrustedBodyFraming(rebuilt)
  carryToCopy(req, rebuilt)
  return rebuilt
}
export function resolvedSource(req: Request, url: string): RequestSource {
  const source: RequestSource = {
    method: req.method,
    url,
    get headers() {
      return req.headers
    },
    header: (name) => headerOf(req, name),
    get body() {
      return req.body
    },
    get arrayBuffer() {
      return req.arrayBuffer.bind(req)
    },
    get json() {
      return req.json.bind(req)
    },
    bytes: () => req.bytes(),
    request: req,
  }
  if (hasTrustedBodyFraming(req)) markTrustedBodyFraming(source)
  return source
}
export const HOST_AUTHORITY = /^(?:\[[0-9a-f:.%]+\]|[\w.-]+)(?::(\d{1,5}))?$/i
export let lastValidHost: string | null = null
export const invalidHost = (host: string): boolean => {
  if (host === lastValidHost) return false
  const authority = HOST_AUTHORITY.exec(host)
  if (authority === null) return true
  if (authority[1] !== undefined && Number(authority[1]) > 65_535) return true
  if (host.charCodeAt(0) === 91 /* [ */ && !URL.canParse(`http://${host}/`)) return true
  lastValidHost = host
  return false
}
export const requestTarget = (
  req: Request,
  validateHost: boolean,
  normalizeTarget: boolean,
): string | boolean => {
  if (rawRequestTargets) {
    const host = validateHost ? headerOf(req, "host") : null
    if (host !== null && invalidHost(host)) return true
    if (!normalizeTarget || !needsResolving(req.url)) return false
    // Deno can preserve an unparseable absolute URL when Host is malformed. Do not route its
    // unresolved dot segments through the raw-target fallback.
    if (!URL.canParse(req.url, "http://localhost")) return true
    return resolveDotSegments(req.url)
  }
  if (!(unparsedBunTargets && (validateHost || needsResolving(req.url)))) return false
  const host = headerOf(req, "host")
  if (host !== null && invalidHost(host)) {
    // Bun served it anyway: it could not read the Host, so it left the target unparsed, or it
    // built the URL on it - sent twice (joined with ", ", the URL on the first; RFC 9112 section
    // 3.2 answers 400), percent-encoded (%61.example routed as a.example), or with a
    // sub-delimiter (a!b). A request built in process keeps the URL its caller built, unless Bun
    // would have built it so.
    const routed = URL.parse(req.url)?.host
    return routed === undefined || URL.parse(`//${host.split(", ")[0]}`, req.url)?.host === routed
  }
  // A request built in process carries an absolute URL whatever its headers say.
  return (
    host === null &&
    req.url.charCodeAt(0) === 47 /* / */ &&
    resolveDotSegments(`http://localhost${req.url}`)
  )
}
