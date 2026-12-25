/**
 * `@nifrajs/web-rust/client` — browser hydration, Nifra router mounting, error boundary, and
 * streaming WASM bridge loader.
 *
 * Kept in its own entry point so SSR code never ships to the client bundle.
 */

import type { MountRouterOptions, RenderProps, RouterState } from "@nifrajs/web"
import { routeProps } from "@nifrajs/web/internal/route-props-runtime"
import { rustAdapter, SafeHtml } from "./adapter.ts"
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
  searchSchemas: MountRouterOptions["searchSchemas"],
  matchChains: MountRouterOptions["matchChains"],
): RenderProps {
  const props = routeProps(snapshot, searchSchemas, matchChains)
  if (snapshot.pendingPath !== undefined) props.pendingPath = snapshot.pendingPath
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
  const fnChain: unknown[] = []

  for (let i = 0; i < chain.length; i++) {
    const item = chain[i]
    if (isErrorBoundary(item)) {
      boundary = item
    } else if (isRustClientEntry(item)) {
      leafEntry = item
    } else if (typeof item === "function") {
      fnChain.push(item)
    }
  }

  const runWithBoundary = <T>(fn: () => T, fallbackReturn: T): T => {
    try {
      return fn()
    } catch (err) {
      if (boundary === undefined) throw err
      const e = err instanceof Error ? err : new Error(String(err))
      const rendered = boundary.fallback({ data: { name: e.name, message: e.message } })
      if (rendered instanceof SafeHtml) {
        container.innerHTML = rendered.html
      } else if (typeof rendered === "string") {
        container.textContent = rendered
      }
      return fallbackReturn
    }
  }

  const noop: MountedRustRoute = {
    update() {},
    dispose() {},
  }

  if (leafEntry === undefined) {
    if (fnChain.length === 0) return noop
    const renderFnChain = (nextProps: RenderProps): void => {
      const rendered = rustAdapter.renderToString?.(fnChain, nextProps)
      if (typeof rendered === "string") {
        container.innerHTML = rendered
      }
    }
    runWithBoundary(() => {
      if (!isHydrate || container.innerHTML === "") {
        renderFnChain(props)
      }
    }, undefined)
    return {
      update(nextProps) {
        runWithBoundary(() => {
          renderFnChain(nextProps)
        }, undefined)
      },
      dispose() {},
    }
  }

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
  const { router, routes, searchSchemas, matchChains, container } = options
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: MountRouterOptions.container is always a browser DOM Element at mount time.
  const el = container as Element

  let mountedRouteId: string | null = null
  let active: MountedRustRoute | undefined

  const mount = (first: boolean): void => {
    const initial = router.snapshot()
    const chain = routes[initial.routeId] ?? []
    const nextActive = mountChain(
      chain,
      snapshotToRenderProps(initial, searchSchemas, matchChains),
      el,
      first,
    )
    active = nextActive
    mountedRouteId = initial.routeId
  }

  mount(true)

  const unsubscribe = router.subscribe(() => {
    const snapshot = router.snapshot()
    if (snapshot.routeId === mountedRouteId && active !== undefined) {
      active.update(snapshotToRenderProps(snapshot, searchSchemas, matchChains))
    } else {
      const prev = active
      active = undefined
      mountedRouteId = null
      prev?.dispose()
      mount(false)
    }
  })

  return () => {
    unsubscribe()
    const prev = active
    active = undefined
    mountedRouteId = null
    prev?.dispose()
  }
}

/** Streaming WASM exports expected by `loadWasmBridge`. */
export interface NifraWasmInstance {
  readonly bridge: DomBridge
  readonly instance: WebAssembly.Instance
  /** Disposes the DOM bridge and removes its delegated root event listeners. */
  dispose(): void
}

export interface LoadWasmBridgeOptions {
  readonly doc?: BridgeDocument
  /** Optional initial JSON-serializable props passed to `nifra_init_props(ptr, len)` before `nifra_start()`. */
  readonly props?: unknown
  /** Maximum UTF-8 byte length allowed for serialized `props` copied into WASM memory (default 256 KiB). */
  readonly maxPropsBytes?: number
  /**
   * Aborting before the guest starts rejects the load at once, so a stopped island never touches the
   * DOM. It does not cancel a response still in flight: pass the signal to your own `fetch` for that.
   */
  readonly signal?: AbortSignal
}

const PROPS_ENCODER = new TextEncoder()
const DEFAULT_MAX_PROPS_BYTES = 262_144

/** Rejects on abort even while `work` is unsettled. The work itself runs on. */
function abortable<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

/**
 * Instantiates a compiled `@nifrajs/web-rust` WASM module (preferring
 * `WebAssembly.instantiateStreaming`) and wires its `nifra_dom` imports to `createBridge`.
 */
export async function loadWasmBridge(
  root: Element,
  source: Response | Promise<Response> | BufferSource,
  docOrOptions?: BridgeDocument | LoadWasmBridgeOptions,
): Promise<NifraWasmInstance> {
  const doc =
    docOrOptions !== undefined && "createElement" in docOrOptions ? docOrOptions : docOrOptions?.doc
  const initialProps =
    docOrOptions !== undefined && !("createElement" in docOrOptions)
      ? docOrOptions.props
      : undefined
  const maxPropsBytes =
    docOrOptions !== undefined && !("createElement" in docOrOptions)
      ? (docOrOptions.maxPropsBytes ?? DEFAULT_MAX_PROPS_BYTES)
      : DEFAULT_MAX_PROPS_BYTES

  const signal =
    docOrOptions !== undefined && !("createElement" in docOrOptions)
      ? docOrOptions.signal
      : undefined

  let bridge: DomBridge | undefined
  // A guest with no mutable globals, such as Blood, keeps its state here between events.
  let state: Uint8Array = new Uint8Array(0)
  let memory: WebAssembly.Memory | undefined

  const guestBytes = (ptr: number, len: number): Uint8Array => {
    const start = ptr >>> 0
    const length = len >>> 0
    if (memory === undefined || start + length > memory.buffer.byteLength) {
      throw new RangeError(`@nifrajs/web-rust: guest buffer (${start}, ${length}) is out of bounds`)
    }
    return new Uint8Array(memory.buffer, start, length)
  }

  const dom = {
    save(ptr: number, len: number) {
      if (len >>> 0 > maxPropsBytes) {
        throw new RangeError(
          `@nifrajs/web-rust: guest state (${len >>> 0} bytes) exceeds maxPropsBytes (${maxPropsBytes})`,
        )
      }
      state = guestBytes(ptr, len).slice()
    },
    /** Returns the state's length, and writes it only when the guest left room for all of it. */
    load(ptr: number, len: number): number {
      if (state.length <= len >>> 0) guestBytes(ptr, state.length).set(state)
      return state.length
    },
    init_strings(ptr: number, len: number) {
      if (bridge === undefined) {
        throw new Error(
          "@nifrajs/web-rust: `nifra_dom.init_strings` called before bridge is ready; run initialization from the exported `nifra_start` hook instead of the WASM start section",
        )
      }
      bridge.initStrings(ptr, len)
    },
    flush(opsPtr: number, opsLen: number, strPtr: number, f64Ptr: number) {
      if (bridge === undefined) {
        throw new Error(
          "@nifrajs/web-rust: `nifra_dom.flush` called before bridge is ready; flush mutations from the exported `nifra_start` hook instead of the WASM start section",
        )
      }
      bridge.flush(opsPtr, opsLen, strPtr, f64Ptr)
    },
  }
  // A guest toolchain that cannot name an import module, such as Blood, imports from `env`.
  const imports: WebAssembly.Imports = {
    nifra_dom: dom,
    env: {
      nifra_init_strings: dom.init_strings,
      nifra_flush: dom.flush,
      nifra_save: dom.save,
      nifra_load: dom.load,
    },
  }

  const instantiate = async (): Promise<WebAssembly.Instance> => {
    if (
      typeof WebAssembly.instantiateStreaming === "function" &&
      !(source instanceof ArrayBuffer) &&
      !ArrayBuffer.isView(source)
    ) {
      return (await WebAssembly.instantiateStreaming(source, imports)).instance
    }
    const bytes =
      source instanceof ArrayBuffer || ArrayBuffer.isView(source)
        ? source
        : await (await source).arrayBuffer()
    const mod = await WebAssembly.compile(bytes)
    return WebAssembly.instantiate(mod, imports)
  }
  const instance = await abortable(instantiate(), signal)

  const rawExports = instance.exports
  const exported = rawExports.memory
  if (!(exported instanceof WebAssembly.Memory)) {
    throw new Error("@nifrajs/web-rust: WASM module must export `memory`")
  }
  memory = exported

  const initPropsFn = rawExports.nifra_init_props
  let encodedProps: Uint8Array | undefined
  if (initialProps !== undefined && typeof initPropsFn === "function") {
    const serialized = JSON.stringify(initialProps)
    if (serialized === undefined) {
      throw new TypeError("@nifrajs/web-rust: initial props must be JSON-serializable")
    }
    encodedProps = PROPS_ENCODER.encode(serialized)
    if (encodedProps.length > maxPropsBytes) {
      throw new RangeError(
        `@nifrajs/web-rust: initial props (${encodedProps.length} bytes) exceed maxPropsBytes (${maxPropsBytes})`,
      )
    }
  }
  // Nothing of the guest has run and nothing is bound to `root` yet; `toJSON` above may have aborted.
  signal?.throwIfAborted()

  // `wasm-ld` leaves static constructors to the host when it exports them.
  const ctors = rawExports.__wasm_call_ctors
  if (typeof ctors === "function") Reflect.apply(ctors, undefined, [])

  let scratch = 0
  let capacity = 0
  const wasmExports: WasmBridgeExports = {
    scratch_ptr(byteLen: number): number {
      const fn = rawExports.scratch_ptr
      if (typeof fn === "function") return Number(Reflect.apply(fn, undefined, [byteLen]))
      // A guest without its own scratch buffer, such as Blood, exports its allocator instead.
      const { blood_alloc: alloc, blood_free: free } = rawExports
      if (typeof alloc !== "function" || typeof free !== "function") {
        throw new Error(
          "@nifrajs/web-rust: WASM module must export `scratch_ptr(byteLen)`, or `blood_alloc` and `blood_free`, to receive strings",
        )
      }
      if (byteLen > capacity) {
        if (capacity > 0) Reflect.apply(free, undefined, [scratch, capacity])
        scratch = Number(Reflect.apply(alloc, undefined, [byteLen, 1])) >>> 0
        capacity = scratch === 0 ? 0 : byteLen
        if (scratch === 0) {
          throw new RangeError(`@nifrajs/web-rust: the guest could not allocate ${byteLen} bytes`)
        }
      }
      return scratch
    },
    on_evt(evtType: number, handlerId: number, keyCode: number, mods: number): number {
      const fn = rawExports.on_evt
      return typeof fn === "function"
        ? Number(Reflect.apply(fn, undefined, [evtType, handlerId, keyCode, mods]))
        : 0
    },
    on_str_evt(evtType: number, handlerId: number, byteLen: number): number {
      const fn = rawExports.on_str_evt
      if (typeof fn !== "function") {
        throw new Error(
          "@nifrajs/web-rust: WASM module must export `on_str_evt` to receive string events",
        )
      }
      // A guest that owns its scratch buffer is told the length; any other is also told where it is.
      const args =
        typeof rawExports.scratch_ptr === "function"
          ? [evtType, handlerId, byteLen]
          : [evtType, handlerId, scratch, byteLen]
      return Number(Reflect.apply(fn, undefined, args))
    },
  }

  bridge = createBridge(root, exported, wasmExports, doc)

  // The caller gets no disposer from a failed load, so listeners the guest bound are removed here.
  try {
    if (encodedProps !== undefined && typeof initPropsFn === "function") {
      const ptr = wasmExports.scratch_ptr(encodedProps.length)
      if (
        !Number.isInteger(ptr) ||
        ptr < 0 ||
        ptr + encodedProps.length > exported.buffer.byteLength
      ) {
        throw new RangeError(
          `@nifrajs/web-rust: scratch_ptr(${encodedProps.length}) returned out-of-bounds offset ${ptr} (memory size ${exported.buffer.byteLength})`,
        )
      }
      new Uint8Array(exported.buffer, ptr, encodedProps.length).set(encodedProps)
      Reflect.apply(initPropsFn, undefined, [ptr, encodedProps.length])
    }

    const start = rawExports.nifra_start
    if (typeof start === "function") {
      Reflect.apply(start, undefined, [])
    }
  } catch (cause) {
    bridge.dispose()
    throw cause
  }

  return {
    bridge,
    instance,
    dispose() {
      bridge?.dispose()
    },
  }
}
