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
