/** One request-local slot from {@link requestLocal}. */
export interface RequestLocal<T> {
  /** The value set through `request` or any request in its scope, else `undefined`. */
  get(request: Request): T | undefined
  /** Set the value for `request`'s whole scope. */
  set(request: Request, value: T): void
  has(request: Request): boolean
  /** Remove the value from `request`'s scope; `true` when there was one. */
  delete(request: Request): boolean
}

type Values = Map<object, unknown>

type Links = WeakMap<Request, Request | Values>

// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only this module writes the slot, and only a Links table.
const shared = globalThis as typeof globalThis & Record<symbol, Links | undefined>
const LINKS = Symbol.for("nifra.requestLocals")

const linksOf = (): Links => (shared[LINKS] ??= new WeakMap())

/** The request at the end of `request`'s chain of copies. */
function anchorOf(links: Links, request: Request): Request {
  let anchor = request
  let link = links.get(anchor)
  while (link !== undefined && !(link instanceof Map)) {
    anchor = link
    link = links.get(anchor)
  }
  return anchor
}

/** `to` was just built from `from`, with nothing set on it: it joins `from`'s scope. Until a first
 * slot makes the table there is no scope to join, and a copy records nothing. */
export function carryToCopy(from: Request, to: Request): void {
  shared[LINKS]?.set(to, from)
}

/** Preserve the request scope when an adapter replaces a request. */
export function carryRequestLocals(from: Request, to: Request): void {
  const links = shared[LINKS]
  if (links === undefined) return
  const target = anchorOf(links, from)
  const joining = anchorOf(links, to)
  if (target === joining) return
  const own = links.get(joining)
  links.set(joining, target)
  if (!(own instanceof Map)) return
  const held = links.get(target)
  if (!(held instanceof Map)) links.set(target, own)
  else for (const [key, value] of own) if (!held.has(key)) held.set(key, value)
}

function valuesOf(request: Request, create: boolean): Values | undefined {
  const links = linksOf()
  const anchor = anchorOf(links, request)
  const held = links.get(anchor)
  if (held instanceof Map || !create) return held instanceof Map ? held : undefined
  const fresh: Values = new Map()
  links.set(anchor, fresh)
  return fresh
}

/** Create a typed slot shared by related request copies. */
export function requestLocal<T>(): RequestLocal<T> {
  linksOf()
  const key = {}
  return {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only `set` below writes `key`, and only a T.
    get: (request) => valuesOf(request, false)?.get(key) as T | undefined,
    set: (request, value) => {
      valuesOf(request, true)?.set(key, value)
    },
    has: (request) => valuesOf(request, false)?.has(key) === true,
    delete: (request) => valuesOf(request, false)?.delete(key) === true,
  }
}

/** Early request policy for the shared response cache. The ISR cache applies its own route policy. */
export const sharedResponseCacheBypass: RequestLocal<(request: Request) => boolean> =
  /* @__PURE__ */ requestLocal<(request: Request) => boolean>()
