/**
 * Browser entry for `examples/web-rust`.
 *
 * Hydrates both:
 * - Native-HTML `<nifra-rust-island>` hosts (counter, 100k-row VirtualList grid)
 * - Hybrid GPU/Canvas `<nifra-rust-canvas>` hosts (10k-cell market heatmap)
 * lazily according to each host's `data-strategy` (`load`, `idle`, `visible`, `interaction`, `media:...`).
 */
import { createBridge } from "@nifrajs/web-rust/bridge"
import {
  type CanvasSurfaceLike,
  hydrateRustCanvases,
  mountRustCanvas,
} from "@nifrajs/web-rust/canvas"
import { hydrateRustIslands } from "@nifrajs/web-rust/islands"

/** Height of the `.viewport` scroller in `server.ts`. */
const VIEWPORT_HEIGHT_PX = 440

async function loadCounterCrate(wasmUrl: string) {
  const response = await fetch(wasmUrl)
  if (!response.ok) {
    throw new Error(`Failed to fetch ${wasmUrl} (${response.status})`)
  }
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {})
  const memory = Reflect.get(instance.exports, "memory")
  if (!(memory instanceof WebAssembly.Memory)) {
    throw new Error(`WASM module ${wasmUrl} did not export memory`)
  }
  const call = (name: string, ...args: number[]): number => {
    const fn = Reflect.get(instance.exports, name)
    if (typeof fn !== "function") {
      throw new Error(`WASM module ${wasmUrl} does not export ${name}`)
    }
    return Number(Reflect.apply(fn, undefined, args))
  }
  return { instance, memory, call }
}

function initialCount(props: unknown): number {
  if (typeof props !== "object" || props === null) return 0
  const value = Reflect.get(props, "initialCount")
  return typeof value === "number" ? value : 0
}

hydrateRustIslands(document, {
  async load(host, { name, wasmUrl, props }) {
    const { instance, memory, call } = await loadCounterCrate(wasmUrl)
    // The crate holds two apps, each with its own buffer behind its own export prefix.
    const counter = name === "counter-island"
    const prefix = counter ? "nifra" : "nifra_app"
    host.textContent = ""
    const bridge = createBridge(host, memory, {
      scratch_ptr: () => 0,
      on_evt(_evtType, handlerId) {
        call("nifra_dispatch_event", handlerId, 0)
        flush()
        return 0
      },
      on_str_evt: () => 0,
    })
    const flush = (): void => {
      bridge.flush(
        call(`${prefix}_ops_ptr`),
        call(`${prefix}_ops_len`),
        call(`${prefix}_strs_ptr`),
        0,
      )
      // The counter appends until reset; the market exports clear their own buffer.
      if (counter) call("nifra_reset")
    }

    if (counter) call("nifra_mount", initialCount(props))
    else call("nifra_app_init", VIEWPORT_HEIGHT_PX)
    bridge.initStrings(call(`${prefix}_strings_ptr`), call(`${prefix}_strings_len`))
    flush()

    const scroller = counter ? null : host.parentElement
    const onScroll = (): void => {
      if (scroller === null) return
      call("nifra_app_scroll", scroller.scrollTop, VIEWPORT_HEIGHT_PX)
      flush()
    }
    scroller?.addEventListener("scroll", onScroll, { passive: true })

    return {
      instance,
      bridge,
      dispose() {
        scroller?.removeEventListener("scroll", onScroll)
        bridge.dispose()
      },
    }
  },
})

hydrateRustCanvases(document, {
  async load(canvasEl, { wasmUrl }) {
    if (!(canvasEl instanceof HTMLCanvasElement)) return undefined
    const ctx = canvasEl.getContext("2d", { alpha: false })
    const { memory, call } = await loadCounterCrate(wasmUrl)
    // This instance has its own memory, so it needs its own rows before it can aggregate them.
    call("nifra_app_init", VIEWPORT_HEIGHT_PX)
    let frame = 0
    const surface: CanvasSurfaceLike = {
      get width() {
        return canvasEl.width
      },
      set width(v) {
        canvasEl.width = v
      },
      get height() {
        return canvasEl.height
      },
      set height(v) {
        canvasEl.height = v
      },
      get clientWidth() {
        return canvasEl.clientWidth
      },
      get clientHeight() {
        return canvasEl.clientHeight
      },
      getBoundingClientRect: () => canvasEl.getBoundingClientRect(),
      getContext: (id) => canvasEl.getContext(id),
      addEventListener: (type, fn) => canvasEl.addEventListener(type, fn),
      removeEventListener: (type, fn) => canvasEl.removeEventListener(type, fn),
    }
    return mountRustCanvas(
      surface,
      {
        nifra_canvas_frame() {
          if (ctx === null) return
          call("nifra_app_heatmap_update", frame++)
          const view = new Uint8ClampedArray(
            memory.buffer,
            call("nifra_app_heatmap_ptr"),
            call("nifra_app_heatmap_len"),
          )
          ctx.putImageData(new ImageData(view, 200, 50), 0, 0)
        },
      },
      { backend: "2d", devicePixelRatio: 1 },
    )
  },
})
