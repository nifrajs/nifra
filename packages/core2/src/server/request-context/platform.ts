import type { Platform } from "../context.ts"
import type { RequestSource } from "../request-types.ts"

/** Where a serving adapter that shares one platform across requests leaves its socket-peer lookup.
 * `c.clientIp` calls it with the request when a handler reads the address, so a request whose
 * handler never reads it costs the adapter neither a lookup nor a platform object of its own. */
export const PLATFORM_PEER = Symbol()

/** Where a Bun listener leaves the idle timeout of a request's connection: called with the request
 * and the seconds to allow, or `undefined` to put back the listener's own. */
export const PLATFORM_IDLE_TIMEOUT = Symbol()

/** The request the adapter received, on a platform made for one request: the routed source may be a
 * rewritten or stripped copy, which Bun does not know. */
export const PLATFORM_REQUEST = Symbol()

export type PeerPlatform = Platform & {
  readonly [PLATFORM_PEER]?: (source: RequestSource) => string | undefined
  readonly [PLATFORM_IDLE_TIMEOUT]?: (source: RequestSource, seconds: number | undefined) => void
  readonly [PLATFORM_REQUEST]?: RequestSource
}
