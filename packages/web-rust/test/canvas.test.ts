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
})
