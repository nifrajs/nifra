import { describe, expect, spyOn, test } from "bun:test"
import { createMutation, createQueryClient, hashQueryKey } from "../src/index.ts"
import { queryKey } from "../src/query.ts"

describe("hashQueryKey", () => {
  test("is stable + order-independent for objects, ordered for arrays, nested", () => {
    expect(hashQueryKey({ a: 1, b: 2 })).toBe(hashQueryKey({ b: 2, a: 1 }))
    expect(hashQueryKey(["todo", 1])).toBe('["todo",1]')
    expect(hashQueryKey({ x: { b: 1, a: 2 } })).toBe(hashQueryKey({ x: { a: 2, b: 1 } }))
    expect(hashQueryKey("k")).toBe('"k"')
  })
  test("throws on a non-serializable key (function/symbol)", () => {
    expect(() => hashQueryKey(["k", () => 1])).toThrow(/serializable/)
    expect(() => hashQueryKey({ s: Symbol("x") })).toThrow(/serializable/)
  })
  test("serializes undefined array components like full-key JSON", () => {
    expect(hashQueryKey(["todo", undefined])).toBe(hashQueryKey(["todo", null]))
    const sparse: unknown[] = []
    sparse.length = 2
    sparse[1] = "x"
    expect(hashQueryKey(sparse)).toBe(hashQueryKey([null, "x"]))
    expect(hashQueryKey(["todo", { toJSON: () => undefined }])).toBe(hashQueryKey(["todo", null]))
  })
  test("normalizes top-level undefined serialization to the canonical null hash", () => {
    expect(hashQueryKey(undefined)).toBe("null")
    expect(hashQueryKey({ toJSON: () => undefined })).toBe("null")
    expect(hashQueryKey(undefined)).toBe(hashQueryKey(null))
  })
})

// A controllable async fn: each call returns a promise resolved/rejected via the returned controls.
function gated() {
  let calls = 0
  const resolvers: Array<(v: unknown) => void> = []
  const rejecters: Array<(e: unknown) => void> = []
  const fn = () =>
    new Promise<unknown>((resolve, reject) => {
      calls++
      resolvers.push(resolve)
      rejecters.push(reject)
    })
  return {
    fn,
    calls: () => calls,
    resolve: (i: number, v: unknown) => resolvers[i]?.(v),
    reject: (i: number, e: unknown) => rejecters[i]?.(e),
  }
}

describe("createQueryClient", () => {
  test("cap eviction removes old hashes from the prefix index", () => {
    const client = createQueryClient({ now: () => 0, max: 1 })
    const key = (id: number) => queryKey<number>(["cap-index", id])
    const firstHash = hashQueryKey(key(0))
    const observed: { bucket?: Set<unknown> } = {}
    const add = Set.prototype.add
    // Capture the index bucket during the first insert without exposing it from the runtime.
    const spy = spyOn(Set.prototype, "add")
    try {
      spy.mockImplementation(function (this: Set<unknown>, value: unknown) {
        if (value === firstHash) observed.bucket = this
        return add.call(this, value)
      })
      client.setQueryData(key(0), 0)
    } finally {
      spy.mockRestore()
    }

    expect([...(observed.bucket ?? [])]).toEqual([firstHash])
    for (let id = 1; id <= 4; id++) client.setQueryData(key(id), id)
    expect(client.getQueryData(key(0))).toBeUndefined()
    expect([...(observed.bucket ?? [])]).toEqual([hashQueryKey(key(4))])
  })

  test("writing an existing query leaves eviction to the next cache sweep", () => {
    const c = createQueryClient({ now: () => 0, max: 1 })
    const kept = queryKey<number>(["kept"])
    c.setQueryData(kept, 1)
    const render = () => c.query(["mounting"], async () => 3)
    const mounting = render()
    c.setQueryData(kept, 2)
    expect(c.getQueryData(kept)).toBe(2)
    const stop = mounting.subscribe(() => {})
    try {
      expect(render()).toBe(mounting)
      expect(c.getQueryData(kept)).toBeUndefined()
    } finally {
      stop()
    }
  })

  test("query() returns a stable handle per key and re-binds the latest fn", () => {
    const c = createQueryClient({ now: () => 0 })
    const fn1 = async () => 1
    const h = c.query(["k"], fn1)
    expect(c.query(["k"], async () => 2)).toBe(h) // same key → same handle
    expect(c.query(["other"], fn1)).not.toBe(h)
  })

  test("fetch(): pending → fetching → success, with data + updatedAt", async () => {
    let t = 0
    const g = gated()
    const c = createQueryClient({ now: () => t })
    const h = c.query(["k"], g.fn)
    expect(h.snapshot()).toMatchObject({ status: "pending", isFetching: false })
    const p = h.fetch()
    expect(h.snapshot().isFetching).toBe(true) // fetch started
    expect(g.calls()).toBe(1)
    t = 42
    g.resolve(0, "DATA")
    expect(await p).toBe("DATA")
    expect(h.snapshot()).toMatchObject({
      status: "success",
      data: "DATA",
      isFetching: false,
      updatedAt: 42,
    })
  })

  test("fetch() is a fresh cache hit within staleTime (no fn call); refetches once stale", async () => {
    let t = 0
    const g = gated()
    const c = createQueryClient({ now: () => t, staleTime: 1000 })
    const h = c.query(["k"], g.fn)
    const p = h.fetch()
    g.resolve(0, "v1")
    await p
    expect(g.calls()).toBe(1)
    t = 500 // < staleTime
    expect(await h.fetch()).toBe("v1") // fresh hit
    expect(g.calls()).toBe(1) // no new fetch
    t = 1500 // >= staleTime → stale
    const p2 = h.fetch()
    expect(g.calls()).toBe(2) // refetched
    g.resolve(1, "v2")
    expect(await p2).toBe("v2")
  })

  test("concurrent fetch() calls dedup into one in-flight fetch", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0 })
    const h = c.query(["k"], g.fn)
    const p1 = h.fetch()
    const p2 = h.fetch()
    expect(p1).toBe(p2) // same promise
    expect(g.calls()).toBe(1) // one fn call
    g.resolve(0, "X")
    expect(await Promise.all([p1, p2])).toEqual(["X", "X"])
  })

  test("a failed fetch sets the error state and rejects", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0 })
    const h = c.query(["k"], g.fn)
    const p = h.fetch()
    g.reject(0, new Error("boom"))
    await expect(p).rejects.toThrow("boom")
    expect(h.snapshot()).toMatchObject({ status: "error", isFetching: false })
    expect((h.snapshot().error as Error).message).toBe("boom")
  })

  test("refetch() forces a fetch even when fresh", async () => {
    let t = 0
    const g = gated()
    const c = createQueryClient({ now: () => t, staleTime: 1000 })
    const h = c.query(["k"], g.fn)
    const p0 = h.fetch() // fetch first (registers the resolver), then resolve it
    g.resolve(0, "a")
    await p0
    expect(g.calls()).toBe(1)
    t = 10 // still fresh
    const p = h.refetch() // force despite freshness
    expect(g.calls()).toBe(2)
    g.resolve(1, "b")
    expect(await p).toBe("b")
  })

  test("invalidateQueries(key) marks an exact-match query stale → next fetch refetches", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 }) // effectively never stale by time
    const h = c.query(["k"], g.fn)
    const p0 = h.fetch()
    g.resolve(0, "a")
    await p0
    expect(await h.fetch()).toBe("a") // fresh (calls=1)
    expect(g.calls()).toBe(1)
    c.invalidateQueries(["k"]) // no subscribers → just marked stale
    const p = h.fetch()
    expect(g.calls()).toBe(2) // invalidation forced a refetch despite freshness
    g.resolve(1, "b")
    expect(await p).toBe("b")
  })

  test("invalidateQueries matches a non-array (exact) key, and skips a different one", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    const h = c.query("settings", g.fn) // string (non-array) key
    const p0 = h.fetch()
    g.resolve(0, "s1")
    await p0
    expect(await h.fetch()).toBe("s1") // fresh
    c.invalidateQueries("settings") // non-array prefix → exact hash match
    const p = h.fetch()
    expect(g.calls()).toBe(2) // refetched
    g.resolve(1, "s2")
    expect(await p).toBe("s2")
    const g2 = gated()
    const h2 = c.query("other", g2.fn)
    const p2 = h2.fetch()
    g2.resolve(0, "o")
    await p2
    c.invalidateQueries("settings") // does NOT match "other"
    expect(await h2.fetch()).toBe("o") // still fresh
    expect(g2.calls()).toBe(1)
  })

  test("invalidateQueries(prefix) prefix-matches array keys and refetches mounted entries", async () => {
    const g1 = gated()
    const g2 = gated()
    const gOther = gated()
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    const h1 = c.query(["todo", "1"], g1.fn)
    const h2 = c.query(["todo", "2"], g2.fn)
    const hOther = c.query(["user", "1"], gOther.fn)
    const fetches = [h1.fetch(), h2.fetch(), hOther.fetch()] // fetch first (register resolvers)...
    g1.resolve(0, "t1")
    g2.resolve(0, "t2")
    gOther.resolve(0, "u1") // ...then resolve
    await Promise.all(fetches)
    h1.subscribe(() => {}) // mounted → invalidate should refetch it immediately
    c.invalidateQueries(["todo"]) // prefix → h1 + h2 (not hOther)
    expect(g1.calls()).toBe(2) // mounted ["todo","1"] refetched now
    expect(gOther.calls()).toBe(1) // ["user","1"] untouched (prefix didn't match)
    // h2 was marked stale (not mounted) → refetches on next access
    void h2.fetch()
    expect(g2.calls()).toBe(2)
  })

  test("array invalidation keeps non-array keys exact and tolerates missing keys", async () => {
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    let stringCalls = 0
    const stringEntry = c.query("settings", async () => ++stringCalls)
    await stringEntry.fetch()

    c.invalidateQueries(["s"])
    await stringEntry.fetch()
    expect(stringCalls).toBe(1)

    expect(() => c.invalidateQueries([1])).not.toThrow()
    await stringEntry.fetch()
    expect(stringCalls).toBe(1)

    let objectCalls = 0
    const structuralKey = { toJSON: () => ["todo", 1] }
    const objectEntry = c.query(structuralKey, async () => ++objectCalls)
    await objectEntry.fetch()
    c.invalidateQueries(["todo", 1])
    await objectEntry.fetch()
    expect(objectCalls).toBe(2)

    expect(() => c.invalidateQueries("missing")).not.toThrow()
    await stringEntry.fetch()
    expect(stringCalls).toBe(1)

    let infiniteCalls = 0
    const infinite = c.infiniteQuery("infinite", async () => ++infiniteCalls, {
      initialPageParam: 0,
      getNextPageParam: () => undefined,
    })
    await infinite.fetch()
    c.invalidateQueries("infinite")
    await infinite.fetch()
    expect(infiniteCalls).toBe(2)
  })

  test("invalidation scans an empty key that has no indexed first component", async () => {
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    let queryCalls = 0
    const query = c.query([], async () => ++queryCalls)
    await query.fetch()
    c.invalidateQueries([])
    await query.fetch()
    expect(queryCalls).toBe(2)

    let infiniteCalls = 0
    const infinite = c.infiniteQuery([], async () => ++infiniteCalls, {
      initialPageParam: 0,
      getNextPageParam: () => undefined,
    })
    await infinite.fetch()
    c.invalidateQueries([])
    await infinite.fetch()
    expect(infiniteCalls).toBe(2)
  })

  test("invalidateQueries swallows a mounted refetch failure (best-effort)", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    const h = c.query(["x"], g.fn)
    const p0 = h.fetch()
    g.resolve(0, "ok")
    await p0
    h.subscribe(() => {}) // mounted
    c.invalidateQueries(["x"]) // → fire-and-forget refetch (calls=2)
    expect(g.calls()).toBe(2)
    g.reject(1, new Error("refetch-fail")) // the refetch rejects → the best-effort .catch swallows it
    await Promise.resolve()
    await Promise.resolve()
    expect(h.snapshot().status).toBe("error") // state reflects it; no unhandled rejection
  })

  test("snapshot is a stable reference between transitions, fresh on each change", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0 })
    const h = c.query(["k"], g.fn)
    const s0 = h.snapshot()
    expect(h.snapshot()).toBe(s0) // no change → same ref
    const p = h.fetch()
    expect(h.snapshot()).not.toBe(s0) // isFetching change → new ref
    g.resolve(0, "v")
    await p
    expect(h.snapshot().data).toBe("v")
  })

  test("subscribe notifies on transitions; unsubscribe stops it", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0 })
    const h = c.query(["k"], g.fn)
    let fires = 0
    const off = h.subscribe(() => fires++)
    const p = h.fetch() // fetching emit
    g.resolve(0, "v")
    await p // success emit
    expect(fires).toBeGreaterThanOrEqual(2)
    const settled = fires
    off()
    void h.refetch()
    expect(fires).toBe(settled) // unsubscribed → no more notifications
  })

  test("GC: an unsubscribed entry is evicted after gcTime; a subscribed one is kept", async () => {
    let t = 0
    const g = gated()
    const c = createQueryClient({ now: () => t, gcTime: 200 })
    const kept = c.query(["kept"], g.fn)
    kept.subscribe(() => {}) // stays subscribed → never GC'd
    const off = c.query(["gone"], g.fn).subscribe(() => {})
    off() // subscribers → 0; gcAt = now()+200 = 200
    t = 100
    c.query(["touch"], g.fn) // triggers a sweep - 100 < 200, "gone" survives
    expect(c.query(["gone"], g.fn)).toBe(c.query(["gone"], g.fn)) // still the same cached entry
    const goneHandle = c.query(["gone"], g.fn)
    t = 300
    c.query(["touch2"], g.fn) // sweep - 300 >= 200 → "gone" evicted
    expect(c.query(["gone"], g.fn)).not.toBe(goneHandle) // re-created (was evicted)
    expect(c.query(["kept"], g.fn)).toBe(kept) // subscribed entry survived
  })

  test("a read of a cached key collects expired entries on the first read after their timer, and no sooner", async () => {
    let t = 0
    const c = createQueryClient({ now: () => t, gcTime: 10 })
    const expired = c.query(["expired"], async () => "old")
    const stopExpired = expired.subscribe(() => {})
    await expired.fetch()
    stopExpired()

    const hot = c.query(["hot"], async () => "current")
    const stopHot = hot.subscribe(() => {})
    await hot.fetch()

    t = 9
    for (let i = 0; i < 100; i++) expect(c.query(["hot"], async () => "rebound")).toBe(hot)
    expect(c.getQueryData(queryKey(["expired"]))).toBe("old")

    t = 11
    expect(c.query(["hot"], async () => "rebound")).toBe(hot)
    expect(c.getQueryData(queryKey(["expired"]))).toBeUndefined()
    expect(c.getQueryData(queryKey(["hot"]))).toBe("current")
    stopHot()
  })

  test("the cache is bounded - past `max`, the oldest unsubscribed entries are evicted", () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0, max: 3 })
    const first = c.query(["q", 0], g.fn) // oldest, unsubscribed
    for (let i = 1; i < 5; i++) c.query(["q", i], g.fn) // exceed max=3 → oldest unsubscribed evicted
    expect(c.query(["q", 0], g.fn)).not.toBe(first) // ["q",0] was evicted (re-created)
    expect(c.query(["q", 4], g.fn)).toBe(c.query(["q", 4], g.fn)) // recent entry retained
  })

  test("an over-cap cache of mounted entries does not resweep on every query", () => {
    let nowCalls = 0
    const c = createQueryClient({ now: () => ++nowCalls, max: 1 })
    const first = c.query(["q", 0], async () => 0)
    const second = c.query(["q", 1], async () => 1)
    const stopFirst = first.subscribe(() => {})
    const stopSecond = second.subscribe(() => {})

    // The first read after crossing the cap performs the necessary sweep. Both entries are mounted,
    // so neither can be evicted; subsequent reads should only check the clock, not scan the cache again.
    c.query(["q", 0], async () => 0)
    nowCalls = 0
    let walks = 0
    const iterator = Map.prototype[Symbol.iterator]
    Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
      walks++
      return iterator.call(this)
    }
    try {
      expect(c.query(["q", 0], async () => 0)).toBe(first)
      for (let i = 0; i < 25; i++) expect(c.query(["q", 0], async () => 0)).toBe(first)
    } finally {
      Map.prototype[Symbol.iterator] = iterator
    }
    expect(walks).toBe(0)
    expect(nowCalls).toBe(26)

    stopFirst()
    stopSecond()
  })

  test("matches undefined and sparse components by their full-key serialization", async () => {
    let undefinedCalls = 0
    const client = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    const undefinedEntry = client.query(["todo", undefined], async () => ++undefinedCalls)
    await undefinedEntry.fetch()
    client.invalidateQueries(["todo", null])
    await undefinedEntry.fetch()
    expect(undefinedCalls).toBe(2)

    let otherCalls = 0
    const otherEntry = client.query(["other", "x"], async () => ++otherCalls)
    await otherEntry.fetch()
    const sparsePrefix: unknown[] = []
    sparsePrefix.length = 2
    sparsePrefix[1] = "x"
    client.invalidateQueries(sparsePrefix)
    await otherEntry.fetch()
    expect(otherCalls).toBe(1)

    let customSerializationCalls = 0
    const customSerializationEntry = client.query(
      ["custom", { toJSON: () => undefined }],
      async () => ++customSerializationCalls,
    )
    await customSerializationEntry.fetch()
    client.invalidateQueries(["custom", null])
    await customSerializationEntry.fetch()
    expect(customSerializationCalls).toBe(2)

    let iteratorCalls = 0
    const iteratorKey: unknown[] = ["iterable", 1]
    Object.defineProperty(iteratorKey, Symbol.iterator, {
      configurable: true,
      value: function* () {
        yield "not-the-key"
      },
    })
    const iteratorEntry = client.query(iteratorKey, async () => ++iteratorCalls)
    await iteratorEntry.fetch()
    client.invalidateQueries(["iterable"])
    await iteratorEntry.fetch()
    expect(iteratorCalls).toBe(2)
  })
})

describe("invalidation epoch (M3) + emit (Perf-6)", () => {
  // The core M3 bug: a fetch in flight when a mutation invalidates the query must NOT satisfy the
  // post-mutation refetch (its data is pre-mutation). Old behavior: refetch JOINED the in-flight
  // fetch, published its stale data as fresh, and cleared `invalidated` - the refetch never happened.
  test("invalidateQueries during an in-flight fetch supersedes it; stale result isn't published", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    const h = c.query(["k"], g.fn)
    h.subscribe(() => {}) // mounted → invalidate kicks an immediate refetch
    const p0 = h.fetch() // fetch #0 in flight (pre-mutation)
    expect(g.calls()).toBe(1)
    c.invalidateQueries(["k"]) // mutation: supersede #0 and kick a fresh fetch #1
    expect(g.calls()).toBe(2) // a NEW fetch was started, NOT joined to the in-flight one (the bug)
    g.resolve(0, "STALE") // the superseded pre-mutation fetch resolves
    await p0 // resolves to its raw value, but must not publish to state
    await Promise.resolve()
    expect(h.snapshot().data).not.toBe("STALE") // stale data was discarded, not published as fresh
    const joined = h.fetch()
    expect(g.calls()).toBe(2) // the stale fetch's finally block did not clear the newer promise
    g.resolve(1, "FRESH") // the post-mutation fetch resolves
    await joined
    await Promise.resolve()
    await Promise.resolve()
    expect(h.snapshot()).toMatchObject({ status: "success", data: "FRESH" })
  })

  test("no-subscriber invalidate: a late in-flight result doesn't clear the invalidation", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    const h = c.query(["k"], g.fn) // NOT subscribed → invalidate marks stale but kicks no refetch
    const p0 = h.fetch() // #0 in flight
    c.invalidateQueries(["k"])
    expect(g.calls()).toBe(1) // no refetch kicked (no subscribers)
    g.resolve(0, "STALE") // the pre-invalidation fetch resolves
    await p0
    await Promise.resolve()
    const p1 = h.fetch() // next access must refetch (invalidation survived), not serve STALE as fresh
    expect(g.calls()).toBe(2)
    g.resolve(1, "FRESH")
    expect(await p1).toBe("FRESH")
  })

  test("a superseded in-flight fetch that REJECTS doesn't publish an error", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    const h = c.query(["k"], g.fn)
    h.subscribe(() => {})
    const p0 = h.fetch() // #0
    c.invalidateQueries(["k"]) // supersede #0, kick #1
    g.reject(0, new Error("stale-boom")) // the superseded fetch fails
    await p0.catch(() => {})
    await Promise.resolve()
    expect(h.snapshot().status).not.toBe("error") // a superseded rejection must not set error state
    g.resolve(1, "FRESH")
    await Promise.resolve()
    await Promise.resolve()
    expect(h.snapshot()).toMatchObject({ status: "success", data: "FRESH" })
  })

  test("a listener unsubscribing during notification doesn't break the emit", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0 })
    const h = c.query(["k"], g.fn)
    const seen: string[] = []
    let unsubTwo = (): void => {}
    h.subscribe(() => {
      seen.push("one")
      unsubTwo() // remove the other subscriber mid-emit - must not throw (live-set iteration)
    })
    unsubTwo = h.subscribe(() => seen.push("two"))
    const p = h.fetch() // setState(isFetching) → emit over the live listener set
    g.resolve(0, "v")
    await p
    expect(seen).toContain("one") // notified without throwing despite the mid-emit unsubscribe
  })
})

describe("imperative cache: getQueryData / setQueryData / prefetchQuery", () => {
  test("getQueryData is undefined until success, then returns the data", async () => {
    const c = createQueryClient({ now: () => 0 })
    expect(c.getQueryData(queryKey(["k"]))).toBeUndefined() // no entry
    c.query(["k"], async () => "v")
    expect(c.getQueryData(queryKey(["k"]))).toBeUndefined() // entry exists but pending
    await c.query(["k"], async () => "v").fetch()
    expect(c.getQueryData(queryKey<string>(["k"]))).toBe("v")
  })

  test("setQueryData writes a value (and via an updater) without a fetch", () => {
    const c = createQueryClient({ now: () => 5 })
    c.setQueryData(queryKey(["count"]), 1)
    expect(c.getQueryData(queryKey<number>(["count"]))).toBe(1)
    expect(c.query(["count"], async () => 99).snapshot()).toMatchObject({
      status: "success",
      data: 1,
      updatedAt: 5,
    })
    c.setQueryData(queryKey<number>(["count"]), (prev) => (prev ?? 0) + 10)
    expect(c.getQueryData(queryKey<number>(["count"]))).toBe(11)
  })

  test("a setQueryData-only key never fetches on its own", async () => {
    const c = createQueryClient({ now: () => 0 })
    c.setQueryData(queryKey(["seeded"]), "S")
    // No fetcher was ever bound; reading the (fresh, staleTime 0 but success) entry via a handle with a
    // real fn now would fetch - but simply reading data must not. The seeded value stands.
    expect(c.getQueryData(queryKey<string>(["seeded"]))).toBe("S")
  })

  test("prefetchQuery caches so a later fetch() is a fresh hit (no second fn call)", async () => {
    let t = 0
    const c = createQueryClient({ now: () => t, staleTime: 1000 })
    let calls = 0
    const fn = async () => {
      calls++
      return "P"
    }
    await c.prefetchQuery(["k"], fn)
    expect(calls).toBe(1)
    expect(c.getQueryData(queryKey<string>(["k"]))).toBe("P")
    await c.prefetchQuery(["k"], fn)
    expect(calls).toBe(1) // a fresh prefetch is a no-op too
    t = 500 // still within staleTime
    await c.query(["k"], fn).fetch()
    expect(calls).toBe(1) // fresh cache hit - no refetch
  })

  test("prefetchQuery sweeps expired entries before storing a new one", async () => {
    let t = 0
    const c = createQueryClient({ now: () => t, gcTime: 10 })
    const old = c.query(["old"], async () => "old")
    const stop = old.subscribe(() => {})
    await old.fetch()
    stop()
    t = 10

    await c.prefetchQuery(["new"], async () => "new")
    expect(c.getQueryData(queryKey(["old"]))).toBeUndefined()
  })

  test("setQueryData supersedes an in-flight fetch (optimistic write wins)", async () => {
    let t = 0
    const g = gated()
    const c = createQueryClient({ now: () => t })
    const h = c.query(["k"], g.fn)
    const p = h.fetch()
    c.setQueryData(queryKey(["k"]), "OPTIMISTIC") // write while the fetch is in flight
    t = 10
    g.resolve(0, "STALE") // the fetch resolves late - must NOT overwrite the optimistic value
    await p
    expect(c.getQueryData(queryKey<string>(["k"]))).toBe("OPTIMISTIC")
  })
})

describe("SSR bridge: dehydrate / hydrate", () => {
  test("dehydrate captures successful queries; hydrate seeds a fresh client", async () => {
    const server = createQueryClient({ now: () => 100 })
    await server.prefetchQuery(["user", 1], async () => ({ name: "Ada" }))
    server.query(["pending"], async () => "never fetched") // pending → not dehydrated
    const state = server.dehydrate({ shouldDehydrateQuery: () => true })
    expect(state.queries).toEqual([{ key: ["user", 1], data: { name: "Ada" }, updatedAt: 100 }])

    const client = createQueryClient({ now: () => 200 })
    client.hydrate(state)
    expect(client.getQueryData(queryKey<{ name: string }>(["user", 1]))).toEqual({ name: "Ada" })
  })

  test("dehydrate filters both query kinds before including browser-visible data", async () => {
    const server = createQueryClient({ now: () => 100 })
    await server.prefetchQuery(["public", "profile"], async () => ({ name: "Ada" }))
    await server.prefetchQuery(["private", "token"], async () => "server-only-token")
    const privateFeed = server.infiniteQuery(
      ["private", "feed"],
      async (page: number) => `page-${page}`,
      { initialPageParam: 0, getNextPageParam: () => undefined },
    )
    await privateFeed.fetch()

    const seen: string[] = []
    const state = server.dehydrate({
      shouldDehydrateQuery: ({ kind, key }) => {
        const firstKey = Array.isArray(key) ? key[0] : "unknown"
        seen.push(`${kind}:${String(firstKey)}`)
        return firstKey !== "private"
      },
    })

    expect(seen).toEqual(["query:public", "query:private", "infinite:private"])
    expect(state.queries).toEqual([
      { key: ["public", "profile"], data: { name: "Ada" }, updatedAt: 100 },
    ])
    expect(state.infiniteQueries).toEqual([])
  })

  test("dehydrate sends nothing until a filter selects queries, whatever the cache holds", async () => {
    const server = createQueryClient({ now: () => 100 })
    await server.prefetchQuery(["private", "token"], async () => "server-only-token")
    const feed = server.infiniteQuery(["private", "feed"], async (page: number) => `page-${page}`, {
      initialPageParam: 0,
      getNextPageParam: () => undefined,
    })
    await feed.fetch()

    const empty = { queries: [], infiniteQueries: [] }
    expect(server.dehydrate()).toEqual(empty)
    expect(server.dehydrate({})).toEqual(empty)
    expect(JSON.stringify(server.dehydrate())).not.toContain("server-only-token")

    const all = server.dehydrate({ shouldDehydrateQuery: () => true })
    expect(all.queries).toHaveLength(1)
    expect(all.infiniteQueries).toHaveLength(1)
    expect(server.dehydrate({ shouldDehydrateQuery: () => false })).toEqual(empty)
  })

  test("hydration applies the cap to regular entries and pending infinite snapshots", () => {
    const client = createQueryClient({ now: () => 0, max: 1 })
    const keys = ["old", "new"]
    client.hydrate({
      queries: keys.map((key) => ({ key, data: key, updatedAt: 1 })),
      infiniteQueries: keys.map((key) => ({
        key,
        data: { pages: [key], pageParams: [0] },
        updatedAt: 1,
      })),
    })

    expect(client.getQueryData(queryKey("old"))).toBeUndefined()
    expect(client.getQueryData(queryKey("new"))).toBe("new")
    const opts = { initialPageParam: 0, getNextPageParam: () => undefined }
    expect(client.infiniteQuery("old", async () => "fetch", opts).snapshot().data).toBeUndefined()
    expect(client.infiniteQuery("new", async () => "fetch", opts).snapshot().data?.pages).toEqual([
      "new",
    ])
  })

  test("hydrate does not clobber a client entry that is already fresher", () => {
    const client = createQueryClient({ now: () => 0 })
    client.setQueryData(queryKey(["k"]), "CLIENT") // updatedAt 0
    client.hydrate({ queries: [{ key: ["k"], data: "SERVER", updatedAt: -50 }] }) // older snapshot
    expect(client.getQueryData(queryKey<string>(["k"]))).toBe("CLIENT")
    client.hydrate({ queries: [{ key: ["k"], data: "NEWER", updatedAt: 50 }] }) // newer snapshot wins
    expect(client.getQueryData(queryKey<string>(["k"]))).toBe("NEWER")
  })
})

describe("infiniteQuery", () => {
  const opts = {
    initialPageParam: 0,
    getNextPageParam: (last: string[], _all: readonly string[][], lastParam: number) =>
      last.length === 0 ? undefined : lastParam + 1,
  }
  // A pager: page N is [`a{N}`, `b{N}`], and page 2 is empty (end of list).
  const pager = (n: number): Promise<string[]> => Promise.resolve(n >= 2 ? [] : [`a${n}`, `b${n}`])

  test("fetch loads the first page; fetchNextPage appends", async () => {
    const c = createQueryClient({ now: () => 0 })
    const h = c.infiniteQuery(["feed"], pager, opts)
    await h.fetch()
    expect(h.snapshot().data).toEqual({ pages: [["a0", "b0"]], pageParams: [0] })
    expect(h.hasNextPage()).toBe(true)
    await h.fetchNextPage()
    expect(h.snapshot().data).toEqual({
      pages: [
        ["a0", "b0"],
        ["a1", "b1"],
      ],
      pageParams: [0, 1],
    })
  })

  test("hasNextPage is false once getNextPageParam returns undefined", async () => {
    const c = createQueryClient({ now: () => 0 })
    const h = c.infiniteQuery(["feed"], pager, opts)
    await h.fetch()
    await h.fetchNextPage() // page 1
    await h.fetchNextPage() // page 2 is empty → end
    expect(h.snapshot().data?.pages.length).toBe(3)
    expect(h.hasNextPage()).toBe(false)
    const before = h.snapshot().data
    expect(await h.fetchNextPage()).toBe(before as never) // no-op once exhausted
  })

  test("refetch re-runs every loaded page in order", async () => {
    let gen = "v1"
    const c = createQueryClient({ now: () => 0 })
    const h = c.infiniteQuery(["feed"], (n: number) => Promise.resolve([`${gen}-${n}`]), {
      initialPageParam: 0,
      getNextPageParam: (_l: string[], _a: readonly string[][], p: number) => p + 1,
    })
    await h.fetch()
    await h.fetchNextPage()
    expect(h.snapshot().data?.pages).toEqual([["v1-0"], ["v1-1"]])
    gen = "v2"
    await h.refetch()
    expect(h.snapshot().data?.pages).toEqual([["v2-0"], ["v2-1"]]) // both pages refetched
  })

  test("returns the same handle per key and rebinds the latest fn/opts", () => {
    const c = createQueryClient({ now: () => 0 })
    const h = c.infiniteQuery(["feed"], pager, opts)
    expect(c.infiniteQuery(["feed"], pager, opts)).toBe(h)
  })

  test("fetchPreviousPage prepends when getPreviousPageParam is provided", async () => {
    const c = createQueryClient({ now: () => 0 })
    const h = c.infiniteQuery(["feed"], (n: number) => Promise.resolve([`p${n}`]), {
      initialPageParam: 5,
      getNextPageParam: (_l: string[], _a: readonly string[][], p: number) => p + 1,
      getPreviousPageParam: (_f: string[], _a: readonly string[][], p: number) =>
        p > 0 ? p - 1 : undefined,
    })
    await h.fetch()
    expect(h.hasPreviousPage()).toBe(true)
    await h.fetchPreviousPage()
    expect(h.snapshot().data).toEqual({ pages: [["p4"], ["p5"]], pageParams: [4, 5] })
  })
})

describe("createMutation", () => {
  test("idle → pending → success, with data + variables + callback order", async () => {
    const order: string[] = []
    const m = createMutation(async (v: number) => v * 2, {
      onMutate: (v) => {
        order.push(`mutate:${v}`)
      },
      onSuccess: (d) => {
        order.push(`success:${d}`)
      },
      onSettled: (d, e) => {
        order.push(`settled:${d}:${e}`)
      },
    })
    expect(m.snapshot().status).toBe("idle")
    const p = m.mutate(21)
    expect(m.snapshot()).toMatchObject({ status: "pending", variables: 21 })
    expect(await p).toBe(42)
    expect(m.snapshot()).toMatchObject({ status: "success", data: 42, variables: 21 })
    expect(order).toEqual(["mutate:21", "success:42", "settled:42:undefined"])
  })

  test("error path sets error state and runs onError + onSettled, then reset() clears it", async () => {
    const order: string[] = []
    const boom = new Error("boom")
    const m = createMutation(
      async () => {
        throw boom
      },
      {
        onError: (e) => {
          order.push(`error:${(e as Error).message}`)
        },
        onSettled: (_d, e) => {
          order.push(`settled:${(e as Error).message}`)
        },
      },
    )
    await expect(m.mutate(undefined)).rejects.toThrow("boom")
    expect(m.snapshot()).toMatchObject({ status: "error", error: boom })
    expect(order).toEqual(["error:boom", "settled:boom"])
    m.reset()
    expect(m.snapshot().status).toBe("idle")
  })

  test("concurrent mutations: only the latest publishes state (older result dropped)", async () => {
    const g = gated()
    const m = createMutation((_v: number) => g.fn() as Promise<number>)
    const p1 = m.mutate(1)
    const p2 = m.mutate(2) // supersedes p1
    await new Promise((r) => setTimeout(r, 0)) // let both mutationFn calls register their resolvers
    g.resolve(1, 20) // resolve the SECOND call first
    g.resolve(0, 10) // then the first (older) - must not clobber
    expect(await p1).toBe(10)
    expect(await p2).toBe(20)
    expect(m.snapshot()).toMatchObject({ status: "success", data: 20, variables: 2 })
  })

  test("rebind swaps the fn without losing state", async () => {
    const m = createMutation(async (v: number) => v + 1)
    await m.mutate(1)
    expect(m.snapshot().data).toBe(2)
    m.rebind(async (v: number) => v + 100, {})
    await m.mutate(1)
    expect(m.snapshot().data).toBe(101)
  })

  test("cancel discards an in-flight result and skips its callbacks", async () => {
    let resolve!: (value: number) => void
    const callbacks: string[] = []
    const m = createMutation(() => new Promise<number>((done) => (resolve = done)), {
      onSuccess: () => {
        callbacks.push("success")
      },
      onSettled: () => {
        callbacks.push("settled")
      },
    })

    const pending = m.mutate(undefined)
    expect(m.snapshot().status).toBe("pending")
    m.cancel()
    expect(m.snapshot().status).toBe("idle")
    resolve(42)

    await expect(pending).rejects.toMatchObject({ name: "MutationCancelledError" })
    expect(m.snapshot().status).toBe("idle")
    expect(callbacks).toEqual([])
  })

  test("passes one cooperative abort signal to the mutation function and callbacks", async () => {
    const signals: AbortSignal[] = []
    const m = createMutation(
      async (value: number, context) => {
        signals.push(context.signal)
        return value * 2
      },
      {
        onMutate: (_value, context) => {
          signals.push(context.signal)
        },
        onSuccess: (_data, _value, context) => {
          signals.push(context.signal)
        },
        onSettled: (_data, _error, _value, context) => {
          signals.push(context.signal)
        },
      },
    )

    await expect(m.mutate(21)).resolves.toBe(42)
    expect(signals).toHaveLength(4)
    expect(new Set(signals).size).toBe(1)
    expect(signals[0]?.aborted).toBe(false)
  })

  test("cancellation aborts an async onMutate signal and prevents the write", async () => {
    let finishOnMutate!: () => void
    let signal: AbortSignal | undefined
    let mutationStarted = false
    const m = createMutation(
      async (_value: number, context) => {
        signal = context.signal
        mutationStarted = true
        return 1
      },
      {
        onMutate: async (_value, context) => {
          signal = context.signal
          await new Promise<void>((resolve) => {
            finishOnMutate = resolve
          })
        },
      },
    )

    const pending = m.mutate(1)
    expect(signal?.aborted).toBe(false)
    m.cancel()
    expect(signal?.aborted).toBe(true)
    await expect(pending).rejects.toMatchObject({ name: "MutationCancelledError" })
    finishOnMutate()

    expect(mutationStarted).toBe(false)
  })

  test("cancellation triggered by a pending-state subscriber prevents mutation callbacks", async () => {
    let mutationStarted = false
    let callbackStarted = false
    const m = createMutation(
      async () => {
        mutationStarted = true
        return 1
      },
      {
        onMutate: () => {
          callbackStarted = true
        },
      },
    )
    const stop = m.subscribe(() => {
      if (m.snapshot().status === "pending") m.cancel()
    })

    const pending = m.mutate(undefined)
    await expect(pending).rejects.toMatchObject({ name: "MutationCancelledError" })
    expect(callbackStarted).toBe(false)
    expect(mutationStarted).toBe(false)
    stop()
  })

  test("cancellation during an async success callback skips error and settled callbacks", async () => {
    let finishOnSuccess!: () => void
    let enterOnSuccess!: () => void
    const enteredSuccess = new Promise<void>((resolve) => {
      enterOnSuccess = resolve
    })
    let signal: AbortSignal | undefined
    const callbacks: string[] = []
    const m = createMutation(async (value: number) => value, {
      onSuccess: async (_data, _value, context) => {
        signal = context.signal
        callbacks.push("success")
        enterOnSuccess()
        await new Promise<void>((resolve) => {
          finishOnSuccess = resolve
        })
      },
      onError: () => {
        callbacks.push("error")
      },
      onSettled: () => {
        callbacks.push("settled")
      },
    })

    const pending = m.mutate(1)
    await enteredSuccess
    expect(callbacks).toEqual(["success"])
    m.cancel()
    expect(signal?.aborted).toBe(true)
    await expect(pending).rejects.toMatchObject({ name: "MutationCancelledError" })
    finishOnSuccess()

    expect(callbacks).toEqual(["success"])
  })
})

describe("infinite queries share the cache's invalidation, SSR bridge and eviction", () => {
  const opts = {
    initialPageParam: 0,
    getNextPageParam: (_last: string, all: readonly string[]) =>
      all.length < 2 ? all.length : undefined,
  }

  test("invalidateQueries refetches a mounted one's loaded pages and marks an unmounted one stale", async () => {
    let version = 1
    const c = createQueryClient({ now: () => 0, staleTime: 1e9 })
    const mounted = c.infiniteQuery(["posts", "a"], async (p: number) => `a${p}@v${version}`, opts)
    const unmounted = c.infiniteQuery(
      ["posts", "b"],
      async (p: number) => `b${p}@v${version}`,
      opts,
    )
    const stop = mounted.subscribe(() => {})
    await mounted.fetch()
    await mounted.fetchNextPage()
    await unmounted.fetch()

    version = 2
    c.invalidateQueries(["posts"])
    await mounted.fetch() // joins the refetch the invalidation started
    expect(mounted.snapshot().data).toEqual({ pages: ["a0@v2", "a1@v2"], pageParams: [0, 1] })
    expect(unmounted.snapshot().data?.pages).toEqual(["b0@v1"])
    expect(await unmounted.fetch()).toEqual({ pages: ["b0@v2"], pageParams: [0] })
    stop()
  })

  test("a fetch begun before an invalidation does not publish", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0 })
    const h = c.infiniteQuery(["feed"], async () => String(await g.fn()), opts)
    const before = h.fetch()
    c.invalidateQueries(["feed"])
    const after = h.fetch()
    expect(g.calls()).toBe(2)
    g.resolve(1, "new")
    g.resolve(0, "old")
    await Promise.all([before, after])
    expect(h.snapshot().data?.pages).toEqual(["new"])
  })

  test("a matching array prefix does not invalidate an infinite key with a different suffix", async () => {
    let calls = 0
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    const feed = c.infiniteQuery(["feed", 1], async () => ++calls, {
      initialPageParam: 0,
      getNextPageParam: () => undefined,
    })
    await feed.fetch()
    c.invalidateQueries(["feed", 2])
    await feed.fetch()
    expect(calls).toBe(1)
  })

  test("a superseded infinite rejection does not publish an error", async () => {
    const g = gated()
    const c = createQueryClient({ now: () => 0, staleTime: 1_000_000 })
    const h = c.infiniteQuery(["feed"], async () => String(await g.fn()), {
      initialPageParam: 0,
      getNextPageParam: () => undefined,
    })
    h.subscribe(() => {})
    const old = h.fetch()
    c.invalidateQueries(["feed"])
    const fresh = h.fetch()
    expect(g.calls()).toBe(2)
    g.resolve(1, "fresh")
    g.reject(0, new Error("stale-boom"))
    await Promise.all([old.catch(() => undefined), fresh])
    await Promise.resolve()
    expect(h.snapshot()).toMatchObject({ status: "success", data: { pages: ["fresh"] } })
  })

  test("dehydrate carries the pages; hydrate seeds them before or after the query exists", async () => {
    const server = createQueryClient({ now: () => 100 })
    const h = server.infiniteQuery(["feed"], async (p: number) => `p${p}`, opts)
    await h.fetch()
    await h.fetchNextPage()
    const state = server.dehydrate({ shouldDehydrateQuery: () => true })
    expect(state.infiniteQueries).toEqual([
      { key: ["feed"], data: { pages: ["p0", "p1"], pageParams: [0, 1] }, updatedAt: 100 },
    ])

    let calls = 0
    const later = createQueryClient({ now: () => 150, staleTime: 1000 })
    later.hydrate(state)
    const seeded = later.infiniteQuery(
      ["feed"],
      async () => {
        calls++
        return "x"
      },
      opts,
    )
    expect(seeded.snapshot().data).toEqual({ pages: ["p0", "p1"], pageParams: [0, 1] })
    await seeded.fetch()
    expect(calls).toBe(0)

    const early = createQueryClient({ now: () => 150 })
    const existing = early.infiniteQuery(["feed"], async () => "x", opts)
    early.hydrate(state)
    expect(existing.snapshot().data?.pages).toEqual(["p0", "p1"])
  })

  test("an unmounted one is evicted after gcTime and past max; a mounted one stays", () => {
    let t = 0
    const c = createQueryClient({ now: () => t, gcTime: 10, max: 2 })
    const query = (n: number) => c.infiniteQuery(["s", n], async () => "x", opts)
    const idle = query(0)
    idle.subscribe(() => {})()
    t = 10
    expect(query(0)).not.toBe(idle)

    const mounted = query(1)
    const stop = mounted.subscribe(() => {})
    const oldest = query(2)
    query(3)
    query(4)
    expect(query(1)).toBe(mounted)
    expect(query(2)).not.toBe(oldest)
    stop()
  })

  test("hydration keeps the newest unbound infinite entries when a snapshot exceeds the cap", () => {
    const client = createQueryClient({ now: () => 150, max: 2 })
    client.hydrate({
      queries: [],
      infiniteQueries: ["first", "second", "third"].map((key) => ({
        key: [key],
        data: { pages: [key], pageParams: [0] },
        updatedAt: 10,
      })),
    })
    const read = (key: string) => client.infiniteQuery([key], async () => key, opts).snapshot()
    expect(read("first").status).toBe("pending")
    expect(read("second").data?.pages).toEqual(["second"])
    expect(read("third").data?.pages).toEqual(["third"])
  })
})

describe("createMutation callbacks that throw", () => {
  test("an onMutate that throws fails the mutation like a failed write", async () => {
    const order: string[] = []
    let writes = 0
    const m = createMutation(
      async () => {
        writes++
      },
      {
        onMutate: () => {
          throw new Error("no")
        },
        onError: (e) => {
          order.push(`error:${String(e)}`)
        },
        onSettled: () => {
          order.push("settled")
        },
      },
    )
    await expect(m.mutate(undefined)).rejects.toThrow("no")
    expect([m.snapshot().status, writes, order]).toEqual([
      "error",
      0,
      ["error:Error: no", "settled"],
    ])
  })

  test("an onSuccess that throws rejects the call but keeps the write's success", async () => {
    const order: string[] = []
    const m = createMutation(async (v: number) => v, {
      onSuccess: () => {
        throw new Error("refresh failed")
      },
      onError: () => {
        order.push("error")
      },
      onSettled: (d, e) => {
        order.push(`settled:${d}:${e}`)
      },
    })
    await expect(m.mutate(1)).rejects.toThrow("refresh failed")
    expect(m.snapshot()).toEqual({ status: "success", data: 1, error: undefined, variables: 1 })
    expect(order).toEqual(["settled:1:undefined"])
  })

  test("an onSettled that throws after a successful write does not call onError", async () => {
    const order: string[] = []
    const m = createMutation(async (value: number) => value, {
      onError: () => {
        order.push("error")
      },
      onSettled: () => {
        order.push("settled")
        throw new Error("settled failed")
      },
    })

    await expect(m.mutate(7)).rejects.toThrow("settled failed")
    expect(m.snapshot()).toMatchObject({ status: "success", data: 7 })
    expect(order).toEqual(["settled"])
  })
})

describe("query & infiniteQuery mutation boundaries", () => {
  test("enforces exact staleTime equality, hydrate updatedAt equality, and placeholder fetchers", async () => {
    let time = 1_000
    const client = createQueryClient({ now: () => time, staleTime: 100 })

    // Plain query exact staleTime equality: now() - updatedAt === staleTime is stale
    let plainCalls = 0
    const q = client.query(["plain"], async () => `v${++plainCalls}`)
    await q.fetch()
    expect(plainCalls).toBe(1)
    time = 1_099
    expect(await q.fetch()).toBe("v1")
    expect(plainCalls).toBe(1)
    time = 1_100
    expect(await q.fetch()).toBe("v2")
    expect(plainCalls).toBe(2)

    // Hydrate with equal updatedAt does NOT overwrite existing success data; newer updatedAt does
    client.hydrate({ queries: [{ key: ["plain"], data: "stale-hydrate", updatedAt: 1_100 }] })
    expect(q.snapshot().data).toBe("v2")
    client.hydrate({ queries: [{ key: ["plain"], data: "newer-hydrate", updatedAt: 1_101 }] })
    expect(q.snapshot().data).toBe("newer-hydrate")

    // setQueryData and hydrate on an existing query preserve its bound fetcher (`existing?.fn ??`)
    const plainKey = queryKey<string>(["plain"])
    client.setQueryData(plainKey, "manual-v")
    expect(await q.refetch()).toBe("v3")
    client.hydrate({ queries: [{ key: ["plain"], data: "hydrated-v", updatedAt: 9_999 }] })
    expect(await q.refetch()).toBe("v4")

    const client2 = createQueryClient({ now: () => time, staleTime: 50 })
    const setOnlyKey = queryKey<number>(["set-only"])
    client2.setQueryData(setOnlyKey, 42)
    expect(client2.getQueryData(setOnlyKey)).toBe(42)
    const preKey = queryKey<string>(["pre"])
    await client2.prefetchQuery(preKey, async () => "p1")
    time += 50
    expect(client2.getQueryData(preKey)).toBe("p1")
  })

  test("enforces infiniteQuery staleTime, hasPreviousPage, fetchPreviousPage, and seed updatedAt equality", async () => {
    let time = 2_000
    const client = createQueryClient({ now: () => time, staleTime: 100 })
    const noPrev = client.infiniteQuery<number, number>(["inf-noprev"], async (p) => p, {
      initialPageParam: 1,
      getNextPageParam: () => undefined,
    })
    expect(noPrev.hasPreviousPage()).toBe(false)
    expect(await noPrev.fetchPreviousPage()).toEqual({ pages: [1], pageParams: [1] })
    // With data, still no getPreviousPageParam -> hasPreviousPage false and fetchPreviousPage is a no-op
    expect(noPrev.hasPreviousPage()).toBe(false)
    expect(await noPrev.fetchPreviousPage()).toEqual({ pages: [1], pageParams: [1] })

    let prevReturn: number | null | undefined = null
    let fetches = 0
    const bidir = client.infiniteQuery<number, number>(
      ["inf-bidir"],
      async (p) => {
        fetches++
        return p * 10
      },
      {
        initialPageParam: 2,
        getNextPageParam: () => undefined,
        getPreviousPageParam: () => prevReturn,
      },
    )
    expect(bidir.hasPreviousPage()).toBe(false)
    await bidir.fetch()
    expect(fetches).toBe(1)
    expect(bidir.hasPreviousPage()).toBe(false)
    await bidir.fetchPreviousPage()
    expect(fetches).toBe(1)

    prevReturn = 1
    expect(bidir.hasPreviousPage()).toBe(true)
    await bidir.fetchPreviousPage()
    expect(bidir.snapshot().data).toEqual({ pages: [10, 20], pageParams: [1, 2] })

    // Exact staleTime equality on infinite query
    time = 2_099
    await bidir.fetch()
    expect(fetches).toBe(2)
    time = 2_100
    await bidir.fetch()
    expect(fetches).toBe(3)

    // Hydrate infinite with equal updatedAt does NOT clobber, greater DOES
    client.hydrate({
      queries: [],
      infiniteQueries: [
        { key: ["inf-bidir"], data: { pages: [999], pageParams: [99] }, updatedAt: 2_100 },
      ],
    })
    expect(bidir.snapshot().data?.pages).toEqual([20])
    client.hydrate({
      queries: [],
      infiniteQueries: [
        { key: ["inf-bidir"], data: { pages: [888], pageParams: [88] }, updatedAt: 2_101 },
      ],
    })
    expect(bidir.snapshot().data?.pages).toEqual([888])
  })
})
