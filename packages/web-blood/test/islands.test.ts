import { describe, expect, it } from "bun:test"
import { createBloodAdapter, html } from "../src/adapter.ts"
import { createBridge } from "../src/bridge.ts"
import { bloodIsland, hydrateBloodIslands } from "../src/islands.ts"

function testCast<T>(value: unknown): T {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test fixture satisfies DOM interface
  return value as T
}

describe("@nifrajs/web-blood/islands + hardened bridge", () => {
  it("renders semantic SSR Blood island markup and rejects disallowed wasmUrl/props", () => {
    const rendered = bloodIsland({
      name: "counter",
      wasmUrl: "/assets/counter.wasm",
      strategy: "visible",
      props: { initial: 42 },
      children: html`<button type="button">42</button>`,
    })
    expect(rendered.html).toContain("<nifra-blood-island")
    expect(rendered.html).toContain('data-island="counter"')
    expect(rendered.html).toContain('data-wasm="/assets/counter.wasm"')

    expect(() =>
      bloodIsland({
        name: "bad-url",
        wasmUrl: "//untrusted.invalid/x.wasm",
      }),
    ).toThrow("disallowed wasmUrl")

    expect(() =>
      bloodIsland({
        name: "bad-props",
        wasmUrl: "/assets/counter.wasm",
        props: JSON.parse('{"__proto__":{"pwn":true}}'),
      }),
    ).toThrow("invalid island props")

    const adapter = createBloodAdapter({ wasmUrl: "/assets/counter.wasm" })
    expect(adapter.hydrationHead?.("abc123")).toContain('nonce="abc123"')
  })

  it("skips hosts with disallowed wasmUrl or poisoned props during hydration", () => {
    const makeHost = (attrs: Record<string, string>) => ({
      getAttribute(name: string) {
        return attrs[name] ?? null
      },
      addEventListener() {},
      removeEventListener() {},
    })

    const validHost = makeHost({
      "data-island": "ok",
      "data-wasm": "/assets/ok.wasm",
      "data-strategy": "load",
      "data-props": JSON.stringify({ n: 1 }),
    })
    const evilHost = makeHost({
      "data-island": "bad",
      "data-wasm": "//untrusted.invalid/bad.wasm",
      "data-strategy": "load",
    })
    const protoHost = makeHost({
      "data-island": "proto",
      "data-wasm": "/assets/ok.wasm",
      "data-strategy": "load",
      "data-props": '{"__proto__":{"x":1}}',
    })

    const loaded: string[] = []
    const rejected: string[] = []
    const stop = hydrateBloodIslands(
      testCast<ParentNode>({ querySelectorAll: () => [validHost, evilHost, protoHost] }),
      {
        load(_host, meta) {
          loaded.push(meta.name)
        },
        onRejected(_host, reason) {
          rejected.push(reason)
        },
      },
    )

    expect(loaded).toEqual(["ok"])
    expect(rejected.length).toBe(2)
    stop()

    const errors: unknown[] = []
    const stopErr = hydrateBloodIslands(
      testCast<ParentNode>({ querySelectorAll: () => [validHost] }),
      {
        load() {
          throw new Error("sync boom")
        },
        onError(_host, err) {
          errors.push(err)
        },
      },
    )
    expect(errors.length).toBe(1)
    stopErr()
  })

  it("rejects out-of-bounds and misaligned WASM linear-memory calls in createBridge", () => {
    const memory = new WebAssembly.Memory({ initial: 1 })
    const bridge = createBridge(
      testCast<Element>({ addEventListener() {}, removeEventListener() {} }),
      memory,
      {
        scratch_ptr: () => 0,
        on_evt: () => 0,
        on_str_evt: () => 0,
      },
      testCast({ createElement: () => ({}), createDocumentFragment: () => ({}) }),
    )

    // Misaligned opsPtr (not divisible by 4)
    expect(() => bridge.flush(2, 1, 0, 0)).toThrow("alignment or bounds")
    // Misaligned f64Ptr (not divisible by 8)
    expect(() => bridge.flush(0, 0, 0, 4)).toThrow("alignment or bounds")
    // Out-of-bounds initStrings
    expect(() => bridge.initStrings(memory.buffer.byteLength - 2, 16)).toThrow("initStrings")
    // Out-of-bounds opsLen
    expect(() => bridge.flush(0, memory.buffer.byteLength, 0, 0)).toThrow("alignment or bounds")

    // Truncated OP_REG_TPL payload (missing pLen word)
    const u32 = new Uint32Array(memory.buffer)
    u32[0] = (1 << 5) | 1 // OP_REG_TPL
    u32[1] = 4 // hLen only
    expect(() => bridge.flush(0, 2, 0, 0)).toThrow("truncated opcode payload")

    // Excessive OP_CLONE_N count (DoS guard)
    u32[0] = (1 << 5) | 3 // OP_CLONE_N
    u32[1] = 0
    u32[2] = 0
    u32[3] = 2
    u32[4] = 500_000
    expect(() => bridge.flush(0, 5, 0, 0)).toThrow("OP_CLONE_N count")

    // Truncated OP_HYDRATE (missing base word)
    u32[0] = (1 << 5) | 4 // OP_HYDRATE
    u32[1] = 0
    expect(() => bridge.flush(0, 2, 0, 0)).toThrow("truncated opcode payload")

    // Unknown event type in OP_BIND_EVENT
    u32[0] = (1 << 5) | 22 // OP_BIND_EVENT
    u32[1] = (255 << 24) | 1
    expect(() => bridge.flush(0, 2, 0, 0)).toThrow("unknown event type")

    // Unknown template id in OP_CLONE_1
    u32[0] = (1 << 5) | 2 // OP_CLONE_1
    u32[1] = 99
    u32[2] = 0
    u32[3] = 2
    expect(() => bridge.flush(0, 4, 0, 0)).toThrow("unknown template id")

    // Excessive template id in OP_REG_TPL (sparse array DoS guard)
    u32[0] = (100_000 << 5) | 1 // OP_REG_TPL
    u32[1] = 0
    u32[2] = 0
    expect(() => bridge.flush(0, 3, 0, 0)).toThrow("template id (100000) exceeds")

    // Out-of-bounds interned string lookup in OP_SET_TEXT_S
    u32[0] = (1 << 5) | 6 // OP_SET_TEXT_S
    u32[1] = 999
    expect(() => bridge.flush(0, 2, 0, 0)).toThrow("string table index")

    bridge.dispose()
  })
})
