import { isSameOriginForm } from "../internal/same-origin.ts"
import type { RequestSource } from "../types.ts"
import { headerOf } from "./runtime-core.ts"
/** Additional origins allowed to post browser forms. */
export type FormOrigins = ReadonlyArray<string> | ((origin: string) => boolean)
/** The media types a cross-site HTML form can send with the visitor's cookies and no preflight. */
export function isFormMediaType(contentType: string): boolean {
  const essence = mediaEssence(contentType)
  return (
    essence === "application/x-www-form-urlencoded" ||
    essence === "multipart/form-data" ||
    essence === "text/plain"
  )
}
/** Require an explicit allowlist for a cross-site browser form. */
export function formOriginAllowed(
  source: RequestSource,
  formOrigins: FormOrigins | undefined,
): boolean {
  const origin = headerOf(source, "origin")
  if (isSameOriginForm(origin, headerOf(source, "sec-fetch-site"), source)) {
    return true
  }
  if (origin === null || formOrigins === undefined) return false
  return typeof formOrigins === "function"
    ? formOrigins(origin) === true
    : formOrigins.includes(origin)
}
/** Identify methods that need an origin check even without a body schema. */
export const guardsBodylessForm = (method: string, hasBodySchema: boolean): boolean =>
  !hasBodySchema && !/^(?:GET|HEAD|OPTIONS|TRACE|QUERY)$/i.test(method)
const BROWSER_MANAGED_AUTH = /^(?:basic|digest|negotiate|ntlm)\b/i
/** Check whether an unparsed browser submission would bypass the normal form policy. */
export const crossSiteFormRefused = (
  source: RequestSource,
  formOrigins: FormOrigins | undefined,
): boolean => {
  const origin = headerOf(source, "origin")
  const site = headerOf(source, "sec-fetch-site")
  if (site === "same-origin" || (origin === null && isSameOriginForm(origin, site, source))) {
    return false
  }
  const type = headerOf(source, "content-type") ?? ""
  const authorization = type === "" ? headerOf(source, "authorization") : null
  return (
    (type === ""
      ? authorization === null || BROWSER_MANAGED_AUTH.test(authorization)
      : isFormMediaType(type)) && !formOriginAllowed(source, formOrigins)
  )
}

/** Normalize the MIME type and subtype without inspecting parameters. */
export function mediaEssence(contentType: string): string {
  const semi = contentType.indexOf(";")
  return (semi === -1 ? contentType : contentType.slice(0, semi)).trim().toLowerCase()
}
