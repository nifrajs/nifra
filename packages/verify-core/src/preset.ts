/**
 * Framework-agnostic extension interfaces (`VerifyPreset`, `RouteDiscoverer`, `RouteSelector`)
 * for plugging any web framework (Nifra, Next.js, Hono, Express, Fastify, SvelteKit, etc.)
 * into `@nifrajs/verify-core` without coupling core to any framework.
 */

export interface DiscoveredRoute {
  readonly method: string
  readonly path: string
  readonly tags?: readonly string[]
}

export interface RouteSelector {
  /** HTTP methods to match (case-insensitive, e.g. `["POST", "DELETE"]`). */
  readonly methods?: readonly string[]
  /** Exact route paths to match (e.g. `["/api/orders"]`). */
  readonly paths?: readonly string[]
  /** Path prefix to match (e.g. `"/api/admin"`). */
  readonly prefix?: string
  /** Custom predicate for framework-specific route matching. */
  readonly match?: (route: DiscoveredRoute) => boolean
}

export type RouteDiscoverer = (
  cwd: string,
) => Promise<readonly DiscoveredRoute[]> | readonly DiscoveredRoute[]

export interface VerifyPreset {
  /** Human-readable preset identifier (e.g. `"nifra"`, `"nextjs"`, `"hono"`). */
  readonly name: string
  /** Default verified-module directive (overridden by `VerifyProjectOptions.directive`). */
  readonly directive?: string
  /** Framework-specific server-only package specifiers forbidden in verified frontend modules. */
  readonly serverOnlyPackages?: readonly string[]
  /** Optional route discoverer used to enforce `requireRouteProofs`. */
  readonly discoverRoutes?: RouteDiscoverer
  /** Optional external 64-hex SHA-256 subject hash resolver (e.g. L3 route manifest hash). */
  readonly resolveSubjectHash?: (cwd: string) => Promise<string | undefined> | string | undefined
}

/** Check whether a discovered route matches a framework-agnostic `RouteSelector`. */
export function matchesRouteSelector(route: DiscoveredRoute, selector: RouteSelector): boolean {
  if (selector.methods !== undefined && selector.methods.length > 0) {
    const method = route.method.toUpperCase()
    if (!selector.methods.some((m) => m.toUpperCase() === method)) return false
  }
  if (selector.paths !== undefined && selector.paths.length > 0) {
    if (!selector.paths.includes(route.path)) return false
  }
  if (selector.prefix !== undefined && !route.path.startsWith(selector.prefix)) {
    return false
  }
  if (selector.match !== undefined && !selector.match(route)) {
    return false
  }
  return true
}
