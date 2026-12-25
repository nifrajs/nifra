import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { type BloodHandlersOptions, loadBloodHandlers } from "../src/handlers.ts"

type Run = (input: Uint8Array, out: Uint8Array, memory: WebAssembly.Memory) => number

const spies: Array<{ mockRestore(): void }> = []
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
})

function testCast<T>(value: unknown): T {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test fixture satisfies the WASM shapes used
  return value as T
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const bytes = (text: string) => encoder.encode(text)

/** Stands in for a compiled module, so the host's half of the guest ABI runs without a toolchain. */
function guest(handlers: Record<string, Run>, extra: Record<string, unknown> = {}) {
  const log = { instances: 0, live: new Map<number, number>() }
  class Instance {
    readonly exports: Record<string, unknown>
    constructor() {
      log.instances++
      const memory = new WebAssembly.Memory({ initial: 4 })
      let next = 16
      this.exports = {
        memory,
        blood_alloc: (length: number) => {
          const pointer = next
          next += length
          log.live.set(pointer, length)
          return pointer
        },
        blood_free: (pointer: number, length: number) => {
          expect(log.live.get(pointer)).toBe(length)
          log.live.delete(pointer)
        },
        ...extra,
      }
      for (const [name, run] of Object.entries(handlers)) {
        this.exports[name] = (inPtr: number, inLen: number, outPtr: number, outLen: number) =>
          run(
            new Uint8Array(memory.buffer, inPtr, inLen),
            new Uint8Array(memory.buffer, outPtr, outLen),
            memory,
          )
      }
    }
  }
  spies.push(
    spyOn(WebAssembly, "compile").mockResolvedValue(testCast<WebAssembly.Module>({})),
    spyOn(WebAssembly.Module, "imports").mockReturnValue([]),
    spyOn(WebAssembly, "Instance").mockImplementation(testCast(Instance)),
  )
  return log
}

const load = (options?: BloodHandlersOptions) => loadBloodHandlers(new ArrayBuffer(0), options)

const reply =
  (text: string): Run =>
  (_input, out) => {
    const data = bytes(text)
    if (data.length <= out.length) out.set(data)
    return data.length
  }

const echo: Run = (input, out) => {
  out.set(input)
  return input.length
}

function rejection(run: () => unknown): unknown {
  try {
    run()
  } catch (thrown) {
    return thrown
  }
  throw new Error("expected a throw")
}

async function statusOf(run: () => unknown): Promise<[number, unknown]> {
  const thrown = rejection(run)
  if (!(thrown instanceof Response)) throw thrown
  return [thrown.status, await thrown.json()]
}

describe("Blood server handlers", () => {
  test("round-trips bytes and JSON on one instance and frees every buffer", async () => {
    const log = guest({ echo, empty: () => 0 })
    const handlers = await load()
    const run = handlers.bytes("echo")
    expect(decoder.decode(run(bytes("hello")))).toBe("hello")
    expect(handlers.json<{ a: number }, { a: number }>("echo")({ a: 1 })).toEqual({ a: 1 })
    expect(handlers.bytes("empty")(new Uint8Array())).toEqual(new Uint8Array())
    expect(log.instances).toBe(1)
    expect(log.live.size).toBe(0)
  })

  test("runs again with room for a long reply, then remembers the size", async () => {
    let calls = 0
    const long = reply("x".repeat(5000))
    guest({
      long: (...args) => {
        calls++
        return long(...args)
      },
    })
    const run = (await load()).bytes("long")
    expect(run(new Uint8Array()).length).toBe(5000)
    expect(run(new Uint8Array()).length).toBe(5000)
    expect(calls).toBe(3)
  })

  test("refuses an oversized input and reply", async () => {
    guest({ echo, big: reply("12345") })
    const handlers = await load({ maxInputBytes: 4, maxOutputBytes: 4 })
    expect(await statusOf(() => handlers.bytes("echo")(bytes("12345")))).toEqual([
      413,
      { ok: false, error: "too_large" },
    ])
    expect(() => handlers.bytes("big")(new Uint8Array())).toThrow("over maxOutputBytes (4)")
  })

  test("a negative status rejects the request; any other negative number is a fault", async () => {
    guest({ teapot: () => -418, broken: () => -1 })
    const handlers = await load()
    expect(await statusOf(() => handlers.bytes("teapot")(new Uint8Array()))).toEqual([
      418,
      { ok: false, error: "rejected" },
    ])
    expect(() => handlers.bytes("broken")(new Uint8Array())).toThrow('"broken" returned -1')
  })

  test("a reply that is not UTF-8 JSON carries the handlers prefix", async () => {
    guest({
      partial: reply("{"),
      binary: (_input, out) => {
        out.set([0xff])
        return 1
      },
    })
    const handlers = await load()
    for (const name of ["partial", "binary"]) {
      const thrown = rejection(() => handlers.json<object, unknown>(name)({}))
      expect(thrown).toHaveProperty(
        "message",
        `@nifrajs/web-blood/handlers: "${name}" replied with invalid JSON`,
      )
      expect(thrown).toHaveProperty("cause")
    }
  })

  test("replaces the instance after a trap", async () => {
    const log = guest({
      echo,
      trap: () => {
        throw new WebAssembly.RuntimeError("unreachable")
      },
    })
    const handlers = await load()
    const run = handlers.bytes("echo")
    expect(() => handlers.bytes("trap")(new Uint8Array())).toThrow('"trap" trapped')
    // Looked up while no instance is live.
    handlers.bytes("echo")
    expect(run(bytes("ok")).length).toBe(2)
    expect(log.instances).toBe(3)
  })

  test("replaces a guest whose memory outgrew the limit", async () => {
    const log = guest({
      grow: (_input, _out, memory) => {
        memory.grow(1)
        return 0
      },
    })
    const run = (await load({ maxMemoryBytes: 4 * 65_536 })).bytes("grow")
    run(new Uint8Array())
    run(new Uint8Array())
    expect(log.instances).toBe(2)
  })

  test("runs constructors and reports a failed allocation", async () => {
    let constructed = 0
    guest({ echo }, { __wasm_call_ctors: () => constructed++, blood_alloc: () => 0 })
    const run = (await load()).bytes("echo")
    expect(constructed).toBe(1)
    expect(rejection(() => run(bytes("a")))).toHaveProperty(
      "cause",
      new RangeError("the guest could not allocate 1 bytes"),
    )
  })

  test("refuses a module it cannot run safely", async () => {
    guest({ echo }, { blood_free: undefined })
    await expect(load()).rejects.toThrow("must export `memory`")
    spies.push(
      spyOn(WebAssembly.Module, "imports").mockReturnValue([
        { module: "env", name: "read_file", kind: "function" },
      ]),
    )
    await expect(load()).rejects.toThrow("may not import from the host (env.read_file)")
  })

  test("refuses a missing or misshapen handler and a bad limit", async () => {
    guest({ echo }, { short: (a: number) => a })
    const handlers = await load()
    expect(() => handlers.bytes("absent")).toThrow('no handler "absent"')
    expect(() => handlers.bytes("short")).toThrow('no handler "short"')
    expect(() => handlers.json("echo")(undefined)).toThrow("needs a JSON input")
    await expect(load({ maxOutputBytes: 0 })).rejects.toThrow("maxOutputBytes must be")
  })

  test("takes an already compiled module without compiling it", async () => {
    guest({ echo })
    const empty = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
    await loadBloodHandlers(empty)
    expect(WebAssembly.compile).toHaveBeenCalledTimes(0)
  })
})
