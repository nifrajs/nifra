/**
 * `@nifrajs/web-rust/client` — browser hydration, Nifra router mounting, error boundary, and
 * streaming WASM bridge loader.
 *
 * Kept in its own entry point so SSR code never ships to the client bundle.
 */

import type { MountRouterOptions, RenderProps, RouterState } from "@nifrajs/web"
import {
  type BridgeDocument,
  createBridge,
  type DomBridge,
  type WasmBridgeExports,
} from "./bridge.ts"

const ERROR_BOUNDARY_BRAND = Symbol.for("nifra.web-rust.error-boundary")

/** Lifecycle handle returned by a mounted or hydrated Rust/WASM route root. */
export interface MountedRustRoute {
  /** Updates reactive root signals in place on same-route navigation/revalidation (preserves focus/scroll). */
  update(props: RenderProps): void
  /** Disposes the Rust `Owner` scope and detaches event handlers on route change. */
  dispose(): void
}

/** Client-side route entry contract produced by `@nifrajs/web-rust/plugin` or handwritten islands. */
export interface RustClientEntry {
  hydrate(container: Element, props: RenderProps): MountedRustRoute
  mount(container: Element, props: RenderProps): MountedRustRoute
}

export interface ErrorBoundaryElement {
  readonly [ERROR_BOUNDARY_BRAND]: true
  readonly fallback: (props: {
    readonly data: { readonly name: string; readonly message: string }
  }) => unknown
}

function isErrorBoundary(entry: unknown): entry is ErrorBoundaryElement {
  return (
    typeof entry === "object" && entry !== null && Reflect.get(entry, ERROR_BOUNDARY_BRAND) === true
  )
}

function isRustClientEntry(entry: unknown): entry is RustClientEntry {
  return (
    typeof entry === "object" &&
    entry !== null &&
    typeof Reflect.get(entry, "hydrate") === "function" &&
    typeof Reflect.get(entry, "mount") === "function"
  )
}

/**
 * Builds an error-boundary chain element bound to `fallback` (a route's `_error` component).
 * DOM-transparent when no error occurs so SSR hydration markers stay aligned.
 */
export function errorBoundary(fallback: unknown): ErrorBoundaryElement {
  return {
    [ERROR_BOUNDARY_BRAND]: true,
    fallback(props) {
      if (typeof fallback === "function") {
        return Reflect.apply(fallback, undefined, [props])
      }
      return null
    },
  }
}

function snapshotToRenderProps(
  snapshot: RouterState,
  matchChains: MountRouterOptions["matchChains"],
): RenderProps {
  const path = snapshot.intercepted?.pagePath ?? snapshot.path
  const qIdx = path.indexOf("?")
  const search: Record<string, unknown> = {}
  if (qIdx !== -1) {
    const params = new URLSearchParams(path.slice(qIdx + 1))
    for (const [k, v] of params) {
      search[k] = v
    }
  }
  const props: {
    -readonly [K in keyof RenderProps]: RenderProps[K]
  } = {
    data: snapshot.data,
    pending: snapshot.pending,
    params: snapshot.params,
    path,
    search,
  }
  if (snapshot.layoutData !== undefined) props.layoutData = snapshot.layoutData
  if (snapshot.actionData !== undefined) props.actionData = snapshot.actionData
  if (snapshot.submission !== undefined) props.submission = snapshot.submission
  if (snapshot.boundaries !== undefined) props.boundaries = snapshot.boundaries
  if (snapshot.serverComponents !== undefined) props.serverComponents = snapshot.serverComponents
  const mc = matchChains?.[snapshot.routeId]
  if (mc !== undefined) props.matchChain = mc
  return props
}

function mountChain(
  chain: readonly unknown[],
  props: RenderProps,
  container: Element,
  isHydrate: boolean,
): MountedRustRoute {
  let boundary: ErrorBoundaryElement | undefined
  let leafEntry: RustClientEntry | undefined

  for (let i = 0; i < chain.length; i++) {
    const item = chain[i]
    if (isErrorBoundary(item)) {
      boundary = item
    } else if (isRustClientEntry(item)) {
      leafEntry = item
    }
  }

  const runWithBoundary = <T>(fn: () => T, fallbackReturn: T): T => {
    try {
      return fn()
    } catch (err) {
      if (boundary === undefined) throw err
      const e = err instanceof Error ? err : new Error(String(err))
      const rendered = boundary.fallback({ data: { name: e.name, message: e.message } })
      if (typeof rendered === "string") {
        container.textContent = rendered
      }
      return fallbackReturn
    }
  }

  const noop: MountedRustRoute = {
    update() {},
    dispose() {},
  }

  if (leafEntry === undefined) return noop

  const entry = leafEntry
  const mounted = runWithBoundary(
    () => (isHydrate ? entry.hydrate(container, props) : entry.mount(container, props)),
    noop,
  )

  return {
    update(nextProps) {
      runWithBoundary(() => {
        mounted.update(nextProps)
      }, undefined)
    },
    dispose() {
      mounted.dispose()
    },
  }
}

/** Hydrates a single server-rendered Rust layout `chain` inside `container`. */
export function hydrate(
  chain: readonly unknown[],
  props: RenderProps,
  container: Element,
): MountedRustRoute {
  return mountChain(chain, props, container, true)
}

/**
 * Mounts the `@nifrajs/web-rust` client router driven by Nifra's agnostic router store.
 *
 * - First mount calls `hydrate` to reuse SSR DOM in place.
 * - Same-route settles (revalidation, param/search change, live refresh, optimistic submit)
 *   call `update(nextProps)` in place, preserving layouts, focus, and scroll.
 * - Route changes dispose the previous Rust `Owner` scope and mount the new chain.
 */
export function mountRouter(options: MountRouterOptions): () => void {
  const { router, routes, matchChains, container } = options
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: MountRouterOptions.container is always a browser DOM Element at mount time.
  const el = container as Element

  let mountedRouteId: string | null = null
  let active: MountedRustRoute | undefined

  const mount = (first: boolean): void => {
    const initial = router.snapshot()
    mountedRouteId = initial.routeId
    const chain = routes[initial.routeId] ?? []
    active = mountChain(chain, snapshotToRenderProps(initial, matchChains), el, first)
  }

  mount(true)

  const unsubscribe = router.subscribe(() => {
    const snapshot = router.snapshot()
    if (snapshot.pending && snapshot.routeId === mountedRouteId) return
    if (snapshot.routeId === mountedRouteId) {
      active?.update(snapshotToRenderProps(snapshot, matchChains))
    } else {
      active?.dispose()
      mount(false)
    }
  })

  return () => {
    unsubscribe()
    active?.dispose()
  }
}

/** Streaming WASM exports expected by `loadWasmBridge`. */
export interface NifraWasmInstance {
  readonly bridge: DomBridge
  readonly instance: WebAssembly.Instance
}

/**
 * Instantiates a compiled `@nifrajs/web-rust` WASM module (preferring
 * `WebAssembly.instantiateStreaming`) and wires its `nifra_dom` imports to `createBridge`.
 */
export async function loadWasmBridge(
  root: Element,
  source: Response | Promise<Response> | BufferSource,
  doc?: BridgeDocument,
): Promise<NifraWasmInstance> {
  let bridge: DomBridge | undefined

  const imports: WebAssembly.Imports = {
    nifra_dom: {
      init_strings(ptr: number, len: number) {
        bridge?.initStrings(ptr, len)
      },
      flush(opsPtr: number, opsLen: number, strPtr: number, f64Ptr: number) {
        bridge?.flush(opsPtr, opsLen, strPtr, f64Ptr)
      },
    },
  }

  let instance: WebAssembly.Instance
  if (
    typeof WebAssembly.instantiateStreaming === "function" &&
    !(source instanceof ArrayBuffer) &&
    !ArrayBuffer.isView(source)
  ) {
    instance = (await WebAssembly.instantiateStreaming(source, imports)).instance
  } else {
    const bytes =
      source instanceof ArrayBuffer || ArrayBuffer.isView(source)
        ? source
        : await (await source).arrayBuffer()
    const mod = await WebAssembly.compile(bytes)
    instance = await WebAssembly.instantiate(mod, imports)
  }

  const rawExports = instance.exports
  const memory = rawExports.memory
  if (!(memory instanceof WebAssembly.Memory)) {
    throw new Error("@nifrajs/web-rust: WASM module must export `memory`")
  }

  const wasmExports: WasmBridgeExports = {
    scratch_ptr(byteLen: number): number {
      const fn = rawExports.scratch_ptr
      return typeof fn === "function" ? Number(Reflect.apply(fn, undefined, [byteLen])) : 0
    },
    on_evt(evtType: number, handlerId: number, keyCode: number, mods: number): number {
      const fn = rawExports.on_evt
      return typeof fn === "function"
        ? Number(Reflect.apply(fn, undefined, [evtType, handlerId, keyCode, mods]))
        : 0
    },
    on_str_evt(evtType: number, handlerId: number, byteLen: number): number {
      const fn = rawExports.on_str_evt
      return typeof fn === "function"
        ? Number(Reflect.apply(fn, undefined, [evtType, handlerId, byteLen]))
        : 0
    },
  }

  bridge = createBridge(root, memory, wasmExports, doc)
  const start = rawExports.nifra_start
  if (typeof start === "function") {
    Reflect.apply(start, undefined, [])
  }

  return { bridge, instance }
}
