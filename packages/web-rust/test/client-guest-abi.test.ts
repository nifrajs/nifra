import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { loadWasmBridge } from "../src/client.ts"

function testCast<T>(value: unknown): T {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test fixture satisfies the DOM and WASM shapes used
  return value as T
}

const root = testCast<Element>({ addEventListener() {}, removeEventListener() {} })
const spies: Array<{ mockRestore(): void }> = []
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
})

/** Stands in for a compiled module, so the loader's half of the guest ABI runs without a toolchain. */
async function load(
  exports: Record<string, unknown>,
  props?: unknown,
  signal = new AbortController().signal,
) {
  let imports: Record<string, Record<string, unknown>> = {}
  spies.push(
    spyOn(WebAssembly, "compile").mockResolvedValue(testCast<WebAssembly.Module>({})),
    spyOn(WebAssembly, "instantiate").mockImplementation(
      testCast<typeof WebAssembly.instantiate>((_module: unknown, given: typeof imports) => {
        imports = given
        const memory = new WebAssembly.Memory({ initial: 1 })
        return Promise.resolve({ exports: { memory, ...exports } })
      }),
    ),
  )
  await loadWasmBridge(root, new ArrayBuffer(0), {
    doc: testCast({ createElement: () => ({}) }),
    props,
    signal,
  })
  return imports
}

describe("guests that import from env and export their allocator", () => {
  test("env carries the same functions as nifra_dom", async () => {
    const imports = await load({})
    expect(imports.env?.nifra_flush).toBe(imports.nifra_dom?.flush)
    expect(imports.env?.nifra_init_strings).toBe(imports.nifra_dom?.init_strings)
  })

  test("runs constructors and writes props into allocated memory", async () => {
    const calls: string[] = []
    await load(
      {
        __wasm_call_ctors: () => calls.push("ctors"),
        blood_alloc: (len: number) => {
          calls.push(`alloc ${len}`)
          return 64
        },
        blood_free: () => {},
        nifra_init_props: (ptr: number, len: number) => calls.push(`props ${ptr} ${len}`),
      },
      { a: 1 },
    )
    expect(calls).toEqual(["ctors", "alloc 7", "props 64 7"])
  })

  test("refuses a failed allocation and a module with no scratch memory", async () => {
    const init = { nifra_init_props: () => {} }
    await expect(load({ ...init, blood_alloc: () => 0, blood_free: () => {} }, 1)).rejects.toThrow(
      "could not allocate",
    )
    await expect(load(init, 1)).rejects.toThrow("must export `scratch_ptr(byteLen)`")
  })

  test("a load aborted during instantiation never starts the guest", async () => {
    const calls: string[] = []
    const stopped = new AbortController()
    stopped.abort()
    await expect(
      load({ nifra_start: () => calls.push("start") }, undefined, stopped.signal),
    ).rejects.toThrow("aborted")
    expect(calls).toEqual([])
  })

  test("an abort rejects a load whose source never settles", async () => {
    for (const early of [true, false]) {
      const stopped = new AbortController()
      if (early) stopped.abort()
      const loading = loadWasmBridge(root, new Promise<Response>(() => {}), {
        signal: stopped.signal,
      })
      stopped.abort()
      await expect(loading).rejects.toThrow("aborted")
    }
  })

  test("props that abort while serializing never reach the guest", async () => {
    const calls: string[] = []
    const stopped = new AbortController()
    const guest = {
      __wasm_call_ctors: () => calls.push("ctors"),
      scratch_ptr: () => calls.push("scratch"),
      nifra_init_props: () => calls.push("props"),
      nifra_start: () => calls.push("start"),
    }
    const props = {
      toJSON() {
        stopped.abort()
        return { count: 7 }
      },
    }
    await expect(load(guest, props, stopped.signal)).rejects.toThrow("aborted")
    expect(calls).toEqual([])
  })
})

describe("guests with no buffer or state of their own", () => {
  type Dom = {
    nifra_save(ptr: number, len: number): void
    nifra_load(ptr: number, len: number): number
  }

  test("state saved by the guest is read back, and only into room for all of it", async () => {
    const memory = new WebAssembly.Memory({ initial: 1 })
    const env = testCast<Dom>((await load({ memory }, undefined)).env)
    const bytes = new Uint8Array(memory.buffer)
    bytes.set([1, 2, 3], 8)
    env.nifra_save(8, 3)
    bytes.fill(0)
    expect(env.nifra_load(100, 2)).toBe(3)
    expect([...bytes.subarray(100, 103)]).toEqual([0, 0, 0])
    expect(env.nifra_load(100, 3)).toBe(3)
    expect([...bytes.subarray(100, 103)]).toEqual([1, 2, 3])
    expect(() => env.nifra_save(65_535, 4)).toThrow("out of bounds")
    expect(() => env.nifra_save(0, 1_000_000)).toThrow("exceeds maxPropsBytes")
  })
})

describe("a guest that fails while starting", () => {
  test("leaves no listener on the root", async () => {
    const memory = new WebAssembly.Memory({ initial: 1 })
    const live = new Set<unknown>()
    const target = testCast<Element>({
      addEventListener: (_: string, fn: unknown) => live.add(fn),
      removeEventListener: (_: string, fn: unknown) => live.delete(fn),
    })
    let imports: WebAssembly.Imports = {}
    let bound = 0
    const nifra_start = () => {
      // Node 1 is the root; bind `input` (1) to handler 7.
      new Uint32Array(memory.buffer).set([(1 << 5) | 22, (1 << 24) | 7])
      testCast<(...args: number[]) => void>(imports.env?.nifra_flush)(0, 2, 0, 0)
      bound = live.size
      testCast<(ptr: number, len: number) => void>(imports.env?.nifra_save)(0, 1_000_000)
    }
    spies.push(
      spyOn(WebAssembly, "compile").mockResolvedValue(testCast<WebAssembly.Module>({})),
      spyOn(WebAssembly, "instantiate").mockImplementation(
        testCast<typeof WebAssembly.instantiate>((_: unknown, given: WebAssembly.Imports) => {
          imports = given
          return Promise.resolve({ exports: { memory, nifra_start } })
        }),
      ),
    )
    await expect(
      loadWasmBridge(target, new ArrayBuffer(0), {
        doc: testCast({ createElement: () => ({}) }),
      }),
    ).rejects.toThrow("exceeds maxPropsBytes")
    expect(bound).toBe(1)
    expect(live.size).toBe(0)
  })
})

describe("string events", () => {
  /** Binds `input` on the root, types into it, and returns what `on_str_evt` was called with. */
  async function typed(exports: Record<string, unknown>): Promise<unknown[]> {
    const memory = new WebAssembly.Memory({ initial: 1 })
    let listener: ((event: unknown) => void) | undefined
    const input = testCast<Element>({
      value: "hi",
      addEventListener: (_: string, fn: typeof listener) => {
        listener = fn
      },
      removeEventListener() {},
    })
    let seen: unknown[] = []
    let imports: WebAssembly.Imports = {}
    spies.push(
      spyOn(WebAssembly, "compile").mockResolvedValue(testCast<WebAssembly.Module>({})),
      spyOn(WebAssembly, "instantiate").mockImplementation(
        testCast<typeof WebAssembly.instantiate>((_: unknown, given: WebAssembly.Imports) => {
          imports = given
          const on_str_evt = (...args: number[]) => {
            seen = args
            return 0
          }
          return Promise.resolve({ exports: { memory, on_str_evt, ...exports } })
        }),
      ),
    )
    await loadWasmBridge(input, new ArrayBuffer(0), {
      doc: testCast({ createElement: () => ({}) }),
    })
    // Node 1 is the root; bind `input` (1) to handler 7.
    new Uint32Array(memory.buffer).set([(1 << 5) | 22, (1 << 24) | 7])
    testCast<(...args: number[]) => void>(imports.env?.nifra_flush)(0, 2, 0, 0)
    listener?.({ target: input })
    return seen
  }

  test("a guest with a scratch buffer is told the length", async () => {
    expect(await typed({ scratch_ptr: () => 64 })).toEqual([1, 7, 2])
  })

  test("a guest without one is also told where the value is", async () => {
    expect(await typed({ blood_alloc: () => 128, blood_free: () => {} })).toEqual([1, 7, 128, 2])
  })
})
