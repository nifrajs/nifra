/**
 * `@nifrajs/web-rust/canvas` — Hybrid GPU/Canvas island helper for Nifra.
 *
 * Keeps 95% of your app in fast, accessible native HTML while letting high-density viewports
 * (financial charts, node/graph editors, maps, CAD, 100k-cell grids) render via WebGPU, WebGL2,
 * or 2D Canvas from Rust/WASM — lazily hydrated through `@nifrajs/island-trigger`.
 */

import { type IslandStrategy, scheduleTrigger } from "@nifrajs/island-trigger"
import {
  escapeAttr,
  escapeHtml,
  html,
  type RustRenderResult,
  raw,
  type SafeHtml,
} from "./adapter.ts"
import { decodeStrategy } from "./islands.ts"

export type CanvasBackend = "webgpu" | "webgl2" | "2d"

export const POINTER_DOWN = 0
export const POINTER_MOVE = 1
export const POINTER_UP = 2
export const POINTER_WHEEL = 3

export interface RustCanvasIslandOptions {
  /** Stable canvas island identifier (e.g., `"orderbook-heatmap"`). */
  readonly name: string
  /** Public URL of the compiled Rust/WASM module. */
  readonly wasmUrl: string
  /** Required accessible label announced by screen readers for the `<canvas>`. */
  readonly ariaLabel: string
  /** Preferred graphics backend (default `"webgpu"`, falls back cleanly if unavailable). */
  readonly backend?: CanvasBackend
  /** Lazy hydration strategy via `@nifrajs/island-trigger` (default `"visible"`). */
  readonly strategy?: IslandStrategy
  /** Initial CSS width in pixels (default `640`). */
  readonly width?: number
  /** Initial CSS height in pixels (default `360`). */
  readonly height?: number
  /** JSON-serializable initial props passed to the Rust canvas module. */
  readonly props?: unknown
  /** Accessible fallback content rendered inside `<canvas>...</canvas>` before WASM mounts. */
  readonly fallback?: RustRenderResult
}

function encodeStrategy(strategy: IslandStrategy): string {
  if (typeof strategy === "string") return strategy
  return `media:${strategy.media}`
}

/**
 * Renders an accessible, zero-JS-fallback SSR `<nifra-rust-canvas>` island wrapper.
 */
export function rustCanvasIsland(options: RustCanvasIslandOptions): SafeHtml {
  const backend = options.backend ?? "webgpu"
  const strategy = encodeStrategy(options.strategy ?? "visible")
  const width = options.width ?? 640
  const height = options.height ?? 360
  const propsAttr =
    options.props === undefined ? "" : ` data-props="${escapeAttr(JSON.stringify(options.props))}"`
  const fallbackHtml =
    options.fallback === undefined || options.fallback === null
      ? escapeHtml(options.ariaLabel)
      : html`${options.fallback}`.html

  return raw(
    `<nifra-rust-canvas data-canvas="${escapeAttr(options.name)}" data-wasm="${escapeAttr(options.wasmUrl)}" data-backend="${escapeAttr(backend)}" data-strategy="${escapeAttr(strategy)}"${propsAttr}><canvas role="img" aria-label="${escapeAttr(options.ariaLabel)}" width="${width}" height="${height}" style="width:${width}px;height:${height}px;display:block">${fallbackHtml}</canvas></nifra-rust-canvas>`,
  )
}

/** Minimal Rust/WASM exports for a high-FPS canvas island. */
export interface RustCanvasExports {
  /** Called once when the canvas mounts with physical pixel dimensions. */
  nifra_canvas_init?(widthPx: number, heightPx: number, dpr: number): void
  /** Called on every animation frame with delta time (ms) and physical pixel dimensions. */
  nifra_canvas_frame(dtMs: number, widthPx: number, heightPx: number): void
  /** Optional DPR-scaled pointer handler (`kind`: 0=down, 1=move, 2=up, 3=wheel). */
  nifra_canvas_pointer?(kind: number, xPx: number, yPx: number, buttons: number): void
  /** Optional cleanup hook called on island disposal. */
  nifra_canvas_dispose?(): void
}

export interface CanvasSurfaceLike {
  width: number
  height: number
  readonly clientWidth?: number
  readonly clientHeight?: number
  getBoundingClientRect?(): { readonly left: number; readonly top: number }
  getContext?(contextId: string): unknown
  addEventListener(type: string, listener: (event: unknown) => void): void
  removeEventListener(type: string, listener: (event: unknown) => void): void
}

export interface MountRustCanvasOptions {
  readonly backend?: CanvasBackend
  readonly devicePixelRatio?: number
  readonly requestFrame?: (cb: (now: number) => void) => number
  readonly cancelFrame?: (id: number) => void
  readonly now?: () => number
}

export interface MountedRustCanvas {
  readonly backend: CanvasBackend
  readonly widthPx: number
  readonly heightPx: number
  /** Synchronizes backing store dimensions to CSS size * DPR. */
  resize(cssWidth: number, cssHeight: number): void
  /** Stops the animation loop, detaches listeners, and notifies Rust. */
  dispose(): void
}

/** Resolves the best available graphics backend, gracefully degrading WebGPU -> WebGL2 -> 2D. */
export function resolveCanvasBackend(
  canvas: CanvasSurfaceLike,
  preferred: CanvasBackend = "webgpu",
): CanvasBackend {
  if (preferred === "webgpu") {
    const hasGpu = typeof navigator !== "undefined" && Reflect.get(navigator, "gpu") !== undefined
    if (hasGpu && canvas.getContext?.("webgpu") != null) return "webgpu"
    if (canvas.getContext?.("webgl2") != null) return "webgl2"
    return "2d"
  }
  if (preferred === "webgl2") {
    return canvas.getContext?.("webgl2") != null ? "webgl2" : "2d"
  }
  return "2d"
}

/**
 * Mounts a Rust/WASM canvas island with DPR scaling, `requestAnimationFrame` loop, and
 * DPR-normalized pointer forwarding.
 */
export function mountRustCanvas(
  canvas: CanvasSurfaceLike,
  exports: RustCanvasExports,
  options: MountRustCanvasOptions = {},
): MountedRustCanvas {
  const dpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1)
  const backend = resolveCanvasBackend(canvas, options.backend ?? "webgpu")

  let widthPx = Math.max(1, Math.round((canvas.clientWidth || canvas.width || 640) * dpr))
  let heightPx = Math.max(1, Math.round((canvas.clientHeight || canvas.height || 360) * dpr))
  canvas.width = widthPx
  canvas.height = heightPx
  exports.nifra_canvas_init?.(widthPx, heightPx, dpr)

  const clock = options.now ?? (() => performance.now())
  const raf =
    options.requestFrame ??
    ((cb: (now: number) => void) =>
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(cb)
        : Number(setTimeout(() => cb(clock()), 16)))
  const caf =
    options.cancelFrame ??
    ((id: number) => {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id)
      else clearTimeout(id)
    })

  let disposed = false
  let lastTime = clock()
  let frameId = 0

  const tick = (now: number): void => {
    if (disposed) return
    const hidden = typeof document !== "undefined" && document.hidden
    if (!hidden) {
      const dt = Math.max(0, now - lastTime)
      lastTime = now
      exports.nifra_canvas_frame(dt, widthPx, heightPx)
    } else {
      lastTime = now
    }
    frameId = raf(tick)
  }
  frameId = raf(tick)

  const forwardPointer =
    (kind: number) =>
    (event: unknown): void => {
      if (disposed || exports.nifra_canvas_pointer === undefined) return
      if (typeof event !== "object" || event === null) return
      const rect = canvas.getBoundingClientRect?.() ?? { left: 0, top: 0 }
      const rawClientX = Reflect.get(event, "clientX")
      const rawClientY = Reflect.get(event, "clientY")
      const rawButtons = Reflect.get(event, "buttons")
      const x = ((typeof rawClientX === "number" ? rawClientX : 0) - rect.left) * dpr
      const y = ((typeof rawClientY === "number" ? rawClientY : 0) - rect.top) * dpr
      const buttons = typeof rawButtons === "number" ? rawButtons : 0
      exports.nifra_canvas_pointer(kind, x, y, buttons)
    }

  const onDown = forwardPointer(POINTER_DOWN)
  const onMove = forwardPointer(POINTER_MOVE)
  const onUp = forwardPointer(POINTER_UP)
  const onWheel = forwardPointer(POINTER_WHEEL)

  canvas.addEventListener("pointerdown", onDown)
  canvas.addEventListener("pointermove", onMove)
  canvas.addEventListener("pointerup", onUp)
  canvas.addEventListener("wheel", onWheel)

  return {
    backend,
    get widthPx() {
      return widthPx
    },
    get heightPx() {
      return heightPx
    },
    resize(cssWidth: number, cssHeight: number): void {
      if (disposed) return
      widthPx = Math.max(1, Math.round(cssWidth * dpr))
      heightPx = Math.max(1, Math.round(cssHeight * dpr))
      canvas.width = widthPx
      canvas.height = heightPx
      exports.nifra_canvas_init?.(widthPx, heightPx, dpr)
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      caf(frameId)
      canvas.removeEventListener("pointerdown", onDown)
      canvas.removeEventListener("pointermove", onMove)
      canvas.removeEventListener("pointerup", onUp)
      canvas.removeEventListener("wheel", onWheel)
      exports.nifra_canvas_dispose?.()
    },
  }
}

export interface HydrateCanvasesOptions {
  /** Custom loader override (defaults to `WebAssembly.instantiateStreaming(fetch(wasmUrl))`). */
  readonly load?: (
    canvas: Element,
    meta: {
      readonly name: string
      readonly wasmUrl: string
      readonly backend: CanvasBackend
      readonly props: unknown
    },
  ) => Promise<MountedRustCanvas | undefined> | undefined
}

function decodeBackend(value: string | null): CanvasBackend {
  if (value === "webgpu" || value === "webgl2" || value === "2d") return value
  return "webgpu"
}

/**
 * Finds all `<nifra-rust-canvas>` hosts inside `root` and schedules lazy hydration via
 * `@nifrajs/island-trigger`. Returns a disposer cancelling pending triggers and mounted loops.
 */
const CANVAS_PROPS_ENCODER = new TextEncoder()

export function hydrateRustCanvases(
  root: ParentNode = document,
  options: HydrateCanvasesOptions = {},
): () => void {
  const hosts = root.querySelectorAll("nifra-rust-canvas[data-canvas][data-wasm]")
  const disposers: Array<() => void> = []
  let disposed = false

  const registerMounted = (mounted: MountedRustCanvas | undefined): void => {
    if (mounted === undefined) return
    if (disposed) {
      mounted.dispose()
    } else {
      disposers.push(() => mounted.dispose())
    }
  }

  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i]
    if (host === undefined) continue
    const name = host.getAttribute("data-canvas") ?? ""
    const wasmUrl = host.getAttribute("data-wasm") ?? ""
    if (name === "" || wasmUrl === "") continue

    const backend = decodeBackend(host.getAttribute("data-backend"))
    const strategy = decodeStrategy(host.getAttribute("data-strategy"))
    const rawProps = host.getAttribute("data-props")
    let parsedProps: unknown
    if (rawProps !== null && rawProps.length > 0) {
      try {
        parsedProps = JSON.parse(rawProps)
      } catch {
        parsedProps = undefined
      }
    }

    const canvasEl = host.querySelector("canvas") ?? host
    const stop = scheduleTrigger(
      strategy,
      () => {
        if (disposed) return
        if (options.load !== undefined) {
          void Promise.resolve(
            options.load(canvasEl, { name, wasmUrl, backend, props: parsedProps }),
          ).then(registerMounted)
        } else {
          void WebAssembly.instantiateStreaming(fetch(wasmUrl)).then(({ instance }) => {
            if (disposed) return
            const frameFn = Reflect.get(instance.exports, "nifra_canvas_frame")
            if (typeof frameFn !== "function" || !(canvasEl instanceof HTMLCanvasElement)) return
            if (parsedProps !== undefined) {
              const initPropsFn = Reflect.get(instance.exports, "nifra_canvas_init_props")
              const scratchFn = Reflect.get(instance.exports, "scratch_ptr")
              const mem = Reflect.get(instance.exports, "memory")
              if (
                typeof initPropsFn === "function" &&
                typeof scratchFn === "function" &&
                mem instanceof WebAssembly.Memory
              ) {
                const encoded = CANVAS_PROPS_ENCODER.encode(JSON.stringify(parsedProps))
                const ptr = Number(Reflect.apply(scratchFn, undefined, [encoded.length]))
                new Uint8Array(mem.buffer, ptr, encoded.length).set(encoded)
                Reflect.apply(initPropsFn, undefined, [ptr, encoded.length])
              }
            }
            const initFn = Reflect.get(instance.exports, "nifra_canvas_init")
            const ptrFn = Reflect.get(instance.exports, "nifra_canvas_pointer")
            const dispFn = Reflect.get(instance.exports, "nifra_canvas_dispose")
            const exports: RustCanvasExports = {
              nifra_canvas_frame: (dt, w, h) => {
                Reflect.apply(frameFn, undefined, [dt, w, h])
              },
            }
            if (typeof initFn === "function") {
              exports.nifra_canvas_init = (w: number, h: number, dpr: number) => {
                Reflect.apply(initFn, undefined, [w, h, dpr])
              }
            }
            if (typeof ptrFn === "function") {
              exports.nifra_canvas_pointer = (k: number, x: number, y: number, b: number) => {
                Reflect.apply(ptrFn, undefined, [k, x, y, b])
              }
            }
            if (typeof dispFn === "function") {
              exports.nifra_canvas_dispose = () => {
                Reflect.apply(dispFn, undefined, [])
              }
            }
            registerMounted(mountRustCanvas(canvasEl, exports, { backend }))
          })
        }
      },
      { target: host },
    )
    disposers.push(stop)
  }

  return () => {
    if (disposed) return
    disposed = true
    for (const stop of disposers) stop()
  }
}
