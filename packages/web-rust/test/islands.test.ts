import { describe, expect, it } from "bun:test"
import { html } from "../src/adapter.ts"
import { decodeStrategy, hydrateRustIslands, rustIsland } from "../src/islands.ts"

describe("@nifrajs/web-rust/islands", () => {
  it("renders semantic SSR island markup with escaped props and strategy", () => {
    const rendered = rustIsland({
      name: "data-grid",
      wasmUrl: "/assets/data-grid.wasm",
      strategy: { media: "(min-width: 768px)" },
      props: { title: 'Q4 "Revenue"', count: 42 },
      children: html`<table aria-label="Revenue"><tbody><tr><td>42</td></tr></tbody></table>`,
    })

    expect(rendered.html).toContain('data-island="data-grid"')
    expect(rendered.html).toContain('data-wasm="/assets/data-grid.wasm"')
    expect(rendered.html).toContain('data-strategy="media:(min-width: 768px)"')
    expect(rendered.html).toContain("\\&quot;Revenue\\&quot;")
    expect(rendered.html).toContain('<table aria-label="Revenue">')
  })

  it("decodes all island trigger strategies with safe default", () => {
    expect(decodeStrategy("load")).toBe("load")
    expect(decodeStrategy("idle")).toBe("idle")
    expect(decodeStrategy("visible")).toBe("visible")
    expect(decodeStrategy("interaction")).toBe("interaction")
    expect(decodeStrategy("media:(prefers-reduced-motion: no-preference)")).toEqual({
      media: "(prefers-reduced-motion: no-preference)",
    })
    expect(decodeStrategy(null)).toBe("visible")
    expect(decodeStrategy("unknown")).toBe("visible")
  })

  it("hydrates load and interaction islands lazily via @nifrajs/island-trigger", () => {
    const listeners = new Map<string, Set<() => void>>()
    const makeHost = (attrs: Record<string, string>) => {
      const host = {
        getAttribute(name: string) {
          return attrs[name] ?? null
        },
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
      }
      return host
    }

    const immediateHost = makeHost({
      "data-island": "counter",
      "data-wasm": "/counter.wasm",
      "data-strategy": "load",
      "data-props": JSON.stringify({ initial: 7 }),
    })
    const lazyHost = makeHost({
      "data-island": "chart",
      "data-wasm": "/chart.wasm",
      "data-strategy": "interaction",
      "data-props": JSON.stringify({ series: [1, 2, 3] }),
    })

    function toParentNode(value: unknown): ParentNode {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test mock provides querySelectorAll for ParentNode
      return value as ParentNode
    }

    const loaded: Array<{ name: string; wasmUrl: string; props: unknown }> = []
    const stop = hydrateRustIslands(
      toParentNode({
        querySelectorAll() {
          return [immediateHost, lazyHost]
        },
      }),
      {
        load(_host, meta) {
          loaded.push({ ...meta })
        },
      },
    )

    // "load" island hydrates immediately; "interaction" waits for user event.
    expect(loaded).toEqual([{ name: "counter", wasmUrl: "/counter.wasm", props: { initial: 7 } }])

    // Simulate first pointerdown on the interaction island.
    for (const fn of listeners.get("pointerdown") ?? []) fn()
    expect(loaded).toEqual([
      { name: "counter", wasmUrl: "/counter.wasm", props: { initial: 7 } },
      { name: "chart", wasmUrl: "/chart.wasm", props: { series: [1, 2, 3] } },
    ])

    // Subsequent events do not double-hydrate.
    for (const fn of listeners.get("pointerdown") ?? []) fn()
    expect(loaded.length).toBe(2)

    stop()
  })

  it("escapes plain string children in rustIsland and disposes mounted instances on stop", async () => {
    const escaped = rustIsland({
      name: "xss",
      wasmUrl: "/x.wasm",
      children: "<img src=x onerror=alert(1)>",
    })
    expect(escaped.html).toContain("&lt;img src=x onerror=alert(1)&gt;")
    expect(escaped.html).not.toContain("<img")

    let disposedCount = 0
    const host = {
      getAttribute: (k: string) =>
        ({
          "data-island": "c",
          "data-wasm": "/c.wasm",
          "data-strategy": "load",
          "data-props": "{",
        })[k] ?? null,
    }
    function testCast<T>(value: unknown): T {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test fixture satisfies expected interface
      return value as T
    }

    const stop = hydrateRustIslands(testCast<ParentNode>({ querySelectorAll: () => [host] }), {
      async load() {
        return {
          instance: testCast<WebAssembly.Instance>({}),
          bridge: testCast({}),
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
})
