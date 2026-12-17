/** Compare hosts and allow TLS termination by an upstream proxy. */
export function isSameOriginRequest(origin: string, request: { readonly url: string }): boolean {
  try {
    const from = new URL(origin)
    const own = new URL(request.url)
    if (from.host !== own.host) return false
    if (from.protocol === "https:") return own.protocol === "https:" || own.protocol === "http:"
    if (from.protocol === "http:") return own.protocol === "http:"
    return false
  } catch {
    return false
  }
}

/** Check a browser form's origin and Fetch Metadata, including opaque origins. */
export function isSameOriginForm(
  origin: string | null,
  secFetchSite: string | null,
  request: { readonly url: string },
): boolean {
  // Non-browser callers usually send neither header. Explicit browser metadata still applies.
  if (origin === null) return secFetchSite !== "cross-site" && secFetchSite !== "same-site"
  return origin === "null" ? secFetchSite === "same-origin" : isSameOriginRequest(origin, request)
}
