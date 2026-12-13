import { RouteConfigError } from "../../errors.ts"
import {
  DEFAULT_IDEMPOTENCY_HEADER,
  DEFAULT_IDEMPOTENCY_PENDING_TTL_MS,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  type IdempotencyStore,
  MemoryIdempotencyStore,
  validIdempotencyNamespace,
} from "../../idempotency.ts"
import { markEffect } from "../../internal/effect-execution.ts"
import type { RouteEntry } from "../../internal/route-execution.ts"
import type { IdempotencyResume } from "../../internal/route-program.ts"
import type { Platform, RouteSchema } from "../context.ts"
import { INSTALL_IDEMPOTENCY } from "../install.ts"
import type { IdentityPlugin, RawContext, RequestSource } from "../server.ts"
import { admit } from "./admit.ts"
import { finishRequest, HANDLER_ENTERED, prepareRequest } from "./request.ts"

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

/** The injected idempotency implementation the kernel calls through when the plugin is installed. */
export interface IdempotencyRuntime {
  readonly trackEffect: (context: object, committed: boolean) => void
  /** Resolve a route's declared idempotency into a pinned store + defaults, or `undefined` when off. */
  resolve(
    schema: RouteSchema | undefined,
    authenticated: boolean,
    maxBodyBytes: number,
  ): ResolvedIdempotency | undefined
  /** Wrap an idempotent route's handler so the lane can tell a request rejected before it ran. */
  wrapHandler<C extends { readonly req: Request }>(
    handler: (context: C) => unknown,
  ): (context: C) => unknown
  /** Prepare the body lanes and release their owned reader on every response, error or deadline. */
  run(
    source: RequestSource,
    platform: Platform | undefined,
    execute: (request: Request) => Response | Promise<Response>,
  ): Promise<Response>
  /**
   * The dedupe gate, entered from inside the route program: after authentication on an auth-first
   * route, first on any other, and always under the request deadline. It reads the key, fingerprints
   * the payload, consults the store, then resumes the program, replays, or rejects.
   */
  gate(
    entry: RouteEntry,
    ctx: RawContext,
    wrapResponse: (response: Response) => Response,
    resume: IdempotencyResume<Response>,
    fail: (error: unknown) => Response | Promise<Response>,
  ): Promise<Response>
}

/** The install seam a server exposes so the `idempotency()` plugin can hand it a runtime. */
interface IdempotencyInstallable {
  [INSTALL_IDEMPOTENCY](runtime: IdempotencyRuntime): void
}

/**
 * Enable request idempotency. Routes that declare `schema.idempotency` get the dedupe lane: a repeat
 * `Idempotency-Key` rechecks the current route prerequisites (authentication, validation and policy
 * hooks) before replaying the stored response. The handler, effect ledger and stored response
 * transformations run only for the fresh request. Without this plugin,
 * declaring `schema.idempotency` is a registration error (the safety gate can never be silently
 * dropped). `store` is the app-wide default backing routes that do not pin their own; omit it for a
 * shared in-process store (development/tests only - inject a durable store in production).
 */
export interface IdempotencyPluginOptions {
  readonly store?: IdempotencyStore | undefined
}

export function idempotency(options?: IdempotencyPluginOptions): IdentityPlugin {
  const runtime = createIdempotencyRuntime(options)
  const apply = <S extends object>(app: S): S => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The plugin receives a Server with this internal Symbol.for installer.
    ;(app as S & IdempotencyInstallable)[INSTALL_IDEMPOTENCY](runtime)
    return app
  }
  return Object.assign(apply, { pluginName: "nifra:idempotency" })
}

/**
 * Build an idempotency runtime. `store` is the app-wide default backing routes that declare
 * `schema.idempotency` without their own `store`; when omitted, a shared in-process
 * {@link MemoryIdempotencyStore} is created lazily on first idempotent route.
 */
export function createIdempotencyRuntime(options?: IdempotencyPluginOptions): IdempotencyRuntime {
  const configuredStore = options?.store
  let lazyStore: IdempotencyStore | undefined
  const defaultStore = (): IdempotencyStore => {
    if (configuredStore !== undefined) return configuredStore
    lazyStore ??= new MemoryIdempotencyStore()
    return lazyStore
  }

  return {
    trackEffect(context, committed) {
      markEffect(context, committed)
    },
    wrapHandler(handler) {
      return (context) => {
        HANDLER_ENTERED.add(context.req)
        return handler(context)
      }
    },
    resolve(schema, authenticated, maxBodyBytes) {
      const config = schema?.idempotency
      if (config === undefined) return undefined
      if (schema?.sse !== undefined) {
        throw new RouteConfigError(
          "INVALID_IDEMPOTENCY",
          "streaming/SSE responses cannot be used on an idempotency route",
        )
      }
      const store = config.store ?? defaultStore()
      if (config.scope === "durable" && store.durability !== "durable") {
        throw new RouteConfigError(
          "INVALID_IDEMPOTENCY",
          'durable idempotency requires a durable store (store.durability must be "durable")',
        )
      }
      const ttlMs = config.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS
      if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
        throw new RouteConfigError(
          "INVALID_IDEMPOTENCY",
          "idempotency ttlMs must be a finite positive number",
        )
      }
      const pendingTtlMs = config.pendingTtlMs
      if (
        pendingTtlMs !== undefined &&
        (store.renew === undefined || !Number.isSafeInteger(pendingTtlMs) || pendingTtlMs <= 0)
      ) {
        throw new RouteConfigError(
          "INVALID_IDEMPOTENCY",
          "idempotency pendingTtlMs must be a positive integer, on a store that implements renew()",
        )
      }
      const headerName = (config.headerName ?? DEFAULT_IDEMPOTENCY_HEADER).toLowerCase()
      try {
        new Headers().set(headerName, "probe")
      } catch {
        throw new RouteConfigError(
          "INVALID_IDEMPOTENCY",
          `invalid idempotency header name ${JSON.stringify(headerName)}`,
        )
      }
      const namespace = config.namespace
      if (namespace === undefined) {
        throw new RouteConfigError(
          "INVALID_IDEMPOTENCY",
          "idempotency namespace is required; use a principal resolver or an explicit shared scope",
        )
      }
      if (typeof namespace === "string" && !validIdempotencyNamespace(namespace)) {
        throw new RouteConfigError(
          "INVALID_IDEMPOTENCY",
          `invalid idempotency namespace ${JSON.stringify(namespace)}`,
        )
      }
      if (authenticated && typeof namespace !== "function") {
        throw new RouteConfigError(
          "INVALID_IDEMPOTENCY",
          "authenticated idempotency routes require a principal namespace resolver",
        )
      }
      const maxResponseBytes = config.maxResponseBytes ?? maxBodyBytes
      if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1) {
        throw new RouteConfigError(
          "INVALID_IDEMPOTENCY",
          "idempotency maxResponseBytes must be a positive integer",
        )
      }
      return Object.freeze({
        store,
        ttlMs,
        pendingTtlMs:
          store.renew === undefined
            ? undefined
            : (pendingTtlMs ?? DEFAULT_IDEMPOTENCY_PENDING_TTL_MS),
        headerName,
        namespace,
        maxResponseBytes,
      })
    },

    async run(source, platform, execute) {
      const request = prepareRequest(source, platform)
      try {
        return await execute(request)
      } finally {
        finishRequest(request)
      }
    },

    gate(entry, ctx, wrapResponse, resume, fail) {
      let escaped: { readonly error: unknown } | undefined
      const resumed: IdempotencyResume<Response> = async (next, program) => {
        try {
          return await resume(next, program)
        } catch (error) {
          escaped = { error }
          throw error
        }
      }
      return admit(entry, ctx, wrapResponse, resumed).catch((error: unknown) => {
        // A failure the resumed program let escape has met its error boundary already.
        if (escaped !== undefined && escaped.error === error) throw error
        return fail(error)
      })
    },
  }
}
