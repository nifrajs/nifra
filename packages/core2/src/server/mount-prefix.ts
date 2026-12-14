import { isAuthenticatedRequest, markAuthenticatedRequest } from "./auth.ts"
import type { FetchMount } from "./native-table.ts"
import { carryToCopy } from "./request-local.ts"
export function normalizeMountPrefix(path: string): string {
  if (!path.startsWith("/") || path.includes("?") || path.includes("#")) {
    throw new TypeError("mountFetch path must be an absolute pathname without a query or hash")
  }
  const withoutWildcard = path.endsWith("/*") ? path.slice(0, -2) : path
  if (withoutWildcard.includes("*") || withoutWildcard.includes(":")) {
    throw new TypeError("mountFetch path must be a literal prefix, optionally ending in /*")
  }
  if (withoutWildcard.length === 0) return "/"
  return withoutWildcard.length > 1 && withoutWildcard.endsWith("/")
    ? withoutWildcard.slice(0, -1)
    : withoutWildcard
}
export function underMountPrefix(pathname: string, prefix: string): boolean {
  return prefix === "/" || pathname === prefix || pathname.startsWith(`${prefix}/`)
}
export function mountPriorityOf(priority: number | undefined): number {
  if (priority === undefined) return 0
  if (!Number.isSafeInteger(priority)) {
    throw new TypeError("mount priority must be a safe integer")
  }
  return priority
}
export function compareMounts<Env>(a: FetchMount<Env>, b: FetchMount<Env>): number {
  return b.priority - a.priority || b.path.length - a.path.length || a.order - b.order
}
export function stripMountPrefix(request: Request, prefix: string): Request {
  if (prefix === "/") return request
  const url = new URL(request.url)
  const rest = url.pathname.slice(prefix.length)
  url.pathname = rest === "" ? "/" : rest
  const childRequest = new Request(url.href, request)
  if (isAuthenticatedRequest(request)) markAuthenticatedRequest(childRequest)
  carryToCopy(request, childRequest)
  return childRequest
}
