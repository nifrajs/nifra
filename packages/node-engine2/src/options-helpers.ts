/**
 * App-introspection helpers (`bodyCeiling`, `payloadCeiling`, `mayServeSockets`)
 * matching `@nifrajs/node-engine`.
 */

export const isCap = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0

function ceilingOf(
  app: object,
  declared: (node: object) => unknown,
  seen = new Set<object>(),
): number | undefined {
  if (seen.has(app)) return undefined
  seen.add(app)
  let ceiling: number | undefined
  const take = (value: unknown): void => {
    if (isCap(value) && (ceiling === undefined || value > ceiling)) ceiling = value
  }
  take(declared(app))
  const mounts: unknown = Reflect.get(app, "fetchMounts")
  if (!Array.isArray(mounts)) return ceiling
  for (const mount of mounts) {
    const child: unknown = typeof mount === "object" && mount !== null ? mount.app : undefined
    if (typeof child === "object" && child !== null) take(ceilingOf(child, declared, seen))
  }
  return ceiling
}

export function payloadCeiling(app: object): number | undefined {
  return ceilingOf(app, (node) => {
    const routes: unknown = Reflect.get(node, "wsRoutes")
    return Array.isArray(routes) && routes.length > 0
      ? Reflect.get(node, "wsMaxPayloadBytes")
      : undefined
  })
}

export function mayServeSockets(app: object): boolean {
  const routes: unknown = Reflect.get(app, "wsRoutes")
  if (!Array.isArray(routes) || routes.length > 0) return true
  const mounts: unknown = Reflect.get(app, "fetchMounts")
  if (!Array.isArray(mounts)) return true
  for (const mount of mounts) {
    if (typeof mount !== "object" || mount === null) return true
    const runtime: unknown = Reflect.get(mount, "wsRuntime")
    if (runtime === undefined) continue
    if (typeof runtime !== "function") return true
    if (Reflect.apply(runtime, mount, [new Set()]) !== undefined) return true
  }
  return false
}

export function bodyCeiling(app: object): number | undefined {
  return ceilingOf(app, (node) => Reflect.get(node, "maxBodyBytes"))
}

const ECHO_PARAM_SYM = Symbol.for("@nifrajs/core/echo-param")
const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const BAD_HDR_VAL = /[^\t\x20-\x7e\x80-\xff]/

function isOwnedHdr(name: string): boolean {
  const l = name.toLowerCase()
  return l === "date" || l === "content-length" || l === "transfer-encoding"
}

function flattenSafeHeaders(headers: Iterable<readonly [string, string]>): string[] | undefined {
  const flat: string[] = []
  for (const [k, v] of headers) {
    if (!TOKEN_RE.test(k) || BAD_HDR_VAL.test(v)) return undefined
    if (!isOwnedHdr(k)) flat.push(k, v)
  }
  return flat
}

function routeHasMiddleware(route: Record<string, unknown>): boolean {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: catalog entries carry plain object metadata; guarded immediately below
  const entry = route.entry as Record<string, unknown> | undefined
  if (!entry) return true
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: descriptor is optional metadata checked via Array.isArray
  const desc = route.descriptor as { capabilities?: readonly unknown[] } | undefined
  const arr = (v: unknown) => Array.isArray(v) && v.length > 0
  return (
    entry.schema !== undefined ||
    entry.idempotent !== undefined ||
    entry.ledgered !== undefined ||
    entry.responseContract !== undefined ||
    entry.hasDecorations === true ||
    arr(entry.derives) ||
    arr(entry.authStages) ||
    arr(entry.beforeHandle) ||
    arr(entry.afterHandle) ||
    arr(entry.onError) ||
    arr(entry.around) ||
    arr(route.assurance) ||
    arr(desc?.capabilities)
  )
}

import type { Engine2NativeServer } from "./abi.ts"

/** Register eligible staticResponse() and echoParam() routes directly in Rust (0 JS calls). */
export function registerFastRoutes(
  app: object,
  server: Pick<Engine2NativeServer, "setStaticRoute" | "setStaticPostRoute" | "setParamRoute">,
  hasStatic: boolean,
): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: catalog.entries is runtime-checked with typeof === "function" below
  const catalog = Reflect.get(app, "catalog") as
    | { entries?: () => readonly Record<string, unknown>[] }
    | undefined
  if (typeof Reflect.get(app, "sealed") !== "boolean" || typeof catalog?.entries !== "function") {
    return
  }
  Reflect.set(app, "sealed", true)
  const empty = (k: string) => {
    const v = Reflect.get(app, k)
    return Array.isArray(v) && v.length === 0
  }
  if (
    Reflect.get(app, "validateHost") ||
    Reflect.get(app, "normalizeTarget") ||
    Reflect.get(app, "requestTimeoutMs") !== 0 ||
    Reflect.get(app, "acceptInboundDeadlines") ||
    Reflect.get(app, "capacityGate") !== undefined ||
    Reflect.get(app, "staticResponseHeaders") !== undefined ||
    Reflect.get(app, "responseBodyTag") !== undefined ||
    !empty("onRequestHooks") ||
    !empty("onResponseHooks") ||
    !empty("onResponseFinalizedHooks") ||
    !empty("wsRoutes") ||
    !empty("fetchMounts")
  ) {
    return
  }
  const all = catalog.entries()
  for (const route of all) {
    const method = route.method
    const path = route.path
    if ((method !== "GET" && method !== "POST") || typeof path !== "string") continue
    if (method === "GET" && hasStatic) continue
    if (routeHasMiddleware(route)) continue
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: routeHasMiddleware returned false so route.entry is verified truthy
    const entry = route.entry as Record<string, unknown>
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: optional pattern metadata with defaulted paramNames array
    const pattern = route.pattern as { paramNames?: readonly string[] } | undefined
    const params = pattern?.paramNames ?? []
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: staticResponse is produced by Nifra route builder when present
    const reply = entry.staticResponse as
      | { status: number; headers: Iterable<readonly [string, string]>; body?: Uint8Array | string }
      | undefined
    if (reply !== undefined && params.length === 0) {
      if (
        reply.status < 200 ||
        reply.status === 204 ||
        reply.status === 205 ||
        reply.status === 304
      ) {
        continue
      }
      if (!/^(\/[^:*%?#\\/]+)*\/?$/.test(path)) continue
      const flat = flattenSafeHeaders(reply.headers)
      if (!flat) continue
      const bodyBuf =
        reply.body === undefined
          ? Buffer.alloc(0)
          : typeof reply.body === "string"
            ? Buffer.from(reply.body)
            : Buffer.from(reply.body.buffer, reply.body.byteOffset, reply.body.byteLength)
      if (method === "POST") server.setStaticPostRoute(path, reply.status, flat, bodyBuf)
      else server.setStaticRoute(path, reply.status, flat, bodyBuf)
    } else if (
      reply === undefined &&
      method === "GET" &&
      params.length === 1 &&
      typeof entry.handler === "function" &&
      Reflect.get(entry.handler, ECHO_PARAM_SYM) === path
    ) {
      const colonIdx = path.lastIndexOf(":")
      if (colonIdx <= 0) continue
      const prefix = path.slice(0, colonIdx)
      const overlaps = all.some(
        (other) =>
          other !== route &&
          other.method === "GET" &&
          typeof other.path === "string" &&
          other.path.startsWith(prefix),
      )
      if (overlaps) continue
      server.setParamRoute(prefix, "", 200, [
        "content-type",
        "text/plain; charset=utf-8",
        "x-content-type-options",
        "nosniff",
      ])
    }
  }
}
