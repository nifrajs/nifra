import { type CatalogRoute, RouteCatalog } from "../internal/route-catalog.ts"
import { jsonError, pathnameOf } from "./http.ts"
import { toResponse } from "./respond.ts"
import { EMPTY_RESPONSE_CONTROLS, type ResponseResult } from "./runtime-core.ts"
export const webResponseOf = (result: Response | ResponseResult): Response =>
  result instanceof Response ? result : toResponse(result, EMPTY_RESPONSE_CONTROLS)
export type HookScope = (req: { readonly method: string; readonly url: string }) => boolean
export const underPrefix = (prefix: string): HookScope => {
  const nested = `${prefix}/`
  return (req) => {
    const path = pathnameOf(req.url)
    return path === prefix || path.startsWith(nested)
  }
}
export const servedBy = (routes: readonly CatalogRoute[]): HookScope => {
  const scope = new RouteCatalog()
  scope.addBatch(routes)
  return (req) => {
    const match = scope.find(req.method, pathnameOf(req.url))
    return match.found || (req.method === "OPTIONS" && match.reason === "method-not-allowed")
  }
}
export type AdoptedHook = ((first: never, second: never) => unknown) | undefined
export const scopeHooks = <H extends AdoptedHook>(
  hooks: readonly H[],
  inScope: HookScope | undefined,
  reqAt: 0 | 1,
  passFirst?: true,
): readonly H[] =>
  inScope === undefined
    ? hooks
    : hooks.map((hook) => {
        if (hook === undefined) return hook
        const scoped = (first: never, second: never) =>
          inScope(reqAt === 0 ? first : second) ? hook(first, second) : passFirst && first
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Each scoped hook forwards its original argument pair and uses its lane's identity result outside the scope.
        return scoped as H
      })
export const GROUP_PREFIX = /^(?:\/(?!\.\.?(?:\/|$))[\w.~!$&'()+,;=@-]+)+$/
export const GROUP_CHAIN = [
  "derives",
  "authStages",
  "beforeHandleHooks",
  "afterHandleHooks",
  "onErrorHooks",
  "aroundHooks",
  "activeAssurance",
  // Inherited so a group route computes `authenticated` (idempotency principal scoping) exactly as a
  // parent route would; only the evidence the group adds is folded at adoption.
  "globalAssurance",
  "capabilityInterceptors",
  "capabilityObservers",
] as const
export const SERVER_RUNTIMES = [
  "responseContractRuntime",
  "idempotencyRuntime",
  "effectLedgerRuntime",
  "mcpRuntime",
  "nodeOutcomeRuntime",
  "sseRuntime",
  "wsRuntime",
] as const
export const IDENTITY_RESPONSE = (response: Response | ResponseResult): Response =>
  webResponseOf(response)
export const RESPONSE_TIMEOUT = (): Response => jsonError(503, "request_timeout")
