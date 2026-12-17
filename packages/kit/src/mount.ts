import { canCheckCopies, recordKitCopy } from "./copies.ts"
/** Global symbol so independently bundled copies of core/client/web still agree on the mount seam. */
export const NIFRA_BACKEND_MOUNT = Symbol.for("@nifrajs/backend-mount")

/** Optional symbol-keyed upgrade seam carried by an in-process client mount. */
export const NIFRA_BACKEND_WS_MOUNT = Symbol.for("@nifrajs/backend-ws-mount")

/** Internal runtime-provider seam used when an in-process WebSocket backend is mounted in Bun. */
export const NIFRA_BACKEND_WS_RUNTIME = Symbol.for("@nifrajs/backend-ws-runtime")

/** Optional offline assurance/evidence seam for composed applications. */
export const NIFRA_BACKEND_EVIDENCE = Symbol.for("@nifrajs/backend-evidence")

/** Bind platform fields to an in-process client without forwarding request headers. */
export const NIFRA_BACKEND_BIND_PLATFORM = Symbol.for("@nifrajs/backend-bind-platform")

export { NIFRA_PLATFORM_CLIENT_IP_DERIVED } from "./server/client-ip.ts"

/** List mounts that intercept a path before route matching. */
export function preRouteMountPaths(app: unknown): readonly string[] {
  if (typeof app !== "object" || app === null || !("fetchMounts" in app)) return []
  const mounts = app.fetchMounts
  if (!Array.isArray(mounts)) return []
  const paths: string[] = []
  for (const mount of mounts) {
    if (mount?.beforeRoutes === true && typeof mount.path === "string") paths.push(mount.path)
  }
  return paths
}

const RESIDENT_BODIES = new WeakSet<Response>()

/** Set once an in-process client exists, so the leanest response lane records its bodies too. */
export let residentBodiesRecorded = false

/** Called by an in-process client: nothing else reads the record, so until then it can be skipped. */
export function recordResidentBodies(): void {
  residentBodiesRecorded = true
}

/** Mark a response whose complete body was serialized in memory. */
export function markResidentBody(response: Response): Response {
  RESIDENT_BODIES.add(response)
  return response
}

/** Whether {@link markResidentBody} recorded `response`. Another copy of this module did not. */
export function hasResidentBody(response: Response): boolean {
  return RESIDENT_BODIES.has(response)
}

if (canCheckCopies && process.env.NODE_ENV !== "production") recordKitCopy()
