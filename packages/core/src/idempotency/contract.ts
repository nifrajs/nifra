/** Whether a route's idempotency is satisfied by an in-process store or a durable (cross-restart) one. */
export type IdempotencyScope = "request" | "durable"

/** Default retention for a stored idempotent response: 24 hours. */
export const DEFAULT_IDEMPOTENCY_TTL_MS = 86_400_000

/** Default lease on a key whose handler is still running, with a store that can renew it: 60 seconds. */
export const DEFAULT_IDEMPOTENCY_PENDING_TTL_MS = 60_000

/** Default maximum response body retained by the standalone idempotency helpers: 1 MB. */
export const DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES = 1_000_000

/** Canonical request header carrying the client-chosen idempotency key. */
export const DEFAULT_IDEMPOTENCY_HEADER = "idempotency-key"

/** Header stamped on a replayed response so clients/proxies can tell a replay from a fresh run. */
export const IDEMPOTENT_REPLAY_HEADER = "x-nifra-idempotent-replay"

const KEY_MAX_LENGTH = 255

// A replay is a new HTTP exchange, not a byte-for-byte resurrection of connection state. Session
// setters and hop-by-hop headers belong only to the winning response. Filter on both write and read:
// durable stores may still contain records created by an older Nifra version.
const REPLAY_UNSAFE_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  "authentication-info",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authentication-info",
  "proxy-authorization",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
])

/** Select response headers safe to replay for a later request. */
export function replaySafeHeaders(
  headers: Iterable<readonly [string, string]>,
): readonly (readonly [string, string])[] {
  const safe: Array<readonly [string, string]> = []
  for (const [name, value] of headers) {
    if (!REPLAY_UNSAFE_RESPONSE_HEADERS.has(name.toLowerCase())) safe.push([name, value])
  }
  return safe
}

/** A serialized response held by a store. `body` is base64 so binary payloads round-trip intact. */
export interface StoredResponse {
  readonly status: number
  readonly headers: readonly (readonly [string, string])[]
  /** Base64-encoded response body; `""` when the response had no body. */
  readonly body: string
}

/** Outcome of reserving a key. */
export type IdempotencyBeginResult =
  | { readonly state: "new"; readonly reservation: string }
  | { readonly state: "replay"; readonly response: StoredResponse }
  | { readonly state: "mismatch" }
  | { readonly state: "in-flight" }
  | { readonly state: "capacity" }

/** Namespaces isolate the same client key across tenants/subjects without putting identity in a header. */
export interface IdempotencyEntryKey {
  readonly namespace: string
  readonly key: string
}

/** Identify the request and its reservation window. */
export interface IdempotencyBeginInput extends IdempotencyEntryKey {
  readonly fingerprint: string
  /** Retention for the completed response. */
  readonly ttlMs: number
  /**
   * Lease on a `new` reservation: it lapses after this long unless {@link IdempotencyStore.renew}
   * extends it, and `complete` then keeps the response for `ttlMs`. Passed only to a store with
   * `renew`; when absent, the pending reservation holds the key for `ttlMs`.
   */
  readonly pendingTtlMs?: number | undefined
}

/** Commit a response to an owned reservation. */
export interface IdempotencyCompletionInput extends IdempotencyEntryKey {
  /** Opaque ownership token returned by `begin(state:"new")`. */
  readonly reservation: string
  readonly response: StoredResponse
}

/** Identify the reservation that should be released. */
export interface IdempotencyAbandonInput extends IdempotencyEntryKey {
  /** Opaque ownership token returned by `begin(state:"new")`. */
  readonly reservation: string
}

/** Identify a pending lease and its renewal window. */
export interface IdempotencyRenewInput extends IdempotencyEntryKey {
  /** Opaque ownership token returned by `begin(state:"new")`. */
  readonly reservation: string
  /** The new lease, from now. */
  readonly ttlMs: number
}

/** Storage seam for idempotent responses. */
export interface IdempotencyStore {
  /**
   * An honest durability marker. Omit/`memory` for process-local stores; a route declaring
   * `scope: "durable"` rejects anything other than `durable` at registration.
   */
  readonly durability?: "memory" | "durable"
  /** Reserve one namespaced key. Exactly one concurrent caller may receive `new`. */
  begin(input: IdempotencyBeginInput): IdempotencyBeginResult | Promise<IdempotencyBeginResult>
  /**
   * Persist the final response only when `reservation` still owns the key. Returns false for a stale
   * completion (for example after expiry + re-reservation), which prevents an older request from
   * overwriting a newer result.
   */
  complete(input: IdempotencyCompletionInput): boolean | Promise<boolean>
  /** Release only the pending reservation owned by `reservation`. */
  abandon(input: IdempotencyAbandonInput): boolean | Promise<boolean>
  /**
   * Extend the pending reservation owned by `reservation` to `ttlMs` from now. Returns false when it
   * is gone, lapsed, or completed. The server calls it while the handler runs, so with it a key
   * whose process died frees after `pendingTtlMs` instead of `ttlMs`.
   */
  renew?(input: IdempotencyRenewInput): boolean | Promise<boolean>
}

/** A key must be a non-empty, bounded, control-char-free token. Fail closed on anything else. */
export function validIdempotencyKey(key: string): boolean {
  if (typeof key !== "string" || key.length === 0 || key.length > KEY_MAX_LENGTH) return false
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i)
    if (code < 33 || code > 126) return false
  }
  return true
}

/** Namespace values are server-resolved, bounded opaque tokens (normally a tenant/subject hash). */
export function validIdempotencyNamespace(namespace: string): boolean {
  return validIdempotencyKey(namespace)
}
