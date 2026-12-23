import { afterEach, describe, expect, test } from "bun:test"
import { createBloodAdapter } from "../src/adapter.ts"
import { bloodIsland, hydrateBloodIslands } from "../src/islands.ts"
import { validatePropsPayload } from "../src/security.ts"

function testCast<T>(value: unknown): T {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test fixture satisfies DOM interface
  return value as T
}

const hostsOf = (attrs: Record<string, string>): ParentNode => {
  const host = {
    getAttribute: (name: string) => attrs[name] ?? null,
    addEventListener() {},
    removeEventListener() {},
  }
  return testCast<ParentNode>({ querySelectorAll: () => [host] })
}

const EAGER = {
  "data-island": "counter",
  "data-wasm": "/assets/counter.wasm",
  "data-strategy": "load",
}

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

describe("island props", () => {
  const attrOf = (props: unknown): string =>
    bloodIsland({ name: "p", wasmUrl: "/a.wasm", props }).html

  test("a raw string prop stays a string", () => {
    expect(attrOf("42")).toContain('data-props="&quot;42&quot;"')
    expect(attrOf("hello")).toContain('data-props="&quot;hello&quot;"')
  })

  test("refuses props JSON cannot carry", () => {
    expect(() => attrOf(1n)).toThrow("not JSON-serializable")
    expect(() => attrOf(() => 0)).toThrow("not JSON-serializable")
  })

  test("the byte limit applies to the value serialized again", () => {
    const encoded = `[${Array(20).fill("1e20").join(",")}]`
    const result = validatePropsPayload(encoded, { maxBytes: 200 })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain("exceeds limit (200)")
  })
})

test("createBloodAdapter refuses a disallowed wasmUrl", () => {
  expect(() => createBloodAdapter({ wasmUrl: "//untrusted.invalid/x.wasm" })).toThrow(
    "rejected disallowed wasmUrl",
  )
})

describe("default loader", () => {
  test("refuses redirects and reports a failed status", async () => {
    let init: RequestInit | undefined
    globalThis.fetch = testCast<typeof fetch>((_url: string, options: RequestInit) => {
      init = options
      return Promise.resolve(new Response("", { status: 404 }))
    })
    const failure = new Promise<unknown>((resolve) => {
      hydrateBloodIslands(hostsOf(EAGER), { onError: (_host, error) => resolve(error) })
    })
    expect(String(await failure)).toContain("failed to fetch /assets/counter.wasm (404)")
    expect(init?.redirect).toBe("error")
  })
})

describe("instance disposal", () => {
  const run = async (stopFirst: boolean): Promise<number> => {
    let disposed = 0
    const gate = Promise.withResolvers<void>()
    const instance = testCast<never>({ dispose: () => void disposed++ })
    const stop = hydrateBloodIslands(hostsOf(EAGER), {
      load: () => gate.promise.then(() => instance),
    })
    if (stopFirst) stop()
    gate.resolve()
    await gate.promise
    await new Promise((resolve) => setImmediate(resolve))
    stop()
    stop()
    return disposed
  }

  test("an instance is disposed once, whether it arrives before or after stop", async () => {
    expect(await run(false)).toBe(1)
    expect(await run(true)).toBe(1)
  })
})

describe("default loader and a moved document base", () => {
  test("fetches from the origin, and a stopped island reports nothing", async () => {
    Reflect.set(globalThis, "location", { origin: "https://app.example" })
    let requested = ""
    let signal: AbortSignal | null | undefined
    globalThis.fetch = testCast<typeof fetch>((url: string, init: RequestInit) => {
      requested = url
      signal = init.signal
      return Promise.reject(new Error("aborted"))
    })
    try {
      const errors: unknown[] = []
      const stop = hydrateBloodIslands(hostsOf(EAGER), {
        onError: (_host, error) => errors.push(error),
      })
      stop()
      await new Promise((resolve) => setImmediate(resolve))
      expect(requested).toBe("https://app.example/assets/counter.wasm")
      expect(signal?.aborted).toBe(true)
      expect(errors).toEqual([])
    } finally {
      Reflect.deleteProperty(globalThis, "location")
    }
  })
})
