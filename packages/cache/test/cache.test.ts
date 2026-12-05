import { describe, expect, test } from "bun:test"
import { type CacheStore, createCache, MemoryCache } from "../src/index.ts"

function makeClock(start = 1_000_000): { now: () => number; advance: (ms: number) => void } {
  let ms = start
  return { now: () => ms, advance: (d) => (ms += d) }
}

/** Let any fire-and-forget background revalidation settle. */
const flush = (): Promise<void> => Bun.sleep(2)

/** A loader the test finishes by hand, with a promise for the moment the cache called it. */
function gatedLoader(): {
  readonly load: () => Promise<string>
  readonly started: Promise<void>
  release(value: string): void
} {
  let begin = (): void => {}
  const started = new Promise<void>((resolve) => {
    begin = resolve
  })
  let finish: (value: string) => void = () => {}
  const result = new Promise<string>((resolve) => {
    finish = resolve
  })
  return {
    load: () => {
      begin()
      return result
    },
    started,
    release: (value) => finish(value),
  }
}

describe("createCache - wrap (cache-aside)", () => {
  test("rejects non-finite TTL configuration", async () => {
    expect(() => createCache({ defaultTtlMs: Number.NaN })).toThrow(/defaultTtlMs/)
    const cache = createCache()
    await expect(cache.set("bad", "v", { ttlMs: Number.NaN })).rejects.toThrow(/ttlMs/)
    await expect(cache.set("bad-swr", "v", { swrMs: Number.NaN })).rejects.toThrow(/swrMs/)
  })

  test("a miss loads + caches; a fresh hit does not call the loader", async () => {
    const clock = makeClock()
    const cache = createCache({ now: clock.now, defaultTtlMs: 1000 })
    let calls = 0
    const load = () => {
      calls += 1
      return "v"
    }
    expect(await cache.wrap("k", load)).toBe("v")
    clock.advance(500) // still fresh
    expect(await cache.wrap("k", load)).toBe("v")
    expect(calls).toBe(1)
  })

  test("hard expiry: get returns undefined past ttl+swr", async () => {
    const clock = makeClock()
    const cache = createCache({ now: clock.now })
    await cache.set("k", "v", { ttlMs: 1000 })
    clock.advance(999)
    expect(await cache.get<string>("k")).toBe("v")
    clock.advance(2)
    expect(await cache.get("k")).toBeUndefined()
  })

  test("SWR: a stale-but-live value is returned immediately, then refreshed in the background", async () => {
    const clock = makeClock()
    const cache = createCache({ now: clock.now })
    let n = 0
    const load = () => `v${++n}`
    expect(await cache.wrap("k", load, { ttlMs: 1000, swrMs: 5000 })).toBe("v1")

    clock.advance(1500) // past staleAt (1000), before expiresAt (6000) → stale window
    expect(await cache.wrap("k", load, { ttlMs: 1000, swrMs: 5000 })).toBe("v1") // stale served instantly
    await flush() // background revalidation runs
    expect(n).toBe(2)
    expect(await cache.get<string>("k")).toBe("v2") // self-healed
  })

  test("stampede: concurrent misses for one key share a single loader call", async () => {
    const cache = createCache()
    let calls = 0
    const load = async () => {
      calls += 1
      await Bun.sleep(5)
      return "v"
    }
    const results = await Promise.all([
      cache.wrap("k", load),
      cache.wrap("k", load),
      cache.wrap("k", load),
    ])
    expect(results).toEqual(["v", "v", "v"])
    expect(calls).toBe(1)
  })

  test("a throwing loader is not cached", async () => {
    const cache = createCache()
    await expect(
      cache.wrap("k", () => {
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")
    expect(await cache.get("k")).toBeUndefined()
    expect(await cache.wrap("k", () => "ok")).toBe("ok") // recovers
  })
})

describe("createCache - invalidation", () => {
  test("invalidateTag drops every entry carrying the tag", async () => {
    const cache = createCache()
    await cache.set("a", 1, { tags: ["user:1"] })
    await cache.set("b", 2, { tags: ["user:1"] })
    await cache.set("c", 3, { tags: ["user:2"] })
    await cache.invalidateTag("user:1")
    expect(await cache.get("a")).toBeUndefined()
    expect(await cache.get("b")).toBeUndefined()
    expect(await cache.get<number>("c")).toBe(3)
  })

  test("delete + has + clear", async () => {
    const cache = createCache()
    await cache.set("k", "v")
    expect(await cache.has("k")).toBe(true)
    await cache.delete("k")
    expect(await cache.has("k")).toBe(false)
    await cache.set("x", 1)
    await cache.clear()
    expect(await cache.get("x")).toBeUndefined()
  })

  test("a stale refresh that started before invalidateTag does not write the old value back", async () => {
    const clock = makeClock()
    let refreshed: (() => void) | undefined
    const settled = new Promise<void>((resolve) => {
      refreshed = resolve
    })
    const cache = createCache({
      now: clock.now,
      observer: (event) => {
        if (event.op === "revalidate") refreshed?.()
      },
    })
    const opts = { ttlMs: 100, swrMs: 10_000, tags: ["user:1"] }
    await cache.wrap("user:1", () => "v1", opts)
    clock.advance(200)
    const loader = gatedLoader()
    expect(await cache.wrap("user:1", loader.load, opts)).toBe("v1")
    await loader.started
    await cache.invalidateTag("user:1")
    loader.release("old-refresh")
    await settled
    expect(await cache.get("user:1")).toBeUndefined()
  })

  test("delete, clear or a newer set during a load keeps the load from storing", async () => {
    const withdrawals: readonly [
      string,
      (cache: ReturnType<typeof createCache>) => Promise<void>,
      unknown,
    ][] = [
      ["delete", (cache) => cache.delete("k"), undefined],
      ["clear", (cache) => cache.clear(), undefined],
      ["set", (cache) => cache.set("k", "newer"), "newer"],
    ]
    for (const [label, withdraw, expected] of withdrawals) {
      const cache = createCache()
      const loader = gatedLoader()
      const pending = cache.wrap("k", loader.load)
      await loader.started
      await withdraw(cache)
      loader.release("loaded")
      expect(await pending).toBe("loaded")
      expect({ label, stored: await cache.get("k") }).toEqual({ label, stored: expected })
    }
  })

  test("a wrap after an invalidation runs its own load instead of joining the withdrawn one", async () => {
    const cache = createCache()
    const loader = gatedLoader()
    const first = cache.wrap("k", loader.load, { tags: ["t"] })
    await loader.started
    await cache.invalidateTag("t")
    const second = await cache.wrap("k", () => "fresh", { tags: ["t"] })
    loader.release("old")
    expect(await first).toBe("old")
    expect(second).toBe("fresh")
    expect(await cache.get<string>("k")).toBe("fresh")
  })
})

// Background revalidation is fire-and-forget, so its error handling is the only thing between a failing
// loader and either a silent disappearance or an unhandled rejection taking down the process.
describe("createCache - background revalidation errors", () => {
  test("a failing revalidate is reported and leaves the stale value servable", async () => {
    const clock = makeClock()
    const reported: Array<{ key: string; message: string }> = []
    const cache = createCache({
      now: clock.now,
      defaultTtlMs: 100,
      onError: (error, key) => reported.push({ key, message: (error as Error).message }),
    })

    expect(await cache.wrap("k", () => "fresh", { ttlMs: 100, swrMs: 1000 })).toBe("fresh")
    clock.advance(150) // stale, still inside the SWR window
    const served = await cache.wrap<string>(
      "k",
      () => {
        throw new Error("upstream down")
      },
      { ttlMs: 100, swrMs: 1000 },
    )
    // The stale value is served immediately; the refresh fails in the background.
    expect(served).toBe("fresh")
    await flush()
    expect(reported).toEqual([{ key: "k", message: "upstream down" }])
  })

  test("a throwing onError cannot escape the background refresh", async () => {
    // The reporter is user code on a floating promise. If its own throw propagated it would surface as
    // an unhandled rejection with no request to attribute it to.
    const clock = makeClock()
    const cache = createCache({
      now: clock.now,
      defaultTtlMs: 100,
      onError: () => {
        throw new Error("the reporter itself is broken")
      },
    })

    expect(await cache.wrap("k", () => "fresh", { ttlMs: 100, swrMs: 1000 })).toBe("fresh")
    clock.advance(150)
    expect(
      await cache.wrap<string>(
        "k",
        () => {
          throw new Error("upstream down")
        },
        { ttlMs: 100, swrMs: 1000 },
      ),
    ).toBe("fresh")
    await flush()
    // Still usable afterwards - the failure did not poison the entry or the in-flight map.
    clock.advance(1_000)
    expect(await cache.wrap("k", () => "recovered", { ttlMs: 100 })).toBe("recovered")
  })

  test("with no onError supplied, a failed revalidate is logged rather than swallowed", async () => {
    const clock = makeClock()
    const cache = createCache({ now: clock.now, defaultTtlMs: 100 })
    const original = console.error
    const logged: unknown[][] = []
    console.error = (...args: unknown[]) => logged.push(args)
    try {
      expect(await cache.wrap("k", () => "fresh", { ttlMs: 100, swrMs: 1000 })).toBe("fresh")
      clock.advance(150)
      await cache.wrap<string>(
        "k",
        () => {
          throw new Error("upstream down")
        },
        { ttlMs: 100, swrMs: 1000 },
      )
      await flush()
    } finally {
      console.error = original
    }
    expect(logged.length).toBeGreaterThan(0)
    expect(String(logged[0]?.[0])).toContain("revalidate")
  })
})

describe("createCache - a store shared by several caches", () => {
  test("an invalidation or newer set from another cache keeps a running load from storing", async () => {
    const changes: readonly [
      string,
      (other: ReturnType<typeof createCache>) => Promise<void>,
      unknown,
    ][] = [
      ["invalidateTag", (other) => other.invalidateTag("t"), undefined],
      ["delete", (other) => other.delete("k"), undefined],
      ["set", (other) => other.set("k", "newer"), "newer"],
    ]
    for (const [, change, left] of changes) {
      const store = new MemoryCache()
      const loading = createCache({ store })
      const other = createCache({ store })
      const loader = gatedLoader()
      const wrapped = loading.wrap("k", loader.load, { tags: ["t"] })
      await loader.started
      await change(other)
      loader.release("old")
      expect(await wrapped).toBe("old")
      const stored: unknown = await loading.get("k")
      expect(stored).toBe(left)
    }
  })

  test("a delete, invalidation or clear waits for this cache's async write it covers", async () => {
    const changes: readonly ((cache: ReturnType<typeof createCache>) => Promise<void>)[] = [
      (cache) => cache.delete("k"),
      (cache) => cache.invalidateTag("t"),
      (cache) => cache.clear(),
    ]
    for (const change of changes) {
      const memory = new MemoryCache()
      const landed = Promise.withResolvers<void>()
      // An async store that applies a write only when the test lets it, after a later invalidation
      // would otherwise already have run.
      const store: CacheStore = {
        get: (key) => memory.get(key),
        set: async (key, entry, tags) => {
          await landed.promise
          memory.set(key, entry, tags)
        },
        delete: (key) => memory.delete(key),
        invalidateTag: (tag) => memory.invalidateTag(tag),
        clear: () => memory.clear(),
      }
      const cache = createCache({ store })
      const write = cache.set("k", "v", { tags: ["t"] })
      const changed = change(cache)
      landed.resolve()
      await Promise.all([write, changed])
      expect(await cache.get("k")).toBeUndefined()
    }
  })

  test("a set waits for a load's write already sent for its key", async () => {
    const memory = new MemoryCache()
    const loadSent = Promise.withResolvers<void>()
    const loadLands = Promise.withResolvers<void>()
    // The load's write is held until the test lets it land, after the newer set has gone through.
    const store: CacheStore = {
      get: (key) => memory.get(key),
      set: async (key, entry, tags) => {
        if (entry.value === "loaded") {
          loadSent.resolve()
          await loadLands.promise
        }
        memory.set(key, entry, tags)
      },
      delete: (key) => memory.delete(key),
      invalidateTag: (tag) => memory.invalidateTag(tag),
      clear: () => memory.clear(),
    }
    const cache = createCache({ store })
    const wrapped = cache.wrap("k", () => "loaded")
    await loadSent.promise
    const newer = cache.set("k", "newer")
    loadLands.resolve()
    await Promise.all([wrapped, newer])
    expect(await cache.get<string>("k")).toBe("newer")
  })
})

test("a loader that asks for its own key while starting joins the load in flight", async () => {
  const cache = createCache()
  let calls = 0
  let inner: Promise<string> | undefined
  const load = (): string => {
    // Bounded, so a regression fails the count instead of overflowing the stack.
    if (++calls < 5) inner = cache.wrap("k", load)
    return "v"
  }
  expect(await cache.wrap("k", load)).toBe("v")
  expect(await inner).toBe("v")
  expect(calls).toBe(1)
})
