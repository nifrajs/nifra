/**
 * Framework-neutral async boundaries. A boundary owns one named piece of UI data; the web core owns
 * lifecycle, concurrency, and isolation while each adapter decides how its `render` result is mounted.
 * The contract deliberately contains no React/Svelte/Vue/Preact types.
 */
import { isRequestAbort } from "./internal/request-abort.ts"

/** Request-scoped inputs available to dynamic and intercepting boundaries. */
export interface BoundaryRequestCtx {
  readonly request: Request
  readonly params: Readonly<Record<string, string>>
  readonly api: unknown
  readonly env: unknown
  readonly draft: boolean
  readonly search: Readonly<Record<string, unknown>>
  readonly signal: AbortSignal
  /**
   * Declare what this hole's data depends on, as keys in the cache-tag charset. In a live load of a
   * partially prerendered page the hole reloads when one of them changes; elsewhere it does nothing.
   */
  readonly live: (...keys: string[]) => void
}

/** Build-safe inputs available to a static boundary. It intentionally has no request/session/params API. */
export interface StaticCtx {
  readonly phase: "build"
  /** The deployment's origin, when the caller resolving static boundaries knows it. A request never
   * supplies it: the value is cached for every visitor, and a Host header is the client's to choose. */
  readonly origin?: string
}

/**
 * What a partially prerendered page's `shellLoader` receives. No request, env, draft or
 * search: the shell is shared by every visitor whose URL maps to the same params and locale.
 */
export interface ShellCtx {
  /** `"shell"`: built on demand at runtime, under the same rules as a build. */
  readonly phase: "build" | "shell"
  /** The deployment's origin from config, never from a Host header. */
  readonly origin?: string
  /** Decoded params, as the route pattern matched them. */
  readonly params: Readonly<Record<string, string>>
  readonly locale: string | undefined
  /** The route's declared `shellVariations` this request selected: declared keys and values only. */
  readonly variations: Readonly<Record<string, string>>
  /** Aborts on the shell build deadline, never on one visitor's disconnect. */
  readonly signal: AbortSignal
  /** The in-process api, unbound to any request: build-safe calls only, as in a prerender. */
  readonly api: unknown
}

/**
 * What a shared hole's loader receives. The keys it declares are kept with the built
 * entry and watched for every visitor it serves; a change reloads the hole, which the shared entry
 * answers until a purge by one of its `revalidateTags` drops it, so publish each key with a tag.
 */
export interface SharedHoleCtx extends ShellCtx {
  readonly live: (...keys: string[]) => void
}

export type BoundaryMode = "static" | "dynamic" | "shared" | { readonly intercept: string }

interface BoundaryBase<Data, UI> {
  readonly name: string
  readonly render: (data: Data) => UI
  readonly fallback?: UI
  /** Adapter-provided error slot name. The neutral core never imports a UI component. */
  readonly errorId?: string
}

export type StaticBoundary<Data, UI> = BoundaryBase<Data, UI> & {
  readonly mode: "static"
  readonly load?: (ctx: StaticCtx) => Data | Promise<Data>
}

export type DynamicBoundary<Data, UI> = BoundaryBase<Data, UI> & {
  readonly mode: "dynamic"
  readonly load?: (ctx: BoundaryRequestCtx) => Data | Promise<Data>
  /** Partial prerendering: the hole ships its props and hydrates. Default `false`. */
  readonly interactive?: boolean
  /** Partial prerendering: the hole's deadline in milliseconds. Default 5000. */
  readonly timeout?: number
}

/**
 * Partial prerendering: a hole that is the same for every visitor, built like the shell
 * from a request-free context and cached on its own `revalidate`, then written right after the shell.
 * Its loader entry in `boundaryLoaders` needs `revalidate`.
 */
export type SharedBoundary<Data, UI> = BoundaryBase<Data, UI> & {
  readonly mode: "shared"
  readonly load?: (ctx: SharedHoleCtx) => Data | Promise<Data>
  /** The hole ships its props and hydrates. Default `false`. */
  readonly interactive?: boolean
  /** How long a visitor waits for a build in milliseconds, then gets the error slot. Default 5000. */
  readonly timeout?: number
}

export type InterceptBoundary<Data, UI> = BoundaryBase<Data, UI> & {
  readonly mode: { readonly intercept: string }
  readonly load?: (ctx: BoundaryRequestCtx) => Data | Promise<Data>
}

/** A discriminated union: the `mode` selects the context type accepted by `load`. */
export type Boundary<Data, UI> =
  | StaticBoundary<Data, UI>
  | DynamicBoundary<Data, UI>
  | SharedBoundary<Data, UI>
  | InterceptBoundary<Data, UI>

/**
 * Erased runtime registration shape used by a route/layout manifest. This is intentionally a
 * structural union rather than `Boundary<never, unknown>`: a registration keeps its loader's
 * concrete data type at the declaration site, and function-parameter variance must not turn that
 * loader into `Promise<never>` when the manifest erases it.
 */
type ErasedBoundaryBase = {
  readonly name: string
  readonly render: (data: never) => unknown
  readonly fallback?: unknown
  readonly errorId?: string
}

export type BoundaryRegistration =
  | (ErasedBoundaryBase & {
      readonly mode: "static"
      readonly load?: (ctx: StaticCtx) => unknown | Promise<unknown>
    })
  | (ErasedBoundaryBase & {
      readonly mode: "dynamic"
      readonly load?: (ctx: BoundaryRequestCtx) => unknown | Promise<unknown>
    })
  | (ErasedBoundaryBase & {
      readonly mode: "shared"
      readonly load?: (ctx: SharedHoleCtx) => unknown | Promise<unknown>
    })
  | (ErasedBoundaryBase & {
      readonly mode: { readonly intercept: string }
      readonly load?: (ctx: BoundaryRequestCtx) => unknown | Promise<unknown>
    })

/** Neutral manifest descriptor: no framework component crosses the web core boundary. */
export interface BoundaryDescriptor {
  readonly name: string
  readonly mode: BoundaryMode
  readonly hasLoad: boolean
  readonly errorId?: string
}

export type BoundaryStatus = "unresolved" | "pending" | "ready" | "error"

export interface BoundaryError {
  readonly name: string
  readonly message: string
}

/** Serializable boundary state passed to the adapter's render seam. */
export interface BoundaryState {
  readonly name: string
  readonly mode: BoundaryMode
  readonly status: BoundaryStatus
  readonly data?: unknown
  readonly error?: BoundaryError
  readonly errorId?: string
  /** While an intercept boundary holds a target: the result of the last action posted to that target,
   * which the page's own `actionData` never sees. Only on a `"ready"` state. */
  readonly actionData?: unknown
  /** Set on a hole of a partially prerendered shell: the adapter renders an opaque host the PPR
   * runtime fills, not the boundary's content. */
  readonly ppr?: true
  /** On a hole the client reloads as a host: its frame, the server's HTML plus props when it
   * hydrates, usually deferred. */
  readonly fill?: unknown
  /** A live load kept this hole: the client shows the copy it holds. */
  readonly kept?: true
  /** Opaque: which live load the target's data came from (`@nifrajs/web/live-client`). */
  readonly live?: unknown
}

export type BoundaryStates = Readonly<Record<string, BoundaryState>>

/** A dynamic load that has started but is not part of the initial render barrier. */
export interface PendingBoundary {
  readonly name: string
  readonly mode: BoundaryMode
  readonly errorId?: string
  readonly promise: Promise<unknown>
}

/** Runtime handles for a concurrent boundary batch. `initial` is renderable immediately. */
export interface DynamicBoundaryBatch {
  readonly initial: BoundaryStates
  readonly pending: ReadonlyArray<PendingBoundary>
  /** Resolves to final per-boundary states for non-streaming consumers and tests. */
  readonly complete: Promise<BoundaryStates>
}

/** Public in-memory reference cache for build-safe static boundary values. It holds no payload outside
 * the process and is intentionally not a durable or tenant-aware cache implementation. */
export interface StaticBoundaryCache {
  get(boundary: BoundaryRegistration): Promise<unknown> | undefined
  set(boundary: BoundaryRegistration, value: Promise<unknown>): void
  /** Drop a value whose load failed, so the next request retries it. */
  delete?(boundary: BoundaryRegistration): void
}

export class MemoryStaticBoundaryCache implements StaticBoundaryCache {
  readonly #values = new WeakMap<BoundaryRegistration, Promise<unknown>>()

  get(boundary: BoundaryRegistration): Promise<unknown> | undefined {
    return this.#values.get(boundary)
  }

  set(boundary: BoundaryRegistration, value: Promise<unknown>): void {
    this.#values.set(boundary, value)
  }

  delete(boundary: BoundaryRegistration): void {
    this.#values.delete(boundary)
  }
}

export interface StaticBoundaryImportEdge {
  readonly from: string
  readonly to: string
}

export interface StaticBoundaryRoot {
  readonly name: string
  readonly module: string
}

/**
 * Enforce the second half of the static-boundary safety boundary. A build adapter supplies the
 * transitive module graph and the modules it has classified as request-scoped; a static root that
 * reaches one fails before any shared shell is emitted. Keeping this check graph-shaped makes it
 * usable by Bun/Vite without making the neutral web runtime depend on either bundler.
 */
function boundaryBase(boundary: {
  readonly name: string
  readonly mode: "static" | "dynamic" | "shared" | { readonly intercept: string }
  readonly errorId?: string
}) {
  const base: {
    name: string
    mode: "static" | "dynamic" | "shared" | { readonly intercept: string }
    errorId?: string
  } = {
    name: boundary.name,
    mode: boundary.mode,
  }
  if (boundary.errorId !== undefined) base.errorId = boundary.errorId
  return base
}

export function assertStaticBoundaryImports(
  roots: readonly StaticBoundaryRoot[],
  edges: readonly StaticBoundaryImportEdge[],
  requestScopedModules: ReadonlySet<string>,
): void {
  const next = new Map<string, string[]>()
  for (const edge of edges) {
    const children = next.get(edge.from)
    if (children === undefined) next.set(edge.from, [edge.to])
    else children.push(edge.to)
  }
  for (const root of roots) {
    const seen = new Set<string>([root.module])
    const queue = [root.module]
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const module = queue[cursor]
      if (module === undefined) continue
      if (requestScopedModules.has(module)) {
        throw new TypeError(
          `[nifra/web] static boundary "${root.name}" reaches request-scoped module "${module}"`,
        )
      }
      for (const child of next.get(module) ?? []) {
        if (!seen.has(child)) {
          seen.add(child)
          queue.push(child)
        }
      }
    }
  }
}

const BOUNDARY_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const MAX_INTERCEPT_PATH = 2048

const modeKey = (mode: BoundaryMode): string =>
  typeof mode === "string" ? mode : `intercept:${mode.intercept}`

const assertMode = (mode: BoundaryMode): void => {
  if (mode === "static" || mode === "dynamic" || mode === "shared") return
  if (
    typeof mode !== "object" ||
    mode === null ||
    typeof mode.intercept !== "string" ||
    mode.intercept.length === 0 ||
    mode.intercept.length > MAX_INTERCEPT_PATH ||
    !mode.intercept.startsWith("/") ||
    mode.intercept.startsWith("//")
  ) {
    throw new TypeError("[nifra/web] boundary intercept must be a same-origin path")
  }
}

/** Validate and serialize the neutral boundary manifest. Duplicate names fail closed at startup. */
export function boundaryDescriptors(
  boundaries: readonly BoundaryRegistration[],
): ReadonlyArray<BoundaryDescriptor> {
  const seen = new Set<string>()
  return boundaries.map((boundary) => {
    if (!BOUNDARY_NAME.test(boundary.name) || seen.has(boundary.name)) {
      throw new TypeError(`[nifra/web] invalid or duplicate boundary name "${boundary.name}"`)
    }
    assertMode(boundary.mode)
    seen.add(boundary.name)
    const obj: {
      errorId?: string
      name: string
      mode: "static" | "dynamic" | "shared" | { readonly intercept: string }
      hasLoad: boolean
    } = {
      name: boundary.name,
      mode: boundary.mode,
      hasLoad: boundary.load !== undefined,
    }
    if (boundary.errorId !== undefined) obj.errorId = boundary.errorId
    return obj
  })
}

const scopedContext = (context: BoundaryRequestCtx): BoundaryRequestCtx =>
  Object.freeze({
    request: context.request,
    params: Object.freeze({ ...context.params }),
    api: context.api,
    env: context.env,
    draft: context.draft,
    search: Object.freeze({ ...context.search }),
    signal: context.signal,
    live: context.live,
  })

/**
 * Redact a failed load into the client-visible slot. Boundary states are serialized into the document
 * (`window.__NIFRA_BOUNDARIES__`), so the thrown error's own message never crosses: a driver or fetch
 * failure carries hosts, credentials, and query text that a page is not allowed to publish. An `Error`
 * subclass name is withheld for the same reason - it names the internal library. The real error goes to
 * a generic server-console event, the same split `deferred.ts` uses for a rejected deferred value. The
 * log deliberately carries only the failure kind: exception messages can contain credentials, query
 * text, or user data and must not be copied into an operational sink by default.
 *
 * A boundary that wants to show the user something specific catches its own failure inside `load` and
 * returns that as data; the framework never guesses which parts of an exception are publishable.
 */
const boundaryError = (error: unknown, signal?: AbortSignal): BoundaryError => {
  if (error !== undefined && !isRequestAbort(signal, error)) {
    console.error("[nifra/web] boundary load failed", {
      kind: error instanceof Error ? "error" : typeof error,
    })
  }
  return { name: "Error", message: "Boundary failed" }
}

/**
 * Resolve all dynamic boundaries concurrently. Each receives a fresh frozen context object; one
 * failure becomes that boundary's error state and never rejects a sibling or exposes sibling data.
 * Static/intercepting modes remain `unresolved` until their phase-specific runtime owns them.
 */
export async function resolveDynamicBoundaries(
  boundaries: readonly BoundaryRegistration[],
  context: BoundaryRequestCtx,
): Promise<BoundaryStates> {
  return startDynamicBoundaries(boundaries, context).complete
}

/**
 * Start all dynamic boundary loads at once without making the page wait for the slowest sibling.
 * The initial states contain `status: "pending"`; callers that support deferred values can attach
 * each `pending.promise` to its own slot. `complete` still provides settled, isolated states to
 * non-streaming callers, preserving the simple reference API.
 */
export function startDynamicBoundaries(
  boundaries: readonly BoundaryRegistration[],
  context: BoundaryRequestCtx,
): DynamicBoundaryBatch {
  // Validation only: a bad name, a duplicate, or a malformed intercept path throws here rather than
  // producing a half-registered batch. It cannot return holes, so no slot below tests for one.
  boundaryDescriptors(boundaries)
  const initial: Record<string, BoundaryState> = {}
  const pending: PendingBoundary[] = []

  for (const boundary of boundaries) {
    const base = boundaryBase(boundary)
    if (boundary.mode !== "dynamic") {
      initial[boundary.name] = { ...base, status: "unresolved" }
      continue
    }
    if (boundary.load === undefined) {
      initial[boundary.name] = { ...base, status: "ready" }
      continue
    }
    // Promise.resolve().then() converts a synchronous throw into this boundary's rejection, so it
    // cannot abort siblings or escape before the caller attaches the deferred consumer.
    const promise = Promise.resolve().then(() => boundary.load?.(scopedContext(context)))
    const _arg1: { promise: Promise<unknown>; errorId?: string; name: string; mode: "dynamic" } = {
      name: boundary.name,
      mode: boundary.mode,
      promise,
    }
    if (boundary.errorId !== undefined) _arg1.errorId = boundary.errorId
    pending.push(_arg1)
    initial[boundary.name] = { ...base, status: "pending" }
  }

  const complete = Promise.all(
    boundaries.map(async (boundary) => {
      const base = boundaryBase(boundary)
      if (boundary.mode !== "dynamic") return { ...base, status: "unresolved" as const }
      if (boundary.load === undefined) return { ...base, status: "ready" as const }
      const load = pending.find((entry) => entry.name === boundary.name)
      if (load === undefined)
        return { ...base, status: "error" as const, error: boundaryError(undefined) }
      try {
        const data = await load.promise
        const obj: {
          data?: unknown
          status: "ready"
          errorId?: string
          name: string
          mode: "static" | "dynamic" | "shared" | { readonly intercept: string }
        } = {
          ...base,
          status: "ready" as const,
        }
        if (data !== undefined) obj.data = data
        return obj
      } catch (error) {
        return { ...base, status: "error" as const, error: boundaryError(error, context.signal) }
      }
    }),
  ).then((states) => Object.fromEntries(states.map((state) => [state.name, state])))

  return { initial, pending, complete }
}

/**
 * Resolve only explicitly annotated static boundaries with a request-free build context. Dynamic
 * and intercepting boundaries remain unresolved. Values are cached by boundary object identity in
 * the supplied in-memory cache, so a worker instance does not repeat a build-safe computation per
 * request. A rejected static load becomes that slot's error state; it never fabricates shared data.
 */
export async function resolveStaticBoundaries(
  boundaries: readonly BoundaryRegistration[],
  context: StaticCtx,
  cache: StaticBoundaryCache = DEFAULT_STATIC_CACHE,
): Promise<BoundaryStates> {
  // Validation only - see `startDynamicBoundaries`; the descriptor list has no holes to test for.
  boundaryDescriptors(boundaries)
  const states = await Promise.all(
    boundaries.map(async (boundary) => {
      if (boundary.mode !== "static") {
        const obj: {
          errorId?: string
          name: string
          mode: "dynamic" | "shared" | { readonly intercept: string }
          status: "unresolved"
        } = {
          name: boundary.name,
          mode: boundary.mode,
          status: "unresolved" as const,
        }
        if (boundary.errorId !== undefined) obj.errorId = boundary.errorId
        return obj
      }
      if (boundary.load === undefined) {
        const obj: { errorId?: string; name: string; mode: "static"; status: "ready" } = {
          name: boundary.name,
          mode: boundary.mode,
          status: "ready" as const,
        }
        if (boundary.errorId !== undefined) obj.errorId = boundary.errorId
        return obj
      }
      let value = cache.get(boundary)
      if (value === undefined) {
        const loading = Promise.resolve().then(() => boundary.load?.(context))
        cache.set(boundary, loading)
        // A failed load is not the boundary's value: the next request loads it again.
        loading.catch(() => {
          if (cache.get(boundary) === loading) cache.delete?.(boundary)
        })
        value = loading
      }
      try {
        const data = await value
        const obj: {
          errorId?: string
          data?: unknown
          name: string
          mode: "static"
          status: "ready"
        } = {
          name: boundary.name,
          mode: boundary.mode,
          status: "ready" as const,
        }
        if (data !== undefined) obj.data = data
        if (boundary.errorId !== undefined) obj.errorId = boundary.errorId
        return obj
      } catch (error) {
        const obj: {
          errorId?: string
          name: string
          mode: "static"
          status: "error"
          error: BoundaryError
        } = {
          name: boundary.name,
          mode: boundary.mode,
          status: "error" as const,
          error: boundaryError(error),
        }
        if (boundary.errorId !== undefined) obj.errorId = boundary.errorId
        return obj
      }
    }),
  )
  return Object.fromEntries(states.map((state) => [state.name, state]))
}

const DEFAULT_STATIC_CACHE = new MemoryStaticBoundaryCache()

/** Stable mode label for adapter registries and diagnostics. */
export function boundaryModeKey(mode: BoundaryMode): string {
  return modeKey(mode)
}
