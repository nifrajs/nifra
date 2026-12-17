import type { IdempotencyStore } from "../../idempotency.ts"
import type { RouteSchema } from "../context.ts"
/** Registration-resolved idempotency for a route: the config with its store + defaults pinned. */
export interface ResolvedIdempotency {
  readonly store: IdempotencyStore
  readonly ttlMs: number
  /** The lease renewed while a handler runs; unset when the store cannot renew. */
  readonly pendingTtlMs: number | undefined
  readonly headerName: string
  readonly namespace: NonNullable<RouteSchema["idempotency"]>["namespace"]
  readonly maxResponseBytes: number
}
