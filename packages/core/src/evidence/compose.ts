import type { ReflectedMount } from "../reflection.ts"
import { type Mutable, sortByFinding, sortByRoute } from "./project.ts"
import { mountsPart } from "./snapshot.ts"
import type {
  ProjectEvidenceAssurance,
  ProjectEvidenceCapabilities,
  ProjectEvidenceCompositionPart,
  ProjectEvidenceRoute,
  ProjectEvidenceSnapshot,
} from "./types.ts"

function trimTrailingSlashes(path: string): string {
  // Index-scan instead of `/\/+$/`: path prefixes can be library input, and the
  // unanchored-start trailing-run replacement can backtrack quadratically.
  let end = path.length
  while (end > 0 && path.charCodeAt(end - 1) === 47 /* '/' */) end--
  return path.slice(0, end)
}

const composedPath = (prefix: string, path: string): string => {
  if (path === "*") return path
  if (!path.startsWith("/"))
    throw new TypeError(`project evidence: route path must start with "/": ${path}`)
  if (prefix === "") return path
  if (!prefix.startsWith("/")) {
    throw new TypeError(`project evidence: path prefix must start with "/": ${prefix}`)
  }
  const normalized = prefix === "/" ? "" : trimTrailingSlashes(prefix)
  return normalized === "" ? path : path === "/" ? normalized : `${normalized}${path}`
}

function remapEvidenceSnapshot(
  evidence: ProjectEvidenceSnapshot,
  pathPrefix: string,
): ProjectEvidenceSnapshot {
  if (evidence.version !== 1) throw new Error("project evidence: unsupported snapshot version")
  const route = (
    method: string,
    path: string,
  ): { readonly method: string; readonly path: string } => ({
    method: method.toUpperCase(),
    path: composedPath(pathPrefix, path),
  })
  const routes = evidence.routes.map((item) => {
    const key = route(item.method, item.path)
    return Object.freeze({ ...item, ...key })
  })
  const mounts = evidence.mounts?.map((item) => {
    const path = composedPath(pathPrefix, item.path)
    if (item.routes === undefined) return Object.freeze({ ...item, path })
    const routes = item.routes.map((declared) =>
      Object.freeze({ ...declared, path: composedPath(pathPrefix, declared.path) }),
    )
    return Object.freeze({ ...item, path, routes: Object.freeze(routes) })
  })
  const assurance =
    evidence.assurance === undefined
      ? undefined
      : Object.freeze({
          ok: evidence.assurance.ok,
          routes: Object.freeze(
            evidence.assurance.routes.map((item) =>
              Object.freeze({ ...item, ...route(item.method, item.path) }),
            ),
          ),
          findings: Object.freeze(
            evidence.assurance.findings.map((item) =>
              Object.freeze({ ...item, ...route(item.method, item.path) }),
            ),
          ),
        })
  const capabilities =
    evidence.capabilities === undefined
      ? undefined
      : Object.freeze({
          ok: evidence.capabilities.ok,
          routes: Object.freeze(
            evidence.capabilities.routes.map((item) =>
              Object.freeze({ ...item, ...route(item.method, item.path) }),
            ),
          ),
          findings: Object.freeze(
            evidence.capabilities.findings.map((item) =>
              Object.freeze({ ...item, ...route(item.method, item.path) }),
            ),
          ),
        })
  const out: Mutable<ProjectEvidenceSnapshot> = {
    version: 1,
    routes: Object.freeze(routes),
  }
  if (mounts !== undefined) out.mounts = Object.freeze(mounts)
  if (assurance !== undefined) out.assurance = assurance
  if (capabilities !== undefined) out.capabilities = capabilities
  return Object.freeze(out)
}

function routeKeyForEvidence(method: string, path: string): string {
  return `${method.toUpperCase()}\n${path}`
}

function validateComposedReportRoutes(
  report: ProjectEvidenceAssurance | ProjectEvidenceCapabilities,
  routeKeys: ReadonlySet<string>,
  kind: "assurance" | "capabilities",
): void {
  for (const route of report.routes) {
    if (!routeKeys.has(routeKeyForEvidence(route.method, route.path))) {
      throw new Error(
        `project evidence: ${kind} route ${route.method} ${route.path} is not present in the composed route set`,
      )
    }
  }
}

/** Compose page and mounted-app evidence into one deterministic snapshot. */
export function composeProjectEvidence(
  parts: readonly ProjectEvidenceCompositionPart[],
): ProjectEvidenceSnapshot {
  const routes: ProjectEvidenceRoute[] = []
  const routeKeys = new Set<string>()
  const mounts: ReflectedMount[] = []
  const assuranceReports: ProjectEvidenceAssurance[] = []
  const capabilityReports: ProjectEvidenceCapabilities[] = []

  for (const part of parts) {
    const prefix = part.pathPrefix ?? ""
    const mapped = remapEvidenceSnapshot(part.evidence, prefix)
    for (const route of mapped.routes) {
      const key = routeKeyForEvidence(route.method, route.path)
      if (routeKeys.has(key)) {
        throw new Error(`project evidence: duplicate composed route ${route.method} ${route.path}`)
      }
      routeKeys.add(key)
      routes.push(route)
    }
    mounts.push(...(mapped.mounts ?? []))
    if (mapped.assurance !== undefined) assuranceReports.push(mapped.assurance)
    if (mapped.capabilities !== undefined) capabilityReports.push(mapped.capabilities)
  }

  const assurance =
    assuranceReports.length === 0
      ? undefined
      : Object.freeze({
          ok: assuranceReports.every((report) => report.ok),
          routes: sortByRoute(assuranceReports.flatMap((report) => report.routes)),
          findings: sortByFinding(assuranceReports.flatMap((report) => report.findings)),
        })
  const capabilities =
    capabilityReports.length === 0
      ? undefined
      : Object.freeze({
          ok: capabilityReports.every((report) => report.ok),
          routes: sortByRoute(capabilityReports.flatMap((report) => report.routes)),
          findings: sortByFinding(capabilityReports.flatMap((report) => report.findings)),
        })
  if (assurance !== undefined) validateComposedReportRoutes(assurance, routeKeys, "assurance")
  if (capabilities !== undefined)
    validateComposedReportRoutes(capabilities, routeKeys, "capabilities")

  const out: Mutable<ProjectEvidenceSnapshot> = {
    version: 1,
    routes: sortByRoute(routes),
    ...mountsPart(mounts),
  }
  if (assurance !== undefined) out.assurance = assurance
  if (capabilities !== undefined) out.capabilities = capabilities
  return Object.freeze(out)
}
