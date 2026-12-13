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

interface CounterCrateExports {
  readonly memory: WebAssembly.Memory
  readonly nifra_mount?: () => void
  readonly nifra_dispatch_event?: (handlerId: number, kind: number) => void
  readonly nifra_app_init?: (viewportHeightPx: number) => number
  readonly nifra_app_strings_ptr?: () => number
  readonly nifra_app_strings_len?: () => number
  readonly nifra_app_ops_ptr?: () => number
  readonly nifra_app_ops_len?: () => number
  readonly nifra_app_strs_ptr?: () => number
  readonly nifra_app_heatmap_update?: (frame: number) => void
  readonly nifra_app_heatmap_ptr?: () => number
  readonly nifra_app_heatmap_len?: () => number
}

function readExportFn(
  exports: WebAssembly.Exports,
  name: string,
): ((...args: number[]) => number) | undefined {
  const val = Reflect.get(exports, name)
  if (typeof val !== "function") return undefined
  return (...args: number[]) => Number(Reflect.apply(val, undefined, args))
}

async function loadCounterCrate(
  wasmUrl: string,
): Promise<{ readonly instance: WebAssembly.Instance; readonly exports: CounterCrateExports }> {
  const response = await fetch(wasmUrl)
  if (!response.ok) {
    throw new Error(`Failed to fetch ${wasmUrl} (${response.status})`)
  }
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {})
  const raw = instance.exports
  const memory = Reflect.get(raw, "memory")
  if (!(memory instanceof WebAssembly.Memory)) {
    throw new Error(`WASM module ${wasmUrl} did not export memory`)
  }
  const nifra_mount = readExportFn(raw, "nifra_mount")
  const nifra_dispatch_event = readExportFn(raw, "nifra_dispatch_event")
  const nifra_app_init = readExportFn(raw, "nifra_app_init")
  const nifra_app_strings_ptr = readExportFn(raw, "nifra_app_strings_ptr")
  const nifra_app_strings_len = readExportFn(raw, "nifra_app_strings_len")
  const nifra_app_ops_ptr = readExportFn(raw, "nifra_app_ops_ptr")
  const nifra_app_ops_len = readExportFn(raw, "nifra_app_ops_len")
  const nifra_app_strs_ptr = readExportFn(raw, "nifra_app_strs_ptr")
  const nifra_app_heatmap_update = readExportFn(raw, "nifra_app_heatmap_update")
  const nifra_app_heatmap_ptr = readExportFn(raw, "nifra_app_heatmap_ptr")
  const nifra_app_heatmap_len = readExportFn(raw, "nifra_app_heatmap_len")
  const exports: {
    memory: WebAssembly.Memory
    nifra_mount?: () => void
    nifra_dispatch_event?: (handlerId: number, kind: number) => void
    nifra_app_init?: (viewportHeightPx: number) => number
    nifra_app_strings_ptr?: () => number
    nifra_app_strings_len?: () => number
    nifra_app_ops_ptr?: () => number
    nifra_app_ops_len?: () => number
    nifra_app_strs_ptr?: () => number
    nifra_app_heatmap_update?: (frame: number) => void
    nifra_app_heatmap_ptr?: () => number
    nifra_app_heatmap_len?: () => number
  } = { memory }
  if (nifra_mount !== undefined)
    exports.nifra_mount = () => {
      nifra_mount()
    }
  if (nifra_dispatch_event !== undefined) {
    exports.nifra_dispatch_event = (h, k) => {
      nifra_dispatch_event(h, k)
    }
  }
  if (nifra_app_init !== undefined) exports.nifra_app_init = nifra_app_init
  if (nifra_app_strings_ptr !== undefined) exports.nifra_app_strings_ptr = nifra_app_strings_ptr
  if (nifra_app_strings_len !== undefined) exports.nifra_app_strings_len = nifra_app_strings_len
  if (nifra_app_ops_ptr !== undefined) exports.nifra_app_ops_ptr = nifra_app_ops_ptr
  if (nifra_app_ops_len !== undefined) exports.nifra_app_ops_len = nifra_app_ops_len
  if (nifra_app_strs_ptr !== undefined) exports.nifra_app_strs_ptr = nifra_app_strs_ptr
  if (nifra_app_heatmap_update !== undefined) {
    exports.nifra_app_heatmap_update = (f) => {
      nifra_app_heatmap_update(f)
    }
  }
  if (nifra_app_heatmap_ptr !== undefined) exports.nifra_app_heatmap_ptr = nifra_app_heatmap_ptr
  if (nifra_app_heatmap_len !== undefined) exports.nifra_app_heatmap_len = nifra_app_heatmap_len
  return { instance, exports }
}

hydrateRustIslands(document, {
  async load(host, { name, wasmUrl }) {
    const { instance, exports } = await loadCounterCrate(wasmUrl)
    host.textContent = ""
    const bridge = createBridge(host, exports.memory, {
      scratch_ptr: () => 0,
      on_evt(evtType, handlerId) {
        exports.nifra_dispatch_event?.(handlerId, evtType)
        if (
          exports.nifra_app_ops_ptr !== undefined &&
          exports.nifra_app_ops_len !== undefined &&
          exports.nifra_app_strs_ptr !== undefined
        ) {
          bridge.flush(
            exports.nifra_app_ops_ptr(),
            exports.nifra_app_ops_len(),
            exports.nifra_app_strs_ptr(),
            0,
          )
        }
        return 0
      },
      on_str_evt: () => 0,
    })

    if (name === "counter-island" && exports.nifra_mount !== undefined) {
      exports.nifra_mount()
    } else if (exports.nifra_app_init !== undefined) {
      exports.nifra_app_init(440)
    }

    if (
      exports.nifra_app_strings_ptr !== undefined &&
      exports.nifra_app_strings_len !== undefined
    ) {
      bridge.initStrings(exports.nifra_app_strings_ptr(), exports.nifra_app_strings_len())
    }
    if (
      exports.nifra_app_ops_ptr !== undefined &&
      exports.nifra_app_ops_len !== undefined &&
      exports.nifra_app_strs_ptr !== undefined
    ) {
      bridge.flush(
        exports.nifra_app_ops_ptr(),
        exports.nifra_app_ops_len(),
        exports.nifra_app_strs_ptr(),
        0,
      )
    }

    return {
      instance,
      bridge,
      dispose() {
        bridge.dispose()
      },
    }
  },
})

hydrateRustCanvases(document, {
  async load(canvasEl, { wasmUrl }) {
    if (!(canvasEl instanceof HTMLCanvasElement)) return undefined
    const ctx = canvasEl.getContext("2d", { alpha: false })
    const { exports } = await loadCounterCrate(wasmUrl)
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
          if (
            ctx === null ||
            exports.nifra_app_heatmap_update === undefined ||
            exports.nifra_app_heatmap_ptr === undefined ||
            exports.nifra_app_heatmap_len === undefined
          ) {
            return
          }
          exports.nifra_app_heatmap_update(frame++)
          const view = new Uint8ClampedArray(
            exports.memory.buffer,
            exports.nifra_app_heatmap_ptr(),
            exports.nifra_app_heatmap_len(),
          )
          ctx.putImageData(new ImageData(view, 200, 50), 0, 0)
        },
      },
      { backend: "2d", devicePixelRatio: 1 },
    )
  },
})
