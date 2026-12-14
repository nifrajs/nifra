import { describe, expect, it } from "bun:test"
import { html } from "../src/adapter.ts"
import {
  hydrateRustCanvases,
  mountRustCanvas,
  POINTER_DOWN,
  POINTER_MOVE,
  rustCanvasIsland,
} from "../src/canvas.ts"

describe("@nifrajs/web-rust/canvas", () => {
  it("renders accessible SSR canvas island markup with fallback and escaped props", () => {
    const rendered = rustCanvasIsland({
      name: "orderbook-heatmap",
      wasmUrl: "/assets/heatmap.wasm",
      ariaLabel: "Live BTC/USD orderbook depth",
      backend: "webgpu",
      strategy: "visible",
      width: 800,
      height: 400,
      props: { symbol: "BTC/USD", levels: 200 },
      fallback: html`<p>Orderbook requires WebGL/WebGPU</p>`,
    })

    expect(rendered.html).toContain('data-canvas="orderbook-heatmap"')
    expect(rendered.html).toContain('data-wasm="/assets/heatmap.wasm"')
    expect(rendered.html).toContain('data-backend="webgpu"')
    expect(rendered.html).toContain('data-strategy="visible"')
    expect(rendered.html).toContain('role="img"')
    expect(rendered.html).toContain('aria-label="Live BTC/USD orderbook depth"')
    expect(rendered.html).toContain('width="800" height="400"')
    expect(rendered.html).toContain("<p>Orderbook requires WebGL/WebGPU</p>")
  })

  it("mounts with DPR scaling, drives rAF frames, forwards scaled pointer events, and disposes", () => {
    const listeners = new Map<string, Set<(e: unknown) => void>>()
    const canvas = {
      width: 400,
      height: 200,
      clientWidth: 400,
      clientHeight: 200,
      getBoundingClientRect: () => ({ left: 10, top: 20 }),
      getContext: (id: string) => (id === "webgl2" ? {} : null),
      addEventListener(type: string, fn: (e: unknown) => void) {
        let set = listeners.get(type)
        if (!set) {
          set = new Set()
          listeners.set(type, set)
        }
        set.add(fn)
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        listeners.get(type)?.delete(fn)
      },
    }

    const inits: Array<[number, number, number]> = []
    const frames: Array<[number, number, number]> = []
    const pointers: Array<[number, number, number, number]> = []
    let disposed = false

    const queued: Array<(now: number) => void> = []
    const mounted = mountRustCanvas(
      canvas,
      {
        nifra_canvas_init: (w, h, dpr) => inits.push([w, h, dpr]),
        nifra_canvas_frame: (dt, w, h) => frames.push([dt, w, h]),
        nifra_canvas_pointer: (k, x, y, b) => pointers.push([k, x, y, b]),
        nifra_canvas_dispose: () => {
          disposed = true
        },
      },
      {
        backend: "webgpu", // degrades cleanly to webgl2 because navigator.gpu is absent
        devicePixelRatio: 2,
        now: () => 100,
        requestFrame: (cb) => {
          queued.push(cb)
          return queued.length
        },
        cancelFrame: () => {},
      },
    )

    expect(mounted.backend).toBe("webgl2")
    expect(mounted.widthPx).toBe(800)
    expect(mounted.heightPx).toBe(400)
    expect(inits).toEqual([[800, 400, 2]])

    // Advance one frame (dt = 16ms)
    queued.shift()?.(116)
    expect(frames).toEqual([[16, 800, 400]])

    // Forward pointerdown and pointermove with DPR=2 and rect offset (10, 20)
    for (const fn of listeners.get("pointerdown") ?? []) {
      fn({ clientX: 60, clientY: 70, buttons: 1 })
    }
    for (const fn of listeners.get("pointermove") ?? []) {
      fn({ clientX: 110, clientY: 120, buttons: 1 })
    }
    expect(pointers).toEqual([
      [POINTER_DOWN, 100, 100, 1],
      [POINTER_MOVE, 200, 200, 1],
    ])

    // Resize updates physical backing store
    mounted.resize(500, 250)
    expect(mounted.widthPx).toBe(1000)
    expect(mounted.heightPx).toBe(500)

    mounted.dispose()
    expect(disposed).toBe(true)
    expect(listeners.get("pointerdown")?.size ?? 0).toBe(0)
  })

  it("lazily hydrates canvas islands via @nifrajs/island-trigger", () => {
    const listeners = new Map<string, Set<() => void>>()
    const makeHost = (attrs: Record<string, string>) => ({
      getAttribute: (k: string) => attrs[k] ?? null,
      querySelector: () => ({ tagName: "CANVAS" }),
      addEventListener(type: string, fn: () => void) {
        let set = listeners.get(type)
        if (!set) {
          set = new Set()
          listeners.set(type, set)
        }
        set.add(fn)
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn)
      },
    })

    const eager = makeHost({
      "data-canvas": "sparkline",
      "data-wasm": "/spark.wasm",
      "data-backend": "2d",
      "data-strategy": "load",
    })
    const lazy = makeHost({
      "data-canvas": "node-graph",
      "data-wasm": "/graph.wasm",
      "data-backend": "webgpu",
      "data-strategy": "interaction",
      "data-props": JSON.stringify({ nodes: 5000 }),
    })

    const loaded: Array<{ name: string; backend: string; props: unknown }> = []
    function toParentNode(value: unknown): ParentNode {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test mock provides querySelectorAll for ParentNode
      return value as ParentNode
    }

    const stop = hydrateRustCanvases(toParentNode({ querySelectorAll: () => [eager, lazy] }), {
      load(_el, meta) {
        loaded.push({ name: meta.name, backend: meta.backend, props: meta.props })
        return undefined
      },
    })

    expect(loaded).toEqual([{ name: "sparkline", backend: "2d", props: undefined }])
    for (const fn of listeners.get("pointerdown") ?? []) fn()
    expect(loaded).toEqual([
      { name: "sparkline", backend: "2d", props: undefined },
      { name: "node-graph", backend: "webgpu", props: { nodes: 5000 } },
    ])
    stop()
  })

  it("escapes plain string fallback, supports webgl2/2d backend fallback, and disposes async loaders", async () => {
    const escaped = rustCanvasIsland({
      name: "heat",
      wasmUrl: "/h.wasm",
      ariaLabel: "Heat",
      strategy: { media: "(min-width: 600px)" },
      fallback: "<script>alert(1)</script>",
    })
    expect(escaped.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
    expect(escaped.html).toContain('data-strategy="media:(min-width: 600px)"')

    const noFallback = rustCanvasIsland({
      name: "heat2",
      wasmUrl: "/h.wasm",
      ariaLabel: "Heat <2>",
    })
    expect(noFallback.html).toContain("Heat &lt;2&gt;</canvas>")

    const surface2d = {
      width: 0,
      height: 0,
      getContext: () => null,
      addEventListener() {},
      removeEventListener() {},
    }
    const mounted2d = mountRustCanvas(surface2d, { nifra_canvas_frame() {} }, { backend: "webgl2" })
    expect(mounted2d.backend).toBe("2d")
    mounted2d.dispose()
    mounted2d.resize(100, 100) // no-op after dispose

    let disposedCount = 0
    const host = {
      getAttribute: (k: string) =>
        ({
          "data-canvas": "async-c",
          "data-wasm": "/c.wasm",
          "data-backend": "invalid",
          "data-strategy": "load",
          "data-props": "{bad",
        })[k] ?? null,
      querySelector: () => ({ tagName: "CANVAS" }),
    }
    function testCast<T>(value: unknown): T {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test fixture satisfies expected interface
      return value as T
    }

    const stop = hydrateRustCanvases(testCast<ParentNode>({ querySelectorAll: () => [host] }), {
      async load() {
        return {
          backend: "2d",
          widthPx: 10,
          heightPx: 10,
          resize() {},
          dispose() {
            disposedCount++
          },
        }
      },
    })
    await Promise.resolve()
    stop()
    expect(disposedCount).toBe(1)
  })

  it("hydrates canvas via default WebAssembly.instantiateStreaming loader with props and disposal", async () => {
    const origFetch = globalThis.fetch
    const origInstantiateStreaming = WebAssembly.instantiateStreaming
    const origCanvasCtor = globalThis.HTMLCanvasElement

    function testCast<T>(value: unknown): T {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub satisfies browser global interface
      return value as T
    }

    class FakeCanvasElement {
      width = 100
      height = 50
      clientWidth = 100
      clientHeight = 50
      getContext() {
        return null
      }
      addEventListener() {}
      removeEventListener() {}
    }

    const mem = new WebAssembly.Memory({ initial: 1 })
    const log: string[] = []
    const fakeExports = {
      memory: mem,
      scratch_ptr: () => 0,
      nifra_canvas_init_props: (_ptr: number, len: number) => log.push(`props:${len}`),
      nifra_canvas_init: (w: number, h: number) => log.push(`init:${w}x${h}`),
      nifra_canvas_frame: () => log.push("frame"),
      nifra_canvas_pointer: () => log.push("ptr"),
      nifra_canvas_dispose: () => log.push("dispose"),
    }

    try {
      globalThis.HTMLCanvasElement = testCast<typeof HTMLCanvasElement>(FakeCanvasElement)
      globalThis.fetch = testCast<typeof fetch>(async () => new Response(new Uint8Array()))
      WebAssembly.instantiateStreaming = testCast<typeof WebAssembly.instantiateStreaming>(
        async () => ({
          instance: testCast<WebAssembly.Instance>({ exports: fakeExports }),
          module: testCast<WebAssembly.Module>({}),
        }),
      )

      const canvasEl = new FakeCanvasElement()
      const host = {
        getAttribute: (k: string) =>
          ({
            "data-canvas": "def",
            "data-wasm": "/def.wasm",
            "data-backend": "2d",
            "data-strategy": "load",
            "data-props": JSON.stringify({ k: 1 }),
          })[k] ?? null,
        querySelector: () => canvasEl,
      }

      const stop = hydrateRustCanvases(testCast<ParentNode>({ querySelectorAll: () => [host] }))
      await new Promise((r) => setTimeout(r, 25))
      stop()

      expect(log).toContain(`props:${JSON.stringify({ k: 1 }).length}`)
      expect(log).toContain("init:100x50")
      expect(log).toContain("dispose")
    } finally {
      globalThis.fetch = origFetch
      WebAssembly.instantiateStreaming = origInstantiateStreaming
      globalThis.HTMLCanvasElement = origCanvasCtor
    }
  })
})
